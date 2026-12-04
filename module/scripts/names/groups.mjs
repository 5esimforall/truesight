// @ts-check
/** @typedef {import('../../../types/api-v1.d.ts').CatalogMembershipLookup} CatalogMembershipLookup */
/** @typedef {import('../../../types/api-v1.d.ts').CorpusItemMetadata} CorpusItemMetadata */
/** @typedef {import('../../../types/api-v1.d.ts').CorpusItemRow} CorpusItemRow */
/** @typedef {import('../../../types/api-v1.d.ts').ExtraEvidenceFn} ExtraEvidenceFn */
/** @typedef {import('../../../types/api-v1.d.ts').NameEvidenceEntry} NameEvidenceEntry */
/** @typedef {import('../../../types/api-v1.d.ts').PackIndexLike} PackIndexLike */
import {catalog, readMembership} from '../catalog/api.mjs';

const HAN = /\p{Script=Han}/u;

// Membership is owned by Truesight; consumers never supply an applied snapshot.
/** @returns {Promise<CatalogMembershipLookup>} */
export async function loadGrouping() {
  await catalog.whenReady();
  return items => {
    const uuids = new Array(items.length);
    for (let i = 0; i < items.length; i++) uuids[i] = items[i].uuid;
    const result = readMembership(uuids);
    if (result.apiVersion !== 1 || !['ready', 'unreviewed'].includes(result.status)) throw new Error('Incompatible or unavailable Truesight catalog');
    return result.entries;
  };
}

/** @type {readonly string[]} */
export const GROUP_FIELDS = ['system.identifier', 'system.source', 'system.school', 'system.level', 'system.type', '_stats.modifiedTime'];
/**
 * @param {CorpusItemRow} row
 * @param {string} source
 * @param {ExtraEvidenceFn} [extraEvidence]
 * @returns {NameEvidenceEntry}
 */
export function nameEvidence(row, source, extraEvidence = () => []) {
  const category = row?.type === 'feat' && typeof row.system?.type?.value === 'string' && row.system.type.value.trim()
    ? row.system.type.value.trim() : undefined;
  const identifier = typeof row?.system?.identifier === 'string' && row.system.identifier.trim()
    ? row.system.identifier.trim() : undefined;
  const actorType = typeof row?.actorType === 'string' && row.actorType ? row.actorType : undefined;
  const neptuniumOrig = typeof row?.flags?.neptunium?.englishName === 'string' && row.flags.neptunium.englishName.trim()
    ? row.flags.neptunium.englishName.trim()
    : undefined;
  /** @type {NameEvidenceEntry} */
  const entry = {
    displayName: /** @type {string} */ (row.name),
    source,
    type: row.type,
    rules: row.system?.source?.rules,
    originalName: row.flags?.babele?.originalName ?? neptuniumOrig ?? row.originalName,
    lookupNames: extraEvidence(row)
  };
  if (category) entry.category = category;
  if (identifier) entry.identifier = identifier;
  if (actorType) entry.actorType = actorType;
  return entry;
}

/**
 * @param {Map<string, PackIndexLike>} indexes
 * @param {CatalogMembershipLookup} catalogFor
 * @param {readonly CorpusItemMetadata[]} [localItems]
 * @param {ExtraEvidenceFn} [extraEvidence]
 * @returns {Map<string, NameEvidenceEntry[]>}
 */
export function itemGroups(indexes, catalogFor, localItems = [], extraEvidence = () => []) {
  /** @type {CorpusItemRow[]} */
  const items = [];
  /** @type {CorpusItemRow[]} */
  const rowList = [];
  for (const [packId, index] of indexes) {
    const prefix = 'Compendium.' + packId + '.Item.';
    for (const row of index.values()) {
      if (!row._id || !row.name) continue;
      items.push({uuid: prefix + row._id, documentType: 'Item', subType: row.type, name: row.name, package: packId, system: row.system});
      rowList.push(row);
    }
  }
  // Ask the same permission-filtered projection about world and embedded
  // items. Visible but non-indexed rows receive a null key, never a guessed link.
  for (const item of localItems) {
    if (!item.uuid || typeof item.name !== 'string' || !HAN.test(item.name)) continue;
    items.push({uuid: item.uuid, documentType: 'Item', subType: item.type, name: item.name, system: item.system});
    rowList.push(item);
  }
  const entries = catalogFor(items);
  /** @type {Map<string, NameEvidenceEntry[]>} */
  const groups = new Map();
  if (!(entries instanceof Map)) throw new TypeError('Expected Truesight catalog entries');
  /**
   * @param {string} key
   * @param {NameEvidenceEntry} member
   */
  function add(key, member) {
    let bucket = groups.get(key);
    if (!bucket) { bucket = []; groups.set(key, bucket); }
    bucket.push(member);
  }
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const uuid = /** @type {string} */ (item.uuid);
    const entry = entries.get(uuid);
    if (!entry || !(entry.key === null || typeof entry.key === 'string')) {
      throw new Error('Invalid Truesight catalog entry: ' + uuid);
    }
    const key = entry.key;
    if (key || HAN.test(/** @type {string} */ (item.name))) {
      const row = rowList[i];
      const ev = nameEvidence(row, uuid, extraEvidence);
      ev.rules = entry.rules ?? row.system?.source?.rules;
      add(key ?? uuid, ev);
    }
  }
  return groups;
}
