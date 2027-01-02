/**
 * @file The fourth phase of minification: writes every selector and value that later phases compare the one canonical way, so two spellings of the same thing are recognized as the same.
 */

import { resolveCustomPropertyValues } from '../rules/custom-properties.js';
import { resolveGeneratedContentInitialKeywords } from '../rules/generated-content.js';
import {
  normalizeRuleSelectors,
  unwrapUniversallySupportedSupports
} from '../rules/normalize.js';
import { resolvePositionTryReferences } from '../rules/position-try.js';
import { resolveRootRelativeMathUnits } from '../rules/root-relative-math.js';
import { rewriteStyleDeclarationLists } from '../rules/walk.js';

/**
 * Normalizes a stylesheet: every nested style rule that has an exact flat form
 * is written flat, so the optimization passes only nest what pays off, every
 * selector is written the canonical way, every `rem` length inside a math
 * function of a `:root` declaration is written as `em`, every `content: initial` of a
 * `::before` or `::after` rule is written as the `none` it computes to, every
 * `@position-try` reference a built-in keyword can stand in for is replaced by
 * it, every `@supports` block whose condition is universally supported is
 * unwrapped, and every custom property holds the token stream it resolves to.
 *
 * @param  {Array}  rules    The top-level AST entries, already cleaned.
 * @param  {object} context  The minification context of the stylesheet.
 * @return {Array}           The normalized top-level entries.
 */
function normalizeStylesheet (rules, context) {
  let flatRules = rules;
  normalizeRuleSelectors(flatRules);
  resolveRootRelativeMathUnits(flatRules);
  resolveGeneratedContentInitialKeywords(flatRules);
  const resolvedRules = unwrapUniversallySupportedSupports(resolvePositionTryReferences(flatRules));
  return rewriteStyleDeclarationLists(resolvedRules, (entries) => {
    return resolveCustomPropertyValues(entries, context);
  });
}

export { normalizeStylesheet };
