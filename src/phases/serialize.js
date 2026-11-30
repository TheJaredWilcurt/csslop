/**
 * @file The last phase of minification: joins the minified CSS string of each optimized rule into the output, merging the neighboring rules whose bodies only turned out identical once they were minified.
 */

import { splitTopLevelCommaList } from '../parser/source-search.js';
import { combineLanguageSelectors } from '../rules/lang.js';
import { combineLegacyAnySelectors } from '../rules/selectors.js';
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
    if (lastResult) {
      const lastBody = extractRuleBody(lastResult);
      const currentBody = extractRuleBody(ruleString);
      const bodiesAreEquivalent = (
        lastBody &&
        currentBody &&
        normalizeBodyForComparison(lastBody) === normalizeBodyForComparison(currentBody)
      );
      if (bodiesAreEquivalent) {
        const lastSelector = lastResult.slice(0, lastResult.length - lastBody.length);
        const currentSelector = ruleString.slice(0, ruleString.length - currentBody.length);
        const combinedSelector = deduplicateSelectorList(lastSelector + ',' + currentSelector);
        result[result.length - 1] = combinedSelector + lastBody;
        continue;
      }
    }
    result.push(ruleString);
  }
  return result;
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
