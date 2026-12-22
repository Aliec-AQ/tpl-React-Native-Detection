// Reads package metadata (the "packument": every version and its dependencies) from the npm registry, with a cache
// on disk so a second run is offline and fast. Uses the abbreviated format npm itself installs from.

import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../utils/constants.mjs";

const REGISTRY_CACHE = path.join(ROOT, ".cache", "registry");
const DEFAULT_REGISTRY = "https://registry.npmjs.org/";
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const ATTEMPTS = 3;

export const registryUrl = (registry, name) =>
  `${registry.endsWith("/") ? registry : registry + "/"}${name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name)}`;

const cacheFile = (dir, name) => path.join(dir, `${encodeURIComponent(name)}.json`);

// Keeps what expand-truth needs, so the cache stays small.
export function trimPackument(p) {
  const versions = {};
  for (const [version, manifest] of Object.entries(p.versions ?? {})) {
    versions[version] = { dependencies: manifest.dependencies ?? {} };
    if (manifest.peerDependencies) versions[version].peerDependencies = manifest.peerDependencies;
  }
  return { name: p.name, "dist-tags": p["dist-tags"] ?? {}, versions };
}

// Returns async (name) => packument, or null when the registry does not have the package (404).
export function registryFetcher({
  registry = process.env.npm_config_registry || DEFAULT_REGISTRY,
  cacheDir = REGISTRY_CACHE,
  refresh = false,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms))
} = {}) {
  let made = false;
  return async (name) => {
    const file = cacheFile(cacheDir, name);
    if (!refresh) {
      try {
        if (now() - fs.statSync(file).mtimeMs < MAX_AGE_MS) return JSON.parse(fs.readFileSync(file, "utf8"));
      } catch { /* not cached, or unreadable: fetch it */ }
    }

    let lastError;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        const response = await fetchImpl(registryUrl(registry, name), {
          headers: { accept: "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8" }
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`registry answered ${response.status} for ${name}`);
        const packument = trimPackument(await response.json());
        if (!made) { fs.mkdirSync(cacheDir, { recursive: true }); made = true; }
        fs.writeFileSync(file, JSON.stringify(packument));
        return packument;
      } catch (error) {
        lastError = error;
        if (attempt < ATTEMPTS) await sleep(500 * 2 ** (attempt - 1));
      }
    }
    throw new Error(`could not read ${name} from ${registry}: ${lastError.message}`);
  };
}
