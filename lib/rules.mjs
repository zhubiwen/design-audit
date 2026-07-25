/**
 * Rule definitions for the design-system audit.
 *
 * A rule is: { id, category, severity, summary, fix, appliesTo(relPath, config),
 * check(content, relPath, config) -> [{ line, excerpt, detail? }] }.
 *
 * Detection is regex-based over source text — deliberately dependency-free.
 * That means it can miss violations built up from string concatenation and
 * may rarely flag one inside a comment; treat scores as a trend metric, not
 * a proof.
 */

// ---------------------------------------------------------------------------
// helpers

/** Line number (1-based) of a character index. */
function lineOf(content, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (content[i] === "\n") line++;
  return line;
}

/** One-line excerpt around a match. */
function excerptAt(content, index) {
  const start = content.lastIndexOf("\n", index) + 1;
  let end = content.indexOf("\n", index);
  if (end === -1) end = content.length;
  return content.slice(start, end).trim().slice(0, 120);
}

/** All matches of a global regex, with line numbers. */
function findAll(content, regex, detail) {
  const out = [];
  for (const m of content.matchAll(regex)) {
    out.push({
      line: lineOf(content, m.index),
      excerpt: excerptAt(content, m.index),
      detail: typeof detail === "function" ? detail(m) : detail,
    });
  }
  return out;
}

/**
 * Opening JSX tags for an element, spanning multiple lines.
 * Returns [{ text, index }] where text is the full `<tag ...>` source.
 */
function findOpenTags(content, tagName) {
  const out = [];
  const re = new RegExp(`<${tagName}(?=[\\s/>])[^>]*>`, "gs");
  for (const m of content.matchAll(re)) out.push({ text: m[0], index: m.index });
  return out;
}

const inUiDir = (relPath, config) => {
  const dir = config.designSystem.componentDir;
  return dir ? relPath === dir || relPath.startsWith(dir.replace(/\/$/, "") + "/") : false;
};

const outsideUiDir = (relPath, config) => !inUiDir(relPath, config);

// Raw semantic/interactive HTML elements that a design system usually provides a
// component for. Shared as the single source of truth between the adoption
// counter (denominator) and the raw-ui-element rule (findings), so the count and
// the flagged locations always agree.
export const RAW_UI_ELEMENTS = [
  "button", "input", "select", "textarea", "a", "label", "table", "form", "dialog",
  "ul", "ol", "nav", "img", "section", "article", "header", "footer", "aside",
  "h1", "h2", "h3", "h4", "h5", "h6", "p",
];

// ---------------------------------------------------------------------------
// components — use the component library

// Real HTML tags that can have a design-system equivalent. Only these produce a
// native-element rule when present in nativeElementMap — mapping "card" does
// nothing useful because there is no <card> tag to catch. Elements whose misuse
// is context-dependent (a, p, headings, lists) are supported but not auto-mapped
// by `init`; add them to the map when your team wants them enforced.
export const NATIVE_MAPPABLE_TAGS = new Set([
  "button", "input", "select", "label", "textarea", "a", "img", "form", "dialog",
  "table", "ul", "ol", "nav", "progress", "meter", "p", "h1", "h2", "h3", "h4", "h5", "h6",
]);

// Elements that are usually fine as raw HTML — flag only at minor severity.
const SOFT_ELEMENTS = new Set(["label", "a", "p", "ul", "ol", "nav", "h1", "h2", "h3", "h4", "h5", "h6"]);

function nativeElementRule(el) {
  return {
    id: `native-${el}`,
    category: "components",
    severity: SOFT_ELEMENTS.has(el) ? "minor" : "major",
    summary: `Native <${el}> used instead of the design-system component`,
    appliesTo: outsideUiDir,
    check(content, relPath, config) {
      const mapping = config.designSystem.nativeElementMap[el];
      if (!mapping) return [];
      return findOpenTags(content, el).map(({ index }) => ({
        line: lineOf(content, index),
        excerpt: excerptAt(content, index),
        detail: `Use <${mapping.component}> from ${mapping.importPath}`,
      }));
    },
    fix: (config) => {
      const m = config.designSystem.nativeElementMap[el];
      return m ? `Replace with <${m.component}> from ${m.importPath}` : "";
    },
  };
}

// Surfaces the raw UI elements that drag adoption down — the ones the adoption
// ratio counts as "not from the design system". Lives in the adoption category
// (informational: the score is the coverage %, so these findings don't add
// points) and skips elements already mapped in nativeElementMap, since those get
// the sharper native-<tag> finding instead. This is the actionable list behind
// the "N raw elements" number.
const rawUiElement = {
  id: "raw-ui-element",
  category: "components",
  severity: "info",
  summary: "Raw HTML element counted against design-system adoption",
  fix: () => "Use a design-system component where one exists; some elements (section, header…) have no equivalent and are fine",
  appliesTo: outsideUiDir,
  check(content, relPath, config) {
    // native-<el> and raw-ui-element share the "components" category, so they
    // run together. Skip mapped elements here — they get the sharper
    // native-<tag> finding ("use <Button>") instead of a generic one.
    const mapped = new Set(Object.keys(config.designSystem?.nativeElementMap ?? {}));
    const out = [];
    for (const el of RAW_UI_ELEMENTS) {
      if (mapped.has(el)) continue; // covered by the native-<el> rule already
      for (const { index } of findOpenTags(content, el)) {
        out.push({
          line: lineOf(content, index),
          excerpt: excerptAt(content, index),
          detail: `<${el}> is hand-rolled markup, not a design-system component`,
        });
      }
    }
    return out;
  },
};

// Mobile / React Native: the "native element" is a framework primitive imported
// from another package (Text/View/TextInput from "react-native") that has a DS
// equivalent. Flag its JSX usage only in files that actually import it from the
// discouraged source, so your own <Text> isn't caught.
function discouragedImportRule(entry, i) {
  const { component, from, replaceWith, importPath } = entry;
  return {
    id: `discouraged-${component.toLowerCase()}-${i}`,
    category: "components",
    severity: entry.severity ?? "major",
    summary: `<${component}> from "${from}" used instead of the design-system component`,
    appliesTo: outsideUiDir,
    fix: () => `Replace with <${replaceWith}> from ${importPath}`,
    check(content) {
      const importedHere = new RegExp(
        `import[^;]*\\b${component}\\b[^;]*from\\s*["']${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`
      ).test(content);
      if (!importedHere) return [];
      return findOpenTags(content, component).map(({ index }) => ({
        line: lineOf(content, index),
        excerpt: excerptAt(content, index),
        detail: `Use <${replaceWith}> from ${importPath}`,
      }));
    },
  };
}

// User-defined rule from design-audit.config.mjs `customRules`. Declarative:
// a regex pattern, a category, a severity, a message. No code, no rebuild.
function compileCustomRule(def) {
  const flags = def.flags ?? "g";
  return {
    id: def.id,
    category: def.category,
    severity: def.severity ?? "minor",
    scope: def.scope ?? "script",
    summary: def.summary ?? def.id,
    fix: () => def.fix ?? "",
    appliesTo: () => true,
    check(content) {
      return findAll(content, new RegExp(def.pattern, flags.includes("g") ? flags : flags + "g"), def.detail);
    },
  };
}

// ---------------------------------------------------------------------------
// tokens — colors and styles must come from the theme

// Expand #abc → #aabbcc, lowercase — so 3- and 6-digit forms compare equal.
function normalizeHex(h) {
  const x = h.toLowerCase();
  return /^#[0-9a-f]{3}$/.test(x) ? "#" + x.slice(1).split("").map((c) => c + c).join("") : x;
}
// Pure white/black are near-universal and legitimately hardcoded everywhere;
// treating them as "brand" colors floods the report with criticals. They're
// never escalated (a raw #fff still surfaces at minor via css-raw-color).
const NEUTRAL_HEX = new Set(["#ffffff", "#000000"]);
const isNeutralHex = (h) => NEUTRAL_HEX.has(normalizeHex(h));
// The set of hexes the brand-color rules flag (non-neutral tokens), normalized.
// The raw-color rules skip exactly this set to avoid double-counting.
function brandSkipSet(config) {
  return new Set(
    Object.keys(config.tokens.brandHex ?? {})
      .filter((h) => !isNeutralHex(h))
      .map(normalizeHex)
  );
}
// Match a token color in either 3- or 6-digit form.
function brandHexRegex(hex) {
  const n = normalizeHex(hex);
  const forms = new Set([n]);
  const d = n.slice(1);
  if (d[0] === d[1] && d[2] === d[3] && d[4] === d[5]) forms.add("#" + d[0] + d[2] + d[4]);
  return new RegExp([...forms].map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
}

const hardcodedBrandColor = {
  id: "hardcoded-brand-color",
  category: "tokens",
  severity: "critical",
  summary: "Brand color hardcoded as a hex value that already exists as a token",
  fix: () => "Use the Tailwind token class (e.g. text-green-700) or var(--color-…)",
  appliesTo: () => true,
  check(content, relPath, config) {
    const out = [];
    for (const [hex, token] of Object.entries(config.tokens.brandHex)) {
      if (isNeutralHex(hex)) continue; // white/black aren't brand colors
      for (const m of content.matchAll(brandHexRegex(hex))) {
        out.push({
          line: lineOf(content, m.index),
          excerpt: excerptAt(content, m.index),
          detail: `${hex} is the token "${token}" — use the token, not the hex`,
        });
      }
    }
    return out;
  },
};

// Approved-set validation is active for a dimension when its list is non-empty.
// When it is, the penalty-only rules for that dimension stand down (the
// unapproved-* rules take over), so nothing is double-counted.
const hasApprovedColors = (config) => (config.tokens?.approvedColors?.length ?? 0) > 0;

const rawHexColor = {
  id: "raw-hex-color",
  category: "tokens",
  severity: "major",
  summary: "Raw hex color in component code",
  fix: () => "Add it to @theme in globals.css and reference the token",
  appliesTo: (relPath, config) => !hasApprovedColors(config),
  check(content, relPath, config) {
    // Skip exactly the hexes hardcoded-brand-color flags (non-neutral brand
    // tokens), normalized so a 3-digit code hex isn't double-counted.
    const brand = brandSkipSet(config);
    return findAll(content, /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g).filter(
      (v) => {
        const m = v.excerpt.match(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/);
        return m && !brand.has(normalizeHex(m[0].toLowerCase()));
      }
    );
  },
};

const rawRgbColor = {
  id: "raw-rgb-color",
  category: "tokens",
  severity: "major",
  summary: "Raw rgb()/rgba()/hsl() color in component code",
  fix: () => "Define a token in @theme and use it",
  appliesTo: () => true,
  check(content) {
    return findAll(content, /\b(?:rgba?|hsla?)\(/g);
  },
};

const inlineStyle = {
  id: "inline-style",
  category: "tokens",
  severity: "major",
  summary: "Inline style object bypasses the design system",
  fix: () => "Express it with Tailwind utilities/tokens; inline style is invisible to theming",
  appliesTo: () => true,
  check(content) {
    return findAll(content, /style=\{\{/g);
  },
};

const arbitraryColorClass = {
  id: "arbitrary-color-class",
  category: "tokens",
  severity: "major",
  summary: "Arbitrary color value in a Tailwind class (e.g. bg-[#333])",
  fix: () => "Use a palette token class instead of a bracketed color value",
  appliesTo: () => true,
  check(content) {
    return findAll(
      content,
      /\b(?:text|bg|border|ring|fill|stroke|outline|decoration|divide|shadow|accent|caret)-\[[^\]]*(?:#|rgb|hsl)[^\]]*\]/g
    );
  },
};

const offPaletteColor = {
  id: "off-palette-color",
  category: "tokens",
  severity: "minor",
  summary: "Tailwind color family outside the sanctioned palette",
  fix: (config) =>
    `Stick to: ${(config.tokens.allowedColorFamilies ?? []).join(", ")}`,
  appliesTo: (relPath, config) => Array.isArray(config.tokens.allowedColorFamilies),
  check(content, relPath, config) {
    const families =
      "slate|zinc|neutral|stone|orange|amber|lime|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
    const re = new RegExp(
      `\\b(?:text|bg|border|ring|fill|stroke|divide|outline|decoration|accent|from|to|via)-(${families})-\\d{2,3}\\b`,
      "g"
    );
    const allowed = new Set(config.tokens.allowedColorFamilies);
    return findAll(content, re, (m) => `"${m[1]}" is not in the sanctioned palette`).filter((v) => {
      const fam = v.detail.match(/^"(\w+)"/)?.[1];
      return fam && !allowed.has(fam);
    });
  },
};

// ---------------------------------------------------------------------------
// tokens (stylesheets) — colors in .css/.scss should come from variables
//
// These run on style files (scope "style"). Two positions are legitimate and
// must not be flagged: the custom-property DEFINITION that introduces a token
// (`--brand: #367c2b`), and a `var(--…)` reference. Everything else is a raw
// color literal that dodges the token layer.

// True when the line declares a design token (CSS custom property, SCSS $var,
// or Less @var) — the one place a color literal legitimately lives. Matches the
// declaration anywhere on the line, so single-line `:root { --brand: #… }` and
// `@theme { --color-x: #… }` blocks are both recognized.
const isTokenDefinition = (excerpt) => /(?:^|[{;\s])(?:--|\$|@)[\w-]+\s*:/.test(excerpt);

const cssHardcodedBrandColor = {
  id: "css-hardcoded-brand-color",
  category: "tokens",
  scope: "style",
  severity: "critical",
  summary: "Stylesheet hardcodes a hex that already exists as a token",
  fix: () => "Reference the variable (var(--token)) instead of the hex literal",
  appliesTo: () => true,
  check(content, relPath, config) {
    const out = [];
    for (const [hex, token] of Object.entries(config.tokens.brandHex)) {
      if (isNeutralHex(hex)) continue; // white/black aren't brand colors
      for (const m of content.matchAll(brandHexRegex(hex))) {
        const excerpt = excerptAt(content, m.index);
        if (isTokenDefinition(excerpt)) continue; // this line IS the token
        out.push({ line: lineOf(content, m.index), excerpt, detail: `${hex} is the token "${token}"` });
      }
    }
    return out;
  },
};

const cssRawColor = {
  id: "css-raw-color",
  category: "tokens",
  scope: "style",
  severity: "minor",
  summary: "Raw color literal in a stylesheet (no design token)",
  fix: () => "Define the color as a variable once and reference it with var(--…)",
  appliesTo: (relPath, config) => !hasApprovedColors(config),
  check(content, relPath, config) {
    const brand = brandSkipSet(config); // non-neutral brand tokens, normalized
    const re = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\b(?:rgba?|hsla?)\(/g;
    const out = [];
    for (const m of content.matchAll(re)) {
      const excerpt = excerptAt(content, m.index);
      if (isTokenDefinition(excerpt)) continue; // token definitions are allowed to hold literals
      const hex = m[0].match(/#[0-9a-fA-F]+/)?.[0]?.toLowerCase();
      if (hex && brand.has(normalizeHex(hex))) continue; // counted by css-hardcoded-brand-color
      out.push({ line: lineOf(content, m.index), excerpt });
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// tokens — approved-set validation (active when the approved list is provided)
//
// Instead of penalizing every literal, these check a used value against the
// design system's approved set for that dimension and flag only off-set values.

const cssNumber = "-?\\d*\\.?\\d+(?:px|rem|em|%)?";

// Normalize a spacing/size literal for comparison: trim quotes, lowercase, and
// treat a bare "0" and "0px"/"0rem" as equal.
const normUnit = (s) => {
  const v = String(s).trim().replace(/^['"]|['"]$/g, "").toLowerCase();
  return /^0(px|rem|em|%)?$/.test(v) ? "0" : v;
};

const flagApproved = (config) => config.tokens?.flagHardcodedApproved !== false;

const unapprovedColor = {
  id: "unapproved-color",
  category: "tokens",
  scope: "any",
  severity: "major",
  summary: "Hardcoded color — off-palette (major) or approved-but-not-tokenized (minor)",
  fix: () => "Reference the color token instead of a literal; if off-palette, switch to an approved color",
  appliesTo: (relPath, config) => hasApprovedColors(config),
  check(content, relPath, config) {
    const approved = new Set(config.tokens.approvedColors.map((c) => normalizeHex(String(c).toLowerCase())));
    const out = [];
    const re = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\b(?:rgba?|hsla?)\([^)]*\)/g;
    for (const m of content.matchAll(re)) {
      const excerpt = excerptAt(content, m.index);
      if (isTokenDefinition(excerpt)) continue; // a token being defined
      const hex = m[0].startsWith("#") ? normalizeHex(m[0].toLowerCase()) : null;
      if (hex && approved.has(hex)) {
        if (!flagApproved(config)) continue;
        out.push({ line: lineOf(content, m.index), excerpt, severity: "minor", detail: `${m[0]} is an approved color but hardcoded — reference the token` });
      } else {
        out.push({ line: lineOf(content, m.index), excerpt, severity: "major", detail: `${m[0]} is not in the approved palette (${approved.size} colors)` });
      }
    }
    return out;
  },
};

const spacingProps = "margin|padding|gap|row-gap|column-gap|top|right|bottom|left|inset|width|height|min-width|max-width|min-height|max-height|margin-\\w+|padding-\\w+";

// Generic CSS font keywords — never a brand "family", so never flagged.
const GENERIC_FAMILIES = new Set([
  "sans-serif", "serif", "monospace", "cursive", "fantasy", "system-ui", "ui-sans-serif",
  "ui-serif", "ui-monospace", "ui-rounded", "-apple-system", "blinkmacsystemfont",
  "inherit", "initial", "unset", "revert", "var", "theme",
]);
// First (primary) family in a font-family value, quotes/whitespace stripped.
function primaryFontFamily(value) {
  const first = String(value).split(",")[0];
  return first.replace(/['"`]/g, "").replace(/[;{}].*$/, "").trim();
}

const unapprovedSpacing = {
  id: "unapproved-spacing",
  category: "tokens",
  scope: "any",
  severity: "minor",
  summary: "Spacing value is not on the approved scale",
  fix: () => "Use an approved spacing step (or theme.spacing / a token)",
  appliesTo: (relPath, config) => (config.tokens?.approvedSpacing?.length ?? 0) > 0,
  check(content, relPath, config) {
    const approved = new Set(config.tokens.approvedSpacing.map(normUnit));
    const re = new RegExp(`\\b(?:${spacingProps})\\s*:\\s*(['"]?${cssNumber}['"]?)`, "gi");
    const out = [];
    for (const m of content.matchAll(re)) {
      const val = m[1];
      if (!/\d/.test(val) || !/(px|rem|em|%)|['"]/.test(val)) continue; // skip unitless (theme multipliers)
      if (approved.has(normUnit(val))) {
        if (!flagApproved(config)) continue;
        out.push({ line: lineOf(content, m.index), excerpt: excerptAt(content, m.index), severity: "info", detail: `${val.trim()} is on-scale but hardcoded — use a spacing token` });
      } else {
        out.push({ line: lineOf(content, m.index), excerpt: excerptAt(content, m.index), severity: "minor", detail: `${val.trim()} is off the spacing scale` });
      }
    }
    return out;
  },
};

const unapprovedType = {
  id: "unapproved-type",
  category: "tokens",
  scope: "any",
  severity: "minor",
  summary: "Font size/weight/family is not on the approved type scale",
  fix: () => "Use an approved type-scale value (or a Typography token)",
  appliesTo: (relPath, config) =>
    (config.tokens?.approvedFontSizes?.length ?? 0) > 0 ||
    (config.tokens?.approvedFontWeights?.length ?? 0) > 0 ||
    (config.tokens?.approvedFontFamilies?.length ?? 0) > 0,
  check(content, relPath, config) {
    const sizes = new Set((config.tokens.approvedFontSizes ?? []).map(normUnit));
    const weights = new Set((config.tokens.approvedFontWeights ?? []).map((w) => String(w).trim()));
    const families = new Set((config.tokens.approvedFontFamilies ?? []).map((f) => String(f).toLowerCase()));
    const out = [];
    if (families.size) {
      const re = /font-?family[\w-]*\s*:\s*([^;{}\n]+)/gi;
      for (const m of content.matchAll(re)) {
        const primary = primaryFontFamily(m[1]);
        if (!primary || GENERIC_FAMILIES.has(primary.toLowerCase())) continue; // generic keyword, fine
        const excerpt = excerptAt(content, m.index);
        if (isTokenDefinition(excerpt)) continue;
        if (families.has(primary.toLowerCase())) {
          if (flagApproved(config))
            out.push({ line: lineOf(content, m.index), excerpt, severity: "info", detail: `font-family "${primary}" is approved but hardcoded — use a type token` });
        } else {
          out.push({ line: lineOf(content, m.index), excerpt, severity: "minor", detail: `font-family "${primary}" is not an approved family` });
        }
      }
    }
    if (sizes.size) {
      const re = new RegExp(`font-?size\\s*:\\s*(['"]?${cssNumber}['"]?)`, "gi");
      for (const m of content.matchAll(re)) {
        if (!/(px|rem|em|%)|['"]/.test(m[1])) continue;
        if (sizes.has(normUnit(m[1]))) {
          if (!flagApproved(config)) continue;
          out.push({ line: lineOf(content, m.index), excerpt: excerptAt(content, m.index), severity: "info", detail: `font-size ${m[1].trim()} on-scale but hardcoded — use a type token` });
        } else {
          out.push({ line: lineOf(content, m.index), excerpt: excerptAt(content, m.index), severity: "minor", detail: `font-size ${m[1].trim()} off the type scale` });
        }
      }
    }
    if (weights.size) {
      const re = /font-?weight\s*:\s*['"]?(\d{3})['"]?/gi;
      for (const m of content.matchAll(re)) {
        if (weights.has(m[1])) {
          if (!flagApproved(config)) continue;
          out.push({ line: lineOf(content, m.index), excerpt: excerptAt(content, m.index), severity: "info", detail: `font-weight ${m[1]} on-scale but hardcoded — use a type token` });
        } else {
          out.push({ line: lineOf(content, m.index), excerpt: excerptAt(content, m.index), severity: "minor", detail: `font-weight ${m[1]} off the approved set` });
        }
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// accessibility — heuristics, not a full a11y audit

const imgNoAlt = {
  id: "img-no-alt",
  category: "accessibility",
  severity: "critical",
  summary: "<img> without an alt attribute",
  fix: () => 'Add alt text, or alt="" if purely decorative',
  appliesTo: () => true,
  check(content) {
    return findOpenTags(content, "img")
      .filter(({ text }) => !/\balt\s*=/.test(text))
      .map(({ index }) => ({
        line: lineOf(content, index),
        excerpt: excerptAt(content, index),
      }));
  },
};

const clickableNonInteractive = {
  id: "clickable-div",
  category: "accessibility",
  severity: "major",
  summary: "onClick on a non-interactive element (div/span)",
  fix: () => "Use <Button variant=\"ghost\"> or add role/tabIndex/key handling",
  appliesTo: () => true,
  check(content) {
    return [...findOpenTags(content, "div"), ...findOpenTags(content, "span")]
      .filter(({ text }) => /\bonClick\s*=/.test(text) && !/\brole\s*=/.test(text))
      .map(({ index }) => ({
        line: lineOf(content, index),
        excerpt: excerptAt(content, index),
      }));
  },
};

// A div/span with an onClick is a "fake button" — it evades the native-element
// rules (there's no <button> tag to catch) and should be the DS Button. Scored
// under components, distinct from clickable-div's accessibility concern; only
// fires when the config actually has a Button to recommend.
const divAsButton = {
  id: "div-as-button",
  category: "components",
  severity: "major",
  summary: "Clickable <div>/<span> should be the design-system Button, not a native-less element",
  appliesTo: (relPath, config) => outsideUiDir(relPath, config) && !!config.designSystem.nativeElementMap.button,
  check(content, relPath, config) {
    const btn = config.designSystem.nativeElementMap.button;
    return [...findOpenTags(content, "div"), ...findOpenTags(content, "span")]
      .filter(({ text }) => /\bonClick\s*=/.test(text))
      .map(({ index }) => ({
        line: lineOf(content, index),
        excerpt: excerptAt(content, index),
        detail: `Use <${btn.component}> from ${btn.importPath}`,
      }));
  },
  fix: (config) => {
    const b = config.designSystem.nativeElementMap.button;
    return b ? `Replace with <${b.component}> from ${b.importPath}` : "Use the design-system Button";
  },
};

const iconButtonNoLabel = {
  id: "icon-button-no-label",
  category: "accessibility",
  severity: "major",
  summary: 'Icon-only button (size="icon") without aria-label',
  fix: () => "Add aria-label describing the action",
  appliesTo: () => true,
  check(content) {
    const out = [];
    const re = /<[A-Z][\w.]*[^>]*size=["']icon["'][^>]*>/gs;
    for (const m of content.matchAll(re)) {
      if (!/\baria-label\s*=/.test(m[0]) && !/\btitle\s*=/.test(m[0])) {
        out.push({ line: lineOf(content, m.index), excerpt: excerptAt(content, m.index) });
      }
    }
    return out;
  },
};

const anchorNoHref = {
  id: "anchor-no-href",
  category: "accessibility",
  severity: "minor",
  summary: "<a> without href (not keyboard reachable)",
  fix: () => "Use a real href, or a Button if it's an action",
  appliesTo: () => true,
  check(content) {
    return findOpenTags(content, "a")
      .filter(({ text }) => !/\bhref\s*=/.test(text))
      .map(({ index }) => ({
        line: lineOf(content, index),
        excerpt: excerptAt(content, index),
      }));
  },
};

const positiveTabindex = {
  id: "positive-tabindex",
  category: "accessibility",
  severity: "major",
  summary: "Positive tabIndex disrupts natural focus order",
  fix: () => "Use tabIndex={0} or restructure the DOM",
  appliesTo: () => true,
  check(content) {
    return findAll(content, /tabIndex=\{?["']?[1-9]/g);
  },
};

// ---------------------------------------------------------------------------
// consistency — one-off styling that should be systematic

const TYPE_PREFIXES = /^(?:text|leading|tracking|font)$/;

const arbitraryTailwindValue = {
  id: "arbitrary-tailwind-value",
  category: "tailwind",
  severity: "minor",
  summary: "Arbitrary Tailwind value (w-[347px], p-[7px], …) instead of a scale step",
  fix: () => "Use the nearest scale step; if it recurs, add a token",
  appliesTo: () => true,
  check(content) {
    // Color values → arbitrary-color-class; typography values → arbitrary-text-style.
    return findAll(content, /\b([a-z][\w-]*)-\[[^\]]+\]/g).filter((v) => {
      const m = v.excerpt.match(/\b([a-z][\w-]*)-\[([^\]]+)\]/);
      if (!m) return false;
      if (/(?:#|rgb|hsl)/.test(m[2])) return false;
      return !TYPE_PREFIXES.test(m[1]);
    });
  },
};

// ---------------------------------------------------------------------------
// typography — text styles should come from the type scale / tokens, not one-offs

const arbitraryTextStyle = {
  id: "arbitrary-text-style",
  category: "tailwind",
  severity: "minor",
  summary: "One-off text style (arbitrary type value like text-[13px], leading-[19px]) instead of a typography token",
  fix: () => "Use a type-scale step (text-sm/base/lg…) or a Text/Typography component",
  appliesTo: () => true,
  check(content) {
    return findAll(content, /\b(?:text|leading|tracking|font)-\[[^\]]+\]/g).filter(
      (v) => !/(?:#|rgb|hsl)/.test(v.excerpt.match(/-\[([^\]]+)\]/)?.[1] ?? "")
    );
  },
};

const cssHardcodedType = {
  id: "css-hardcoded-type",
  category: "tokens",
  scope: "style",
  severity: "minor",
  summary: "Hardcoded text style in a stylesheet (font-size/weight/family/line-height/letter-spacing)",
  fix: () => "Reference a typography token/variable instead of a literal type value",
  appliesTo: () => true,
  check(content) {
    const out = [];
    const re = /\b(font-size|font-weight|font-family|line-height|letter-spacing)\s*:\s*([^;}\n]+)/gi;
    for (const m of content.matchAll(re)) {
      const value = m[2].trim();
      if (/var\(|inherit|initial|unset|revert/.test(value)) continue; // already tokenized
      const excerpt = excerptAt(content, m.index);
      if (isTokenDefinition(excerpt)) continue; // defining the token itself
      out.push({ line: lineOf(content, m.index), excerpt, detail: `${m[1]}: ${value}` });
    }
    return out;
  },
};

const longClassName = {
  id: "long-classname",
  category: "tailwind",
  severity: "info",
  summary: "Very long className (18+ utilities) — candidate for a shared component/variant",
  fix: () => "Extract a component or cva() variant in src/components/ui",
  appliesTo: outsideUiDir,
  check(content) {
    const out = [];
    for (const m of content.matchAll(/className=["']([^"']+)["']/g)) {
      if (m[1].trim().split(/\s+/).length >= 18) {
        out.push({
          line: lineOf(content, m.index),
          excerpt: excerptAt(content, m.index),
          detail: `${m[1].trim().split(/\s+/).length} utilities in one className`,
        });
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// copy — user-facing UI text conventions

// Pull user-facing strings out of source: JSX text nodes (>Save changes<) and
// label-ish attributes (placeholder/aria-label/title/alt/label). Skips anything
// that looks like code, an interpolation, a URL, or a lone symbol/number.
function extractCopy(content) {
  const out = [];
  const push = (text, index) => {
    const t = text.trim();
    if (t.length < 2) return;
    if (!/[A-Za-z]/.test(t)) return; // must contain letters
    if (/[{}<>=/\\|]|https?:|\bwww\.|::|\(\)/.test(t)) return; // looks like code/URL
    if (/^[a-z][a-zA-Z]*$/.test(t) && !t.includes(" ")) return; // lone camel/identifier token
    out.push({ text: t, index });
  };
  for (const m of content.matchAll(/>([^<>{}]+)</g)) push(m[1], m.index + 1);
  for (const m of content.matchAll(/\b(?:aria-label|placeholder|title|alt|label)\s*=\s*"([^"]+)"/g)) {
    push(m[1], m.index);
  }
  return out;
}

// Sentence case: only the first word (and proper nouns/acronyms) capitalized.
// A string reads as Title Case when a majority of its non-first words are
// Capitalized (e.g. "Add New Field" → "Add new field"). All-caps acronyms
// (PDF, API) are ignored so they don't trip it.
const copySentenceCase = {
  id: "copy-sentence-case",
  category: "copy",
  severity: "minor",
  summary: "UI copy uses Title Case — prefer sentence case",
  fix: () => "Capitalize only the first word (and proper nouns): “Add new field”, not “Add New Field”",
  appliesTo: outsideUiDir,
  check(content) {
    const out = [];
    for (const { text, index } of extractCopy(content)) {
      const words = text.split(/\s+/).filter(Boolean);
      if (words.length < 2) continue;
      let titleCased = 0;
      for (let i = 1; i < words.length; i++) {
        const w = words[i].replace(/[^A-Za-z]/g, "");
        if (/^[A-Z][a-z]+$/.test(w)) titleCased++; // Capitalized, not an acronym
      }
      if (titleCased >= 1 && titleCased * 2 >= words.length - 1) {
        out.push({ line: lineOf(content, index), excerpt: excerptAt(content, index), detail: `“${text}” — use sentence case` });
      }
    }
    return out;
  },
};

// No abbreviations: spell words out in UI copy (config → configuration, & → and).
const copyAbbreviation = {
  id: "copy-abbreviation",
  category: "copy",
  severity: "minor",
  summary: "UI copy contains an abbreviation — spell it out",
  fix: () => "Write the full word: “configuration” not “config”, “and” not “&”",
  appliesTo: outsideUiDir,
  check(content, relPath, config) {
    const abbrevs = config.copy?.abbreviations ?? [];
    const matchers = abbrevs.map((ab) =>
      /^[a-z]+$/i.test(ab)
        ? { ab, re: new RegExp(`\\b${ab}\\b`, "i") }
        : { ab, re: new RegExp(ab.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") }
    );
    const out = [];
    for (const { text, index } of extractCopy(content)) {
      const hit = matchers.find((m) => m.re.test(text));
      if (hit) {
        out.push({ line: lineOf(content, index), excerpt: excerptAt(content, index), detail: `“${text}” contains the abbreviation “${hit.ab}”` });
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------

// Config-independent rules, always active.
const baseRules = [
  divAsButton,
  rawUiElement,
  hardcodedBrandColor,
  rawHexColor,
  rawRgbColor,
  inlineStyle,
  arbitraryColorClass,
  offPaletteColor,
  cssHardcodedBrandColor,
  cssRawColor,
  cssHardcodedType,
  unapprovedColor,
  unapprovedSpacing,
  unapprovedType,
  imgNoAlt,
  clickableNonInteractive,
  iconButtonNoLabel,
  anchorNoHref,
  positiveTabindex,
  arbitraryTailwindValue,
  arbitraryTextStyle,
  longClassName,
  copySentenceCase,
  copyAbbreviation,
];

/**
 * Assemble the active rule set for a config:
 *   - one native-element rule per mappable HTML tag in nativeElementMap
 *   - one discouraged-import rule per mobile/RN primitive
 *   - one compiled rule per config.customRules entry
 *   - all config-independent base rules
 */
export function buildRules(config) {
  const nativeRules = Object.keys(config.designSystem?.nativeElementMap ?? {})
    .filter((el) => NATIVE_MAPPABLE_TAGS.has(el))
    .map((el) => nativeElementRule(el));

  const mobileRules = (config.designSystem?.discouragedComponents ?? []).map((e, i) =>
    discouragedImportRule(e, i)
  );

  const customRules = (config.customRules ?? [])
    .filter((r) => r && r.id && r.category && r.pattern)
    .map(compileCustomRule);

  return [...nativeRules, ...mobileRules, ...baseRules, ...customRules];
}

// Back-compat: a default set built from an empty design system (base rules only).
export const rules = buildRules({ designSystem: { nativeElementMap: {} } });
