/** @file Compare complete minification passes with and without Wasm. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import { minifyCSS } from '../../index.js';
import { findTopLevelDelimiterWasm, setWasmEnabled } from '../../src/parser/wasm-search.js';

if (findTopLevelDelimiterWasm('a'.repeat(4096) + ';', ';', 0) !== 4096) {
  throw new Error('The WebAssembly fast path is unavailable');
}

const paths = process.argv.slice(2);
if (!paths.length) {
  paths.push('tests/minified/960.gs-v0.0.0.css', 'tests/minified/admin-lte-v4.0.0.css');
}

for (const path of paths) {
  const source = readFileSync(path, 'utf8');
  const timings = { javascript: [], wasm: [] };
  let expected;
  // One warmup per mode, then alternate their order to reduce order bias.
  for (let iteration = -1; iteration < 5; iteration++) {
    const modes = iteration % 2 ? ['wasm', 'javascript'] : ['javascript', 'wasm'];
    for (const mode of modes) {
      setWasmEnabled(mode === 'wasm');
      const start = performance.now();
      const output = minifyCSS(source);
      const elapsed = performance.now() - start;
      if (expected === undefined) {
        expected = output;
      } else if (output !== expected) {
        throw new Error(`Output differs between minification passes for ${path}`);
      }
      if (iteration >= 0) {
        timings[mode].push(elapsed);
      }
    }
  }
  timings.javascript.sort((a, b) => a - b);
  timings.wasm.sort((a, b) => a - b);
  const jsMedian = timings.javascript[2];
  const wasmMedian = timings.wasm[2];
  console.log(JSON.stringify({
    path,
    inputBytes: Buffer.byteLength(source),
    outputSha256: createHash('sha256').update(expected).digest('hex'),
    javascriptMedianMs: Number(jsMedian.toFixed(2)),
    wasmMedianMs: Number(wasmMedian.toFixed(2)),
    speedup: Number((jsMedian / wasmMedian).toFixed(2)),
    javascriptSamplesMs: timings.javascript.map((value) => Number(value.toFixed(2))),
    wasmSamplesMs: timings.wasm.map((value) => Number(value.toFixed(2)))
  }));
}
setWasmEnabled(true);
