/**
 * @file Folds a rule into the rule that follows it when the later rule restates everything the earlier one declares, so the two can share a selector list.
 */

import {
  expandToLeafProperties,
  getLonghandsOf
} from '../../declarations/config.js';
import { POSITIONAL_SHORTHAND_NAMES } from '../../declarations/fold.js';
import {
  canBuildPartialShorthand,
  PARTIAL_MERGE_SHORTHANDS
} from '../../declarations/merge.js';
import { minifyValue } from '../../value/minify.js';
import {
  canShareDescribedSelectorLists,
  canShareSelectorList,
  getSelectorListVendors
} from '../selectors.js';

import {
  collectWrittenLeafProperties,
  expandToOverridableProperties,
  getEntryWrittenLeafProperties,
  isPropertyDeclaration,
  propertySetsOverlap
} from './declaration-writes.js';
import {
  createIdSet,
  createInterner
} from './id-sets.js';
import { selectorsShareNestingParent } from './nest-rules.js';
import { normalizeSelector } from './selector-normalization.js';
import { findFirstPositionAtLeast } from './sorted-indexes.js';
import { selectorsShareSpecificity } from './specificity.js';
import { failedRunEnd, packRun } from './wasm-runs.js';

/**
 * Returns a declaration's value in its minified spelling, so values that differ
 * only in how they are written, such as `rgb(255, 0, 0)` and `#F00`, compare as
 * equal.
 *
 * @param  {object} declaration  The AST declaration node.
 * @return {string}              The minified value, or an empty string when there is none.
 */
function getComparableValue (declaration) {
  return declaration.value ? minifyValue(declaration) : '';
}

/**
 * Memoizes the whitespace-normalized form of each selector seen. Selector
 * whitespace never changes for a given string, so each distinct selector is
 * rewritten once rather than once per run measure that interns it.
 *
 * @type {Map<string, string>}
 */
const whitespaceNormalizedSelectors = new Map();

/**
 * Trims a selector and collapses its whitespace, so selectors that differ only
 * in spacing compare as the same selector.
 *
 * @param  {string} selector  The selector string.
 * @return {string}           The selector with its whitespace normalized.
 */
function normalizeSelectorWhitespace (selector) {
  let normalized = whitespaceNormalizedSelectors.get(selector);
  if (normalized === undefined) {
    // Normalize whitespace to single spaces for consistent comparison
    normalized = selector.trim().replace(/\s+/g, ' ');
    whitespaceNormalizedSelectors.set(selector, normalized);
  }
  return normalized;
}

/**
 * Removes duplicate selectors from a combined selector list by normalizing
 * whitespace and preserving the first occurrence of each unique selector.
 *
 * @param  {Array} selectors  The selector strings to deduplicate.
 * @return {Array}            A new array with duplicate selectors removed.
 */
function deduplicateSelectors (selectors) {
  const seen = new Set();
  return selectors.filter((selector) => {
    const normalized = normalizeSelectorWhitespace(selector);
    if (seen.has(normalized)) {
      return false;
    }
    seen.add(normalized);
    return true;
  });
}

/**
 * The split of each declaration list into plain declarations and nested
 * blocks, memoized for as long as the list lives. Merge passes only ever
 * replace a rule's declaration list instead of changing it in place, and many
 * of the run measures ask for the split of the same body several times.
 *
 * @type {WeakMap<Array, object>}
 */
const partitionByDeclarations = new WeakMap();
const NO_NESTED_BLOCKS = [];

/**
 * Splits a rule body into the declarations it sets directly and the blocks
 * nested inside it, reusing the split already worked out for the same list.
 * The returned lists are shared, so they must not be changed.
 *
 * @param  {Array}  declarations  The rule body entries.
 * @return {object}               The body's `plainDeclarations` and `nestedBlocks`.
 */
function partitionRuleBody (declarations) {
  let partition = partitionByDeclarations.get(declarations);
  if (!partition) {
    // Most rules contain no nested blocks. Keep the existing declaration
    // array (and everything cached for it) in that case.
    let plainDeclarations = declarations || [];
    let nestedBlocks = NO_NESTED_BLOCKS;
    const firstBlock = plainDeclarations.findIndex((entry) => !entry.property);
    if (firstBlock !== -1) {
      plainDeclarations = declarations.slice(0, firstBlock);
      nestedBlocks = [];
      for (let index = firstBlock; index < declarations.length; index++) {
        const entry = declarations[index];
        (entry.property ? plainDeclarations : nestedBlocks).push(entry);
      }
    }
    partition = {
      nestedBlocks,
      plainDeclarations
    };
    if (declarations) {
      partitionByDeclarations.set(declarations, partition);
    }
  }
  return partition;
}

/**
 * Describes a block nested inside a rule precisely enough to tell whether two
 * rules nest the very same thing. Only plain nested rules can be described: an
 * at-rule nested in a rule carries a prelude that decides when its body applies,
 * so it is reported as indescribable rather than guessed at.
 *
 * @param  {object}      block  A block nested inside a rule body.
 * @return {string|null}        The signature, or null when the block cannot be described.
 */
function nestedBlockSignature (block) {
  if (block.type !== 'rule' || !block.selectors?.length) {
    return null;
  }
  const {
    nestedBlocks,
    plainDeclarations
  } = partitionRuleBody(block.declarations);
  const declarationParts = plainDeclarations.map((declaration) => {
    return declaration.property + ':' + getComparableValue(declaration);
  });
  const nestedParts = nestedBlocksSignature(nestedBlocks);
  if (nestedParts === null) {
    return null;
  }
  const selectors = block.selectors.map(normalizeSelector).join(',');
  return selectors + '{' + declarationParts.join(';') + nestedParts + '}';
}

/**
 * The combined signature of each list of nested blocks examined during the
 * current stylesheet. A rule body's split is reused for as long as its
 * declaration list lives, so the same list is asked for its signature over
 * and over, and every part of one that repeats only has to be described once.
 *
 * @type {WeakMap<Array, string|null>}
 */
let signatureByNestedBlocks = new WeakMap();

/**
 * Describes every block nested in a rule body as one comparable string, in the
 * order the blocks are written, since that order decides which of them wins a
 * conflict.
 *
 * @param  {Array}       nestedBlocks  The blocks nested in a rule body.
 * @return {string|null}               The combined signature, or null when any block cannot be described.
 */
function computeNestedBlocksSignature (nestedBlocks) {
  let combined = '';
  for (const block of nestedBlocks) {
    const signature = nestedBlockSignature(block);
    if (signature === null) {
      return null;
    }
    combined += signature;
  }
  return combined;
}

/**
 * Describes the blocks nested in a rule body, reusing the description worked
 * out for the same list.
 *
 * @param  {Array}       nestedBlocks  The blocks nested in a rule body.
 * @return {string|null}               The combined signature, or null when any block cannot be described.
 */
function nestedBlocksSignature (nestedBlocks) {
  let signature = signatureByNestedBlocks.get(nestedBlocks);
  if (signature === undefined) {
    signature = computeNestedBlocksSignature(nestedBlocks);
    signatureByNestedBlocks.set(nestedBlocks, signature);
  }
  return signature;
}

/**
 * Discards every memoized nested block signature. The minifier calls this
 * around each stylesheet, so the cache does not outlive the pass that filled
 * it, and a signature built from values minified under another stylesheet's
 * `@charset` is never reused.
 */
function clearNestedBlocksSignatureCache () {
  signatureByNestedBlocks = new WeakMap();
}

/**
 * Whether a merge that would split a partial shorthand, or split a shorthand
 * from the longhands a later rule could fold into it, is held back. The
 * optimizer lifts the hold to compare the result against the merged output, so
 * `blocked` records that a merge was actually held back in the current run.
 * `heldBackCount` only ever grows, so comparing it before and after a pass
 * tells whether that pass held a merge back, and so whether lifting the hold
 * could change what the pass produces.
 *
 * @type {{enforced: boolean, blocked: boolean, heldBackCount: number}}
 */
const partialShorthandGuard = {
  enforced: true,
  blocked: false,
  heldBackCount: 0
};

/**
 * Sets whether merges that would split a partial shorthand are held back, and
 * clears the record of any held back in an earlier run.
 *
 * @param {boolean} enforced  True to hold such merges back, false to allow them.
 */
function setPartialShorthandGuard (enforced) {
  partialShorthandGuard.enforced = enforced;
  partialShorthandGuard.blocked = false;
}

/**
 * Reports whether the current run held back a merge that would split a partial shorthand.
 *
 * @return {boolean} True when such a merge was held back.
 */
function wasPartialShorthandMergeBlocked () {
  return partialShorthandGuard.blocked;
}

/**
 * Reports whether merges that would split a partial shorthand are currently
 * held back.
 *
 * @return {boolean} True when the guard is enforced.
 */
function isPartialShorthandGuardEnforced () {
  return partialShorthandGuard.enforced;
}

/**
 * Counts every merge held back to keep a partial shorthand whole, across every
 * run. A pass that leaves the count unchanged produced exactly what it would
 * have with the guard lifted.
 *
 * @return {number} The number of merges held back so far.
 */
function countHeldBackPartialShorthandMerges () {
  return partialShorthandGuard.heldBackCount;
}

/**
 * Records that a merge was held back to keep a partial shorthand whole. Reusing
 * a result that held a merge back counts as holding it back again, since the
 * reused result still depends on the guard.
 */
function recordHeldBackPartialShorthandMerge () {
  partialShorthandGuard.blocked = true;
  partialShorthandGuard.heldBackCount++;
}

/**
 * The positional shorthands each rule of the list being merged declares that a
 * later rule with the same selectors overrides one of the longhands of. Once
 * the two rules share one body, the override can fold into the shorthand, as
 * `margin:0;margin-left:1px` becomes `margin:0 0 0 1px`.
 *
 * @type {WeakMap<object, Set<string>>}
 */
let foldableShorthandsByRule = new WeakMap();

/**
 * Builds the key two rules must share to be read as having the same selectors,
 * whatever order or spelling the selectors are written in.
 *
 * @param  {Array}  selectors  The rule's selector strings.
 * @return {string}            The normalized, order independent selector key.
 */
function buildSelectorListKey (selectors) {
  return selectors.map((selector) => {
    return normalizeSelector(selector);
  }).sort().join(',');
}

/**
 * The selector list key of each selector array seen during the current
 * stylesheet. Passes replace a rule's selectors with a new array rather than
 * changing the array in place, so a key stays valid for as long as its array
 * lives, across every merge.
 *
 * @type {WeakMap<Array, string>}
 */
const selectorListKeyBySelectors = new WeakMap();

/**
 * Returns the selector list key of a rule's selectors, building it the first
 * time the array is seen and reusing it on every later pass.
 *
 * @param  {Array}  selectors  The rule's selector strings.
 * @return {string}            The normalized, order independent selector key.
 */
function getSelectorListKey (selectors) {
  let selectorListKey = selectorListKeyBySelectors.get(selectors);
  if (selectorListKey === undefined) {
    selectorListKey = buildSelectorListKey(selectors);
    selectorListKeyBySelectors.set(selectors, selectorListKey);
  }
  return selectorListKey;
}

// Only positional shorthands and their longhands affect this guard. Avoid
// constructing selector keys and property sets for every other rule.
const POSITIONAL_SHORTHANDS = new Set(POSITIONAL_SHORTHAND_NAMES);
const POSITIONAL_LONGHANDS = new Set(POSITIONAL_SHORTHAND_NAMES.flatMap((name) => {
  return [...getLonghandsOf(name)];
}));

/**
 * Finds positional shorthands followed by a longhand on the same selectors.
 *
 * @param  {Array}   rules  The sibling entries about to be merged.
 * @return {WeakMap}        The potentially foldable shorthands by rule.
 */
function findShorthandsFoldableAcrossRules (rules) {
  const foldableShorthands = new WeakMap();
  const laterPropertiesBySelectorKey = new Map();
  for (let index = rules.length - 1; index >= 0; index--) {
    const rule = rules[index];
    if (rule.type !== 'rule' || !rule.selectors?.length) {
      continue;
    }
    let selectorKey;
    let additions;
    for (const { property } of rule.declarations || []) {
      if (POSITIONAL_LONGHANDS.has(property)) {
        additions ??= [];
        additions.push(property);
      }
      if (laterPropertiesBySelectorKey.size && POSITIONAL_SHORTHANDS.has(property)) {
        selectorKey ??= getSelectorListKey(rule.selectors);
        const later = laterPropertiesBySelectorKey.get(selectorKey);
        if (later && propertySetsOverlap(later, getLonghandsOf(property))) {
          const foldable = foldableShorthands.get(rule) || new Set();
          foldable.add(property);
          foldableShorthands.set(rule, foldable);
        }
      }
    }
    if (additions) {
      selectorKey ??= getSelectorListKey(rule.selectors);
      const later = laterPropertiesBySelectorKey.get(selectorKey);
      if (later) {
        for (const property of additions) {
          later.add(property);
        }
      } else {
        laterPropertiesBySelectorKey.set(selectorKey, new Set(additions));
      }
    }
  }
  return foldableShorthands;
}

/**
 * Reports whether moving declarations out of a rule would take away a
 * shorthand that a later rule with the same selectors could fold its longhands
 * into.
 *
 * @param  {object}  rule         The rule the declarations would move out of.
 * @param  {Set}     movedLeaves  The leaf properties that would move out of the rule.
 * @return {boolean}              True when a foldable shorthand would move away.
 */
function movingSplitsFoldableShorthand (rule, movedLeaves) {
  const foldableShorthands = foldableShorthandsByRule.get(rule);
  if (!foldableShorthands) {
    return false;
  }
  for (const shorthand of foldableShorthands) {
    for (const leafProperty of expandToLeafProperties(shorthand)) {
      if (movedLeaves.has(leafProperty)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * The property names each list of declarations declares, memoized for as long
 * as the list lives. Merge passes only ever replace a rule's declaration list
 * instead of changing it in place, so a memoized set stays valid, and the
 * guard asks what a rule declares once per candidate merge against it.
 *
 * @type {WeakMap<Array, Set<string>>}
 */
const declaredPropertiesByDeclarations = new WeakMap();

/**
 * Lists the properties a rule's body declares directly, reusing the set
 * already built for the same declaration list.
 *
 * @param  {object} rule  The AST rule node.
 * @return {Set}          The property names the rule declares directly.
 */
function getDeclaredProperties (rule) {
  let declaredProperties = declaredPropertiesByDeclarations.get(rule.declarations);
  if (!declaredProperties) {
    declaredProperties = new Set(partitionRuleBody(rule.declarations).plainDeclarations.map((declaration) => {
      return declaration.property;
    }));
    declaredPropertiesByDeclarations.set(rule.declarations, declaredProperties);
  }
  return declaredProperties;
}

/**
 * The leaf properties each partial shorthand writes to, listed once at load
 * time rather than spread out of their memoized set on every ask.
 *
 * @type {Map<string, Array<string>>}
 */
const PARTIAL_MERGE_LEAF_LISTS = new Map(PARTIAL_MERGE_SHORTHANDS.map((shorthand) => {
  return [shorthand, [...expandToLeafProperties(shorthand)]];
}));

/**
 * Reports whether moving declarations out of a rule would stop the rule from
 * being written as a partial shorthand it can be written as now. A partial
 * shorthand resets the longhands it leaves out, so once a moved longhand is
 * stated in the shared rule instead, the shorthand written from what remains
 * would cancel that value. A shorthand is not lost when the rule the
 * declarations move into, `keepingRule`, can write that shorthand itself, since
 * the merged rule keeps every longhand it needs. Moving a shorthand that a later
 * rule could fold its longhands into counts as well, since the fold is lost
 * along with it.
 *
 * @param  {object}  rule             The rule the declarations would move out of.
 * @param  {Set}     movedProperties  The property names that would move out of the rule.
 * @param  {Set}     keptProperties   The property names the rule the moved declarations join already declares.
 * @return {boolean}                  True when a partial or foldable shorthand the rule has would be lost.
 */
function movingBreaksPartialShorthand (rule, movedProperties, keptProperties) {
  const declaredProperties = getDeclaredProperties(rule);
  const movedLeaves = new Set();
  for (const property of movedProperties) {
    for (const leafProperty of expandToLeafProperties(property)) {
      movedLeaves.add(leafProperty);
    }
  }
  for (const shorthand of PARTIAL_MERGE_SHORTHANDS) {
    if (!canBuildPartialShorthand(shorthand, declaredProperties) || canBuildPartialShorthand(shorthand, keptProperties)) {
      continue;
    }
    const breaksShorthand = PARTIAL_MERGE_LEAF_LISTS.get(shorthand).some((leafProperty) => {
      return movedLeaves.has(leafProperty);
    });
    if (breaksShorthand) {
      return true;
    }
  }
  return movingSplitsFoldableShorthand(rule, movedLeaves);
}

/**
 * Holds back a merge that would split a partial shorthand, or a shorthand a
 * later rule could fold its longhands into, while the guard is enforced. Whether such a merge pays off depends on the rules around it, so
 * the optimizer compares the output with and without it instead.
 *
 * @param  {object}  rule             The rule the declarations would move out of.
 * @param  {Set}     movedProperties  The property names that would move out of the rule.
 * @param  {Set}     keptProperties   The property names the rule the moved declarations join already declares.
 * @return {boolean}                  True when the merge is held back.
 */
function holdsBackPartialShorthandMerge (rule, movedProperties, keptProperties) {
  if (!partialShorthandGuard.enforced || !movingBreaksPartialShorthand(rule, movedProperties, keptProperties)) {
    return false;
  }
  recordHeldBackPartialShorthandMerge();
  return true;
}

/**
 * Reports whether a later rule restates every one of a list of declarations
 * with an equal value. The check stops at the first declaration that is not
 * restated, so the values of the rest are never compared.
 *
 * @param  {Array}   declarations  The declarations that must be restated.
 * @param  {Array}   later         The later rule's plain declarations.
 * @return {boolean}               True if every earlier property is restated by the later rule.
 */
function isRestatedBy (declarations, later) {
  // Small bodies are much cheaper to scan than to turn into maps. Keep the
  // last declaration of each property in both cases, including fallbacks.
  if (later.length <= 8) {
    for (const declaration of declarations) {
      let index = later.length - 1;
      while (index >= 0 && later[index].property !== declaration.property) {
        index--;
      }
      if (index < 0 || getComparableValue(later[index]) !== getComparableValue(declaration)) {
        return false;
      }
    }
    return true;
  }
  const byProperty = new Map();
  for (const declaration of later) {
    byProperty.set(declaration.property, declaration);
  }
  return declarations.every((declaration) => {
    const match = byProperty.get(declaration.property);
    return match && getComparableValue(match) === getComparableValue(declaration);
  });
}

/**
 * Reports whether folding a rule into the rule that restates it is worth the
 * selectors the fold writes again. The fold repeats the later rule's selectors
 * in the shared rule and in the remainder, which only pays off when the result
 * is no larger, or when the shared selectors have a common nesting parent that
 * nesting can later write just once.
 *
 * @param  {Array}   foldedRules    The shared rule and any remainder the fold produces.
 * @param  {Array}   originalRules  The two rules the fold replaces.
 * @return {boolean}                True when the fold should go ahead.
 */
function paysForRepeatedSelectors (foldedRules, originalRules) {
  return (
    calculateRunSize(foldedRules) <= calculateRunSize(originalRules) ||
    selectorsShareNestingParent(foldedRules[0].selectors || [])
  );
}

/**
 * Combines an earlier rule with the rule that follows it when everything the
 * earlier one styles is restated by the later one, so the earlier selector can
 * simply join the later rule's shared part and the remainder stays behind in a
 * rule of its own.
 *
 * Both rules have to nest the same blocks. A block nested in only one of them
 * would either be lost or start matching the other rule's selector, neither of
 * which the two rules said.
 *
 * @param  {object}     previousRule  The rule immediately in front of `rule`.
 * @param  {object}     rule          The rule being folded into its predecessor.
 * @return {Array|null}               The rules that replace the pair, or null when they cannot be combined.
 */
function mergeRuleIntoPredecessor (previousRule, rule) {
  const isMergeableRulePair = (
    previousRule?.type === 'rule' &&
    previousRule.selectors?.length &&
    rule.type === 'rule' &&
    rule.selectors?.length
  );
  if (!isMergeableRulePair) {
    return null;
  }
  const previousBody = partitionRuleBody(previousRule.declarations);
  const currentBody = partitionRuleBody(rule.declarations);
  if (!previousBody.plainDeclarations.length || !currentBody.plainDeclarations.length) {
    return null;
  }
  if (!isRestatedBy(previousBody.plainDeclarations, currentBody.plainDeclarations) ||
    hasAllProperty(rule) || !canShareSelectorList(previousRule.selectors, rule.selectors)) {
    return null;
  }
  const previousNesting = nestedBlocksSignature(previousBody.nestedBlocks);
  const currentNesting = nestedBlocksSignature(currentBody.nestedBlocks);
  if (previousNesting === null || previousNesting !== currentNesting) {
    return null;
  }
  const combinedSelectors = deduplicateSelectors([...previousRule.selectors, ...rule.selectors]);
  if (previousBody.nestedBlocks.length && !selectorsShareSpecificity(combinedSelectors)) {
    return null;
  }
  const restatedProperties = new Set(
    previousBody.plainDeclarations.map((declaration) => {
      return declaration.property;
    })
  );
  if (holdsBackPartialShorthandMerge(rule, restatedProperties, getDeclaredProperties(previousRule))) {
    return null;
  }
  const remainingDeclarations = currentBody.plainDeclarations.filter((declaration) => {
    return !restatedProperties.has(declaration.property);
  });
  const merged = [{ ...previousRule, selectors: combinedSelectors }];
  if (remainingDeclarations.length) {
    merged.push({ ...rule, declarations: remainingDeclarations });
  }
  if (!paysForRepeatedSelectors(merged, [previousRule, rule])) {
    return null;
  }
  return merged;
}

/**
 * Finds properties that are present in all adjacent rules with matching values.
 *
 * @param  {Array} adjacentRules  The consecutive rule nodes to compare.
 * @return {Map}                  Map of property name to value for properties common to all rules.
 */
function findCommonProperties (adjacentRules) {
  if (adjacentRules.length < 2) {
    return new Map();
  }

  const firstRuleBody = partitionRuleBody(adjacentRules[0].declarations);
  const commonProperties = new Map(
    firstRuleBody.plainDeclarations.map((declaration) => {
      return [declaration.property, getComparableValue(declaration)];
    })
  );

  for (let ruleIndex = 1; ruleIndex < adjacentRules.length; ruleIndex++) {
    const currentRuleBody = partitionRuleBody(adjacentRules[ruleIndex].declarations);
    const currentValueByProperty = new Map(
      currentRuleBody.plainDeclarations.map((declaration) => {
        return [declaration.property, getComparableValue(declaration)];
      })
    );

    for (const [property, value] of commonProperties) {
      if (currentValueByProperty.get(property) !== value) {
        commonProperties.delete(property);
      }
    }
  }

  return commonProperties;
}

/**
 * Checks if a rule contains the `all` property, which resets all other properties.
 *
 * @param  {object}  rule  The rule node to check.
 * @return {boolean}       True if the rule contains the `all` property.
 */
function hasAllProperty (rule) {
  const ruleBody = partitionRuleBody(rule.declarations);
  return ruleBody.plainDeclarations.some((declaration) => {
    return declaration.property === 'all';
  });
}

/**
 * Checks if any rule in a list contains the `all` property.
 *
 * @param  {Array}   rules  The rule nodes to check.
 * @return {boolean}        True if any rule contains the `all` property.
 */
function anyRuleHasAllProperty (rules) {
  return rules.some(hasAllProperty);
}

/**
 * Checks if any rule has nested blocks.
 *
 * @param  {Array}   rules  The rule nodes to check.
 * @return {boolean}        True if any rule has nested blocks.
 */
function anyRuleHasNestedBlocks (rules) {
  return rules.some((rule) => {
    const ruleBody = partitionRuleBody(rule.declarations);
    return ruleBody.nestedBlocks.length > 0;
  });
}

/**
 * Divides a rule's plain declarations by whether every adjacent rule shares
 * them, so the shared ones can move into one merged rule.
 *
 * @param  {Array}  declarations  The rule's plain declarations.
 * @param  {Map}    commonProps   The properties common to all adjacent rules.
 * @return {object}               The `sharedDeclarations` and `remainingDeclarations`.
 */
function splitSharedDeclarations (declarations, commonProps) {
  const sharedDeclarations = declarations.filter((declaration) => {
    return commonProps.has(declaration.property);
  });
  const remainingDeclarations = declarations.filter((declaration) => {
    return !commonProps.has(declaration.property);
  });
  return {
    remainingDeclarations,
    sharedDeclarations
  };
}

/**
 * Reports whether a declaration that stays behind writes to a leaf property
 * that a shared declaration also writes to, such as `margin-top` beside a shared
 * `margin`. Moving the shared declaration past it would change which one wins.
 *
 * @param  {Array}   declarationSplits  The shared and remaining declarations of each adjacent rule.
 * @return {boolean}                    True when a remaining declaration overlaps a shared one.
 */
function remainingDeclarationOverlapsShared (declarationSplits) {
  const sharedLeafProperties = new Set();
  for (const split of declarationSplits) {
    for (const declaration of split.sharedDeclarations) {
      for (const leafProperty of expandToOverridableProperties(declaration.property)) {
        sharedLeafProperties.add(leafProperty);
      }
    }
  }
  return declarationSplits.some((split) => {
    return split.remainingDeclarations.some((declaration) => {
      return [...expandToOverridableProperties(declaration.property)].some((leafProperty) => {
        return sharedLeafProperties.has(leafProperty);
      });
    });
  });
}

/**
 * Reports whether a rule declares some property more than once, such as a
 * fallback value written before the one browsers support. Only one of those
 * values could be shared, so such rules are never combined.
 *
 * @param  {Array}   rules  The rule nodes to check.
 * @return {boolean}        True when any rule declares a property more than once.
 */
function anyRuleRepeatsProperty (rules) {
  return rules.some((rule) => {
    const ruleBody = partitionRuleBody(rule.declarations);
    const properties = ruleBody.plainDeclarations.map((declaration) => {
      return declaration.property;
    });
    return new Set(properties).size !== properties.length;
  });
}

/**
 * Reports whether every adjacent rule restates each property the first rule
 * declares. Only then can the first rule's whole body move into the merged
 * rule, since a rule missing one of those properties would pick it up.
 *
 * @param  {Array}   adjacentRules  The consecutive rule nodes to merge.
 * @return {boolean}                True when no rule is missing a property of the first rule.
 */
function everyRuleRestatesFirstRuleProperties (adjacentRules) {
  const propertiesByRule = adjacentRules.map((rule) => {
    const ruleBody = partitionRuleBody(rule.declarations);
    return new Set(ruleBody.plainDeclarations.map((declaration) => {
      return declaration.property;
    }));
  });
  const firstRuleProperties = [...propertiesByRule[0]];
  return propertiesByRule.every((properties) => {
    return firstRuleProperties.every((property) => {
      return properties.has(property);
    });
  });
}

/**
 * Combines the selectors of every rule in a run, without duplicates.
 *
 * @param  {Array} adjacentRules  The consecutive rule nodes in the run.
 * @return {Array}                The combined selectors.
 */
function combineSelectors (adjacentRules) {
  const combinedSelectors = [];
  for (const rule of adjacentRules) {
    combinedSelectors.push(...rule.selectors);
  }
  return deduplicateSelectors(combinedSelectors);
}

/**
 * Builds the merge for a run in which every rule restates the first rule's
 * properties. The first rule's body moves into one rule carrying every selector,
 * and each later rule keeps only the declarations that differ from the first's.
 *
 * @param  {Array}      adjacentRules  The consecutive rule nodes to merge.
 * @return {Array|null}                The rules replacing the run, or null when a restated declaration cannot move up.
 */
function buildFirstRuleMerge (adjacentRules) {
  const firstRuleBody = partitionRuleBody(adjacentRules[0].declarations);
  const mergedRule = {
    ...adjacentRules[0],
    selectors: combineSelectors(adjacentRules),
    declarations: firstRuleBody.plainDeclarations
  };

  const result = [mergedRule];

  const keptDeclarations = [];
  const restatedDeclarations = [];
  for (let ruleIndex = 1; ruleIndex < adjacentRules.length; ruleIndex++) {
    const rule = adjacentRules[ruleIndex];
    const ruleBody = partitionRuleBody(rule.declarations);
    const differingDeclarations = ruleBody.plainDeclarations.filter((declaration) => {
      const firstRuleValue = firstRuleBody.plainDeclarations.find((decl) => {
        return decl.property === declaration.property;
      });
      if (!firstRuleValue) {
        return true;
      }
      return getComparableValue(declaration) !== getComparableValue(firstRuleValue);
    });
    keptDeclarations.push(...differingDeclarations);
    const restatedInRule = ruleBody.plainDeclarations.filter((declaration) => {
      return !differingDeclarations.includes(declaration);
    });
    restatedDeclarations.push(...restatedInRule);
    if (holdsBackPartialShorthandMerge(rule, new Set(restatedInRule.map((declaration) => {
      return declaration.property;
    })), getDeclaredProperties(adjacentRules[0]))) {
      return null;
    }

    if (differingDeclarations.length > 0) {
      result.push({
        ...rule,
        declarations: differingDeclarations
      });
    }
  }

  // A restated declaration is dropped here and takes effect from the merged
  // rule instead, so it would lose to any kept declaration it shares a property with.
  const keptProperties = collectWrittenLeafProperties(keptDeclarations);
  if (propertySetsOverlap(keptProperties, collectWrittenLeafProperties(restatedDeclarations))) {
    return null;
  }
  return result;
}

/**
 * Builds the merge for a run in which some rules lack a property the first rule
 * has. The shared declarations move into one rule carrying every selector, and
 * each rule keeps the declarations it does not share in a rule of its own.
 *
 * @param  {Array}      adjacentRules  The consecutive rule nodes to merge.
 * @param  {Map}        commonProps    The properties common to all rules.
 * @return {Array|null}                The rules replacing the run, or null when the shared declarations cannot move.
 */
function buildSharedDeclarationMerge (adjacentRules, commonProps) {
  const declarationSplits = adjacentRules.map((rule) => {
    const ruleBody = partitionRuleBody(rule.declarations);
    return splitSharedDeclarations(ruleBody.plainDeclarations, commonProps);
  });
  if (remainingDeclarationOverlapsShared(declarationSplits)) {
    return null;
  }
  const mergedProperties = new Set(declarationSplits[0].sharedDeclarations.map((declaration) => {
    return declaration.property;
  }));
  const movesPartialShorthandAway = adjacentRules.some((rule, ruleIndex) => {
    return holdsBackPartialShorthandMerge(rule, new Set(declarationSplits[ruleIndex].sharedDeclarations.map((declaration) => {
      return declaration.property;
    })), mergedProperties);
  });
  if (movesPartialShorthandAway) {
    return null;
  }

  const remainingRules = adjacentRules.map((rule, ruleIndex) => {
    return {
      ...rule,
      declarations: declarationSplits[ruleIndex].remainingDeclarations
    };
  }).filter((rule) => {
    return rule.declarations.length > 0;
  });
  const mergedRule = {
    ...adjacentRules[0],
    selectors: combineSelectors(adjacentRules),
    declarations: declarationSplits[0].sharedDeclarations
  };
  return [mergedRule, ...remainingRules];
}

/**
 * Calculates the approximate character size of a run of rules.
 *
 * @param  {Array}  rules  The rule nodes.
 * @return {number}        The total character count of the rules.
 */
function calculateRunSize (rules) {
  return rules.reduce((sum, rule) => {
    return sum + calculateRuleSize(rule);
  }, 0);
}

/**
 * Combines adjacent rules that share common properties, as long as the result
 * is smaller than the rules it replaces.
 *
 * @param  {Array} adjacentRules  The consecutive rule nodes to merge.
 * @param  {Map}   commonProps    The properties common to all rules.
 * @return {Array}                The rules after merging common properties.
 */
function mergeCommonProperties (adjacentRules, commonProps) {
  if (commonProps.size === 0) {
    return adjacentRules;
  }

  // Skip merging if any rule has the `all` property
  if (anyRuleHasAllProperty(adjacentRules)) {
    return adjacentRules;
  }

  // Skip merging if any rule has nested blocks
  if (anyRuleHasNestedBlocks(adjacentRules)) {
    return adjacentRules;
  }

  if (anyRuleRepeatsProperty(adjacentRules)) {
    return adjacentRules;
  }

  const result = everyRuleRestatesFirstRuleProperties(adjacentRules) ?
    buildFirstRuleMerge(adjacentRules) :
    buildSharedDeclarationMerge(adjacentRules, commonProps);

  // Check if the merge actually reduces size
  if (!result || calculateRunSize(result) >= calculateRunSize(adjacentRules)) {
    return adjacentRules;
  }

  return result;
}

/**
 * Calculates the approximate character size of a rule's selectors.
 *
 * @param  {object} rule  The rule node.
 * @return {number}       The total character count of all selectors.
 */
function calculateSelectorSize (rule) {
  if (!rule.selectors) {
    return 0;
  }
  return rule.selectors.join(',').length;
}

/**
 * Calculates the approximate character size of a rule's declarations.
 *
 * @param  {object} rule  The rule node.
 * @return {number}       The total character count of all declarations.
 */
function calculateDeclarationSize (rule) {
  const ruleBody = partitionRuleBody(rule.declarations);
  let size = 0;
  for (const declaration of ruleBody.plainDeclarations) {
    size += declaration.property.length + 1 + (declaration.value || '').length;
  }
  return size;
}

/**
 * Calculates the approximate character size of a rule.
 *
 * @param  {object} rule  The rule node.
 * @return {number}       The total character count of the rule.
 */
function calculateRuleSize (rule) {
  return calculateSelectorSize(rule) + calculateDeclarationSize(rule);
}

/**
 * Combines a run of adjacent rules that share common properties, leaving a run
 * of fewer than two rules as it is.
 *
 * @param  {Array} adjacentRules  The consecutive rule nodes in the run.
 * @return {Array}                The rules after merging common properties.
 */
function mergeAdjacentRuleRun (adjacentRules) {
  if (adjacentRules.length < 2) {
    return adjacentRules;
  }
  const commonProps = findCommonProperties(adjacentRules);
  return mergeCommonProperties(adjacentRules, commonProps);
}

/**
 * Creates the index `foldIntoRestatingRule` uses to find, without walking back
 * through every earlier rule, the one earlier rule a rule could be folded into.
 * Entries must be recorded as they are added to the merged rules, and recorded
 * again when a merge replaces them.
 *
 * @return {object} The empty fold index.
 */
function createFoldIndex () {
  return {
    // The last entry that is neither a comment nor a rule with selectors
    lastBarrierIndex: -1,
    // The last rule that writes `all`
    lastAllWriterIndex: -1,
    // The last rule that writes any property
    lastWriterIndex: -1,
    // The last rule that writes each leaf property
    lastWriterIndexByProperty: new Map(),
    // The ascending indexes of the rules that have a shared nesting parent
    nestableIndexes: [],
    // The rules a fold split off as the remainder of the rule it folded
    splitRemainders: new WeakSet(),
    writtenPropertiesByEntry: new WeakMap()
  };
}

/**
 * Returns every leaf property an entry writes, including within its nested
 * blocks, computing it only once for each entry.
 *
 * @param  {object} foldIndex  The index from `createFoldIndex`.
 * @param  {object} entry      The AST entry.
 * @return {Set}               The leaf property names the entry writes.
 */
function getFoldEntryWrites (foldIndex, entry) {
  let writtenProperties = foldIndex.writtenPropertiesByEntry.get(entry);
  if (!writtenProperties) {
    writtenProperties = getEntryWrittenLeafProperties(entry);
    foldIndex.writtenPropertiesByEntry.set(entry, writtenProperties);
  }
  return writtenProperties;
}

/**
 * Records whether the rule at an index has a shared nesting parent, replacing
 * what was recorded for the rule that held the index before.
 *
 * @param {object} foldIndex  The index from `createFoldIndex`.
 * @param {object} rule       The AST rule node now at the index.
 * @param {number} index      The rule's index within the merged rules.
 */
function recordNestableRule (foldIndex, rule, index) {
  const { nestableIndexes } = foldIndex;
  if (rule.selectors?.length === 1 && !nestableIndexes.length) {
    return;
  }
  const position = findFirstPositionAtLeast(nestableIndexes, index);
  const wasNestable = nestableIndexes[position] === index;
  const isNestable = selectorsShareNestingParent(rule.selectors || []);
  if (isNestable && !wasNestable) {
    nestableIndexes.splice(position, 0, index);
  } else if (!isNestable && wasNestable) {
    nestableIndexes.splice(position, 1);
  }
}

/**
 * Records an entry newly added to the merged rules. Comments are passed over
 * by a fold, anything that is not a rule with selectors stops one, and a rule
 * is noted for the properties it writes and for whether it nests.
 *
 * @param {object} foldIndex  The index from `createFoldIndex`.
 * @param {object} entry      The AST entry that was added.
 * @param {number} index      The entry's index within the merged rules.
 */
function recordFoldEntry (foldIndex, entry, index) {
  if (entry.type === 'comment') {
    return;
  }
  if (entry.type !== 'rule' || !entry.selectors?.length) {
    foldIndex.lastBarrierIndex = index;
    return;
  }
  const writtenProperties = getFoldEntryWrites(foldIndex, entry);
  if (writtenProperties.size) {
    foldIndex.lastWriterIndex = index;
  }
  if (writtenProperties.has('all')) {
    foldIndex.lastAllWriterIndex = index;
  }
  for (const property of writtenProperties) {
    foldIndex.lastWriterIndexByProperty.set(property, index);
  }
  recordNestableRule(foldIndex, entry, index);
}

/**
 * Finds the last entry a rule could not be moved back across, either because
 * it stops every fold, or because the two write a property in common, as
 * `propertySetsOverlap` decides.
 *
 * @param  {object} foldIndex   The index from `createFoldIndex`.
 * @param  {Set}    ruleWrites  The leaf properties the rule writes.
 * @return {number}             The index of that entry, or -1 when there is none.
 */
function findFoldStopIndex (foldIndex, ruleWrites) {
  let stopIndex = foldIndex.lastBarrierIndex;
  if (!ruleWrites.size) {
    return stopIndex;
  }
  if (ruleWrites.has('all')) {
    return Math.max(stopIndex, foldIndex.lastWriterIndex);
  }
  stopIndex = Math.max(stopIndex, foldIndex.lastAllWriterIndex);
  for (const property of ruleWrites) {
    stopIndex = Math.max(stopIndex, foldIndex.lastWriterIndexByProperty.get(property) ?? -1);
  }
  return stopIndex;
}

/**
 * Reports whether every rule after an index is a remainder that a fold split
 * off, rather than a rule the author wrote in that place. Moving a rule back
 * past such a remainder keeps the author's rules in their order: in
 * `.a{display:block}.b{display:block;color:red}.c,.b{display:block}`, the
 * `.b{color:red}` split off by folding `.a` into `.b` sat beside the
 * `display:block` that `.c,.b` restates before the fold.
 *
 * @param  {Array}   result     The rules merged so far.
 * @param  {number}  stopIndex  The index of the rule a fold would join.
 * @param  {object}  foldIndex  The index from `createFoldIndex`, kept up to date with `result`.
 * @return {boolean}            True when only comments and split remainders follow the index.
 */
function passesOnlySplitRemainders (result, stopIndex, foldIndex) {
  for (let index = result.length - 1; index > stopIndex; index--) {
    const entry = result[index];
    if (entry.type !== 'comment' && !foldIndex.splitRemainders.has(entry)) {
      return false;
    }
  }
  return true;
}

/**
 * Folds a rule into the rule it restates, which may sit further back than the
 * rule immediately before it. The rule can only join an earlier rule when every
 * rule between them leaves the properties it writes alone, since its
 * declarations would otherwise reach its selectors from the earlier position.
 * Rules are only passed over when one of them has a shared nesting parent, so
 * the rules are kept in place unless moving them lets nesting remove repetition,
 * or when all of them are remainders an earlier fold split off.
 *
 * A rule that restates another writes every property that rule writes, so the
 * only earlier rule it can be folded into is the last one that writes any of
 * the same properties. Rather than walking back to it, the fold index finds it.
 *
 * @param  {Array}   result     The rules merged so far, which the rule is folded into when possible.
 * @param  {object}  rule       The rule to fold in.
 * @param  {object}  foldIndex  The index from `createFoldIndex`, kept up to date with `result`.
 * @return {boolean}            True when the rule was folded into an earlier rule.
 */
function foldIntoRestatingRule (result, rule, foldIndex) {
  const previousRuleIndex = result.findLastIndex((entry) => {
    return entry.type !== 'comment';
  });
  const merged = mergeRuleIntoPredecessor(result[previousRuleIndex], rule);
  if (merged) {
    result.splice(previousRuleIndex, 1, ...merged);
    recordNestableRule(foldIndex, merged[0], previousRuleIndex);
    if (merged[1]) {
      foldIndex.splitRemainders.add(merged[1]);
      recordFoldEntry(foldIndex, merged[1], previousRuleIndex + 1);
    }
    return true;
  }

  if (!foldIndex.nestableIndexes.length && !foldIndex.splitRemainders.has(result[previousRuleIndex])) {
    return false;
  }
  const stopIndex = findFoldStopIndex(foldIndex, getFoldEntryWrites(foldIndex, rule));
  if (stopIndex < 0 || stopIndex === previousRuleIndex) {
    return false;
  }
  const passesNestableRule = foldIndex.nestableIndexes.at(-1) > stopIndex;
  if (!passesNestableRule && !passesOnlySplitRemainders(result, stopIndex, foldIndex)) {
    return false;
  }
  const restated = mergeRuleIntoPredecessor(result[stopIndex], rule);
  if (!restated) {
    return false;
  }
  result[stopIndex] = restated[0];
  recordNestableRule(foldIndex, restated[0], stopIndex);
  if (restated[1]) {
    // The remainder keeps the place the rule held, after every rule already merged
    result.push(restated[1]);
    foldIndex.splitRemainders.add(restated[1]);
    recordFoldEntry(foldIndex, restated[1], result.length - 1);
  }
  return true;
}

/**
 * The leaf property ids written by a plain body entry that does not declare a
 * property, which is none.
 *
 * @type {Array<number>}
 */
const NO_LEAF_IDS = [];

/**
 * Reports whether a rule keeps every run it belongs to from combining common
 * properties, because it uses `all`, nests blocks, or repeats a property.
 *
 * @param  {object}  rule  The AST rule node.
 * @return {boolean}       True when no run containing the rule can be combined.
 */
function preventsCommonPropertyMerge (rule) {
  return (
    hasAllProperty(rule) ||
    anyRuleHasNestedBlocks([rule]) ||
    anyRuleRepeatsProperty([rule])
  );
}

/**
 * The ids and reusable sets every run measure of the current stylesheet
 * shares, created the first time a run is measured. Each set is emptied
 * before it is used, and no run measure starts while another is under way, so
 * one context serves every run, and an id given to a string stays the same
 * across every pass.
 *
 * @type {object|null}
 */
let runMeasureContext = null;

/**
 * The merge facts of each rule measured during the current stylesheet, by the
 * rule's declaration list. The facts are built from that list and the rule's
 * selector list, which passes replace rather than change in place, using ids
 * that stay the same for the whole stylesheet, so they stay valid for as long
 * as both lists live.
 *
 * @type {WeakMap<Array, object>}
 */
let mergeFactsByDeclarations = new WeakMap();

/**
 * Discards the shared run measuring context and every memoized set of merge
 * facts built with its ids. The minifier calls this around each stylesheet,
 * so the ids and facts do not outlive the pass that filled them, and facts
 * built from values minified under another stylesheet's `@charset` are never
 * reused.
 */
function clearRunMeasureCaches () {
  whitespaceNormalizedSelectors.clear();
  runMeasureContext = null;
  mergeFactsByDeclarations = new WeakMap();
}

/**
 * Returns the run measuring context of the current stylesheet, creating it the
 * first time a run is measured.
 *
 * @return {object} The run measuring context.
 */
function getRunMeasureContext () {
  if (!runMeasureContext) {
    runMeasureContext = createRunMeasureContext();
  }
  return runMeasureContext;
}

/**
 * Creates the ids and reusable sets that measuring runs of adjacent rules
 * shares. Properties, property and value pairs, leaf properties, and selectors
 * are each given small integer ids, so the runs are compared with integer sets
 * instead of strings.
 *
 * @return {object} The run measuring context.
 */
function createRunMeasureContext () {
  const internLeafProperty = createInterner();
  const internProperty = createInterner();
  const internSelector = createInterner();
  const pairIdsByProperty = new Map();
  const leafIdsByProperty = new Map();
  let pairCount = 0;
  return {
    allLeafId: internLeafProperty('all'),
    commonProperties: createIdSet(),
    firstPairs: createIdSet(),
    keptLeaves: createIdSet(),
    restatedLeaves: createIdSet(),
    seenSelectors: createIdSet(),
    sharedLeaves: createIdSet(),
    internProperty,
    internSelector,
    /**
     * Returns the id of a property and trimmed value pair.
     *
     * @param  {string} property  The property name.
     * @param  {string} value     The trimmed value.
     * @return {number}           The pair's id.
     */
    internPair: function (property, value) {
      let pairIdByValue = pairIdsByProperty.get(property);
      if (!pairIdByValue) {
        pairIdByValue = new Map();
        pairIdsByProperty.set(property, pairIdByValue);
      }
      let pairId = pairIdByValue.get(value);
      if (pairId === undefined) {
        pairId = pairCount++;
        pairIdByValue.set(value, pairId);
      }
      return pairId;
    },
    /**
     * Returns the ids of the leaf properties `expandToOverridableProperties`
     * reports for a property.
     *
     * @param  {string}        property  The property name.
     * @return {Array<number>}           The leaf property ids.
     */
    getLeafIds: function (property) {
      let leafIds = leafIdsByProperty.get(property);
      if (!leafIds) {
        leafIds = [...expandToOverridableProperties(property)].map(internLeafProperty);
        leafIdsByProperty.set(property, leafIds);
      }
      return leafIds;
    }
  };
}

/**
 * Gathers the facts about a rule that decide which runs it can be combined in,
 * and how large each such merge would be. Each declaration is measured the way
 * `calculateDeclarationSize` does, identified by the trimmed value that
 * `findCommonProperties` compares, and described by the leaf properties that
 * `collectWrittenLeafProperties` and `expandToOverridableProperties` report.
 *
 * @param  {object} rule     The AST rule node.
 * @param  {object} context  The context from `getRunMeasureContext`.
 * @return {object}          The rule's merge facts.
 */
function gatherRuleMergeFacts (rule, context) {
  const ruleBody = partitionRuleBody(rule.declarations);
  let declarationSize = 0;
  const declarations = ruleBody.plainDeclarations.map((declaration) => {
    const size = declaration.property.length + 1 + (declaration.value || '').length;
    declarationSize += size;
    const overridableLeafIds = context.getLeafIds(declaration.property);
    return {
      overridableLeafIds,
      pairId: context.internPair(declaration.property, getComparableValue(declaration)),
      propertyId: context.internProperty(declaration.property),
      size,
      writtenLeafIds: isPropertyDeclaration(declaration) ? overridableLeafIds : NO_LEAF_IDS
    };
  });
  return {
    declarations,
    declarationSize,
    // Filled in by `getDeclaredIds` the first time a run reaches the rule
    declaredIds: null,
    preventsMerge: preventsCommonPropertyMerge(rule),
    selectors: rule.selectors,
    selectorIds: rule.selectors.map((selector) => {
      return context.internSelector(normalizeSelectorWhitespace(selector));
    }),
    selectorLengths: rule.selectors.map((selector) => {
      return selector.length;
    }),
    selectorSize: calculateSelectorSize(rule),
    selectorVendors: getSelectorListVendors(rule.selectors)
  };
}

/**
 * Returns the merge facts of a rule, reusing the facts already gathered for
 * the same declaration and selector lists during this stylesheet. The facts
 * may be shared, so they must not be changed, other than by `getDeclaredIds`.
 *
 * @param  {object} rule     The AST rule node.
 * @param  {object} context  The context from `getRunMeasureContext`.
 * @return {object}          The rule's merge facts.
 */
function getRuleMergeFacts (rule, context) {
  const cachedFacts = mergeFactsByDeclarations.get(rule.declarations);
  if (cachedFacts && cachedFacts.selectors === rule.selectors) {
    return cachedFacts;
  }
  const facts = gatherRuleMergeFacts(rule, context);
  if (rule.declarations) {
    mergeFactsByDeclarations.set(rule.declarations, facts);
  }
  return facts;
}

/**
 * Adds a rule's selectors to a growing run's combined selector list, as
 * `combineSelectors` would build it and `calculateSelectorSize` would measure it.
 *
 * @param  {object} seenSelectors  The ids of the selectors already in the list.
 * @param  {object} facts          The rule's merge facts.
 * @param  {number} size           The size of the combined selectors so far, or -1 when there are none.
 * @return {number}                The size of the combined selectors with the rule's added.
 */
function addCombinedSelectors (seenSelectors, facts, size) {
  let combinedSize = size;
  for (let index = 0; index < facts.selectorIds.length; index++) {
    if (seenSelectors.add(facts.selectorIds[index])) {
      combinedSize += facts.selectorLengths[index] + 1;
    }
  }
  return combinedSize;
}

/**
 * Narrows a run's common property and value pairs to those a further rule
 * shares, the same way `findCommonProperties` does. The kept pairs are packed
 * at the front of the arrays.
 *
 * @param  {object} common     The run's common `pairIds` and `propertyIds`, narrowed in place.
 * @param  {Set}    rulePairs  The ids of the further rule's pairs.
 * @return {number}            The number of common pairs left.
 */
function narrowCommonPairs (common, rulePairs) {
  let keptCount = 0;
  for (let index = 0; index < common.count; index++) {
    if (rulePairs.has(common.pairIds[index])) {
      common.pairIds[keptCount] = common.pairIds[index];
      common.propertyIds[keptCount] = common.propertyIds[index];
      keptCount++;
    }
  }
  common.count = keptCount;
  return keptCount;
}

/**
 * Starts measuring the merge `buildFirstRuleMerge` would build for a run.
 *
 * @param  {object} context  The context from `getRunMeasureContext`.
 * @return {object}          The empty measure.
 */
function createFirstRuleMergeMeasure (context) {
  context.keptLeaves.clear();
  context.restatedLeaves.clear();
  return {
    leftBehindSize: 0,
    overlaps: false
  };
}

/**
 * Adds a later rule of a run to the measure of the merge `buildFirstRuleMerge`
 * would build. The rule keeps the declarations that differ from the first
 * rule's, and the merge is refused once a kept declaration writes a property
 * that a restated one does, as `propertySetsOverlap` decides.
 *
 * @param {object} measure  The measure from `createFirstRuleMergeMeasure`, updated in place.
 * @param {object} context  The context from `getRunMeasureContext`.
 * @param {object} facts    The merge facts of the rule being added.
 */
function addToFirstRuleMerge (measure, context, facts) {
  // Once refused, the merge stays refused, so nothing more needs measuring
  if (measure.overlaps) {
    return;
  }
  const { allLeafId, firstPairs, keptLeaves, restatedLeaves } = context;
  let keptCount = 0;
  let keptSize = 0;
  for (const declaration of facts.declarations) {
    const isKept = !firstPairs.has(declaration.pairId);
    if (isKept) {
      keptCount++;
      keptSize += declaration.size;
    }
    const ownLeaves = isKept ? keptLeaves : restatedLeaves;
    const otherLeaves = isKept ? restatedLeaves : keptLeaves;
    for (const leafId of declaration.writtenLeafIds) {
      ownLeaves.add(leafId);
      if (otherLeaves.has(leafId)) {
        measure.overlaps = true;
      }
    }
  }
  if (keptCount) {
    measure.leftBehindSize += facts.selectorSize + keptSize;
  }
  // `all` overlaps any other write
  const writesAll = keptLeaves.has(allLeafId) || restatedLeaves.has(allLeafId);
  if (writesAll && keptLeaves.size && restatedLeaves.size) {
    measure.overlaps = true;
  }
}

/**
 * Adds a rule to the measure of the merge `buildSharedDeclarationMerge` would
 * build, while the run's common properties stay the same. The rule leaves
 * behind its declarations that are not common, and the merge is refused once
 * one of them writes a property a shared declaration does, as
 * `remainingDeclarationOverlapsShared` decides.
 *
 * @param {object} measure  The measure from `measureSharedMerge`, updated in place.
 * @param {object} context  The context from `getRunMeasureContext`.
 * @param {object} facts    The merge facts of the rule being added.
 */
function addToSharedMerge (measure, context, facts) {
  const { commonProperties, sharedLeaves } = context;
  let keptCount = 0;
  let keptSize = 0;
  for (const declaration of facts.declarations) {
    if (commonProperties.has(declaration.propertyId)) {
      continue;
    }
    keptCount++;
    keptSize += declaration.size;
    for (const leafId of declaration.overridableLeafIds) {
      if (sharedLeaves.has(leafId)) {
        measure.overlaps = true;
      }
    }
  }
  if (keptCount) {
    measure.leftBehindSize += facts.selectorSize + keptSize;
  }
}

/**
 * Measures the merge `buildSharedDeclarationMerge` would build for a whole
 * run, which is needed again whenever the run's common properties change.
 *
 * @param  {object} context   The context from `getRunMeasureContext`.
 * @param  {Array}  runFacts  The merge facts of the rules.
 * @param  {number} start     The index the run starts at.
 * @param  {number} end       The exclusive index the run ends at.
 * @param  {object} common    The run's common `pairIds` and `propertyIds`.
 * @return {object}           The measure: the `leftBehindSize`, the `sharedSize` of the first rule's shared declarations, and whether it `overlaps`.
 */
function measureSharedMerge (context, runFacts, start, end, common) {
  const { commonProperties, sharedLeaves } = context;
  commonProperties.clear();
  for (let index = 0; index < common.count; index++) {
    commonProperties.add(common.propertyIds[index]);
  }
  sharedLeaves.clear();
  let sharedSize = 0;
  for (const declaration of runFacts[start].declarations) {
    if (commonProperties.has(declaration.propertyId)) {
      sharedSize += declaration.size;
      for (const leafId of declaration.overridableLeafIds) {
        sharedLeaves.add(leafId);
      }
    }
  }
  const measure = {
    leftBehindSize: 0,
    overlaps: false,
    sharedSize
  };
  for (let index = start; index < end; index++) {
    addToSharedMerge(measure, context, runFacts[index]);
  }
  return measure;
}

/**
 * Returns the ids of the property and value pairs, and of the properties, a
 * rule declares, collecting them the first time they are needed. A run grows
 * across the same rules from many starts, so each rule's ids are kept with its
 * merge facts rather than collected again on every visit.
 *
 * @param  {object} facts  The rule's merge facts.
 * @return {object}        The rule's `pairIds` and `propertyIds` sets.
 */
function getDeclaredIds (facts) {
  if (!facts.declaredIds) {
    const pairIds = new Set();
    const propertyIds = new Set();
    for (const declaration of facts.declarations) {
      pairIds.add(declaration.pairId);
      propertyIds.add(declaration.propertyId);
    }
    facts.declaredIds = {
      pairIds,
      propertyIds
    };
  }
  return facts.declaredIds;
}

/**
 * Reports whether a rule declares every property another rule declares.
 *
 * @param  {Set}     propertyIds  The ids of the properties the rule declares.
 * @param  {object}  facts        The merge facts of the other rule.
 * @return {boolean}              True when each of the other rule's properties is declared.
 */
function declaresEveryProperty (propertyIds, facts) {
  for (const declaration of facts.declarations) {
    if (!propertyIds.has(declaration.propertyId)) {
      return false;
    }
  }
  return true;
}

/**
 * Reports whether the selectors of two rules described by their merge facts
 * can be combined into a single selector list.
 *
 * @param  {object}  firstFacts   The merge facts of the first rule.
 * @param  {object}  secondFacts  The merge facts of the second rule.
 * @return {boolean}              True when the selectors can share one list.
 */
function canShareFactsSelectorLists (firstFacts, secondFacts) {
  return canShareDescribedSelectorLists(
    firstFacts.selectors,
    firstFacts.selectorVendors,
    secondFacts.selectors,
    secondFacts.selectorVendors
  );
}

/**
 * Walks forward from a start index, growing the run one rule at a time, and
 * measures the merge `mergeCommonProperties` would build for each run, so only
 * the runs that would merge are ever built. The walk stops at the first rule
 * that leaves the run with no common property or that prevents merging, since
 * `mergeAdjacentRuleRun` leaves any longer run unchanged.
 *
 * A run in which every rule restates the first rule's properties merges as
 * `buildFirstRuleMerge` does: the first rule's declarations move to the merged
 * rule, and each later rule keeps the declarations that differ from the first
 * rule's. Any other run merges as `buildSharedDeclarationMerge` does: only the
 * common declarations move, and each rule keeps the rest. Which declarations
 * are common can change as the run grows, so that merge is then measured
 * again for the whole run. Either merge only happens when nothing it moves
 * changes the cascade, and the result is smaller.
 *
 * @param  {Array}  rules     The consecutive rules.
 * @param  {Array}  runFacts  The lazily collected facts for those rules.
 * @param  {number} start     The index the runs start at.
 * @param  {object} context   The context from `getRunMeasureContext`.
 * @return {object}           The exclusive `runEnd` of the longest combinable run, and the ascending `mergingEnds` of the runs that would merge, each with the characters it saves.
 */
function findMergingRunEnds (rules, runFacts, start, context) {
  const mergingEnds = [];
  const firstFacts = runFacts[start] ??= getRuleMergeFacts(rules[start], context);
  if (firstFacts.preventsMerge) {
    return {
      mergingEnds,
      runEnd: start
    };
  }
  const { firstPairs, seenSelectors } = context;
  const common = {
    count: firstFacts.declarations.length,
    pairIds: [],
    propertyIds: []
  };
  firstPairs.clear();
  for (const declaration of firstFacts.declarations) {
    firstPairs.add(declaration.pairId);
    common.pairIds.push(declaration.pairId);
    common.propertyIds.push(declaration.propertyId);
  }
  seenSelectors.clear();
  let combinedSelectorSize = addCombinedSelectors(seenSelectors, firstFacts, -1);
  const firstRuleMerge = createFirstRuleMergeMeasure(context);
  let sharedMerge = null;
  let originalSize = firstFacts.selectorSize + firstFacts.declarationSize;
  let restatesFirstRule = true;
  let end = start + 1;
  while (end < runFacts.length) {
    const facts = runFacts[end] ??= getRuleMergeFacts(rules[end], context);
    if (facts.preventsMerge || !canShareFactsSelectorLists(firstFacts, facts)) {
      break;
    }
    const declaredIds = getDeclaredIds(facts);
    const previousCommonCount = common.count;
    if (!narrowCommonPairs(common, declaredIds.pairIds)) {
      break;
    }
    end++;
    originalSize += facts.selectorSize + facts.declarationSize;
    combinedSelectorSize = addCombinedSelectors(seenSelectors, facts, combinedSelectorSize);
    restatesFirstRule = restatesFirstRule && declaresEveryProperty(declaredIds.propertyIds, firstFacts);

    let merge;
    let mergedSize;
    if (restatesFirstRule) {
      addToFirstRuleMerge(firstRuleMerge, context, facts);
      merge = firstRuleMerge;
      mergedSize = combinedSelectorSize + firstFacts.declarationSize + firstRuleMerge.leftBehindSize;
    } else {
      if (!sharedMerge || common.count !== previousCommonCount) {
        sharedMerge = measureSharedMerge(context, runFacts, start, end, common);
      } else {
        addToSharedMerge(sharedMerge, context, facts);
      }
      merge = sharedMerge;
      mergedSize = combinedSelectorSize + sharedMerge.sharedSize + sharedMerge.leftBehindSize;
    }
    if (!merge.overlaps && mergedSize < originalSize) {
      mergingEnds.push({ end, savings: originalSize - mergedSize });
    }
  }
  return {
    mergingEnds,
    runEnd: end
  };
}

/**
 * Merges the run from a start index that `findMergingRunEnds` found would
 * merge and saves the most characters, the same way the run would be merged on
 * its own. Between runs that save the same, the longer one is merged.
 *
 * @param  {Array}       rules        The consecutive rule nodes.
 * @param  {number}      start        The index the runs start at.
 * @param  {Array}       mergingEnds  The exclusive ends of the runs that would merge, each with the characters it saves.
 * @return {object|null}              The `end` of the merged run and the `mergedRules` replacing it, or null when no run merged.
 */
function mergeBestRun (rules, start, mergingEnds) {
  if (!mergingEnds.length) {
    return null;
  }
  const candidates = mergingEnds.sort((first, second) => {
    return second.savings - first.savings || second.end - first.end;
  });
  for (const { end } of candidates) {
    const subRun = rules.slice(start, end);
    const mergedRules = mergeAdjacentRuleRun(subRun);
    if (mergedRules !== subRun) {
      return {
        end,
        mergedRules
      };
    }
  }
  return null;
}

/**
 * Forgets the failed starts whose runs reached a rule a merge changed, since
 * those runs must be tried again, while every other failed start is unchanged.
 * A failed run can only reach the merge when it starts no further before the
 * merge than the longest failed run spans, so no earlier start is visited.
 *
 * @param  {Array}  failedRunEnds         The exclusive run end of each failed start, updated in place.
 * @param  {number} mergeStart            The index the merge started at.
 * @param  {number} longestFailedRunSpan  The most rules any failed run has spanned.
 * @return {number}                       The earliest start that must be tried again.
 */
function forgetChangedRuns (failedRunEnds, mergeStart, longestFailedRunSpan) {
  failedRunEnds.length = Math.min(failedRunEnds.length, mergeStart);
  let earliestStart = mergeStart;
  const earliestReachingStart = Math.max(0, mergeStart - longestFailedRunSpan);
  for (let start = mergeStart - 1; start >= earliestReachingStart; start--) {
    if (failedRunEnds[start] >= mergeStart) {
      failedRunEnds[start] = undefined;
      earliestStart = start;
    }
  }
  return earliestStart;
}

/**
 * Tests small pairs directly. For large bodies let the indexed comparison
 * handle them, so rules with many distinct properties still scale linearly.
 *
 * @param  {object}  first   The earlier rule.
 * @param  {object}  second  The rule immediately after it.
 * @return {boolean}         Whether a common declaration is possible.
 */
function mayShareDeclaration (first, second) {
  const left = first.declarations;
  const right = second.declarations;
  if (!left?.length || !right?.length) {
    return false;
  }
  if (left.length * right.length > 32) {
    return true;
  }
  for (const declaration of left) {
    if (!declaration.property) {
      return false;
    }
    for (const other of right) {
      if (declaration.property === other.property && getComparableValue(declaration) === getComparableValue(other)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Starts an empty run of adjacent rules for `mergeByDeclarations` to combine.
 * Comments may sit between the rules of a run, so each is recorded by the rule
 * it precedes: `commentsBefore[i]` holds the comments just before rule `i`,
 * and its extra last slot holds the comments after the last rule.
 *
 * @return {object} The run, holding its `rules` and `commentsBefore`.
 */
function createRuleRun () {
  return {
    rules: [],
    commentsBefore: null
  };
}

/**
 * Adds a rule to the end of a run of adjacent rules.
 *
 * @param {object} run   The run from `createRuleRun`, updated in place.
 * @param {object} rule  The AST rule node to add.
 */
function addRuleToRun (run, rule) {
  run.rules.push(rule);
  if (run.commentsBefore) {
    run.commentsBefore.push([]);
  }
}

/**
 * Adds a comment after the last rule of a run of adjacent rules.
 *
 * @param {object} run      The run from `createRuleRun`, updated in place.
 * @param {object} comment  The AST comment node to add.
 */
function addCommentToRun (run, comment) {
  run.commentsBefore ??= Array.from({ length: run.rules.length + 1 }, () => []);
  run.commentsBefore.at(-1).push(comment);
}

/**
 * Updates the comments of a run after some of its rules were merged. A comment
 * between two rules that merged can no longer sit between them, so it moves
 * after the merged rules, while every comment outside the merged rules stays
 * where it was.
 *
 * @param {Array<Array>} commentsBefore   The comments before each rule of the run, updated in place.
 * @param {number}       start            The index of the first merged rule.
 * @param {number}       end              The exclusive end of the merged rules.
 * @param {number}       mergedRuleCount  How many rules replaced the merged rules.
 */
function moveCommentsSpannedByMerge (commentsBefore, start, end, mergedRuleCount) {
  const spannedComments = commentsBefore.slice(start + 1, end).flat();
  const commentsBetweenMergedRules = Array.from({ length: mergedRuleCount - 1 }, () => {
    return [];
  });
  const commentsAfterMergedRules = [...spannedComments, ...commentsBefore[end]];
  commentsBefore.splice(start + 1, end - start, ...commentsBetweenMergedRules, commentsAfterMergedRules);
}

/**
 * Lists the entries of a run of adjacent rules in order, with each comment
 * just before the rule it precedes.
 *
 * @param  {object} run  The run from `createRuleRun`.
 * @return {Array}       The rules and comments of the run.
 */
function listRuleRunEntries (run) {
  if (!run.commentsBefore) {
    return run.rules;
  }
  const entries = [];
  run.rules.forEach((rule, index) => {
    entries.push(...run.commentsBefore[index], rule);
  });
  entries.push(...run.commentsBefore[run.rules.length]);
  return entries;
}

/**
 * Combines common properties across a run of adjacent rules. When the whole run
 * shares nothing, each contiguous part of it is tried in turn, so two rules that
 * share a declaration still combine when a neighbor does not share it.
 *
 * Parts are tried from the earliest start, longest first, and the search begins
 * again after each merge. Parts that would not merge are measured instead of
 * being built, and after a merge only the starts whose parts reach the merged
 * rules are tried again, since every other part is unchanged and has already
 * failed. A merge of the whole run ends the search.
 *
 * Comments between the rules of the run do not stop rules from merging, but
 * only the comments between rules that merged are moved.
 *
 * @param  {object} run  The run of consecutive rule nodes from `createRuleRun`.
 * @return {Array}       The rules after combining common properties, along with the comments of the run.
 */
function mergeAdjacentRuleRunBySubruns (run) {
  const { rules, commentsBefore } = run;
  if (rules.length < 2) {
    return listRuleRunEntries(run);
  }
  const context = getRunMeasureContext();
  // The exclusive end of the longest combinable run at each start index that
  // has already failed to merge, kept until a merge changes a rule it reached
  const failedRunEnds = [];
  let longestFailedRunSpan = 0;
  const runFacts = new Array(rules.length);
  let packed = null;
  let nextPack = 0;
  let start = 0;
  while (start < rules.length - 1) {
    if (failedRunEnds[start] !== undefined) {
      start++;
      continue;
    }
    // A common declaration must already occur in the first two rules.
    // Most adjacent pairs fail here, before allocating any run metadata.
    if (!mayShareDeclaration(rules[start], rules[start + 1])) {
      failedRunEnds[start] = start + 1;
      longestFailedRunSpan = Math.max(longestFailedRunSpan, 1);
      start++;
      continue;
    }
    let runEnd = packed && start < packed.end && start >= packed.start ?
      failedRunEnd(packed, start, rules.length) :
      0;
    let merge = null;
    if (!runEnd) {
      const measured = findMergingRunEnds(rules, runFacts, start, context);
      runEnd = measured.runEnd;
      merge = mergeBestRun(rules, start, measured.mergingEnds);
    }
    if (!merge) {
      if (start >= nextPack && runEnd - start >= 16) {
        packed = packRun(runFacts, start + 1, runEnd);
        nextPack = packed?.end ?? runEnd;
      }
      failedRunEnds[start] = runEnd;
      longestFailedRunSpan = Math.max(longestFailedRunSpan, runEnd - start);
      start++;
      continue;
    }
    packed = null;
    nextPack = 0;
    const mergedWholeRun = start === 0 && merge.end === rules.length;
    if (commentsBefore) {
      moveCommentsSpannedByMerge(commentsBefore, start, merge.end, merge.mergedRules.length);
    }
    rules.splice(start, merge.end - start, ...merge.mergedRules);
    if (mergedWholeRun) {
      break;
    }
    runFacts.splice(start, merge.end - start, ...new Array(merge.mergedRules.length));
    start = forgetChangedRuns(failedRunEnds, start, longestFailedRunSpan);
  }
  return listRuleRunEntries(run);
}

/**
 * Merges consecutive rules whose declarations are a subset of the following rule, combining their selectors and splitting out any extra declarations. Also combines common properties across adjacent rules.
 *
 * @param  {Array} rules  The AST rule nodes to merge.
 * @return {Array}        A new array of rules with declaration-compatible consecutive rules combined.
 */
function mergeByDeclarations (rules) {
  if (rules.length < 2) {
    return rules;
  }
  if (partialShorthandGuard.enforced) {
    foldableShorthandsByRule = findShorthandsFoldableAcrossRules(rules);
  }
  const result = [];
  const foldIndex = createFoldIndex();
  for (const rule of rules) {
    if (!foldIntoRestatingRule(result, rule, foldIndex)) {
      result.push(rule);
      recordFoldEntry(foldIndex, rule, result.length - 1);
    }
  }

  // Pass to combine common properties across adjacent rules
  const finalResult = [];
  let run = createRuleRun();

  for (const entry of result) {
    if (entry.type === 'rule' && entry.selectors?.length) {
      addRuleToRun(run, entry);
    } else if (entry.type === 'comment') {
      addCommentToRun(run, entry);
    } else {
      finalResult.push(...mergeAdjacentRuleRunBySubruns(run), entry);
      run = createRuleRun();
    }
  }

  finalResult.push(...mergeAdjacentRuleRunBySubruns(run));
  return finalResult;
}

export {
  clearNestedBlocksSignatureCache,
  clearRunMeasureCaches,
  countHeldBackPartialShorthandMerges,
  isPartialShorthandGuardEnforced,
  mergeByDeclarations,
  recordHeldBackPartialShorthandMerge,
  setPartialShorthandGuard,
  wasPartialShorthandMergeBlocked
};
