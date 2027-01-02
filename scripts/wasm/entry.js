/* eslint-disable import-x/no-unresolved,import-x/no-unused-modules */

/**
 * @file Entrypoint for the built library, where the WebAssembly kernels run
 *       in place of their JavaScript versions wherever they are available.
 */

import { releaseWasmMemory } from 'virtual:csslop-wasm';

import { minifyCSS as minifyCSSWithKernels } from '../../src/index.js';

/**
 * Parses, optimizes, and minifies a CSS string by applying rule merging, declaration deduplication, value compression, and dead-code elimination.
 *
 * @param  {string} input  The raw CSS string to minify.
 * @return {string}        The fully minified CSS string, or the original input if parsing fails.
 */
export const minifyCSS = function (input) {
  try {
    return minifyCSSWithKernels(input);
  } finally {
    releaseWasmMemory();
  }
};

export {
  getWasmStatus,
  setWasmEnabled,
  wasmReady
} from 'virtual:csslop-wasm';
