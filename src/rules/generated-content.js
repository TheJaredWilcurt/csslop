/**
 * @file Resolves the `initial` keyword of the `content` property for the rules that style generated content, where its value depends on the pseudo-element the rule selects.
 */

import { splitImportantFlag } from '../utilities.js';

import { findSubjectPseudoElement } from './selectors.js';
import { forEachStyleRule } from './walk.js';

/**
 * The pseudo-elements on which the initial `normal` of `content` computes to
 * `none`, the shorter way of writing the same thing.
 *
 * @type {Set<string>}
 */
const NONE_CONTENT_PSEUDO_ELEMENTS = new Set([
  'after',
  'before'
]);

/**
 * Reports whether every selector of a rule selects a pseudo-element on which
 * `content: normal` computes to `none`.
 *
 * @param  {Array<string>} selectors  The rule's selectors.
 * @return {boolean}                  Whether the rule only styles `::before` and `::after` boxes.
 */
function selectsOnlyNoneContentPseudoElements (selectors) {
  return selectors.length > 0 && selectors.every((selector) => {
    return NONE_CONTENT_PSEUDO_ELEMENTS.has(findSubjectPseudoElement(selector));
  });
}

/**
 * Rewrites a `content` value of `initial` into `none`, keeping its
 * `!important` flag.
 *
 * @param  {string} value  The declaration's value, possibly flagged important.
 * @return {string}        The value with `initial` written as `none`, or the value unchanged.
 */
function resolveInitialContentToNone (value) {
  const { statedValue, importantFlag } = splitImportantFlag(value);
  if (statedValue.trim().toLowerCase() !== 'initial') {
    return value;
  }
  return 'none' + importantFlag;
}

/**
 * Rewrites `content: initial` into `content: none` in every style rule whose
 * selectors all select `::before` or `::after`. Elsewhere the initial `normal`
 * is kept, which the value minifier writes in place of `initial`. This runs
 * before rules are compared, so a rule rewritten here only merges with others
 * that state the same value.
 *
 * @param {Array} rules  The top-level AST entries.
 */
function resolveGeneratedContentInitialKeywords (rules) {
  forEachStyleRule(rules, (rule) => {
    if (!rule.declarations || !selectsOnlyNoneContentPseudoElements(rule.selectors || [])) {
      return;
    }
    for (const declaration of rule.declarations) {
      if (declaration.type === 'declaration' && declaration.property?.toLowerCase() === 'content' && typeof declaration.value === 'string') {
        declaration.value = resolveInitialContentToNone(declaration.value);
      }
    }
  });
}

export { resolveGeneratedContentInitialKeywords };
