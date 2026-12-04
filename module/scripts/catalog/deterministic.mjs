// @ts-check
/** Automatic links are local proofs inside one strict identity bucket. The
 * reviewed members are anchors, never candidates for reassignment. */
/**
 * @typedef {import('../../../types/internal.d.ts').DescribedEntry} DescribedEntry
 * @typedef {import('../../../types/api-v1.d.ts').ReviewSnapshot} ReviewSnapshot
 * @typedef {{ entry: DescribedEntry; side: string; books: Set<string>; decisions?: Array<[string, number]> }} Proof
 */

const core14 = ['phb14', 'dmg14', 'mm14'], core24 = ['phb24', 'dmg24', 'mm25'];
const referenceBooks = new Map([
  ['srd51', core14], ['basicrules14', core14], ['srd52', core24], ['freerules24', core24]
]);

/** @param {DescribedEntry} entry @param {Map<string, Array<[string, number]>>} sides @returns {Proof | null} */
function proof(entry, sides) {
  if (entry.warning || entry.risk || !entry.rules || !entry.englishKey || entry.sourceConflict) return null;
  /** @type {Set<string>} */
  const books = new Set();
  for (const {record} of entry.source.references) {
    if (!record) continue; // An ambiguous citation's candidates are not resolved publications.
    const core = referenceBooks.get(record.id);
    if (core) for (const id of core) books.add(id);
    else books.add(record.id);
  }
  if (!books.size) return null;
  return {entry, books, side: entry.source.packId ?? entry.source.origin, decisions: sides.get(entry.uuid)};
}

/** @param {Proof} a @param {Proof} b */
function compatible(a, b) {
  if (a.side === b.side || a.entry.englishKey !== b.entry.englishKey) return false;
  if (a.decisions && b.decisions && a.decisions.some(([key, side]) =>
    b.decisions?.some(([k, s]) => k === key && s !== side))) return false;
  for (const id of a.books) if (b.books.has(id)) return true;
  return false;
}

/** Find the unique maximum clique, not the first maximal clique or a
 * transitive closure. At most one implementation per side can contribute.
 * Branch first on small sides; the remaining side count bounds the result.
 * Once two optima tie, branches that can only tie them need not be visited.
 * @param {Proof[]} pool @param {number} minimum @returns {DescribedEntry[]}
 */
function uniqueLargest(pool, minimum) {
  if (pool.length < minimum) return [];
  /** @type {Map<string, Proof[]>} */
  const sides = new Map();
  for (const p of pool) {
    const side = sides.get(p.side);
    if (side) side.push(p); else sides.set(p.side, [p]);
  }
  if (sides.size < minimum) return [];
  // Common hot path: one book proves all edges except same-side duplicates.
  // Any interchangeable implementation then gives two equal optima.
  if (pool.every(p => !p.decisions && p.entry.englishKey === pool[0].entry.englishKey)
    && [...pool[0].books].some(id => pool.every(p => p.books.has(id)))) {
    return sides.size === pool.length ? pool.map(p => p.entry) : [];
  }

  /** @type {Proof[]} */
  const selected = [];
  /** @type {DescribedEntry[]} */
  let best = [];
  let size = minimum - 1;
  /** @param {Proof[][]} choices Remaining sides, all compatible with the prefix. */
  function visit(choices) {
    if (!choices.length) {
      if (selected.length > size) { size = selected.length; best = selected.map(p => p.entry); }
      else if (selected.length === size) best = [];
      return;
    }
    for (let i = 0; i < choices.length; i++) {
      const bound = selected.length + choices.length - i;
      if (bound < size || (bound === size && !best.length)) return;
      for (const p of choices[i]) {
        // Drop incompatible alternatives immediately: disjoint book/name
        // families must not multiply the search space of a viable branch.
        const next = [];
        for (let j = i + 1; j < choices.length; j++) {
          const side = choices[j].filter(other => compatible(p, other));
          if (side.length) next.push(side);
        }
        selected.push(p); visit(next); selected.pop();
        if (!best.length && bound === size) return;
      }
    }
  }
  visit([...sides.values()].sort((a,b) => a.length - b.length));
  return best;
}

/**
 * @param {{key: string; members: DescribedEntry[]; risk: 'implementation' | null}} candidate
 * @param {Map<string, DescribedEntry>} entries Permission-filtered projection after review.
 * @param {ReviewSnapshot | null} snapshot
 * @param {Map<string, Array<[string, number]>>} sides Current different decisions only.
 * @returns {Map<string, DescribedEntry[]>} Additions only; never persisted.
 */
export function projectDeterministicCandidate(candidate, entries, snapshot, sides) {
  /** @type {Map<string, DescribedEntry[]>} */
  const additions = new Map();
  if (candidate.risk || candidate.members.every(m => entries.get(m.uuid)?.key)) return additions;
  /** @type {Map<string, Proof[]>} */
  const anchors = new Map();
  /** @type {Proof[]} */
  const free = [];
  for (const member of candidate.members) {
    const entry = entries.get(member.uuid);
    if (!entry) continue;
    if (!entry.key && !entry.warning && entry.reason === 'no-match') {
      entry.reason = entry.effectiveReason = 'awaiting-review'; entry.status = 'pending';
    }
    const p = proof(entry, sides);
    if (!p) continue;
    if (!entry.key) free.push(p);
    else {
      const anchor = anchors.get(entry.key);
      if (anchor) anchor.push(p); else anchors.set(entry.key, [p]);
    }
  }
  if (!free.length) return additions;
  // A missing, excluded, stale or differently keyed reviewed member prevents
  // extension. Never borrow an unseen member's evidence from the world setting.
  for (const [key, anchor] of anchors) {
    if (anchor.length !== snapshot?.groups[key]?.members.length) anchors.delete(key);
  }
  /** @type {Map<string, Proof[]>} */
  const extensions = new Map();
  /** @type {Proof[]} */
  const standalone = [];
  for (const p of free) {
    let target = null, ambiguous = false;
    for (const [key, anchor] of anchors) if (anchor.every(a => compatible(a, p))) {
      if (target !== null) { ambiguous = true; break; }
      target = key;
    }
    if (ambiguous) continue;
    if (target === null) standalone.push(p);
    else {
      const pool = extensions.get(target);
      if (pool) pool.push(p); else extensions.set(target, [p]);
    }
  }
  for (const [key, pool] of extensions) {
    const members = uniqueLargest(pool, 1);
    if (members.length) additions.set(key, members);
  }
  const members = uniqueLargest(standalone, 2);
  if (members.length) additions.set('deterministic:' + candidate.key, members);
  return additions;
}
