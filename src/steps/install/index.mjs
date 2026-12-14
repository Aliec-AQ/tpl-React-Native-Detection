// Stage `install`: resolve the version, npm pack, then either
//   build.deps "stub" (default)  just unpack the tarball; the Metro resolver stubs what it can't find
//                                (steps/bundle/resolver.cjs)
//   build.deps "install"         isolated npm install, plus peer dependencies

import fs from "node:fs";
import path from "node:path";
import { builtinModules } from "node:module";
import { CACHE, ENV } from "../../utils/constants.mjs";
import { execute, executeAsync, fail, isFile, mkdir, pkgPath, readText, rm, writeJson } from "../../utils/utils.mjs";
import * as ui from "../../utils/ui.mjs";

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const MAX_PEER_ROUNDS = 3; // peers of peers of peers; deeper chains are left to the bundle stage's retry

const pickVersion = (output) => {
  const versions = JSON.parse(output);
  return Array.isArray(versions) ? versions[versions.length - 1] : versions;
};

export async function resolveVersion(packageName, requested) {
  if (requested && EXACT_VERSION.test(requested)) return requested;
  return pickVersion(await executeAsync("npm", ["view", `${packageName}@${requested || "latest"}`, "version", "--json"]));
}

// npm pack names the file <name without @, / -> ->-<version>.tgz; a tarball that is already in the cache is not downloaded again.
const tarballPath = (packageName, version) =>
  path.join(CACHE, `${packageName.replace(/^@/, "").replace("/", "-")}-${version}.tgz`);

const packArgs = (spec) => ["pack", spec, "--pack-destination", CACHE, "--json"];

async function downloadPackage(packageName, version) {
  const cached = tarballPath(packageName, version);
  if (isFile(cached)) return cached;

  mkdir(CACHE);
  const output = await executeAsync("npm", packArgs(`${packageName}@${version}`));
  return path.join(CACHE, JSON.parse(output)[0].filename);
}

// Unpacks the tarball (files live under package/) into node_modules/<name>. Nothing else is installed.
function extractLibrary(ctx, tarball) {
  const target = ctx.installedPackage;
  rm(target);
  mkdir(target);
  execute("tar", ["-xzf", tarball, "-C", target, "--strip-components=1"]);
  if (!isFile(path.join(target, "package.json"))) fail(`${path.basename(tarball)} has no package.json at its root.`);
}

// --legacy-peer-deps: peer dependencies are NOT installed automatically, and a clash with the host's
// react / react-native cannot abort the install (ERESOLVE). We install the peers we need ourselves.
const npmInstall = (dir, specs) => execute("npm", [
  "install", "--prefix", dir,
  "--no-audit", "--no-fund", "--ignore-scripts", "--legacy-peer-deps",
  ...specs
]);

function withoutVersion(spec) {
  const versionStart = spec.indexOf("@", 1); // index 0 is the "@" of a scope
  return versionStart === -1 ? spec : spec.slice(0, versionStart);
}

function tryNpmInstall(dir, spec) {
  try {
    npmInstall(dir, [spec]);
    return true;
  } catch {
    return false;
  }
}

// Installs the specs together; on failure one by one, retrying a failed spec without its version range.
// Returns the specs that could not be installed at all.
function installTolerant(dir, specs) {
  try {
    npmInstall(dir, specs);
    return [];
  } catch (batchError) {
    if (specs.length === 1 && !specs[0].includes("@", 1)) throw batchError; // nothing else to try
  }

  const failed = [];
  for (const spec of specs) {
    const attempts = [...new Set([spec, withoutVersion(spec)])];
    const installed = attempts.some((attempt) => tryNpmInstall(dir, attempt));
    if (!installed) failed.push(spec);
  }
  return failed;
}

const hasPackage = (nodeModules, name) => fs.existsSync(path.join(pkgPath(nodeModules, name), "package.json"));

function readManifest(nodeModules, name) {
  try {
    return JSON.parse(readText(path.join(pkgPath(nodeModules, name), "package.json")));
  } catch {
    return null;
  }
}

// Required peer dependencies of the installed packages that aren't available yet.
function missingPeers(ctx, roots) {
  const nodeModules = path.join(ctx.installDir, "node_modules");
  const hostModules = path.join(ENV, "node_modules");
  const wanted = new Map();

  for (const name of roots) {
    const manifest = readManifest(nodeModules, name);
    if (!manifest) continue;
    const optional = manifest.peerDependenciesMeta ?? {};

    for (const [peer, range] of Object.entries(manifest.peerDependencies ?? {})) {
      if (peer.startsWith("@types/")) continue;   // typings are not needed to bundle
      if (optional[peer]?.optional) continue;     // imported anyway? the bundle stage's retry installs it
      if (hasPackage(nodeModules, peer)) continue; // already installed (maybe as a regular dependency)
      if (hasPackage(hostModules, peer)) continue; // react, react-native, ... come from the host app
      if (!wanted.has(peer)) wanted.set(peer, range);
    }
  }
  return wanted;
}

function installWithDependencies(ctx, tarball) {
  mkdir(ctx.installDir);
  writeJson(path.join(ctx.installDir, "package.json"), {
    name: "rnfp-isolated-package",
    version: "1.0.0",
    private: true
  });

  npmInstall(ctx.installDir, [tarball]);

  // Metro can't bundle a package without its peers (@react-navigation/native-stack needs @react-navigation/native).
  const roots = [ctx.packageName];
  const installed = [];
  for (let round = 0; round < MAX_PEER_ROUNDS; round++) {
    const wanted = missingPeers(ctx, roots);
    if (wanted.size === 0) break;

    const specs = [...wanted].map(([name, range]) => `${name}@${range}`);
    ui.detail(`Installing peer dependencies: ${specs.join(" ")}`);
    const failed = installTolerant(ctx.installDir, specs);
    for (const spec of failed) ui.warn(`could not install peer dependency ${spec}`);

    for (const name of wanted.keys()) {
      if (hasPackage(path.join(ctx.installDir, "node_modules"), name)) { installed.push(name); roots.push(name); }
    }
  }
  if (installed.length) ui.note(`peers: ${installed.join(", ")}`);
}

// Library only; falls back to a full npm install if tar doesn't work here.
function installLibraryOnly(ctx, tarball) {
  try {
    extractLibrary(ctx, tarball);
  } catch (error) {
    ui.note(`could not unpack the tarball (${String(error.message).split("\n")[0]}); using a full npm install`);
    installWithDependencies(ctx, tarball);
  }
}

// The download doesn't block, so several packages can be fetched at once.
export async function installPackage(ctx) {
  const tarball = await downloadPackage(ctx.packageName, ctx.version);
  if (ctx.options.deps === "install") return installWithDependencies(ctx, tarball);
  installLibraryOnly(ctx, tarball);
}

// "@scope/name/sub/path" -> "@scope/name"; null for relative paths and Node built-ins.
export function packageOfSpecifier(specifier) {
  if (!specifier || specifier.startsWith(".") || path.isAbsolute(specifier)) return null;
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  if (!name || name.startsWith("node:") || builtinModules.includes(name)) return null;
  return name;
}

// Installs a package the bundle imports but nobody declares. False if it was already there or fails.
export function installMissing(ctx, name) {
  const nodeModules = path.join(ctx.installDir, "node_modules");
  if (hasPackage(nodeModules, name) || hasPackage(path.join(ENV, "node_modules"), name)) return false;
  try {
    npmInstall(ctx.installDir, [name]);
  } catch {
    return false;
  }
  return hasPackage(nodeModules, name);
}
