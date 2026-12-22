// The shapes the pieces of TPL detection use to talk to each other. A new fingerprinter or matcher is one
// file plus one `register` line; nothing else has to know about it. How pipeline stages hand files to each
// other is in pipeline.mjs; the add and detect pipelines are in src/pipeline/.
//
//   modules (src/normalize)   canonical tokens per function
//     | units.mjs
//     v
//   Unit / ModuleUnits        input of every fingerprinter
//     | Fingerprinter.fingerprint()
//     v
//   FingerprintFile           output of every fingerprinter; the same format for a library version and an
//     |                       app, written to disk so fingerprinting happens once
//     | ReverseIndex.addVersion()   (libraries only)
//     v
//   ReverseIndex              feature -> postings (library, version, unit); facts only, no scoring
//     | Matcher.match(query, index)
//     v
//   MatchResult               output of every matcher
//
// Features are unsigned 32-bit integers. A fingerprinter turns whatever it looks at (token k-grams, a
// processing order graph, ...) into a set of them, and the index and matchers only ever see those.
//
// Unit             { id: "12#f3", module: 12, kind: "top" | "fn", ordinal, tokens: string[] }
//                  One function, or a module's top level. `tokens` are canonical tokens with STATEMENT_END
//                  included; the first token of a function is its header.
//
// ModuleUnits      { id: 12, file: "module_12.js", imports: [3, 7], units: Unit[] }
//                  `imports` are the Metro module ids this module requires.
//
// Fingerprinter    { id, version, params, granularity: "unit" | "module", fingerprint(input) -> number[] | null }
//                  The input is a Unit ("unit") or a ModuleUnits ("module", for fingerprints that look at a
//                  whole module or the graph). Returns unique unsigned 32-bit integers, or null / [] if
//                  there is nothing worth indexing. Must be deterministic.
//                  Optional: prepare(modules: ModuleUnits[]) -> context. Called once per fingerprinted set of
//                  modules (one library version, or one app) before any fingerprint() call, and its result is
//                  passed as the second argument: fingerprint(input, context). For fingerprints that need
//                  the other modules too, such as the import graph.
//
// FingerprintRecord  { ref, module, kind: "top" | "fn" | "module", size, features: number[] }
//                  `ref` is the unit id ("m<id>" for module granularity), `size` its token count.
//                  The pipeline sorts and dedupes `features`.
//
// FingerprintFile  { schema: "tpl-fp/1", scheme, source, modules: [{ id, file, imports, units }],
//                    records: FingerprintRecord[], stats, generatedAt }
//                  source: { kind: "library", name, version } | { kind: "app", apk, sha }
//
// Scheme           { fingerprinter: { id, version, granularity, params }, normalizer }
//                  Everything that decides whether two feature sets are comparable. Files and indexes with
//                  different scheme keys are never mixed.
//
// Matcher          { id, version, params, prepare?(index) -> state, match(query, index, state) -> MatchResult }
//                  `query` is the app's FingerprintFile. `prepare` runs once per index and its result is
//                  passed to every `match`.
//
// MatchResult      { schema: "tpl-match/1", matcher, scheme, query: { source, units, features },
//                    libraries: [{ name, score, version?, versions: [{ version, score, ... }], ... }] }
//                  Required: name, score (higher is better, sorted descending) and `versions` (best first,
//                  may be empty). Anything else a matcher adds is kept as is.

import { NORMALIZER_VERSION } from "../steps/normalize/index.mjs";

export const SCHEMA = Object.freeze({
  fingerprints: "tpl-fp/1",
  index: "tpl-index/1",
  match: "tpl-match/1"
});

const GRANULARITIES = ["unit", "module"];

export function describeScheme(fingerprinter) {
  return {
    fingerprinter: {
      id: fingerprinter.id,
      version: fingerprinter.version,
      granularity: fingerprinter.granularity,
      params: { ...fingerprinter.params }
    },
    normalizer: NORMALIZER_VERSION
  };
}

function paramsKey(params) {
  return Object.keys(params).sort().map((key) => `${key}${params[key]}`).join("-");
}

// File-name-safe identifier of a scheme, e.g. "winnow-v1-k5-minTokens12-w4-n3".
export function schemeKey(scheme) {
  const { id, version, params } = scheme.fingerprinter;
  const parts = [id, `v${version}`, paramsKey(params), `n${scheme.normalizer}`].filter(Boolean);
  return parts.join("-").replace(/[^A-Za-z0-9._-]/g, "_");
}

export const sameScheme = (a, b) => schemeKey(a) === schemeKey(b);

// Identifier of a matcher instance, used in file names.
export function matcherKey(matcher) {
  return [matcher.id, `v${matcher.version}`, paramsKey(matcher.params)].filter(Boolean).join("-").replace(/[^A-Za-z0-9._-]/g, "_");
}

export function assertFingerprinter(f) {
  const problems = [];
  if (!f.id || typeof f.version !== "number") problems.push("needs an id and a numeric version");
  if (!GRANULARITIES.includes(f.granularity)) problems.push(`granularity must be one of ${GRANULARITIES.join(", ")}`);
  if (typeof f.fingerprint !== "function") problems.push("needs a fingerprint() function");
  if (f.prepare !== undefined && typeof f.prepare !== "function") problems.push("prepare must be a function");
  if (problems.length) throw new Error(`Invalid fingerprinter "${f.id ?? "?"}": ${problems.join("; ")}.`);
  return f;
}

export function assertMatcher(m) {
  const problems = [];
  if (!m.id || typeof m.version !== "number") problems.push("needs an id and a numeric version");
  if (typeof m.match !== "function") problems.push("needs a match() function");
  if (problems.length) throw new Error(`Invalid matcher "${m.id ?? "?"}": ${problems.join("; ")}.`);
  return m;
}

// Problems found in a MatchResult; an empty list means it follows the contract.
export function checkMatchResult(result) {
  const problems = [];
  if (result?.schema !== SCHEMA.match) problems.push(`schema must be ${SCHEMA.match}`);
  if (!Array.isArray(result?.libraries)) return [...problems, "libraries must be an array"];

  let previous = Infinity;
  result.libraries.forEach((lib, i) => {
    const where = `libraries[${i}]`;
    if (typeof lib.name !== "string") problems.push(`${where}.name must be a string`);
    if (!Number.isFinite(lib.score)) problems.push(`${where}.score must be a number`);
    else if (lib.score > previous) problems.push(`${where} is out of order (sort by score, best first)`);
    else previous = lib.score;
    if (!Array.isArray(lib.versions)) problems.push(`${where}.versions must be an array`);
    else if (lib.versions.some((v) => typeof v.version !== "string" || !Number.isFinite(v.score))) {
      problems.push(`${where}.versions entries need { version: string, score: number }`);
    }
  });
  return problems;
}
