/**
 * @file The last phase of minification: joins the minified CSS string of each optimized rule into the output, merging the neighboring rules whose bodies only turned out identical once they were minified.
 */

import { mergeAdjacentRulesWithIdenticalBodies } from '../rules/merge-rule-strings.js';
import { removeRedundantLayerStatementSemicolon } from '../rules/stringify.js';

/**
 * Joins the minified CSS string of each optimized top-level rule into the
 * minified stylesheet.
 *
 * @param  {Array}  ruleStrings  The minified CSS string of each top-level rule, in output order.
 * @return {string}              The minified stylesheet.
 */
function serializeStylesheet (ruleStrings) {
  const mergedRuleStrings = mergeAdjacentRulesWithIdenticalBodies(ruleStrings);
  return removeRedundantLayerStatementSemicolon(mergedRuleStrings).join('');
}

export { serializeStylesheet };
