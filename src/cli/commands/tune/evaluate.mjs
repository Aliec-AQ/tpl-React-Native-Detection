// Scoring of match results against a ground truth, and parameter grids. Pure functions, used by `tune`.
//
// Truth: { "<app>": ["lib", "lib@1.2.3", { "name": "lib", "version": "1.2.3" }, ...], ... }
//
// level "library"  a prediction is right if the library name is in the app's truth
// level "version"  it must also name the right version (a truth entry without a version accepts any)
//
// micro F1  TP / FP / FN summed over all apps, then F1
// macro F1  mean of every app's own F1 (nothing to find and nothing predicted counts as 1)
import { satisfies } from "../../../utils/semver.mjs";

// "name@1.2.3" | "name" | { name, version } -> { name, version | null }. Scoped names keep their leading @.
export function parseLibraryRef(ref) {
  if (typeof ref === "object") return { name: ref.name, version: ref.version ?? null };
  const at = ref.lastIndexOf("@");
  return at > 0 ? { name: ref.slice(0, at), version: ref.slice(at + 1) } : { name: ref, version: null };
}

// app -> Map(name -> Set(version) | null)
export function parseTruth(json) {
  const truth = new Map();
  for (const [app, refs] of Object.entries(json)) {
    const libraries = new Map();
    for (const ref of refs) {
      const { name, version } = parseLibraryRef(ref);
      if (version === null) {
        if (!libraries.has(name)) libraries.set(name, null);
        continue;
      }
      if (!libraries.get(name)) libraries.set(name, new Set());
      libraries.get(name).add(version);
    }
    truth.set(app, libraries);
  }
  return truth;
}

// The truth often names ranges from package.json ("~15.0.8"): the predicted version is right if it satisfies one.
const versionMatches = (predicted, specs) => predicted !== null && [...specs].some((spec) => spec === predicted || satisfies(predicted, spec));
const anyAvailable = (specs, available) => [...specs].some((spec) => available.has(spec) || [...available].some((a) => satisfies(a, spec)));

// How many truth entries name a version (or range), and how many of those the index can answer: some built version
// is equal to it or satisfies it. Same rule as the scoring and as missing-versions.json.
export function versionCoverage(truths, indexVersions) {
  let withVersion = 0, inIndex = 0;
  for (const kept of truths.values()) {
    for (const [name, versions] of kept) {
      if (!versions || versions.size === 0) continue;
      withVersion++;
      if (anyAvailable(versions, indexVersions.get(name) ?? new Set())) inIndex++;
    }
  }
  return { withVersion, inIndex };
}

// Library names for tune.indexScope "truth": every name in any app's truth, plus the ignore list (those libraries
// are in the index on purpose, to compete with look-alikes). A closed world: no unrelated library can be a false positive.
export function truthLibraryNames(truth, ignore = []) {
  const names = new Set(ignore);
  for (const libraries of truth.values()) for (const name of libraries.keys()) names.add(name);
  return names;
}

// One row per mistake of the best configuration: which app, which library, false positive or false negative.
// perApp: [{ key, falsePositives: [lib], missed: [name] }], truths: Map(app -> Map(name -> Set | null)).
export function errorRows(perApp, truths) {
  const rows = [];
  for (const app of perApp) {
    const truth = truths.get(app.key) ?? new Map();
    for (const lib of app.falsePositives) {
      rows.push({
        app: app.key, library: lib.name, error: "FP", score: lib.score, matchedUnits: lib.matchedUnits, units: lib.units,
        predictedVersion: lib.versions?.[0]?.version ?? lib.version ?? "", truthVersions: [...(truth.get(lib.name) ?? [])].join(" "),
        inTruth: truth.has(lib.name) // true: right library, wrong version (version level only)
      });
    }
    for (const name of app.missed) {
      rows.push({ app: app.key, library: name, error: "FN", score: "", matchedUnits: "", units: "", predictedVersion: "", truthVersions: [...(truth.get(name) ?? [])].join(" "), inTruth: true });
    }
  }
  return rows;
}

export function errorsToCsv(rows) {
  const field = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
  const num = (v) => (typeof v === "number" ? v.toFixed(3) : v);
  return ["app,library,error,score,matched_units,units,predicted_version,truth_versions,in_truth",
    ...rows.map((r) => [r.app, r.library, r.error, num(r.score), r.matchedUnits, r.units, r.predictedVersion, r.truthVersions, r.inTruth].map(field).join(","))].join("\n");
}

const f1Of = (tp, fp, fn) => (2 * tp + fp + fn === 0 ? 1 : (2 * tp) / (2 * tp + fp + fn));

// Counts for one app. `truth` is Map(name -> Set | null), `libraries` the match result's libraries.
export function scoreApp(libraries, truth, level, indexVersions = null) {
  let tp = 0, fp = 0, versionKnown = 0, versionRight = 0;
  const falsePositives = [];
  const found = new Set();

  for (const lib of libraries) {
    const versions = truth.get(lib.name);
    const isTruth = truth.has(lib.name);
    const predicted = lib.versions[0]?.version ?? lib.version ?? null;

    // Version accuracy only counts truth versions that are in the index; the others can't be found.
    if (isTruth && versions && versions.size > 0) {
      const available = indexVersions?.get(lib.name);
      if (!available || anyAvailable(versions, available)) {
        versionKnown++;
        if (versionMatches(predicted, versions)) versionRight++;
      }
    }

    const right = isTruth && (level === "library" || !versions || versions.size === 0 || versionMatches(predicted, versions));
    if (right) { tp++; found.add(lib.name); } else { fp++; falsePositives.push(lib); }
  }
  const fn = truth.size - found.size;
  const missed = [...truth.keys()].filter((name) => !found.has(name));
  return { tp, fp, fn, versionKnown, versionRight, falsePositives, missed };
}

export function aggregate(perApp) {
  let tp = 0, fp = 0, fn = 0, versionKnown = 0, versionRight = 0, macro = 0;
  for (const app of perApp) {
    tp += app.tp; fp += app.fp; fn += app.fn;
    versionKnown += app.versionKnown; versionRight += app.versionRight;
    macro += f1Of(app.tp, app.fp, app.fn);
  }
  return {
    microF1: f1Of(tp, fp, fn),
    precision: tp + fp === 0 ? 0 : tp / (tp + fp),
    recall: tp + fn === 0 ? 0 : tp / (tp + fn),
    macroF1: perApp.length ? macro / perApp.length : 0,
    versionAccuracy: versionKnown ? versionRight / versionKnown : null,
    tp, fp, fn
  };
}

// { a: [1, 2], b: [3] } -> [{ a: 1, b: 3 }, { a: 2, b: 3 }]
export function expandGrid(grid = {}) {
  let combos = [{}];
  for (const [key, values] of Object.entries(grid)) {
    combos = combos.flatMap((combo) => values.map((value) => ({ ...combo, [key]: value })));
  }
  return combos;
}
