// expand-truth: adds the transitive dependencies of every library in a ground-truth file, so the truth lists the
// whole dependency tree an app ships and not only the packages its package.json names. Pure apart from
// `getPackument`, which the caller supplies (src/truth/registry.mjs reads the npm registry; tests pass a fake).
//
// Rules:
//   - Only `dependencies` are followed. peerDependencies are provided by the app (and are in its own truth if it
//     uses them); devDependencies are never shipped.
//   - Each dependency range resolves to the highest published version that satisfies it, as a fresh npm install
//     would today. The app was built earlier, so a deeper version may differ from the one in the APK.
//   - An added library is written with the range its parent declares ("invariant@^2.2.4") when tune's scoring
//     understands that range, else with no version (any version counts). Several parents give several entries.
//   - Libraries already in the app's truth keep their entries and are not added again.
//   - `drop` removes libraries from the truth and from the tree (web-only packages such as react-dom).
//   - `noExpand` libraries stay in the truth but their dependencies are not followed (tooling-heavy packages).
//   - `skip(name)` true: the dependency is build tooling (src/truth/tooling.mjs); it is neither added nor followed.
//   - `depth` 1 adds only the direct dependencies of the truth's libraries; Infinity the whole tree. The CLI default is 2
//     (DEFAULT_TRUTH_DEPTH in src/cli/options.mjs); this function defaults to Infinity.

import { parseLibraryRef } from "../cli/commands/tune/evaluate.mjs";
import { isSimpleRange, maxSatisfying } from "../utils/semver.mjs";

const EXPAND_TRUTH_VERSION = "2"; // 2: skip (build tooling) // bump when the output for the same input changes

// Dependency specs that are not a version range on the registry.
export function nonRegistryReason(spec) {
  const s = String(spec ?? "").trim();
  if (s.startsWith("npm:")) return "npm alias";
  if (/^(file|link|workspace|portal|patch):/.test(s)) return "local path";
  if (/^(git|git\+\w+|github|gitlab|bitbucket|https?):/.test(s) || /^[\w.-]+\/[\w.-]+(#.*)?$/.test(s)) return "git or URL";
  return null;
}

// The version of the packument that `spec` stands for: a dist-tag, an exact version or the highest in a range.
export function resolveVersion(packument, spec) {
  const tags = packument?.["dist-tags"] ?? {};
  const versions = Object.keys(packument?.versions ?? {});
  const s = String(spec ?? "").trim();
  if (s === "" || s === "latest") return tags.latest ?? maxSatisfying(versions, "*");
  if (tags[s]) return tags[s];
  if (packument.versions[s]) return s;
  return maxSatisfying(versions, s) ?? (s === "*" ? tags.latest ?? null : null);
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// How an added library is written: one entry per distinct simple range, or the bare name if any range is not simple.
function entriesFor(name, ranges) {
  const list = [...ranges];
  if (list.length === 0 || list.some((r) => !isSimpleRange(r) || r === "" || r === "*" || r === "latest")) return [name];
  return list.sort().map((r) => `${name}@${r}`);
}

// truthJson: { app: ["lib", "lib@1.2.3", { name, version }] }.
// Returns { truth, via, unresolved, stats, version }; stats[].skipped lists the tooling left out:
//   truth        the expanded truth, same shape (original entries first, in their order, then the added ones by name)
//   via          { app: { lib: "root > parent > lib" } } for every added library (a shortest path)
//   unresolved   [{ app, name, spec, parent, reason }] dependencies that could not be followed
//   stats        [{ app, original, dropped, added }]
export async function expandTruth(truthJson, { getPackument, depth = Infinity, noExpand = [], drop = [], skip = () => false, concurrency = 8, onPackage = () => {} } = {}) {
  if (typeof getPackument !== "function") throw new Error("expandTruth needs getPackument(name).");
  const dropSet = new Set(drop);
  const stopSet = new Set(noExpand);

  // one request per package for the whole file, however many apps share it
  const packuments = new Map();
  const fetchOne = (name) => {
    if (!packuments.has(name)) {
      packuments.set(name, Promise.resolve().then(() => getPackument(name)).then(
        (p) => { onPackage(name); return { packument: p ?? null, error: p ? null : "not on the registry" }; },
        (e) => { onPackage(name); return { packument: null, error: e.message }; }
      ));
    }
    return packuments.get(name);
  };

  const truth = {}, via = {}, unresolved = [], stats = [];

  for (const [app, refs] of Object.entries(truthJson)) {
    const kept = refs.filter((ref) => !dropSet.has(parseLibraryRef(ref).name));
    const truthNames = new Set(kept.map((ref) => parseLibraryRef(ref).name));
    const added = new Map(); // name -> Set(range)
    const paths = {};
    const visited = new Set(); // name@version already expanded
    const skipped = new Set();

    let level = kept.map((ref) => {
      const { name, version } = parseLibraryRef(ref);
      return { name, spec: version ?? "", path: [name], parent: null };
    });

    for (let d = 0; level.length > 0 && d < depth; d++) {
      const names = [...new Set(level.map((n) => n.name))];
      const fetched = new Map(names.map((name, i) => [name, i]));
      const results = await mapLimit(names, concurrency, fetchOne);
      const nextLevel = [];

      for (const node of level) {
        if (stopSet.has(node.name) || skip(node.name)) continue; // a tooling library named in the truth stays, unexpanded
        const reason = nonRegistryReason(node.spec);
        if (reason) { unresolved.push({ app, name: node.name, spec: node.spec, parent: node.parent, reason }); continue; }
        const { packument, error } = results[fetched.get(node.name)];
        if (!packument) { unresolved.push({ app, name: node.name, spec: node.spec, parent: node.parent, reason: error }); continue; }
        const version = resolveVersion(packument, node.spec);
        if (!version) { unresolved.push({ app, name: node.name, spec: node.spec, parent: node.parent, reason: "no published version satisfies it" }); continue; }
        const key = `${node.name}@${version}`;
        if (visited.has(key)) continue;
        visited.add(key);

        const dependencies = packument.versions[version]?.dependencies ?? {};
        for (const [dep, range] of Object.entries(dependencies)) {
          if (dropSet.has(dep) || truthNames.has(dep)) continue;
          if (skip(dep)) { skipped.add(dep); continue; }
          if (!added.has(dep)) { added.set(dep, new Set()); paths[dep] = [...node.path, dep].join(" > "); }
          if (!nonRegistryReason(range)) added.get(dep).add(String(range).trim());
          nextLevel.push({ name: dep, spec: String(range).trim(), path: [...node.path, dep], parent: node.name });
        }
      }
      level = nextLevel;
    }

    const extra = [...added.keys()].sort().flatMap((name) => entriesFor(name, added.get(name)));
    truth[app] = [...kept, ...extra];
    via[app] = Object.fromEntries([...added.keys()].sort().map((name) => [name, paths[name]]));
    stats.push({ app, original: refs.length, dropped: refs.length - kept.length, added: added.size, skipped: [...skipped].sort() });
  }

  return { truth, via, unresolved, stats, version: EXPAND_TRUTH_VERSION };
}

// Which truth libraries bring in the most added libraries (by the first name of each `via` path), over all apps.
export function topContributors(via, limit = 10) {
  const counts = new Map();
  for (const paths of Object.values(via)) {
    for (const p of Object.values(paths)) {
      const root = p.split(" > ")[0];
      counts.set(root, (counts.get(root) ?? 0) + 1);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
}
