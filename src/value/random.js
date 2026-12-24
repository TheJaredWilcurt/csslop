/**
 * @file Reads the random-key argument of the `random()` and `random-item()` functions, removing the default `auto` key and telling which random functions draw a value that depends on their position within a declaration's value.
 */

import { tokenizeCssValue } from '../parser/tokenizer.js';

/**
 * The function tokens of the random functions, whose first argument may be a
 * random key that decides which random functions share a random value.
 *
 * @type {Set<string>}
 */
const RANDOM_FUNCTION_TOKENS = new Set(['random(', 'random-item(']);

/**
 * The function token of `random()`, the one random function whose random key
 * is optional, and therefore the only one whose default key can be left out.
 *
 * @type {string}
 */
const OPTIONAL_KEY_RANDOM_FUNCTION_TOKEN = 'random(';

/**
 * The fewest arguments a `random()` with a random key takes: the key, and the
 * minimum and maximum of its range.
 *
 * @type {number}
 */
const MINIMUM_KEYED_RANDOM_ARGUMENTS = 3;

/**
 * The keywords that may make up a random cache key, besides a dashed ident or
 * a user agent ident.
 *
 * @type {Set<string>}
 */
const RANDOM_CACHE_KEY_KEYWORDS = new Set([
  'element-scoped',
  'property-scoped',
  'property-index-scoped'
]);

/**
 * The random keys that add the index of the random function, among the random
 * functions of the same declaration value, to its random cache name. The
 * default `auto` key behaves as `element-scoped property-index-scoped`.
 *
 * @type {Set<string>}
 */
const INDEX_SCOPED_RANDOM_KEYS = new Set(['auto', 'property-index-scoped']);

/**
 * The random key a random function behaves as when it states none.
 *
 * @type {Array<string>}
 */
const DEFAULT_RANDOM_KEY = ['auto'];

/**
 * One top-level argument of a random function.
 *
 * @typedef  {object} RandomFunctionArgument
 * @property {number} startIndex              The index of the argument's first token.
 * @property {number} endIndex                The index of the comma or closing parenthesis that ends the argument.
 * @property {Array}  significantTokens       The argument's tokens, without whitespace.
 */

/**
 * A random function found in a tokenized value.
 *
 * @typedef  {object}                        RandomFunction
 * @property {string}                        functionToken   The lowercase function token, such as `random(`.
 * @property {Array<RandomFunctionArgument>} parameters      The top-level arguments of the function.
 */

/**
 * Reports whether a token opens a group that a closing parenthesis ends,
 * meaning a function token or a bare opening parenthesis.
 *
 * @param  {object}  token  A token of a tokenized value.
 * @return {boolean}        True when the token opens a parenthesized group.
 */
function opensParenthesizedGroup (token) {
  return token.type === 'function' || token.text === '(';
}

/**
 * Reads the top-level arguments of the function whose function token sits at
 * the given index.
 *
 * @param  {Array}                         tokens         The tokens of the value.
 * @param  {number}                        functionIndex  The index of the function token.
 * @return {Array<RandomFunctionArgument>}                The top-level arguments of the function.
 */
function readFunctionArguments (tokens, functionIndex) {
  const parameters = [];
  let current = { startIndex: functionIndex + 1, significantTokens: [] };
  let depth = 0;
  for (let index = functionIndex + 1; index < tokens.length; index++) {
    const token = tokens[index];
    const endsArgument = depth === 0 && (token.text === ',' || token.text === ')');
    if (endsArgument) {
      parameters.push({ ...current, endIndex: index });
      if (token.text === ')') {
        break;
      }
      current = { startIndex: index + 1, significantTokens: [] };
      continue;
    }
    if (opensParenthesizedGroup(token)) {
      depth++;
    } else if (token.text === ')') {
      depth--;
    }
    if (token.type !== 'whitespace') {
      current.significantTokens.push(token);
    }
  }
  return parameters;
}

/**
 * Finds every random function of a tokenized value, at any depth.
 *
 * @param  {Array}                 tokens  The tokens of the value.
 * @return {Array<RandomFunction>}         The random functions, in the order they are written.
 */
function findRandomFunctions (tokens) {
  const randomFunctions = [];
  tokens.forEach((token, index) => {
    const functionToken = token.text.toLowerCase();
    if (token.type === 'function' && RANDOM_FUNCTION_TOKENS.has(functionToken)) {
      randomFunctions.push({
        functionToken,
        parameters: readFunctionArguments(tokens, index)
      });
    }
  });
  return randomFunctions;
}

/**
 * Reports whether a token is one of the words a random cache key is made of:
 * a dashed ident naming the key, a scoping keyword, or a user agent ident.
 *
 * @param  {object}  token  A token of a random function's first argument.
 * @return {boolean}        True when the token can be part of a random cache key.
 */
function isRandomCacheKeyToken (token) {
  if (token.type !== 'ident') {
    return false;
  }
  const keyword = token.text.toLowerCase();
  return (
    token.text.startsWith('--') ||
    keyword.startsWith('ua-') ||
    RANDOM_CACHE_KEY_KEYWORDS.has(keyword)
  );
}

/**
 * Reports whether the words of a random function's first argument make up a
 * random key: `auto`, `fixed` and a number, or a random cache key.
 *
 * @param  {RandomFunctionArgument} firstArgument  The first argument of the random function.
 * @param  {Array<string>}          words          The lowercase text of the argument's tokens.
 * @return {boolean}                               True when the argument is a random key.
 */
function isRandomKeyArgument (firstArgument, words) {
  const isAutoKey = words.length === 1 && words[0] === 'auto';
  const isFixedKey = (
    words.length === 2 &&
    words[0] === 'fixed' &&
    firstArgument.significantTokens[1].type === 'number'
  );
  const isCacheKey = words.length > 0 && firstArgument.significantTokens.every(isRandomCacheKeyToken);
  return isAutoKey || isFixedKey || isCacheKey;
}

/**
 * Reads the random key a random function states as its first argument.
 *
 * @param  {RandomFunction}     randomFunction  The random function.
 * @return {Array<string>|null}                 The lowercase words of the random key, or null when the function states none.
 */
function readRandomKey (randomFunction) {
  const [firstArgument] = randomFunction.parameters;
  const mayStateKey = (
    randomFunction.functionToken !== OPTIONAL_KEY_RANDOM_FUNCTION_TOKEN ||
    randomFunction.parameters.length >= MINIMUM_KEYED_RANDOM_ARGUMENTS
  );
  if (!mayStateKey || !firstArgument) {
    return null;
  }
  const words = firstArgument.significantTokens.map((token) => {
    return token.text.toLowerCase();
  });
  if (!isRandomKeyArgument(firstArgument, words)) {
    return null;
  }
  return words;
}

/**
 * Reports whether a random function draws a value that depends on its index
 * among the random functions of its declaration value, which is the case for
 * the default `auto` key, whether written or left out, and for a key scoped
 * with `property-index-scoped`.
 *
 * @param  {RandomFunction} randomFunction  The random function.
 * @return {boolean}                        True when the function's value depends on its index.
 */
function isIndexScopedRandomFunction (randomFunction) {
  const randomKey = readRandomKey(randomFunction) ?? DEFAULT_RANDOM_KEY;
  return randomKey.some((word) => {
    return INDEX_SCOPED_RANDOM_KEYS.has(word);
  });
}

/**
 * Reports whether a value may hold a random function, sparing the tokenizer
 * every value that cannot.
 *
 * @param  {string}  value  The CSS value.
 * @return {boolean}        True when the value mentions a random function.
 */
function mayHoldRandomFunction (value) {
  return value.toLowerCase().includes('random');
}

/**
 * Reports whether any of a value's parts holds a random function whose value
 * depends on its index within the declaration. Removing or merging any part of
 * such a value re-indexes the random functions in it, which changes the random
 * values they draw, as in `padding: random(1px, 2px) random(1px, 2px)`, whose
 * two sides differ even though they are written the same.
 *
 * @param  {Array<string>} parts  The parts of a value.
 * @return {boolean}              True when a part holds an index-scoped random function.
 */
function hasIndexScopedRandomParts (parts) {
  return parts.some((part) => {
    if (!mayHoldRandomFunction(part)) {
      return false;
    }
    return findRandomFunctions(tokenizeCssValue(part)).some(isIndexScopedRandomFunction);
  });
}

/**
 * Collects the indexes of the tokens that state a `random()` function's
 * default `auto` key: the key itself, the comma after it, and the whitespace
 * that follows the comma.
 *
 * @param  {Array}          tokens          The tokens of the value.
 * @param  {RandomFunction} randomFunction  The random function.
 * @return {Array<number>}                  The token indexes of the default key, or none when the key is not a removable `auto`.
 */
function collectDefaultKeyTokenIndexes (tokens, randomFunction) {
  const randomKey = readRandomKey(randomFunction);
  const hasRemovableAutoKey = (
    randomFunction.functionToken === OPTIONAL_KEY_RANDOM_FUNCTION_TOKEN &&
    randomKey?.length === 1 &&
    randomKey[0] === 'auto'
  );
  if (!hasRemovableAutoKey) {
    return [];
  }
  const [firstArgument] = randomFunction.parameters;
  let lastIndex = firstArgument.endIndex;
  while (tokens[lastIndex + 1]?.type === 'whitespace') {
    lastIndex++;
  }
  const indexes = [];
  for (let index = firstArgument.startIndex; index <= lastIndex; index++) {
    indexes.push(index);
  }
  return indexes;
}

/**
 * Removes the `auto` random key from every `random()` that states it, since a
 * `random()` without a key behaves as `auto` (`random(auto, 0, 1)` →
 * `random(0, 1)`). The key of `random-item()` is required, so it stays.
 *
 * @param  {string} value  The CSS value.
 * @return {string}        The value without default random keys.
 */
function removeDefaultRandomKeys (value) {
  if (!mayHoldRandomFunction(value)) {
    return value;
  }
  const tokens = tokenizeCssValue(value);
  const removedIndexes = new Set(findRandomFunctions(tokens).flatMap((randomFunction) => {
    return collectDefaultKeyTokenIndexes(tokens, randomFunction);
  }));
  if (!removedIndexes.size) {
    return value;
  }
  return tokens
    .filter((token, index) => {
      return !removedIndexes.has(index);
    })
    .map((token) => {
      return token.text;
    })
    .join('');
}

export {
  hasIndexScopedRandomParts,
  removeDefaultRandomKeys
};
