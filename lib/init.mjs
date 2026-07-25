/**
 * `design-audit init` — inspect a repo and scaffold design-audit.config.mjs.
 *
 * Detection is heuristic on purpose: it produces a config that runs on the
 * first try, annotated so the team can correct what the heuristics got wrong.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync, statSync } from "node:fs";
import { join, relative, basename } from "node:path";

const COMPONENT_DIR_CANDIDATES = [
  "src/components/ui",
  "components/ui",
  "app/components/ui",
  "src/ui",
  "src/design-system",
  "packages/ui/src",
  "src/components",
  "components",
];

// Native HTML tags mapped to the component names design systems actually use,
// in preference order (first match wins). Design systems rarely name components
// after HTML tags — Carbon has TextInput/DataTable/Dropdown, MUI has TextField —
// so matching by tag name alone misses most of them. The alias lists bridge that.
const ELEMENT_ALIASES = {
  button: ["Button"],
  input: ["Input", "TextInput", "TextField", "FluidTextInput", "NumberInput"],
  select: ["Select", "Dropdown", "ComboBox", "Combobox", "NativeSelect"],
  textarea: ["Textarea", "TextArea"],
  label: ["Label", "FormLabel"],
  form: ["Form"],
  table: ["Table", "DataTable", "DataGrid"],
  dialog: ["Dialog", "Modal", "ComposedModal"],
};
const NATIVE_ELEMENTS = Object.keys(ELEMENT_ALIASES);

/** Which of the JS-family extensions this repo actually uses. */
function detectExtensions(root, srcDir) {
  const found = new Set();
  const roots = (Array.isArray(srcDir) ? srcDir : [srcDir]).map((d) => join(root, d === "." ? "" : d));
  let seen = 0;
  (function walk(dir, depth = 0) {
    if (depth > 5 || seen > 2000 || !existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      if (["node_modules", ".git", ".next", "dist", "build"].includes(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full, depth + 1);
      else {
        seen++;
        const m = entry.match(/\.(tsx|jsx|ts|js)$/);
        if (m) found.add("." + m[1]);
      }
    }
  })(roots[0] && roots.length === 1 ? roots[0] : root);
  // Include every JS-family extension the repo actually uses — CRA-style React
  // keeps components in plain .js, and mixed codebases are common.
  return [".tsx", ".jsx", ".ts", ".js"].filter((e) => found.has(e));
}

function detectSrcDir(root) {
  if (existsSync(join(root, "src"))) return "src";
  const roots = ["app", "pages", "components", "lib"].filter((d) => existsSync(join(root, d)));
  if (roots.length === 1) return roots[0];
  return roots.length ? roots : ".";
}

function detectComponentDir(root) {
  for (const d of COMPONENT_DIR_CANDIDATES) {
    const full = join(root, d);
    if (existsSync(full) && statSync(full).isDirectory()) return d;
  }
  return null;
}

// When the design system is EXTERNAL (--ds), the local repo has no primitives of
// its own — its components are app code to audit. Only exempt a narrow, clearly
// primitives-style folder (…/ui, design-system), never a broad "src/components"
// (that's feature code, and exempting it silently hides every finding there).
const PRIMITIVES_DIR_CANDIDATES = [
  "src/components/ui", "components/ui", "app/components/ui", "src/ui", "src/design-system", "packages/ui/src",
];
function detectLocalPrimitivesDir(root) {
  for (const d of PRIMITIVES_DIR_CANDIDATES) {
    const full = join(root, d);
    if (existsSync(full) && statSync(full).isDirectory()) return d;
  }
  return null;
}

/** Bare component names (no extension) present in a directory, lower-cased set. */
function componentNamesIn(dir) {
  const names = new Map(); // lowercase -> original
  try {
    for (const f of readdirSync(dir)) {
      const isDir = statSync(join(dir, f)).isDirectory();
      const isComponentFile = /\.(tsx|jsx|ts|js|mjs|vue|svelte)$/.test(f);
      if (!isDir && !isComponentFile) continue;
      const name = basename(f).replace(/\.(tsx|jsx|ts|js|mjs|vue|svelte)$/, "");
      if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
    }
  } catch {
    /* not a directory */
  }
  return names;
}

/**
 * Map native HTML tags to DS components found in componentDir, using the alias
 * table so tag-agnostic names (TextInput, DataTable, Dropdown) still map. First
 * matching alias per tag wins.
 *
 * @param importPathFor (componentName) => import specifier for the fix message.
 */
function detectComponentMap(root, componentDir, importPathFor) {
  if (!componentDir) return {};
  const present = componentNamesIn(join(root, componentDir));
  const map = {};
  for (const [el, aliases] of Object.entries(ELEMENT_ALIASES)) {
    for (const alias of aliases) {
      // exact alias, or the pluralized native tag (button.tsx / buttons.tsx)
      const hit = present.get(alias.toLowerCase()) ?? present.get(el) ?? present.get(el + "s");
      if (hit) {
        const component = hit.charAt(0).toUpperCase() + hit.slice(1);
        map[el] = { component, importPath: importPathFor(hit) };
        break;
      }
    }
  }
  return map;
}

/**
 * Locate the directory holding component folders/files inside a package-shaped
 * design system. Checks common build layouts (lib/components, es/components…),
 * treating a directory as the component root when several alias names appear.
 */
function detectPackageComponentRoot(dsRoot) {
  const candidates = [
    ".", "src", "lib", "components", "src/components", "lib/components",
    "es/components", "dist/components", "dist", "es",
  ];
  const allAliases = new Set(
    Object.entries(ELEMENT_ALIASES).flatMap(([el, a]) => [el, ...a.map((x) => x.toLowerCase())])
  );
  for (const sub of candidates) {
    const present = componentNamesIn(join(dsRoot, sub));
    const hits = [...present.keys()].filter((n) => allAliases.has(n)).length;
    if (hits >= 2) return sub;
  }
  return null;
}

/**
 * Pull brand colors out of token sources, in the formats design systems
 * actually use:
 *   - CSS custom properties     --brand: #367c2b;
 *   - SCSS / Less variables      $brand: #367c2b;  @brand: #367c2b;
 *   - JS/TS token objects        brand: "#367c2b",  brand = '#367c2b'
 * Only definitions that ASSIGN a hex to a name are captured (a bare hex in
 * markup is a usage, not a token). Returns { hex: tokenName }.
 */
function detectBrandHex(root) {
  const tokens = {};
  const files = [];
  (function walk(dir, depth = 0) {
    if (depth > 5 || !existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      if (["node_modules", ".git", ".next", "dist", "build", "out", "coverage"].includes(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full, depth + 1);
      else if (/\.(css|scss|sass|less|js|ts|mjs|cjs|json)$/.test(entry)) files.push(full);
    }
  })(root);

  // name-assignment → hex, across the supported token formats
  const patterns = [
    /(?:^|[;{\s])--([\w-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\b/g, // CSS custom property
    /(?:^|[;{\s])[$@]([\w-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\b/g, // SCSS $ / Less @
    /["']?([\w-]+)["']?\s*[:=]\s*["'](#[0-9a-fA-F]{3,8})["']/g, // JS/TS/JSON object or assignment
  ];
  const CAP = 600; // full design-system palettes (Carbon ~200) — trim by hand if noisy
  // Normalize #abc → #aabbcc; skip pure white/black (flagging every neutral as a
  // "brand color" is pure noise — those stay ordinary raw-color findings).
  const normHex = (h) => (/^#[0-9a-f]{3}$/.test(h) ? "#" + h.slice(1).split("").map((c) => c + c).join("") : h);
  const NEUTRALS = new Set(["#ffffff", "#000000"]);
  for (const file of files) {
    if (Object.keys(tokens).length >= CAP) break;
    let content;
    try {
      content = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const re of patterns) {
      for (const m of content.matchAll(re)) {
        const hex = normHex(m[2].toLowerCase());
        const name = m[1].replace(/^color[-_]?/i, "");
        if (NEUTRALS.has(hex)) continue;
        if (!(hex in tokens) && Object.keys(tokens).length < CAP) tokens[hex] = name;
      }
    }
  }
  return tokens;
}

/**
 * Best-effort approved SPACING / FONT-SIZE / FONT-WEIGHT scales.
 *
 * Unlike colors, spacing/type literals in app code are usually the *violations*
 * — so we only scan token-DEFINITION sources (the design system + the repo's
 * theme dirs), matching named scale tokens (`--space-2: 8px`, `$gap: 16px`,
 * `fontSize: "1rem"`) and MUI's base `spacing: 8` unit (expanded to a scale).
 * @param sources absolute dir paths to scan
 */
function detectScales(sources) {
  const files = [];
  for (const src of sources) {
    (function walk(dir, depth = 0) {
      if (depth > 6 || !existsSync(dir)) return;
      let entries;
      try {
        entries = readdirSync(dir);
      } catch {
        return;
      }
      for (const entry of entries) {
        if (["node_modules", ".git", ".next", "dist", "build", "out"].includes(entry)) continue;
        const full = join(dir, entry);
        let isDir = false;
        try {
          isDir = statSync(full).isDirectory();
        } catch {
          continue;
        }
        if (isDir) walk(full, depth + 1);
        else if (/\.(css|scss|sass|less|js|ts|mjs|cjs|json)$/.test(entry)) files.push(full);
      }
    })(src);
  }

  const LEN = "\\d*\\.?\\d+(?:px|rem|em)";
  const spacingRes = [
    new RegExp(`(?:--|[$@])(?:spac|space|gap|inset)[\\w-]*\\s*:\\s*(${LEN})`, "gi"),
    new RegExp(`\\b(?:spacing|space|gap)[\\w]*\\s*[:=]\\s*['"]?(${LEN})['"]?`, "gi"),
  ];
  const sizeRes = [
    new RegExp(`font-?size[\\w-]*\\s*:\\s*['"]?(${LEN})`, "gi"),
    new RegExp(`(?:--|[$@])font-size[\\w-]*\\s*:\\s*(${LEN})`, "gi"),
  ];
  const weightRes = [/font-?weight[\w-]*\s*:\s*['"]?([1-9]00)['"]?/gi];
  const familyRe = /font-?family[\w-]*\s*:\s*([^;{}\n]+)/gi;
  const muiBase = /\bspacing\s*:\s*(\d{1,2})\b/; // MUI createTheme base unit
  const GENERIC = new Set([
    "sans-serif", "serif", "monospace", "cursive", "fantasy", "system-ui", "ui-sans-serif",
    "ui-serif", "ui-monospace", "ui-rounded", "-apple-system", "blinkmacsystemfont",
    "inherit", "initial", "unset", "revert", "var", "theme",
  ]);
  const primaryFamily = (v) => v.split(",")[0].replace(/['"`]/g, "").replace(/[;{}].*$/, "").trim();

  const spacing = new Set();
  const sizes = new Set();
  const weights = new Set();
  const families = new Set();
  const norm0 = (v) => (/^0(?:px|rem|em)$/.test(v) ? "0" : v);
  for (const file of files) {
    let c;
    try {
      c = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const re of spacingRes) for (const m of c.matchAll(re)) spacing.add(norm0(m[1].toLowerCase()));
    for (const re of sizeRes) for (const m of c.matchAll(re)) sizes.add(m[1].toLowerCase());
    for (const re of weightRes) for (const m of c.matchAll(re)) weights.add(m[1]);
    for (const m of c.matchAll(familyRe)) {
      const fam = primaryFamily(m[1]);
      if (fam && !GENERIC.has(fam.toLowerCase()) && fam.length <= 40) families.add(fam);
    }
    const mb = c.match(muiBase);
    if (mb) {
      const b = +mb[1];
      if (b >= 2 && b <= 16) for (const n of [0, 1, 2, 3, 4, 5, 6, 8, 10, 12]) spacing.add(n === 0 ? "0" : `${n * b}px`);
    }
  }
  // Sort by an approximate px value so px and rem interleave sensibly.
  const px = (v) => (/(rem|em)$/.test(v) ? parseFloat(v) * 16 : parseFloat(v) || 0);
  const clean = (set, cap) => [...set].sort((a, b) => px(a) - px(b)).slice(0, cap);
  return {
    approvedSpacing: clean(spacing, 40),
    approvedFontSizes: clean(sizes, 30),
    approvedFontWeights: [...weights].sort((a, b) => +a - +b),
    approvedFontFamilies: [...families].slice(0, 12),
  };
}

/**
 * Token-definition directories to exclude from scanning — a theme/palette/tokens
 * folder legitimately holds raw hex (it DEFINES the tokens), so scanning it just
 * flags the tokens as "hardcoded". Returns repo-relative path substrings.
 */
function detectExcludes(root, srcDir) {
  const found = new Set();
  const roots = (Array.isArray(srcDir) ? srcDir : [srcDir]).map((d) => join(root, d === "." ? "" : d));
  (function walk(dir, depth = 0) {
    if (depth > 5 || !existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      if (["node_modules", ".git", ".next", "dist", "build"].includes(entry)) continue;
      const full = join(dir, entry);
      let isDir = false;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        if (/^(theme|themes|palette|palettes|tokens|design-tokens|colorschemes?)$/i.test(entry)) {
          found.add(relative(root, full).split("\\").join("/"));
        } else walk(full, depth + 1);
      }
    }
  })(roots[0] && roots.length === 1 ? roots[0] : root);
  return [...found];
}

/** Every design-system component name (capitalized), for the adoption metric. */
function detectAllComponents(root, componentDir) {
  if (!componentDir) return [];
  const present = componentNamesIn(join(root, componentDir));
  return [...present.values()]
    .filter((n) => /^[A-Z]/.test(n) && n !== "index") // component-cased only
    .sort();
}

/** Guess the import alias for the component dir from tsconfig paths. */
function detectImportAlias(root, componentDir) {
  if (!componentDir) return "@/components/ui";
  try {
    const ts = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8").replace(/\/\/[^\n"]*$/gm, ""));
    const paths = ts.compilerOptions?.paths ?? {};
    for (const [alias, targets] of Object.entries(paths)) {
      const target = String(targets[0] ?? "").replace(/^\.\//, "").replace(/\/\*$/, "");
      const cleanAlias = alias.replace(/\/\*$/, "");
      if (target && componentDir.startsWith(target)) {
        return cleanAlias + componentDir.slice(target.length);
      }
    }
  } catch {
    /* no tsconfig or unparseable — fall through */
  }
  return "./" + componentDir;
}

/** npm package name of an external design-system repo, for import paths. */
function packageName(dsRoot) {
  try {
    return JSON.parse(readFileSync(join(dsRoot, "package.json"), "utf8")).name ?? basename(dsRoot);
  } catch {
    return basename(dsRoot);
  }
}

/**
 * @param root   the repo being audited (srcDir comes from here)
 * @param dsRoot optional separate design-system repo (components + tokens come
 *               from here; componentDir stays null since the audited repo has
 *               no primitives of its own to exempt)
 */
/** Which stylesheet extensions the repo uses (for token scanning). */
function detectStyleExtensions(root, srcDir) {
  const found = new Set();
  const roots = (Array.isArray(srcDir) ? srcDir : [srcDir]).map((d) => join(root, d === "." ? "" : d));
  let seen = 0;
  (function walk(dir, depth = 0) {
    if (depth > 5 || seen > 2000 || !existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      if (["node_modules", ".git", ".next", "dist", "build"].includes(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full, depth + 1);
      else {
        seen++;
        const m = entry.match(/\.(css|scss|sass|less)$/);
        if (m) found.add("." + m[1]);
      }
    }
  })(roots[0] && roots.length === 1 ? roots[0] : root);
  return [".css", ".scss", ".sass", ".less"].filter((e) => found.has(e));
}

export function detect(root, dsRoot = null) {
  const srcDir = detectSrcDir(root);
  const extensions = detectExtensions(root, srcDir);
  const styleExtensions = detectStyleExtensions(root, srcDir);
  const exclude = detectExcludes(root, srcDir);
  const dsRoots = dsRoot == null ? [] : Array.isArray(dsRoot) ? dsRoot : [dsRoot];
  // Scale tokens come from definition sources only: the design system + the
  // repo's own theme/token dirs (the excluded ones), never app code at large.
  const scaleSources = [...dsRoots, ...exclude.map((e) => join(root, e))];
  const scales = detectScales(scaleSources);
  if (dsRoots.length) {
    // Merge detection across every --ds source: a component map / roster entry
    // from an earlier source wins; brand colors union. This is what lets you
    // take components from one package and colors from another.
    const nativeElementMap = {};
    const componentsSet = new Set();
    const brandHex = { ...detectBrandHex(root) };
    let pkgName = null;
    for (const ds of dsRoots) {
      const dsComponentDir = detectComponentDir(ds) ?? detectPackageComponentRoot(ds);
      const pkg = packageName(ds); // named imports from the package root
      if (!pkgName) pkgName = pkg; // first source = the design-system package
      const map = detectComponentMap(ds, dsComponentDir, () => pkg);
      for (const [el, m] of Object.entries(map)) if (!nativeElementMap[el]) nativeElementMap[el] = m;
      for (const c of detectAllComponents(ds, dsComponentDir)) componentsSet.add(c);
      Object.assign(brandHex, detectBrandHex(ds)); // later sources fill gaps
    }
    return {
      srcDir,
      extensions,
      styleExtensions,
      exclude,
      package: pkgName, // for the version check
      componentDir: detectLocalPrimitivesDir(root), // only a narrow local ui/ dir, not app code
      nativeElementMap,
      components: [...componentsSet].sort(),
      brandHex,
      ...scales,
      dsRoot: dsRoots,
    };
  }
  const componentDir = detectComponentDir(root);
  const importAlias = detectImportAlias(root, componentDir);
  // Local primitives use subpath imports (`@/components/ui/button`).
  return {
    srcDir,
    extensions,
    styleExtensions,
    exclude,
    package: null, // local design system — no npm package to version-check
    componentDir,
    nativeElementMap: detectComponentMap(root, componentDir, (name) => `${importAlias}/${name}`),
    components: detectAllComponents(root, componentDir),
    brandHex: detectBrandHex(root),
    ...scales,
    dsRoot: null,
  };
}

export function scaffoldConfig(root, { force = false, dsRoot = null } = {}) {
  const outPath = join(root, "design-audit.config.mjs");
  if (existsSync(outPath) && !force) {
    throw new Error(`${relative(process.cwd(), outPath) || outPath} already exists (use --force to overwrite).`);
  }
  const d = detect(root, dsRoot);

  const mapLines = Object.entries(d.nativeElementMap)
    .map(([el, m]) => `      ${el}: { component: ${JSON.stringify(m.component)}, importPath: ${JSON.stringify(m.importPath)} },`)
    .join("\n");
  const hexLines = Object.entries(d.brandHex)
    .map(([hex, name]) => `      ${JSON.stringify(hex)}: ${JSON.stringify(name)},`)
    .join("\n");
  // Approved palette = detected token colors + universal neutrals.
  const approvedColors = [...new Set([...Object.keys(d.brandHex), "#ffffff", "#000000"])];
  // Wrap the (potentially long) component roster to keep the file readable.
  const compList = (d.components ?? []).map((c) => JSON.stringify(c));
  const compLines = [];
  for (let i = 0; i < compList.length; i += 8) compLines.push("      " + compList.slice(i, i + 8).join(", ") + ",");

  const dsSources = Array.isArray(d.dsRoot) ? d.dsRoot : d.dsRoot ? [d.dsRoot] : [];
  const content = `/**
 * Design-system audit configuration — generated by \`design-audit init\`.${
   dsSources.length ? `\n * Design system detected from ${dsSources.length} source(s).` : ""
 }
 * The detected values below are heuristic starting points; correct anything
 * that doesn't match how your design system actually works.
 */
export default {
  srcDir: ${JSON.stringify(d.srcDir)},
  extensions: ${JSON.stringify(d.extensions.length ? d.extensions : [".tsx", ".jsx"])},
  styleExtensions: ${JSON.stringify(d.styleExtensions)}, // stylesheets scanned for hardcoded colors
  // Path substrings skipped entirely — token/theme DEFINITION files hold raw hex
  // legitimately (that's where tokens live), so scanning them is noise.
  exclude: ${JSON.stringify(d.exclude ?? [])},

  designSystem: {
    // npm package of the design system — read from node_modules for the version
    // check (installed vs latest on the registry).
    package: ${JSON.stringify(d.package ?? null)},
    // Primitives here may legitimately use native elements.
    componentDir: ${JSON.stringify(d.componentDir)},
    // Native elements that have a design-system equivalent. Detected from
    // filenames in componentDir — add the ones detection missed.
    nativeElementMap: {
${mapLines || "      // button: { component: \"Button\", importPath: \"@/components/ui/button\" },"}
    },
    // Full component roster (${compList.length} detected), used for the component-coverage (adoption)
    // metric: how much of your UI is built from the design system.
    components: [
${compLines.join("\n") || "      // \"Button\", \"Card\", …"}
    ],
  },

  tokens: {
    // Colors that already exist as tokens (detected from CSS custom properties,
    // SCSS/Less vars, and JS token objects). Hardcoding one is a critical
    // violation. Add brand colors by hand if your palette lives elsewhere.
    brandHex: {
${hexLines || "      // \"#367c2b\": \"green-700\","}
    },
    // Tailwind color families your system sanctions; null disables the check.
    allowedColorFamilies: null,
    // APPROVED SETS — when non-empty, a literal is flagged only if it is NOT in
    // the set (off-palette / off-scale). approvedColors is auto-filled from the
    // detected palette; fill spacing/type from your design system's scale.
    approvedColors: ${JSON.stringify(approvedColors)},
    approvedSpacing: ${JSON.stringify(d.approvedSpacing ?? [])}, // e.g. ["0","4px","8px","16px","24px"] — review/fill from your scale
    approvedFontSizes: ${JSON.stringify(d.approvedFontSizes ?? [])}, // e.g. ["0.875rem","1rem","1.25rem","2rem"]
    approvedFontWeights: ${JSON.stringify(d.approvedFontWeights ?? [])}, // e.g. ["400","500","600","700"]
    approvedFontFamilies: ${JSON.stringify(d.approvedFontFamilies ?? [])}, // primary family names, e.g. ["Inter","Roboto Mono"]
    // An approved value hardcoded as a literal still isn't a token reference —
    // flag it too, at lower severity. Set false to allow approved literals.
    flagHardcodedApproved: true,
  },

  scoring: {
    // "adoption" (how much of the UI is on the design system) is the headline,
    // Five checks: standard components used (components = coverage %), standard
    // tokens (tokens), DS components used the SAME way (consistency), correct UI
    // copy (copy), latest library (version). accessibility/tailwind rules also
    // exist — add those categories (re-summing to 1) to switch them on.
    categoryWeights: { components: 0.35, tokens: 0.25, consistency: 0.15, copy: 0.1, version: 0.15 },
    severityPoints: { critical: 5, major: 3, minor: 1, info: 0.25 },
    tolerancePerKloc: 25, // weighted points per 1000 lines that zero a category
  },

  copy: {
    // UI-copy abbreviations to flag (whole-word, case-insensitive). Edit to taste.
    abbreviations: ["config", "info", "msg", "btn", "img", "qty", "addr", "num", "params", "prefs", "calc", "dept", "org", "repo", "auth", "pwd", "usr", "e.g.", "i.e.", "etc.", "vs", "&"],
  },

  consistency: {
    minUsages: 3, // a DS component needs ≥ this many usages before it's judged
    ignoreProps: [], // extra props to ignore in the usage signature
  },

  threshold: 80,
};
`;
  writeFileSync(outPath, content);
  return { outPath, detected: d };
}
