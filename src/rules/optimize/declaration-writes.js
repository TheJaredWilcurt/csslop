/**
 * @file Describes what a declaration writes to: whether it declares a property at all, which leaf properties it can override, and whether it is flagged important.
 */

import {
  expandToLeafProperties,
  getOverridesOf
} from '../../declarations/config.js';
import {
  isCustomProperty,
  isWhitespaceCharacterCode
} from '../../utilities.js';

/**
 * A set of leaf properties is held as a sorted `Int32Array` of leaf property
 * ids, rather than as a `Set` of names. Every leaf property name is given a
 * small integer id the first time it is seen during a stylesheet, so asking
 * whether two sets share a property walks two short arrays of integers, and
 * the sets can be handed to WebAssembly as they are. A set is shared by
 * everything that asks about the same declarations, so it is never changed.
 *
 * `all` resets every property, and always has the id 0, so a set holding it
 * starts with it.
 *
 * @type {number}
 */
const ALL_LEAF_ID = 0;

/**
 * The set holding no leaf property.
 *
 * @type {Int32Array}
 */
const EMPTY_LEAF_SET = new Int32Array(0);

/**
 * The id of each leaf property name seen during the current stylesheet.
 *
 * @type {Map<string, number>}
 */
let leafIdsByName = new Map();

/**
 * The name of each leaf property id, by id.
 *
 * @type {Array<string>}
 */
let leafNamesById = [];

/**
 * Whether each leaf property id names a custom property, by id.
 *
 * @type {Array<boolean>}
 */
let customLeafFlagsById = [];

/**
 * The leaf properties each declared property can write to, computed on first
 * use during the current stylesheet. The shorthand tables never change, so a
 * property always expands the same way.
 *
 * @type {Map<string, Int32Array>}
 */
let overridablePropertiesByProperty = new Map();

/**
 * Returns the id of a leaf property name, giving it the next id the first
 * time it is seen.
 *
 * @param  {string} leafProperty  The leaf property name.
 * @return {number}               The leaf property's id.
 */
function internLeafProperty (leafProperty) {
  let leafId = leafIdsByName.get(leafProperty);
  if (leafId === undefined) {
    leafId = leafNamesById.length;
    leafIdsByName.set(leafProperty, leafId);
    leafNamesById.push(leafProperty);
    customLeafFlagsById.push(isCustomProperty(leafProperty));
  }
  return leafId;
}

/**
 * Reports whether a leaf property id names a custom property.
 *
 * @param  {number}  leafId  The leaf property's id.
 * @return {boolean}         True for a custom property, such as `--gap`.
 */
function isCustomLeafProperty (leafId) {
  return customLeafFlagsById[leafId];
}

/**
 * Forgets every leaf property id and everything built from them. The minifier
 * calls this around each stylesheet, so the ids do not outlive the pass that
 * gave them, and neither does any set of them.
 */
function clearLeafPropertyIds () {
  leafIdsByName = new Map();
  leafNamesById = [];
  customLeafFlagsById = [];
  overridablePropertiesByProperty = new Map();
  writtenLeafPropertiesByPlainBody = new WeakMap();
  internLeafProperty('all');
}

/**
 * The stamp each leaf id was last collected under, so a set is collected
 * without duplicates and without a `Set` to look each id up in.
 *
 * @type {Int32Array}
 */
let collectedStamps = new Int32Array(256);
let collectionStamp = 0;
const collectedIds = [];

/**
 * Starts collecting a new set of leaf ids. Collections do not nest.
 */
function startLeafCollection () {
  collectionStamp++;
  // A stamp that would wrap around starts the stamps over
  if (collectionStamp === 0x3FFFFFFF) {
    collectedStamps.fill(0);
    collectionStamp = 1;
  }
  collectedIds.length = 0;
}

/**
 * Adds every id of a set to the collection.
 *
 * @param {Int32Array} leafSet  The ids to add.
 */
function collectLeafSet (leafSet) {
  for (let index = 0; index < leafSet.length; index++) {
    const leafId = leafSet[index];
    if (leafId >= collectedStamps.length) {
      const grownStamps = new Int32Array(Math.max(leafId + 1, collectedStamps.length * 2));
      grownStamps.set(collectedStamps);
      collectedStamps = grownStamps;
    }
    if (collectedStamps[leafId] !== collectionStamp) {
      collectedStamps[leafId] = collectionStamp;
      collectedIds.push(leafId);
    }
  }
}

/**
 * Finishes the collection as a sorted set.
 *
 * @return {Int32Array} The collected leaf ids, sorted.
 */
function finishLeafCollection () {
  const count = collectedIds.length;
  if (!count) {
    return EMPTY_LEAF_SET;
  }
  const leafSet = new Int32Array(count);
  for (let index = 0; index < count; index++) {
    leafSet[index] = collectedIds[index];
  }
  return count > 1 ? leafSet.sort() : leafSet;
}

/**
 * Builds a set from leaf property ids in any order, holding each once.
 *
 * @param  {Iterable<number>} leafIds  The leaf property ids.
 * @return {Int32Array}                The sorted set.
 */
function createLeafSet (leafIds) {
  const sorted = Int32Array.from(new Set(leafIds)).sort();
  return sorted.length ? sorted : EMPTY_LEAF_SET;
}

/**
 * Reports whether a set holds a leaf property id.
 *
 * @param  {Int32Array} leafSet  The sorted set.
 * @param  {number}     leafId   The leaf property id.
 * @return {boolean}             True when the set holds the id.
 */
function leafSetHas (leafSet, leafId) {
  let low = 0;
  let high = leafSet.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const middleId = leafSet[middle];
    if (middleId === leafId) {
      return true;
    }
    if (middleId < leafId) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return false;
}

/**
 * Reports whether a set holds `all`, which is always its first id.
 *
 * @param  {Int32Array} leafSet  The sorted set.
 * @return {boolean}             True when the set writes `all`.
 */
function leafSetHasAll (leafSet) {
  return leafSet.length > 0 && leafSet[0] === ALL_LEAF_ID;
}

/**
 * Combines two sets into the set of every id either holds.
 *
 * @param  {Int32Array} first   The first sorted set.
 * @param  {Int32Array} second  The second sorted set.
 * @return {Int32Array}         The sorted union.
 */
function unionLeafSets (first, second) {
  if (!second.length) {
    return first;
  }
  if (!first.length) {
    return second;
  }
  const union = new Int32Array(first.length + second.length);
  let firstIndex = 0;
  let secondIndex = 0;
  let count = 0;
  while (firstIndex < first.length && secondIndex < second.length) {
    const firstId = first[firstIndex];
    const secondId = second[secondIndex];
    if (firstId <= secondId) {
      union[count++] = firstId;
      firstIndex++;
      if (firstId === secondId) {
        secondIndex++;
      }
    } else {
      union[count++] = secondId;
      secondIndex++;
    }
  }
  while (firstIndex < first.length) {
    union[count++] = first[firstIndex++];
  }
  while (secondIndex < second.length) {
    union[count++] = second[secondIndex++];
  }
  return union.subarray(0, count);
}

/**
 * Expands a declared property into every leaf longhand it can write to,
 * including the extras a shorthand resets beyond its own longhands. Two
 * declarations can only override one another when these sets intersect, which
 * is what makes `margin` conflict with `margin-top` but not with `color`.
 *
 * @param  {string}     property  The declared property name.
 * @return {Int32Array}           The sorted ids of the leaf properties the declaration writes to.
 */
function expandToOverridableProperties (property) {
  const cachedProperties = overridablePropertiesByProperty.get(property);
  if (cachedProperties) {
    return cachedProperties;
  }
  const leafIds = [];
  for (const leafProperty of expandToLeafProperties(property)) {
    leafIds.push(internLeafProperty(leafProperty));
  }
  for (const resetProperty of getOverridesOf(property)) {
    for (const leafProperty of expandToLeafProperties(resetProperty)) {
      leafIds.push(internLeafProperty(leafProperty));
    }
  }
  const overridableProperties = createLeafSet(leafIds);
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
  while (index > 0 && isWhitespaceCharacterCode(value.charCodeAt(index - 1))) {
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
  while (index > 0 && isWhitespaceCharacterCode(value.charCodeAt(index - 1))) {
    index--;
  }
  return index > 0 && value[index - 1] === '!';
}

/**
 * Adds every leaf property written by a list of AST entries to the collection,
 * including the declarations of nested rules and blocks.
 *
 * @param {Array} entries  The AST entries to search.
 */
function collectEntryWrites (entries) {
  for (const entry of entries) {
    if (isPropertyDeclaration(entry)) {
      collectLeafSet(expandToOverridableProperties(entry.property));
    }
    if (entry.declarations) {
      collectEntryWrites(entry.declarations);
    }
    if (entry.rules) {
      collectEntryWrites(entry.rules);
    }
  }
}

/**
 * Collects every leaf property written by a list of AST entries, including the
 * declarations of nested rules and blocks.
 *
 * @param  {Array}      entries  The AST entries to search.
 * @return {Int32Array}          The sorted ids of the leaf properties written anywhere within the entries.
 */
function collectWrittenLeafProperties (entries) {
  startLeafCollection();
  collectEntryWrites(entries);
  return finishLeafCollection();
}

/**
 * Reports whether two sets of written leaf properties share a property. Only a
 * shared property can make the order of two groups of rules change the cascade.
 * `all` resets every property, so it shares one with any property at all.
 * Both sets are sorted, so they are walked side by side.
 *
 * @param  {Int32Array} firstProperties   The leaf properties written by the first group.
 * @param  {Int32Array} secondProperties  The leaf properties written by the second group.
 * @return {boolean}                      True when the two groups write a property in common.
 */
function propertySetsOverlap (firstProperties, secondProperties) {
  const firstLength = firstProperties.length;
  const secondLength = secondProperties.length;
  if (!firstLength || !secondLength) {
    return false;
  }
  if (firstProperties[0] === ALL_LEAF_ID || secondProperties[0] === ALL_LEAF_ID) {
    return true;
  }
  let firstIndex = 0;
  let secondIndex = 0;
  while (firstIndex < firstLength && secondIndex < secondLength) {
    const firstId = firstProperties[firstIndex];
    const secondId = secondProperties[secondIndex];
    if (firstId === secondId) {
      return true;
    }
    if (firstId < secondId) {
      firstIndex++;
    } else {
      secondIndex++;
    }
  }
  return false;
}

/**
 * A growing set of leaf properties, for a pass that adds the writes of entry
 * after entry while asking whether the next entry overlaps them.
 */
class LeafAccumulator {
  constructor () {
    this.leafIds = new Set();
  }

  /**
   * Adds every id of a sorted set.
   *
   * @param {Int32Array} leafSet  The leaf ids to add.
   */
  add (leafSet) {
    for (let index = 0; index < leafSet.length; index++) {
      this.leafIds.add(leafSet[index]);
    }
  }

  /**
   * Reports whether a sorted set shares a property with the accumulated ones,
   * the way `propertySetsOverlap` decides.
   *
   * @param  {Int32Array} leafSet  The sorted set.
   * @return {boolean}             True when the sets share a property.
   */
  overlaps (leafSet) {
    const { leafIds } = this;
    if (!leafSet.length || !leafIds.size) {
      return false;
    }
    if (leafSet[0] === ALL_LEAF_ID || leafIds.has(ALL_LEAF_ID)) {
      return true;
    }
    for (let index = 0; index < leafSet.length; index++) {
      if (leafIds.has(leafSet[index])) {
        return true;
      }
    }
    return false;
  }
}

/**
 * Creates a growing set of leaf properties.
 *
 * @return {LeafAccumulator} The empty set, with `add` and `overlaps`.
 */
function createLeafAccumulator () {
  return new LeafAccumulator();
}

/**
 * The leaf properties written by each rule body holding nothing but
 * declarations. Passes replace a rule's declaration list rather than changing
 * it in place, and the properties a declaration writes never change, so the
 * properties stay valid for as long as the list lives, across every pass. A
 * body holding nested rules is left out, since a nested rule's own body may be
 * replaced while the list holding it stays the same.
 *
 * @type {WeakMap<Array, Int32Array>}
 */
let writtenLeafPropertiesByPlainBody;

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
 * @param  {Array}      entries  The entries of the rule body.
 * @return {Int32Array}          The sorted ids of the leaf properties written anywhere within the entries.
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
 * @param  {object}     entry  The AST entry, such as a declaration or a whole rule.
 * @return {Int32Array}        The sorted ids of the leaf properties written anywhere within the entry.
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

// Every stylesheet starts from the same ids, with `all` as id 0
clearLeafPropertyIds();

export {
  ALL_LEAF_ID,
  clearLeafPropertyIds,
  collectWrittenLeafProperties,
  createLeafAccumulator,
  createLeafSet,
  EMPTY_LEAF_SET,
  expandToOverridableProperties,
  getBodyWrittenLeafProperties,
  getEntryWrittenLeafProperties,
  holdsOnlyDeclarations,
  isCustomLeafProperty,
  isImportantDeclaration,
  isPropertyDeclaration,
  isUnchangingEntry,
  leafSetHas,
  leafSetHasAll,
  propertySetsOverlap,
  unionLeafSets
};
