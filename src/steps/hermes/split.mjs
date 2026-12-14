import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fail, mkdir, rm, writeJson } from "../../utils/utils.mjs";
import * as ui from "../../utils/ui.mjs";

const MODULE_HEADER = /^\/\/ Module (\d+)(?: \((.*)\))?\s*$/;
const MODULE_BANNER = /^\/\/ === Module (\d+): (.*?) ===\s*$/;
const ORPHANS_BANNER = /^\/\/ === Orphan Functions ===\s*$/;

// hermes-decomp gives most modules their own "// Module N" block, but some are printed inline in the global
// function instead, with the id after the body:
//     __d((arg0, arg1, ...) => {
//       ...body...
//     }, 2, [3, 4]);
// (a module that has its own block appears here as `__d(() => { /* body not rendered: F1 */ }, 0, [1]);`,
// which doesn't match the start pattern). The body ends at the first line that starts with `}` at the
// indentation of the `__d(` line; the id is read from that line.
const INLINE_START = /^(\s*)__d\((?:async\s+)?(?:function\s*\w*\s*)?\([^)]*\)\s*(?:=>\s*)?\{\s*$/;
const INLINE_CLOSE = /^(\s*)\}/;
const INLINE_ID = /^\s*\}\s*,\s*(\d+)\b(.*)$/;

function cleanName(name) {
  return name && name.trim() && name.trim() !== "?" ? name.trim() : null;
}

// Writes one module_<id>.js per Metro module: the "// Module N" blocks, plus the modules printed inline in
// the global function. Whatever else the "Orphan Functions" section holds goes to orphans.js, which no later
// step reads. The decompiled file is streamed because an app's can be bigger than V8's maximum string.
// index.json goes last: its presence marks the stage as done.
export function splitDecompiled(inputFile, modulesDir, indexFile) {
  rm(modulesDir);
  mkdir(modulesDir);

  const modules = new Map(); // id -> { id, name, file, bytes, started, blank, inline?, dependencies? }
  const orphans = { file: "orphans.js", bytes: 0, started: false, blank: 0 };
  let current = null;
  let inline = null; // { indent, lines } while inside an inline module
  let pending = [];
  let pendingSize = 0;

  const flush = () => {
    if (current && pending.length) {
      const data = pending.join("");
      fs.appendFileSync(path.join(modulesDir, current.file), data);
      current.bytes += Buffer.byteLength(data);
    }
    pending = [];
    pendingSize = 0;
  };

  const open = (id, name) => {
    flush();
    let mod = modules.get(id);
    if (!mod) {
      mod = { id, name: null, file: `module_${id}.js`, bytes: 0, started: false, blank: 0 };
      modules.set(id, mod);
      fs.writeFileSync(path.join(modulesDir, mod.file), "");
    }
    mod.name ??= cleanName(name);
    current = mod;
  };

  const finishInline = (closing) => {
    const { indent, start, lines } = inline;
    inline = null;

    const hit = INLINE_ID.exec(closing);
    if (!hit) {
      ui.warn(`An inline module in the global function ends with a line without an id, so it was left in orphans.js: ${closing.trim().slice(0, 120)}`);
      pending.push([start, ...lines, closing].join("\n") + "\n");
      return;
    }

    const id = Number(hit[1]);
    if (modules.has(id)) return; // it has its own block already

    const cut = indent.length + 2; // the body is indented one level deeper than the `__d(` line
    const body = lines.map((l) => (l.startsWith(" ".repeat(cut)) ? l.slice(cut) : l.trimStart()));
    while (body.length && body[body.length - 1].trim() === "") body.pop();

    const mod = { id, name: null, file: `module_${id}.js`, bytes: 0, started: true, blank: 0, inline: true };
    mod.dependencies = (/\[([^\]]*)\]/.exec(hit[2])?.[1] ?? "").split(",").map((d) => d.trim()).filter(Boolean).map(Number);
    const data = body.join("\n") + "\n";
    fs.writeFileSync(path.join(modulesDir, mod.file), data);
    mod.bytes = Buffer.byteLength(data);
    modules.set(id, mod);
  };

  const line = (text) => {
    let m;
    if (inline) {
      if ((m = INLINE_CLOSE.exec(text)) && m[1].length <= inline.indent.length) return finishInline(text);
      inline.lines.push(text);
      return;
    }
    if ((m = MODULE_BANNER.exec(text))) return open(Number(m[1]), m[2]);
    if ((m = MODULE_HEADER.exec(text))) return open(Number(m[1]), m[2]);
    if (ORPHANS_BANNER.test(text)) {
      flush();
      fs.writeFileSync(path.join(modulesDir, orphans.file), "");
      current = orphans;
      return;
    }
    if (current === orphans && (m = INLINE_START.exec(text))) {
      inline = { indent: m[1], start: text, lines: [] };
      return;
    }
    if (!current) return; // text before the first module header

    if (text.trim() === "") {
      if (current.started) current.blank++; // trailing blank lines are dropped
      return;
    }
    const chunk = (current.blank ? "\n".repeat(current.blank) : "") + (current.started ? text : text.trimStart()) + "\n";
    current.started = true;
    current.blank = 0;
    pending.push(chunk);
    pendingSize += chunk.length;
    if (pendingSize > (1 << 20)) flush();
  };

  const fd = fs.openSync(inputFile, "r");
  try {
    const decoder = new StringDecoder("utf8");
    const buffer = Buffer.allocUnsafe(8 << 20);
    let carry = "";
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      const parts = (carry + decoder.write(buffer.subarray(0, read))).split("\n");
      carry = parts.pop();
      for (const p of parts) line(p.endsWith("\r") ? p.slice(0, -1) : p);
    }
    carry += decoder.end();
    if (carry) line(carry.endsWith("\r") ? carry.slice(0, -1) : carry);
  } finally {
    fs.closeSync(fd);
  }
  if (inline) {
    ui.warn(`An inline module in the global function never ended; its text was kept in orphans.js (it starts with: ${inline.start.trim()})`);
    pending.push([inline.start, ...inline.lines].join("\n") + "\n");
    inline = null;
  }
  flush();

  if (modules.size === 0) {
    fail("No '// Module N' headers found in the decompiled output; the splitter needs updating for this format.");
  }

  const index = [...modules.values()]
    .sort((a, b) => a.id - b.id)
    .map(({ id, name, file, bytes, inline, dependencies }) => ({ id, name, file, bytes, ...(inline && { inline, dependencies }) }));

  writeJson(indexFile, index);
  const inlineCount = index.filter((m) => m.inline).length;
  ui.note(`Split into ${index.length} modules${inlineCount ? ` (${inlineCount} found inline in the global function)` : ""}.`);
}
