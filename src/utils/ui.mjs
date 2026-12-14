// Terminal output: one line per stage, command output hidden unless --verbose.
//
//   ✔ install       4.1s
//   ✔ split         0.3s
//       1203 modules
//
// Notes logged while a stage runs are held back and printed under its result line,
// so they don't collide with the in-place "running..." line.

const tty = Boolean(process.stdout.isTTY);
const color = tty && !process.env.NO_COLOR;
const unicode =
  process.platform !== "win32" ||
  Boolean(process.env.WT_SESSION || process.env.TERM_PROGRAM || process.env.ConEmuANSI === "ON");

const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => paint(1, s);
const dim = (s) => paint(2, s);
const red = (s) => paint(31, s);
const green = (s) => paint(32, s);
const yellow = (s) => paint(33, s);
const cyan = (s) => paint(36, s);

const SYM = unicode
  ? { ok: "✔", fail: "✖", run: "›", warn: "!" }
  : { ok: "OK", fail: "FAIL", run: ">", warn: "!" };

let verbose = false;
export const setVerbose = (value) => { verbose = Boolean(value); };
export const isVerbose = () => verbose;

const state = { stage: null, lastDraw: 0, lastDecile: -1 };
let pending = null; // the in-place status line (TTY, quiet mode)

const clearLine = () => { if (pending && tty) process.stdout.write("\r\x1b[2K"); };
const redraw = () => { if (pending && tty) process.stdout.write(pending); };

function print(text = "") {
  clearLine();
  console.log(text);
  redraw();
}

const pad = (name) => name.padEnd(12);
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`.padStart(7);
const noteLine = (kind, text) => (kind === "warn" ? yellow(`${SYM.warn} ${text}`) : dim(text));

export function title(text, subtitle) {
  print(`\n${bold(text)}${subtitle ? "  " + dim(subtitle) : ""}\n`);
}

export function done(text) {
  print(`\n${green(SYM.ok)} ${bold(text)}`);
}

export function kv(label, value) {
  print(`  ${dim(label.padEnd(12))} ${value}`);
}

export function error(text) {
  clearLine();
  pending = null;
  console.error(`\n${red(SYM.fail)} ${text}`);
}

// Inside a stage the line waits for the stage's result line; otherwise (or with --verbose) it prints now.
function queue(kind, text) {
  for (const line of String(text).split("\n")) {
    if (state.stage && !verbose) state.stage.notes.push({ kind, text: line });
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

// Output of a command we ran; goes around the status line.
export function raw(text) {
  if (!text) return;
  clearLine();
  process.stdout.write(text.endsWith("\n") ? text : text + "\n");
  redraw();
}

export function stageStart(name) {
  state.stage = { name, notes: [], start: Date.now() };
  state.lastDecile = -1;
  if (verbose) {
    print(`  ${cyan(SYM.run)} ${name}`);
  } else if (tty) {
    pending = `  ${cyan(SYM.run)} ${pad(name)} ${dim("running...")}`;
    process.stdout.write(pending);
  }
}

function endStage(symbol) {
  const { stage } = state;
  if (!stage) return;
  clearLine();
  pending = null;
  print(`  ${symbol} ${pad(stage.name)} ${dim(secs(Date.now() - stage.start))}`);
  for (const n of stage.notes) print(`      ${noteLine(n.kind, n.text)}`);
  state.stage = null;
}

export const stageDone = () => endStage(green(SYM.ok));
export const stageFail = () => endStage(red(SYM.fail));

export function stageCached(name) {
  print(`  ${green(SYM.ok)} ${pad(name)} ${dim("cached".padStart(7))}`);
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
  if (!tty || (Date.now() - state.lastDraw < 100 && done < total)) return;
  state.lastDraw = Date.now();
  clearLine();
  pending = `  ${cyan(SYM.run)} ${pad(state.stage.name)} ${dim(text)}`;
  process.stdout.write(pending);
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
