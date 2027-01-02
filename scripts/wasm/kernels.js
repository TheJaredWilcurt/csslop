/**
 * @file The functions in `/src` to compile to WebAssembly. Each is a pure
 *       character scanning function that takes strings and numbers and
 *       returns a number or boolean. The functions they call are compiled
 *       along with them. Any of them that cannot be compiled exactly is
 *       reported by the build and keeps running as JavaScript.
 */

/**
 * Whether the built library runs these kernels as WebAssembly unless
 * `setWasmEnabled(false)` is called, rather than as JavaScript unless
 * `setWasmEnabled(true)` is called.
 *
 * They are off, because they measure slower than V8 runs the same
 * JavaScript. Replaying the 1.4 million calls made to them while minifying
 * 60 real world stylesheets, every kernel ran at 0.1x to 1.0x the speed of
 * its JavaScript, because almost every call scans only a few characters, so
 * the cost of crossing into WebAssembly outweighs the scan itself. All of
 * those calls together take about 60ms of JavaScript, out of the seconds
 * spent minifying, so even free kernels would save under 1%. Run
 * `npm run bench:wasm` to measure again, on any engine.
 *
 * @type {boolean}
 */
const enabledByDefault = false;

const kernels = [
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
];

export {
  enabledByDefault,
  kernels
};
