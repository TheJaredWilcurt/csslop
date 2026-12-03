/**
 * @file The last phase of minification: joins the minified CSS string of each optimized rule into the output, merging the neighboring rules whose bodies only turned out identical once they were minified.
 */

import { splitTopLevelCommaList } from '../parser/source-search.js';
import { combineLanguageSelectors } from '../rules/lang.js';
import {
  canShareSelectorList,
  combineLegacyAnySelectors
} from '../rules/selectors.js';
import { removeRedundantLayerStatementSemicolon } from '../rules/stringify.js';

/**
 * Deduplicates a minified CSS selector list string by splitting at top-level
 * commas, removing duplicate selectors, combining the selectors that differ
 * only in language-code, and rejoining with commas.
 *
 * @param  {string} selectorList  The comma-separated selector list string.
 * @return {string}               The deduplicated selector list string.
 */
function deduplicateSelectorList (selectorList) {
  const selectors = splitTopLevelCommaList(selectorList);
  const seen = new Set();
  const unique = selectors.filter((selector) => {
    if (seen.has(selector)) {
      return false;
    }
    seen.add(selector);
    return true;
  });
  return combineLanguageSelectors(combineLegacyAnySelectors(unique)).join(',');
}

/**
 * Extracts the declaration body (from the opening brace to the end) of a
 * stringified CSS rule. Returns null for at-rules or strings without braces,
 * since those should not participate in selector merging.
 *
 * @param  {string}      ruleString  A stringified CSS rule.
 * @return {string|null}             The body substring starting at `{`, or null if not a simple rule.
 */
function extractRuleBody (ruleString) {
  // At-rules start with @ and should not be merged by selector
  if (ruleString.startsWith('@')) {
    return null;
  }
  const braceIndex = ruleString.indexOf('{');
  if (braceIndex === -1) {
    return null;
  }
  return ruleString.slice(braceIndex);
}

/**
 * Normalizes a stringified CSS rule body for order-independent comparison
 * by sorting top-level declarations alphabetically. Bodies that contain
 * nested rules (additional `{` characters beyond the opening brace) are
 * returned as-is since their internal structure makes simple sorting unsafe.
 *
 * @param  {string} body  The rule body string starting with `{`.
 * @return {string}       The body with declarations sorted, or the original body if it contains nested rules.
 */
function normalizeBodyForComparison (body) {
  // Nested rules contain additional opening braces; skip normalization
  if (body.indexOf('{', 1) !== -1) {
    return body;
  }
  const inner = body.slice(1, -1);
  if (!inner) {
    return body;
  }
  const declarations = inner.split(';').filter(Boolean).sort();
  return '{' + declarations.join(';') + '}';
}

/**
 * Merges consecutive stringified rules that share an identical declaration
 * body into a single rule with comma-separated selectors. This catches
 * rules whose values only become identical after minification (e.g.
 * `#F00` and `rgb(255,0,0)` both minify to `red`).
 *
 * @param  {Array} ruleStrings  The array of stringified CSS rule strings.
 * @return {Array}              A new array with adjacent identical-body rules merged.
 */
function mergeAdjacentRulesWithIdenticalBodies (ruleStrings) {
  const result = [];
  for (const ruleString of ruleStrings) {
    if (!ruleString) {
      continue;
    }
    const lastResult = result[result.length - 1];
    const combinedRule = lastResult && combineRuleStrings(lastResult, ruleString);
    if (combinedRule) {
      result[result.length - 1] = combinedRule;
    } else {
      result.push(ruleString);
    }
  }
  return result;
}

/**
 * Combines two stringified rules into one rule with a comma-separated selector
 * list, when their declaration bodies are equivalent and their selectors can
 * share a list.
 *
 * @param  {string}      firstRule   The earlier stringified CSS rule.
 * @param  {string}      secondRule  The later stringified CSS rule.
 * @return {string|null}             The combined rule, or null when the two rules cannot be combined.
 */
function combineRuleStrings (firstRule, secondRule) {
  const firstBody = extractRuleBody(firstRule);
  const secondBody = extractRuleBody(secondRule);
  const bodiesAreEquivalent = (
    firstBody &&
    secondBody &&
    normalizeBodyForComparison(firstBody) === normalizeBodyForComparison(secondBody)
  );
  if (!bodiesAreEquivalent) {
    return null;
  }
  const firstSelector = firstRule.slice(0, firstRule.length - firstBody.length);
  const secondSelector = secondRule.slice(0, secondRule.length - secondBody.length);
  if (!canShareSelectorList(splitTopLevelCommaList(firstSelector), splitTopLevelCommaList(secondSelector))) {
    return null;
  }
  return deduplicateSelectorList(firstSelector + ',' + secondSelector) + firstBody;
}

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
