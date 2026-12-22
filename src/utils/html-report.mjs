// HTML reports for detect and tune (--html FILE): one self-contained file, no network, no external scripts.
// Plain tables that sort when a header is clicked, and one inline SVG chart (F1 per app). Pure functions that return strings, so they can
// be tested on synthetic data; writeReport() is the only part that touches the disk.

import fs from "node:fs";
import path from "node:path";

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pct = (x) => (x === null || x === undefined || Number.isNaN(x) ? "-" : `${(x * 100).toFixed(1)}%`);
const f1Of = (tp, fp, fn) => (2 * tp + fp + fn === 0 ? 1 : (2 * tp) / (2 * tp + fp + fn));

// ---------- building blocks ----------

// columns: [{ header, numeric }], rows: arrays of cells; a cell is text or { text, sort } (sort: the value to sort by).
export function sortableTable(columns, rows, { id = "", caption = "" } = {}) {
  const head = columns.map((c, i) =>
    `<th data-col="${i}"${c.numeric ? ' class="num"' : ""}>${esc(c.header)}</th>`).join("");
  const body = rows.map((row) => `<tr>${row.map((cell, i) => {
    const { text, sort, html } = typeof cell === "object" && cell !== null ? cell : { text: cell };
    const attr = sort === undefined ? "" : ` data-sort="${esc(sort)}"`;
    return `<td${columns[i]?.numeric ? ' class="num"' : ""}${attr}>${html ?? esc(text)}</td>`;
  }).join("")}</tr>`).join("\n");
  const empty = rows.length ? "" : `<tr><td colspan="${columns.length}" class="empty">none</td></tr>`;
  return `<table class="sortable"${id ? ` id="${esc(id)}"` : ""}>${caption ? `<caption>${esc(caption)}</caption>` : ""}` +
    `<thead><tr>${head}</tr></thead><tbody>${body}${empty}</tbody></table>`;
}

// One thin bar per item, sorted high to low (per-app F1). Hover shows the item.
export function columnChart(items, { width = 640, height = 140 } = {}) {
  if (!items.length) return "";
  const top = 6, bottom = 6, left = 36;
  const plotH = height - top - bottom;
  const w = (width - left) / items.length;
  const grid = [0, 0.5, 1].map((t) => {
    const y = top + plotH * (1 - t);
    return `<line x1="${left}" x2="${width}" y1="${y}" y2="${y}" class="grid"/><text x="${left - 6}" y="${y + 4}" text-anchor="end" class="axis">${t * 100}%</text>`;
  }).join("");
  const bars = items.map((item, i) => {
    const h = Math.max(0, Math.min(1, item.value)) * plotH;
    return `<g><title>${esc(item.label)}: ${pct(item.value)}${item.note ? ` (${esc(item.note)})` : ""}</title>` +
      `<rect x="${(left + i * w + 0.5).toFixed(1)}" y="${(top + plotH - h).toFixed(1)}" width="${Math.max(1, w - 1).toFixed(1)}" height="${Math.max(h, 0.5).toFixed(1)}" class="bar"/></g>`;
  }).join("");
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="F1 per app">${grid}${bars}</svg>`;
}

const STYLE = `
body { margin: 0 auto; max-width: 960px; padding: 32px 24px 48px; font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #222; background: #fff; }
h1 { font-size: 18px; font-weight: 600; margin: 0; }
h2 { font-size: 14px; font-weight: 600; margin: 32px 0 6px; }
.meta, .note, footer { color: #777; font-size: 13px; }
.meta { margin: 2px 0 20px; }
.stats { display: flex; flex-wrap: wrap; gap: 8px 36px; margin: 0 0 8px; }
.stats div { display: flex; flex-direction: column; }
.stats dt { color: #777; font-size: 12px; }
.stats dd { margin: 0; font-size: 20px; font-variant-numeric: tabular-nums; }
table { border-collapse: collapse; font-size: 13px; min-width: 360px; }
#libraries, #configurations { width: 100%; }
th, td { padding: 5px 12px 5px 0; text-align: left; vertical-align: top; border-bottom: 1px solid #eee; }
th { font-weight: 600; color: #555; border-bottom: 1px solid #ccc; cursor: pointer; user-select: none; white-space: nowrap; }
th.asc::after { content: " ↑"; } th.desc::after { content: " ↓"; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
td.empty { color: #777; text-align: center; }
.score { display: inline-block; width: 56px; height: 4px; background: #eee; vertical-align: middle; margin-left: 8px; }
.score i { display: block; height: 100%; background: #888; }
code, pre { font: 12px ui-monospace, Menlo, Consolas, monospace; }
pre { background: #f6f6f6; padding: 10px 12px; overflow-x: auto; }
svg { display: block; margin: 4px 0 12px; max-width: 640px; }
svg text { font: 11px system-ui, sans-serif; fill: #777; } svg .bar { fill: #888; } svg .grid { stroke: #eee; }
footer { margin-top: 40px; }
`;

// Click a header to sort by it; numbers sort as numbers (data-sort when present).
const SCRIPT = `
document.querySelectorAll("table.sortable th").forEach((th) => th.addEventListener("click", () => {
  const table = th.closest("table"), body = table.tBodies[0], col = Number(th.dataset.col);
  const dir = th.classList.contains("desc") ? 1 : -1;
  table.querySelectorAll("th").forEach((h) => h.classList.remove("asc", "desc"));
  th.classList.add(dir === 1 ? "asc" : "desc");
  const key = (row) => { const c = row.cells[col]; const v = c?.dataset.sort ?? c?.textContent ?? ""; const n = Number(v); return v !== "" && !Number.isNaN(n) ? n : v.toLowerCase(); };
  [...body.rows].filter((r) => !r.querySelector(".empty")).sort((a, b) => { const x = key(a), y = key(b); return (x > y ? 1 : x < y ? -1 : 0) * dir; }).forEach((r) => body.appendChild(r));
}));
`;

const when = (iso) => String(iso).replace("T", " ").replace(/:\d\d(\.\d+)?Z$/, " UTC");

function page(title, meta, body, generatedAt) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<h1>${esc(title)}</h1>
<p class="meta">${esc(meta)}</p>
${body}
<footer>tpl-rn, ${esc(when(generatedAt))}</footer>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

// Key figures in a row: [[label, value], ...].
const stats = (pairs) => `<dl class="stats">${pairs.filter(Boolean).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;
const score = (x) => ({ html: `${pct(x)}<span class="score"><i style="width:${(Math.max(0, Math.min(1, x)) * 100).toFixed(1)}%"></i></span>`, sort: x });
const note = (text) => `<p class="note">${esc(text)}</p>`;

// ---------- detect ----------

// app: { name, sha, hbcVersion, modules }, result: the matcher's result, ignore: library names left out.
export function detectReportHtml({ app, result, ignore = [], generatedAt = new Date().toISOString() }) {
  const ignored = new Set(ignore);
  const libraries = (result.libraries ?? []).filter((lib) => !ignored.has(lib.name));
  const hidden = (result.libraries ?? []).length - libraries.length;

  const rows = libraries.map((lib, i) => {
    const best = lib.versions?.[0];
    return [
      { text: String(i + 1), sort: i + 1 },
      lib.name,
      score(lib.score ?? 0),
      best?.version ?? "?",
      best ? { text: pct(best.score), sort: best.score } : "",
      { text: `${lib.matchedUnits ?? "?"}/${lib.units ?? "?"}`, sort: lib.units ? (lib.matchedUnits ?? 0) / lib.units : 0 },
      (lib.versions ?? []).slice(1, 4).map((v) => `${v.version} ${pct(v.score)}`).join(", ")
    ];
  });

  const body = [
    stats([
      ["libraries", String(libraries.length)],
      ["modules", String(app.modules ?? "?")],
      ["Hermes bytecode", app.hbcVersion ? `v${app.hbcVersion}` : "?"],
      ["matcher", result.matcher?.id ?? "?"]
    ]),
    hidden ? note(`${hidden} ignored librar${hidden === 1 ? "y is" : "ies are"} not shown (config: ignore).`) : "",
    `<h2>Libraries</h2>`,
    sortableTable([
      { header: "#", numeric: true }, { header: "library" }, { header: "score", numeric: true }, { header: "version" },
      { header: "version score", numeric: true }, { header: "units", numeric: true }, { header: "other versions" }
    ], rows, { id: "libraries" }),
    note("Score: share of the library's code found in the app. Units: library units matched / library units.")
  ].join("\n");

  const meta = [app.sha && `sha ${app.sha}`, `${result.query?.units ?? "?"} units`, `${result.query?.features ?? "?"} features`].filter(Boolean).join(" · ");
  return page(app.name, meta, body, generatedAt);
}

// ---------- tune ----------

// The libraries most often missed and most often reported wrongly by one configuration. Also used by the terminal.
export function diagnose(perApp) {
  const offenders = new Map();
  const missed = new Map();
  for (const app of perApp) {
    for (const lib of app.falsePositives) {
      const o = offenders.get(lib.name) ?? { apps: 0, score: 0, fraction: 0 };
      o.apps++;
      o.score += lib.score;
      o.fraction += lib.units ? lib.matchedUnits / lib.units : 0;
      offenders.set(lib.name, o);
    }
    for (const name of app.missed) missed.set(name, (missed.get(name) ?? 0) + 1);
  }
  return {
    falsePositives: [...offenders].map(([name, o]) => ({ name, apps: o.apps, score: o.score / o.apps, fraction: o.fraction / o.apps }))
      .sort((a, b) => b.apps - a.apps || a.name.localeCompare(b.name)),
    missed: [...missed].map(([name, apps]) => ({ name, apps })).sort((a, b) => b.apps - a.apps || a.name.localeCompare(b.name))
  };
}

const configText = (row) => `${JSON.stringify(row.fingerprint)} ${JSON.stringify(row.matcher)}`;
const METRICS = [
  { key: "microF1", label: "micro F1" }, { key: "precision", label: "precision" },
  { key: "recall", label: "recall" }, { key: "macroF1", label: "macro F1" }
];

// run: { level, search, fingerprint, matcher, libraries, packages, apps, truthEntries, leftOut, ignore, indexScope?, skipped? },
// baseline / winner: aggregate() results (winner with perApp), rows: every configuration sorted by micro F1,
// best: { fingerprint, matcher } parameters.
export function tuneReportHtml({ run, baseline, winner, rows, best, top = 10, diagnoseLimit = 25, generatedAt = new Date().toISOString() }) {
  const perApp = (winner.perApp ?? []).map((a) => ({ key: a.key, tp: a.tp, fp: a.fp, fn: a.fn, f1: f1Of(a.tp, a.fp, a.fn) }))
    .sort((a, b) => b.f1 - a.f1 || a.key.localeCompare(b.key));
  const diag = diagnose(winner.perApp ?? []);
  const snippet = JSON.stringify({ fingerprint: { params: best.fingerprint }, matcher: { params: best.matcher } }, null, 2);
  const delta = (k) => (winner[k] === null || baseline[k] === null ? "-" : `${winner[k] - baseline[k] >= 0 ? "+" : ""}${((winner[k] - baseline[k]) * 100).toFixed(1)}`);
  const hasVersion = winner.versionAccuracy !== null && winner.versionAccuracy !== undefined;

  const body = [
    stats([...METRICS.map((m) => [m.label, pct(winner[m.key])]), hasVersion && ["version accuracy", pct(winner.versionAccuracy)]]),
    note(`${winner.tp} true positives, ${winner.fp} false positives, ${winner.fn} false negatives. ` +
      `Tuned and scored on the same ${run.apps} apps (no held-out split), so these scores are optimistic.`),
    rows.length > 1 ? [
      `<h2>Defaults and best parameters</h2>`,
      sortableTable([{ header: "" }, ...METRICS.map((m) => ({ header: m.label, numeric: true }))], [
        ["defaults", ...METRICS.map((m) => ({ text: pct(baseline[m.key]), sort: baseline[m.key] }))],
        ["best", ...METRICS.map((m) => ({ text: pct(winner[m.key]), sort: winner[m.key] }))],
        ["change (points)", ...METRICS.map((m) => delta(m.key))]
      ]),
      `<h2>Top ${Math.min(top, rows.length)} of ${rows.length} configurations</h2>`,
      sortableTable([
        { header: "#", numeric: true }, ...METRICS.map((m) => ({ header: m.label, numeric: true })), { header: "version acc.", numeric: true }, { header: "configuration" }
      ], rows.slice(0, top).map((r, i) => [
        { text: String(i + 1), sort: i + 1 }, ...METRICS.map((m) => ({ text: pct(r[m.key]), sort: r[m.key] })),
        { text: pct(r.versionAccuracy), sort: r.versionAccuracy ?? -1 }, { html: `<code>${esc(configText(r))}</code>`, sort: configText(r) }
      ]), { id: "configurations" })
    ].join("\n") : "",
    `<h2>Parameters</h2><pre>${esc(snippet)}</pre>`,
    `<h2>F1 per app</h2>`,
    columnChart(perApp.map((a) => ({ label: a.key, value: a.f1, note: `${a.tp} TP, ${a.fp} FP, ${a.fn} FN` }))),
    sortableTable([
      { header: "app" }, { header: "F1", numeric: true }, { header: "TP", numeric: true }, { header: "FP", numeric: true }, { header: "FN", numeric: true }
    ], perApp.map((a) => [a.key, { text: pct(a.f1), sort: a.f1 }, { text: String(a.tp), sort: a.tp }, { text: String(a.fp), sort: a.fp }, { text: String(a.fn), sort: a.fn }]),
    { id: "apps" }),
    `<h2>Most often missed</h2>`,
    sortableTable([{ header: "library" }, { header: "apps", numeric: true }],
      diag.missed.slice(0, diagnoseLimit).map((m) => [m.name, { text: String(m.apps), sort: m.apps }]), { id: "missed" }),
    `<h2>Most frequent false positives</h2>`,
    sortableTable([{ header: "library" }, { header: "apps", numeric: true }, { header: "mean score", numeric: true }, { header: "mean units", numeric: true }],
      diag.falsePositives.slice(0, diagnoseLimit).map((o) => [o.name, { text: String(o.apps), sort: o.apps }, { text: pct(o.score), sort: o.score }, { text: pct(o.fraction), sort: o.fraction }]),
      { id: "false-positives" }),
    `<h2>Run</h2>`,
    sortableTable([{ header: "setting" }, { header: "value" }], [
      ["fingerprint + matcher", `${run.fingerprint} + ${run.matcher}`],
      ["level", run.level], ["search", run.search],
      ["libraries", `${run.libraries} versions of ${run.packages} packages`],
      ...(run.indexScope === "truth" ? [["index scope", `truth only (closed world): ${run.skipped ?? 0} versions of other packages left out, so precision is optimistic`]] : []),
      ["apps", String(run.apps)],
      ["truth entries", `${run.truthEntries} (${run.leftOut} left out: not in the index or ignored)`],
      ["ignored", (run.ignore ?? []).join(", ") || "none"]
    ]),
    note("Micro F1 pools the counts of all apps; macro F1 averages each app's F1. Precision: share of reported libraries that are in the truth. Recall: share of truth libraries that were reported.")
  ].join("\n");

  return page("Tuning report", `${run.fingerprint} + ${run.matcher} · ${run.level} level · ${rows.length} configuration${rows.length === 1 ? "" : "s"}`, body, generatedAt);
}

export function writeReport(file, html) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
  return file;
}
