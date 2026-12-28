/** @file Load the optional Wasm module and search long ASCII strings. */
import wasmBase64 from './wasm-binary.js';

let encoder;
let exports;
let unavailable = false;
let enabled = true;

/**
 * Toggle both Wasm optimizations for benchmarks.
 *
 * @param {boolean} value  Whether to use Wasm.
 */
function setWasmEnabled (value) {
  enabled = value;
}

/**
 * Compile the module once when a workload can benefit from it.
 *
 * @return {object|undefined} The module exports if Wasm is available.
 */
function getExports () {
  if (!enabled) {
    return undefined;
  }
  if (!exports && !unavailable) {
    try {
      encoder = new TextEncoder();
      const binary = Uint8Array.from(atob(wasmBase64), (character) => character.charCodeAt(0));
      exports = new WebAssembly.Instance(new WebAssembly.Module(binary)).exports;
    } catch {
      unavailable = true;
    }
  }
  return exports;
}

/**
 * Search ASCII text so that byte offsets also index the JavaScript string.
 *
 * @param  {string}           source      CSS text to scan.
 * @param  {string}           delimiters  Characters that end the search.
 * @param  {number}           startIndex  Offset into the source.
 * @return {number|undefined}             Delimiter index, -1 if absent, or undefined to use JavaScript.
 */
function findTopLevelDelimiterWasm (source, delimiters, startIndex) {
  if (!enabled) {
    return undefined;
  }
  const length = source.length - startIndex;
  // Non-ASCII code units can occupy multiple bytes when encoded as UTF-8.
  const nonAscii = /[\x80-\uffff]/;
  if (length < 4096 || nonAscii.test(delimiters)) {
    return undefined;
  }
  const remaining = source.slice(startIndex);
  if (nonAscii.test(remaining)) {
    return undefined;
  }
  const wasm = getExports();
  if (!wasm) {
    return undefined;
  }
  const size = length + delimiters.length;
  const ptr = wasm.alloc(size);
  try {
    const memory = new Uint8Array(wasm.memory.buffer, ptr, size);
    encoder.encodeInto(remaining, memory.subarray(0, length));
    encoder.encodeInto(delimiters, memory.subarray(length));
    const result = wasm.find_delimiter(ptr, length, ptr + length, delimiters.length);
    return result < 0 ? -1 : startIndex + result;
  } finally {
    wasm.dealloc(ptr, size);
  }
}

export { findTopLevelDelimiterWasm, getExports as getWasmExports, setWasmEnabled };
