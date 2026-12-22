// add: builds libraries and keeps the modules that belong to each of them. One package or many (--bulk),
// the same way, so what can be shared is shared:
//   1. install   versions are resolved and tarballs fetched in parallel (build.downloads)
//   2. bundle    one Metro server builds every library, sharing its startup and transform cache
//   3. the rest  hbc to fingerprint, library by library, or build.parallel libraries at once
// With several libraries a failure is reported at the end and the others carry on.

import fs from "node:fs";
import path from "node:path";
import { archiveAndPruneOutput, execute, isFile, mapLimit, mkdir, readText, rm, writeJson } from "../../../utils/utils.mjs";
import * as ui from "../../../utils/ui.mjs";
import { recordTiming, timingItem } from "../../../utils/timing.mjs";
import { resolveVersion, installPackage } from "../../../steps/install/index.mjs";
import { bundleMany, initializeEnvironment } from "../../../steps/bundle/index.mjs";
import { fingerprinterFromOptions } from "../../../steps/fingerprint/index.mjs";
import { LIBRARY, libraryJob } from "../../../pipeline/library.mjs";
import { checkName, readPackageList } from "./packages.mjs";
import { requireTool } from "../../config.mjs";

const firstLine = (error) => String(error?.message ?? error).split("\n")[0];

export async function runAdd(options) {
  const entries = options.bulk
    ? readPackageList(options.bulk)
    : [{ name: options.packageName, requested: options.version }];
  if (!options.bulk) checkName(options.packageName);
  requireTool(options, "hermesDecomp"); // fail before the long stages, not after
  if (options.hermesc) requireTool(options, "hermesc");

  const started = Date.now();
  const rnVersion = initializeEnvironment(options.rnVersion);
  requireTool(options, "hermesc"); // after the environment: on Linux/macOS hermesc comes from it
  const single = entries.length === 1;
  const subtitle = `React Native ${rnVersion} · dependencies: ${options.deps}`;
  if (single) ui.title(`add ${entries[0].name}${entries[0].requested ? "@" + entries[0].requested : ""}`, subtitle);
  else ui.title(`add: ${entries.length} libraries`, subtitle);

  // status: pending > installed > done, or skipped / failed
  const items = entries.map((entry) => ({ ...entry, version: null, ctx: null, status: "pending", error: null, cause: null }));
  const failItem = (item, error) => {
    item.status = "failed";
    item.error = firstLine(error);
    item.cause = error;
  };

  const fingerprinter = fingerprinterFromOptions(options);
  await installAll(items, options, rnVersion, fingerprinter, single, failItem);
  await bundleAll(items, single, failItem);

  const toProcess = items.filter((i) => i.status === "installed");
  const parallel = single ? 1 : Math.max(1, options.parallel ?? 1);
  if (parallel > 1 && toProcess.length > 1) {
    // several at once: no per-stage lines (they would share one status line), one result line per library
    ui.liveStart(`process x${parallel}`, { total: toProcess.length, unit: "libraries" });
    await mapLimit(toProcess, parallel, async (item) => {
      const { ctx } = item;
      const id = `${ctx.packageName}@${ctx.version}`;
      try {
        await processLibrary(ctx, { quiet: true, timing: { kind: "library", item: id } });
        item.status = "done";
      } catch (error) {
        failItem(item, error);
        ui.failed(`${id}: ${item.error}`);
      }
      ui.liveStep();
    });
    ui.liveEnd(liveSummary(toProcess));
  } else {
    if (!single) ui.liveStart("process", { total: toProcess.length, unit: "libraries" });
    try {
      for (const item of toProcess) {
        const { ctx } = item;
        if (!single) ui.title(`${ctx.packageName}@${ctx.version}`);
        if (ctx.stubbedDeps?.length) ui.note(`dependencies stubbed, not installed: ${ctx.stubbedDeps.join(", ")}`);
        timingItem("library", `${ctx.packageName}@${ctx.version}`);
        try {
          await processLibrary(ctx);
          item.status = "done";
        } catch (error) {
          failItem(item, error);
          if (single) throw error;
          ui.error(`${ctx.packageName}@${ctx.version}: ${item.error}`);
        }
        ui.liveStep();
      }
    } finally {
      ui.liveEnd(liveSummary(toProcess));
    }
  }

  summarize(items, single, started);
}

async function installAll(items, options, rnVersion, fingerprinter, single, failItem) {
  ui.stageStart("install");
  let finished = 0;

  await mapLimit(items, options.downloads, async (item) => {
    const started = performance.now();
    let installed = false;
    try {
      item.version = await resolveVersion(item.name, item.requested);
      const ctx = libraryJob(options, item.name, item.version, fingerprinter);
      ctx.rnVersion = rnVersion;
      item.ctx = ctx;

      if (options.from) {
        LIBRARY.clean(ctx, options.from);
      } else if (isFile(ctx.files.libraryJson) || isFile(ctx.archiveFile)) {
        // already built; archiving removes the folder but keeps the .tar.gz
        item.status = "skipped";
        if (options.archive) archiveFinished(item, ctx);
        return;
      }

      mkdir(ctx.dir);
      if (!isFile(ctx.files.installedManifest)) { installed = true; await installPackage(ctx); }
      item.status = "installed";
    } catch (error) {
      failItem(item, error);
      if (!single) ui.warn(`${item.name}${item.requested ? "@" + item.requested : ""}: ${item.error}`);
    } finally {
      // resolve + install, per library (downloads run in parallel, so these overlap in wall time)
      if (installed || item.status === "failed") recordTiming("install", performance.now() - started, item.status !== "failed", { kind: "library", item: `${item.name}@${item.version ?? item.requested ?? "latest"}` });
      ui.progress(++finished, items.length, "libraries");
    }
  });

  if (single && items[0].status === "failed") {
    ui.stageFail();
    throw items[0].cause;
  }
  ui.stageDone();
}

function archiveFinished(item, ctx) {
  try {
    if (fs.existsSync(ctx.dir)) archiveAndPruneOutput(ctx);
    else rm(ctx.installDir);
    ui.detail(`archived and removed work files for ${item.name}@${item.version}`);
  } catch (error) {
    ui.warn(`Could not archive and clean ${item.name}@${item.version}: ${error.message}`);
  }
}

async function bundleAll(items, single, failItem) {
  const toBundle = items.filter((item) => item.status === "installed" && !isFile(item.ctx.files.bundle));
  if (toBundle.length === 0) return;

  ui.stageStart("bundle");
  const started = performance.now();
  const results = await bundleMany(toBundle.map((item) => item.ctx), {
    onProgress: (done, total) => ui.progress(done, total, "bundles")
  });

  const share = (performance.now() - started) / toBundle.length; // one Metro run serves the whole batch
  results.forEach((result, i) => recordTiming("bundle", share, result.ok, { kind: "library", item: `${toBundle[i].ctx.packageName}@${toBundle[i].ctx.version}` }, toBundle.length));
  results.forEach((result, i) => {
    if (result.ok) return;
    const item = toBundle[i];
    failItem(item, new Error(result.error));
    if (!single) ui.warn(`${item.name}@${item.version}: ${item.error}`);
  });

  if (single && items[0].status === "failed") {
    ui.stageFail();
    throw items[0].cause;
  }
  ui.stageDone();
}

function liveSummary(items) {
  const failures = items.filter((item) => item.status === "failed").length;
  return { ok: failures === 0, extra: failures ? `${failures} failed` : "" };
}

function summarize(items, single, started) {
  const count = (status) => items.filter((item) => item.status === status).length;
  const failed = items.filter((item) => item.status === "failed");

  if (single) {
    const [item] = items;
    if (item.status === "skipped") {
      ui.done(`${item.name}@${item.version} is already built`);
      ui.kv("rebuild", "run add again with --from install");
    }
    return;
  }

  ui.done(`add finished in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  ui.kv("added", String(count("done")));
  ui.kv("skipped", `${count("skipped")} (already built; use --from install to rebuild)`);
  ui.kv("failed", String(failed.length));
  for (const item of failed) ui.kv("", `${item.name}@${item.version ?? item.requested ?? "latest"}: ${item.error}`);

  if (failed.length) process.exitCode = 1;
}

// The per-library stages (hbc to fingerprint), then metadata and the summary.
// stage: { quiet, timing } for runStage when libraries run concurrently.
async function processLibrary(ctx, stage = {}) {
  const { options, version, rnVersion } = ctx;
  const quiet = Boolean(stage.quiet);
  const capMs = (options.hermesTimeoutMin ?? 0) * 60e3; // caps hbc + decompile (huge build tools take 30+ min)
  ctx.deadline = capMs ? Date.now() + capMs : 0;
  await LIBRARY.run(ctx, stage);

  const library = JSON.parse(readText(ctx.files.libraryJson));
  const manifest = JSON.parse(readText(ctx.files.installedManifest));

  writeJson(ctx.files.metadata, {
    package: ctx.packageName,
    version,
    platform: "android",
    reactNativeVersion: rnVersion,
    hermesVersion: hermesVersion(options.hermesc),
    hermesOptimized: options.optimize,
    dependencyMode: options.deps,
    ...(ctx.stubbedDeps?.length && { stubbedDependencies: ctx.stubbedDeps }),
    dependencies: Object.keys(manifest.dependencies ?? {}),
    peerDependencies: Object.keys(manifest.peerDependencies ?? {}),
    files: Object.fromEntries(Object.entries(ctx.files).map(([key, file]) => [key, path.relative(ctx.dir, file)])),
    modules: {
      total: library.totalModules,
      library: library.modules.length
    },
    generatedAt: new Date().toISOString()
  });

  let archiveFile = null;
  if (options.archive) {
    try {
      archiveFile = archiveAndPruneOutput(ctx);
      if (!quiet) ui.note("removed installed package and uncompressed output");
    } catch (error) {
      ui.warn(`could not archive and clean work files: ${error.message}`);
    }
  }

  if (quiet) {
    ui.raw(`  ${ctx.packageName}@${version}  modules ${library.modules.length}/${library.totalModules}`);
    return;
  }
  ui.done(`${ctx.packageName}@${version}`);
  ui.kv("modules", `${library.modules.length}/${library.totalModules}`);
  ui.kv(archiveFile ? "archive" : "work dir", archiveFile ?? ctx.dir);
}

const hermesVersions = new Map();
function hermesVersion(hermesc) {
  if (!hermesVersions.has(hermesc)) hermesVersions.set(hermesc, execute(hermesc, ["-version"], { capture: true }));
  return hermesVersions.get(hermesc);
}
