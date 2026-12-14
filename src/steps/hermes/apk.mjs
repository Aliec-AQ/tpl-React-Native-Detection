import fs from "node:fs";
import zlib from "node:zlib";
import { fail } from "../../utils/utils.mjs";

const HERMES_MAGIC = Buffer.from([0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f]);

// { kind: "zip" | "hermes" | "other", hbcVersion? }
export function sniffFile(file) {
  const fd = fs.openSync(file, "r");
  try {
    const head = Buffer.alloc(12);
    const n = fs.readSync(fd, head, 0, 12, 0);
    if (n >= 4 && head.readUInt32LE(0) === 0x04034b50) return { kind: "zip" };
    if (n >= 12 && head.subarray(0, 8).equals(HERMES_MAGIC)) return { kind: "hermes", hbcVersion: head.readUInt32LE(8) };
    return { kind: "other" };
  } finally {
    fs.closeSync(fd);
  }
}

function pickBundleEntry(entries) {
  return (
    entries.find((e) => e.name === "assets/index.android.bundle") ??
    entries.find((e) => /^assets\/[^/]+\.bundle$/.test(e.name)) ??
    entries.find((e) => /(^|\/)index\.android\.bundle$/.test(e.name)) ??
    entries.find((e) => /\.hbc$/.test(e.name)) ??
    null
  );
}

// Extracts the React Native bundle of an APK to `dest` and returns its entry name. Reads the zip directly, no tools needed.
export function extractBundleFromZip(zipFile, dest) {
  const fd = fs.openSync(zipFile, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 22 + 0xffff);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);

    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) fail("Not a valid zip/APK: end of central directory not found.");

    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdOffset === 0xffffffff) fail("ZIP64 archives are not supported.");

    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);

    const entries = [];
    for (let p = 0; p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50;) {
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      entries.push({
        name: cd.toString("utf8", p + 46, p + 46 + nameLen),
        flags: cd.readUInt16LE(p + 8),
        method: cd.readUInt16LE(p + 10),
        csize: cd.readUInt32LE(p + 20),
        offset: cd.readUInt32LE(p + 42)
      });
      p += 46 + nameLen + extraLen + commentLen;
    }

    const entry = pickBundleEntry(entries);
    if (!entry) fail("No React Native bundle found in the APK (expected assets/index.android.bundle).");
    if (entry.flags & 1) fail(`Bundle entry ${entry.name} is encrypted.`);

    const local = Buffer.alloc(30);
    fs.readSync(fd, local, 0, 30, entry.offset);
    if (local.readUInt32LE(0) !== 0x04034b50) fail("Corrupt zip: bad local header.");
    const dataStart = entry.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);

    const raw = Buffer.alloc(entry.csize);
    fs.readSync(fd, raw, 0, entry.csize, dataStart);

    let data;
    if (entry.method === 0) data = raw;
    else if (entry.method === 8) data = zlib.inflateRawSync(raw);
    else fail(`Unsupported zip compression method ${entry.method} for ${entry.name}.`);

    fs.writeFileSync(dest, data);
    return entry.name;
  } finally {
    fs.closeSync(fd);
  }
}
