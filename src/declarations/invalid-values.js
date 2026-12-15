/**
 * @file Detects declaration values that a browser ignores when it parses them, so the declaration can be dropped without changing how the page renders.
 */

import { tokenizeCssValue } from '../parser/tokenizer.js';
import { isCustomProperty } from '../utilities.js';
import { namedColors, systemColors } from '../value/color/named.js';
import { minifyValue } from '../value/minify.js';
import { hasInvalidQuotesCount } from '../value/quotes.js';

import { CSS_WIDE_KEYWORDS } from './config.js';

/**
 * Matches an `!important` flag at the end of a value, which is not part of the value itself.
 *
 * @type {RegExp}
 */
const IMPORTANT_FLAG_PATTERN = /\s*!\s*important\s*$/i;

/**
 * Matches a hash token body made only of hexadecimal digits.
 *
 * @type {RegExp}
 */
const HEX_DIGITS_PATTERN = /^[0-9a-f]+$/i;

/**
 * The digit counts a hex color may have: `#rgb`, `#rgba`, `#rrggbb`, and `#rrggbbaa`.
 *
 * @type {Set<number>}
 */
const VALID_HEX_COLOR_LENGTHS = new Set([3, 4, 6, 8]);

/**
 * Keywords a color property accepts beyond the named and system colors:
 * `auto` for `accent-color`, `caret-color`, and `scrollbar-color`, `invert`
 * for `outline-color`, and `currentcolor` as a color in its own right.
 *
 * @type {Set<string>}
 */
const EXTRA_COLOR_KEYWORDS = new Set(['auto', 'currentcolor', 'invert']);

/**
 * Checks whether a hash token is a hex color a browser can read.
 *
 * @param  {string}  hashText  The hash token's text, including its leading `#`.
 * @return {boolean}           Whether the token has a valid hex length and only hex digits.
 */
function isValidHexColor (hashText) {
  const digits = hashText.slice(1);
  return VALID_HEX_COLOR_LENGTHS.has(digits.length) && HEX_DIGITS_PATTERN.test(digits);
}

/**
 * Checks whether a keyword is one a color property accepts. Vendor-prefixed
 * keywords are accepted without judgment, since their list is not knowable here.
 *
 * @param  {string}  keyword  The identifier written as the whole value.
 * @return {boolean}          Whether the keyword is a valid color keyword.
 */
function isKnownColorKeyword (keyword) {
  const lowercaseKeyword = keyword.toLowerCase();
  return (
    Object.hasOwn(namedColors, lowercaseKeyword) ||
    systemColors.has(lowercaseKeyword) ||
    EXTRA_COLOR_KEYWORDS.has(lowercaseKeyword) ||
    CSS_WIDE_KEYWORDS.has(lowercaseKeyword) ||
    lowercaseKeyword.startsWith('-')
  );
}

/**
 * Checks whether a color property was given a lone keyword that is not a color.
 *
 * @param  {string}  property  The CSS property name.
 * @param  {Array}   tokens    The value's tokens, without whitespace.
 * @return {boolean}           Whether the value is an unknown color keyword.
 */
function isUnknownColorKeyword (property, tokens) {
  const isLoneIdentifier = tokens.length === 1 && tokens[0].type === 'ident';
  return property.endsWith('color') && isLoneIdentifier && !isKnownColorKeyword(tokens[0].text);
}

/**
 * Checks whether a value holds a hash token that is not a valid hex color, or
 * gives a color property a keyword that is not a color.
 *
 * @param  {string}  property  The CSS property name.
 * @param  {string}  value     The raw CSS value, which may end in `!important`.
 * @return {boolean}           Whether the value holds a color the browser cannot parse.
 */
function hasUnparsableColorTokens (property, value) {
  const tokens = tokenizeCssValue(value.replace(IMPORTANT_FLAG_PATTERN, '')).filter((token) => {
    return token.type !== 'whitespace';
  });
  const hasInvalidHexColor = tokens.some((token) => {
    return token.type === 'hash' && !isValidHexColor(token.text);
  });
  return hasInvalidHexColor || isUnknownColorKeyword(property, tokens);
}

/**
 * Memoizes whether each value of each property is ignored by browsers during
 * the current stylesheet. Many rules of a stylesheet declare the same value,
 * and the answer only depends on the property and its value.
 *
 * @type {Map<string, Map<string, boolean>>}
 */
const ignoredValuesByProperty = new Map();

/**
 * Discards every memoized answer. The minifier calls this around each
 * stylesheet, so the cache does not outlive the pass that filled it.
 */
function clearIgnoredValueCache () {
  ignoredValuesByProperty.clear();
}

/**
 * Checks whether a browser discards a declaration because its value does not
 * parse. Such a declaration has no effect on the page, so it must not hide an
 * earlier valid declaration of the same property. A hash token that is not a
 * valid hex color is discarded wherever it appears, and a color property given
 * a keyword that is not a color is discarded as well.
 *
 * @param  {string}  property  The CSS property name.
 * @param  {string}  value     The raw CSS value, which may end in `!important`.
 * @return {boolean}           Whether the browser ignores the declaration.
 */
function isIgnoredByBrowser (property, value) {
  if (typeof value !== 'string' || isCustomProperty(property)) {
    return false;
  }
  // Only a hash token or a color property can be ignored, and every hash token
  // starts with a literal `#`, so any other value is accepted without tokenizing
  const mayBeIgnored = value.includes('#') || property.endsWith('color');
  if (!mayBeIgnored) {
    return false;
  }
  let ignoredByValue = ignoredValuesByProperty.get(property);
  if (!ignoredByValue) {
    ignoredByValue = new Map();
    ignoredValuesByProperty.set(property, ignoredByValue);
  }
  let isIgnored = ignoredByValue.get(value);
  if (isIgnored === undefined) {
    isIgnored = hasUnparsableColorTokens(property, value);
    ignoredByValue.set(value, isIgnored);
  }
  return isIgnored;
}

/**
 * Checks if a declaration value contains the IE6-IE9 double `!important` hack.
 *
 * @param  {string}  value  The minified CSS value string.
 * @return {boolean}        Whether the value contains double `!important`.
 */
function hasDoubleImportant (value) {
  // Match !important appearing twice in the value
  return /!important.*!important/.test(value);
}

/**
 * Reports whether a raw value could minify into one flagged `!important`
 * twice. Minifying never writes a `!` the value did not hold, other than by
 * resolving an escape, so a value holding fewer than two `!` and no escape is
 * settled without minifying it.
 *
 * @param  {string}  value  The raw CSS value.
 * @return {boolean}        Whether the minified value needs checking.
 */
function mayHoldDoubleImportant (value) {
  if (typeof value !== 'string' || value.includes('\\')) {
    return true;
  }
  const firstMarkIndex = value.indexOf('!');
  return firstMarkIndex !== -1 && value.includes('!', firstMarkIndex + 1);
}

/**
 * Checks whether a browser throws a style declaration away while parsing it:
 * a `quotes` value with an unpaired string, a value holding a color the
 * browser cannot read, or a value flagged `!important` twice. Such a
 * declaration never applies, so it must not hide an earlier valid declaration
 * of the same property, and can be removed before anything else reads it.
 *
 * @param  {object}  declaration  The declaration node.
 * @return {boolean}              Whether the browser discards the declaration.
 */
function isDiscardedByBrowser (declaration) {
  const { property, value } = declaration;
  if (property === 'quotes' && hasInvalidQuotesCount(value)) {
    return true;
  }
  if (isIgnoredByBrowser(property, value)) {
    return true;
  }
  return mayHoldDoubleImportant(value) && hasDoubleImportant(minifyValue(declaration));
}

/**
 * Removes the declarations a browser discards while parsing them from a list
 * of style declarations, keeping the nested rules written among them.
 *
 * @param  {Array} entries  The entries of a style declaration list.
 * @return {Array}          The entries without the discarded declarations.
 */
function removeDiscardedDeclarations (entries) {
  return entries.filter((entry) => {
    return entry.type !== 'declaration' || !isDiscardedByBrowser(entry);
  });
}

/**
 * Removes IE6 star-hack declarations such as `*zoom` from every rule and nested
 * rule. No browser applies them, so they only add bytes to the output.
 *
 * @param  {Array} rules  Stylesheet or nested body entries.
 * @return {Array}        The entries without any star-hack declarations.
 */
function removeStarHackDeclarations (rules) {
  return rules.filter((entry) => {
    return !entry.property?.startsWith('*');
  }).map((rule) => {
    if (rule.rules) {
      rule.rules = removeStarHackDeclarations(rule.rules);
    }
    if (rule.declarations) {
      rule.declarations = removeStarHackDeclarations(rule.declarations);
    }
    return rule;
  });
}

export {
  clearIgnoredValueCache,
  removeDiscardedDeclarations,
  removeStarHackDeclarations
};
