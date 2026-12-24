/**
 * @file Converts parsed CSS AST rule nodes into minified CSS strings, handling all CSS at-rule types, selectors, declarations, and nesting.
 */

import { processDeclarations } from '../declarations/process.js';
import {
  findMatchingParenthesis,
  skipParenthesizedGroup,
  skipQuotedString,
  splitTopLevelCommaList,
  startsUrlToken
} from '../parser/source-search.js';
import { tokenizeCssValue } from '../parser/tokenizer.js';
import { minifyValueForOutput } from '../value/minify.js';
import { elideRedundantSeparators } from '../value/tokens.js';

import { minifyAttributeSelectors } from './attribute-selectors.js';
import { isKeptAsTokenStream } from './custom-properties.js';
import {
  combineLanguageSelectors,
  minifyLanguageSelector
} from './lang.js';
import {
  canUnwrapSupports,
  normalizeLayerNames,
  normalizeLegacyPseudoElements,
  normalizeMedia,
  normalizeSupports,
  unescapeIdent,
  unescapeSelector
} from './normalize.js';
import { resolvePropertyDescriptors } from './property.js';
import {
  combineLegacyAnySelectors,
  containsNestingSelector,
  flattenNestingParentIsSelector,
  mergeAdjacentWherePseudoClasses,
  processIsSelector,
  referenceParentSelectorsWithNesting
} from './selectors.js';
import { isNestedRule } from './walk.js';

/**
 * Where a rule is written relative to the style rules around it, which decides
 * what the nesting selector `&` of a nested rule stands for.
 *
 * @typedef  {object}      RuleNesting
 * @property {string|null} parentSelectorList  The minified selector list of the style rule the rule is nested in, when `&` can stand in for a copy of it.
 * @property {boolean}     isAbsolute          Whether the rule's own selectors mean the same written anywhere, rather than relative to a rule around it.
 */

/**
 * The nesting of a rule written outside any style rule, or inside a grouping
 * at-rule that is itself outside one, whose selectors are absolute.
 *
 * @type {RuleNesting}
 */
const TOP_LEVEL_NESTING = {
  parentSelectorList: null,
  isAbsolute: true
};

/**
 * The nesting of a rule whose selectors are relative to something that its
 * nested rules cannot spell out, such as the scoping root of an `@scope`.
 *
 * @type {RuleNesting}
 */
const RELATIVE_NESTING = {
  parentSelectorList: null,
  isAbsolute: false
};

/**
 * Describes the nesting of the rules nested in a style rule. Their `&` stands
 * for the style rule's selector list, which can only be spelled out as written
 * when that list is absolute.
 *
 * @param  {RuleNesting} nesting       The nesting of the style rule.
 * @param  {string}      selectorList  The style rule's minified selector list.
 * @return {RuleNesting}               The nesting of the rules nested in the style rule.
 */
function describeNestedRuleNesting (nesting, selectorList) {
  return {
    parentSelectorList: nesting.isAbsolute ? selectorList : null,
    isAbsolute: false
  };
}

/**
 * Renders an array of CSS declaration objects as a minified semicolon-separated string.
 *
 * @param  {Array}  declarations  The declaration objects to render.
 * @return {string}               A semicolon-joined "property:value" string.
 */
function stringifyDeclarations (declarations) {
  return declarations
    .filter((declaration) => {
      return declaration.property;
    })
    .map((declaration) => {
      return [declaration.property, ':', minifyValueForOutput(declaration)].join('');
    })
    .join(';');
}

/**
 * Matches a complete `@layer` statement, which declares layer names without a
 * block and ends with the semicolon that separates it from the CSS that follows
 * it. Layer names are identifiers, so any block, string, or function character
 * means the string is something other than a lone layer statement.
 *
 * @type {RegExp}
 */
const LAYER_STATEMENT_PATTERN = /^@layer [^{}();'"]*;$/;

/**
 * Removes the semicolon of a trailing `@layer` statement, since that semicolon
 * only exists to separate the statement from whatever comes after it. When the
 * statement ends a stylesheet or a block, there is nothing left to separate.
 *
 * @param  {Array} ruleStrings  The stringified rules, in output order.
 * @return {Array}              The stringified rules, without the redundant semicolon.
 */
function removeRedundantLayerStatementSemicolon (ruleStrings) {
  const lastIndex = ruleStrings.length - 1;
  if (lastIndex < 0) {
    return ruleStrings;
  }
  const lastRule = ruleStrings[lastIndex];
  const isTrailingLayerStatement = LAYER_STATEMENT_PATTERN.test(lastRule);
  const isTrailingImportStatement = (
    lastRule.endsWith(';') &&
    (
      lastRule.startsWith('@import ') ||
      lastRule.startsWith('@import"') ||
      lastRule.startsWith('@import\'')
    )
  );
  if (!isTrailingLayerStatement && !isTrailingImportStatement) {
    return ruleStrings;
  }
  const result = [...ruleStrings];
  result[lastIndex] = result[lastIndex].slice(0, -1);
  return result;
}

/**
 * Normalizes every `supports()` condition in an import prelude while leaving
 * nested functions and quoted strings to the condition parser.
 *
 * @param  {string} importStatement  The import prelude being minified.
 * @return {string}                  The import prelude with normalized conditions.
 */
function normalizeImportSupports (importStatement) {
  let result = '';
  let index = 0;
  const normalizedStatement = importStatement.toLowerCase();
  while (index < importStatement.length) {
    let supportsIndex = -1;
    let scanIndex = index;
    while (scanIndex < importStatement.length) {
      if (importStatement[scanIndex] === '"' || importStatement[scanIndex] === '\'') {
        scanIndex = skipQuotedString(importStatement, scanIndex);
        continue;
      }
      if (normalizedStatement.startsWith('supports(', scanIndex)) {
        supportsIndex = scanIndex;
        break;
      }
      scanIndex++;
    }
    if (supportsIndex === -1) {
      break;
    }
    const openIndex = supportsIndex + 'supports'.length;
    const closeIndex = findMatchingParenthesis(importStatement, openIndex);
    if (closeIndex === -1) {
      break;
    }
    const condition = importStatement.slice(openIndex + 1, closeIndex);
    result += importStatement.slice(index, openIndex + 1);
    result += normalizeSupports(condition) + ')';
    index = closeIndex + 1;
  }
  return result + importStatement.slice(index);
}

/**
 * Recursively stringifies child rules into a concatenated minified CSS string.
 *
 * @param  {Array}       rules      The child AST rule nodes to stringify.
 * @param  {object}      context    The minification context.
 * @param  {RuleNesting} [nesting]  Where the child rules are written relative to the style rules around them.
 * @return {string}                 The concatenated minified CSS for all child rules.
 */
function stringifyChildRules (rules, context, nesting = TOP_LEVEL_NESTING) {
  const ruleStrings = (rules || []).map((childRule) => {
    return stringifyRule(childRule, context, nesting);
  }).filter(Boolean);
  return removeRedundantLayerStatementSemicolon(ruleStrings).join('');
}

/**
 * Renders a declaration that styles an element as a minified `property:value`
 * string. A custom property's value was resolved to the token stream it holds
 * before any pass read it, so it is written out as it is.
 *
 * @param  {object} declaration  The declaration AST node.
 * @param  {object} context      The minification context.
 * @return {string}              The minified `property:value` string.
 */
function stringifyStyleDeclaration (declaration, context) {
  const property = unescapeIdent(declaration.property);
  const value = isKeptAsTokenStream(property, context) ? declaration.value : minifyValueForOutput(declaration);
  return property + ':' + value;
}

/**
 * Joins the rendered declarations of a block with the rendered rules nested
 * after them, separating the two with the semicolon that ends the last
 * declaration, so the nested rule is not read as part of its value.
 *
 * @param  {string} renderedDeclarations  The semicolon-joined declarations of the block.
 * @param  {string} renderedNestedRules   The concatenated nested rules of the block.
 * @return {string}                       The body of the block, without its braces.
 */
function joinDeclarationsAndNestedRules (renderedDeclarations, renderedNestedRules) {
  if (renderedDeclarations && renderedNestedRules && !renderedDeclarations.endsWith(';')) {
    return renderedDeclarations + ';' + renderedNestedRules;
  }
  return renderedDeclarations + renderedNestedRules;
}

/**
 * Reports whether the body of a grouping at-rule holds declarations that style
 * an element, which only happens when the at-rule is nested in a style rule.
 *
 * @param  {Array}   entries  The entries of the at-rule body.
 * @return {boolean}          Whether any entry is a declaration.
 */
function holdsStyleDeclarations (entries) {
  return (entries || []).some((entry) => {
    return entry.type === 'declaration' && Boolean(entry.property);
  });
}

/**
 * Renders the body of a grouping at-rule, such as `@media` or `@supports`.
 * When the at-rule is nested inside a style rule, its body may hold the
 * declarations that style the selected elements, followed by nested rules.
 *
 * @param  {Array}       entries    The entries of the at-rule body.
 * @param  {object}      context    The minification context.
 * @param  {RuleNesting} [nesting]  Where the at-rule is written relative to the style rules around it.
 * @return {string}                 The minified body, without its braces.
 */
function stringifyGroupingRuleBody (entries, context, nesting = TOP_LEVEL_NESTING) {
  const declarations = (entries || []).filter((entry) => {
    return entry.type === 'declaration' && entry.property;
  });
  const childRules = (entries || []).filter((entry) => {
    return entry.type !== 'declaration';
  });
  const renderedDeclarations = declarations
    .map((declaration) => {
      return stringifyStyleDeclaration(declaration, context);
    })
    .join(';');
  return joinDeclarationsAndNestedRules(renderedDeclarations, stringifyChildRules(childRules, context, nesting));
}

/**
 * Minifies a `@function` prelude (signature) by collapsing whitespace around
 * parameter separators (commas) and default value delimiters (colons).
 *
 * @param  {string} prelude  The raw `@function` prelude string (e.g. "--tint(--color, --amount: 10%)").
 * @return {string}          The minified prelude (e.g. "--tint(--color,--amount:10%)").
 */
function minifyFunctionPrelude (prelude) {
  const trimmedPrelude = prelude.trim();
  const openParenIndex = trimmedPrelude.indexOf('(');
  if (openParenIndex === -1) {
    return trimmedPrelude;
  }
  const functionName = trimmedPrelude.slice(0, openParenIndex);
  const closeParenIndex = trimmedPrelude.lastIndexOf(')');
  const innerContent = trimmedPrelude.slice(openParenIndex + 1, closeParenIndex);
  const minifiedParameters = splitTopLevelCommaList(innerContent).map((parameter) => {
    // Collapse whitespace around the colon separating parameter name from default value
    return parameter.replace(/\s*:\s*/, ':');
  });
  return functionName + '(' + minifiedParameters.join(',') + ')';
}

/**
 * Removes comments between namespace tokens while leaving strings, URLs, and
 * escaped characters intact.
 *
 * @param  {string} prelude  The namespace prelude as written.
 * @return {string}          The prelude with comments replaced by separators.
 */
function removeNamespaceComments (prelude) {
  let result = '';
  let index = 0;
  while (index < prelude.length) {
    if (prelude.startsWith('/*', index)) {
      const closingIndex = prelude.indexOf('*/', index + 2);
      index = closingIndex === -1 ? prelude.length : closingIndex + 2;
      result += ' ';
      continue;
    }
    let end = index + 1;
    if (prelude[index] === '"' || prelude[index] === '\'') {
      end = skipQuotedString(prelude, index);
    } else if (prelude[index] === '\\') {
      end = Math.min(index + 2, prelude.length);
    } else if (startsUrlToken(prelude, index)) {
      end = skipParenthesizedGroup(prelude, index + 3);
    }
    result += prelude.slice(index, end);
    index = end;
  }
  return result;
}

/**
 * Unwraps quoted namespace URLs and removes token separators without changing
 * whitespace or escapes inside the namespace name's string.
 *
 * @param  {string} prelude  The optional namespace prefix and its URL.
 * @return {string}          The minified namespace statement.
 */
function stringifyNamespace (prelude) {
  const tokens = tokenizeCssValue(removeNamespaceComments(prelude)).filter((token) => {
    return token.type !== 'whitespace';
  });
  const parts = ['@namespace'];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    const isQuotedUrl = (
      token.type === 'function' &&
      token.text.toLowerCase() === 'url(' &&
      tokens[index + 1]?.type === 'string' &&
      tokens[index + 2]?.text === ')'
    );
    if (isQuotedUrl) {
      parts.push(tokens[index + 1].text);
      index += 2;
    } else {
      parts.push(token.text);
    }
  }
  return elideRedundantSeparators(parts.join(' ')) + ';';
}

/**
 * Stringifies a generic `at-rule` AST node into minified CSS, with specialized
 * prelude minification for `@function` rules and generic whitespace handling
 * for other unknown at-rules.
 *
 * @param  {object} rule     The AST at-rule node with name, prelude, and rules.
 * @param  {object} context  The minification context.
 * @return {string}          The minified at-rule CSS string, or empty string if body is empty.
 */
function stringifyAtRule (rule, context) {
  let minifiedPrelude;
  if (rule.name === 'function') {
    minifiedPrelude = minifyFunctionPrelude(rule.prelude || '');
  } else {
    // Collapse runs of whitespace to a single space for generic at-rules
    minifiedPrelude = (rule.prelude || '').trim().replace(/\s+/g, ' ');
  }

  const bodyItems = rule.rules || [];
  if (bodyItems.length === 0) {
    return '';
  }

  const declarations = bodyItems.filter((item) => {
    return item.type === 'declaration' && item.property;
  });
  const nestedRules = bodyItems.filter((item) => {
    return item.type !== 'declaration';
  });

  const renderedDeclarations = stringifyDeclarations(declarations);
  const renderedNestedRules = stringifyChildRules(nestedRules, context);
  const body = joinDeclarationsAndNestedRules(renderedDeclarations, renderedNestedRules);
  if (!body) {
    return '';
  }

  const separator = minifiedPrelude ? ' ' : '';
  return '@' + rule.name + separator + minifiedPrelude + '{' + body + '}';
}

/**
 * Rewrites `:nth-*()` pseudo-classes into their shortest equivalent forms.
 *
 * @param  {string} selector  A selector with its whitespace already collapsed.
 * @return {string}           The selector with simplified `:nth-*()` pseudo-classes.
 */
function simplifyNthPseudoClasses (selector) {
  let minified = selector;
  // Simplify :nth-child(2n+1) to :nth-child(odd)
  minified = minified.replace(/:nth-child\(2n\s*\+\s*1\)/g, ':nth-child(odd)');
  // Simplify :nth-child(2n+0) to :nth-child(2n)
  minified = minified.replace(/:nth-child\(2n\s*\+\s*0\)/g, ':nth-child(2n)');
  // Simplify :nth-child(1n) to :nth-child(n)
  minified = minified.replace(/:nth-child\(1n\)/g, ':nth-child(n)');
  // Simplify :nth-child(even) to :nth-child(2n), which selects the same elements
  minified = minified.replace(/:nth-child\(even\)/g, ':nth-child(2n)');
  // Remove unnecessary leading + sign from :nth-child()
  minified = minified.replace(/:nth-child\(\+\s*(\d+)\)/g, ':nth-child($1)');
  // Simplify :nth-child(0n+N) to :nth-child(N)
  minified = minified.replace(/:nth-child\(0n\s*\+\s*(\d+)\)/g, ':nth-child($1)');
  // Replace :nth-child(1) with :first-child
  minified = minified.replace(/:nth-child\(1\)/g, ':first-child');
  // Replace :nth-last-child(1) with :last-child
  minified = minified.replace(/:nth-last-child\(1\)/g, ':last-child');
  // Replace :nth-of-type(1) with :first-of-type
  minified = minified.replace(/:nth-of-type\(1\)/g, ':first-of-type');
  // Replace :nth-last-of-type(1) with :last-of-type
  minified = minified.replace(/:nth-last-of-type\(1\)/g, ':last-of-type');
  return minified;
}

/**
 * Rewrites `:not()` pseudo-classes that negate a pseudo-class with a direct
 * opposite, such as `:not(:enabled)`, into that opposite.
 *
 * @param  {string} selector  A selector with its whitespace already collapsed.
 * @return {string}           The selector with simplified negations.
 */
function simplifyNegatedPseudoClasses (selector) {
  let minified = selector;
  // Minify logical combinations
  // Replace :not(:invalid) with :valid, only directly after a form element type selector
  minified = minified.replace(/(?<=\b(?:button|fieldset|form|input|select|textarea)):not\(:invalid\)/g, ':valid');
  // Replace :not(:dir(ltr)) with :dir(rtl)
  minified = minified.replace(/:not\(:dir\(ltr\)\)/g, ':dir(rtl)');
  // Replace a double negation, :not(:not(X)), with the X it wraps
  minified = minified.replace(/:not\(:not\((.*?)\)\)/g, '$1');
  // Replace :not(:enabled) with :disabled
  minified = minified.replace(/:not\(:enabled\)/g, ':disabled');
  // Replace :not(:required) with :optional
  minified = minified.replace(/:not\(:required\)/g, ':optional');
  // Match a link element type selector at the start or after a combinator, with any attribute selectors and an optional :where( wrapper, followed by :not(:link)
  minified = minified.replace(/(^|[\s,>+~])(a|area|link)(?:\[.*?\])*(?::where\()?:not\(:link\)\)?/g, (match) => {
    return match.replace(':not(:link)', ':visited');
  });
  return minified;
}

/**
 * Removes a leading `& ` from a nested selector, since a nested selector that
 * holds no `&` is read as a descendant of its parent. When the rest of the
 * selector still holds a `&`, nothing is implied, so the leading one stays:
 * `& &` means a parent inside a parent, while `&` alone means the parent.
 *
 * @param  {string} selector  A selector with its whitespace already collapsed.
 * @return {string}           The selector without a redundant leading `& `.
 */
function removeImpliedLeadingNestingSelector (selector) {
  const leadingNestingSelector = '& ';
  if (!selector.startsWith(leadingNestingSelector)) {
    return selector;
  }
  const rest = selector.slice(leadingNestingSelector.length);
  return containsNestingSelector(rest) ? selector : rest;
}

/**
 * Minifies a single selector's spacing, pseudo-classes, pseudo-elements, and
 * attribute selectors. Most selectors hold none of the patterns a group of
 * rewrites looks for, so each group only runs when its marker text is present.
 *
 * @param  {string} selector  A single selector from a rule's selector list.
 * @return {string}           The minified selector.
 */
function minifySelector (selector) {
  let minified = unescapeSelector(selector);
  // Collapse whitespace to single space
  minified = minified.replace(/\s+/g, ' ');
  // Strip whitespace around selector combinators and commas
  minified = minified.replace(/\s*([,>+~])\s*/g, '$1');
  // Strip whitespace inside parentheses for pseudo-class arguments
  minified = minified.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
  if (minified.includes(':nth-')) {
    minified = simplifyNthPseudoClasses(minified);
  }
  if (minified.includes('::')) {
    // Convert double-colon pseudo-elements to single-colon legacy form
    minified = normalizeLegacyPseudoElements(minified);
  }
  if (minified.includes('*')) {
    // Strip redundant universal selector `*` when it precedes an ID, class, or attribute selector
    minified = minified.replace(/\*([#.[])/g, '$1');
  }
  if (minified.includes('[') && minified.includes('=')) {
    minified = minifyAttributeSelectors(minified);
  }
  if (minified.includes(':not(')) {
    minified = simplifyNegatedPseudoClasses(minified);
  }
  minified = removeImpliedLeadingNestingSelector(minified);
  minified = mergeAdjacentWherePseudoClasses(minified);
  minified = minifyLanguageSelector(minified);
  return minified;
}

/**
 * Minifies the selector list of a style rule into the text written in front of
 * its block, dropping repeated selectors and combining the ones that can share
 * a single selector.
 *
 * @param  {Array}   selectors        The rule's selectors.
 * @param  {boolean} isNestingParent  Whether the rule holds nested rules.
 * @return {string}                   The comma-separated minified selector list.
 */
function minifySelectorList (selectors, isNestingParent) {
  let uniqueSelectors = [...new Set(selectors)];
  // Minify spacing within selectors (e.g. inside :is(), :where(), etc)
  uniqueSelectors = uniqueSelectors.map(minifySelector);
  uniqueSelectors = combineLegacyAnySelectors(uniqueSelectors);
  // When this rule is a nesting parent, its whole selector list is treated
  // as :is() for the children's specificity, so a top-level :is() can be
  // safely lifted into the list without altering specificity.
  if (isNestingParent) {
    uniqueSelectors = uniqueSelectors.flatMap(flattenNestingParentIsSelector);
  }
  const hasSiblingSelectors = uniqueSelectors.length > 1;
  uniqueSelectors = uniqueSelectors.flatMap((selector) => {
    return processIsSelector(selector, hasSiblingSelectors);
  });
  uniqueSelectors = [...new Set(uniqueSelectors)];
  uniqueSelectors = combineLanguageSelectors(uniqueSelectors);
  return uniqueSelectors.join(',');
}

/**
 * Memoizes minified selector lists for the current stylesheet. Rules are
 * stringified to measure every form the optimizer compares, so the same
 * selector lists are minified many times over, and the result only depends on
 * the selectors and on whether the rule holds nested rules.
 *
 * @type {Map<string, string>}
 */
const minifiedSelectorListCache = new Map();

/**
 * The minified forms of each selector list array already stringified during
 * the current stylesheet. Passes replace a rule's selectors with a new array
 * rather than changing the array in place, so a rule stringified again finds
 * its forms here without building the key `minifiedSelectorListCache` needs.
 *
 * @type {WeakMap<Array, object>}
 */
let minifiedFormsBySelectors = new WeakMap();

/**
 * Discards every memoized selector list. The minifier calls this around each
 * stylesheet, so the cache does not outlive the pass that filled it.
 */
function clearMinifiedSelectorListCache () {
  minifiedSelectorListCache.clear();
  minifiedFormsBySelectors = new WeakMap();
}

/**
 * Minifies a selector list, reusing the result when a list with the same
 * selectors was already minified during this stylesheet. The list is keyed by
 * its JSON form, which tells apart any two lists of selectors, behind a marker
 * for whether the rule is a nesting parent that JSON never starts with.
 *
 * @param  {Array}   selectors        The rule's selectors.
 * @param  {boolean} isNestingParent  Whether the rule holds nested rules.
 * @return {string}                   The comma-separated minified selector list.
 */
function lookupMinifiedSelectorList (selectors, isNestingParent) {
  const key = (isNestingParent ? '&' : '') + JSON.stringify(selectors);
  let minified = minifiedSelectorListCache.get(key);
  if (minified === undefined) {
    minified = minifySelectorList(selectors, isNestingParent);
    minifiedSelectorListCache.set(key, minified);
  }
  return minified;
}

/**
 * Minifies the selector list of a style rule, reusing the result when the same
 * list was already minified during this stylesheet.
 *
 * @param  {Array}   selectors        The rule's selectors.
 * @param  {boolean} isNestingParent  Whether the rule holds nested rules.
 * @return {string}                   The comma-separated minified selector list.
 */
function getMinifiedSelectorList (selectors, isNestingParent) {
  let minifiedForms = minifiedFormsBySelectors.get(selectors);
  if (!minifiedForms) {
    minifiedForms = {
      nestingParent: undefined,
      plain: undefined
    };
    minifiedFormsBySelectors.set(selectors, minifiedForms);
  }
  if (isNestingParent) {
    minifiedForms.nestingParent ??= lookupMinifiedSelectorList(selectors, true);
    return minifiedForms.nestingParent;
  }
  minifiedForms.plain ??= lookupMinifiedSelectorList(selectors, false);
  return minifiedForms.plain;
}

/**
 * Converts a parsed CSS AST rule node into a minified CSS string, dispatching to specialized handlers for each rule type including selectors, `@media`, `@keyframes`, `@layer`, and other at-rules.
 *
 * @param  {object}      rule       The AST rule node to stringify.
 * @param  {object}      context    The minification context with registered custom property data.
 * @param  {RuleNesting} [nesting]  Where the rule is written relative to the style rules around it.
 * @return {string}                 The minified CSS string for this rule, or an empty string if the rule is empty.
 */
function stringifyRule (rule, context, nesting = TOP_LEVEL_NESTING) {
  if (rule.type === 'rule') {
    let declarations = rule.declarations || [];

    if (declarations.length === 0) {
      return '';
    }

    let output = [];
    let nestedRuleNesting = RELATIVE_NESTING;
    if (rule.selectors?.length) {
      const isNestingParent = declarations.some((declaration) => {
        return declaration.type === 'rule';
      });
      let selectorList = getMinifiedSelectorList(rule.selectors, isNestingParent);
      if (nesting.parentSelectorList) {
        selectorList = referenceParentSelectorsWithNesting(selectorList, nesting.parentSelectorList);
      }
      nestedRuleNesting = describeNestedRuleNesting(nesting, selectorList);
      output.push(selectorList);
    }
    output.push('{');

    declarations = processDeclarations(declarations, context);

    if (declarations.length === 0) {
      return '';
    }

    // We need to properly output nested rules vs normal declarations.
    // Wait, the processDeclarations will now correctly keep 'rule' types because we push them in processDeclarations.
    // If we have `.foo { .bar { color: red; } }`, the inner rule is a declaration of type 'rule' with selectors: ['.bar'].
    // The previous stringifyRule recursively calls stringifyRule.

    let innerDeclarations = declarations.filter((declaration) => {
      return !isNestedRule(declaration);
    });
    let nestedRules = declarations.filter(isNestedRule);

    let renderedDeclarations = innerDeclarations
      .map((declaration) => {
        if (!declaration.property) {
          return '';
        }
        return stringifyStyleDeclaration(declaration, context);
      })
      .join(';');

    let renderedNested = nestedRules.map((nestedRule) => {
      return stringifyRule(nestedRule, context, nestedRuleNesting);
    }).join('');

    output.push(joinDeclarationsAndNestedRules(renderedDeclarations, renderedNested));

    output.push('}');
    return output.join('');
  }

  if (rule.type === 'media') {
    const normalizedMedia = normalizeMedia(rule.media);
    // An opening parenthesis unambiguously starts the first media condition
    // (including custom-media references like `(--modern)`), so the space after
    // `@media` is only required when the query begins with an identifier.
    let separator;
    if (normalizedMedia.startsWith('(')) {
      separator = '';
    } else {
      separator = ' ';
    }
    const children = stringifyGroupingRuleBody(rule.rules, context, nesting);
    if (!children) {
      return '';
    }
    return '@media' + separator + normalizedMedia + '{' + children + '}';
  }

  if (rule.type === 'starting-style') {
    const children = stringifyGroupingRuleBody(rule.rules, context, nesting);
    if (!children) {
      return '';
    }
    return '@starting-style{' + children + '}';
  }

  if (rule.type === 'scope') {
    // Collapse whitespace around "to" keyword in @scope condition
    const scope = (rule.scope || '').trim().replace(/\s+to\s+/g, 'to ');
    // A rule inside `@scope` is relative to its scoping root, which `&` stands for
    const children = stringifyGroupingRuleBody(rule.rules, context, RELATIVE_NESTING);
    if (!children) {
      return '';
    }
    return '@scope' + scope + '{' + children + '}';
  }

  if (rule.type === 'supports') {
    let supports = normalizeSupports(rule.supports);
    let children = stringifyGroupingRuleBody(rule.rules, context, nesting);
    if (!children) {
      return '';
    }
    // Unwrapping a nested `@supports` that holds declarations would splice
    // them into the body of its parent rule, so only a group of rules unwraps
    if (canUnwrapSupports(supports) && !holdsStyleDeclarations(rule.rules)) {
      return children;
    }
    // A condition beginning with "(" can follow the at-rule name without whitespace.
    const supportsSeparator = supports.startsWith('(') ? '' : ' ';
    return '@supports' + supportsSeparator + supports + '{' + children + '}';
  }

  if (rule.type === 'keyframes') {
    let children = (rule.keyframes || [])
      .filter((keyframe) => {
        // Skip keyframe stops that have no declarations
        return keyframe.declarations?.length;
      })
      .map((keyframe) => {
        let output = [];
        let stopValues = keyframe.values.map((stopValue) => {
          if (stopValue === 'from') {
            return '0%';
          }
          if (stopValue === '100%') {
            return 'to';
          }
          return stopValue;
        });
        output.push(stopValues.join(','));
        output.push('{');
        output.push(stringifyDeclarations(keyframe.declarations));
        output.push('}');
        return output.join('');
      }).join('');
    if (!children) {
      return '';
    }
    return '@keyframes ' + rule.name + '{' + children + '}';
  }

  if (rule.type === 'font-face') {
    let renderedDeclarations = stringifyDeclarations(rule.declarations || []);
    if (!renderedDeclarations) {
      return '';
    }
    return '@font-face{' + renderedDeclarations + '}';
  }

  if (rule.type === 'charset') {
    return '@charset ' + rule.charset + ';';
  }

  if (rule.type === 'namespace') {
    return stringifyNamespace(rule.namespace);
  }

  if (rule.type === 'import') {
    let importStatement = rule.import;
    // Unwrap url() with a quoted string to just the quoted string
    importStatement = importStatement.replace(/url\(\s*(".*?"|'.*?')\s*\)/g, '$1');
    // Unwrap url() with an unquoted path and add quotes
    importStatement = importStatement.replace(/url\(\s*(.*?)\s*\)/g, '"$1"');
    // Collapse whitespace in the import statement
    importStatement = importStatement.replace(/\s+/g, ' ').trim();
    // Remove space immediately after the quoted URL path
    importStatement = importStatement.replace(/^(".*?"|'.*?') /, '$1');
    // Remove space between closing paren and next at-rule condition keyword
    importStatement = importStatement.replace(/\) ([a-zA-Z])/g, ')$1');
    importStatement = normalizeImportSupports(importStatement);
    const startsWithQuote = importStatement.startsWith('"') || importStatement.startsWith('\'');
    let importSeparator;
    if (startsWithQuote) {
      importSeparator = '';
    } else {
      importSeparator = ' ';
    }
    return '@import' + importSeparator + importStatement + ';';
  }

  if (rule.type === 'layer') {
    const layerNames = normalizeLayerNames(rule.layer);
    // An anonymous layer has no name to separate from the at-rule name
    const layerSeparator = layerNames ? ' ' : '';
    if (rule.rules && rule.rules.length) {
      return '@layer' + layerSeparator + layerNames + '{' + stringifyGroupingRuleBody(rule.rules, context, nesting) + '}';
    } else {
      return '@layer' + layerSeparator + layerNames + ';';
    }
  }

  if (rule.type === 'property') {
    const renderedDeclarations = stringifyDeclarations(resolvePropertyDescriptors(rule));
    if (!renderedDeclarations) {
      return '';
    }
    return '@property ' + rule.name + '{' + renderedDeclarations + '}';
  }

  if (rule.type === 'container') {
    // Minify @container condition: collapse whitespace and strip spaces around punctuation
    let container = rule.container
      .replace(/\s+/g, ' ')
      .replace(/\s*([:,])\s*/g, '$1')
      .replace(/\s*([=<>])\s*/g, '$1')
      .replace(/\(\s+/g, '(')
      .replace(/\s+\)/g, ')');
    // Convert min-width/max-width to range syntax (e.g. min-width:768px → width>=768px)
    container = container.replace(/min-width:(\d+px)/gi, 'width>=$1').replace(/max-width:(\d+px)/gi, 'width<=$1');
    let children = stringifyGroupingRuleBody(rule.rules, context, nesting);
    if (!children) {
      return '';
    }
    let containerSeparator;
    if (container.startsWith('(')) {
      containerSeparator = '';
    } else {
      containerSeparator = ' ';
    }
    return '@container' + containerSeparator + container + '{' + children + '}';
  }

  if (rule.type === 'page') {
    const trimmedSelectors = (rule.selectors || []).map((selector) => {
      return selector.trim();
    }).filter(Boolean);
    const selectorString = trimmedSelectors.join(',');
    let pageSeparator = '';
    if (selectorString) {
      if (selectorString.startsWith(':')) {
        pageSeparator = '';
      } else {
        pageSeparator = ' ';
      }
    }
    const parts = (rule.declarations || [])
      .flatMap((declaration) => {
        if (declaration.type === 'page-margin-box' && declaration.name) {
          const innerDeclarations = (declaration.declarations || [])
            .filter((innerDeclaration) => {
              return innerDeclaration.property;
            })
            .map((innerDeclaration) => {
              return [unescapeIdent(innerDeclaration.property), ':', minifyValueForOutput(innerDeclaration)].join('');
            })
            .join(';');
          if (innerDeclarations) {
            return [{
              isMarginBox: true,
              text: '@' + declaration.name + '{' + innerDeclarations + '}'
            }];
          }
          return [];
        }
        if (declaration.property) {
          return [{
            isMarginBox: false,
            text: [unescapeIdent(declaration.property), ':', minifyValueForOutput(declaration)].join('')
          }];
        }
        return [];
      });
    if (!parts.length) {
      return '';
    }
    let pageBody = '';
    let previousPartWasMarginBox = false;
    for (const part of parts) {
      if (pageBody && !previousPartWasMarginBox) {
        pageBody += ';';
      }
      pageBody += part.text;
      previousPartWasMarginBox = part.isMarginBox;
    }
    return '@page' + pageSeparator + selectorString + '{' + pageBody + '}';
  }

  if (rule.type === 'counter-style') {
    let renderedDeclarations = stringifyDeclarations(rule.declarations || []);
    if (!renderedDeclarations) {
      return '';
    }
    return '@counter-style ' + rule.name + '{' + renderedDeclarations + '}';
  }

  if (rule.type === 'position-try') {
    let renderedDeclarations = stringifyDeclarations(rule.declarations || []);
    if (!renderedDeclarations) {
      return '';
    }
    return '@position-try ' + rule.name + '{' + renderedDeclarations + '}';
  }

  if (rule.type === 'document') {
    const children = stringifyChildRules(rule.rules, context);
    if (!children) {
      return '';
    }
    const vendor = rule.vendor || '';
    const condition = (rule.document || '')
      .trim()
      // Remove spaces between document condition function calls (e.g. "), " → ",")
      .replace(/\)\s*,\s*/g, '),');
    return '@' + vendor + 'document ' + condition + '{' + children + '}';
  }

  if (rule.type === 'comment') {
    if (rule.comment.startsWith('!')) {
      return '/*' + rule.comment + '*/';
    }
    return '';
  }

  if (rule.type === 'custom-media') {
    // Collapse whitespace, strip spaces around commas, and tighten parentheses
    const condition = (rule.media || '')
      .replace(/\s+/g, ' ')
      .replace(/\s*,\s*/g, ',')
      .replace(/\(\s+/g, '(')
      .replace(/\s+\)/g, ')')
      .trim();
    const conditionSeparator = condition ? ' ' : '';
    return '@custom-media ' + rule.name + conditionSeparator + condition + ';';
  }

  if (rule.type === 'at-rule') {
    return stringifyAtRule(rule, context);
  }

  return ''; // Ignore unknown for now
}

export {
  clearMinifiedSelectorListCache,
  removeRedundantLayerStatementSemicolon,
  stringifyRule
};
