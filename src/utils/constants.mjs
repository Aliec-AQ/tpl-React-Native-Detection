import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const ENV = path.join(ROOT, "environment");
export const PACKAGES = path.join(ROOT, "packages");
export const CACHE = path.join(ROOT, ".cache", "tarballs");

export const STAGES = ["install", "bundle", "hbc", "decompile", "split", "select", "fingerprint"];
export const DETECT_STAGES = ["extract", "decompile", "split", "fingerprint"];
export const DEPS_MODES = ["stub", "install"];
export const HEAP_MB = 12288; // tune and index on the full output folder run out of memory below this
