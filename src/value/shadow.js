/**
 * @file Rewrites `box-shadow` and `text-shadow` values so a hex color is stated behind the lengths of its layer, where the `#` that starts it can touch the component before it.
 */

import {
  splitTopLevelCommaList,
  splitTopLevelComponents
} from '../parser/source-search.js';

/**
 * Properties whose value is a comma-separated list of shadow layers.
 *
 * @type {Set<string>}
 */
const SHADOW_PROPERTIES = new Set([
  'box-shadow',
  'text-shadow'
]);

/**
 * Matches a number with an optional unit, such as `0`, `-.5px`, or `1e3em`,
 * which is how a shadow offset, blur, or spread length is written.
 *
 * @type {RegExp}
 */
const LENGTH_PATTERN = /^[+-]?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?[a-z]*$/i;

/**
 * Matches the opening of a math function that resolves to a length.
 *
 * @type {RegExp}
 */
const LENGTH_FUNCTION_PATTERN = /^(?:calc|min|max|clamp|round|rem|mod|abs|sign|anchor-size)\(/i;

/**
 * Matches a function whose substituted contents are unknown until the value is
 * computed, so the components around it cannot be safely identified.
 *
 * @type {RegExp}
 */
const SUBSTITUTION_FUNCTION_PATTERN = /\b(?:var|env|attr)\(/i;

/**
 * Matches the `!important` flag at the end of a value, along with the
 * whitespace written before it, capturing the flag.
 *
 * @type {RegExp}
 */
const TRAILING_IMPORTANT_PATTERN = /\s*(!important)$/i;

/**
 * Reports whether a shadow layer component states one of the layer's lengths.
 *
 * @param  {string}  component  A top-level component of a shadow layer.
 * @return {boolean}            Whether the component is a length or a math function resolving to one.
 */
function isShadowLength (component) {
  return LENGTH_PATTERN.test(component) || LENGTH_FUNCTION_PATTERN.test(component);
}

/**
 * Moves a hex color that leads a shadow layer to directly behind the layer's
 * lengths. A shadow states its components in any order, as long as its lengths
 * stay together, and a hex color behind another component needs no space in
 * front of it, since its `#` already starts a new token. A layer that relies on
 * a substitution function is left as written, since the components it
 * substitutes are unknown.
 *
 * @param  {string} layer  A single shadow layer.
 * @return {string}        The layer with its leading hex color moved behind its lengths.
 */
function moveLeadingHexColorBehindLengths (layer) {
  if (SUBSTITUTION_FUNCTION_PATTERN.test(layer)) {
    return layer;
  }
  const [firstComponent, ...remainingComponents] = splitTopLevelComponents(layer);
  if (!firstComponent?.startsWith('#')) {
    return layer;
  }
  const lastLengthIndex = remainingComponents.findLastIndex(isShadowLength);
  if (lastLengthIndex === -1) {
    return layer;
  }
  remainingComponents.splice(lastLengthIndex + 1, 0, firstComponent);
  return remainingComponents.join(' ');
}

/**
 * Rewrites every layer of a shadow value so a hex color leading a layer is
 * stated behind that layer's lengths instead.
 *
 * @param  {string} value     The CSS value string.
 * @param  {string} property  The CSS property name.
 * @return {string}           The value with its hex colors moved behind their lengths.
 */
function reorderShadowHexColors (value, property) {
  if (!SHADOW_PROPERTIES.has(property) || !value.includes('#')) {
    return value;
  }
  const importantFlag = value.match(TRAILING_IMPORTANT_PATTERN)?.[1] ?? '';
  const layers = splitTopLevelCommaList(value.replace(TRAILING_IMPORTANT_PATTERN, ''));
  return layers.map(moveLeadingHexColorBehindLengths).join(',') + importantFlag;
}

export {
  reorderShadowHexColors
};
