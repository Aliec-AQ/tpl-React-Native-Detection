// tune: scores fingerprint and matcher parameters against a ground truth (format in evaluate.mjs).
//
// Libraries (output/<package>/<version>/library/) and apps (output/_apks/<apk>-<hash>/modules/, made by
// `detect`) are normalized once and kept in memory; each configuration only re-fingerprints, re-indexes
// and re-matches.
//
// Grid file (tune.grid in the config): { "fingerprint": { "w": [2, 3] }, "matcher": { "unitOverlap": [0.3, 0.5] } }.
// A missing section uses a built-in grid.
//   staged (default)  matcher grid, then fingerprint grid with the best matcher, then matcher grid again
//   full              every combination

import { satisfies } from "../../../utils/semver.mjs";
import fs from "node:fs";
import path from "node:path";
import { fingerprinters, fingerprintModules } from "../../../steps/fingerprint/index.mjs";
import { loadModules } from "../../../steps/normalize/index.mjs";
import { matchers, runMatcher, ReverseIndex } from "../../../steps/matching/index.mjs";
import { describeScheme } from "../../../contract/contract.mjs";
import { fail, packageFolders, readText, safeName, subdirs } from "../../../utils/utils.mjs";
import * as ui from "../../../utils/ui.mjs";
import { diagnose, tuneReportHtml, writeReport } from "../../../utils/html-report.mjs";
import { aggregate, errorRows, errorsToCsv, expandGrid, parseTruth, scoreApp, truthLibraryNames, versionCoverage } from "./evaluate.mjs";

// Built-in grids per module id, used when the grid file has no section for it.
const DEFAULT_GRIDS = {
  fingerprint: {
    names: { w: [0, 2, 3, 5], minNames: [3, 4, 6, 8], small: [0, 10] }
  },
  matcher: {
    assign: { unitOverlap: [0.3, 0.5], minUnique: [3, 5], explainAway: [0, 0.3] },
    rare: { rescue: [0.5, 0.7], rareDf: [1, 2] }
  }
};

const pct = (x) => (x === null ? "-" : `${(x * 100).toFixed(1)}%`);
const pick = (obj, keep) => Object.fromEntries(Object.entries(obj).filter(([k]) => keep(k)));

// keep(name): libraries to load (tune.indexScope "truth" leaves out every package the truth does not name).
async function loadLibraries(options, keep = () => true) {
  const libraries = [];
  let skipped = 0;
  ui.liveStart("normalize libraries", { unit: "libraries" });
  for (const pkg of packageFolders(options.output)) {
    for (const version of subdirs(path.join(options.output, pkg))) {
      const dir = path.join(options.output, pkg, version);
      const json = path.join(dir, "library.json");
      if (!fs.existsSync(json) || !fs.existsSync(path.join(dir, "library"))) continue;
      const meta = JSON.parse(readText(json));
      if (!keep(meta.package)) { skipped++; continue; }
      ui.stageStart(`normalize ${meta.package}@${meta.version}`);
      const { modules } = await loadModules(path.join(dir, "library"), options.jobs);
      ui.stageDone();
      libraries.push({ name: meta.package, version: meta.version, modules });
      ui.liveStep();
    }
  }
  ui.liveEnd();
  return { libraries, skipped };
}

async function loadApps(options, truth) {
  const apps = [];
  const root = path.join(options.output, "_apks");
  ui.liveStart("normalize apps", { unit: "apps" });
  for (const dirName of subdirs(root)) {
    const key = [...truth.keys()].find((k) => dirName === safeName(k) || dirName.startsWith(`${safeName(k)}-`));
    const modulesDir = path.join(root, dirName, "modules");
    if (!key || !fs.existsSync(modulesDir)) continue;
    ui.stageStart(`normalize ${key}`);
    const { modules } = await loadModules(modulesDir, options.jobs);
    ui.stageDone();
    apps.push({ key, modules });
    ui.liveStep();
  }
  ui.liveEnd();
  return apps;
}

function printDiagnosis(perApp) {
  const { falsePositives, missed } = diagnose(perApp);
  ui.heading("most frequent false positives", "apps, mean score, mean matched-unit fraction");
  ui.table([{ header: "library" }, { header: "apps", align: "right" }, { header: "score", align: "right" }, { header: "units", align: "right" }],
    falsePositives.slice(0, 15).map((o) => [o.name, String(o.apps), pct(o.score), pct(o.fraction)]));
  ui.heading("most frequently missed", "apps");
  ui.table([{ header: "library" }, { header: "apps", align: "right" }],
    missed.slice(0, 15).map((m) => [m.name, String(m.apps)]));
  ui.line();
}

export async function runTune(options) {
  if (!options.truth) fail("tune needs tune.truth in the config file (format: see evaluate.mjs).");
  const truth = parseTruth(JSON.parse(readText(options.truth)));
  const gridFile = options.grid ? JSON.parse(readText(options.grid)) : {};
  const fpGrid = gridFile.fingerprint ?? DEFAULT_GRIDS.fingerprint[options.fingerprint] ?? {};
  const matchGrid = gridFile.matcher ?? DEFAULT_GRIDS.matcher[options.matcher] ?? {};
  const level = options.level;

  ui.title("tune", `${options.fingerprint} + ${options.matcher}, ${level} level`);
  const scopeNames = options.indexScope === "truth" ? truthLibraryNames(truth, options.ignore) : null;
  const { libraries, skipped } = await loadLibraries(options, scopeNames ? (name) => scopeNames.has(name) : undefined);
  if (libraries.length === 0) fail("No library with a library/ folder in the output directory (archived ones cannot be tuned).");
  const apps = await loadApps(options, truth);
  if (apps.length === 0) fail("No app in <output>/_apks matches a key of the truth file. Run `detect` on the APKs first.");

  // Truth restricted to what the index can find.
  const ignore = new Set(options.ignore);
  const indexed = new Set(libraries.map((l) => l.name));
  const indexVersions = new Map();
  for (const lib of libraries) indexVersions.set(lib.name, (indexVersions.get(lib.name) ?? new Set()).add(lib.version));

  let leftOut = 0;
  const truths = new Map(apps.map(({ key }) => {
    const all = truth.get(key);
    const kept = new Map([...all].filter(([name]) => !ignore.has(name) && (options.countUnindexed || indexed.has(name))));
    leftOut += all.size - kept.size;
    return [key, kept];
  }));

  ui.kv("libraries", `${libraries.length} version(s) of ${indexed.size} package(s)`);
  if (scopeNames) ui.kv("index scope", `truth only: ${skipped} version(s) of packages the truth does not name left out (closed world, scores optimistic)`);
  ui.kv("apps", `${apps.length}`);
  ui.kv("truth", `${[...truths.values()].reduce((n, t) => n + t.size, 0)} entries (${leftOut} left out: not in the index or ignored)`);
  if (ignore.size) ui.kv("ignored", `${[...ignore].join(", ")} (never counted as found or missed)`);

  const { withVersion, inIndex: versionInIndex } = versionCoverage(truths, indexVersions);
  if (withVersion) ui.kv("truth versions", `${versionInIndex}/${withVersion} are in the index (version accuracy is measured on those)`);

  // Truth versions the index lacks, in a file `add --bulk` can read.
  const missing = new Set();
  for (const { key } of apps) {
    for (const [name, versions] of truth.get(key)) {
      if (ignore.has(name)) continue;
      for (const version of versions ?? []) if (![...(indexVersions.get(name) ?? [])].some((built) => built === version || satisfies(built, version))) missing.add(`${name}@${version}`);
    }
  }
  if (missing.size > 0) {
    fs.mkdirSync(path.join(options.output, "_tune"), { recursive: true });
    const missingFile = path.join(options.output, "_tune", "missing-versions.json");
    fs.writeFileSync(missingFile, JSON.stringify([...missing].sort(), null, 2));
    ui.kv("missing", `${missing.size} name@version from the truth are not in the index: ${missingFile} (tpl-rn add --bulk <file>)`);
  }

  // Index and app fingerprints for one fingerprint configuration. Only the latest is kept.
  let cache = { key: null };
  const prepare = (fpParams) => {
    const key = JSON.stringify(fpParams);
    if (cache.key === key) return cache;
    const fingerprinter = fingerprinters.create(options.fingerprint, { ...options.fingerprintParams, ...fpParams });
    const scheme = describeScheme(fingerprinter);
    const index = new ReverseIndex(scheme);
    for (const lib of libraries) {
      index.addVersion(lib.name, lib.version, { scheme, records: fingerprintModules(lib.modules, fingerprinter) });
    }
    const queries = apps.map((app) => ({
      key: app.key,
      source: { kind: "app", apk: app.key },
      modules: app.modules.map(({ id, imports }) => ({ id, imports })), // the require graph, for assign's module groups
      records: fingerprintModules(app.modules, fingerprinter)
    }));
    cache = { key, index, queries };
    return cache;
  };

  // Matcher parameters that only filter the result (minScore, minUnits, ...) are applied to one match per
  // "heavy" configuration, so sweeping them is nearly free.
  const filterKeys = new Set(matchers.definition(options.matcher).filterParams ?? []);
  const isFilter = (k) => filterKeys.has(k);
  const heavyOf = (params) => pick(params, (k) => !isFilter(k));
  const filtersOf = (params) => pick(params, isFilter);

  const heavyCombos = expandGrid(heavyOf(matchGrid));
  const filterCombos = expandGrid(filtersOf(matchGrid));
  const fpCombos = expandGrid(fpGrid);
  const permissive = Object.fromEntries([...filterKeys].map((k) => [k, 0]));
  const configured = matchers.create(options.matcher, options.matcherParams).params;
  const filterBase = Object.fromEntries([...filterKeys].map((k) => [k, configured[k]]));

  // One row per filter combination, from a single matching pass over the apps.
  const evaluateHeavy = (fpParams, heavyParams, filterList = filterCombos, keepApps = false) => {
    const { index, queries } = prepare(fpParams);
    const matcher = matchers.create(options.matcher, { ...options.matcherParams, ...heavyParams, ...permissive });
    const results = queries.map((query) => {
      const result = runMatcher(matcher, query, index);
      return ignore.size ? { ...result, libraries: result.libraries.filter((lib) => !ignore.has(lib.name)) } : result;
    });

    return filterList.map((filterParams) => {
      const perApp = results.map((result, i) => {
        const found = matcher.filter ? matcher.filter(result.libraries, { ...filterBase, ...filterParams }) : result.libraries;
        return { key: queries[i].key, ...scoreApp(found, truths.get(queries[i].key), level, indexVersions) };
      });
      return { fingerprint: fpParams, matcher: { ...heavyParams, ...filterParams }, ...aggregate(perApp), ...(keepApps && { perApp }) };
    });
  };

  const rows = [];
  const best = (list) => list.reduce((a, b) => (b.microF1 > a.microF1 ? b : a));

  // Progress with an ETA: a grid can take a while.
  const full = options.search === "full";
  const heavyRuns = full ? fpCombos.length * heavyCombos.length : 2 * heavyCombos.length + fpCombos.length;
  const started = Date.now();
  let runs = 0;
  const tick = (fn) => {
    const value = fn();
    runs++;
    const perRun = (Date.now() - started) / runs / 1000;
    const eta = Math.round((perRun * (heavyRuns - runs)) / 60);
    const rate = `${perRun.toFixed(1)} s/run  ETA ${eta >= 90 ? `${(eta / 60).toFixed(1)} h` : `${eta} min`}`;
    if (ui.isInPlace()) ui.progress(runs, heavyRuns, `runs  ${rate}`); // updates the running line in place
    else if (runs === 1 || runs % 10 === 0 || runs === heavyRuns) console.log(`  run ${runs}/${heavyRuns}  ${rate}`);
    return value;
  };

  const sweepMatcher = (fpParams) => {
    const found = heavyCombos.flatMap((heavyParams) => tick(() => evaluateHeavy(fpParams, heavyParams)));
    rows.push(...found);
    return best(found);
  };

  let bestFp = {};
  let bestMatch = {};

  ui.stageStart(full ? "grid search" : "staged search");
  ui.note(`${heavyRuns} matching runs x ${filterCombos.length} filter combinations each`);
  if (full) {
    for (const fpParams of fpCombos) rows.push(...heavyCombos.flatMap((h) => tick(() => evaluateHeavy(fpParams, h))));
    ({ fingerprint: bestFp, matcher: bestMatch } = best(rows));
  } else {
    bestMatch = sweepMatcher(bestFp).matcher;
    const stage2 = fpCombos.map((f) => tick(() => evaluateHeavy(f, heavyOf(bestMatch), [filtersOf(bestMatch)])[0]));
    rows.push(...stage2);
    bestFp = best(stage2).fingerprint;
    bestMatch = sweepMatcher(bestFp).matcher;
  }
  ui.stageDone();

  rows.sort((a, b) => b.microF1 - a.microF1);
  const single = (fpParams, matcherParams) =>
    evaluateHeavy(fpParams, heavyOf(matcherParams), [filtersOf(matcherParams)], true)[0];
  const baseline = single({}, {});
  const winner = single(bestFp, bestMatch);

  ui.heading(`top ${Math.min(options.top, rows.length)} of ${rows.length} configurations`, "sorted by micro F1");
  ui.table([
    { header: "micro F1", align: "right" },
    { header: "prec", align: "right" },
    { header: "recall", align: "right" },
    { header: "macro F1", align: "right" },
    { header: "ver acc", align: "right" },
    { header: "configuration" }
  ], rows.slice(0, options.top).map((row) => [
    pct(row.microF1), pct(row.precision), pct(row.recall), pct(row.macroF1), pct(row.versionAccuracy),
    `${JSON.stringify(row.fingerprint)} ${JSON.stringify(row.matcher)}`
  ]), { highlight: 0 });

  ui.heading("defaults vs best");
  const delta = (a, b) => (a === null || b === null ? "-" : `${a - b >= 0 ? "+" : ""}${((a - b) * 100).toFixed(1)}`);
  ui.table([
    { header: "" },
    { header: "micro F1", align: "right" },
    { header: "prec", align: "right" },
    { header: "recall", align: "right" },
    { header: "macro F1", align: "right" }
  ], [
    ["defaults", pct(baseline.microF1), pct(baseline.precision), pct(baseline.recall), pct(baseline.macroF1)],
    ["best", pct(winner.microF1), pct(winner.precision), pct(winner.recall), pct(winner.macroF1)],
    ["change (pts)", ...["microF1", "precision", "recall", "macroF1"].map((k) => delta(winner[k], baseline[k]))]
  ], { highlight: 1 });
  const snippet = JSON.stringify({ fingerprint: { params: bestFp }, matcher: { params: bestMatch } }, null, 2);
  ui.heading("best parameters, for the config file");
  ui.line(`${snippet.replace(/^/gm, "    ")}\n`);

  if (options.diagnose) printDiagnosis(winner.perApp);

  // every mistake of the best configuration, app by app (printDiagnosis only counts them per library)
  fs.mkdirSync(path.join(options.output, "_tune"), { recursive: true });
  const errorsFile = path.join(options.output, "_tune", "errors.csv");
  fs.writeFileSync(errorsFile, errorsToCsv(errorRows(winner.perApp, truths)));

  const outDir = path.join(options.output, "_tune");
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify({ level, search: options.search, baseline: { ...baseline, perApp: undefined }, rows }, null, 2));
  ui.kv("all runs", file);
  if (!options.noHtml) {
    const html = tuneReportHtml({
      run: {
        fingerprint: options.fingerprint, matcher: options.matcher, level, search: options.search,
        libraries: libraries.length, packages: indexed.size, apps: apps.length, indexScope: options.indexScope, skipped,
        truthEntries: [...truths.values()].reduce((n, t) => n + t.size, 0), leftOut, ignore: [...ignore]
      },
      baseline, winner, rows, best: { fingerprint: bestFp, matcher: bestMatch }, top: options.top
    });
    ui.kv("report", writeReport(options.html ?? file.replace(/\.json$/, ".html"), html));
  }
  ui.kv("errors", `${errorsFile} (one row per false positive / false negative of the best parameters, with the app)`);
}
