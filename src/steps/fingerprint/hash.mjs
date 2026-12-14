// 32-bit hashing for fingerprints. Features are unsigned 32-bit integers (see contract.mjs). If collisions ever
// become a problem in a big index, move to 53 bits here and bump the fingerprinters' versions.

// FNV-1a of a string: simple, fast and the same on every machine.
export function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
