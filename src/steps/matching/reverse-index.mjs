// The reverse index: feature -> every place it occurs in the library versions added so far. Facts only
// (who contains what); scoring belongs to the matchers, so a new matcher never needs a new index.
//
//   libraries[id]  { id, name, versions: [versionId] }
//   versions[id]   { id, library, version, units, features, refs: [unit ref] }
//   postings       feature -> [packed], packed = versionId * UNIT_LIMIT + unit ordinal
//                  (the ordinal is the position of the unit's record in the version's FingerprintFile)
//
// One index holds one scheme (see contract.mjs).

import fs from "node:fs";
import path from "node:path";
import { fail, mkdir } from "../../utils/utils.mjs";
import { SCHEMA, sameScheme, schemeKey } from "../../contract/contract.mjs";

// Where the index for a fingerprint scheme lives: the configured file, or output/_index/<scheme>.json.
export const indexPath = (settings, schemeKeyValue) =>
  settings.index ?? path.join(settings.output, "_index", `${schemeKeyValue}.json`);

export const UNIT_LIMIT = 4194304; // 2^22 units per library version
const NONE = Object.freeze([]);

export const versionOf = (packed) => Math.floor(packed / UNIT_LIMIT);
export const unitOf = (packed) => packed % UNIT_LIMIT;

export class ReverseIndex {
  constructor(scheme) {
    this.scheme = scheme;
    this.libraries = [];
    this.versions = [];
    this.postings = new Map();
    this.libraryByName = new Map();
  }

  has(name, version) {
    const library = this.libraries[this.libraryByName.get(name)];
    return Boolean(library && library.versions.some((id) => this.versions[id].version === version));
  }

  // Adds a library version from its FingerprintFile. False if it was already in the index.
  addVersion(name, version, fingerprintFile) {
    if (!sameScheme(this.scheme, fingerprintFile.scheme)) {
      fail(`${name}@${version} was fingerprinted with ${schemeKey(fingerprintFile.scheme)}, the index uses ${schemeKey(this.scheme)}.`);
    }
    if (this.has(name, version)) return false;

    const { records } = fingerprintFile;
    if (records.length >= UNIT_LIMIT) fail(`${name}@${version} has too many units (${records.length}).`);

    let libraryId = this.libraryByName.get(name);
    if (libraryId === undefined) {
      libraryId = this.libraries.length;
      this.libraries.push({ id: libraryId, name, versions: [] });
      this.libraryByName.set(name, libraryId);
    }

    const versionId = this.versions.length;
    const distinct = new Set();
    records.forEach((record, ordinal) => {
      const packed = versionId * UNIT_LIMIT + ordinal;
      for (const feature of record.features) {
        distinct.add(feature);
        const list = this.postings.get(feature);
        if (list) list.push(packed);
        else this.postings.set(feature, [packed]);
      }
    });

    this.versions.push({
      id: versionId,
      library: libraryId,
      version,
      units: records.length,
      features: distinct.size,
      refs: records.map((record) => record.ref)
    });
    this.libraries[libraryId].versions.push(versionId);
    return true;
  }

  // Packed postings of a feature (see versionOf / unitOf); empty if unknown. Don't modify the array.
  lookup(feature) {
    return this.postings.get(feature) ?? NONE;
  }

  entries() {
    return this.postings.entries();
  }

  stats() {
    let postings = 0;
    for (const list of this.postings.values()) postings += list.length;
    return {
      libraries: this.libraries.length,
      versions: this.versions.length,
      features: this.postings.size,
      postings
    };
  }

  toJSON() {
    return {
      schema: SCHEMA.index,
      scheme: this.scheme,
      libraries: this.libraries.map((library) => ({
        name: library.name,
        versions: library.versions.map((id) => {
          const { version, units, features, refs } = this.versions[id];
          return { version, units, features, refs };
        })
      })),
      postings: [...this.postings].map(([feature, list]) => [feature, ...list]),
      generatedAt: new Date().toISOString()
    };
  }

  static fromJSON(data) {
    if (data.schema !== SCHEMA.index) fail(`Not an index file (schema ${data.schema}).`);
    const index = new ReverseIndex(data.scheme);
    for (const library of data.libraries) {
      const libraryId = index.libraries.length;
      index.libraries.push({ id: libraryId, name: library.name, versions: [] });
      index.libraryByName.set(library.name, libraryId);
      for (const entry of library.versions) {
        const id = index.versions.length;
        index.versions.push({ id, library: libraryId, ...entry });
        index.libraries[libraryId].versions.push(id);
      }
    }
    for (const [feature, ...list] of data.postings) index.postings.set(feature, list);
    return index;
  }

  save(file) {
    mkdir(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify(this));
  }

  static load(file) {
    if (!fs.existsSync(file)) fail(`Index not found: ${file}. Build it with \`tpl-rn index\`.`);
    return ReverseIndex.fromJSON(JSON.parse(fs.readFileSync(file, "utf8")));
  }
}
