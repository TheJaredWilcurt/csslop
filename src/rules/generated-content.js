/**
 * @file Resolves the `initial` keyword of the `content` property for the rules that style generated content, where its value depends on the pseudo-element the rule selects.
 */

import { splitImportantFlag } from '../utilities.js';

import { findSubjectPseudoElement } from './selectors.js';
import {
  isStyleRule,
  rewriteRuleLists
} from './walk.js';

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
 * The `content` keywords that stand for the same thing on `::before` and
 * `::after`, since `initial` and `normal` both compute to `none` there.
 *
 * @type {Set<string>}
 */
const INTERCHANGEABLE_CONTENT_KEYWORDS = new Set([
  'initial',
  'none',
  'normal'
]);

/**
 * The `content` keywords that stand for the initial value of `content` on
 * every element, which is `normal`.
 *
 * @type {Set<string>}
 */
const INITIAL_CONTENT_KEYWORDS = new Set([
  'initial',
  'normal'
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
 * Reports whether a declaration sets the `content` property to a string value.
 *
 * @param  {object}  declaration  The AST entry, which may be a declaration or a nested rule.
 * @return {boolean}              Whether the entry is a `content` declaration.
 */
function isContentDeclaration (declaration) {
  return declaration.type === 'declaration' && declaration.property?.toLowerCase() === 'content' && typeof declaration.value === 'string';
}

/**
 * Reads the keyword a `content` value states, in lowercase, without its
 * `!important` flag.
 *
 * @param  {string} value  The declaration's value, possibly flagged important.
 * @return {string}        The lowercase keyword the value states.
 */
function readContentKeyword (value) {
  return splitImportantFlag(value).statedValue.trim().toLowerCase();
}

/**
 * Reports whether a list of sibling entries holds a style rule, which does not
 * only select `::before` or `::after`, whose `content` is `initial` or `normal`.
 * Such a rule can only merge with a `::before` or `::after` rule that states
 * `normal`, so the rules around it are written the same way.
 *
 * @param  {Array}   siblings  The sibling AST entries.
 * @return {boolean}           Whether a sibling sets `content` to `initial` or `normal` on an element.
 */
function listHasInitialContentRule (siblings) {
  return siblings.some((sibling) => {
    return isStyleRule(sibling) &&
      !selectsOnlyNoneContentPseudoElements(sibling.selectors || []) &&
      (sibling.declarations || []).some((declaration) => {
        return isContentDeclaration(declaration) && INITIAL_CONTENT_KEYWORDS.has(readContentKeyword(declaration.value));
      });
  });
}

/**
 * Rewrites the `content` of each style rule in a list of sibling entries that
 * only selects `::before` or `::after`. Its `initial`, `none`, and `normal`
 * values are written as `normal` when a sibling already states `normal` or
 * `initial`, so the rules can merge with it, and as the shorter `none`
 * otherwise. Any `!important` flag is kept as written.
 *
 * @param  {Array} siblings  The sibling AST entries.
 * @return {Array}           The same sibling entries.
 */
function resolveNoneContentRulesInList (siblings) {
  const keyword = listHasInitialContentRule(siblings) ? 'normal' : 'none';
  for (const sibling of siblings) {
    if (isStyleRule(sibling) && sibling.declarations && selectsOnlyNoneContentPseudoElements(sibling.selectors || [])) {
      for (const declaration of sibling.declarations) {
        if (isContentDeclaration(declaration) && INTERCHANGEABLE_CONTENT_KEYWORDS.has(readContentKeyword(declaration.value))) {
          declaration.value = keyword + splitImportantFlag(declaration.value).importantFlag;
        }
      }
    }
  }
  return siblings;
}

/**
 * Rewrites the `content` of every rule that only selects `::before` or
 * `::after` into the form its sibling rules allow it to merge with. Elsewhere
 * the initial `normal` is kept, which the value minifier writes in place of
 * `initial`. This runs before rules are compared, so a rule rewritten here
 * only merges with others that state the same value.
 *
 * @param {Array} rules  The top-level AST entries.
 */
function resolveGeneratedContentInitialKeywords (rules) {
  rewriteRuleLists(rules, resolveNoneContentRulesInList);
}

export { resolveGeneratedContentInitialKeywords };
