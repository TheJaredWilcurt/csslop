/**
 * @file The fifth phase of minification: removes the declarations and rules that a later one makes redundant, so the optimization passes start from the smallest stylesheet that still styles every element the same way.
 */

import { deduplicateDeclarations } from '../declarations/process.js';
import { removeEarlierIdenticalRules } from '../rules/duplicate-rules.js';
import {
  forEachStyleRule,
  rewriteRuleLists
} from '../rules/walk.js';

/**
 * Deduplicates a stylesheet: within every style rule, a declaration that a
 * later declaration of the same property overrides is removed, and within
 * every list of sibling rules, a style rule that a later identical rule
 * repeats is removed.
 *
 * @param  {Array} rules  The top-level AST entries, already normalized.
 * @return {Array}        The deduplicated top-level entries.
 */
function deduplicateStylesheet (rules) {
  forEachStyleRule(rules, (rule) => {
    rule.declarations = deduplicateDeclarations(rule.declarations || []);
  });
  return rewriteRuleLists(rules, removeEarlierIdenticalRules);
}

export { deduplicateStylesheet };
