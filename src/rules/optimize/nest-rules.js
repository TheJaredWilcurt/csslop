/**
 * @file Nests flat rules under a preceding rule whose selector their own selector starts with, so CSS nesting writes the shared part once.
 */

import {
  findTopLevelDelimiter,
  skipBracketedGroup,
  skipParenthesizedGroup,
  skipQuotedString
} from '../../parser/source-search.js';
import { isWhitespaceCharacter } from '../../utilities.js';

import { FOLDABLE_GROUPING_BLOCK_TYPES } from './at-rules.js';
import { getEntryWrittenLeafProperties } from './declaration-writes.js';
import { createEmittedRuleIndex } from './emitted-rule-index.js';
import {
  boundPlainRuleSpecificity,
  boundsAlwaysOutrank,
  createWrittenPropertiesCache,
  findLastBlockingIndexAbove
} from './reordering.js';
import { createSiblingIndex } from './sibling-index.js';
import { findFirstPositionAtLeast } from './sorted-indexes.js';
import { holdsSameEntries } from './syntax-tree.js';

/**
 * Matches the part of a child selector that follows its parent when that part
 * starts with an explicit combinator. Optional whitespace, then the combinator
 * (`>`, `+`, or `~`) is captured, then optional whitespace, then the rest of
 * the selector is captured.
 *
 * @type {RegExp}
 */
const LEADING_COMBINATOR_PATTERN = /^\s*([>+~])\s*(.+)$/;

/**
 * Matches a child selector remainder that continues the parent's last compound
 * selector with a class, id, or attribute selector. The `.x` left over from
 * `.a.x` after the parent `.a` is removed is one such remainder, which nests as
 * `&.x`.
 *
 * @type {RegExp}
 */
const COMPOUND_CONTINUATION_PATTERN = /^[.#[]/;

/**
 * Expresses the part of a child selector that follows its parent as the
 * selector it would be once nested inside that parent.
 *
 * @param  {string}      remainder  The child selector with the parent prefix removed.
 * @return {string|null}            The nested selector, or null when the remainder cannot be nested.
 */
function nestSelectorRemainder (remainder) {
  if (!remainder) {
    return '&';
  }
  if (remainder.startsWith(':') || COMPOUND_CONTINUATION_PATTERN.test(remainder)) {
    return '&' + remainder;
  }
  const combinatorMatch = remainder.match(LEADING_COMBINATOR_PATTERN);
  if (combinatorMatch) {
    return combinatorMatch[1] + combinatorMatch[2];
  }
  if (remainder.startsWith(' ')) {
    return remainder.slice(1);
  }
  return null;
}

/**
 * Builds a reusable matcher that expresses child selectors as nested selectors
 * relative to one parent. Most children tested against a parent do not start
 * with it at all, so that cheap prefix check runs before anything else.
 *
 * @param  {string}                          parentSelector  The parent selector string.
 * @return {function(string): (string|null)}                 A matcher returning the nested selector, or null when the child cannot be nested.
 */
function createNestedSelectorMatcher (parentSelector) {
  const parent = parentSelector.trim();

  return (childSelector) => {
    const child = childSelector.trim();
    if (!child.startsWith(parent)) {
      return null;
    }
    return nestSelectorRemainder(child.slice(parent.length));
  };
}

/**
 * Reports whether a rule's selectors share a parent that nesting could factor
 * out, such as `.a` for `.a .b,.a .d`, so the rule is worth keeping in place
 * next to the rules it nests with. A list of fewer than two selectors never
 * does, since it has nothing to share.
 *
 * @param  {Array<string>} selectors  The selectors of the rule.
 * @return {boolean}                  True when every selector nests under one shared parent.
 */
function selectorsShareNestingParent (selectors) {
  if (selectors.length < 2) {
    return false;
  }
  return [...collectCandidateParentSelectors(selectors[0].trim())].some((candidateParent) => {
    const matchNestedSelector = createNestedSelectorMatcher(candidateParent);
    return selectors.every((selector) => {
      return matchNestedSelector(selector.trim()) !== null;
    });
  });
}

/**
 * Attempts to express a child selector as a nested selector relative to a parent, returning the nested form or null if nesting is not possible.
 *
 * @param  {string}      parentSelector  The parent selector string.
 * @param  {string}      childSelector   The child selector string to try nesting.
 * @return {string|null}                 The nested selector using & syntax, or null if the child cannot be nested under the parent.
 */
function tryNestSelector (parentSelector, childSelector) {
  return createNestedSelectorMatcher(parentSelector)(childSelector);
}

/**
 * Determines whether a character is CSS whitespace.
 *
 * @param  {string}  character  A single character from a selector.
 * @return {boolean}            Whether the character is whitespace.
 */
function isSelectorWhitespace (character) {
  return isWhitespaceCharacter(character);
}

/**
 * The characters that can end a parent selector: the colon of a pseudo-class,
 * the whitespace of a descendant combinator, and the explicit combinators.
 *
 * @type {string}
 */
const PARENT_BOUNDARY_CHARACTERS = ':>+~ \t\n\r\f';

/**
 * Records the parent selector that a boundary character would end, when it
 * ends one. Boundaries are only found at the top level of the selector, so
 * whitespace inside an attribute selector or a pseudo-class argument, and
 * characters escaped with a backslash, never end a parent.
 *
 * @param {string} childSelector  The trimmed child selector.
 * @param {number} boundaryIndex  The index of the boundary character within the child selector.
 * @param {Set}    candidates     The set the candidate parent selector is added to.
 */
function addCandidateParentSelector (childSelector, boundaryIndex, candidates) {
  const character = childSelector[boundaryIndex];
  if (character === ':' || isSelectorWhitespace(character)) {
    // The second colon of a pseudo-element is part of its `::` introducer,
    // not a boundary between a potential parent and nested child.
    if (character === ':' && childSelector[boundaryIndex - 1] === ':') {
      return;
    }
    candidates.add(childSelector.slice(0, boundaryIndex));
    return;
  }
  // A combinator may be separated from its parent by whitespace, which
  // belongs to neither side, so the parent ends where that run begins.
  let boundary = boundaryIndex;
  while (boundary > 0 && isSelectorWhitespace(childSelector[boundary - 1])) {
    boundary--;
  }
  if (boundary > 0) {
    candidates.add(childSelector.slice(0, boundary));
  }
}

/**
 * The characters that start a simple selector continuing the compound selector
 * in front of it: the `.` of a class, the `#` of an id, and the `[` of an
 * attribute selector.
 *
 * @type {string}
 */
const COMPOUND_CONTINUATION_CHARACTERS = '.#[';

/**
 * Finds every top-level character of a selector that starts a class, id, or
 * attribute selector. Strings, the arguments of functional pseudo-classes, the
 * insides of attribute selectors, and escaped characters are passed over.
 *
 * @param  {string}        childSelector  The trimmed child selector.
 * @return {Array<number>}                The ascending indexes of the characters.
 */
function findCompoundContinuationIndexes (childSelector) {
  const continuationIndexes = [];
  let index = 0;
  while (index < childSelector.length) {
    const character = childSelector[index];
    if (character === '\\') {
      index += 2;
    } else if (character === '"' || character === '\'') {
      index = skipQuotedString(childSelector, index);
    } else if (character === '(') {
      index = skipParenthesizedGroup(childSelector, index);
    } else {
      if (COMPOUND_CONTINUATION_CHARACTERS.includes(character)) {
        continuationIndexes.push(index);
      }
      index = character === '[' ? skipBracketedGroup(childSelector, index) : index + 1;
    }
  }
  return continuationIndexes;
}

/**
 * Collects every prefix of a child selector that could act as its nesting
 * parent. A parent always ends immediately before a pseudo-class colon, a
 * descendant whitespace run, the whitespace run leading into a combinator, or
 * a class, id, or attribute selector continuing its last compound (which nests
 * as `&.x`, `&#x`, or `&[x]`), so only those few positions can start a nestable
 * remainder. Enumerating them turns "which earlier rule can host this one"
 * into a set of key lookups instead of a comparison against every preceding
 * rule.
 *
 * @param  {string} childSelector  The trimmed child selector.
 * @return {Set}                   The candidate parent selector strings.
 */
function computeCandidateParentSelectors (childSelector) {
  const candidates = new Set();
  let boundaryIndex = findTopLevelDelimiter(childSelector, PARENT_BOUNDARY_CHARACTERS, 0);
  while (boundaryIndex !== -1) {
    if (boundaryIndex > 0) {
      addCandidateParentSelector(childSelector, boundaryIndex, candidates);
    }
    boundaryIndex = findTopLevelDelimiter(childSelector, PARENT_BOUNDARY_CHARACTERS, boundaryIndex + 1);
  }
  for (const continuationIndex of findCompoundContinuationIndexes(childSelector)) {
    // A simple selector after a combinator starts a new compound rather than continuing one
    if (continuationIndex > 0 && !PARENT_BOUNDARY_CHARACTERS.includes(childSelector[continuationIndex - 1])) {
      candidates.add(childSelector.slice(0, continuationIndex));
    }
  }
  return candidates;
}

/**
 * Memoizes the candidate parent selectors of each child selector seen during
 * the current stylesheet.
 *
 * @type {Map<string, Set<string>>}
 */
const candidateParentSelectorCache = new Map();

/**
 * Discards every memoized set of candidate parent selectors. The minifier
 * calls this around each stylesheet, so the cache does not outlive the pass
 * that filled it.
 */
function clearCandidateParentSelectorCache () {
  candidateParentSelectorCache.clear();
}

/**
 * Collects every prefix of a child selector that could act as its nesting
 * parent, reusing the result when the same selector was already examined
 * during this stylesheet. Nesting and parent factoring run repeatedly over the
 * same selectors, so each is only scanned once. The returned set is shared
 * between callers, so it must be copied before it is changed.
 *
 * @param  {string} childSelector  The trimmed child selector.
 * @return {Set}                   The candidate parent selector strings.
 */
function collectCandidateParentSelectors (childSelector) {
  let candidates = candidateParentSelectorCache.get(childSelector);
  if (!candidates) {
    candidates = computeCandidateParentSelectors(childSelector);
    candidateParentSelectorCache.set(childSelector, candidates);
  }
  return candidates;
}

/**
 * Finds the most recently emitted rule that can host a child selector as a
 * nested rule, matching the behaviour of scanning backwards through the emitted
 * rules but only visiting the handful of rules whose selector is a viable
 * parent prefix.
 *
 * @param  {Array}       emittedRules     The rules emitted so far.
 * @param  {Map}         indexBySelector  Map of each emitted single-selector rule's selector to its index.
 * @param  {string}      childSelector    The trimmed child selector to nest.
 * @return {object|null}                  The `parentIndex` and `nestedSelector`, or null when nothing can host the child.
 */
function findNestingParent (emittedRules, indexBySelector, childSelector) {
  const parentIndexes = [];
  for (const candidateParent of collectCandidateParentSelectors(childSelector)) {
    const parentIndex = indexBySelector.get(candidateParent);
    if (parentIndex !== undefined) {
      parentIndexes.push(parentIndex);
    }
  }
  // The nearest preceding parent wins, exactly as a backwards scan would.
  parentIndexes.sort((first, second) => {
    return second - first;
  });
  for (const parentIndex of parentIndexes) {
    const nestedSelector = tryNestSelector(emittedRules[parentIndex].selectors[0], childSelector);
    if (nestedSelector !== null) {
      return {
        nestedSelector,
        parentIndex
      };
    }
  }
  return null;
}

/**
 * Reports whether a rule can nest under an earlier parent without changing
 * the cascade. Nesting moves the rule back to the parent's position, across
 * every sibling emitted after the parent, so none of those siblings may write
 * a property the rule writes, unless one of the two always outranks the other:
 * in `.a{color:tan}.x .b{color:red}.a .c{color:gold}`, nesting `.a .c` under
 * `.a` would let `.x .b` win for an element matching both. The rules emitted
 * so far gain nested rules as nesting goes on, so what each sibling writes is
 * read from an index kept up to date as rules nest, which also finds the
 * siblings writing a property the rule writes without visiting the rest.
 *
 * @param  {number}  parentIndex       The index of the parent rule within the emitted rules.
 * @param  {object}  rule              The rule that would nest under the parent.
 * @param  {object}  emittedRuleIndex  The index built by `createEmittedRuleIndex` for the emitted rules.
 * @return {boolean}                   True when no crossed sibling contests a property the rule writes.
 */
function canNestAcrossLaterSiblings (parentIndex, rule, emittedRuleIndex) {
  const movingProperties = getEntryWrittenLeafProperties(rule);
  // The moving rule's bounds do not change while the siblings are checked
  let movingBounds;
  for (const index of emittedRuleIndex.findOverlappingIndexesAfter(movingProperties, parentIndex)) {
    movingBounds = movingBounds === undefined ? boundPlainRuleSpecificity(rule) : movingBounds;
    const siblingBounds = emittedRuleIndex.getBounds(index);
    const cascadeOrderSettled = (
      boundsAlwaysOutrank(siblingBounds, movingBounds) ||
      boundsAlwaysOutrank(movingBounds, siblingBounds)
    );
    if (!cascadeOrderSettled) {
      return false;
    }
  }
  return true;
}

/**
 * Reports whether two selector lists hold the same selectors in the same
 * order, treating two missing lists as the same.
 *
 * @param  {Array}   [firstSelectors]   The first selector list.
 * @param  {Array}   [secondSelectors]  The second selector list.
 * @return {boolean}                    True when the lists are the same.
 */
function haveSameSelectors (firstSelectors, secondSelectors) {
  if (!firstSelectors || !secondSelectors) {
    return firstSelectors === secondSelectors;
  }
  return (
    firstSelectors.length === secondSelectors.length &&
    firstSelectors.every((selector, index) => {
      return selector === secondSelectors[index];
    })
  );
}

/**
 * Creates a check for whether an entry of a parent's rule body is a nested
 * rule with the same selectors and declarations as a rule about to be nested
 * under it. The declarations are only compared, by their JSON form, for an
 * entry with the same selectors, and the rule's own JSON form is only built
 * once.
 *
 * @param  {object}                    nestedRule  The rule about to be nested, with selectors relative to the parent.
 * @return {function(object): boolean}             Returns true for an entry that is an identical nested rule.
 */
function createIdenticalNestedRuleCheck (nestedRule) {
  let nestedDeclarationsContent = null;
  return (declaration) => {
    if (declaration.type !== 'rule' || !haveSameSelectors(declaration.selectors, nestedRule.selectors)) {
      return false;
    }
    nestedDeclarationsContent ??= JSON.stringify([nestedRule.declarations]);
    return JSON.stringify([declaration.declarations]) === nestedDeclarationsContent;
  };
}

/**
 * Appends a rule as the last nested rule of a parent. An identical nested rule
 * the parent already holds is dropped first: the appended copy comes later in
 * the cascade, so it overrides every declaration the dropped copy makes, and
 * the dropped copy changes nothing.
 *
 * @param {object} parentRule  The parent rule, whose declarations are replaced.
 * @param {object} nestedRule  The rule to nest, with selectors relative to the parent.
 */
function appendNestedRule (parentRule, nestedRule) {
  const isIdenticalNestedRule = createIdenticalNestedRuleCheck(nestedRule);
  parentRule.declarations = [
    ...(parentRule.declarations || []).filter((declaration) => {
      return !isIdenticalNestedRule(declaration);
    }),
    nestedRule
  ];
}

/**
 * Checks whether every selector of a rule extends a parent selector, so the
 * rule would nest under that parent as a distinct child. A selector identical
 * to the parent would only nest as a bare `&`, and treating it as a child lets
 * two rules sharing a selector endlessly swap places while being hoisted.
 *
 * @param  {object}                          childRule            The rule that may nest under the parent.
 * @param  {function(string): (string|null)} matchNestedSelector  The matcher built from the parent selector.
 * @return {boolean}                                              Whether every child selector nests as a distinct child.
 */
function isStrictlyNestableUnderParent (childRule, matchNestedSelector) {
  const childSelectors = childRule.selectors || [];
  return childSelectors.length > 0 && childSelectors.every((selector) => {
    const nestedSelector = matchNestedSelector(selector.trim());
    return nestedSelector !== null && nestedSelector !== '&';
  });
}

/**
 * Finds the earliest preceding sibling that a parent rule could hoist above
 * and then host as a nested child. The parent may only move across siblings
 * whose property writes it does not overlap, so only the rules after the
 * nearest sibling it cannot cross are considered, and of those only the ones
 * whose first selector could nest under the parent are visited.
 *
 * @param  {Array}  rules         The sibling AST entries.
 * @param  {number} parentIndex   The index of the parent rule.
 * @param  {object} siblingIndex  The lookups built by `createSiblingIndex` for the siblings.
 * @return {number}               The index of the earliest nestable child, or -1 when there is none.
 */
function findEarliestNestableChildIndex (rules, parentIndex, siblingIndex) {
  const parentRule = rules[parentIndex];
  const parentSelector = parentRule.selectors[0];
  const candidateIndexes = siblingIndex.findNestingCandidates(parentSelector.trim());
  // Most parents have no candidate before them, which settles the search
  // without working out which siblings the parent could not move across
  if (!candidateIndexes.length || candidateIndexes[0] >= parentIndex) {
    return -1;
  }
  const matchNestedSelector = createNestedSelectorMatcher(parentSelector);
  // No sibling before the earliest candidate can matter
  const lastBlockingIndex = findLastBlockingIndexAbove(parentRule, siblingIndex.writeIndex, candidateIndexes[0] - 1, parentIndex);
  for (
    let position = findFirstPositionAtLeast(candidateIndexes, lastBlockingIndex + 1);
    position < candidateIndexes.length && candidateIndexes[position] < parentIndex;
    position++
  ) {
    const childIndex = candidateIndexes[position];
    if (isStrictlyNestableUnderParent(rules[childIndex], matchNestedSelector)) {
      return childIndex;
    }
  }
  return -1;
}

/**
 * Collects the selector of every rule that could be hoisted as a nesting
 * parent, which are the only parents that hoisting ever looks up.
 *
 * @param  {Array}       rules  The sibling AST entries.
 * @return {Set<string>}        The trimmed selectors of the single-selector rules.
 */
function collectHoistableParentSelectors (rules) {
  const parentSelectors = new Set();
  for (const rule of rules) {
    if (rule.type === 'rule' && rule.selectors?.length === 1) {
      parentSelectors.add(rule.selectors[0].trim());
    }
  }
  return parentSelectors;
}

/**
 * Moves a parent rule before earlier rules that can safely nest under it.
 *
 * @param  {Array} rules  The sibling AST entries to reorder.
 * @return {Array}        A new rule list with safe nesting parents hoisted.
 */
function hoistNestingParents (rules) {
  const result = [...rules];
  const getWrittenProperties = createWrittenPropertiesCache();
  // Reordering never changes which rules there are, so neither do the parents
  const parentSelectors = collectHoistableParentSelectors(result);
  const siblingIndex = createSiblingIndex(result, getWrittenProperties, parentSelectors);
  let parentIndex = 1;

  while (parentIndex < result.length) {
    const parentRule = result[parentIndex];
    if (parentRule.type !== 'rule' || parentRule.selectors?.length !== 1) {
      parentIndex++;
      continue;
    }

    const earliestChildIndex = findEarliestNestableChildIndex(result, parentIndex, siblingIndex);
    if (earliestChildIndex === -1) {
      parentIndex++;
      continue;
    }
    result.splice(parentIndex, 1);
    result.splice(earliestChildIndex, 0, parentRule);
    // The indexes no longer match the reordered siblings
    siblingIndex.moveEntryEarlier(parentIndex, earliestChildIndex);
    parentIndex = earliestChildIndex + 1;
  }

  return result;
}

/**
 * Writes the nested rules of a rule body back in place of its first nested
 * rule, leaving every other entry where it stood. Entries such as a nested
 * `@media` block keep their position relative to the rules around them, so
 * minifying the output again yields the same output.
 *
 * @param  {Array} declarations  The entries of a rule body, including its nested rules.
 * @param  {Array} nestedRules   The nested rules after nesting has been applied.
 * @return {Array}               The rule body with the nested rules in place.
 */
function placeNestedRules (declarations, nestedRules) {
  const firstRuleIndex = declarations.findIndex((declaration) => {
    return declaration.type === 'rule';
  });
  const entriesBefore = declarations.slice(0, firstRuleIndex);
  const entriesAfter = declarations.slice(firstRuleIndex).filter((declaration) => {
    return declaration.type !== 'rule';
  });
  return [...entriesBefore, ...nestedRules, ...entriesAfter];
}

/**
 * Places the nested rules of every style rule in a list, and of the rules
 * nested within them, the way `nestFlatRules` places them. Rules that other
 * passes nest after `nestFlatRules` ran are then ordered the same way they
 * would be if the output were minified again.
 *
 * @param  {Array} rules  The AST rule nodes to place.
 * @return {Array}        A new array of rules with their nested rules placed.
 */
function placeNestedRulesInList (rules) {
  return rules.map((rule) => {
    const hasNestedRules = rule.type === 'rule' && (rule.declarations || []).some((declaration) => {
      return declaration.type === 'rule';
    });
    if (!hasNestedRules) {
      return rule;
    }
    const innerRules = placeNestedRulesInList(rule.declarations.filter((declaration) => {
      return declaration.type === 'rule';
    }));
    return {
      ...rule,
      declarations: placeNestedRules(rule.declarations, innerRules)
    };
  });
}

/**
 * Finds the style rule a grouping block such as `@media` holds when it is all
 * the block holds and has a single selector, which is the parent the block
 * could be nested inside of.
 *
 * @param  {object}      entry  The AST entry.
 * @return {object|null}        The block's only style rule, or null when the entry is not such a block.
 */
function findSoleStyleRuleOfGroupingBlock (entry) {
  if (!FOLDABLE_GROUPING_BLOCK_TYPES.has(entry.type) || entry.rules?.length !== 1) {
    return null;
  }
  const [rule] = entry.rules;
  if (rule.type !== 'rule' || rule.selectors?.length !== 1 || !rule.declarations?.length) {
    return null;
  }
  return rule;
}

/**
 * Reports whether an entry is a style rule whose every selector nests under a
 * parent as a distinct child.
 *
 * @param  {object|undefined} entry           The AST entry, or undefined past either end of the list.
 * @param  {string}           parentSelector  The parent selector.
 * @return {boolean}                          True when the entry could nest under the parent.
 */
function isNestableSibling (entry, parentSelector) {
  return entry?.type === 'rule' && isStrictlyNestableUnderParent(entry, createNestedSelectorMatcher(parentSelector));
}

/**
 * Reports whether a grouping block repeats the selector of a rule written
 * before it with only rules that nest under that selector in between, which
 * the passes folding a repeated block into its rule already bring together.
 *
 * @param  {Array}   rules           The sibling AST entries.
 * @param  {number}  blockIndex      The index of the grouping block.
 * @param  {string}  parentSelector  The selector of the block's only style rule.
 * @return {boolean}                 True when a rule before the block has the same selector.
 */
function repeatsEarlierParentRule (rules, blockIndex, parentSelector) {
  for (let index = blockIndex - 1; index >= 0; index--) {
    const sibling = rules[index];
    if (sibling.type === 'rule' && sibling.selectors?.length === 1 && sibling.selectors[0].trim() === parentSelector) {
      return true;
    }
    if (!isNestableSibling(sibling, parentSelector)) {
      return false;
    }
  }
  return false;
}

/**
 * Rewrites each grouping block that holds a single style rule as that rule
 * holding the block, `@media print{.a{color:red}}` as
 * `.a{@media print{color:red}}`, when a rule right beside the block could nest
 * under the same selector. Both forms apply the same declarations under the
 * same condition and take the same number of characters, but only the nested
 * form gives the rule beside it a parent to nest under. A block repeating an
 * earlier rule is left to be folded into that rule instead.
 *
 * @param  {Array}       rules  The sibling AST entries.
 * @return {Set<object>}        The rules created in place of a block, rewritten into `rules` in place.
 */
function wrapGroupingBlocksBesideNestableRules (rules) {
  const wrappingRules = new Set();
  rules.forEach((entry, index) => {
    const soleRule = findSoleStyleRuleOfGroupingBlock(entry);
    if (!soleRule) {
      return;
    }
    const parentSelector = soleRule.selectors[0].trim();
    const besideNestableRule = isNestableSibling(rules[index - 1], parentSelector) || isNestableSibling(rules[index + 1], parentSelector);
    if (!besideNestableRule || repeatsEarlierParentRule(rules, index, parentSelector)) {
      return;
    }
    const wrappingRule = {
      ...soleRule,
      declarations: [{ ...entry, rules: soleRule.declarations }]
    };
    wrappingRules.add(wrappingRule);
    rules[index] = wrappingRule;
  });
  return wrappingRules;
}

/**
 * Writes each rule created by `wrapGroupingBlocksBesideNestableRules` that no
 * rule went on to nest under back as the grouping block it was, so a rewrite
 * that gained nothing leaves the output as it would otherwise be.
 *
 * @param  {Array}       rules          The sibling AST entries after nesting.
 * @param  {Set<object>} wrappingRules  The rules created in place of a block.
 * @return {Array}                      The entries, with every unused wrapping rule unwrapped.
 */
function unwrapUnusedGroupingBlocks (rules, wrappingRules) {
  if (!wrappingRules.size) {
    return rules;
  }
  return rules.map((rule) => {
    if (!wrappingRules.has(rule) || rule.declarations.length !== 1) {
      return rule;
    }
    const [groupingBlock] = rule.declarations;
    return {
      ...groupingBlock,
      rules: [{ ...rule, declarations: groupingBlock.rules }]
    };
  });
}

/**
 * Groups flat CSS rules into nested structures where a child selector can be expressed relative to a preceding parent, reducing output size through CSS nesting.
 *
 * @param  {Array} rules  The flat AST rule nodes to nest.
 * @return {Array}        A new array of rules with applicable children nested under their parents.
 */
function nestFlatRules (rules) {
  const flatRules = [...rules];
  const wrappingRules = wrapGroupingBlocksBesideNestableRules(flatRules);
  return unwrapUnusedGroupingBlocks(nestFlatRuleList(flatRules), wrappingRules);
}

/**
 * Nests each rule of a list under the preceding rule whose selector its own
 * selector starts with, hoisting a parent above the rules that can nest under
 * it first.
 *
 * @param  {Array} rules  The flat AST rule nodes to nest.
 * @return {Array}        A new array of rules with applicable children nested under their parents.
 */
function nestFlatRuleList (rules) {
  rules = hoistNestingParents(rules);
  const result = [];
  const indexBySelector = new Map();
  const emittedRuleIndex = createEmittedRuleIndex(result);

  function nestUnderEmittedRule (parentIndex, nestedRule) {
    appendNestedRule(result[parentIndex], nestedRule);
    emittedRuleIndex.addNestedRuleWrites(parentIndex, nestedRule);
  }

  for (const rule of rules) {
    if (rule.type !== 'rule') {
      result.push(rule);
      continue;
    }
    if (rule.selectors?.length === 1) {
      const childSelector = rule.selectors[0].trim();
      const nesting = findNestingParent(result, indexBySelector, childSelector);
      if (nesting && canNestAcrossLaterSiblings(nesting.parentIndex, rule, emittedRuleIndex)) {
        // The declaration lists are only ever replaced, never changed in
        // place, so the memoized facts about a list stay valid as it passes
        // from one pass to the next
        nestUnderEmittedRule(nesting.parentIndex, { ...rule, selectors: [nesting.nestedSelector] });
        continue;
      }
      indexBySelector.set(childSelector, result.length);
      result.push(rule);
      continue;
    }
    if (rule.selectors?.length > 1) {
      const nestedSelectors = [];
      let commonParentIndex = null;
      let canNestAll = true;

      for (const childSelector of rule.selectors) {
        const nesting = findNestingParent(result, indexBySelector, childSelector.trim());
        if (!nesting) {
          canNestAll = false;
          break;
        }
        if (commonParentIndex === null) {
          commonParentIndex = nesting.parentIndex;
        } else if (nesting.parentIndex !== commonParentIndex) {
          canNestAll = false;
          break;
        }
        nestedSelectors.push(nesting.nestedSelector);
      }

      if (canNestAll && commonParentIndex !== null && canNestAcrossLaterSiblings(commonParentIndex, rule, emittedRuleIndex)) {
        nestUnderEmittedRule(commonParentIndex, { ...rule, selectors: nestedSelectors });
        continue;
      }

      // A selector list cannot host nested rules for only some of its selectors,
      // since a nested selector would then apply to every selector in the list
      result.push(rule);
      continue;
    }
    result.push(rule);
  }
  return result.map(nestRulesWithinRuleBody);
}

/**
 * Nests the rules held in a rule's body under one another, the way
 * `nestFlatRules` nests a list of sibling rules. The rule is copied only when
 * its body changed, rather than rewritten in place, so every change made while
 * nesting shows in the list of rules handed back.
 *
 * @param  {object} rule  The AST entry.
 * @return {object}       The entry, or a copy of it holding the nested body.
 */
function nestRulesWithinRuleBody (rule) {
  if (rule.type !== 'rule' || !rule.declarations) {
    return rule;
  }
  const innerRules = rule.declarations.filter((declaration) => {
    return declaration.type === 'rule';
  });
  if (!innerRules.length) {
    return rule;
  }
  const declarations = placeNestedRules(rule.declarations, nestFlatRules(innerRules));
  if (holdsSameEntries(declarations, rule.declarations)) {
    return rule;
  }
  return {
    ...rule,
    declarations
  };
}

export {
  clearCandidateParentSelectorCache,
  collectCandidateParentSelectors,
  createNestedSelectorMatcher,
  isSelectorWhitespace,
  nestFlatRules,
  placeNestedRulesInList,
  selectorsShareNestingParent
};
