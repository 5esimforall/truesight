// @ts-check
/** @typedef {import('../../../types/api-v1.d.ts').ReviewDecision} ReviewDecision */
/** @typedef {import('../../../types/api-v1.d.ts').ReviewGroup} ReviewGroup */
/** @typedef {import('../../../types/api-v1.d.ts').ReviewRecord} ReviewRecord */
/** @typedef {import('../../../types/api-v1.d.ts').ReviewSnapshot} ReviewSnapshot */
/** @typedef {import('../../../types/api-v1.d.ts').ReviewState} ReviewState */
import { GROUP_RULE_VERSION } from './identity.mjs';

const reviewReasons = new Set(['edition', 'source', 'rules', 'identifier', 'spell', 'identity', 'excluded', 'no-match',
  'awaiting-review', 'unknown-type', 'type-context', 'owner-context', 'context-conflict', 'context-difference', 'context-size', 'origin', 'retained-members', 'provider-loading', 'provider-unavailable', 'provider-identity']);

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function clonePlain(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) out[i] = clonePlain(value[i]);
    return /** @type {T} */ (/** @type {unknown} */ (out));
  }
  if (value instanceof Map) {
    const out = new Map();
    for (const [k, v] of value) out.set(k, clonePlain(v));
    return /** @type {T} */ (/** @type {unknown} */ (out));
  }
  if (value instanceof Set) {
    const out = new Set();
    for (const v of value) out.add(clonePlain(v));
    return /** @type {T} */ (/** @type {unknown} */ (out));
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return structuredClone(value);
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    const cloned = clonePlain(/** @type {Record<string, unknown>} */ (value)[key]);
    if (key === '__proto__') Object.defineProperty(out, key, {value: cloned, writable: true, enumerable: true, configurable: true});
    else out[key] = cloned;
  }
  return /** @type {T} */ (/** @type {unknown} */ (out));
}

/**
 * @param {Record<string, unknown>} target
 * @param {string} key
 * @param {unknown} value
 */
function setOwnKey(target, key, value) {
  if (key === '__proto__') Object.defineProperty(target, key, {value, writable: true, enumerable: true, configurable: true});
  else target[key] = value;
}

/**
 * @param {ReviewRecord} r
 * @returns {ReviewRecord}
 */
function cloneRecord(r) {
  return {
    fingerprint: r.fingerprint,
    nameFingerprint: r.nameFingerprint,
    key: r.key,
    warning: r.warning,
    reason: r.reason
  };
}

/**
 * @param {ReviewGroup} g
 * @returns {ReviewGroup}
 */
function cloneGroup(g) {
  /** @type {ReviewGroup} */
  const copy = {
    kind: g.kind,
    rules: g.rules,
    risk: g.risk,
    reason: g.reason,
    members: [...g.members]
  };
  if (g.context !== undefined) copy.context = clonePlain(g.context);
  if (g.level !== undefined) copy.level = g.level;
  if (g.school !== undefined) copy.school = g.school;
  return copy;
}

/**
 * @param {ReviewDecision} d
 * @returns {ReviewDecision}
 */
function cloneDecision(d) {
  /** @type {Record<string, string>} */
  const evidence = {};
  for (const id in d.evidence) {
    if (Object.hasOwn(d.evidence, id)) setOwnKey(evidence, id, d.evidence[id]);
  }
  return {
    key: d.key,
    kind: d.kind,
    reason: d.reason,
    members: [...d.members],
    sides: d.sides ? [ [...d.sides[0]], [...d.sides[1]] ] : null,
    evidence
  };
}

/**
 * @param {ReviewSnapshot} snapshot
 * @returns {ReviewSnapshot}
 */
export function cloneSnapshot(snapshot) {
  /** @type {Record<string, ReviewRecord>} */
  const records = {};
  const srcRecords = snapshot.records;
  for (const uuid in srcRecords) {
    if (Object.hasOwn(srcRecords, uuid)) setOwnKey(records, uuid, cloneRecord(srcRecords[uuid]));
  }
  /** @type {Record<string, ReviewGroup>} */
  const groups = {};
  const srcGroups = snapshot.groups;
  for (const key in srcGroups) {
    if (Object.hasOwn(srcGroups, key)) setOwnKey(groups, key, cloneGroup(srcGroups[key]));
  }
  const srcDecisions = snapshot.decisions;
  const decisions = new Array(srcDecisions.length);
  for (let i = 0; i < srcDecisions.length; i++) decisions[i] = cloneDecision(srcDecisions[i]);
  /** @type {ReviewSnapshot} */
  const copy = {
    version: snapshot.version,
    ruleVersion: snapshot.ruleVersion,
    records,
    groups,
    decisions
  };
  if (snapshot.createdAt !== undefined) copy.createdAt = snapshot.createdAt;
  if (snapshot.includeRisk !== undefined) copy.includeRisk = snapshot.includeRisk;
  return copy;
}

/**
 * @param {ReviewState} state
 * @returns {ReviewState}
 */
export function cloneReviewState(state) {
  /** @type {ReviewState} */
  const copy = {
    schemaVersion: state.schemaVersion,
    revision: state.revision,
    active: state.active ? cloneSnapshot(state.active) : null,
    previous: state.previous ? {
      active: state.previous.active ? cloneSnapshot(state.previous.active) : null,
      ...(state.previous.sameActive !== undefined ? {sameActive: state.previous.sameActive} : {}),
      excluded: [...state.previous.excluded]
    } : null,
    excluded: [...state.excluded]
  };
  if (state.publisherId !== undefined) copy.publisherId = state.publisherId;
  if (state.publishedAt !== undefined) copy.publishedAt = state.publishedAt;
  if (state.operation !== undefined) copy.operation = state.operation;
  return copy;
}

/**
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function plainEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!plainEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  let keysA = 0;
  for (const key in a) {
    if (!Object.hasOwn(a, key)) continue;
    keysA++;
    if (!Object.hasOwn(b, key) || !plainEqual(/** @type {Record<string, unknown>} */ (a)[key], /** @type {Record<string, unknown>} */ (b)[key])) return false;
  }
  let keysB = 0;
  for (const key in b) if (Object.hasOwn(b, key)) keysB++;
  return keysA === keysB;
}

/**
 * @param {readonly string[]} a
 * @param {readonly string[]} b
 * @returns {boolean}
 */
function stringArraysEqual(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * @param {ReviewRecord} a
 * @param {ReviewRecord} b
 * @returns {boolean}
 */
function recordsEqual(a, b) {
  return a === b || (
    a.fingerprint === b.fingerprint
    && a.nameFingerprint === b.nameFingerprint
    && a.key === b.key
    && a.warning === b.warning
    && a.reason === b.reason
  );
}

/**
 * @param {ReviewGroup} a
 * @param {ReviewGroup} b
 * @returns {boolean}
 */
function groupsEqual(a, b) {
  return a === b || (
    a.kind === b.kind
    && a.rules === b.rules
    && a.risk === b.risk
    && a.reason === b.reason
    && a.level === b.level
    && a.school === b.school
    && stringArraysEqual(a.members, b.members)
    && plainEqual(a.context, b.context)
  );
}

/**
 * @param {ReviewDecision} a
 * @param {ReviewDecision} b
 * @returns {boolean}
 */
function decisionsEqual(a, b) {
  if (a === b) return true;
  if (a.key !== b.key || a.kind !== b.kind || a.reason !== b.reason) return false;
  if (!stringArraysEqual(a.members, b.members)) return false;
  if (a.sides === null || b.sides === null) {
    if (a.sides !== b.sides) return false;
  } else if (!stringArraysEqual(a.sides[0], b.sides[0]) || !stringArraysEqual(a.sides[1], b.sides[1])) {
    return false;
  }
  return plainEqual(a.evidence, b.evidence);
}

/**
 * Order-independent equality of `records`, `groups`, and ordered `decisions`
 * matching `stable(a) === stable(b)` without sorting or JSON serialization.
 * @param {ReviewSnapshot | null | undefined} a
 * @param {ReviewSnapshot | null | undefined} b
 * @returns {boolean}
 */
export function snapshotsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.decisions.length !== b.decisions.length) return false;
  for (let i = 0; i < a.decisions.length; i++) {
    if (!decisionsEqual(a.decisions[i], b.decisions[i])) return false;
  }
  const recA = a.records, recB = b.records;
  let recCountA = 0, recCountB = 0;
  for (const uuid in recA) {
    if (!Object.hasOwn(recA, uuid)) continue;
    recCountA++;
    if (!Object.hasOwn(recB, uuid) || !recordsEqual(recA[uuid], recB[uuid])) return false;
  }
  for (const uuid in recB) if (Object.hasOwn(recB, uuid)) recCountB++;
  if (recCountA !== recCountB) return false;

  const grpA = a.groups, grpB = b.groups;
  let grpCountA = 0, grpCountB = 0;
  for (const key in grpA) {
    if (!Object.hasOwn(grpA, key)) continue;
    grpCountA++;
    if (!Object.hasOwn(grpB, key) || !groupsEqual(grpA[key], grpB[key])) return false;
  }
  for (const key in grpB) if (Object.hasOwn(grpB, key)) grpCountB++;
  return grpCountA === grpCountB;
}

/**
 * @param {ReviewSnapshot | null | undefined} a
 * @param {ReviewSnapshot | null | undefined} b
 * @returns {boolean}
 */
function fullSnapshotsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.version === b.version
    && a.ruleVersion === b.ruleVersion
    && a.createdAt === b.createdAt
    && a.includeRisk === b.includeRisk
    && snapshotsEqual(a, b);
}

/**
 * @param {ReviewState | null | undefined} a
 * @param {ReviewState | null | undefined} b
 * @returns {boolean}
 */
export function reviewStatesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.schemaVersion !== b.schemaVersion
    || a.revision !== b.revision
    || a.publisherId !== b.publisherId
    || a.publishedAt !== b.publishedAt
    || a.operation !== b.operation
    || !stringArraysEqual(a.excluded, b.excluded)
    || !fullSnapshotsEqual(a.active, b.active)) {
    return false;
  }
  if (a.previous === null || b.previous === null) return a.previous === b.previous;
  return (a.previous.sameActive === true) === (b.previous.sameActive === true)
    && stringArraysEqual(a.previous.excluded, b.previous.excluded)
    && fullSnapshotsEqual(a.previous.active, b.previous.active);
}

/**
 * @param {any} value
 * @returns {boolean}
 */
export function isValidSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.version !== 1 || value.ruleVersion !== GROUP_RULE_VERSION
    || !value.records || typeof value.records !== 'object' || Array.isArray(value.records)
    || !value.groups || typeof value.groups !== 'object' || Array.isArray(value.groups)) return false;
  if (!Array.isArray(value.decisions) || value.decisions.length > 10000) return false;

  const decisionKeys = new Set();
  /** @type {Map<string, { members: string[]; memberSet: Set<string> }>} */
  const sameDecisions = new Map();
  for (let i = 0; i < value.decisions.length; i++) {
    const d = value.decisions[i];
    if (!d || typeof d !== 'object' || !['same', 'different'].includes(d.kind)
      || typeof d.key !== 'string' || !d.key.startsWith('reviewed-name:') || d.key.length > 100 || decisionKeys.has(d.key)
      || typeof d.reason !== 'string' || !d.reason.trim() || d.reason.length > 1000
      || !Array.isArray(d.members) || d.members.length < 2 || d.members.length > 500) return false;
    const memberSet = new Set();
    for (let j = 0; j < d.members.length; j++) {
      const id = d.members[j];
      if (typeof id !== 'string' || !Object.hasOwn(value.records, id) || memberSet.has(id)) return false;
      memberSet.add(id);
    }
    if (!d.evidence || typeof d.evidence !== 'object' || Array.isArray(d.evidence)) return false;
    let evidenceCount = 0;
    for (const evId in d.evidence) {
      if (!Object.hasOwn(d.evidence, evId)) continue;
      evidenceCount++;
      if (!memberSet.has(evId) || typeof d.evidence[evId] !== 'string' || d.evidence[evId].length > 12000) return false;
    }
    if (evidenceCount !== memberSet.size) return false;
    if (d.kind === 'same') {
      if (d.sides !== null) return false;
      sameDecisions.set(d.key, {members: d.members, memberSet});
    } else {
      if (!Array.isArray(d.sides) || d.sides.length !== 2) return false;
      const seenSides = new Set();
      let sideCount = 0;
      for (let s = 0; s < 2; s++) {
        const side = d.sides[s];
        if (!Array.isArray(side) || !side.length) return false;
        for (let k = 0; k < side.length; k++) {
          const id = side[k];
          if (typeof id !== 'string' || !memberSet.has(id) || seenSides.has(id)) return false;
          seenSides.add(id);
          sideCount++;
        }
      }
      if (sideCount !== memberSet.size) return false;
    }
    decisionKeys.add(d.key);
  }

  let recordCount = 0;
  let recordsWithKeyCount = 0;
  for (const uuid in value.records) {
    if (!Object.hasOwn(value.records, uuid)) continue;
    if (++recordCount > 100000 || uuid.length > 500) return false;
    const r = value.records[uuid];
    if (!r || typeof r !== 'object' || typeof r.fingerprint !== 'string' || r.fingerprint.length > 2000
      || (r.nameFingerprint !== null && typeof r.nameFingerprint !== 'string')
      || (r.warning !== null && !reviewReasons.has(r.warning))
      || (r.reason !== null && !reviewReasons.has(r.reason))
      || (r.key !== null && typeof r.key !== 'string')) return false;
    if (r.key) recordsWithKeyCount++;
  }

  let groupCount = 0;
  let groupMemberCount = 0;
  for (const key in value.groups) {
    if (!Object.hasOwn(value.groups, key)) continue;
    if (++groupCount > 50000 || key.length > 500) return false;
    const g = value.groups[key];
    if (!g || typeof g !== 'object' || typeof g.kind !== 'string' || !g.kind || g.kind.length > 100 || g.kind.trim() !== g.kind
      || (g.risk !== null && g.risk !== 'implementation')
      || !Array.isArray(g.members) || g.members.length < 2) return false;
    const members = g.members;
    if (members.length === 2) {
      const m0 = members[0], m1 = members[1];
      if (typeof m0 !== 'string' || typeof m1 !== 'string' || m0 === m1
        || !Object.hasOwn(value.records, m0) || value.records[m0].key !== key
        || !Object.hasOwn(value.records, m1) || value.records[m1].key !== key) return false;
    } else {
      const seenMembers = new Set();
      for (let i = 0; i < members.length; i++) {
        const id = members[i];
        if (typeof id !== 'string' || seenMembers.has(id)
          || !Object.hasOwn(value.records, id) || value.records[id].key !== key) return false;
        seenMembers.add(id);
      }
    }
    if (key) groupMemberCount += members.length;
    if (g.reason === 'reviewed-name') {
      const decision = sameDecisions.get(key);
      if (!decision || g.risk !== null || members.length !== decision.members.length
        || (g.rules !== null && g.rules !== '2014' && g.rules !== '2024')) return false;
      for (let i = 0; i < members.length; i++) if (!decision.memberSet.has(members[i])) return false;
    } else if (g.kind === 'spell') {
      if ((g.rules !== '2014' && g.rules !== '2024') || !Number.isInteger(g.level) || typeof g.school !== 'string'
        || (g.reason !== 'identifier' && g.reason !== 'source-suffix')) return false;
    } else if ((g.reason !== 'item-identity' && g.reason !== 'origin') || g.risk !== null
      || !g.context || typeof g.context !== 'object' || Array.isArray(g.context) || JSON.stringify(g.context).length > 1600
      || (g.kind === 'document' && g.reason !== 'origin')
      || (g.reason === 'origin' && typeof g.context.origin !== 'string')
      || (g.kind === 'document' ? (g.rules !== null && g.rules !== '2014' && g.rules !== '2024') : (g.rules !== '2014' && g.rules !== '2024'))) return false;
  }

  return groupMemberCount === recordsWithKeyCount;
}

/**
 * @param {any} value
 * @returns {ReviewSnapshot | null}
 */
export function validSnapshot(value) {
  return isValidSnapshot(value) ? cloneSnapshot(value) : null;
}

/** @returns {ReviewState} */
export const emptyReview = () => ({schemaVersion: 1, revision: 0, active: null, previous: null, excluded: []});

/**
 * @param {any} value
 * @returns {ReviewState}
 */
export function readReview(value) {
  if (value == null) return emptyReview();
  if (typeof value !== 'object' || Array.isArray(value)
      || value.schemaVersion !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0
      || !Array.isArray(value.excluded) || value.excluded.some((/** @type {unknown} */ id) => typeof id !== 'string')
      || (value.active !== null && !isValidSnapshot(value.active))) throw new Error('Invalid review cache');
  if (value.previous !== null) {
    const prev = value.previous;
    if (!prev || typeof prev !== 'object' || Array.isArray(prev)
        || (prev.sameActive !== undefined && typeof prev.sameActive !== 'boolean')
        || !Array.isArray(prev.excluded) || prev.excluded.some((/** @type {unknown} */ id) => typeof id !== 'string')) {
      throw new Error('Invalid undo state');
    }
    if (prev.sameActive === true) {
      if (prev.active !== null || value.active === null) throw new Error('Invalid undo state');
    } else if (prev.active !== null && !isValidSnapshot(prev.active)) {
      throw new Error('Invalid undo state');
    }
  }
  return cloneReviewState(value);
}

/** Recalculate only complete observed relationships. An absent member is not
 * evidence of deletion. Preserve a partly observed old group as a whole. */
/**
 * @param {ReviewSnapshot | null | undefined} previous
 * @param {ReviewSnapshot} calculated
 * @param {{ mutateCalculated?: boolean }} [options]
 * @returns {ReviewSnapshot}
 */
export function mergeReviewSnapshot(previous, calculated, {mutateCalculated = false} = {}) {
  if (!previous) return mutateCalculated ? calculated : cloneSnapshot(calculated);
  const next = mutateCalculated ? calculated : cloneSnapshot(calculated);
  /** @type {Set<string>} */
  const retained = new Set();
  const prevDecisions = previous.decisions;
  next.decisions = new Array(prevDecisions.length);
  for (let i = 0; i < prevDecisions.length; i++) next.decisions[i] = cloneDecision(prevDecisions[i]);
  const calcRecords = calculated.records;
  const prevGroups = previous.groups;
  for (const key in prevGroups) {
    if (!Object.hasOwn(prevGroups, key)) continue;
    const members = prevGroups[key].members;
    for (let i = 0; i < members.length; i++) {
      if (!Object.hasOwn(calcRecords, members[i])) {
        for (let j = 0; j < members.length; j++) retained.add(members[j]);
        break;
      }
    }
  }
  const prevRecords = previous.records;
  for (const id in prevRecords) {
    if (Object.hasOwn(prevRecords, id) && !Object.hasOwn(calcRecords, id)) retained.add(id);
  }
  const nextGroups = next.groups;
  for (const key in nextGroups) {
    if (!Object.hasOwn(nextGroups, key)) continue;
    const group = nextGroups[key];
    group.members = group.members.filter(id => !retained.has(id));
    if (group.members.length < 2) delete nextGroups[key];
  }
  const nextRecords = next.records;
  for (const uuid in nextRecords) {
    if (!Object.hasOwn(nextRecords, uuid)) continue;
    const record = nextRecords[uuid];
    if (record.key && !Object.hasOwn(nextGroups, record.key)) {
      const oldMembers = Object.hasOwn(prevGroups, record.key) ? prevGroups[record.key].members : null;
      record.reason = oldMembers && oldMembers.some(id => retained.has(id)) ? 'retained-members' : 'no-match';
      record.key = null;
    }
  }
  // A retained group can share its semantic key with a newly computed group.
  // Preserve the old decision; do not silently attach newly discovered members.
  for (const key in prevGroups) {
    if (!Object.hasOwn(prevGroups, key)) continue;
    const group = prevGroups[key];
    if (!group.members.some(id => retained.has(id))) continue;
    if (Object.hasOwn(nextGroups, key)) {
      const displaced = nextGroups[key].members;
      for (let i = 0; i < displaced.length; i++) {
        const id = displaced[i];
        nextRecords[id].key = null;
        nextRecords[id].reason = 'retained-members';
      }
    }
    setOwnKey(nextGroups, key, cloneGroup(group));
  }
  for (const id of retained) setOwnKey(nextRecords, id, cloneRecord(prevRecords[id]));
  return next;
}
