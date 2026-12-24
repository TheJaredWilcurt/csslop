/**
 * @file The fourth phase of minification: writes every selector and value that later phases compare the one canonical way, so two spellings of the same thing are recognized as the same.
 */

import { resolveContentInitialKeywords } from '../rules/content-initial.js';
import { resolveCustomPropertyValues } from '../rules/custom-properties.js';
import { normalizeRuleSelectors } from '../rules/normalize.js';
import { resolvePositionTryReferences } from '../rules/position-try.js';
import { rewriteStyleDeclarationLists } from '../rules/walk.js';

/**
 * Normalizes a stylesheet: every selector is written the canonical way, every
 * `@position-try` reference a built-in keyword can stand in for is replaced
 * by it, every `content:initial` is written as the value it computes to for
 * the elements its rule styles, and every custom property holds the token
 * stream it resolves to.
 *
 * @param  {Array}  rules    The top-level AST entries, already cleaned.
 * @param  {object} context  The minification context of the stylesheet.
 * @return {Array}           The normalized top-level entries.
 */
function normalizeStylesheet (rules, context) {
  normalizeRuleSelectors(rules);
  const resolvedRules = resolveContentInitialKeywords(resolvePositionTryReferences(rules));
  return rewriteStyleDeclarationLists(resolvedRules, (entries) => {
    return resolveCustomPropertyValues(entries, context);
  });
}

export { normalizeStylesheet };
