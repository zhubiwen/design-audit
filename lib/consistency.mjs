/**
 * Consistency analysis: is each design-system component used the *same way*
 * across the repo? We collect every DS-component usage, reduce it to a
 * "styling/config signature" (the set of styling-relevant props), and flag
 * one-off usages that diverge from how the component is used everywhere else.
 *
 * Rationale: two <Button variant="text"> and <Button variant="contained"> are
 * consistent (same prop *names*), but a lone <Button sx={{…}}> or
 * <Button className="…"> among plain ones is an ad-hoc customization — the kind
 * of drift this catches. Prop *values* are intentionally ignored so legitimate
 * variants don't read as inconsistency.
 */
import { dsSourcePrefixes, dsImportedNames, isDsUsage } from "./imports.mjs";

const lineOf = (content, index) => {
  let line = 1;
  for (let i = 0; i < index; i++) if (content[i] === "\n") line++;
  return line;
};

// Props that legitimately vary usage-to-usage and shouldn't count toward the
// signature: behavior/identity, ARIA/data, and event handlers.
const DEFAULT_IGNORE = new Set([
  "key", "ref", "id", "name", "type", "value", "htmlfor", "for", "placeholder",
  "role", "tabindex", "disabled", "required", "checked", "readonly", "autofocus",
  "defaultvalue", "defaultchecked", "href", "to", "target", "rel", "title", "alt",
]);

function makeIgnore(extra) {
  const set = new Set([...DEFAULT_IGNORE, ...(extra ?? []).map((p) => p.toLowerCase())]);
  return (prop) => {
    const p = prop.toLowerCase();
    return set.has(p) || /^(on[a-z]|aria-|data-)/.test(p);
  };
}

// From a '<' at openIdx, scan to the matching '>' respecting braces/parens and
// quotes (so `onClick={() => x}` doesn't end the tag early). Returns the raw
// attribute text between the component name and the closing '>'.
function tagAttrs(content, openIdx) {
  let i = openIdx + 1;
  while (i < content.length && /[A-Za-z0-9.]/.test(content[i])) i++; // component name
  const start = i;
  let depth = 0;
  let quote = null;
  for (; i < content.length; i++) {
    const ch = content[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{" || ch === "(") depth++;
    else if (ch === "}" || ch === ")") depth--;
    else if (ch === ">" && depth <= 0) break;
    if (i - openIdx > 4000) break; // safety
  }
  return content.slice(start, i);
}

/** Styling/config signature: sorted, de-duped prop names minus the ignore set. */
function signatureOf(attrs, ignore) {
  const props = new Set();
  for (const m of attrs.matchAll(/(?:^|[\s{])([A-Za-z][\w-]*)\s*=/g)) {
    if (!ignore(m[1])) props.add(m[1]);
  }
  return [...props].sort().join(",") || "(no styling props)";
}

/**
 * @param scriptFiles [{ rel, content }]
 * @returns { score, totalUsages, components:[{name,usages,patterns,dominant,consistency}], findings }
 */
export function analyzeConsistency(scriptFiles, config) {
  const minUsages = config.consistency?.minUsages ?? 3;
  const ignore = makeIgnore(config.consistency?.ignoreProps);
  const prefixes = dsSourcePrefixes(config);
  const importAware = prefixes.length > 0;
  const roster = new Set([
    ...(config.designSystem?.components ?? []),
    ...Object.values(config.designSystem?.nativeElementMap ?? {}).map((m) => m.component),
  ]);

  const byComponent = new Map(); // name -> [{ rel, line, sig }]
  for (const { rel, content } of scriptFiles) {
    const imported = importAware ? dsImportedNames(content, prefixes) : null;
    for (const m of content.matchAll(/<([A-Z][A-Za-z0-9.]*)(?=[\s/>])/g)) {
      const name = m[1];
      const isDs = importAware ? isDsUsage(name, imported) : roster.has(name);
      if (!isDs) continue;
      const sig = signatureOf(tagAttrs(content, m.index), ignore);
      if (!byComponent.has(name)) byComponent.set(name, []);
      byComponent.get(name).push({ rel, line: lineOf(content, m.index), sig });
    }
  }

  const components = [];
  const findings = [];
  let total = 0;
  let consistent = 0;
  for (const [name, uses] of byComponent) {
    if (uses.length < minUsages) continue;
    const groups = new Map();
    for (const u of uses) {
      if (!groups.has(u.sig)) groups.set(u.sig, []);
      groups.get(u.sig).push(u);
    }
    const ranked = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
    const dominant = ranked[0][0];
    // "consistent" = usages sharing a signature with at least one other usage.
    const shared = [...groups.values()].filter((g) => g.length >= 2).reduce((s, g) => s + g.length, 0);
    total += uses.length;
    consistent += shared;
    components.push({
      name,
      usages: uses.length,
      patterns: groups.size,
      dominant,
      consistency: Math.round((100 * shared) / uses.length),
    });
    // Flag one-off usages (a signature used exactly once) as the divergent ones.
    for (const [sig, g] of groups) {
      if (g.length !== 1) continue;
      const u = g[0];
      findings.push({
        file: u.rel,
        line: u.line,
        component: name,
        sig,
        dominant,
        detail: `<${name}> here uses a one-off prop set [${sig}]; most usages use [${dominant}]`,
      });
    }
  }

  return {
    score: total ? Math.round((100 * consistent) / total) : null,
    totalUsages: total,
    components: components.sort((a, b) => b.usages - a.usages),
    findings,
  };
}
