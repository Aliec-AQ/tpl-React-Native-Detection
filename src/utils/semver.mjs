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
