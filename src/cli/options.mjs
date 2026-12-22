import path from "node:path";
import { parseArgs } from "node:util";
import { STAGES, DETECT_STAGES } from "../utils/constants.mjs";
import { fail } from "../utils/utils.mjs";
import { loadConfig } from "./config.mjs";
import { expandApps } from "./apps.mjs";
import { help } from "./help.mjs";
import { didYouMean } from "../utils/suggest.mjs";

// Settings live in the config file; these flags only change a single run.
const FLAGS = {
  bulk: { type: "string" },
  from: { type: "string" },
  config: { type: "string" },
  html: { type: "string" },
  "no-html": { type: "boolean" },
  out: { type: "string", short: "o" },
  depth: { type: "string" },
  drop: { type: "string" },
  "no-expand": { type: "string" },
  refresh: { type: "boolean" },
  "with-tooling": { type: "boolean" },
  verbose: { type: "boolean", short: "v" },
  help: { type: "boolean", short: "h" }
};

// positional arguments each command takes: [min, max]
const ARGUMENTS = {
  add: [0, 2],
  detect: [1, Infinity], // apps, or folders of apps
  doctor: [0, 0],
  "expand-truth": [1, 1],
  index: [0, 0],
  tune: [0, 0]
};

const USAGE = {
  add: "Usage: tpl-rn add <package> [version]   or   tpl-rn add --bulk <packages.json>",
  detect: "Usage: tpl-rn detect <apk | folder> [more apks or folders]",
  "expand-truth": "Usage: tpl-rn expand-truth <truth.json> [--out FILE] [--depth N|all] [--drop a,b] [--no-expand a,b]"
};

export const COMMANDS = Object.keys(ARGUMENTS);

// expand-truth's default: the deepest level where tune's precision still rose (2026-12-21: depth 1 82.7%, depth 2 87.9%,
// whole tree 87.9%); deeper levels only added libraries the detector does not find.
export const DEFAULT_TRUTH_DEPTH = 2;

// "a, b,c" -> ["a", "b", "c"]
const list = (text) => (text ? text.split(",").map((s) => s.trim()).filter(Boolean) : []);

function parseFlags(argv) {
  try {
    return parseArgs({ args: argv, allowPositionals: true, options: FLAGS });
  } catch (error) {
    // Node says "Unknown option '--htm'. To specify a positional argument ...": shorten it and suggest a flag
    const flag = /Unknown option '(-{1,2}[^']+)'/.exec(error.message)?.[1];
    if (flag) {
      const names = Object.keys(FLAGS).map((name) => `--${name}`);
      return fail(`Unknown flag ${flag}.${didYouMean(flag, names, (c) => c)} Run tpl-rn --help for the list.`);
    }
    return fail(error.message);
  }
}

// Gives the run's settings: the config file plus what is on the command line.
export function parseCli(argv) {
  const { values, positionals } = parseFlags(argv);

  if (values.help) {
    help();
    process.exit(0);
  }
  if (positionals.length === 0) {
    help();
    process.exit(1);
  }

  const [command, ...args] = positionals;
  if (!COMMANDS.includes(command)) fail(`Unknown command "${command}".${didYouMean(command, COMMANDS)} Run tpl-rn --help.`);

  const [min, max] = ARGUMENTS[command];
  if (command === "add") {
    if (values.bulk && args.length > 0) fail("Use either a package name or --bulk <packages.json>, not both.");
    if (!values.bulk && args.length === 0) fail(USAGE.add);
  } else if (args.length < min) {
    fail(USAGE[command]);
  }
  if (args.length > max) fail(`Unexpected argument: ${args[max]}`);
  if ((values.html !== undefined || values["no-html"]) && !["detect", "tune"].includes(command)) fail("--html and --no-html only work with detect and tune.");
  if (values.html !== undefined && values["no-html"]) fail("Use either --html FILE or --no-html, not both.");
  if (values.bulk && command !== "add") fail("--bulk only works with the add command.");
  const truthOnly = ["out", "depth", "drop", "no-expand", "refresh", "with-tooling"].filter((flag) => values[flag] !== undefined);
  if (truthOnly.length && command !== "expand-truth") fail(`--${truthOnly[0]} only works with the expand-truth command.`);
  const depth = values.depth === undefined ? DEFAULT_TRUTH_DEPTH : values.depth === "all" ? Infinity : Number(values.depth);
  if (!(depth === Infinity || (Number.isInteger(depth) && depth >= 1))) fail('--depth must be a whole number of at least 1, or "all".');

  const stages = command === "detect" ? DETECT_STAGES : STAGES;
  if (values.from && !["add", "detect"].includes(command)) fail("--from only works with add and detect.");
  if (values.from && !stages.includes(values.from)) {
    fail(`Unknown stage "${values.from}".${didYouMean(values.from, stages)} Valid stages: ${stages.join(", ")}`);
  }

  const apps = command === "detect" ? expandApps(args) : [];
  if (apps.length > 1 && values.html) fail("--html FILE works with one app; with several, each report goes to its app's work folder.");

  return {
    ...loadConfig(values.config),
    command,
    packageName: command === "add" && !values.bulk ? args[0] : null,
    version: command === "add" && !values.bulk ? args[1] ?? null : null,
    bulk: values.bulk ? path.resolve(values.bulk) : null,
    apps,
    apk: apps[0] ?? null, // the first (or only) app
    from: values.from ?? null,
    html: values.html ? path.resolve(values.html) : null, // null: the command's default path
    noHtml: Boolean(values["no-html"]),
    truthFile: command === "expand-truth" ? path.resolve(args[0]) : null,
    out: values.out ? path.resolve(values.out) : null,
    depth,
    drop: list(values.drop),
    noExpand: list(values["no-expand"]),
    refresh: Boolean(values.refresh),
    withTooling: Boolean(values["with-tooling"]),
    verbose: Boolean(values.verbose) || process.env.RNFP_VERBOSE === "1"
  };
}
