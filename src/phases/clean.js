/**
 * @file The second phase of minification: removes everything a browser throws away while reading the stylesheet, so no later phase spends any work on it, or lets it get in the way of an optimization.
 */

import { filterRedundantCharsets } from '../charset.js';
import {
  removeDiscardedDeclarations,
  removeStarHackDeclarations
} from '../declarations/invalid-values.js';
import { removeEmptyRules } from '../rules/optimize/empty-rules.js';
import { removeInvalidSelectorRules } from '../rules/validate.js';
import {
  rewriteRuleLists,
  rewriteStyleDeclarationLists
} from '../rules/walk.js';

/**
 * Removes what a browser discards while reading a stylesheet: rules whose
 * selector list holds an invalid selector, IE star-hack declarations, style
 * declarations whose value a browser cannot read, and every `@charset` beyond
 * the one a browser reads. A rule left with nothing to apply is removed last,
 * at every depth.
 *
 * @param  {Array} rules  The top-level AST entries, as read.
 * @return {Array}        The top-level entries a browser actually applies.
 */
function cleanStylesheet (rules) {
  let cleanedRules = removeInvalidSelectorRules(rules);
  cleanedRules = removeStarHackDeclarations(cleanedRules);
  cleanedRules = rewriteStyleDeclarationLists(cleanedRules, removeDiscardedDeclarations);
  cleanedRules = filterRedundantCharsets(cleanedRules);
  return rewriteRuleLists(cleanedRules, removeEmptyRules);
}

export { cleanStylesheet };
