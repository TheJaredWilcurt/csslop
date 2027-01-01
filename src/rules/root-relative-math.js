/**
 * @file Restates the `rem` lengths inside the math functions of the declarations on `:root` as `em`, since on the root element both measure the same font size.
 */

import { isCustomProperty } from '../utilities.js';
import { restateRemAsEmInMathFunctions } from '../value/math/index.js';

import { forEachStyleRule } from './walk.js';

/**
 * The properties that set the font size of their element, whose `em` lengths
 * measure the font size of the parent instead. On the root element that is not
 * the font size `rem` measures, so `em` and `rem` only match elsewhere.
 *
 * @type {Set<string>}
 */
const PARENT_FONT_SIZE_PROPERTIES = new Set([
  'font',
  'font-size'
]);

/**
 * Reports whether every selector of a rule selects the root element, and so
 * nothing else that `em` and `rem` could measure differently.
 *
 * @param  {Array<string>} selectors  The rule's selectors.
 * @return {boolean}                  Whether the rule only selects `:root`.
 */
function selectsOnlyRootElement (selectors) {
  return selectors.length > 0 && selectors.every((selector) => {
    return selector === ':root';
  });
}

/**
 * Reports whether a declaration's `em` and `rem` lengths measure the same font
 * size when it is declared on the root element. Custom properties keep their
 * token stream as written, so they are left alone too.
 *
 * @param  {object}  declaration  The AST entry, which may be a declaration or a nested rule.
 * @return {boolean}              Whether the declaration's `rem` lengths may be written in `em`.
 */
function isRootRelativeDeclaration (declaration) {
  if (declaration.type !== 'declaration' || typeof declaration.value !== 'string') {
    return false;
  }
  const property = declaration.property?.toLowerCase() ?? '';
  return !isCustomProperty(property) && !PARENT_FONT_SIZE_PROPERTIES.has(property);
}

/**
 * Rewrites the `rem` lengths of the math functions in each declaration of a
 * rule that selects only `:root`, so that the math functions resolve as `em`.
 * The declarations are rewritten in place, before any pass compares them.
 *
 * @param  {Array} rules  The top-level AST entries.
 * @return {Array}        The same top-level entries.
 */
function resolveRootRelativeMathUnits (rules) {
  forEachStyleRule(rules, (rule) => {
    if (!selectsOnlyRootElement(rule.selectors || [])) {
      return;
    }
    for (const declaration of rule.declarations || []) {
      if (isRootRelativeDeclaration(declaration)) {
        declaration.value = restateRemAsEmInMathFunctions(declaration.value);
      }
    }
  });
  return rules;
}

export { resolveRootRelativeMathUnits };
