/**
 * @file Real world test for idempotency.
 */
import { join } from 'node:path';

import getRealWorldCSS from 'real-world-css-libraries';

import { minifyCSS } from '../index.js';

const __dirname = import.meta.dirname;

/*

Run `npm run idem` to test CSS files that fail at idempotency. Isolate the output that changes from the first run to the rerun. Identify any patterns that could be turned into a generic test similar to those in the /copiedTests folder. Do not make any changes to any files in the repo. Run `beep` when done to alert me you finished.

 */

const knownBad = [
  'beercss-v4.0.21.css',
  'blue-topaz-obsidian-v6.0.0.css',
  'carbon-v1.107.0.css',
  'chota-v0.9.2.css',
  'css3-buttons-v0.0.0.css',
  'effeckt-v0.5.0.css',
  'finimalism-v12.0.0.css',
  'fomantic-v2.9.4.css',
  'hover-buttons-v0.15.0.css',
  'obsidian-colored-sidebar-v2.0.0.css',
  'patternfly-v6.5.2.css',
  'pico-v2.1.1.css',
  'semantic-v2.5.0.css',
  'shards-v3.0.0.css',
  'stackoverflow-dark-v5.1.2.css',
  'stacks-v2.8.6.css',
  'tocas-v5.7.0.css',
  'uswds-v3.13.0.css',
  'wikipedia-dark-v3.7.9.css'
];

const onlyThese = [
];

let foundBad = [];

/**
 * Runs the idempotency test.
 */
function run () {
  const includeFileName = true;
  let libraries = getRealWorldCSS(includeFileName);

  for (const library of libraries) {
    const fileName = library.fileName;
    if (
      (
        onlyThese.length &&
        onlyThese.includes(fileName)
      ) ||
      (
        !onlyThese.length &&
        !knownBad.includes(fileName)
      )
    ) {
      const file = library.source;
      const first = minifyCSS(file);
      const second = minifyCSS(first);

      const filePath = join(
        __dirname,
        '..',
        'node_modules',
        'real-world-css-libraries',
        'libs',
        fileName
      );

      if (first !== second) {
        foundBad.push(fileName);
        const log = {
          'Failed idempotency for': filePath,
          'Original File': file,
          'First Run': first,
          Rerun: second
        };
        console.log(JSON.stringify(log, null, 2));
      }
    }
  }

  foundBad = Array.from(new Set(foundBad));
  foundBad = foundBad.sort();

  if (!foundBad.length) {
    console.log('Idempotency passed');
  } else if (foundBad.length === 1) {
    console.log('1 file failed idempotency');
    console.log(foundBad);
  } else {
    console.log(foundBad.length + ' files failed idempotency');
    console.log(JSON.stringify(foundBad, null, 2).replaceAll('"', '\''));
  }
}

run();
