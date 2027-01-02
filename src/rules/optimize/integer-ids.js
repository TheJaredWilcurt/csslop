/**
 * @file Gives pairs of strings small integer ids, so a pass can group
 *       declarations by number without first writing each pair out as a
 *       string to use as a key.
 */

/**
 * Creates an interner that gives each distinct pair of strings the next small
 * integer id, always returning the same id for the same pair.
 *
 * @return {function(string, string): number} Returns the id of a pair.
 */
function createPairInterner () {
  const idsByFirst = new Map();
  let pairCount = 0;
  return function internPair (first, second) {
    let idsBySecond = idsByFirst.get(first);
    if (!idsBySecond) {
      idsBySecond = new Map();
      idsByFirst.set(first, idsBySecond);
    }
    let pairId = idsBySecond.get(second);
    if (pairId === undefined) {
      pairId = pairCount++;
      idsBySecond.set(second, pairId);
    }
    return pairId;
  };
}

export { createPairInterner };
