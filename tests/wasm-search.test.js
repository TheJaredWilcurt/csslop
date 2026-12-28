/** @file Compare Wasm and JavaScript delimiter searches and rule merging. */
import assert from 'node:assert/strict';

import { minifyCSS } from '../index.js';
import { findTopLevelDelimiter } from '../src/parser/source-search.js';
import { findTopLevelDelimiterWasm, setWasmEnabled } from '../src/parser/wasm-search.js';

const cases = [
  'a'.repeat(9000) + ';',
  'a'.repeat(9000) + '/* ; */;',
  'a'.repeat(9000) + '";\\";";',
  'a'.repeat(9000) + '(a(";")) [x;] ;',
  'a'.repeat(9000) + '\\;x;',
  'a'.repeat(9000) + '/* unterminated ;',
  'a'.repeat(9000) + '(unterminated ;',
  'a'.repeat(9000) + '"unterminated ;',
  'a'.repeat(9000) + '\\'
];
let seed = 0x12345678;
const alphabet = 'abc ;()[]/\\\'"*';
for (let test = 0; test < 200; test++) {
  let suffix = '';
  for (let i = 0; i < 100; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    suffix += alphabet[seed % alphabet.length];
  }
  cases.push('a'.repeat(9000) + suffix);
}
for (const source of cases) {
  // The non-ASCII suffix forces the production JavaScript fallback. It is not
  // a delimiter and therefore cannot alter the result of these searches.
  const expected = findTopLevelDelimiter(source + 'é', ';', 0);
  assert.equal(findTopLevelDelimiter(source, ';', 0), expected);
  assert.equal(findTopLevelDelimiterWasm(source, ';', 0), expected);
}
assert.equal(findTopLevelDelimiterWasm('é'.repeat(9000), ';', 0), undefined);
assert.equal(findTopLevelDelimiterWasm('short', ';', 0), undefined);
console.log(`Wasm search: ${cases.length} differential cases passed`);

const run = Array.from({ length: 96 }, (_, index) => {
  return '.very-long-selector-' + index + '{display:block;width:' + index + 'px}';
}).join('');
const stylesheets = [
  run,
  run + '.a{display:block}.b{display:block}',
  run + '.x,.y{display:block;color:red}' + run,
  run + '.c{all:unset}.d{display:block;display:grid}',
  run.replaceAll('display:block', 'margin:0;margin-left:1px')
];
for (const source of stylesheets) {
  setWasmEnabled(false);
  const expected = minifyCSS(source);
  setWasmEnabled(true);
  assert.equal(minifyCSS(source), expected);
}
console.log(`Wasm merge: ${stylesheets.length} differential cases passed`);
