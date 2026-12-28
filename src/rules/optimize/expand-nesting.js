/**
 * @file Expands nested rules into flat rules with combined selectors whenever that lets them merge with rules that already exist, and flattens `&` rules into their parent.
 */

import { tokenizeCssValue } from '../../parser/tokenizer.js';
import {
  containsNestingSelector,
  containsPseudoElement,
  hasTopLevelCombinator,
  replaceNestingSelectors,
  unwrapSingleArgumentIsFunctions
} from '../selectors.js';

import { selectorsShareSpecificity } from './specificity.js';

/**
 * Reports whether an entry of a rule's body is itself a nested rule rather
 * than a plain declaration.
 *
 * @param  {object}  entry  An entry of a rule's declaration list.
 * @return {boolean}        True when the entry is a nested rule.
 */
function isNestedRule (entry) {
  return entry.type === 'rule';
}

/**
 * Expands the rules nested inside each rule's body, so a chain of wrappers
 * collapses from the inside out and the outermost wrapper is then judged
 * against an already flattened child. A rule's body holds the same kinds of
 * entries a stylesheet does, so the body is expanded by the same rules, and
 * the plain declarations it also holds pass through untouched.
 *
 * @param  {Array} rules  The AST rule nodes whose bodies may hold nested rules.
 * @return {Array}        The rules, each with its body expanded.
 */
function expandNestedRuleBodies (rules) {
  return rules.map((rule) => {
    if (rule.type !== 'rule' || !(rule.declarations || []).some(isNestedRule)) {
      return rule;
    }
    const declarations = expandPureNestedRules(rule.declarations, true);
    const canFlattenSelf = selectorsShareSpecificity(rule.selectors) && !rule.selectors.some(containsPseudoElement);
    let encounteredNestedContent = false;
    const flattened = declarations.flatMap((entry) => {
      const isSelfRule = entry.type === 'rule' && entry.selectors?.length === 1 && entry.selectors[0].trim() === '&';
      if (canFlattenSelf && isSelfRule && !encounteredNestedContent) {
        return entry.declarations || [];
      }
      if (entry.type !== 'declaration') {
        encounteredNestedContent = true;
      }
      if (entry.type === 'rule' && rule.selectors.length === 1) {
        entry.selectors = entry.selectors.map((selector) => {
          return shortenRepeatedNestingSelector(rule.selectors[0], selector);
        });
      }
      return [entry];
    });
    return {
      ...rule,
      declarations: flattened
    };
  });
}

/**
 * Replaces repetitions of a simple class or ID beside a leading nesting
 * selector. Token comparisons keep longer names and escaped text intact.
 *
 * @param  {string} parentSelector  The sole parent selector.
 * @param  {string} childSelector   The nested selector.
 * @return {string}                 The shorter equivalent selector.
 */
function shortenRepeatedNestingSelector (parentSelector, childSelector) {
  if (!childSelector.startsWith('&' + parentSelector)) {
    return childSelector;
  }
  const parentTokens = tokenizeCssValue(parentSelector);
  const isClass = parentTokens.length === 2 && parentTokens[0].text === '.' && parentTokens[1].type === 'ident';
  const isIdentifier = parentTokens.length === 1 && parentTokens[0].type === 'hash';
  if (!isClass && !isIdentifier) {
    return childSelector;
  }
  const childTokens = tokenizeCssValue(childSelector);
  if (childTokens[0]?.text !== '&') {
    return childSelector;
  }
  let index = 1;
  let result = '&';
  while (index < childTokens.length) {
    const matchesParent = parentTokens.every((token, position) => {
      return childTokens[index + position]?.text === token.text;
    });
    if (!matchesParent) {
      break;
    }
    result += '&';
    index += parentTokens.length;
  }
  return result + childTokens.slice(index).map((token) => {
    return token.text;
  }).join('');
}

/**
 * Writes every nesting selector of a child selector out as its parent, such
 * as `.t &` under `.a` becoming `.t .a`. A `&` matches what its parent
 * matches, like `:is()` of the parent, so only a parent that is a single
 * compound selector can be written in its place: `.t &` under `.a .b` can
 * match a `.b` whose `.t` ancestor sits inside the `.a`, which `.t .a .b`
 * cannot. The parent is substituted as `:is()` of itself and then unwrapped,
 * so a parent that would fuse into its neighbors, such as the `ul` of `.x&`,
 * refuses to flatten instead of becoming `.xul`.
 *
 * @param  {string}      parent  The trimmed selector of the rule the child is nested in.
 * @param  {string}      child   The trimmed selector of the nested child rule.
 * @return {string|null}         The flat selector, or null when it cannot be written without `:is()`.
 */
function substituteNestingSelectors (parent, child) {
  if (hasTopLevelCombinator(parent) || containsPseudoElement(parent)) {
    return null;
  }
  const wrappedParent = ':is(' + parent + ')';
  const flattened = unwrapSingleArgumentIsFunctions(replaceNestingSelectors(child, wrappedParent), true);
  return flattened.includes(wrappedParent) ? null : flattened;
}

/**
 * Writes out the nesting selector a parent selector implies. A selector
 * written inside another rule's body without a `&` of its own is relative to
 * that rule, as if it started with `& `, so `.a` nested inside `.p` stands
 * for `& .a`, which holds a descendant combinator.
 *
 * @param  {string}  parent    The trimmed selector of the rule the child is nested in.
 * @param  {boolean} isNested  Whether that rule is itself nested inside another rule's body.
 * @return {string}            The parent selector with its implied nesting selector written out.
 */
function writeImpliedNestingSelector (parent, isNested) {
  if (!isNested || containsNestingSelector(parent)) {
    return parent;
  }
  return '& ' + parent;
}

/**
 * Writes a nested child selector out in full, as the selector it stands for
 * when read through its parent.
 *
 * @param  {string}      parentSelector  The selector of the rule the child is nested in.
 * @param  {string}      childSelector   The selector of the nested child rule.
 * @param  {boolean}     isNested        Whether the parent rule is itself nested inside another rule's body.
 * @return {string|null}                 The flat selector the nested pair stands for, or null when the child cannot be written as a flat selector.
 */
function combineNestedSelector (parentSelector, childSelector, isNested) {
  const parent = parentSelector.trim();
  const child = childSelector.trim();
  if (!child) {
    return null;
  }
  const leadingNestingSelector = child.startsWith('&') ? '&' : '';
  if (containsNestingSelector(child.slice(leadingNestingSelector.length))) {
    return substituteNestingSelectors(writeImpliedNestingSelector(parent, isNested), child);
  }
  // A leading `&` names the parent itself, so it is what the parent replaces
  if (leadingNestingSelector) {
    return parent + child.slice(1);
  }
  return parent + ' ' + child;
}

/**
 * Counts the characters the selector lists of a list of rules take up,
 * including the two braces of each rule.
 *
 * @param  {Array}  rules  The rules to measure.
 * @return {number}        The number of characters of selector text and braces.
 */
function measureSelectorListCharacters (rules) {
  return rules.reduce((total, rule) => {
    return total + rule.selectors.join(',').length + 2;
  }, 0);
}

/**
 * Reports whether writing a rule's nested children out as flat rules takes
 * fewer characters than keeping them nested under the rule. A nested child
 * written as a selector list repeats the parent in front of each of its
 * selectors once expanded, so it is only shorter when the parent it replaces
 * is short.
 *
 * @param  {object}  rule           The rule whose body only holds nested rules.
 * @param  {Array}   expandedRules  The flat rules the nested children expand into.
 * @return {boolean}                True when the expanded rules are shorter.
 */
function isExpansionShorter (rule, expandedRules) {
  const nestedLength = measureSelectorListCharacters([rule]) + measureSelectorListCharacters(rule.declarations);
  return measureSelectorListCharacters(expandedRules) < nestedLength;
}

/**
 * Expands rules that contain only nested sub-rules into flat rules with combined selectors, enabling further merging when the combined selectors already exist elsewhere.
 *
 * @param  {Array}   inputRules  The AST rule nodes to process.
 * @param  {boolean} [isNested]  Whether the rules are nested inside another rule's body, where their selectors are relative to it.
 * @return {Array}               A new array of rules with pure-nested rules expanded.
 */
function expandPureNestedRules (inputRules, isNested = false) {
  if (!inputRules.some((entry) => entry.type === 'rule' && entry.declarations?.some(isNestedRule))) {
    return inputRules;
  }
  const rules = expandNestedRuleBodies(inputRules);
  const flatSelectors = new Set();
  for (const rule of rules) {
    if (rule.type !== 'rule' || !rule.selectors?.length) {
      continue;
    }
    const hasNonRuleDeclarations = (rule.declarations || []).some((declaration) => {
      return declaration.type !== 'rule';
    });
    if (hasNonRuleDeclarations) {
      rule.selectors.forEach((selector) => {
        // Normalize selector whitespace to single space for deduplication
        flatSelectors.add(selector.trim().replace(/\s+/g, ' '));
      });
    }
  }

  const result = [];
  for (const rule of rules) {
    if (rule.type !== 'rule' || !rule.selectors?.length) {
      result.push(rule);
      continue;
    }
    const entries = rule.declarations || [];
    const isPureNested = entries.length > 0 && entries.every((declaration) => {
      return declaration.type === 'rule';
    });
    // A comma-separated parent selector list behaves like :is() for specificity,
    // so expanding it into descendant combinations (e.g. #a,.b → #a .c,.b .c)
    // would change specificity. Only single-selector parents can expand safely.
    if (!isPureNested || rule.selectors.length !== 1) {
      result.push(rule);
      continue;
    }

    let anyMatch = false;
    let expandedRules = [];
    let canExpand = true;

    for (const nestedRule of entries) {
      if (!nestedRule.selectors?.length) {
        canExpand = false;
        break;
      }
      const combinedSelectors = [];
      for (const parentSelector of rule.selectors) {
        for (const childSelector of nestedRule.selectors) {
          const combinedSelector = combineNestedSelector(parentSelector, childSelector, isNested);
          if (combinedSelector === null) {
            canExpand = false;
            break;
          }
          combinedSelectors.push(combinedSelector);
          if (flatSelectors.has(combinedSelector)) {
            anyMatch = true;
          }
        }
      }
      if (!canExpand) {
        break;
      }
      expandedRules.push({ ...nestedRule, selectors: combinedSelectors });
    }

    // A child written as a comma-separated selector list, such as `.b,.c`,
    // repeats the parent in front of every item when expanded (`.a .b,.a .c`),
    // while the nested form states the parent once. Expanding it is only kept
    // when it is shorter, so one pass never expands what the next pass would
    // then keep, and the output stays idempotent.
    const holdsSelectorLists = entries.some((nestedRule) => {
      return nestedRule.selectors.length > 1;
    });
    if (canExpand && holdsSelectorLists && !isExpansionShorter(rule, expandedRules)) {
      canExpand = false;
    }

    const allChildSelectorStrings = expandedRules.map((expandedRule) => {
      return expandedRule.selectors.join(',');
    });
    const allSame = (
      allChildSelectorStrings.length > 0 &&
      allChildSelectorStrings.every((selectorString) => {
        return selectorString === allChildSelectorStrings[0];
      })
    );
    if (canExpand && (allSame || anyMatch)) {
      for (const expandedRule of expandedRules) {
        result.push(expandedRule);
      }
    } else {
      result.push(rule);
    }
  }
  return result;
}

export {
  expandPureNestedRules
};
