/* eslint-disable import-x/no-extraneous-dependencies */

/**
 * @file Compares the built library with its WebAssembly kernels on and off,
 *       on real world stylesheets, checking that both produce identical
 *       output. Run `npm run build:lib` first.
 *
 *       node ./scripts/wasm/benchmark.js [rounds] [name filter]
 */

import getRealWorldCSS from 'real-world-css-libraries';

import {
  getWasmStatus,
  minifyCSS,
  setWasmEnabled,
  wasmReady
} from '../../dist/csslop.js';

const rounds = Number(process.argv[2]) || 3;
const filter = (process.argv[3] || '').toLowerCase();
const maximumSize = 300000;

/**
 * Minifies every library once, timing the whole run.
 *
 * @param  {Array}   libraries  The libraries to minify.
 * @param  {boolean} useWasm    Whether the WebAssembly kernels are on.
 * @return {object}             The total time in milliseconds, and each output.
 */
function runOnce (libraries, useWasm) {
  setWasmEnabled(useWasm);
  const outputs = [];
  const start = performance.now();
  for (const library of libraries) {
    outputs.push(minifyCSS(library.source));
  }
  return { time: performance.now() - start, outputs };
}

/**
 * Runs the comparison and reports it.
 */
async function benchmark () {
  await wasmReady;
  if (!getWasmStatus().available) {
    throw new Error('WebAssembly is unavailable: ' + getWasmStatus().reason);
  }
  const libraries = getRealWorldCSS(true).filter((library) => {
    return library.source.length <= maximumSize && library.fileName.toLowerCase().includes(filter);
  });
  const totalSize = libraries.reduce((sum, library) => sum + library.source.length, 0);
  console.log('Minifying ' + libraries.length + ' libraries (' + Math.round(totalSize / 1024) + ' KB), ' + rounds + ' rounds each way');

  const times = { js: [], wasm: [] };
  let mismatches = 0;
  for (let round = 0; round < rounds; round++) {
    // Alternate which goes first, so neither always runs on a warmer JIT
    const order = round % 2 ? [false, true] : [true, false];
    const results = {};
    for (const useWasm of order) {
      results[useWasm] = runOnce(libraries, useWasm);
      times[useWasm ? 'wasm' : 'js'].push(results[useWasm].time);
    }
    results.true.outputs.forEach((output, index) => {
      if (output !== results.false.outputs[index]) {
        mismatches++;
        console.log('Output differs for ' + libraries[index].fileName);
      }
    });
  }
  setWasmEnabled(true);

  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const js = median(times.js);
  const wasm = median(times.wasm);
  console.log('JavaScript kernels:  ' + js.toFixed(0) + 'ms (median)');
  console.log('WebAssembly kernels: ' + wasm.toFixed(0) + 'ms (median)');
  console.log('Change: ' + (((js - wasm) / js) * 100).toFixed(1) + '% faster with WebAssembly');
  console.log(mismatches ? mismatches + ' outputs differed' : 'Outputs identical');
  if (mismatches) {
    process.exitCode = 1;
  }
}

await benchmark();
