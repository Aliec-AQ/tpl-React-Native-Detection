"use strict";
// Metro resolver shared by the one-off `react-native bundle` run (metro.config.js) and the persistent
// runner (metro-runner.cjs).
//
// Stub mode (job.stubDeps): only the library's own files are real. A bare import made from inside the
// library that the shared environment can't satisfy (axios -> follow-redirects, a peer dependency, a Node
// built-in, ...) becomes an empty module instead of being installed. The same goes for such an import made by
// a host package the library pulled in (a library's `resolve-from` found in the environment, which then
// wants `path`): the environment holds Metro and Babel, which use Node built-ins. The select stage drops dependency
// modules unless --with-deps is used, and compiled code refers to its dependencies by index (d[0], d[1], ...),
// so the library's bytecode doesn't depend on what they contain.

const path = require("node:path");

// True if `file` is strictly inside `dir`.
function within(file, dir) {
  if (!file || !dir) return false;
  const rel = path.relative(dir, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

// "@scope/name/sub/path" -> "@scope/name"; null for relative and absolute paths.
function packageOf(specifier) {
  if (!specifier || specifier.startsWith(".") || path.isAbsolute(specifier)) return null;
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  return name || null;
}

// Replaces config.resolver.resolveRequest. getJob() gives { packageName, packageDir, stubDeps } for the
// library being bundled, or null. takeDependencyStubs() returns the packages stubbed since the last call.
function installResolver(config, { sharedNodeModules, getJob }) {
  let dependencyStubs = new Set();
  const upstream = config.resolver.resolveRequest;

  config.resolver.resolveRequest = (context, moduleName, platform) => {
    const job = getJob();
    const resolve = upstream || context.resolveRequest;
    const insideLibrary = Boolean(job) && within(context.originModulePath, job.packageDir);

    // The entry file lives in the shared environment, so a normal lookup from it finds the environment's own
    // copy of any package the host has too (react, react-native, ...) before the installed one.
    const importsTarget = Boolean(job) && !insideLibrary && packageOf(moduleName) === job.packageName;

    let ctx = context;
    if (job) {
      ctx = {
        ...context,
        nodeModulesPaths: [path.join(job.packageDir, "node_modules"), sharedNodeModules],
        // Stub mode: the library must not find anything above its own folder.
        ...((job.stubDeps && insideLibrary) || importsTarget ? { disableHierarchicalLookup: true } : {})
      };
    }

    try {
      return resolve(ctx, moduleName, platform);
    } catch (error) {
      if (moduleName.startsWith("react-native/")) return { type: "empty" };

      const name = packageOf(moduleName);
      const fromHost = within(context.originModulePath, sharedNodeModules);
      if (job?.stubDeps && (insideLibrary || fromHost) && name) {
        dependencyStubs.add(name);
        return { type: "empty" };
      }
      throw error;
    }
  };

  return {
    takeDependencyStubs() {
      const names = [...dependencyStubs].sort();
      dependencyStubs = new Set();
      return names;
    }
  };
}

module.exports = { installResolver };
