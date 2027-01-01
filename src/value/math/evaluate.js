/**
 * @file Reads the arithmetic a CSS math function states and resolves it into the value it works out to, whenever every operand of it is a number already known at minification time.
 */

import { formatUnitTotals } from './format.js';
import { parseSum } from './parser.js';
import { tokenizeMathExpression } from './tokenizer.js';
import {
  PERCENTAGE,
  readSingleQuantity
} from './unit-totals.js';

/**
 * The properties whose `em` and percentages resolve against the same font
 * size. Both are relative to the parent's font size in `font-size`, and to the
 * element's own font size in `line-height`, so `1em` is `100%` in either.
 *
 * @type {Set<string>}
 */
const EM_SHARES_PERCENTAGE_BASIS_PROPERTIES = new Set([
  'font-size',
  'line-height'
]);

/**
 * Reads the unit totals an expression states, provided every one of its tokens
 * is read as part of the arithmetic.
 *
 * @param  {string}   expression  The math function or expression as it is written.
 * @return {Map|null}             The unit totals the expression states, or null when it cannot be resolved.
 */
function parseExpressionTotals (expression) {
  const tokens = tokenizeMathExpression(expression);
  if (!tokens) {
    return null;
  }
  const reader = { tokens, index: 0, depth: 0 };
  const totals = parseSum(reader);
  // A token left unread means the expression states more than the arithmetic
  // that was resolved, so what was resolved is not the whole of its value
  if (!totals || reader.index !== tokens.length) {
    return null;
  }
  return totals;
}

/**
 * Restates the `em` amounts of a calculation as percentages when the property
 * it is declared on resolves `em` and `%` against the same basis, so that
 * `calc(1em + 50%)` states `150%`. A calculation without a percentage keeps its
 * `em` amounts, since writing them as percentages would only be longer.
 *
 * @param  {Map}    totals    The unit totals the calculation states.
 * @param  {string} property  The CSS property the calculation is declared on.
 * @return {Map}              The unit totals, with `em` restated as percentages where that applies.
 */
function restateEmAsPercentage (totals, property) {
  const sharesBasis = EM_SHARES_PERCENTAGE_BASIS_PROPERTIES.has(String(property).toLowerCase());
  if (!sharesBasis || !totals.has(PERCENTAGE) || !totals.has('em')) {
    return totals;
  }
  const restated = new Map(totals);
  restated.delete('em');
  restated.set(PERCENTAGE, totals.get(PERCENTAGE) + totals.get('em') * 100);
  return restated;
}

/**
 * Resolves a CSS math function into the value its arithmetic works out to.
 * A function whose operands are not all known at minification time — one
 * referencing a custom property, an environment variable, or an element the
 * value is only resolved against once the page is laid out — states a value
 * that cannot be worked out here, and so resolves to nothing.
 *
 * @param  {string}      mathFunction  The math function as it is written, such as `calc(10 / 2)` or `min(10px, 20px)`.
 * @param  {string}      property      The CSS property the math function is declared on.
 * @return {string|null}               The value the math function states, or null when it cannot be resolved.
 */
function simplifyCalc (mathFunction, property = '') {
  const totals = parseExpressionTotals(mathFunction);
  if (!totals) {
    return null;
  }
  return formatUnitTotals(restateEmAsPercentage(totals, property));
}

/**
 * Reads the single quantity an expression states, such as the `10px` of
 * `10px` or the `3em` of `1em + 2em`, for comparing it against another.
 *
 * @param  {string}      expression  The expression as it is written.
 * @return {object|null}             The number and the unit the expression states, or null when it states more than one quantity or cannot be resolved.
 */
function readQuantity (expression) {
  const totals = parseExpressionTotals(expression);
  if (!totals) {
    return null;
  }
  return readSingleQuantity(totals);
}

export {
  readQuantity,
  simplifyCalc
};
