// Step `hermes`: bytecode in, module files out.
//   compile / decompile   run hermesc and hermes-decomp
//   split                 one module_<id>.js per Metro module
//   apk                   pull the bundle out of an APK

import { execute, executeAsync } from "../../utils/utils.mjs";

export { splitDecompiled } from "./split.mjs";
export { sniffFile, extractBundleFromZip } from "./apk.mjs";

// detect decompiles one app at a time, so it can block.
export function decompileHermes(hermesDecomp, input, output) {
  execute(hermesDecomp, ["decompile", input, "--deep", "-o", output]);
}

// add --bulk runs several libraries at once (build.parallel), so these don't block the event loop.
// timeoutMs (0: none) kills the tool after that long; the error then starts with "hbc timeout" / "decompile timeout".
// The React Native Gradle plugin compiles release bundles with -O, so optimize does the same to get similar bytecode.
export function compileHermesAsync({ hermesc, optimize }, input, output, timeoutMs = 0) {
  return executeAsync(hermesc, [...(optimize ? ["-O"] : []), "-emit-binary", "-out", output, input], { timeoutMs, timeoutLabel: "hbc timeout" });
}

export function decompileHermesAsync(hermesDecomp, input, output, timeoutMs = 0) {
  return executeAsync(hermesDecomp, ["decompile", input, "--deep", "-o", output], { timeoutMs, timeoutLabel: "decompile timeout" });
}
