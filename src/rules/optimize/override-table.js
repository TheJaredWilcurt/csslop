/**
 * @file The flat tables behind the override index, held in the heap arena.
 *
 *       Each leaf property has a record of four words: the index of its
 *       block of doubles, how many entries the block holds, how many it has
 *       room for, and the epoch of the index the entries belong to. A block
 *       holds the positions of its entries, followed by their specificities.
 *       The records of every leaf id sit side by side in one table, so a
 *       record is found by the leaf id alone.
 *
 *       Only one override index is in use at a time, so every index shares
 *       the one table. Each index starts a new epoch, and a record left over
 *       from an earlier epoch reads as holding nothing. The blocks of the
 *       earlier index are kept in free lists by size, for the next index to
 *       reuse, so the arena only ever holds the blocks of one index.
 *
 *       A rule's write profile is held in the arena too: the ids of the leaf
 *       properties it writes, as words, and the strongest specificity each is
 *       written with, as doubles.
 *
 *       The functions that only read the tables, `hasStrongerEntryAfter` and
 *       `profileBlocksRelocation`, are also compiled to WebAssembly, which
 *       reads the same arena. Every index they read is a whole number within
 *       the arena.
 */

import {
  allocateWords,
  heap
} from './heap.js';

const RECORD_WORDS = 4;
const MINIMUM_CAPACITY = 4;

/**
 * The table of records, by leaf id, and how many leaf ids it has room for.
 */
let recordTable = 0;
let recordTableLeafCount = 0;

/**
 * The record of the writes to any property at all.
 */
let anyRecord = -1;

/**
 * The epoch of the index in use.
 */
let currentEpoch = 0;

/**
 * The blocks of earlier indexes, free to reuse, by the base 2 logarithm of
 * their capacity, and the blocks the index in use holds.
 */
let freeBlocksBySize = [];
let liveBlocks = [];

/**
 * Forgets every table, along with the arena they were in. The minifier calls
 * this whenever it resets the arena.
 */
function resetOverrideTables () {
  recordTable = 0;
  recordTableLeafCount = 0;
  anyRecord = -1;
  currentEpoch = 0;
  freeBlocksBySize = [];
  liveBlocks = [];
}

/**
 * Starts the tables of a new override index. The blocks of the index before
 * it are freed, since only one index is ever in use.
 *
 * @return {number} The new index's epoch.
 */
function beginOverrideTable () {
  for (let index = 0; index < liveBlocks.length; index += 2) {
    freeBlock(liveBlocks[index], liveBlocks[index + 1]);
  }
  liveBlocks = [];
  if (anyRecord < 0) {
    anyRecord = allocateWords(RECORD_WORDS);
    heap.int32[anyRecord + 3] = -1;
  }
  currentEpoch++;
  return currentEpoch;
}

/**
 * Reports whether an epoch is still the one in use, which it stops being once
 * another override index begins.
 *
 * @param  {number}  epoch  The epoch of an override index.
 * @return {boolean}        True while the index may still be used.
 */
function isCurrentEpoch (epoch) {
  return epoch === currentEpoch;
}

/**
 * Returns the size class of a block's capacity, which is a power of two.
 *
 * @param  {number} capacity  How many entries the block has room for.
 * @return {number}           The base 2 logarithm of the capacity.
 */
function getSizeClass (capacity) {
  return Math.log2(capacity);
}

/**
 * Takes a block with room for a number of entries, reusing a free one when
 * there is one.
 *
 * @param  {number} capacity  How many entries the block needs room for, a power of two.
 * @return {number}           The index of the block's first double.
 */
function takeBlock (capacity) {
  const freeBlocks = freeBlocksBySize[getSizeClass(capacity)];
  const block = freeBlocks?.length ? freeBlocks.pop() : allocateWords(capacity * 4) / 2;
  liveBlocks.push(block, capacity);
  return block;
}

/**
 * Returns a block to the free lists.
 *
 * @param {number} block     The index of the block's first double.
 * @param {number} capacity  How many entries the block has room for.
 */
function freeBlock (block, capacity) {
  const sizeClass = getSizeClass(capacity);
  if (!freeBlocksBySize[sizeClass]) {
    freeBlocksBySize[sizeClass] = [];
  }
  freeBlocksBySize[sizeClass].push(block);
}

/**
 * Returns the record of a leaf property in the index in use, making room for
 * it in the table, and clearing it when it was last written in another epoch.
 *
 * @param  {number} leafId  The leaf property's id.
 * @return {number}         The word index of the record.
 */
function claimLeafRecord (leafId) {
  if (leafId >= recordTableLeafCount) {
    const grownLeafCount = Math.max(leafId + 1, recordTableLeafCount * 2, 64);
    const grownTable = allocateWords(grownLeafCount * RECORD_WORDS);
    const { int32 } = heap;
    int32.copyWithin(grownTable, recordTable, recordTable + recordTableLeafCount * RECORD_WORDS);
    // A record no index has written holds an epoch no index has
    for (let record = grownTable + recordTableLeafCount * RECORD_WORDS; record < grownTable + grownLeafCount * RECORD_WORDS; record += RECORD_WORDS) {
      int32[record + 3] = -1;
    }
    recordTable = grownTable;
    recordTableLeafCount = grownLeafCount;
  }
  return claimRecord(recordTable + leafId * RECORD_WORDS);
}

/**
 * Clears a record when it was last written in another epoch.
 *
 * @param  {number} record  The word index of the record.
 * @return {number}         The same record.
 */
function claimRecord (record) {
  const { int32 } = heap;
  if (int32[record + 3] !== currentEpoch) {
    int32[record] = 0;
    int32[record + 1] = 0;
    int32[record + 2] = 0;
    int32[record + 3] = currentEpoch;
  }
  return record;
}

/**
 * Records that a property is written at a position with a given specificity.
 * Entries are appended in increasing position order, and each new entry
 * discards the earlier ones it dominates, since a declaration that is both
 * later and at least as specific blocks everything a weaker, earlier one
 * would. The entries left have strictly decreasing specificities.
 *
 * @param {number} record       The word index of the property's record, claimed for the index in use.
 * @param {number} position     The slot the writing rule occupies.
 * @param {number} specificity  The specificity the declaration applies with.
 */
function addEntry (record, position, specificity) {
  let block = heap.int32[record];
  let count = heap.int32[record + 1];
  let capacity = heap.int32[record + 2];
  while (count && heap.float64[block + capacity + count - 1] <= specificity) {
    count--;
  }
  if (count === capacity) {
    const grownCapacity = Math.max(MINIMUM_CAPACITY, capacity * 2);
    const grownBlock = takeBlock(grownCapacity);
    const { float64 } = heap;
    float64.copyWithin(grownBlock, block, block + count);
    float64.copyWithin(grownBlock + grownCapacity, block + capacity, block + capacity + count);
    // The smaller block is freed with the rest of the index's blocks
    block = grownBlock;
    capacity = grownCapacity;
    heap.int32[record] = block;
    heap.int32[record + 2] = capacity;
  }
  heap.float64[block + count] = position;
  heap.float64[block + capacity + count] = specificity;
  heap.int32[record + 1] = count + 1;
}

/**
 * Records that a leaf property is written at a position with a specificity.
 *
 * @param {number} leafId       The leaf property's id.
 * @param {number} position     The slot the writing rule occupies.
 * @param {number} specificity  The specificity the declaration applies with.
 */
function addLeafEntry (leafId, position, specificity) {
  addEntry(claimLeafRecord(leafId), position, specificity);
}

/**
 * Records that something is written at a position with a specificity.
 *
 * @param {number} position     The slot the writing rule occupies.
 * @param {number} specificity  The strongest specificity anything in the rule is written with.
 */
function addAnyEntry (position, specificity) {
  addEntry(claimRecord(anyRecord), position, specificity);
}

/**
 * Whether some rule after a position writes to a property with at least a
 * given specificity, and could therefore win the cascade against it. The
 * specificities of the entries decrease as their positions grow, so the first
 * entry past the position is the strongest one past it. A record written in
 * another epoch holds nothing for the index in use.
 *
 * @param  {number}  record       The word index of the property's record.
 * @param  {number}  epoch        The epoch of the index in use.
 * @param  {number}  position     The position to search after.
 * @param  {number}  specificity  The specificity to compare against.
 * @return {boolean}              True when a later rule could override the property.
 */
function hasStrongerEntryAfter (record, epoch, position, specificity) {
  if (heap.int32[record + 3] !== epoch) {
    return false;
  }
  const count = heap.int32[record + 1];
  const block = heap.int32[record];
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (heap.float64[block + middle] > position) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low < count && heap.float64[block + heap.int32[record + 2] + low] >= specificity;
}

/**
 * Whether moving a rule's declarations past everything indexed after a
 * position would change which declaration wins the cascade. Only a rule that
 * is strictly less specific is guaranteed to lose either way, so anything of
 * equal or greater specificity that writes to the same properties blocks the
 * move. A standard property loses to a later `all`, and `all` loses to a
 * later write of anything.
 *
 * @param  {number}  leafIds                 The word index of the moving rule's leaf ids.
 * @param  {number}  leafCount               How many leaf ids the moving rule writes.
 * @param  {number}  table                   The word index of the table of records, by leaf id.
 * @param  {number}  tableLeafCount          How many leaf ids the table has records for.
 * @param  {number}  writesToAnyRecord       The word index of the record of writes to any property.
 * @param  {number}  epoch                   The epoch of the index in use.
 * @param  {number}  afterPosition           The position the declarations would move across.
 * @param  {number}  specificity             The weakest specificity the moving rule applies with.
 * @param  {boolean} writesStandardProperty  Whether the moving rule writes a property other than a custom property.
 * @param  {boolean} writesAll               Whether the moving rule writes `all`.
 * @return {boolean}                         True when the relocation is unsafe.
 */
function profileBlocksRelocation (leafIds, leafCount, table, tableLeafCount, writesToAnyRecord, epoch, afterPosition, specificity, writesStandardProperty, writesAll) {
  for (let index = 0; index < leafCount; index++) {
    const leafId = heap.int32[leafIds + index];
    if (leafId < tableLeafCount && hasStrongerEntryAfter(table + leafId * RECORD_WORDS, epoch, afterPosition, specificity)) {
      return true;
    }
  }
  // The leaf id of `all` is 0, so its record is the table's first
  if (writesStandardProperty && tableLeafCount > 0 && hasStrongerEntryAfter(table, epoch, afterPosition, specificity)) {
    return true;
  }
  return writesAll && hasStrongerEntryAfter(writesToAnyRecord, epoch, afterPosition, specificity);
}

/**
 * Asks whether moving a rule's declarations past everything indexed after a
 * position would change the cascade, as `profileBlocksRelocation` decides,
 * against the tables of the index in use.
 *
 * @param  {object}  profile        The moving rule's write profile, with its leaf ids in the arena.
 * @param  {number}  epoch          The epoch of the index asking.
 * @param  {number}  afterPosition  The position the declarations would move across.
 * @return {boolean}                True when the relocation is unsafe.
 */
function blocksRelocationInTable (profile, epoch, afterPosition) {
  return profileBlocksRelocation(
    profile.leafIds,
    profile.leafCount,
    recordTable,
    recordTableLeafCount,
    anyRecord,
    epoch,
    afterPosition,
    profile.weakestSpecificity,
    profile.writesStandardProperty,
    profile.writesAll
  );
}

export {
  addAnyEntry,
  addLeafEntry,
  beginOverrideTable,
  blocksRelocationInTable,
  isCurrentEpoch,
  resetOverrideTables
};
