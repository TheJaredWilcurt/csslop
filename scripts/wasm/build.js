/* eslint-disable import-x/no-extraneous-dependencies */

/**
 * @file Builds the distributable library into `/dist`: the pure character
 *       scanning functions of `/src` compiled to WebAssembly, embedded in an
 *       ES module and a CommonJS bundle that run in Node and in browsers,
 *       falling back to JavaScript wherever WebAssembly is unavailable.
 */

import {
  mkdirSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';

import { build } from 'vite';

import { createCompiler } from './compiler.js';
import {
  enabledByDefault,
  kernels
} from './kernels.js';
import { csslopWasmPlugin } from './vite-plugin.js';

const root = join(import.meta.dirname, '..', '..');
const outDir = join(root, 'dist');

/**
 * Compiles the kernels, then bundles the library around them.
 */
async function buildLibrary () {
  const compiled = createCompiler(root).compile(kernels);
  console.log('Compiled ' + compiled.kernels.length + ' kernels to WebAssembly (' + compiled.binary.length + ' bytes):');
  for (const kernel of compiled.kernels) {
    console.log('  ' + kernel.id);
  }
  for (const { kernel, reason } of compiled.skipped) {
    console.log('  Kept as JavaScript: ' + kernel + '\n    ' + reason);
  }

  await build({
    configFile: false,
    root,
    publicDir: false,
    logLevel: 'warn',
    plugins: [csslopWasmPlugin({ compiled, root, enabledByDefault })],
    build: {
      outDir,
      emptyOutDir: true,
      minify: false,
      sourcemap: true,
      lib: {
        entry: join(import.meta.dirname, 'entry.js'),
        formats: ['es', 'cjs'],
        fileName: (format) => format === 'es' ? 'csslop.js' : 'csslop.cjs'
      }
    }
  });

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'csslop.wasm'), compiled.binary);
  writeFileSync(join(outDir, 'wasm-kernels.json'), JSON.stringify({
    enabledByDefault,
    kernels: compiled.kernels,
    skipped: compiled.skipped
  }, null, 2) + '\n');
  console.log(
    'Library built to /dist, with the WebAssembly kernels ' +
    (enabledByDefault ? 'on' : 'off, until setWasmEnabled(true) is called') +
    ' (see enabledByDefault in scripts/wasm/kernels.js)'
  );
}

await buildLibrary();
