import path from "node:path";
import { parseArgs } from "node:util";
import { STAGES, DETECT_STAGES } from "../utils/constants.mjs";
import { fail } from "../utils/utils.mjs";
import { loadConfig } from "./config.mjs";
import { help } from "./help.mjs";

// Settings live in the config file; these flags only change a single run.
const FLAGS = {
  bulk: { type: "string" },
  from: { type: "string" },
  config: { type: "string" },
  verbose: { type: "boolean", short: "v" },
  help: { type: "boolean", short: "h" }
};

// positional arguments each command takes: [min, max]
const ARGUMENTS = {
  add: [0, 2],
  detect: [1, 1],
  index: [0, 0],
  tune: [0, 0]
};

const USAGE = {
  add: "Usage: tpl-rn add <package> [version]   or   tpl-rn add --bulk <packages.json>",
  detect: "Usage: tpl-rn detect <apk>"
};

export const COMMANDS = Object.keys(ARGUMENTS);

function parseFlags(argv) {
  try {
    return parseArgs({ args: argv, allowPositionals: true, options: FLAGS });
  } catch (error) {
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
  if (!COMMANDS.includes(command)) fail(`Unknown command "${command}". Run tpl-rn --help.`);

  const [min, max] = ARGUMENTS[command];
  if (command === "add") {
    if (values.bulk && args.length > 0) fail("Use either a package name or --bulk <packages.json>, not both.");
    if (!values.bulk && args.length === 0) fail(USAGE.add);
  } else if (args.length < min) {
    fail(USAGE[command]);
  }
  if (args.length > max) fail(`Unexpected argument: ${args[max]}`);
  if (values.bulk && command !== "add") fail("--bulk only works with the add command.");

  const stages = command === "detect" ? DETECT_STAGES : STAGES;
  if (values.from && !["add", "detect"].includes(command)) fail("--from only works with add and detect.");
  if (values.from && !stages.includes(values.from)) {
    fail(`Unknown stage "${values.from}". Valid stages: ${stages.join(", ")}`);
  }

  return {
    ...loadConfig(values.config),
    command,
    packageName: command === "add" && !values.bulk ? args[0] : null,
    version: command === "add" && !values.bulk ? args[1] ?? null : null,
    bulk: values.bulk ? path.resolve(values.bulk) : null,
    apk: command === "detect" ? path.resolve(args[0]) : null,
    from: values.from ?? null,
    verbose: Boolean(values.verbose) || process.env.RNFP_VERBOSE === "1"
  };
}
