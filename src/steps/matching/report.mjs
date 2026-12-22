import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { matcherFromOptions, runMatcher } from "./index.mjs";
import { matcherKey } from "../../contract/contract.mjs";
import * as ui from "../../utils/ui.mjs";

const pct = (x) => `${(x * 100).toFixed(1)}%`;

function printMatches(result, limit = 30) {
  const { libraries } = result;
  ui.heading(
    `${libraries.length} librar${libraries.length === 1 ? "y" : "ies"} found`,
    `${result.matcher.id} · ${result.query.units} units · ${result.query.features} features`
  );
  if (libraries.length === 0) return;

  const rows = libraries.slice(0, limit).map((lib) => {
    const best = lib.versions[0];
    const others = lib.versions.slice(1, 3).map((v) => `${v.version} ${pct(v.score)}`).join(", ");
    return [
      lib.name.length > 40 ? lib.name.slice(0, 39) + "…" : lib.name,
      `${ui.scoreBar(lib.score)} ${pct(lib.score).padStart(6)}`,
      best?.version ?? "?",
      best ? pct(best.score) : "",
      `${lib.matchedUnits ?? "?"}/${lib.units ?? "?"}`,
      others
    ];
  });
  ui.table([
    { header: "library" },
    { header: "score", align: "right" },
    { header: "version" },
    { header: "v. score", align: "right" },
    { header: "units", align: "right" },
    { header: "also" }
  ], rows);
  if (libraries.length > limit) ui.line(`  ... and ${libraries.length - limit} more (see the match file)`);
}

// File systems cap a file name at 255 characters (NTFS, ext4, APFS); a matcher with many parameters has a longer
// key. Long keys keep a readable start plus a hash of the whole key, so different parameters still get different files.
export function matchFileName(key, max = 200) {
  if (key.length + 5 <= max) return `${key}.json`;
  const hash = crypto.createHash("sha1").update(key).digest("hex").slice(0, 12);
  return `${key.slice(0, max - 18)}-${hash}.json`;
}

// Matches an app's fingerprints against the index, saves the full result in outDir and prints the libraries
// found (without the ones in the `ignore` setting).
export function matchAndReport(query, index, settings, outDir) {
  const matcher = matcherFromOptions(settings);
  const result = ui.taskSync(`match (${matcher.id})`, () => runMatcher(matcher, query, index));

  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, matchFileName(matcherKey(matcher)));
  fs.writeFileSync(file, JSON.stringify(result, null, 2));
  ui.kv("match file", file);

  const shown = settings.ignore.length
    ? { ...result, libraries: result.libraries.filter((l) => !settings.ignore.includes(l.name)) }
    : result;
  printMatches(shown);
  return result;
}
