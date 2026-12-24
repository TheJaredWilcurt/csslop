/**
 * @file Copies AST entries, so passes can rewrite a copy without touching the
 *       rules it came from.
 */

import {
  holdsOnlyDeclarations,
  isUnchangingEntry
} from './declaration-writes.js';

/**
 * Reports whether a field of an AST entry holds a value the optimization
 * passes never change in place, so a copy of the entry can share it. Passes
 * replace a rule's selector list and declaration list with new arrays rather
 * than changing them, but a declaration list holding nested rules is still
 * copied, since a nested rule's own body may be replaced.
 *
 * @param  {string}                                  key    The name of the field.
 * @param  {object|Array|string|number|boolean|null} value  The value the field holds.
 * @return {boolean}                                        True when the value can be shared.
 */
function isShareableField (key, value) {
  if (key === 'selectors') {
    return true;
  }
  return key === 'declarations' && Array.isArray(value) && holdsOnlyDeclarations(value);
}

/**
 * Copies an AST entry, or any array or plain object within one, so that
 * passes can mutate the copy without touching the original. The AST is plain
 * data that never refers to the same object twice, which lets a direct walk
 * over its fields stand in for the far slower general purpose
 * `structuredClone`.
 *
 * Only what a pass might change is copied. Declarations, comments, selector
 * lists, and declaration lists without nested rules are shared with the
 * original, which spares copying most of the tree, and lets everything
 * memoized for those arrays keep applying to the copy.
 *
 * @param  {object|Array|string|number|boolean|null} value  The AST value to copy.
 * @return {object|Array|string|number|boolean|null}        A copy of the value.
 */
function cloneSyntaxTree (value) {
  if (Array.isArray(value)) {
    const copy = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      copy[i] = cloneSyntaxTree(value[i]);
    }
    return copy;
  }
  if (value === null || typeof value !== 'object' || isUnchangingEntry(value)) {
    return value;
  }
  const copy = {};
  for (const key in value) {
    const field = value[key];
    copy[key] = isShareableField(key, field) ? field : cloneSyntaxTree(field);
  }
  return copy;
}

/**
 * Reports whether two lists hold the very same entries in the same order. A
 * pass that writes every change it makes as a new list entry, rather than
 * rewriting an entry in place, has changed nothing when the list it returns
 * holds the same entries as the list it was handed.
 *
 * @param  {Array}   first   The first list of AST entries.
 * @param  {Array}   second  The second list of AST entries.
 * @return {boolean}         True when both lists hold the same entries.
 */
function holdsSameEntries (first, second) {
  if (first === second) {
    return true;
  }
  if (first.length !== second.length) {
    return false;
  }
  return first.every((entry, index) => {
    return entry === second[index];
  });
}

export {
  cloneSyntaxTree,
  holdsSameEntries
};
