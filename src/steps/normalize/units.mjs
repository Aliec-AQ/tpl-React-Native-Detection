import fs from "node:fs";
import path from "node:path";
import { fail, readText } from "../../utils/utils.mjs";
import { normalizeFiles } from "./pool.mjs";

const MODULE_FILE = /^module_(\d+)\.js$/;
const MODULE_IMPORT = /from "module_(\d+)"/g; // how decompiled Metro modules import each other

// Units of one normalized module: the top level first, then the functions in normalizer order.
export function unitsOfModule(moduleId, { topLevel, functions }) {
  const units = [{ id: `${moduleId}#top`, module: moduleId, kind: "top", ordinal: 0, tokens: topLevel }];
  functions.forEach((tokens, i) => {
    units.push({ id: `${moduleId}#f${i + 1}`, module: moduleId, kind: "fn", ordinal: i + 1, tokens });
  });
  return units;
}

export function importedModuleIds(text) {
  return [...new Set([...text.matchAll(MODULE_IMPORT)].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

// Normalizes every module_<id>.js of a library/ or modules/ folder.
// Gives { modules: ModuleUnits[], failed: [{ file, error }] }.
export async function loadModules(directory, jobs) {
  const names = fs.readdirSync(directory).filter((name) => MODULE_FILE.test(name));
  if (names.length === 0) fail(`No module_<id>.js file in ${directory}`);
  names.sort((a, b) => Number(a.match(MODULE_FILE)[1]) - Number(b.match(MODULE_FILE)[1]));

  const results = await normalizeFiles(names.map((name) => path.join(directory, name)), jobs);

  const modules = [];
  const failed = [];
  for (const name of names) {
    const file = path.join(directory, name);
    const result = results.get(file);
    if (result.error) {
      failed.push({ file: name, error: result.error });
      continue;
    }
    const id = Number(name.match(MODULE_FILE)[1]);
    modules.push({ id, file: name, imports: importedModuleIds(readText(file)), units: unitsOfModule(id, result) });
  }
  return { modules, failed };
}
