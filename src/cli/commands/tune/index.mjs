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
import { aggregate, errorRows, errorsToCsv, expandGrid, parseTruth, scoreApp, versionCoverage } from "./evaluate.mjs";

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

async function loadLibraries(options) {
  const libraries = [];
  for (const pkg of packageFolders(options.output)) {
    for (const version of subdirs(path.join(options.output, pkg))) {
      const dir = path.join(options.output, pkg, version);
      const json = path.join(dir, "library.json");
      if (!fs.existsSync(json) || !fs.existsSync(path.join(dir, "library"))) continue;
      const meta = JSON.parse(readText(json));
      ui.stageStart(`normalize ${meta.package}@${meta.version}`);
      const { modules } = await loadModules(path.join(dir, "library"), options.jobs);
      ui.stageDone();
      libraries.push({ name: meta.package, version: meta.version, modules });
    }
  }
  return libraries;
}

async function loadApps(options, truth) {
  const apps = [];
  const root = path.join(options.output, "_apks");
  for (const dirName of subdirs(root)) {
    const key = [...truth.keys()].find((k) => dirName === safeName(k) || dirName.startsWith(`${safeName(k)}-`));
    const modulesDir = path.join(root, dirName, "modules");
    if (!key || !fs.existsSync(modulesDir)) continue;
    ui.stageStart(`normalize ${key}`);
    const { modules } = await loadModules(modulesDir, options.jobs);
    ui.stageDone();
    apps.push({ key, modules });
  }
  return apps;
}

function printDiagnosis(perApp) {
  const offenders = new Map();
  const missed = new Map();
  for (const app of perApp) {
    for (const lib of app.falsePositives) {
      const o = offenders.get(lib.name) ?? { apps: 0, score: 0, fraction: 0 };
      o.apps++;
      o.score += lib.score;
      o.fraction += lib.matchedUnits / lib.units;
      offenders.set(lib.name, o);
    }
    for (const name of app.missed) missed.set(name, (missed.get(name) ?? 0) + 1);
  }

  console.log("  most frequent false positives (library: apps, mean score, mean matched-unit fraction)");
  [...offenders].sort((a, b) => b[1].apps - a[1].apps).slice(0, 15).forEach(([name, o]) =>
    console.log(`    ${name.padEnd(40)} ${String(o.apps).padStart(4)}  ${pct(o.score / o.apps).padStart(6)}  ${pct(o.fraction / o.apps).padStart(6)}`));
  console.log("\n  most frequently missed (library: apps)");
  [...missed].sort((a, b) => b[1] - a[1]).slice(0, 15).forEach(([name, n]) =>
    console.log(`    ${name.padEnd(40)} ${String(n).padStart(4)}`));
  console.log();
}

export async function runTune(options) {
  if (!options.truth) fail("tune needs tune.truth in the config file (format: see evaluate.mjs).");
  const truth = parseTruth(JSON.parse(readText(options.truth)));
  const gridFile = options.grid ? JSON.parse(readText(options.grid)) : {};
  const fpGrid = gridFile.fingerprint ?? DEFAULT_GRIDS.fingerprint[options.fingerprint] ?? {};
  const matchGrid = gridFile.matcher ?? DEFAULT_GRIDS.matcher[options.matcher] ?? {};
  const level = options.level;

  ui.title("tune", `${options.fingerprint} + ${options.matcher}, ${level} level`);
  const libraries = await loadLibraries(options);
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
    if (runs === 1 || runs % 10 === 0 || runs === heavyRuns) {
      const perRun = (Date.now() - started) / runs / 1000;
      const eta = Math.round((perRun * (heavyRuns - runs)) / 60);
      console.log(`  run ${runs}/${heavyRuns}  ${perRun.toFixed(1)} s/run  ETA ${eta >= 90 ? `${(eta / 60).toFixed(1)} h` : `${eta} min`}`);
    }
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

  console.log(`\n  ${"micro F1".padEnd(9)} ${"prec".padEnd(7)} ${"recall".padEnd(7)} ${"macro F1".padEnd(9)} ${"ver acc".padEnd(8)} configuration`);
  for (const row of rows.slice(0, options.top)) {
    console.log(`  ${pct(row.microF1).padEnd(9)} ${pct(row.precision).padEnd(7)} ${pct(row.recall).padEnd(7)} ${pct(row.macroF1).padEnd(9)} ${pct(row.versionAccuracy).padEnd(8)} ${JSON.stringify(row.fingerprint)} ${JSON.stringify(row.matcher)}`);
  }
  const summary = (r) => `micro F1 ${pct(r.microF1)} (precision ${pct(r.precision)}, recall ${pct(r.recall)}, macro ${pct(r.macroF1)})`;
  console.log(`\n  defaults: ${summary(baseline)}`);
  console.log(`  best:     ${summary(winner)}`);
  const snippet = JSON.stringify({ fingerprint: { params: bestFp }, matcher: { params: bestMatch } }, null, 2);
  console.log(`\n  best parameters, for the config file:\n${snippet.replace(/^/gm, "  ")}\n`);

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
  ui.kv("errors", `${errorsFile} (one row per false positive / false negative of the best parameters, with the app)`);
}
