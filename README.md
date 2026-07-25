# design-audit

A tiny, zero-dependency CLI that scores how well a frontend follows its design
system — are the standard components and tokens used, is the UI copy clean, and
is the library up to date? Node ≥ 18.

```
Design System Audit · 42 files, 3120 lines

  Overall   78/100  (C)  threshold 80

  components     ████████████░░░░░░░░  64  210 DS vs 118 raw elements · weight 35%
  tokens         ████████████████░░░░  82  9 issues · weight 25%
  consistency    ██████████████████░░  91  4 one-off usages · weight 15%
  copy           ██████████████░░░░░░  74  6 issues · weight 10%
  version        ⚠                     70  update available: 1.90.0 → 1.112.0 · weight 15%
```

## The five checks

| Category | Weight | Asks |
|---|---:|---|
| **components** | 35% | Are standard DS components used? (coverage %, plus every raw HTML element listed) |
| **tokens** | 25% | Do colors/spacing/type come from the **approved sets**, not hardcoded literals? |
| **consistency** | 15% | Is each DS component used the **same way** across the repo? |
| **copy** | 10% | Is UI copy sentence-cased and abbreviation-free? |
| **version** | 15% | Is the installed library the latest published version? |

Accessibility and Tailwind-style rules are built in but **off by default** — add
their categories (`accessibility`, `tailwind`) to `scoring.categoryWeights` to
turn them on. Only weighted categories run, so this is a true on/off switch.

## Install & run

```bash
# no install — run straight from GitHub:
npx github:zhubiwen/design-audit --help
```

```bash
cd your-frontend-repo
npx github:zhubiwen/design-audit init --ds @mui/material   # 1. scaffold config
npx github:zhubiwen/design-audit                           # 2. audit
```

`init` writes `design-audit.config.mjs` (source roots, component map, approved
token colors, package name, theme dirs to exclude — review it, detection is
heuristic). `--ds` points at your design system: a local path, an installed
`node_modules/<pkg>`, or a registry name that's fetched and read (never executed).
It's **repeatable** to merge sources (`--ds @carbon/react --ds @carbon/colors`).

## Commands & flags

```bash
design-audit                     # audit the current repo
design-audit path/to/repo        # audit another repo
design-audit tokens              # print the approved color/spacing/type sets
design-audit init [--ds …]       # scaffold config

--check              # CI gate: non-zero exit on failure
--html report.html   # self-contained shareable report
--json -             # machine-readable (to stdout)
--verbose            # list every finding
--update-baseline    # accept current violations as debt (ratchet)
--no-version-check   # skip the npm-registry lookup
--threshold <n>      # override the pass threshold (default 80)
```

## Validating tokens against approved sets

The **tokens** category checks values against your design system's approved sets.
`init` auto-fills `approvedColors` from the detected theme; fill spacing/type from
your scale:

```js
tokens: {
  approvedColors: ["#ffb400", "#8c57ff", "#ffffff"],   // auto-filled
  approvedSpacing: ["0", "4px", "8px", "16px", "24px"],
  approvedFontSizes: ["0.875rem", "1rem", "1.25rem", "2rem"],
  approvedFontWeights: ["400", "500", "600", "700"],
}
```

An **off-set** value (`#123456`, `13px`) is flagged; an **approved** value that's
still hardcoded (`#ffb400`, `16px`) is flagged more gently ("reference the token").
When a set is empty, that dimension falls back to flagging every literal. `sx`
token references (`p: 2`) and `var(--…)` are never flagged.

## CI (GitHub Actions)

```yaml
- uses: actions/setup-node@v4
  with: { node-version: 20 }
- run: npx github:zhubiwen/design-audit --check --html report.html
- uses: actions/upload-artifact@v4
  if: always()
  with: { name: design-audit-report, path: report.html }
```

**Baseline ratchet** — for adopting on a messy codebase: `--update-baseline`
writes `design-audit.baseline.json` (commit it); `--check` then fails only on
*new* drift, tolerating existing debt.

## Config essentials

Everything lives in `design-audit.config.mjs`:

- **`scoring.categoryWeights`** — which categories run and their weights (sum to 1).
- **`designSystem`** — `package`, `importSources` (local wrapper layers that count
  as DS), `nativeElementMap` (native tag → component), `components` (full roster).
- **`tokens`** — the approved sets above, plus `brandHex`.
- **`copy.abbreviations`**, **`consistency.minUsages`**, **`exclude`** (paths to skip,
  e.g. theme-definition files), **`customRules`** (declarative regex rules).

Add a custom rule with no code:

```js
customRules: [
  { id: "no-test-ids", category: "copy", severity: "minor",
    pattern: "data-testid=", summary: "Stray data-testid in shipped code" },
],
```

## Honest limitations

Detection is regex over source text — it can't follow dynamically-built class
names, and it measures **sourcing discipline** (are tokens/components used), not
aesthetic correctness. Treat the score as a trend metric; pair with
`eslint-plugin-jsx-a11y` for enforcement-grade a11y.

MIT licensed.
