/**
 * @file Rewrites `border` and `outline` values into their shortest canonical form, stating the width before the style and dropping the components that restate their initial value.
 */

import { splitTopLevelComponents } from '../parser/source-search.js';
import { splitImportantFlag } from '../utilities.js';

import { hasSubstitutedParts } from './shared.js';

/**
 * Matches the keywords that state a border line style.
 *
 * @type {string}
 */
const BORDER_STYLE_KEYWORD_SOURCE = 'solid|dashed|dotted|double|groove|ridge|inset|outset|hidden|none';

/**
 * Matches the ways a border line width is stated: one of its three keywords, a
 * length, or a math function that resolves to one.
 *
 * @type {string}
 */
const BORDER_WIDTH_SOURCE = 'thin|medium|thick|[+-]?(?:\\d+|\\d*\\.\\d+)(?:e[+-]?\\d+)?[a-z]*|(?:calc|min|max|clamp)\\([^()]*\\)';

/**
 * Matches a `border` value that states its line style in front of its line
 * width, with the two captured so they can be swapped.
 *
 * @type {RegExp}
 */
const BORDER_STYLE_BEFORE_WIDTH_PATTERN = new RegExp(
  '^(' + BORDER_STYLE_KEYWORD_SOURCE + ')\\s+(' + BORDER_WIDTH_SOURCE + ')(?=\\s|$)',
  'i'
);

/**
 * Rewrites a `border` value that leads with its line style into the canonical
 * width-style-color order. The width has to be recognized before the two are
 * swapped: `border` states its components in any order, so the component behind
 * the style may be a color instead, as in `solid #8aadf4 1px`, and that one
 * belongs behind the width rather than in front of it.
 *
 * @param  {string} value  The `border` value.
 * @return {string}        The value with its width stated before its style.
 */
function reorderBorderWidthBeforeStyle (value) {
  return value.replace(BORDER_STYLE_BEFORE_WIDTH_PATTERN, '$2 $1');
}

/**
 * The shorthands that state a line as a width, a style, and a color in any
 * order, each of which resets an unstated component to its initial value.
 *
 * @type {Set<string>}
 */
const LINE_SHORTHAND_PROPERTIES = new Set([
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-block',
  'border-block-start',
  'border-block-end',
  'border-inline',
  'border-inline-start',
  'border-inline-end',
  'column-rule'
]);

/**
 * The initial value of each component of a line shorthand, keyed by the kind
 * of component.
 *
 * @type {{width: string, style: string, color: string}}
 */
const LINE_COMPONENT_DEFAULTS = {
  width: 'medium',
  style: 'none',
  color: 'currentcolor'
};

/**
 * Matches a whole component that states a line style.
 *
 * @type {RegExp}
 */
const BORDER_STYLE_PATTERN = new RegExp('^(?:' + BORDER_STYLE_KEYWORD_SOURCE + ')$', 'i');

/**
 * Matches a whole component that states a line width.
 *
 * @type {RegExp}
 */
const BORDER_WIDTH_PATTERN = new RegExp('^(?:' + BORDER_WIDTH_SOURCE + ')$', 'i');

/**
 * Tells which component of a line shorthand a value component states. Any
 * component that is neither a style nor a width is the color.
 *
 * @param  {string} component  One component of the shorthand.
 * @return {string}            The kind of component: `width`, `style`, or `color`.
 */
function classifyLineComponent (component) {
  if (BORDER_STYLE_PATTERN.test(component)) {
    return 'style';
  }
  if (BORDER_WIDTH_PATTERN.test(component)) {
    return 'width';
  }
  return 'color';
}

/**
 * Removes the components of a line shorthand that only restate their initial
 * value (`medium`, `none`, and `currentcolor`), since the shorthand resets an
 * unstated component to it anyway. A shorthand left with nothing to state is
 * written as `none`. A value holding a substitution, a CSS-wide keyword, or
 * the same kind of component twice is left as written.
 *
 * @param  {string} value     The shorthand value.
 * @param  {string} property  The CSS property name.
 * @return {string}           The value without its default components.
 */
function removeDefaultLineComponents (value, property) {
  if (!LINE_SHORTHAND_PROPERTIES.has(property)) {
    return value;
  }
  const { statedValue, importantFlag } = splitImportantFlag(value);
  const components = splitTopLevelComponents(statedValue);
  if (components.length > 3 || hasSubstitutedParts(components)) {
    return value;
  }
  const kinds = components.map(classifyLineComponent);
  if (new Set(kinds).size !== kinds.length) {
    return value;
  }
  const statedComponents = components.filter((component, index) => {
    return component.toLowerCase() !== LINE_COMPONENT_DEFAULTS[kinds[index]];
  });
  if (statedComponents.length === components.length) {
    return value;
  }
  return (statedComponents.join(' ') || LINE_COMPONENT_DEFAULTS.style) + importantFlag;
}

/**
 * Matches a line style keyword written directly against one of the color
 * keywords that can follow it, capturing both so a space can be put back
 * between them.
 *
 * @type {RegExp}
 */
const STYLE_TOUCHING_COLOR_PATTERN = new RegExp(
  '\\b(' + BORDER_STYLE_KEYWORD_SOURCE + ')(red|green|olive|tan|transparent)\\b',
  'g'
);

/**
 * Restores the space between an `outline` value's line style and a color
 * keyword when the two have been written against each other, since together
 * they would read as one unknown keyword.
 *
 * @param  {string} value  The `outline` value.
 * @return {string}        The value with its style and color keywords separated.
 */
function separateOutlineStyleFromColor (value) {
  return value.replace(STYLE_TOUCHING_COLOR_PATTERN, '$1 $2');
}

export {
  removeDefaultLineComponents,
  reorderBorderWidthBeforeStyle,
  separateOutlineStyleFromColor
};
