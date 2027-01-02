/**
 * @file Checks that every kernel compiled to WebAssembly returns exactly what
 *       its JavaScript version in `/src` returns, over randomized strings and
 *       indexes, including indexes before and past the ends of the string.
 */

import { readFileSync } from 'node:fs';
import {
  dirname,
  join,
  resolve
} from 'node:path';
import { pathToFileURL } from 'node:url';

import { createCompiler } from '../scripts/wasm/compiler.js';
import { kernels as requests } from '../scripts/wasm/kernels.js';
import { createWasmRuntime } from '../scripts/wasm/runtime.js';
import { writeWrapperFactory } from '../scripts/wasm/vite-plugin.js';

const root = join(import.meta.dirname, '..');
const iterations = Number(process.argv[2]) || 20000;
// Spreading the string splits it by code point, so the emoji is one entry
const alphabet = [...'aZ09-_\\"\'()[].+eE%# \n\t\f\r/*url;{},\u0000é\u{1F600}'];

/**
 * Imports a module's own functions, including the ones it does not export,
 * by importing a copy of its source that exports them too.
 *
 * @param  {string} modulePath  The module's path, relative to the root.
 * @param  {Array}  names       The functions to import.
 * @return {object}             The functions by name.
 */
async function importPrivateFunctions (modulePath, names) {
  const path = resolve(root, modulePath);
  const source = readFileSync(path, 'utf8').replace(/from '(\.[^']+)'/g, (match, specifier) => {
    return 'from \'' + pathToFileURL(resolve(dirname(path), specifier)).href + '\'';
  });
  const exported = source + '\nexport { ' + names.map((name) => name + ' as __' + name).join(', ') + ' };\n';
  const module = await import('data:text/javascript,' + encodeURIComponent(exported));
  return Object.fromEntries(names.map((name) => [name, module['__' + name]]));
}

/**
 * Compiles the kernels and compares each with its JavaScript version.
 */
async function testParity () {
  const compiled = createCompiler(root).compile(requests);
  const javascript = new Map();
  for (const request of requests) {
    const functions = await importPrivateFunctions(request.module, request.functions);
    for (const name of request.functions) {
      javascript.set(request.module + '#' + name, functions[name]);
    }
  }
  const wrappers = Object.fromEntries(compiled.kernels.map((kernel) => {
    return [kernel.id, new Function('return ' + writeWrapperFactory(kernel))()];
  }));
  const runtime = createWasmRuntime(Buffer.from(compiled.binary).toString('base64'), wrappers, true);
  const wasm = new Map();
  for (const kernel of compiled.kernels) {
    runtime.register(kernel.id, javascript.get(kernel.id), (implementation) => {
      wasm.set(kernel.id, implementation);
    });
  }
  if (!runtime.status().active) {
    throw new Error('The WebAssembly kernels are not running: ' + runtime.status().reason);
  }

  let seed = 1;
  function random (limit) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % limit;
  }
  let checks = 0;
  let mismatches = 0;
  for (let iteration = 0; iteration < iterations; iteration++) {
    const length = random(16);
    let text = '';
    for (let index = 0; index < length; index++) {
      text += alphabet[random(alphabet.length)];
    }
    const indexes = [0, length, length + 1, -1, random(length + 2), random(length + 2), 0.5];
    for (const kernel of compiled.kernels) {
      for (const index of indexes) {
        const expected = javascript.get(kernel.id)(text, index);
        const actual = wasm.get(kernel.id)(text, index);
        checks++;
        if (!Object.is(expected, actual)) {
          mismatches++;
          if (mismatches <= 20) {
            console.log({ kernel: kernel.id, text, index, expected, actual });
          }
        }
      }
    }
    runtime.release();
  }
  console.log(compiled.kernels.length + ' WebAssembly kernels, ' + checks + ' checks, ' + mismatches + ' mismatches');
  if (mismatches) {
    process.exitCode = 1;
  }
}

await testParity();
