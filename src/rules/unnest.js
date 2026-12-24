/**
 * @file Writes the nested style rules a stylesheet was written with out as the flat rules they stand for, wherever the optimization passes can nest the flat rules again, so those passes start from flat rules and only build the nesting that pays off.
 */

import { FOLDABLE_GROUPING_BLOCK_TYPES } from './optimize/at-rules.js';
import {
  containsNestingSelector,
  containsPseudoElement
} from './selectors.js';
import { isStyleRule } from './walk.js';

/**
 * The characters that may directly follow the nesting selector at the start
 * of a nested selector for the selector to be written flat by appending what
 * follows the `&` to its parent: whatever starts a simple selector that can
 * continue a compound (a class, an ID, an attribute selector, or a pseudo-
 * class), or a combinator. A type selector, as in `&div`, has to come first in
 * a compound, so it could not be appended to the parent.
 *
 * @type {Set<string>}
 */
const PARENT_CONTINUATION_CHARACTERS = new Set(['.', '#', '[', ':', '>', '+', '~', ' ', '\t', '\n', '\r', '\f']);

/**
 * Reports whether an entry of a rule's body is a declaration, or a comment
 * written among the declarations.
 *
 * @param  {object}  entry  An entry of a rule's body.
 * @return {boolean}        True when the entry is a declaration or a comment.
 */
function isDeclarationOrComment (entry) {
  return entry.type === 'declaration' || entry.type === 'comment';
}

/**
 * Reports whether a selector list is one a rule can be nested under once it
 * is written flat. The optimization passes only nest rules under a rule with a
 * single selector, a pseudo-element cannot be written in front of anything,
 * and a selector that refers to a parent of its own through `&` has no flat
 * form.
 *
 * @param  {Array}   selectors  The selectors of a rule.
 * @return {boolean}            True when the selectors can host flat rules.
 */
function canHostFlatRules (selectors) {
  if (selectors?.length !== 1) {
    return false;
  }
  return !containsPseudoElement(selectors[0]) && !containsNestingSelector(selectors[0]);
}

/**
 * Writes a nested selector out as the flat selector it stands for under its
 * parent selector. Only a selector the optimization passes can nest again is
 * written flat: one that starts with the `&` its parent replaces, or one with
 * no `&` at all, which is relative to its parent as if it started with `& `. A
 * `&` anywhere else, such as in `.x &` or `& &`, keeps the selector nested.
 *
 * @param  {string}      parentSelector  The selector of the parent rule.
 * @param  {string}      nestedSelector  The selector of the nested rule.
 * @return {string|null}                 The flat selector, or null when the nested selector cannot be written flat.
 */
function writeFlatSelector (parentSelector, nestedSelector) {
  const parent = parentSelector.trim();
  const nested = nestedSelector.trim();
  if (!nested.startsWith('&')) {
    return containsNestingSelector(nested) ? null : parent + ' ' + nested;
  }
  const continuation = nested.slice(1);
  const continuesParent = !continuation || PARENT_CONTINUATION_CHARACTERS.has(continuation[0]);
  if (!continuesParent || containsNestingSelector(continuation)) {
    return null;
  }
  return parent + continuation;
}

/**
 * Writes the selector of a nested style rule out as the flat selector it
 * stands for under its parent. A nested rule written with a selector list
 * is kept nested, since its selectors can only be nested again together.
 *
 * @param  {object}     parentRule  The parent style rule, with a single selector.
 * @param  {object}     nestedRule  The nested style rule.
 * @return {Array|null}             The flat selector list, or null when the nested rule cannot be written flat.
 */
function writeFlatSelectorList (parentRule, nestedRule) {
  if (nestedRule.selectors?.length !== 1) {
    return null;
  }
  const flatSelector = writeFlatSelector(parentRule.selectors[0], nestedRule.selectors[0]);
  return flatSelector === null ? null : [flatSelector];
}

/**
 * Reports whether an entry of a rule's body is a grouping block the
 * optimization passes can fold back into the rule once it is written flat:
 * an `@media` or `@starting-style` block holding only declarations, such as
 * the `@media` of `a { @media print { color: red } }`.
 *
 * @param  {object}  entry  An entry of a rule's body.
 * @return {boolean}        True when the entry can be written flat and folded back.
 */
function isRefoldableGroupingBlock (entry) {
  return (
    FOLDABLE_GROUPING_BLOCK_TYPES.has(entry.type) &&
    Array.isArray(entry.rules) &&
    entry.rules.some(isDeclarationOrComment) &&
    entry.rules.every(isDeclarationOrComment)
  );
}

/**
 * Reports whether a style rule holds nested rules in its body.
 *
 * @param  {object}  rule  The style rule.
 * @return {boolean}       True when the rule's body holds an entry other than a declaration or comment.
 */
function holdsNestedEntries (rule) {
  return !(rule.declarations || []).every(isDeclarationOrComment);
}

/**
 * Reports whether a nested entry of a rule's body can be written flat, and
 * nested again by the optimization passes: a nested style rule whose own body
 * can be written flat all the way down, or a grouping block that can be folded
 * back into the rule.
 *
 * @param  {object}  rule   The style rule whose body holds the entry.
 * @param  {object}  entry  The nested entry.
 * @return {boolean}        True when the entry can be written flat.
 */
function canWriteNestedEntryFlat (rule, entry) {
  if (!isStyleRule(entry)) {
    return isRefoldableGroupingBlock(entry);
  }
  const flatSelectors = writeFlatSelectorList(rule, entry);
  if (flatSelectors === null) {
    return false;
  }
  return !holdsNestedEntries(entry) || canWriteRuleFlat({
    ...entry,
    selectors: flatSelectors
  });
}

/**
 * Reports whether a style rule holding nested rules can be written out as
 * flat rules that the optimization passes can nest again. The rule needs a
 * declaration of its own, so a flat rule with its selector is left for the
 * rules nested in it to nest under again. A rule that only wraps nested rules
 * is left to the optimization passes, which flatten it whenever that is
 * shorter. Every nested entry has to be writable flat, all the way down, since
 * a nested rule left inside a rule written flat could no longer nest again.
 *
 * @param  {object}  rule  The style rule.
 * @return {boolean}       True when the rule can be written as flat rules.
 */
function canWriteRuleFlat (rule) {
  if (!canHostFlatRules(rule.selectors) || !rule.declarations.some(isDeclarationOrComment)) {
    return false;
  }
  return rule.declarations.every((entry) => {
    return isDeclarationOrComment(entry) || canWriteNestedEntryFlat(rule, entry);
  });
}

/**
 * Writes each entry of a style rule's body out as flat entries, in the order
 * the body holds them. The declarations between two nested entries become a
 * rule of their own with the parent's selector, since a declaration written
 * after a nested rule applies after it. A nested style rule is written with
 * its flat selector, its own body written flat in turn, and a nested grouping
 * block holds a rule with the parent's selector around its declarations.
 *
 * @param  {object} rule  The style rule, which `canWriteRuleFlat` accepted.
 * @return {Array}        The flat entries the rule stands for, in cascade order.
 */
function writeRuleFlat (rule) {
  const flatEntries = [];
  let declarationRun = [];
  function closeDeclarationRun () {
    if (declarationRun.length) {
      flatEntries.push({
        ...rule,
        declarations: declarationRun
      });
    }
    declarationRun = [];
  }
  for (const entry of rule.declarations) {
    if (isDeclarationOrComment(entry)) {
      declarationRun.push(entry);
      continue;
    }
    closeDeclarationRun();
    if (!isStyleRule(entry)) {
      flatEntries.push({
        ...entry,
        rules: [{
          ...rule,
          declarations: entry.rules
        }]
      });
      continue;
    }
    const flatRule = {
      ...entry,
      selectors: writeFlatSelectorList(rule, entry)
    };
    flatEntries.push(...(holdsNestedEntries(flatRule) ? writeRuleFlat(flatRule) : [flatRule]));
  }
  closeDeclarationRun();
  return flatEntries;
}

/**
 * Writes every nested style rule of a stylesheet out as flat rules, wherever
 * the optimization passes can nest the flat rules again, in the top-level list
 * and in the lists of the at-rules that hold rules, such as `@media` and
 * `@layer`. A rule that cannot be written flat as a whole is kept as written.
 * The bodies of keyframes hold no style rules, so they are left alone.
 *
 * @param  {Array} rules  The sibling AST entries.
 * @return {Array}        The entries, with nested rules written flat wherever they can be.
 */
function unnestStyleRules (rules) {
  return rules.flatMap((entry) => {
    if (isStyleRule(entry) && entry.declarations) {
      return holdsNestedEntries(entry) && canWriteRuleFlat(entry) ? writeRuleFlat(entry) : [entry];
    }
    if (Array.isArray(entry.rules) && entry.type !== 'keyframes') {
      return [{
        ...entry,
        rules: unnestStyleRules(entry.rules)
      }];
    }
    return [entry];
  });
}

export { unnestStyleRules };
