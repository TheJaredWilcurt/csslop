/**
 * @file A growable arena of memory that holds the passes' flat numeric
 *       tables, such as the entries of the override index. Tables are
 *       addressed by offsets into the arena rather than held as objects, so
 *       the same functions can read them as JavaScript, or as WebAssembly
 *       reading the arena directly, where the library's build places the
 *       arena in WebAssembly memory.
 *
 *       The arena is read through two views of the same bytes: `heap.int32`
 *       by 32-bit word, and `heap.float64` by 64-bit double, where the double
 *       at index `i` spans the words at `2 * i` and `2 * i + 1`. Growing the
 *       arena replaces both views, so they are always read from `heap` after
 *       anything is allocated, and never kept across an allocation.
 *
 *       Everything allocated lasts until the arena is reset, which the
 *       minifier does around each stylesheet.
 */

const PAGE_SIZE = 65536;
const INITIAL_PAGES = 16;

/**
 * The arena's current views, and how many 32-bit words of it are in use.
 *
 * @type {{int32: Int32Array, float64: Float64Array, used: number}}
 */
const heap = {
  int32: null,
  float64: null,
  used: 0
};

/**
 * Grows the arena's memory to hold at least a number of bytes, returning the
 * buffer that holds it. Replaced when the arena is placed in WebAssembly
 * memory.
 *
 * @type {function(number): ArrayBuffer}
 */
let growMemory = function (byteLength) {
  const grown = new ArrayBuffer(byteLength);
  if (heap.int32) {
    new Int32Array(grown).set(heap.int32);
  }
  return grown;
};

/**
 * Points the views at a buffer.
 *
 * @param {ArrayBuffer} buffer  The arena's memory.
 */
function setBuffer (buffer) {
  heap.int32 = new Int32Array(buffer);
  heap.float64 = new Float64Array(buffer);
}

/**
 * Allocates room in the arena, aligned to a double so it can hold either
 * view's values.
 *
 * @param  {number} wordCount  How many 32-bit words to allocate.
 * @return {number}            The index of the first allocated word, which is even.
 */
function allocateWords (wordCount) {
  const offset = heap.used + (heap.used & 1);
  const end = offset + wordCount;
  if (end > heap.int32.length) {
    const neededBytes = end * 4;
    const doubledBytes = heap.int32.length * 8;
    const byteLength = Math.ceil(Math.max(neededBytes, doubledBytes) / PAGE_SIZE) * PAGE_SIZE;
    setBuffer(growMemory(byteLength));
  }
  heap.used = end;
  return offset;
}

/**
 * Frees everything allocated, so the next stylesheet starts from an empty
 * arena. The memory is kept for it to reuse.
 */
function resetHeap () {
  heap.used = 0;
}

/**
 * Places the arena in a `WebAssembly.Memory`, so WebAssembly functions read
 * the same tables the JavaScript writes. Anything already in the arena is
 * discarded, so this is only done between stylesheets.
 *
 * @param {WebAssembly.Memory} memory  The memory to use.
 */
function useHeapMemory (memory) {
  growMemory = function (byteLength) {
    const missingBytes = byteLength - memory.buffer.byteLength;
    if (missingBytes > 0) {
      memory.grow(Math.ceil(missingBytes / PAGE_SIZE));
    }
    return memory.buffer;
  };
  setBuffer(growMemory(INITIAL_PAGES * PAGE_SIZE));
  resetHeap();
}

setBuffer(growMemory(INITIAL_PAGES * PAGE_SIZE));

// The library's build places the arena in WebAssembly memory through `useHeapMemory`
export {
  allocateWords,
  heap,
  resetHeap,
  useHeapMemory // eslint-disable-line import-x/no-unused-modules
};
