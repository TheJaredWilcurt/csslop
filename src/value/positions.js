/**
 * @file Shortens position values: the keyword pairs of `position-area`, the offsets of `background-position` and `mask-position`, and the separator between a layer's image and its position.
 */

import {
  splitTopLevelCommaList,
  splitTopLevelComponents
} from '../parser/source-search.js';

import {
  hasSubstitutedParts,
  splitImportantFlag
} from './shared.js';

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
 * Map from the keywords that place a layer along the horizontal axis to the
 * percentage offsets they are equivalent to.
 *
 * @type {Map<string, string>}
 */
const HORIZONTAL_POSITION_KEYWORDS = new Map([
  ['left', '0'],
  ['center', '50%'],
  ['right', '100%']
]);

/**
 * Map from the keywords that place a layer along the vertical axis to the
 * percentage offsets they are equivalent to.
 *
 * @type {Map<string, string>}
 */
const VERTICAL_POSITION_KEYWORDS = new Map([
  ['top', '0'],
  ['center', '50%'],
  ['bottom', '100%']
]);

/**
 * The percentage of the vertical offset a position written with a single value
 * infers, which is the `center` of the layer's positioning area.
 *
 * @type {number}
 */
const INFERRED_VERTICAL_PERCENTAGE = 50;

/**
 * Orders the two offsets of a two-value position into its horizontal and
 * vertical offsets. Two keywords may be written in either order, such as
 * `top left`, while any other pair always states the horizontal offset first.
 *
 * @param  {string}             firstOffset   The first offset, as written.
 * @param  {string}             secondOffset  The second offset, as written.
 * @return {Array<string>|null}               The horizontal and vertical offsets, or null when the pair is not a valid position.
 */
function orderPositionAxes (firstOffset, secondOffset) {
  const firstKeyword = firstOffset.toLowerCase();
  const secondKeyword = secondOffset.toLowerCase();
  const isWrittenVerticalFirst = (
    (firstKeyword === 'top' || firstKeyword === 'bottom') ||
    (secondKeyword === 'left' || secondKeyword === 'right')
  );
  if (!isWrittenVerticalFirst) {
    return [firstOffset, secondOffset];
  }
  const isKeywordPair = (
    VERTICAL_POSITION_KEYWORDS.has(firstKeyword) &&
    HORIZONTAL_POSITION_KEYWORDS.has(secondKeyword)
  );
  if (!isKeywordPair) {
    return null;
  }
  return [secondOffset, firstOffset];
}

/**
 * Writes an offset as the percentage its keyword stands for along an axis,
 * leaving any other offset as it is.
 *
 * @param  {string}              offset        The offset, as written.
 * @param  {Map<string, string>} axisKeywords  The keywords of the offset's axis, mapped to their percentages.
 * @return {string}                            The offset, with a keyword written as its percentage.
 */
function convertOffsetKeyword (offset, axisKeywords) {
  return axisKeywords.get(offset.toLowerCase()) ?? offset;
}

/**
 * Reports whether an offset places a layer at the center of its axis, however
 * the percentage is spelled, such as `50%` or `50.0%`.
 *
 * @param  {string}  offset  The offset, with any keyword already written as its percentage.
 * @return {boolean}         True when the offset is equivalent to `50%`.
 */
function isInferredVerticalOffset (offset) {
  if (!offset.endsWith('%')) {
    return false;
  }
  return Number(offset.slice(0, -1)) === INFERRED_VERTICAL_PERCENTAGE;
}

/**
 * Shortens a single layer's position. Keywords are written as the percentages
 * they stand for, and a vertical offset of `center` is left out, since a
 * position written with one value infers it. Positions of three or four values
 * offset from an edge keyword, which a percentage cannot state, so they are
 * left as they are, as is a single vertical keyword such as `top`, which no
 * single horizontal offset can state.
 *
 * @param  {string} layer  The position of one layer.
 * @return {string}        The shortest way of writing the same position.
 */
function minifyLayerPosition (layer) {
  const offsets = splitTopLevelComponents(layer);
  // A substituted offset may stand for any number of offsets once it is known
  if (hasSubstitutedParts(offsets)) {
    return layer;
  }
  if (offsets.length === 1) {
    return convertOffsetKeyword(offsets[0], HORIZONTAL_POSITION_KEYWORDS);
  }
  if (offsets.length !== 2) {
    return layer;
  }
  const axes = orderPositionAxes(offsets[0], offsets[1]);
  if (!axes) {
    return layer;
  }
  const horizontalOffset = convertOffsetKeyword(axes[0], HORIZONTAL_POSITION_KEYWORDS);
  const verticalOffset = convertOffsetKeyword(axes[1], VERTICAL_POSITION_KEYWORDS);
  if (isInferredVerticalOffset(verticalOffset)) {
    return horizontalOffset;
  }
  return horizontalOffset + ' ' + verticalOffset;
}

/**
 * Shortens every layer of a `background-position` or `mask-position` value,
 * keeping any `!important` flag that follows the positions.
 *
 * @param  {string} value  The comma-separated layer positions, possibly flagged important.
 * @return {string}        The value with each layer's position written as briefly as it can be.
 */
function minifyLayerPositions (value) {
  const { body, importantFlag } = splitImportantFlag(value);
  return splitTopLevelCommaList(body).map(minifyLayerPosition).join(',') + importantFlag;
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
  minifyLayerPositions,
  normalizeImagePositionSeparator,
  POSITION_AREA_SHORTHANDS
};
