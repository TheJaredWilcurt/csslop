/**
 * @file The functions in `/src` to compile to WebAssembly, grouped into the
 *       modules they are compiled into. The functions they call are compiled
 *       along with them. Any of them that cannot be compiled exactly is
 *       reported by the build and keeps running as JavaScript.
 *
 *       Each module says whether the built library runs its kernels as
 *       WebAssembly unless `setWasmEnabled(false)` is called
 *       (`enabledByDefault: true`), or as JavaScript unless
 *       `setWasmEnabled(true)` is called. Run `npm run bench:wasm` to measure
 *       which is faster, on any engine.
 */

/**
 * The pure character scanning functions, which take strings and numbers and
 * return a number or boolean. The runtime copies each string into the
 * module's memory before calling one.
 *
 * They are off, because they measure slower than V8 runs the same
 * JavaScript. Replaying the 1.4 million calls made to them while minifying
 * 60 real world stylesheets, every kernel ran at 0.1x to 1.0x the speed of
 * its JavaScript, because almost every call scans only a few characters, so
 * the cost of crossing into WebAssembly outweighs the scan itself. All of
 * those calls together take about 60ms of JavaScript, out of the seconds
 * spent minifying, so even free kernels would save under 1%.
 *
 * @type {object}
 */
const stringKernels = {
  name: 'strings',
  target: 'strings',
  enabledByDefault: false,
  requests: [
    {
      module: 'src/parser/tokenizer.js',
      functions: [
        'holdsQuotedUrl',
        'readPastEscape',
        'readPastName',
        'readPastNumber',
        'readPastUrlBody',
        'startsIdent',
        'startsNumber'
      ]
    },
    {
      module: 'src/parser/source-search.js',
      functions: [
        'findMatchingBracket',
        'findMatchingParenthesis',
        'findTopLevelDelimiter',
        'skipBracketedGroup',
        'skipParenthesizedGroup',
        'skipQuotedString'
      ]
    },
    {
      module: 'src/rules/optimize/specificity.js',
      functions: [
        'skipSelectorName'
      ]
    }
  ]
};

/**
 * The functions that query the numeric tables of the heap arena, whose memory
 * is the module's own memory, so JavaScript builds the tables and WebAssembly
 * reads them without anything being copied.
 *
 * Nothing is copied to call them, so they run as fast as their JavaScript,
 * measuring within a percent or two either way over 200 real world
 * stylesheets. They are off, since they are no faster: the query they make
 * takes well under 10ms of all the time spent minifying, while most of that
 * time goes to walking the rules as objects and strings, which stays in
 * JavaScript. The arena is placed in the module's memory either way.
 *
 * @type {object}
 */
const heapKernels = {
  name: 'heap',
  target: 'heap',
  heap: {
    module: 'src/rules/optimize/heap.js',
    name: 'heap',
    useMemory: 'useHeapMemory'
  },
  enabledByDefault: false,
  requests: [
    {
      module: 'src/rules/optimize/override-table.js',
      functions: [
        'profileBlocksRelocation'
      ]
    }
  ]
};

const kernelModules = [
  stringKernels,
  heapKernels
];

export { kernelModules };
