import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { ROOT } from "./constants.mjs";
import * as ui from "./ui.mjs";
import { recordTiming } from "./timing.mjs";

export function fail(message) {
  throw new Error(message);
}

export function mkdir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function rm(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

export function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function realPath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

export function subdirs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
}

// Folders of the output directory that hold pipeline data, not libraries. Scoped packages are stored as
// "_scope_name" (safeName turns "@scope/name" into that), so "starts with _" can NOT be used to tell them apart.
const INTERNAL_OUTPUT_DIRS = new Set(["_apks", "_fingerprints", "_index", "_tune"]);

// The package folders of an output directory, scoped packages included.
export const packageFolders = (output) => subdirs(output).filter((name) => !INTERNAL_OUTPUT_DIRS.has(name));

export function safeName(value) {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function pkgPath(base, name) {
  return path.join(base, ...name.split("/"));
}

export function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

export function readText(file) {
  return fs.readFileSync(file, "utf8");
}

// Absolute path with forward slashes, for display.
export function slash(p) {
  return path.resolve(p).replace(/\\/g, "/");
}

// Same, lower-cased on Windows, for comparing paths.
export function pathKey(p) {
  const s = slash(p);
  return process.platform === "win32" ? s.toLowerCase() : s;
}

// npm and npx are .cmd files on Windows and only run through a shell, which needs quoting.
const needsShell = (command) => process.platform === "win32" && (command === "npm" || command === "npx");
const quoteArg = (arg) => (/[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg);

const TAIL_LINES = 40;
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

function saveLog(command, output) {
  try {
    const dir = path.join(ROOT, ".cache", "logs");
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(dir, `${stamp}-${safeName(path.basename(command))}.log`);
    fs.writeFileSync(file, output);
    return file;
  } catch {
    return null;
  }
}

// Runs a command and waits for it. Output is hidden unless --verbose; when the command fails the error
// carries the last lines of output and the path of the full log.
//   capture  return stdout
//   live     stream the output (default: only with --verbose)
export function execute(command, args, { cwd = ROOT, env = process.env, capture = false, live } = {}) {
  const shell = needsShell(command);
  const streaming = !capture && (live ?? ui.isVerbose());

  const result = spawnSync(command, shell ? args.map(quoteArg) : args, {
    cwd,
    env,
    stdio: streaming ? "inherit" : ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    shell,
    windowsHide: true,
    maxBuffer: 256 * 1024 * 1024
  });

  if (result.error) throw result.error;

  const output = [result.stdout, result.stderr].filter(Boolean).join("\n").replace(ANSI, "").trim();
  if (!streaming && !capture && ui.isVerbose()) ui.raw(output);

  if (result.status !== 0) {
    let message = `Command failed (exit ${result.status}): ${command} ${args.join(" ")}`;
    let logFile = null;
    if (!streaming && output) {
      logFile = saveLog(command, output);
      const lines = output.split("\n");
      message += `\n\n${lines.slice(-TAIL_LINES).join("\n")}`;
      if (lines.length > TAIL_LINES) {
        message += `\n\n(last ${TAIL_LINES} of ${lines.length} lines${logFile ? `; full output: ${logFile}` : ""})`;
      }
      message += "\n(run again with --verbose to watch the commands run)";
    }
    throw Object.assign(new Error(message), { output, logFile });
  }

  return capture ? (result.stdout ?? "").trim() : "";
}

// Async version of execute() for work that runs in parallel (npm view, npm pack). Always captures.
// timeoutMs: kill the whole process tree after that long and reject with an error whose message starts with
// `timeoutLabel` (default "timeout").
export function executeAsync(command, args, { cwd = ROOT, env = process.env, timeoutMs = 0, timeoutLabel = "timeout" } = {}) {
  const shell = needsShell(command);

  return new Promise((resolve, reject) => {
    const child = spawn(command, shell ? args.map(quoteArg) : args, {
      cwd, env, stdio: ["ignore", "pipe", "pipe"], shell, windowsHide: true
    });
    const out = [];
    const err = [];
    let timedOut = false;
    const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs) : null;
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (status) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`${timeoutLabel} after ${Math.round(timeoutMs / 1000)} s: ${command} ${args.join(" ")}`));
      const stdout = Buffer.concat(out).toString("utf8");
      if (status === 0) return resolve(stdout.trim());

      const output = [stdout, Buffer.concat(err).toString("utf8")].filter(Boolean).join("\n").replace(ANSI, "").trim();
      const tail = output.split("\n").slice(-TAIL_LINES).join("\n");
      reject(Object.assign(new Error(`Command failed (exit ${status}): ${command} ${args.join(" ")}\n\n${tail}`), { output }));
    });
  });
}

// Kills a child process and everything it started.
function killTree(child) {
  if (process.platform === "win32") {
    try { spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); return; } catch { /* fall through */ }
  }
  child.kill("SIGKILL");
}

// Runs fn over items with at most `limit` in flight. fn must handle its own errors.
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return results;
}

// Outputs of the stages running right now. A stage's output counts as "done" once it exists, so when the run is
// stopped (Ctrl+C) these are deleted: a half-written decompiled.js must not be taken as cached next time.
const running = new Set();
export const runningOutputs = () => [...running];
export function removeRunningOutputs() {
  const removed = [...running];
  for (const output of removed) rm(output);
  running.clear();
  return removed;
}

// Runs a stage unless its marker (the first output) exists. A failed or interrupted stage leaves no partial output.
// outputs: a path or a list of paths. timing: { kind, item } for the timing row; quiet: no stage lines, for
// stages that run concurrently.
export async function runStage(name, outputs, fn, { timing, quiet = false } = {}) {
  const files = [outputs].flat();
  if (fs.existsSync(files[0])) {
    if (!quiet) ui.stageCached(name);
    return;
  }

  if (!quiet) ui.stageStart(name);
  const started = performance.now();
  for (const file of files) running.add(file);
  const release = () => { for (const file of files) running.delete(file); };
  try {
    await fn();
    const missing = files.find((file) => !fs.existsSync(file));
    if (missing) fail(`Stage "${name}" did not produce ${missing}`);
  } catch (error) {
    release();
    for (const file of files) rm(file);
    if (!quiet) ui.stageFail();
    recordTiming(name, performance.now() - started, false, timing);
    throw error;
  }
  release();
  if (!quiet) ui.stageDone();
  recordTiming(name, performance.now() - started, true, timing);
}

export function archiveAndPruneOutput({ dir, installDir, archiveFile }) {
  const temporaryArchive = `${archiveFile}.${process.pid}.tmp`;
  rm(temporaryArchive);

  try {
    execute("tar", ["-czf", temporaryArchive, "-C", path.dirname(dir), path.basename(dir)]);
    rm(archiveFile);
    fs.renameSync(temporaryArchive, archiveFile);
  } catch (error) {
    rm(temporaryArchive);
    throw error;
  }

  rm(installDir);
  rm(dir);
  return archiveFile;
}

export function hashFile(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(8 << 20);
    for (let n; (n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}
