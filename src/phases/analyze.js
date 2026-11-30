/**
 * @file The third phase of minification: answers the questions about the whole stylesheet that the later phases ask of each rule, before any rule is rewritten.
 */

import { createMinifyContext } from '../context.js';
import { recordStylesheetDeclaredProperties } from '../declarations/reset-hazards.js';
import { registerCustomProperties } from '../rules/property.js';

/**
 * Builds the minification context of a stylesheet: which custom properties
 * the stylesheet registers, with which syntax, and which properties it
 * declares anywhere, so a shorthand assembled later never silently resets a
 * value set elsewhere.
 *
 * @param  {Array}  rules  The top-level AST entries, already cleaned.
 * @return {object}        The minification context of the stylesheet.
 */
function analyzeStylesheet (rules) {
  const context = createMinifyContext();
  registerCustomProperties(rules, context);
  recordStylesheetDeclaredProperties(rules, context);
  return context;
}

export { analyzeStylesheet };
