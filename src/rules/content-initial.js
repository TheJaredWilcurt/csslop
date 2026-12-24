/**
 * @file Resolves the `initial` keyword of the `content` property into the shorter value it computes to for the elements a rule styles.
 */

import {
  readSubjectPseudoElement,
  selectsNestingParentItself
} from './selectors.js';
import { isStyleRule } from './walk.js';

/**
 * The pseudo-elements whose `normal` content computes to `none`, since they
 * only generate a box when given content of their own.
 *
 * @type {Set<string>}
 */
const NO_CONTENT_PSEUDO_ELEMENTS = new Set(['before', 'after']);

/**
 * Matches a `content` value that is only the `initial` keyword, in any letter
 * case, optionally followed by an `!important` flag (capturing the flag).
 *
 * @type {RegExp}
 */
const INITIAL_CONTENT_PATTERN = /^initial\s*(!\s*important)?$/i;

/**
 * Reports whether a selector styles a `::before` or `::after` pseudo-element,
 * either by naming one in its subject compound, or, when nested, by selecting
 * its parent rule's element itself (as `&:hover` does) while that parent
 * styles one.
 *
 * @param  {string}  selector                  The selector to inspect.
 * @param  {boolean} parentStylesNoContentBox  Whether the parent rule styles only `::before` or `::after` pseudo-elements.
 * @return {boolean}                           True when the selector styles only a `::before` or `::after` pseudo-element.
 */
function selectsNoContentPseudoElement (selector, parentStylesNoContentBox) {
  const pseudoElement = readSubjectPseudoElement(selector);
  if (pseudoElement) {
    return NO_CONTENT_PSEUDO_ELEMENTS.has(pseudoElement);
  }
  return parentStylesNoContentBox && selectsNestingParentItself(selector);
}

/**
 * Rewrites a `content:initial` declaration into the value it computes to. The
 * initial value of `content` is `normal`, which on a `::before` or `::after`
 * pseudo-element computes to the even shorter `none`.
 *
 * @param {object}  declaration           The declaration AST entry.
 * @param {boolean} stylesNoContentBoxes  Whether the declaration only styles `::before` or `::after` pseudo-elements.
 */
function resolveContentInitialDeclaration (declaration, stylesNoContentBoxes) {
  if (declaration.property?.toLowerCase() !== 'content') {
    return;
  }
  const match = INITIAL_CONTENT_PATTERN.exec(declaration.value || '');
  if (!match) {
    return;
  }
  const resolvedValue = stylesNoContentBoxes ? 'none' : 'normal';
  const importantFlag = match[1] ? ' !important' : '';
  declaration.value = resolvedValue + importantFlag;
}

/**
 * Resolves the `content:initial` declarations within a list of sibling
 * entries, and the entries nested inside them.
 *
 * @param {Array}        entries               The sibling AST entries.
 * @param {boolean|null} stylesNoContentBoxes  Whether the enclosing style rule styles only `::before` or `::after` pseudo-elements, or null outside any style rule.
 */
function resolveContentInitialEntries (entries, stylesNoContentBoxes) {
  for (const entry of entries) {
    if (isStyleRule(entry)) {
      const ruleStylesNoContentBoxes = (entry.selectors || []).every((selector) => {
        return selectsNoContentPseudoElement(selector, Boolean(stylesNoContentBoxes));
      });
      resolveContentInitialEntries(entry.declarations || [], ruleStylesNoContentBoxes);
    } else if (entry.type === 'declaration' && stylesNoContentBoxes !== null) {
      resolveContentInitialDeclaration(entry, stylesNoContentBoxes);
    } else if (entry.rules) {
      resolveContentInitialEntries(entry.rules, stylesNoContentBoxes);
    }
  }
}

/**
 * Resolves every `content:initial` declaration of a stylesheet into the value
 * it computes to for the elements its rule styles: `none` on `::before` and
 * `::after` pseudo-elements, and `normal` everywhere else.
 *
 * @param  {Array} rules  The top-level AST entries, with normalized selectors.
 * @return {Array}        The same top-level entries.
 */
function resolveContentInitialKeywords (rules) {
  resolveContentInitialEntries(rules, null);
  return rules;
}

export { resolveContentInitialKeywords };
