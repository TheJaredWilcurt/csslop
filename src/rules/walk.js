/**
 * @file Walks the lists of entries a parsed stylesheet nests inside one another, so each phase of the minifier can rewrite the lists it cares about without knowing where every kind of rule keeps its children.
 */

/**
 * Reports whether an entry is a style rule, meaning a selector list and the
 * body of declarations and nested rules it applies to.
 *
 * @param  {object}  entry  The AST entry.
 * @return {boolean}        Whether the entry is a style rule.
 */
function isStyleRule (entry) {
  return entry.type === 'rule';
}

/**
 * The grouping at-rules that may be nested inside a style rule, where their
 * body applies to the elements the style rule selects, such as the `@supports`
 * of `a { @supports (display: grid) { color: red } }`.
 *
 * @type {Set<string>}
 */
const NESTABLE_GROUPING_RULE_TYPES = new Set([
  'container',
  'layer',
  'media',
  'scope',
  'starting-style',
  'supports'
]);

/**
 * Reports whether an entry written among the declarations of a style rule is
 * a nested rule rather than a declaration: either a nested style rule, or a
 * nested grouping at-rule.
 *
 * @param  {object}  entry  The AST entry.
 * @return {boolean}        Whether the entry is a nested rule.
 */
function isNestedRule (entry) {
  return isStyleRule(entry) || NESTABLE_GROUPING_RULE_TYPES.has(entry.type);
}

/**
 * Rewrites every list of sibling entries in a stylesheet: the stylesheet
 * itself, the body of each grouping at-rule, and the body of each style rule,
 * which holds its nested rules among its declarations. The innermost lists are
 * rewritten first, so a list is only rewritten once the entries it holds are.
 *
 * @param  {Array}                  rules        The sibling AST entries.
 * @param  {function(Array): Array} rewriteList  Rewrites one list of sibling entries.
 * @return {Array}                               The rewritten sibling entries.
 */
function rewriteRuleLists (rules, rewriteList) {
  for (const entry of rules) {
    if (isStyleRule(entry) && entry.declarations) {
      entry.declarations = rewriteRuleLists(entry.declarations, rewriteList);
    } else if (entry.rules) {
      entry.rules = rewriteRuleLists(entry.rules, rewriteList);
    }
  }
  return rewriteList(rules);
}

/**
 * Rewrites the lists of style declarations found among a list of sibling
 * entries, and within the entries nested inside them.
 *
 * @param  {Array}                  rules              The sibling AST entries.
 * @param  {function(Array): Array} rewriteList        Rewrites one list of style declarations.
 * @param  {boolean}                isInsideStyleRule  Whether the entries are nested inside a style rule.
 * @return {Array}                                     The same sibling entries.
 */
function rewriteNestedStyleDeclarationLists (rules, rewriteList, isInsideStyleRule) {
  for (const entry of rules) {
    if (isStyleRule(entry) && entry.declarations) {
      entry.declarations = rewriteList(entry.declarations);
      rewriteNestedStyleDeclarationLists(entry.declarations, rewriteList, true);
    } else if (entry.rules) {
      if (isInsideStyleRule) {
        entry.rules = rewriteList(entry.rules);
      }
      rewriteNestedStyleDeclarationLists(entry.rules, rewriteList, isInsideStyleRule);
    }
  }
  return rules;
}

/**
 * Rewrites every list that holds style declarations, meaning the declarations
 * that style an element: the body of each style rule, and the body of each
 * at-rule nested inside a style rule, such as the `@media` of
 * `a { @media print { color: red } }`. The descriptors of an at-rule such as
 * `@font-face` describe something other than an element, so their lists are
 * left alone. Each list still holds the nested rules written among its
 * declarations, which the rewrite has to keep.
 *
 * @param  {Array}                  rules        The top-level AST entries.
 * @param  {function(Array): Array} rewriteList  Rewrites one list of style declarations.
 * @return {Array}                               The same top-level entries.
 */
function rewriteStyleDeclarationLists (rules, rewriteList) {
  return rewriteNestedStyleDeclarationLists(rules, rewriteList, false);
}

/**
 * Visits every style rule of a stylesheet, at any depth, whether it is nested
 * inside a grouping at-rule or inside another style rule. A rule is visited
 * before the rules nested inside it.
 *
 * @param {Array}                  rules  The sibling AST entries.
 * @param {function(object): void} visit  Called with each style rule.
 */
function forEachStyleRule (rules, visit) {
  for (const entry of rules) {
    if (isStyleRule(entry)) {
      visit(entry);
    }
    const nestedEntries = isStyleRule(entry) ? entry.declarations : entry.rules;
    if (nestedEntries) {
      forEachStyleRule(nestedEntries, visit);
    }
  }
}

export {
  forEachStyleRule,
  isNestedRule,
  isStyleRule,
  rewriteRuleLists,
  rewriteStyleDeclarationLists
};
