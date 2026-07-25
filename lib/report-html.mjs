/**
 * Self-contained HTML report for the design-system audit.
 * No external assets — safe to open from disk, attach to a PR, or host anywhere.
 */

import { versionSummary, versionGlyph } from "./report-console.mjs";

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The same one-line description shown in the summary row, reused as the
 *  findings-by-category header so the two sections line up. */
function catDetail(c, result, withWeight = true) {
  const w = withWeight ? ` · ${Math.round(c.weight * 100)}% weight` : "";
  if (c.isCoverage)
    return (result.adoption
      ? `${result.adoption.dsUsages} DS vs ${result.adoption.rawElements} raw elements`
      : "not measured") + w;
  if (c.isVersion) return versionSummary(result.version, result.adoption?.dsUsages > 0) + w;
  if (c.isConsistency)
    return (result.consistency && result.consistency.score != null
      ? `${c.count} one-off usage${c.count === 1 ? "" : "s"} across ${result.consistency.components.length} component${result.consistency.components.length === 1 ? "" : "s"}`
      : "not measured") + w;
  return `${c.count} issue${c.count === 1 ? "" : "s"}` + w;
}

const SEV_ORDER = { critical: 0, major: 1, minor: 2, info: 3 };

export function renderHtml(result, config) {
  const cats = Object.entries(result.categories);
  const grouped = new Map();
  for (const v of result.violations) {
    if (!grouped.has(v.ruleId)) grouped.set(v.ruleId, []);
    grouped.get(v.ruleId).push(v);
  }
  const sorted = [...grouped.entries()].sort(
    (a, b) =>
      SEV_ORDER[a[1][0].severity] - SEV_ORDER[b[1][0].severity] || b[1].length - a[1].length
  );
  // Findings grouped by category, in the same order as the summary rows, so
  // "components · N raw elements" up top maps to a components block below.
  const byCategory = new Map();
  for (const [ruleId, list] of sorted) {
    const cat = list[0].category;
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    byCategory.get(cat).push([ruleId, list]);
  }
  const categoryOrder = Object.keys(result.categories).filter((c) => byCategory.has(c));

  const pass = result.overall >= result.threshold && result.regressions.length === 0;

  return `<title>Design System Audit — ${result.overall}/100</title>
<style>
  :root {
    --ground: #f7f9f6; --surface: #ffffff; --ink: #1d2418; --ink-soft: #5b6656;
    --line: #dde3d8; --accent: #367c2b; --accent-soft: #eaf3e7;
    --brand-yellow: #ffde00;
    --critical: #b3261e; --major: #92610a; --minor: #5b6656; --info: #8a937f;
    --critical-bg: #fbeae9; --major-bg: #faf0dc; --minor-bg: #eef1ea; --info-bg: #f1f3ee;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --ground: #151a13; --surface: #1d2419; --ink: #e7ece3; --ink-soft: #a4ae9b;
      --line: #333d2e; --accent: #6db85f; --accent-soft: #24331f;
      --critical: #f2857c; --major: #e0b25c; --minor: #a4ae9b; --info: #79836f;
      --critical-bg: #3a211f; --major-bg: #37301c; --minor-bg: #232a20; --info-bg: #20261d;
    }
  }
  :root[data-theme="light"] {
    --ground: #f7f9f6; --surface: #ffffff; --ink: #1d2418; --ink-soft: #5b6656;
    --line: #dde3d8; --accent: #367c2b; --accent-soft: #eaf3e7;
    --critical: #b3261e; --major: #92610a; --minor: #5b6656; --info: #8a937f;
    --critical-bg: #fbeae9; --major-bg: #faf0dc; --minor-bg: #eef1ea; --info-bg: #f1f3ee;
  }
  :root[data-theme="dark"] {
    --ground: #151a13; --surface: #1d2419; --ink: #e7ece3; --ink-soft: #a4ae9b;
    --line: #333d2e; --accent: #6db85f; --accent-soft: #24331f;
    --critical: #f2857c; --major: #e0b25c; --minor: #a4ae9b; --info: #79836f;
    --critical-bg: #3a211f; --major-bg: #37301c; --minor-bg: #232a20; --info-bg: #20261d;
  }
  body {
    background: var(--ground); color: var(--ink);
    font: 15px/1.55 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    margin: 0; padding: 2.5rem 1.25rem 4rem;
  }
  main { max-width: 920px; margin: 0 auto; display: flex; flex-direction: column; gap: 2rem; }
  .num { font-variant-numeric: tabular-nums; }
  code, .path {
    font: 12.5px/1.5 ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  }

  header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.6rem 1rem; }
  header h1 { font-size: 1.35rem; font-weight: 650; margin: 0; letter-spacing: -0.01em; }
  header .meta { color: var(--ink-soft); font-size: 0.85rem; }
  .verdict {
    margin-left: auto; font-weight: 650; font-size: 0.8rem; letter-spacing: 0.06em;
    padding: 0.25rem 0.7rem; border-radius: 999px;
  }
  .verdict.pass { background: var(--accent-soft); color: var(--accent); }
  .verdict.fail { background: var(--critical-bg); color: var(--critical); }

  .scoreboard {
    display: grid; grid-template-columns: auto 1fr; gap: 2rem; align-items: center;
    background: var(--surface); border: 1px solid var(--line); border-radius: 10px;
    padding: 1.75rem 2rem;
  }
  .overall { text-align: center; }
  .overall .n { font-size: 3.4rem; font-weight: 700; line-height: 1; letter-spacing: -0.03em; }
  .overall .grade {
    display: inline-block; margin-top: 0.55rem; padding: 0.1rem 0.75rem; border-radius: 4px;
    background: var(--brand-yellow); color: #1d2418; font-weight: 700; font-size: 1rem;
  }
  .overall .sub { color: var(--ink-soft); font-size: 0.78rem; margin-top: 0.5rem; }
  .cats { display: flex; flex-direction: column; gap: 0.8rem; min-width: 0; }
  .cat { display: grid; grid-template-columns: 9.5em 1fr 3em; gap: 0.9rem; align-items: center; }
  .cat .name { font-size: 0.85rem; font-weight: 550; text-transform: capitalize; }
  .cat .name small { display: block; color: var(--ink-soft); font-weight: 400; font-size: 0.72rem; }
  .meter { height: 8px; border-radius: 999px; background: var(--line); overflow: hidden; }
  .meter i { display: block; height: 100%; border-radius: 999px; background: var(--accent); }
  .meter.low i { background: var(--major); }
  .meter.crit i { background: var(--critical); }
  .vstatus { font-size: 1.15rem; line-height: 8px; text-align: center; font-weight: 700; }
  .vstatus.ok { color: var(--accent); }
  .vstatus.warn { color: var(--major); }
  .vstatus.bad { color: var(--critical); }
  .vstatus.muted { color: var(--ink-soft); }
  .cat .val { text-align: right; font-weight: 650; font-size: 0.9rem; }

  section h2 { font-size: 1.02rem; font-weight: 650; margin: 0 0 0.9rem; }
  .catgroup { margin-bottom: 1.5rem; }
  .cathead {
    display: flex; align-items: baseline; gap: 0.6rem; margin: 0 0 0.6rem;
    font-size: 0.9rem; font-weight: 650; text-transform: capitalize;
    padding-bottom: 0.35rem; border-bottom: 2px solid var(--line);
  }
  .cathead small { text-transform: none; font-weight: 400; color: var(--ink-soft); font-size: 0.8rem; }
  .rule {
    background: var(--surface); border: 1px solid var(--line); border-radius: 10px;
    margin-bottom: 0.9rem; overflow: hidden;
  }
  .rule summary {
    display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.5rem 0.8rem;
    padding: 0.8rem 1.1rem; cursor: pointer; list-style: none;
  }
  .rule summary::-webkit-details-marker { display: none; }
  .sev {
    font-size: 0.68rem; font-weight: 700; letter-spacing: 0.07em; padding: 0.13rem 0.5rem;
    border-radius: 4px; text-transform: uppercase;
  }
  .sev.critical { background: var(--critical-bg); color: var(--critical); }
  .sev.major { background: var(--major-bg); color: var(--major); }
  .sev.minor { background: var(--minor-bg); color: var(--minor); }
  .sev.info { background: var(--info-bg); color: var(--info); }
  .rule .id { font-weight: 650; }
  .rule .count { color: var(--ink-soft); font-size: 0.85rem; }
  .rule .desc { flex-basis: 100%; color: var(--ink-soft); font-size: 0.85rem; }
  .rule .fix { flex-basis: 100%; font-size: 0.82rem; color: var(--accent); }
  .rule table { width: 100%; border-collapse: collapse; font-size: 0.83rem; }
  .rule .tablewrap { overflow-x: auto; border-top: 1px solid var(--line); }
  .rule td { padding: 0.45rem 1.1rem; border-top: 1px solid var(--line); vertical-align: top; }
  .rule tr:first-child td { border-top: none; }
  .rule td.path { white-space: nowrap; color: var(--ink-soft); }
  .rule td.code { color: var(--ink); }
  .empty {
    background: var(--surface); border: 1px solid var(--line); border-radius: 10px;
    padding: 2rem; text-align: center; color: var(--ink-soft);
  }
  footer { color: var(--ink-soft); font-size: 0.78rem; }
  @media (max-width: 640px) {
    .scoreboard { grid-template-columns: 1fr; gap: 1.4rem; }
    .cat { grid-template-columns: 7em 1fr 2.6em; }
  }
</style>
<main>
  <header>
    <h1>Design System Audit</h1>
    <span class="meta num">${result.filesScanned} files · ${result.linesScanned.toLocaleString("en-US")} lines · ${esc(result.generatedAt.slice(0, 10))}</span>
    <span class="verdict ${pass ? "pass" : "fail"}">${pass ? "PASS" : "FAIL"}</span>
  </header>

  <div class="scoreboard">
    <div class="overall">
      <div class="n num">${result.overall}</div>
      <div class="grade">Grade ${esc(result.grade)}</div>
      <div class="sub num">threshold ${result.threshold}</div>
    </div>
    <div class="cats">
      ${cats
        .map(([name, c]) => {
          const measured = c.score != null;
          const cls = !measured ? "" : c.score >= result.threshold ? "" : c.score >= 50 ? "low" : "crit";
          const detail = catDetail(c, result);
          if (c.isVersion) {
            const g = versionGlyph(result.version);
            const gCls = g === "✓" ? "ok" : g === "✗" ? "bad" : g === "⚠" ? "warn" : "muted";
            return `<div class="cat">
        <span class="name">${esc(name)}<small class="num">${esc(detail)}</small></span>
        <span class="vstatus ${gCls}">${g}</span>
        <span class="val num">${measured ? c.score : "–"}</span>
      </div>`;
          }
          return `<div class="cat">
        <span class="name">${esc(name)}<small class="num">${esc(detail)}</small></span>
        <span class="meter ${cls}"><i style="width:${measured ? c.score : 0}%"></i></span>
        <span class="val num">${measured ? c.score : "–"}</span>
      </div>`;
        })
        .join("\n      ")}
    </div>
  </div>

  ${
    result.regressions.length
      ? `<section><h2>Regressions vs baseline</h2><div class="rule"><div class="tablewrap"><table>
      ${result.regressions.map((r) => `<tr><td class="path">${esc(r.id)}</td><td class="num">${r.baseline} → ${r.count}</td></tr>`).join("")}
    </table></div></div></section>`
      : ""
  }

  <section>
    <h2>Findings by category</h2>
    ${
      sorted.length === 0
        ? `<div class="empty">No violations — the codebase is fully aligned with the design system.</div>`
        : categoryOrder
            .map((cat) => {
              const c = result.categories[cat];
              const rules = byCategory.get(cat);
              return `<div class="catgroup">
      <h3 class="cathead">${esc(cat)}<small>${esc(catDetail(c, result, false))}</small></h3>
      ${rules
        .map(([ruleId, list], i) => {
          const { severity, summary, fix } = list[0];
          return `<details class="rule"${i === 0 ? " open" : ""}>
        <summary>
          <span class="sev ${esc(severity)}">${esc(severity)}</span>
          <span class="id">${esc(ruleId)}</span>
          <span class="count num">×${list.length}</span>
          <span class="desc">${esc(summary)}</span>
          ${fix ? `<span class="fix">Fix: ${esc(fix)}</span>` : ""}
        </summary>
        <div class="tablewrap"><table>
          ${list
            .map(
              (v) =>
                `<tr><td class="path num">${esc(v.file)}:${v.line}</td><td class="code code">${esc(v.excerpt)}${v.detail ? `<br><small>${esc(v.detail)}</small>` : ""}</td></tr>`
            )
            .join("\n          ")}
        </table></div>
      </details>`;
        })
        .join("\n      ")}
    </div>`;
            })
            .join("\n    ")
    }
  </section>

  <footer>Generated by <code>npm run audit:design</code> · rules and weights in <code>design-audit.config.mjs</code></footer>
</main>
`;
}
