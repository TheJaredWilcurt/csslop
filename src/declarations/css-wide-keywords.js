/**
 * @file Rewrites longhand declarations that share a CSS-wide keyword into a shorthand carrying that keyword, followed by the longhands that override it.
 */

import { minifyValue } from '../value/minify.js';

import {
  CSS_WIDE_KEYWORDS,
  expandToLeafProperties,
  getLonghandsOf,
  getOverridesOf,
  shorthandMap
} from './config.js';
import {
  collectDeclaredProperties,
  describeDeclaration
} from './lookup.js';
import { resetsPropertyDeclaredElsewhere } from './reset-hazards.js';

/**
 * Every shorthand name, in declaration order. The shorthand tables never
 * change, so the names are listed once rather than once per rule.
 *
 * @type {Array<string>}
 */
const SHORTHAND_NAMES = Object.keys(shorthandMap);

/**
 * Checks whether a group of longhands sets every leaf longhand that the
 * shorthand sets. A CSS-wide keyword may only move into the shorthand when the
 * group covers all of them, otherwise the keyword would also land on a longhand
 * the author never declared.
 *
 * @param  {string}  shorthandName  The target shorthand property name.
 * @param  {Array}   properties     The longhand property names in the group.
 * @return {boolean}                Whether the group covers the whole shorthand.
 */
function coversEveryLonghandOfShorthand (shorthandName, properties) {
  const coveredLeaves = new Set();
  for (const property of properties) {
    for (const leafProperty of expandToLeafProperties(property)) {
      coveredLeaves.add(leafProperty);
    }
  }
  return [...expandToLeafProperties(shorthandName)].every((leafProperty) => {
    return coveredLeaves.has(leafProperty);
  });
}

/**
 * Collects the declarations of a rule that set one of a shorthand's longhands,
 * in source order.
 *
 * @param  {Array}  declarations   The declarations of a single rule.
 * @param  {string} shorthandName  The shorthand whose longhands to collect.
 * @return {Array}                 The matching longhand entries, in source order.
 */
function collectLonghandEntries (declarations, shorthandName) {
  const longhands = getLonghandsOf(shorthandName);
  const entries = [];
  declarations.forEach((declaration, index) => {
    if (!declaration.property || !longhands.has(declaration.property)) {
      return;
    }
    entries.push(describeDeclaration(declaration, index));
  });
  return entries;
}

/**
 * Checks whether a group declares the same property more than once, which
 * happens when an intentional fallback was kept. Rewriting such a group would
 * drop one of the two declarations, so it is left alone.
 *
 * @param  {Array}   entries  The longhand entries of the group.
 * @return {boolean}          Whether any property appears more than once.
 */
function hasRepeatedProperty (entries) {
  const seenProperties = new Set();
  return entries.some((entry) => {
    if (seenProperties.has(entry.property)) {
      return true;
    }
    seenProperties.add(entry.property);
    return false;
  });
}

/**
 * Resolves the `!important` suffix the shorthand must carry. A group that mixes
 * important and normal longhands cannot be rewritten, because the shorthand
 * would either lose or gain priority over the longhands it replaces.
 *
 * @param  {Array}       entries  The longhand entries of the group.
 * @return {string|null}          The suffix to append, or null when the group cannot be rewritten.
 */
function resolveImportantSuffix (entries) {
  const allImportant = entries.every((entry) => {
    return entry.isImportant;
  });
  if (allImportant) {
    return '!important';
  }
  const noneImportant = entries.every((entry) => {
    return !entry.isImportant;
  });
  if (noneImportant) {
    return '';
  }
  return null;
}

/**
 * Resolves the single CSS-wide keyword shared by the longhands that use one.
 * A group with no keyword has nothing to hoist, and a group mixing different
 * keywords has no single value the shorthand could carry.
 *
 * @param  {Array}       entries  The longhand entries of the group.
 * @return {string|null}          The shared keyword, or null when there is none.
 */
function resolveSharedKeyword (entries) {
  const keywords = entries.filter((entry) => {
    return CSS_WIDE_KEYWORDS.has(entry.value.toLowerCase());
  }).map((entry) => {
    return entry.value.toLowerCase();
  });
  if (!keywords.length) {
    return null;
  }
  const isSharedByAll = keywords.every((keyword) => {
    return keyword === keywords[0];
  });
  if (!isSharedByAll) {
    return null;
  }
  return keywords[0];
}

/**
 * Checks whether a property the shorthand also resets, such as `border-image`
 * for `border`, is declared before the point where the shorthand would be
 * inserted. Inserting the shorthand there would discard that declaration.
 *
 * @param  {Array}   declarations    The declarations of a single rule.
 * @param  {string}  shorthandName   The target shorthand property name.
 * @param  {number}  insertionIndex  The index the shorthand would be inserted at.
 * @return {boolean}                 Whether an earlier declaration would be discarded.
 */
function resetsEarlierDeclaration (declarations, shorthandName, insertionIndex) {
  const resetProperties = getOverridesOf(shorthandName);
  if (!resetProperties.size) {
    return false;
  }
  return declarations.slice(0, insertionIndex).some((declaration) => {
    return resetProperties.has(declaration.property);
  });
}

/**
 * Rewrites one longhand group into a shorthand holding the shared CSS-wide
 * keyword, followed by the longhands that override it, when that is shorter
 * than the group of longhands it replaces.
 *
 * @param  {Array}      declarations        The declarations of a single rule.
 * @param  {string}     shorthandName       The target shorthand property name.
 * @param  {Set}        declaredProperties  The property names the rule currently declares.
 * @param  {object}     context             The minification context with the stylesheet's declared properties.
 * @return {Array|null}                     The rewritten declarations, or null when the rewrite does not apply.
 */
function rewriteGroupAsKeywordShorthand (declarations, shorthandName, declaredProperties, context) {
  if (declaredProperties.has(shorthandName)) {
    return null;
  }
  if (resetsPropertyDeclaredElsewhere(shorthandName, declaredProperties, context)) {
    return null;
  }

  const entries = collectLonghandEntries(declarations, shorthandName);
  if (entries.length < 2 || hasRepeatedProperty(entries)) {
    return null;
  }
  const properties = entries.map((entry) => {
    return entry.property;
  });
  if (!coversEveryLonghandOfShorthand(shorthandName, properties)) {
    return null;
  }

  const importantSuffix = resolveImportantSuffix(entries);
  const sharedKeyword = resolveSharedKeyword(entries);
  if (importantSuffix === null || !sharedKeyword) {
    return null;
  }

  const insertionIndex = entries[0].index;
  if (resetsEarlierDeclaration(declarations, shorthandName, insertionIndex)) {
    return null;
  }

  // The longhands whose value is not the shared keyword have to be restated
  // after the shorthand, because the shorthand also set them to the keyword.
  const overrideEntries = entries.filter((entry) => {
    return entry.value.toLowerCase() !== sharedKeyword;
  });
  const shorthandDeclaration = {
    type: 'declaration',
    property: shorthandName,
    value: sharedKeyword + importantSuffix,
    isAssembledShorthand: true
  };
  const rewrittenLength = [shorthandDeclaration.property + ':' + shorthandDeclaration.value, ...overrideEntries.map((entry) => {
    return entry.text;
  })].join(';').length;
  const longhandLength = entries.map((entry) => {
    return entry.text;
  }).join(';').length;
  if (rewrittenLength >= longhandLength) {
    return null;
  }

  const groupIndexes = new Set(entries.map((entry) => {
    return entry.index;
  }));
  const result = [];
  declarations.forEach((declaration, index) => {
    if (index === insertionIndex) {
      result.push(shorthandDeclaration);
      for (const entry of overrideEntries) {
        result.push(entry.declaration);
      }
      return;
    }
    if (groupIndexes.has(index)) {
      return;
    }
    result.push(declaration);
  });
  return result;
}

/**
 * Checks whether any declaration of a rule could be set to a CSS-wide keyword.
 * Every rewrite needs a longhand holding one, and a rewrite only adds the
 * keyword that was already there, so a rule without any has nothing to hoist
 * and every shorthand family can be skipped at once. A value that is not a
 * string cannot be judged here, so it is assumed to hold a keyword.
 *
 * @param  {Array}   declarations  The declarations of a single rule.
 * @return {boolean}               False when no declaration holds a CSS-wide keyword.
 */
function mayDeclareCssWideKeyword (declarations) {
  return declarations.some((declaration) => {
    if (!declaration.property) {
      return false;
    }
    if (typeof declaration.value !== 'string') {
      return true;
    }
    const value = minifyValue(declaration).replace('!important', '').trim();
    return CSS_WIDE_KEYWORDS.has(value.toLowerCase());
  });
}

/**
 * Hoists a CSS-wide keyword such as `inherit` out of a group of longhands into
 * their shorthand. A CSS-wide keyword is only valid as a declaration's whole
 * value, so `border-style:inherit;border-color:inherit;border-width:2px` cannot
 * become `border:2px inherit inherit`. It can however become `border:inherit`
 * followed by `border-width:2px`, which inherits every border property and then
 * overrides the one that differs.
 *
 * @param  {Array}  declarations  The declarations of a single rule.
 * @param  {object} context       The minification context with the stylesheet's declared properties.
 * @return {Array}                The declarations, with eligible groups rewritten.
 */
function hoistCssWideKeywordsIntoShorthands (declarations, context) {
  if (!mayDeclareCssWideKeyword(declarations)) {
    return declarations;
  }
  let result = declarations;
  // Every shorthand needs to know which properties the rule declares, so that
  // set is kept alongside the declarations and only rebuilt after a rewrite
  // actually changes them.
  let declaredProperties = collectDeclaredProperties(result);
  // Shorthands are visited in declaration order, so the widest shorthand of a
  // family is rewritten before the narrower shorthands it contains.
  for (const shorthandName of SHORTHAND_NAMES) {
    const rewritten = rewriteGroupAsKeywordShorthand(result, shorthandName, declaredProperties, context);
    if (rewritten) {
      result = rewritten;
      declaredProperties = collectDeclaredProperties(result);
    }
  }
  return result;
}

export { hoistCssWideKeywordsIntoShorthands };
