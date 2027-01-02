/* eslint-disable import-x/no-extraneous-dependencies */

/**
 * @file Compiles a strict subset of the library's own JavaScript into
 *       WebAssembly. The functions are read straight out of `/src`, so the
 *       JavaScript there stays the only source of truth, and anything the
 *       compiler cannot translate with the exact same behavior is refused
 *       rather than approximated, leaving that function to run as JavaScript.
 *
 *       The subset is the pure character scanning code: functions that take
 *       strings and numbers, read characters, do arithmetic, branch, and loop.
 *       Numbers are `f64`, so arithmetic, comparisons, and `NaN` behave
 *       exactly as they do in JavaScript.
 *
 *       A compiler targets one of two kinds of module. A `strings` module
 *       reads strings the runtime copies into its memory. A `heap` module
 *       reads the numeric tables of the heap arena (`src/rules/optimize/heap.js`)
 *       instead, as `heap.int32[index]` and `heap.float64[index]`, since the
 *       built library places the arena in that module's memory, where
 *       JavaScript and WebAssembly share it without copying anything. Every
 *       index such code reads must be a whole number within the arena, which
 *       is how the arena is meant to be read anyway.
 *
 *       A string is a pointer and a length into linear memory, holding one
 *       byte per character. The runtime only ever copies ASCII strings in,
 *       where one byte is exactly one UTF-16 code unit, and leaves any other
 *       string to the JavaScript version of the function. Copying with
 *       `TextEncoder.encodeInto` runs at native speed, and scanning bytes in
 *       linear memory is what lets WebAssembly outpace the JIT, where calling
 *       back into JavaScript for every character would not.
 */

import { readFileSync } from 'node:fs';
import {
  dirname,
  relative,
  resolve
} from 'node:path';

import { parse } from 'acorn';
import binaryen from 'binaryen';

const NUMBER = 'number';
const BOOLEAN = 'boolean';
const STRING = 'string';
const CHARACTER = 'character';
const UNDEFINED = 'undefined';

/**
 * How each compiler type is held in WebAssembly. A character, the result of
 * indexing a string such as `text[index]`, is held as its character code, with
 * a negative sentinel standing in for `undefined` and for the empty string. A
 * string is held as a pointer, with its length in a second `i32` beside it.
 */
const WASM_TYPE = {
  [NUMBER]: 'f64',
  [BOOLEAN]: 'i32',
  [STRING]: 'i32',
  [CHARACTER]: 'i32'
};
const UNDEFINED_CHARACTER = -1;
const EMPTY_CHARACTER = -2;

const JSDOC_TYPES = {
  number: NUMBER,
  boolean: BOOLEAN,
  string: STRING
};

const MATH_FUNCTIONS = {
  abs: 'f64.abs',
  ceil: 'f64.ceil',
  floor: 'f64.floor',
  max: 'f64.max',
  min: 'f64.min',
  trunc: 'f64.trunc'
};

const ARITHMETIC_OPERATORS = {
  '+': 'f64.add',
  '-': 'f64.sub',
  '*': 'f64.mul',
  '/': 'f64.div'
};

const RELATIONAL_OPERATORS = {
  '<': 'f64.lt',
  '<=': 'f64.le',
  '>': 'f64.gt',
  '>=': 'f64.ge'
};

/**
 * Helpers every compiled function may call. Each reproduces the exact
 * JavaScript behavior of the operation it stands for, including what happens
 * past the end of a string. A string is a pointer to its first byte, with its
 * length passed along beside it.
 *
 * `charCodeAt` truncates its index toward zero and reads `NaN` as 0, which is
 * what a saturating truncation does, and a negative index wraps around to one
 * no string is long enough to hold. Indexing with `text[index]` only finds a
 * character at a whole, non-negative index.
 *
 * The data segment always starts with the string `undefined`, which is what
 * `text.includes(undefined)` looks for.
 */
const RUNTIME_HELPERS = `
  (func $__charCodeAt (param $text i32) (param $length i32) (param $index f64) (result f64)
    (local $position i32)
    (local.set $position (i32.trunc_sat_f64_s (local.get $index)))
    (if (result f64) (i32.lt_u (local.get $position) (local.get $length))
      (then (f64.convert_i32_u (i32.load8_u (i32.add (local.get $text) (local.get $position)))))
      (else (f64.const nan))))
  (func $__charAt (param $text i32) (param $length i32) (param $index f64) (result i32)
    (local $position i32)
    (local.set $position (i32.trunc_sat_f64_u (local.get $index)))
    (if (result i32)
      (i32.and
        (i32.lt_u (local.get $position) (local.get $length))
        (f64.eq (f64.convert_i32_u (local.get $position)) (local.get $index)))
      (then (i32.load8_u (i32.add (local.get $text) (local.get $position))))
      (else (i32.const ${UNDEFINED_CHARACTER}))))
  (func $__characterEqualsString (param $character i32) (param $text i32) (param $length i32) (result i32)
    (if (result i32) (i32.eq (local.get $character) (i32.const ${EMPTY_CHARACTER}))
      (then (i32.eqz (local.get $length)))
      (else
        (if (result i32) (i32.eq (local.get $character) (i32.const ${UNDEFINED_CHARACTER}))
          (then (i32.const 0))
          (else
            (if (result i32) (i32.eq (local.get $length) (i32.const 1))
              (then (i32.eq (i32.load8_u (local.get $text)) (local.get $character)))
              (else (i32.const 0))))))))
  (func $__includesUndefined (param $text i32) (param $length i32) (result i32)
    (local $start i32)
    (local $offset i32)
    (block $notFound
      (loop $nextStart
        (br_if $notFound (i32.gt_u (i32.add (local.get $start) (i32.const ${UNDEFINED.length})) (local.get $length)))
        (local.set $offset (i32.const 0))
        (block $mismatch
          (loop $nextByte
            (br_if $mismatch
              (i32.ne
                (i32.load8_u (i32.add (i32.add (local.get $text) (local.get $start)) (local.get $offset)))
                (i32.load8_u (local.get $offset))))
            (local.set $offset (i32.add (local.get $offset) (i32.const 1)))
            (br_if $nextByte (i32.lt_u (local.get $offset) (i32.const ${UNDEFINED.length})))
            (return (i32.const 1))))
        (local.set $start (i32.add (local.get $start) (i32.const 1)))
        (br $nextStart)))
    (i32.const 0))
  (func $__includesCharacter (param $text i32) (param $length i32) (param $character i32) (result i32)
    (local $index i32)
    (if (i32.eq (local.get $character) (i32.const ${EMPTY_CHARACTER}))
      (then (return (i32.const 1))))
    (if (i32.eq (local.get $character) (i32.const ${UNDEFINED_CHARACTER}))
      (then (return (call $__includesUndefined (local.get $text) (local.get $length)))))
    (block $done
      (loop $next
        (br_if $done (i32.ge_u (local.get $index) (local.get $length)))
        (if (i32.eq (i32.load8_u (i32.add (local.get $text) (local.get $index))) (local.get $character))
          (then (return (i32.const 1))))
        (local.set $index (i32.add (local.get $index) (i32.const 1)))
        (br $next)))
    (i32.const 0))
`;

/**
 * Thrown for any construct the compiler cannot translate exactly.
 */
class UnsupportedError extends Error {}

/**
 * Refuses to compile a node.
 *
 * @param {object} node     The AST node that cannot be compiled.
 * @param {string} message  Why it cannot be compiled.
 */
function unsupported (node, message) {
  const line = node?.loc ? ' (line ' + node.loc.start.line + ')' : '';
  throw new UnsupportedError(message + line);
}

/**
 * Writes a string as a WebAssembly text format string literal.
 *
 * @param  {string} text  The string to write.
 * @return {string}       The quoted, escaped string.
 */
function watString (text) {
  let escaped = '';
  for (const byte of new TextEncoder().encode(text)) {
    const printable = byte >= 32 && byte < 127 && byte !== 34 && byte !== 92;
    escaped += printable ? String.fromCharCode(byte) : '\\' + byte.toString(16).padStart(2, '0');
  }
  return '"' + escaped + '"';
}

/**
 * Writes a number as a WebAssembly text format `f64` constant.
 *
 * @param  {number} value  The number.
 * @return {string}        The constant instruction.
 */
function f64Constant (value) {
  if (Number.isNaN(value)) {
    return '(f64.const nan)';
  }
  if (!Number.isFinite(value)) {
    return '(f64.const ' + (value < 0 ? '-inf' : 'inf') + ')';
  }
  if (Object.is(value, -0)) {
    return '(f64.const -0)';
  }
  return '(f64.const ' + String(value) + ')';
}

/**
 * Reads the value of a numeric literal, including a negated one.
 *
 * @param  {object}      node  The AST node.
 * @return {number|null}       The number, or null when the node is not a numeric literal.
 */
function readNumericLiteral (node) {
  if (node?.type === 'Literal' && typeof node.value === 'number') {
    return node.value;
  }
  if (node?.type === 'UnaryExpression' && node.operator === '-') {
    const value = readNumericLiteral(node.argument);
    return value === null ? null : -value;
  }
  return null;
}

/**
 * Reads the `@param` and `@return` types of a JSDoc block.
 *
 * @param  {string} comment  The text of the JSDoc block.
 * @return {object}          The parameter types by name, and the return type.
 */
function parseJsdoc (comment) {
  const params = new Map();
  for (const match of comment.matchAll(/@param\s+\{([^}]+)\}\s+\[?([\w$]+)/g)) {
    params.set(match[2], match[1].trim());
  }
  const returns = /@returns?\s+\{([^}]+)\}/.exec(comment)?.[1].trim();
  return { params, returns };
}

/**
 * Finds the names a module ever assigns to, or assigns a member of, so that a
 * `const` object that is later mutated is never folded into a constant.
 *
 * @param  {object}      ast  The module's AST.
 * @return {Set<string>}      The names of the mutated bindings.
 */
function collectMutatedNames (ast) {
  const mutated = new Set();
  function rootName (node) {
    while (node.type === 'MemberExpression') {
      node = node.object;
    }
    return node.type === 'Identifier' ? node.name : null;
  }
  function visit (node) {
    if (!node || typeof node.type !== 'string') {
      return;
    }
    if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
      const name = rootName(node.left || node.argument);
      if (name) {
        mutated.add(name);
      }
    }
    for (const key in node) {
      const child = node[key];
      if (Array.isArray(child)) {
        child.forEach(visit);
      } else if (child && typeof child === 'object' && key !== 'loc') {
        visit(child);
      }
    }
  }
  visit(ast);
  return mutated;
}

/**
 * The heap arena's views, and how many bytes each of their items spans.
 */
const HEAP_VIEWS = {
  int32: { load: 'i32.load', shift: 2, toNumber: 'f64.convert_i32_s' },
  float64: { load: 'f64.load', shift: 3, toNumber: null }
};

/**
 * Creates a compiler for the modules under a root folder.
 *
 * @param  {string} root              The folder module ids are written relative to.
 * @param  {object} [options]         How to compile.
 * @param  {string} [options.target]  `strings`, the default, for a module that reads strings, or `heap` for one that reads the heap arena.
 * @param  {object} [options.heap]    Where the heap arena is declared, as its `module` path and the `name` of its views.
 * @return {object}                   The compiler.
 */
function createCompiler (root, options = {}) {
  const target = options.target || 'strings';
  const heapBinding = options.heap ? {
    id: relative(root, resolve(root, options.heap.module)).replaceAll('\\', '/'),
    name: options.heap.name
  } : null;
  const modules = new Map();
  const functions = new Map();
  const strings = new Map();
  let functionCount = 0;
  let dataSize = 0;
  if (target === 'strings') {
    stringConstant(UNDEFINED);
  }

  function loadModule (path) {
    const absolutePath = resolve(path);
    let module = modules.get(absolutePath);
    if (module) {
      return module;
    }
    const source = readFileSync(absolutePath, 'utf8');
    const comments = [];
    const ast = parse(source, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      locations: true,
      onComment: comments
    });
    module = {
      path: absolutePath,
      id: relative(root, absolutePath).replaceAll('\\', '/'),
      functions: new Map(),
      constants: new Map(),
      imports: new Map(),
      mutated: collectMutatedNames(ast)
    };
    for (const statement of ast.body) {
      const declaration = statement.type === 'ExportNamedDeclaration' && statement.declaration || statement;
      if (declaration.type === 'FunctionDeclaration' && !declaration.async && !declaration.generator) {
        const jsdocComment = comments.findLast((comment) => {
          return (
            comment.type === 'Block' &&
            comment.value.startsWith('*') &&
            comment.end <= statement.start &&
            !source.slice(comment.end, statement.start).trim()
          );
        });
        module.functions.set(declaration.id.name, {
          node: declaration,
          jsdoc: jsdocComment ? parseJsdoc(jsdocComment.value) : null
        });
      }
      if (declaration.type === 'VariableDeclaration' && declaration.kind === 'const') {
        for (const declarator of declaration.declarations) {
          if (declarator.id.type === 'Identifier' && declarator.init) {
            module.constants.set(declarator.id.name, declarator.init);
          }
        }
      }
      if (statement.type === 'ImportDeclaration' && statement.source.value.startsWith('.')) {
        for (const specifier of statement.specifiers) {
          if (specifier.type === 'ImportSpecifier') {
            module.imports.set(specifier.local.name, {
              path: resolve(dirname(absolutePath), statement.source.value),
              name: specifier.imported.name
            });
          }
        }
      }
    }
    modules.set(absolutePath, module);
    return module;
  }

  /**
   * Follows a module-level name, through imports, to where it is declared.
   *
   * @param  {object}      module  The module the name is used in.
   * @param  {string}      name    The name.
   * @return {object|null}         The declaring module and the name there.
   */
  function resolveBinding (module, name) {
    const imported = module.imports.get(name);
    if (imported) {
      return resolveBinding(loadModule(imported.path), imported.name);
    }
    if (module.functions.has(name) || module.constants.has(name)) {
      return { module, name };
    }
    return null;
  }

  /**
   * Resolves a module-level name to a constant the compiler can fold: a
   * number, a string, or an object whose members are all numbers.
   *
   * @param  {object}      module  The module the name is used in.
   * @param  {string}      name    The name.
   * @return {object|null}         The constant, or null.
   */
  function resolveConstant (module, name) {
    const binding = resolveBinding(module, name);
    if (!binding || !binding.module.constants.has(binding.name)) {
      return null;
    }
    const init = binding.module.constants.get(binding.name);
    const mutated = binding.module.mutated.has(binding.name);
    const number = readNumericLiteral(init);
    if (number !== null) {
      return { kind: NUMBER, value: number };
    }
    if (init.type === 'Literal' && typeof init.value === 'string') {
      return { kind: STRING, value: init.value };
    }
    if (init.type === 'ObjectExpression' && !mutated) {
      const members = new Map();
      for (const property of init.properties) {
        const value = readNumericLiteral(property.value);
        if (property.type !== 'Property' || property.computed || value === null) {
          return null;
        }
        members.set(property.key.name ?? String(property.key.value), value);
      }
      return { kind: 'object', members };
    }
    return null;
  }

  /**
   * Places a string constant in the module's data, once.
   *
   * @param  {string} value  The string.
   * @return {object}        The compiled string.
   */
  function stringConstant (value) {
    if (!strings.has(value)) {
      strings.set(value, dataSize);
      dataSize += value.length;
    }
    return {
      type: STRING,
      code: '(i32.const ' + strings.get(value) + ')',
      length: '(i32.const ' + value.length + ')',
      literal: value
    };
  }

  function compileStringLiteral (node, value) {
    if (target !== 'strings') {
      unsupported(node, 'uses a string, which only a strings module can');
    }
    if (!/^[\0-\x7F]*$/.test(value)) {
      unsupported(node, 'uses a string constant with characters outside ASCII');
    }
    return stringConstant(value);
  }

  /**
   * Finds, or compiles, a function and everything it calls.
   *
   * A string parameter that is passed a single character, such as
   * `text[index]`, is compiled in a separate copy of the function that holds
   * it as a character.
   *
   * @param  {object} module           The module the function is declared in.
   * @param  {string} name             The function's name.
   * @param  {Array}  [argumentTypes]  The types of the arguments it is called with, when called from compiled code.
   * @return {object}                  The compiled function record.
   */
  function requireFunction (module, name, argumentTypes) {
    const declaration = module.functions.get(name);
    const characterParams = (argumentTypes || []).map((type) => type === CHARACTER);
    let key = module.id + '#' + name;
    if (characterParams.includes(true)) {
      key += '(' + argumentTypes.join(',') + ')';
    }
    let record = functions.get(key);
    if (record) {
      if (record.error) {
        throw new UnsupportedError(record.error);
      }
      return record;
    }
    record = {
      key,
      module,
      name,
      wasmName: '$f' + (functionCount++) + '_' + name,
      calls: new Set(),
      params: [],
      returns: null,
      code: null,
      error: null
    };
    functions.set(key, record);
    try {
      const { node, jsdoc } = declaration;
      if (!jsdoc) {
        unsupported(node, 'has no JSDoc to read its types from');
      }
      for (const param of node.params) {
        if (param.type !== 'Identifier') {
          unsupported(param, 'has a default, rest, or destructured parameter');
        }
        let type = JSDOC_TYPES[jsdoc.params.get(param.name)];
        if (type === STRING && target !== 'strings') {
          unsupported(param, 'takes a string, which only a strings module can');
        }
        if (type === STRING && characterParams[record.params.length]) {
          type = CHARACTER;
        }
        if (!type) {
          unsupported(param, 'parameter `' + param.name + '` is not documented as a number, boolean, or string');
        }
        record.params.push({ name: param.name, type });
      }
      record.returns = JSDOC_TYPES[jsdoc.returns];
      if (!record.returns || record.returns === STRING) {
        unsupported(node, 'does not return a number or boolean');
      }
      record.code = compileFunctionBody(record, node);
    } catch (error) {
      if (!(error instanceof UnsupportedError)) {
        throw error;
      }
      record.error = error.message;
      throw error;
    }
    return record;
  }

  function compileFunctionBody (record, node) {
    const context = {
      record,
      locals: [],
      scopes: [new Map()],
      loops: [],
      labelCount: 0
    };
    for (const param of record.params) {
      context.scopes[0].set(param.name, {
        wasmName: '$p_' + param.name,
        lengthName: '$n_' + param.name,
        type: param.type,
        constant: param.type === STRING
      });
    }
    if (node.body.type !== 'BlockStatement') {
      unsupported(node, 'is not a block-bodied function');
    }
    if (!alwaysReturns(node.body)) {
      unsupported(node, 'can finish without returning a value');
    }
    const body = compileStatement(context, node.body);
    const params = record.params.map((param) => {
      const length = param.type === STRING ? ' (param $n_' + param.name + ' i32)' : '';
      return '(param $p_' + param.name + ' ' + WASM_TYPE[param.type] + ')' + length;
    }).join(' ');
    const locals = context.locals.map((local) => {
      const length = local.type === STRING ? ' (local ' + local.lengthName + ' i32)' : '';
      return '(local ' + local.wasmName + ' ' + WASM_TYPE[local.type] + ')' + length;
    }).join(' ');
    return [
      '(func ' + record.wasmName + ' ' + params + ' (result ' + WASM_TYPE[record.returns] + ') ' + locals,
      body,
      '(unreachable))'
    ].join('\n');
  }

  function alwaysReturns (node) {
    if (node.type === 'ReturnStatement') {
      return true;
    }
    if (node.type === 'BlockStatement') {
      return node.body.some(alwaysReturns);
    }
    if (node.type === 'IfStatement') {
      return Boolean(node.alternate) && alwaysReturns(node.consequent) && alwaysReturns(node.alternate);
    }
    return false;
  }

  function declareLocal (context, name, type, constant) {
    const local = {
      wasmName: '$l' + context.locals.length + '_' + name,
      lengthName: '$n' + context.locals.length + '_' + name,
      type,
      constant
    };
    context.locals.push(local);
    if (name) {
      context.scopes.at(-1).set(name, local);
    }
    return local;
  }

  function temporary (context, type) {
    return declareLocal(context, '', type, false).wasmName;
  }

  function lookupLocal (context, name) {
    for (let index = context.scopes.length - 1; index >= 0; index--) {
      const local = context.scopes[index].get(name);
      if (local) {
        return local;
      }
    }
    return null;
  }

  function withScope (context, compile) {
    context.scopes.push(new Map());
    try {
      return compile();
    } finally {
      context.scopes.pop();
    }
  }

  function compileStatement (context, node) {
    switch (node.type) {
      case 'BlockStatement':
        return withScope(context, () => {
          return node.body.map((statement) => {
            return compileStatement(context, statement);
          }).join('\n');
        });
      case 'EmptyStatement':
        return '';
      case 'VariableDeclaration':
        return compileVariableDeclaration(context, node);
      case 'ExpressionStatement':
        return compileEffect(context, node.expression);
      case 'ReturnStatement': {
        if (!node.argument) {
          unsupported(node, 'returns without a value');
        }
        const value = compileExpression(context, node.argument);
        expectType(node, value, context.record.returns);
        return '(return ' + value.code + ')';
      }
      case 'IfStatement': {
        const test = compileCondition(context, node.test);
        const consequent = withScope(context, () => {
          return compileStatement(context, node.consequent);
        });
        let alternate = '';
        if (node.alternate) {
          alternate = '(else ' + withScope(context, () => {
            return compileStatement(context, node.alternate);
          }) + ')';
        }
        return '(if ' + test + ' (then ' + consequent + ') ' + alternate + ')';
      }
      case 'WhileStatement':
        return compileLoop(context, { test: node.test, body: node.body });
      case 'DoWhileStatement':
        return compileLoop(context, { test: node.test, body: node.body, testAfter: true });
      case 'ForStatement':
        return withScope(context, () => {
          let init = '';
          if (node.init?.type === 'VariableDeclaration') {
            init = compileVariableDeclaration(context, node.init);
          } else if (node.init) {
            init = compileEffect(context, node.init);
          }
          return init + '\n' + compileLoop(context, node);
        });
      case 'BreakStatement':
      case 'ContinueStatement': {
        if (node.label) {
          unsupported(node, 'uses a labeled ' + node.type);
        }
        const loop = context.loops.at(-1);
        if (!loop) {
          unsupported(node, 'uses break or continue outside a loop');
        }
        return '(br ' + (node.type === 'BreakStatement' ? loop.breakLabel : loop.continueLabel) + ')';
      }
      default:
        return unsupported(node, 'uses a ' + node.type);
    }
  }

  function compileVariableDeclaration (context, node) {
    if (node.kind === 'var') {
      unsupported(node, 'uses var');
    }
    return node.declarations.map((declarator) => {
      if (declarator.id.type !== 'Identifier' || !declarator.init) {
        unsupported(declarator, 'declares a variable without a plain name and initial value');
      }
      const value = compileExpression(context, declarator.init);
      if (!WASM_TYPE[value.type]) {
        unsupported(declarator, 'declares a variable of an unsupported type');
      }
      if (value.type === STRING && node.kind !== 'const') {
        unsupported(declarator, 'declares a string variable that may be reassigned');
      }
      const local = declareLocal(context, declarator.id.name, value.type, node.kind === 'const');
      const length = value.type === STRING ? ' (local.set ' + local.lengthName + ' ' + value.length + ')' : '';
      return '(local.set ' + local.wasmName + ' ' + value.code + ')' + length;
    }).join('\n');
  }

  /**
   * Compiles a loop. The test is checked at the top (or the bottom, for a
   * `do...while`), and `continue` jumps to the end of the body, so the update
   * of a `for` loop still runs before the next test.
   *
   * @param  {object} context  The function being compiled.
   * @param  {object} loop     The loop's `test`, `body`, optional `update`, and whether the test runs after the body.
   * @return {string}          The compiled loop.
   */
  function compileLoop (context, loop) {
    const id = context.labelCount++;
    const labels = {
      breakLabel: '$break' + id,
      continueLabel: '$continue' + id
    };
    const test = loop.test ? compileCondition(context, loop.test) : '(i32.const 1)';
    context.loops.push(labels);
    const body = withScope(context, () => {
      return compileStatement(context, loop.body);
    });
    context.loops.pop();
    const update = loop.update ? compileEffect(context, loop.update) : '';
    const exitTest = '(br_if ' + labels.breakLabel + ' (i32.eqz ' + test + '))';
    return [
      '(block ' + labels.breakLabel,
      '(loop $loop' + id,
      loop.testAfter ? '' : exitTest,
      '(block ' + labels.continueLabel + ' ' + body + ')',
      update,
      loop.testAfter ? exitTest : '',
      '(br $loop' + id + ')))'
    ].join('\n');
  }

  /**
   * Reads a string literal of at most one character as a character, so it can
   * stand beside one, as the `''` in `text[index] || ''` does.
   *
   * @param  {object} value  The compiled value.
   * @return {object}        The value as a character, or unchanged.
   */
  function asCharacter (value) {
    if (value.type !== STRING || value.literal === undefined || value.literal.length > 1) {
      return value;
    }
    const code = value.literal.length ? value.literal.charCodeAt(0) : EMPTY_CHARACTER;
    return { type: CHARACTER, code: '(i32.const ' + code + ')' };
  }

  /**
   * Brings two values that may be a character and a short string literal to
   * the same type.
   *
   * @param  {object} first   The first compiled value.
   * @param  {object} second  The second compiled value.
   * @return {Array}          Both values.
   */
  function unifyCharacters (first, second) {
    if (first.type === CHARACTER) {
      return [first, asCharacter(second)];
    }
    if (second.type === CHARACTER) {
      return [asCharacter(first), second];
    }
    return [first, second];
  }

  function expectType (node, value, type) {
    if (value.type !== type) {
      unsupported(node, 'mixes a ' + value.type + ' where a ' + type + ' is expected');
    }
  }

  function findAssignable (context, node) {
    if (node.type !== 'Identifier') {
      unsupported(node, 'assigns to something other than a local variable');
    }
    const local = lookupLocal(context, node.name);
    if (!local) {
      unsupported(node, 'assigns to `' + node.name + '`, which is not a local variable');
    }
    if (local.constant) {
      unsupported(node, 'assigns to the constant `' + node.name + '`');
    }
    return local;
  }

  /**
   * Compiles the value an assignment or update stores, without reading it.
   *
   * @param  {object} context  The function being compiled.
   * @param  {object} node     The assignment or update expression.
   * @return {object}          The local assigned to and the value stored.
   */
  function compileStore (context, node) {
    if (node.type === 'UpdateExpression') {
      const local = findAssignable(context, node.argument);
      expectType(node, local, NUMBER);
      const operator = node.operator === '++' ? 'f64.add' : 'f64.sub';
      return { local, code: '(' + operator + ' (local.get ' + local.wasmName + ') (f64.const 1))' };
    }
    const local = findAssignable(context, node.left);
    const value = compileExpression(context, node.right);
    if (node.operator === '=') {
      expectType(node, value, local.type);
      return { local, code: value.code };
    }
    const operator = ARITHMETIC_OPERATORS[node.operator.slice(0, -1)];
    if (!operator) {
      unsupported(node, 'uses the ' + node.operator + ' operator');
    }
    expectType(node, local, NUMBER);
    expectType(node, value, NUMBER);
    return { local, code: '(' + operator + ' (local.get ' + local.wasmName + ') ' + value.code + ')' };
  }

  function compileEffect (context, node) {
    if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
      const { local, code } = compileStore(context, node);
      return '(local.set ' + local.wasmName + ' ' + code + ')';
    }
    return '(drop ' + compileExpression(context, node).code + ')';
  }

  /**
   * Compiles whether a value is truthy, by the rules of JavaScript.
   *
   * @param  {object} node   The AST node, for error messages.
   * @param  {object} value  The compiled value.
   * @return {string}        An `i32` that is 1 when the value is truthy.
   */
  function truthiness (node, value) {
    switch (value.type) {
      case BOOLEAN:
        return value.code;
      case NUMBER:
        // Only 0, -0, and NaN are falsy, and neither is greater than 0
        return '(f64.gt (f64.abs ' + value.code + ') (f64.const 0))';
      case CHARACTER:
        // Only `undefined` and the empty string are falsy
        return '(i32.ge_s ' + value.code + ' (i32.const 0))';
      case STRING:
        return '(i32.ne ' + value.length + ' (i32.const 0))';
      default:
        return unsupported(node, 'tests the truthiness of a ' + value.type);
    }
  }

  function compileCondition (context, node) {
    if (node.type === 'LogicalExpression' && node.operator !== '??') {
      const left = compileCondition(context, node.left);
      const right = compileCondition(context, node.right);
      if (node.operator === '&&') {
        return '(if (result i32) ' + left + ' (then ' + right + ') (else (i32.const 0)))';
      }
      return '(if (result i32) ' + left + ' (then (i32.const 1)) (else ' + right + '))';
    }
    if (node.type === 'UnaryExpression' && node.operator === '!') {
      return '(i32.eqz ' + compileCondition(context, node.argument) + ')';
    }
    return truthiness(node, compileExpression(context, node));
  }

  function compileExpression (context, node) {
    switch (node.type) {
      case 'Literal':
        if (typeof node.value === 'number') {
          return { type: NUMBER, code: f64Constant(node.value) };
        }
        if (typeof node.value === 'boolean') {
          return { type: BOOLEAN, code: '(i32.const ' + Number(node.value) + ')' };
        }
        if (typeof node.value === 'string') {
          return compileStringLiteral(node, node.value);
        }
        return unsupported(node, 'uses a literal that is not a number, boolean, or string');
      case 'Identifier':
        return compileIdentifier(context, node);
      case 'MemberExpression':
        return compileMemberExpression(context, node);
      case 'CallExpression':
        return compileCall(context, node);
      case 'UnaryExpression':
        return compileUnary(context, node);
      case 'BinaryExpression':
        return compileBinary(context, node);
      case 'LogicalExpression':
        return compileLogical(context, node);
      case 'ConditionalExpression': {
        const test = compileCondition(context, node.test);
        const [consequent, alternate] = unifyCharacters(
          compileExpression(context, node.consequent),
          compileExpression(context, node.alternate)
        );
        expectType(node, alternate, consequent.type);
        return {
          type: consequent.type,
          code: '(if (result ' + WASM_TYPE[consequent.type] + ') ' + test + ' (then ' + consequent.code + ') (else ' + alternate.code + '))'
        };
      }
      case 'AssignmentExpression': {
        const { local, code } = compileStore(context, node);
        return { type: local.type, code: '(local.tee ' + local.wasmName + ' ' + code + ')' };
      }
      case 'UpdateExpression': {
        const { local, code } = compileStore(context, node);
        if (node.prefix) {
          return { type: NUMBER, code: '(local.tee ' + local.wasmName + ' ' + code + ')' };
        }
        const previous = temporary(context, NUMBER);
        return {
          type: NUMBER,
          code: '(block (result f64) (local.set ' + previous + ' (local.get ' + local.wasmName + ')) (local.set ' + local.wasmName + ' ' + code + ') (local.get ' + previous + '))'
        };
      }
      default:
        return unsupported(node, 'uses a ' + node.type);
    }
  }

  function compileIdentifier (context, node) {
    if (node.name === 'undefined' && !lookupLocal(context, node.name)) {
      return { type: UNDEFINED, code: null };
    }
    const local = lookupLocal(context, node.name);
    if (local) {
      return {
        type: local.type,
        code: '(local.get ' + local.wasmName + ')',
        length: '(local.get ' + local.lengthName + ')'
      };
    }
    const constant = resolveConstant(context.record.module, node.name);
    if (constant?.kind === NUMBER) {
      return { type: NUMBER, code: f64Constant(constant.value) };
    }
    if (constant?.kind === STRING) {
      return compileStringLiteral(node, constant.value);
    }
    return unsupported(node, 'reads `' + node.name + '`, which is not a local, a parameter, or a constant number or string');
  }

  /**
   * Finds which view of the heap arena a member expression reads from, when it
   * reads `heap.int32` or `heap.float64` of the arena's own `heap`.
   *
   * @param  {object}      context  The function being compiled.
   * @param  {object}      node     The expression the view is indexed from.
   * @return {object|null}          The view, or null when the expression is not one.
   */
  function findHeapView (context, node) {
    if (
      target !== 'heap' ||
      !heapBinding ||
      node.type !== 'MemberExpression' ||
      node.computed ||
      node.object.type !== 'Identifier' ||
      lookupLocal(context, node.object.name)
    ) {
      return null;
    }
    const binding = resolveBinding(context.record.module, node.object.name);
    if (binding?.module.id !== heapBinding.id || binding.name !== heapBinding.name) {
      return null;
    }
    return Object.hasOwn(HEAP_VIEWS, node.property.name) ? HEAP_VIEWS[node.property.name] : null;
  }

  function compileMemberExpression (context, node) {
    const heapView = node.computed ? findHeapView(context, node.object) : null;
    if (heapView) {
      const index = compileExpression(context, node.property);
      expectType(node.property, index, NUMBER);
      const address = '(i32.shl (i32.trunc_sat_f64_s ' + index.code + ') (i32.const ' + heapView.shift + '))';
      const load = '(' + heapView.load + ' ' + address + ')';
      return { type: NUMBER, code: heapView.toNumber ? '(' + heapView.toNumber + ' ' + load + ')' : load };
    }
    if (!node.computed && node.object.type === 'Identifier' && !lookupLocal(context, node.object.name)) {
      const constant = resolveConstant(context.record.module, node.object.name);
      if (constant?.kind === 'object' && constant.members.has(node.property.name)) {
        return { type: NUMBER, code: f64Constant(constant.members.get(node.property.name)) };
      }
    }
    const object = compileExpression(context, node.object);
    if (object.type !== STRING) {
      unsupported(node, 'reads a property of a ' + object.type);
    }
    if (!node.computed && node.property.name === 'length') {
      return { type: NUMBER, code: '(f64.convert_i32_u ' + object.length + ')' };
    }
    if (node.computed) {
      const index = compileExpression(context, node.property);
      expectType(node.property, index, NUMBER);
      return { type: CHARACTER, code: '(call $__charAt ' + object.code + ' ' + object.length + ' ' + index.code + ')' };
    }
    return unsupported(node, 'reads the `' + node.property.name + '` property of a string');
  }

  function compileCall (context, node) {
    const { callee } = node;
    const args = node.arguments;
    if (args.some((arg) => arg.type === 'SpreadElement')) {
      unsupported(node, 'spreads arguments');
    }
    if (callee.type === 'MemberExpression' && !callee.computed) {
      const method = callee.property.name;
      if (callee.object.type === 'Identifier' && callee.object.name === 'Math' && !lookupLocal(context, 'Math')) {
        return compileMathCall(context, node, method);
      }
      const object = compileExpression(context, callee.object);
      if (object.type !== STRING) {
        unsupported(node, 'calls a method of a ' + object.type);
      }
      if (method === 'charCodeAt' && args.length <= 1) {
        const index = args.length ? compileExpression(context, args[0]) : { type: NUMBER, code: '(f64.const 0)' };
        expectType(node, index, NUMBER);
        return { type: NUMBER, code: '(call $__charCodeAt ' + object.code + ' ' + object.length + ' ' + index.code + ')' };
      }
      if (method === 'includes' && args.length === 1) {
        const character = compileExpression(context, args[0]);
        expectType(node, character, CHARACTER);
        return { type: BOOLEAN, code: '(call $__includesCharacter ' + object.code + ' ' + object.length + ' ' + character.code + ')' };
      }
      return unsupported(node, 'calls the `' + method + '` method of a string');
    }
    if (callee.type !== 'Identifier' || lookupLocal(context, callee.name)) {
      unsupported(node, 'calls something other than a named function');
    }
    if (callee.name === 'Boolean' && args.length === 1) {
      return { type: BOOLEAN, code: truthiness(node, compileExpression(context, args[0])) };
    }
    const binding = resolveBinding(context.record.module, callee.name);
    if (!binding || !binding.module.functions.has(binding.name)) {
      unsupported(node, 'calls `' + callee.name + '`, which is not a function declared in the library');
    }
    const values = args.map((arg) => compileExpression(context, arg));
    let target;
    try {
      target = requireFunction(binding.module, binding.name, values.map((value) => value.type));
    } catch (error) {
      if (error instanceof UnsupportedError) {
        unsupported(node, 'calls `' + binding.module.id + '#' + binding.name + '`, which cannot be compiled: ' + error.message);
      }
      throw error;
    }
    context.record.calls.add(target.key);
    if (args.length !== target.params.length) {
      unsupported(node, 'calls `' + callee.name + '` with ' + args.length + ' arguments instead of ' + target.params.length);
    }
    const compiledArgs = values.map((value, index) => {
      expectType(args[index], value, target.params[index].type);
      return value.type === STRING ? value.code + ' ' + value.length : value.code;
    });
    return {
      type: target.returns,
      code: '(call ' + target.wasmName + ' ' + compiledArgs.join(' ') + ')'
    };
  }

  function compileMathCall (context, node, method) {
    const instruction = MATH_FUNCTIONS[method];
    const binary = method === 'min' || method === 'max';
    if (!instruction || node.arguments.length !== (binary ? 2 : 1)) {
      unsupported(node, 'calls Math.' + method + ' with ' + node.arguments.length + ' arguments');
    }
    const args = node.arguments.map((arg) => {
      const value = compileExpression(context, arg);
      expectType(arg, value, NUMBER);
      return value.code;
    });
    return { type: NUMBER, code: '(' + instruction + ' ' + args.join(' ') + ')' };
  }

  function compileUnary (context, node) {
    if (node.operator === '!') {
      return { type: BOOLEAN, code: '(i32.eqz ' + compileCondition(context, node.argument) + ')' };
    }
    const argument = compileExpression(context, node.argument);
    if (node.operator === '-' || node.operator === '+') {
      expectType(node, argument, NUMBER);
      return {
        type: NUMBER,
        code: node.operator === '-' ? '(f64.neg ' + argument.code + ')' : argument.code
      };
    }
    return unsupported(node, 'uses the unary ' + node.operator + ' operator');
  }

  function compileBinary (context, node) {
    const left = compileExpression(context, node.left);
    const right = compileExpression(context, node.right);
    const { operator } = node;
    if (ARITHMETIC_OPERATORS[operator] || RELATIONAL_OPERATORS[operator]) {
      expectType(node.left, left, NUMBER);
      expectType(node.right, right, NUMBER);
      return {
        type: ARITHMETIC_OPERATORS[operator] ? NUMBER : BOOLEAN,
        code: '(' + (ARITHMETIC_OPERATORS[operator] || RELATIONAL_OPERATORS[operator]) + ' ' + left.code + ' ' + right.code + ')'
      };
    }
    if (operator === '===' || operator === '!==') {
      const equality = compileStrictEquality(node, left, right);
      return {
        type: BOOLEAN,
        code: operator === '===' ? equality : '(i32.eqz ' + equality + ')'
      };
    }
    return unsupported(node, 'uses the ' + operator + ' operator');
  }

  /**
   * Compiles `===` between two values.
   *
   * @param  {object} node   The comparison, for error messages.
   * @param  {object} left   The compiled left side.
   * @param  {object} right  The compiled right side.
   * @return {string}        An `i32` that is 1 when the values are strictly equal.
   */
  function compileStrictEquality (node, left, right) {
    if (left.type === CHARACTER && right.type !== CHARACTER) {
      return compileStrictEquality(node, right, left);
    }
    if (right.type === CHARACTER) {
      if (left.type === UNDEFINED) {
        return '(i32.eq ' + right.code + ' (i32.const ' + UNDEFINED_CHARACTER + '))';
      }
      if (left.type === CHARACTER) {
        return '(i32.eq ' + left.code + ' ' + right.code + ')';
      }
      if (left.type === STRING && left.literal !== undefined) {
        if (left.literal.length > 1) {
          return '(block (result i32) (drop ' + right.code + ') (i32.const 0))';
        }
        const code = left.literal.length ? left.literal.charCodeAt(0) : EMPTY_CHARACTER;
        return '(i32.eq ' + right.code + ' (i32.const ' + code + '))';
      }
      if (left.type === STRING) {
        return '(call $__characterEqualsString ' + right.code + ' ' + left.code + ' ' + left.length + ')';
      }
    }
    if (left.type === right.type && (left.type === NUMBER || left.type === BOOLEAN)) {
      return '(' + (left.type === NUMBER ? 'f64' : 'i32') + '.eq ' + left.code + ' ' + right.code + ')';
    }
    return unsupported(node, 'compares a ' + left.type + ' with a ' + right.type);
  }

  /**
   * Compiles `&&` or `||` used for its value. Both sides must be of one type,
   * and the left side is only evaluated once.
   *
   * @param  {object} context  The function being compiled.
   * @param  {object} node     The logical expression.
   * @return {object}          The compiled value.
   */
  function compileLogical (context, node) {
    if (node.operator === '??') {
      unsupported(node, 'uses the ?? operator');
    }
    const [left, right] = unifyCharacters(compileExpression(context, node.left), compileExpression(context, node.right));
    expectType(node, right, left.type);
    const wasmType = WASM_TYPE[left.type];
    if (!wasmType || left.type === STRING) {
      unsupported(node, 'uses ' + node.operator + ' on a ' + left.type);
    }
    const saved = temporary(context, left.type);
    const test = truthiness(node, { type: left.type, code: '(local.tee ' + saved + ' ' + left.code + ')' });
    const keepLeft = '(local.get ' + saved + ')';
    const whenTruthy = node.operator === '&&' ? right.code : keepLeft;
    const whenFalsy = node.operator === '&&' ? keepLeft : right.code;
    return {
      type: left.type,
      code: '(if (result ' + wasmType + ') ' + test + ' (then ' + whenTruthy + ') (else ' + whenFalsy + '))'
    };
  }

  /**
   * Compiles the requested functions, and the functions they call, into one
   * WebAssembly module. A function that cannot be compiled is reported rather
   * than failing the build, and so is every function that depends on it.
   *
   * @param  {Array}  requests  Each `{ module, functions }` to compile, where `module` is a path.
   * @return {object}           The module's `binary` and `text`, the `kernels` it exports, and the `skipped` functions with why.
   */
  function compile (requests) {
    const entries = [];
    const skipped = [];
    for (const request of requests) {
      const module = loadModule(request.module);
      for (const name of request.functions) {
        if (!module.functions.has(name)) {
          throw new Error('`' + name + '` is not a function declared at the top level of ' + module.id);
        }
        try {
          entries.push(requireFunction(module, name));
        } catch (error) {
          if (!(error instanceof UnsupportedError)) {
            throw error;
          }
          skipped.push({ kernel: module.id + '#' + name, reason: error.message });
        }
      }
    }

    // A function that compiled may still call one that later failed, through
    // recursion, so drop everything that reaches a failed function
    let changed = true;
    while (changed) {
      changed = false;
      for (const record of functions.values()) {
        const failedCall = !record.error && [...record.calls].find((key) => functions.get(key).error);
        if (failedCall) {
          record.error = 'calls `' + failedCall + '`, which cannot be compiled';
          changed = true;
        }
      }
    }
    const kernels = entries.filter((record) => {
      if (record.error) {
        skipped.push({ kernel: record.key, reason: record.error });
      }
      return !record.error;
    });

    const exports = kernels.map((record) => {
      return '(export ' + watString(record.key) + ' (func ' + record.wasmName + '))';
    });
    const data = [...strings].map(([value, offset]) => {
      return '(data (i32.const ' + offset + ') ' + watString(value) + ')';
    });
    // Strings are copied in after the constants, on a 16 byte boundary
    const stringBase = Math.ceil(dataSize / 16) * 16;
    const compiledFunctions = [...functions.values()].filter((record) => !record.error);
    // A heap module's memory is the arena itself, which the runtime grows as
    // the arena asks, starting from the size the arena starts at
    const memory = target === 'strings' ?
      ['(memory (export "memory") 1)', '(global (export "stringBase") i32 (i32.const ' + stringBase + '))', ...data, RUNTIME_HELPERS] :
      ['(memory (export "memory") 16)'];
    const text = [
      '(module',
      ...memory,
      ...compiledFunctions.map((record) => record.code),
      ...exports,
      ')'
    ].join('\n');

    const wasmModule = binaryen.parseText(text);
    try {
      // Saturating float to int conversion is the only feature used beyond
      // the first version of WebAssembly, and every engine has shipped it
      wasmModule.setFeatures(binaryen.Features.MVP | binaryen.Features.NontrappingFPToInt);
      if (!wasmModule.validate()) {
        throw new Error('The compiled WebAssembly module is invalid');
      }
      binaryen.setOptimizeLevel(3);
      binaryen.setShrinkLevel(0);
      binaryen.setFlexibleInlineMaxSize(150);
      binaryen.setOneCallerInlineMaxSize(1000);
      wasmModule.optimize();
      return {
        binary: wasmModule.emitBinary(),
        text: wasmModule.emitText(),
        target,
        kernels: kernels.map((record) => {
          return {
            id: record.key,
            module: record.module.id,
            name: record.name,
            params: record.params.map((param) => param.type),
            returns: record.returns
          };
        }),
        skipped
      };
    } finally {
      wasmModule.dispose();
    }
  }

  return { compile };
}

export { createCompiler };
