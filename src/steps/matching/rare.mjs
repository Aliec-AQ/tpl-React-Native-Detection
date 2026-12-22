// Matcher "rare": finds a library by its RARE features sitting close together in the app, not by code similarity.
//
// A rare feature is one that at most `rareDf` libraries of the index have (1 = only this library): error messages,
// native component names, unusual property names. Metro numbers a package's files next to each other, so the rare
// features of a library that is really in the app show up in a short run of nearby module ids. This ignores how
// the code is written, so a library that the app's compiler rewrote (other Babel helpers, split functions) is
// still found as long as its names survive.
//
// Per library version:
//   total    distinct rare features of the version (versions with fewer than minRare are skipped)
//   hits     rare features of the version found in the app, counted in the densest run of app module ids that
//            spans max(8, localityWindow x the version's module count)
//   score    hits / total; kept when score >= minScore and hits >= minHits. The library gets its best version.
//
// rescue > 0 (the default, best setup): run `assign` first (all its params apply) and only ADD the libraries assign
// did not report whose rare score is >= rescue. rescue = 0: report the rare matcher alone.
//
// Params: rareDf, minRare, minHits, minScore, localityWindow, rescue, topVersions, plus assign's params.

import { versionOf } from "./reverse-index.mjs";
import { distinctLibraries } from "./weights.mjs";
import assign from "./assign.mjs";

export default {
  id: "rare",
  version: 4, // 3: assign 5 (module groups); 4: assign 6 (dependency rescue on)
  prepareParams: ["rareDf", "rescue", ...assign.prepareParams], // in rescue mode the state holds assign's too
  filterParams: [], // rescue mixes two matchers: tune matches again instead of filtering
  defaults: {
    ...assign.defaults,
    rareDf: 1,
    minRare: 5,
    minHits: 4,
    minScore: 0.5,
    localityWindow: 3,
    rescue: 0.5
  },

  create(params) {
    // assign keeps its own minScore: rare's minScore is for rare scores only
    const base = params.rescue > 0 ? assign.create({ ...params, minScore: assign.defaults.minScore }) : null;

    return {
      filter: (libraries) => libraries,

      prepare(index) {
        const rare = new Map(); // rare feature -> [versionId] (distinct)
        const totals = new Float64Array(index.versions.length);
        for (const [feature, postings] of index.entries()) {
          if (distinctLibraries(index, postings, params.rareDf) > params.rareDf) continue;
          const versions = [...new Set(Array.from(postings, versionOf))];
          rare.set(feature, versions);
          for (const v of versions) totals[v]++;
        }
        const moduleCount = index.versions.map((v) => new Set((v.refs ?? []).map((ref) => String(ref).split("#")[0])).size);
        return { rare, totals, moduleCount, base: base ? base.prepare(index) : null };
      },

      match(query, index, state) {
        const found = rareLibraries(query, index, state, params);
        if (!base) return { libraries: found };

        const { libraries } = base.match(query, index, state.base);
        const reported = new Set(libraries.map((lib) => lib.name));
        for (const lib of found) if (!reported.has(lib.name) && lib.score >= params.rescue) libraries.push(lib);
        libraries.sort((a, b) => b.score - a.score);
        return { libraries };
      }
    };
  }
};

// The libraries the rare features alone find, best score first.
function rareLibraries(query, index, { rare, totals, moduleCount }, { minRare, minHits, minScore, localityWindow, topVersions }) {
  // Each rare feature counts once, in the app module where it is first seen.
  const firstModule = new Map();
  for (const record of query.records) {
    for (const f of record.features) if (rare.has(f) && !firstModule.has(f)) firstModule.set(f, record.module);
  }

  const hitsByVersion = new Map(); // versionId -> Map(app module -> hits)
  for (const [f, module] of firstModule) {
    for (const v of rare.get(f)) {
      if (!hitsByVersion.has(v)) hitsByVersion.set(v, new Map());
      const modules = hitsByVersion.get(v);
      modules.set(module, (modules.get(module) ?? 0) + 1);
    }
  }

  const versionsByLibrary = new Map(); // libraryId -> [{ id, version, score, hits, total }]
  for (const [v, modules] of hitsByVersion) {
    const total = totals[v];
    if (total < minRare) continue;
    let all = 0;
    for (const n of modules.values()) all += n;
    const inside = Math.round(all * localityOf(modules, Math.max(8, localityWindow * moduleCount[v])));
    const library = index.versions[v].library;
    if (!versionsByLibrary.has(library)) versionsByLibrary.set(library, []);
    versionsByLibrary.get(library).push({ id: v, version: index.versions[v].version, score: inside / total, hits: inside, total });
  }

  const libraries = [];
  for (const [library, versions] of versionsByLibrary) {
    versions.sort((a, b) => b.score - a.score || b.hits - a.hits);
    const best = versions[0];
    if (best.score < minScore || best.hits < minHits) continue;
    libraries.push({
      name: index.libraries[library].name,
      score: best.score,
      version: best.version,
      matchedUnits: best.hits,
      units: best.total,
      unique: best.hits,
      versions: versions.slice(0, topVersions).map(({ version, score, hits, total }) => ({ version, score, matchedUnits: hits, units: total })),
      evidence: { signal: "rare", rareHits: best.hits, rareTotal: best.total }
    });
  }
  return libraries.sort((a, b) => b.score - a.score);
}

// Share of `weights` (app module id -> weight) inside the densest window of `span` consecutive module ids.
export function localityOf(weights, span) {
  const entries = [...weights].sort((a, b) => a[0] - b[0]);
  let total = 0;
  for (const [, w] of entries) total += w;
  if (total <= 0) return 0;

  let best = 0;
  let inside = 0;
  let start = 0;
  for (let end = 0; end < entries.length; end++) {
    inside += entries[end][1];
    while (entries[end][0] - entries[start][0] >= span) inside -= entries[start++][1];
    if (inside > best) best = inside;
  }
  return best / total;
}
