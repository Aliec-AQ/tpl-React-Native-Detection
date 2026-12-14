// Registry of interchangeable modules (fingerprinters, matchers). A definition is
//   { id, version, defaults, create(params) -> implementation, ...extra }
// `defaults` lists every accepted parameter; the type of a default decides how a command-line value is
// converted ("5" -> 5). Bump `version` whenever the output for the same input and params changes, because
// stored fingerprints and indexes are keyed on it.

import { fail } from "../utils/utils.mjs";

function convert(kind, id, key, value, example) {
  if (typeof example === "number") {
    const number = Number(value);
    if (value === "" || !Number.isFinite(number)) fail(`${kind} "${id}": parameter ${key} must be a number, got "${value}".`);
    return number;
  }
  if (typeof example === "boolean") {
    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;
    return fail(`${kind} "${id}": parameter ${key} must be true or false, got "${value}".`);
  }
  return String(value);
}

export function createRegistry(kind) {
  const definitions = new Map();

  return {
    register(definition) {
      for (const field of ["id", "version", "defaults", "create"]) {
        if (definition[field] === undefined) throw new Error(`${kind} definition is missing "${field}".`);
      }
      definitions.set(definition.id, definition);
    },

    definition: (id) => definitions.get(id),

    // An instance of module `id` with `overrides` applied on top of its defaults.
    create(id, overrides = {}) {
      const definition = definitions.get(id);
      if (!definition) fail(`Unknown ${kind} "${id}". Available: ${[...definitions.keys()].join(", ")}.`);

      const params = { ...definition.defaults };
      for (const [key, value] of Object.entries(overrides)) {
        if (!(key in definition.defaults)) {
          fail(`${kind} "${id}" has no parameter "${key}". Parameters: ${Object.keys(definition.defaults).join(", ") || "(none)"}.`);
        }
        params[key] = convert(kind, id, key, value, definition.defaults[key]);
      }

      const { granularity } = definition;
      return Object.freeze({
        id: definition.id,
        version: definition.version,
        ...(granularity && { granularity }),
        ...(definition.prepareParams && { prepareParams: definition.prepareParams }),
        params: Object.freeze(params),
        ...definition.create(params)
      });
    }
  };
}
