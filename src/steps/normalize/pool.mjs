import fs from "node:fs";
import os from "node:os";
import { Worker } from "node:worker_threads";
import * as ui from "../../utils/ui.mjs";
import { loadBabel } from "./parser.mjs";

const WORKER_FILE = new URL("./worker.mjs", import.meta.url);

// Babel recurses once per nesting level, so deeply nested code needs far more stack than Node's default.
const WORKER_STACK_MB = 256;
const MIN_HEAP_MB = 1024;
const MAX_HEAP_MB = 8192;

// Memory limit per worker: 70% of the machine's memory split between the workers, within bounds.
function heapLimitMb(workerCount) {
  const totalMb = os.totalmem() / (1024 * 1024);
  return Math.max(MIN_HEAP_MB, Math.min(MAX_HEAP_MB, Math.floor((totalMb * 0.7) / workerCount)));
}

// Normalizes the files with up to `jobs` workers. Gives a Map of file -> { topLevel, functions, stats },
// or { error } for a file that failed (syntax error, out of memory, crashed worker).
export function normalizeFiles(files, jobs) {
  loadBabel(); // fail now, not once per worker

  // Biggest files first, so the last files to finish are the small ones.
  const queue = files
    .map((file) => ({ file, size: fs.statSync(file).size }))
    .sort((a, b) => b.size - a.size)
    .map((entry) => entry.file);

  const total = queue.length;
  const results = new Map();
  const workerCount = Math.max(1, Math.min(jobs, total));
  const maxHeap = heapLimitMb(workerCount);

  return new Promise((resolve) => {
    if (total === 0) return resolve(results);

    const recordResult = (file, result) => {
      results.set(file, result);
      ui.progress(results.size, total);
      if (results.size === total) resolve(results);
    };

    const startWorker = () => {
      const worker = new Worker(WORKER_FILE, {
        resourceLimits: { stackSizeMb: WORKER_STACK_MB, maxOldGenerationSizeMb: maxHeap }
      });
      let currentFile = null;
      let finished = false;

      const giveNextFile = () => {
        currentFile = queue.shift() ?? null;
        if (currentFile) {
          worker.postMessage({ file: currentFile });
        } else {
          finished = true;
          worker.terminate();
        }
      };

      // The worker died: its file fails and a new worker takes over the queue.
      const onCrash = (message) => {
        if (finished) return;
        finished = true;
        if (currentFile) recordResult(currentFile, { error: message });
        if (queue.length > 0) startWorker();
      };

      worker.on("message", ({ file, result }) => {
        recordResult(file, result);
        giveNextFile();
      });
      worker.on("error", (error) => onCrash(error.message));
      worker.on("exit", (code) => onCrash(`worker exited with code ${code}`));

      giveNextFile();
    };

    for (let i = 0; i < workerCount; i++) startWorker();
  });
}
