/**
 * Import-aware design-system usage detection.
 *
 * The adoption count must only credit a `<Button>` when Button is actually
 * imported from the design system — otherwise a local component that happens to
 * share a name with a DS component (Button, Link, Grid…) inflates coverage, and
 * a repo that doesn't use the DS at all can still score above zero.
 */

/**
 * The import specifiers that count as "the design system": the configured
 * package, every mapped importPath (and its parent dir, so subpath imports
 * match), and any user-provided extras. Returns a de-duped array of prefixes.
 */
export function dsSourcePrefixes(config) {
  const out = new Set();
  const pkg = config.designSystem?.package;
  if (pkg) out.add(pkg);
  for (const m of Object.values(config.designSystem?.nativeElementMap ?? {})) {
    if (!m.importPath) continue;
    out.add(m.importPath);
    const slash = m.importPath.lastIndexOf("/");
    if (slash > 0) out.add(m.importPath.slice(0, slash));
  }
  for (const s of config.designSystem?.importSources ?? []) out.add(s);
  return [...out];
}

function isDsSource(source, prefixes) {
  return prefixes.some((p) => source === p || source.startsWith(p + "/"));
}

/**
 * Names imported from a design-system source in this file. Handles default,
 * named (with `as`), and namespace (`* as X`) imports. A namespace import is
 * recorded as "X.*" so `<X.Button>` can be matched.
 */
export function dsImportedNames(content, prefixes) {
  const names = new Set();
  if (!prefixes.length) return names;
  const re = /import\s+([\s\S]+?)\s+from\s*["']([^"']+)["']/g;
  for (const m of content.matchAll(re)) {
    if (!isDsSource(m[2], prefixes)) continue;
    const clause = m[1].trim();

    const ns = clause.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)/);
    if (ns) {
      names.add(ns[1] + ".*");
      continue;
    }
    // default import (anything before the first `{`)
    const beforeBrace = clause.split("{")[0].replace(/,\s*$/, "").trim();
    if (beforeBrace && /^[A-Za-z_$][\w$]*$/.test(beforeBrace)) names.add(beforeBrace);
    // named imports
    const braced = clause.match(/\{([^}]*)\}/);
    if (braced) {
      for (const part of braced[1].split(",")) {
        const p = part.trim();
        if (!p) continue;
        const as = p.match(/\bas\s+([A-Za-z_$][\w$]*)/);
        const plain = p.match(/^([A-Za-z_$][\w$]*)/);
        if (as) names.add(as[1]);
        else if (plain) names.add(plain[1]);
      }
    }
  }
  return names;
}

/** Does a JSX tag name refer to a DS-imported component in this file? */
export function isDsUsage(tag, importedNames) {
  if (importedNames.has(tag)) return true;
  const dot = tag.indexOf(".");
  return dot > 0 && importedNames.has(tag.slice(0, dot) + ".*");
}
