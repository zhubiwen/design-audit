/** Terminal reporter. `log` is injectable so JSON-on-stdout can reroute to stderr. */

const SEV_ORDER = { critical: 0, major: 1, minor: 2, info: 3 };

/** Status glyph for the version row: ✓ up to date · ⚠ behind · ✗ missing · – not checked. */
export function versionGlyph(v) {
  if (!v) return "–";
  if (v.status === "latest" || v.status === "ahead") return "✓";
  if (v.status === "not-installed") return "✗";
  if (v.status === "unknown" || v.status === "no-package") return "–";
  return "⚠"; // behind-*
}

/** Human summary of a version-check result for the version category row. */
export function versionSummary(v, usedInCode = false) {
  if (!v || v.status === "no-package") return "no package configured (skipped)";
  if (v.status === "not-installed") {
    return usedInCode
      ? `imported but NOT INSTALLED — ${v.package} is referenced in code; run your package manager's install`
      : `NOT INSTALLED — ${v.package} is not in node_modules`;
  }
  if (v.status === "unknown") return `not checked — ${v.installed} installed, registry unreachable`;
  if (v.status === "latest") return `up to date (${v.installed})`;
  if (v.status === "ahead") return `up to date (${v.installed}, ahead of published ${v.latest})`;
  return `update available: ${v.installed} → ${v.latest} (${v.status.replace("behind-", "")} behind)`;
}

export function printConsoleReport(result, config, { verbose = false, log = console.log } = {}) {
  const C = process.stdout.isTTY
    ? { g: "\x1b[32m", y: "\x1b[33m", r: "\x1b[31m", dim: "\x1b[2m", b: "\x1b[1m", x: "\x1b[0m" }
    : { g: "", y: "", r: "", dim: "", b: "", x: "" };
  const scoreColor = (s) => (s >= config.threshold ? C.g : s >= 60 ? C.y : C.r);
  const bar = (s) => "█".repeat(Math.round(s / 5)).padEnd(20, "░");

  log(`\n${C.b}Design System Audit${C.x} ${C.dim}· ${result.filesScanned} files, ${result.linesScanned} lines${C.x}\n`);

  log(`  ${C.b}Overall  ${scoreColor(result.overall)}${String(result.overall).padStart(3)}/100  (${result.grade})${C.x}  ${C.dim}threshold ${config.threshold}${C.x}`);
  log(`  ${C.dim}each row scored /100 — ${C.g}green${C.dim} passes the threshold, ${C.y}amber${C.dim} is close, ${C.r}red${C.dim} needs work${C.x}\n`);
  const pct = (w) => `weight ${Math.round(w * 100)}%`;
  for (const [name, cat] of Object.entries(result.categories)) {
    let sub;
    if (cat.isCoverage) {
      sub = result.adoption
        ? `${result.adoption.dsUsages} DS vs ${result.adoption.rawElements} raw elements · ${pct(cat.weight)}`
        : `not measured (no component roster) · ${pct(cat.weight)}`;
    } else if (cat.isVersion) {
      sub = versionSummary(result.version, result.adoption?.dsUsages > 0) + ` · ${pct(cat.weight)}`;
    } else if (cat.isConsistency) {
      sub = result.consistency && result.consistency.score != null
        ? `${result.consistency.findings.length} one-off usage${result.consistency.findings.length === 1 ? "" : "s"} across ${result.consistency.components.length} component${result.consistency.components.length === 1 ? "" : "s"} · ${pct(cat.weight)}`
        : `not measured (too few DS-component usages) · ${pct(cat.weight)}`;
    } else {
      sub = `${cat.count} issue${cat.count === 1 ? "" : "s"} · ${pct(cat.weight)}`;
    }
    // The version row is a status, not a quantity — show a glyph, not a bar
    // (a "70%-full bar" is a confusing way to say "one minor version behind").
    let cell;
    if (cat.isVersion) {
      const g = versionGlyph(result.version);
      const gc = g === "✓" ? C.g : g === "✗" ? C.r : g === "⚠" ? C.y : C.dim;
      cell = `${gc}${g}${C.x}${" ".repeat(20)}  ${cat.score == null ? `${C.dim}  –` : `${scoreColor(cat.score)}${String(cat.score).padStart(3)}`}${C.x}`;
    } else if (cat.score == null) {
      // couldn't measure — greyed out and excluded, never a green full bar
      cell = `${C.dim}${"░".repeat(20)}   –${C.x}`;
    } else {
      cell = `${scoreColor(cat.score)}${bar(cat.score)} ${String(cat.score).padStart(3)}${C.x}`;
    }
    log(`  ${name.padEnd(14)} ${cell}  ${C.dim}${sub}${C.x}`);
  }

  printFindings(result, { verbose, log, C });
  return C;
}

function printFindings(result, { verbose, log, C }) {
  const grouped = new Map();
  for (const v of result.violations) {
    if (!grouped.has(v.ruleId)) grouped.set(v.ruleId, []);
    grouped.get(v.ruleId).push(v);
  }
  const sorted = [...grouped.entries()].sort(
    (a, b) => SEV_ORDER[a[1][0].severity] - SEV_ORDER[b[1][0].severity] || b[1].length - a[1].length
  );
  if (!sorted.length) return;

  // Group findings by category, in the summary's order, so each block lines up
  // with its summary row (e.g. components · N raw elements).
  const byCategory = new Map();
  for (const [ruleId, list] of sorted) {
    const cat = list[0].category;
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    byCategory.get(cat).push([ruleId, list]);
  }
  const detailFor = (name, cat) => {
    if (cat.isCoverage)
      return result.adoption
        ? `${result.adoption.dsUsages} DS vs ${result.adoption.rawElements} raw elements`
        : "not measured";
    if (cat.isConsistency)
      return `${cat.count} one-off usage${cat.count === 1 ? "" : "s"}`;
    return `${cat.count} issue${cat.count === 1 ? "" : "s"}`;
  };

  log(`${C.b}Findings by category${C.x}`);
  const limit = verbose ? Infinity : 3;
  for (const [name, cat] of Object.entries(result.categories)) {
    if (!byCategory.has(name)) continue;
    log(`\n${C.b}▌ ${name}${C.x}  ${C.dim}${detailFor(name, cat)}${C.x}`);
    for (const [ruleId, list] of byCategory.get(name)) {
      const { severity, summary, fix } = list[0];
      const sevColor = severity === "critical" ? C.r : severity === "major" ? C.y : C.dim;
      log(`  ${sevColor}${severity.toUpperCase().padEnd(8)}${C.x} ${C.b}${ruleId}${C.x} ×${list.length} — ${summary}`);
      if (fix) log(`  ${C.dim}fix: ${fix}${C.x}`);
      for (const v of list.slice(0, limit)) {
        log(`    ${v.file}:${v.line}  ${C.dim}${v.excerpt.slice(0, 90)}${C.x}`);
      }
      if (list.length > limit) log(`    ${C.dim}… ${list.length - limit} more (run with --verbose)${C.x}`);
    }
  }
  log("");
}
