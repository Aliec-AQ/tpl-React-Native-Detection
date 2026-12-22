// Terminal output: one line per stage; command output hidden unless --verbose. Notes logged during a stage are
// printed under its result line. Long loops run in a live box (last lines, running stage, progress bar) redrawn
// in place and replaced by one summary line at the end. Not a TTY, or --verbose: plain lines, no cursor moves.
// Terminals without Unicode get ASCII frames.

import fs from "node:fs";

const unicode =
  process.platform !== "win32" ||
  Boolean(process.env.WT_SESSION || process.env.TERM_PROGRAM || process.env.ConEmuANSI === "ON");

function defaultOutput() {
  const tty = Boolean(process.stdout.isTTY);
  return {
    tty,
    color: tty && !process.env.NO_COLOR,
    unicode,
    write: (s) => process.stdout.write(s),
    writeErr: (s) => process.stderr.write(s),
    columns: () => process.stdout.columns || 80,
    rows: () => process.stdout.rows || 24
  };
}

let out = defaultOutput();

const paint = (code, s) => (out.color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => paint(1, s);
const dim = (s) => paint(2, s);
const red = (s) => paint(31, s);
const green = (s) => paint(32, s);
const yellow = (s) => paint(33, s);
const cyan = (s) => paint(36, s);
const c256 = (n, s) => paint(`38;5;${n}`, s);

const GLYPHS = {
  unicode: {
    ok: "✔", fail: "✖", run: "›", warn: "▲",
    tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│", lt: "├", rt: "┤",
    tdown: "┬", tup: "┴", cross: "┼",
    full: "█", empty: "░", partial: ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"], dot: "·",
    spin: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
  },
  ascii: {
    ok: "OK", fail: "FAIL", run: ">", warn: "!",
    tl: "+", tr: "+", bl: "+", br: "+", h: "-", v: "|", lt: "+", rt: "+",
    tdown: "+", tup: "+", cross: "+",
    full: "#", empty: ".", partial: [""], dot: "-",
    spin: ["|", "/", "-", "\\"]
  }
};
const G = () => (out.unicode ? GLYPHS.unicode : GLYPHS.ascii);

let verbose = false;
export const setVerbose = (value) => { verbose = Boolean(value); };
export const isVerbose = () => verbose;

const state = { stage: null, lastDraw: 0, lastDecile: -1, bannerShown: false };
let pending = null; // the running stage: { name, text, start } (TTY, quiet mode)
let live = null;    // the live box: { title, unit, total, done, start, window, lines }
let drawn = 0;      // lines of the box currently on screen
let ticker = null;

// Cursor control only on a terminal, and not with --verbose (streamed command output would break it).
const inPlace = () => out.tty && !verbose;

// For tests: swap stdout/stderr for fakes. Resets the screen state.
export function setOutput(overrides = {}) {
  out = { ...defaultOutput(), ...overrides };
  pending = null;
  live = null;
  drawn = 0;
  state.stage = null;
  state.bannerShown = Boolean(overrides.noBanner);
  if (ticker) clearInterval(ticker);
  ticker = null;
}

// ---------- pure rendering ----------

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/y;

const strip = (text) => String(text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
export const visibleLength = (text) => strip(text).length;

// Cuts a line to `width` visible characters, keeping colour codes intact. A line as wide as the terminal
// would wrap and break the cursor arithmetic, so callers pass columns - 1.
export function fitLine(text, width) {
  text = String(text);
  if (width <= 0) return "";
  if (visibleLength(text) <= width) return text;
  let result = "";
  let seen = 0;
  let i = 0;
  let styled = false;
  while (i < text.length && seen < width - 1) {
    ANSI.lastIndex = i;
    const m = ANSI.exec(text);
    if (m) { result += m[0]; styled = true; i += m[0].length; continue; }
    result += text[i++];
    seen++;
  }
  return result + (styled ? "\x1b[0m" : "") + "…";
}

// Pads (or cuts) to exactly `width` visible characters.
const fit = (text, width) => {
  const cut = fitLine(text, width);
  return cut + " ".repeat(Math.max(0, width - visibleLength(cut)));
};

export const clock = (ms) => {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60));
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${mm.padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
};

// A progress bar `width` cells wide, with eighth-cell steps where the terminal has them.
export function bar(fraction, width) {
  const g = G();
  const f = Math.max(0, Math.min(1, Number(fraction) || 0));
  const eighths = Math.round(f * width * 8);
  const full = Math.floor(eighths / 8);
  const part = g.partial.length > 1 ? g.partial[eighths % 8] : "";
  const empty = width - full - (part ? 1 : 0);
  return cyan(g.full.repeat(full) + part) + dim(g.empty.repeat(Math.max(0, empty)));
}

const countText = ({ done, total, unit }) => (total ? `${done}/${total} ${unit}` : `${done} ${unit}`);
const spinner = (now) => { const s = G().spin; return cyan(s[Math.floor(now / 100) % s.length]); };

function pendingText(status, now) {
  if (typeof status === "string") return status;
  const elapsed = now - status.start >= 1000 ? `  ${dim(secs(now - status.start).trim())}` : "";
  return `${spinner(now)} ${pad(status.name)} ${dim(status.text)}${elapsed}`;
}

function eta(area, now) {
  if (!area.total || !area.done || area.done >= area.total) return "";
  const left = ((now - area.start) / area.done) * (area.total - area.done);
  return `ETA ${clock(left)}`;
}

// The lines of the box, top to bottom. Framed when there is room, three plain lines otherwise.
export function renderArea({ live: area, pending: status, width, height = Infinity, now = Date.now() }) {
  const g = G();
  const W = Math.min(width - 1, 110);
  const room = area ? Math.min(area.window, height - 7) : 0;

  if (!area || W < 30 || room < 1) {
    // compact: header, a few lines, the running stage
    const lines = [];
    if (area) {
      lines.push(`${cyan(g.run)} ${bold(area.title)}  ${dim(`${countText(area)}  ${clock(now - area.start)}`)}`);
      const n = Math.max(0, Math.min(area.window, height - 2 - (status ? 1 : 0)));
      for (const line of n ? area.lines.slice(-n) : []) lines.push(`  ${line}`);
    }
    if (status) lines.push(area ? `  ${pendingText(status, now)}` : pendingText(status, now));
    return lines.map((line) => fitLine(line, width - 1));
  }

  const inner = W - 4;
  const row = (text) => `${dim(g.v)} ${fit(text, inner)} ${dim(g.v)}`;
  const rule = (left, right) => dim(left + g.h.repeat(W - 2) + right);

  const name = ` ${bold(area.title)} `;
  const time = ` ${clock(now - area.start)} `;
  const fill = Math.max(1, W - 3 - visibleLength(name) - time.length - 1);
  const lines = [`${dim(g.tl + g.h)}${name}${dim(g.h.repeat(fill))}${dim(time)}${dim(g.h + g.tr)}`];

  // a fixed number of rows, so the box keeps its height while it fills
  const shown = area.lines.slice(-room);
  for (let i = 0; i < room; i++) lines.push(row(shown[i - (room - shown.length)] ?? ""));
  lines.push(row(status ? pendingText(status, now) : ""));
  lines.push(rule(g.lt, g.rt));

  const count = countText(area);
  if (area.total) {
    const fraction = area.done / area.total;
    const tail = `  ${count}  ${String(Math.floor(fraction * 100)).padStart(3)}%  ${eta(area, now)}`.trimEnd();
    const barWidth = Math.max(5, Math.min(40, inner - tail.length));
    lines.push(row(`${bar(fraction, barWidth)}${dim(tail)}`));
  } else {
    lines.push(row(`${spinner(now)} ${dim(count)}`));
  }
  lines.push(rule(g.bl, g.br));
  return lines.map((line) => fitLine(line, width - 1));
}

// Escape sequence that moves from the end of a box of `n` lines back to its start and erases it.
export const eraseArea = (n) => (n <= 0 ? "" : `\r${n > 1 ? `\x1b[${n - 1}A` : ""}\x1b[0J`);

// A table with a box frame. columns: [{ header, align: "left" | "right" }], rows: arrays of cell text
// (colour codes allowed). highlight: index of a row to print in bold.
export function renderTable(columns, rows, { highlight = -1 } = {}) {
  const g = G();
  const widths = columns.map((c, i) => Math.max(visibleLength(c.header), ...rows.map((r) => visibleLength(r[i] ?? ""))));
  const cell = (text, i) => {
    const gap = " ".repeat(widths[i] - visibleLength(text));
    return columns[i].align === "right" ? gap + text : text + gap;
  };
  const line = (cells) => `${dim(g.v)} ${cells.join(` ${dim(g.v)} `)} ${dim(g.v)}`;
  const rule = (l, m, r) => dim(l + widths.map((w) => g.h.repeat(w + 2)).join(m) + r);
  return [
    rule(g.tl, g.tdown, g.tr),
    line(columns.map((c, i) => bold(cell(c.header, i)))),
    rule(g.lt, g.cross, g.rt),
    ...rows.map((r, j) => line(r.map((text, i) => (j === highlight ? bold(cell(text ?? "", i)) : cell(text ?? "", i))))),
    rule(g.bl, g.tup, g.br)
  ];
}

// ---------- screen ----------

function clearArea() {
  if (!drawn) return;
  out.write(eraseArea(drawn));
  drawn = 0;
}

function drawArea() {
  if (!inPlace()) return;
  const lines = renderArea({ live, pending, width: out.columns(), height: out.rows() });
  if (!lines.length) return;
  out.write(lines.join("\n"));
  drawn = lines.length;
  state.lastDraw = Date.now();
}

const redrawArea = () => { clearArea(); drawArea(); };

// Spinner and clocks keep moving while something runs (no effect while the event loop is busy).
function syncTicker() {
  const wanted = inPlace() && (live || pending);
  if (wanted && !ticker) {
    ticker = setInterval(() => { if (drawn) redrawArea(); }, 120);
    ticker.unref?.();
  } else if (!wanted && ticker) {
    clearInterval(ticker);
    ticker = null;
  }
}

// A permanent line: above the box, never overwritten.
function pin(text = "", stream = "out") {
  clearArea();
  (stream === "err" ? out.writeErr : out.write)(`${text}\n`);
  drawArea();
}

// A line of output. Inside a live box on a terminal it goes into the box; otherwise it is printed.
function print(text = "") {
  if (live && inPlace()) {
    for (const line of String(text).split("\n")) if (strip(line).trim()) live.lines.push(line);
    if (live.lines.length > live.window) live.lines.splice(0, live.lines.length - live.window);
    redrawArea();
    return;
  }
  pin(text);
}

process.on("exit", () => { if (drawn) out.write("\n"); });

// ---------- public API ----------

const pad = (name) => name.padEnd(12);
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`.padStart(7);
const timeColor = (ms, text) => (ms >= 60_000 ? yellow(text) : dim(text));
const noteLine = (kind, text) => (kind === "warn" ? `${bold(yellow(G().warn))} ${yellow(text)}` : dim(text));
const ruleWidth = () => Math.min((out.tty ? out.columns() : 80) - 1, 72);

function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
  } catch {
    return "";
  }
}

// The name of the tool in a two-line block font, coloured left to right. Once per run, terminals only.
export function bannerLines(version = readVersion()) {
  const tagline = "third-party library detection for React Native (Hermes)";
  if (!out.unicode) return [`${bold("tpl-rn")} ${dim(`v${version}`)}  ${dim(tagline)}`];
  const art = ["▀█▀ █▀█ █   ▄▄ █▀█ █▄ █", " █  █▀▀ █▄▄    █▀▄ █ ▀█"];
  const palette = [51, 45, 39, 33, 69, 99, 135, 171];
  const shade = (line) => [...line].map((ch, i) =>
    ch === " " ? ch : c256(palette[Math.floor((i / line.length) * palette.length)], ch)).join("");
  return [
    `  ${shade(art[0])}   ${bold("tpl-rn")} ${dim(`v${version}`)}`,
    `  ${shade(art[1])}   ${dim(tagline)}`
  ];
}

export function title(text, subtitle) {
  const g = G();
  if (live && inPlace()) return print(bold(text)); // a library inside a loop: one line in the box
  if (!state.bannerShown && out.tty && out.columns() >= 60) {
    state.bannerShown = true;
    pin("");
    for (const line of bannerLines()) pin(line);
  }
  const head = `${g.h}${g.h} ${bold(cyan(text))}${subtitle ? "  " + dim(subtitle) : ""} `;
  print(`\n${head}${dim(g.h.repeat(Math.max(3, ruleWidth() - visibleLength(head))))}\n`);
}

export function done(text) {
  print(`\n${green(G().ok)} ${bold(green(text))}`);
}

export function kv(label, value) {
  print(`${dim(G().v)} ${cyan(label.padEnd(12))} ${value}`);
}

// hint: a second, dimmed line with what to do about it.
export function error(text, hint = null) {
  pending = null;
  syncTicker();
  const tag = out.color ? paint("1;97;41", " ERROR ") : G().fail;
  pin(`\n${tag} ${red(text)}`, "err");
  if (hint) pin(`  ${dim(`Hint: ${hint}`)}`, "err");
}

// Ctrl+C: takes the live box and the running line off the screen and says how to carry on.
// removed: the half-finished outputs that were deleted.
export function interrupted(removed = []) {
  clearArea();
  live = null;
  pending = null;
  state.stage = null;
  syncTicker();
  const lines = [`\n${bold(yellow(G().warn))} ${bold("Stopped.")} Finished stages are kept: run the same command again to carry on.`];
  if (removed.length) lines.push(dim(`  Deleted the unfinished ${removed.length === 1 ? "output" : "outputs"}: ${removed.join(", ")}`));
  for (const text of lines) out.writeErr(`${text}\n`);
}

// The total time of a long run, after its last line (only on a terminal, and only past a minute).
export function finished(ms) {
  if (!out.tty || ms < 60_000) return;
  pin(dim(`\n  finished in ${clock(ms)}`));
}

// A failed item inside a loop: stays on screen, unlike the lines of the live box.
export function failed(text) {
  pin(`  ${red(G().fail)} ${text}`);
}

// Inside a stage the line waits for the stage's result line; otherwise (or with --verbose) it prints now.
// Warnings inside a live box are pinned so they are not scrolled away.
function queue(kind, text) {
  for (const line of String(text).split("\n")) {
    if (state.stage && !verbose) state.stage.notes.push({ kind, text: line });
    else if (kind === "warn" && live) pin(`    ${noteLine(kind, line)}`);
    else print(`    ${noteLine(kind, line)}`);
  }
}

export const note = (text) => queue("note", text);
export const warn = (text) => queue("warn", text);

// Only shown with --verbose.
export function detail(text) {
  if (!verbose) return;
  for (const line of String(text).split("\n")) print(`    ${dim(line)}`);
}

// Output of a command we ran; goes around the running line (into the box inside a live box).
export function raw(text) {
  if (!text) return;
  if (live && inPlace()) return print(text);
  clearArea();
  out.write(text.endsWith("\n") ? text : text + "\n");
  drawArea();
}

// Prints a framed table (see renderTable).
export function table(columns, rows, options) {
  for (const line of renderTable(columns, rows, options)) print(`  ${line}`);
}

export function stageStart(name) {
  state.stage = { name, notes: [], start: Date.now() };
  state.lastDecile = -1;
  if (verbose) {
    print(`  ${cyan(G().run)} ${name}`);
  } else if (out.tty) {
    clearArea();
    pending = { name, text: "running...", start: state.stage.start };
    drawArea();
    syncTicker();
  }
}

function endStage(ok) {
  const { stage } = state;
  if (!stage) return;
  clearArea();
  pending = null;
  syncTicker();
  const ms = Date.now() - stage.start;
  const line = `  ${ok ? green(G().ok) : red(G().fail)} ${pad(stage.name)} ${timeColor(ms, secs(ms))}`;
  state.stage = null;
  // inside a live box a failure and its notes stay on screen; a success goes into the box
  const keep = !ok && live ? pin : print;
  keep(line);
  for (const n of stage.notes) (n.kind === "warn" && live ? pin : keep)(`      ${noteLine(n.kind, n.text)}`);
}

export const stageDone = () => endStage(true);
export const stageFail = () => endStage(false);

export function stageCached(name) {
  print(`  ${green(G().ok)} ${pad(name)} ${dim("cached".padStart(7))}`);
}

export function progress(done, total, label = "modules") {
  if (!state.stage) return;
  const text = `${done}/${total} ${label}`;

  if (verbose) {
    const decile = Math.floor((done / total) * 10);
    if (decile !== state.lastDecile && done < total) {
      state.lastDecile = decile;
      print(`    ${dim(text)}`);
    }
    return;
  }
  if (!out.tty || (Date.now() - state.lastDraw < 100 && done < total)) return;
  clearArea();
  const fraction = total ? done / total : 0;
  pending = { name: state.stage.name, text: live ? text : `${bar(fraction, 20)} ${text}`, start: state.stage.start };
  drawArea();
}

// A one-line task that looks like a pipeline stage.
export function taskSync(name, fn) {
  stageStart(name);
  try {
    const result = fn();
    stageDone();
    return result;
  } catch (e) {
    stageFail();
    throw e;
  }
}

// ---------- live box ----------

// Starts a live box for a loop. total may be null when the count is not known in advance.
export function liveStart(name, { total = null, unit = "items", window = 6 } = {}) {
  if (live) liveEnd();
  live = { title: name, unit, total, done: 0, start: Date.now(), window, lines: [] };
  if (!inPlace()) {
    pin(`  ${cyan(G().run)} ${name}${total ? dim(`  ${total} ${unit}`) : ""}`);
    return;
  }
  redrawArea();
  syncTicker();
}

// One item of the loop finished.
export function liveStep(count = 1) {
  if (!live) return;
  live.done += count;
  if (inPlace() && (Date.now() - state.lastDraw >= 50 || live.done === live.total)) redrawArea();
}

// Replaces the box with one summary line. extra: text after the count, such as "2 failed".
export function liveEnd({ ok = true, extra = "" } = {}) {
  if (!live) return;
  const area = live;
  clearArea();
  live = null;
  syncTicker();
  const g = G();
  const symbol = ok ? green(g.ok) : red(g.fail);
  const sep = ` ${dim(g.dot)} `;
  pin(`  ${symbol} ${pad(area.title)} ${countText(area)}${sep}${dim(clock(Date.now() - area.start))}${extra ? sep + (ok ? extra : red(extra)) : ""}`);
}

export const isInPlace = inPlace;

// A plain line of output that keeps out of the way of the running line.
export const line = (text = "") => print(text);
export const scoreBar = (fraction, width = 10) => bar(fraction, width);
// A coloured status mark: "ok" (✔ green), "warn" (▲ yellow) or "fail" (✖ red).
export const mark = (kind) => ({ ok: green(G().ok), warn: yellow(G().warn), fail: red(G().fail) })[kind] ?? kind;
export const heading = (text, subtitle) => print(`\n  ${bold(text)}${subtitle ? "  " + dim(subtitle) : ""}`);
