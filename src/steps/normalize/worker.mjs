// Worker thread started by pool.mjs: receives { file }, answers { file, result } (what normalizeSource
// returns, or { error }).

import { parentPort } from "node:worker_threads";
import { readText } from "../../utils/utils.mjs";
import { loadBabel } from "./parser.mjs";
import { normalizeSource } from "./source.mjs";

const babel = loadBabel();

parentPort.on("message", ({ file }) => {
  let result;
  try {
    result = normalizeSource(readText(file), babel);
  } catch (error) {
    result = { error: String(error?.message ?? error) };
  }
  parentPort.postMessage({ file, result });
});
