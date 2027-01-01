/**
 * @file Restructures the `min()`, `max()`, and `clamp()` functions into equivalent forms that state the same value more compactly, such as flattening nested `min()` calls, dropping arguments that can never be chosen, and writing a `max()` around a `min()` as a `clamp()`.
 */

import { readQuantity } from './evaluate.js';

/**
 * Matches a `min()` or `max()` holding another call of the same function as
 * one of its arguments, capturing the function name, the arguments written
 * before the nested call, the arguments the nested call holds, and the
 * arguments written after it. The nested call's arguments hold no parentheses,
 * so each match is one level of nesting, and the rest follow on later passes.
 *
 * @type {RegExp}
 */
const NESTED_SAME_FUNCTION_CALL = /\b(min|max)\(((?:[^(),]+,\s*)?)\1\(([^()]+)\)((?:\s*,[^()]+)?)\)/gi;

/**
 * Matches a `min()` or `max()` whose last argument is a call of the other
 * function, capturing the outer function name, the argument written before the
 * nested call, the nested function name, and the nested call's arguments.
 *
 * @type {RegExp}
 */
const OPERAND_BEFORE_NESTED_CALL = /\b(min|max)\(\s*([^(),]+?)\s*,\s*(min|max)\(([^()]+)\)\s*\)/gi;

/**
 * Matches a `min()` or `max()` whose first argument is a call of the other
 * function, capturing the outer function name, the nested function name, the
 * nested call's arguments, and the argument written after the nested call.
 *
 * @type {RegExp}
 */
const NESTED_CALL_BEFORE_OPERAND = /\b(min|max)\(\s*(min|max)\(([^()]+)\)\s*,\s*([^(),]+?)\s*\)/gi;

/**
 * Matches a `min()` or `max()` whose arguments hold no parentheses, which is
 * the innermost call of the function in a value.
 *
 * @type {RegExp}
 */
const INNERMOST_EXTREMUM_CALL = /\b(min|max)\(([^()]+)\)/gi;

/**
 * Matches a `max()` whose second argument is a `min()`, capturing the
 * argument that comes first and the arguments of the `min()`.
 *
 * @type {RegExp}
 */
const MAXIMUM_OF_MINIMUM_CALL = /\bmax\(\s*([^(),]+?)\s*,\s*min\(([^()]+)\)\s*\)/gi;

/**
 * Matches a `min()` whose second argument is a `max()`, capturing the argument
 * that comes first and the arguments of the `max()`.
 *
 * @type {RegExp}
 */
const MINIMUM_OF_MAXIMUM_CALL = /\bmin\(\s*([^(),]+?)\s*,\s*max\(([^()]+)\)\s*\)/gi;

/**
 * Matches a `clamp()` whose arguments hold no parentheses, capturing the
 * arguments it is called with.
 *
 * @type {RegExp}
 */
const CLAMP_CALL = /\bclamp\(([^()]+)\)/gi;

/**
 * Splits the arguments of a function that holds no nested parentheses, with
 * each argument trimmed of the whitespace around it.
 *
 * @param  {string}        argumentText  The text between the parentheses of the function.
 * @return {Array<string>}               The arguments, in the order they are written.
 */
function splitArguments (argumentText) {
  return argumentText.split(',').map((argument) => {
    return argument.trim();
  });
}

/**
 * Reports whether one argument is known to be at most another. That is only
 * known when both state a quantity of the same unit, since no other pair can
 * be compared until the element is laid out.
 *
 * @param  {string}  smallerText  The argument expected to be the smaller.
 * @param  {string}  largerText   The argument expected to be the larger.
 * @return {boolean}              Whether the first argument is known to be at most the second.
 */
function isAtMost (smallerText, largerText) {
  const smaller = readQuantity(smallerText);
  const larger = readQuantity(largerText);
  if (!smaller || !larger || smaller.unit !== larger.unit) {
    return false;
  }
  return smaller.number <= larger.number;
}

/**
 * Flattens a `min()` or `max()` held directly by another of the same function,
 * since the smallest or largest of a group does not depend on how it is
 * grouped. The nested arguments take the place of the call that held them, in
 * the order they are written.
 *
 * @param  {string} value  The CSS value string, which may hold math functions.
 * @return {string}        The value with nested calls of the same function flattened.
 */
function flattenNestedExtremums (value) {
  return value.replace(NESTED_SAME_FUNCTION_CALL, (match, functionName, leadingArguments, nestedArguments, trailingArguments) => {
    return functionName + '(' + leadingArguments + nestedArguments + trailingArguments + ')';
  });
}

/**
 * Drops the nested call of a `min()` or `max()` when its other argument is
 * one of the nested call's arguments. The other function picks that argument
 * whatever the nested call resolves to, so `min(A, max(A, B))` and
 * `max(A, min(A, B))` both state `A`.
 *
 * @param  {string} outerName           The function the nested call sits in.
 * @param  {string} operandText         The argument written beside the nested call.
 * @param  {string} nestedName          The function of the nested call.
 * @param  {string} nestedArgumentText  The arguments of the nested call.
 * @param  {string} match               The whole call, kept when nothing is absorbed.
 * @return {string}                     The argument that absorbs the call, or the whole call.
 */
function absorbNestedOperand (outerName, operandText, nestedName, nestedArgumentText, match) {
  const operand = operandText.trim();
  const isOppositeFunction = outerName.toLowerCase() !== nestedName.toLowerCase();
  if (isOppositeFunction && splitArguments(nestedArgumentText).includes(operand)) {
    return operand;
  }
  return match;
}

/**
 * Absorbs nested calls into an operand that they are made of, in either
 * argument order.
 *
 * @param  {string} value  The CSS value string, which may hold math functions.
 * @return {string}        The value with every absorbed nested call replaced by its operand.
 */
function absorbNestedExtremums (value) {
  return value.replace(OPERAND_BEFORE_NESTED_CALL, (match, outerName, operandText, nestedName, nestedArgumentText) => {
    return absorbNestedOperand(outerName, operandText, nestedName, nestedArgumentText, match);
  }).replace(NESTED_CALL_BEFORE_OPERAND, (match, outerName, nestedName, nestedArgumentText, operandText) => {
    return absorbNestedOperand(outerName, operandText, nestedName, nestedArgumentText, match);
  });
}

/**
 * Picks the arguments of a `min()` or `max()` that could be the result, which
 * is all of them except those that another argument of the same unit always
 * beats. Arguments that do not state a single quantity are always kept, since
 * nothing is known about them to beat them with. When two arguments tie, the
 * first written is kept.
 *
 * @param  {string}        functionName   The lowercase name of the function, `min` or `max`.
 * @param  {Array<string>} argumentTexts  The arguments of the function, in the order they are written.
 * @return {Array<string>}                The arguments that can still be chosen, in the order they are written.
 */
function keepDominantArguments (functionName, argumentTexts) {
  const dominated = new Set();
  const dominantByUnit = new Map();
  argumentTexts.forEach((argumentText, index) => {
    const quantity = readQuantity(argumentText);
    if (!quantity) {
      return;
    }
    const incumbent = dominantByUnit.get(quantity.unit);
    if (!incumbent) {
      dominantByUnit.set(quantity.unit, { index, number: quantity.number });
      return;
    }
    const replacesIncumbent = functionName === 'min' ? quantity.number < incumbent.number : quantity.number > incumbent.number;
    if (replacesIncumbent) {
      dominated.add(incumbent.index);
      dominantByUnit.set(quantity.unit, { index, number: quantity.number });
    } else {
      dominated.add(index);
    }
  });
  return argumentTexts.filter((argumentText, index) => {
    return !dominated.has(index);
  });
}

/**
 * Removes the arguments of a `min()` or `max()` that another argument of the
 * same unit always beats, such as the `1em` of `max(1em, 10px, 2em)`, which
 * can never be the largest. A call left with one argument is replaced by it.
 *
 * @param  {string} value  The CSS value string, which may hold math functions.
 * @return {string}        The value with every dominated argument removed.
 */
function pruneDominatedExtremumArguments (value) {
  return value.replace(INNERMOST_EXTREMUM_CALL, (match, functionName, argumentText) => {
    const argumentTexts = splitArguments(argumentText);
    const keptTexts = keepDominantArguments(functionName.toLowerCase(), argumentTexts);
    if (keptTexts.length === argumentTexts.length) {
      return match;
    }
    if (keptTexts.length === 1) {
      return keptTexts[0];
    }
    return functionName + '(' + keptTexts.join(',') + ')';
  });
}

/**
 * Writes a `max()` of a lower bound and a `min()` as the `clamp()` that
 * states the same value: `max(L, min(X, U))` is `clamp(L, X, U)`, which the
 * specification defines to be that expression.
 *
 * @param  {string} value  The CSS value string, which may hold math functions.
 * @return {string}        The value with each such `max()` written as a `clamp()`.
 */
function formClampFromMaximumOfMinimum (value) {
  return value.replace(MAXIMUM_OF_MINIMUM_CALL, (match, lowerText, nestedArgumentText) => {
    const nestedArguments = splitArguments(nestedArgumentText);
    if (nestedArguments.length !== 2) {
      return match;
    }
    return 'clamp(' + lowerText + ',' + nestedArguments.join(',') + ')';
  });
}

/**
 * Writes a `min()` of an upper bound and a `max()` as the `clamp()` that
 * states the same value, which is only so when the lower bound of the `max()`
 * is known to be no larger than the upper bound. Otherwise the `clamp()` would
 * take its lower bound, and the `min()` takes its upper bound.
 *
 * @param  {string} value  The CSS value string, which may hold math functions.
 * @return {string}        The value with each such `min()` written as a `clamp()`.
 */
function formClampFromMinimumOfMaximum (value) {
  return value.replace(MINIMUM_OF_MAXIMUM_CALL, (match, upperText, nestedArgumentText) => {
    const nestedArguments = splitArguments(nestedArgumentText);
    if (nestedArguments.length !== 2) {
      return match;
    }
    const [first, second] = nestedArguments;
    if (isAtMost(first, upperText)) {
      return 'clamp(' + first + ',' + second + ',' + upperText + ')';
    }
    if (isAtMost(second, upperText)) {
      return 'clamp(' + second + ',' + first + ',' + upperText + ')';
    }
    return match;
  });
}

/**
 * Works out the value of a `clamp()` whose three arguments are all known
 * quantities, or writes it as the shorter expression that states the same
 * value. Every case relies on `clamp(L, X, U)` being `max(L, min(X, U))`.
 *
 * @param  {string}      lowerText      The lower bound, which is the minimum.
 * @param  {string}      preferredText  The value being held within the bounds.
 * @param  {string}      upperText      The upper bound.
 * @return {string|null}                The simpler value, or null when no case applies.
 */
function simplifyClampCall (lowerText, preferredText, upperText) {
  const lower = readQuantity(lowerText);
  const preferred = readQuantity(preferredText);
  const upper = readQuantity(upperText);
  if (!lower || !preferred || !upper) {
    return null;
  }
  // The value never rises above the lower bound, so the lower bound always holds
  if (isAtMost(preferredText, lowerText) || isAtMost(upperText, lowerText)) {
    return lowerText;
  }
  // The preferred value never exceeds the upper bound, so the upper bound drops out
  if (isAtMost(preferredText, upperText)) {
    return 'max(' + lowerText + ',' + preferredText + ')';
  }
  // The upper bound never exceeds the preferred value, so the preferred value drops out
  if (isAtMost(upperText, preferredText)) {
    return 'max(' + lowerText + ',' + upperText + ')';
  }
  // A lower bound of zero cannot clamp a value that is never negative, so only the maximum matters
  if (lower.number === 0 && preferred.number >= 0 && upper.number >= 0) {
    return 'min(' + preferredText + ',' + upperText + ')';
  }
  return null;
}

/**
 * Simplifies every `clamp()` whose arguments are all known quantities into the
 * shorter expression that states the same value, as `simplifyClampCall` does.
 *
 * @param  {string} value  The CSS value string, which may hold math functions.
 * @return {string}        The value with each simplifiable `clamp()` rewritten.
 */
function simplifyClampRanges (value) {
  return value.replace(CLAMP_CALL, (match, argumentText) => {
    const clampArguments = splitArguments(argumentText);
    if (clampArguments.length !== 3) {
      return match;
    }
    return simplifyClampCall(...clampArguments) ?? match;
  });
}

/**
 * Restructures the `min()` and `max()` functions of a value into forms that
 * state the same value more compactly, so it can run before those functions
 * are resolved. Nested calls are flattened or absorbed first, so that a call
 * resolved too early cannot hide the structure it was built from.
 *
 * @param  {string} value  The CSS value string, which may hold math functions.
 * @return {string}        The value with its `min()` and `max()` functions restructured.
 */
function restructureExtremumFunctions (value) {
  return pruneDominatedExtremumArguments(absorbNestedExtremums(flattenNestedExtremums(value)));
}

/**
 * Restructures the `clamp()` functions of a value, writing the `max()` and
 * `min()` combinations that are equivalent to a `clamp()` as one, and
 * simplifying every `clamp()` whose bounds are known. It runs after the math
 * functions that resolve are resolved, so only the ones that remain are written
 * as `clamp()`.
 *
 * @param  {string} value  The CSS value string, which may hold math functions.
 * @return {string}        The value with its `clamp()` functions restructured.
 */
function restructureClampFunctions (value) {
  return simplifyClampRanges(formClampFromMinimumOfMaximum(formClampFromMaximumOfMinimum(value)));
}

export {
  restructureClampFunctions,
  restructureExtremumFunctions
};
