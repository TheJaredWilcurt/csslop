/* eslint-disable import-x/no-extraneous-dependencies,import-x/no-unused-modules */

/**
 * @file A Vite plugin that swaps the compiled kernels into the bundle. Each
 *       module that declares a kernel keeps its JavaScript version under a
 *       new name, and the original name becomes a live binding that the
 *       WebAssembly runtime points at whichever version is in use.
 */

import { resolve } from 'node:path';

import { parse } from 'acorn';
import { MagicString } from 'magic-string';

const VIRTUAL_MODULE_ID = 'virtual:csslop-wasm';
const RESOLVED_VIRTUAL_MODULE_ID = '\0' + VIRTUAL_MODULE_ID;
const RUNTIME_PATH = resolve(import.meta.dirname, 'runtime.js');

/**
 * Writes the JavaScript wrapper that stages a kernel's arguments and calls
 * its WebAssembly export. An argument of the wrong type, or a string that
 * cannot be copied in, sends the call to the JavaScript version instead, so
 * the result is always what the JavaScript would have returned.
 *
 * @param  {object} kernel  The compiled kernel, with its `name`, `params`, and `returns` types.
 * @return {string}         A function that builds the wrapper.
 */
function writeWrapperFactory (kernel) {
  const args = kernel.params.map((type, index) => 'a' + index);
  const lines = [];
  const kernelArgs = [];
  let offset = '0';
  kernel.params.forEach((type, index) => {
    const arg = args[index];
    if (type === 'string') {
      const length = 'n' + index;
      if (offset === '0') {
        lines.push('const ' + length + ' = stageText(' + arg + ');');
      } else {
        lines.push('const ' + length + ' = stageExtraText(' + arg + ', ' + offset + ');');
      }
      lines.push('if (' + length + ' < 0) { return js(' + args.join(', ') + '); }');
      kernelArgs.push(offset === '0' ? 'base' : 'base + ' + offset, length);
      offset = offset === '0' ? length : offset + ' + ' + length;
    } else {
      lines.push('if (typeof ' + arg + ' !== \'' + type + '\') { return js(' + args.join(', ') + '); }');
      kernelArgs.push(type === 'boolean' ? 'Number(' + arg + ')' : arg);
    }
  });
  const call = 'kernel(' + kernelArgs.join(', ') + ')';
  lines.push('return ' + (kernel.returns === 'boolean' ? call + ' === 1' : call) + ';');
  return [
    '(stageText, stageExtraText, base, js, kernel) => function ' + kernel.name + ' (' + args.join(', ') + ') {',
    ...lines.map((line) => '  ' + line),
    '}'
  ].join('\n');
}

/**
 * Writes the virtual module that embeds the WebAssembly modules and exposes
 * the runtime to the kernel modules, the heap arena, and the library entry.
 *
 * @param  {Array<object>} modules  Each module's `description` from `kernels.js`, and its `compiled` output.
 * @return {string}                 The module's source.
 */
function writeVirtualModule (modules) {
  const descriptions = modules.map(({ description, compiled }) => {
    const wrappers = compiled.kernels.map((kernel) => {
      return JSON.stringify(kernel.id) + ': ' + writeWrapperFactory(kernel);
    });
    return [
      '{',
      'name: ' + JSON.stringify(description.name) + ',',
      'target: ' + JSON.stringify(description.target) + ',',
      'enabledByDefault: ' + Boolean(description.enabledByDefault) + ',',
      'base64: ' + JSON.stringify(Buffer.from(compiled.binary).toString('base64')) + ',',
      'wrappers: {',
      wrappers.join(',\n'),
      '}',
      '}'
    ].join('\n');
  });
  return [
    'import { createWasmRuntime } from ' + JSON.stringify(RUNTIME_PATH.replaceAll('\\', '/')) + ';',
    '',
    'const runtime = createWasmRuntime([',
    descriptions.join(',\n'),
    ']);',
    '',
    'export const registerWasmHeap = runtime.registerHeap;',
    'export const registerWasmKernel = runtime.register;',
    'export const releaseWasmMemory = runtime.release;',
    'export const setWasmEnabled = runtime.setEnabled;',
    'export const getWasmStatus = runtime.status;',
    'export const wasmReady = runtime.ready;',
    ''
  ].join('\n');
}

/**
 * Renames each kernel's JavaScript version and puts a live binding under its
 * original name, which every caller in the bundle, inside the module or
 * importing it, goes through.
 *
 * @param  {string} code     The module's source.
 * @param  {Array}  kernels  The kernels the module declares.
 * @param  {string} id       The module's path, for the source map.
 * @return {object}          The transformed code and its source map.
 */
function transformKernelModule (code, kernels, id) {
  const ast = parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  const output = new MagicString(code);
  const header = ['import { registerWasmKernel as __registerWasmKernel } from \'' + VIRTUAL_MODULE_ID + '\';'];
  const reexports = [];
  for (const kernel of kernels) {
    const statement = ast.body.find((node) => {
      const declaration = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
      return declaration?.type === 'FunctionDeclaration' && declaration.id.name === kernel.name;
    });
    if (!statement) {
      throw new Error('Could not find the kernel `' + kernel.name + '` in ' + id);
    }
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    const jsName = kernel.name + '$js';
    output.overwrite(declaration.id.start, declaration.id.end, jsName);
    if (statement !== declaration) {
      output.remove(statement.start, declaration.start);
      reexports.push(kernel.name);
    }
    header.push(
      'let ' + kernel.name + ' = ' + jsName + ';',
      '__registerWasmKernel(' + JSON.stringify(kernel.id) + ', ' + jsName + ', (implementation) => { ' + kernel.name + ' = implementation; });'
    );
  }
  output.prepend(header.join('\n') + '\n');
  if (reexports.length) {
    output.append('\nexport { ' + reexports.join(', ') + ' };\n');
  }
  return {
    code: output.toString(),
    map: output.generateMap({ hires: true, source: id, includeContent: true })
  };
}

/**
 * Hands the heap arena's `useHeapMemory` to the runtime, which places the
 * arena in the `heap` module's memory once that module loads.
 *
 * @param  {string} code           The heap arena module's source.
 * @param  {string} useMemoryName  The name of the function that places the arena in a memory.
 * @param  {string} id             The module's path, for the source map.
 * @return {object}                The transformed code and its source map.
 */
function transformHeapModule (code, useMemoryName, id) {
  const output = new MagicString(code);
  output.prepend('import { registerWasmHeap as __registerWasmHeap } from \'' + VIRTUAL_MODULE_ID + '\';\n');
  output.append('\n__registerWasmHeap(' + useMemoryName + ');\n');
  return {
    code: output.toString(),
    map: output.generateMap({ hires: true, source: id, includeContent: true })
  };
}

/**
 * Creates the plugin.
 *
 * @param  {object}        options          The plugin options.
 * @param  {Array<object>} options.modules  Each module's `description` from `kernels.js`, and its `compiled` output.
 * @param  {string}        options.root     The folder the kernel module ids are relative to.
 * @return {object}                         The Vite plugin.
 */
function csslopWasmPlugin ({ modules, root }) {
  const kernelsByPath = new Map();
  const heapPaths = new Map();
  for (const { description, compiled } of modules) {
    for (const kernel of compiled.kernels) {
      const path = resolve(root, kernel.module);
      kernelsByPath.set(path, [...(kernelsByPath.get(path) || []), kernel]);
    }
    if (description.heap) {
      heapPaths.set(resolve(root, description.heap.module), description.heap.useMemory);
    }
  }
  return {
    name: 'csslop-wasm',
    resolveId: function (id) {
      return id === VIRTUAL_MODULE_ID ? RESOLVED_VIRTUAL_MODULE_ID : null;
    },
    load: function (id) {
      return id === RESOLVED_VIRTUAL_MODULE_ID ? writeVirtualModule(modules) : null;
    },
    transform: function (code, id) {
      const path = resolve(id.split('?')[0]);
      const kernels = kernelsByPath.get(path);
      if (kernels) {
        return transformKernelModule(code, kernels, id);
      }
      return heapPaths.has(path) ? transformHeapModule(code, heapPaths.get(path), id) : null;
    }
  };
}

export {
  csslopWasmPlugin,
  writeWrapperFactory,
  writeVirtualModule
};
