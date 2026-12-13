/**
 * @file Detects and removes rules that produce no CSS output once minified.
 */

const EMPTY_GROUPING_RULE_TYPES = new Set([
  'container',
  'media',
  'supports'
]);

/**
 * Determines whether a rule is effectively empty, containing no meaningful
 * CSS output after minification. A style rule is effectively empty when it
 * has no declarations, or all of its entries are recursively empty nested
 * rules. A grouping rule is effectively empty when all of its entries are
 * non-important comments or recursively empty rules.
 *
 * @param  {object}  rule  The AST rule node to evaluate.
 * @return {boolean}       True if the rule produces no CSS output.
 */
function isRuleEffectivelyEmpty (rule) {
  if (rule.type === 'rule') {
    const entries = rule.declarations || [];
    if (entries.length === 0) {
      return true;
    }
    return entries.every((entry) => {
      return entry.type === 'rule' && isRuleEffectivelyEmpty(entry);
    });
  }
  if (!EMPTY_GROUPING_RULE_TYPES.has(rule.type) || !Array.isArray(rule.rules)) {
    return false;
  }
  return rule.rules.every((entry) => {
    if (entry.type === 'comment') {
      return !entry.comment?.startsWith('!');
    }
    if (entry.type === 'rule' || EMPTY_GROUPING_RULE_TYPES.has(entry.type)) {
      return isRuleEffectivelyEmpty(entry);
    }
    return false;
  });
}

/**
 * Filters out effectively empty rules from the rules array, preventing
 * empty rules from being nested into parent rules during later
 * optimization passes and producing incorrect non-empty output.
 *
 * @param  {Array} rules  The AST rule nodes to filter.
 * @return {Array}        A new array with effectively empty rules removed.
 */
function removeEmptyRules (rules) {
  // The common pass removes nothing, which is found out without building an
  // array, so later passes keep sharing the rule list they were handed
  const firstEmptyIndex = rules.findIndex((rule) => {
    return isRuleEffectivelyEmpty(rule);
  });
  if (firstEmptyIndex === -1) {
    return rules;
  }
  return rules.filter((rule) => {
    return !isRuleEffectivelyEmpty(rule);
  });
}

export {
  removeEmptyRules
};
