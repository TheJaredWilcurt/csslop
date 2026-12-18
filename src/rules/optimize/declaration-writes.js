/**
 * @file Describes what a declaration writes to: whether it declares a property at all, which leaf properties it can override, and whether it is flagged important.
 */

import {
  expandToLeafProperties,
  getOverridesOf
} from '../../declarations/config.js';

/**
 * The leaf properties each declared property can write to, computed on first
 * use. The shorthand tables never change, so a property always expands the same
 * way.
 *
 * @type {Map<string, Set<string>>}
 */
const overridablePropertiesByProperty = new Map();

/**
 * Expands a declared property into every leaf longhand it can write to,
 * including the extras a shorthand resets beyond its own longhands. Two
 * declarations can only override one another when these sets intersect, which
 * is what makes `margin` conflict with `margin-top` but not with `color`.
 *
 * @param  {string} property  The declared property name.
 * @return {Set}              The leaf property names the declaration writes to.
 */
function expandToOverridableProperties (property) {
  const cachedProperties = overridablePropertiesByProperty.get(property);
  if (cachedProperties) {
    return cachedProperties;
  }
  const overridableProperties = new Set(expandToLeafProperties(property));
  for (const resetProperty of getOverridesOf(property)) {
    for (const leafProperty of expandToLeafProperties(resetProperty)) {
      overridableProperties.add(leafProperty);
    }
  }
  overridablePropertiesByProperty.set(property, overridableProperties);
  return overridableProperties;
}

/**
 * Reports whether an entry of a rule's body is a declaration whose standing in
 * the cascade can be read off the property it writes. Anything else a body may
 * hold, such as a nested rule, is never shadowed by a declaration beside it.
 *
 * @param  {object}  entry  An entry of a rule's declaration list.
 * @return {boolean}        True when the entry is a property declaration.
 */
function isPropertyDeclaration (entry) {
  return entry.type === 'declaration' && Boolean(entry.property);
}

/**
 * The keyword a trailing `!` flags a declaration with.
 *
 * @type {string}
 */
const IMPORTANT_KEYWORD = 'important';

/**
 * Reports whether a character code is one of the whitespace code points a
 * JavaScript regular expression's `\s` class matches, which is what a
 * `!important` suffix may separate its pieces with.
 *
 * @param  {number}  characterCode  The UTF-16 code unit of the character.
 * @return {boolean}                True when the character is such whitespace.
 */
function isPatternWhitespace (characterCode) {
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
 * Determines whether a declaration carries a trailing `!important` flag,
 * matching the value's end from behind rather than by regular expression, so
 * the common case of an unflagged value is decided by its last character.
 *
 * @param  {object}  declaration  The AST declaration node.
 * @return {boolean}              True when the declaration is important.
 */
function isImportantDeclaration (declaration) {
  const value = declaration.value || '';
  let index = value.length;
  // A trailing !important suffix on the declaration value
  while (index > 0 && isPatternWhitespace(value.charCodeAt(index - 1))) {
    index--;
  }
  index = index - IMPORTANT_KEYWORD.length;
  if (index < 0) {
    return false;
  }
  for (let letterIndex = 0; letterIndex < IMPORTANT_KEYWORD.length; letterIndex++) {
    // Setting the case bit folds ASCII letters to lowercase
    if ((value.charCodeAt(index + letterIndex) | 32) !== IMPORTANT_KEYWORD.charCodeAt(letterIndex)) {
      return false;
    }
  }
  while (index > 0 && isPatternWhitespace(value.charCodeAt(index - 1))) {
    index--;
  }
  return index > 0 && value[index - 1] === '!';
}

/**
 * Collects every leaf property written by a list of AST entries, including the
 * declarations of nested rules and blocks.
 *
 * @param  {Array} entries              The AST entries to search.
 * @param  {Set}   [writtenProperties]  The set the names are added to.
 * @return {Set}                        The leaf property names written anywhere within the entries.
 */
function collectWrittenLeafProperties (entries, writtenProperties = new Set()) {
  for (const entry of entries) {
    if (isPropertyDeclaration(entry)) {
      for (const leafProperty of expandToOverridableProperties(entry.property)) {
        writtenProperties.add(leafProperty);
      }
    }
    if (entry.declarations) {
      collectWrittenLeafProperties(entry.declarations, writtenProperties);
    }
    if (entry.rules) {
      collectWrittenLeafProperties(entry.rules, writtenProperties);
    }
  }
  return writtenProperties;
}

/**
 * Reports whether a set holds any property of another set, walking the
 * searched set and looking each property up in the other.
 *
 * @param  {Set}     lookedUpSet  The set each property is looked up in.
 * @param  {Set}     searchedSet  The set whose properties are walked.
 * @return {boolean}              True when the sets share a property.
 */
function setHasAnyOf (lookedUpSet, searchedSet) {
  for (const property of searchedSet) {
    if (lookedUpSet.has(property)) {
      return true;
    }
  }
  return false;
}

/**
 * Reports whether two sets of written leaf properties share a property. Only a
 * shared property can make the order of two groups of rules change the cascade.
 * `all` resets every property, so it shares one with any property at all. The
 * smaller set is walked, looking each property up in the larger one.
 *
 * @param  {Set}     firstProperties   The leaf properties written by the first group.
 * @param  {Set}     secondProperties  The leaf properties written by the second group.
 * @return {boolean}                   True when the two groups write a property in common.
 */
function propertySetsOverlap (firstProperties, secondProperties) {
  if (firstProperties.has('all') || secondProperties.has('all')) {
    return firstProperties.size > 0 && secondProperties.size > 0;
  }
  if (firstProperties.size > secondProperties.size) {
    return setHasAnyOf(firstProperties, secondProperties);
  }
  return setHasAnyOf(secondProperties, firstProperties);
}

/**
 * The leaf properties written by each rule body holding nothing but
 * declarations. Passes replace a rule's declaration list rather than changing
 * it in place, and the properties a declaration writes never change, so the
 * properties stay valid for as long as the list lives, across every pass. A
 * body holding nested rules is left out, since a nested rule's own body may be
 * replaced while the list holding it stays the same.
 *
 * @type {WeakMap<Array, Set<string>>}
 */
const writtenLeafPropertiesByPlainBody = new WeakMap();

/**
 * Reports whether an AST entry is a declaration or a comment, which the
 * optimization passes never change in place, unlike a rule or block whose
 * body they may replace.
 *
 * @param  {object}  entry  The AST entry.
 * @return {boolean}        True when the entry is a declaration or a comment.
 */
function isUnchangingEntry (entry) {
  return entry.type === 'declaration' || entry.type === 'comment';
}

/**
 * Reports whether every entry of a rule body is a declaration or a comment,
 * with no nested rule or block whose own body could change.
 *
 * @param  {Array}   entries  The entries of the rule body.
 * @return {boolean}          True when the body holds no nested entries.
 */
function holdsOnlyDeclarations (entries) {
  for (const entry of entries) {
    if (!isUnchangingEntry(entry)) {
      return false;
    }
  }
  return true;
}

/**
 * Returns every leaf property a rule body writes, as
 * `collectWrittenLeafProperties` collects them, reusing the properties of a
 * body holding only declarations that was already collected. The returned set
 * may be shared, so it must not be changed.
 *
 * @param  {Array} entries  The entries of the rule body.
 * @return {Set}            The leaf property names written anywhere within the entries.
 */
function getBodyWrittenLeafProperties (entries) {
  let writtenProperties = writtenLeafPropertiesByPlainBody.get(entries);
  if (!writtenProperties) {
    writtenProperties = collectWrittenLeafProperties(entries);
    if (holdsOnlyDeclarations(entries)) {
      writtenLeafPropertiesByPlainBody.set(entries, writtenProperties);
    }
  }
  return writtenProperties;
}

/**
 * Returns every leaf property a single AST entry writes, as
 * `collectWrittenLeafProperties` collects them for a list holding only that
 * entry, without building a list and a set for a lone declaration. The
 * returned set may be shared, so it must not be changed.
 *
 * @param  {object} entry  The AST entry, such as a declaration or a whole rule.
 * @return {Set}           The leaf property names written anywhere within the entry.
 */
function getEntryWrittenLeafProperties (entry) {
  if (entry.declarations && !entry.rules) {
    return getBodyWrittenLeafProperties(entry.declarations);
  }
  if (isPropertyDeclaration(entry) && !entry.rules) {
    return expandToOverridableProperties(entry.property);
  }
  return collectWrittenLeafProperties([entry]);
}

export {
  collectWrittenLeafProperties,
  expandToOverridableProperties,
  getBodyWrittenLeafProperties,
  getEntryWrittenLeafProperties,
  holdsOnlyDeclarations,
  isImportantDeclaration,
  isPropertyDeclaration,
  isUnchangingEntry,
  propertySetsOverlap
};
