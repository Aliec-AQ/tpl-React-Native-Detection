import fs from "node:fs";
import path from "node:path";
import { ENV, PACKAGES, CACHE } from "../../utils/constants.mjs";
import { execute, mkdir, readText } from "../../utils/utils.mjs";
import * as ui from "../../utils/ui.mjs";
import { METRO_CONFIG } from "./metro-config.mjs";

export function initializeEnvironment(rnVersion) {
  if (!fs.existsSync(path.join(ENV, "node_modules"))) {
    mkdir(path.dirname(ENV));

    const args = [
      "--yes", "@react-native-community/cli@latest", "init", "FingerprintHost",
      "--directory", ENV, "--pm", "npm", "--skip-git-init"
    ];
    if (rnVersion) args.push("--version", rnVersion);

    ui.taskSync("environment", () => {
      ui.note("creating the shared React Native environment (first run only)");
      execute("npx", args);
    });
  }

  const metroConfigPath = path.join(ENV, "metro.config.js");
  if (!fs.existsSync(metroConfigPath) || readText(metroConfigPath) !== METRO_CONFIG) {
    fs.writeFileSync(metroConfigPath, METRO_CONFIG);
  }

  mkdir(PACKAGES);
  mkdir(CACHE);

  const rnPackage = JSON.parse(readText(path.join(ENV, "node_modules", "react-native", "package.json")));
  ui.detail(`React Native environment ready: ${rnPackage.version}`);
  return rnPackage.version;
}
