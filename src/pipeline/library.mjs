// The library pipeline (tpl-rn add): one library version from npm to its fingerprint file.
// install and bundle are batch stages: the add command runs them for all libraries at once (parallel downloads,
// one Metro start); the others run per library through LIBRARY.run().

import path from "node:path";
import { PACKAGES, STAGES } from "../utils/constants.mjs";
import { pkgPath, safeName } from "../utils/utils.mjs";
import { compileHermesAsync, decompileHermesAsync, sniffFile, splitDecompiled } from "../steps/hermes/index.mjs";
import { selectLibraryModules } from "../steps/select/index.mjs";
import { checkFingerprintData, fingerprintToFile } from "../steps/fingerprint/index.mjs";
import { describeScheme, schemeKey } from "../contract/contract.mjs";
import { checkModuleIndex, definePipeline, nonEmpty, readJsonOutput } from "../contract/pipeline.mjs";

// job: { packageName, version, options, fingerprinter, installDir, installedPackage, dir, archiveFile, files,
//        rnVersion?, stubbedDeps?, deadline? }
export function libraryJob(options, packageName, version, fingerprinter) {
  const installDir = path.join(PACKAGES, safeName(packageName), version);
  const installedPackage = pkgPath(path.join(installDir, "node_modules"), packageName);
  const dir = path.join(options.output, safeName(packageName), version);
  const fingerprintsDir = path.join(options.output, "_fingerprints", safeName(packageName), version); // survives build.archive
  return {
    packageName, version, options, fingerprinter, installDir, installedPackage, dir,
    archiveFile: path.join(path.dirname(dir), `${path.basename(dir)}.tar.gz`),
    files: {
      installedManifest: path.join(installedPackage, "package.json"),
      installDir,
      bundle: path.join(dir, "bundle.js"),
      moduleMap: path.join(dir, "module-map.json"),
      hbc: path.join(dir, "bundle.hbc"),
      decompiled: path.join(dir, "decompiled.js"),
      modulesIndex: path.join(dir, "modules", "index.json"),
      modulesDir: path.join(dir, "modules"),
      libraryJson: path.join(dir, "library.json"),
      libraryDir: path.join(dir, "library"),
      fingerprints: path.join(fingerprintsDir, `${schemeKey(describeScheme(fingerprinter))}.json`),
      metadata: path.join(dir, "metadata.json")
    }
  };
}

// build.hermesTimeoutMin caps hbc + decompile together; job.deadline is set by the command.
const left = (job) => (job.deadline ? Math.max(1, job.deadline - Date.now()) : 0);

export const LIBRARY = definePipeline("library", [
  { name: "install", batch: true, outputs: ["installedManifest", "installDir"] },
  { name: "bundle", batch: true, inputs: ["installedManifest"], outputs: ["bundle", "moduleMap"] },
  {
    name: "hbc", inputs: ["bundle"], outputs: ["hbc"],
    run: (job) => compileHermesAsync(job.options, job.files.bundle, job.files.hbc, left(job)),
    check: (job) => (sniffFile(job.files.hbc).kind === "hermes" ? [] : ["hermesc did not write Hermes bytecode"])
  },
  {
    name: "decompile", inputs: ["hbc"], outputs: ["decompiled"],
    run: (job) => decompileHermesAsync(job.options.hermesDecomp, job.files.hbc, job.files.decompiled, left(job)),
    check: (job) => nonEmpty(job.files.decompiled)
  },
  {
    name: "split", inputs: ["decompiled"], outputs: ["modulesIndex", "modulesDir"],
    run: (job) => splitDecompiled(job.files.decompiled, job.files.modulesDir, job.files.modulesIndex),
    check: (job) => checkModuleIndex(job.files.modulesIndex)
  },
  {
    name: "select", inputs: ["modulesIndex", "moduleMap", "installedManifest"], outputs: ["libraryJson", "libraryDir"],
    run: (job) => selectLibraryModules(job),
    check: (job) => {
      const data = readJsonOutput(job.files.libraryJson);
      if (data.__error) return [data.__error];
      return Array.isArray(data.modules) && Number.isInteger(data.totalModules) ? [] : ["library.json needs modules and totalModules"];
    }
  },
  {
    name: "fingerprint", inputs: ["libraryDir"], outputs: ["fingerprints"],
    run: (job) => fingerprintToFile(job.files.libraryDir, job.files.fingerprints, job.fingerprinter, {
      jobs: job.options.jobs, source: { kind: "library", name: job.packageName, version: job.version }
    }),
    check: (job, data) => checkFingerprintData(data, job.fingerprinter)
  }
], { alsoClean: (job) => [job.archiveFile, job.files.metadata] });

if (LIBRARY.names.join() !== STAGES.join()) throw new Error("STAGES in constants.mjs and the library pipeline disagree");
