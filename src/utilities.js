/**
 * @file General CSS utilities shared across the minification pipeline.
 */

/**
 * Resolves a CSS Unicode escape hex string to its literal character.
 * Returns null for control characters (code points below 0x20 or equal to 0x7F),
 * which must remain escaped in CSS.
 *
 * @param  {string}      hex  The hex digit string (1–6 characters) from a CSS escape sequence.
 * @return {string|null}      The resolved character, or null if the code point is a control character.
 */
function resolveUnicodeEscape (hex) {
  const codePoint = parseInt(hex, 16);
  const isControlCharacter = codePoint < 0x20 || codePoint === 0x7f;
  if (isControlCharacter) {
    return null;
  }
  return String.fromCodePoint(codePoint);
}

/**
 * Reports whether a property is a custom property. A custom property holds an
 * arbitrary token stream rather than a typed value, so every one of its tokens,
 * whitespace included, is part of what it stores, and neither shorthands nor
 * `all` ever reset it.
 *
 * @param  {string}  property  The CSS property name.
 * @return {boolean}           Whether the property is a custom property.
 */
function isCustomProperty (property) {
  return Boolean(property) && property.startsWith('--');
}

/**
 * The ASCII characters a `\s` regular expression treats as whitespace: tab,
 * line feed, vertical tab, form feed, carriage return, and space.
 *
 * @type {Set<string>}
 */
const ASCII_WHITESPACE_CHARACTERS = new Set(['\t', '\n', '\v', '\f', '\r', ' ']);

/**
 * Determines whether a character is whitespace, the way a `\s` regular
 * expression does. Text is often scanned one character at a time, so the ASCII
 * characters, which are nearly all of them, are looked up directly instead of
 * running a regular expression for each one.
 *
 * @param  {string}  character  A single character, or undefined past the end of a string.
 * @return {boolean}            Whether the character is whitespace.
 */
function isWhitespaceCharacter (character) {
  if (!character) {
    return false;
  }
  if (character.charCodeAt(0) < 128) {
    return ASCII_WHITESPACE_CHARACTERS.has(character);
  }
  // Match a single non-ASCII whitespace character
  return (/\s/).test(character);
}

/**
 * Determines whether a character code is one of the whitespace code points a
 * `\s` regular expression matches, so text scanned one character code at a
 * time is never turned into strings or run through a regular expression.
 *
 * @param  {number}  characterCode  The UTF-16 code unit of the character.
 * @return {boolean}                True when the character is such whitespace.
 */
function isWhitespaceCharacterCode (characterCode) {
  return (
    (characterCode >= 0x09 && characterCode <= 0x0d) ||
    characterCode === 0x20 ||
    characterCode === 0xa0 ||
    (characterCode >= 0x2000 && characterCode <= 0x200a) ||
    characterCode === 0x1680 ||
    characterCode === 0x2028 ||
    characterCode === 0x2029 ||
    characterCode === 0x202f ||
    characterCode === 0x205f ||
    characterCode === 0x3000 ||
    characterCode === 0xfeff
  );
}

/**
 * Matches a value's trailing `!important` flag, along with the whitespace
 * that may be written before the `!` and between the `!` and the keyword.
 *
 * @type {RegExp}
 */
const IMPORTANT_FLAG_PATTERN = /\s*!\s*important$/i;

/**
 * Splits a declaration value into what it states and the trailing
 * `!important` flag written with it, so the value can be rewritten and the
 * flag put back behind it as it was written.
 *
 * @param  {string} value  The declaration value, possibly flagged important.
 * @return {object}        The `statedValue` in front of the flag, and the `importantFlag` as written, or an empty string when there is none.
 */
function splitImportantFlag (value) {
  const importantFlag = value.match(IMPORTANT_FLAG_PATTERN)?.[0] ?? '';
  return {
    statedValue: value.slice(0, value.length - importantFlag.length),
    importantFlag
  };
}

export {
  isCustomProperty,
  isWhitespaceCharacter,
  isWhitespaceCharacterCode,
  resolveUnicodeEscape,
  splitImportantFlag
};
