// How much a feature is worth. A feature that many libraries share (`.length`, `g:Object`) says nothing about any
// one of them; a feature only one library has is strong evidence.

import { versionOf } from "./reverse-index.mjs";

// Inverse document frequency: n = number of documents (libraries, or versions of one library), df = how many of
// them have the feature. idfBase lifts the curve, idfPower makes rare features count more.
export const makeIdf = (base, power) => (n, df) => Math.max(0, Math.log((n + 1) / (df + 1)) + base) ** power;

// A feature found in more libraries than this is a stop-word and weighs 0.
export const stopLimit = (libraryCount, maxLibraryDf, stopFloor) => Math.max(stopFloor, maxLibraryDf * libraryCount);

// Number of distinct libraries among `postings`. Counting stops once it passes `cap` (the answer is then "more
// than cap", which is all a stop-word test needs), so common features stay cheap.
export function distinctLibraries(index, postings, cap = Infinity) {
  const seen = new Set();
  for (const packed of postings) {
    seen.add(index.versions[versionOf(packed)].library);
    if (seen.size > cap) break;
  }
  return seen.size;
}
