// The app pipeline (tpl-rn detect): an APK (or a bare .hbc) to its fingerprint file.

import fs from "node:fs";
import path from "node:path";
import { DETECT_STAGES } from "../utils/constants.mjs";
import { hashFile, safeName } from "../utils/utils.mjs";
import * as ui from "../utils/ui.mjs";
import { decompileHermes, extractBundleFromZip, sniffFile, splitDecompiled } from "../steps/hermes/index.mjs";
import { checkFingerprintData, fingerprintToFile } from "../steps/fingerprint/index.mjs";
import { describeScheme, schemeKey } from "../contract/contract.mjs";
import { checkModuleIndex, definePipeline, nonEmpty } from "../contract/pipeline.mjs";

// job: { apk, name, sha, options, fingerprinter, dir, files }
export function appJob(options, apk, fingerprinter) {
  const name = path.basename(apk);
  const sha = hashFile(apk).slice(0, 10);
  const dir = path.join(options.output, "_apks", `${safeName(name)}-${sha}`);
  return {
    apk, name, sha, options, fingerprinter, dir,
    files: {
      apk,
      hbc: path.join(dir, "bundle.hbc"),
      decompiled: path.join(dir, "decompiled.js"),
      modulesIndex: path.join(dir, "modules", "index.json"),
      modulesDir: path.join(dir, "modules"),
      fingerprints: path.join(dir, "fingerprints", `${schemeKey(describeScheme(fingerprinter))}.json`)
    }
  };
}

function extract(job) {
  if (sniffFile(job.apk).kind === "zip") ui.note(`Extracted ${extractBundleFromZip(job.apk, job.files.hbc)}`);
  else fs.copyFileSync(job.apk, job.files.hbc);
}

export const APP = definePipeline("app", [
  {
    name: "extract", inputs: ["apk"], outputs: ["hbc"],
    run: extract,
    check: (job) => (sniffFile(job.files.hbc).kind === "hermes" ? [] : ["the bundle is not Hermes bytecode (plain JavaScript bundles are not supported)"])
  },
  {
    name: "decompile", inputs: ["hbc"], outputs: ["decompiled"],
    run: (job) => decompileHermes(job.options.hermesDecomp, job.files.hbc, job.files.decompiled),
    check: (job) => nonEmpty(job.files.decompiled)
  },
  {
    name: "split", inputs: ["decompiled"], outputs: ["modulesIndex", "modulesDir"],
    run: (job) => splitDecompiled(job.files.decompiled, job.files.modulesDir, job.files.modulesIndex),
    check: (job) => checkModuleIndex(job.files.modulesIndex)
  },
  {
    name: "fingerprint", inputs: ["modulesDir"], outputs: ["fingerprints"],
    run: (job) => fingerprintToFile(job.files.modulesDir, job.files.fingerprints, job.fingerprinter, {
      jobs: job.options.jobs, source: { kind: "app", apk: job.name, sha: job.sha }
    }),
    check: (job, data) => checkFingerprintData(data, job.fingerprinter)
  }
], { given: ["apk"] });

if (APP.names.join() !== DETECT_STAGES.join()) throw new Error("DETECT_STAGES in constants.mjs and the app pipeline disagree");

export const hbcVersionOf = (job) => sniffFile(job.files.hbc).hbcVersion ?? null;
