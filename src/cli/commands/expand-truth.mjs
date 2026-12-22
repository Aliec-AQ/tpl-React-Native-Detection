// tpl-rn expand-truth <truth.json>: writes a copy of a ground-truth file with the transitive dependencies of its
// libraries added (see src/truth/expand.mjs), plus a .via.json file that says which library brought each one in.

import fs from "node:fs";
import path from "node:path";
import { expandTruth, topContributors } from "../../truth/expand.mjs";
import { registryFetcher } from "../../truth/registry.mjs";
import { isTooling } from "../../truth/tooling.mjs";
import { fail, readText, writeJson } from "../../utils/utils.mjs";
import * as ui from "../../utils/ui.mjs";

export const defaultOutput = (input) => path.join(path.dirname(input), `${path.basename(input, ".json")}.expanded.json`);
export const viaFile = (output) => path.join(path.dirname(output), `${path.basename(output, ".json")}.via.json`);

function readTruthFile(file) {
  if (!fs.existsSync(file)) fail(`Truth file not found: ${file}`);
  let json;
  try {
    json = JSON.parse(readText(file));
  } catch (error) {
    fail(`${file} is not valid JSON: ${error.message}`);
  }
  if (!json || typeof json !== "object" || Array.isArray(json) || Object.values(json).some((refs) => !Array.isArray(refs))) {
    fail(`${file} must map each app to a list of libraries: { "app.apk": ["lib", "lib@1.2.3"] }`);
  }
  return json;
}

export async function runExpandTruth(options, { getPackument = null } = {}) {
  const input = options.truthFile;
  const output = options.out ?? defaultOutput(input);
  if (path.resolve(output) === path.resolve(input)) fail("--out is the input file: pick another name, the original is kept as it is.");
  const json = readTruthFile(input);

  ui.title("expand-truth", path.basename(input));
  ui.kv("apps", String(Object.keys(json).length));
  ui.kv("depth", options.depth === Infinity ? "all (whole tree)" : String(options.depth));
  if (options.drop.length) ui.kv("dropped", options.drop.join(", "));
  if (options.noExpand.length) ui.kv("not followed", options.noExpand.join(", "));
  ui.kv("tooling", options.withTooling ? "kept (--with-tooling)" : "left out (Babel, Metro, jest, CLIs: see src/truth/tooling.mjs)");

  let seen = 0;
  const result = await expandTruth(json, {
    getPackument: getPackument ?? registryFetcher({ refresh: options.refresh }),
    depth: options.depth,
    drop: options.drop,
    noExpand: options.noExpand,
    skip: options.withTooling ? () => false : isTooling,
    onPackage: () => { seen++; if (seen % 25 === 0) ui.detail(`${seen} packages read`); }
  });

  writeJson(output, result.truth);
  const skippedTooling = Object.fromEntries(result.stats.map((s) => [s.app, s.skipped]));
  writeJson(viaFile(output), { version: result.version, via: result.via, skippedTooling, unresolved: result.unresolved });

  const before = result.stats.reduce((n, s) => n + s.original, 0);
  const added = result.stats.reduce((n, s) => n + s.added, 0);
  const dropped = result.stats.reduce((n, s) => n + s.dropped, 0);

  ui.done("truth expanded");
  ui.kv("packages", `${seen} read from the registry (or its cache)`);
  const skippedCount = new Set(result.stats.flatMap((s) => s.skipped)).size;
  ui.kv("entries", `${before} before, ${added} libraries added${dropped ? `, ${dropped} dropped` : ""}`);
  if (skippedCount) ui.kv("tooling", `${skippedCount} distinct build/test/CLI packages left out with their dependencies`);
  const top = topContributors(result.via, 8);
  if (top.length) {
    ui.table([{ header: "truth library" }, { header: "adds", align: "right" }], top.map(([name, n]) => [name, String(n)]));
    ui.raw("  (adds: libraries brought in over all apps; --no-expand NAME stops following one)");
  }
  if (result.unresolved.length) {
    const distinct = [...new Set(result.unresolved.map((u) => `${u.name}@${u.spec || "latest"}: ${u.reason}`))];
    const sample = distinct.slice(0, 4).join("; ");
    ui.warn(`${distinct.length} distinct dependencies not followed (${sample}${distinct.length > 4 ? "; ..." : ""}). All are listed in the .via.json file.`);
  }
  ui.kv("truth", output);
  ui.kv("via", viaFile(output));
  return result;
}
