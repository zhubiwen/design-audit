# design-audit

Check whether a frontend uses its **standard design-system components and tokens**,
writes **correct UI copy**, and runs the **latest version** of the component
library. Zero dependencies, plain Node ≥ 18.

```
Design System Audit · 42 files, 3120 lines

  Overall   71/100  (C)  threshold 80

  components     ████████████░░░░░░░░  64  210 DS vs 118 raw elements · weight 40%
  tokens         ████████████████░░░░  82  9 issues · weight 30%
  copy           ██████████████░░░░░░  74  6 issues · weight 15%
  version        ██████████████░░░░░░  70  1.90.0 installed, 1.112.0 latest — update (minor) · weight 15%
```

Four compliance questions, scored and weighted:

| Category | Weight | Answers |
|---|---|---|
| **components** | 40% | Are standard DS components used? Coverage % + each raw element that should be a component |
| **tokens** | 30% | Do colors/styles come from tokens, not hardcoded literals? |
| **copy** | 15% | Is UI copy sentence-cased and free of abbreviations? |
| **version** | 15% | Is the installed library the latest published version? |

Accessibility and consistency rules are still built in but **off by default** — add
those categories to `scoring.categoryWeights` (re-summing to 1) to switch them on.
The version check reads the installed version from `node_modules/<package>` and
compares against the npm registry (`--no-version-check` skips the lookup).

## Install

```bash
# straight from GitHub, no install:
npx github:zhubiwen/design-audit --help

# or install the binary globally:
npm install -g github:zhubiwen/design-audit   # → `design-audit` on your PATH
```

Once published to npm this becomes `npx @biwen/design-audit`.

## Getting started in any repo

```bash
cd your-frontend-repo
npx github:zhubiwen/design-audit init   # or `design-audit init` once installed
```

`init` inspects the repo and writes `design-audit.config.mjs` with detected values:

- **source roots** — `src/`, or `app/` + `components/` + `pages/` for rootless layouts
- **component dir** — where your primitives live (`src/components/ui`, `packages/ui/src`, …); these files are exempt from native-element rules
- **component map** — native elements (`button`, `input`, `select`, …) matched to primitive filenames, with import paths resolved through your `tsconfig.json` aliases
- **brand tokens** — hex values pulled from CSS custom properties, so hardcoding them becomes a critical violation

Review the generated file (detection is heuristic), then:

```bash
design-audit                    # console report
design-audit --verbose          # every violation
design-audit --html report.html # self-contained report to share with designers
design-audit --json -           # machine-readable (console report moves to stderr)
design-audit --check            # CI gate: non-zero exit on failure
design-audit path/to/repo       # audit a repo you're not cd'd into
```

With no config at all, the audit still runs — generic rules (raw colors, inline
styles, a11y heuristics, arbitrary values) apply; design-system-specific rules
stay quiet until `init` teaches it your system.

## When the design system lives outside the repo

Point `init` at the design-system source with `--ds`; source roots come from the
audited repo, components and tokens from the design system. `--ds` accepts a
local path **or an npm package name**, fetched from the public registry via
`npm pack` (downloaded and read — never executed):

```bash
cd your-app
design-audit init --ds ../your-design-system          # sibling repo
design-audit init --ds node_modules/@mui/material     # installed dependency
design-audit init --ds @mui/material                  # straight from the registry
design-audit init --ds @mui/material@5                # pin a version
```

Component import paths are resolved through the design system's package name
(e.g. `@orbit/ui/button`), and its token CSS is merged with the app's own. The
generated config lives in — and is committed to — the app repo, so plain
`design-audit` works from then on.

Alternatively, share one config file across many repos and pass it explicitly;
the scan is always anchored to the target repo, never the config's location:

```bash
design-audit path/to/app --config path/to/shared/design-audit.config.mjs
```

## Enforcing more than the defaults

The default weights four categories — `{ adoption: 0.3, tokens: 0.3,
accessibility: 0.25, consistency: 0.15 }`. Only rules whose category is weighted
actually run, so adding or removing a category is a true on/off switch, not just
a scoring tweak.

To also flag each raw `<button>`/`<input>` individually (the **nativeTags**
category), add it and rebalance so the weights sum to 1:

```js
scoring: {
  categoryWeights: { adoption: 0.25, nativeTags: 0.15, tokens: 0.3, accessibility: 0.2, consistency: 0.1 },
  // …
}
```

To go the other way — just the adoption question — set `{ adoption: 1 }`.

## Scoring

Each violation carries points by severity (critical 5 · major 3 · minor 1 · info 0.25).
A category's score is `100 − (points per 1000 lines ÷ tolerance) × 100` — density-based,
so codebases aren't punished for growing, only for drifting. The overall score is the
weighted average across categories. Weights, severities, tolerance, and the threshold
are all in the config.

**What each category checks:**

- **nativeTags** (15%) — native `<button>`/`<input>`/`<select>`/… where the config maps a DS component, plus clickable `<div>`/`<span>` "fake buttons" (`div-as-button`) that should use the DS Button. Violation-density scored.
- **adoption** (15%) — the DS coverage % (DS-component usages ÷ all UI-bearing elements). This category's score **is** the coverage percentage, not a violation count — the one category scored by ratio rather than density. The `raw-ui-element` rule (info) lists *where* each raw element counted against adoption is, so the number is actionable; it skips elements already mapped in `nativeElementMap` (those get the sharper `native-<tag>` finding under nativeTags instead). Because adoption is scored by coverage, these info findings don't add points — they're the actionable list behind the "N raw elements" number.
- **tokens** (30%) — hardcoded hex/rgb and inline `style={{}}` in scripts, **and hardcoded colors in stylesheets** (`.css/.scss/.sass/.less`, set by `styleExtensions`). Token *definitions* (`--x: #hex`, `$x`, `@x`) and `var(--x)` references are never flagged — only literals that dodge the token layer.
- **accessibility** (25%) — missing `alt`, clickable divs without a role, unlabeled icon buttons, positive `tabIndex`, href-less anchors.
- **consistency** (15%) — arbitrary Tailwind values and oversized one-off `className`s.
- **copy** (10%) — UI-text conventions on user-facing strings (JSX text and `placeholder`/`aria-label`/`title`/`alt`/`label`): `copy-sentence-case` (flags Title Case — "Add New Field" → "Add new field"; acronyms like PDF ignored) and `copy-abbreviation` (flags abbreviations from the configurable `copy.abbreviations` list — config, qty, &, …).

Component and accessibility rules run on script files; token rules run on both
scripts and stylesheets. A clickable div surfaces in **both** components (wrong
element for the job) and accessibility (not keyboard-reachable) — two distinct
defects, counted once each.

## Adopting on an existing codebase: the baseline ratchet

```bash
design-audit --update-baseline   # accept today's violations as known debt
```

This writes `design-audit.baseline.json` (commit it). From then on `--check` fails
only when a rule's count **exceeds** its baseline: new debt is blocked, existing debt
is tolerated. When counts drop, the report suggests ratcheting down. `--no-baseline`
ignores it and falls back to the pure score threshold.

## CI (GitHub Actions)

```yaml
- uses: actions/setup-node@v4
  with: { node-version: 20 }
- run: npx @biwen/design-audit --check --html design-audit-report.html --json design-audit-report.json
- uses: actions/upload-artifact@v4
  if: always()
  with:
    name: design-audit-report
    path: design-audit-report.*
```

The HTML artifact is the designer-facing view: score meters, findings grouped by
rule with severity chips, file:line and code excerpts, light/dark theming.

## Covering more components (web & mobile)

The component map is the single control surface, and it's unlimited — a
native-element rule is generated for **every** mappable HTML tag you list:

```js
nativeElementMap: {
  button:   { component: "Button",   importPath: "@mui/material/Button" },
  input:    { component: "TextField", importPath: "@mui/material/TextField" },
  textarea: { component: "Textarea", importPath: "@ds/Textarea" },
  table:    { component: "DataGrid", importPath: "@mui/x-data-grid" },
  a:        { component: "Link",     importPath: "@ds/Link" },
  // …button input select label textarea a img form dialog table ul ol nav p h1–h6
},
```

`init` auto-maps the high-signal set (button/input/select/label/textarea/form/
table/dialog); add context-dependent tags (`a`, `p`, headings, lists) by hand
when you want them enforced. Tags like `card`/`badge` aren't listed because there
is no native `<card>` to catch — those are DS-only components.

**React Native / mobile** uses a different vocabulary — the "native element" is a
primitive imported from `react-native`. List those under `discouragedComponents`;
a usage is flagged only in files that actually import it from that source, so your
own `<Text>` isn't caught:

```js
discouragedComponents: [
  { component: "Text",      from: "react-native", replaceWith: "Typography", importPath: "@ds/Typography" },
  { component: "TextInput", from: "react-native", replaceWith: "Field",      importPath: "@ds/Field" },
],
```

## Design-system adoption metric

Substitution rules only catch the ~10 components that shadow a native HTML tag
(`<button>` → Button). But a design system like Carbon has 120+ components with
no native equivalent (Accordion, DatePicker, Tag…), and the real question is
*how much of your UI is built from the system at all*. That's the **adoption**
metric, reported alongside the score:

```
Adoption  55%      6 design-system vs 5 raw UI elements
```

It counts JSX usages of names in `designSystem.components` (the full roster,
populated by `init`) against raw semantic/interactive HTML elements
(`button/input/a/table/section/…`). 100% means every UI-bearing element comes
from the design system; a low number means the UI is largely hand-rolled even if
no single rule fired. It's a headline statistic, not folded into the 0–100 score.

## Colors: what the audit can and can't verify

A static audit can't judge whether a color is *aesthetically* right — but it
enforces **sourcing discipline**: colors must come from the token layer, not
literals. `raw-hex-color` / `css-raw-color` flag any hardcoded `#hex`/`rgb()`
*regardless of whether the palette is known*, so "are hardcoded colors sneaking
in?" is always answered. Providing the palette (`brandHex`) escalates known brand
colors to **critical** and improves the message.

`init` detects tokens in three formats — CSS custom properties (`--brand: #…`),
SCSS/Less vars (`$brand`, `@brand`), and JS/TS token objects (`brand: "#…"`).

**Multiple sources.** `--ds` is repeatable and merges: take components from one
package and the palette from another. This is the Carbon setup, since its colors
live in a separate package:

```bash
design-audit init --ds @carbon/react --ds @carbon/colors
# → 122 components from @carbon/react, ~244 colors from @carbon/colors
```

Component-map and roster entries from an earlier source win; brand colors union.
A full palette makes `brandHex` large — trim it to the brand-critical subset by
hand if the config gets noisy.

## Typography / text tokens

Two rules keep text styles on the type scale instead of one-offs:

- **arbitrary-text-style** (consistency) — arbitrary type values in classes:
  `text-[13px]`, `leading-[19px]`, `tracking-[…]`, `font-[…]`.
- **css-hardcoded-type** (tokens, stylesheets) — literal `font-size` / `font-weight`
  / `font-family` / `line-height` / `letter-spacing` in CSS. `var(--…)` and token
  definitions are never flagged.

Map `p` and `h1`–`h6` to your `Text`/`Typography` component to also catch raw text
elements under the components category.

## Adding a rule

Two ways, depending on how much power you need.

**Declarative — in the config, no code, no rebuild.** Great for project-specific
patterns:

```js
customRules: [
  { id: "no-test-ids", category: "consistency", severity: "minor",
    pattern: "data-testid=", summary: "Stray data-testid left in code",
    fix: "Remove test-only attributes", scope: "script" },
],
```

Each entry needs `id`, `category` (a key of `scoring.categoryWeights`), and a
regex `pattern`; `severity`, `scope` (`script`/`style`), `summary`, `fix`, `detail`,
and `flags` are optional. The engine compiles it into a real rule that the scorer,
reporters, and baseline pick up automatically.

**Programmatic — in `lib/rules.mjs`** for anything a single regex can't express
(multi-line tag parsing, cross-references, conditional logic). A rule is ~15 lines:

```js
{
  id: "my-rule",
  category: "tokens",           // must be a key of scoring.categoryWeights
  severity: "major",            // critical | major | minor | info
  summary: "What went wrong",
  fix: (config) => "How to fix it",
  appliesTo: (relPath, config) => true,
  check: (content, relPath, config) => [{ line, excerpt, detail }],
}
```

Add it to the exported `rules` array; scoring, all three reporters, and the
baseline pick it up automatically. Categories are defined by the config's
`categoryWeights`, so repos can even weight custom categories.

## Distribution

- **GitHub (no install):** `npx github:zhubiwen/design-audit`
- **Global:** `npm install -g github:zhubiwen/design-audit` (or `@biwen/design-audit` once on npm)
- **npm:** `npm publish --access public` from this directory, then `npx @biwen/design-audit` anywhere

## Honest limitations

Detection is regex-based over source text: it can't follow dynamic class
construction and may rarely flag something inside a comment. Treat the score as a
trend metric and a conversation starter; pair with `eslint-plugin-jsx-a11y` for
enforcement-grade a11y linting.
