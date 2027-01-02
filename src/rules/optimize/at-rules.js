/**
 * @file Consolidates grouping at-rules by merging matching `@media` and `@layer` blocks, and drops the `@keyframes` that a later definition replaces.
 */

import { splitTopLevelCommaList } from '../../parser/source-search.js';
import { minifyValue } from '../../value/minify.js';
import {
  containsIEHack,
  normalizeLayerNames,
  normalizeMedia
} from '../normalize.js';

import {
  ALL_LEAF_ID,
  createLeafAccumulator,
  expandToOverridableProperties,
  getEntryWrittenLeafProperties,
  isPropertyDeclaration,
  leafSetHasAll,
  propertySetsOverlap
} from './declaration-writes.js';
import { findFirstPositionAtLeast } from './sorted-indexes.js';
import {
  addSpecificity,
  compareSpecificity,
  maximumRuleSpecificity,
  minimumRuleSpecificity,
  ZERO_SPECIFICITY
} from './specificity.js';

/**
 * Removes `@media` rules that contain IE10/IE11 exclusive hacks (the `\0` character).
 *
 * @param  {Array} rules  The AST rule nodes to process.
 * @return {Array}        A new array of rules with IE-exclusive media queries removed.
 */
function removeIEMediaRules (rules) {
  // The common pass removes nothing, which is found out without building an
  // array, so later passes keep sharing the rule list they were handed
  const holdsIEHack = rules.some((rule) => {
    return rule.type === 'media' && containsIEHack(rule.media);
  });
  if (!holdsIEHack) {
    return rules;
  }
  return rules.filter((rule) => {
    if (rule.type === 'media' && containsIEHack(rule.media)) {
      return false;
    }
    return true;
  });
}

/**
 * Matches the media type keyword that opens a normalized `@media` query, such as `screen` in `screen and (width>=768px)`.
 *
 * @type {RegExp}
 */
const LEADING_MEDIA_TYPE_PATTERN = /^[a-z-]+(?=\s|$)/i;

/**
 * Matches one parenthesized media condition, allowing one level of nested parentheses such as `(not (color))`.
 *
 * @type {RegExp}
 */
const PARENTHESIZED_CONDITION_PATTERN = /\((?:[^()]|\([^()]*\))*\)/g;

/**
 * Splits a `@media` query into the media type it names and the conditions it adds, so that two queries can be joined with `and`. Queries that use a list, `not`, or `only` cannot be joined this way.
 *
 * @param  {string}      media  The raw `@media` query string.
 * @return {object|null}        The `type` (null when none applies) and `conditions` text, or null when the query cannot be joined.
 */
function parseJoinableMediaQuery (media) {
  const normalized = normalizeMedia(media);
  const typeText = normalized.match(LEADING_MEDIA_TYPE_PATTERN)?.[0] ?? '';
  const typeName = typeText.toLowerCase();
  if (normalized.includes(',') || typeName === 'not' || typeName === 'only') {
    return null;
  }
  // Drop the `and` that separates the media type from the conditions
  const conditions = normalized.slice(typeText.length).replace(/^\s*and\s*/i, '');
  // Anything left once the parenthesized conditions and `and` joiners are removed is an unsupported operator
  const unparsedText = conditions.replace(PARENTHESIZED_CONDITION_PATTERN, '').replace(/\band\b/gi, '').trim();
  if (unparsedText) {
    return null;
  }
  return {
    // `all` matches every document, so it adds no restriction of its own
    type: typeName && typeName !== 'all' ? typeName : null,
    conditions
  };
}

/**
 * Reports whether two queries name different media types. A document has only one media type, so a block requiring both can never match.
 *
 * @param  {object|null} outer  The parsed enclosing query, from `parseJoinableMediaQuery`.
 * @param  {object|null} inner  The parsed nested query, from `parseJoinableMediaQuery`.
 * @return {boolean}            True when the two queries name different media types.
 */
function areExclusiveMediaTypes (outer, inner) {
  return Boolean(outer?.type && inner?.type && outer.type !== inner.type);
}

/**
 * Joins a `@media` block nested directly inside another into the single query that matches the same documents, such as `screen and (width>=768px)`. A media type both queries share is written once.
 *
 * @param  {string}      outerMedia  The raw query of the enclosing `@media` block.
 * @param  {string}      innerMedia  The raw query of the nested `@media` block.
 * @return {string|null}             The joined query, or null when the pair must stay nested.
 */
function joinNestedMediaQueries (outerMedia, innerMedia) {
  const outer = parseJoinableMediaQuery(outerMedia);
  const inner = parseJoinableMediaQuery(innerMedia);
  if (!outer || !inner || areExclusiveMediaTypes(outer, inner)) {
    return null;
  }
  const parts = [outer.type || inner.type, outer.conditions, inner.conditions].filter(Boolean);
  return parts.join(' and ') || 'all';
}

/**
 * Simplifies one `@media` block. A block whose only content is a single nested `@media` block is joined into one query, and the simplification repeats on the result. Nested `@media` blocks whose media type the block already excludes are removed.
 *
 * @param  {object} rule  The `@media` rule node to simplify.
 * @return {object}       A new `@media` rule node.
 */
function simplifyMediaBlock (rule) {
  const children = rule.rules || [];
  if (children.length === 1 && children[0].type === 'media') {
    const joinedMedia = joinNestedMediaQueries(rule.media, children[0].media);
    if (joinedMedia !== null) {
      return simplifyMediaBlock({ ...children[0], media: joinedMedia });
    }
  }
  const outerQuery = parseJoinableMediaQuery(rule.media);
  const keptChildren = children.filter((child) => {
    return !(child.type === 'media' && areExclusiveMediaTypes(outerQuery, parseJoinableMediaQuery(child.media)));
  });
  // The common block keeps every child, in which case there is nothing to copy
  if (keptChildren.length === children.length) {
    return rule;
  }
  return {
    ...rule,
    rules: keptChildren
  };
}

/**
 * Simplifies the `@media` blocks in a rule list, dropping any block whose content was removed entirely as dead.
 *
 * @param  {Array} rules  The AST rule nodes to process.
 * @return {Array}        A new array of rules with nested `@media` blocks simplified.
 */
function simplifyNestedMediaRules (rules) {
  let simplifiedAny = false;
  const simplifiedRules = [];
  for (const rule of rules) {
    if (rule.type !== 'media') {
      simplifiedRules.push(rule);
      continue;
    }
    const simplified = simplifyMediaBlock(rule);
    if (simplified === rule) {
      simplifiedRules.push(rule);
      continue;
    }
    simplifiedAny = true;
    const hadContent = Boolean(rule.rules?.length);
    const isEmptiedByDeadContent = hadContent && !simplified.rules.length;
    if (!isEmptiedByDeadContent) {
      simplifiedRules.push(simplified);
    }
  }
  // The common pass simplifies nothing, which leaves the list as it was
  return simplifiedAny ? simplifiedRules : rules;
}

/**
 * The grouping at-rules that can be written nested inside a style rule, where
 * they apply their body to the elements the style rule selects, such as the
 * `@media` of `a { @media print { color: red } }` or the `@starting-style` of
 * `a { @starting-style { opacity: 0 } }`.
 *
 * @type {Set<string>}
 */
const FOLDABLE_GROUPING_BLOCK_TYPES = new Set([
  'media',
  'starting-style'
]);

/**
 * Reports whether a `@media` or `@starting-style` block holds only declaration-only rules that repeat the selector of the single-selector rule directly before it, so the block can be folded into that rule. Rules with nested rules are excluded, since a nested rule cannot be written inside a nested block in the same way.
 *
 * @param  {object}  rule           The rule that would receive the block.
 * @param  {object}  groupingBlock  The `@media` or `@starting-style` rule node that would be folded.
 * @return {boolean}                True when every entry of the block is a rule with the same selector as `rule` and no nested rules.
 */
function canFoldGroupingBlockIntoRule (rule, groupingBlock) {
  if (!FOLDABLE_GROUPING_BLOCK_TYPES.has(groupingBlock?.type) || rule.type !== 'rule' || rule.selectors?.length !== 1) {
    return false;
  }
  const content = groupingBlock.rules || [];
  return content.length > 0 && content.every((child) => {
    const repeatsSelector = child.type === 'rule' && child.selectors?.length === 1 && child.selectors[0] === rule.selectors[0];
    return repeatsSelector && !(child.declarations || []).some((entry) => {
      return entry.type === 'rule';
    });
  });
}

/**
 * Reports whether a declaration already holds the value it would give an
 * element when the rule before it is applied. Only the last earlier declaration
 * that writes any of the same leaf properties counts, since a later overlapping
 * write would take precedence over an identical one.
 *
 * @param  {Array}   precedingEntries  The declarations of the rule, in source order.
 * @param  {object}  declaration       The declaration that would be written again.
 * @return {boolean}                   True when the declaration writes nothing new.
 */
function isAlreadyInEffect (precedingEntries, declaration) {
  if (!isPropertyDeclaration(declaration)) {
    return false;
  }
  const declaredLeaves = getEntryWrittenLeafProperties(declaration);
  const lastOverlapping = precedingEntries.findLast((entry) => {
    return propertySetsOverlap(getEntryWrittenLeafProperties(entry), declaredLeaves);
  });
  return Boolean(lastOverlapping) &&
    isPropertyDeclaration(lastOverlapping) &&
    lastOverlapping.property === declaration.property &&
    minifyValue(lastOverlapping) === minifyValue(declaration);
}

/**
 * Folds a `@media` or `@starting-style` block into the rule it repeats, writing the block nested after that rule's existing declarations. The block's content keeps its order, and it stays after the rule, so the cascade is unchanged. Declarations the rule already holds in effect are left out, and when none remain the block is dropped entirely.
 *
 * @param  {object} rule           The rule that receives the nested block.
 * @param  {object} groupingBlock  The `@media` or `@starting-style` rule node whose rules all repeat `rule`'s selector.
 * @return {object}                The rule with the nested block added to its declarations, or the rule unchanged when the block adds nothing.
 */
function foldGroupingBlockIntoRule (rule, groupingBlock) {
  const ruleDeclarations = rule.declarations || [];
  const nestedDeclarations = groupingBlock.rules.flatMap((child) => {
    return child.declarations || [];
  }).filter((declaration) => {
    return !isAlreadyInEffect(ruleDeclarations, declaration);
  });
  if (!nestedDeclarations.length) {
    return rule;
  }
  const nestedBlock = { ...groupingBlock, rules: nestedDeclarations };
  return {
    ...rule,
    declarations: [...ruleDeclarations, nestedBlock]
  };
}

/**
 * Folds each `@media` or `@starting-style` block that repeats the single-selector rule before it into that rule as a nested block. Blocks that do not repeat the rule are left as they are.
 *
 * @param  {Array} rules  The AST rule nodes to process.
 * @return {Array}        A new array of rules with repeated blocks folded into their preceding rules.
 */
function foldRepeatedGroupingBlocks (rules) {
  const result = [];
  for (const entry of rules) {
    const previousIndex = result.length - 1;
    if (previousIndex !== -1 && canFoldGroupingBlockIntoRule(result[previousIndex], entry)) {
      result[previousIndex] = foldGroupingBlockIntoRule(result[previousIndex], entry);
    } else {
      result.push(entry);
    }
  }
  return result;
}

/**
 * Reports whether a grouping block in a style rule's body repeats the selectors of the nested rule right before it, so the block can be folded into that rule. Every entry of the block has to be a rule with those same selectors, and the entries may hold nested rules, since the rule they fold into is nested in turn.
 *
 * @param  {object}  rule           The nested style rule that would receive the block.
 * @param  {object}  groupingBlock  The entry following the rule in the same body.
 * @return {boolean}                True when every entry of the block is a rule with the same selectors as `rule`.
 */
function canFoldNestedGroupingBlockIntoRule (rule, groupingBlock) {
  if (!FOLDABLE_GROUPING_BLOCK_TYPES.has(groupingBlock.type) || rule.type !== 'rule' || !rule.selectors?.length) {
    return false;
  }
  const selectorList = rule.selectors.join(',');
  const content = groupingBlock.rules || [];
  return content.length > 0 && content.every((child) => {
    return child.type === 'rule' && child.selectors?.join(',') === selectorList;
  });
}

/**
 * Folds every grouping block in a style rule's body that repeats the nested rule before it into that rule, at every depth of nesting. A rule that receives a block is folded again, since the block's content may repeat a rule nested inside it.
 *
 * @param  {object} rule  The AST entry, whose body may hold repeated blocks.
 * @return {object}       The entry with its repeated blocks folded into the rules before them.
 */
function foldRepeatedGroupingBlocksInRuleBody (rule) {
  if (rule.type !== 'rule' || !rule.declarations) {
    return rule;
  }
  const declarations = [];
  for (const entry of rule.declarations) {
    const previous = declarations.at(-1);
    if (previous && canFoldNestedGroupingBlockIntoRule(previous, entry)) {
      declarations[declarations.length - 1] = foldRepeatedGroupingBlocksInRuleBody(foldGroupingBlockIntoRule(previous, entry));
    } else {
      declarations.push(foldRepeatedGroupingBlocksInRuleBody(entry));
    }
  }
  return { ...rule, declarations };
}

/**
 * Describes a declaration by the property it names and the value it holds once
 * minified. Two declarations with the same description write the same value to
 * the same property, so the order they are applied in never changes the cascade.
 *
 * @param  {object} declaration  The property declaration.
 * @return {string}              The property name and minified value.
 */
function describeDeclarationWrite (declaration) {
  return declaration.property + ':' + minifyValue(declaration);
}

/**
 * Lists every write a list of AST entries makes to a leaf property, with the
 * specificity the write is applied with and the description of the declaration
 * making it. Nested rules add their selectors' specificity to the rule they are
 * nested in, as they only match through it.
 *
 * @param  {Array}  entries            The AST entries to search.
 * @param  {number} [baseSpecificity]  The specificity the entries are nested under.
 * @param  {Array}  [writes]           The list the writes are added to.
 * @return {Array}                     The writes, each as `{ leafProperty, specificity, description }`.
 */
function collectLeafWrites (entries, baseSpecificity = ZERO_SPECIFICITY, writes = []) {
  for (const entry of entries) {
    if (isPropertyDeclaration(entry)) {
      const description = describeDeclarationWrite(entry);
      for (const leafProperty of expandToOverridableProperties(entry.property)) {
        writes.push({ description, leafProperty, specificity: baseSpecificity });
      }
      continue;
    }
    const entrySpecificity = entry.selectors?.length ?
      addSpecificity(baseSpecificity, maximumRuleSpecificity(entry.selectors)) :
      baseSpecificity;
    collectLeafWrites(entry.declarations || [], entrySpecificity, writes);
    collectLeafWrites(entry.rules || [], entrySpecificity, writes);
  }
  return writes;
}

/**
 * Memoizes the leaf properties and the leaf writes of each entry that a single
 * hoisting pass looks at. The pass only reorders entries and never rewrites
 * them, so an entry compared against many others only has to be expanded once.
 *
 * @return {object} The `writtenProperties` and `leafWrites` lookups, each taking an entry.
 */
function createEntryWriteLookup () {
  const writtenPropertiesByEntry = new Map();
  const leafWritesByEntry = new Map();
  return {
    writtenProperties: function (entry) {
      let writtenProperties = writtenPropertiesByEntry.get(entry);
      if (!writtenProperties) {
        writtenProperties = getEntryWrittenLeafProperties(entry);
        writtenPropertiesByEntry.set(entry, writtenProperties);
      }
      return writtenProperties;
    },
    leafWrites: function (entry) {
      let leafWrites = leafWritesByEntry.get(entry);
      if (!leafWrites) {
        leafWrites = collectLeafWrites([entry]);
        leafWritesByEntry.set(entry, leafWrites);
      }
      return leafWrites;
    }
  };
}

/**
 * Reports whether an entry would change the cascade if its order against a
 * group of other rules were swapped, such as when it moves above earlier
 * rules, or when later rules move above it. Only a rule of strictly lower
 * specificity than the entry is guaranteed to lose to it either way, so a
 * write of the same property with at least the entry's weakest specificity
 * contests the swap, unless it writes the same value the entry writes, which
 * the order cannot change. `all` writes every property, so when either side
 * writes it, any write at all on both sides contests the swap.
 *
 * The other rules are the `@media` blocks of a write index whose position
 * falls within a range, such as the blocks before the entry, or the blocks
 * after it.
 *
 * @param  {object}  entry        The entry whose order would be swapped.
 * @param  {object}  writeIndex   The writes of the `@media` blocks, from `createMediaWriteIndex`.
 * @param  {object}  range        The exclusive `after` and `before` positions of the blocks the entry is swapped with.
 * @param  {object}  writeLookup  The memoized entry writes, from `createEntryWriteLookup`.
 * @return {boolean}              True when the order of the entry and the other rules cannot be swapped.
 */
function isContestedByMediaWrites (entry, writeIndex, range, writeLookup) {
  const entryProperties = writeLookup.writtenProperties(entry);
  const resetAllWrites = writeIndex.writesByLeaf.get(ALL_LEAF_ID);
  if (leafSetHasAll(entryProperties) || (resetAllWrites && hasPositionInRange(resetAllWrites.positions, range))) {
    return entryProperties.length > 0 && hasPositionInRange(writeIndex.writingPositions, range);
  }
  const weakestEntrySpecificity = minimumRuleSpecificity(entry.selectors || []);
  return writeLookup.leafWrites(entry).some((entryWrite) => {
    const leafWrites = writeIndex.writesByLeaf.get(entryWrite.leafProperty);
    if (!leafWrites) {
      return false;
    }
    const { positions, writes } = leafWrites;
    for (let i = findFirstPositionAtLeast(positions, range.after + 1); i < positions.length && positions[i] < range.before; i++) {
      const otherWrite = writes[i];
      if (
        otherWrite.description !== entryWrite.description &&
        compareSpecificity(otherWrite.specificity, weakestEntrySpecificity) >= 0
      ) {
        return true;
      }
    }
    return false;
  });
}

/**
 * Entry types that may be reordered past a `@media` block. Style rules and
 * other `@media` blocks are reordered only when they write nothing the block
 * writes, while comments never affect the cascade.
 *
 * @type {Set<string>}
 */
const REORDERABLE_ENTRY_TYPES = new Set(['rule', 'comment', 'media']);

/**
 * Finds the `@media` block that a block at `mediaIndex` repeats, if only
 * reorderable entries sit between the two. The nearest such block is returned.
 *
 * @param  {Array}  rules       The AST rule nodes to search.
 * @param  {number} mediaIndex  The index of the `@media` block being matched.
 * @return {number}             The index of the repeated block, or -1 when there is none.
 */
function findRepeatedMediaIndex (rules, mediaIndex) {
  if (rules[mediaIndex].type !== 'media') {
    return -1;
  }
  const query = normalizeMedia(rules[mediaIndex].media);
  for (let scanIndex = mediaIndex - 1; scanIndex >= 0; scanIndex--) {
    const candidate = rules[scanIndex];
    if (candidate.type === 'media' && normalizeMedia(candidate.media) === query) {
      return scanIndex;
    }
    if (!REORDERABLE_ENTRY_TYPES.has(candidate.type)) {
      break;
    }
  }
  return -1;
}

/**
 * Reports whether an entry is a `@media` block with the given query.
 *
 * @param  {object}  entry  The AST entry to check.
 * @param  {string}  query  The normalized media query to match.
 * @return {boolean}        True when the entry is a `@media` block with the query.
 */
function isMediaWithQuery (entry, query) {
  return entry.type === 'media' && normalizeMedia(entry.media) === query;
}

/**
 * Reports whether an ascending list of positions holds one that falls strictly
 * between two bounds.
 *
 * @param  {Array<number>} positions  The ascending whole-number positions to search.
 * @param  {object}        range      The exclusive `after` and `before` bounds.
 * @return {boolean}                  True when a position lies within the range.
 */
function hasPositionInRange (positions, range) {
  const firstPosition = findFirstPositionAtLeast(positions, range.after + 1);
  return firstPosition < positions.length && positions[firstPosition] < range.before;
}

/**
 * Indexes the writes of every `@media` block that is about to be brought
 * together by its position, so the writes of the blocks before any entry, or
 * after it, can be read off with a binary search instead of being regrouped
 * for every entry. Positions are listed in ascending order.
 *
 * @param  {Array<object>} mediaBlocks  Each block's `position` and `rule`, in ascending position order.
 * @param  {object}        writeLookup  The memoized entry writes, from `createEntryWriteLookup`.
 * @return {object}                     The `writesByLeaf` map of leaf property name to the `positions` and `writes` made to it, and the `writingPositions` of the blocks that write anything.
 */
function createMediaWriteIndex (mediaBlocks, writeLookup) {
  const writesByLeaf = new Map();
  const writingPositions = [];
  for (const { position, rule } of mediaBlocks) {
    const writes = writeLookup.leafWrites(rule);
    if (writes.length) {
      writingPositions.push(position);
    }
    for (const write of writes) {
      let leafWrites = writesByLeaf.get(write.leafProperty);
      if (!leafWrites) {
        leafWrites = {
          positions: [],
          writes: []
        };
        writesByLeaf.set(write.leafProperty, leafWrites);
      }
      leafWrites.positions.push(position);
      leafWrites.writes.push(write);
    }
  }
  return {
    writesByLeaf,
    writingPositions
  };
}

/**
 * Lists the `@media` blocks with a query from an earlier block to a later one,
 * each with its position relative to the entries between them. The earlier
 * block comes before every entry, and the later block after every entry.
 *
 * @param  {Array}         rules         The AST rule nodes being processed.
 * @param  {number}        earlierIndex  The index of the earlier `@media` block.
 * @param  {number}        mediaIndex    The index of the later `@media` block.
 * @param  {string}        query         The normalized media query of the blocks.
 * @return {Array<object>}               Each block's `position` among the entries between, and its `rule`.
 */
function listRepeatedMediaBlocks (rules, earlierIndex, mediaIndex, query) {
  const mediaBlocks = [{ position: -1, rule: rules[earlierIndex] }];
  for (let index = earlierIndex + 1; index < mediaIndex; index++) {
    if (isMediaWithQuery(rules[index], query)) {
      mediaBlocks.push({ position: index - earlierIndex - 1, rule: rules[index] });
    }
  }
  mediaBlocks.push({ position: mediaIndex - earlierIndex - 1, rule: rules[mediaIndex] });
  return mediaBlocks;
}

/**
 * Works out how the entries from an earlier `@media` block to a later block
 * with the same query can be reordered so every block with that query sits
 * together. Each entry between them either moves above the blocks or below
 * them, and when one can do neither, the blocks are left apart.
 *
 * An entry moved above the blocks passes the blocks before it, while one moved
 * below them is passed by the blocks after it, so the writes of every block
 * are indexed once by position, and each entry only reads the range it needs.
 * The entries kept below the blocks are tracked as the union of the leaf
 * properties they write, grown as the entries are visited.
 *
 * @param  {Array}      rules         The AST rule nodes being processed.
 * @param  {number}     earlierIndex  The index of the earlier `@media` block.
 * @param  {number}     mediaIndex    The index of the later `@media` block.
 * @param  {object}     writeLookup   The memoized entry writes, from `createEntryWriteLookup`.
 * @return {Array|null}               The entries in their new order, or null when the blocks cannot be brought together.
 */
function reorderEntriesAroundRepeatedMedia (rules, earlierIndex, mediaIndex, writeLookup) {
  const query = normalizeMedia(rules[mediaIndex].media);
  const entriesBetween = rules.slice(earlierIndex + 1, mediaIndex);
  const mediaBlocks = listRepeatedMediaBlocks(rules, earlierIndex, mediaIndex, query);
  const mediaWriteIndex = createMediaWriteIndex(mediaBlocks, writeLookup);
  const mediaRules = mediaBlocks.map((mediaBlock) => {
    return mediaBlock.rule;
  });
  const entriesBeforeMedia = [];
  const entriesAfterMedia = [];
  const propertiesAfterMedia = createLeafAccumulator();

  for (let entryIndex = 0; entryIndex < entriesBetween.length; entryIndex++) {
    const entry = entriesBetween[entryIndex];
    if (isMediaWithQuery(entry, query)) {
      continue;
    }
    if (entry.type === 'comment') {
      entriesAfterMedia.push(entry);
      continue;
    }

    // An entry moves above the block when the rules it would pass cannot
    // change its cascade, and it does not pass an entry that stays behind.
    // Failing that, it moves below the block when the blocks that follow it,
    // which are the only blocks that pass it, cannot change its cascade.
    const entryWrites = writeLookup.writtenProperties(entry);
    const crossesEntriesAfter = propertiesAfterMedia.overlaps(entryWrites);
    const blocksBefore = { after: -2, before: entryIndex };
    const blocksAfter = { after: entryIndex, before: Infinity };
    if (!crossesEntriesAfter && !isContestedByMediaWrites(entry, mediaWriteIndex, blocksBefore, writeLookup)) {
      entriesBeforeMedia.push(entry);
    } else if (!isContestedByMediaWrites(entry, mediaWriteIndex, blocksAfter, writeLookup)) {
      entriesAfterMedia.push(entry);
      propertiesAfterMedia.add(entryWrites);
    } else {
      return null;
    }
  }
  return [...entriesBeforeMedia, ...mediaRules, ...entriesAfterMedia];
}

/**
 * Moves the reorderable entries that sit between a `@media` block and an earlier
 * block with the same query above that earlier block, whenever they write no
 * property the earlier block writes. Without the move, the two blocks are
 * separated and cannot merge.
 *
 * @param  {Array} rules  The AST rule nodes to process.
 * @return {Array}        A new array of rules with repeated `@media` blocks brought together where safe.
 */
function hoistRulesAboveRepeatedMedia (rules) {
  const result = [...rules];
  const writeLookup = createEntryWriteLookup();
  for (let mediaIndex = result.length - 1; mediaIndex >= 0; mediaIndex--) {
    const earlierIndex = findRepeatedMediaIndex(result, mediaIndex);
    if (earlierIndex === -1) {
      continue;
    }
    const reorderedEntries = reorderEntriesAroundRepeatedMedia(result, earlierIndex, mediaIndex, writeLookup);
    if (reorderedEntries) {
      result.splice(earlierIndex, mediaIndex - earlierIndex + 1, ...reorderedEntries);
    }
  }
  return result;
}

/**
 * Normalizes a container condition so equivalent whitespace and casing use
 * the same key when matching container blocks.
 *
 * @param  {string} condition  The raw container condition.
 * @return {string}            The normalized condition.
 */
function normalizeContainerCondition (condition) {
  const text = String(condition ?? '').trim().toLowerCase();
  let normalized = '';
  let index = 0;

  while (index < text.length) {
    const character = text[index];
    if (' \t\n\r\f'.includes(character)) {
      let nextIndex = index + 1;
      while (nextIndex < text.length && ' \t\n\r\f'.includes(text[nextIndex])) {
        nextIndex++;
      }
      const previousCharacter = normalized[normalized.length - 1] || '';
      const nextCharacter = text[nextIndex] || '';
      if (
        previousCharacter &&
        nextCharacter &&
        !'(<>:=,'.includes(previousCharacter) &&
        !')<>:=,'.includes(nextCharacter)
      ) {
        normalized += ' ';
      }
      index = nextIndex;
      continue;
    }
    normalized += character;
    index++;
  }

  return normalized;
}

/**
 * Merges container blocks with matching conditions and combines their child
 * selector rules.
 *
 * @param  {Array}                  rules               The AST rule nodes to process.
 * @param  {function(Array): Array} mergeSelectorRules  The callback that merges child selector rules.
 * @return {Array}                                      The rules with matching containers combined.
 */
function mergeContainerRules (rules, mergeSelectorRules) {
  const containerMap = new Map();
  const result = [];

  for (const rule of rules) {
    if (rule.type === 'container') {
      const condition = normalizeContainerCondition(rule.container);
      if (condition && containerMap.has(condition)) {
        containerMap.get(condition).rules.push(...(rule.rules || []));
      } else {
        if (condition) {
          containerMap.set(condition, rule);
        }
        result.push(rule);
      }
    } else {
      if (containerMap.size) {
        containerMap.clear();
      }
      result.push(rule);
    }
  }

  for (const rule of result) {
    if (rule.type === 'container' && rule.rules?.length) {
      rule.rules = mergeSelectorRules(rule.rules);
    }
  }
  return result;
}

/**
 * Merges each `@media` block into the block right before it when the two
 * share a query. Hoisting brings together every repeated block that can
 * safely merge, so any entry left between two blocks, even another `@media`
 * block, writes a property that would change the cascade were the blocks
 * merged across it.
 *
 * @param  {Array} rules  The AST rule nodes, with repeated blocks already hoisted together.
 * @return {Array}        A new array of rules with adjacent repeated `@media` blocks combined.
 */
function mergeAdjacentRepeatedMedia (rules) {
  const result = [];
  for (const rule of rules) {
    const previousEntry = result.at(-1);
    if (rule.type === 'media' && previousEntry && isMediaWithQuery(previousEntry, normalizeMedia(rule.media))) {
      previousEntry.rules.push(...(rule.rules || []));
    } else {
      result.push(rule);
    }
  }
  return result;
}

/**
 * Merges adjacent `@media` rules that share an identical normalized query string and deduplicates their child selector rules. Reorderable rules that separate a repeated query are first moved above the earlier block, where it is safe to do so.
 *
 * @param  {Array}                  rules               The AST rule nodes to process.
 * @param  {function(Array): Array} mergeSelectorRules  Callback to merge selector rules within each media block.
 * @return {Array}                                      A new array of rules with consecutive identical `@media` blocks combined.
 */
function mergeMediaRules (rules, mergeSelectorRules) {
  let result = rules;
  let previousLength;
  // Bringing one pair of blocks together can move an entry between another
  // pair, and merging a pair can free the entries around it to move, so the
  // blocks are merged until a round merges none. Every round that merges
  // something leaves fewer entries behind, so the rounds always come to an end.
  do {
    previousLength = result.length;
    result = mergeAdjacentRepeatedMedia(hoistRulesAboveRepeatedMedia(result));
  } while (result.length < previousLength);
  for (const rule of result) {
    if (rule.type === 'media' && rule.rules && rule.rules.length) {
      rule.rules = mergeSelectorRules(rule.rules);
    }
  }
  return result;
}

/**
 * Removes duplicate `@keyframes` definitions, keeping only the last occurrence of each named animation.
 *
 * @param  {Array} rules  The AST rule nodes to deduplicate.
 * @return {Array}        A new array of rules with earlier duplicate `@keyframes` removed.
 */
function deduplicateKeyframes (rules) {
  const lastIndexByName = new Map();
  for (let i = 0; i < rules.length; i++) {
    if (rules[i].type === 'keyframes' && rules[i].name) {
      lastIndexByName.set(rules[i].name, i);
    }
  }
  return rules.filter((rule, index) => {
    if (rule.type === 'keyframes' && rule.name) {
      return lastIndexByName.get(rule.name) === index;
    }
    return true;
  });
}

/**
 * Merges `@layer` blocks with the same name by combining their child rules, deduplicates layer statements, and merges selector rules within each block.
 *
 * @param  {Array}                  rules               The AST rule nodes to process.
 * @param  {function(Array): Array} mergeSelectorRules  Callback to merge selector rules within each layer block.
 * @return {Array}                                      A new array of rules with same-name `@layer` blocks combined.
 */
function mergeLayerRules (rules, mergeSelectorRules) {
  const layerBlockMap = new Map();
  const layerStatementSeen = new Set();
  const result = [];
  for (const rule of rules) {
    if (rule.type === 'layer') {
      const layerName = normalizeLayerNames(rule.layer);
      if (rule.rules && rule.rules.length > 0) {
        if (layerName && layerBlockMap.has(layerName)) {
          layerBlockMap.get(layerName).rules.push(...rule.rules);
        } else {
          if (layerName) {
            layerBlockMap.set(layerName, rule);
          }
          result.push(rule);
        }
      } else {
        if (!layerName || !layerStatementSeen.has(layerName)) {
          if (layerName) {
            layerStatementSeen.add(layerName);
          }
          result.push(rule);
        }
      }
    } else {
      result.push(rule);
    }
  }
  for (const rule of result) {
    if (rule.type === 'layer' && rule.rules && rule.rules.length) {
      rule.rules = mergeSelectorRules(rule.rules);
    }
  }
  return result;
}

/**
 * Replaces a leading layer-order statement with its layer blocks in the
 * declared order when every named layer has exactly one top-level block.
 *
 * @param  {Array} rules  The AST rule nodes to reorder.
 * @return {Array}        The reordered rules, or the original list when it cannot be safely rewritten.
 */
function reorderLayerBlocksToMatchStatement (rules) {
  const statementIndex = rules.findIndex((rule) => {
    return rule.type === 'layer' && !Array.isArray(rule.rules);
  });
  if (statementIndex === -1) {
    return rules;
  }
  const statement = rules[statementIndex];
  const layerNames = splitTopLevelCommaList(normalizeLayerNames(statement.layer));
  if (!layerNames.length || layerNames.some((layerName) => {
    return !layerName;
  }) || new Set(layerNames).size !== layerNames.length) {
    return rules;
  }

  const blocksByName = new Map();
  for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex++) {
    const rule = rules[ruleIndex];
    if (rule.type !== 'layer' || rule === statement) {
      continue;
    }
    if (ruleIndex < statementIndex || !Array.isArray(rule.rules)) {
      return rules;
    }
    const layerName = normalizeLayerNames(rule.layer);
    if (!layerName || layerName.includes(',') || !layerNames.includes(layerName) || blocksByName.has(layerName)) {
      return rules;
    }
    blocksByName.set(layerName, rule);
  }
  if (blocksByName.size !== layerNames.length) {
    return rules;
  }

  const reorderedRules = rules.filter((rule) => {
    return rule !== statement;
  });
  let blockIndex = 0;
  for (let ruleIndex = 0; ruleIndex < reorderedRules.length; ruleIndex++) {
    if (reorderedRules[ruleIndex].type !== 'layer') {
      continue;
    }
    reorderedRules[ruleIndex] = blocksByName.get(layerNames[blockIndex]);
    blockIndex++;
  }
  return reorderedRules;
}

export {
  canFoldGroupingBlockIntoRule,
  deduplicateKeyframes,
  FOLDABLE_GROUPING_BLOCK_TYPES,
  foldRepeatedGroupingBlocks,
  foldRepeatedGroupingBlocksInRuleBody,
  mergeContainerRules,
  mergeLayerRules,
  mergeMediaRules,
  removeIEMediaRules,
  reorderLayerBlocksToMatchStatement,
  simplifyNestedMediaRules
};
