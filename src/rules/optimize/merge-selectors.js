/**
 * @file Merges rules that share a selector, placing the merged rule wherever the cascade reads it the same way it read the two rules apart.
 */

import { deduplicateDeclarations } from '../../declarations/process.js';
import { minifyValue } from '../../value/minify.js';
import {
  canShareSelectorList,
  expandDecomposableIsSelector,
  flattenNestingParentIsSelector
} from '../selectors.js';
import { isNestedRule } from '../walk.js';

import { canFoldGroupingBlockIntoRule } from './at-rules.js';
import {
  expandToOverridableProperties,
  isImportantDeclaration,
  isPropertyDeclaration
} from './declaration-writes.js';
import { createOverrideIndex } from './override-index.js';
import {
  canMoveDeclarationsAheadOfNestedRules,
  canMoveRuleAcrossRange,
  createWriteIndex,
  createWrittenPropertiesCache,
  findLastBlockingIndex
} from './reordering.js';
import { normalizeSelector } from './selector-normalization.js';
import {
  findFirstPositionAtLeast,
  removeSortedIndex
} from './sorted-indexes.js';
import {
  selectorListsShareSpecificity,
  selectorsShareSpecificity
} from './specificity.js';

/**
 * Builds the key two rules must share to be considered the same selector.
 *
 * @param  {object} rule  The AST rule node.
 * @return {string}       The normalized, order independent selector key.
 */
function buildSelectorKey (rule) {
  if (!rule.selectors) {
    return '';
  }
  // A decomposable `:is()` selects exactly what its parts select, so it is keyed by them
  return buildSelectorListKey(rule.selectors.flatMap(expandDecomposableIsSelector));
}

/**
 * Builds the key of a list of selectors, which is the same for any order of
 * the list and any spelling of its selectors.
 *
 * @param  {Array<string>} selectors  The selectors to key.
 * @return {string}                   The normalized, order independent selector key.
 */
function buildSelectorListKey (selectors) {
  // Most rules have a single selector, which is already its own sorted list
  if (selectors.length === 1) {
    return normalizeSelector(selectors[0]);
  }
  return selectors
    .map((selector) => {
      return normalizeSelector(selector);
    })
    .sort()
    .join(',');
}

/**
 * Reports whether a rule holds nothing but nested rules, so none of its own
 * declarations depend on the selectors it is given.
 *
 * @param  {object}  rule  The AST rule node.
 * @return {boolean}       True when every entry of the rule's body is a nested rule.
 */
function isNestedOnlyRule (rule) {
  return (rule.declarations || []).every((entry) => {
    return isNestedRule(entry);
  });
}

/**
 * Builds the key a rule is merged by. A rule holding only nested rules has
 * them written relative to `&`, which stands for its selector list as a
 * nesting parent, so a bare `:is()` selector is keyed by the parts it stands
 * for. Every other rule is keyed by its selectors.
 *
 * @param  {object} rule  The AST rule node.
 * @return {string}       The key the rule is merged by.
 */
function getMergeKey (rule) {
  if (!rule.selectors || !isNestedOnlyRule(rule)) {
    return getSelectorKey(rule);
  }
  return buildSelectorListKey(rule.selectors.flatMap(flattenNestingParentIsSelector));
}

/**
 * Reports whether a rule found under the same merge key as an earlier rule
 * may merge into it. The earlier rule keeps its selectors, so they must match
 * the rule's selectors, unless the rule only holds nested rules, which then
 * read the same against either list.
 *
 * @param  {object}  existingRule  The earlier rule that shares the merge key.
 * @param  {object}  rule          The later rule.
 * @return {boolean}               True when the rule may merge into the earlier one.
 */
function canMergeIntoExistingRule (existingRule, rule) {
  return getSelectorKey(existingRule) === getSelectorKey(rule) || isNestedOnlyRule(rule);
}

/**
 * The selector key of each selector list array seen during the current
 * stylesheet. Passes replace a rule's selectors with a new array rather than
 * changing the array in place, so a key stays valid for as long as its array
 * lives, across every merge.
 *
 * @type {WeakMap<Array, string>}
 */
let selectorKeyBySelectors = new WeakMap();

/**
 * Discards every memoized selector key and declaration signature. The
 * minifier calls this around each stylesheet, so the caches do not outlive
 * the pass that filled them, and a signature built from values minified under
 * another stylesheet's `@charset` is never reused.
 */
function clearSelectorKeyCache () {
  selectorKeyBySelectors = new WeakMap();
  signatureByDeclarations = new WeakMap();
  signaturePartByDeclaration = new WeakMap();
  signaturePartIdentifiersByPart = new Map();
  signatureIdentifiersBySignature = new Map();
  combinableSelectorsBySelectors = new WeakMap();
}

/**
 * Returns a rule's selector key, building it the first time its selector list
 * is seen.
 *
 * @param  {object} rule  The AST rule node.
 * @return {string}       The normalized, order independent selector key.
 */
function getSelectorKey (rule) {
  if (!rule.selectors) {
    return '';
  }
  let selectorKey = selectorKeyBySelectors.get(rule.selectors);
  if (selectorKey === undefined) {
    selectorKey = buildSelectorKey(rule);
    selectorKeyBySelectors.set(rule.selectors, selectorKey);
  }
  return selectorKey;
}

/**
 * The declaration signatures of every rule body examined during the current
 * stylesheet, by the body's declaration list. Passes replace a rule's
 * declarations list rather than changing it in place, so a signature stays
 * valid for as long as its list lives, across every rescan. Each signature is
 * held as the number its text was given, so rules are grouped by signature
 * without hashing or comparing the text again.
 *
 * @type {WeakMap<Array, number|null>}
 */
let signatureByDeclarations = new WeakMap();

/**
 * The number given to each declaration signature text seen during the
 * current stylesheet.
 *
 * @type {Map<string, number>}
 */
let signatureIdentifiersBySignature = new Map();

/**
 * Whether each pair of selector lists can be combined, as
 * `canCombineIdenticalRuleSelectors` decides, by the earlier list and then
 * the later list. Selector lists are replaced rather than changed in place,
 * and the answer only depends on the selectors, so the same pair of rules
 * that could not be merged on one scan is not checked again on the next.
 *
 * @type {WeakMap<Array, WeakMap<Array, boolean>>}
 */
let combinableSelectorsBySelectors = new WeakMap();

/**
 * The part each declaration adds to a declaration signature, by declaration,
 * for the current stylesheet. Declarations are never changed in place, and
 * the same declaration is handed from list to list as rules merge, so its
 * value is only minified and encoded once. Each part is held as the number
 * its text was given, which keeps the signature of a whole list short.
 *
 * @type {WeakMap<object, number>}
 */
let signaturePartByDeclaration = new WeakMap();

/**
 * The number given to each signature part text seen during the current
 * stylesheet.
 *
 * @type {Map<string, number>}
 */
let signaturePartIdentifiersByPart = new Map();

/**
 * Placement for a merged rule whose combined declarations belong where the
 * later of the two rules was, because the earlier declarations moved down.
 *
 * @type {string}
 */
const MERGE_AT_LATER_RULE = 'later';

/**
 * Placement for a merged rule whose combined declarations belong where the
 * earlier of the two rules was, because the later declarations moved up.
 *
 * @type {string}
 */
const MERGE_AT_EARLIER_RULE = 'earlier';

/**
 * Finds which declaration decides each leaf property once a list of
 * declarations is read as one rule's body. Within a rule, an important
 * declaration beats a non-important one, and between two of equal weight the
 * last one written wins.
 *
 * @param  {Array} declarations  The declarations of the combined rule, in the order they would be written.
 * @return {Map}                 Map of leaf property name to the declaration that decides it.
 */
function findDecidingDeclarations (declarations) {
  const decidingDeclarations = new Map();
  const importantDeclarations = new Set();
  for (const declaration of declarations) {
    if (!isPropertyDeclaration(declaration)) {
      continue;
    }
    const isImportant = isImportantDeclaration(declaration);
    if (isImportant) {
      importantDeclarations.add(declaration);
    }
    for (const leafProperty of expandToOverridableProperties(declaration.property)) {
      const decidingDeclaration = decidingDeclarations.get(leafProperty);
      const outranksIt = (
        !decidingDeclaration ||
        isImportant ||
        !importantDeclarations.has(decidingDeclaration)
      );
      if (outranksIt) {
        decidingDeclarations.set(leafProperty, declaration);
      }
    }
  }
  return decidingDeclarations;
}

/**
 * Reports whether anything a rule brings to a merge still decides a property
 * of the combined rule. A declaration that loses every property it writes to
 * another declaration of the same rule is dropped from the merged rule, so
 * where the merged rule sits cannot change how it reads.
 *
 * @param  {object}  rule                  The rule contributing the entries.
 * @param  {Map}     decidingDeclarations  The deciding declaration of each leaf property of the merged rule.
 * @return {boolean}                       True when the rule still decides something after the merge.
 */
function decidesAnythingAfterMerge (rule, decidingDeclarations) {
  for (const entry of rule.declarations || []) {
    if (!isPropertyDeclaration(entry)) {
      return true;
    }
    for (const leafProperty of expandToOverridableProperties(entry.property)) {
      if (decidingDeclarations.get(leafProperty) === entry) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Decides where two rules with the same selector can be combined. Merging them
 * always makes one set of declarations cross whatever separates the two rules,
 * which can flip a conflict the crossing declarations used to win or lose, so
 * the merged rule goes wherever the set that moved keeps its old standing.
 * Nothing separates adjacent rules, so those always merge.
 *
 * The declarations one rule loses to the other are the exception: they are
 * dropped from the merged rule, so the merged rule belongs wherever the
 * declarations that outlive the merge already were, and nothing has to cross
 * anything at all. That is what lets `.a{color:red!important}` swallow a later
 * `.a{color:tan}` across a rule that also writes `color`.
 *
 * Whatever the placement, the later rule's declarations are written ahead of
 * the earlier rule's nested rules, so the merge is refused when one of those
 * nested rules could decide the cascade against them.
 *
 * @param  {object}      overrideIndex    The index of what each position writes to.
 * @param  {object}      earlierRule      The first of the two rules with this selector.
 * @param  {object}      laterRule        The second of the two rules with this selector.
 * @param  {number}      earlierPosition  The slot the earlier rule occupies.
 * @param  {number}      laterPosition    The slot the later rule would occupy.
 * @param  {object|null} followingEntry   The entry that sits right after the earlier rule's slot.
 * @return {string|null}                  Where to place the merged rule, or null when merging is unsafe.
 */
function chooseMergePlacement (overrideIndex, earlierRule, laterRule, earlierPosition, laterPosition, followingEntry) {
  const canCombineBodies = canMoveDeclarationsAheadOfNestedRules(
    laterRule.declarations || [],
    earlierRule.declarations || [],
    earlierRule.selectors
  );
  if (!canCombineBodies) {
    return null;
  }
  const rulesAreAdjacent = earlierPosition === laterPosition - 1;
  if (rulesAreAdjacent) {
    return MERGE_AT_LATER_RULE;
  }
  const decidingDeclarations = findDecidingDeclarations([
    ...(earlierRule.declarations || []),
    ...(laterRule.declarations || [])
  ]);
  if (!decidesAnythingAfterMerge(laterRule, decidingDeclarations)) {
    return MERGE_AT_EARLIER_RULE;
  }
  if (!decidesAnythingAfterMerge(earlierRule, decidingDeclarations)) {
    return MERGE_AT_LATER_RULE;
  }
  const canRiseAbove = !overrideIndex.blocksRelocation(laterRule, earlierPosition);
  const canSinkBelow = !overrideIndex.blocksRelocation(earlierRule, earlierPosition);
  // A merged rule left right in front of a `@media` or `@starting-style` block that repeats its selector can fold that block in
  const isFoldableBlockAfter = Boolean(followingEntry) && canFoldGroupingBlockIntoRule(earlierRule, followingEntry);
  if (canRiseAbove && (isFoldableBlockAfter || !canSinkBelow)) {
    return MERGE_AT_EARLIER_RULE;
  }
  if (canSinkBelow) {
    return MERGE_AT_LATER_RULE;
  }
  return null;
}

/**
 * Combines the bodies of two rules sharing a selector into one, the way the
 * merged rule is written: every declaration first, in order, followed by every
 * nested rule, in order. Keeping the declarations together lets the shorthands
 * they state be assembled across what used to be two rules.
 *
 * @param  {Array} earlierEntries  The body of the earlier rule.
 * @param  {Array} laterEntries    The body of the later rule.
 * @return {Array}                 The combined body.
 */
function combineRuleBodies (earlierEntries, laterEntries) {
  const declarations = [];
  const nestedRules = [];
  // Splitting as the two bodies are walked spares copying them together first
  for (const entry of earlierEntries) {
    (isNestedRule(entry) ? nestedRules : declarations).push(entry);
  }
  for (const entry of laterEntries) {
    (isNestedRule(entry) ? nestedRules : declarations).push(entry);
  }
  return [...declarations, ...nestedRules];
}

/**
 * Merges rules with identical normalized selectors by combining their declarations, as long as `chooseMergePlacement` finds a spot for the combined rule that the cascade reads the same way. Entries that are not rules, such as `@media` blocks, are indexed so the placement check can see what they write, while other non-rule entries break the merge window. Comments do not, since comments never influence how declarations apply.
 *
 * @param  {Array}  rules        The AST rule nodes to merge.
 * @param  {object} mergeCaches  The write profiles shared by every pass of one merge.
 * @return {Array}               A new array of rules with same-selector rules combined.
 */
function mergeSelectorRulePass (rules, mergeCaches) {
  // A rule merged at the later of the two positions moves to the end of the
  // output. Its old slot is emptied instead of spliced out so that every
  // recorded position stays valid, and the position map locates the slot of
  // the rule each selector key last kept without searching the output.
  const slots = [];
  const positionBySelectorKey = new Map();
  const overrideIndex = createOverrideIndex(mergeCaches.profileByRule);
  let emptiedSlotCount = 0;
  for (const rule of rules) {
    if (rule.type !== 'rule') {
      // A `@media` block is indexed, so a rule can still merge across it when nothing it writes is overridden there
      if (rule.type === 'media') {
        overrideIndex.recordRule(rule, slots.length);
      } else if (rule.type !== 'comment' && positionBySelectorKey.size) {
        // Clearing a map replaces its storage, so an already empty map is left alone
        positionBySelectorKey.clear();
      }
      slots.push(rule);
      continue;
    }
    const mergeKey = getMergeKey(rule);
    const existingPosition = mergeKey ? positionBySelectorKey.get(mergeKey) : undefined;
    if (existingPosition !== undefined && canMergeIntoExistingRule(slots[existingPosition], rule)) {
      const existingRule = slots[existingPosition];
      const mergedPosition = slots.length;
      const placement = chooseMergePlacement(overrideIndex, existingRule, rule, existingPosition, mergedPosition, slots[existingPosition + 1]);
      if (placement) {
        overrideIndex.absorbRule(existingRule, rule);
        existingRule.declarations = deduplicateDeclarations(combineRuleBodies(existingRule.declarations, rule.declarations || []));
        if (placement === MERGE_AT_LATER_RULE) {
          slots[existingPosition] = null;
          emptiedSlotCount++;
          positionBySelectorKey.set(mergeKey, mergedPosition);
          slots.push(existingRule);
          overrideIndex.recordRule(existingRule, mergedPosition);
        } else {
          // The merged declarations now live at the earlier slot, but they are
          // recorded at the later one, since the index is only ever appended
          // to. Reading them as later than they are can only hold back a
          // further merge, never allow an unsafe one.
          overrideIndex.recordRule(rule, mergedPosition);
        }
        continue;
      }
    }
    positionBySelectorKey.set(mergeKey, slots.length);
    overrideIndex.recordRule(rule, slots.length);
    slots.push(rule);
  }
  if (!emptiedSlotCount) {
    return slots;
  }
  return slots.filter((slot) => {
    return slot !== null;
  });
}

/**
 * Combines selector lists while keeping the first spelling of each normalized
 * selector.
 *
 * @param  {Array} firstSelectors   The selectors of the earlier rule.
 * @param  {Array} secondSelectors  The selectors of the later rule.
 * @return {Array}                  The unique selectors in their original order.
 */
function combineUniqueSelectors (firstSelectors, secondSelectors) {
  const seenSelectors = new Set();
  const combinedSelectors = [];
  for (const selector of [...firstSelectors, ...secondSelectors]) {
    const normalizedSelector = normalizeSelector(selector);
    if (seenSelectors.has(normalizedSelector)) {
      continue;
    }
    seenSelectors.add(normalizedSelector);
    combinedSelectors.push(selector);
  }
  return combinedSelectors;
}

/**
 * Encodes the property, minified value, and importance of one declaration as
 * the number of the part it adds to a declaration signature, reusing the part
 * already encoded for the same declaration.
 *
 * @param  {object} declaration  The property declaration.
 * @return {number}              The number of the declaration's signature part.
 */
function getDeclarationSignaturePart (declaration) {
  let signaturePart = signaturePartByDeclaration.get(declaration);
  if (signaturePart === undefined) {
    const minifiedValue = minifyValue(declaration);
    const importance = isImportantDeclaration(declaration) ? '!important' : '';
    const signaturePartText = JSON.stringify([declaration.property, minifiedValue + importance]);
    signaturePart = signaturePartIdentifiersByPart.get(signaturePartText);
    if (signaturePart === undefined) {
      signaturePart = signaturePartIdentifiersByPart.size;
      signaturePartIdentifiersByPart.set(signaturePartText, signaturePart);
    }
    signaturePartByDeclaration.set(declaration, signaturePart);
  }
  return signaturePart;
}

/**
 * Builds an exact signature for a body containing only property declarations.
 * Minified values make equivalent authored spellings comparable, while
 * declaration order and importance remain part of the signature.
 *
 * @param  {Array}       declarations  The declaration list being described.
 * @return {string|null}               The declaration signature, or null for nested content.
 */
function computePlainDeclarationSignature (declarations) {
  const signatureParts = [];
  for (const declaration of declarations) {
    if (!isPropertyDeclaration(declaration)) {
      return null;
    }
    signatureParts.push(getDeclarationSignaturePart(declaration));
  }
  return signatureParts.join(',');
}

/**
 * Builds an exact signature for a rule containing only property declarations.
 * The signature of a declaration list is built once and reused on every
 * rescan of the same rules, since the passes only ever replace a rule's
 * declaration list instead of changing it in place.
 *
 * @param  {object}      rule  The style rule being compared.
 * @return {number|null}       The number of the declaration signature, or null for nested content or an empty body.
 */
function getPlainDeclarationSignature (rule) {
  if (rule.type !== 'rule' || !rule.selectors?.length || !rule.declarations?.length) {
    return null;
  }
  let signature = signatureByDeclarations.get(rule.declarations);
  if (signature === undefined) {
    signature = identifySignature(computePlainDeclarationSignature(rule.declarations));
    signatureByDeclarations.set(rule.declarations, signature);
  }
  return signature;
}

/**
 * Returns the number a declaration signature text is given, giving it the
 * next number the first time it is seen.
 *
 * @param  {string|null} signatureText  The declaration signature, or null for nested content.
 * @return {number|null}                The signature's number, or null for nested content.
 */
function identifySignature (signatureText) {
  if (signatureText === null) {
    return null;
  }
  let signature = signatureIdentifiersBySignature.get(signatureText);
  if (signature === undefined) {
    signature = signatureIdentifiersBySignature.size;
    signatureIdentifiersBySignature.set(signatureText, signature);
  }
  return signature;
}

/**
 * Indexes the slots of every rule holding only plain declarations by their
 * declaration signature, in ascending order, along with the signature of each
 * slot, so a scan never looks a rule's signature up twice.
 *
 * @param  {Array}  slots  The sibling entries.
 * @return {object}        The `signatureBySlot` array, holding null for slots without one, and the `slotsBySignature` map of declaration signature to the ascending slots of the rules sharing it.
 */
function indexSlotsBySignature (slots) {
  const slotsBySignature = new Map();
  const signatureBySlot = slots.map((rule, slot) => {
    const signature = getPlainDeclarationSignature(rule);
    if (signature === null) {
      return null;
    }
    const signatureSlots = slotsBySignature.get(signature);
    if (signatureSlots) {
      signatureSlots.push(slot);
    } else {
      slotsBySignature.set(signature, [slot]);
    }
    return signature;
  });
  return {
    signatureBySlot,
    slotsBySignature
  };
}

/**
 * Reports whether the selectors of an earlier and a later rule with the same
 * declarations can be combined: into a single list, with every selector of
 * the combined list weighing the same.
 *
 * @param  {object}  earlierRule  The earlier rule.
 * @param  {object}  laterRule    The later rule.
 * @return {boolean}              True when the selectors can be combined.
 */
function canCombineIdenticalRuleSelectors (earlierRule, laterRule) {
  let combinableByLaterSelectors = combinableSelectorsBySelectors.get(earlierRule.selectors);
  if (!combinableByLaterSelectors) {
    combinableByLaterSelectors = new WeakMap();
    combinableSelectorsBySelectors.set(earlierRule.selectors, combinableByLaterSelectors);
  }
  let combinable = combinableByLaterSelectors.get(laterRule.selectors);
  if (combinable === undefined) {
    combinable = canCombineSelectorLists(earlierRule.selectors, laterRule.selectors);
    combinableByLaterSelectors.set(laterRule.selectors, combinable);
  }
  return combinable;
}

/**
 * Reports whether an earlier and a later selector list can be combined into a
 * single list, with every selector of the combined list weighing the same.
 *
 * @param  {Array}   earlierSelectors  The selectors of the earlier rule.
 * @param  {Array}   laterSelectors    The selectors of the later rule.
 * @return {boolean}                   True when the selectors can be combined.
 */
function canCombineSelectorLists (earlierSelectors, laterSelectors) {
  if (!canShareSelectorList(earlierSelectors, laterSelectors)) {
    return false;
  }
  // Two lists weighing the same throughout settle it without combining them
  return (
    selectorListsShareSpecificity(earlierSelectors, laterSelectors) ||
    selectorsShareSpecificity(combineUniqueSelectors(earlierSelectors, laterSelectors))
  );
}

/**
 * Finds the first earlier rule sharing a later rule's declaration signature
 * that the later rule can merge into, for rules that write nothing. Such
 * rules are only ever blocked by a barrier, so every rule from the last
 * barrier before the later rule on can move down to it.
 *
 * @param  {Array}         slots           The sibling entries, with emptied slots left as null.
 * @param  {object}        writeIndex      The index built by `createWriteIndex` for the slots.
 * @param  {Array<number>} signatureSlots  The ascending slots of the rules sharing the later rule's signature.
 * @param  {number}        laterSlot       The slot of the later rule.
 * @return {number}                        The slot of the earlier rule to merge into, or -1 when there is none.
 */
function findFirstMergeableNonWritingRule (slots, writeIndex, signatureSlots, laterSlot) {
  const lastBlockingIndex = findLastBlockingIndex(slots[signatureSlots[0]], writeIndex, laterSlot);
  for (let position = findFirstPositionAtLeast(signatureSlots, lastBlockingIndex); position < signatureSlots.length; position++) {
    const earlierSlot = signatureSlots[position];
    if (earlierSlot >= laterSlot) {
      return -1;
    }
    if (canCombineIdenticalRuleSelectors(slots[earlierSlot], slots[laterSlot])) {
      return earlierSlot;
    }
  }
  return -1;
}

/**
 * Finds the first earlier rule with the same declarations that a later rule
 * can merge into: their combined selectors must share a list and specificity,
 * and the earlier rule must move down to the later one without crossing a rule
 * that writes any of the same properties.
 *
 * @param  {Array}  slots           The sibling entries, with emptied slots left as null.
 * @param  {object} writeIndex      The index built by `createWriteIndex` for the slots.
 * @param  {object} signatureIndex  The index built by `indexSlotsBySignature` for the slots.
 * @param  {number} laterSlot       The slot of the later rule.
 * @return {number}                 The slot of the earlier rule to merge into, or -1 when there is none.
 */
function findIdenticalRuleToMergeInto (slots, writeIndex, signatureIndex, laterSlot) {
  const signature = signatureIndex.signatureBySlot[laterSlot];
  if (signature === null) {
    return -1;
  }
  const signatureSlots = signatureIndex.slotsBySignature.get(signature);
  const nearestPosition = findFirstPositionAtLeast(signatureSlots, laterSlot) - 1;
  if (nearestPosition < 0) {
    return -1;
  }
  const nearestSlot = signatureSlots[nearestPosition];
  const nearestRule = slots[nearestSlot];
  if (!writeIndex.getWrittenProperties(nearestRule).size) {
    return findFirstMergeableNonWritingRule(slots, writeIndex, signatureSlots, laterSlot);
  }
  // Rules sharing a signature write the same properties, so the nearest one
  // blocks every farther one from moving down, and is the only candidate
  const canMerge = (
    canCombineIdenticalRuleSelectors(nearestRule, slots[laterSlot]) &&
    canMoveRuleAcrossRange(nearestRule, writeIndex, nearestSlot, laterSlot, false)
  );
  return canMerge ? nearestSlot : -1;
}

/**
 * Combines identical declaration rules when the earlier one can move down to
 * the later one without crossing a rule that writes any of the same properties.
 * The merged rule takes the later slot, so the bodies it combines stay where
 * the later rule was.
 *
 * A merged rule's slot is emptied rather than spliced out, so every slot and
 * index stays valid. The merged rule keeps its slot, so the scan carries on
 * from the same later rule until no earlier rule can merge into it.
 *
 * @param  {Array} rules  The sibling entries to merge.
 * @return {Array}        The entries with safely relocatable identical rules combined.
 */
function mergeIdenticalRulesAcrossIndependentRules (rules) {
  const slots = [...rules];
  const writeIndex = createWriteIndex(slots, createWrittenPropertiesCache());
  const signatureIndex = indexSlotsBySignature(slots);
  let didMerge = false;
  let laterSlot = 0;
  while (laterSlot < slots.length) {
    const earlierSlot = findIdenticalRuleToMergeInto(slots, writeIndex, signatureIndex, laterSlot);
    if (earlierSlot < 0) {
      laterSlot++;
      continue;
    }
    const laterRule = slots[laterSlot];
    const earlierRule = slots[earlierSlot];
    slots[laterSlot] = {
      ...laterRule,
      selectors: combineUniqueSelectors(earlierRule.selectors, laterRule.selectors)
    };
    removeSortedIndex(signatureIndex.slotsBySignature.get(signatureIndex.signatureBySlot[earlierSlot]), earlierSlot);
    signatureIndex.signatureBySlot[earlierSlot] = null;
    writeIndex.removeEntry(earlierSlot);
    didMerge = true;
  }
  if (!didMerge) {
    return rules;
  }
  return slots.filter((slot) => {
    return slot !== null;
  });
}

/**
 * Reconsiders blocked pairs after merges relocate the rules that blocked them.
 * Each productive pass removes a rule, so this reaches a fixed point without
 * rerunning parsing or unrelated optimizations.
 *
 * @param  {Array} rules  The sibling rules to merge.
 * @return {Array}        Rules with all currently safe same-selector merges.
 */
function mergeSelectorRules (rules) {
  const mergeCaches = {
    profileByRule: new Map()
  };
  let previousRules = rules;
  while (true) {
    let mergedRules = mergeSelectorRulePass(previousRules, mergeCaches);
    while (mergedRules.length < previousRules.length) {
      previousRules = mergedRules;
      mergedRules = mergeSelectorRulePass(previousRules, mergeCaches);
    }
    const mergedIdenticalRules = mergeIdenticalRulesAcrossIndependentRules(mergedRules);
    if (mergedIdenticalRules.length === mergedRules.length) {
      return mergedRules;
    }
    previousRules = mergedIdenticalRules;
  }
}

export {
  clearSelectorKeyCache,
  mergeSelectorRules
};
