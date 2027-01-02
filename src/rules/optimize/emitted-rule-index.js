/**
 * @file Indexes the leaf properties written by each entry nesting has emitted
 *       so far, so a rule about to nest can find the emitted siblings it
 *       would cross that write any of the same properties, without walking
 *       every sibling in between.
 */

import {
  ALL_LEAF_ID,
  createLeafSet,
  getEntryWrittenLeafProperties,
  leafSetHas,
  leafSetHasAll,
  unionLeafSets
} from './declaration-writes.js';
import { boundPlainRuleSpecificity } from './reordering.js';
import {
  findFirstPositionAtLeast,
  insertSortedIndex
} from './sorted-indexes.js';

/**
 * The leaf id of the property that resets every other property, so writing it
 * contests any property at all.
 *
 * @type {number}
 */
const ALL_PROPERTIES = ALL_LEAF_ID;

/**
 * Adds every index of an ascending list that comes after a bound to a set.
 *
 * @param {Set<number>}   indexes          The set the indexes are added to.
 * @param {Array<number>} [sortedIndexes]  The ascending indexes, or undefined for none.
 * @param {number}        afterIndex       The exclusive lower bound.
 */
function addIndexesAfter (indexes, sortedIndexes, afterIndex) {
  if (!sortedIndexes) {
    return;
  }
  for (let position = findFirstPositionAtLeast(sortedIndexes, afterIndex + 1); position < sortedIndexes.length; position++) {
    indexes.add(sortedIndexes[position]);
  }
}

/**
 * Creates the index of the entries nesting emits. The emitted list only ever
 * grows at its end, and afterwards an emitted rule only ever changes by
 * gaining nested rules, which the index is told about, so what each entry
 * writes is only read from its body once. Most lists never need checking at
 * all, so entries are only indexed once a check needs them, catching up with
 * every entry emitted since the last check.
 *
 * Two sets of written properties overlap, as `propertySetsOverlap` decides,
 * when they share a property, or when either holds `all` and both hold any
 * property at all, so the index lists the writers of each property, and every
 * entry writing anything.
 *
 * @param  {Array}  emittedEntries  The list nesting emits entries to, which the index reads as it grows.
 * @return {object}                 The index's `addNestedRuleWrites`, `findOverlappingIndexesAfter`, and `getBounds` functions.
 */
function createEmittedRuleIndex (emittedEntries) {
  const writtenPropertiesByIndex = [];
  const writerIndexesByProperty = new Map();
  const writingIndexes = [];
  const boundsByIndex = new Map();
  let indexedCount = 0;

  function addWriter (property, index) {
    let writerIndexes = writerIndexesByProperty.get(property);
    if (!writerIndexes) {
      writerIndexes = [];
      writerIndexesByProperty.set(property, writerIndexes);
    }
    insertSortedIndex(writerIndexes, index);
  }

  function indexEntry (entry, index) {
    // Comments never contest a property
    if (entry.type === 'comment') {
      return;
    }
    const writtenProperties = getEntryWrittenLeafProperties(entry);
    writtenPropertiesByIndex[index] = writtenProperties;
    if (writtenProperties.length) {
      insertSortedIndex(writingIndexes, index);
    }
    for (const property of writtenProperties) {
      addWriter(property, index);
    }
  }

  function indexNewEntries () {
    while (indexedCount < emittedEntries.length) {
      indexEntry(emittedEntries[indexedCount], indexedCount);
      indexedCount++;
    }
  }

  function addNestedRuleWrites (parentIndex, nestedRule) {
    // A rule's bounds take in the rules nested in it
    boundsByIndex.delete(parentIndex);
    // A parent not indexed yet is read as it is once it is indexed
    if (parentIndex >= indexedCount) {
      return;
    }
    const parentProperties = writtenPropertiesByIndex[parentIndex];
    const addedProperties = [...getEntryWrittenLeafProperties(nestedRule)].filter((property) => {
      return !leafSetHas(parentProperties, property);
    });
    if (!addedProperties.length) {
      return;
    }
    if (!parentProperties.length) {
      insertSortedIndex(writingIndexes, parentIndex);
    }
    // The sets may be shared with other lookups, so they are never changed in place
    writtenPropertiesByIndex[parentIndex] = unionLeafSets(parentProperties, createLeafSet(addedProperties));
    for (const property of addedProperties) {
      addWriter(property, parentIndex);
    }
  }

  function findOverlappingIndexesAfter (properties, afterIndex) {
    const overlappingIndexes = new Set();
    if (!properties.length) {
      return overlappingIndexes;
    }
    indexNewEntries();
    if (leafSetHasAll(properties)) {
      addIndexesAfter(overlappingIndexes, writingIndexes, afterIndex);
      return overlappingIndexes;
    }
    for (const property of properties) {
      addIndexesAfter(overlappingIndexes, writerIndexesByProperty.get(property), afterIndex);
    }
    addIndexesAfter(overlappingIndexes, writerIndexesByProperty.get(ALL_PROPERTIES), afterIndex);
    return overlappingIndexes;
  }

  function getBounds (index) {
    let bounds = boundsByIndex.get(index);
    if (bounds === undefined) {
      bounds = boundPlainRuleSpecificity(emittedEntries[index]);
      boundsByIndex.set(index, bounds);
    }
    return bounds;
  }

  return {
    addNestedRuleWrites,
    findOverlappingIndexesAfter,
    getBounds
  };
}

export { createEmittedRuleIndex };
