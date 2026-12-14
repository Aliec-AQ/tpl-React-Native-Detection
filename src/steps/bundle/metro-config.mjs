// The metro.config.js written into the shared React Native environment. Used by `react-native bundle`
// (build.deps "install") and, through Metro's API, by metro-runner.cjs.

import { fileURLToPath } from "node:url";

const RESOLVER = fileURLToPath(new URL("./resolver.cjs", import.meta.url));

export const METRO_CONFIG = `
const path = require("node:path");
const { getDefaultConfig, mergeConfig } = require("@react-native/metro-config");
const { installResolver } = require(${JSON.stringify(RESOLVER)});

const config = mergeConfig(getDefaultConfig(__dirname), { maxWorkers: 6 });
const sharedNodeModules = path.join(__dirname, "node_modules");

// The library being bundled. A one-off \`react-native bundle\` gets it from the environment; the persistent
// runner swaps globalThis.__RNFP_JOB__ between builds.
const packageName = process.env.RNFP_PACKAGE_NAME;
const packageDir = process.env.RNFP_PACKAGE_DIR;
const envJob = packageName && packageDir
  ? { packageName, packageDir, stubDeps: process.env.RNFP_STUB_DEPS === "1" }
  : null;

config.resolver.extraNodeModules = {
  ...(config.resolver.extraNodeModules || {}),
  "@babel/runtime": path.join(sharedNodeModules, "@babel/runtime"),
};

if (envJob) {
  const isolatedNodeModules = path.join(packageDir, "node_modules");
  config.watchFolders = [...new Set([...(config.watchFolders || []), packageDir])];
  config.resolver.nodeModulesPaths = [isolatedNodeModules, sharedNodeModules];
  config.resolver.extraNodeModules[packageName] = path.join(isolatedNodeModules, ...packageName.split("/"));
}

// Imports this React Native version can't resolve (react-native/... internals that were removed) become
// empty modules instead of aborting the bundle. In stub mode so do the library's missing dependencies
// (see resolver.cjs).
globalThis.__RNFP_RESOLVER__ = installResolver(config, {
  sharedNodeModules,
  getJob: () => globalThis.__RNFP_JOB__ || envJob,
});

// Remember which source file each module id belongs to, numbering like Metro's default factory
// (incrementing ids in first-request order). The persistent runner installs its own factory instead.
const moduleMapFile = process.env.RNFP_MODULE_MAP;

if (moduleMapFile) {
  const fs = require("node:fs");
  const ids = new Map();
  let nextId = 0;

  config.serializer.createModuleIdFactory = () => (modulePath) => {
    if (!ids.has(modulePath)) ids.set(modulePath, nextId++);
    return ids.get(modulePath);
  };

  process.on("exit", () => {
    if (ids.size > 0) fs.writeFileSync(moduleMapFile, JSON.stringify(Object.fromEntries(ids)));
  });
}

module.exports = config;
`;
