import path from "node:path";
import { createRequire } from "node:module";
import { ROOT, ENV } from "../../utils/constants.mjs";
import { fail } from "../../utils/utils.mjs";

// @babel/parser from this project, or else from the shared React Native environment.
export function loadBabel() {
  for (const base of [ROOT, ENV]) {
    try {
      const requireFrom = createRequire(path.join(base, "package.json"));
      const { parse } = requireFrom("@babel/parser");

      let version = "unknown";
      try {
        version = requireFrom("@babel/parser/package.json").version;
      } catch {
        // the package's "exports" map does not expose package.json
      }
      return { parse, version };
    } catch {
      // not installed here, try the next location
    }
  }
  return fail("@babel/parser not found. Run `npm install @babel/parser` next to cli.mjs, or `init` to create the React Native environment.");
}
