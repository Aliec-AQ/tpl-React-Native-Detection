// "Did you mean ...?" for typos in commands, flags, stages and config keys.

// Levenshtein distance, with a swap of two neighbouring letters counted as one edit ("tnue" -> "tune").
export function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

// The closest candidate, or null when none is close: at most a third of the word's letters wrong (at least 1),
// or the word is the start of exactly one candidate ("det" -> "detect").
export function closest(word, candidates) {
  const w = String(word).toLowerCase();
  if (!w) return null;
  const prefixed = candidates.filter((c) => c.toLowerCase().startsWith(w));
  if (prefixed.length === 1) return prefixed[0];
  let best = null;
  let bestDistance = Infinity;
  for (const c of candidates) {
    const distance = editDistance(w, c.toLowerCase());
    if (distance < bestDistance) { best = c; bestDistance = distance; }
  }
  return bestDistance <= Math.max(1, Math.floor(w.length / 3)) ? best : null;
}

// ' Did you mean "x"?' or "" (to append to an error message).
export function didYouMean(word, candidates, format = (c) => `"${c}"`) {
  const match = closest(word, candidates);
  return match ? ` Did you mean ${format(match)}?` : "";
}
