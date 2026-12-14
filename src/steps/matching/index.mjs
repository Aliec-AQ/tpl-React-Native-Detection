// The matchers the CLI knows. To add one: write a file that default-exports a definition (see assign.mjs and
// src/contract/contract.mjs) and register it here; it is then available as matcher.id in the config.
// Earlier matchers (idf, lsh, graph) are archived in ../workspace/archive/fingerprinters-and-matchers (next to this project folder).

import { createRegistry } from "../../contract/registry.mjs";
import { SCHEMA, assertMatcher, checkMatchResult } from "../../contract/contract.mjs";
import assign from "./assign.mjs";
import rare from "./rare.mjs";

export { ReverseIndex, indexPath } from "./reverse-index.mjs";
export { matchAndReport } from "./report.mjs";

export const matchers = createRegistry("matcher");
matchers.register(assign);
matchers.register(rare);

export function matcherFromOptions(options) {
  return assertMatcher(matchers.create(options.matcher, options.matcherParams));
}

const prepared = new WeakMap(); // index -> { matcher key -> state }: `prepare` runs once per index

// Runs the matcher and returns a checked MatchResult. Matchers only return { libraries }; the envelope
// (schema, matcher, scheme, query) is the same for all of them and is added here.
export function runMatcher(matcher, query, index) {
  let states = prepared.get(index);
  if (!states) prepared.set(index, (states = new Map()));
  const relevant = matcher.prepareParams ? Object.fromEntries(matcher.prepareParams.map((name) => [name, matcher.params[name]])) : matcher.params;
  const key = `${matcher.id}@${matcher.version}:${JSON.stringify(relevant)}`;
  if (!states.has(key)) states.set(key, matcher.prepare ? matcher.prepare(index) : null);

  const { libraries } = matcher.match(query, index, states.get(key));
  const features = new Set();
  for (const record of query.records) for (const f of record.features) features.add(f);

  const result = {
    schema: SCHEMA.match,
    matcher: { id: matcher.id, version: matcher.version, params: { ...matcher.params } },
    scheme: index.scheme,
    query: { source: query.source, units: query.records.length, features: features.size },
    libraries
  };

  const problems = checkMatchResult(result);
  if (problems.length > 0) throw new Error(`Matcher "${matcher.id}" broke the MatchResult contract: ${problems.join("; ")}.`);
  return result;
}
