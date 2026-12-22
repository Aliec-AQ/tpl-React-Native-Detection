// The apps `detect` works on: files as given, and every .apk / .hbc file directly inside a folder.

import fs from "node:fs";
import path from "node:path";
import { fail } from "../utils/utils.mjs";
import { didYouMean } from "../utils/suggest.mjs";

const APP_EXTENSIONS = [".apk", ".hbc"];

// " Did you mean "x.apk"?" for a mistyped file name, from the files next to where it should be.
function nearby(target) {
  let names;
  try { names = fs.readdirSync(path.dirname(target)); } catch { return ""; }
  return didYouMean(path.basename(target), names);
}

// Absolute paths, in the order given (a folder's files sorted by name), without duplicates.
// Fails before any work starts when a path does not exist or a folder has no app in it.
export function expandApps(args, cwd = process.cwd()) {
  const apps = [];
  for (const arg of args) {
    const target = path.resolve(cwd, arg);
    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      const near = nearby(target);
      fail(near ? `File not found: ${target}.${near}` : `File not found: ${target}`);
    }
    if (!stat.isDirectory()) { apps.push(target); continue; }
    const found = fs.readdirSync(target, { withFileTypes: true })
      .filter((e) => e.isFile() && APP_EXTENSIONS.includes(path.extname(e.name).toLowerCase()))
      .map((e) => path.join(target, e.name))
      .sort((a, b) => a.localeCompare(b));
    if (found.length === 0) fail(`No ${APP_EXTENSIONS.join(" or ")} files in ${target}`);
    apps.push(...found);
  }
  return [...new Set(apps)];
}
