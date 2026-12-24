/**
 * @file Selector minification utilities for CSS rule stringification.
 */

import {
  findMatchingBracket,
  findMatchingParenthesis,
  findTopLevelDelimiter,
  skipBracketedGroup,
  skipQuotedString,
  splitTopLevel,
  splitTopLevelCommaList
} from '../parser/source-search.js';
import { tokenizeCssValue } from '../parser/tokenizer.js';
import { isWhitespaceCharacter } from '../utilities.js';

/**
 * The characters that end one compound selector of a complex selector: the
 * three combinators that join compounds, and the whitespace of the descendant
 * combinator.
 *
 * @type {string}
 */
const COMPOUND_SELECTOR_BOUNDARIES = '>+~ \t\n\r\f';

/**
 * Finds the next occurrence of a pseudo-class function token (e.g. `:is(`)
 * that sits at the top level of a selector, outside any quoted string or
 * attribute selector. Pseudo-class names are case-insensitive, so the token is
 * matched without regard to case and must be given in lowercase.
 *
 * @param  {string} text          The selector string to scan.
 * @param  {string} functionCall  The lowercase function token to find, including its opening parenthesis.
 * @param  {number} start         The index to start scanning from.
 * @return {number}               The index of the next top-level occurrence, or -1 if none remains.
 */
function findNextFunctionCallOutsideStrings (text, functionCall, start) {
  // A token that appears nowhere in the selector cannot appear at its top
  // level either, and one search rules that out without walking every character
  if (!text.toLowerCase().includes(functionCall)) {
    return -1;
  }
  let index = start;
  while (index < text.length) {
    const character = text[index];
    if (character === '"' || character === '\'') {
      index = skipQuotedString(text, index);
      continue;
    }
    if (character === '[') {
      index = skipBracketedGroup(text, index);
      continue;
    }
    if (character === '\\') {
      index += 2;
      continue;
    }
    // The token's first character is compared before its whole length is read,
    // so only the few positions that could start it are lowercased
    const startsToken = (
      character === functionCall[0] &&
      text.slice(index, index + functionCall.length).toLowerCase() === functionCall
    );
    if (startsToken) {
      return index;
    }
    index++;
  }
  return -1;
}

/**
 * Extracts the type selector or universal selector from the beginning of a
 * compound selector string, if one is present. A type selector is a bare
 * element name (e.g. `div`, `a`); the universal selector is `*`.
 *
 * @param  {string}      compoundSelector  A single compound CSS selector string.
 * @return {string|null}                   The type or universal selector, or null if none is present.
 */
function extractTypeSelector (compoundSelector) {
  // Match universal selector (*) or type selector (letter followed by alphanumeric chars or hyphens)
  const match = compoundSelector.match(/^(\*|[a-zA-Z][a-zA-Z0-9-]*)/);
  if (match) {
    return match[0];
  }
  return null;
}

/**
 * Merges two simple/compound selectors into a single compound selector,
 * ensuring any type or universal selector appears first. Returns null when
 * merging is invalid because both sides contain a type or universal selector.
 *
 * @param  {string}      left   The first selector to merge.
 * @param  {string}      right  The second selector to merge.
 * @return {string|null}        The merged compound selector, or null if the merge is invalid.
 */
function mergeCompoundSelectors (left, right) {
  const leftTypeSelector = extractTypeSelector(left);
  const rightTypeSelector = extractTypeSelector(right);
  if (leftTypeSelector && rightTypeSelector) {
    return null;
  }
  // When the right side has a type selector, it must come first in the compound
  if (rightTypeSelector) {
    return right + left;
  }
  return left + right;
}

/**
 * Builds the cartesian product of two selector lists by merging every
 * combination of left and right selectors into compound selectors.
 * Returns null if any combination produces an invalid merge.
 *
 * @param  {Array}      leftParts   Selectors from the first `:where()`.
 * @param  {Array}      rightParts  Selectors from the second `:where()`.
 * @return {Array|null}             The array of merged compound selectors, or null if any merge is invalid.
 */
function buildWhereCartesianProduct (leftParts, rightParts) {
  const products = [];
  for (const leftSelector of leftParts) {
    for (const rightSelector of rightParts) {
      const merged = mergeCompoundSelectors(leftSelector, rightSelector);
      if (merged === null) {
        return null;
      }
      products.push(merged);
    }
  }
  return products;
}

/**
 * Scans a selector string for adjacent `:where(A):where(B)` patterns and
 * merges them into a single `:where(AB)` (or `:where()` with the cartesian
 * product of their selector lists) when the merged form is strictly shorter.
 * Type selectors are correctly repositioned to the front of each merged
 * compound, and merges that would produce invalid compound selectors (two
 * type selectors) are skipped.
 *
 * @param  {string} selector  A minified CSS selector string.
 * @return {string}           The selector with beneficial adjacent `:where()` merges applied.
 */
function mergeAdjacentWherePseudoClasses (selector) {
  let result = selector;
  let position = 0;
  while (position < result.length) {
    const whereIndex = result.indexOf(':where(', position);
    if (whereIndex === -1) {
      break;
    }
    // Index of the '(' in the first ':where('
    const firstOpenParenthesis = whereIndex + 6;
    const firstCloseParenthesis = findMatchingParenthesis(result, firstOpenParenthesis);
    if (firstCloseParenthesis === -1) {
      break;
    }
    const adjacentStart = firstCloseParenthesis + 1;
    const adjacentWhereTag = ':where(';
    if (result.slice(adjacentStart, adjacentStart + adjacentWhereTag.length) !== adjacentWhereTag) {
      position = firstCloseParenthesis + 1;
      continue;
    }
    // Index of the '(' in the second ':where('
    const secondOpenParenthesis = adjacentStart + 6;
    const secondCloseParenthesis = findMatchingParenthesis(result, secondOpenParenthesis);
    if (secondCloseParenthesis === -1) {
      break;
    }
    const firstInnerContent = result.slice(firstOpenParenthesis + 1, firstCloseParenthesis);
    const secondInnerContent = result.slice(secondOpenParenthesis + 1, secondCloseParenthesis);
    const leftParts = splitTopLevelCommaList(firstInnerContent);
    const rightParts = splitTopLevelCommaList(secondInnerContent);
    const mergedParts = buildWhereCartesianProduct(leftParts, rightParts);
    if (mergedParts === null) {
      position = firstCloseParenthesis + 1;
      continue;
    }
    const originalFragment = result.slice(whereIndex, secondCloseParenthesis + 1);
    const mergedFragment = ':where(' + mergedParts.join(',') + ')';
    if (mergedFragment.length < originalFragment.length) {
      result = result.slice(0, whereIndex) + mergedFragment + result.slice(secondCloseParenthesis + 1);
      // Don't advance position; the merged result may be adjacent to another :where()
    } else {
      position = firstCloseParenthesis + 1;
    }
  }
  return result;
}

/**
 * Pseudo-classes that every browser has recognized for many years. Wrapping
 * one of these in `:is()` cannot protect a rule from a browser that would not
 * know how to parse it, because every browser does. Keeping the list to
 * long-established pseudo-classes means newer or vendor-specific ones continue
 * to be treated as potentially unknown.
 *
 * @type {Set<string>}
 */
const WELL_KNOWN_PSEUDO_CLASSES = new Set([
  'active',
  'any-link',
  'checked',
  'default',
  'dir',
  'disabled',
  'empty',
  'enabled',
  'first-child',
  'first-of-type',
  'focus',
  'focus-visible',
  'focus-within',
  'fullscreen',
  'hover',
  'in-range',
  'indeterminate',
  'invalid',
  'lang',
  'last-child',
  'last-of-type',
  'link',
  'not',
  'nth-child',
  'nth-last-child',
  'nth-last-of-type',
  'nth-of-type',
  'only-child',
  'only-of-type',
  'optional',
  'out-of-range',
  'placeholder-shown',
  'read-only',
  'read-write',
  'required',
  'root',
  'scope',
  'target',
  'valid',
  'visited'
]);

/**
 * The legacy pseudo-elements that browsers accept with a single colon. They
 * are tracked because pseudo-elements inside `:is()` never match (the spec
 * forbids them), so unwrapping such an `:is()` would resurrect a dead rule.
 *
 * @type {Set<string>}
 */
const LEGACY_PSEUDO_ELEMENT_NAMES = new Set([
  'after',
  'before',
  'first-letter',
  'first-line'
]);

/**
 * Functional pseudo-classes whose argument is a selector list, such as
 * `:not(.a)`. Their specificity comes from their argument rather than the
 * pseudo-class itself, so a simple token count cannot describe them.
 *
 * @type {Set<string>}
 */
const SELECTOR_ARGUMENT_PSEUDO_CLASSES = new Set([
  'is',
  'where',
  'has',
  'not',
  'matches',
  '-webkit-any',
  '-moz-any'
]);

/**
 * Functional pseudo-classes that are invalid when written without an argument,
 * such as `:nth-child` or `:nth-child()`.
 *
 * @type {Set<string>}
 */
const PSEUDO_CLASSES_REQUIRING_ARGUMENTS = new Set([
  'nth-child',
  'nth-last-child',
  'nth-last-of-type',
  'nth-of-type'
]);

/**
 * Matches a single character allowed inside a selector identifier (letters,
 * digits, hyphens, underscores).
 *
 * @type {RegExp}
 */
const IDENTIFIER_CHARACTER = /[a-zA-Z0-9_-]/;

/**
 * Matches a single ASCII letter, which is how a type selector name begins.
 *
 * @type {RegExp}
 */
const TYPE_SELECTOR_START = /[a-zA-Z]/;

/**
 * Determines whether a character code may appear in a pseudo-class or
 * pseudo-element name: an ASCII letter, or a hyphen for vendor-prefixed names.
 * Comparing codes spares the scan a one-character string for every character.
 *
 * @param  {number}  characterCode  The character code to test.
 * @return {boolean}                Whether the character can be part of a pseudo name.
 */
function isPseudoNameCharacterCode (characterCode) {
  return (
    (characterCode >= 97 && characterCode <= 122) ||
    (characterCode >= 65 && characterCode <= 90) ||
    characterCode === 45
  );
}

/**
 * Reads a pseudo-class or pseudo-element name starting at the given index and
 * returns the index right after the final name character.
 *
 * @param  {string} selector  The selector string being scanned.
 * @param  {number} start     The index of the name's first character.
 * @return {number}           The index immediately after the pseudo name.
 */
function readPseudoNameEnd (selector, start) {
  let index = start;
  while (index < selector.length && isPseudoNameCharacterCode(selector.charCodeAt(index))) {
    index++;
  }
  return index;
}

/**
 * Result of scanning one compound selector: how many simple selectors of each
 * specificity tier it holds and whether a browser could fail to recognize any
 * of them.
 *
 * @typedef  {object}  CompoundSelectorSummary
 * @property {number}  identifierCount          Number of id selectors.
 * @property {number}  classLevelCount          Number of class, attribute, and pseudo-class selectors.
 * @property {number}  typeLevelCount           Number of type selectors and pseudo-elements.
 * @property {boolean} hasPseudoElement         True when a pseudo-element is present.
 * @property {boolean} recognizable             True when every simple selector is universally recognized.
 */

/**
 * Scans a compound selector (one without combinators) and summarizes its
 * simple selectors for specificity comparison and recognizability checks.
 * Returns null when the string is not a plain compound selector, since
 * something else (a combinator, a stray character) was found inside.
 *
 * @param  {string}                       selector  The compound selector string to summarize.
 * @return {CompoundSelectorSummary|null}           The summary, or null for non-compound input.
 */
function summarizeCompoundSelector (selector) {
  if (!selector) {
    return null;
  }
  const summary = {
    identifierCount: 0,
    classLevelCount: 0,
    typeLevelCount: 0,
    hasPseudoElement: false,
    recognizable: true
  };
  let index = 0;
  let tokenCount = 0;
  while (index < selector.length) {
    const character = selector[index];
    if (tokenCount === 0 && (character === '*' || TYPE_SELECTOR_START.test(character))) {
      // The first simple selector of a compound may be a type (`div`) or universal (`*`) selector
      if (character !== '*') {
        let end = index + 1;
        while (end < selector.length && IDENTIFIER_CHARACTER.test(selector[end])) {
          end++;
        }
        index = end;
        summary.typeLevelCount++;
      } else {
        index++;
      }
      tokenCount++;
      continue;
    }
    if (character === '#' || character === '.') {
      // Id and class selectors are an identifier prefixed by '#' or '.'
      const nameStart = index + 1;
      if (nameStart >= selector.length || !IDENTIFIER_CHARACTER.test(selector[nameStart])) {
        return null;
      }
      let end = nameStart + 1;
      while (end < selector.length && IDENTIFIER_CHARACTER.test(selector[end])) {
        end++;
      }
      index = end;
      if (character === '#') {
        summary.identifierCount++;
      } else {
        summary.classLevelCount++;
      }
    } else if (character === '[') {
      // Attribute selector: well-formed input has a closing bracket
      const closeBracketIndex = findMatchingBracket(selector, index);
      if (closeBracketIndex === -1) {
        return null;
      }
      index = closeBracketIndex + 1;
      summary.classLevelCount++;
    } else if (character === ':') {
      let nameStart = index + 1;
      const isDoubleColon = selector[nameStart] === ':';
      if (isDoubleColon) {
        nameStart++;
      }
      const nameEnd = readPseudoNameEnd(selector, nameStart);
      if (nameEnd === nameStart) {
        return null;
      }
      const pseudoName = selector.slice(nameStart, nameEnd).toLowerCase();
      index = nameEnd;
      let argumentText = null;
      if (selector[index] === '(') {
        // Functional pseudo-class: skip past its balanced argument parentheses
        const closeParenthesisIndex = findMatchingParenthesis(selector, index);
        if (closeParenthesisIndex === -1) {
          return null;
        }
        argumentText = selector.slice(index + 1, closeParenthesisIndex);
        index = closeParenthesisIndex + 1;
      }
      if (isDoubleColon || LEGACY_PSEUDO_ELEMENT_NAMES.has(pseudoName)) {
        summary.hasPseudoElement = true;
        summary.recognizable = false;
        summary.typeLevelCount++;
      } else if (SELECTOR_ARGUMENT_PSEUDO_CLASSES.has(pseudoName)) {
        // Selector-argument pseudo-classes take their specificity from their
        // argument, so simple token counting cannot price them, and their
        // argument may itself contain something unknown to older browsers.
        summary.recognizable = false;
        summary.classLevelCount++;
      } else {
        summary.classLevelCount++;
        // A pseudo-class missing its required argument is invalid even though its name is well known
        const isMissingArgument = PSEUDO_CLASSES_REQUIRING_ARGUMENTS.has(pseudoName) && !argumentText?.trim();
        if (!WELL_KNOWN_PSEUDO_CLASSES.has(pseudoName) || isMissingArgument) {
          summary.recognizable = false;
        }
      }
    } else {
      return null;
    }
    tokenCount++;
  }
  if (tokenCount === 0) {
    return null;
  }
  return summary;
}

/**
 * Splits a complex selector into the compound segments between its top-level
 * combinators, treating anything inside parentheses or attribute brackets as
 * part of the current segment.
 *
 * @param  {string} selector  The selector string to split.
 * @return {Array}            The compound selector segments, combinators excluded.
 */
function splitCombinatorSegments (selector) {
  // A run of boundaries, such as the spaces around a `>`, yields empty segments
  return splitTopLevel(selector, COMPOUND_SELECTOR_BOUNDARIES).filter(Boolean);
}

/**
 * Determines whether a selector is built entirely from simple selectors every
 * browser recognizes. Combinators are fine; only the compound segments between
 * them decide. Unknown pseudo-classes and pseudo-elements fail the check,
 * because a browser that cannot parse a selector discards its whole rule,
 * while `:is()` forgiving parsing would keep the rest of the rule alive.
 *
 * @param  {string}  selector  A minified CSS selector string.
 * @return {boolean}           True when the selector is universally recognizable.
 */
function isUniversallyRecognizableSelector (selector) {
  const segments = splitCombinatorSegments(selector);
  if (!segments.length) {
    return false;
  }
  return segments.every((segment) => {
    const summary = summarizeCompoundSelector(segment);
    return summary !== null && summary.recognizable && !summary.hasPseudoElement;
  });
}

/**
 * Determines whether a selector contains a pseudo-element anywhere (double
 * colon, or a legacy single-colon pseudo-element name). Pseudo-elements are
 * invalid inside `:is()`, so an `:is()` holding one never matches, and
 * unwrapping it would wrongly bring the selector to life.
 *
 * @param  {string}  selector  The selector string to inspect.
 * @return {boolean}           True when a pseudo-element token is present.
 */
function containsPseudoElement (selector) {
  let index = selector.indexOf(':');
  while (index !== -1) {
    if (selector[index + 1] === ':') {
      return true;
    }
    const nameEnd = readPseudoNameEnd(selector, index + 1);
    const pseudoName = selector.slice(index + 1, nameEnd).toLowerCase();
    if (LEGACY_PSEUDO_ELEMENT_NAMES.has(pseudoName)) {
      return true;
    }
    index = selector.indexOf(':', nameEnd > index + 1 ? nameEnd : index + 1);
  }
  return false;
}

/**
 * Determines whether a single selector contains a top-level combinator, which
 * would make it a complex selector rather than a single compound selector.
 *
 * @param  {string}  selector  The selector string to inspect.
 * @return {boolean}           True when a top-level combinator is present.
 */
function hasTopLevelCombinator (selector) {
  return findTopLevelDelimiter(selector, COMPOUND_SELECTOR_BOUNDARIES, 0) !== -1;
}

/**
 * The characters that can start a simple selector mid-compound (id, class,
 * attribute selector, pseudo-class) or the nesting selector. Type and
 * universal selectors are excluded on purpose: they may only open a compound,
 * so `div:is(a)` cannot flatten to `diva`.
 *
 * @type {Set<string>}
 */
const SIMPLE_SELECTOR_STARTS = new Set(['#', '.', '[', ':', '&']);

/**
 * Determines whether a character sits between two selector parts, meaning an
 * `:is()` next to it is its own compound (or its own item in an argument
 * list) rather than fused with neighboring simple selectors.
 *
 * @param  {string}  character  The character to classify.
 * @return {boolean}            True when the character is a selector part boundary.
 */
function isSelectorPartBoundary (character) {
  // Combinators, whitespace, parentheses, and comma all delimit selector parts
  return isWhitespaceCharacter(character) || character === '>' || character === '+' || character === '~' || character === '(' || character === ')' || character === ',';
}

/**
 * Unwraps every single-argument `:is()` found within a selector, since such an
 * `:is()` adds neither specificity (a one-argument `:is()` takes its
 * argument's) nor matching behavior of its own. The unwrap is refused when it
 * could change what a browser applies: an `:is()` fused to neighboring
 * compound parts cannot release a complex argument (`div:is(a b)` cannot
 * become `div a b`), and an argument a browser might not recognize must stay
 * inside `:is()` whenever sibling selectors rely on its forgiving parsing.
 *
 * @param  {string}  selector             A minified CSS selector string.
 * @param  {boolean} hasSiblingSelectors  True when the rule's selector list holds other selectors besides this one.
 * @return {string}                       The selector with redundant `:is()` wrappers removed.
 */
function unwrapSingleArgumentIsFunctions (selector, hasSiblingSelectors) {
  let result = selector;
  let position = 0;
  while (position < result.length) {
    const isIndex = findNextFunctionCallOutsideStrings(result, ':is(', position);
    if (isIndex === -1) {
      break;
    }
    const openParenthesisIndex = isIndex + 3;
    const closeParenthesisIndex = findMatchingParenthesis(result, openParenthesisIndex);
    if (closeParenthesisIndex === -1) {
      break;
    }
    const content = result.slice(openParenthesisIndex + 1, closeParenthesisIndex);
    const innerSelector = content.trim();
    const parts = splitTopLevelCommaList(content);
    if (parts.length !== 1 || !innerSelector) {
      position = closeParenthesisIndex + 1;
      continue;
    }
    const characterBefore = isIndex > 0 ? result[isIndex - 1] : '';
    const characterAfter = closeParenthesisIndex + 1 < result.length ? result[closeParenthesisIndex + 1] : '';
    const fusedOnLeft = characterBefore !== '' && !isSelectorPartBoundary(characterBefore);
    const fusedOnRight = characterAfter !== '' && !isSelectorPartBoundary(characterAfter);
    if ((fusedOnLeft || fusedOnRight) && hasTopLevelCombinator(innerSelector)) {
      position = closeParenthesisIndex + 1;
      continue;
    }
    // A compound selector's simple selectors must not fuse into one another:
    // dropped `:is()` text must still start with something that can continue a
    // compound (`div:is(.a)` → `div.a`) and end before something that can
    // continue one (`:is(.a):hover` → `.a:hover`), or tokens merge wrongly
    // (`div:is(a)` cannot become `diva`)
    if (fusedOnLeft && !SIMPLE_SELECTOR_STARTS.has(innerSelector[0])) {
      position = closeParenthesisIndex + 1;
      continue;
    }
    if (fusedOnRight && !SIMPLE_SELECTOR_STARTS.has(characterAfter)) {
      position = closeParenthesisIndex + 1;
      continue;
    }
    const canUnwrap = hasSiblingSelectors ?
      isUniversallyRecognizableSelector(innerSelector) :
      !containsPseudoElement(innerSelector);
    if (!canUnwrap) {
      position = closeParenthesisIndex + 1;
      continue;
    }
    result = result.slice(0, isIndex) + innerSelector + result.slice(closeParenthesisIndex + 1);
    // Stay at isIndex so a nested :is() exposed by this unwrap is considered next
  }
  return result;
}

/**
 * Determines whether a `:is()` selector list can be decomposed into a plain
 * comma-separated selector list. `:is()` applies the highest specificity of its
 * arguments to every match, so decomposing is only equivalent when all
 * arguments share one specificity. It also parses forgivingly, so every
 * argument must additionally be a selector every browser understands.
 *
 * @param  {Array}   parts  The selector strings inside the `:is()`.
 * @return {boolean}        True when the `:is()` wrapper can be dropped.
 */
function canDecomposeIsSelector (parts) {
  if (parts.length < 2) {
    return false;
  }
  const summaries = [];
  for (const part of parts) {
    const summary = summarizeCompoundSelector(part);
    if (!summary || !summary.recognizable || summary.hasPseudoElement) {
      return false;
    }
    summaries.push(summary);
  }
  const firstSummary = summaries[0];
  return summaries.every((summary) => {
    return (
      summary.identifierCount === firstSummary.identifierCount &&
      summary.classLevelCount === firstSummary.classLevelCount &&
      summary.typeLevelCount === firstSummary.typeLevelCount
    );
  });
}

/**
 * Reads the selector list of an `:is()` that makes up the whole of a selector,
 * which is the only shape of `:is()` whose parts can be lifted out of it.
 *
 * @param  {string}     selector  A minified CSS selector string.
 * @return {Array|null}           The selectors inside the `:is()`, or null when the selector is anything more than one `:is()`.
 */
function readWholeSelectorIsParts (selector) {
  if (!selector.startsWith(':is(')) {
    return null;
  }
  // The `:is(` token opens its argument list at its fourth character
  const closingIndex = findMatchingParenthesis(selector, 3);
  if (closingIndex !== selector.length - 1) {
    return null;
  }
  return splitTopLevelCommaList(selector.slice(4, -1));
}

/**
 * Writes a bare `:is()` selector out as the selectors it stands for, when its
 * arguments can be decomposed into a plain selector list. Such a selector
 * matches exactly the elements its parts match, so the parts can stand in for
 * it wherever selectors are compared.
 *
 * @param  {string} selector  A minified CSS selector string.
 * @return {Array}            The selectors the selector stands for, or the selector alone when it cannot be decomposed.
 */
function expandDecomposableIsSelector (selector) {
  const parts = readWholeSelectorIsParts(selector.trim());
  if (!parts) {
    return [selector];
  }
  const trimmedParts = parts.map((part) => {
    return part.trim();
  });
  return canDecomposeIsSelector(trimmedParts) ? trimmedParts : [selector];
}

/**
 * @typedef  {object} StandaloneIsCompound
 * @property {string} prefix                The selector text in front of the `:is()` compound, ending with its combinator.
 * @property {Array}  parts                 The selectors inside the `:is()`.
 * @property {string} suffix                The selector text behind the `:is()` compound, starting with its combinator.
 */

/**
 * Finds the first top-level compound of a selector that is nothing but one
 * `:is()` whose arguments can be decomposed into a plain selector list, such
 * as the `:is(ol,ul)` of `nav>:is(ol,ul)`. Since each argument is a compound
 * sharing one specificity, the `:is()` matches exactly what any one of its
 * arguments would match standing in its place. An `:is()` that is the whole
 * selector is left to `processIsSelector`, which also rewrites its arguments.
 *
 * @param  {string}                    selector  A minified CSS selector string.
 * @return {StandaloneIsCompound|null}           The compound's surroundings and arguments, or null when no compound qualifies.
 */
function findDecomposableIsCompound (selector) {
  let compoundStart = 0;
  while (compoundStart <= selector.length) {
    const boundaryIndex = findTopLevelDelimiter(selector, COMPOUND_SELECTOR_BOUNDARIES, compoundStart);
    const compoundEnd = boundaryIndex === -1 ? selector.length : boundaryIndex;
    const isWholeSelector = compoundStart === 0 && compoundEnd === selector.length;
    const parts = isWholeSelector ? null : readWholeSelectorIsParts(selector.slice(compoundStart, compoundEnd));
    if (parts && canDecomposeIsSelector(parts)) {
      return {
        prefix: selector.slice(0, compoundStart),
        parts,
        suffix: selector.slice(compoundEnd)
      };
    }
    if (boundaryIndex === -1) {
      return null;
    }
    compoundStart = boundaryIndex + 1;
  }
  return null;
}

/**
 * Writes out one selector per argument of a standalone `:is()` compound, each
 * with the argument standing in place of the `:is()`.
 *
 * @param  {StandaloneIsCompound} isCompound  The compound's surroundings and arguments.
 * @return {Array}                            The selectors the compound distributes into.
 */
function writeDistributedSelectors ({ prefix, parts, suffix }) {
  return [...new Set(parts)].sort().map((part) => {
    return prefix + part + suffix;
  });
}

/**
 * Distributes the combinators around every standalone `:is()` compound of a
 * selector across its arguments, writing `nav>:is(ol,ul)` as `nav>ol,nav>ul`,
 * regardless of length. A distributed selector list can share its common
 * prefix through nesting, as `nav{>ol,>ul{...}}`, where the `:is()` cannot.
 *
 * @param  {string} selector  A minified CSS selector string.
 * @return {Array}            The distributed selectors, or the selector alone when it holds no decomposable `:is()` compound.
 */
function expandDecomposableIsCompounds (selector) {
  const isCompound = findDecomposableIsCompound(selector);
  if (!isCompound) {
    return [selector];
  }
  return writeDistributedSelectors(isCompound).flatMap(expandDecomposableIsCompounds);
}

/**
 * Distributes the combinators around a standalone `:is()` compound across its
 * arguments, writing `nav>:is(ol,ul)` as `nav>ol,nav>ul`, whenever the
 * resulting selector list is shorter. Every distributed selector repeats the
 * text around the `:is()`, so a long prefix or suffix keeps the `:is()`.
 *
 * @param  {string} selector  A minified CSS selector string.
 * @return {Array}            The distributed selectors, or the selector alone when distributing does not save bytes.
 */
function distributeDecomposableIsCompound (selector) {
  const isCompound = findDecomposableIsCompound(selector);
  if (!isCompound) {
    return [selector];
  }
  const distributedSelectors = writeDistributedSelectors(isCompound);
  if (distributedSelectors.join(',').length >= selector.length) {
    return [selector];
  }
  return distributedSelectors.flatMap(distributeDecomposableIsCompound);
}

/**
 * Processes a selector by unwrapping redundant single-argument `:is()`
 * functions within it, then — for bare `:is()` selectors (where `:is()` is the
 * entire selector) — merging `:link`+`:visited` into `:any-link`,
 * de-duplicating, sorting alphabetically, and decomposing into individual
 * selectors when the remaining parts are browser-safe and share one level of
 * specificity.
 *
 * @param  {string}  selector             A minified CSS selector string.
 * @param  {boolean} hasSiblingSelectors  True when the rule's selector list holds other selectors besides this one.
 * @return {Array}                        An array of one or more processed selector strings.
 */
function processIsSelector (selector, hasSiblingSelectors) {
  // Every rewrite below starts from an `:is(`, so a selector without one is left as it is
  if (!selector.toLowerCase().includes(':is(')) {
    return [selector];
  }
  // Replace :is(:link,:visited) and :is(:visited,:link) with :any-link
  selector = selector.replace(/:is\(:link,:visited\)/g, ':any-link');
  selector = selector.replace(/:is\(:visited,:link\)/g, ':any-link');
  selector = unwrapSingleArgumentIsFunctions(selector, hasSiblingSelectors);
  // Only process bare :is() selectors (where :is() is the entire selector)
  let parts = readWholeSelectorIsParts(selector);
  if (!parts) {
    return distributeDecomposableIsCompound(selector);
  }
  // Replace :link + :visited with :any-link
  const hasLink = parts.includes(':link');
  const hasVisited = parts.includes(':visited');
  if (hasLink && hasVisited) {
    parts = parts.filter((part) => {
      return part !== ':link' && part !== ':visited';
    });
    if (!parts.includes(':any-link')) {
      parts.push(':any-link');
    }
  }
  // De-duplicate
  parts = [...new Set(parts)];
  // Sort alphabetically
  parts.sort();
  // Unwrap :is() with a single selector
  if (parts.length === 1) {
    const onlyPart = parts[0];
    const canUnwrap = hasSiblingSelectors ?
      isUniversallyRecognizableSelector(onlyPart) :
      !containsPseudoElement(onlyPart);
    return canUnwrap ? [onlyPart] : [':is(' + onlyPart + ')'];
  }
  // Drop the :is() wrapper when the parts are equivalent as a plain selector list
  if (canDecomposeIsSelector(parts)) {
    return parts;
  }
  return [':is(' + parts.join(',') + ')'];
}

/**
 * Flattens a top-level `:is()` selector into its individual parts when the rule
 * acts as a nesting parent. A nesting parent's entire selector list is treated
 * as `:is()` when computing the specificity of its nested children, so lifting
 * the parts out of an inner `:is()` does not change specificity. The `:is()` is
 * kept when any part contains a pseudo (`:`), since such selectors may be
 * unsupported and rely on `:is()` for forgiving parsing.
 *
 * @param  {string} selector  A minified CSS selector string.
 * @return {Array}            The flattened selector parts, or the original selector.
 */
function flattenNestingParentIsSelector (selector) {
  const parts = readWholeSelectorIsParts(selector);
  if (!parts) {
    return [selector];
  }
  const hasPotentiallyUnsupportedPart = parts.some((part) => {
    return part.includes(':');
  });
  if (hasPotentiallyUnsupportedPart) {
    return [selector];
  }
  return parts;
}

/**
 * Replaces matching legacy any-functions only when multiple vendor variants
 * supply the same selector. A lone vendor-specific selector stays scoped to
 * the browsers that understand it.
 *
 * @param  {Array} selectors  Selectors with identical declarations.
 * @return {Array}            The selectors with redundant legacy forms combined.
 */
function combineLegacyAnySelectors (selectors) {
  const legacyFunctions = [':-moz-any(', ':-webkit-any(', ':matches('];
  const groups = new Map();
  const entries = selectors.map((selector) => {
    let canonical = selector;
    const variants = new Set();
    for (const functionCall of legacyFunctions) {
      let position = findNextFunctionCallOutsideStrings(canonical, functionCall, 0);
      while (position !== -1) {
        variants.add(functionCall);
        canonical = canonical.slice(0, position) + ':is(' + canonical.slice(position + functionCall.length);
        position = findNextFunctionCallOutsideStrings(canonical, functionCall, position + 4);
      }
    }
    let group = groups.get(canonical);
    if (!group) {
      group = new Set();
      groups.set(canonical, group);
    }
    const variant = variants.size === 1 ? [...variants][0] : null;
    if (variant) {
      group.add(variant);
    }
    return { selector, canonical, variant };
  });
  return [...new Set(entries.map((entry) => {
    return entry.variant && groups.get(entry.canonical).size > 1 ? entry.canonical : entry.selector;
  }))];
}

/**
 * Reports whether a selector token is the nesting selector `&`, rather than
 * an ampersand written inside a string, such as `[title="&"]`.
 *
 * @param  {object}  token  A token of a tokenized selector.
 * @return {boolean}        True when the token is the nesting selector.
 */
function isNestingSelectorToken (token) {
  return token.type === 'delim' && token.text === '&';
}

/**
 * Counts how many times a selector refers to its parent through the nesting
 * selector `&`.
 *
 * @param  {string} selector  The selector string to inspect.
 * @return {number}           The number of nesting selectors in the selector.
 */
function countNestingSelectors (selector) {
  // A nesting selector is always written as a literal ampersand, so a
  // selector without one is not tokenized at all
  if (!selector.includes('&')) {
    return 0;
  }
  return tokenizeCssValue(selector).filter(isNestingSelectorToken).length;
}

/**
 * Reports whether a selector refers to its parent through the nesting
 * selector `&` anywhere.
 *
 * @param  {string}  selector  The selector string to inspect.
 * @return {boolean}           True when the selector holds a nesting selector.
 */
function containsNestingSelector (selector) {
  return countNestingSelectors(selector) > 0;
}

/**
 * Reports whether a nested selector can select the element its parent rule
 * selects, rather than one related to it. That is the case when the subject
 * compound, the one after the final top-level combinator, holds the nesting
 * selector, as in `&:hover` or `.x &`, while `>*` or `& p` select the parent's
 * children or descendants instead.
 *
 * @param  {string}  nestedSelector  A selector nested inside a style rule.
 * @return {boolean}                 True when the selector's subject is the parent element itself.
 */
function selectsNestingParentItself (nestedSelector) {
  const compounds = splitTopLevel(nestedSelector.trim(), COMPOUND_SELECTOR_BOUNDARIES).filter(Boolean);
  return containsNestingSelector(compounds.at(-1) ?? '');
}

/**
 * Reads the subject compound of a selector, the one after its final top-level
 * combinator, which names the element the selector styles.
 *
 * @param  {string} selector  The selector string to inspect.
 * @return {string}           The subject compound, or an empty string for an empty selector.
 */
function readSubjectCompound (selector) {
  const compounds = splitTopLevel(selector.trim(), COMPOUND_SELECTOR_BOUNDARIES).filter(Boolean);
  return compounds.at(-1) ?? '';
}

/**
 * Finds the index just past a group (a functional pseudo-class argument or an
 * attribute selector) opened at the given index, or the end of the compound
 * when the group never closes.
 *
 * @param  {string} compound   The compound selector being scanned.
 * @param  {number} openIndex  The index of the opening parenthesis or bracket.
 * @return {number}            The index immediately after the group.
 */
function skipCompoundGroup (compound, openIndex) {
  let closeIndex;
  if (compound[openIndex] === '(') {
    closeIndex = findMatchingParenthesis(compound, openIndex);
  } else {
    closeIndex = findMatchingBracket(compound, openIndex);
  }
  if (closeIndex === -1) {
    return compound.length;
  }
  return closeIndex + 1;
}

/**
 * Reads the pseudo-element a selector styles, meaning the last pseudo-element
 * of its subject compound, as `before` in `p:hover::before` or `marker` in
 * `li::before::marker`. A pseudo-element inside a functional pseudo-class
 * argument, as in `:has(::before)`, is not what the selector styles.
 *
 * @param  {string}      selector  The selector string to inspect.
 * @return {string|null}           The lowercase name of the styled pseudo-element, or null when the selector styles an element.
 */
function readSubjectPseudoElement (selector) {
  const compound = readSubjectCompound(selector);
  let pseudoElement = null;
  let index = 0;
  while (index < compound.length) {
    const character = compound[index];
    if (character === '(' || character === '[') {
      index = skipCompoundGroup(compound, index);
    } else if (character === '\\') {
      index += 2;
    } else if (character === ':') {
      const isDoubleColon = compound[index + 1] === ':';
      const nameStart = index + (isDoubleColon ? 2 : 1);
      const nameEnd = readPseudoNameEnd(compound, nameStart);
      const pseudoName = compound.slice(nameStart, nameEnd).toLowerCase();
      if (isDoubleColon || LEGACY_PSEUDO_ELEMENT_NAMES.has(pseudoName)) {
        pseudoElement = pseudoName;
      }
      index = Math.max(nameEnd, index + 1);
    } else {
      index++;
    }
  }
  return pseudoElement;
}

/**
 * Writes every nesting selector `&` of a selector as the given replacement,
 * leaving any ampersand written inside a string as it is.
 *
 * @param  {string} selector     The selector string holding nesting selectors.
 * @param  {string} replacement  The text each nesting selector is replaced with.
 * @return {string}              The selector with its nesting selectors replaced.
 */
function replaceNestingSelectors (selector, replacement) {
  return tokenizeCssValue(selector)
    .map((token) => {
      return isNestingSelectorToken(token) ? replacement : token.text;
    })
    .join('');
}

/**
 * The functional pseudo-classes whose argument is a selector list that the
 * nesting selector `&` can stand in, since `&` matches exactly what the parent
 * selector list matches, with the same specificity as its most specific
 * selector, the way these pseudo-classes weigh their own arguments.
 *
 * @type {Array<string>}
 */
const NESTING_REFERENCE_PSEUDO_CLASS_CALLS = [':is(', ':where(', ':not(', ':has('];

/**
 * Finds the next functional pseudo-class whose selector list argument may
 * refer to the parent rule through `&`.
 *
 * @param  {string} selector  The selector string to scan.
 * @param  {number} start     The index to start scanning from.
 * @return {number}           The index of the next such pseudo-class, or -1 if none remains.
 */
function findNextNestingReferencePseudoClass (selector, start) {
  const indexes = NESTING_REFERENCE_PSEUDO_CLASS_CALLS.map((functionCall) => {
    return findNextFunctionCallOutsideStrings(selector, functionCall, start);
  }).filter((index) => {
    return index !== -1;
  });
  return indexes.length ? Math.min(...indexes) : -1;
}

/**
 * Replaces the copy of every parent selector found in a selector list argument
 * with a single `&`, written where the first of them was. The copies are only
 * replaced when every parent selector is among the arguments, since `&` stands
 * for the whole parent selector list.
 *
 * @param  {Array<string>} selectorArguments  The selectors of the argument list.
 * @param  {Array<string>} parentSelectors    The selectors of the parent rule.
 * @return {Array<string>}                    The argument selectors, with the parent's copies replaced by `&`.
 */
function referenceParentInArguments (selectorArguments, parentSelectors) {
  const parentPositions = parentSelectors.map((parentSelector) => {
    return selectorArguments.indexOf(parentSelector);
  });
  if (parentPositions.includes(-1)) {
    return selectorArguments;
  }
  const referencePosition = Math.min(...parentPositions);
  return selectorArguments.flatMap((selectorArgument, position) => {
    if (position === referencePosition) {
      return ['&'];
    }
    return parentPositions.includes(position) ? [] : [selectorArgument];
  });
}

/**
 * Replaces the copies of the parent selector list written inside the
 * selector list arguments of a nested selector's `:is()`, `:where()`, `:not()`,
 * and `:has()` with `&`, at any depth.
 *
 * @param  {string}        selector         The nested selector.
 * @param  {Array<string>} parentSelectors  The selectors of the parent rule.
 * @return {string}                         The selector, referring to the parent through `&`.
 */
function referenceParentInSelector (selector, parentSelectors) {
  let result = '';
  let index = 0;
  let pseudoClassIndex = findNextNestingReferencePseudoClass(selector, index);
  while (pseudoClassIndex !== -1) {
    const openIndex = selector.indexOf('(', pseudoClassIndex);
    const closeIndex = findMatchingParenthesis(selector, openIndex);
    if (closeIndex === -1) {
      break;
    }
    const selectorArguments = splitTopLevelCommaList(selector.slice(openIndex + 1, closeIndex)).map((selectorArgument) => {
      return referenceParentInSelector(selectorArgument, parentSelectors);
    });
    result += selector.slice(index, openIndex + 1) + referenceParentInArguments(selectorArguments, parentSelectors).join(',') + ')';
    index = closeIndex + 1;
    pseudoClassIndex = findNextNestingReferencePseudoClass(selector, index);
  }
  return result + selector.slice(index);
}

/**
 * Reports whether the nesting selector `&` can stand in for a copy of a parent
 * selector list. A pseudo-element never matches through `&`, and a parent
 * selector that refers to its own parent means something else once written
 * inside the nested rule. Replacing the copy has to save characters, too.
 *
 * @param  {Array<string>} parentSelectors  The selectors of the parent rule.
 * @return {boolean}                        True when `&` can replace a copy of the parent selectors.
 */
function canReferenceParentSelectors (parentSelectors) {
  const isReferable = parentSelectors.every((parentSelector) => {
    return !containsPseudoElement(parentSelector) && !containsNestingSelector(parentSelector);
  });
  return isReferable && parentSelectors.join(',').length > '&'.length;
}

/**
 * Rewrites a nested rule's minified selector list so every copy of its parent
 * rule's selector list written inside an `:is()`, `:where()`, `:not()`, or
 * `:has()` refers to the parent through the one-character `&` instead, as in
 * `.a{.b:has(.a){…}}` → `.a{.b:has(&){…}}`. The parent selector list has to be
 * one that means the same written anywhere, rather than one relative to a
 * rule of its own.
 *
 * @param  {string} selectorList        The nested rule's minified selector list.
 * @param  {string} parentSelectorList  The parent rule's minified selector list.
 * @return {string}                     The selector list, referring to the parent through `&` where it can.
 */
function referenceParentSelectorsWithNesting (selectorList, parentSelectorList) {
  const parentSelectors = splitTopLevelCommaList(parentSelectorList);
  if (!canReferenceParentSelectors(parentSelectors)) {
    return selectorList;
  }
  return splitTopLevelCommaList(selectorList).map((selector) => {
    return referenceParentInSelector(selector, parentSelectors);
  }).join(',');
}

/**
 * Matches the vendor prefix at the start of a pseudo-class or pseudo-element
 * name, such as the `-webkit-` of `-webkit-slider-thumb`.
 *
 * @type {RegExp}
 */
// A hyphen, the vendor's name, then the hyphen that ends the prefix
const VENDOR_PREFIX_PATTERN = /^-[a-z]+-/i;

/**
 * Adds the vendor prefix of every pseudo-class and pseudo-element a selector
 * names to a set, such as the `-moz-` of `::-moz-range-thumb`. A browser only
 * reads a pseudo with another vendor's prefix as an invalid selector.
 *
 * @param {string} selector  The selector string to inspect.
 * @param {Set}    prefixes  The set the lowercase vendor prefixes are added to.
 */
function collectVendorPrefixes (selector, prefixes) {
  // Every vendor-prefixed pseudo starts with a colon followed by a hyphen
  if (!selector.includes(':-')) {
    return;
  }
  const tokens = tokenizeCssValue(selector);
  for (let index = 1; index < tokens.length; index++) {
    const token = tokens[index];
    const isPseudoName = tokens[index - 1].text === ':' && (token.type === 'ident' || token.type === 'function');
    const prefixMatch = isPseudoName ? token.text.match(VENDOR_PREFIX_PATTERN) : null;
    if (prefixMatch) {
      prefixes.add(prefixMatch[0].toLowerCase());
    }
  }
}

/**
 * Memoizes the vendor prefixes of each selector string seen. A vendor prefix
 * never changes for a given selector, so each distinct selector is tokenized
 * once rather than once per pair of rules compared.
 *
 * @type {Map<string, string>}
 */
const vendorPrefixesBySelector = new Map();

/**
 * Returns the sorted vendor prefixes of a single selector, tokenizing the
 * selector only the first time it is seen.
 *
 * @param  {string} selector  The selector string to inspect.
 * @return {string}           The comma-joined, sorted vendor prefixes.
 */
function getSelectorVendorPrefixes (selector) {
  let prefixText = vendorPrefixesBySelector.get(selector);
  if (prefixText === undefined) {
    const prefixes = new Set();
    collectVendorPrefixes(selector, prefixes);
    prefixText = [...prefixes].sort().join(',');
    vendorPrefixesBySelector.set(selector, prefixText);
  }
  return prefixText;
}

/**
 * Describes which vendors' browsers a selector list is written for, as the
 * sorted vendor prefixes its pseudo-classes and pseudo-elements use. A list
 * without any vendor prefix is described by an empty string.
 *
 * @param  {Array}  selectors  The selectors of the list.
 * @return {string}            The comma-joined, sorted vendor prefixes.
 */
function describeSelectorListVendors (selectors) {
  if (selectors.length === 1) {
    return getSelectorVendorPrefixes(selectors[0]);
  }
  const prefixes = new Set();
  for (const selector of selectors) {
    const prefixText = getSelectorVendorPrefixes(selector);
    if (!prefixText) {
      continue;
    }
    for (const prefix of prefixText.split(',')) {
      prefixes.add(prefix);
    }
  }
  return [...prefixes].sort().join(',');
}

/**
 * The vendor description of each selector list seen, memoized for as long as
 * its array lives. Passes replace a rule's selectors with a new array rather
 * than changing the array in place, so a description stays valid across every
 * pass the array survives.
 *
 * @type {WeakMap<Array, string>}
 */
const vendorsBySelectorList = new WeakMap();

/**
 * Describes a selector list's vendors, describing the same list only once, so
 * comparisons that a pass runs against the same list over and over skip
 * tokenizing its selectors again.
 *
 * @param  {Array}  selectors  The selectors of the list.
 * @return {string}            The comma-joined, sorted vendor prefixes.
 */
function getSelectorListVendors (selectors) {
  let vendors = vendorsBySelectorList.get(selectors);
  if (vendors === undefined) {
    vendors = describeSelectorListVendors(selectors);
    vendorsBySelectorList.set(selectors, vendors);
  }
  return vendors;
}

/**
 * Reports whether the selectors of two rules can be combined into a single
 * selector list. A browser drops a whole rule when it cannot read one of its
 * selectors, so lists written for different vendors, such as
 * `::-moz-range-thumb` and `::-webkit-slider-thumb`, must stay apart, and
 * `:is()` cannot hold them together since it does not accept pseudo-elements.
 * The vendor variants of a legacy any-function are the exception, since they
 * combine into a single `:is()` that every browser reads.
 *
 * @param  {Array}   firstSelectors   The selectors of the first rule.
 * @param  {Array}   secondSelectors  The selectors of the second rule.
 * @return {boolean}                  True when the selectors can share one list.
 */
function canShareSelectorList (firstSelectors, secondSelectors) {
  return canShareDescribedSelectorLists(
    firstSelectors,
    getSelectorListVendors(firstSelectors),
    secondSelectors,
    getSelectorListVendors(secondSelectors)
  );
}

/**
 * Reports whether the selectors of two rules can be combined into a single
 * selector list, as `canShareSelectorList` does, for lists whose vendors were
 * already described by `describeSelectorListVendors`. A caller comparing the
 * same list against many others describes it once instead of on every check.
 *
 * @param  {Array}   firstSelectors   The selectors of the first rule.
 * @param  {string}  firstVendors     The vendor description of the first rule's selectors.
 * @param  {Array}   secondSelectors  The selectors of the second rule.
 * @param  {string}  secondVendors    The vendor description of the second rule's selectors.
 * @return {boolean}                  True when the selectors can share one list.
 */
function canShareDescribedSelectorLists (firstSelectors, firstVendors, secondSelectors, secondVendors) {
  if (firstVendors === secondVendors) {
    return true;
  }
  const combinedSelectors = combineLegacyAnySelectors([...firstSelectors, ...secondSelectors]);
  return describeSelectorListVendors(combinedSelectors) === '';
}

export {
  canShareDescribedSelectorLists,
  canShareSelectorList,
  combineLegacyAnySelectors,
  containsNestingSelector,
  containsPseudoElement,
  countNestingSelectors,
  expandDecomposableIsCompounds,
  expandDecomposableIsSelector,
  findNextFunctionCallOutsideStrings,
  flattenNestingParentIsSelector,
  getSelectorListVendors,
  hasTopLevelCombinator,
  isUniversallyRecognizableSelector,
  mergeAdjacentWherePseudoClasses,
  PSEUDO_CLASSES_REQUIRING_ARGUMENTS,
  processIsSelector,
  readSubjectPseudoElement,
  referenceParentSelectorsWithNesting,
  replaceNestingSelectors,
  selectsNestingParentItself,
  unwrapSingleArgumentIsFunctions
};
