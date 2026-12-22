// Module groups of an app: dominator subtrees of the Metro require graph.
//
// Module d dominates module m when every require path from the app's entry to m passes through d. Analogy: d is
// the only front door of a building, and everything you can only reach through that door belongs to that
// building. A package's index.js is usually such a door for its internal files, so a dominator subtree is a good
// guess for "one package plus its private dependencies". A module that several packages share has no single door
// and sits higher up. Idea from LibD (ICSE 2017) and LibFan (2026), adapted to Metro; see the project notes
// tpl/2026-12-15-openworld/OPEN-WORLD-NOTES.md. Used by the `assign` matcher (groupShare, maxSpread, depScore).
//
// Pure functions, no I/O. Input: [{ id, imports: [ids] }] (ModuleUnits or FingerprintFile.modules).

export const ROOT = -1; // virtual root: parent of every module nobody imports

// Immediate dominators (Cooper, Harvey, Kennedy 2001). Modules nobody imports hang under the virtual root, so a
// bundle with several entries (polyfills, the app entry) is still one tree. Returns Map(module -> idom).
export function dominators(modules) {
  const succ = new Map(modules.map((m) => [m.id, []]));
  const hasPred = new Set();
  for (const m of modules) {
    for (const t of m.imports ?? []) {
      if (!succ.has(t) || t === m.id) continue;
      succ.get(m.id).push(t);
      hasPred.add(t);
    }
  }
  succ.set(ROOT, modules.map((m) => m.id).filter((id) => !hasPred.has(id)));

  const order = []; // postorder
  const seen = new Set();
  const visit = (start) => {
    const stack = [[start, 0]];
    seen.add(start);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const next = succ.get(top[0]);
      if (top[1] < next.length) {
        const t = next[top[1]++];
        if (!seen.has(t)) { seen.add(t); stack.push([t, 0]); }
      } else { order.push(top[0]); stack.pop(); }
    }
  };
  visit(ROOT);
  // a cycle nobody outside imports is not reachable yet: hang its lowest id under the root
  for (const m of [...modules].sort((a, b) => a.id - b.id)) {
    if (!seen.has(m.id)) { succ.get(ROOT).push(m.id); order.pop(); visit(m.id); order.push(ROOT); }
  }

  const rpo = order.slice().reverse();
  const num = new Map(rpo.map((id, i) => [id, i]));
  const preds = new Map(rpo.map((id) => [id, []]));
  for (const [from, tos] of succ) for (const t of tos) preds.get(t)?.push(from);

  const idom = new Map([[ROOT, ROOT]]);
  const intersect = (a, b) => {
    while (a !== b) {
      while (num.get(a) > num.get(b)) a = idom.get(a);
      while (num.get(b) > num.get(a)) b = idom.get(b);
    }
    return a;
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of rpo) {
      if (n === ROOT) continue;
      let d;
      for (const p of preds.get(n)) if (idom.has(p)) d = d === undefined ? p : intersect(p, d);
      if (d !== undefined && idom.get(n) !== d) { idom.set(n, d); changed = true; }
    }
  }
  idom.delete(ROOT);
  return idom;
}

// Everything the matcher asks about the groups of one app.
//   size(d)            modules in d's subtree (ROOT: all modules)
//   dominates(d, m)    m is in d's subtree (a module dominates itself)
//   importers(m)       modules that import m
//   groupOf(counts, share)   the smallest group that holds at least `share` of a library's matched units:
//                      counts = Map(app module -> matched units). Gives { root, size }.
export function moduleGraph(modules) {
  const idom = dominators(modules);
  const children = new Map();
  for (const [n, d] of idom) {
    if (!children.has(d)) children.set(d, []);
    children.get(d).push(n);
  }

  // preorder numbers: d dominates m  <=>  pre(d) <= pre(m) < pre(d) + size(d)
  const pre = new Map();
  const depth = new Map([[ROOT, 0]]);
  const sizes = new Map();
  const preorder = [];
  const stack = [ROOT];
  while (stack.length) {
    const n = stack.pop();
    pre.set(n, preorder.length);
    preorder.push(n);
    for (const c of children.get(n) ?? []) { depth.set(c, depth.get(n) + 1); stack.push(c); }
  }
  for (let i = preorder.length - 1; i >= 0; i--) {
    const n = preorder[i];
    let s = 1;
    for (const c of children.get(n) ?? []) s += sizes.get(c);
    sizes.set(n, s);
  }
  sizes.set(ROOT, sizes.get(ROOT) - 1); // the virtual root is not a module

  const importers = new Map();
  for (const m of modules) {
    for (const t of m.imports ?? []) {
      if (t === m.id) continue;
      if (!importers.has(t)) importers.set(t, []);
      importers.get(t).push(m.id);
    }
  }

  const known = (m) => pre.has(m);
  const size = (d) => sizes.get(known(d) ? d : ROOT);
  const dominates = (d, m) => {
    if (d === ROOT) return true;
    if (!known(d) || !known(m)) return false;
    return pre.get(d) <= pre.get(m) && pre.get(m) < pre.get(d) + sizes.get(d);
  };

  function groupOf(counts, share) {
    let total = 0;
    const held = new Map(); // dominator -> matched units in its subtree
    for (const [m, n] of counts) {
      total += n;
      let d = known(m) ? m : ROOT;
      while (true) {
        held.set(d, (held.get(d) ?? 0) + n);
        if (d === ROOT) break;
        d = idom.get(d);
      }
    }
    if (total === 0) return null;
    let root = ROOT;
    for (const [d, n] of held) {
      if (n < share * total) continue;
      if (depth.get(d) > depth.get(root) || (depth.get(d) === depth.get(root) && sizes.get(d) < sizes.get(root))) root = d;
    }
    return { root, size: size(root) };
  }

  return { size, dominates, importers: (m) => importers.get(m) ?? [], groupOf, modules: modules.length };
}
