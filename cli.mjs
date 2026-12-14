#!/usr/bin/env node
// tpl-rn: third-party library detection for React Native (Hermes) apps. Run with --help.

import { parseCli } from "./src/cli/options.mjs";
import { runAdd } from "./src/cli/commands/add/index.mjs";
import { runDetect } from "./src/cli/commands/detect.mjs";
import { runIndex } from "./src/cli/commands/build-index.mjs";
import { runTune } from "./src/cli/commands/tune/index.mjs";
import { error as printError, isVerbose, setVerbose } from "./src/utils/ui.mjs";

const commands = { add: runAdd, detect: runDetect, index: runIndex, tune: runTune };

async function main() {
  const options = parseCli(process.argv.slice(2));
  setVerbose(options.verbose);
  await commands[options.command](options);
}

main().catch((error) => {
  printError(error.message);
  if (isVerbose() && error.stack) console.error(error.stack);
  process.exit(1);
});
