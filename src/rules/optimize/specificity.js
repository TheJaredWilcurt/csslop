/**
 * @file Measures the specificity of selectors and selector lists, so rules can be regrouped and reordered without changing which declaration wins the cascade.
 */

import {
  findMatchingBracket,
  findMatchingParenthesis,
  splitTopLevelCommaList
} from '../../parser/source-search.js';

/**
 * Advances past a CSS identifier (name) starting at the given index.
 *
 * @param  {string} text   The selector text.
 * @param  {number} start  The index to start scanning from.
 * @return {number}        The index just after the identifier.
 */
function skipSelectorName (text, start) {
  let index = start;
  // Advance over identifier characters (letters, digits, hyphen, underscore)
  while (index < text.length && isSelectorNameCharacter(text.charCodeAt(index))) {
    index++;
  }
  return index;
}

/**
 * Reports whether a character code is an ASCII letter.
 *
 * @param  {number}  characterCode  The UTF-16 code unit of the character.
 * @return {boolean}                True for `a`-`z` and `A`-`Z`.
 */
function isAsciiLetter (characterCode) {
  return (
    (characterCode >= 97 && characterCode <= 122) ||
    (characterCode >= 65 && characterCode <= 90)
  );
}

/**
 * Reports whether a character code can appear in a selector name, which here
 * means an ASCII letter, digit, hyphen, or underscore. Comparing character
 * codes avoids running a regular expression once per character.
 *
 * @param  {number}  characterCode  The UTF-16 code unit of the character.
 * @return {boolean}                True when the character continues a name.
 */
function isSelectorNameCharacter (characterCode) {
  const isDigit = characterCode >= 48 && characterCode <= 57;
  const isHyphen = characterCode === 45;
  const isUnderscore = characterCode === 95;
  return isAsciiLetter(characterCode) || isDigit || isHyphen || isUnderscore;
}

/**
 * A specificity is held as a single number, packing its ids, classes, and
 * types counts into one integer as `ids * 2^34 + classes * 2^17 + types`. Each
 * count fits in its own bits, so comparing two specificities is comparing two
 * numbers, and adding them adds each count, without building any tuple. The
 * packed number stays an exact integer as long as classes and types stay
 * below 2^17 and ids below 2^19.
 *
 * @type {number}
 */
const COUNT_LIMIT = 2 ** 17;
const ID_LIMIT = 2 ** 19;
const CLASS_WEIGHT = COUNT_LIMIT;
const ID_WEIGHT = COUNT_LIMIT * COUNT_LIMIT;

/**
 * The specificity of a selector that counts nothing, such as `*`.
 *
 * @type {number}
 */
const ZERO_SPECIFICITY = 0;

/**
 * Thrown when a specificity would count more than fits in its packed number,
 * which takes a selector of more than 131,071 classes or types. The minifier
 * then leaves the stylesheet as it was written, rather than risk reordering it
 * on a specificity it cannot hold exactly.
 */
class SpecificityOverflowError extends Error {}

/**
 * Packs the counts of a specificity into its single number.
 *
 * @param  {number} ids      The count of id selectors.
 * @param  {number} classes  The count of class, attribute, and pseudo-class selectors.
 * @param  {number} types    The count of type and pseudo-element selectors.
 * @return {number}          The packed specificity.
 */
function packSpecificity (ids, classes, types) {
  if (ids >= ID_LIMIT || classes >= COUNT_LIMIT || types >= COUNT_LIMIT) {
    throw new SpecificityOverflowError('A selector counts more specificity than can be held exactly');
  }
  return ids * ID_WEIGHT + classes * CLASS_WEIGHT + types;
}

/**
 * Compares two specificities, by their ids, then classes, then types counts.
 *
 * @param  {number} first   The first specificity.
 * @param  {number} second  The second specificity.
 * @return {number}         Negative, zero, or positive per standard comparison.
 */
function compareSpecificity (first, second) {
  return first - second;
}

/**
 * Computes the CSS specificity of a single complex selector as a
 * packed number. The nesting selector `&` is ignored because its
 * contribution comes from the shared parent when comparing sibling selectors.
 * Functional pseudo-classes `:is()`, `:not()`, `:has()`, and `:matches()` add
 * the maximum specificity of their arguments; `:where()` adds nothing.
 *
 * @param  {string} selector  A single complex selector string.
 * @return {number}           The packed specificity.
 */
function computeSpecificity (selector) {
  let ids = 0;
  let classes = 0;
  let types = 0;
  // The strongest argument of each `:is()`-like pseudo-class, already packed
  let innerSpecificity = ZERO_SPECIFICITY;
  const text = selector.trim();
  let index = 0;
  while (index < text.length) {
    const character = text[index];
    if (character === '#') {
      ids++;
      index = skipSelectorName(text, index + 1);
    } else if (character === '.') {
      classes++;
      index = skipSelectorName(text, index + 1);
    } else if (character === '[') {
      classes++;
      // An attribute selector that never closes runs to the end of the selector
      const closeBracketIndex = findMatchingBracket(text, index);
      index = closeBracketIndex === -1 ? text.length : closeBracketIndex + 1;
    } else if (character === ':') {
      if (text[index + 1] === ':') {
        types++;
        index = skipSelectorName(text, index + 2);
      } else {
        const nameStart = index + 1;
        const nameEnd = skipSelectorName(text, nameStart);
        const name = text.slice(nameStart, nameEnd).toLowerCase();
        if (text[nameEnd] === '(') {
          // An argument list that never closes runs to the end of the selector
          const closeIndex = findMatchingParenthesis(text, nameEnd);
          const argumentsEnd = closeIndex === -1 ? text.length : closeIndex;
          const inner = text.slice(nameEnd + 1, argumentsEnd);
          if (name === 'where') {
            // :where() contributes zero specificity
          } else if (name === 'is' || name === 'not' || name === 'has' || name === 'matches') {
            innerSpecificity = addSpecificity(innerSpecificity, maxSelectorSpecificity(inner));
          } else {
            classes++;
          }
          index = argumentsEnd + 1;
        } else {
          // Legacy single-colon pseudo-elements count as pseudo-elements
          if (name === 'before' || name === 'after' || name === 'first-line' || name === 'first-letter') {
            types++;
          } else {
            classes++;
          }
          index = nameEnd;
        }
      }
    } else if (character === '*' || character === '&') {
      // Universal selector and nesting selector add no counted specificity here
      index++;
    } else if (isAsciiLetter(text.charCodeAt(index))) {
      types++;
      index = skipSelectorName(text, index);
    } else {
      // Combinators and whitespace do not affect specificity
      index++;
    }
  }
  return addSpecificity(packSpecificity(ids, classes, types), innerSpecificity);
}

/**
 * Memoizes the strongest and weakest specificity of each selector list seen
 * during the current stylesheet. The same rules are measured again on every
 * merge pass, and a selector list always has the same specificity, so each
 * distinct list is only split and scanned once per stylesheet.
 *
 * @type {Map<string, {strongest: number, weakest: number}>}
 */
const specificityRangeCache = new Map();

/**
 * The specificity range of each rule's selector array seen during the current
 * stylesheet. Passes replace a rule's selectors with a new array rather than
 * changing the array in place, so a range stays valid for as long as its array
 * lives, and a rule measured again skips joining its selectors into the key
 * `specificityRangeCache` needs.
 *
 * @type {WeakMap<Array, {strongest: number, weakest: number}>}
 */
let specificityRangeBySelectors = new WeakMap();

/**
 * Discards every memoized specificity range. The minifier calls this around
 * each stylesheet, so the cache does not outlive the pass that filled it.
 */
function clearSpecificityCache () {
  specificityRangeCache.clear();
  specificityRangeBySelectors = new WeakMap();
  uniformSpecificityBySelectors = new WeakMap();
}

/**
 * Scans every selector of a comma-separated list for the strongest and the
 * weakest specificity among them.
 *
 * @param  {string} selectorList  The selector list string.
 * @return {object}               The `strongest` and `weakest` packed specificities.
 */
function computeSpecificityRange (selectorList) {
  let strongest = ZERO_SPECIFICITY;
  let weakest = null;
  for (const selector of splitTopLevelCommaList(selectorList)) {
    const specificity = computeSpecificity(selector);
    if (specificity > strongest) {
      strongest = specificity;
    }
    if (weakest === null || specificity < weakest) {
      weakest = specificity;
    }
  }
  return {
    strongest,
    weakest: weakest ?? ZERO_SPECIFICITY
  };
}

/**
 * Returns the strongest and weakest specificity of a selector list, measuring
 * it the first time it is asked about.
 *
 * @param  {string} selectorList  The selector list string.
 * @return {object}               The `strongest` and `weakest` packed specificities.
 */
function getSpecificityRange (selectorList) {
  let range = specificityRangeCache.get(selectorList);
  if (!range) {
    range = computeSpecificityRange(selectorList);
    specificityRangeCache.set(selectorList, range);
  }
  return range;
}

/**
 * Returns the strongest and weakest specificity of a rule's selectors,
 * measuring the selector list the first time its array is asked about.
 *
 * @param  {Array}  [selectors]  The rule's selector strings.
 * @return {object}              The `strongest` and `weakest` packed specificities.
 */
function getRuleSpecificityRange (selectors) {
  if (!selectors) {
    return getSpecificityRange('');
  }
  let range = specificityRangeBySelectors.get(selectors);
  if (!range) {
    range = getSpecificityRange(selectors.join(','));
    specificityRangeBySelectors.set(selectors, range);
  }
  return range;
}

/**
 * Returns the maximum specificity across a comma-separated selector list,
 * matching how a comma-separated group behaves as `:is()`.
 *
 * @param  {string} selectorList  The selector list string.
 * @return {number}               The maximum packed specificity.
 */
function maxSelectorSpecificity (selectorList) {
  return getSpecificityRange(selectorList).strongest;
}

/**
 * Returns the strongest specificity a rule can match with, which is the highest
 * of its individual selectors.
 *
 * @param  {Array}  selectors  The rule's selector strings.
 * @return {number}            The packed specificity.
 */
function maximumRuleSpecificity (selectors) {
  return getRuleSpecificityRange(selectors).strongest;
}

/**
 * Returns the weakest specificity a rule's declarations are applied with. Every
 * selector of a top-level rule applies the same declarations under its own
 * specificity, so the weakest selector decides whether another rule is able to
 * override the rule as a whole.
 *
 * @param  {Array}  selectors  The rule's selector strings.
 * @return {number}            The packed specificity.
 */
function minimumRuleSpecificity (selectors) {
  return getRuleSpecificityRange(selectors).weakest;
}

/**
 * Adds two specificities together, which is how a nested selector combines
 * with the parent selector it only ever matches through.
 *
 * @param  {number} first   The first packed specificity.
 * @param  {number} second  The second packed specificity.
 * @return {number}         The summed packed specificity.
 */
function addSpecificity (first, second) {
  if (!first || !second) {
    return first + second;
  }
  // Adding the packed numbers adds each count, unless a count carries into the next one
  const types = (first % CLASS_WEIGHT) + (second % CLASS_WEIGHT);
  const classes = Math.floor(first / CLASS_WEIGHT) % COUNT_LIMIT + Math.floor(second / CLASS_WEIGHT) % COUNT_LIMIT;
  const ids = Math.floor(first / ID_WEIGHT) + Math.floor(second / ID_WEIGHT);
  return packSpecificity(ids, classes, types);
}

/**
 * Reports whether a rule that nests blocks may take on further selectors. A
 * nested selector resolves against its parent's whole selector list as `:is()`,
 * which matches with the specificity of the strongest selector in that list, so
 * the list may only grow while every selector in it weighs the same.
 *
 * Each selector is measured on its own, so a list combined from lists already
 * seen reuses their measurements instead of measuring a new list, and the
 * first selector weighing differently settles the answer. Measuring them apart
 * also keeps a selector that ends in a backslash, such as the head `.d\` split
 * off `.d\:bg-white`, from escaping the comma that joining the list would add.
 *
 * @param  {Array}   selectors  The selector list the merged rule would carry.
 * @return {boolean}            Whether the nested blocks keep their current weight.
 */
function selectorsShareSpecificity (selectors) {
  return !selectors.length || computeUniformSpecificity(selectors) !== null;
}

/**
 * The specificity every selector of each selector array seen during the
 * current stylesheet weighs, or null when they weigh differently. Passes
 * replace a rule's selectors with a new array rather than changing the array
 * in place, so an answer stays valid for as long as its array lives.
 *
 * @type {WeakMap<Array, number|null>}
 */
let uniformSpecificityBySelectors = new WeakMap();

/**
 * Finds the specificity every selector of a list weighs, measuring each
 * selector on its own the way `selectorsShareSpecificity` does.
 *
 * @param  {Array}       selectors  The selector strings.
 * @return {number|null}            The shared packed specificity, or null when the selectors weigh differently or there are none.
 */
function computeUniformSpecificity (selectors) {
  let sharedSpecificity = null;
  for (const selector of selectors) {
    const range = getSpecificityRange(selector);
    if (compareSpecificity(range.strongest, range.weakest) !== 0) {
      return null;
    }
    sharedSpecificity = sharedSpecificity ?? range.strongest;
    if (compareSpecificity(range.strongest, sharedSpecificity) !== 0) {
      return null;
    }
  }
  return sharedSpecificity;
}

/**
 * Returns the specificity every selector of a list weighs, measuring the list
 * the first time its array is asked about.
 *
 * @param  {Array}       selectors  The selector strings.
 * @return {number|null}            The shared packed specificity, or null when the selectors weigh differently or there are none.
 */
function getUniformSpecificity (selectors) {
  let uniformSpecificity = uniformSpecificityBySelectors.get(selectors);
  if (uniformSpecificity === undefined) {
    uniformSpecificity = computeUniformSpecificity(selectors);
    uniformSpecificityBySelectors.set(selectors, uniformSpecificity);
  }
  return uniformSpecificity;
}

/**
 * Reports whether every selector of two lists weighs the same. Any list
 * combined from the selectors of both then shares that weight too, which lets
 * a caller skip combining them when this holds.
 *
 * @param  {Array}   firstSelectors   The selectors of the first list.
 * @param  {Array}   secondSelectors  The selectors of the second list.
 * @return {boolean}                  True when every selector of both lists weighs the same.
 */
function selectorListsShareSpecificity (firstSelectors, secondSelectors) {
  const firstSpecificity = getUniformSpecificity(firstSelectors);
  const secondSpecificity = getUniformSpecificity(secondSelectors);
  return firstSpecificity !== null && secondSpecificity !== null && firstSpecificity === secondSpecificity;
}

export {
  addSpecificity,
  clearSpecificityCache,
  SpecificityOverflowError,
  ZERO_SPECIFICITY,
  compareSpecificity,
  getRuleSpecificityRange,
  maximumRuleSpecificity,
  maxSelectorSpecificity,
  minimumRuleSpecificity,
  selectorListsShareSpecificity,
  selectorsShareSpecificity
};
