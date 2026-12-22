// Settings come from tpl.config.json (next to cli.mjs), or from the file given with --config. Anything
// missing from the file keeps the default below, and an unknown key is an error, so typos don't go unnoticed.
// Relative paths are resolved from the folder of the config file.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEPS_MODES, ROOT } from "../utils/constants.mjs";
import { fail } from "../utils/utils.mjs";
import { didYouMean } from "../utils/suggest.mjs";

const DEFAULT_CONFIG_FILE = path.join(ROOT, "tpl.config.json");

const DEFAULTS = {
  output: "output",
  jobs: null, // null: number of CPUs - 1, at most 4
  // Each tool is a path, or paths keyed by OS ("win32", "linux", "darwin"; "linux-arm64" etc. wins over the OS).
  // hermesc with no entry for this OS falls back to environment/node_modules/hermes-compiler (see resolveTool).
  tools: {
    hermesc: { win32: "scripts/hermes-compiler/hermesc.exe" },
    hermesDecomp: {
      win32: "scripts/hermes-decomp/hermes-decomp.exe",
      linux: "scripts/hermes-decomp/linux/hermes-decomp",
      darwin: "scripts/hermes-decomp/macos/hermes-decomp"
    }
  },
  build: {
    reactNativeVersion: null,
    deps: "stub",
    withDeps: false,
    optimize: true,
    resetCache: false,
    transformProfile: "default", // Metro transform profile of the library builds: default | hermes-stable | hermes-canary
    archive: false,
    downloads: 4,
    hermesTimeoutMin: null, // cap on hbc + decompile per library, in minutes (null: none); over it the library fails
    parallel: 1 // libraries taken through hbc -> fingerprint at once (add --bulk); 1 = one after another
  },
  fingerprint: { id: "names", params: {} }, // best setup: names (w 3, minNames 4, small 10) ...
  matcher: { id: "rare", params: {} }, // ... + rare in rescue mode (rescue 0.5, on top of assign)
  index: null,
  ignore: [],
  tune: {
    truth: null,
    grid: null,
    search: "staged",
    level: "library",
    top: 10,
    diagnose: false,
    countUnindexed: false,
    indexScope: "all" // "truth": index only the libraries the truth names (closed world, as in the early experiments)
  }
};

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function merge(defaults, given, where) {
  if (!isObject(given)) fail(`Config: "${where || "(root)"}" must be an object.`);
  const merged = { ...defaults };
  for (const [key, value] of Object.entries(given)) {
    const name = where ? `${where}.${key}` : key;
    if (!(key in defaults)) {
      const near = didYouMean(key, Object.keys(defaults), (c) => `"${where ? `${where}.${c}` : c}"`);
      fail(`Config: unknown setting "${name}".${near}`);
    }
    const leaf = key === "params" || where === "tools"; // replaced whole, not merged key by key
    merged[key] = isObject(defaults[key]) && !leaf ? merge(defaults[key], value, name) : value;
  }
  return merged;
}

// --- External tools per OS ------------------------------------------------------------------------------

const PLATFORMS = ["aix", "android", "cygwin", "darwin", "freebsd", "haiku", "linux", "netbsd", "openbsd", "sunos", "win32"];
const ARCHS = ["arm", "arm64", "ia32", "loong64", "mips", "mipsel", "ppc", "ppc64", "riscv64", "s390", "s390x", "x64"];
const TOOL_KEY = new RegExp(`^(${PLATFORMS.join("|")})(-(${ARCHS.join("|")}))?$`);

const OS_NAMES = { win32: "Windows", linux: "Linux", darwin: "macOS" };
const DECOMP_ASSETS = {
  "win32-x64": "windows-x86_64.zip",
  "linux-x64": "linux-x86_64.tar.gz",
  "linux-arm64": "linux-arm64.tar.gz",
  "darwin-arm64": "macos-arm64.tar.gz"
};
const DECOMP_RELEASES = "https://github.com/SymbioticSec/hermes-decomp/releases";

// hermesc shipped by the hermes-compiler npm package that environment/ installs with React Native. Only the
// builds it has: linux64-bin is x86_64, osx-bin is universal (x86_64 + arm64).
function environmentHermesc(platform, arch, root) {
  const dir = path.join(root, "environment", "node_modules", "hermes-compiler", "hermesc");
  if (platform === "win32") return path.join(dir, "win64-bin", "hermesc.exe");
  if (platform === "linux" && arch === "x64") return path.join(dir, "linux64-bin", "hermesc");
  if (platform === "darwin") return path.join(dir, "osx-bin", "hermesc");
  return null;
}

function checkTool(value, name) {
  if (typeof value === "string") return;
  if (!isObject(value)) fail(`Config: ${name} must be a path or an object of paths keyed by OS (win32, linux, darwin).`);
  for (const [key, entry] of Object.entries(value)) {
    if (!TOOL_KEY.test(key)) fail(`Config: ${name}.${key}: unknown OS; use a Node platform (win32, linux, darwin) optionally with -arch (linux-arm64).`);
    if (typeof entry !== "string") fail(`Config: ${name}.${key} must be a path.`);
  }
}

// Which executable to run for a tool on this machine. Order: the config entry for "<platform>-<arch>", then for
// "<platform>" (a plain string applies everywhere); then, for hermesc only, the environment's hermesc if it
// exists. A configured path is kept even when the file is missing (the command reports it), so a missing tool
// never silently switches to another compiler, which would change the bytecode and the scores.
// Returns { path, error }: path is null when nothing applies, and error says what to install where.
export function resolveTool(tool, value, { platform = process.platform, arch = process.arch, base = ROOT, root = ROOT, exists = fs.existsSync } = {}) {
  const configured = typeof value === "string" ? value : (value[`${platform}-${arch}`] ?? value[platform]);
  if (configured !== undefined) return { path: path.resolve(base, configured), error: null };

  if (tool === "hermesc") {
    const fallback = environmentHermesc(platform, arch, root);
    if (fallback && exists(fallback)) return { path: fallback, error: null };
  }

  const osName = `${OS_NAMES[platform] ?? platform} (${platform}-${arch})`;
  const configKey = tool === "hermesc" ? "tools.hermesc" : "tools.hermesDecomp";
  const where = `set ${configKey}.${platform} (or .${platform}-${arch}) in the config to its path`;
  if (tool === "hermesc") {
    const fallback = environmentHermesc(platform, arch, root);
    const env = fallback
      ? `it is normally taken from ${fallback}, which is missing (the first \`node cli.mjs add\` creates environment/ with React Native's hermes-compiler package)`
      : "the hermes-compiler npm package has no build for it; build hermesc from the Hermes sources";
    return { path: null, error: `No Hermes compiler (hermesc) for ${osName}: ${env}, or ${where}.` };
  }
  const asset = DECOMP_ASSETS[`${platform}-${arch}`];
  const download = asset
    ? `download hermes-decomp-<version>-${asset} from ${DECOMP_RELEASES} (same version as the other OSes), unpack it`
    : `${DECOMP_RELEASES} has no build for it (e.g. no Intel Mac build); build hermes-decomp from source`;
  return { path: null, error: `No Hermes decompiler (hermes-decomp) for ${osName}: ${download} and ${where}.` };
}

// Fail with a clear message when a command needs a tool that is not there. A tool that did not resolve when the
// config was loaded is tried again (the environment's hermesc appears once `add` has created environment/).
export function requireTool(options, tool) {
  const label = tool === "hermesc" ? "Hermes compiler" : "Hermes decompiler";
  if (!options[tool] && options.toolSpecs?.[tool]) {
    const { value, base } = options.toolSpecs[tool];
    const again = resolveTool(tool, value, { base });
    options[tool] = again.path;
    options.toolErrors = { ...options.toolErrors, [tool]: again.error };
  }
  if (!options[tool]) fail(options.toolErrors?.[tool] ?? `${label} not configured.`);
  if (!fs.existsSync(options[tool])) fail(`${label} not found: ${options[tool]} (see "Install on Linux/macOS/Windows" in README.md).`);
  return options[tool];
}

const check = {
  string: (value, name) => typeof value === "string" || fail(`Config: ${name} must be a string.`),
  boolean: (value, name) => typeof value === "boolean" || fail(`Config: ${name} must be true or false.`),
  integer: (value, name, min) =>
    (Number.isInteger(value) && value >= min) || fail(`Config: ${name} must be a whole number of at least ${min}.`),
  oneOf: (value, name, options) => options.includes(value) || fail(`Config: ${name} must be one of ${options.join(", ")}.`),
  object: (value, name) => isObject(value) || fail(`Config: ${name} must be an object.`),
  optionalString: (value, name) => value === null || check.string(value, name)
};

export function loadConfig(file) {
  const explicit = Boolean(file);
  const configFile = path.resolve(file ?? DEFAULT_CONFIG_FILE);
  let given = {};

  if (fs.existsSync(configFile)) {
    try {
      given = JSON.parse(fs.readFileSync(configFile, "utf8"));
    } catch (error) {
      fail(`Cannot read ${configFile}: ${error.message}`);
    }
  } else if (explicit) {
    fail(`Config file not found: ${configFile}`);
  }

  const config = merge(DEFAULTS, given, "");
  const base = fs.existsSync(configFile) ? path.dirname(configFile) : ROOT;
  const resolve = (value) => (value === null ? null : path.resolve(base, value));
  const { tools, build, fingerprint, matcher, tune } = config;

  check.string(config.output, "output");
  if (config.jobs !== null) check.integer(config.jobs, "jobs", 1);
  checkTool(tools.hermesc, "tools.hermesc");
  checkTool(tools.hermesDecomp, "tools.hermesDecomp");
  const hermesc = resolveTool("hermesc", tools.hermesc, { base });
  const hermesDecomp = resolveTool("hermesDecomp", tools.hermesDecomp, { base });
  check.optionalString(build.reactNativeVersion, "build.reactNativeVersion");
  check.oneOf(build.deps, "build.deps", DEPS_MODES);
  check.oneOf(build.transformProfile, "build.transformProfile", ["default", "hermes-stable", "hermes-canary"]);
  for (const key of ["withDeps", "optimize", "resetCache", "archive"]) check.boolean(build[key], `build.${key}`);
  check.integer(build.downloads, "build.downloads", 1);
  check.integer(build.parallel, "build.parallel", 1);
  if (build.hermesTimeoutMin !== null && !(typeof build.hermesTimeoutMin === "number" && build.hermesTimeoutMin > 0)) fail("Config: build.hermesTimeoutMin must be a positive number of minutes or null.");
  check.string(fingerprint.id, "fingerprint.id");
  check.object(fingerprint.params, "fingerprint.params");
  check.string(matcher.id, "matcher.id");
  check.object(matcher.params, "matcher.params");
  check.optionalString(config.index, "index");
  if (!Array.isArray(config.ignore) || config.ignore.some((name) => typeof name !== "string")) {
    fail("Config: ignore must be a list of library names.");
  }
  check.optionalString(tune.truth, "tune.truth");
  check.optionalString(tune.grid, "tune.grid");
  check.oneOf(tune.search, "tune.search", ["staged", "full"]);
  check.oneOf(tune.level, "tune.level", ["library", "version"]);
  check.integer(tune.top, "tune.top", 1);
  check.boolean(tune.diagnose, "tune.diagnose");
  check.boolean(tune.countUnindexed, "tune.countUnindexed");
  check.oneOf(tune.indexScope, "tune.indexScope", ["all", "truth"]);

  if (build.withDeps && build.deps === "stub") fail('Config: build.withDeps needs build.deps "install".');

  return {
    output: resolve(config.output),
    jobs: config.jobs ?? Math.max(1, Math.min(4, os.cpus().length - 1)),
    hermesc: hermesc.path, // null when this OS has none: requireTool() reports toolErrors
    hermesDecomp: hermesDecomp.path,
    toolErrors: { hermesc: hermesc.error, hermesDecomp: hermesDecomp.error },
    toolSpecs: { hermesc: { value: tools.hermesc, base }, hermesDecomp: { value: tools.hermesDecomp, base } },
    rnVersion: build.reactNativeVersion,
    deps: build.deps,
    withDeps: build.withDeps,
    optimize: build.optimize,
    resetCache: build.resetCache,
    transformProfile: build.transformProfile,
    archive: build.archive,
    downloads: build.downloads,
    parallel: build.parallel,
    hermesTimeoutMin: build.hermesTimeoutMin,
    fingerprint: fingerprint.id,
    fingerprintParams: fingerprint.params,
    matcher: matcher.id,
    matcherParams: matcher.params,
    index: resolve(config.index),
    ignore: config.ignore,
    truth: resolve(tune.truth),
    grid: resolve(tune.grid),
    search: tune.search,
    level: tune.level,
    top: tune.top,
    diagnose: tune.diagnose,
    countUnindexed: tune.countUnindexed,
    indexScope: tune.indexScope
  };
}
