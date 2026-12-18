/**
 * @file Checks whether moving a rule across its siblings preserves property
 * writes in the cascade.
 */

import {
  countNestingSelectors,
  selectsNestingParentItself
} from '../selectors.js';
import { isNestedRule } from '../walk.js';

import {
  collectWrittenLeafProperties,
  getBodyWrittenLeafProperties,
  getEntryWrittenLeafProperties,
  isImportantDeclaration,
  propertySetsOverlap
} from './declaration-writes.js';
import {
  findFirstPositionAtLeast,
  findLastIndexBefore,
  removeSortedIndex
} from './sorted-indexes.js';
import {
  addSpecificity,
  compareSpecificity,
  getRuleSpecificityRange,
  maxSelectorSpecificity
} from './specificity.js';

/**
 * An empty set of written properties, for a rule without a body.
 *
 * @type {Set<string>}
 */
const NO_WRITTEN_PROPERTIES = new Set();

/**
 * Builds a lookup that remembers the properties each rule's body writes,
 * including its nested rules. A pass that checks the same rules against many
 * others reuses it so each rule body is only walked once. The rules must not
 * be mutated while the lookup is in use.
 *
 * @return {function(object): Set} Returns the expanded properties a rule writes.
 */
function createWrittenPropertiesCache () {
  const propertiesByRule = new WeakMap();
  return (rule) => {
    let properties = propertiesByRule.get(rule);
    if (!properties) {
      properties = rule.declarations ? getBodyWrittenLeafProperties(rule.declarations) : NO_WRITTEN_PROPERTIES;
      propertiesByRule.set(rule, properties);
    }
    return properties;
  };
}

/**
 * The most siblings a move check scans directly, walking back from the end of
 * the crossed range, before it falls back to the index of property writes,
 * once the index is built or the scans have used up their budget.
 *
 * @type {number}
 */
const DIRECT_SCAN_LIMIT = 64;

/**
 * Collects the ascending indexes of the siblings that can never be crossed at
 * all. Comments never block a move, while any entry that is not a rule, such
 * as an at-rule, always does.
 *
 * @param  {Array}         entries  The sibling AST entries.
 * @return {Array<number>}          The ascending indexes of the barrier entries.
 */
function collectBarrierIndexes (entries) {
  const barrierIndexes = [];
  for (let index = 0; index < entries.length; index++) {
    // An emptied slot holds nothing to cross
    const type = entries[index]?.type;
    if (type && type !== 'rule' && type !== 'comment') {
      barrierIndexes.push(index);
    }
  }
  return barrierIndexes;
}

/**
 * Indexes which sibling rules write each property, and which rules write
 * anything at all.
 *
 * @param  {Array}                 entries               The sibling AST entries.
 * @param  {function(object): Set} getWrittenProperties  Returns the properties a rule writes.
 * @return {object}                                      The `indexesByProperty` map, and the ascending `writingIndexes` of rules that write anything.
 */
function indexPropertyWrites (entries, getWrittenProperties) {
  const indexesByProperty = new Map();
  const writingIndexes = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry?.type !== 'rule') {
      continue;
    }
    const properties = getWrittenProperties(entry);
    if (properties.size > 0) {
      writingIndexes.push(index);
    }
    for (const property of properties) {
      const indexes = indexesByProperty.get(property);
      if (indexes) {
        indexes.push(index);
      } else {
        indexesByProperty.set(property, [index]);
      }
    }
  }
  return {
    indexesByProperty,
    writingIndexes
  };
}

/**
 * Indexes which sibling rules write each property, and which siblings can
 * never be crossed at all, so how far a rule can move through its siblings is
 * answered with a few binary searches instead of a comparison against every
 * sibling on the way. Walking every rule body for the properties it writes is
 * the costly part, and many sibling lists never ask about a rule that writes
 * anything, so the property writes are only indexed once they are first
 * needed.
 *
 * An entry may be emptied out of its slot through `removeEntry`, which drops
 * it from the index while every other index stays valid, so a pass removing
 * entries one at a time never has to rebuild the index.
 *
 * @param  {Array}                 entries               The sibling AST entries. They must not be mutated or reordered while the index is in use, other than through `removeEntry`.
 * @param  {function(object): Set} getWrittenProperties  Returns the properties a rule writes.
 * @return {object}                                      The ascending `barrierIndexes`, `getPropertyWrites`, which returns the `indexesByProperty` map and the `writingIndexes` of rules that write anything, `getDirectScanLimit` and `spendDirectScan`, which pace how many siblings move checks scan directly, and `removeEntry`, which empties a slot.
 */
function createWriteIndex (entries, getWrittenProperties) {
  let propertyWrites = null;
  // Until the writes are indexed, scanning as many siblings in all as there
  // are entries still costs less than indexing every write of every entry
  let unindexedScanBudget = entries.length;
  const barrierIndexes = collectBarrierIndexes(entries);
  return {
    barrierIndexes,
    boundsByRule: new WeakMap(),
    entries,
    getWrittenProperties,
    getDirectScanLimit: function () {
      return propertyWrites ? DIRECT_SCAN_LIMIT : Math.max(DIRECT_SCAN_LIMIT, unindexedScanBudget);
    },
    spendDirectScan: function (scannedCount) {
      unindexedScanBudget -= scannedCount;
    },
    getPropertyWrites: function () {
      propertyWrites = propertyWrites || indexPropertyWrites(entries, getWrittenProperties);
      return propertyWrites;
    },
    removeEntry: function (index) {
      const entry = entries[index];
      entries[index] = null;
      removeSortedIndex(barrierIndexes, index);
      // Writes not indexed yet are indexed from the emptied slots once needed
      if (!propertyWrites || entry?.type !== 'rule') {
        return;
      }
      for (const property of getWrittenProperties(entry)) {
        removeSortedIndex(propertyWrites.indexesByProperty.get(property), index);
      }
      removeSortedIndex(propertyWrites.writingIndexes, index);
    }
  };
}

/**
 * @typedef  {object} SpecificityBounds
 * @property {Array}  weakest            No declaration applies with less specificity than this.
 * @property {Array}  strongest          No declaration applies with more specificity than this.
 */

/**
 * Widens specificity bounds so they also cover a weakest and a strongest
 * specificity.
 *
 * @param  {SpecificityBounds|null} bounds     The bounds so far, or null when there are none yet.
 * @param  {Array}                  weakest    The weakest specificity to cover.
 * @param  {Array}                  strongest  The strongest specificity to cover.
 * @return {SpecificityBounds}                 The widened bounds.
 */
function widenSpecificityBounds (bounds, weakest, strongest) {
  if (!bounds) {
    return { weakest, strongest };
  }
  return {
    weakest: compareSpecificity(weakest, bounds.weakest) < 0 ? weakest : bounds.weakest,
    strongest: compareSpecificity(strongest, bounds.strongest) > 0 ? strongest : bounds.strongest
  };
}

/**
 * Bounds the specificity a nested rule's selectors apply with. A nested
 * selector adds its parent's specificity to its own, unless it places the
 * nesting selector inside a pseudo-class such as `:where(&)` that may weigh
 * less, so a selector written with `&` is only bounded below by its own
 * specificity. A selector repeating `&` counts its parent more than once, so
 * it is not bounded at all.
 *
 * @param  {Array}                  selectors     The nested rule's selectors.
 * @param  {SpecificityBounds}      parentBounds  The bounds of the parent rule's selectors.
 * @return {SpecificityBounds|null}               The bounds of the nested selectors, or null when they cannot be bounded.
 */
function boundNestedSelectorSpecificity (selectors, parentBounds) {
  let bounds = null;
  for (const selector of selectors) {
    const nestingSelectorCount = countNestingSelectors(selector);
    if (nestingSelectorCount > 1) {
      return null;
    }
    const ownSpecificity = maxSelectorSpecificity(selector);
    const weakest = nestingSelectorCount ? ownSpecificity : addSpecificity(parentBounds.weakest, ownSpecificity);
    bounds = widenSpecificityBounds(bounds, weakest, addSpecificity(parentBounds.strongest, ownSpecificity));
  }
  return bounds;
}

/**
 * Bounds the specificity every declaration of a style rule applies with,
 * including the declarations of the style rules nested in it. A rule holding an
 * `!important` declaration, or a nested block other than a style rule, cannot
 * be compared by specificity alone, since such entries can win regardless of
 * specificity or apply under conditions of their own.
 *
 * @param  {object}                 rule            The AST entry.
 * @param  {SpecificityBounds|null} [parentBounds]  The bounds of the parent rule's selectors, when the rule is nested.
 * @return {SpecificityBounds|null}                 The bounds, or null when the rule cannot be compared by specificity alone.
 */
function boundPlainRuleSpecificity (rule, parentBounds = null) {
  if (rule.type !== 'rule' || !rule.selectors?.length) {
    return null;
  }
  const selectorRange = parentBounds ? null : getRuleSpecificityRange(rule.selectors);
  const selectorBounds = parentBounds ?
    boundNestedSelectorSpecificity(rule.selectors, parentBounds) :
    {
      weakest: selectorRange.weakest,
      strongest: selectorRange.strongest
    };
  if (!selectorBounds) {
    return null;
  }
  let bounds = null;
  for (const entry of rule.declarations || []) {
    if (entry.type === 'declaration' && !isImportantDeclaration(entry)) {
      bounds = widenSpecificityBounds(bounds, selectorBounds.weakest, selectorBounds.strongest);
      continue;
    }
    const nestedBounds = entry.type === 'rule' ? boundPlainRuleSpecificity(entry, selectorBounds) : null;
    if (!nestedBounds) {
      return null;
    }
    bounds = widenSpecificityBounds(bounds, nestedBounds.weakest, nestedBounds.strongest);
  }
  return bounds ?? selectorBounds;
}

/**
 * Reports whether one rule's specificity bounds make it win every property it
 * shares with another rule whichever of the two comes first. That holds when
 * the weakest specificity any of its declarations applies with is strictly
 * more specific than the strongest of the other rule's, so the other rule
 * loses either way and the order between them is irrelevant.
 *
 * @param  {SpecificityBounds|null} firstBounds   The bounds of the rule that may always outrank.
 * @param  {SpecificityBounds|null} secondBounds  The bounds of the rule that would move.
 * @return {boolean}                              True when the first rule always outranks the second.
 */
function boundsAlwaysOutrank (firstBounds, secondBounds) {
  return Boolean(firstBounds) && Boolean(secondBounds) && compareSpecificity(firstBounds.weakest, secondBounds.strongest) > 0;
}

/**
 * Bounds a sibling's specificity while a write index is in use, remembering
 * the bounds of each rule asked about, since the entries must not be mutated
 * while the index is in use and a rule that could cross many others is widely
 * asked about.
 *
 * @param  {object}                 writeIndex  The index built by `createWriteIndex` for the siblings.
 * @param  {object}                 rule        The sibling AST entry to bound.
 * @return {SpecificityBounds|null}             The bounds, or null when the rule cannot be compared by specificity alone.
 */
function findWriteIndexRuleBounds (writeIndex, rule) {
  let bounds = writeIndex.boundsByRule.get(rule);
  if (bounds === undefined) {
    bounds = boundPlainRuleSpecificity(rule);
    writeIndex.boundsByRule.set(rule, bounds);
  }
  return bounds;
}

/**
 * Finds the last sibling before a bound that writes a property and could still
 * decide the cascade against a moving rule. Siblings that always outrank the
 * moving rule are passed over, since they cannot block its move.
 *
 * @param  {Array<number>|undefined} sortedIndexes            The ascending indexes of the siblings that write the property.
 * @param  {SpecificityBounds|null}  movingBounds             The bounds of the rule that would move, or null when outranked siblings are never passed over.
 * @param  {object}                  writeIndex               The index built by `createWriteIndex` for the siblings.
 * @param  {number}                  beforeIndex              The exclusive end of the range searched backwards.
 * @param  {boolean}                 passesOutrankedSiblings  Whether siblings that always outrank the moving rule are passed over.
 * @return {number}                                           The index of the last contested sibling before the bound, or -1 when there is none.
 */
function findLastContestedIndexBefore (sortedIndexes, movingBounds, writeIndex, beforeIndex, passesOutrankedSiblings) {
  if (!sortedIndexes) {
    return -1;
  }
  const { entries } = writeIndex;
  let position = findFirstPositionAtLeast(sortedIndexes, beforeIndex) - 1;
  while (passesOutrankedSiblings && position >= 0) {
    const siblingBounds = findWriteIndexRuleBounds(writeIndex, entries[sortedIndexes[position]]);
    if (!boundsAlwaysOutrank(siblingBounds, movingBounds)) {
      break;
    }
    position--;
  }
  return position >= 0 ? sortedIndexes[position] : -1;
}

/**
 * Finds the nearest sibling before an index that a rule could not move
 * across. A rule blocks the move when the two write any of the same
 * properties, and an `all` write overlaps any rule that writes something.
 * When `passesOutrankedSiblings` is set, a sibling that always outranks the
 * rule on every property they share does not block it.
 *
 * @param  {object}  movingRule               The rule that would move.
 * @param  {object}  writeIndex               The index built by `createWriteIndex` for the siblings.
 * @param  {number}  beforeIndex              The exclusive end of the range searched backwards.
 * @param  {boolean} passesOutrankedSiblings  Whether siblings that always outrank the moving rule are passed over.
 * @return {number}                           The index of the last blocking sibling before the bound, or -1 when nothing blocks the move.
 */
function findLastBlockingIndex (movingRule, writeIndex, beforeIndex, passesOutrankedSiblings = false) {
  const { barrierIndexes, getWrittenProperties } = writeIndex;
  const movingProperties = getWrittenProperties(movingRule);
  const lastBarrierIndex = findLastIndexBefore(barrierIndexes, beforeIndex);
  if (movingProperties.size === 0) {
    return lastBarrierIndex;
  }
  const { indexesByProperty, writingIndexes } = writeIndex.getPropertyWrites();
  if (movingProperties.has('all')) {
    return Math.max(lastBarrierIndex, findLastIndexBefore(writingIndexes, beforeIndex));
  }
  let lastBlockingIndex = Math.max(lastBarrierIndex, findLastIndexBefore(indexesByProperty.get('all'), beforeIndex));
  // The moving rule's bounds affect every crossed sibling the same way, so
  // they are only worth bounding when outranked siblings may be passed over
  const movingBounds = passesOutrankedSiblings ? findWriteIndexRuleBounds(writeIndex, movingRule) : null;
  for (const property of movingProperties) {
    lastBlockingIndex = Math.max(
      lastBlockingIndex,
      findLastContestedIndexBefore(indexesByProperty.get(property), movingBounds, writeIndex, beforeIndex, passesOutrankedSiblings)
    );
  }
  return lastBlockingIndex;
}


/**
 * Reports whether a sibling blocks a rule from moving across it, the way
 * `findLastBlockingIndex` decides: an emptied slot or a comment never blocks,
 * any other entry that is not a rule always does, and a rule blocks when the
 * two write a property in common. When outranked siblings are passed over, a
 * rule that always outranks the moving one does not block it, unless either
 * of the two writes `all`.
 *
 * @param  {object}      move        The moving rule's `rule`, `properties`, and `bounds`, which are bounded the first time they are needed.
 * @param  {object|null} entry       The sibling entry, or null for an emptied slot.
 * @param  {object}      writeIndex  The index built by `createWriteIndex` for the siblings.
 * @return {boolean}                 True when the sibling blocks the move.
 */
function blocksMovingRule (move, entry, writeIndex) {
  if (!entry || entry.type === 'comment') {
    return false;
  }
  if (entry.type !== 'rule') {
    return true;
  }
  const siblingProperties = writeIndex.getWrittenProperties(entry);
  if (!propertySetsOverlap(move.properties, siblingProperties)) {
    return false;
  }
  if (!move.passesOutrankedSiblings || move.properties.has('all') || siblingProperties.has('all')) {
    return true;
  }
  if (move.bounds === undefined) {
    move.bounds = findWriteIndexRuleBounds(writeIndex, move.rule);
  }
  return !boundsAlwaysOutrank(findWriteIndexRuleBounds(writeIndex, entry), move.bounds);
}

/**
 * Finds the last sibling between two indexes that a rule could not move
 * across, the way `findLastBlockingIndex` does. The siblings are first
 * scanned directly, walking back
 * from the end of the range, since a blocking sibling is nearly always found
 * within a few steps, long before indexing every property write would pay
 * off. Only a range longer than `DIRECT_SCAN_LIMIT` with no blocking sibling
 * near its end is looked up in the index.
 *
 * @param  {object}  movingRule                 The rule that would move.
 * @param  {object}  writeIndex                 The index built by `createWriteIndex` for the siblings.
 * @param  {number}  floorIndex                 The exclusive start of the range searched, below which no sibling matters.
 * @param  {number}  beforeIndex                The exclusive end of the range searched backwards.
 * @param  {boolean} [passesOutrankedSiblings]  Whether siblings that always outrank the moving rule are passed over.
 * @return {number}                             The index of the last blocking sibling in the range, or `floorIndex` when nothing in it blocks the move.
 */
function findLastBlockingIndexAbove (movingRule, writeIndex, floorIndex, beforeIndex, passesOutrankedSiblings = false) {
  const move = {
    bounds: undefined,
    passesOutrankedSiblings,
    properties: writeIndex.getWrittenProperties(movingRule),
    rule: movingRule
  };
  const scanEnd = Math.max(floorIndex, beforeIndex - 1 - writeIndex.getDirectScanLimit());
  for (let index = beforeIndex - 1; index > scanEnd; index--) {
    if (blocksMovingRule(move, writeIndex.entries[index], writeIndex)) {
      writeIndex.spendDirectScan(beforeIndex - index);
      return index;
    }
  }
  writeIndex.spendDirectScan(beforeIndex - 1 - scanEnd);
  if (scanEnd === floorIndex) {
    return floorIndex;
  }
  return Math.max(floorIndex, findLastBlockingIndex(movingRule, writeIndex, beforeIndex, passesOutrankedSiblings));
}

/**
 * Checks whether a rule can move across every sibling strictly between two
 * indexes, leaving their property writes in the same cascade order. The
 * siblings nearest the end of the range are scanned directly first, and the
 * index of property writes is only built for a long range that scan leaves
 * undecided.
 *
 * @param  {object}  movingRule               The rule that would move.
 * @param  {object}  writeIndex               The index built by `createWriteIndex` for the siblings.
 * @param  {number}  afterIndex               The exclusive start of the crossed range.
 * @param  {number}  beforeIndex              The exclusive end of the crossed range.
 * @param  {boolean} passesOutrankedSiblings  Whether siblings that always outrank the moving rule may be crossed.
 * @return {boolean}                          Whether the move is safe.
 */
function canMoveRuleAcrossRange (movingRule, writeIndex, afterIndex, beforeIndex, passesOutrankedSiblings) {
  if (beforeIndex - afterIndex < 2) {
    return true;
  }
  return findLastBlockingIndexAbove(movingRule, writeIndex, afterIndex, beforeIndex, passesOutrankedSiblings) === afterIndex;
}

/**
 * Reports whether a nested entry of a style rule could decide the cascade
 * against declarations of that rule moved ahead of it. Only an entry that
 * writes one of the moved properties to the parent element itself can, and
 * only when its weakest specificity does not strictly outrank the moved
 * declarations, since an entry that does outrank them wins in either order.
 * A nested grouping block, such as `@media`, may hold declarations for the
 * parent element directly, so any overlap with one counts.
 *
 * @param  {object}  nestedEntry      The nested rule or grouping block the declarations would move ahead of.
 * @param  {Set}     movedProperties  The leaf properties the moved declarations write.
 * @param  {Array}   parentSelectors  The selectors of the rule both belong to.
 * @return {boolean}                  True when moving the declarations ahead of the entry could change the cascade.
 */
function contestsParentDeclarations (nestedEntry, movedProperties, parentSelectors) {
  if (!propertySetsOverlap(movedProperties, getEntryWrittenLeafProperties(nestedEntry))) {
    return false;
  }
  if (nestedEntry.type !== 'rule') {
    return true;
  }
  const parentElementSelectors = (nestedEntry.selectors || []).filter(selectsNestingParentItself);
  if (!parentElementSelectors.length) {
    return false;
  }
  const parentRange = getRuleSpecificityRange(parentSelectors);
  const nestedSpecificity = addSpecificity(
    parentRange.weakest,
    getRuleSpecificityRange(parentElementSelectors).weakest
  );
  return compareSpecificity(nestedSpecificity, parentRange.strongest) <= 0;
}

/**
 * Reports whether declarations can join a style rule whose body already holds
 * nested entries. A rule's declarations are always written ahead of its nested
 * entries, so declarations that came after those entries move ahead of them,
 * which is only safe when none of the entries could decide the cascade against
 * them for the parent element. In `.a{margin:0;&:where(.x){margin:5px}}`, a
 * later `.a{margin-top:1px}` cannot join the rule, since `&:where(.x)` would
 * then win the top margin, while a nested `>*` styles other elements.
 *
 * @param  {Array}   movedEntries     The entries that would join the rule, of which only the declarations move ahead.
 * @param  {Array}   nestedEntries    The entries of the rule's body, of which only the nested ones are moved ahead of.
 * @param  {Array}   parentSelectors  The selectors of the rule.
 * @return {boolean}                  True when the declarations can be written ahead of the nested entries.
 */
function canMoveDeclarationsAheadOfNestedRules (movedEntries, nestedEntries, parentSelectors) {
  const crossedEntries = nestedEntries.filter(isNestedRule);
  if (!crossedEntries.length) {
    return true;
  }
  const movedProperties = collectWrittenLeafProperties(movedEntries.filter((entry) => {
    return !isNestedRule(entry);
  }));
  if (!movedProperties.size) {
    return true;
  }
  return !crossedEntries.some((nestedEntry) => {
    return contestsParentDeclarations(nestedEntry, movedProperties, parentSelectors);
  });
}

export {
  boundPlainRuleSpecificity,
  boundsAlwaysOutrank,
  canMoveDeclarationsAheadOfNestedRules,
  canMoveRuleAcrossRange,
  createWriteIndex,
  createWrittenPropertiesCache,
  findLastBlockingIndex,
  findLastBlockingIndexAbove
};
