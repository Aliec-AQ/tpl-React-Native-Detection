// The fingerprinters the CLI knows. To add one: write a file that default-exports a definition (see names.mjs and
// src/contract/contract.mjs) and register it here; it is then available as fingerprint.id in the config.
// Earlier fingerprinters (winnow, minhash, anchors, graph) are archived in ../workspace/archive/fingerprinters-and-matchers (next to this project folder).

import { createRegistry } from "../../contract/registry.mjs";
import { assertFingerprinter } from "../../contract/contract.mjs";
import names from "./names.mjs";

export { checkFingerprintData, fingerprintModules, fingerprintToFile, readFingerprintFile } from "./pipeline.mjs";

export const fingerprinters = createRegistry("fingerprinter");
fingerprinters.register(names);

export function fingerprinterFromOptions(options) {
  return assertFingerprinter(fingerprinters.create(options.fingerprint, options.fingerprintParams));
}
