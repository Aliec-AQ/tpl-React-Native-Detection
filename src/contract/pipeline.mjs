// How the stages of a pipeline hand files to each other.
//
// Job       { files: { key: absolute path }, ... }   one library version (add) or one app (detect)
// Stage     { name, inputs: [key], outputs: [key], run(job) -> result, check?(job, result) -> problems[], batch? }
//           inputs and outputs are keys of job.files. outputs[0] is the marker: it exists only once the stage has
//           finished, so a stage whose marker exists is cached. check() validates what run() wrote or returned.
//           batch: true means the command runs the stage for many jobs at once (install, bundle); run() skips it.
// Pipeline  definePipeline(name, stages) checks the wiring once: unique names, every input produced by an
//           earlier stage (or listed in `given`), no output produced twice.

import { fail, rm, runStage } from "../utils/utils.mjs";
import fs from "node:fs";

export function definePipeline(name, stages, { given = [], alsoClean = () => [] } = {}) {
  const producer = new Map(given.map((key) => [key, null]));
  const names = new Set();
  for (const stage of stages) {
    const where = `pipeline ${name}, stage ${stage.name}`;
    if (!stage.name || names.has(stage.name)) throw new Error(`${where}: missing or repeated name`);
    if (!stage.outputs?.length) throw new Error(`${where}: needs at least one output`);
    if (!stage.batch && typeof stage.run !== "function") throw new Error(`${where}: needs run()`);
    for (const key of stage.inputs ?? []) {
      if (!producer.has(key)) throw new Error(`${where}: input "${key}" is not produced by an earlier stage`);
    }
    for (const key of stage.outputs) {
      if (producer.has(key)) throw new Error(`${where}: output "${key}" is already produced by ${producer.get(key) ?? "the job"}`);
      producer.set(key, stage.name);
    }
    names.add(stage.name);
  }

  const index = (stage) => {
    const i = stages.findIndex((s) => s.name === stage);
    if (i === -1) fail(`Unknown stage "${stage}" in ${name}. Stages: ${[...names].join(", ")}`);
    return i;
  };
  const paths = (job, keys) => keys.map((key) => {
    if (!job.files[key]) throw new Error(`${name}: the job has no path for "${key}"`);
    return job.files[key];
  });

  return Object.freeze({
    name,
    stages,
    names: [...names],
    producer: (key) => producer.get(key) ?? null,

    // Deletes the outputs of `from` and of every later stage.
    clean(job, from) {
      for (const stage of stages.slice(index(from))) for (const file of paths(job, stage.outputs)) rm(file);
      for (const file of alsoClean(job)) rm(file);
    },

    // Runs the non-batch stages in order; a stage whose marker exists is skipped.
    // stage options: { quiet, timing } as in runStage.
    async run(job, options = {}) {
      for (const stage of stages) {
        if (stage.batch) continue;
        const outputs = paths(job, stage.outputs);
        if (!fs.existsSync(outputs[0])) {
          const missing = (stage.inputs ?? []).filter((key) => !fs.existsSync(job.files[key]));
          if (missing.length) {
            const from = producer.get(missing[0]);
            fail(`Stage "${stage.name}" needs ${job.files[missing[0]]}, which is missing.${from ? ` Run again with --from ${from}.` : ""}`);
          }
        }
        await runStage(stage.name, outputs, async () => {
          const result = await stage.run(job);
          const problems = stage.check?.(job, result) ?? [];
          if (problems.length) fail(`Stage "${stage.name}" wrote unusable output: ${problems.join("; ")}`);
        }, options);
      }
    }
  });
}

// ---------- output checks shared by the pipelines ----------

export function readJsonOutput(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return { __error: `${file}: ${error.message}` };
  }
}

export const nonEmpty = (file) => (fs.statSync(file).size > 0 ? [] : [`${file} is empty`]);

// modules/index.json: [{ id, file }, ...]
export function checkModuleIndex(file) {
  const data = readJsonOutput(file);
  if (data.__error) return [data.__error];
  if (!Array.isArray(data)) return [`${file} must be a list of modules`];
  const bad = data.find((m) => !Number.isInteger(m?.id) || typeof m?.file !== "string");
  return bad ? [`${file}: every module needs a numeric id and a file`] : [];
}
