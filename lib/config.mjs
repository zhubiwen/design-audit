/**
 * Config discovery and defaults.
 *
 * A repo describes its design system in design-audit.config.mjs (or .js) at its
 * root. The CLI walks upward from the target directory to find it; the config's
 * directory becomes the repo root (scan paths and the baseline file are
 * resolved against it). With no config, built-in defaults apply — generic
 * rules still run, design-system-specific ones stay quiet.
 */
import { existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const CONFIG_NAMES = ["design-audit.config.mjs", "design-audit.config.js"];
export const BASELINE_NAME = "design-audit.baseline.json";

export const defaults = {
  srcDir: "src", // string or array of roots to scan
  extensions: [".tsx", ".jsx"], // script files (component rules run here)
  styleExtensions: [".css", ".scss", ".sass", ".less"], // stylesheet files (token rules run here)
  // Path substrings skipped entirely. Token-DEFINITION files (a MUI theme /
  // colorSchemes.js, a palette file) legitimately hold raw hex — scanning them
  // just flags the tokens as "hardcoded". init auto-detects theme dirs here.
  exclude: [],
  skipDirs: ["node_modules", ".next", ".git", "dist", "build", "out", "coverage", ".turbo", ".vercel", "storybook-static"],
  designSystem: {
    package: null, // npm package name of the design system, for the version check
    // Extra import specifiers that count as "the design system" for the coverage
    // metric (e.g. a local barrel that re-exports it: "@/ui"). The package and
    // mapped importPaths are always included.
    importSources: [],
    componentDir: null, // primitives dir — exempt from native-element rules
    nativeElementMap: {}, // e.g. { button: { component: "Button", importPath: "@/ui/button" } }
    // The full roster of design-system component names, for the adoption metric
    // (how much UI is built from the DS vs hand-rolled markup). Populated by init.
    components: [],
    // Mobile / React Native primitives to discourage in favor of DS components:
    // [{ component: "Text", from: "react-native", replaceWith: "Typography", importPath: "@ds/Typography" }]
    discouragedComponents: [],
  },
  // Declarative project-specific rules — no code needed. Each entry:
  // { id, category, severity?, scope?, pattern, summary?, fix?, detail?, flags? }
  customRules: [],
  tokens: {
    brandHex: {}, // hex -> token name; hardcoding these is critical
    allowedColorFamilies: null, // null disables the off-palette rule (Tailwind)
    // Approved design-system token sets. When a set is non-empty, a literal in
    // that dimension is validated against it — off-set values are flagged,
    // approved values pass. When a set is empty, that dimension falls back to
    // penalty-only (flag every literal). init auto-fills approvedColors.
    approvedColors: [], // approved color values, e.g. ["#FFB400","#8C57FF","#ffffff"]
    approvedSpacing: [], // approved spacing literals, e.g. ["0","4px","8px","16px","0.5rem"]
    approvedFontSizes: [], // e.g. ["0.75rem","0.875rem","1rem","1.25rem","2rem"]
    approvedFontWeights: [], // e.g. ["400","500","600","700"]
    approvedFontFamilies: [], // primary family names, e.g. ["Inter","Roboto Mono"]
    // Even an APPROVED value, when written as a literal, isn't referencing the
    // token — flag it too (at lower severity). Set false to allow approved
    // literals silently.
    flagHardcodedApproved: true,
  },
  copy: {
    // UI-copy abbreviations to flag (whole-word, case-insensitive). Edit to taste.
    abbreviations: [
      "config", "info", "msg", "btn", "img", "qty", "addr", "num", "params", "prefs",
      "calc", "dept", "org", "repo", "auth", "pwd", "usr", "e.g.", "i.e.", "etc.", "vs", "&",
    ],
  },
  consistency: {
    // A DS component must be used ≥ this many times before its usage is judged
    // for consistency (too few usages = nothing to compare against).
    minUsages: 3,
    // Extra prop names to ignore when forming a component's usage signature
    // (event handlers, aria-*/data-*, and identity props are ignored already).
    ignoreProps: [],
  },
  scoring: {
    // Five checks: standard components used (components = coverage %), standard
    // tokens (tokens), correct UI copy (copy), DS components used the SAME way
    // (consistency), and the library up to date (version). accessibility and the
    // Tailwind rules also exist — add their categories to switch them on.
    categoryWeights: { components: 0.35, tokens: 0.25, consistency: 0.15, copy: 0.1, version: 0.15 },
    severityPoints: { critical: 5, major: 3, minor: 1, info: 0.25 },
    tolerancePerKloc: 25,
  },
  threshold: 80,
};

function merge(base, override) {
  if (override === undefined) return base;
  if (base === null || typeof base !== "object" || Array.isArray(base) || override === null || typeof override !== "object" || Array.isArray(override)) {
    return override;
  }
  const out = { ...base };
  for (const key of Object.keys(override)) out[key] = merge(base[key], override[key]);
  return out;
}

function findConfigPath(startDir) {
  let dir = resolve(startDir);
  for (;;) {
    for (const name of CONFIG_NAMES) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * @returns {{ config, repoRoot, configPath }} configPath is null when running
 * on defaults. repoRoot anchors scan paths and the baseline: the config's own
 * directory when discovered by walking up, but always the target directory
 * when --config points at a file elsewhere (e.g. a shared design-system repo) —
 * a borrowed config must not cause the audit to scan the repo it came from.
 */
export async function loadConfig(targetDir, explicitPath) {
  const configPath = explicitPath ? resolve(explicitPath) : findConfigPath(targetDir);
  if (!configPath) {
    const config = merge(defaults, {});
    // Best-effort source root when the repo has no config.
    if (!existsSync(join(targetDir, config.srcDir))) config.srcDir = ".";
    return { config, repoRoot: resolve(targetDir), configPath: null };
  }
  const loaded = (await import(pathToFileURL(configPath))).default;
  const config = merge(defaults, loaded);
  // categoryWeights is a complete specification whose values must sum to 1;
  // deep-merging would union stale keys from an older config with the defaults
  // and inflate the total weight. If the user defined it, use it verbatim.
  if (loaded?.scoring?.categoryWeights) config.scoring.categoryWeights = loaded.scoring.categoryWeights;
  const repoRoot = explicitPath ? resolve(targetDir) : dirname(configPath);
  return { config, repoRoot, configPath };
}
