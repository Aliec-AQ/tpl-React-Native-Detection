// index: builds the reverse index of every library version in the output folder. Fingerprints are cached
// in <output>/_fingerprints (written by `add`); a version without one is fingerprinted here.

import fs from "node:fs";
import path from "node:path";
import { fingerprinterFromOptions, fingerprintToFile, readFingerprintFile } from "../../steps/fingerprint/index.mjs";
import { ReverseIndex, indexPath } from "../../steps/matching/index.mjs";
import { describeScheme, schemeKey } from "../../contract/contract.mjs";
import { fail, packageFolders, readText, safeName, subdirs } from "../../utils/utils.mjs";
import * as ui from "../../utils/ui.mjs";

export async function runIndex(options) {
  const fingerprinter = fingerprinterFromOptions(options);
  const scheme = describeScheme(fingerprinter);
  const key = schemeKey(scheme);
  const index = new ReverseIndex(scheme);
  let computed = 0;
  let skipped = 0;

  ui.title("index", key);

  const folders = packageFolders(options.output).flatMap((pkg) =>
    subdirs(path.join(options.output, pkg)).map((version) => path.join(options.output, pkg, version)));

  ui.liveStart("versions", { total: folders.length, unit: "versions" });
  try {
    for (const dir of folders) {
      const libraryJson = path.join(dir, "library.json");
      const libraryDir = path.join(dir, "library");
      if (!fs.existsSync(libraryJson)) { skipped++; ui.liveStep(); continue; }

      const meta = JSON.parse(readText(libraryJson));
      const file = path.join(options.output, "_fingerprints", safeName(meta.package), meta.version, `${key}.json`);

      if (!fs.existsSync(file)) {
        if (!fs.existsSync(libraryDir)) { skipped++; ui.liveStep(); continue; } // archived, nothing to fingerprint from
        ui.stageStart(`${meta.package}@${meta.version}`);
        try {
          await fingerprintToFile(libraryDir, file, fingerprinter, {
            jobs: options.jobs,
            source: { kind: "library", name: meta.package, version: meta.version }
          });
        } catch (error) {
          ui.stageFail();
          throw error;
        }
        ui.stageDone();
        computed++;
      }
      index.addVersion(meta.package, meta.version, readFingerprintFile(file));
      ui.liveStep();
    }
  } catch (error) {
    ui.liveEnd({ ok: false });
    throw error;
  }
  ui.liveEnd({ extra: computed ? `${computed} fingerprinted now` : "" });

  if (index.versions.length === 0) fail("No library version to index. Run `tpl-rn add <package>` first.");

  const target = indexPath(options, key);
  index.save(target);

  const stats = index.stats();
  ui.done("index built");
  ui.kv("libraries", String(stats.libraries));
  ui.kv("versions", String(stats.versions));
  ui.kv("features", String(stats.features));
  ui.kv("postings", String(stats.postings));
  if (computed) ui.kv("fingerprinted", `${computed} version(s) now`);
  if (skipped) ui.kv("skipped", `${skipped} folder(s) without library output`);
  ui.kv("file", target);
}
