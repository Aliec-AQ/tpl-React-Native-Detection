import fs from "node:fs";
import path from "node:path";
import { fail, isFile, mkdir, readText } from "../../utils/utils.mjs";
import { timingItem } from "../../utils/timing.mjs";
import * as ui from "../../utils/ui.mjs";
import { fingerprinterFromOptions, readFingerprintFile } from "../../steps/fingerprint/index.mjs";
import { APP, appJob, hbcVersionOf } from "../../pipeline/app.mjs";
import { ReverseIndex, indexPath, matchAndReport } from "../../steps/matching/index.mjs";
import { describeScheme, schemeKey } from "../../contract/contract.mjs";
import { requireTool } from "../config.mjs";
import { detectReportHtml, writeReport } from "../../utils/html-report.mjs";

// One app: the app pipeline, then the match against the index. indexes: index file -> loaded ReverseIndex, so a
// run over many apps reads the (big) index once. Returns { libraries: count shown or null without an index, report }.
async function detectApp(options, apk, indexes = new Map()) {
  if (!isFile(apk)) fail(`File not found: ${apk}`);
  requireTool(options, "hermesDecomp");

  const job = appJob(options, apk, fingerprinterFromOptions(options));
  ui.title(`detect ${job.name}`, job.sha);
  timingItem("app", job.name);
  mkdir(job.dir);
  if (options.from) {
    ui.note(`Re-running from stage "${options.from}".`);
    APP.clean(job, options.from);
  }
  await APP.run(job);

  const modules = JSON.parse(readText(job.files.modulesIndex));
  const hbcVersion = hbcVersionOf(job);
  ui.done(job.name);
  ui.kv("hermes", `bytecode version ${hbcVersion ?? "?"}`);
  ui.kv("modules", String(modules.length));
  ui.kv("work dir", job.dir);

  const indexFile = indexPath(options, schemeKey(describeScheme(job.fingerprinter)));
  if (!fs.existsSync(indexFile)) {
    if (options.html) ui.warn("No HTML report: there is nothing to match against without an index.");
    ui.note("No index for this fingerprint scheme yet: `tpl-rn add` some libraries, then `tpl-rn index`.");
    return { libraries: null, report: null };
  }
  if (!indexes.has(indexFile)) indexes.set(indexFile, ReverseIndex.load(indexFile));
  const result = matchAndReport(readFingerprintFile(job.files.fingerprints), indexes.get(indexFile), options, path.join(job.dir, "matches"));
  let report = null;
  if (!options.noHtml) {
    const app = { name: job.name, sha: job.sha, hbcVersion, modules: modules.length };
    report = writeReport(options.html ?? path.join(job.dir, "report.html"), detectReportHtml({ app, result, ignore: options.ignore }));
    ui.kv("report", report);
  }
  return { libraries: result.libraries.filter((l) => !options.ignore.includes(l.name)).length, report };
}

// detect with one app, or with several (files and folders): each app in turn, a failure does not stop the others,
// and a summary table at the end. The command fails when any app failed.
export async function runDetect(options) {
  const apps = options.apps?.length ? options.apps : [options.apk];
  if (apps.length === 1) return detectApp(options, apps[0]);

  const indexes = new Map();
  const rows = [];
  ui.liveStart("apps", { total: apps.length, unit: "apps" });
  for (const apk of apps) {
    const start = Date.now();
    try {
      rows.push({ apk, ok: true, ...(await detectApp(options, apk, indexes)), ms: Date.now() - start });
    } catch (error) {
      ui.failed(`${path.basename(apk)}: ${error.message}`);
      rows.push({ apk, ok: false, error: error.message, ms: Date.now() - start });
    }
    ui.liveStep();
  }
  const failedCount = rows.filter((r) => !r.ok).length;
  ui.liveEnd({ ok: failedCount === 0, extra: failedCount ? `${failedCount} failed` : "" });
  printSummary(rows);
  if (failedCount) fail(`${failedCount} of ${apps.length} apps failed (see above); the others are done.`);
  return rows;
}

export function summaryRows(rows) {
  return rows.map((r) => [
    path.basename(r.apk),
    r.ok ? ui.mark("ok") : ui.mark("fail"),
    r.ok ? (r.libraries === null ? "no index" : String(r.libraries)) : (r.error.length > 50 ? r.error.slice(0, 49) + "…" : r.error),
    ui.clock(r.ms)
  ]);
}

function printSummary(rows) {
  ui.heading("summary", `${rows.filter((r) => r.ok).length}/${rows.length} apps done`);
  ui.table([{ header: "app" }, { header: "" }, { header: "libraries", align: "right" }, { header: "time", align: "right" }], summaryRows(rows));
}
