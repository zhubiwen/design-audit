/**
 * Core engine: walk the repo, run every rule, compute weighted scores.
 * Pure — no CLI concerns, no I/O beyond reading source files.
 */
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, extname } from "node:path";
import { buildRules, RAW_UI_ELEMENTS } from "./rules.mjs";
import { checkVersion } from "./version-check.mjs";
import { dsSourcePrefixes, dsImportedNames, isDsUsage } from "./imports.mjs";
import { analyzeConsistency } from "./consistency.mjs";

function walk(dir, repoRoot, config, exts, files = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const rel = relative(repoRoot, full).split("\\").join("/");
    if (config.skipDirs.some((d) => rel === d || rel.startsWith(d + "/") || entry === d)) continue;
    if (config.exclude?.some((e) => rel.includes(e))) continue; // token-definition files etc.
    if (statSync(full).isDirectory()) walk(full, repoRoot, config, exts, files);
    else if (exts.includes(extname(entry))) files.push(full);
  }
  return files;
}

export function runAudit(config, repoRoot, options = {}) {
  const roots = (Array.isArray(config.srcDir) ? config.srcDir : [config.srcDir])
    .map((d) => join(repoRoot, d))
    .filter((d) => existsSync(d));
  if (roots.length === 0) {
    throw new Error(
      `No source root found (looked for ${JSON.stringify(config.srcDir)} under ${repoRoot}). Set "srcDir" in design-audit.config.mjs.`
    );
  }

  // Only run rules whose category is weighted in this config — so a config that
  // weights just { adoption: 1 } runs only the adoption checks, nothing else.
  const weightedCategories = new Set(Object.keys(config.scoring.categoryWeights));
  const rules = buildRules(config).filter((r) => weightedCategories.has(r.category));
  const scriptExts = config.extensions;
  const styleExts = config.styleExtensions ?? [];
  const allExts = [...new Set([...scriptExts, ...styleExts])];
  const files = [...new Set(roots.flatMap((r) => walk(r, repoRoot, config, allExts)))];
  let totalLines = 0;
  const violations = [];

  // Adoption metric. Prefer import-aware counting: a <Button> only counts as a
  // DS usage when Button is actually imported from the design system. Falls back
  // to matching the component-name roster when no import sources are known.
  const dsPrefixes = dsSourcePrefixes(config);
  const importAware = dsPrefixes.length > 0;
  const dsComponentSet = new Set([
    ...(config.designSystem?.components ?? []),
    ...Object.values(config.designSystem?.nativeElementMap ?? {}).map((m) => m.component),
  ]);
  const canCount = importAware || dsComponentSet.size > 0;
  // Raw semantic/interactive HTML elements — the "hand-rolled" denominator.
  // Shared with the raw-ui-element rule so the count and the findings agree.
  const RAW_UI = new RegExp(`<(?:${RAW_UI_ELEMENTS.join("|")})(?=[\\s/>])`, "g");
  const adoption = { dsUsages: 0, rawElements: 0 };
  const scriptFiles = []; // { rel, content } — for the cross-file consistency analysis

  for (const file of files) {
    const rel = relative(repoRoot, file).split("\\").join("/");
    const content = readFileSync(file, "utf8");
    totalLines += content.split("\n").length;
    const kind = styleExts.includes(extname(file)) ? "style" : "script";
    if (kind === "script") scriptFiles.push({ rel, content });
    // Skip the primitives dir for adoption too, so the count matches the
    // raw-ui-element findings (which also skip it).
    const uiDir = config.designSystem?.componentDir;
    const inPrimitives = uiDir ? rel === uiDir || rel.startsWith(uiDir.replace(/\/$/, "") + "/") : false;
    if (kind === "script" && canCount && !inPrimitives) {
      const imported = importAware ? dsImportedNames(content, dsPrefixes) : null;
      for (const m of content.matchAll(/<([A-Z][A-Za-z0-9.]*)(?=[\s/>])/g)) {
        const isDs = importAware ? isDsUsage(m[1], imported) : dsComponentSet.has(m[1]);
        if (isDs) adoption.dsUsages++;
      }
      adoption.rawElements += (content.match(RAW_UI) ?? []).length;
    }
    for (const rule of rules) {
      const scope = rule.scope ?? "script";
      if (scope !== "any" && scope !== kind) continue;
      if (!rule.appliesTo(rel, config)) continue;
      for (const v of rule.check(content, rel, config)) {
        violations.push({
          ruleId: rule.id,
          category: rule.category,
          severity: v.severity ?? rule.severity, // a rule may override severity per finding
          summary: rule.summary,
          fix: rule.fix ? rule.fix(config) : "",
          file: rel,
          line: v.line,
          excerpt: v.excerpt,
          detail: v.detail ?? "",
        });
      }
    }
  }

  const { categoryWeights, severityPoints, tolerancePerKloc } = config.scoring;
  const kloc = Math.max(totalLines / 1000, 0.1);

  // Component coverage — computed first so it can score the "components" category.
  const adoptionDenom = adoption.dsUsages + adoption.rawElements;
  const adoptionResult = canCount
    ? {
        dsUsages: adoption.dsUsages,
        rawElements: adoption.rawElements,
        // % of UI-bearing elements that come from the design system
        coverage: adoptionDenom ? Math.round((100 * adoption.dsUsages) / adoptionDenom) : null,
        importAware,
      }
    : null;

  // Version check — only when the category is weighted (avoids a needless
  // registry call otherwise). Best-effort; --no-version-check disables the fetch.
  const versionResult =
    "version" in categoryWeights
      ? checkVersion(repoRoot, config.designSystem?.package, { fetch: options.versionCheck !== false })
      : null;

  // Consistency — cross-file: is each DS component used the same way everywhere?
  // Only when the category is weighted. Findings join the violation list so they
  // render like any other; the score is a ratio (special-cased below).
  const consistencyResult =
    "consistency" in categoryWeights ? analyzeConsistency(scriptFiles, config) : null;
  if (consistencyResult) {
    for (const f of consistencyResult.findings) {
      violations.push({
        ruleId: "inconsistent-component-usage",
        category: "consistency",
        severity: "minor",
        summary: "Design-system component used inconsistently across the repo",
        fix: "Align this usage with how the component is used elsewhere",
        file: f.file,
        line: f.line,
        excerpt: `<${f.component}>`,
        detail: f.detail,
      });
    }
  }

  const categories = {};
  for (const cat of Object.keys(categoryWeights)) categories[cat] = { points: 0, count: 0, score: 100 };
  for (const v of violations) {
    const cat = categories[v.category];
    if (!cat) continue; // rule category not weighted in this repo's config
    cat.points += severityPoints[v.severity] ?? 1;
    cat.count += 1;
  }
  for (const [name, cat] of Object.entries(categories)) {
    if (name === "components") {
      // Coverage-based, not violation-density. Null (unmeasurable) → no penalty.
      cat.score = adoptionResult?.coverage ?? 100;
      cat.count = adoptionResult ? adoptionResult.rawElements : 0;
      cat.isCoverage = true;
    } else if (name === "version") {
      cat.score = versionResult ? versionResult.score : null; // null = offline/no-package → excluded below
      cat.isVersion = true;
    } else if (name === "consistency") {
      // Ratio: % of DS-component usages that follow a shared pattern. Null (too
      // few usages to judge) → excluded from the overall, no penalty.
      cat.score = consistencyResult?.score ?? null;
      cat.count = consistencyResult?.findings.length ?? 0;
      cat.isConsistency = true;
    } else {
      cat.score = Math.max(0, Math.round(100 - (100 * cat.points / kloc) / tolerancePerKloc));
    }
  }
  // Weighted average over categories with a real score; a null score (something
  // that couldn't be measured, e.g. version offline) is excluded and the
  // remaining weights are renormalized — it neither helps nor hurts.
  let wsum = 0;
  let scoreSum = 0;
  for (const [name, w] of Object.entries(categoryWeights)) {
    if (categories[name].score == null) continue;
    wsum += w;
    scoreSum += categories[name].score * w;
  }
  const overall = wsum ? Math.round(scoreSum / wsum) : 100;
  const grade = overall >= 90 ? "A" : overall >= 80 ? "B" : overall >= 70 ? "C" : overall >= 60 ? "D" : "F";

  const byRule = {};
  for (const v of violations) byRule[v.ruleId] = (byRule[v.ruleId] ?? 0) + 1;

  return {
    generatedAt: new Date().toISOString(),
    filesScanned: files.length,
    linesScanned: totalLines,
    overall,
    grade,
    threshold: config.threshold,
    adoption: adoptionResult,
    version: versionResult,
    consistency: consistencyResult,
    categories: Object.fromEntries(
      Object.entries(categories).map(([name, c]) => [name, { ...c, weight: categoryWeights[name] }])
    ),
    ruleCounts: byRule,
    regressions: [], // filled in by the CLI when a baseline exists
    violations,
  };
}
