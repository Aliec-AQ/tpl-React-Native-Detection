// Picks the modules that belong to the library and copies them to library/. Metro records the source file
// of every module id (module-map.json), so the library is every module whose file is inside the package.

import fs from "node:fs";
import path from "node:path";
import { fail, mkdir, pathKey, readText, realPath, rm, slash, writeJson } from "../../utils/utils.mjs";
import * as ui from "../../utils/ui.mjs";

// How decompiled modules import each other.
const MODULE_IMPORT = /from "module_(\d+)"/g;

// Splits module-map.json into the library's own modules and its dependencies' (Maps of id -> { source },
// with the path relative to node_modules). Modules outside node_modules, like React Native itself, are ignored.
function readModuleMap(ctx, splitModules) {
  if (!fs.existsSync(ctx.files.moduleMap)) {
    fail("module-map.json is missing, so the library's modules cannot be identified. Re-run with --from bundle.");
  }

  const moduleMap = JSON.parse(readText(ctx.files.moduleMap)); // { absolute file path: id }
  const nodeModules = realPath(path.join(ctx.installDir, "node_modules"));
  const nodeModulesKey = pathKey(nodeModules);
  const packageKey = pathKey(realPath(ctx.installedPackage));
  const sourceStart = slash(nodeModules).length + 1;
  const decompiledIds = new Set(splitModules.map((m) => m.id));

  const library = new Map();
  const dependencies = new Map();
  const missingFromOutput = [];

  for (const [file, id] of Object.entries(moduleMap)) {
    const key = pathKey(file);
    if (!key.startsWith(nodeModulesKey + "/")) continue;

    // A nested node_modules folder holds the package's own dependencies.
    const insidePackage =
      key.startsWith(packageKey + "/") &&
      !key.slice(packageKey.length + 1).split("/").includes("node_modules");

    const isDecompiled = decompiledIds.has(id);
    if (insidePackage && !isDecompiled) missingFromOutput.push(id);
    if (!isDecompiled) continue;

    const target = insidePackage ? library : dependencies;
    target.set(id, { source: slash(file).slice(sourceStart) });
  }

  // Known issue: hermes-decomp leaves some modules out of its output (seen for modules that Metro registers
  // without dependencies), so they can't be fingerprinted. They are skipped here.
  if (missingFromOutput.length > 0) {
    ui.warn(`${missingFromOutput.length} library module(s) are missing from the decompiled output and are left out (ids ${missingFromOutput.join(", ")}); known hermes-decomp issue`);
  }
  if (library.size === 0) {
    fail("None of the package's modules is in the decompiled output (known hermes-decomp issue: it leaves some modules out), so there is nothing to fingerprint.");
  }

  return { library, dependencies };
}

function importedIds(text) {
  return new Set([...text.matchAll(MODULE_IMPORT)].map((match) => Number(match[1])));
}

export function selectLibraryModules(ctx) {
  const splitModules = JSON.parse(readText(ctx.files.modulesIndex)); // [{ id, name, file, bytes }]
  const modulesById = new Map(splitModules.map((m) => [m.id, m]));
  const { library, dependencies } = readModuleMap(ctx, splitModules);

  const selection = new Map();
  for (const [id, { source }] of library) selection.set(id, { role: "library", source });
  if (ctx.options.withDeps) {
    for (const [id, { source }] of dependencies) selection.set(id, { role: "dependency", source });
  }

  rm(ctx.files.libraryDir);
  mkdir(ctx.files.libraryDir);

  const ids = [...selection.keys()].sort((a, b) => a - b);
  const modules = [];
  const edges = []; // [importer, imported], selected modules only

  for (const id of ids) {
    const { file, name } = modulesById.get(id);
    const { role, source } = selection.get(id);

    const text = readText(path.join(ctx.files.modulesDir, file));
    fs.writeFileSync(path.join(ctx.files.libraryDir, file), text);

    const imports = new Set([...importedIds(text), ...(modulesById.get(id).dependencies ?? [])]);
    for (const imported of imports) {
      if (selection.has(imported)) edges.push([id, imported]);
    }
    modules.push({ id, name, role, source });
  }

  writeJson(ctx.files.libraryJson, {
    package: ctx.packageName,
    version: ctx.version,
    totalModules: splitModules.length,
    dependencyModules: ctx.options.withDeps ? [] : [...dependencies].map(([id, { source }]) => ({ id, source })),
    modules,
    edges
  });

  ui.note(`${ids.length}/${splitModules.length} modules belong to the library`);
  for (const module of modules) ui.detail(`module_${module.id}\t${module.source}`);
}
