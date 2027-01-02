/**
 * @file Indexes which properties each rule writes to and how strongly, so a merge can ask whether moving declarations past later rules would change the cascade.
 */

import {
  ALL_LEAF_ID,
  expandToOverridableProperties,
  isCustomLeafProperty
} from './declaration-writes.js';
import {
  allocateWords,
  heap
} from './heap.js';
import {
  addAnyEntry,
  addLeafEntry,
  beginOverrideTable,
  blocksRelocationInTable,
  isCurrentEpoch
} from './override-table.js';
import {
  addSpecificity,
  getRuleSpecificityRange,
  maximumRuleSpecificity,
  ZERO_SPECIFICITY
} from './specificity.js';

/**
 * @typedef  {object}  RuleWriteProfile
 * @property {number}  leafIds                 The word index, in the heap arena, of the ids of the leaf properties the rule writes, each once.
 * @property {number}  leafCount               How many leaf properties the rule writes.
 * @property {number}  specificities           The double index, in the heap arena, of the strongest specificity each of those leaf properties is written with, in the same order.
 * @property {number}  weakestSpecificity      The weakest specificity the rule's declarations are applied with.
 * @property {number}  strongestSpecificity    The strongest specificity anything in the rule is written with.
 * @property {boolean} writesStandardProperty  Whether the rule writes any property other than a custom property.
 * @property {boolean} writesAll               Whether the rule writes `all`.
 */

/**
 * A profile is gathered in these scratch arrays, indexed by leaf id, before it
 * is packed into arrays of its own, so gathering it allocates nothing per
 * declaration. A leaf id is part of the profile being gathered when its stamp
 * is the current one.
 */
let gatheredStamps = new Int32Array(256);
let gatheredSpecificities = new Float64Array(256);
let gatheringStamp = 0;
const gatheredIds = [];

/**
 * Starts gathering a new profile. Gathering does not nest.
 */
function startGathering () {
  gatheringStamp++;
  // A stamp that would wrap around starts the stamps over
  if (gatheringStamp === 0x3FFFFFFF) {
    gatheredStamps.fill(0);
    gatheringStamp = 1;
  }
  gatheredIds.length = 0;
}

/**
 * Notes in the profile being gathered that a leaf property is written with a
 * specificity, keeping only the strongest specificity seen for it.
 *
 * @param {number} leafId       The leaf property's id.
 * @param {number} specificity  The specificity the property is written with.
 */
function gatherWrite (leafId, specificity) {
  if (leafId >= gatheredStamps.length) {
    const length = Math.max(leafId + 1, gatheredStamps.length * 2);
    const grownStamps = new Int32Array(length);
    grownStamps.set(gatheredStamps);
    gatheredStamps = grownStamps;
    const grownSpecificities = new Float64Array(length);
    grownSpecificities.set(gatheredSpecificities);
    gatheredSpecificities = grownSpecificities;
  }
  if (gatheredStamps[leafId] !== gatheringStamp) {
    gatheredStamps[leafId] = gatheringStamp;
    gatheredSpecificities[leafId] = specificity;
    gatheredIds.push(leafId);
  } else if (specificity > gatheredSpecificities[leafId]) {
    gatheredSpecificities[leafId] = specificity;
  }
}

/**
 * Adds every leaf property a rule's declarations write to into the profile
 * being gathered, descending into nested rules, whose declarations only ever
 * match through the parent and so carry the specificity of both selectors.
 *
 * @param {object} rule         The AST rule node to read declarations from.
 * @param {number} specificity  The specificity the rule's own declarations apply with.
 */
function gatherWrittenProperties (rule, specificity) {
  for (const declaration of rule.declarations || []) {
    if (declaration.type === 'rule') {
      const nestedSpecificity = addSpecificity(specificity, maximumRuleSpecificity(declaration.selectors));
      gatherWrittenProperties(declaration, nestedSpecificity);
    } else if (declaration.type === 'declaration' && declaration.property) {
      const leafIds = expandToOverridableProperties(declaration.property);
      for (let index = 0; index < leafIds.length; index++) {
        gatherWrite(leafIds[index], specificity);
      }
    }
  }
  // A grouping block such as `@media` holds rules of its own, each applied with its own specificity
  for (const childRule of rule.rules || []) {
    gatherWrittenProperties(childRule, maximumRuleSpecificity(childRule.selectors));
  }
}

/**
 * Packs the gathered writes into a profile.
 *
 * @param  {number}           weakestSpecificity  The weakest specificity the rule's declarations are applied with.
 * @return {RuleWriteProfile}                     The profile.
 */
function finishGathering (weakestSpecificity) {
  const leafCount = gatheredIds.length;
  // The leaf ids, then their specificities, are kept in the arena, where the
  // override tables read them
  const leafIds = allocateWords(leafCount);
  const specificities = allocateWords(leafCount * 2) / 2;
  const { float64, int32 } = heap;
  let strongestSpecificity = ZERO_SPECIFICITY;
  let writesStandardProperty = false;
  for (let index = 0; index < leafCount; index++) {
    const leafId = gatheredIds[index];
    const specificity = gatheredSpecificities[leafId];
    int32[leafIds + index] = leafId;
    float64[specificities + index] = specificity;
    if (specificity > strongestSpecificity) {
      strongestSpecificity = specificity;
    }
    writesStandardProperty = writesStandardProperty || !isCustomLeafProperty(leafId);
  }
  return {
    leafIds,
    leafCount,
    specificities,
    weakestSpecificity,
    strongestSpecificity,
    writesStandardProperty,
    writesAll: leafCount > 0 && gatheredStamps[ALL_LEAF_ID] === gatheringStamp
  };
}

/**
 * Summarizes which properties a rule writes to and how strongly, which is
 * everything the cascade needs to know about a rule to decide whether it may be
 * reordered against another one.
 *
 * @param  {object}           rule  The AST rule node.
 * @return {RuleWriteProfile}       The rule's write profile.
 */
function buildRuleWriteProfile (rule) {
  const selectorRange = getRuleSpecificityRange(rule.selectors);
  startGathering();
  gatherWrittenProperties(rule, selectorRange.strongest);
  return finishGathering(selectorRange.weakest);
}

/**
 * The write profile of each style rule whose body holds nothing but
 * declarations, by the rule's declaration list, along with the selector list
 * it was built for. Passes replace a rule's declaration and selector lists
 * rather than changing them in place, so a profile stays valid for as long as
 * both lists live, and a rule handed to many merges skips building it again.
 * A shared profile is never changed, since a rule that absorbs another works
 * on a copy of its own.
 *
 * @type {WeakMap<Array, {selectors: Array, profile: RuleWriteProfile}>}
 */
const sharedProfileByDeclarations = new WeakMap();

/**
 * Reports whether a rule's write profile depends on nothing but its selector
 * and declaration lists, which holds for a style rule without any nested rule
 * or block, whose own body could change while the lists stay the same.
 *
 * @param  {object}  rule  The AST rule node.
 * @return {boolean}       True when the profile can be shared by the rule's lists.
 */
function hasShareableWriteProfile (rule) {
  if (rule.type !== 'rule' || !rule.declarations || rule.rules) {
    return false;
  }
  for (const declaration of rule.declarations) {
    if (declaration.type === 'rule') {
      return false;
    }
  }
  return true;
}

/**
 * Returns a rule's write profile, reusing the profile already built for the
 * same selector and declaration lists when the rule holds only declarations.
 *
 * @param  {object}           rule  The AST rule node.
 * @return {RuleWriteProfile}       The rule's write profile, which must not be changed.
 */
function getSharedWriteProfile (rule) {
  const sharedEntry = sharedProfileByDeclarations.get(rule.declarations);
  if (sharedEntry && sharedEntry.selectors === rule.selectors) {
    return sharedEntry.profile;
  }
  const profile = buildRuleWriteProfile(rule);
  if (hasShareableWriteProfile(rule)) {
    sharedProfileByDeclarations.set(rule.declarations, {
      selectors: rule.selectors,
      profile
    });
  }
  return profile;
}

/**
 * Builds the profile of a rule that absorbed another rule's declarations, as
 * a new profile, since the grown rule's own profile may be shared with other
 * rules. Both rules share the same selectors, so the absorbed writes keep
 * their recorded specificity, and the grown rule keeps its own weakest one.
 *
 * @param  {RuleWriteProfile} profile         The profile of the rule that grew.
 * @param  {RuleWriteProfile} absorbedWrites  The profile of the rule whose declarations were appended.
 * @return {RuleWriteProfile}                 The profile of the grown rule.
 */
function combineWriteProfiles (profile, absorbedWrites) {
  startGathering();
  const { float64, int32 } = heap;
  for (const writes of [profile, absorbedWrites]) {
    for (let index = 0; index < writes.leafCount; index++) {
      gatherWrite(int32[writes.leafIds + index], float64[writes.specificities + index]);
    }
  }
  return finishGathering(profile.weakestSpecificity);
}

/**
 * Tracks which properties each rule writes to and where it sits, so that a
 * merge can ask whether anything after a position could override the
 * declarations it wants to move, instead of rescanning the stylesheet once per
 * merge.
 *
 * Entries for a property are appended in increasing position order, and each
 * new entry discards the earlier ones it dominates, since a declaration that is
 * both later and at least as specific blocks everything a weaker, earlier one
 * would. What remains is a list whose specificity strictly decreases as
 * position grows, so the first entry past a queried position is also the
 * strongest one past it.
 *
 * Many merge passes never ask the index anything, and the rules recorded after
 * its last question never matter, so rules are only queued as they are
 * recorded, and the queue is indexed in order whenever the index is asked
 * about a relocation or told about a merge.
 *
 * @param  {Map}    profileByRule  The write profiles already built for rules, shared by every pass of one merge.
 * @return {object}                An index exposing `recordRule` and `blocksRelocation`.
 */
function createOverrideIndex (profileByRule) {
  // The entries written to each leaf property live in the override tables,
  // which only one index uses at a time
  const epoch = beginOverrideTable();
  // The rules and positions recorded since the index was last needed,
  // alternating, in the order they were recorded
  const queuedRecords = [];

  /**
   * Throws when the tables have moved on to another index, which would leave
   * this one reading entries that are not its own.
   */
  function assertInUse () {
    if (!isCurrentEpoch(epoch)) {
      throw new Error('An override index was used after another one began');
    }
  }

  /**
   * Returns a rule's write profile, building it the first time it is needed.
   * Rules only ever grow here, by absorbing another rule's declarations, and
   * `absorbRule` folds those into a copy of the profile kept for the rule, so
   * a profile stays valid for every pass of the merge.
   *
   * @param  {object}           rule  The AST rule node.
   * @return {RuleWriteProfile}       The rule's write profile.
   */
  function getWriteProfile (rule) {
    let profile = profileByRule.get(rule);
    if (!profile) {
      profile = getSharedWriteProfile(rule);
      profileByRule.set(rule, profile);
    }
    return profile;
  }

  /**
   * Indexes every property a rule writes to at the position it occupies.
   *
   * @param {object} rule      The AST rule node.
   * @param {number} position  The slot the rule occupies.
   */
  function indexRule (rule, position) {
    const { leafIds, leafCount, specificities, strongestSpecificity } = getWriteProfile(rule);
    if (!leafCount) {
      return;
    }
    // Adding an entry may grow the arena, so it is read afresh for each entry
    for (let index = 0; index < leafCount; index++) {
      addLeafEntry(heap.int32[leafIds + index], position, heap.float64[specificities + index]);
    }
    addAnyEntry(position, strongestSpecificity);
  }

  /**
   * Indexes every queued rule, in the order they were recorded, so the index
   * reads as though each had been indexed when it was recorded.
   */
  function indexQueuedRules () {
    assertInUse();
    for (let index = 0; index < queuedRecords.length; index += 2) {
      indexRule(queuedRecords[index], queuedRecords[index + 1]);
    }
    queuedRecords.length = 0;
  }

  /**
   * Records every property a rule writes to at the position it occupies. The
   * rule is queued until the index is next needed, and must not change until
   * `absorbRule` or `blocksRelocation` is next called.
   *
   * @param {object} rule      The AST rule node.
   * @param {number} position  The slot the rule occupies.
   */
  function recordRule (rule, position) {
    queuedRecords.push(rule, position);
  }

  /**
   * Folds a rule's writes into the rule that just absorbed its declarations, so
   * the grown rule is treated as writing to both sets of properties. It must
   * be called before the declarations are appended.
   *
   * @param {object} rule          The rule that grows.
   * @param {object} absorbedRule  The rule whose declarations were appended to it.
   */
  function absorbRule (rule, absorbedRule) {
    indexQueuedRules();
    profileByRule.set(rule, combineWriteProfiles(getWriteProfile(rule), getWriteProfile(absorbedRule)));
  }

  /**
   * Whether moving a rule's declarations past everything recorded after a
   * position would change which declaration wins the cascade. Only a rule that
   * is strictly less specific is guaranteed to lose either way, so anything of
   * equal or greater specificity that writes to the same properties blocks the
   * move.
   *
   * @param  {object}  movingRule     The rule whose declarations would relocate.
   * @param  {number}  afterPosition  The position the declarations would move across.
   * @return {boolean}                True when the relocation is unsafe.
   */
  function blocksRelocation (movingRule, afterPosition) {
    indexQueuedRules();
    return blocksRelocationInTable(getWriteProfile(movingRule), epoch, afterPosition);
  }

  return {
    absorbRule,
    blocksRelocation,
    recordRule
  };
}

export {
  createOverrideIndex
};
