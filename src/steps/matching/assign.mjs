// Matcher "assign": is a library in the app, and which version?
//
// The idea, from LibID (ISSTA 2019): a library function counts as found only when ONE app function contains it,
// and each app function can stand for at most one library function. Counting features found anywhere in the app
// lets generic look-alikes (structured-clone, react-query) collect evidence from many unrelated places.
//
// 1. Weights. A feature's weight is its library IDF (weights.mjs): rare features count, a feature in more than
//    max(stopFloor, maxLibraryDf x libraries) libraries is a stop-word and weighs 0. A library unit's weight is the
//    sum of its features' weights.
// 2. Pairs. A (library unit, app unit) pair is a candidate when the app unit contains at least unitOverlap of the
//    library unit's weight; its similarity is that share.
// 3. Assignment. Per library version, best pairs first (greedy, close to LibID's integer program but much faster):
//    each library unit and each app unit is used once.
// 4. Library score. Per version: weight of its matched units / weight of all its units ("coverage"). The library
//    gets the score of its best-covered version.
// 5. Version. Near-identical versions tie on coverage, so the reported version is chosen by a weighted Jaccard with
//    version IDF (n = versions of the library, df = versions with the feature) between each version and the
//    library's part of the app (the app units any version of the library was assigned to).
// 6. Filters, then explain-away: libraries claim the app features they matched, most evidence first, and a library
//    whose evidence was already claimed by others is dropped (a look-alike found through another library's code).
// 7. Module groups (groups.mjs, off by default). An app's modules are grouped by the dominator tree of its require
//    graph: a group is a "front door" module plus everything reachable only through it, usually one package and
//    its private dependencies. A library's group is the smallest one holding groupShare of its matched units, and
//    its spread = group size / the library's module count. Two uses, both hypotheses to be checked with tune:
//    a. maxSpread: a library whose matches are scattered over the app (spread above this) is a look-alike.
//    b. depScore: a small dependency (memoize-one, base64-js) that fails the filters is still reported when its
//       score is >= depScore and its code sits inside, or is imported from inside, the group of a library already
//       reported (whose spread is <= depSpread, so the "parent" is a real package, not the whole app).
//
// Params (* = a pure filter: `filter` re-applies it to a result without matching again, which makes tune fast)
//   idfBase, idfPower      shape of the IDF curve (idfPower 0 = IDF off: every feature weighs 1)
//   maxLibraryDf, stopFloor   stop-word limit (see 1)
//   unitOverlap            share of a library unit's weight one app unit must contain (see 2)
//   minScore*              lowest library score kept
//   minUnits*, minUnitFraction*   a library needs this many matched units, and this share of its units ...
//   strongScore*           ... unless its score is at least this
//   minUnique*             features only this library has, among the matched ones
//   uniqueBypass*          a library with score >= this needs no unique features (0 = off). For libraries whose
//                          names all have a twin package (@react-native-masked-view/masked-view and its old name)
//   explainAway*           share of a library's evidence that must still be unclaimed (0 = off)
//   explainOrder*          who claims first: "evidence" (most matched weight) or "score"
//   groupShare             share of a library's matched units its group must hold (see 7)
//   maxSpread*             drop a library whose spread is above this (0 = off)
//   depScore*, depSpread*  dependency rescue (see 7b; depScore 0 = off, default 0.3)
//   topVersions            versions listed per library

import { versionOf, unitOf } from "./reverse-index.mjs";
import { distinctLibraries, makeIdf, stopLimit } from "./weights.mjs";
import { ROOT, moduleGraph } from "./groups.mjs";

export default {
  id: "assign",
  version: 6, // 6: depScore 0.3 by default
  prepareParams: ["idfBase", "idfPower", "maxLibraryDf", "stopFloor"],
  filterParams: ["minScore", "minUnits", "minUnitFraction", "strongScore", "minUnique", "uniqueBypass", "explainAway", "explainOrder", "maxSpread", "depScore", "depSpread"],
  // Best values on the 46 tuning APKs (truth.corrected.json).
  defaults: {
    idfBase: 0.5,
    idfPower: 2,
    maxLibraryDf: 0.01,
    stopFloor: 2,
    unitOverlap: 0.5,
    minScore: 0.2,
    minUnits: 2,
    minUnitFraction: 0.05,
    strongScore: 0.8,
    minUnique: 3,
    uniqueBypass: 0,
    explainAway: 0.3,
    explainOrder: "evidence",
    groupShare: 0.8,
    maxSpread: 0,
    depScore: 0.3, // tune 2026-12-21, depth-2 truth: micro F1 69.7% -> 72.4%
    depSpread: 4,
    topVersions: 5
  },

  create(params) {
    const idf = makeIdf(params.idfBase, params.idfPower);

    return {
      filter(libraries, overrides = {}) {
        return select(libraries, { ...params, ...overrides });
      },

      prepare: (index) => prepareWeights(index, params, idf),

      match(query, index, weights) {
        const appUnits = query.records;
        const perVersion = assignUnits(appUnits, index, weights, params.unitOverlap);
        const graph = query.modules?.length ? moduleGraph(query.modules) : null;
        const libraries = [];
        for (const library of index.libraries) {
          const result = describeLibrary(library, appUnits, perVersion, index, weights, idf, params.topVersions);
          if (!result) continue;
          if (graph) addGroup(result, graph, params.groupShare);
          libraries.push(result);
        }
        libraries.sort((a, b) => b.score - a.score);
        return { libraries: select(libraries, params) };
      }
    };
  }
};

// Steps 6 and 7: filters, explain-away, then dependency rescue. `libraries` is sorted by score; so is the result.
function select(libraries, p) {
  const kept = explainAway(libraries.filter((lib) => passes(lib, p)), p.explainAway, p.explainOrder);
  if (!(p.depScore > 0)) return kept;
  const rescued = rescueDependencies(libraries.filter((lib) => !passes(lib, p)), kept, p);
  return rescued.length ? [...kept, ...rescued].sort((a, b) => b.score - a.score) : kept;
}

// Step 7: the library's group. evidence.group = { root, size, spread } is saved; the graph and the app modules the
// library matched are kept off the JSON (used by the filters only).
function addGroup(result, graph, share) {
  const counts = result.matchedModules;
  const group = graph.groupOf(counts, share);
  if (!group) return;
  const libraryModules = Math.max(1, result.libraryModules);
  result.evidence.group = { root: group.root, size: group.size, spread: group.size / libraryModules };
  Object.defineProperty(result, "graph", { value: graph, enumerable: false });
}

// Step 7b. A candidate is rescued when its score is high enough and one of its matched app modules, or a module
// importing it, is inside the group of a kept library (the "parent"). The rescued library must still own enough
// of its evidence (explain-away against the kept ones).
function rescueDependencies(candidates, kept, p) {
  const parents = kept.filter((lib) => {
    const g = lib.evidence?.group;
    return lib.graph && g && g.root !== ROOT && g.spread <= p.depSpread;
  });
  if (parents.length === 0) return [];

  const claimed = new Set();
  for (const lib of kept) for (let i = 0; i < (lib.claims ?? []).length; i += 2) claimed.add(lib.claims[i]);

  const rescued = [];
  for (const lib of candidates) {
    if (!lib.graph || lib.matchedUnits < 1 || lib.score < p.depScore) continue;
    const modules = [...lib.matchedModules.keys()];
    const inside = (root) => modules.some((m) => lib.graph.dominates(root, m) || lib.graph.importers(m).some((i) => lib.graph.dominates(root, i)));
    const parent = parents.find((par) => par.name !== lib.name && inside(par.evidence.group.root));
    if (!parent) continue;
    if (p.explainAway > 0 && ownShare(lib, claimed) < p.explainAway) continue;
    rescued.push(Object.defineProperties({ ...lib, evidence: { ...lib.evidence, signal: "dependency", parent: parent.name } }, {
      claims: { value: lib.claims, enumerable: false },
      graph: { value: lib.graph, enumerable: false },
      matchedModules: { value: lib.matchedModules, enumerable: false }
    }));
  }
  return rescued;
}

function ownShare(lib, claimed) {
  const claims = lib.claims ?? [];
  let total = 0;
  let own = 0;
  for (let i = 0; i < claims.length; i += 2) {
    total += claims[i + 1];
    if (!claimed.has(claims[i])) own += claims[i + 1];
  }
  return total > 0 ? own / total : 1;
}

// Feature and unit weights of the whole index, computed once per index.
//   featureWeight      feature -> library IDF (stop-words left out)
//   unitTotals[v][u]   weight of unit u of version v
//   totalWeight[v]     weight of version v (sum of its units)
//   totalVersionWeight[v]   version-IDF weight of version v's distinct features (for the version Jaccard)
function prepareWeights(index, { maxLibraryDf, stopFloor }, idf) {
  const libraryCount = index.libraries.length;
  const limit = stopLimit(libraryCount, maxLibraryDf, stopFloor);
  const featureWeight = new Map();
  const unitTotals = index.versions.map((v) => new Float64Array(v.units));
  const totalVersionWeight = new Float64Array(index.versions.length);

  for (const [feature, postings] of index.entries()) {
    for (const [libraryId, versionIds] of versionsByLibrary(index, postings)) {
      const weight = idf(index.libraries[libraryId].versions.length, versionIds.size);
      if (weight > 0) for (const v of versionIds) totalVersionWeight[v] += weight;
    }

    const libraryDf = distinctLibraries(index, postings, limit);
    if (libraryDf > limit) continue; // stop-word
    const weight = idf(libraryCount, libraryDf);
    if (weight <= 0) continue;
    featureWeight.set(feature, weight);
    for (const packed of postings) unitTotals[versionOf(packed)][unitOf(packed)] += weight;
  }

  const totalWeight = unitTotals.map((units) => units.reduce((a, b) => a + b, 0));
  const moduleCount = index.versions.map((v) => new Set((v.refs ?? []).map((ref) => String(ref).split("#")[0])).size);
  return { featureWeight, unitTotals, totalWeight, totalVersionWeight, moduleCount };
}

// libraryId -> Set(versionId), for the postings of one feature.
function versionsByLibrary(index, postings) {
  const groups = new Map();
  for (const packed of postings) {
    const v = versionOf(packed);
    const library = index.versions[v].library;
    if (!groups.has(library)) groups.set(library, new Set());
    groups.get(library).add(v);
  }
  return groups;
}

// Steps 2 and 3: versionId -> { weight, usedUnits: Set(library unit), appUnits: Set(app unit index) }.
function assignUnits(appUnits, index, { featureWeight, unitTotals }, unitOverlap) {
  // Candidate pairs: [similarity, library unit, app unit index], grouped by library version.
  const pairsByVersion = new Map();
  appUnits.forEach((appUnit, a) => {
    const found = new Map(); // packed library unit -> weight of it found in this app unit
    for (const feature of appUnit.features) {
      const weight = featureWeight.get(feature);
      if (!weight) continue;
      for (const packed of index.lookup(feature)) found.set(packed, (found.get(packed) ?? 0) + weight);
    }
    for (const [packed, weight] of found) {
      const v = versionOf(packed);
      const total = unitTotals[v][unitOf(packed)];
      if (total <= 0 || weight < unitOverlap * total) continue;
      if (!pairsByVersion.has(v)) pairsByVersion.set(v, []);
      pairsByVersion.get(v).push([weight / total, unitOf(packed), a]);
    }
  });

  // Greedy one-to-one assignment, best pairs first (ties: lower unit, then lower app unit, so it is deterministic).
  const perVersion = new Map();
  for (const [v, pairs] of pairsByVersion) {
    pairs.sort((x, y) => y[0] - x[0] || x[1] - y[1] || x[2] - y[2]);
    const usedUnits = new Set();
    const usedAppUnits = new Set();
    let weight = 0;
    for (const [, unit, a] of pairs) {
      if (usedUnits.has(unit) || usedAppUnits.has(a)) continue;
      usedUnits.add(unit);
      usedAppUnits.add(a);
      weight += unitTotals[v][unit];
    }
    perVersion.set(v, { weight, usedUnits, appUnits: usedAppUnits });
  }
  return perVersion;
}

// Steps 4 and 5 for one library: its result entry, or null if no version matched anything.
function describeLibrary(library, appUnits, perVersion, index, weights, idf, topVersions) {
  const { totalWeight } = weights;
  const candidates = library.versions.filter((id) => perVersion.has(id) && totalWeight[id] > 0);
  if (candidates.length === 0) return null;

  const versions = candidates
    .map((id) => {
      const { weight, usedUnits } = perVersion.get(id);
      return { id, version: index.versions[id].version, coverage: weight / totalWeight[id], matchedUnits: usedUnits.size, units: index.versions[id].units };
    })
    .sort((a, b) => b.coverage - a.coverage || b.matchedUnits - a.matchedUnits);
  const best = versions[0]; // best coverage: gives the library score

  // The library's part of the app: app units that any of its versions was assigned to.
  const libraryAppUnits = new Set();
  for (const id of candidates) for (const a of perVersion.get(id).appUnits) libraryAppUnits.add(a);

  rankVersions(versions, library, libraryAppUnits, appUnits, perVersion, index, weights, idf);
  const { claims, unique } = evidenceOf(library, libraryAppUnits, appUnits, index, weights);
  const matchedModules = new Map(); // app module -> units of the best version matched there
  for (const a of perVersion.get(best.id).appUnits) matchedModules.set(appUnits[a].module, (matchedModules.get(appUnits[a].module) ?? 0) + 1);

  const result = {
    name: library.name,
    score: best.coverage,
    version: versions[0].version,
    matchedUnits: best.matchedUnits,
    units: best.units,
    unique,
    versions: versions.slice(0, topVersions).map(({ version, score, matchedUnits, units }) => ({ version, score, matchedUnits, units })),
    evidence: {
      appUnits: libraryAppUnits.size,
      appModules: matchedModules.size,
      candidateVersions: versions.length,
      bestCoverageVersion: best.version,
      versionMargin: versions.length > 1 ? versions[0].score - versions[1].score : null
    }
  };
  // Used by explain-away only; kept out of the saved JSON.
  Object.defineProperties(result, {
    claims: { value: claims, enumerable: false },
    matchedModules: { value: matchedModules, enumerable: false },
    libraryModules: { value: weights.moduleCount?.[best.id] ?? 0, enumerable: false }
  });
  return result;
}

// Step 5: sets each version's `score` (weighted Jaccard with version IDF) and sorts the versions by it.
// A version "finds" a feature when the feature is in one of the library units assigned to THAT version.
//   score = found / (version weight + weight of the library's part of the app - found)
function rankVersions(versions, library, libraryAppUnits, appUnits, perVersion, index, { totalVersionWeight }, idf) {
  const versionCount = library.versions.length;
  const found = new Map(); // versionId -> version-IDF weight found
  let appSide = 0; // version-IDF weight of the library's part of the app
  const seen = new Set();

  for (const a of libraryAppUnits) {
    for (const feature of appUnits[a].features) {
      if (seen.has(feature)) continue;
      seen.add(feature);

      const own = []; // [versionId, unit] pairs of this library that have the feature
      for (const packed of index.lookup(feature)) {
        const v = versionOf(packed);
        if (index.versions[v].library === library.id) own.push([v, unitOf(packed)]);
      }
      if (own.length === 0) continue;

      const weight = idf(versionCount, new Set(own.map(([v]) => v)).size);
      if (weight <= 0) continue;

      let anyVersion = false;
      const credited = new Set();
      for (const [v, unit] of own) {
        if (credited.has(v) || !perVersion.get(v)?.usedUnits.has(unit)) continue;
        credited.add(v);
        found.set(v, (found.get(v) ?? 0) + weight);
        anyVersion = true;
      }
      if (anyVersion) appSide += weight;
    }
  }

  for (const v of versions) {
    const f = found.get(v.id) ?? 0;
    const union = totalVersionWeight[v.id] + appSide - f;
    v.score = union > 0 ? f / union : 0;
  }
  versions.sort((a, b) => b.score - a.score || b.coverage - a.coverage || b.matchedUnits - a.matchedUnits);
}

// The app features this library can claim (flat list: feature, weight, feature, weight, ...) and how many of them
// no other library has.
function evidenceOf(library, libraryAppUnits, appUnits, index, { featureWeight }) {
  const claims = [];
  let unique = 0;
  const seen = new Set();
  for (const a of libraryAppUnits) {
    for (const feature of appUnits[a].features) {
      if (seen.has(feature)) continue;
      seen.add(feature);
      const weight = featureWeight.get(feature);
      if (!weight) continue;
      const postings = index.lookup(feature);
      if (!postings.some((p) => index.versions[versionOf(p)].library === library.id)) continue;
      claims.push(feature, weight);
      if (distinctLibraries(index, postings, 1) === 1) unique++;
    }
  }
  return { claims, unique };
}

// Step 6, the filters.
function passes(lib, p) {
  if (lib.matchedUnits < 1 || lib.score < p.minScore) return false;
  const uniqueEnough = (lib.unique ?? Infinity) >= p.minUnique || (p.uniqueBypass > 0 && lib.score >= p.uniqueBypass);
  if (!uniqueEnough) return false;
  if (p.maxSpread > 0 && lib.evidence?.group && lib.evidence.group.spread > p.maxSpread) return false;
  return lib.score >= p.strongScore || (lib.matchedUnits >= p.minUnits && lib.matchedUnits / lib.units >= p.minUnitFraction);
}

// Step 6, explain-away. `share` = 0 turns it off.
function explainAway(libraries, share, order = "evidence") {
  if (!(share > 0)) return libraries;
  if (order !== "evidence" && order !== "score") throw new Error(`assign: explainOrder must be "evidence" or "score", got "${order}".`);

  const claimsOf = (lib) => lib.claims ?? [];
  const evidence = (lib) => {
    let total = 0;
    for (let i = 1; i < claimsOf(lib).length; i += 2) total += claimsOf(lib)[i];
    return total;
  };
  const priority = new Map(libraries.map((lib) => [lib, order === "score" ? lib.score : evidence(lib)]));
  const byPriority = [...libraries].sort((a, b) => priority.get(b) - priority.get(a) || a.name.localeCompare(b.name));

  const claimed = new Set();
  const kept = new Set();
  for (const lib of byPriority) {
    const claims = claimsOf(lib);
    let total = 0;
    let own = 0;
    for (let i = 0; i < claims.length; i += 2) {
      total += claims[i + 1];
      if (!claimed.has(claims[i])) own += claims[i + 1];
    }
    if (total > 0 && own / total < share) continue; // mostly someone else's code
    for (let i = 0; i < claims.length; i += 2) claimed.add(claims[i]);
    kept.add(lib);
  }
  return libraries.filter((lib) => kept.has(lib));
}
