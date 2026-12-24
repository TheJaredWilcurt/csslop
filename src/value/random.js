/**
 * @file Reads the `<random-key>` of the CSS `random()` and `random-item()` functions, to drop a key that only restates the default and to tell when two identical calls still resolve to different values.
 */

import {
  findMatchingParenthesis,
  findTopLevelDelimiter
} from '../parser/source-search.js';

import { replaceOutsideStringsAndUrls } from './segments.js';

/**
 * Matches the name and opening parenthesis of a `random()` or `random-item()`
 * call, capturing the function name. The lookbehind rejects a match that is
 * only the tail of a longer identifier, such as `--my-random(`.
 *
 * @type {RegExp}
 */
const RANDOM_FUNCTION_START_PATTERN = /(?<![\w-])(random(?:-item)?)\(/gi;

/**
 * The keywords a `<random-key>` may be built from, other than the `fixed`
 * form and the `<dashed-ident>` and `ua-` prefixed names.
 *
 * @type {Set<string>}
 */
const RANDOM_KEY_KEYWORDS = new Set([
  'auto',
  'element-scoped',
  'property-scoped',
  'property-index-scoped'
]);

/**
 * The keywords that `auto` (and an omitted key) simplifies into. A key holding
 * exactly these keywords, in either order, is the default key spelled out.
 *
 * @type {Array<string>}
 */
const DEFAULT_RANDOM_KEY_KEYWORDS = ['element-scoped', 'property-index-scoped'];

/**
 * The keywords that give every call in a declaration its own random value,
 * by adding the call's index among the declaration's random functions to the
 * random cache name.
 *
 * @type {Set<string>}
 */
const INDEX_SCOPED_RANDOM_KEY_KEYWORDS = new Set([
  'auto',
  'property-index-scoped'
]);

/**
 * A single `random()` or `random-item()` call found in a value.
 *
 * @typedef  {object}             RandomFunctionCall
 * @property {string}             name                The lowercase function name.
 * @property {number}             openIndex           The index of the call's opening parenthesis.
 * @property {number}             closeIndex          The index of the call's closing parenthesis.
 * @property {Array<string>|null} key                 The lowercase words of the call's `<random-key>`, or null when it has none.
 * @property {number}             keySeparatorIndex   The index of the comma that ends the key, or -1 when there is none.
 */

/**
 * Reports whether a word can be part of a `<random-key>`, rather than of the
 * calculation that would otherwise be the call's first argument.
 *
 * @param  {string}  word  A lowercase, whitespace-separated word of the argument.
 * @return {boolean}       Whether the word belongs to a random key.
 */
function isRandomKeyWord (word) {
  return (
    RANDOM_KEY_KEYWORDS.has(word) ||
    word.startsWith('--') ||
    word.startsWith('ua-')
  );
}

/**
 * Reads the words of a `<random-key>` from a call's first argument. The key is
 * optional in `random()`, where the first argument may instead be the minimum
 * of the range, so only an argument made entirely of key words is a key.
 *
 * @param  {string}             argument  The call's first top-level argument.
 * @return {Array<string>|null}           The lowercase words of the key, or null when the argument is not a key.
 */
function parseRandomKey (argument) {
  // Key words are separated by any run of whitespace
  const words = argument.trim().toLowerCase().split(/\s+/);
  if (words[0] === 'fixed' || words.every(isRandomKeyWord)) {
    return words;
  }
  return null;
}

/**
 * Finds every `random()` and `random-item()` call in a stretch of CSS syntax,
 * including the calls nested inside the arguments of another call.
 *
 * @param  {string}                    segment  CSS syntax holding no strings or url tokens.
 * @return {Array<RandomFunctionCall>}          The calls, in the order they open.
 */
function findRandomFunctionCalls (segment) {
  if (!segment.toLowerCase().includes('random')) {
    return [];
  }
  const calls = [];
  for (const match of segment.matchAll(RANDOM_FUNCTION_START_PATTERN)) {
    const openIndex = match.index + match[1].length;
    const closeIndex = findMatchingParenthesis(segment, openIndex);
    if (closeIndex === -1) {
      continue;
    }
    const argumentsText = segment.slice(openIndex + 1, closeIndex);
    const separatorOffset = findTopLevelDelimiter(argumentsText, ',', 0);
    const firstArgument = separatorOffset === -1 ? argumentsText : argumentsText.slice(0, separatorOffset);
    const key = separatorOffset === -1 ? null : parseRandomKey(firstArgument);
    calls.push({
      name: match[1].toLowerCase(),
      openIndex,
      closeIndex,
      key,
      keySeparatorIndex: key ? openIndex + 1 + separatorOffset : -1
    });
  }
  return calls;
}

/**
 * Reports whether a `<random-key>` only restates the default key that an
 * omitted key stands for: `auto`, or the `element-scoped property-index-scoped`
 * pair that `auto` simplifies into.
 *
 * @param  {Array<string>} key  The lowercase words of the key.
 * @return {boolean}            Whether the key is the default key spelled out.
 */
function isDefaultRandomKey (key) {
  if (key.length === 1) {
    return key[0] === 'auto';
  }
  return (
    key.length === DEFAULT_RANDOM_KEY_KEYWORDS.length &&
    DEFAULT_RANDOM_KEY_KEYWORDS.every((keyword) => {
      return key.includes(keyword);
    })
  );
}

/**
 * Reports whether a call resolves to a value of its own even when an identical
 * call sits in the same declaration, because its random cache name includes
 * its index among the declaration's random functions. That is the case for an
 * omitted key, `auto`, and any key holding `property-index-scoped`.
 *
 * @param  {RandomFunctionCall} call  The random function call.
 * @return {boolean}                  Whether the call's value depends on its position.
 */
function isIndexScopedRandomCall (call) {
  if (!call.key) {
    // Only `random()` may omit its key, which then behaves as `auto`
    return call.name === 'random';
  }
  return call.key.some((word) => {
    return INDEX_SCOPED_RANDOM_KEY_KEYWORDS.has(word);
  });
}

/**
 * Removes the `<random-key>` of a stretch of syntax's `random()` calls when the
 * key only restates the default, along with the comma that follows it
 * (`random(auto,0,1)` -> `random(0,1)`). `random-item()` requires its key, so
 * its key is always kept.
 *
 * @param  {string} segment  CSS syntax holding no strings or url tokens.
 * @return {string}          The syntax with its default random keys removed.
 */
function removeDefaultRandomKeysFromSegment (segment) {
  const removableKeys = findRandomFunctionCalls(segment).filter((call) => {
    return call.name === 'random' && call.key && isDefaultRandomKey(call.key);
  });
  // Removing from the last key backwards keeps the earlier indexes valid
  let result = segment;
  for (const call of removableKeys.reverse()) {
    result = result.slice(0, call.openIndex + 1) + result.slice(call.keySeparatorIndex + 1);
  }
  return result;
}

/**
 * Removes every `<random-key>` of a value's `random()` calls that only
 * restates the default key, leaving strings and url tokens untouched.
 *
 * @param  {string} value  The CSS value.
 * @return {string}        The value with its default random keys removed.
 */
function removeDefaultRandomKeys (value) {
  return replaceOutsideStringsAndUrls(value, removeDefaultRandomKeysFromSegment);
}

/**
 * Reports whether a value holds a random function whose result depends on its
 * index among the declaration's random functions. Two such parts never stand
 * for the same value, even when they are written identically, so neither one
 * may be dropped in favor of the other.
 *
 * @param  {string}  value  The CSS value, or one component of it.
 * @return {boolean}        Whether the value holds an index-scoped random function.
 */
function containsIndexScopedRandomFunction (value) {
  return findRandomFunctionCalls(value).some(isIndexScopedRandomCall);
}

export {
  containsIndexScopedRandomFunction,
  removeDefaultRandomKeys
};
