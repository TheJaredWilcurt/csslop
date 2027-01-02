/**
 * @file Loads the WebAssembly kernels compiled from `/src` and swaps them in
 *       for their JavaScript versions. This file ships in the built library,
 *       so it only uses what every JavaScript environment has: it never
 *       fetches or reads a file, and it falls back to the JavaScript version
 *       of every kernel wherever WebAssembly is missing or refused.
 */

const PAGE_SIZE = 65536;

/**
 * Decodes the base64 the WebAssembly module is embedded as.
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
 * Creates the runtime that owns the WebAssembly instance, copies strings into
 * its memory, and decides which version of each kernel is in use.
 *
 * Strings are copied in with `TextEncoder.encodeInto`, which runs at native
 * speed, and only when every character is ASCII, so that each byte in memory
 * is exactly one UTF-16 code unit of the string. Any other string is handed
 * to the JavaScript version of the kernel. The last string copied in is
 * remembered, so scanning the same text again and again copies it only once.
 *
 * @param  {string}  base64            The WebAssembly module, base64 encoded.
 * @param  {object}  wrappers          For each kernel id, a function that builds the wrapper which stages its arguments and calls the kernel.
 * @param  {boolean} enabledByDefault  Whether the WebAssembly kernels are used until `setEnabled` says otherwise.
 * @return {object}                    The runtime.
 */
function createWasmRuntime (base64, wrappers, enabledByDefault) {
  const kernels = new Map();
  let enabled = enabledByDefault;
  let enabledIds = null;
  let instanceExports = null;
  let memoryBytes = null;
  let stringBase = 0;
  let stagedText = null;
  let stagedLength = 0;
  let nonAsciiText = null;
  let unavailableReason = null;
  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;

  function ensureCapacity (end) {
    if (end > memoryBytes.length) {
      instanceExports.memory.grow(Math.ceil((end - memoryBytes.length) / PAGE_SIZE));
      memoryBytes = new Uint8Array(instanceExports.memory.buffer);
    }
  }

  /**
   * Copies a string into memory at an offset past the string base.
   *
   * @param  {string} text    The string.
   * @param  {number} offset  Where to copy it, past the string base.
   * @return {number}         The string's length, or -1 when it cannot be copied.
   */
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

  /**
   * Copies a kernel's first string argument in, unless it is already there.
   *
   * @param  {string} text  The string.
   * @return {number}       The string's length, or -1 when it cannot be copied.
   */
  function stageText (text) {
    if (text === stagedText) {
      return stagedLength;
    }
    const length = copyIn(text, 0);
    if (length >= 0) {
      stagedText = text;
      stagedLength = length;
    }
    return length;
  }

  /**
   * Copies any further string argument in, just past the first one.
   *
   * @param  {string} text    The string.
   * @param  {number} offset  Where to copy it, past the string base.
   * @return {number}         The string's length, or -1 when it cannot be copied.
   */
  function stageExtraText (text, offset) {
    return copyIn(text, offset);
  }

  function applyKernel (id, kernel) {
    if (enabled && instanceExports && (!enabledIds || enabledIds.has(id))) {
      kernel.wasm = kernel.wasm || wrappers[id](stageText, stageExtraText, stringBase, kernel.js, instanceExports[id]);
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

  function activate (module) {
    const instance = new WebAssembly.Instance(module, {});
    instanceExports = instance.exports;
    stringBase = instanceExports.stringBase.value;
    memoryBytes = new Uint8Array(instanceExports.memory.buffer);
    applyAllKernels();
    return true;
  }

  function markUnavailable (error) {
    unavailableReason = String(error?.message || error);
    return false;
  }

  let ready;
  if (typeof WebAssembly !== 'object' || !encoder) {
    ready = Promise.resolve(markUnavailable('WebAssembly or TextEncoder is not available'));
  } else {
    const bytes = decodeBase64(base64);
    try {
      // Compiling synchronously lets the very first minification use the
      // kernels. Where that is refused, such as for large modules on a
      // browser's main thread, the kernels switch over once it compiles.
      ready = Promise.resolve(activate(new WebAssembly.Module(bytes)));
    } catch {
      ready = WebAssembly.compile(bytes).then(activate, markUnavailable);
    }
  }

  return {
    /**
     * Resolves once the WebAssembly kernels are in use, to whether they are.
     *
     * @type {Promise<boolean>}
     */
    ready,

    /**
     * Registers a kernel, so the runtime can switch it between versions.
     *
     * @param {string}                                               id   The kernel's id, the module and function it was compiled from.
     * @param {function(string, number): (number|boolean)}           js   The JavaScript version.
     * @param {function(function(string, number): (number|boolean))} set  Puts a version in use.
     */
    register: function (id, js, set) {
      const kernel = { js, set, wasm: null };
      kernels.set(id, kernel);
      applyKernel(id, kernel);
    },

    /**
     * Switches the kernels to their WebAssembly or their JavaScript versions.
     *
     * @param {boolean|Array<string>} useWasm  Whether to use the WebAssembly versions, where they are available, or the ids of the only kernels to use them for.
     */
    setEnabled: function (useWasm) {
      enabled = Boolean(useWasm);
      enabledIds = Array.isArray(useWasm) ? new Set(useWasm) : null;
      applyAllKernels();
    },

    /**
     * Forgets the string last copied into memory, so it can be garbage
     * collected once a minification pass no longer needs it.
     */
    release: function () {
      stagedText = null;
      nonAsciiText = null;
    },

    /**
     * Reports which version of the kernels is in use, and why.
     *
     * @return {object} Whether WebAssembly is available and enabled, the kernel ids, and why it is unavailable.
     */
    status: function () {
      return {
        available: Boolean(instanceExports),
        enabled,
        active: Boolean(instanceExports) && enabled,
        kernels: [...kernels.keys()].filter((id) => !enabledIds || enabledIds.has(id)),
        reason: unavailableReason
      };
    }
  };
}

export { createWasmRuntime };
