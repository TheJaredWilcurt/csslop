/**
 * @file Checks that every kernel compiled to WebAssembly returns exactly what
 *       its JavaScript version in `/src` returns. The string kernels are run
 *       over randomized strings and indexes, including indexes before and
 *       past the ends of the string. The heap kernels are run over randomized
 *       override tables, built in the heap arena placed in WebAssembly
 *       memory, which both versions read.
 */

import { readFileSync } from 'node:fs';
import {
  dirname,
  join,
  resolve
} from 'node:path';
import { pathToFileURL } from 'node:url';

import { createCompiler } from '../scripts/wasm/compiler.js';
import { kernelModules } from '../scripts/wasm/kernels.js';
import { createWasmRuntime } from '../scripts/wasm/runtime.js';
import { writeWrapperFactory } from '../scripts/wasm/vite-plugin.js';

const root = join(import.meta.dirname, '..');
const iterations = Number(process.argv[2]) || 20000;
// Spreading the string splits it by code point, so the emoji is one entry
const alphabet = [...'aZ09-_\\"\'()[].+eE%# \n\t\f\r/*url;{},\u0000é\u{1F600}'];

let seed = 1;

/**
 * Returns a pseudo-random whole number, the same on every run.
 *
 * @param  {number} limit  The exclusive upper bound.
 * @return {number}        A whole number from 0 up to the limit.
 */
function random (limit) {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed % limit;
}

/**
 * Imports a module's own functions, including the ones it does not export,
 * by importing a copy of its source that exports them too. The modules the
 * copy imports are the same module instances the library itself uses.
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
 * Compiles every module and loads it into a runtime with every kernel on,
 * along with the JavaScript version of each kernel.
 *
 * @return {object} The `runtime`, each module's `compiled` output, and the `javascript` and `wasm` versions of each kernel by id.
 */
async function loadKernels () {
  const javascript = new Map();
  const wasm = new Map();
  const modules = [];
  for (const description of kernelModules) {
    const compiled = createCompiler(root, description).compile(description.requests);
    for (const request of description.requests) {
      const functions = await importPrivateFunctions(request.module, request.functions);
      for (const name of request.functions) {
        javascript.set(request.module + '#' + name, functions[name]);
      }
    }
    modules.push({ description, compiled });
  }
  const runtime = createWasmRuntime(modules.map(({ description, compiled }) => {
    return {
      name: description.name,
      target: description.target,
      enabledByDefault: true,
      base64: Buffer.from(compiled.binary).toString('base64'),
      wrappers: Object.fromEntries(compiled.kernels.map((kernel) => {
        return [kernel.id, new Function('return ' + writeWrapperFactory(kernel))()];
      }))
    };
  }));
  for (const { compiled } of modules) {
    for (const kernel of compiled.kernels) {
      runtime.register(kernel.id, javascript.get(kernel.id), (implementation) => {
        wasm.set(kernel.id, implementation);
      });
    }
  }
  const heapModule = await import(pathToFileURL(resolve(root, 'src/rules/optimize/heap.js')).href);
  runtime.registerHeap(heapModule.useHeapMemory);
  if (!runtime.status().available) {
    throw new Error('The WebAssembly modules did not load: ' + JSON.stringify(runtime.status().modules));
  }
  return { compiled: modules.map((module) => module.compiled), heapModule, javascript, runtime, wasm };
}

/**
 * Compares the two versions of a kernel on one set of arguments.
 *
 * @param {object} tally   The running `checks` and `mismatches`, updated in place.
 * @param {string} id      The kernel's id.
 * @param {object} loaded  The kernels from `loadKernels`.
 * @param {Array}  args    The arguments.
 */
function compare (tally, id, loaded, args) {
  const expected = loaded.javascript.get(id)(...args);
  const actual = loaded.wasm.get(id)(...args);
  tally.checks++;
  if (!Object.is(expected, actual)) {
    tally.mismatches++;
    if (tally.mismatches <= 20) {
      console.log({ kernel: id, args, expected, actual });
    }
  }
}

/**
 * Runs every string kernel over randomized strings and indexes.
 *
 * @param {object} loaded  The kernels from `loadKernels`.
 * @param {object} tally   The running `checks` and `mismatches`, updated in place.
 */
function testStringKernels (loaded, tally) {
  const kernels = loaded.compiled.find((compiled) => compiled.target === 'strings').kernels;
  for (let iteration = 0; iteration < iterations; iteration++) {
    const length = random(16);
    let text = '';
    for (let index = 0; index < length; index++) {
      text += alphabet[random(alphabet.length)];
    }
    const indexes = [0, length, length + 1, -1, random(length + 2), random(length + 2), 0.5];
    for (const kernel of kernels) {
      for (const index of indexes) {
        compare(tally, kernel.id, loaded, [text, index]);
      }
    }
    loaded.runtime.release();
  }
}

/**
 * Builds a random record of entries in the heap arena, laid out the way
 * `override-table.js` lays one out, with ascending positions and descending
 * specificities.
 *
 * @param  {object} heapModule  The heap arena's module.
 * @param  {number} epoch       The epoch most records are written in.
 * @return {number}             The word index of the record.
 */
function buildRandomRecord (heapModule, epoch) {
  const { allocateWords, heap } = heapModule;
  const count = random(6);
  const capacity = count + random(3);
  const record = allocateWords(4);
  const block = capacity ? allocateWords(capacity * 4) / 2 : 0;
  let position = random(3);
  let specificity = 1000 + random(1000);
  for (let index = 0; index < count; index++) {
    heap.float64[block + index] = position;
    heap.float64[block + capacity + index] = specificity;
    position += 1 + random(3);
    specificity -= 1 + random(200);
  }
  heap.int32[record] = block;
  heap.int32[record + 1] = count;
  heap.int32[record + 2] = capacity;
  heap.int32[record + 3] = random(4) ? epoch : epoch - 1;
  return record;
}

/**
 * Runs the heap kernels over randomized override tables.
 *
 * @param {object} loaded  The kernels from `loadKernels`.
 * @param {object} tally   The running `checks` and `mismatches`, updated in place.
 */
function testHeapKernels (loaded, tally) {
  const { heapModule } = loaded;
  const id = 'src/rules/optimize/override-table.js#profileBlocksRelocation';
  for (let iteration = 0; iteration < iterations / 10; iteration++) {
    heapModule.resetHeap();
    const epoch = 5 + random(5);
    const tableLeafCount = 1 + random(12);
    // Records are 4 words each, side by side, so the table is built in place
    const table = heapModule.allocateWords(tableLeafCount * 4);
    const records = [];
    for (let leafId = 0; leafId < tableLeafCount; leafId++) {
      records.push(buildRandomRecord(heapModule, epoch));
    }
    for (let leafId = 0; leafId < tableLeafCount; leafId++) {
      heapModule.heap.int32.copyWithin(table + leafId * 4, records[leafId], records[leafId] + 4);
    }
    const anyRecord = buildRandomRecord(heapModule, epoch);
    const leafCount = random(5);
    const leafIds = heapModule.allocateWords(Math.max(leafCount, 1));
    for (let index = 0; index < leafCount; index++) {
      heapModule.heap.int32[leafIds + index] = random(tableLeafCount + 2);
    }
    for (let query = 0; query < 10; query++) {
      compare(tally, id, loaded, [
        leafIds,
        leafCount,
        table,
        tableLeafCount,
        anyRecord,
        epoch,
        random(20) - 1,
        random(1200),
        Boolean(random(2)),
        Boolean(random(2))
      ]);
    }
  }
}

const loaded = await loadKernels();
const tally = { checks: 0, mismatches: 0 };
testStringKernels(loaded, tally);
testHeapKernels(loaded, tally);
console.log(loaded.wasm.size + ' WebAssembly kernels, ' + tally.checks + ' checks, ' + tally.mismatches + ' mismatches');
if (tally.mismatches) {
  process.exitCode = 1;
}
