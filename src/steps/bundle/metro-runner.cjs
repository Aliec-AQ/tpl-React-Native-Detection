"use strict";
// One Metro server, many bundles:  node metro-runner.cjs <jobs.json>
// jobs.json: { env, platform, resetCache, jobs: [{ key, packageName, packageDir, stubDeps, entry, bundle, moduleMap }] }
//
// Startup happens once and the transform cache is kept between libraries, so React Native's own modules are
// transformed once, not once per library. Each finished bundle is announced on stdout as `RNFP_RESULT <json>`.
// Every library folder is a watch folder, so they must all exist before this starts (the file map is built
// once, with watching off).

const fs = require("node:fs");
const path = require("node:path");

const spec = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const fromEnv = (id) => require(require.resolve(id, { paths: [spec.env] }));
const Metro = fromEnv("metro");

const send = (payload) => process.stdout.write(`RNFP_RESULT ${JSON.stringify(payload)}\n`);

async function main() {
  const loaded = await Metro.loadConfig({ config: path.join(spec.env, "metro.config.js"), cwd: spec.env });

  // Module ids restart from 0 for every bundle, as in a fresh process. Metro asks for the factory only
  // once, so the state it reads is swapped between builds.
  let ids = new Map();
  let next = 0;

  const config = Metro.mergeConfig(loaded, {
    reporter: { update() {} },
    resetCache: Boolean(spec.resetCache),
    watchFolders: [...new Set([...(loaded.watchFolders || []), ...spec.jobs.map((job) => job.packageDir)])],
    serializer: {
      createModuleIdFactory: () => (modulePath) => {
        let id = ids.get(modulePath);
        if (id === undefined) { id = next++; ids.set(modulePath, id); }
        return id;
      }
    }
  });

  const server = await Metro.runMetro(config, { watch: false });
  const defaults = (Metro.Server || server.constructor).DEFAULT_BUNDLE_OPTIONS || {};
  process.stdout.write("RNFP_READY\n");

  for (const job of spec.jobs) {
    const started = Date.now();
    ids = new Map();
    next = 0;
    globalThis.__RNFP_JOB__ = { packageName: job.packageName, packageDir: job.packageDir, stubDeps: job.stubDeps };
    globalThis.__RNFP_RESOLVER__?.takeDependencyStubs(); // drop anything left over

    const result = { key: job.key };
    try {
      // Same request `react-native bundle --dev false` makes (minify defaults to !dev).
      const bundle = await server.build({
        ...defaults,
        entryFile: job.entry,
        dev: false,
        minify: true,
        platform: spec.platform,
        bundleType: "bundle",
        unstable_transformProfile: spec.transformProfile || "default"
      });
      fs.mkdirSync(path.dirname(job.bundle), { recursive: true });
      fs.writeFileSync(job.bundle, bundle.code);
      fs.writeFileSync(job.moduleMap, JSON.stringify(Object.fromEntries(ids)));
      result.ok = true;
    } catch (error) {
      result.ok = false;
      result.error = String((error && error.message) || error).slice(0, 8000);
    }
    result.stubbed = globalThis.__RNFP_RESOLVER__?.takeDependencyStubs() ?? [];
    result.ms = Date.now() - started;
    send(result);
  }

  await server.end();
}

main().then(
  () => process.exit(0),
  (error) => {
    process.stderr.write(`${(error && error.stack) || error}\n`);
    process.exit(1);
  }
);
