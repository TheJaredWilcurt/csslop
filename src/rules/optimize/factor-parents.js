/**
 * @file Factors the selector portions that consecutive rules share into a synthesized nesting wrapper, or into an `:is()` group when a wrapper would not pay for itself.
 */

import {
  containsPseudoElement,
  countNestingSelectors,
  expandDecomposableIsCompounds,
  isUniversallyRecognizableSelector
} from '../selectors.js';

import { createContentIdentifier } from './content-identifiers.js';
import {
  collectCandidateParentSelectors,
  createNestedSelectorMatcher,
  isSelectorWhitespace
} from './nest-rules.js';
import {
  canMoveDeclarationsAheadOfNestedRules,
  canMoveRuleAcrossRange,
  createWrittenPropertiesCache
} from './reordering.js';
import { normalizeSelector } from './selector-normalization.js';
import { createSiblingIndex } from './sibling-index.js';
import { findFirstPositionAtLeast } from './sorted-indexes.js';
import { selectorsShareSpecificity } from './specificity.js';
import { cloneSyntaxTree } from './syntax-tree.js';

/**
 * Lists the top-level combinators of a selector, in source order, each with
 * the index it starts at and the index its following compound starts at.
 *
 * @param  {string} trimmed  The selector string, already trimmed.
 * @return {Array}           The `combinator`, `combinatorStart`, and `tailStart` of each combinator.
 */
function listTopLevelCombinators (trimmed) {
  const combinators = [];
  let bracketDepth = 0;
  let parenthesisDepth = 0;
  for (let index = 0; index < trimmed.length; index++) {
    const character = trimmed[index];
    if (character === '(') {
      parenthesisDepth++;
    } else if (character === ')') {
      parenthesisDepth--;
    } else if (character === '[') {
      bracketDepth++;
    } else if (character === ']') {
      bracketDepth--;
    } else if (parenthesisDepth === 0 && bracketDepth === 0) {
      if (character === '>' || character === '+' || character === '~') {
        // Whitespace written after an explicit combinator belongs to it
        let end = index + 1;
        while (end < trimmed.length && isSelectorWhitespace(trimmed[end])) {
          end++;
        }
        combinators.push({ combinator: character, combinatorStart: index, tailStart: end });
        index = end - 1;
      } else if (isSelectorWhitespace(character)) {
        // Whitespace adjacent to an explicit combinator belongs to that
        // combinator, so only a self-standing run is a descendant combinator
        const previous = trimmed[index - 1];
        let end = index;
        while (end < trimmed.length && isSelectorWhitespace(trimmed[end])) {
          end++;
        }
        const next = trimmed[end];
        if (
          next &&
          next !== '>' && next !== '+' && next !== '~' &&
          previous !== '>' && previous !== '+' && previous !== '~'
        ) {
          combinators.push({ combinator: ' ', combinatorStart: index, tailStart: end });
        }
        index = end - 1;
      }
    }
  }
  return combinators;
}

/**
 * Splits a selector before one of its top-level combinators, counted from the
 * end, so the compounds after it can be nested as one unit. Splitting before
 * the final combinator nests a single trailing compound, and splitting before
 * the one before it nests the last two, such as `li li` in `.b li li`.
 *
 * @param  {string}      selector         The selector string to split.
 * @param  {number}      fromEndPosition  Which combinator to split before, counted from the end, starting at 1.
 * @return {object|null}                  The `head` and the `nestedSelector` the trailing compounds are written as, or null when the selector has no such combinator.
 */
function splitSelectorBeforeCombinator (selector, fromEndPosition) {
  const trimmed = selector.trim();
  const combinators = listTopLevelCombinators(trimmed);
  const split = combinators[combinators.length - fromEndPosition];
  if (!split || split.combinatorStart === 0) {
    return null;
  }
  const head = trimmed.slice(0, split.combinatorStart).trim();
  const tail = trimmed.slice(split.tailStart).trim();
  if (!head || !tail) {
    return null;
  }
  return {
    head,
    nestedSelector: split.combinator === ' ' ? tail : split.combinator + tail
  };
}

/**
 * Splits a selector into the part before its final top-level combinator and
 * the trailing compound that follows it, so selectors that only differ in
 * that leading part can share the trailing compound through nesting.
 *
 * @param  {string}      selector  The selector string to split.
 * @return {object|null}           The `head` and the `nestedSelector` the trailing compound is written as, or null when the selector has no top-level combinator.
 */
function splitSelectorTail (selector) {
  return splitSelectorBeforeCombinator(selector, 1);
}

/**
 * Splits a selector into the part before its second-to-last top-level
 * combinator and the last two compounds that follow it, so selectors that
 * only differ in their leading part can share those two compounds as one
 * nested unit, such as `li li` of `.b li li` and `.c li li`.
 *
 * @param  {string}      selector  The selector string to split.
 * @return {object|null}           The `head` and the `nestedSelector` the last two compounds are written as, or null when the selector has fewer than two top-level combinators.
 */
function splitSelectorSecondTail (selector) {
  return splitSelectorBeforeCombinator(selector, 2);
}

/**
 * Matches a type selector at the start of a selector that is directly followed
 * by a pseudo-class, class, ID, or attribute selector, such as `h1` in
 * `h1:hover .anchor`. The name itself is what the lookahead leaves unconsumed.
 *
 * @type {RegExp}
 */
const LEADING_TYPE_SELECTOR_PATTERN = /^[a-z][a-z0-9-]*(?=[:.#[])/i;

/**
 * Matches a whitespace or combinator character, which separates the compounds
 * of a selector.
 *
 * @type {RegExp}
 */
const COMPOUND_SEPARATOR_PATTERN = /[\s>+~]/;

/**
 * Matches the run of pseudo-classes and pseudo-elements at the very end of a
 * selector, each with its argument list when it has one, such as `:hover:focus`
 * or `:before`, or `:not(.x):hover`. Every colon-prefixed pseudo in the run
 * starts with a colon, so the text before the match is the compound the run
 * applies to.
 *
 * @type {RegExp}
 */
const TRAILING_PSEUDO_PATTERN = /(?::{1,2}[a-z][a-z-]*(?:\([^()]*\))?)+$/i;

/**
 * Matches a selector ending in whitespace or an explicit combinator, which
 * would leave a nested selector with nothing to attach to.
 *
 * @type {RegExp}
 */
const DANGLING_COMBINATOR_PATTERN = /[\s>+~]$/;

/**
 * Splits a selector right before its trailing pseudo-class or pseudo-element,
 * so selectors that differ only in their leading compound, such as `a:before`
 * and `b:before`, can share the pseudo through nesting as `&:before`.
 *
 * @param  {string}      selector  The selector string to split.
 * @return {object|null}           The `head` and the `nestedSelector` written with a leading `&`, or null when the selector does not end with a pseudo that follows a compound.
 */
function splitSelectorPseudoTail (selector) {
  const trimmed = normalizeSelector(selector);
  const pseudoMatch = trimmed.match(TRAILING_PSEUDO_PATTERN);
  if (!pseudoMatch || pseudoMatch.index === 0) {
    return null;
  }
  const head = trimmed.slice(0, pseudoMatch.index);
  if (DANGLING_COMBINATOR_PATTERN.test(head)) {
    return null;
  }
  return {
    head,
    nestedSelector: '&' + pseudoMatch[0]
  };
}

/**
 * Splits a selector right after its leading type selector, so the rest of the
 * selector can be nested under that type selector with a leading `&`. Only a
 * rest that holds a combinator is split, since a bare compound such as
 * `:hover` is already as short as its nested form.
 *
 * @param  {string}      selector  The selector string to split.
 * @return {object|null}           The `head` and the `nestedSelector` written with a leading `&`, or null when the selector does not start with a type selector followed by a combinator-holding rest.
 */
function splitSelectorHead (selector) {
  const trimmed = selector.trim();
  const headMatch = trimmed.match(LEADING_TYPE_SELECTOR_PATTERN);
  if (!headMatch) {
    return null;
  }
  const rest = trimmed.slice(headMatch[0].length);
  if (!COMPOUND_SEPARATOR_PATTERN.test(rest)) {
    return null;
  }
  return {
    head: headMatch[0],
    nestedSelector: '&' + rest
  };
}

/**
 * Reports whether splitting a selector would move one of its nesting
 * selectors into the nested part. Once nested under the head, that `&` would
 * refer to the head rather than to the rule's own parent, so `.x &` cannot
 * become `.x{&{...}}`.
 *
 * @param  {string}  selector  The selector before it is split.
 * @param  {object}  split     The `head` the selector was split into.
 * @return {boolean}           True when the nested part holds one of the selector's nesting selectors.
 */
function movesNestingSelector (selector, split) {
  return countNestingSelectors(split.head) !== countNestingSelectors(selector);
}

/**
 * Splits every selector of a list the same way, stopping at the first selector
 * that cannot be split, that would move one of its nesting selectors into the
 * nested part, or whose nested part differs from the first selector's, since
 * any one of those leaves nothing to factor.
 *
 * @param  {Array}                           selectors      The selectors to split.
 * @param  {function(string): (object|null)} splitSelector  Splits one selector into its `head` and `nestedSelector`.
 * @return {object|null}                                    The `heads` of the selectors and the `nestedSelector` they share, or null when the selectors do not all split into the same nested part.
 */
function splitSelectorsSharingNestedSelector (selectors, splitSelector) {
  const heads = [];
  let nestedSelector = null;
  for (const selector of selectors) {
    const split = splitSelector(selector);
    if (split === null || movesNestingSelector(selector, split)) {
      return null;
    }
    nestedSelector = nestedSelector ?? split.nestedSelector;
    if (split.nestedSelector !== nestedSelector) {
      return null;
    }
    heads.push(split.head);
  }
  return {
    heads,
    nestedSelector
  };
}

/**
 * Rewrites a multi-selector rule into a wrapper rule that nests the part of
 * every selector that they share, when splitting each selector the same way
 * leaves heads that can be grouped. The heads join a comma list, which
 * resolves like `:is()`, so they may only be grouped while they share one
 * specificity.
 *
 * @param  {object}                          rule           The AST rule node whose selector list may be factored.
 * @param  {function(string): (object|null)} splitSelector  Splits one selector into its `head` and `nestedSelector`.
 * @return {object|null}                                    The `factoredLength` and the rewritten `rule`, or null when this split cannot factor the rule into something shorter.
 */
function factorRuleBySplit (rule, splitSelector) {
  const sharedSplit = splitSelectorsSharingNestedSelector(rule.selectors, splitSelector);
  if (!sharedSplit) {
    return null;
  }
  const { heads, nestedSelector } = sharedSplit;
  if (new Set(heads).size !== heads.length) {
    return null;
  }
  const flatLength = rule.selectors.join(',').length;
  const factoredLength = heads.join(',').length + nestedSelector.length + 2;
  if (factoredLength > flatLength || !selectorsShareSpecificity(heads)) {
    return null;
  }
  return {
    factoredLength,
    rule: {
      ...rule,
      selectors: heads,
      declarations: [{
        type: 'rule',
        selectors: [nestedSelector],
        declarations: rule.declarations
      }]
    }
  };
}

/**
 * Every split a multi-selector rule may be factored by, once it is nested
 * under a wrapper.
 *
 * @type {Array<function(string): (object|null)>}
 */
const ALL_TRAILING_SPLITTERS = [splitSelectorTail, splitSelectorSecondTail, splitSelectorHead, splitSelectorPseudoTail];

/**
 * Rewrites a multi-selector rule whose selectors only differ before their
 * final combinator into a wrapper rule that nests the shared trailing
 * compound once, such as `&:hover .x,&:focus .x` becoming
 * `&:hover,&:focus{.x{...}}`. The shorter of the trailing-combinator split and
 * the leading type selector split is used.
 *
 * @param  {object}                                 rule       The AST rule node whose selector list may be factored.
 * @param  {Array<function(string): (object|null)>} splitters  The split functions to try, each splitting one selector into its `head` and `nestedSelector`.
 * @return {object}                                            The rule, rewritten when factoring is valid and shorter.
 */
function factorCommonTrailingCompound (rule, splitters) {
  if (rule.type !== 'rule' || !rule.selectors || rule.selectors.length < 2) {
    return rule;
  }
  const factorings = splitters.map((splitSelector) => {
    return factorRuleBySplit(rule, splitSelector);
  }).filter((factoring) => {
    return factoring !== null;
  });
  if (!factorings.length) {
    return rule;
  }
  return factorings.reduce((shortest, factoring) => {
    return factoring.factoredLength < shortest.factoredLength ? factoring : shortest;
  }).rule;
}

/**
 * Collects every selector prefix of a rule's first selector that could serve
 * as a shared nesting parent, including the full selector itself, which can
 * host sibling pseudo-class variants such as `.a` of `.a,.a:hover`.
 *
 * @param  {object} rule  The AST rule node whose candidates are collected.
 * @return {Set}          The candidate parent selector strings.
 */
function collectSharedParentCandidates (rule) {
  const firstSelector = rule.selectors[0].trim();
  const candidates = new Set(collectCandidateParentSelectors(firstSelector));
  if (firstSelector) {
    candidates.add(firstSelector);
  }
  return candidates;
}

/**
 * Memoizes, for each trimmed first selector seen during the current
 * stylesheet, the candidate parents from `collectSharedParentCandidates` that
 * can serve as a nesting wrapper at all. Factoring visits the same rules on
 * every pass, so each selector's candidates are only filtered once.
 *
 * @type {Map<string, Array<string>>}
 */
const viableParentCandidatesBySelector = new Map();

/**
 * Discards every memoized list of viable parent candidates. The minifier calls
 * this around each stylesheet, so the cache does not outlive the pass that
 * filled it.
 */
function clearViableParentCandidateCache () {
  viableParentCandidatesBySelector.clear();
}

/**
 * Lists the candidate parents of a rule that can serve as a nesting wrapper,
 * in the order `collectSharedParentCandidates` gives them. A wrapper cannot be
 * empty, be the nesting selector itself, or hold a pseudo-element, since
 * nothing can nest under a pseudo-element. The returned list is shared, so it
 * must not be changed.
 *
 * @param  {object}        rule  The AST rule node whose candidates are listed.
 * @return {Array<string>}       The viable candidate parent selector strings.
 */
function collectViableParentCandidates (rule) {
  const firstSelector = rule.selectors[0].trim();
  let candidates = viableParentCandidatesBySelector.get(firstSelector);
  if (!candidates) {
    candidates = [...collectSharedParentCandidates(rule)].filter((candidateParent) => {
      return Boolean(candidateParent) && candidateParent !== '&' && !containsPseudoElement(candidateParent);
    });
    viableParentCandidatesBySelector.set(firstSelector, candidates);
  }
  return candidates;
}

/**
 * Counts the characters a single selector takes up once it is written. A
 * leading `& ` is dropped when the rest of the selector holds no other `&`,
 * since a nested selector without one already reads as a descendant of its
 * parent.
 *
 * @param  {string} selector  The selector string.
 * @return {number}           The number of characters the selector is written with.
 */
function measureWrittenSelectorCharacters (selector) {
  const trimmed = selector.trim();
  const isImpliedLeadingNesting = trimmed.startsWith('& ') && countNestingSelectors(trimmed) === 1;
  return isImpliedLeadingNesting ? trimmed.length - 2 : trimmed.length;
}

/**
 * Counts the characters a selector list takes up once each selector is written
 * and the selectors are joined with commas, without building the joined text.
 *
 * @param  {Array}  selectors  The selector strings.
 * @return {number}            The number of characters of the joined list.
 */
function measureSelectorListCharacters (selectors) {
  if (!selectors.length) {
    return 0;
  }
  // Every selector after the first is preceded by a comma
  let total = selectors.length - 1;
  for (const selector of selectors) {
    total += measureWrittenSelectorCharacters(selector);
  }
  return total;
}

/**
 * Counts the separator a rule body needs between its declarations and its
 * nested rules, which is written only when the body holds both.
 *
 * @param  {Array}  entries  The entries of a rule body.
 * @return {number}          The number of characters the separator takes up.
 */
function measureNestedRuleSeparator (entries) {
  const holdsDeclaration = entries.some((entry) => {
    return entry.type === 'declaration' && Boolean(entry.property);
  });
  const holdsNestedRule = entries.some((entry) => {
    return entry.type === 'rule';
  });
  return holdsDeclaration && holdsNestedRule ? 1 : 0;
}

/**
 * Counts the characters a list of rules takes up as selector text. Each rule
 * counts its selectors, its braces, the separator between its declarations
 * and its nested rules, and every rule nested within it, while plain
 * declarations count for nothing.
 *
 * @param  {Array}  rules  The AST entries to measure.
 * @return {number}        The number of characters the rules take up.
 */
function measureRuleCharacters (rules) {
  let total = 0;
  for (const rule of rules) {
    if (rule.type === 'rule') {
      const entries = rule.declarations || [];
      // The two braces wrap the rule's declarations
      total += measureSelectorListCharacters(rule.selectors || []) + 2 + measureNestedRuleSeparator(entries) + measureRuleCharacters(entries);
    }
  }
  return total;
}

/**
 * Counts how many characters wrapping a run behind a shared parent selector
 * saves: the run is measured as it is written, against the declarations the
 * wrapper would hold plus the parent written once with its braces.
 *
 * @param  {Array}  run           The rules of the run paired with their nested selectors.
 * @param  {Array}  declarations  The declarations the wrapper would hold, including any factoring of the nested rules.
 * @param  {string} parent        The shared parent selector string.
 * @return {number}               The character savings of the wrapper, or a non-positive number when it costs more than it saves.
 */
function measureWrapperSavings (run, declarations, parent) {
  const charactersBefore = measureRuleCharacters(run.map((entry) => {
    return entry.sibling;
  }));
  // The wrapper writes the shared selector once plus its surrounding braces.
  const charactersAfter = measureRuleCharacters(declarations) + parent.length + 2;
  return charactersBefore - charactersAfter;
}

/**
 * Expresses every selector of a sibling rule relative to a candidate parent.
 * A nested selector must be shorter than the selector it replaces, so each
 * factoring pass leaves the rules smaller and factoring them again terminates.
 *
 * @param  {object}                          rule                 The sibling rule whose selectors are nested.
 * @param  {function(string): (string|null)} matchNestedSelector  The matcher built for the candidate parent.
 * @return {Array|null}                                           The nested selectors, or null when any selector cannot nest under the parent.
 */
function nestSelectorsUnderParent (rule, matchNestedSelector) {
  const nestedSelectors = [];
  for (const selector of rule.selectors) {
    const trimmedSelector = selector.trim();
    const nestedSelector = matchNestedSelector(trimmedSelector);
    // A bare `&` is the parent itself, which is hoisted into the wrapper rather than kept as a nested selector
    if (nestedSelector === null || (nestedSelector !== '&' && nestedSelector.length >= trimmedSelector.length)) {
      return null;
    }
    nestedSelectors.push(nestedSelector);
  }
  return nestedSelectors;
}

/**
 * Re-expresses a run entry as a rule whose selectors are the nested selectors.
 *
 * @param  {object} entry  A run entry pairing a sibling rule with its nested selectors.
 * @return {object}        The rule, with its selectors replaced by the nested ones.
 */
function createNestedChild (entry) {
  return { ...entry.sibling, selectors: entry.nestedSelectors };
}

/**
 * Reports whether a run entry is the parent selector itself, with each of its
 * selectors nesting as a bare `&`. Its body is written straight into the
 * wrapper instead of being kept as a nested rule of its own. Every selector
 * must be checked: a rule like `.a,.a` nests as `&,&`, which is still the
 * parent itself. Treating it otherwise would re-factor identical rules
 * forever, since `&` never gets shorter.
 *
 * @param  {object}  entry  A run entry pairing a sibling rule with its nested selectors.
 * @return {boolean}        True when every one of the entry's selectors is the parent itself.
 */
function isParentItselfEntry (entry) {
  return entry.nestedSelectors.every((nestedSelector) => {
    return nestedSelector === '&';
  });
}

/**
 * Builds the declarations of a wrapper that holds a run of sibling rules nested
 * under their shared parent. A run entry that is the parent itself has its body
 * written in place, so the wrapper keeps the run's order. Moving a parent's
 * declarations ahead of an earlier nested rule could change which one wins a
 * conflict. Without a parent itself, the nested rules are factored again, so
 * the selectors they still share can be wrapped in turn.
 *
 * @param  {Array} run  The rules of the run paired with their nested selectors.
 * @return {Array}      The declarations of the wrapper rule.
 */
function createWrapperDeclarations (run) {
  if (!run.some(isParentItselfEntry)) {
    return factorCommonParents(run.map(createNestedChild), true);
  }
  const declarations = run.flatMap((entry) => {
    if (isParentItselfEntry(entry)) {
      return entry.sibling.declarations;
    }
    return [createNestedChild(entry)];
  });
  return factorCommonParents(declarations, true);
}

/**
 * Reports whether a run can share a wrapper without changing the cascade. The
 * body of a run entry that is the parent itself is written into the wrapper,
 * and the wrapper writes all of its declarations ahead of its nested rules, so
 * the declarations of such an entry move ahead of every nested rule that came
 * from an earlier entry of the run.
 *
 * @param  {Array}   run             The rules of the run paired with their nested selectors.
 * @param  {string}  parentSelector  The shared parent selector string.
 * @return {boolean}                 True when no entry's declarations move ahead of a nested rule that could override them.
 */
function keepsParentDeclarationsInCascadeOrder (run, parentSelector) {
  const earlierEntries = [];
  for (const entry of run) {
    if (!isParentItselfEntry(entry)) {
      earlierEntries.push(createNestedChild(entry));
      continue;
    }
    const declarations = entry.sibling.declarations || [];
    if (!canMoveDeclarationsAheadOfNestedRules(declarations, earlierEntries, [parentSelector])) {
      return false;
    }
    earlierEntries.push(...declarations);
  }
  return true;
}

/**
 * Collects the entries from a start index up to the last selected index that
 * were not selected themselves, which are the entries a run leaves behind.
 *
 * @param  {Array}         rules            The sibling AST entries.
 * @param  {number}        startIndex       The index the run starts at.
 * @param  {Array<number>} selectedIndexes  The ascending indexes of the selected entries.
 * @return {Array}                          The entries left between the selected ones.
 */
function collectEntriesBetweenSelected (rules, startIndex, selectedIndexes) {
  const retainedEntries = [];
  let selectedPosition = 0;
  const end = selectedIndexes.length ? selectedIndexes[selectedIndexes.length - 1] : startIndex - 1;
  for (let index = startIndex; index <= end; index++) {
    if (selectedIndexes[selectedPosition] === index) {
      selectedPosition++;
      continue;
    }
    retainedEntries.push(rules[index]);
  }
  return retainedEntries;
}

/**
 * Collects the run of consecutive sibling rules, starting at a given index,
 * whose selectors can all nest under a candidate parent. Comments never affect
 * the cascade, so they are passed over instead of ending the run, while any
 * other entry that is not a rule, such as an at-rule, ends it. A rule that
 * cannot nest stays in place, and later rules may only join the run when they
 * can move across every rule left behind since the last rule that joined.
 * Only the rules whose first selector could nest under the parent are ever
 * visited.
 *
 * @param  {Array}  rules           The sibling AST entries.
 * @param  {number} startIndex      The index the run starts at.
 * @param  {string} parentSelector  The candidate parent selector.
 * @param  {object} siblingIndex    The lookups built by `createSiblingIndex` for the siblings.
 * @return {object}                 The `run` of rules paired with their nested selectors, the `retainedEntries` left between them, and the `end` index just past the run's last rule.
 */
function collectSiblingRun (rules, startIndex, parentSelector, siblingIndex) {
  const { findNestingCandidates, writeIndex } = siblingIndex;
  const matchNestedSelector = createNestedSelectorMatcher(parentSelector);
  const candidateIndexes = findNestingCandidates(parentSelector.trim());
  const barrierPosition = findFirstPositionAtLeast(writeIndex.barrierIndexes, startIndex);
  const barrierIndex = writeIndex.barrierIndexes[barrierPosition] ?? rules.length;
  const run = [];
  const selectedIndexes = [];
  let lastSelectedIndex = startIndex - 1;

  for (
    let position = findFirstPositionAtLeast(candidateIndexes, startIndex);
    position < candidateIndexes.length && candidateIndexes[position] < barrierIndex;
    position++
  ) {
    const siblingPosition = candidateIndexes[position];
    const sibling = rules[siblingPosition];
    const nestedSelectors = nestSelectorsUnderParent(sibling, matchNestedSelector);
    // A rule that repeats the parent selector itself is only combined where no crossed rule overrides it, whatever their specificity
    const repeatsParentSelector = nestedSelectors?.includes('&');
    if (nestedSelectors && canMoveRuleAcrossRange(sibling, writeIndex, lastSelectedIndex, siblingPosition, !repeatsParentSelector)) {
      selectedIndexes.push(siblingPosition);
      lastSelectedIndex = siblingPosition;
      run.push({ sibling, nestedSelectors });
    }
  }

  const end = lastSelectedIndex + 1;
  const retainedEntries = collectEntriesBetweenSelected(rules, startIndex, selectedIndexes);
  return { end, retainedEntries, run };
}

/**
 * Reports whether enough siblings could nest under a candidate parent for a
 * run to share it. A run only ever holds rules whose first selector could nest
 * under the parent, from the start index on, and a run of a single rule only
 * shares the parent between several selectors of that rule. Most candidates
 * of a stylesheet are reached by nothing but the rule they came from, so they
 * are settled here without collecting a run.
 *
 * @param  {Array}   rules           The sibling AST entries.
 * @param  {number}  startIndex      The index the run would start at.
 * @param  {string}  parentSelector  The candidate parent selector.
 * @param  {object}  siblingIndex    The lookups built by `createSiblingIndex` for the siblings.
 * @return {boolean}                 False when no run starting at the index can share the parent.
 */
function couldShareParent (rules, startIndex, parentSelector, siblingIndex) {
  const candidateIndexes = siblingIndex.findNestingCandidates(parentSelector.trim());
  const firstPosition = findFirstPositionAtLeast(candidateIndexes, startIndex);
  const remainingCandidates = candidateIndexes.length - firstPosition;
  if (remainingCandidates !== 1) {
    return remainingCandidates > 1;
  }
  return rules[candidateIndexes[firstPosition]].selectors.length > 1;
}

/**
 * Groups consecutive sibling rules that share a common leading selector
 * portion (such as `.foo` in `.foo .a`, `.foo .b`, or `.menu .item` in
 * `.menu .item:hover .x`) into a synthesized parent rule with the shared
 * portion factored out. Every viable prefix of the first rule's selector is
 * tried as the parent, and the grouping that saves the most characters wins,
 * measured with the rules nested under it factored in turn, but only when it
 * saves at least what the wrapper itself costs, since nesting rules that share
 * a parent is preferred over repeating the parent when both are as short. Rules with a comma-separated
 * selector list can join a run when every one of their selectors nests under
 * the parent.
 *
 * @param  {Array}                 rules                   The flat AST rule nodes to factor.
 * @param  {boolean}               allowTrailingCompound   True when the rules are children of a factored wrapper, whose `&`-relative selectors may share a trailing compound that can be factored out in turn.
 * @param  {function(object): Set} [getWrittenProperties]  Returns the properties a rule writes, shared by every pass over the same rules.
 * @return {Array}                                         A new array of rules with shared parent selectors factored into nesting wrappers.
 */
function factorCommonParentsPass (rules, allowTrailingCompound = false, getWrittenProperties = createWrittenPropertiesCache()) {
  const result = [];
  const siblingIndex = createSiblingIndex(rules, getWrittenProperties);
  let index = 0;
  while (index < rules.length) {
    const rule = rules[index];
    if (rule.type !== 'rule' || !rule.selectors?.length) {
      result.push(rule);
      index++;
      continue;
    }
    const pseudoFactoredRule = allowTrailingCompound ? rule : factorCommonTrailingCompound(rule, [splitSelectorPseudoTail]);
    if (pseudoFactoredRule !== rule) {
      result.push(pseudoFactoredRule);
      index++;
      continue;
    }
    let bestGrouping = null;
    for (const candidateParent of collectViableParentCandidates(rule)) {
      if (!couldShareParent(rules, index, candidateParent, siblingIndex)) {
        continue;
      }
      const { end, retainedEntries, run } = collectSiblingRun(rules, index, candidateParent, siblingIndex);
      const selectorCount = run.reduce((total, entry) => {
        return total + entry.nestedSelectors.length;
      }, 0);
      // A lone single-selector rule has nothing to share its parent with.
      if (run.length < 2 && selectorCount < 2) {
        continue;
      }
      if (!keepsParentDeclarationsInCascadeOrder(run, candidateParent)) {
        continue;
      }
      const declarations = createWrapperDeclarations(run);
      const savings = measureWrapperSavings(run, declarations, candidateParent);
      if (savings >= 0 && (!bestGrouping || savings > bestGrouping.savings)) {
        bestGrouping = {
          declarations,
          end,
          parent: candidateParent,
          retainedEntries,
          savings
        };
      }
    }
    if (!bestGrouping) {
      if (allowTrailingCompound) {
        result.push(factorCommonTrailingCompound(rule, ALL_TRAILING_SPLITTERS));
      } else {
        result.push(rule);
      }
      index++;
      continue;
    }
    result.push({
      type: 'rule',
      selectors: [bestGrouping.parent],
      declarations: bestGrouping.declarations
    });
    result.push(...bestGrouping.retainedEntries);
    index = bestGrouping.end;
  }
  return result;
}

/**
 * Reports whether a list of AST entries holds any style rule, which is the
 * only kind of entry factoring can rewrite.
 *
 * @param  {Array}   entries  The AST entries to search.
 * @return {boolean}          True when an entry is a style rule.
 */
function containsStyleRule (entries) {
  return entries.some((entry) => {
    return entry.type === 'rule';
  });
}

/**
 * Factors shared selector parents throughout a rule list and its nested rules,
 * repeating productive passes until the selector text stops shrinking.
 *
 * @param  {Array}                 rules                  The AST entries to factor.
 * @param  {boolean}               allowTrailingCompound  Whether nested trailing compounds may also be factored.
 * @param  {function(object): Set} getWrittenProperties   Returns the properties a rule writes, shared by every pass over the same rules.
 * @return {Array}                                        The rules with shared parents factored.
 */
function factorCommonParentsAsWritten (rules, allowTrailingCompound, getWrittenProperties) {
  const rulesWithFactoredBodies = rules.map((rule) => {
    if (rule.type !== 'rule' || !rule.declarations) {
      return rule;
    }
    const factoredDeclarations = factorRuleBody(rule.declarations);
    // A body left as it was keeps its rule, so everything memoized for the rule stays valid
    if (factoredDeclarations === rule.declarations) {
      return rule;
    }
    return {
      ...rule,
      declarations: factoredDeclarations
    };
  });
  let currentRules = rulesWithFactoredBodies;
  let factorizedRules = factorCommonParentsPass(currentRules, allowTrailingCompound, getWrittenProperties);
  let previousLength = measureRuleCharacters(currentRules);
  let currentLength = measureRuleCharacters(factorizedRules);

  while (currentLength < previousLength) {
    currentRules = factorizedRules;
    previousLength = currentLength;
    factorizedRules = factorCommonParentsPass(currentRules, allowTrailingCompound, getWrittenProperties);
    currentLength = measureRuleCharacters(factorizedRules);
  }

  return factorizedRules;
}

/**
 * Rewrites each style rule of a list so every standalone `:is()` compound of
 * its selectors is distributed across the compound's arguments, leaving any
 * rule without one as it is.
 *
 * @param  {Array}      rules  The AST entries whose selectors are distributed.
 * @return {Array|null}        The entries with distributed selectors, or null when no selector holds a decomposable `:is()` compound.
 */
function distributeDecomposableIsRules (rules) {
  let distributesAnySelector = false;
  const distributedRules = rules.map((rule) => {
    const hasIsSelector = rule.type === 'rule' && rule.selectors?.some((selector) => {
      return selector.toLowerCase().includes(':is(');
    });
    if (!hasIsSelector) {
      return rule;
    }
    const selectors = rule.selectors.flatMap(expandDecomposableIsCompounds);
    if (selectors.length === rule.selectors.length) {
      return rule;
    }
    distributesAnySelector = true;
    return { ...rule, selectors };
  });
  return distributesAnySelector ? distributedRules : null;
}

/**
 * Factors shared selector parents throughout a rule list and its nested rules.
 * A standalone `:is()` compound, as in `nav>:is(ol,ul)`, hides the parent its
 * arguments share, so the list is also factored with those compounds
 * distributed, as `nav>ol,nav>ul`, which can nest as `nav{>ol,>ul{...}}`.
 * Whether that pays off depends on the length of the selectors and how many
 * arguments the `:is()` holds, so whichever factoring is shorter is kept.
 *
 * @param  {Array}   rules                  The AST entries to factor.
 * @param  {boolean} allowTrailingCompound  Whether nested trailing compounds may also be factored.
 * @return {Array}                          The rules with shared parents factored.
 */
function factorCommonParentsUncached (rules, allowTrailingCompound) {
  // Factoring never changes a rule it is handed, only builds new ones, so
  // what each rule writes is collected once for every pass over the list
  const getWrittenProperties = createWrittenPropertiesCache();
  const factoredRules = factorCommonParentsAsWritten(rules, allowTrailingCompound, getWrittenProperties);
  const distributedRules = distributeDecomposableIsRules(rules);
  if (!distributedRules) {
    return factoredRules;
  }
  const factoredDistributedRules = factorCommonParentsAsWritten(distributedRules, allowTrailingCompound, getWrittenProperties);
  if (measureRuleCharacters(factoredDistributedRules) < measureRuleCharacters(factoredRules)) {
    return factoredDistributedRules;
  }
  return factoredRules;
}

/**
 * Numbers the rule lists factoring is handed by their content, for the
 * current stylesheet.
 *
 * @type {object}
 */
const factoringContentIdentifier = createContentIdentifier();

/**
 * Discards every content identifier given out while factoring. The minifier
 * calls this around each stylesheet, so the identifiers do not outlive the
 * pass that filled them.
 */
function clearFactoringContentCache () {
  factoringContentIdentifier.clear();
}

/**
 * The memoized factorings of the top-level factoring call underway, or null
 * when none is. Every candidate parent of every rule is tried on every pass,
 * and each try factors the rules nested under it in turn, so the same rules
 * are otherwise factored many thousands of times over, each time from a fresh
 * copy. Factoring never changes the rules it is handed, and its result only
 * depends on their content, so each content is only factored once. The memo
 * only lives as long as the top-level call, since the passes between calls
 * may change rules in place.
 *
 * Rule bodies are memoized apart, by the identity of their list: the copies
 * factoring builds of a rule share its body, so a body is mostly handed to
 * factoring again as the same list, which is found without reading it.
 *
 * @type {{factoredBodiesByList: Map<Array, Array>, factoredRulesByContent: Map<string, Array>, reusedFactoring: boolean}|null}
 */
let factoringMemo = null;

/**
 * Factors shared selector parents throughout the body of a rule, reusing the
 * factoring of the same body list already factored during the current
 * top-level call. A body holding no style rule is handed back as it is.
 *
 * @param  {Array} declarations  The entries of the rule body.
 * @return {Array}               The entries with shared parents factored.
 */
function factorRuleBody (declarations) {
  if (!containsStyleRule(declarations)) {
    return declarations;
  }
  let factoredDeclarations = factoringMemo.factoredBodiesByList.get(declarations);
  if (factoredDeclarations) {
    factoringMemo.reusedFactoring = true;
    return factoredDeclarations;
  }
  factoredDeclarations = factorCommonParentsUncached(declarations, true);
  factoringMemo.factoredBodiesByList.set(declarations, factoredDeclarations);
  return factoredDeclarations;
}

/**
 * Factors shared selector parents throughout a rule list and its nested
 * rules, reusing the factoring of any list with the same content already
 * factored during the current top-level call.
 *
 * @param  {Array}   rules                  The AST entries to factor.
 * @param  {boolean} allowTrailingCompound  Whether nested trailing compounds may also be factored.
 * @return {Array}                          The rules with shared parents factored.
 */
function factorCommonParentsMemoized (rules, allowTrailingCompound) {
  const contentKey = allowTrailingCompound + ',' + factoringContentIdentifier.identifyContent(rules);
  const memoizedRules = factoringMemo.factoredRulesByContent.get(contentKey);
  if (memoizedRules) {
    factoringMemo.reusedFactoring = true;
    return memoizedRules;
  }
  const factoredRules = factorCommonParentsUncached(rules, allowTrailingCompound);
  factoringMemo.factoredRulesByContent.set(contentKey, factoredRules);
  return factoredRules;
}

/**
 * Copies every rule that factoring rebuilt, since a memoized factoring may
 * have been handed to more than one place among them. The rules factoring
 * left as they were are kept, so everything memoized for them stays valid.
 *
 * @param  {Array} rules          The AST entries factoring was handed.
 * @param  {Array} factoredRules  The rules with shared parents factored.
 * @return {Array}                The factored rules, sharing nothing with one another.
 */
function copyRebuiltRules (rules, factoredRules) {
  const originalRules = new Set(rules);
  return factoredRules.map((rule) => {
    return originalRules.has(rule) ? rule : cloneSyntaxTree(rule);
  });
}

/**
 * Factors shared selector parents throughout a rule list and its nested
 * rules. The outermost call sets up the memo that every nested call shares.
 * Its own list is never handed to factoring again, so it is factored without
 * being looked up. When a memoized factoring was reused, the rules factoring
 * rebuilt are copied, leaving later passes free to change any rule in place.
 *
 * @param  {Array}   rules                    The AST entries to factor.
 * @param  {boolean} [allowTrailingCompound]  Whether nested trailing compounds may also be factored.
 * @return {Array}                            The rules with shared parents factored.
 */
function factorCommonParents (rules, allowTrailingCompound = false) {
  // Most rule bodies only hold declarations, which leaves nothing to factor
  if (!containsStyleRule(rules)) {
    return rules;
  }
  if (factoringMemo) {
    return factorCommonParentsMemoized(rules, allowTrailingCompound);
  }
  factoringMemo = {
    factoredBodiesByList: new Map(),
    factoredRulesByContent: new Map(),
    reusedFactoring: false
  };
  try {
    const factoredRules = factorCommonParentsUncached(rules, allowTrailingCompound);
    return factoringMemo.reusedFactoring ? copyRebuiltRules(rules, factoredRules) : factoredRules;
  } finally {
    factoringMemo = null;
    // The passes between top-level calls may change any rule in place
    factoringContentIdentifier.forgetChangeableValues();
  }
}

/**
 * Counts, for every part of a selector in front of a space, how many selectors
 * of a list continue past that part with the space. A selector only branches
 * off a parent when it starts with the parent followed by a space, so the
 * count is how many branches the parent has.
 *
 * @param  {Array}               selectors  The selectors of the list.
 * @return {Map<string, number>}            Map of each prefix to the number of selectors that branch off it.
 */
function countDescendantBranches (selectors) {
  const branchCounts = new Map();
  for (const selector of selectors) {
    let spaceIndex = selector.indexOf(' ');
    while (spaceIndex !== -1) {
      const prefix = selector.slice(0, spaceIndex);
      branchCounts.set(prefix, (branchCounts.get(prefix) || 0) + 1);
      spaceIndex = selector.indexOf(' ', spaceIndex + 1);
    }
  }
  return branchCounts;
}

/**
 * Shares a descendant prefix through `:is()` when a nesting wrapper did not
 * save enough space to factor the parent out of the selector list. The
 * branches of every parent are counted up front, so a long selector list is
 * not searched again for each of its selectors only to find fewer than two.
 *
 * @param {object} rule  The style rule whose selector list may be shortened.
 */
function factorSelectorBranches (rule) {
  if (rule.type !== 'rule' || !rule.selectors?.length) {
    return;
  }
  let branchCounts = countDescendantBranches(rule.selectors);
  for (const parent of [...rule.selectors]) {
    if ((branchCounts.get(parent) || 0) < 2) {
      continue;
    }
    const prefix = parent + ' ';
    const branches = rule.selectors.filter((selector) => {
      return selector.startsWith(prefix);
    });
    const children = branches.map((selector) => {
      return selector.slice(prefix.length);
    });
    if (children.length < 2 || !children.every(isUniversallyRecognizableSelector) || !selectorsShareSpecificity(children)) {
      continue;
    }
    const grouped = prefix + ':is(' + children.sort().join(',') + ')';
    if (grouped.length >= branches.join(',').length) {
      continue;
    }
    const branchSet = new Set(branches);
    const firstIndex = rule.selectors.indexOf(branches[0]);
    rule.selectors = rule.selectors.flatMap((selector, index) => {
      if (index === firstIndex) {
        return [grouped];
      }
      return branchSet.has(selector) ? [] : [selector];
    });
    branchCounts = countDescendantBranches(rule.selectors);
  }
}

export {
  clearFactoringContentCache,
  clearViableParentCandidateCache,
  factorCommonParents,
  factorSelectorBranches
};
