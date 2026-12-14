// Identifiers that are NOT renamed during normalization. Local variables become $0, $1, ... because their
// names change between builds; these refer to the JavaScript runtime, say something about what the code
// does, and are kept as `g:<name>`.

const BUILT_IN_OBJECTS = [
  "Object", "Array", "String", "Number", "Boolean", "Symbol", "BigInt", "Function",
  "Promise", "Map", "Set", "WeakMap", "WeakSet", "WeakRef", "Proxy", "Reflect",
  "JSON", "Math", "Date", "RegExp", "Intl"
];

const ERRORS = [
  "Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError", "AggregateError"
];

const BINARY_DATA = [
  "ArrayBuffer", "DataView",
  "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array",
  "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array"
];

const VALUES_AND_FUNCTIONS = [
  "undefined", "NaN", "Infinity", "globalThis", "global", "window", "self", "console",
  "parseInt", "parseFloat", "isNaN", "isFinite",
  "encodeURIComponent", "decodeURIComponent", "encodeURI", "decodeURI", "escape", "unescape"
];

const TIMERS = [
  "setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "queueMicrotask", "requestAnimationFrame"
];

const WEB_APIS = [
  "fetch", "XMLHttpRequest", "FormData", "Blob", "URL", "URLSearchParams",
  "AbortController", "AbortSignal", "Headers", "Request", "Response",
  "TextEncoder", "TextDecoder", "navigator", "atob", "btoa",
  "Event", "EventTarget", "WebSocket", "FileReader"
];

// Node-style module globals, Hermes internals and the Metro module system (__d = define, __r = require).
const RUNTIME = [
  "process", "Buffer", "require", "module", "exports", "arguments",
  "HermesBuiltin", "HermesInternal", "__DEV__", "__d", "__r"
];

export const GLOBALS = new Set([
  ...BUILT_IN_OBJECTS, ...ERRORS, ...BINARY_DATA, ...VALUES_AND_FUNCTIONS, ...TIMERS, ...WEB_APIS, ...RUNTIME
]);
