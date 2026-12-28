/** @file Reuse packed rule facts across overlapping searches for a smaller merge. */
import { getWasmExports } from '../../parser/wasm-search.js';

/**
 * Pack a long failed run once, including its stopping rule when available.
 * Each row contains a count, selector length and property/pair/size triples.
 * The caller invalidates the window as soon as the rule list changes.
 *
 * @param  {Array}       facts  The rule facts already gathered by JavaScript.
 * @param  {number}      start  The first rule still to try.
 * @param  {number}      end    The exclusive end of the failed run.
 * @return {object|null}        A packed range, or null for the ordinary search.
 */
function packRun (facts, start, end) {
  const wasm = getWasmExports();
  if (!wasm) {
    return null;
  }
  const ptr = wasm.row_buffer();
  const words = new Uint32Array(wasm.memory.buffer, ptr, wasm.row_capacity());
  const selectors = new Set();
  const limit = Math.min(end + 1, facts.length, start + Math.floor(words.length / 5));
  const offsets = new Uint32Array(limit - start);
  let index = start;
  let size = 0;
  for (; index < limit; index++) {
    const rule = facts[index];
    if (!rule || rule.preventsMerge || rule.selectorVendors || rule.selectorIds.length !== 1 ||
      selectors.has(rule.selectorIds[0]) || !rule.declarations.length || rule.declarations.length > 8 ||
      size + 2 + 3 * rule.declarations.length > words.length) {
      break;
    }
    selectors.add(rule.selectorIds[0]);
    offsets[index - start] = size;
    words[size++] = rule.declarations.length;
    words[size++] = rule.selectorSize;
    for (const declaration of rule.declarations) {
      words[size++] = declaration.propertyId;
      words[size++] = declaration.pairId;
      words[size++] = declaration.size;
    }
  }
  if (index - start < 8) {
    return null;
  }
  return { end: index, offsets, ptr, size, start, wasm };
}

/**
 * A zero saving even before checking cascade conflicts rules out every
 * candidate. An incomplete window or a profitable candidate needs the full
 * JavaScript search, including its shorthand and overlap checks.
 *
 * @param  {object} packed  The packed rules.
 * @param  {number} start   First rule to measure.
 * @param  {number} total   Number of rules in the original list.
 * @return {number}         Exclusive end of a proven failure, or zero.
 */
function failedRunEnd (packed, start, total) {
  const offset = packed.offsets[start - packed.start];
  const score = packed.wasm.measure_run(packed.ptr + offset * 4, packed.size - offset);
  if (!score || score >>> 16) {
    return 0;
  }
  const end = start + score;
  return end < packed.end || end === total ? end : 0;
}

export { failedRunEnd, packRun };
