import fs from "node:fs";
import path from "node:path";
import { fail, mkdir, rm } from "../../utils/utils.mjs";
import { SCHEMA, describeScheme, schemeKey } from "../../contract/contract.mjs";
import { loadModules } from "../normalize/index.mjs";
import * as ui from "../../utils/ui.mjs";

const MAX_FEATURE = 0xffffffff;

// Sorted, deduplicated features; throws if a fingerprinter breaks the contract.
function cleanFeatures(fingerprinter, ref, features) {
  if (!features || features.length === 0) return [];
  const set = new Set();
  for (const f of features) {
    if (!Number.isInteger(f) || f < 0 || f > MAX_FEATURE) {
      throw new Error(`Fingerprinter "${fingerprinter.id}" returned ${f} for ${ref}: features must be unsigned 32-bit integers.`);
    }
    set.add(f);
  }
  return [...set].sort((a, b) => a - b);
}

// FingerprintRecord[] for modules that are already loaded.
export function fingerprintModules(modules, fingerprinter) {
  const records = [];
  // Optional hook: a fingerprinter that needs the other modules too (the graph) looks at all of them first.
  const context = fingerprinter.prepare ? fingerprinter.prepare(modules) : undefined;
  for (const mod of modules) {
    if (fingerprinter.granularity === "module") {
      const ref = `m${mod.id}`;
      const features = cleanFeatures(fingerprinter, ref, fingerprinter.fingerprint(mod, context));
      if (features.length === 0) continue;
      const size = mod.units.reduce((sum, unit) => sum + unit.tokens.length, 0);
      records.push({ ref, module: mod.id, kind: "module", size, features });
      continue;
    }
    for (const unit of mod.units) {
      const features = cleanFeatures(fingerprinter, unit.id, fingerprinter.fingerprint(unit, context));
      if (features.length === 0) continue;
      records.push({ ref: unit.id, module: unit.module, kind: unit.kind, size: unit.tokens.length, features });
    }
  }
  return records;
}

// Normalizes and fingerprints every module of a directory. `source` says whose modules they are.
// Gives { data, failed }: the FingerprintFile and the modules that could not be normalized.
async function fingerprintDirectory(directory, fingerprinter, { jobs, source }) {
  const { modules, failed } = await loadModules(directory, jobs);

  const records = fingerprintModules(modules, fingerprinter);
  const features = new Set();
  for (const record of records) for (const f of record.features) features.add(f);

  const data = {
    schema: SCHEMA.fingerprints,
    scheme: describeScheme(fingerprinter),
    source,
    modules: modules.map(({ id, file, imports, units }) => ({ id, file, imports, units: units.length })),
    records,
    stats: {
      modules: modules.length,
      failedModules: failed.length,
      records: records.length,
      features: features.size
    },
    generatedAt: new Date().toISOString()
  };
  return { data, failed };
}

// Several modules usually fail for the same reason: one line per kind of error, the full list in a file
// next to the fingerprints.
function reportFailures(failed, file) {
  const failuresFile = file.replace(/\.json$/, ".failures.json");
  if (failed.length === 0) {
    rm(failuresFile);
    return;
  }

  const kinds = new Map();
  for (const failure of failed) {
    const kind = failure.error.split(" | ")[0].replace(/ \(\d+:\d+\)/, "");
    const entry = kinds.get(kind) ?? { count: 0, sample: failure };
    entry.count++;
    kinds.set(kind, entry);
  }

  fs.writeFileSync(failuresFile, JSON.stringify(failed, null, 2));
  ui.warn(`${failed.length} module(s) could not be parsed and are left out (list: ${failuresFile})`);
  for (const [kind, { count, sample }] of [...kinds].sort((a, b) => b[1].count - a[1].count).slice(0, 5)) {
    ui.warn(`${count}x ${kind}; e.g. ${sample.file}: ${sample.error}`);
  }
}

function writeFingerprintFile(file, data) {
  mkdir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(data)); // compact: these files are big
}

export function readFingerprintFile(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    fail(`Cannot read ${file}: ${error.message}`);
  }
  if (data.schema !== SCHEMA.fingerprints) fail(`${file} is not a fingerprint file (schema ${data.schema}).`);
  return data;
}

// fingerprintDirectory, then write the result to `file`. Meant as the body of a stage.
export async function fingerprintToFile(directory, file, fingerprinter, options) {
  const { data, failed } = await fingerprintDirectory(directory, fingerprinter, options);
  writeFingerprintFile(file, data);
  reportFailures(failed, file);
  ui.note(`${data.stats.records} unit(s), ${data.stats.features} distinct feature(s)`);
  return data;
}

// Problems with a FingerprintFile written for `fingerprinter` (the fingerprint stage's check).
export function checkFingerprintData(data, fingerprinter) {
  if (data?.schema !== SCHEMA.fingerprints) return [`schema must be ${SCHEMA.fingerprints}`];
  if (schemeKey(data.scheme) !== schemeKey(describeScheme(fingerprinter))) return ["written for another fingerprint scheme"];
  return Array.isArray(data.records) ? [] : ["records must be a list"];
}
