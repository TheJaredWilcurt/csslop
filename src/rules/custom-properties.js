/**
 * @file Custom property value whitespace and comment processing for CSS minification.
 */

import { tokenizeCssValue } from '../parser/tokenizer.js';
import { shortenNumericText } from '../value/numbers.js';
import { formatCompactNumber } from '../value/shared.js';

/**
 * Removes spaces after commas only inside parenthesized groups (function
 * calls like `var()`, `calc()`), leaving top-level comma spacing intact.
 *
 * @param  {string} value  The whitespace-collapsed custom property value.
 * @return {string}        The value with post-comma spaces removed inside function calls only.
 */
function removeSpacesAfterCommasInsideFunctions (value) {
  let result = '';
  let parenthesisDepth = 0;
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (character === '(') {
      parenthesisDepth++;
    }
    if (character === ')') {
      parenthesisDepth--;
    }
    if (character === ',' && parenthesisDepth > 0) {
      result += ',';
      // Skip whitespace after the comma inside function calls
      while (index + 1 < value.length && value[index + 1] === ' ') {
        index++;
      }
    } else {
      result += character;
    }
  }
  return result;
}

/**
 * The operators that may be written with no whitespace on either side of them,
 * since neither one needs the tokens around it kept apart.
 *
 * @type {Set<string>}
 */
const MULTIPLICATIVE_OPERATORS = new Set(['*', '/']);

/**
 * Reports whether a token is a `*` or `/` operator.
 *
 * @param  {object}  [token]  The token to test, when there is one.
 * @return {boolean}          Whether the token is a multiplicative operator.
 */
function isMultiplicativeOperator (token) {
  return token?.type === 'delim' && MULTIPLICATIVE_OPERATORS.has(token.text);
}

/**
 * Reports whether the whitespace between two tokens may be dropped because one
 * of them is a `*` or `/` operator. A `/` directly followed by a `*` is kept
 * apart, since written together they would open a comment.
 *
 * @param  {object}  [previousToken]  The token before the whitespace, when there is one.
 * @param  {object}  [nextToken]      The token after the whitespace, when there is one.
 * @return {boolean}                  Whether the whitespace may be dropped.
 */
function isRemovableOperatorSpacing (previousToken, nextToken) {
  const opensComment = previousToken?.text === '/' && nextToken?.text === '*';
  return (isMultiplicativeOperator(previousToken) || isMultiplicativeOperator(nextToken)) && !opensComment;
}

/**
 * Reports, for each token of a value, whether it sits inside a function call.
 * A bare parenthesis does not open a function, so the whitespace inside
 * `( var(--x) * 2 )` is still a token that must be kept.
 *
 * @param  {Array} tokens  The tokens the value was read as.
 * @return {Array}         One boolean per token, true when a function call encloses it.
 */
function markTokensInsideFunctions (tokens) {
  const openGroupsAreFunctions = [];
  return tokens.map((token) => {
    if (token.type === 'function') {
      openGroupsAreFunctions.push(true);
    } else if (token.text === '(') {
      openGroupsAreFunctions.push(false);
    } else if (token.text === ')') {
      openGroupsAreFunctions.pop();
    }
    return openGroupsAreFunctions.includes(true);
  });
}

/**
 * Removes the whitespace on either side of a `*` or `/` inside a function in a
 * custom property value, so that `calc(var(--y) * 2)` becomes `calc(var(--y)*2)`.
 * The value is read token by token, so only whitespace that separates an
 * operator from its neighbors is touched.
 *
 * @param  {string} value  The whitespace-collapsed custom property value.
 * @return {string}        The value with the spaces around its operators removed.
 */
function removeSpacesAroundMultiplicativeOperators (value) {
  const tokens = tokenizeCssValue(value);
  const insideFunctions = markTokensInsideFunctions(tokens);
  return tokens.map((token, index) => {
    if (token.type !== 'whitespace' || !insideFunctions[index]) {
      return token.text;
    }
    if (isRemovableOperatorSpacing(tokens[index - 1], tokens[index + 1])) {
      return '';
    }
    return token.text;
  }).join('');
}

/**
 * The token types whose text begins with a number, and so may hold digits that
 * are written out longer than they need to be.
 *
 * @type {Set<string>}
 */
const NUMERIC_TOKEN_TYPES = new Set(['number', 'dimension', 'percentage']);

/**
 * Splits a numeric token into the decimal number it states and the unit
 * written on it. A number carrying a scientific exponent does not match, since
 * its digits cannot be restated without reading the exponent along with them,
 * and neither does a whole number, which has no zeros to shed.
 *
 * @type {RegExp}
 */
const DECIMAL_NUMBER_TOKEN = /^([+-]?(?:\d+\.\d+|\.\d+))([a-zA-Z%]*)$/;

/**
 * Restates a numeric token as the shortest way of writing the same number,
 * dropping the zeros that lead the decimal point and the ones that trail the
 * digits behind it (`-0.020em` becomes `-.02em`). A token that is not a plain
 * decimal, or whose number is only expressible in scientific notation, is left
 * exactly as it was written.
 *
 * @param  {string} tokenText  The text of a number, dimension, or percentage token.
 * @return {string}            The shortest way of writing that same token.
 */
function shortenNumericToken (tokenText) {
  const decimalNumber = tokenText.match(DECIMAL_NUMBER_TOKEN);
  if (!decimalNumber) {
    return tokenText;
  }
  const [, number, unit] = decimalNumber;
  const shortened = formatCompactNumber(number);
  // A number too small or too large to write out plainly comes back in
  // scientific notation, which reads as a different token once a unit follows
  if (shortened.includes('e')) {
    return tokenText;
  }
  return preserveNumberType(shortened, unit);
}

/**
 * Keeps a unitless number that was written with a decimal point typed as a
 * `<number>`. Shedding its zeros could leave only digits, which reads as an
 * `<integer>`, and a custom property substituted into, or registered with, an
 * `<integer>` grammar would then accept a value it used to reject.
 *
 * @param  {string} shortened  The shortened number, without its unit.
 * @param  {string} unit       The unit written after the number, if any.
 * @return {string}            The shortened token, still typed as a `<number>`.
 */
function preserveNumberType (shortened, unit) {
  // An optional sign followed by nothing but digits reads as an integer
  const isIntegerSpelling = /^[+-]?\d+$/.test(shortened);
  if (!unit && isIntegerSpelling) {
    return shortened + '.0';
  }
  return shortened + unit;
}

/**
 * Reports whether two token lists say the same thing, which is what tells a
 * rewritten value apart from one whose tokens have run together. Shortening
 * the numbers of `1.0.0` would leave `10`, a single number where two stood.
 *
 * @param  {Array}   tokens           The tokens the value was read as.
 * @param  {Array}   rewrittenTokens  The tokens the rewritten value reads as.
 * @return {boolean}                  Whether the rewrite left every token boundary in place.
 */
function hasSameTokenBoundaries (tokens, rewrittenTokens) {
  if (tokens.length !== rewrittenTokens.length) {
    return false;
  }
  return tokens.every((token, index) => {
    return token.type === rewrittenTokens[index].type;
  });
}

/**
 * Writes every number in a custom property value the shortest way it can be
 * written. A custom property holds an arbitrary token sequence, so the value
 * is walked token by token: only the tokens that state a number are rewritten,
 * leaving strings, urls, and hash tokens exactly as the author wrote them. A
 * dimension or percentage inside a function may also use scientific notation,
 * since its unit keeps it a `<number>`.
 *
 * @param  {string} value  The custom property value string.
 * @return {string}        The value with its numbers shortened.
 */
function shortenNumbers (value) {
  const tokens = tokenizeCssValue(value);
  const insideFunctions = markTokensInsideFunctions(tokens);
  const rewritten = tokens
    .map((token, index) => {
      if (!NUMERIC_TOKEN_TYPES.has(token.type)) {
        return token.text;
      }
      const decimalSpelling = shortenNumericToken(token.text);
      if (insideFunctions[index] && token.type !== 'number') {
        return shortenNumericText(decimalSpelling, true);
      }
      return decimalSpelling;
    })
    .join('');
  // An unchanged value keeps its token boundaries, so it need not be re-read
  if (rewritten === value) {
    return value;
  }
  if (!hasSameTokenBoundaries(tokens, tokenizeCssValue(rewritten))) {
    return value;
  }
  return rewritten;
}

/**
 * Processes CSS comments within a custom property value. If the value
 * consists entirely of a comment, the comment is removed (producing an
 * empty value). If comments appear between other tokens, their content
 * is stripped but empty comment delimiters are kept as zero-width
 * token separators to preserve the token sequence.
 *
 * @param  {string} value  The raw custom property value string.
 * @return {string}        The value with comments processed.
 */
function processCustomPropertyComments (value) {
  // Match values that are entirely a comment (with optional surrounding whitespace)
  const commentOnlyPattern = /^\s*\/\*.*?\*\/\s*$/s;
  if (commentOnlyPattern.test(value)) {
    return '';
  }
  // Strip comment content but keep empty markers as token separators
  return value.replace(/\/\*.*?\*\//g, '/**/');
}

/**
 * Collapses whitespace in a custom property value while preserving
 * token boundaries. Each whitespace sequence is reduced to a single
 * space, spaces after commas inside function calls are removed, spaces
 * around `*` and `/` operators inside function calls are removed, and every
 * number inside a function is written the shortest way it can be.
 *
 * @param  {string} value  The raw custom property value string.
 * @return {string}        The minified custom property value.
 */
function computeCollapsedCustomPropertyValue (value) {
  // Collapse all whitespace sequences (newlines, tabs, multiple spaces) to a single space
  let collapsed = value.replace(/\s+/g, ' ');
  // Remove spaces after commas only inside function calls (e.g. var(--bar, 1.5) → var(--bar,1.5))
  collapsed = removeSpacesAfterCommasInsideFunctions(collapsed);
  // Remove spaces around multiplication and division (e.g. calc(var(--y) * 2) → calc(var(--y)*2))
  collapsed = removeSpacesAroundMultiplicativeOperators(collapsed);
  // Shorten decimals and dimensions (e.g. 0.5 → .5, -0.020em → -.02em, 1000px → 1e3px)
  collapsed = shortenNumbers(collapsed);
  return collapsed;
}

/**
 * Memoizes collapsed custom property values for the current stylesheet. Rules
 * are stringified to measure every form the optimizer compares, so the same
 * values are collapsed many times over.
 *
 * @type {Map<string, string>}
 */
const collapsedCustomPropertyValues = new Map();

/**
 * Discards every memoized custom property value. The minifier calls this
 * around each stylesheet, so the cache does not outlive the pass that filled
 * it.
 */
function clearCollapsedCustomPropertyCache () {
  collapsedCustomPropertyValues.clear();
}

/**
 * Collapses whitespace in a custom property value while preserving token
 * boundaries, reusing the result when the same value was already collapsed
 * during this stylesheet.
 *
 * @param  {string} value  The raw custom property value string.
 * @return {string}        The minified custom property value.
 */
function collapseCustomPropertyWhitespace (value) {
  let collapsed = collapsedCustomPropertyValues.get(value);
  if (collapsed === undefined) {
    collapsed = computeCollapsedCustomPropertyValue(value);
    collapsedCustomPropertyValues.set(value, collapsed);
  }
  return collapsed;
}

export {
  clearCollapsedCustomPropertyCache,
  collapseCustomPropertyWhitespace,
  processCustomPropertyComments
};
