/**
 * @file Removes style rules that a later, identical sibling rule makes redundant.
 */

import { isCustomProperty } from '../utilities.js';
import { minifyValue } from '../value/minify.js';

import { unescapeIdent } from './normalize.js';
import { isStyleRule } from './walk.js';

/**
 * Describes what a declaration sets: its property and the value it holds once
 * minified, so two spellings of the same value, such as `#f00` and `red`,
 * describe the same declaration. A custom property holds the exact token
 * stream it was written as, so its value is described as it is.
 *
 * @param  {object} declaration  The declaration node.
 * @return {string}              The description of the declaration.
 */
function describeDeclarationContent (declaration) {
  const property = unescapeIdent(declaration.property || '');
  if (isCustomProperty(property)) {
    return property + ':' + declaration.value;
  }
  return property + ':' + minifyValue(declaration);
}

/**
 * Describes the content of an entry of a rule body, whatever kind of entry it
 * is. An entry other than a declaration or a style rule, such as a nested
 * `@media` block, is described by its whole content.
 *
 * @param  {object} entry  The AST entry.
 * @return {string}        The description of the entry.
 */
function describeEntryContent (entry) {
  if (entry.type === 'declaration') {
    return describeDeclarationContent(entry);
  }
  if (isStyleRule(entry)) {
    return describeStyleRuleContent(entry);
  }
  return JSON.stringify(entry);
}

/**
 * Describes everything a style rule applies: the set of selectors it matches,
 * in any order and without repeats, and the content of its body in order.
 * Two rules with the same description style every element the same way.
 *
 * @param  {object} rule  The style rule.
 * @return {string}       The description of the rule.
 */
function describeStyleRuleContent (rule) {
  const selectors = [...new Set(rule.selectors)].sort();
  const body = (rule.declarations || []).map(describeEntryContent);
  return JSON.stringify([selectors, body]);
}

/**
 * Reports whether an entry separates the style rules on either side of it,
 * meaning it is neither a style rule nor a comment. Such an entry, like an
 * `@media` block, may hold a rule that only the earlier of two identical rules
 * makes redundant, which the optimization passes can only tell while the
 * earlier rule is still in place.
 *
 * @param  {object}  entry  The sibling AST entry.
 * @return {boolean}        Whether the entry separates the style rules around it.
 */
function separatesStyleRules (entry) {
  return !isStyleRule(entry) && entry.type !== 'comment';
}

/**
 * Removes every style rule that an identical style rule later in the same
 * list repeats, as long as nothing but other style rules is written between
 * the two. The later rule sets the same values on the same elements with the
 * same specificity, and comes later in the cascade, so the earlier one never
 * decides any value.
 *
 * @param  {Array} entries  The sibling AST entries.
 * @return {Array}          The entries without the rules a later identical rule repeats.
 */
function removeEarlierIdenticalRules (entries) {
  const laterRuleContents = new Set();
  const keptEntries = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (separatesStyleRules(entry)) {
      laterRuleContents.clear();
    }
    if (!isStyleRule(entry) || !entry.selectors?.length) {
      keptEntries.push(entry);
      continue;
    }
    const content = describeStyleRuleContent(entry);
    if (!laterRuleContents.has(content)) {
      laterRuleContents.add(content);
      keptEntries.push(entry);
    }
  }
  return keptEntries.reverse();
}

export { removeEarlierIdenticalRules };
