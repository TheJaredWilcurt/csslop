/**
 * @file The first phase of minification: reads the raw CSS into an abstract syntax tree, after converting the Unicode escape sequences of its declaration blocks to the characters they stand for.
 */

import { isUnicodeCharset } from '../context.js';
import { parse } from '../parser/index.js';
import { resolveUnicodeEscape } from '../utilities.js';

/**
 * Converts CSS Unicode escape sequences inside declaration blocks to their
 * literal character equivalents, while preserving the control characters that
 * must remain escaped. A property name is read as written, so an escape in one
 * is resolved before the parse rather than after it.
 *
 * @param  {string} css  The raw CSS string to preprocess.
 * @return {string}      The CSS string with printable Unicode escapes resolved inside declaration blocks.
 */
function preprocessDeclarationBlocks (css) {
  if (!isUnicodeCharset()) {
    return css;
  }
  // Match the innermost declaration blocks, which hold no block of their own
  return css.replace(/\{([^{}]*)\}/g, (blockMatch, blockContents) => {
    // Match a quoted string, whose escapes are data, or a unicode escape
    // outside one: a backslash, one to six hexadecimal digits, and the
    // optional whitespace that ends the escape
    const resolved = blockContents.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\\([0-9a-fA-F]{1,6})\s?/g, (escapeMatch, hex) => {
      if (!hex) {
        return escapeMatch;
      }
      return resolveUnicodeEscape(hex) ?? escapeMatch;
    });
    return '{' + resolved + '}';
  });
}

/**
 * Reads a stylesheet into the list of its top-level AST entries. The parser
 * drops every comment as it reads it, other than the important comments
 * written between rules, so no later phase has to step over comments.
 *
 * @param  {string} source  The raw CSS string.
 * @return {Array}          The top-level AST entries of the stylesheet.
 */
function readStylesheet (source) {
  const ast = parse(preprocessDeclarationBlocks(source), { silent: true });
  return ast.stylesheet.rules;
}

export { readStylesheet };
