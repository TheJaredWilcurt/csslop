/**
 * @file Loads the WebAssembly modules compiled from `/src` and swaps their
 *       kernels in for the JavaScript versions. This file ships in the built
 *       library, so it only uses what every JavaScript environment has: it
 *       never fetches or reads a file, and it falls back to the JavaScript
 *       version of every kernel wherever WebAssembly is missing or refused.
 *
 *       A `strings` module reads strings, which are copied into its memory
 *       before each call. A `heap` module reads the numeric tables of the heap
 *       arena, which is placed in the module's memory, so JavaScript builds
 *       the tables and WebAssembly reads them without anything being copied.
 */

const PAGE_SIZE = 65536;

/**
 * Decodes the base64 a WebAssembly module is embedded as.
 *
 * @param  {string}     base64  The encoded module.
 * @return {Uint8Array}         The module's bytes.
 */
function decodeBase64 (base64) {
  if (typeof Uint8Array.fromBase64 === 'function') {
    return Uint8Array.fromBase64(base64);
  }
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }
  return new Uint8Array(globalThis.Buffer.from(base64, 'base64'));
}

/**
 * Creates the functions that copy a `strings` module's string arguments into
 * its memory.
 *
 * Strings are copied in with `TextEncoder.encodeInto`, which runs at native
 * speed, and only when every character is ASCII, so that each byte in memory
 * is exactly one UTF-16 code unit of the string. Any other string is handed
 * to the JavaScript version of the kernel. The last string copied in is
 * remembered, so scanning the same text again and again copies it only once.
 *
 * @param  {object} instanceExports  The module instance's exports.
 * @param  {object} encoder          A `TextEncoder`.
 * @return {object}                  The `stageText`, `stageExtraText`, and `release` functions, and the `stringBase`.
 */
function createStringStaging (instanceExports, encoder) {
  const stringBase = instanceExports.stringBase.value;
  let memoryBytes = new Uint8Array(instanceExports.memory.buffer);
  let stagedText = null;
  let stagedLength = 0;
  let nonAsciiText = null;

  function ensureCapacity (end) {
    if (end > memoryBytes.length) {
      instanceExports.memory.grow(Math.ceil((end - memoryBytes.length) / PAGE_SIZE));
      memoryBytes = new Uint8Array(instanceExports.memory.buffer);
    }
  }

  function copyIn (text, offset) {
    if (typeof text !== 'string' || text === nonAsciiText) {
      return -1;
    }
    const { length } = text;
    const start = stringBase + offset;
    ensureCapacity(start + length);
    const { read, written } = encoder.encodeInto(text, memoryBytes.subarray(start, start + length));
    if (read !== length || written !== length) {
      nonAsciiText = text;
      return -1;
    }
    return length;
  }

  return {
    stringBase,
    /**
     * Copies a kernel's first string argument in, unless it is already there.
     *
     * @param  {string} text  The string.
     * @return {number}       The string's length, or -1 when it cannot be copied.
     */
    stageText: function (text) {
      if (text === stagedText) {
        return stagedLength;
      }
      const length = copyIn(text, 0);
      if (length >= 0) {
        stagedText = text;
        stagedLength = length;
      }
      return length;
    },
    /**
     * Copies any further string argument in, just past the first one.
     *
     * @param  {string} text    The string.
     * @param  {number} offset  Where to copy it, past the string base.
     * @return {number}         The string's length, or -1 when it cannot be copied.
     */
    stageExtraText: copyIn,
    /**
     * Forgets the string last copied in, so it can be garbage collected.
     */
    release: function () {
      stagedText = null;
      nonAsciiText = null;
    }
  };
}

/**
 * Creates the runtime that owns the WebAssembly instances and decides which
 * version of each kernel is in use.
 *
 * @param  {Array<object>} descriptions  Each module's `name`, `target`, `base64`, `enabledByDefault`, and `wrappers`, which for each kernel id is a function that builds the wrapper which checks and stages its arguments and calls the kernel.
 * @return {object}                      The runtime.
 */
function createWasmRuntime (descriptions) {
  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  const kernels = new Map();
  const heapMemoryUsers = [];
  const placedHeapMemoryUsers = new Set();
  // Null follows each module's default, true and false switch every kernel,
  // and a set switches on just the kernels it holds
  let selection = null;

  const modules = descriptions.map((description) => {
    return {
      description,
      instanceExports: null,
      staging: null,
      reason: null
    };
  });
  const moduleByKernelId = new Map();
  for (const module of modules) {
    for (const id of Object.keys(module.description.wrappers)) {
      moduleByKernelId.set(id, module);
    }
  }

  function isSelected (id, module) {
    if (selection === null) {
      return module.description.enabledByDefault;
    }
    return typeof selection === 'boolean' ? selection : selection.has(id);
  }

  function applyKernel (id, kernel) {
    const module = moduleByKernelId.get(id);
    if (module?.instanceExports && isSelected(id, module)) {
      const staging = module.staging || {};
      kernel.wasm = kernel.wasm || module.description.wrappers[id](
        staging.stageText,
        staging.stageExtraText,
        staging.stringBase,
        kernel.js,
        module.instanceExports[id]
      );
      kernel.set(kernel.wasm);
    } else {
      kernel.set(kernel.js);
    }
  }

  function applyAllKernels () {
    for (const [id, kernel] of kernels) {
      applyKernel(id, kernel);
    }
  }

  // Placing the arena discards what it holds, so each user is only handed
  // the memory once, which happens before the first minification uses it,
  // or between two minifications when the module compiles asynchronously
  function placeHeaps () {
    const heapModule = modules.find((module) => {
      return module.description.target === 'heap' && module.instanceExports;
    });
    if (!heapModule) {
      return;
    }
    for (const useHeapMemory of heapMemoryUsers) {
      if (!placedHeapMemoryUsers.has(useHeapMemory)) {
        placedHeapMemoryUsers.add(useHeapMemory);
        useHeapMemory(heapModule.instanceExports.memory);
      }
    }
  }

  function activate (module, compiledModule) {
    module.instanceExports = new WebAssembly.Instance(compiledModule, {}).exports;
    if (module.description.target === 'strings') {
      module.staging = createStringStaging(module.instanceExports, encoder);
    }
    placeHeaps();
    applyAllKernels();
    return true;
  }

  function load (module) {
    if (typeof WebAssembly !== 'object' || !encoder) {
      module.reason = 'WebAssembly or TextEncoder is not available';
      return Promise.resolve(false);
    }
    const markUnavailable = function (error) {
      module.reason = String(error?.message || error);
      return false;
    };
    const bytes = decodeBase64(module.description.base64);
    try {
      // Compiling synchronously lets the very first minification use the
      // kernels. Where that is refused, such as for large modules on a
      // browser's main thread, the kernels switch over once it compiles,
      // which only ever happens between two minifications.
      return Promise.resolve(activate(module, new WebAssembly.Module(bytes)));
    } catch {
      return WebAssembly.compile(bytes).then((compiledModule) => {
        return activate(module, compiledModule);
      }).catch(markUnavailable);
    }
  }

  const ready = Promise.all(modules.map(load)).then((loaded) => {
    return loaded.every(Boolean);
  });

  return {
    /**
     * Resolves once every WebAssembly module has loaded, to whether they all did.
     *
     * @type {Promise<boolean>}
     */
    ready,

    /**
     * Registers a kernel, so the runtime can switch it between versions.
     *
     * @param {string}                                                                 id   The kernel's id, the module and function it was compiled from.
     * @param {function(...(number|boolean|string)): (number|boolean)}                 js   The JavaScript version.
     * @param {function(function(...(number|boolean|string)): (number|boolean)): void} set  Puts a version in use.
     */
    register: function (id, js, set) {
      const kernel = { js, set, wasm: null };
      kernels.set(id, kernel);
      applyKernel(id, kernel);
    },

    /**
     * Registers the function that places the heap arena in a memory, which is
     * handed the memory of the `heap` module once it loads.
     *
     * @param {function(WebAssembly.Memory): void} useHeapMemory  Places the arena in a memory.
     */
    registerHeap: function (useHeapMemory) {
      heapMemoryUsers.push(useHeapMemory);
      placeHeaps();
    },

    /**
     * Switches the kernels to their WebAssembly or their JavaScript versions.
     *
     * @param {boolean|Array<string>|null} useWasm  Whether to use the WebAssembly version of every kernel, where available, or the ids of the only kernels to use it for, or null for each module's default.
     */
    setEnabled: function (useWasm) {
      if (useWasm === null || typeof useWasm === 'boolean') {
        selection = useWasm;
      } else {
        selection = new Set(useWasm);
      }
      applyAllKernels();
    },

    /**
     * Forgets the string last copied into memory, so it can be garbage
     * collected once a minification pass no longer needs it.
     */
    release: function () {
      for (const module of modules) {
        module.staging?.release();
      }
    },

    /**
     * Reports which version of the kernels is in use, and why.
     *
     * @return {object} Whether every module loaded, whether any kernel runs as WebAssembly, the ids of those that do, and each module's state.
     */
    status: function () {
      const activeKernels = [...kernels.keys()].filter((id) => {
        const module = moduleByKernelId.get(id);
        return Boolean(module?.instanceExports) && isSelected(id, module);
      });
      return {
        available: modules.every((module) => module.instanceExports),
        active: activeKernels.length > 0,
        kernels: activeKernels,
        modules: modules.map((module) => {
          return {
            name: module.description.name,
            available: Boolean(module.instanceExports),
            reason: module.reason
          };
        })
      };
    }
  };
}

export { createWasmRuntime };
