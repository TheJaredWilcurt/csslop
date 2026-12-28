/**
 * @file Benchmark complete minification passes on user-supplied CSS files.
 * Usage: node scripts/benchmark/minify.js file.css [file.css ...]
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import { minifyCSS } from '../../index.js';

const paths = process.argv.slice(2);
if (!paths.length) {
  console.error('Usage: node scripts/benchmark/minify.js file.css [file.css ...]');
  process.exitCode = 1;
} else {
  for (const path of paths) {
    const source = readFileSync(path, 'utf8');
    // Warm up the JIT before measuring complete, independent passes.
    const expected = minifyCSS(source);
    const durations = [];
    for (let iteration = 0; iteration < 5; iteration++) {
      const start = performance.now();
      const actual = minifyCSS(source);
      durations.push(performance.now() - start);
      if (actual !== expected) {
        throw new Error(`Non-deterministic output for ${path}`);
      }
    }
    durations.sort((a, b) => a - b);
    console.log(JSON.stringify({
      path,
      inputBytes: Buffer.byteLength(source),
      outputBytes: Buffer.byteLength(expected),
      outputSha256: createHash('sha256').update(expected).digest('hex'),
      medianMilliseconds: Number(durations[2].toFixed(2)),
      samplesMilliseconds: durations.map((duration) => Number(duration.toFixed(2)))
    }));
  }
}
