// doctor: checks that this machine can run the pipeline (Node, npm, @babel/parser, the React Native environment,
// hermesc, hermes-decomp, the Node heap, the output folder, the index and the tune truth file). Each check gives
// ok, warn or fail and, when it is not ok, how to fix it by hand. It only reports: it never installs or changes
// anything.
//
// Everything the checks read from the machine goes through a probe object, so tests can replace it.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import v8 from "node:v8";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { ENV, HEAP_MB, ROOT } from "../../utils/constants.mjs";
import { packageFolders } from "../../utils/utils.mjs";
import * as ui from "../../utils/ui.mjs";

const MIN_NODE = "20.0.0"; // package.json engines
const ENV_NODE = "22.11.0"; // React Native 0.89 (environment/package.json engines)
const MIN_FREE_MB = 10 * 1024;

const versionAtLeast = (version, min) => {
  const a = version.replace(/^v/, "").split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i];
  return true;
};

// ---------- what the checks read from the machine ----------

function tryRun(command, args) {
  const shell = process.platform === "win32" && (command === "npm" || command === "npx");
  // npm on Windows is a .cmd file and needs a shell; one command string avoids Node's DEP0190 warning
  const result = shell
    ? spawnSync([command, ...args].join(" "), { encoding: "utf8", shell, windowsHide: true, timeout: 15_000 })
    : spawnSync(command, args, { encoding: "utf8", windowsHide: true, timeout: 15_000 });
  if (result.error) return { ok: false, output: "", error: result.error.code ?? result.error.message };
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
  return { ok: result.status === 0, output, error: result.status === 0 ? null : `exit ${result.status}` };
}

function defaultProbe() {
  return {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.versions.node,
    heapLimitMb: v8.getHeapStatistics().heap_size_limit / 1024 / 1024,
    totalMemMb: os.totalmem() / 1024 / 1024,
    exists: (p) => fs.existsSync(p),
    canWrite: (p) => { try { fs.accessSync(p, fs.constants.W_OK); return true; } catch { return false; } },
    canExecute: (p) => {
      if (process.platform === "win32") return true;
      try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; }
    },
    run: tryRun,
    // { version, base } of a package found from one of the bases, or null
    resolvePackage: (name, bases) => {
      for (const base of bases) {
        try {
          const requireFrom = createRequire(path.join(base, "package.json"));
          const entry = requireFrom.resolve(name);
          let version = "unknown";
          try { version = requireFrom(`${name}/package.json`).version; } catch { /* not exported */ }
          return { version, base, entry };
        } catch { /* try the next base */ }
      }
      return null;
    },
    readJson: (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } },
    freeMb: (p) => {
      try {
        let dir = p;
        while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
        const s = fs.statfsSync(dir);
        return (s.bavail * s.bsize) / 1024 / 1024;
      } catch { return null; }
    },
    countPackages: (dir) => { try { return packageFolders(dir).length; } catch { return 0; } },
    fileSizeMb: (p) => { try { return fs.statSync(p).size / 1024 / 1024; } catch { return null; } },
    indexFile: (options) => indexFileFor(options)
  };
}

// The index file detect and tune read. Loaded lazily: the fingerprint modules are not needed for the other checks.
async function indexFileFor(options) {
  const { fingerprinterFromOptions } = await import("../../steps/fingerprint/index.mjs");
  const { indexPath } = await import("../../steps/matching/index.mjs");
  const { describeScheme, schemeKey } = await import("../../contract/contract.mjs");
  return indexPath(options, schemeKey(describeScheme(fingerprinterFromOptions(options))));
}

// ---------- hints per OS ----------

function nodeInstallHint(platform) {
  if (platform === "win32") return "Install Node 22 LTS or newer: winget install OpenJS.NodeJS.LTS (or nodejs.org), then open a new terminal.";
  if (platform === "darwin") return "Install Node 22 LTS or newer: brew install node@22 (or nvm install 22, or nodejs.org).";
  return "Install Node 22 LTS or newer: nvm install 22 (https://github.com/nvm-sh/nvm), or your distribution's nodejs package from NodeSource.";
}

export function heapHint(platform, mb = HEAP_MB) {
  if (platform === "win32") {
    return `For this terminal (PowerShell): $env:NODE_OPTIONS="--max-old-space-size=${mb}"\n` +
      `For new terminals: setx NODE_OPTIONS "--max-old-space-size=${mb}"   (cmd.exe now: set NODE_OPTIONS=--max-old-space-size=${mb})`;
  }
  const rc = platform === "darwin" ? "~/.zshrc" : "~/.bashrc";
  return `For this terminal: export NODE_OPTIONS=--max-old-space-size=${mb}\n` +
    `For new terminals: echo 'export NODE_OPTIONS=--max-old-space-size=${mb}' >> ${rc}`;
}

// ---------- the checks ----------
// A check: { id, label, status: "ok" | "warn" | "fail", detail, hint? }

const ok = (id, label, detail) => ({ id, label, status: "ok", detail });
const warn = (id, label, detail, hint) => ({ id, label, status: "warn", detail, hint });
const bad = (id, label, detail, hint) => ({ id, label, status: "fail", detail, hint });

function checkNode(p) {
  const v = p.nodeVersion;
  if (!versionAtLeast(v, MIN_NODE)) return bad("node", "Node.js", `v${v}; needs ${MIN_NODE} or newer`, nodeInstallHint(p.platform));
  if (!versionAtLeast(v, ENV_NODE)) {
    return warn("node", "Node.js", `v${v}; React Native's environment needs ${ENV_NODE} or newer (add)`, nodeInstallHint(p.platform));
  }
  return ok("node", "Node.js", `v${v}`);
}

function checkNpm(p) {
  const r = p.run("npm", ["--version"]);
  if (!r.ok) return bad("npm", "npm", `not runnable (${r.error})`, `npm comes with Node. ${nodeInstallHint(p.platform)}`);
  return ok("npm", "npm", r.output.split("\n")[0]);
}

function checkBabel(p) {
  const found = p.resolvePackage("@babel/parser", [ROOT, ENV]);
  if (!found) return bad("babel", "@babel/parser", "not found", `Run npm install next to cli.mjs (${ROOT}).`);
  const where = found.base === ROOT ? "project" : "environment/";
  return ok("babel", "@babel/parser", `${found.version} (from ${where})`);
}

function checkEnvironment(p) {
  const rn = p.readJson(path.join(ENV, "node_modules", "react-native", "package.json"));
  if (rn) return ok("environment", "React Native env", `react-native ${rn.version} in environment/`);
  if (p.exists(path.join(ENV, "package.json"))) {
    return warn("environment", "React Native env", "environment/ has no node_modules (add cannot bundle)",
      `Run npm install in ${ENV}.`);
  }
  return warn("environment", "React Native env", "environment/ not created yet",
    "The first `tpl-rn add <package>` creates it (npx @react-native-community/cli init, a few minutes). Only add needs it.");
}

function checkTool(p, options, tool) {
  const label = tool === "hermesc" ? "hermesc" : "hermes-decomp";
  const needs = tool === "hermesc" ? "add" : "add and detect";
  const file = options[tool];
  const readme = 'See "Install on Linux/macOS/Windows" in README.md.';
  if (!file) return bad(tool, label, `none for ${p.platform}-${p.arch}`, options.toolErrors?.[tool] ?? readme);
  if (!p.exists(file)) {
    const fromEnv = tool === "hermesc" && file.startsWith(ENV);
    return bad(tool, label, `missing: ${file}`,
      fromEnv ? "It comes with the React Native environment: fix that first." : `Put the ${label} binary there, or change tools.${tool} in the config. ${readme}`);
  }
  if (!p.canExecute(file)) {
    return bad(tool, label, `not executable: ${file}`, `chmod +x ${file}`);
  }
  const r = p.run(file, tool === "hermesc" ? ["-version"] : ["--help"]);
  if (!r.ok && r.error && !/^exit /.test(r.error)) {
    return bad(tool, label, `cannot run ${file} (${r.error})`, `It may be built for another OS or CPU (${p.platform}-${p.arch}). ${readme}`);
  }
  const version = r.ok ? hermesVersion(r.output) : "";
  const source = tool === "hermesc" && file.startsWith(ENV) ? "environment's hermes-compiler" : path.relative(ROOT, file) || file;
  const note = tool === "hermesc" && file.startsWith(ENV) ? "; bytecode differs from the Windows exe, rebuild libraries when switching" : "";
  return ok(tool, label, `${source}${version ? `, ${version}` : ""}${note} (used by ${needs})`);
}

// "HBC 98, release 1.0.0" from `hermesc -version`; the bytecode version decides which libraries match.
export function hermesVersion(output) {
  const hbc = /HBC bytecode version:\s*(\d+)/.exec(output)?.[1];
  const release = /Hermes release version:\s*(\S+)/.exec(output)?.[1];
  return [hbc && `HBC ${hbc}`, release && `release ${release}`].filter(Boolean).join(", ");
}

// The CLI never changes the heap: index and tune run with whatever Node gives them (NODE_OPTIONS, or ~4 GB).
function checkHeap(p) {
  const have = Math.round(p.heapLimitMb);
  const ram = Math.round(p.totalMemMb / 1024);
  const lowRam = p.totalMemMb < HEAP_MB * 1.15;
  if (p.heapLimitMb < HEAP_MB * 0.98) {
    const lower = Math.max(4096, Math.floor(p.totalMemMb * 0.75 / 1024) * 1024);
    const ramNote = lowRam ? ` This machine has ${ram} GB of RAM; use about ${lower} MB instead.` : "";
    return warn("heap", "Node heap", `${have} MB; index and tune on the full output folder need about ${HEAP_MB} MB`,
      heapHint(p.platform, lowRam ? lower : HEAP_MB) + ramNote);
  }
  if (lowRam) {
    return warn("heap", "Node heap", `${have} MB but only ${ram} GB of RAM; tune may swap`, "Close other programs, or use a machine with 16 GB of RAM or more.");
  }
  return ok("heap", "Node heap", `${have} MB (${ram} GB RAM)`);
}


function checkOutput(p, options) {
  const dir = options.output;
  if (!p.exists(dir)) {
    return warn("output", "output folder", `missing: ${dir}`, "It is created by the first add.");
  }
  if (!p.canWrite(dir)) return bad("output", "output folder", `not writable: ${dir}`, "Fix the folder's permissions or set output in the config.");
  const free = p.freeMb(dir);
  const n = p.countPackages(dir);
  const detail = `${n} packages${free === null ? "" : `, ${(free / 1024).toFixed(0)} GB free`}`;
  if (free !== null && free < MIN_FREE_MB) return warn("output", "output folder", `${detail}`, "Less than 10 GB free: add may run out of disk. Set build.archive true or free some space.");
  return ok("output", "output folder", detail);
}

async function checkIndex(p, options) {
  let file;
  try {
    file = await p.indexFile(options);
  } catch (error) {
    return bad("index", "index", `cannot work out the index path: ${error.message}`, "Check fingerprint.id and fingerprint.params in the config.");
  }
  if (!p.exists(file)) return warn("index", "index", `missing: ${path.basename(file)}`, "Run tpl-rn index after adding libraries (detect and tune need it).");
  const size = p.fileSizeMb(file);
  return ok("index", "index", `${path.basename(file)}${size === null ? "" : ` (${size.toFixed(0)} MB)`}`);
}

function checkTruth(p, options) {
  if (!options.truth) return warn("truth", "tune truth", "tune.truth not set", "Only tune needs it: set tune.truth to the ground-truth JSON.");
  if (!p.exists(options.truth)) return warn("truth", "tune truth", `missing: ${options.truth}`, "Only tune needs it: fix tune.truth in the config (relative paths start at the config file's folder).");
  return ok("truth", "tune truth", path.basename(options.truth));
}

export async function collectChecks(options, p = defaultProbe()) {
  return [
    checkNode(p),
    checkNpm(p),
    checkBabel(p),
    checkEnvironment(p),
    checkTool(p, options, "hermesc"),
    checkTool(p, options, "hermesDecomp"),
    checkHeap(p),
    checkOutput(p, options),
    await checkIndex(p, options),
    checkTruth(p, options)
  ];
}

function report(checks) {
  ui.table(
    [{ header: "" }, { header: "check" }, { header: "result" }],
    checks.map((c) => [ui.mark(c.status), c.label, c.detail])
  );
  for (const c of checks.filter((x) => x.status !== "ok" && x.hint)) {
    ui.line(`  ${ui.mark(c.status)} ${c.label}`);
    for (const l of c.hint.split("\n")) ui.line(`      ${l}`);
  }
  const failed = checks.filter((c) => c.status === "fail").length;
  const warned = checks.filter((c) => c.status === "warn").length;
  if (!failed && !warned) ui.done("all checks passed");
  else ui.line(`\n  ${failed} failed, ${warned} warnings, ${checks.length - failed - warned} ok`);
  return failed;
}

// probe: what the checks read from the machine (tests pass a fake). Returns the checks.
export async function runDoctor(options, { probe = defaultProbe() } = {}) {
  ui.title("doctor", `${probe.platform}-${probe.arch}, Node v${probe.nodeVersion}`);
  const checks = await collectChecks(options, probe);
  const failed = report(checks);

  if (failed) process.exitCode = 1;
  return checks;
}
