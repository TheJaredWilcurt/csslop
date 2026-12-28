/**
 * @file Combines consecutive nested rules that share a declaration body and a specificity into one rule with a comma-separated selector list.
 */

import { canShareSelectorList } from '../selectors.js';

import {
  compareSpecificity,
  maxSelectorSpecificity
} from './specificity.js';
import { holdsSameEntries } from './syntax-tree.js';

/**
 * Builds a normalized signature of a rule's declaration body, or null when the
 * rule contains anything other than plain declarations (e.g. nested rules).
 *
 * @param  {object}      rule  The AST rule node.
 * @return {string|null}       The sorted "property:value" signature, or null.
 */
function nestedRuleBodySignature (rule) {
  const declarations = rule.declarations || [];
  if (declarations.length === 0) {
    return null;
  }
  const isAllPlainDeclarations = declarations.every((declaration) => {
    return declaration.type === 'declaration' && declaration.property;
  });
  if (!isAllPlainDeclarations) {
    return null;
  }
  return declarations
    .map((declaration) => {
      return declaration.property + ':' + (declaration.value || '').trim();
    })
    .sort()
    .join(';');
}

/**
 * Determines whether two nested rules can be merged into a shared selector list.
 * They must have identical declaration bodies and the same specificity level,
 * since comma-separated nested selectors share the highest specificity of the
 * group (like `:is()`).
 *
 * @param  {object}  first   The first nested rule.
 * @param  {object}  second  The second nested rule.
 * @return {boolean}         Whether the two nested rules may be merged.
 */
function nestedRulesMergeable (first, second) {
  if (!first.selectors?.length || !second.selectors?.length || !canShareSelectorList(first.selectors, second.selectors)) {
    return false;
  }
  const firstSignature = nestedRuleBodySignature(first);
  if (firstSignature === null || firstSignature !== nestedRuleBodySignature(second)) {
    return false;
  }
  const firstSpecificity = maxSelectorSpecificity(first.selectors.join(','));
  const secondSpecificity = maxSelectorSpecificity(second.selectors.join(','));
  return compareSpecificity(firstSpecificity, secondSpecificity) === 0;
}

/**
 * Determines whether two nested rules use the exact same selector list. Two
 * adjacent rules with the same selectors read like one rule whose body is
 * both bodies in order, so they can always be combined.
 *
 * @param  {object}  first   The first nested rule.
 * @param  {object}  second  The second nested rule.
 * @return {boolean}         Whether both rules have the same selector list.
 */
function nestedRulesShareSelectors (first, second) {
  if (!first.selectors?.length || first.selectors.length !== second.selectors?.length) {
    return false;
  }
  return first.selectors.every((selector, index) => {
    return selector.trim() === second.selectors[index].trim();
  });
}

/**
 * Combines two adjacent nested rules that share a selector list into one rule
 * whose body keeps the earlier body before the later one.
 *
 * @param  {object} first   The earlier nested rule.
 * @param  {object} second  The later nested rule.
 * @return {object}         The combined nested rule.
 */
function combineNestedRuleBodies (first, second) {
  return {
    ...first,
    declarations: mergeConsecutiveNestedRules([
      ...(first.declarations || []),
      ...(second.declarations || [])
    ])
  };
}

/**
 * Merges the consecutive nested rules held in the body of a nested rule,
 * copying the rule only when its body changed.
 *
 * @param  {object} declaration  An entry of a parent rule's body.
 * @return {object}              The entry, or a copy of it holding the merged body.
 */
function mergeNestedRuleBody (declaration) {
  if (declaration.type !== 'rule' || !declaration.declarations) {
    return declaration;
  }
  const declarations = mergeConsecutiveNestedRules(declaration.declarations);
  if (declarations === declaration.declarations) {
    return declaration;
  }
  return {
    ...declaration,
    declarations
  };
}

/**
 * Recursively merges consecutive nested rules within a declaration list when
 * they share identical bodies and specificity, combining their selector lists.
 * A list with nothing to merge is handed back as it is, so the passes after
 * this one can tell that nothing changed.
 *
 * @param  {Array} declarations  The declaration/nested-rule entries of a parent rule.
 * @return {Array}               The declaration list with mergeable nested rules combined.
 */
function mergeConsecutiveNestedRules (declarations) {
  if (!declarations.some((entry) => entry.type === 'rule')) {
    return declarations;
  }
  const recursed = declarations.map(mergeNestedRuleBody);

  const result = [];
  for (const declaration of recursed) {
    const previous = result[result.length - 1];
    const followsNestedRule = (
      declaration.type === 'rule' &&
      previous?.type === 'rule'
    );
    if (followsNestedRule && nestedRulesShareSelectors(previous, declaration)) {
      result[result.length - 1] = combineNestedRuleBodies(previous, declaration);
      continue;
    }
    if (followsNestedRule && nestedRulesMergeable(previous, declaration)) {
      result[result.length - 1] = {
        ...previous,
        selectors: [...previous.selectors, ...declaration.selectors]
      };
      continue;
    }
    result.push(declaration);
  }
  // Every merge replaces or drops an entry, so a list holding the same entries merged nothing
  return holdsSameEntries(result, declarations) ? declarations : result;
}

/**
 * Merges the mergeable nested rules within one entry of a list: the body of a
 * style rule, or every rule of an `@media` or `@layer` block. The entry is
 * copied only when something merged, rather than rewritten in place.
 *
 * @param  {object} rule  The AST entry.
 * @return {object}       The entry, or a copy of it holding the merged rules.
 */
function mergeNestedRulesOfEntry (rule) {
  if (rule.type === 'rule' && rule.declarations) {
    const declarations = mergeConsecutiveNestedRules(rule.declarations);
    return declarations === rule.declarations ? rule : { ...rule, declarations };
  }
  if ((rule.type === 'media' || rule.type === 'layer') && rule.rules) {
    const nestedRules = mergeIdenticalNestedRules(rule.rules);
    return nestedRules === rule.rules ? rule : { ...rule, rules: nestedRules };
  }
  return rule;
}

/**
 * Merges mergeable nested rules within every rule's body across the stylesheet,
 * recursing into `@media` and `@layer` blocks. Top-level rules are not merged
 * here, since only nested (comma-grouped) selectors share specificity. Every
 * change is written as a new entry, and a list with nothing to merge is
 * handed back as it is, so the change shows in the list that is returned.
 *
 * @param  {Array} rules  The AST rule nodes to process.
 * @return {Array}        The rules with mergeable nested rules combined.
 */
function mergeIdenticalNestedRules (rules) {
  const mergedRules = rules.map(mergeNestedRulesOfEntry);
  return holdsSameEntries(mergedRules, rules) ? rules : mergedRules;
}

export {
  mergeIdenticalNestedRules
};
