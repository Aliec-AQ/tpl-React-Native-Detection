#!/usr/bin/env node
// tpl-rn: third-party library detection for React Native (Hermes) apps. Run with --help.

import { parseCli } from "./src/cli/options.mjs";
import { hintFor } from "./src/cli/hints.mjs";
import { error as printError, finished, interrupted, isVerbose, setVerbose } from "./src/utils/ui.mjs";
import { removeRunningOutputs } from "./src/utils/utils.mjs";

async function main() {
  const argv = process.argv.slice(2);
  const options = parseCli(argv);
  setVerbose(options.verbose);

  process.on("SIGINT", () => {
    interrupted(removeRunningOutputs());
    process.exit(130);
  });

  // loaded here, not at the top, so a missing package (npm install not run) is reported with a hint
  const { HANDLERS } = await import("./src/cli/dispatch.mjs");
  const started = Date.now();
  await HANDLERS[options.command](options);
  finished(Date.now() - started);
}

main().catch((error) => {
  printError(error.message, hintFor(error));
  if (isVerbose() && error.stack) console.error(error.stack);
  process.exit(1);
});
