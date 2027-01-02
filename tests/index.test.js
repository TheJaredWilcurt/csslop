/**
 * @file Testing the CSS Minifier.
 */
import {
  readdirSync,
  readFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'path';

/**
 * Loads the library under test: the source by default, or the built library
 * in `/dist` with `--dist` (ES module) or `--dist-cjs` (CommonJS), which fails
 * unless its WebAssembly kernels are the ones running.
 *
 * @return {function(string): string} The minifyCSS function.
 */
async function loadLibrary () {
  let library;
  if (process.argv.includes('--dist-cjs')) {
    library = createRequire(import.meta.url)('../dist/csslop.cjs');
  } else if (process.argv.includes('--dist')) {
    library = await import('../dist/csslop.js');
  } else {
    return (await import('../index.js')).minifyCSS;
  }
  library.setWasmEnabled(true);
  await library.wasmReady;
  const status = library.getWasmStatus();
  if (!status.active) {
    throw new Error('The WebAssembly kernels are not running: ' + status.reason);
  }
  console.log('Testing /dist with ' + status.kernels.length + ' WebAssembly kernels');
  return library.minifyCSS;
}

const minifyCSS = await loadLibrary();

let pass = 0;
let fail = 0;
const folders = {};

/**
 * Loads all tests into memory.
 *
 * @return {Array} All tests
 */
function loadAllTests () {
  function normalizeEOL (value) {
    return value.replaceAll('\r\n', '\n');
  }
  const allTests = [];
  const __dirname = import.meta.dirname;
  const copiedTests = join(__dirname, '..', 'copiedTests');
  const testFolders = readdirSync(copiedTests);
  for (const folder of testFolders) {
    folders[folder] = { fail: 0, total: 0 };
    const testFolder = join(copiedTests, folder);
    const testNumbers = readdirSync(testFolder);
    for (const testNumber of testNumbers) {
      const testFileNames = readdirSync(join(testFolder, testNumber));
      const accepted = testFileNames
        .filter((testFileName) => {
          return testFileName.startsWith('expected');
        })
        .map((testFileName) => {
          const expected = join(testFolder, testNumber, testFileName);
          return normalizeEOL(String(readFileSync(expected)).trim());
        });
      const source = join(testFolder, testNumber, 'source.css');
      const README = join(testFolder, testNumber, 'README.md');
      const test = {
        folder,
        testNumber,
        source: normalizeEOL(String(readFileSync(source)).trim()),
        accepted,
        description: normalizeEOL(String(readFileSync(README)).trim())
      };
      allTests.push(test);
    }
  }
  return allTests;
}

/**
 * Runs all tests, benchmarks time, and updates record of pass/fail.
 *
 * @param  {Array}  allTests  Array of test objects
 * @return {string}           The benchmark time in seconds as string
 */
function runAllTests (allTests) {
  const now = new Date();
  for (const test of allTests) {
    const {
      testNumber,
      description,
      accepted,
      folder,
      source
    } = test;
    if (folder !== 'idempotency') {
      const actual = minifyCSS(source);
      const rerun = minifyCSS(actual);
      folders[folder].total++;
      if (accepted.includes(actual)) {
        pass++;
      } else {
        folders[folder].fail++;
        fail++;
        console.log({
          id: '/copiedTests/' + folder + '/' + testNumber,
          description,
          source,
          accepted,
          actual
        });
      }
      if (actual !== rerun) {
        folders.idempotency.fail++;
        console.log({
          id: '/copiedTests/' + folder + '/' + testNumber,
          description: 'This test has failed idempotency. ' +
            'It\'s minified output should not change if minified again.',
          source,
          accepted,
          actual,
          rerun
        });
      }
    }
  }
  folders.idempotency.total = 1;
  const time = (((new Date()) - now) / 1000) + 's';
  return time;
}

const allTests = loadAllTests();
const time = runAllTests(allTests);

for (const folder in folders) {
  if (!folders[folder].fail) {
    delete folders[folder];
  }
}

const total = pass + fail;
const percent = Math.floor((pass / total) * 100) + '%';

console.log(pass + '/' + total + ' tests passed (' + percent + ') in ' + time);

if (Object.keys(folders).length) {
  console.log(folders);
}
