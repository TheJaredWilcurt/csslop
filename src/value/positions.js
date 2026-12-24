/**
 * @file Shortens position values: the keyword pairs of `position-area`, the offsets of position properties such as `background-position`, and the separator between a layer's image and its position.
 */

import {
  splitTopLevelCommaList,
  splitTopLevelComponents
} from '../parser/source-search.js';

import { hasSubstitutedParts } from './shared.js';

/**
 * Map of position-area two-keyword values to their single-keyword equivalents.
 * Per CSS spec, `center center` is redundant with `center`, etc.
 *
 * @type {{[key: string]: string}}
 */
const POSITION_AREA_SHORTHANDS = {
  'center center': 'center',
  'top center': 'top',
  'bottom center': 'bottom',
  'center top': 'top',
  'center bottom': 'bottom',
  'left center': 'left',
  'right center': 'right'
};

/**
 * Map from background-position keyword names to their equivalent percent values.
 *
 * @type {{[key: string]: string}}
 */
const POSITION_KEYWORD_TO_PERCENT = {
  left: '0',
  center: '50%',
  right: '100%',
  top: '0',
  bottom: '100%'
};

/**
 * The keywords that only name a horizontal edge.
 *
 * @type {Set<string>}
 */
const HORIZONTAL_POSITION_KEYWORDS = new Set(['left', 'right']);

/**
 * The keywords that only name a vertical edge.
 *
 * @type {Set<string>}
 */
const VERTICAL_POSITION_KEYWORDS = new Set(['top', 'bottom']);

/**
 * The vertical offsets that a single vertical keyword states on its own, as
 * the keyword infers a centered horizontal offset (`50% 0` is `top`).
 *
 * @type {Map<string, string>}
 */
const VERTICAL_OFFSET_TO_KEYWORD = new Map([
  ['0', 'top'],
  ['100%', 'bottom']
]);

/**
 * Matches a single number, with an optional exponent and an optional unit or
 * percent sign, which is how a length or percentage offset is written.
 *
 * @type {RegExp}
 */
const LENGTH_PERCENTAGE_PATTERN = /^[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?(?:%|[a-z]+)?$/i;

/**
 * Matches a component that is a function call, such as a `calc()` that
 * resolves to a length or percentage offset.
 *
 * @type {RegExp}
 */
const FUNCTION_CALL_PATTERN = /^[a-z-]+\(.*\)$/is;

/**
 * The properties whose value is a comma-separated list of positions, each of
 * which infers a centered vertical offset when only one offset is given.
 *
 * @type {Set<string>}
 */
const POSITION_PROPERTIES = new Set([
  'background-position',
  'mask-position',
  'object-position',
  'perspective-origin'
]);

/**
 * The horizontal and vertical offsets a position states.
 *
 * @typedef  {object} PositionAxes
 * @property {string} horizontal    The horizontal offset, as a keyword or a length-percentage.
 * @property {string} vertical      The vertical offset, as a keyword or a length-percentage.
 */

/**
 * Reports whether a component is a length or percentage offset rather than a
 * keyword.
 *
 * @param  {string}  component  A component of the position.
 * @return {boolean}            Whether the component is a length-percentage.
 */
function isLengthPercentageOffset (component) {
  return LENGTH_PERCENTAGE_PATTERN.test(component) || FUNCTION_CALL_PATTERN.test(component);
}

/**
 * Reports whether a component can state the offset along one axis, either as
 * `center`, one of the axis' own edge keywords, or, when the components are
 * written in the usual horizontal-then-vertical order, a length-percentage.
 *
 * @param  {string}      component           A component of the position.
 * @param  {Set<string>} edgeKeywords        The edge keywords of the axis.
 * @param  {boolean}     allowsLengthOffset  Whether a length-percentage may state the offset.
 * @return {boolean}                         Whether the component states an offset along the axis.
 */
function isAxisOffset (component, edgeKeywords, allowsLengthOffset) {
  const keyword = component.toLowerCase();
  if (keyword === 'center' || edgeKeywords.has(keyword)) {
    return true;
  }
  return allowsLengthOffset && isLengthPercentageOffset(component);
}

/**
 * Reads the horizontal and vertical offsets of a one or two component
 * position. A lone component infers `center` for the other axis, and a pair
 * may be written vertical first, but only when both of them are keywords.
 *
 * @param  {Array<string>}     components  The whitespace-separated components of the position.
 * @return {PositionAxes|null}             The offsets, or null when the components are not a position this reads.
 */
function readPositionAxes (components) {
  if (components.length === 1) {
    const [component] = components;
    if (VERTICAL_POSITION_KEYWORDS.has(component.toLowerCase())) {
      return { horizontal: 'center', vertical: component };
    }
    if (isAxisOffset(component, HORIZONTAL_POSITION_KEYWORDS, true)) {
      return { horizontal: component, vertical: 'center' };
    }
    return null;
  }
  if (components.length !== 2) {
    return null;
  }
  const [first, second] = components;
  const isVerticalFirst = (
    VERTICAL_POSITION_KEYWORDS.has(first.toLowerCase()) ||
    HORIZONTAL_POSITION_KEYWORDS.has(second.toLowerCase())
  );
  const [horizontal, vertical] = isVerticalFirst ? [second, first] : [first, second];
  const isValid = (
    isAxisOffset(horizontal, HORIZONTAL_POSITION_KEYWORDS, !isVerticalFirst) &&
    isAxisOffset(vertical, VERTICAL_POSITION_KEYWORDS, !isVerticalFirst)
  );
  if (!isValid) {
    return null;
  }
  return { horizontal, vertical };
}

/**
 * Writes an offset as the percentage its keyword stands for, and a
 * percentage equal to the center as `50%`.
 *
 * @param  {string} offset  The offset, as a keyword or a length-percentage.
 * @return {string}         The offset with its keyword written as a percentage.
 */
function writeOffsetAsPercent (offset) {
  const percent = POSITION_KEYWORD_TO_PERCENT[offset.toLowerCase()];
  if (percent !== undefined) {
    return percent;
  }
  if (offset.endsWith('%') && Number(offset.slice(0, -1)) === 50) {
    return '50%';
  }
  return offset;
}

/**
 * Writes a position's offsets in the fewest characters. The vertical offset
 * is left out when it is the `50%` a lone offset infers, and a centered
 * position along the top or bottom edge is written as its single keyword.
 *
 * @param  {PositionAxes} axes  The offsets of the position.
 * @return {string}             The shortest way of writing the position.
 */
function writeShortestPosition (axes) {
  const horizontal = writeOffsetAsPercent(axes.horizontal);
  const vertical = writeOffsetAsPercent(axes.vertical);
  const candidates = [vertical === '50%' ? horizontal : horizontal + ' ' + vertical];
  if (horizontal === '50%' && VERTICAL_OFFSET_TO_KEYWORD.has(vertical)) {
    candidates.push(VERTICAL_OFFSET_TO_KEYWORD.get(vertical));
  }
  return candidates.reduce((shortest, candidate) => {
    return candidate.length < shortest.length ? candidate : shortest;
  });
}

/**
 * Shortens a single position. A position of three or four components pairs
 * its keywords with the offsets measured from them, so only one and two
 * component positions are rewritten.
 *
 * @param  {string} position  One position of the comma-separated list.
 * @return {string}           The position written in its shortest form.
 */
function minifyPosition (position) {
  const axes = readPositionAxes(splitTopLevelComponents(position));
  if (!axes) {
    return position;
  }
  const shortened = writeShortestPosition(axes);
  return shortened.length <= position.length ? shortened : position;
}

/**
 * Shortens every position of a position property's comma-separated list,
 * writing keywords as the percentages they stand for and leaving out the
 * centered vertical offset a lone offset already infers
 * (`10% center` -> `10%`, `right top` -> `100% 0`). A value holding a
 * substitution may expand into any number of components, so it is kept.
 *
 * @param  {string} value     The position value.
 * @param  {string} property  The CSS property name.
 * @return {string}           The value with each position in its shortest form.
 */
function minifyPositionValue (value, property) {
  if (!POSITION_PROPERTIES.has(property) || hasSubstitutedParts([value])) {
    return value;
  }
  return splitTopLevelCommaList(value).map(minifyPosition).join(',');
}

/**
 * Matches one offset of a position: an edge keyword or a numeric distance.
 *
 * @type {string}
 */
const POSITION_OFFSET_SOURCE = '(?:left|center|right|top|bottom|[+-]?(?:\\d+|\\d*\\.\\d+)(?:%|[a-z]+)?)';

/**
 * Matches a whole position component, which is one or two of those offsets.
 *
 * @type {string}
 */
const POSITION_COMPONENT_SOURCE = '(' + POSITION_OFFSET_SOURCE + '(?:\\s+' + POSITION_OFFSET_SOURCE + ')?)';

/**
 * Matches everything a `url()` holds up to but not including its own closing
 * parenthesis. A url is written without nested parentheses, so the first one
 * that closes it is the end of the token.
 *
 * @type {string}
 */
const URL_TOKEN_BODY_SOURCE = 'url\\([^()]*';

/**
 * Matches a close-paren that ends an image function, followed by a separated
 * position that no slash follows. The parenthesis that ends a `url()` is
 * skipped, since that one closes a token rather than a function.
 *
 * @type {RegExp}
 */
const SEPARATED_FUNCTION_POSITION_PATTERN = new RegExp('(?<!' + URL_TOKEN_BODY_SOURCE + ')\\)\\s+' + POSITION_COMPONENT_SOURCE + '(?!\\/)', 'gi');

/**
 * Matches a `url()` separated from the position that follows it, which is the
 * separator a url does not need.
 *
 * @type {RegExp}
 */
const SEPARATED_URL_POSITION_PATTERN = new RegExp('(' + URL_TOKEN_BODY_SOURCE + '\\))\\s+' + POSITION_COMPONENT_SOURCE, 'gi');

/**
 * Matches a close-paren separated from a position that a slash follows, where
 * the slash already delimits the position from the size behind it.
 *
 * @type {RegExp}
 */
const SEPARATED_IMAGE_SIZE_POSITION_PATTERN = new RegExp('\\)\\s+' + POSITION_COMPONENT_SOURCE + '(?=\\/)', 'gi');

/**
 * Normalizes the separator between the image of a layer and the position that
 * follows it. Both `background` and `mask` take a `<position> [ / <size> ]`
 * component after their image. The closing parenthesis already delimits a
 * function token from the position, and neither a position that a `/` follows
 * nor one that follows a `url()` needs a separator either.
 *
 * @param  {string} value  The layered image value, with the parenthesis padding removed.
 * @return {string}        The value with the position separator normalized.
 */
function normalizeImagePositionSeparator (value) {
  const joinedToFunction = value.replace(SEPARATED_FUNCTION_POSITION_PATTERN, ')$1');
  const joinedToUrl = joinedToFunction.replace(SEPARATED_URL_POSITION_PATTERN, '$1$2');
  return joinedToUrl.replace(SEPARATED_IMAGE_SIZE_POSITION_PATTERN, ')$1');
}

export {
  minifyPositionValue,
  normalizeImagePositionSeparator,
  POSITION_AREA_SHORTHANDS
};
