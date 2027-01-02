/**
 * @file Removes the selectors and declarations of multi-selector rules that later rules override in full, since they no longer decide anything.
 */

import { readPositionalLonghandValue } from '../../declarations/fold.js';
import { splitImportantFlag } from '../../utilities.js';

import {
  ALL_LEAF_ID,
  createLeafAccumulator,
  expandToOverridableProperties,
  getEntryWrittenLeafProperties,
  isImportantDeclaration,
  isPropertyDeclaration,
  leafSetHasAll,
  propertySetsOverlap
} from './declaration-writes.js';
import { normalizeSelector } from './selector-normalization.js';

/**
 * Files a rule-level map under every normalized selector of a rule, so each
 * selector lists the maps of the rules it appears in, in rule order, along
 * with the position of the last of those rules. One map is shared by every
 * selector of the rule, instead of every selector copying each of its entries.
 *
 * @param {Map}    mapsBySelector  Map of normalized selector to its `lastRuleIndex`, `ruleMaps`, and `mergedMap`, added to in place.
 * @param {Array}  selectors       The rule's selectors.
 * @param {Map}    ruleMap         The map describing what the rule declares.
 * @param {number} ruleIndex       The position of the rule.
 */
function fileRuleMapUnderSelectors (mapsBySelector, selectors, ruleMap, ruleIndex) {
  for (const selector of selectors) {
    const normalizedSelector = normalizeSelector(selector);
    const selectorMaps = mapsBySelector.get(normalizedSelector);
    if (selectorMaps) {
      selectorMaps.lastRuleIndex = ruleIndex;
      selectorMaps.ruleMaps.push(ruleMap);
    } else {
      mapsBySelector.set(normalizedSelector, {
        lastRuleIndex: ruleIndex,
        mergedMap: null,
        ruleMaps: [ruleMap]
      });
    }
  }
}

/**
 * Reads the rule-level maps filed under a selector as one map, where the entry
 * of a later rule replaces the same entry of an earlier one. A selector found
 * in a single rule reads that rule's own map, and the maps of any other
 * selector are only merged once it is first asked about.
 *
 * @param  {object|undefined} selectorMaps  The entry `fileRuleMapUnderSelectors` filed under the selector.
 * @return {Map|undefined}                  The merged map, or undefined when no rule was filed under the selector.
 */
function getMergedSelectorMap (selectorMaps) {
  if (!selectorMaps) {
    return undefined;
  }
  if (!selectorMaps.mergedMap) {
    const [firstMap, ...laterMaps] = selectorMaps.ruleMaps;
    if (laterMaps.length) {
      selectorMaps.mergedMap = new Map(firstMap);
      for (const laterMap of laterMaps) {
        for (const [key, value] of laterMap) {
          selectorMaps.mergedMap.set(key, value);
        }
      }
    } else {
      selectorMaps.mergedMap = firstMap;
    }
  }
  return selectorMaps.mergedMap;
}

/**
 * Indexes, for every normalized selector in the stylesheet, the last rule that
 * declares each property under it. Comparing that index against a rule's own
 * position answers "is this selector's property overridden later" in constant
 * time, instead of rescanning and renormalizing every following rule.
 *
 * @param  {Array} rules  The flat list of AST rule nodes.
 * @return {Map}          Map of normalized selector to the `lastRuleIndex` of the last rule declaring anything under it, with the maps of property name to its last declaring rule index read through `getMergedSelectorMap`.
 */
function indexLastDeclaringRuleBySelector (rules) {
  const lastRuleIndexBySelector = new Map();
  rules.forEach((rule, ruleIndex) => {
    if (rule.type !== 'rule' || !rule.selectors) {
      return;
    }
    const ruleIndexByProperty = new Map();
    for (const declaration of rule.declarations || []) {
      if (declaration.type === 'declaration') {
        ruleIndexByProperty.set(declaration.property, ruleIndex);
      }
    }
    if (ruleIndexByProperty.size) {
      fileRuleMapUnderSelectors(lastRuleIndexBySelector, rule.selectors, ruleIndexByProperty, ruleIndex);
    }
  });
  return lastRuleIndexBySelector;
}

/**
 * Checks whether a given selector has a specific property overridden
 * by any later rule in the stylesheet. A property is considered
 * overridden if a subsequent rule contains that selector (as its only
 * selector or among its selectors) and declares the same property.
 *
 * @param  {Map}     lastRuleIndexBySelector  The index built by `indexLastDeclaringRuleBySelector`.
 * @param  {number}  startIndex               The index of the current rule (search starts after this).
 * @param  {string}  selector                 The normalized selector to check.
 * @param  {string}  property                 The CSS property name to check.
 * @return {boolean}                          True if a later rule overrides this selector+property.
 */
function isSelectorPropertyOverriddenLater (lastRuleIndexBySelector, startIndex, selector, property) {
  const lastRuleIndex = getMergedSelectorMap(lastRuleIndexBySelector.get(selector))?.get(property);
  return lastRuleIndex !== undefined && lastRuleIndex > startIndex;
}

/**
 * Reports whether a rule after a position declares anything under every one
 * of a rule's selectors.
 *
 * @param  {Map}     lastRuleIndexBySelector  The index built by `indexLastDeclaringRuleBySelector`.
 * @param  {Array}   selectors                The rule's selectors.
 * @param  {number}  ruleIndex                The position of the rule.
 * @return {boolean}                          True when every selector is declared under by a later rule.
 */
function isEverySelectorDeclaredLater (lastRuleIndexBySelector, selectors, ruleIndex) {
  return selectors.every((selector) => {
    const selectorDeclarations = lastRuleIndexBySelector.get(normalizeSelector(selector));
    return Boolean(selectorDeclarations) && selectorDeclarations.lastRuleIndex > ruleIndex;
  });
}

/**
 * Indexes, for every normalized selector in the stylesheet, the last rule that
 * covers each leaf property under it, where coverage follows the same "writes
 * to" model as `expandToOverridableProperties` (a later `border` declaration
 * on the same selector also overrides an earlier `border-color` on it), along
 * with whether that covering declaration is important. A last-covering entry
 * is consulted to answer "is every declaration this selector still gets from
 * the rule at position X re-declared later".
 *
 * Each selector also remembers the position of the last rule covering anything
 * under it, so a rule that no later rule covers any of its selectors in is
 * passed over without checking its declarations.
 *
 * @param  {Array} rules  The flat list of AST rule nodes.
 * @return {Map}          Map of normalized selector to its `lastRuleIndex`, with its map of covered leaf property name to `{ ruleIndex, important }` read through `getMergedSelectorMap`.
 */
function indexFinalCoveringRuleBySelector (rules) {
  const coverageBySelector = new Map();
  rules.forEach((rule, ruleIndex) => {
    if (rule.type !== 'rule' || !rule.selectors?.length) {
      return;
    }
    const coverageByProperty = collectRuleCoverage(rule.declarations || [], ruleIndex);
    if (coverageByProperty.size) {
      fileRuleMapUnderSelectors(coverageBySelector, rule.selectors, coverageByProperty, ruleIndex);
    }
  });
  return coverageBySelector;
}

/**
 * Maps each leaf property a rule's declarations cover to the coverage of the
 * last declaration covering it, holding the rule's position and whether that
 * declaration is important.
 *
 * @param  {Array}  entries    The entries of the rule's body.
 * @param  {number} ruleIndex  The position of the rule.
 * @return {Map}               Map of covered leaf property name to `{ ruleIndex, important }`.
 */
function collectRuleCoverage (entries, ruleIndex) {
  const coverageByProperty = new Map();
  for (const declaration of entries) {
    if (declaration.type !== 'declaration' || !declaration.property) {
      continue;
    }
    // A coverage entry is never changed once made, so one per declaration is
    // shared by every selector and leaf property the declaration covers
    const coverage = {
      important: isImportantDeclaration(declaration),
      ruleIndex
    };
    for (const leafProperty of expandToOverridableProperties(declaration.property)) {
      coverageByProperty.set(leafProperty, coverage);
    }
  }
  return coverageByProperty;
}

/**
 * Determines whether a later rule overrides every leaf property an earlier
 * declaration writes to for the same selector, including via shorthand
 * coverage, with an important earlier write requiring an important later
 * write to beat it.
 *
 * @param  {Map}     coverageByProperty      The leaf property coverage index for the selector.
 * @param  {object}  declaration             The earlier declaration to test.
 * @param  {number}  ruleIndex               The position of the rule holding the declaration.
 * @param  {boolean} declarationIsImportant  Whether the earlier write of this property is important.
 * @return {boolean}                         True when the declaration is conclusively overridden later.
 */
function isDeclarationOverriddenLater (coverageByProperty, declaration, ruleIndex, declarationIsImportant) {
  for (const leafProperty of expandToOverridableProperties(declaration.property)) {
    const coverage = coverageByProperty.get(leafProperty);
    if (!coverage || coverage.ruleIndex <= ruleIndex) {
      return false;
    }
    // An important declaration outlives a later non-important one
    if (declarationIsImportant && !coverage.important) {
      return false;
    }
  }
  return true;
}

/**
 * Reports whether a rule after a position covers anything under any of a
 * rule's selectors. A rule with no such selector has nothing overridden later.
 *
 * @param  {Array}   selectors           The rule's selectors.
 * @param  {Map}     coverageBySelector  The index built by `indexFinalCoveringRuleBySelector`.
 * @param  {number}  ruleIndex           The position of the rule among the top-level rules.
 * @return {boolean}                     True when a later rule covers something under one of the selectors.
 */
function isAnySelectorCoveredLater (selectors, coverageBySelector, ruleIndex) {
  return selectors.some((selector) => {
    const selectorCoverage = coverageBySelector.get(normalizeSelector(selector));
    return Boolean(selectorCoverage) && selectorCoverage.lastRuleIndex > ruleIndex;
  });
}

/**
 * Grouping at-rules whose rules only apply while their condition holds. A later
 * top-level rule applies in every case, so it overrides the rules inside these
 * blocks whenever it covers them.
 *
 * @type {Set<string>}
 */
const CONDITIONAL_GROUPING_TYPES = new Set(['container', 'media', 'supports']);

/**
 * Removes a selector from a style rule's list when every declaration the rule
 * would still give that selector is overridden by a later top-level rule for
 * it. If the list empties out entirely, the rule is stripped of declarations
 * so `removeEmptyRules` discards it.
 *
 * @param {object} rule                The AST rule node, pruned in place.
 * @param {Map}    coverageBySelector  The index built by `indexFinalCoveringRuleBySelector`.
 * @param {number} ruleIndex           The position of the rule, or of the grouping block holding it, among the top-level rules.
 */
function removeOverriddenSelectorsFromRule (rule, coverageBySelector, ruleIndex) {
  if (rule.type !== 'rule' || !rule.selectors?.length) {
    return;
  }
  const entries = rule.declarations || [];
  // Removing a selector would also un-scope nested rules, which may depend
  // on it, so only rules made purely of declarations qualify
  const hasNestedContent = entries.some((entry) => {
    return entry.type !== 'declaration';
  });
  if (hasNestedContent || !isAnySelectorCoveredLater(rule.selectors, coverageBySelector, ruleIndex)) {
    return;
  }
  const declarations = entries.filter((entry) => {
    return entry.type === 'declaration' && entry.property;
  });
  if (!declarations.length) {
    return;
  }
  // Within a rule, any important declaration of a property makes the rule's
  // write of that property important (a conservative stand-in for tracking
  // which of several same-property declarations survives inside the rule)
  const importantByProperty = new Map();
  for (const declaration of declarations) {
    if (isImportantDeclaration(declaration)) {
      importantByProperty.set(declaration.property, true);
    } else if (!importantByProperty.has(declaration.property)) {
      importantByProperty.set(declaration.property, false);
    }
  }
  const keptSelectors = rule.selectors.filter((selector) => {
    const coverageByProperty = getMergedSelectorMap(coverageBySelector.get(normalizeSelector(selector)));
    if (!coverageByProperty) {
      return true;
    }
    // Keep the selector while at least one declaration is not conclusively
    // overridden for it by a later rule
    return declarations.some((declaration) => {
      return !isDeclarationOverriddenLater(
        coverageByProperty,
        declaration,
        ruleIndex,
        importantByProperty.get(declaration.property)
      );
    });
  });
  if (keptSelectors.length !== rule.selectors.length) {
    if (!keptSelectors.length) {
      rule.declarations = entries.filter((entry) => {
        return entry.type !== 'declaration';
      });
    }
    rule.selectors = keptSelectors;
  }
}

/**
 * Removes a selector from a rule's list when every declaration the rule would
 * still give that selector is overridden by a later rule that contains the same
 * selector. For example, if `h1,h2{color:red}` is followed by `h2{color:tan}`,
 * the `h2` entry contributes nothing and can be dropped, leaving `h1{color:red}`.
 * A single-selector rule whose selector is overridden this way contributes
 * nothing at all. If the list empties out entirely, the rule is stripped of
 * declarations so `removeEmptyRules` discards it.
 *
 * Rules nested in a conditional `@media`, `@supports`, or `@container` block
 * are pruned against the later top-level rules too, since those apply in every
 * case the block does.
 *
 * @param  {Array} rules  The flat list of AST rule nodes.
 * @return {Array}        The rules with fully overridden selectors removed from their lists.
 */
function removeFullyOverriddenSelectors (rules) {
  // Pruning a selector only ever shrinks lists: a covering entry that wins
  // today is supplied by a later rule, and pruning earlier rules never moves
  // coverage forward, so a single index built up front stays accurate.
  const coverageBySelector = indexFinalCoveringRuleBySelector(rules);

  for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex++) {
    const entry = rules[ruleIndex];
    if (CONDITIONAL_GROUPING_TYPES.has(entry.type)) {
      for (const nestedRule of entry.rules || []) {
        removeOverriddenSelectorsFromRule(nestedRule, coverageBySelector, ruleIndex);
      }
    }
    removeOverriddenSelectorsFromRule(entry, coverageBySelector, ruleIndex);
  }
  return rules;
}

/**
 * Removes properties from multi-selector rules when every selector in
 * the rule has that property overridden by a later rule. For example,
 * if `h1,h2{color:red}` is followed by `h1{color:blue}` and
 * `h2{color:green}`, the `color` in the first rule is redundant and
 * can be removed. If all properties are removed, the empty rule will
 * be cleaned up by `removeEmptyRules`.
 *
 * @param  {Array} rules  The flat list of AST rule nodes.
 * @return {Array}        The rules with overridden multi-selector properties removed.
 */
function removeOverriddenMultiSelectorProperties (rules) {
  // Only rules that follow the one being pruned are ever consulted, and pruning
  // never adds a declaration, so a single index built up front stays accurate.
  const lastRuleIndexBySelector = indexLastDeclaringRuleBySelector(rules);

  for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex++) {
    const rule = rules[ruleIndex];
    if (rule.type !== 'rule' || !rule.selectors || rule.selectors.length < 2) {
      continue;
    }
    // A property is only removed when every selector declares it again later
    if (!isEverySelectorDeclaredLater(lastRuleIndexBySelector, rule.selectors, ruleIndex)) {
      continue;
    }
    const normalizedSelectors = rule.selectors.map(normalizeSelector);
    const declarations = (rule.declarations || []).filter((declaration) => {
      return declaration.type === 'declaration';
    });
    if (declarations.length === 0) {
      continue;
    }

    // For each property in this multi-selector rule, check if ALL selectors
    // get that property overridden in later rules
    const propertiesToRemove = new Set();
    for (const declaration of declarations) {
      const property = declaration.property;
      const allSelectorsOverridden = normalizedSelectors.every((selector) => {
        return isSelectorPropertyOverriddenLater(lastRuleIndexBySelector, ruleIndex, selector, property);
      });
      if (allSelectorsOverridden) {
        propertiesToRemove.add(property);
      }
    }

    if (propertiesToRemove.size > 0) {
      rule.declarations = (rule.declarations || []).filter((declaration) => {
        if (declaration.type !== 'declaration') {
          return true;
        }
        return !propertiesToRemove.has(declaration.property);
      });
    }
  }
  return rules;
}

/**
 * Reports whether a rule is a style rule made purely of property declarations,
 * so each declaration applies to every selector of the rule exactly as written.
 *
 * @param  {object}  entry  An AST entry of the flat rule list.
 * @return {boolean}        True when the entry is a declarations-only style rule with selectors.
 */
function isDeclarationOnlyRule (entry) {
  return entry.type === 'rule' && Boolean(entry.selectors?.length) && (entry.declarations || []).every(isPropertyDeclaration);
}

/**
 * Reports whether a declaration writes a property that any of the given
 * leaf properties can override.
 *
 * @param  {object}  entry           An AST entry, such as a declaration or a whole rule.
 * @param  {Set}     leafProperties  The leaf properties to check against.
 * @return {boolean}                 True when the entry writes one of them.
 */
function writesOverridableProperty (entry, leafProperties) {
  return propertySetsOverlap(getEntryWrittenLeafProperties(entry), leafProperties);
}

/**
 * Creates an index of the last rule, among the rules a pass has settled so
 * far, that writes each leaf property. Looking up the nearest earlier rule that
 * writes a property then takes one lookup per leaf property, instead of
 * rescanning and recollecting the writes of every earlier rule.
 *
 * @return {object} The empty index.
 */
function createLastWritingRuleIndex () {
  return {
    ruleIndexByLeafProperty: new Map(),
    ruleIndexWritingAll: -1,
    ruleIndexWritingAnything: -1
  };
}

/**
 * Records the leaf properties a settled rule writes, so it becomes the last
 * writer of each. `all` resets every property, so a rule writing it is tracked
 * apart, as is the last rule writing anything, which an `all` lookup needs.
 *
 * Rules are recorded in order, so each write simply replaces the one before,
 * and the entries are walked the way `collectWrittenLeafProperties` walks them
 * without collecting a set for every rule.
 *
 * @param {object} lastWritingRuleIndex  The index built by `createLastWritingRuleIndex`.
 * @param {Array}  entries               The settled AST entries, or the body of one.
 * @param {number} ruleIndex             The position of the settled entry in the rule list.
 */
function recordRuleWrites (lastWritingRuleIndex, entries, ruleIndex) {
  for (const entry of entries) {
    if (isPropertyDeclaration(entry)) {
      for (const leafProperty of expandToOverridableProperties(entry.property)) {
        lastWritingRuleIndex.ruleIndexByLeafProperty.set(leafProperty, ruleIndex);
        lastWritingRuleIndex.ruleIndexWritingAnything = ruleIndex;
        if (leafProperty === ALL_LEAF_ID) {
          lastWritingRuleIndex.ruleIndexWritingAll = ruleIndex;
        }
      }
    }
    if (entry.declarations) {
      recordRuleWrites(lastWritingRuleIndex, entry.declarations, ruleIndex);
    }
    if (entry.rules) {
      recordRuleWrites(lastWritingRuleIndex, entry.rules, ruleIndex);
    }
  }
}

/**
 * Finds the nearest settled rule that writes a property any of the given leaf
 * properties can override, matching what `propertySetsOverlap` decides for
 * each rule in turn.
 *
 * @param  {object} lastWritingRuleIndex  The index built by `createLastWritingRuleIndex`.
 * @param  {Set}    leafProperties        The leaf properties to look up.
 * @return {number}                       The position of that rule, or -1 when no settled rule writes one.
 */
function findLastWritingRuleIndex (lastWritingRuleIndex, leafProperties) {
  if (!leafProperties.length) {
    return -1;
  }
  if (leafSetHasAll(leafProperties)) {
    return lastWritingRuleIndex.ruleIndexWritingAnything;
  }
  let lastRuleIndex = lastWritingRuleIndex.ruleIndexWritingAll;
  for (const leafProperty of leafProperties) {
    const ruleIndex = lastWritingRuleIndex.ruleIndexByLeafProperty.get(leafProperty);
    if (ruleIndex !== undefined && ruleIndex > lastRuleIndex) {
      lastRuleIndex = ruleIndex;
    }
  }
  return lastRuleIndex;
}

/**
 * Reports whether an earlier declaration gives a property the same value a
 * later declaration gives it. The earlier declaration may be a positional
 * shorthand, such as `margin:0`, which gives `margin-top` the value `0`. Both
 * must share one importance, since an important write outlives a plain one.
 *
 * @param  {object}  earlierEntry  The earlier declaration, which writes the property or a shorthand of it.
 * @param  {object}  declaration   The later declaration to compare against.
 * @return {boolean}               True when both declarations give the property the same value and importance.
 */
function givesSameValue (earlierEntry, declaration) {
  if (earlierEntry.property === declaration.property) {
    return earlierEntry.value === declaration.value;
  }
  if (isImportantDeclaration(earlierEntry) !== isImportantDeclaration(declaration)) {
    return false;
  }
  const earlierValue = splitImportantFlag(earlierEntry.value).statedValue;
  const longhandValue = readPositionalLonghandValue(earlierEntry.property, earlierValue, declaration.property);
  return longhandValue !== null && longhandValue === splitImportantFlag(declaration.value).statedValue;
}

/**
 * Reports whether the final declaration of a rule that writes any of the given
 * leaf properties gives the property the same value as the declaration.
 *
 * @param  {object}  rule                The earlier declarations-only rule.
 * @param  {object}  declaration         The declaration to compare against.
 * @param  {Set}     declaredProperties  The leaf properties the declaration writes to.
 * @return {boolean}                     True when the rule's final write of those properties gives the same value.
 */
function endsWithSameWrite (rule, declaration, declaredProperties) {
  for (let index = rule.declarations.length - 1; index >= 0; index--) {
    const entry = rule.declarations[index];
    if (writesOverridableProperty(entry, declaredProperties)) {
      return givesSameValue(entry, declaration);
    }
  }
  return false;
}

/**
 * Reports whether the nearest earlier rule that writes a declaration's property
 * already gives every selector of a rule that same declaration. Any rule in
 * between that writes the property, or any rule that is not purely
 * declarations, could change the outcome, so it stops the search and the
 * declaration is kept.
 *
 * @param  {Array}   rules                 The flat list of AST rule nodes.
 * @param  {object}  rule                  The rule holding the declaration.
 * @param  {object}  declaration           The declaration to test.
 * @param  {Set}     declaredProperties    The leaf properties the declaration writes to.
 * @param  {object}  lastWritingRuleIndex  The index of the rules settled before this one.
 * @return {boolean}                       True when an earlier rule already gives every selector the same declaration.
 */
function isSettledByEarlierRule (rules, rule, declaration, declaredProperties, lastWritingRuleIndex) {
  const earlierIndex = findLastWritingRuleIndex(lastWritingRuleIndex, declaredProperties);
  if (earlierIndex < 0) {
    return false;
  }
  const earlier = rules[earlierIndex];
  if (!isDeclarationOnlyRule(earlier) || !endsWithSameWrite(earlier, declaration, declaredProperties)) {
    return false;
  }
  const earlierSelectors = new Set(earlier.selectors.map(normalizeSelector));
  return rule.selectors.every((selector) => {
    return earlierSelectors.has(normalizeSelector(selector));
  });
}

/**
 * Removes the declarations of a declarations-only rule that an earlier rule
 * already gives every one of its selectors. A declaration is kept when an
 * earlier declaration of the same rule writes its property, since removing it
 * would expose that earlier value.
 *
 * @param  {Array}  rules                 The flat list of AST rule nodes.
 * @param  {object} rule                  The rule whose declarations are filtered.
 * @param  {object} lastWritingRuleIndex  The index of the rules settled before this one.
 * @return {Array}                        The declarations of the rule that are kept.
 */
function removeDeclarationsSettledEarlier (rules, rule, lastWritingRuleIndex) {
  const writtenWithinRule = createLeafAccumulator();
  return rule.declarations.filter((declaration) => {
    const declaredProperties = expandToOverridableProperties(declaration.property);
    const hasEarlierWriteWithinRule = writtenWithinRule.overlaps(declaredProperties);
    writtenWithinRule.add(declaredProperties);
    if (hasEarlierWriteWithinRule) {
      return true;
    }
    return !isSettledByEarlierRule(rules, rule, declaration, declaredProperties, lastWritingRuleIndex);
  });
}

/**
 * Removes declarations that a style rule repeats from an earlier rule. A
 * declaration is dropped when every selector of its rule already receives the
 * same declaration from an earlier rule, with nothing in between that could
 * change it. For example, `.c,.e,.f{height:6px}` followed by
 * `.c,.e{height:6px;border:none}` leaves `.c,.e{border:none}`, since the
 * `height` of the later rule adds nothing. A declaration is kept when an
 * earlier declaration of the same rule writes its property, since removing it
 * would expose that earlier value.
 *
 * @param  {Array} rules  The flat list of AST rule nodes.
 * @return {Array}        The rules with their repeated declarations removed.
 */
function removeRepeatedDeclarations (rules) {
  // Each rule is settled before any later rule consults it, so recording its
  // writes once it is settled keeps the index matching the rules before it
  const lastWritingRuleIndex = createLastWritingRuleIndex();
  for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex++) {
    const rule = rules[ruleIndex];
    if (isDeclarationOnlyRule(rule)) {
      const keptDeclarations = removeDeclarationsSettledEarlier(rules, rule, lastWritingRuleIndex);
      // An unchanged list is kept, so everything memoized for it stays valid
      if (keptDeclarations.length !== rule.declarations.length) {
        rule.declarations = keptDeclarations;
      }
    }
    recordRuleWrites(lastWritingRuleIndex, [rule], ruleIndex);
  }
  return rules;
}

export {
  removeFullyOverriddenSelectors,
  removeOverriddenMultiSelectorProperties,
  removeRepeatedDeclarations
};
