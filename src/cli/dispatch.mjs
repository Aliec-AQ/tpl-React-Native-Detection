// Maps each command name to the function that runs it. Kept apart from cli.mjs so the routing can be tested.

import { runAdd } from "./commands/add/index.mjs";
import { runDetect } from "./commands/detect.mjs";
import { runDoctor } from "./commands/doctor.mjs";
import { runExpandTruth } from "./commands/expand-truth.mjs";
import { runIndex } from "./commands/build-index.mjs";
import { runTune } from "./commands/tune/index.mjs";

export const HANDLERS = Object.freeze({ add: runAdd, detect: runDetect, doctor: runDoctor, "expand-truth": runExpandTruth, index: runIndex, tune: runTune });
