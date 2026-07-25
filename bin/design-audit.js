#!/usr/bin/env node
/**
 * design-audit — audit a frontend codebase against its design system.
 *
 *   design-audit [path]                audit repo at path (default: cwd)
 *   design-audit init [path]           scaffold design-audit.config.mjs
 *   design-audit tokens [path]         print the approved token sets from config
 *
 * Options:
 *   --config <file>      explicit config path (default: walk up from path)
 *   --check              exit 1 on failure (CI gate)
 *   --json <file|->      write JSON result ("-" = stdout, report moves to stderr)
 *   --html <file>        write self-contained HTML report
 *   --threshold <n>      override the config threshold
 *   --update-baseline    accept current violations as known debt
 *   --no-baseline        ignore an existing baseline (pure threshold mode)
 *   --verbose            list every violation
 *   --no-version-check   skip the npm-registry lookup for the version category
 *   --force              (init) overwrite an existing config
 *   --ds <path|pkg>      (init) detect components/tokens from a separate
 *                        design-system source: a local path, or an npm package
 *                        name fetched from the public registry (@mui/material)
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { loadConfig, BASELINE_NAME } from "../lib/config.mjs";
import { runAudit } from "../lib/scan.mjs";
import { printConsoleReport } from "../lib/report-console.mjs";
import { renderHtml } from "../lib/report-html.mjs";
import { scaffoldConfig } from "../lib/init.mjs";
import { fetchPackage, looksLikeNpmSpec } from "../lib/fetch-ds.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : null;
};
// All values for a repeatable option (e.g. --ds a --ds b).
const opts = (name) =>
  args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
// positional args = anything not a flag and not a flag's value. A value index is
// any slot immediately after one of these option flags (all occurrences).
const VALUE_FLAGS = new Set(["--config", "--json", "--html", "--threshold", "--ds"]);
const optionValueIdx = new Set(
  args.flatMap((a, i) => (VALUE_FLAGS.has(a) ? [i + 1] : []))
);
const positionals = args.filter((a, i) => !a.startsWith("--") && !optionValueIdx.has(i));

if (flag("--help") || flag("-h")) {
  console.log(readFileSync(new URL(import.meta.url), "utf8").split("*/")[0].replace(/^#!.*\n\/\*\*\n/, "").replace(/^ \* ?/gm, ""));
  process.exit(0);
}
if (flag("--version") || flag("-v")) {
  console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// init subcommand

if (positionals[0] === "init") {
  const root = resolve(positionals[1] ?? ".");
  try {
    // --ds may be repeated to merge multiple sources (components from one
    // package, colors from another). Each is a local path or an npm spec.
    const dsRoots = [];
    for (const dsOpt of opts("--ds")) {
      if (existsSync(resolve(dsOpt))) {
        dsRoots.push(resolve(dsOpt));
      } else if (looksLikeNpmSpec(dsOpt)) {
        console.log(`"${dsOpt}" is not a local path — fetching from the npm registry…`);
        try {
          dsRoots.push(fetchPackage(dsOpt));
        } catch (e) {
          console.error(`Could not fetch "${dsOpt}" from the registry: ${e.message.split("\n")[0]}`);
          process.exit(1);
        }
      } else {
        console.error(`--ds path not found: ${resolve(dsOpt)}`);
        console.error(`Pass a local path (e.g. node_modules/@mui/material) or an npm package name (e.g. @mui/material).`);
        process.exit(1);
      }
    }
    const dsRoot = dsRoots.length ? dsRoots : null;
    const { outPath, detected } = scaffoldConfig(root, { force: flag("--force"), dsRoot });
    console.log(`Wrote ${relative(process.cwd(), outPath) || outPath}`);
    if (dsRoots.length) console.log(`  design system source(s): ${opts("--ds").join(", ")}`);
    console.log(`  srcDir: ${JSON.stringify(detected.srcDir)}  extensions: ${JSON.stringify(detected.extensions)}`);
    console.log(
      dsRoots.length
        ? `  local componentDir (exempt from native rules): ${detected.componentDir ?? "none — fine when all primitives come from the design system"}`
        : `  componentDir: ${detected.componentDir ?? "not detected — set it manually"}`
    );
    console.log(`  component map: ${Object.keys(detected.nativeElementMap).join(", ") || "none detected"}`);
    console.log(`  component roster: ${(detected.components ?? []).length} components (for the adoption metric)`);
    console.log(`  brand tokens: ${Object.keys(detected.brandHex).length} color(s) from CSS/SCSS/JS token definitions`);
    console.log(`  approved scales: ${(detected.approvedSpacing ?? []).length} spacing, ${(detected.approvedFontSizes ?? []).length} font-size, ${(detected.approvedFontWeights ?? []).length} font-weight, ${(detected.approvedFontFamilies ?? []).length} font-family (review/fill from your theme)`);
    if (dsRoots.length && Object.keys(detected.nativeElementMap).length === 0) {
      console.log(`\nWARNING: no components matched the --ds source(s). Point --ds at the package root`);
      console.log(`that contains the component folders/files (for MUI: node_modules/@mui/material,`);
      console.log(`not node_modules/@mui).`);
    }
    if (!dsRoots.length && Object.keys(detected.nativeElementMap).length === 0 && !detected.componentDir) {
      console.log(`\nNOTE: no design system detected in this repo. If it lives in a package or another`);
      console.log(`repo, re-run with --force --ds <path>, e.g. --ds node_modules/@mui/material`);
    }
    console.log(`\nReview the file, then run: design-audit ${positionals[1] ?? ""}`.trimEnd());
  } catch (e) {
    console.error(`init failed: ${e.message}`);
    process.exit(1);
  }
  process.exit(0);
}

// ---------------------------------------------------------------------------
// tokens subcommand — print the approved design-system token sets

if (positionals[0] === "tokens") {
  const { config: cfg } = await loadConfig(resolve(positionals[1] ?? "."), opt("--config"));
  const t = cfg.tokens ?? {};
  const show = (label, arr) => {
    const list = arr ?? [];
    console.log(`\n${label} (${list.length})`);
    if (!list.length) console.log("  — none set —");
    else for (const v of list) console.log(`  ${v}`);
  };
  console.log(`Approved design-system tokens${cfg.designSystem?.package ? ` · ${cfg.designSystem.package}` : ""}`);
  show("Colors", t.approvedColors);
  show("Spacing", t.approvedSpacing);
  show("Font sizes", t.approvedFontSizes);
  show("Font weights", t.approvedFontWeights);
  show("Font families", t.approvedFontFamilies);
  const brand = Object.entries(t.brandHex ?? {});
  console.log(`\nBrand tokens — hex → name (${brand.length})`);
  if (!brand.length) console.log("  — none set —");
  else for (const [hex, name] of brand) console.log(`  ${hex}  ${name}`);
  console.log("");
  process.exit(0);
}

// ---------------------------------------------------------------------------
// audit

const targetDir = resolve(positionals[0] ?? ".");
const { config, repoRoot, configPath } = await loadConfig(targetDir, opt("--config"));
if (opt("--threshold")) config.threshold = Number(opt("--threshold"));

let result;
try {
  result = runAudit(config, repoRoot, { versionCheck: !flag("--no-version-check") });
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

// baseline ratchet
const baselinePath = join(repoRoot, BASELINE_NAME);
if (flag("--update-baseline")) {
  writeFileSync(
    baselinePath,
    JSON.stringify({ updated: new Date().toISOString().slice(0, 10), counts: result.ruleCounts }, null, 2) + "\n"
  );
  console.log(`Baseline written to ${relative(process.cwd(), baselinePath)} (${result.violations.length} violations accepted as existing debt).`);
}
let baseline = null;
if (existsSync(baselinePath) && !flag("--no-baseline")) {
  baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  result.regressions = Object.entries(result.ruleCounts)
    .filter(([id, count]) => count > (baseline.counts[id] ?? 0))
    .map(([id, count]) => ({ id, count, baseline: baseline.counts[id] ?? 0 }));
}

// reporters
const jsonOut = opt("--json");
if (jsonOut) {
  if (jsonOut === "-") console.log(JSON.stringify(result, null, 2));
  else writeFileSync(resolve(jsonOut), JSON.stringify(result, null, 2) + "\n");
}
const htmlOut = opt("--html");
if (htmlOut) writeFileSync(resolve(htmlOut), renderHtml(result, config));

const log = jsonOut === "-" ? console.error.bind(console) : console.log.bind(console);
const C = printConsoleReport(result, config, { verbose: flag("--verbose"), log });

if (!configPath) {
  log(`${C.dim}No design-audit.config.mjs found — ran with generic defaults. Run \`design-audit init\` to teach it your design system.${C.x}\n`);
}
// Migration notice: older configs used "adoption"/"nativeTags" categories,
// now merged into "components". Such a config silently skips the component
// checks, so flag it rather than let the score mislead.
const weights = config.scoring.categoryWeights;
if (configPath && (weights.adoption || weights.nativeTags) && !weights.components) {
  log(`${C.y}Note:${C.x} this config uses the old "adoption"/"nativeTags" categories, now merged into "components". Re-run \`design-audit init --force\` or rename them in scoring.categoryWeights.\n`);
}

// verdict
let failed = false;
if (result.filesScanned === 0) {
  failed = true;
  log(`${C.r}${C.b}FAIL${C.x} — scanned 0 files, so the score is meaningless.`);
  log(`  Looked in srcDir ${JSON.stringify(config.srcDir)} for extensions ${JSON.stringify(config.extensions)}.`);
  log(`  Fix srcDir/extensions in design-audit.config.mjs (e.g. add ".js" for CRA-style React), or re-run \`design-audit init --force\`.\n`);
} else if (baseline) {
  if (result.regressions.length) {
    failed = true;
    log(`${C.r}${C.b}FAIL${C.x} — new violations beyond baseline (${baseline.updated}):`);
    for (const r of result.regressions) log(`  ${r.id}: ${r.baseline} → ${r.count}`);
  } else {
    const improved = Object.entries(baseline.counts).filter(([id, n]) => (result.ruleCounts[id] ?? 0) < n);
    log(`${C.g}${C.b}PASS${C.x} — no regressions vs baseline (${baseline.updated}).`);
    if (improved.length)
      log(`${C.dim}  improved: ${improved.map(([id, n]) => `${id} ${n}→${result.ruleCounts[id] ?? 0}`).join(", ")} — consider --update-baseline to ratchet down.${C.x}`);
  }
} else if (result.overall < config.threshold) {
  failed = true;
  log(`${C.r}${C.b}FAIL${C.x} — score ${result.overall} is below threshold ${config.threshold}.`);
} else {
  log(`${C.g}${C.b}PASS${C.x} — score ${result.overall} meets threshold ${config.threshold}.`);
}
log("");

if (flag("--check") && failed) process.exit(1);
