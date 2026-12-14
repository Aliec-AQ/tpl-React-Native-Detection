import { fail, readText } from "../../../utils/utils.mjs";

const NAME = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._~-]+$/i;

export function checkName(name) {
  if (typeof name !== "string" || !NAME.test(name)) fail(`Invalid npm package name: ${JSON.stringify(name)}`);
}

// "name", "name@1.2.3", "@scope/name@^1" -> { name, requested }
function parseSpec(spec) {
  const at = spec.indexOf("@", 1);
  return at === -1
    ? { name: spec, requested: null }
    : { name: spec.slice(0, at), requested: spec.slice(at + 1) || null };
}

// The libraries named in a --bulk file: ["axios@1.8.0", ...], { "axios": "1.8.0" | null | ["1.0.0", "1.1.0"] },
// [{ name, version }], or any of these under a "packages" key. Duplicates are dropped.
export function readPackageList(file) {
  let data;
  try {
    data = JSON.parse(readText(file));
  } catch (error) {
    fail(`Cannot read ${file}: ${error.message}`);
  }
  if (data && !Array.isArray(data) && typeof data === "object" && "packages" in data) data = data.packages;

  const raw = [];
  if (Array.isArray(data)) {
    for (const item of data) {
      if (typeof item === "string") {
        raw.push(parseSpec(item));
      } else if (item && typeof item === "object") {
        const name = item.name ?? item.package;
        for (const version of [].concat(item.version ?? item.versions ?? null)) raw.push({ name, requested: version ?? null });
      } else {
        fail(`Unsupported entry in ${file}: ${JSON.stringify(item)}`);
      }
    }
  } else if (data && typeof data === "object") {
    for (const [name, value] of Object.entries(data)) {
      for (const version of [].concat(value ?? null)) raw.push({ name, requested: version ?? null });
    }
  } else {
    fail(`${file} must contain an object or an array of packages.`);
  }

  const seen = new Set();
  const entries = [];
  for (const entry of raw) {
    checkName(entry.name);
    const key = `${entry.name}@${entry.requested ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  if (entries.length === 0) fail(`${file} lists no packages.`);
  return entries;
}
