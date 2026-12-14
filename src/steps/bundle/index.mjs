// Step `bundle`: a Metro release bundle plus module-map.json (module id -> source file).
//   deps "stub" (default)  metro-runner.cjs builds through Metro's API, every library of a run at once,
//                          so Metro starts once and keeps its transform cache.
//   deps "install"         the same, then `react-native bundle` through npx for libraries that import
//                          something undeclared: it is installed and the build retried.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CACHE, ENV } from "../../utils/constants.mjs";
import { execute, mkdir, rm, safeName } from "../../utils/utils.mjs";
import * as ui from "../../utils/ui.mjs";
import { installMissing, packageOfSpecifier } from "../install/index.mjs";

export { initializeEnvironment } from "./environment.mjs";

const MAX_AUTO_INSTALLS = 15;
const UNRESOLVED = /Unable to resolve module\s+[`'"]?([^\s`'"]+)[`'"]?\s+from\s/;
const RUNNER = fileURLToPath(new URL("./metro-runner.cjs", import.meta.url));
const ENTRIES = path.join(ENV, "rnfp-entries");
const TAIL = 2000;

// The X in Metro's "Unable to resolve module X from ..." error, or null.
export function unresolvedModule(output) {
  return UNRESOLVED.exec(output ?? "")?.[1] ?? null;
}

// One entry file per package version, each in its own folder: Metro caches resolution per (importing
// folder, specifier), so two versions of a package can't share one.
function writeEntry(ctx) {
  const dir = path.join(ENTRIES, safeName(ctx.packageName), safeName(ctx.version));
  mkdir(dir);
  const file = path.join(dir, "entry.js");

  fs.writeFileSync(
    file,
    `const target = require(${JSON.stringify(ctx.packageName)});\n` +
    `globalThis.__RNFP_TARGET__ = target;\n`
  );
  return path.relative(ENV, file);
}

const removeEntries = () => rm(ENTRIES);

// Builds every context with one Metro server. Gives one result per context:
// { ok, error?, stubbed: [dependencies turned into empty modules], ms }.
function runBatch(ctxs, { onResult } = {}) {
  mkdir(CACHE);

  const jobs = ctxs.map((ctx, key) => {
    rm(ctx.files.moduleMap);
    return {
      key,
      packageName: ctx.packageName,
      packageDir: ctx.installDir,
      stubDeps: ctx.options.deps !== "install",
      entry: writeEntry(ctx),
      bundle: ctx.files.bundle,
      moduleMap: ctx.files.moduleMap
    };
  });

  const specFile = path.join(path.dirname(CACHE), `metro-jobs-${process.pid}.json`);
  fs.writeFileSync(specFile, JSON.stringify({
    env: ENV,
    platform: "android",
    resetCache: Boolean(ctxs[0].options.resetCache),
    transformProfile: ctxs[0].options.transformProfile ?? "default",
    jobs
  }));

  return new Promise((resolve, reject) => {
    const results = new Array(ctxs.length).fill(null);
    let stdout = "";
    let stderr = "";

    const child = spawn(process.execPath, [RUNNER, specFile], {
      cwd: ENV,
      env: { ...process.env, NODE_ENV: "production" }, // as `react-native bundle --dev false` does
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      let newline;
      while ((newline = stdout.indexOf("\n")) !== -1) {
        const line = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        if (!line.startsWith("RNFP_RESULT ")) continue;
        try {
          const result = JSON.parse(line.slice("RNFP_RESULT ".length));
          results[result.key] = result;
          onResult?.(ctxs[result.key], result);
        } catch { /* not a result line */ }
      }
    });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-8 * TAIL); });

    child.on("error", (error) => { cleanup(); reject(error); });
    child.on("close", (code) => {
      cleanup();
      if (ui.isVerbose() && stderr.trim()) ui.raw(stderr.trim());
      for (let i = 0; i < results.length; i++) {
        results[i] ??= {
          ok: false,
          stubbed: [],
          error: `Metro runner exited (code ${code}) before building this package.\n${stderr.trim().slice(-TAIL)}`
        };
      }
      resolve(results);
    });

    function cleanup() {
      rm(specFile);
      removeEntries();
    }
  });
}

function afterBuild(ctx, result) {
  ctx.stubbedDeps = result.stubbed ?? [];
  if (result.ok && !fs.existsSync(ctx.files.moduleMap)) {
    ui.warn("Metro did not write module-map.json; the select stage cannot work without it.");
  }
}

// Bundles several libraries with one Metro start. Returns [{ ctx, ok, error }] in the same order.
export async function bundleMany(ctxs, { onProgress } = {}) {
  let done = 0;
  const results = await runBatch(ctxs, { onResult: () => onProgress?.(++done, ctxs.length) });

  return ctxs.map((ctx, i) => {
    const result = results[i];

    // With build.deps "install", an undeclared import gets the install-and-retry treatment.
    if (!result.ok && ctx.options.deps === "install" && unresolvedModule(result.error)) {
      try {
        bundleWithRetry(ctx);
        result.ok = true;
        result.error = null;
      } catch (error) {
        result.error = error.message;
      }
    }

    afterBuild(ctx, result);
    return { ctx, ok: result.ok, error: result.error ?? null };
  });
}

function runMetro(ctx, entry) {
  execute("npx", [
    "react-native", "bundle",
    "--platform", "android",
    "--dev", "false",
    "--entry-file", entry,
    "--bundle-output", ctx.files.bundle,
    "--config", "metro.config.js",
    ...(ctx.options.transformProfile && ctx.options.transformProfile !== "default" ? ["--unstable-transform-profile", ctx.options.transformProfile] : []),
    "--reset-cache"
  ], {
    cwd: ENV,
    live: false, // the output is needed to spot unresolved modules
    env: {
      ...process.env,
      RNFP_PACKAGE_NAME: ctx.packageName,
      RNFP_PACKAGE_DIR: ctx.installDir,
      RNFP_MODULE_MAP: ctx.files.moduleMap,
      RNFP_STUB_DEPS: ctx.options.deps === "install" ? "0" : "1"
    }
  });
}

function bundleWithRetry(ctx) {
  const entry = writeEntry(ctx);
  rm(ctx.files.moduleMap);

  // A package may import something nobody declared (optional peer, forgotten dependency): install it and retry.
  const added = [];
  try {
    for (;;) {
      try {
        runMetro(ctx, entry);
        break;
      } catch (error) {
        const name = packageOfSpecifier(unresolvedModule(error.output));
        if (!name || added.includes(name) || added.length >= MAX_AUTO_INSTALLS) throw error;
        ui.detail(`Metro could not resolve "${name}": installing it and retrying...`);
        if (!installMissing(ctx, name)) throw error;
        added.push(name);
      }
    }
  } finally {
    rm(path.join(ENTRIES, safeName(ctx.packageName), safeName(ctx.version)));
  }
  if (added.length) ui.note(`installed for Metro: ${added.join(", ")}`);
}
