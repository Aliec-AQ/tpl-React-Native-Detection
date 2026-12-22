// A line of advice under an error, for failures whose message alone does not say what to do. null: no advice.

export function hintFor(error, platform = process.platform) {
  const code = error?.code;
  const message = String(error?.message ?? "");
  if (code === "ENOENT" && String(error.syscall ?? "").startsWith("spawn")) {
    return `Could not start ${error.path ?? "a program"}. Run "tpl-rn doctor" to check the tools.`;
  }
  if (code === "ERR_MODULE_NOT_FOUND" || /Cannot find (package|module) '@babel\/parser'/.test(message)) {
    return 'A Node package is missing. Run "npm install" in the project folder ("tpl-rn doctor" checks the setup).';
  }
  if (code === "EACCES") {
    return platform === "win32"
      ? `No permission for ${error.path ?? "a file"}. Check that it is not read-only and that you can write to the output folder.`
      : `No permission for ${error.path ?? "a file"}. For a tool: chmod +x it.`;
  }
  if (code === "ENOSPC") return 'The disk is full. Free some space, or set build.archive to true to gzip finished libraries.';
  if ((code === "EBUSY" || code === "EPERM") && platform === "win32") {
    return "A file is locked by another program (an editor, the antivirus, another tpl-rn run). Close it and run again.";
  }
  if (/heap out of memory|Invalid string length|Array buffer allocation failed/i.test(message)) {
    return "Node ran out of memory. Give it more heap: NODE_OPTIONS=--max-old-space-size=12288 (\"tpl-rn doctor\" shows the line for your OS).";
  }
  if (message.startsWith("Config:")) return 'Settings are in tpl.config.json (or the file given with --config). "tpl-rn --help" lists them.';
  return null;
}
