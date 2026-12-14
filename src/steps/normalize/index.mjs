// Step `normalize`: module files in, canonical tokens out.
//   source     parse one module and tokenize its functions (tokenizer.mjs has the rules)
//   pool       the same for many files, in worker threads
//   units      module_<id>.js files -> Units, the input of every fingerprinter

export { NORMALIZER_VERSION } from "./source.mjs";
export { normalizeFiles } from "./pool.mjs";
export { loadModules } from "./units.mjs";
