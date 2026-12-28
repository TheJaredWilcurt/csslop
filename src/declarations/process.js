/**
 * @file Deduplicates, merges, and optimizes CSS declarations by collapsing longhand properties into shorthands and removing overridden values.
 */

import { isNestedRule } from '../rules/walk.js';
import { minifyValue } from '../value/minify.js';

import { absorbBackgroundLonghandsIntoShorthand } from './background.js';
import {
  collapseBorderTrioWithPerEdgeOverrides,
  splitBorderEdgesIntoTrio
} from './border.js';
import {
  expandToLeafProperties,
  getLonghandsOf,
  shorthandMap
} from './config.js';
import { hoistCssWideKeywordsIntoShorthands } from './css-wide-keywords.js';
import { foldLonghandOverridesIntoShorthands } from './fold.js';
import {
  collectDeclaredProperties,
  indexFirstDeclarationByProperty
} from './lookup.js';
import {
  getMergeProps,
  tryMergeToShorthand
} from './merge.js';
import {
  getOverriddenLonghands,
  orderDeclarations
} from './order.js';
import { resetsPropertyDeclaredElsewhere } from './reset-hazards.js';

/**
 * Shorthands that keep their non-important longhands in the output, so a mixed
 * `!important` group still merges the important longhands into the shorthand.
 *
 * @type {Set<string>}
 */
const MIXED_IMPORTANT_SHORTHANDS = new Set(['margin', 'padding', 'inset']);

/**
 * Every shorthand paired with its longhands, in declaration order. The
 * shorthand tables never change, so the pairs are listed once rather than on
 * every pass over every rule.
 *
 * @type {Array}
 */
const SHORTHAND_ENTRIES = Object.entries(shorthandMap);

/**
 * Lists, for each longhand, every shorthand it belongs to.
 *
 * @return {Map<string, Array<string>>} Map of longhand name to the shorthand names that include it.
 */
function indexShorthandsByLonghand () {
  const shorthandsByLonghand = new Map();
  for (const [shorthand, longhands] of SHORTHAND_ENTRIES) {
    for (const longhand of longhands) {
      const shorthands = shorthandsByLonghand.get(longhand) || [];
      shorthands.push(shorthand);
      shorthandsByLonghand.set(longhand, shorthands);
    }
  }
  return shorthandsByLonghand;
}

/**
 * The shorthands each longhand belongs to. The shorthand tables never change,
 * so the index is built once.
 *
 * @type {Map<string, Array<string>>}
 */
const SHORTHANDS_BY_LONGHAND = indexShorthandsByLonghand();

// A lone longhand can sometimes become a shorter partial shorthand, e.g.
// column-count -> columns. Derive the exceptions from the merge rules.
const SINGLE_LONGHAND_CANDIDATES = new Set();
for (const [shorthand, longhands] of SHORTHAND_ENTRIES) {
  for (const property of longhands) {
    if (getMergeProps(shorthand, longhands, new Set([property]))) {
      SINGLE_LONGHAND_CANDIDATES.add(property);
    }
  }
}

/**
 * Collects the shorthands a rule declares at least one longhand of, which are
 * the only shorthands that could be assembled from its declarations.
 *
 * @param  {Set} declaredProperties  The property names the rule currently declares.
 * @return {Set}                     The names of the shorthands worth trying.
 */
function collectCandidateShorthands (declaredProperties) {
  const candidateShorthands = new Set();
  for (const property of declaredProperties) {
    for (const shorthand of SHORTHANDS_BY_LONGHAND.get(property) || []) {
      candidateShorthands.add(shorthand);
    }
  }
  return candidateShorthands;
}

/**
 * Functions and syntaxes that an older browser fails to parse, which makes it
 * discard the whole declaration and use the preceding one for that property
 * instead. An earlier declaration in front of one of these is therefore an
 * intentional fallback rather than a redundant duplicate.
 *
 * `var()` is deliberately absent. A custom property is substituted at
 * computed-value time, long after the declaration has been parsed and has
 * already won the cascade, so the declaration in front of it is never reached.
 * That holds even when the referenced custom property was never defined: the
 * property then resolves to its inherited or initial value rather than to the
 * primitive value written above it.
 *
 * @type {Array}
 */
const PARSE_TIME_FALLBACK_MARKERS = ['calc(', 'env(', '-webkit-'];

/**
 * Vendor-prefixed gradient functions that should be removed when the standard
 * version is present. These are obsolete as all modern browsers support the
 * unprefixed versions.
 *
 * @type {Array}
 */
const VENDOR_PREFIXED_GRADIENTS = [
  '-moz-linear-gradient',
  '-webkit-linear-gradient',
  '-o-linear-gradient',
  '-ms-linear-gradient'
];

/**
 * Vendor-prefixed display values that should be removed when the standard
 * version is present. These are obsolete as all modern browsers support the
 * unprefixed versions.
 *
 * @type {Array}
 */
const VENDOR_PREFIXED_DISPLAY_VALUES = [
  '-webkit-box',
  '-ms-flexbox',
  '-webkit-flex'
];

/**
 * Determines whether a value relies on syntax that older browsers cannot parse,
 * which means a preceding declaration for the same property is an intentional
 * fallback rather than a redundant duplicate.
 *
 * @param  {string}  value  The minified CSS value string.
 * @return {boolean}        Whether the value needs an earlier declaration kept behind it.
 */
function needsParseTimeFallback (value) {
  return PARSE_TIME_FALLBACK_MARKERS.some((marker) => {
    return value.includes(marker);
  });
}

/**
 * Determines whether a value uses a vendor-prefixed gradient function.
 *
 * @param  {string}  value  The minified CSS value string.
 * @return {boolean}        Whether the value contains a vendor-prefixed gradient.
 */
function usesVendorPrefixedGradient (value) {
  return VENDOR_PREFIXED_GRADIENTS.some((gradient) => {
    return value.includes(gradient);
  });
}

/**
 * Extracts the standard gradient from a vendor-prefixed gradient value by
 * replacing the vendor prefix with the standard name.
 *
 * @param  {string} value  The minified CSS value string.
 * @return {string}        The value with vendor prefixes replaced.
 */
function normalizeVendorPrefixedGradient (value) {
  let normalized = value;
  for (const prefixedGradient of VENDOR_PREFIXED_GRADIENTS) {
    normalized = normalized.replace(prefixedGradient, 'linear-gradient');
  }
  return normalized;
}

/**
 * Determines whether a value uses a vendor-prefixed display value.
 *
 * @param  {string}  value  The minified CSS value string.
 * @return {boolean}        Whether the value contains a vendor-prefixed display value.
 */
function usesVendorPrefixedDisplayValue (value) {
  return VENDOR_PREFIXED_DISPLAY_VALUES.some((displayValue) => {
    return value === displayValue;
  });
}

/**
 * Normalizes a vendor-prefixed display value to its standard equivalent.
 *
 * @param  {string} value  The minified CSS value string.
 * @return {string}        The normalized display value.
 */
function normalizeVendorPrefixedDisplayValue (value) {
  // Map vendor-prefixed display values to their standard equivalents
  const displayValueMap = {
    '-webkit-box': 'flex',
    '-ms-flexbox': 'flex',
    '-webkit-flex': 'flex'
  };
  return displayValueMap[value] || value;
}

/**
 * Creates the bookkeeping for the declarations that survive deduplication.
 *
 * A dropped declaration leaves an empty slot behind instead of being spliced
 * out, so that every position already recorded stays valid. Two indexes then
 * answer the questions the deduplication loop asks about the survivors: which
 * declaration last set a given property, and which vendor-prefixed
 * declarations are still standing.
 *
 * @return {object} The surviving-declaration bookkeeping.
 */
function createSurvivingDeclarations () {
  return {
    slots: [],
    positionsByProperty: new Map(),
    vendorPrefixedPositions: []
  };
}

/**
 * Records a declaration as surviving, at the end of the output so far.
 *
 * @param {object} survivors    The surviving-declaration bookkeeping.
 * @param {object} declaration  The declaration to keep.
 */
function keepDeclaration (survivors, declaration) {
  const position = survivors.slots.length;
  survivors.slots.push(declaration);
  if (!declaration.property) {
    return;
  }
  const positions = survivors.positionsByProperty.get(declaration.property);
  if (positions) {
    positions.push(position);
  } else {
    survivors.positionsByProperty.set(declaration.property, [position]);
  }
  // Custom properties (`--*`) are named by their author, not vendor-prefixed
  if (declaration.property.startsWith('-') && !declaration.property.startsWith('--')) {
    survivors.vendorPrefixedPositions.push(position);
  }
}

/**
 * Drops a declaration that a later one made redundant. Only the last surviving
 * declaration of a property is ever dropped, which is the one at the end of
 * that property's position list.
 *
 * @param {object} survivors  The surviving-declaration bookkeeping.
 * @param {number} position   The position of the declaration to drop.
 */
function dropDeclaration (survivors, position) {
  const { property } = survivors.slots[position];
  survivors.slots[position] = null;
  survivors.positionsByProperty.get(property).pop();
  const vendorPrefixedEntry = survivors.vendorPrefixedPositions.lastIndexOf(position);
  if (vendorPrefixedEntry !== -1) {
    survivors.vendorPrefixedPositions.splice(vendorPrefixedEntry, 1);
  }
}

/**
 * Finds the surviving declaration that last set a property, which is the one
 * that currently wins the cascade within the rule.
 *
 * @param  {object} survivors  The surviving-declaration bookkeeping.
 * @param  {string} property   The property name to look for.
 * @return {number}            The position of the matching declaration, or -1 when absent.
 */
function findLastPositionOfProperty (survivors, property) {
  const positions = survivors.positionsByProperty.get(property);
  if (!positions?.length) {
    return -1;
  }
  return positions[positions.length - 1];
}

/**
 * Finds all surviving declarations that set a given property, in source order.
 *
 * @param  {object} survivors  The surviving-declaration bookkeeping.
 * @param  {string} property   The property name to look for.
 * @return {Array}             The positions of all matching declarations, in source order.
 */
function findAllPositionsOfProperty (survivors, property) {
  const positions = survivors.positionsByProperty.get(property);
  if (!positions?.length) {
    return [];
  }
  return [...positions];
}

/**
 * Finds the surviving vendor-prefixed declarations that set a prefixed form of
 * a property, such as `-webkit-transform` for `transform`, including legacy
 * spellings like `-webkit-box-flex` for `flex`. Only the prefixed declarations
 * are visited, rather than every survivor.
 *
 * @param  {object} survivors  The surviving-declaration bookkeeping.
 * @param  {string} property   The unprefixed property name.
 * @return {Array}             The positions of the matching declarations, in source order.
 */
function findVendorPrefixedPositions (survivors, property) {
  return survivors.vendorPrefixedPositions.filter((position) => {
    return survivors.slots[position].property.endsWith(property);
  });
}

/**
 * Finds the surviving declaration that last set the unprefixed property a
 * vendor-prefixed declaration spells in prefixed form, such as `transform`
 * for `-moz-transform`.
 *
 * @param  {object} survivors     The surviving-declaration bookkeeping.
 * @param  {string} propertyName  The vendor-prefixed property name.
 * @return {number}               The position of the matching declaration, or -1 when absent.
 */
function findUnprefixedTwinPosition (survivors, propertyName) {
  for (const [property, positions] of survivors.positionsByProperty) {
    const isUnprefixedTwin = (
      !property.startsWith('-') &&
      positions.length &&
      propertyName.endsWith(property)
    );
    if (isUnprefixedTwin) {
      return positions[positions.length - 1];
    }
  }
  return -1;
}

/**
 * Matches the vendor prefix at the start of a property name, such as `-webkit-`.
 *
 * @type {RegExp}
 */
const VENDOR_PREFIX_PATTERN = /^-[a-z]+-/;

/**
 * Minifies a vendor-prefixed declaration's value as the unprefixed property it
 * spells, so that `-webkit-transition: background 300ms` compares equal to
 * `transition: background .3s` once the value optimizations of `transition`
 * apply to it.
 *
 * @param  {object} declaration  The vendor-prefixed declaration object.
 * @return {string}              The value minified under the unprefixed property name.
 */
function minifyValueAsUnprefixedProperty (declaration) {
  const unprefixedProperty = declaration.property.replace(VENDOR_PREFIX_PATTERN, '');
  return minifyValue({ ...declaration, property: unprefixedProperty });
}

/**
 * Reports whether a declaration that survives after a position writes to a
 * longhand that a property also writes. The `all` shorthand writes every
 * property, and an entry without a property name, such as a nested rule, may
 * write anything, so both count.
 *
 * @param  {object}  survivors  The surviving-declaration bookkeeping.
 * @param  {number}  position   The position the property was last set at.
 * @param  {string}  property   The property name that was set.
 * @return {boolean}            Whether a survivor after the position writes to one of the property's longhands.
 */
function isWrittenAfter (survivors, position, property) {
  const writtenLonghands = expandToLeafProperties(property);
  return survivors.slots.slice(position + 1).some((slot) => {
    if (!slot) {
      return false;
    }
    if (!slot.property || slot.property === 'all') {
      return true;
    }
    return [...expandToLeafProperties(slot.property)].some((longhand) => {
      return writtenLonghands.has(longhand);
    });
  });
}

/**
 * Reports whether deduplicating a rule's declarations would keep every one of
 * them. Only an entry without a property name, a property declared more than
 * once, or a vendor-prefixed property can ever be dropped, so a rule without
 * any of them is kept whole.
 *
 * @param  {Array}   declarations  The declarations of a single rule, in source order.
 * @return {boolean}               True when deduplication would keep every declaration.
 */
function hasNothingToDeduplicate (declarations) {
  const seenProperties = new Set();
  for (const declaration of declarations) {
    if (isNestedRule(declaration)) {
      continue;
    }
    const propertyName = declaration.property;
    const isVendorPrefixed = Boolean(propertyName) && propertyName.startsWith('-') && !propertyName.startsWith('--');
    if (!propertyName || isVendorPrefixed || seenProperties.has(propertyName)) {
      return false;
    }
    seenProperties.add(propertyName);
  }
  return true;
}

/**
 * Removes declarations that a later declaration for the same property makes
 * redundant, including vendor-prefixed duplicates, while keeping intentional
 * fallbacks for values that use modern syntax.
 *
 * @param  {Array} declarations  The declarations of a single rule, in source order.
 * @return {Array}               The surviving declarations, in source order.
 */
function deduplicateDeclarations (declarations) {
  if (declarations.length === 1 && declarations[0].property && !declarations[0].property.startsWith('-')) {
    return declarations;
  }
  // An unchanged list is kept, so everything memoized for it stays valid
  if (hasNothingToDeduplicate(declarations)) {
    return declarations;
  }
  const survivors = createSurvivingDeclarations();

  for (const declaration of declarations) {
    if (isNestedRule(declaration)) {
      keepDeclaration(survivors, declaration);
      continue;
    }

    const propertyName = declaration.property;
    if (!propertyName) {
      continue;
    }

    const minifiedValue = minifyValue(declaration);

    // A vendor-prefixed property that repeats the value of its unprefixed
    // form is dead code for browsers that read the unprefixed one
    if (propertyName.startsWith('-') && !propertyName.startsWith('--')) {
      const twinPosition = findUnprefixedTwinPosition(survivors, propertyName);
      if (twinPosition !== -1 && minifyValue(survivors.slots[twinPosition]) === minifyValueAsUnprefixedProperty(declaration)) {
        continue;
      }
    }

    let previousPosition = findLastPositionOfProperty(survivors, propertyName);

    // An unprefixed property with the same value also replaces every prefixed form of it
    let prefixedPositions = [];
    if (!propertyName.startsWith('-')) {
      prefixedPositions = findVendorPrefixedPositions(survivors, propertyName);
    }

    for (const prefixedPosition of prefixedPositions) {
      const prefixedValue = minifyValueAsUnprefixedProperty(survivors.slots[prefixedPosition]);
      if (minifiedValue === prefixedValue) {
        dropDeclaration(survivors, prefixedPosition);
      }
    }

    // For display property, remove vendor-prefixed values when standard version is present
    if (propertyName === 'display' && !usesVendorPrefixedDisplayValue(minifiedValue)) {
      const allPositions = findAllPositionsOfProperty(survivors, propertyName);
      for (const position of allPositions) {
        const existingValue = minifyValue(survivors.slots[position]);
        if (
          usesVendorPrefixedDisplayValue(existingValue) &&
          normalizeVendorPrefixedDisplayValue(existingValue) === minifiedValue
        ) {
          dropDeclaration(survivors, position);
        }
      }
      // Recalculate previous position after dropping declarations
      previousPosition = findLastPositionOfProperty(survivors, propertyName);
    }

    if (previousPosition !== -1) {
      const previousValue = minifyValue(survivors.slots[previousPosition]);

      if (previousValue.includes('!important') && !minifiedValue.includes('!important')) {
        continue;
      }

      // An identical declaration that nothing after the earlier one writes to
      // already holds its value, so the earlier one keeps its place
      if (minifiedValue === previousValue && !isWrittenAfter(survivors, previousPosition, propertyName)) {
        continue;
      }

      // When the current value is a simple value that all browsers understand,
      // remove ALL previous declarations of the same property since the current
      // one works everywhere and makes all earlier ones redundant
      if (!needsParseTimeFallback(minifiedValue)) {
        const allPositions = findAllPositionsOfProperty(survivors, propertyName);
        for (const position of allPositions) {
          dropDeclaration(survivors, position);
        }
        keepDeclaration(survivors, declaration);
        continue;
      }

      // When the current value is a standard gradient and the previous value
      // is a vendor-prefixed version of the same gradient, remove the prefixed one
      if (
        !usesVendorPrefixedGradient(minifiedValue) &&
        usesVendorPrefixedGradient(previousValue) &&
        normalizeVendorPrefixedGradient(previousValue) === minifiedValue
      ) {
        dropDeclaration(survivors, previousPosition);
        keepDeclaration(survivors, declaration);
        continue;
      }

      // When the current value is a standard display value and the previous value
      // is a vendor-prefixed version that maps to the same standard value, remove the prefixed one
      if (
        !usesVendorPrefixedDisplayValue(minifiedValue) &&
        usesVendorPrefixedDisplayValue(previousValue) &&
        normalizeVendorPrefixedDisplayValue(previousValue) === minifiedValue
      ) {
        dropDeclaration(survivors, previousPosition);
        keepDeclaration(survivors, declaration);
        continue;
      }

      // Fallbacks for functions older browsers cannot parse should be kept
      if (needsParseTimeFallback(minifiedValue) && !needsParseTimeFallback(previousValue)) {
        keepDeclaration(survivors, declaration);
        continue;
      }

      // Otherwise override previous identical property
      dropDeclaration(survivors, previousPosition);
    }

    keepDeclaration(survivors, declaration);
  }

  return survivors.slots.filter((slot) => {
    return slot !== null;
  });
}

/**
 * Indexes the position of the first declaration of each property, which is the
 * earliest position a property can occupy within the rule.
 *
 * @param  {Array} declarations  The declarations of a single rule, in source order.
 * @return {Map}                 Map of property name to its first index.
 */
function indexFirstDeclarationOfEachProperty (declarations) {
  const firstIndexByProperty = new Map();
  declarations.forEach((declaration, index) => {
    if (declaration.property && !firstIndexByProperty.has(declaration.property)) {
      firstIndexByProperty.set(declaration.property, index);
    }
  });
  return firstIndexByProperty;
}

/**
 * Removes longhand declarations that appear before a shorthand which resets
 * them, since the shorthand discards whatever the earlier longhand set.
 *
 * @param  {Array} declarations  The declarations of a single rule, in source order.
 * @return {Array}               The declarations without the overridden longhands.
 */
function removeLonghandsOverriddenByShorthands (declarations) {
  const propertiesToRemove = new Set();
  // A longhand precedes the shorthand exactly when its first occurrence does,
  // so one index of first positions answers every shorthand's question.
  const firstIndexByProperty = indexFirstDeclarationOfEachProperty(declarations);

  declarations.forEach((declaration, shorthandIndex) => {
    if (!declaration.property || !shorthandMap[declaration.property]) {
      return;
    }
    const overridden = getOverriddenLonghands(declaration.property);
    for (const longhandProperty of overridden) {
      const longhandIndex = firstIndexByProperty.get(longhandProperty);
      if (longhandIndex !== undefined && longhandIndex < shorthandIndex) {
        propertiesToRemove.add(longhandProperty);
      }
    }
  });

  return declarations.filter((declaration) => {
    return !propertiesToRemove.has(declaration.property);
  });
}

/**
 * Collects the longhand properties that a newly built shorthand replaces. For
 * shorthands that tolerate a mixed `!important` group, the important longhands
 * stay in the output so they keep winning over the shorthand.
 *
 * @param  {string} shorthandName         The shorthand that was built.
 * @param  {Array}  mergeableProperties   The longhand property names the shorthand covers.
 * @param  {Array}  relevantDeclarations  The declarations the shorthand was built from.
 * @return {Array}                        The longhand property names to drop.
 */
function getReplacedLonghands (shorthandName, mergeableProperties, relevantDeclarations) {
  const importantFlags = relevantDeclarations.map((declaration) => {
    return minifyValue(declaration).includes('!important');
  });
  const hasMixedImportant = (
    importantFlags.includes(true) &&
    importantFlags.includes(false)
  );
  if (!hasMixedImportant || !MIXED_IMPORTANT_SHORTHANDS.has(shorthandName)) {
    return mergeableProperties;
  }
  const declarationByProperty = indexFirstDeclarationByProperty(relevantDeclarations);
  return mergeableProperties.filter((property) => {
    const declaration = declarationByProperty.get(property);
    return declaration && !minifyValue(declaration).includes('!important');
  });
}

/**
 * Drops shorthands whose longhands are entirely consumed by a higher-level
 * shorthand built in the same pass. For example, `background-position` (x + y)
 * is redundant once `background` has consumed those same longhands.
 *
 * @param  {Array} builtDeclarations  The shorthand declarations built in one pass.
 * @return {Array}                    The shorthand declarations that are not subsumed.
 */
function removeSubsumedShorthands (builtDeclarations) {
  return builtDeclarations.filter((declaration) => {
    const longhands = shorthandMap[declaration.property];
    if (!longhands) {
      return true;
    }
    const isSubsumedByOtherShorthand = builtDeclarations.some((other) => {
      if (other === declaration || !shorthandMap[other.property]) {
        return false;
      }
      const otherLonghands = getLonghandsOf(other.property);
      return longhands.every((longhand) => {
        return otherLonghands.has(longhand);
      });
    });
    return !isSubsumedByOtherShorthand;
  });
}

/**
 * Checks whether a declaration that the shorthand does not replace, but that
 * sets one of the same longhands, sits between the longhands it does replace.
 * Moving the shorthand up to the first of them would reverse which of the two
 * wins the cascade, so the shorthand must not be built.
 *
 * @param  {Array}   declarations       The declarations of a single rule, in source order.
 * @param  {string}  shorthand          The shorthand property name being built.
 * @param  {Array}   replacedLonghands  The longhand property names the shorthand replaces.
 * @return {boolean}                    Whether a shared, non-replaced declaration sits between the replaced longhands.
 */
function hasInterveningSharedLonghand (declarations, shorthand, replacedLonghands) {
  const isReplaced = (declaration) => {
    return replacedLonghands.includes(declaration.property);
  };
  const firstIndex = declarations.findIndex(isReplaced);
  const lastIndex = declarations.findLastIndex(isReplaced);
  const shorthandLeaves = expandToLeafProperties(shorthand);
  return declarations.some((declaration, index) => {
    if (index <= firstIndex || index >= lastIndex || !declaration.property || isReplaced(declaration)) {
      return false;
    }
    if (minifyValue(declaration).includes('!important')) {
      return false;
    }
    return [...expandToLeafProperties(declaration.property)].some((leaf) => {
      return shorthandLeaves.has(leaf);
    });
  });
}

/**
 * Places each built shorthand where the first longhand it replaces stood. The
 * declarations after that point keep their place, so an edge declaration that
 * followed the longhands still overrides the shorthand, as it did before.
 *
 * @param  {Array} declarations        The declarations of a single rule, in source order.
 * @param  {Set}   replacedProperties  The longhand property names the built shorthands replace.
 * @param  {Array} builtEntries        The surviving built shorthands, each with the longhands it replaces.
 * @return {Array}                     The declarations with the built shorthands in place of their longhands.
 */
function placeBuiltShorthands (declarations, replacedProperties, builtEntries) {
  const insertionsByIndex = new Map();
  for (const { declaration, replacedLonghands } of builtEntries) {
    const index = declarations.findIndex((entry) => {
      return replacedLonghands.includes(entry.property);
    });
    insertionsByIndex.set(index, [...(insertionsByIndex.get(index) || []), declaration]);
  }
  return declarations.flatMap((declaration, index) => {
    if (!replacedProperties.has(declaration.property)) {
      return [declaration];
    }
    return insertionsByIndex.get(index) || [];
  });
}

/**
 * Builds every shorthand that the remaining longhands support, repeating until
 * no further shorthand can be created, so that shorthands built from other
 * shorthands (such as `border` from `border-width`) are also collapsed.
 *
 * @param  {Array}  declarations  The declarations of a single rule.
 * @param  {object} context       The minification context with registered custom property data.
 * @return {Array}                The declarations with longhands merged into shorthands.
 */
function mergeLonghandsIntoShorthands (declarations, context) {
  let result = declarations;
  let builtShorthand = true;

  while (builtShorthand) {
    builtShorthand = false;
    // Every shorthand asks the same questions of the same declarations, so the
    // set of declared properties is gathered once per pass rather than rescanned
    // for each of the dozens of shorthand families.
    const declaredProperties = collectDeclaredProperties(result);
    // Most rules declare none of a given shorthand's longhands, so those
    // shorthands are skipped before any of their merge checks run.
    const candidateShorthands = collectCandidateShorthands(declaredProperties);
    if (!candidateShorthands.size) {
      break;
    }
    const replacedProperties = new Set();
    const builtEntries = [];

    for (const [shorthand, longhands] of SHORTHAND_ENTRIES) {
      if (!candidateShorthands.has(shorthand) || declaredProperties.has(shorthand)) {
        continue;
      }
      const mergeableProperties = getMergeProps(shorthand, longhands, declaredProperties);
      if (!mergeableProperties) {
        continue;
      }
      // Assembling a shorthand also resets the properties it cannot express, so
      // a rule only collapses into one when nothing else in the stylesheet
      // relies on a value that reset would discard.
      if (resetsPropertyDeclaredElsewhere(shorthand, declaredProperties, context)) {
        continue;
      }
      const mergeablePropertySet = new Set(mergeableProperties);
      const relevantDeclarations = result.filter((declaration) => {
        return mergeablePropertySet.has(declaration.property);
      });
      const mergedValue = tryMergeToShorthand(mergeableProperties, relevantDeclarations, shorthand, context);
      if (!mergedValue) {
        continue;
      }

      const replacedLonghands = getReplacedLonghands(shorthand, mergeableProperties, relevantDeclarations);
      if (hasInterveningSharedLonghand(result, shorthand, replacedLonghands)) {
        continue;
      }
      builtEntries.push({
        declaration: {
          type: 'declaration',
          property: shorthand,
          value: mergedValue,
          isAssembledShorthand: true
        },
        replacedLonghands
      });
      for (const property of replacedLonghands) {
        replacedProperties.add(property);
      }
    }

    if (builtEntries.length) {
      const survivingDeclarations = removeSubsumedShorthands(builtEntries.map(({ declaration }) => {
        return declaration;
      }));
      const survivingEntries = builtEntries.filter(({ declaration }) => {
        return survivingDeclarations.includes(declaration);
      });
      result = placeBuiltShorthands(result, replacedProperties, survivingEntries);
      builtShorthand = true;
    }
  }

  return result;
}

/**
 * Deduplicates, merges, and optimizes CSS declarations within a rule block. Removes overridden longhands, collapses longhands into shorthands, and preserves intentional fallbacks.
 *
 * @param  {Array}  declarations  The array of CSS declaration objects to process.
 * @param  {object} context       The minification context with registered custom property data.
 * @return {Array}                A new array of optimized and reordered declaration objects.
 */
function processDeclarations (declarations, context) {
  if (declarations.length === 1) {
    const entry = declarations[0];
    if (isNestedRule(entry) || (entry.property && !entry.property.startsWith('-') && !SINGLE_LONGHAND_CANDIDATES.has(entry.property))) {
      return declarations;
    }
  }
  let result = deduplicateDeclarations(declarations);
  result = removeLonghandsOverriddenByShorthands(result);
  result = absorbBackgroundLonghandsIntoShorthand(result);
  result = mergeLonghandsIntoShorthands(result, context);
  result = foldLonghandOverridesIntoShorthands(result, context);
  result = hoistCssWideKeywordsIntoShorthands(result, context);
  result = splitBorderEdgesIntoTrio(result);
  result = collapseBorderTrioWithPerEdgeOverrides(result, context);

  return orderDeclarations(result);
}

export {
  deduplicateDeclarations,
  processDeclarations
};
