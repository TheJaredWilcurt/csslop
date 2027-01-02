/**
 * @file CSS minification entry point, which runs the phases of minification in order.
 */

import { detectCharset } from './charset.js';
import {
  clearActiveCharset,
  setActiveCharset
} from './context.js';
import { clearIgnoredValueCache } from './declarations/invalid-values.js';
import { analyzeStylesheet } from './phases/analyze.js';
import { cleanStylesheet } from './phases/clean.js';
import { deduplicateStylesheet } from './phases/deduplicate.js';
import { normalizeStylesheet } from './phases/normalize.js';
import { readStylesheet } from './phases/read.js';
import { serializeStylesheet } from './phases/serialize.js';
import { clearNormalizedMediaCache } from './rules/normalize.js';
import {
  clearOptimizationCaches,
  optimizeAndStringifyRuleList
} from './rules/optimize/index.js';
import { SpecificityOverflowError } from './rules/optimize/specificity.js';
import { clearMinifiedSelectorListCache } from './rules/stringify.js';
import { clearMinifiedValueCache } from './value/minify.js';

/**
 * Discards every memoized value, selector, and `@media` query, so no cache
 * outlives the minification pass that filled it.
 */
function clearMinificationCaches () {
  clearMinifiedValueCache();
  clearIgnoredValueCache();
  clearMinifiedSelectorListCache();
  clearOptimizationCaches();
  clearNormalizedMediaCache();
}

/**
 * Prepares the module-level state a single minification pass relies on: the
 * active charset, and empty value and selector caches, since a value
 * memoized under a different charset may no longer minify the same way.
 *
 * @param {string} charset  The `@charset` value detected in the source.
 */
function beginMinificationPass (charset) {
  setActiveCharset(charset);
  clearMinificationCaches();
}

/**
 * Releases the module-level state a minification pass built up, so a cache
 * filled by a large stylesheet is not retained until the next pass runs.
 */
function endMinificationPass () {
  clearActiveCharset();
  clearMinificationCaches();
}

/**
 * Minifies a stylesheet by running each phase of minification in turn. Every
 * phase leaves the stylesheet smaller or more uniform for the next one: what a
 * browser throws away is removed before anything reads it, the stylesheet is
 * analyzed before any rule is rewritten, every value is written one canonical
 * way before values are compared, and the redundant declarations and rules are
 * removed before the optimization passes try to merge what remains.
 *
 * @param  {string} source  The raw CSS string to minify.
 * @return {string}         The minified CSS string, or the original source if it cannot be parsed.
 */
function minifyStylesheet (source) {
  let rules;
  try {
    rules = readStylesheet(source);
  } catch {
    return source;
  }
  rules = cleanStylesheet(rules);
  const context = analyzeStylesheet(rules);
  rules = normalizeStylesheet(rules, context);
  rules = deduplicateStylesheet(rules);
  let ruleStrings;
  try {
    ruleStrings = optimizeAndStringifyRuleList(rules, context);
  } catch (error) {
    // A selector too heavy to compare exactly is left as it was written
    if (error instanceof SpecificityOverflowError) {
      return source;
    }
    throw error;
  }
  return serializeStylesheet(ruleStrings);
}

/**
 * Parses, optimizes, and minifies a CSS string by applying rule merging, declaration deduplication, value compression, and dead-code elimination.
 *
 * @param  {string} input  The raw CSS string to minify.
 * @return {string}        The fully minified CSS string, or the original input if parsing fails.
 */
export const minifyCSS = function (input) {
  let source;
  if (typeof input === 'string') {
    source = input;
  } else {
    source = String(input ?? '');
  }
  beginMinificationPass(detectCharset(source));
  try {
    return minifyStylesheet(source);
  } finally {
    endMinificationPass();
  }
};
