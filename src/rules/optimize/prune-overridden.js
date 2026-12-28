/**
 * @file Removes the selectors and declarations of multi-selector rules that later rules override in full, since they no longer decide anything.
 */

import {
  expandToOverridableProperties,
  getEntryWrittenLeafProperties,
  isImportantDeclaration,
  isPropertyDeclaration,
  propertySetsOverlap
} from './declaration-writes.js';
import { normalizeSelector } from './selector-normalization.js';

/**
 * Index only writes that a preceding rule might actually ask about. Most
 * selectors occur just once. Remember their names, then build a shared map
 * of a later rule's writes only on the first hit among its selectors.
 * Conditional groups can be overridden by a later unconditional rule, but
 * their own writes never override an unconditional rule.
 *
 * @param  {Array}   rules      The sibling rules to scan.
 * @param  {boolean} multiOnly  Whether only multi-selector rules ask about later declarations.
 * @return {Map}                Later writes by normalized selector, in rule order.
 */
function indexLaterWrites (rules, multiOnly) {
  const seen = new Set();
  const laterWrites = new Map();
  for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex++) {
    const rule = rules[ruleIndex];
    if (rule.type !== 'rule') {
      if (!multiOnly && CONDITIONAL_GROUPING_TYPES.has(rule.type)) {
        for (const child of rule.rules || []) {
          if (child.type === 'rule') {
            for (const selector of child.selectors || []) {
              seen.add(normalizeSelector(selector));
            }
          }
        }
      }
      continue;
    }
    if (!rule.selectors?.length || (multiOnly && !seen.size && rule.selectors.length < 2)) {
      continue;
    }
    let writes;
    for (const selector of rule.selectors) {
      const key = normalizeSelector(selector);
      if (!seen.has(key)) {
        if (!multiOnly || rule.selectors.length > 1) {
          seen.add(key);
        }
        continue;
      }
      writes ??= multiOnly ?
        collectDeclaredIndexes(rule.declarations || [], ruleIndex) :
        collectRuleCoverage(rule.declarations || [], ruleIndex);
      if (!writes.size) {
        continue;
      }
      const previous = laterWrites.get(key);
      if (previous) {
        previous.lastRuleIndex = ruleIndex;
        previous.ruleMaps.push(writes);
      } else {
        laterWrites.set(key, { lastRuleIndex: ruleIndex, mergedMap: null, ruleMaps: [writes] });
      }
    }
  }
  return laterWrites;
}

/**
 * Reads the rule-level maps filed under a selector as one map, where the entry
 * of a later rule replaces the same entry of an earlier one. A selector found
 * in a single rule reads that rule's own map, and the maps of any other
 * selector are only merged once it is first asked about.
 *
 * @param  {object|undefined} selectorMaps  The entry `indexLaterWrites` filed under the selector.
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
 * Records the position of a rule for every property it declares directly.
 *
 * @param  {Array}  entries    The entries of the rule's body.
 * @param  {number} ruleIndex  The rule's position.
 * @return {Map}               The position by property name.
 */
function collectDeclaredIndexes (entries, ruleIndex) {
  const indexes = new Map();
  for (const entry of entries) {
    if (entry.type === 'declaration') {
      indexes.set(entry.property, ruleIndex);
    }
  }
  return indexes;
}

/**
 * Checks whether a given selector has a specific property overridden
 * by any later rule in the stylesheet. A property is considered
 * overridden if a subsequent rule contains that selector (as its only
 * selector or among its selectors) and declares the same property.
 *
 * @param  {Map}     lastRuleIndexBySelector  The index built by `indexLaterWrites`.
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
 * @param  {Map}     lastRuleIndexBySelector  The index built by `indexLaterWrites`.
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
 * @param  {Map}     coverageBySelector  The index built by `indexLaterWrites`.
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
 * @param {Map}    coverageBySelector  The index built by `indexLaterWrites`.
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
  const coverageBySelector = indexLaterWrites(rules, false);
  if (!coverageBySelector.size) {
    return rules;
  }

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
  const lastRuleIndexBySelector = indexLaterWrites(rules, true);
  if (!lastRuleIndexBySelector.size) {
    return rules;
  }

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
        if (leafProperty === 'all') {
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
  if (!leafProperties.size) {
    return -1;
  }
  if (leafProperties.has('all')) {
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
 * Reports whether the final declaration of a rule that writes any of the given
 * leaf properties is the same declaration.
 *
 * @param  {object}  rule                The earlier declarations-only rule.
 * @param  {object}  declaration         The declaration to compare against.
 * @param  {Set}     declaredProperties  The leaf properties the declaration writes to.
 * @return {boolean}                     True when the rule's final write of those properties is the same declaration.
 */
function endsWithSameWrite (rule, declaration, declaredProperties) {
  for (let index = rule.declarations.length - 1; index >= 0; index--) {
    const entry = rule.declarations[index];
    if (writesOverridableProperty(entry, declaredProperties)) {
      return entry.property === declaration.property && entry.value === declaration.value;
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
  if (earlier.selectors.length === 1 && rule.selectors.length === 1) {
    return normalizeSelector(earlier.selectors[0]) === normalizeSelector(rule.selectors[0]);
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
  const writtenWithinRule = new Set();
  return rule.declarations.filter((declaration) => {
    const declaredProperties = expandToOverridableProperties(declaration.property);
    const hasEarlierWriteWithinRule = propertySetsOverlap(writtenWithinRule, declaredProperties);
    for (const leafProperty of declaredProperties) {
      writtenWithinRule.add(leafProperty);
    }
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
