/* eslint-disable import-x/no-extraneous-dependencies */

/**
 * @file Builds the distributable library into `/dist`: functions of `/src`
 *       compiled to WebAssembly, embedded in an ES module and a CommonJS
 *       bundle that run in Node and in browsers, falling back to JavaScript
 *       wherever WebAssembly is unavailable.
 */

import {
  mkdirSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';

import { build } from 'vite';

import { createCompiler } from './compiler.js';
import { kernelModules } from './kernels.js';
import { csslopWasmPlugin } from './vite-plugin.js';

const root = join(import.meta.dirname, '..', '..');
const outDir = join(root, 'dist');

/**
 * Compiles each module's kernels, reporting what was compiled and what was
 * kept as JavaScript.
 *
 * @return {Array<object>} Each module's `description` from `kernels.js`, and its `compiled` output.
 */
function compileModules () {
  return kernelModules.map((description) => {
    const compiler = createCompiler(root, {
      target: description.target,
      heap: description.heap
    });
    const compiled = compiler.compile(description.requests);
    console.log(
      'Compiled the ' + description.name + ' module, ' + compiled.kernels.length + ' kernels (' +
      compiled.binary.length + ' bytes), ' + (description.enabledByDefault ? 'on' : 'off') + ' by default:'
    );
    for (const kernel of compiled.kernels) {
      console.log('  ' + kernel.id);
    }
    for (const { kernel, reason } of compiled.skipped) {
      console.log('  Kept as JavaScript: ' + kernel + '\n    ' + reason);
    }
    return { description, compiled };
  });
}

/**
 * Compiles the kernels, then bundles the library around them.
 */
async function buildLibrary () {
  const modules = compileModules();

  await build({
    configFile: false,
    root,
    publicDir: false,
    logLevel: 'warn',
    plugins: [csslopWasmPlugin({ modules, root })],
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
  for (const { description, compiled } of modules) {
    writeFileSync(join(outDir, 'csslop-' + description.name + '.wasm'), compiled.binary);
  }
  writeFileSync(join(outDir, 'wasm-kernels.json'), JSON.stringify(modules.map(({ description, compiled }) => {
    return {
      name: description.name,
      target: description.target,
      enabledByDefault: description.enabledByDefault,
      kernels: compiled.kernels,
      skipped: compiled.skipped
    };
  }), null, 2) + '\n');
  console.log('Library built to /dist. Call setWasmEnabled(true) to run every kernel as WebAssembly.');
}

await buildLibrary();
