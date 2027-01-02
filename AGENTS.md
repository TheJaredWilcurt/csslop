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
