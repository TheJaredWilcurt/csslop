/**
 * @file Builds the lookups that passes moving rules among their siblings share:
 * which siblings could nest under a parent selector, and which siblings a rule
 * could not move across.
 */

import {
  createWriteIndex,
  createWrittenPropertiesCache
} from './reordering.js';
import { createSelectorPrefixIndex } from './selector-prefix-index.js';

/**
 * Builds the lookups for one list of sibling entries. The entries must not be
 * mutated or reordered while the lookups are in use, other than by moving one
 * entry to an earlier index and then calling `moveEntryEarlier`, which brings
 * the lookups up to date with the reordered siblings, reusing the same
 * `getWrittenProperties` cache since the rules themselves are unchanged.
 *
 * @param  {Array}                 entries                 The sibling AST entries.
 * @param  {function(object): Set} [getWrittenProperties]  Returns the properties a rule writes.
 * @param  {Set<string>|null}      [queriedParents]        The only parent selectors `findNestingCandidates` will be asked about, or null when any may be.
 * @return {object}                                        The `findNestingCandidates` parent lookup, the `writeIndex` of the siblings, and `moveEntryEarlier`, which takes the index an entry moved from and the earlier index it moved to.
 */
function createSiblingIndex (entries, getWrittenProperties = createWrittenPropertiesCache(), queriedParents = null) {
  const prefixIndex = createSelectorPrefixIndex(entries, queriedParents);
  const siblingIndex = {
    findNestingCandidates: prefixIndex.findNestingCandidates,
    moveEntryEarlier: function (fromIndex, toIndex) {
      prefixIndex.moveEntryEarlier(fromIndex, toIndex);
      siblingIndex.writeIndex = createWriteIndex(entries, getWrittenProperties);
    },
    writeIndex: createWriteIndex(entries, getWrittenProperties)
  };
  return siblingIndex;
}

export {
  createSiblingIndex
};
