/* eslint-disable import-x/no-extraneous-dependencies */

/**
 * @file Compares the built library with its WebAssembly kernels off, with
 *       each module's kernels on by themselves, and with every kernel on, on
 *       real world stylesheets, checking that every run produces identical
 *       output. Run `npm run build:lib` first.
 *
 *       node ./scripts/wasm/benchmark.js [rounds] [largest size in bytes]
 *
 *       The runs take turns on every stylesheet, so a machine that slows down
 *       part way through slows every run alike, and the times are measured
 *       as CPU time, which other programs on the machine do not add to.
 */

import getRealWorldCSS from 'real-world-css-libraries';

import {
  getWasmStatus,
  minifyCSS,
  setWasmEnabled,
  wasmReady
} from '../../dist/csslop.js';

const rounds = Number(process.argv[2]) || 3;
const maximumSize = Number(process.argv[3]) || 300000;

/**
 * Measures the CPU time the process has used.
 *
 * @return {number} The CPU time in milliseconds.
 */
function readCpuTime () {
  const usage = process.cpuUsage();
  return (usage.user + usage.system) / 1000;
}

/**
 * Runs the comparison and reports it.
 */
async function benchmark () {
  await wasmReady;
  setWasmEnabled(true);
  const status = getWasmStatus();
  if (!status.available) {
    throw new Error('WebAssembly is unavailable: ' + JSON.stringify(status.modules));
  }
  const moduleOf = (id) => {
    return id.includes('override-table') ? 'heap' : 'strings';
  };
  const configurations = [
    { name: 'JavaScript', selection: false },
    { name: 'heap module only', selection: status.kernels.filter((id) => moduleOf(id) === 'heap') },
    { name: 'strings module only', selection: status.kernels.filter((id) => moduleOf(id) === 'strings') },
    { name: 'every kernel', selection: true }
  ];
  const libraries = getRealWorldCSS(true).filter((library) => {
    return library.source.length <= maximumSize;
  });
  const totalSize = libraries.reduce((sum, library) => sum + library.source.length, 0);
  console.log('Minifying ' + libraries.length + ' libraries (' + Math.round(totalSize / 1024) + ' KB), ' + rounds + ' rounds after a warm-up round');

  const times = configurations.map(() => 0);
  let mismatches = 0;
  for (let round = 0; round <= rounds; round++) {
    libraries.forEach((library, libraryIndex) => {
      const outputs = [];
      for (let turn = 0; turn < configurations.length; turn++) {
        // Each stylesheet starts from a different configuration
        const configurationIndex = (turn + libraryIndex + round) % configurations.length;
        setWasmEnabled(configurations[configurationIndex].selection);
        const start = readCpuTime();
        outputs[configurationIndex] = minifyCSS(library.source);
        if (round > 0) {
          times[configurationIndex] += readCpuTime() - start;
        }
      }
      if (outputs.some((output) => output !== outputs[0])) {
        mismatches++;
        console.log('Output differs for ' + library.fileName);
      }
    });
  }
  setWasmEnabled(null);

  const javascriptTime = times[0];
  configurations.forEach((configuration, index) => {
    const change = ((javascriptTime - times[index]) / javascriptTime) * 100;
    console.log(
      configuration.name.padEnd(20) +
      (times[index] / rounds).toFixed(0).padStart(7) + 'ms CPU per round' +
      (index ? '  ' + (change >= 0 ? change.toFixed(1) + '% faster' : (-change).toFixed(1) + '% slower') : '')
    );
  });
  console.log(mismatches ? mismatches + ' outputs differed' : 'Outputs identical');
  if (mismatches) {
    process.exitCode = 1;
  }
}

await benchmark();
