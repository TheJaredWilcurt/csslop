/**
 * @file Gives AST values that hold the same content the same number, so a
 *       pass can recognize work it already did on an equal copy of the rules
 *       without comparing them in full.
 */

import { isUnchangingEntry } from './declaration-writes.js';

/**
 * Describes one field of an AST value, either as the primitive it holds or
 * by the identifier of the array or object it holds. A string is written
 * after its length, which tells exactly where it ends without escaping it.
 *
 * @param  {object|Array|string|number|boolean|null|undefined} value            The field's value.
 * @param  {function(object): number}                          identifyContent  Identifies an array or object by its content.
 * @return {string}                                                             The field's description.
 */
function describeField (value, identifyContent) {
  if (typeof value === 'string') {
    return value.length + '"' + value;
  }
  if (value === null || typeof value !== 'object') {
    // The first letter of the type keeps `null`, `undefined`, numbers, and booleans apart
    return String(typeof value)[0] + String(value);
  }
  return '#' + identifyContent(value);
}

/**
 * Describes the content of an AST array by each of its items, in order.
 *
 * @param  {Array}                    array            The AST array.
 * @param  {function(object): number} identifyContent  Identifies an array or object by its content.
 * @return {string}                                    The array's description.
 */
function describeArrayContent (array, identifyContent) {
  let description = '[';
  for (const item of array) {
    description = description + describeField(item, identifyContent) + ',';
  }
  return description;
}

/**
 * Describes the content of an AST object by each of its keys and values, in
 * the order they were written. The keys of AST nodes are plain field names,
 * which never hold the `:` written after them.
 *
 * @param  {object}                   object           The AST object.
 * @param  {function(object): number} identifyContent  Identifies an array or object by its content.
 * @return {string}                                    The object's description.
 */
function describeObjectContent (object, identifyContent) {
  let description = '{';
  for (const key in object) {
    description = description + key + ':' + describeField(object[key], identifyContent) + ',';
  }
  return description;
}

/**
 * Reports whether an AST value is never changed in place by any pass: a
 * declaration, a comment, or a list holding nothing else. Passes replace such
 * lists with new arrays rather than changing them.
 *
 * @param  {object|Array} value  The AST array or object.
 * @return {boolean}             True when the value never changes.
 */
function isLastingValue (value) {
  if (!Array.isArray(value)) {
    return isUnchangingEntry(value);
  }
  for (const item of value) {
    if (!item || typeof item !== 'object' || !isUnchangingEntry(item)) {
      return false;
    }
  }
  return true;
}

/**
 * Creates a lookup that numbers AST arrays and objects by their content, so
 * two values hold the same content exactly when they get the same number.
 * Each value is described once, from the numbers of the values it holds, and
 * then remembered by identity, so a value shared across many lists is never
 * read twice.
 *
 * A value that never changes in place is remembered for as long as the lookup
 * lives. Any other value, such as a rule whose body a pass may replace, is
 * only remembered until `forgetChangeableValues` is called, so the AST must
 * not change in place between two such calls.
 *
 * @return {object} The lookup's `identifyContent`, `forgetChangeableValues`, and `clear` functions.
 */
function createContentIdentifier () {
  let identifiersByLastingValue = new WeakMap();
  let identifiersByChangeableValue = new Map();
  let identifiersByDescription = new Map();

  function identifyContent (value) {
    let identifier = identifiersByLastingValue.get(value) ?? identifiersByChangeableValue.get(value);
    if (identifier !== undefined) {
      return identifier;
    }
    let description;
    if (Array.isArray(value)) {
      description = describeArrayContent(value, identifyContent);
    } else {
      description = describeObjectContent(value, identifyContent);
    }
    identifier = identifiersByDescription.get(description);
    if (identifier === undefined) {
      identifier = identifiersByDescription.size;
      identifiersByDescription.set(description, identifier);
    }
    if (isLastingValue(value)) {
      identifiersByLastingValue.set(value, identifier);
    } else {
      identifiersByChangeableValue.set(value, identifier);
    }
    return identifier;
  }

  function forgetChangeableValues () {
    identifiersByChangeableValue = new Map();
  }

  function clear () {
    identifiersByLastingValue = new WeakMap();
    identifiersByChangeableValue = new Map();
    identifiersByDescription = new Map();
  }

  return {
    clear,
    forgetChangeableValues,
    identifyContent
  };
}

export { createContentIdentifier };
