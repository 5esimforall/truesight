// @ts-check
/**
 * @typedef {import('../../types/api-v1.d.ts').CatalogIndexedMemberEntry} CatalogIndexedMemberEntry
 * @typedef {import('../../types/api-v1.d.ts').CatalogMemberEntry} CatalogMemberEntry
 * @typedef {import('../../types/api-v1.d.ts').RulesEdition} RulesEdition
 * @typedef {{
 *   key: string;
 *   members: string[];
 *   kind?: string;
 *   rules?: RulesEdition | null;
 *   reason?: string;
 *   risk?: 'implementation' | null;
 * }} ReviewGroupLike
 * @typedef {{
 *   entries: Map<string, CatalogMemberEntry | (Partial<CatalogIndexedMemberEntry> & { uuid: string; key: string | null; names?: string[] })>;
 *   groups: Map<string, ReviewGroupLike>;
 * }} ReviewViewLike
 * @typedef {{
 *   groups: Array<{ key: string; kind?: string; rules?: RulesEdition | null; reason?: string; risk?: 'implementation' | null; members: Array<{ uuid: string }> }>;
 *   independent: Array<{ uuid: string; name?: string; reason: string | null }>;
 * }} ReviewPreviewLike
 * @typedef {{
 *   key: string;
 *   name: string;
 *   members: string[];
 *   change: string;
 *   previous: ReviewGroupLike[];
 *   independent?: boolean;
 *   reason?: string | null;
 *   kind?: string;
 *   rules?: RulesEdition | null;
 *   risk?: 'implementation' | null;
 * }} ReviewRow
 */
/**
 * @param {readonly string[]} a
 * @param {readonly string[]} b
 * @returns {boolean}
 */
const sameMembers = (a, b) => {
  if (a.length !== b.length) return false;
  if (a.length <= 4) return a.every(id => b.includes(id));
  const bSet = new Set(b);
  return a.every(id => bSet.has(id));
};

/**
 * @param {ReviewViewLike} view
 * @param {ReviewPreviewLike | null} [preview]
 * @returns {ReviewRow[]}
 */
export function reviewRows(view, preview = null) {
  const before = [...view.groups.values()];
  const entries = view.entries;
  if (!preview) {
    /** @type {ReviewRow[]} */
    const rows = new Array(before.length);
    for (let i = 0; i < before.length; i++) {
      const group = before[i];
      const firstEntry = entries.get(group.members[0]);
      const firstName = firstEntry && 'names' in firstEntry ? firstEntry.names?.[0] : undefined;
      rows[i] = {
        ...group,
        change: 'current',
        previous: [group],
        name: firstName ?? group.key
      };
    }
    for (const entry of entries.values()) {
      if (!entry.key) {
        const firstName = 'names' in entry ? entry.names?.[0] : undefined;
        rows.push({
          key: entry.uuid,
          name: firstName ?? entry.uuid,
          members: [entry.uuid],
          independent: true,
          reason: entry.reason,
          change: 'independent',
          previous: []
        });
      }
    }
    return rows;
  }

  /** @type {Map<string, number[]>} */
  const beforeByMember = new Map();
  for (let i = 0; i < before.length; i++) {
    const members = before[i].members;
    for (let j = 0; j < members.length; j++) {
      const id = members[j];
      let list = beforeByMember.get(id);
      if (!list) { list = []; beforeByMember.set(id, list); }
      list.push(i);
    }
  }

  const touchedBefore = new Uint8Array(before.length);
  const after = preview.groups;
  /** @type {ReviewRow[]} */
  const rows = [];
  for (let i = 0; i < after.length; i++) {
    const group = after[i];
    const rawMembers = group.members;
    /** @type {string[]} */
    const members = new Array(rawMembers.length);
    /** @type {number[] | null} */
    let prevIndices = null;
    for (let j = 0; j < rawMembers.length; j++) {
      const id = rawMembers[j].uuid;
      members[j] = id;
      const hits = beforeByMember.get(id);
      if (hits) {
        for (let k = 0; k < hits.length; k++) {
          const bIdx = hits[k];
          touchedBefore[bIdx] = 1;
          if (!prevIndices) prevIndices = [bIdx];
          else if (!prevIndices.includes(bIdx)) prevIndices.push(bIdx);
        }
      }
    }
    /** @type {ReviewGroupLike[]} */
    let previous = [];
    let change = 'added';
    if (prevIndices) {
      if (prevIndices.length > 1) prevIndices.sort((a, b) => a - b);
      previous = new Array(prevIndices.length);
      let isUnchanged = false;
      for (let k = 0; k < prevIndices.length; k++) {
        const prevGroup = before[prevIndices[k]];
        previous[k] = prevGroup;
        if (!isUnchanged && sameMembers(prevGroup.members, members)) isUnchanged = true;
      }
      change = isUnchanged ? 'unchanged' : 'adjusted';
    }
    const firstEntry = entries.get(members[0]);
    const firstName = firstEntry && 'names' in firstEntry ? firstEntry.names?.[0] : undefined;
    rows.push({
      ...group,
      members,
      change,
      previous,
      name: firstName ?? group.key
    });
  }

  for (let i = 0; i < before.length; i++) {
    if (!touchedBefore[i]) {
      const group = before[i];
      const firstEntry = entries.get(group.members[0]);
      const firstName = firstEntry && 'names' in firstEntry ? firstEntry.names?.[0] : undefined;
      rows.push({
        ...group,
        change: 'removed',
        previous: [group],
        name: firstName ?? group.key
      });
    }
  }

  const independent = preview.independent;
  for (let i = 0; i < independent.length; i++) {
    const entry = independent[i];
    const existing = entries.get(entry.uuid);
    const existingName = existing && 'names' in existing ? existing.names?.[0] : undefined;
    rows.push({
      key: entry.uuid,
      name: existingName ?? entry.name ?? entry.uuid,
      members: [entry.uuid],
      independent: true,
      reason: entry.reason,
      change: 'independent',
      previous: []
    });
  }
  return rows;
}

/**
 * @param {ReviewRow} row
 * @param {ReviewViewLike} view
 * @param {string} needle
 * @param {boolean} hasSpace
 * @returns {boolean}
 */
function rowMatchesNeedle(row, view, needle, hasSpace) {
  if (row.name && row.name.toLocaleLowerCase().includes(needle)) return true;
  if (row.key && row.key.toLocaleLowerCase().includes(needle)) return true;
  const entries = view.entries;
  const members = row.members;
  for (let i = 0; i < members.length; i++) {
    const raw = entries.get(members[i]);
    if (!raw || !('names' in raw)) continue;
    const e = raw;
    const names = e.names;
    if (names) {
      for (let j = 0; j < names.length; j++) {
        if (names[j] && names[j].toLocaleLowerCase().includes(needle)) return true;
      }
    }
    const id = e.evidence?.identifier;
    if (id && id.toLocaleLowerCase().includes(needle)) return true;
    const rawSource = e.evidence?.source?.raw;
    if (rawSource) {
      for (let j = 0; j < rawSource.length; j++) {
        const v = rawSource[j].value;
        if (v && v.toLocaleLowerCase().includes(needle)) return true;
      }
    }
  }
  if (!hasSpace) return false;
  const parts = [row.name, row.key];
  for (let i = 0; i < members.length; i++) {
    const raw = entries.get(members[i]);
    if (!raw || !('names' in raw)) continue;
    const e = raw;
    if (e.names) for (const n of e.names) if (n) parts.push(n);
    if (e.evidence?.identifier) parts.push(e.evidence.identifier);
    if (e.evidence?.source?.raw) for (const r of e.evidence.source.raw) if (r.value) parts.push(r.value);
  }
  return parts.filter(Boolean).join(' ').toLocaleLowerCase().includes(needle);
}

/**
 * @param {readonly ReviewRow[]} rows
 * @param {ReviewViewLike} view
 * @param {string} filter
 * @param {string} [query]
 * @returns {ReviewRow[]}
 */
export function filterReviewRows(rows, view, filter, query = '') {
  const needle = query.trim().toLocaleLowerCase();
  const hasSpace = needle.includes(' ');
  const isChanges = filter === 'changes';
  /** @type {ReviewRow[]} */
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const match = filter === 'independent' ? row.independent
      : filter === 'excluded' ? (row.independent && row.reason === 'excluded')
      : !row.independent && (
        filter === 'all'
        || (isChanges && (row.change === 'added' || row.change === 'adjusted' || row.change === 'removed'))
        || (filter === 'risk' && row.risk)
        || filter === row.change
      );
    if (match && (!needle || rowMatchesNeedle(row, view, needle, hasSpace))) out.push(row);
  }
  return out;
}
