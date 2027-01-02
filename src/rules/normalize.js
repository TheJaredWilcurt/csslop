/**
 * @file Normalizes CSS selectors, `@media` queries, and `@supports` conditions by unescaping identifiers and collapsing whitespace.
 */

import {
  skipBracketedGroup,
  skipQuotedString
} from '../parser/source-search.js';
import { tokenizeCssValue } from '../parser/tokenizer.js';
import {
  isWhitespaceCharacterCode,
  resolveUnicodeEscape
} from '../utilities.js';
import { normalizeMediaQueryMathFunctions } from '../value/math/index.js';
import { shortenNumericText } from '../value/numbers.js';

import { minifyAttributeSelectors } from './attribute-selectors.js';
import { unwrapSingleArgumentIsFunctions } from './selectors.js';

/**
 * Converts legacy pseudo-elements to their single-colon spelling without
 * changing text inside strings, attribute selectors, or escaped identifiers.
 *
 * @param  {string} selector  The selector containing legacy pseudo-elements.
 * @return {string}           The selector with recognized pseudo-elements shortened.
 */
function normalizeLegacyPseudoElements (selector) {
  const legacyPseudoElements = new Set(['before', 'after', 'first-letter', 'first-line']);
  let normalized = '';
  let index = 0;
  while (index < selector.length) {
    const character = selector[index];
    if (character === '"' || character === '\'') {
      const stringEndIndex = skipQuotedString(selector, index);
      normalized += selector.slice(index, stringEndIndex);
      index = stringEndIndex;
      continue;
    }
    if (character === '[') {
      const bracketEndIndex = skipBracketedGroup(selector, index);
      normalized += selector.slice(index, bracketEndIndex);
      index = bracketEndIndex;
      continue;
    }
    if (character === '\\') {
      normalized += selector.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (selector.startsWith('::', index)) {
      const nameStartIndex = index + 2;
      let nameEndIndex = nameStartIndex;
      while (nameEndIndex < selector.length) {
        const nameCharacterCode = selector.charCodeAt(nameEndIndex);
        const isNameCharacter = (
          (nameCharacterCode >= 48 && nameCharacterCode <= 57) ||
          (nameCharacterCode >= 65 && nameCharacterCode <= 90) ||
          (nameCharacterCode >= 97 && nameCharacterCode <= 122) ||
          nameCharacterCode === 45 ||
          nameCharacterCode === 92 ||
          nameCharacterCode === 95 ||
          nameCharacterCode >= 128
        );
        if (!isNameCharacter) {
          break;
        }
        nameEndIndex++;
      }
      const pseudoElementName = selector.slice(nameStartIndex, nameEndIndex).toLowerCase();
      if (legacyPseudoElements.has(pseudoElementName)) {
        normalized += ':' + selector.slice(nameStartIndex, nameEndIndex);
        index = nameEndIndex;
        continue;
      }
    }
    normalized += character;
    index++;
  }
  return normalized;
}

/**
 * Converts CSS Unicode escape sequences in an identifier to their literal characters, preserving control characters that must remain escaped.
 *
 * @param  {string} identifier  The CSS identifier string to unescape.
 * @return {string}             The identifier with printable Unicode escapes resolved.
 */
function unescapeIdent (identifier) {
  // Match CSS unicode escapes: backslash + 1-6 hex digits + optional trailing whitespace
  return identifier.replace(/\\([0-9a-fA-F]{1,6})\s?/g, (match, hex) => {
    return resolveUnicodeEscape(hex) ?? match;
  });
}

/**
 * Converts CSS Unicode escape sequences in a selector to literal characters, preserving escapes that are syntactically required such as leading digits after class or ID selectors.
 *
 * @param  {string} selector  The CSS selector string to unescape.
 * @return {string}           The selector with safe Unicode escapes resolved.
 */
function unescapeSelector (selector) {
  // Match CSS unicode escapes: backslash + 1-6 hex digits + optional trailing whitespace
  return selector.replace(/\\([0-9a-fA-F]{1,6})\s?/g, (match, hex, offset) => {
    const character = resolveUnicodeEscape(hex);
    if (character === null) {
      return match;
    }
    let precedingCharacter;
    if (offset > 0) {
      precedingCharacter = selector[offset - 1];
    } else {
      precedingCharacter = '';
    }
    // Check if the unescaped character is a digit that would form an invalid start of a class/id name
    const isLeadingDigitAfterSelector = (
      /[0-9]/.test(character) &&
      (offset === 0 || precedingCharacter === '.' || precedingCharacter === '#')
    );
    if (isLeadingDigitAfterSelector) {
      return match;
    }
    return character;
  });
}

/**
 * The characters a descendant combinator's space is never written next to:
 * the comma between selectors and the explicit combinators, which already
 * separate what is on either side of them. The empty string stands for the
 * start or end of the selector, which a space is never written at either.
 *
 * @type {string}
 */
const SPACE_ABSORBING_CHARACTERS = ',>+~';

/**
 * Determines whether a character code opens a quoted string.
 *
 * @param  {number}  characterCode  The UTF-16 code unit of the character.
 * @return {boolean}                True when the character is a quote.
 */
function isQuoteCharacterCode (characterCode) {
  return characterCode === 0x22 || characterCode === 0x27;
}

/**
 * The UTF-16 code unit of the backslash that starts an escape.
 *
 * @type {number}
 */
const BACKSLASH_CHARACTER_CODE = 0x5c;

/**
 * Collapses every run of whitespace in a selector down to the single space a
 * descendant combinator is written with, and trims the ends. Whitespace held
 * inside a quoted string, or written as an escape, is copied through untouched:
 * there it is part of the value being matched rather than a combinator.
 *
 * The text between two runs of whitespace is copied as one slice, so a
 * selector is rebuilt from a few pieces rather than one character at a time.
 *
 * @param  {string} selector  The raw selector string.
 * @return {string}           The selector with its combinator whitespace normalized.
 */
function normalizeSelectorWhitespace (selector) {
  let normalized = '';
  let copiedUpTo = 0;
  let index = 0;
  while (index < selector.length) {
    const characterCode = selector.charCodeAt(index);
    if (isQuoteCharacterCode(characterCode)) {
      index = skipQuotedString(selector, index);
      continue;
    }
    if (characterCode === BACKSLASH_CHARACTER_CODE) {
      index += 2;
      continue;
    }
    if (!isWhitespaceCharacterCode(characterCode)) {
      index++;
      continue;
    }
    normalized += selector.slice(copiedUpTo, index);
    while (index < selector.length && isWhitespaceCharacterCode(selector.charCodeAt(index))) {
      index++;
    }
    copiedUpTo = index;
    if (writesDescendantSpace(normalized.at(-1) || '', selector[index] || '')) {
      normalized += ' ';
    }
  }
  return (normalized + selector.slice(copiedUpTo)).trim();
}

/**
 * Reports whether a run of whitespace between two characters is a descendant
 * combinator that needs its single space, rather than whitespace beside a
 * comma, an explicit combinator, or either end of the selector.
 *
 * @param  {string}  previousCharacter  The character before the whitespace, or an empty string at the start.
 * @param  {string}  nextCharacter      The character after the whitespace, or an empty string at the end.
 * @return {boolean}                    True when the whitespace is written as a single space.
 */
function writesDescendantSpace (previousCharacter, nextCharacter) {
  return (
    !SPACE_ABSORBING_CHARACTERS.includes(previousCharacter) &&
    !SPACE_ABSORBING_CHARACTERS.includes(nextCharacter)
  );
}

/**
 * Rewrites every selector in a stylesheet into its whitespace-normalized form,
 * with its attribute selectors and legacy pseudo-elements written in their
 * shortest form, and repeated selectors removed, descending into nested rules
 * and the bodies of at-rules. Running this before any rule is rewritten means
 * each later pass compares, nests, and prints selectors that are already
 * written the one canonical way, so a selector that happens to be spaced out
 * in the source cannot leak that spacing into a selector the minifier builds
 * from it, and two selectors that differ only by a redundant attribute flag or
 * a double colon still count as the same selector.
 *
 * @param {Array} rules  The AST rule nodes to normalize.
 */
function normalizeRuleSelectors (rules) {
  for (const rule of rules || []) {
    if (rule?.selectors?.length) {
      const hasSiblingSelectors = rule.selectors.length > 1;
      const normalizedSelectors = rule.selectors.map((selector) => {
        const spacingNormalized = minifyAttributeSelectors(normalizeSelectorWhitespace(selector));
        return unwrapSingleArgumentIsFunctions(normalizeLegacyPseudoElements(spacingNormalized), hasSiblingSelectors);
      });
      // A lone selector has nothing to repeat
      rule.selectors = hasSiblingSelectors ? [...new Set(normalizedSelectors)] : normalizedSelectors;
    }
    normalizeRuleSelectors(rule?.rules);
    normalizeRuleSelectors(rule?.declarations);
  }
}

/**
 * Normalizes a `@layer` cascade layer name list by trimming it and removing the
 * optional whitespace that may surround the commas separating the layer names.
 *
 * @param  {string} layerNames  The raw layer name list (e.g. "reset, base,\n  components").
 * @return {string}             The normalized comma-separated layer name list.
 */
function normalizeLayerNames (layerNames) {
  // Collapse the optional whitespace surrounding the commas between layer names
  return String(layerNames ?? '').trim().replace(/\s*,\s*/g, ',');
}

/**
 * Checks if a media query contains the IE10/IE11 exclusive `\0` hack.
 *
 * @param  {string}  media  The media query string to check.
 * @return {boolean}        True if the media query contains the IE hack.
 */
function containsIEHack (media) {
  // Match the \0 character which is used as an IE10/IE11 exclusive hack
  return /\\0/.test(media);
}

/**
 * Memoizes the normalized form of each `@media` query seen during the current
 * stylesheet.
 *
 * @type {Map<string, string>}
 */
const normalizedMediaCache = new Map();

/**
 * Discards every memoized normalized `@media` query. The minifier calls this
 * around each stylesheet, so the cache does not outlive the pass that filled it.
 */
function clearNormalizedMediaCache () {
  normalizedMediaCache.clear();
}

/**
 * Normalizes a `@media` query string by collapsing whitespace, stripping the default "all and" prefix, and converting min/max-width to range syntax.
 *
 * @param  {string} media  The raw `@media` query string.
 * @return {string}        The normalized and minified media query.
 */
function computeNormalizedMedia (media) {
  // Collapse whitespace, strip spaces around punctuation, and remove the redundant "all and" prefix
  media = media.replace(/\s+/g, ' ').replace(/\s*([:,])\s*/g, '$1').replace(/\s*([=<>])\s*/g, '$1').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\b(?:all and )/gi, '');
  // Simplify the math functions first, so the lengths they resolve to are converted to range syntax below
  media = normalizeMediaQueryMathFunctions(media);
  // Convert min/max width and height to range syntax (e.g. min-width:768px → width>=768px, max-width:calc(100% - 300px) → width<=calc(100% - 300px))
  // The captured value is a run of characters with no parenthesis, or a single parenthesized group such as the arguments of a calc()
  media = media.replace(/min-width:((?:[^()]|\([^()]*\))+)/gi, 'width>=$1').replace(/max-width:((?:[^()]|\([^()]*\))+)/gi, 'width<=$1');
  media = media.replace(/min-height:((?:[^()]|\([^()]*\))+)/gi, 'height>=$1').replace(/max-height:((?:[^()]|\([^()]*\))+)/gi, 'height<=$1');
  // Combine adjacent min+max range queries into a single range expression: (width>=X) and (width<=Y) → (X<=width<=Y)
  media = media.replace(
    /\((\w+)>=(\d+[a-z%]*)\)\s+and\s+\((\w+)<=(\d+[a-z%]*)\)/gi,
    (fullMatch, minProperty, minValue, maxProperty, maxValue) => {
      if (minProperty === maxProperty) {
        return '(' + minValue + '<=' + minProperty + '<=' + maxValue + ')';
      }
      return fullMatch;
    }
  );
  return compactLogicalOperators(shortenRatioNumbers(media.trim()));
}

/**
 * Normalizes a `@media` query string, reusing the result when the same query
 * was already normalized during this stylesheet. Merging and hoisting `@media`
 * blocks compares the same queries many times, so each is only rewritten once.
 *
 * @param  {string} media  The raw `@media` query string.
 * @return {string}        The normalized and minified media query.
 */
function normalizeMedia (media) {
  let normalized = normalizedMediaCache.get(media);
  if (normalized === undefined) {
    normalized = computeNormalizedMedia(media);
    normalizedMediaCache.set(media, normalized);
  }
  return normalized;
}

/**
 * Shortens the numbers of every `<ratio>` in a media query, such as the
 * `1000000/1` of `(min-aspect-ratio:1000000/1)`. A ratio is made of
 * `<number>`s rather than `<integer>`s, so its terms may use scientific
 * notation.
 *
 * @param  {string} media  A normalized `@media` query string.
 * @return {string}        The query with shorter ratio numbers.
 */
function shortenRatioNumbers (media) {
  const tokens = tokenizeCssValue(media);
  const ratioTermIndexes = new Set();
  tokens.forEach((token, index) => {
    const isRatioSlash = (
      token.text === '/' &&
      tokens[index - 1]?.type === 'number' &&
      tokens[index + 1]?.type === 'number'
    );
    if (isRatioSlash) {
      ratioTermIndexes.add(index - 1);
      ratioTermIndexes.add(index + 1);
    }
  });
  return tokens.map((token, index) => {
    if (ratioTermIndexes.has(index)) {
      return shortenNumericText(token.text, true);
    }
    return token.text;
  }).join('');
}

/**
 * Removes the whitespace between a closing parenthesis and a following `and`/`or`
 * logical operator, which a closing parenthesis already separates unambiguously.
 * The space after the operator is required, since it separates the operator from
 * the next condition's opening parenthesis.
 *
 * @param  {string} condition  A normalized `@media` or `@supports` condition string.
 * @return {string}            The condition with tightened logical operator spacing.
 */
function compactLogicalOperators (condition) {
  // Compact logical operator spacing: ") and (" → ")and (", ") or (" → ")or ("
  return condition.replace(/\)\s*(and|or)\s*\(/gi, ')$1 (');
}

/**
 * Normalizes a `@supports` condition string by collapsing whitespace, trimming, and standardizing spacing around logical operators.
 *
 * @param  {string} supports  The raw `@supports` condition string.
 * @return {string}           The normalized `@supports` condition.
 */
function normalizeSupports (supports) {
  // Collapse whitespace and strip spaces around punctuation
  supports = supports.replace(/\s+/g, ' ').replace(/\s*([:,])\s*/g, '$1').replace(/\s*([=<>])\s*/g, '$1').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim();
  supports = supports.replace(/\s+and\s+/g, ' and ').replace(/\s+or\s+/g, ' or ').replace(/\s+not\s+/g, ' not ');
  return compactLogicalOperators(supports);
}

/**
 * Checks if a `@supports` condition tests for universally supported features like display:grid or display:flex, allowing the `@supports` wrapper to be safely removed.
 *
 * @param  {string}  supports  The normalized `@supports` condition string.
 * @return {boolean}           True if the `@supports` block can be unwrapped.
 */
function canUnwrapSupports (supports) {
  return supports === '(display:grid)' || supports === '(display:flex)';
}

/**
 * Reports whether the body of a grouping at-rule holds declarations that style
 * an element, which only happens when the at-rule is nested in a style rule.
 *
 * @param  {Array}   entries  The entries of the at-rule body.
 * @return {boolean}          Whether any entry is a declaration.
 */
function holdsStyleDeclarations (entries) {
  return (entries || []).some((entry) => {
    return entry.type === 'declaration' && Boolean(entry.property);
  });
}

/**
 * Unwraps every `@supports` block whose condition is universally supported, at
 * the top level and within grouping at-rules, so the rules it holds are merged
 * and pruned with the rules around them. Style rules are left as they are,
 * since the nested rules inside them are written in a different context.
 *
 * @param  {Array} rules  The sibling AST entries.
 * @return {Array}        The sibling entries with the universally supported blocks unwrapped.
 */
function unwrapUniversallySupportedSupports (rules) {
  return rules.flatMap((rule) => {
    if (rule.type === 'rule') {
      return [rule];
    }
    if (rule.rules) {
      rule.rules = unwrapUniversallySupportedSupports(rule.rules);
    }
    const unwrapsBlock = (
      rule.type === 'supports' &&
      canUnwrapSupports(normalizeSupports(rule.supports)) &&
      !holdsStyleDeclarations(rule.rules)
    );
    return unwrapsBlock ? rule.rules : [rule];
  });
}

export {
  canUnwrapSupports,
  holdsStyleDeclarations,
  unwrapUniversallySupportedSupports,
  clearNormalizedMediaCache,
  containsIEHack,
  normalizeLayerNames,
  normalizeLegacyPseudoElements,
  normalizeMedia,
  normalizeRuleSelectors,
  normalizeSupports,
  unescapeIdent,
  unescapeSelector
};
