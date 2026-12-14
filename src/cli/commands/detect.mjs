import fs from "node:fs";
import path from "node:path";
import { DETECT_STAGES } from "../../utils/constants.mjs";
import { fail, hashFile, isFile, mkdir, readText, rm, runStage, safeName } from "../../utils/utils.mjs";
import { timingItem } from "../../utils/timing.mjs";
import * as ui from "../../utils/ui.mjs";
import { decompileHermes, extractBundleFromZip, sniffFile, splitDecompiled } from "../../steps/hermes/index.mjs";
import { fingerprinterFromOptions, fingerprintToFile, readFingerprintFile } from "../../steps/fingerprint/index.mjs";
import { ReverseIndex, indexPath, matchAndReport } from "../../steps/matching/index.mjs";
import { describeScheme, schemeKey } from "../../contract/contract.mjs";
import { requireTool } from "../config.mjs";

// Deletes the outputs of `stage` and of every stage after it.
function cleanDetect(stage, files) {
  const outputs = {
    extract: [files.hbc],
    decompile: [files.decompiled],
    split: [files.modulesDir],
    fingerprint: [files.fingerprintsDir]
  };
  for (const s of DETECT_STAGES.slice(DETECT_STAGES.indexOf(stage))) {
    for (const target of outputs[s]) rm(target);
  }
}

export async function runDetect(options) {
  if (!isFile(options.apk)) fail(`File not found: ${options.apk}`);
  requireTool(options, "hermesDecomp");

  const sha = hashFile(options.apk).slice(0, 10);
  const dir = path.join(options.output, "_apks", `${safeName(path.basename(options.apk))}-${sha}`);
  const files = {
    hbc: path.join(dir, "bundle.hbc"),
    decompiled: path.join(dir, "decompiled.js"),
    modulesDir: path.join(dir, "modules"),
    modulesIndex: path.join(dir, "modules", "index.json"),
    fingerprintsDir: path.join(dir, "fingerprints")
  };

  ui.title(`detect ${path.basename(options.apk)}`, sha);
  timingItem("app", path.basename(options.apk));
  mkdir(dir);
  if (options.from) {
    ui.note(`Re-running from stage "${options.from}".`);
    cleanDetect(options.from, files);
    mkdir(dir);
  }

  await runStage("extract", files.hbc, () => {
    if (sniffFile(options.apk).kind === "zip") {
      ui.note(`Extracted ${extractBundleFromZip(options.apk, files.hbc)}`);
    } else {
      fs.copyFileSync(options.apk, files.hbc);
    }
    if (sniffFile(files.hbc).kind !== "hermes") {
      fail("The bundle is not Hermes bytecode (plain JavaScript bundles are not supported).");
    }
  });
  const hbcVersion = sniffFile(files.hbc).hbcVersion ?? null;

  await runStage("decompile", files.decompiled, () => decompileHermes(options.hermesDecomp, files.hbc, files.decompiled));

  await runStage("split", files.modulesIndex, () =>
    splitDecompiled(files.decompiled, files.modulesDir, files.modulesIndex)
  );

  const fingerprinter = fingerprinterFromOptions(options);
  const key = schemeKey(describeScheme(fingerprinter));
  const fingerprintFile = path.join(files.fingerprintsDir, `${key}.json`);
  await runStage("fingerprint", fingerprintFile, () =>
    fingerprintToFile(files.modulesDir, fingerprintFile, fingerprinter, {
      jobs: options.jobs,
      source: { kind: "app", apk: path.basename(options.apk), sha }
    })
  );

  const modules = JSON.parse(readText(files.modulesIndex));
  ui.done(path.basename(options.apk));
  ui.kv("hermes", `bytecode version ${hbcVersion ?? "?"}`);
  ui.kv("modules", String(modules.length));
  ui.kv("work dir", dir);

  const indexFile = indexPath(options, key);
  if (fs.existsSync(indexFile)) {
    matchAndReport(readFingerprintFile(fingerprintFile), ReverseIndex.load(indexFile), options, path.join(dir, "matches"));
  } else {
    ui.note("No index for this fingerprint scheme yet: `tpl-rn add` some libraries, then `tpl-rn index`.");
  }
}
