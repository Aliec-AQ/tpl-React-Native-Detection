// Just enough semver for the versions in a package.json: does a concrete version satisfy what the truth names?
//   "1.2.3" "=1.2.3" "v1.2.3"   exactly that version
//   "~1.2.3"                    >=1.2.3 <1.3.0          "~1.2" >=1.2.0 <1.3.0
//   "^1.2.3"                    >=1.2.3 <2.0.0          "^0.2.3" >=0.2.3 <0.3.0     "^0.0.3" exactly 0.0.3
//   ">=1.2.3" ">1.2.3" "<=" "<" a bound                 "1.x" "1.2.x" "*" "latest" ""  any in that range
// A pre-release version ("1.0.0-beta.1") only satisfies a spec that names exactly it.

const numbers = (text) => {
  const m = /^v?(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?/.exec(text.trim());
  if (!m) return null;
  const part = (s) => (s === undefined || /[xX*]/.test(s) ? null : Number(s));
  return [Number(m[1]), part(m[2]), part(m[3])];
};

const compare = (a, b) => { for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0); return 0; };

export function satisfies(version, spec) {
  if (version === spec) return true;
  const s = String(spec ?? "").trim();
  if (s === "" || s === "*" || s === "latest" || s === "x") return !/-/.test(version);
  if (/-/.test(version)) return version === s.replace(/^[=v]+/, "");

  const v = numbers(version);
  if (!v) return false;
  const op = /^(~|\^|>=|<=|>|<|=)?\s*(.*)$/.exec(s);
  const base = numbers(op[2]);
  if (!base) return false;
  const full = [base[0], base[1] ?? 0, base[2] ?? 0];

  switch (op[1]) {
    case "~": return compare(v, full) >= 0 && compare(v, base[1] === null ? [base[0] + 1, 0, 0] : [base[0], base[1] + 1, 0]) < 0;
    case "^": {
      const upper = base[0] > 0 || base[1] === null ? [base[0] + 1, 0, 0] : base[1] > 0 || base[2] === null ? [0, base[1] + 1, 0] : [0, 0, base[2] + 1];
      return compare(v, full) >= 0 && compare(v, upper) < 0;
    }
    case ">=": return compare(v, full) >= 0;
    case ">": return compare(v, full) > 0;
    case "<=": return compare(v, full) <= 0;
    case "<": return compare(v, full) < 0;
    default: { // exact, or an x-range such as 1.x / 1.2
      if (base[1] === null) return v[0] === base[0];
      if (base[2] === null) return v[0] === base[0] && v[1] === base[1];
      return compare(v, full) === 0;
    }
  }
}

// ---------- full package.json ranges (used by expand-truth; `satisfies` above is left as it is for scoring) ----------
//   "^1.0.0 || ^2.0.0"   any alternative        ">=1.2.0 <2.0.0" ">= 1.2"   every comparator        "1.2.0 - 1.4.0"  hyphen range

const preParts = (version) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(version).trim());
  return m ? { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null } : null;
};

// Orders two concrete versions; a pre-release comes before its release. Unparsable versions sort first.
export function compareVersions(a, b) {
  const x = preParts(a), y = preParts(b);
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0);
  const core = compare(x.core, y.core);
  if (core !== 0) return core;
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  const p = x.pre.split("."), q = y.pre.split(".");
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined) return -1;
    if (q[i] === undefined) return 1;
    const numeric = /^\d+$/.test(p[i]) && /^\d+$/.test(q[i]);
    const d = numeric ? Number(p[i]) - Number(q[i]) : p[i] < q[i] ? -1 : p[i] > q[i] ? 1 : 0;
    if (d !== 0) return d;
  }
  return 0;
}

const comparators = (alternative) => {
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(alternative);
  if (hyphen) return [`>=${hyphen[1]}`, `<=${hyphen[2]}`];
  return alternative.replace(/(>=|<=|>|<|=|~|\^)\s+/g, "$1").split(/\s+/).filter(Boolean);
};

// One comparator as npm reads it -> [[op, version], ...] bounds (all must hold) plus its pre-release core, or null.
function bounds(comparator) {
  const m = /^(~|\^|>=|<=|>|<|=)?v?(\d+|[xX*])?(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+\S*)?$/.exec(comparator);
  if (!m) return null;
  const op = m[1] ?? "";
  const part = (s) => (s === undefined || /[xX*]/.test(s) ? null : Number(s));
  const [M, mi, p] = [part(m[2]), part(m[3]), part(m[4])];
  const pre = m[5] && M !== null && mi !== null && p !== null ? m[5] : null;
  const v = (a, b, c, tag = null) => `${a}.${b}.${c}${tag ? `-${tag}` : ""}`;
  const low = v(M ?? 0, mi ?? 0, p ?? 0, pre);
  const preCore = pre ? [M, mi, p] : null;
  if (M === null) return { list: op === "<" ? [["<", "0.0.0-0"]] : [], preCore: null }; // *, x, "" (any); "<*" nothing
  const nextMajor = v(M + 1, 0, 0), nextMinor = v(M, (mi ?? 0) + 1, 0);
  let list;
  switch (op) {
    case "~": list = [[">=", low], ["<", mi === null ? nextMajor : nextMinor]]; break;
    case "^": list = [[">=", low], ["<", M > 0 || mi === null ? nextMajor : mi > 0 || p === null ? nextMinor : v(0, 0, p + 1)]]; break;
    case ">=": list = [[">=", low]]; break;
    case ">": list = [mi === null ? [">=", nextMajor] : p === null ? [">=", nextMinor] : [">", low]]; break;
    case "<=": list = [mi === null ? ["<", nextMajor] : p === null ? ["<", nextMinor] : ["<=", low]]; break;
    case "<": list = [["<", low]]; break;
    default: list = mi === null ? [[">=", low], ["<", nextMajor]] : p === null ? [[">=", low], ["<", nextMinor]] : [["=", low]];
  }
  return { list, preCore };
}

const holds = (version, [op, bound]) => {
  const c = compareVersions(version, bound);
  return op === ">=" ? c >= 0 : op === ">" ? c > 0 : op === "<=" ? c <= 0 : op === "<" ? c < 0 : c === 0;
};

// npm semantics: a pre-release version only matches when a comparator of the same alternative names a pre-release
// of the same major.minor.patch ("^1.0.0-beta.2" accepts 1.0.0-beta.5, "^1.0.0" never accepts 2.0.0-rc.1).
export function satisfiesRange(version, range) {
  const v = preParts(version);
  if (!v) return false;
  const text = String(range ?? "").trim();
  if (text === "latest") return v.pre === null;
  return text.split("||").some((alternative) => {
    const parsed = comparators(alternative.trim()).map(bounds);
    if (parsed.some((b) => b === null)) return false;
    if (v.pre !== null && !parsed.some((b) => b.preCore && compare(b.preCore, v.core) === 0)) return false;
    return parsed.every((b) => b.list.every((bound) => holds(version, bound)));
  });
}

// The highest version in the list that satisfies the range, or null.
export function maxSatisfying(versions, range) {
  let best = null;
  for (const version of versions) {
    if (satisfiesRange(version, range) && (best === null || compareVersions(version, best) > 0)) best = version;
  }
  return best;
}

// True when `satisfies` (and so tune's scoring) understands the range as it is: one comparator, no "||".
export function isSimpleRange(range) {
  const text = String(range ?? "").trim();
  if (text.includes("||") || /\s/.test(text)) return false;
  if (text === "" || text === "*" || text === "latest" || text === "x") return true;
  return numbers(text.replace(/^(~|\^|>=|<=|>|<|=)/, "")) !== null;
}
