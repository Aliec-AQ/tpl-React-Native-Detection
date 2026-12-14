import path from "node:path";
import { PACKAGES, STAGES } from "../../../utils/constants.mjs";
import { pkgPath, rm, safeName } from "../../../utils/utils.mjs";

// Everything the steps need to know about one library version: where it is installed and where its
// outputs go.
export function buildContext(options, packageName, version) {
  const installDir = path.join(PACKAGES, safeName(packageName), version);
  const dir = path.join(options.output, safeName(packageName), version);

  return {
    packageName,
    version,
    options,
    installDir,
    installedPackage: pkgPath(path.join(installDir, "node_modules"), packageName),
    dir,
    archiveFile: path.join(path.dirname(dir), `${path.basename(dir)}.tar.gz`),
    files: {
      bundle: path.join(dir, "bundle.js"),
      moduleMap: path.join(dir, "module-map.json"),
      hbc: path.join(dir, "bundle.hbc"),
      decompiled: path.join(dir, "decompiled.js"),
      modulesDir: path.join(dir, "modules"),
      modulesIndex: path.join(dir, "modules", "index.json"),
      libraryDir: path.join(dir, "library"),
      libraryJson: path.join(dir, "library.json"),
      // outside `dir` so it survives the archive setting
      fingerprintsDir: path.join(options.output, "_fingerprints", safeName(packageName), version),
      metadata: path.join(dir, "metadata.json")
    }
  };
}

// Deletes the outputs of `stage` and of every stage after it.
export function cleanFrom(stage, ctx) {
  const outputs = {
    install: [ctx.installDir],
    bundle: [ctx.files.bundle, ctx.files.moduleMap],
    hbc: [ctx.files.hbc],
    decompile: [ctx.files.decompiled],
    split: [ctx.files.modulesDir],
    select: [ctx.files.libraryDir, ctx.files.libraryJson],
    fingerprint: [ctx.files.fingerprintsDir]
  };

  for (const s of STAGES.slice(STAGES.indexOf(stage))) {
    for (const target of outputs[s]) rm(target);
  }

  rm(ctx.archiveFile);
  rm(ctx.files.metadata);
}
