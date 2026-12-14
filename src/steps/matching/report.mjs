import fs from "node:fs";
import path from "node:path";
import { matcherFromOptions, runMatcher } from "./index.mjs";
import { matcherKey } from "../../contract/contract.mjs";
import * as ui from "../../utils/ui.mjs";

const pct = (x) => `${(x * 100).toFixed(1)}%`;

function printMatches(result, limit = 30) {
  const { libraries } = result;
  console.log(`\n${libraries.length} librar${libraries.length === 1 ? "y" : "ies"} found (${result.matcher.id}, ${result.query.units} units, ${result.query.features} features)`);
  if (libraries.length === 0) return;

  const width = Math.min(40, Math.max(...libraries.map((l) => l.name.length)));
  for (const lib of libraries.slice(0, limit)) {
    const best = lib.versions[0];
    const others = lib.versions.slice(1, 3).map((v) => `${v.version} ${pct(v.score)}`).join(", ");
    console.log(
      `  ${lib.name.padEnd(width)}  ${pct(lib.score).padStart(6)}  ${(best?.version ?? "?").padEnd(12)} ${best ? pct(best.score) : ""}` +
      `  ${lib.matchedUnits ?? "?"}/${lib.units ?? "?"} units${others ? `  (also ${others})` : ""}`
    );
  }
  if (libraries.length > limit) console.log(`  ... and ${libraries.length - limit} more (see the match file)`);
}

// Matches an app's fingerprints against the index, saves the full result in outDir and prints the libraries
// found (without the ones in the `ignore` setting).
export function matchAndReport(query, index, settings, outDir) {
  const matcher = matcherFromOptions(settings);
  const result = ui.taskSync(`match (${matcher.id})`, () => runMatcher(matcher, query, index));

  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${matcherKey(matcher)}.json`);
  fs.writeFileSync(file, JSON.stringify(result, null, 2));
  ui.kv("match file", file);

  const shown = settings.ignore.length
    ? { ...result, libraries: result.libraries.filter((l) => !settings.ignore.includes(l.name)) }
    : result;
  printMatches(shown);
  return result;
}
