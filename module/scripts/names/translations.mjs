// @ts-check
/** @typedef {import('../../../types/api-v1.d.ts').CorpusItemRow} CorpusItemRow */
/** @typedef {import('../../../types/api-v1.d.ts').PackIndexLike} PackIndexLike */
/** @typedef {import('../../../types/api-v1.d.ts').PackMapLike} PackMapLike */
/** @typedef {import('../../../types/api-v1.d.ts').TitleIndex} TitleIndex */
/** @typedef {import('../../../types/api-v1.d.ts').NamePair} NamePair */

export const TRANSLATION_MODULE = 'dnd-simplified-chinese-babele-patch';

// Reviewed Item dictionaries, not Actor names, journal titles or nested text.
// Equipment also provides negative evidence when its translation collides with a spell.
export const BASE_ITEM_PACKS = Object.freeze([
  'dnd5e.spells', 'dnd5e.spells24', 'dnd5e.classfeatures', 'dnd5e.classes24',
  'dnd5e.races', 'dnd5e.origins24', 'dnd5e.feats24', 'dnd5e.items', 'dnd5e.equipment24',
  'dnd-players-handbook.spells', 'dnd-players-handbook.classes', 'dnd-players-handbook.feats',
  'dnd-players-handbook.origins', 'dnd-players-handbook.equipment'
]);

const han = /\p{Script=Han}/u;
const asciiLetter = /[A-Za-z]/;
const sixteenId = /^[A-Za-z0-9]{16}$/;
/** @param {unknown} value @returns {value is string} */
const english = value => typeof value === 'string' && asciiLetter.test(value) && !han.test(value);

/**
 * @param {CorpusItemRow} row
 * @returns {string | undefined}
 */
function rowOriginalCandidate(row) {
  const candidate = row.flags?.babele?.originalName ?? row.flags?.neptunium?.englishName ?? row.originalName;
  return english(candidate) ? candidate : row.name;
}

/**
 * @param {string} key
 * @param {CorpusItemRow | null | undefined} row
 * @param {Set<string>} knownNames
 * @returns {string | null}
 */
function originalName(key, row, knownNames) {
  if (row) {
    const original = rowOriginalCandidate(row);
    return english(original) ? original : null;
  }
  // Babele permits IDs as keys. An unresolved ID is not an English name.
  // Actual 16-letter names such as Prestidigitation can be known to the provider.
  if (sixteenId.test(key) && !knownNames.has(key)) return null;
  return english(key) ? key : null;
}

/**
 * @param {NamePair[]} pairs
 * @param {string} packId
 * @param {Record<string, unknown> | undefined} titles
 * @param {PackIndexLike | null | undefined} index
 * @param {Set<string>} knownNames
 */
function appendNamePairs(pairs, packId, titles, index, knownNames) {
  if (!titles || typeof titles !== 'object' || Array.isArray(titles)) {
    throw Object.assign(new TypeError('Expected a Babele titles object'), {source: packId});
  }
  /** @type {Map<string | undefined, CorpusItemRow | CorpusItemRow[]>} */
  const byOriginal = new Map();
  if (index) {
    for (const row of index.values()) {
      const original = rowOriginalCandidate(row);
      const existing = byOriginal.get(original);
      if (existing === undefined) {
        byOriginal.set(original, row);
      } else if (Array.isArray(existing)) {
        existing.push(row);
      } else {
        byOriginal.set(original, [existing, row]);
      }
    }
  }
  /**
   * @param {string} source
   * @param {string} translatedName
   * @param {string | null} englishName
   * @param {CorpusItemRow | null} row
   */
  const pushRow = (source, translatedName, englishName, row) => {
    const category = row?.type === 'feat' && typeof row.system?.type?.value === 'string' && row.system.type.value.trim()
      ? row.system.type.value.trim() : undefined;
    const identifier = typeof row?.system?.identifier === 'string' && row.system.identifier.trim()
      ? row.system.identifier.trim() : undefined;
    /** @type {NamePair} */
    const pair = {
      translatedName, englishName, source,
      type: row?.type, rules: row?.system?.source?.rules
    };
    if (category) pair.category = category;
    if (identifier) pair.identifier = identifier;
    pairs.push(pair);
  };
  const lookupIndex = /** @type {{ get(key: string): CorpusItemRow | undefined } | null} */ (
    index && typeof index.get === 'function' ? index : null
  );
  for (const key in titles) {
    if (!Object.hasOwn(titles, key)) continue;
    const translatedName = titles[key];
    if (typeof translatedName !== 'string' || !han.test(translatedName)) continue;
    const direct = lookupIndex ? lookupIndex.get(key) : undefined;
    const englishName = originalName(key, direct, knownNames);
    const source = packId + '#' + key;
    if (direct) {
      pushRow(source, translatedName, englishName, direct);
    } else {
      const rows = byOriginal.get(key);
      if (rows === undefined) {
        pushRow(source, translatedName, englishName, null);
      } else if (Array.isArray(rows)) {
        for (let i = 0; i < rows.length; i++) pushRow(source, translatedName, englishName, rows[i]);
      } else {
        pushRow(source, translatedName, englishName, rows);
      }
    }
  }
}

/**
 * @param {string} packId
 * @param {Record<string, unknown> | undefined} titles
 * @param {PackIndexLike | null | undefined} index
 * @param {Set<string>} knownNames
 * @returns {NamePair[]}
 */
export function readNamePairs(packId, titles, index, knownNames) {
  /** @type {NamePair[]} */
  const pairs = [];
  appendNamePairs(pairs, packId, titles, index, knownNames);
  return pairs;
}

/**
 * @param {PackMapLike} packs
 * @param {TitleIndex | null} titleIndex
 * @param {Set<string>} knownNames
 * @param {readonly string[]} [extraPackIds]
 * @returns {NamePair[]}
 */
export function collectNamePairs(packs, titleIndex, knownNames, extraPackIds = []) {
  // Missing optional translator is distinct from a failed/incomplete dictionary.
  // Independent indexed originals and bilingual names remain usable.
  if (titleIndex === null) return [];
  // The base sources supply the same reference corpus even without optional
  // compendiums installed. Additional sources must be visible Item packs.
  const sources = new Set([...BASE_ITEM_PACKS, ...extraPackIds]);
  for (const packId of Object.keys(titleIndex)) {
    const pack = packs.get(packId);
    if (pack?.visible && pack.documentName === 'Item') sources.add(packId);
  }
  /** @type {NamePair[]} */
  const pairs = [];
  for (const packId of sources) {
    const pack = packs.get(packId);
    const index = pack?.visible ? pack.index : null;
    appendNamePairs(pairs, packId, titleIndex[packId]?.titles, index, knownNames);
  }
  return pairs;
}
