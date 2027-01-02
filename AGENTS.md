# AGENTS.md

## Verification

* `npm test` - Full test suite against the source (`/src`)
* `npm run lint` - ESLint (runs with `--fix`)
* `npm run build:lib` - Builds `/dist` (ESM, CJS, and the WebAssembly kernels compiled from `/src`)
* `npm run test:dist` - Kernel parity fuzz test, then the full test suite against both `/dist` bundles with the WebAssembly kernels on
* `npm run bench:wasm` - WebAssembly vs JavaScript kernels on real-world CSS (needs `npm run build:lib` first)

## WebAssembly build

* `/src` must stay plain JavaScript. The build compiles the functions listed in `scripts/wasm/kernels.js` straight from `/src`.
* If a change to `/src` makes a listed kernel impossible to compile, the build prints why and keeps it as JavaScript. It does not fail.
* After changing a kernel in `/src`, run `npm run test:dist`.
* WebAssembly modules are configured in `scripts/wasm/kernels.js`: `strings` (character scanning, strings copied in) and `heap` (queries over the heap arena in `src/rules/optimize/heap.js`, shared with JavaScript without copying).
* Code compiled into the `heap` module reads the arena only as `heap.int32[index]` / `heap.float64[index]`, with whole-number indexes inside the arena. Allocating (`allocateWords`) can replace the views, so never keep `heap.int32` or `heap.float64` in a variable across an allocation.
* The arena and the override tables are reset per stylesheet (`clearOptimizationCaches`). Only one override index may be in use at a time; using an older one after a newer one begins throws.

## Performance checks

* Output must stay byte-identical. Compare the minified output of the real-world libraries (`real-world-css-libraries`) before and after a change.
* Wall-clock times on this machine vary by ±10%. Compare CPU time (`process.cpuUsage`), interleaving the old and new versions on each stylesheet, and check per-module self time from `node --cpu-prof` profiles.
