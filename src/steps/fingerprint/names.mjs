// Fingerprint from the NAMES a function uses: property names, identifier-like strings, globals, long strings. Their
// order only matters within a small window. Inspired by Debun (ASE 2025, "property-order graphs"): bundlers and
// compilers rename local variables and rewrite syntax, but they cannot rename the properties code reads and writes.
//
// What comparing our builds with real apps showed (expo-linear-gradient 15.0.8):
//   - the same prop is written as `<X colors={...}/>` (JSX attribute), `o.colors = ...`, `o["colors"] = ...` or
//     listed in `_objectWithoutProperties(p, ["colors", ...])`, so `.colors` and `S:colors` are made ONE name
//   - one build inlines a small helper, the other calls it, and statements come in a different order, so the
//     features are single names plus UNORDERED pairs of nearby names, not ordered k-grams
//   - `.default` (module interop) and Metro module ids are in every module and are dropped
//
//   w          names on each side that form a pair with a name (0 = single names only)
//   minNames   units with fewer distinct names are skipped (getters, wrappers: every library has them)
//   singles    also emit each distinct name as a feature
//   small      a unit with fewer than minNames names still gives its single names when one of them is at least this
//              long (0 = off). Tiny libraries (expo-splash-screen: 8 functions, most with 1-2 names) would otherwise
//              be invisible; long names like .preventAutoHideAsync are rare, and the matcher's IDF weighs them
//
// Used with the `assign` / `rare` matchers, whose IDF makes common names (.length, .push, g:Object) weigh almost nothing.

import { fnv1a } from "./hash.mjs";

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const PREFIX = /^(\.|S:|g:|R:)/;
const DROPPED = new Set([".default", "S:MOD", "S:use strict", ".prototype", ".__esModule"]);

// The name a token stands for, or null for structure tokens, locals and numbers.
export function nameOf(token) {
  if (DROPPED.has(token)) return null;
  if (token.startsWith(".")) return token.slice(1) ? "." + token.slice(1) : null;
  if (token.startsWith("S:")) {
    const value = token.slice(2);
    if (value === "") return null;
    return IDENTIFIER.test(value) ? "." + value : token; // obj["colors"] is obj.colors
  }
  if (token.startsWith("T:")) return token.length > 2 ? "S:" + token.slice(2) : null;
  if (token.startsWith("g:") || token.startsWith("R:")) return token;
  return null;
}

// The unit's names in order, with immediate repeats collapsed.
export function nameStream(tokens) {
  const names = [];
  for (const token of tokens) {
    const name = nameOf(token);
    if (name !== null && name !== names[names.length - 1]) names.push(name);
  }
  return names;
}

// Order-free hash of two names: (a, b) and (b, a) give the same feature.
function pairHash(a, b) {
  const [x, y] = a < b ? [a, b] : [b, a];
  return fnv1a(x + "\u0000" + y);
}

export default {
  id: "names",
  version: 3,
  granularity: "unit",
  defaults: { w: 3, minNames: 4, singles: true, small: 10 },

  create({ w, minNames, singles, small }) {
    if (w < 0 || minNames < 1) throw new Error("names: w must be at least 0 and minNames at least 1.");

    return {
      fingerprint(unit) {
        const names = nameStream(unit.tokens);
        const distinct = new Set(names);
        if (distinct.size < minNames) {
          const hasLongName = small > 0 && [...distinct].some((n) => n.replace(PREFIX, "").length >= small);
          if (!hasLongName) return null;
          return [...distinct].map(fnv1a); // single names only: too few names for pairs to mean anything
        }

        const features = new Set();
        for (let i = 0; i < names.length; i++) {
          if (singles) features.add(fnv1a(names[i]));
          for (let j = i + 1; j <= i + w && j < names.length; j++) {
            if (names[j] !== names[i]) features.add(pairHash(names[i], names[j]));
          }
        }
        return [...features];
      }
    };
  }
};
