// @ts-check
/** @typedef {import('../../../types/api-v1.d.ts').CompactSnapshotV2} CompactSnapshotV2 */
/** @typedef {import('../../../types/api-v1.d.ts').PersistedReviewStateV2} PersistedReviewStateV2 */
/** @typedef {import('../../../types/api-v1.d.ts').ReviewDecision} ReviewDecision */
/** @typedef {import('../../../types/api-v1.d.ts').ReviewGroup} ReviewGroup */
/** @typedef {import('../../../types/api-v1.d.ts').ReviewRecord} ReviewRecord */
/** @typedef {import('../../../types/api-v1.d.ts').ReviewReason} ReviewReason */
/** @typedef {import('../../../types/api-v1.d.ts').ReviewSnapshot} ReviewSnapshot */
/** @typedef {import('../../../types/api-v1.d.ts').ReviewState} ReviewState */
import { GROUP_RULE_VERSION } from './identity.mjs';

/** @type {readonly ReviewReason[]} */
const REVIEW_REASON_LIST = [
  'no-match', 'awaiting-review', 'edition', 'source', 'rules', 'identifier', 'spell', 'identity',
  'excluded', 'unknown-type', 'type-context', 'owner-context', 'context-conflict', 'context-difference',
  'context-size', 'origin', 'retained-members', 'provider-loading', 'provider-unavailable', 'provider-identity'
];
const REVIEW_REASON_INDEX = new Map(REVIEW_REASON_LIST.map((reason, index) => [reason, index]));
const reviewReasons = new Set(REVIEW_REASON_LIST);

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
    if (key.charCodeAt(0) === 95 && key === '__proto__') Object.defineProperty(out, key, {value: cloned, writable: true, enumerable: true, configurable: true});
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
  if (key.charCodeAt(0) === 95 && key === '__proto__') {
    Object.defineProperty(target, key, {value, writable: true, enumerable: true, configurable: true});
  } else {
    target[key] = value;
  }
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

/** @param {readonly string[]} values */
function isSortedStrings(values) {
  for (let i = 1; i < values.length; i++) if (values[i - 1] > values[i]) return false;
  return true;
}

/**
 * @param {unknown} rawDecisions
 * @param {Record<string, ReviewRecord>} records
 * @returns {{ decisions: ReviewDecision[]; sameDecisions: Map<string, { members: string[]; memberSet: Set<string> }> } | null}
 */
function validateAndCloneDecisions(rawDecisions, records) {
  if (!Array.isArray(rawDecisions) || rawDecisions.length > 10000) return null;
  const decisionKeys = new Set();
  /** @type {Map<string, { members: string[]; memberSet: Set<string> }>} */
  const sameDecisions = new Map();
  /** @type {ReviewDecision[]} */
  const decisions = new Array(rawDecisions.length);
  for (let i = 0; i < rawDecisions.length; i++) {
    const d = rawDecisions[i];
    if (!d || typeof d !== 'object' || (d.kind !== 'same' && d.kind !== 'different')
      || typeof d.key !== 'string' || !d.key.startsWith('reviewed-name:') || d.key.length > 100 || decisionKeys.has(d.key)
      || typeof d.reason !== 'string' || !d.reason.trim() || d.reason.length > 1000
      || !Array.isArray(d.members) || d.members.length < 2 || d.members.length > 500) return null;
    const members = new Array(d.members.length);
    const memberSet = new Set();
    for (let j = 0; j < d.members.length; j++) {
      const id = d.members[j];
      if (typeof id !== 'string' || !Object.hasOwn(records, id) || memberSet.has(id)) return null;
      memberSet.add(id);
      members[j] = id;
    }
    if (!d.evidence || typeof d.evidence !== 'object' || Array.isArray(d.evidence)) return null;
    /** @type {Record<string, string>} */
    const evidence = {};
    let evidenceCount = 0;
    for (const evId in d.evidence) {
      if (!Object.hasOwn(d.evidence, evId)) continue;
      evidenceCount++;
      const evVal = d.evidence[evId];
      if (!memberSet.has(evId) || typeof evVal !== 'string' || evVal.length > 12000) return null;
      setOwnKey(evidence, evId, evVal);
    }
    if (evidenceCount !== memberSet.size) return null;
    /** @type {[string[], string[]] | null} */
    let sides = null;
    if (d.kind === 'same') {
      if (d.sides !== null) return null;
      sameDecisions.set(d.key, {members, memberSet});
    } else {
      if (!Array.isArray(d.sides) || d.sides.length !== 2) return null;
      const seenSides = new Set();
      let sideCount = 0;
      const side0 = d.sides[0], side1 = d.sides[1];
      if (!Array.isArray(side0) || !side0.length || !Array.isArray(side1) || !side1.length) return null;
      const copy0 = new Array(side0.length);
      for (let k = 0; k < side0.length; k++) {
        const id = side0[k];
        if (typeof id !== 'string' || !memberSet.has(id) || seenSides.has(id)) return null;
        seenSides.add(id);
        sideCount++;
        copy0[k] = id;
      }
      const copy1 = new Array(side1.length);
      for (let k = 0; k < side1.length; k++) {
        const id = side1[k];
        if (typeof id !== 'string' || !memberSet.has(id) || seenSides.has(id)) return null;
        seenSides.add(id);
        sideCount++;
        copy1[k] = id;
      }
      if (sideCount !== memberSet.size) return null;
      sides = [copy0, copy1];
    }
    decisionKeys.add(d.key);
    decisions[i] = {key: d.key, kind: d.kind, reason: d.reason, members, sides, evidence};
  }
  return {decisions, sameDecisions};
}

/**
 * @param {string} key
 * @param {any} g
 * @param {readonly string[]} members
 * @param {Map<string, { members: string[]; memberSet: Set<string> }>} sameDecisions
 * @returns {boolean}
 */
function isValidGroupSemantics(key, g, members, sameDecisions) {
  if (g.reason === 'reviewed-name') {
    const decision = sameDecisions.get(key);
    if (!decision || g.risk !== null || members.length !== decision.members.length
      || (g.rules !== null && g.rules !== '2014' && g.rules !== '2024')) return false;
    for (let i = 0; i < members.length; i++) if (!decision.memberSet.has(members[i])) return false;
    return true;
  }
  if (g.kind === 'spell') {
    return (g.rules === '2014' || g.rules === '2024') && Number.isInteger(g.level) && typeof g.school === 'string'
      && (g.reason === 'identifier' || g.reason === 'source-suffix');
  }
  return (g.reason === 'item-identity' || g.reason === 'origin') && g.risk === null
    && Boolean(g.context) && typeof g.context === 'object' && !Array.isArray(g.context) && JSON.stringify(g.context).length <= 1600
    && (g.kind !== 'document' || g.reason === 'origin')
    && (g.reason !== 'origin' || typeof g.context.origin === 'string')
    && (g.kind === 'document' ? (g.rules === null || g.rules === '2014' || g.rules === '2024') : (g.rules === '2014' || g.rules === '2024'));
}

/**
 * Single-pass structural validation and detached clone for schemaVersion 1 snapshots.
 * @param {any} value
 * @returns {ReviewSnapshot | null}
 */
export function validateAndCloneSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.version !== 1 || value.ruleVersion !== GROUP_RULE_VERSION
    || !value.records || typeof value.records !== 'object' || Array.isArray(value.records)
    || !value.groups || typeof value.groups !== 'object' || Array.isArray(value.groups)) return null;

  /** @type {Record<string, ReviewRecord>} */
  const records = {};
  let recordCount = 0;
  let recordsWithKeyCount = 0;
  const srcRecords = value.records;
  for (const uuid in srcRecords) {
    if (!Object.hasOwn(srcRecords, uuid)) continue;
    if (++recordCount > 100000 || uuid.length > 500) return null;
    const r = srcRecords[uuid];
    if (!r || typeof r !== 'object' || typeof r.fingerprint !== 'string' || r.fingerprint.length > 2000
      || (r.nameFingerprint !== null && typeof r.nameFingerprint !== 'string')
      || (r.warning !== null && !reviewReasons.has(r.warning))
      || (r.reason !== null && !reviewReasons.has(r.reason))
      || (r.key !== null && typeof r.key !== 'string')) return null;
    if (r.key) recordsWithKeyCount++;
    setOwnKey(records, uuid, {
      fingerprint: r.fingerprint,
      nameFingerprint: r.nameFingerprint,
      key: r.key,
      warning: r.warning,
      reason: r.reason
    });
  }

  const parsedDecisions = validateAndCloneDecisions(value.decisions, records);
  if (!parsedDecisions) return null;
  const {decisions, sameDecisions} = parsedDecisions;

  /** @type {Record<string, ReviewGroup>} */
  const groups = {};
  let groupCount = 0;
  let groupMemberCount = 0;
  const srcGroups = value.groups;
  for (const key in srcGroups) {
    if (!Object.hasOwn(srcGroups, key)) continue;
    if (++groupCount > 50000 || key.length > 500) return null;
    const g = srcGroups[key];
    if (!g || typeof g !== 'object' || typeof g.kind !== 'string' || !g.kind || g.kind.length > 100 || g.kind.trim() !== g.kind
      || (g.risk !== null && g.risk !== 'implementation')
      || !Array.isArray(g.members) || g.members.length < 2) return null;
    const srcMembers = g.members;
    /** @type {string[]} */
    let members;
    if (srcMembers.length === 2) {
      const m0 = srcMembers[0], m1 = srcMembers[1];
      if (typeof m0 !== 'string' || typeof m1 !== 'string' || m0 === m1
        || !Object.hasOwn(records, m0) || records[m0].key !== key
        || !Object.hasOwn(records, m1) || records[m1].key !== key) return null;
      members = [m0, m1];
    } else {
      const seenMembers = new Set();
      members = new Array(srcMembers.length);
      for (let i = 0; i < srcMembers.length; i++) {
        const id = srcMembers[i];
        if (typeof id !== 'string' || seenMembers.has(id)
          || !Object.hasOwn(records, id) || records[id].key !== key) return null;
        seenMembers.add(id);
        members[i] = id;
      }
    }
    if (key) groupMemberCount += members.length;
    if (!isValidGroupSemantics(key, g, members, sameDecisions)) return null;
    /** @type {ReviewGroup} */
    const groupCopy = {kind: g.kind, rules: g.rules, risk: g.risk, reason: g.reason, members};
    if (g.context !== undefined) groupCopy.context = clonePlain(g.context);
    if (g.level !== undefined) groupCopy.level = g.level;
    if (g.school !== undefined) groupCopy.school = g.school;
    setOwnKey(groups, key, groupCopy);
  }

  if (groupMemberCount !== recordsWithKeyCount) return null;
  /** @type {ReviewSnapshot} */
  const snapshot = {version: 1, ruleVersion: GROUP_RULE_VERSION, records, groups, decisions};
  if (value.createdAt !== undefined) snapshot.createdAt = value.createdAt;
  if (value.includeRisk !== undefined) snapshot.includeRisk = value.includeRisk;
  return snapshot;
}

/**
 * @param {any} value
 * @returns {boolean}
 */
export function isValidSnapshot(value) {
  return Boolean(validateAndCloneSnapshot(value));
}

/**
 * @param {any} value
 * @returns {ReviewSnapshot | null}
 */
export function validSnapshot(value) {
  return validateAndCloneSnapshot(value);
}

/**
 * Lossless compact encoding of a validated ReviewSnapshot for persisted storage.
 * @param {ReviewSnapshot} snapshot
 * @returns {CompactSnapshotV2}
 */
export function encodeSnapshot(snapshot) {
  /** @type {Map<string, number>} */
  const groupKeyIdx = new Map();
  /** @type {unknown[][]} */
  const g = [];
  const srcGroups = snapshot.groups;
  for (const key in srcGroups) {
    if (!Object.hasOwn(srcGroups, key)) continue;
    const grp = srcGroups[key];
    groupKeyIdx.set(key, g.length);
    const sortedMembers = isSortedStrings(grp.members);
    if (sortedMembers && grp.context === null && Number.isInteger(grp.level) && typeof grp.school === 'string') {
      g.push([key, grp.kind, grp.rules, grp.risk, grp.reason, grp.level, grp.school]);
    } else if (sortedMembers && grp.level === undefined && grp.school === undefined
      && grp.context !== null && grp.context !== undefined && typeof grp.context === 'object' && !Array.isArray(grp.context)) {
      g.push([key, grp.kind, grp.rules, grp.risk, grp.reason, clonePlain(grp.context)]);
    } else if (sortedMembers && grp.context === undefined && grp.level === undefined && grp.school === undefined) {
      g.push([key, grp.kind, grp.rules, grp.risk, grp.reason]);
    } else {
      /** @type {Record<string, unknown>} */
      const meta = {};
      if (grp.context !== undefined) meta.context = clonePlain(grp.context);
      if (grp.level !== undefined) meta.level = grp.level;
      if (grp.school !== undefined) meta.school = grp.school;
      if (!sortedMembers) meta.members = [...grp.members];
      g.push([key, grp.kind, grp.rules, grp.risk, grp.reason, null, null, meta]);
    }
  }

  /** @type {Map<string, number>} */
  const prefixIdx = new Map();
  /** @type {string[]} */
  const p = [];
  /** @type {unknown[][][]} */
  const r = [];
  const srcRecords = snapshot.records;
  for (const uuid in srcRecords) {
    if (!Object.hasOwn(srcRecords, uuid)) continue;
    const rec = srcRecords[uuid];
    let pref = '', suffix = uuid;
    if (uuid.startsWith('Compendium.')) {
      const dot = uuid.lastIndexOf('.');
      if (dot > 0) { pref = uuid.slice(0, dot + 1); suffix = uuid.slice(dot + 1); }
    }
    let pIdx = prefixIdx.get(pref);
    if (pIdx === undefined) {
      pIdx = p.length;
      prefixIdx.set(pref, pIdx);
      p.push(pref);
      r.push([]);
    }
    const gIdx = rec.key === null ? null : (groupKeyIdx.get(rec.key) ?? null);
    if (rec.key !== null && gIdx === null) throw new Error('Invalid review cache');
    const wIdx = rec.warning === null ? null : (REVIEW_REASON_INDEX.get(rec.warning) ?? null);
    const rIdx = rec.reason === null ? null : (REVIEW_REASON_INDEX.get(rec.reason) ?? null);
    if ((rec.warning !== null && wIdx === null) || (rec.reason !== null && rIdx === null)) {
      throw new Error('Invalid review cache');
    }
    const bucket = r[pIdx];
    if (rec.nameFingerprint === null) {
      if (gIdx === null && wIdx === null && rIdx === 0) bucket.push([suffix, rec.fingerprint]);
      else if (gIdx !== null && wIdx === null && rIdx === null) bucket.push([suffix, rec.fingerprint, gIdx]);
      else if (gIdx === null && wIdx !== null && wIdx === rIdx) bucket.push([suffix, rec.fingerprint, -1 - wIdx]);
      else if (rIdx === null) bucket.push([suffix, rec.fingerprint, gIdx, wIdx]);
      else bucket.push([suffix, rec.fingerprint, gIdx, wIdx, rIdx]);
    } else {
      bucket.push([suffix, rec.fingerprint, gIdx, wIdx, rIdx, rec.nameFingerprint]);
    }
  }

  const d = new Array(snapshot.decisions.length);
  for (let i = 0; i < snapshot.decisions.length; i++) d[i] = cloneDecision(snapshot.decisions[i]);
  /** @type {CompactSnapshotV2} */
  const out = {version: 1, ruleVersion: snapshot.ruleVersion, p, r, g, d};
  if (snapshot.createdAt !== undefined) out.createdAt = snapshot.createdAt;
  if (snapshot.includeRisk !== undefined) out.includeRisk = snapshot.includeRisk;
  return out;
}

/**
 * Single-pass structural validation and decoding for compact schemaVersion 2 snapshots.
 * @param {any} value
 * @returns {ReviewSnapshot | null}
 */
export function decodeCompactSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.version !== 1 || value.ruleVersion !== GROUP_RULE_VERSION
    || !Array.isArray(value.p) || !Array.isArray(value.r)
    || value.p.length !== value.r.length || value.p.length > 50000
    || !Array.isArray(value.g) || value.g.length > 50000
    || !Array.isArray(value.d) || value.d.length > 10000) return null;

  const p = value.p, r = value.r, g = value.g, reasonCount = REVIEW_REASON_LIST.length;
  const gLen = g.length;
  /** @type {string[]} */
  const groupKeys = new Array(gLen);
  /** @type {Set<string>} */
  const groupKeySet = new Set();
  /** @type {string[][]} */
  const groupMembers = new Array(gLen);
  for (let gi = 0; gi < gLen; gi++) {
    const row = g[gi];
    if (!Array.isArray(row) || row.length < 5 || row.length > 8) return null;
    const key = row[0], kind = row[1], risk = row[3], reason = row[4];
    if (typeof key !== 'string' || !key || key.length > 500 || groupKeySet.has(key)
      || typeof kind !== 'string' || !kind || kind.length > 100 || kind.trim() !== kind
      || (risk !== null && risk !== 'implementation')
      || typeof reason !== 'string') return null;
    groupKeySet.add(key);
    groupKeys[gi] = key;
    groupMembers[gi] = [];
  }

  /** @type {Record<string, ReviewRecord>} */
  const records = {};
  let recordCount = 0;
  let recordsWithKeyCount = 0;
  for (let pi = 0; pi < p.length; pi++) {
    const pref = p[pi], bucket = r[pi];
    if (typeof pref !== 'string' || pref.length > 500 || !Array.isArray(bucket)) return null;
    for (let ri = 0; ri < bucket.length; ri++) {
      const tuple = bucket[ri];
      if (!Array.isArray(tuple) || tuple.length < 2 || tuple.length > 6) return null;
      const suffix = tuple[0], fp = tuple[1];
      if (typeof suffix !== 'string' || typeof fp !== 'string' || fp.length > 2000) return null;
      const uuid = pref + suffix;
      if (uuid.length > 500 || ++recordCount > 100000 || Object.hasOwn(records, uuid)) return null;

      /** @type {string | null} */
      let key = null;
      /** @type {ReviewReason | null} */
      let warning = null;
      /** @type {ReviewReason | null} */
      let reason = null;
      /** @type {string | null} */
      let nameFingerprint = null;
      const tlen = tuple.length;
      if (tlen === 2) {
        reason = 'no-match';
      } else if (tlen === 3) {
        const code = tuple[2];
        if (!Number.isInteger(code)) return null;
        if (code >= 0) {
          if (code >= gLen) return null;
          key = groupKeys[code];
          groupMembers[code].push(uuid);
          recordsWithKeyCount++;
        } else {
          const rIdx = -1 - code;
          if (rIdx >= reasonCount) return null;
          warning = REVIEW_REASON_LIST[rIdx];
          reason = warning;
        }
      } else {
        const gIdx = tuple[2], wIdx = tuple[3];
        if (gIdx !== null) {
          if (!Number.isInteger(gIdx) || gIdx < 0 || gIdx >= gLen) return null;
          key = groupKeys[gIdx];
          groupMembers[gIdx].push(uuid);
          recordsWithKeyCount++;
        }
        if (wIdx !== null) {
          if (!Number.isInteger(wIdx) || wIdx < 0 || wIdx >= reasonCount) return null;
          warning = REVIEW_REASON_LIST[wIdx];
        }
        if (tlen >= 5) {
          const rIdx = tuple[4];
          if (rIdx !== null) {
            if (!Number.isInteger(rIdx) || rIdx < 0 || rIdx >= reasonCount) return null;
            reason = REVIEW_REASON_LIST[rIdx];
          }
          if (tlen === 6) {
            const nameFp = tuple[5];
            if (nameFp !== null && typeof nameFp !== 'string') return null;
            nameFingerprint = nameFp;
          }
        }
      }
      setOwnKey(records, uuid, {fingerprint: fp, nameFingerprint, key, warning, reason});
    }
  }

  const parsedDecisions = validateAndCloneDecisions(value.d, records);
  if (!parsedDecisions) return null;
  const {decisions, sameDecisions} = parsedDecisions;

  /** @type {Record<string, ReviewGroup>} */
  const groups = {};
  let groupMemberCount = 0;
  for (let gi = 0; gi < gLen; gi++) {
    const row = g[gi], key = groupKeys[gi];
    const collected = groupMembers[gi];
    if (collected.length < 2) return null;
    /** @type {ReviewGroup} */
    const grp = {kind: row[1], rules: row[2], risk: row[3], reason: row[4], members: collected};
    if (row.length === 5) {
      collected.sort();
    } else if (row.length === 6) {
      const ctx = row[5];
      if (!ctx || typeof ctx !== 'object' || Array.isArray(ctx)) return null;
      grp.context = clonePlain(ctx);
      collected.sort();
    } else if (row.length === 7) {
      const level = row[5], school = row[6];
      if (!Number.isInteger(level) || typeof school !== 'string') return null;
      grp.context = null;
      grp.level = level;
      grp.school = school;
      collected.sort();
    } else {
      const meta = row[7];
      if (row[5] !== null || row[6] !== null || !meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
      if (Object.hasOwn(meta, 'context')) grp.context = clonePlain(meta.context);
      if (Object.hasOwn(meta, 'level')) grp.level = meta.level;
      if (Object.hasOwn(meta, 'school')) grp.school = meta.school;
      if (Object.hasOwn(meta, 'members')) {
        const rawMembers = meta.members;
        if (!Array.isArray(rawMembers) || rawMembers.length !== collected.length) return null;
        const seen = new Set();
        const explicit = new Array(rawMembers.length);
        for (let k = 0; k < rawMembers.length; k++) {
          const id = rawMembers[k];
          if (typeof id !== 'string' || seen.has(id) || !Object.hasOwn(records, id) || records[id].key !== key) return null;
          seen.add(id);
          explicit[k] = id;
        }
        grp.members = explicit;
      } else {
        collected.sort();
      }
    }
    groupMemberCount += grp.members.length;
    if (!isValidGroupSemantics(key, grp, grp.members, sameDecisions)) return null;
    setOwnKey(groups, key, grp);
  }

  if (groupMemberCount !== recordsWithKeyCount) return null;
  /** @type {ReviewSnapshot} */
  const snapshot = {version: 1, ruleVersion: GROUP_RULE_VERSION, records, groups, decisions};
  if (value.createdAt !== undefined) snapshot.createdAt = value.createdAt;
  if (value.includeRisk !== undefined) snapshot.includeRisk = value.includeRisk;
  return snapshot;
}

/** @returns {ReviewState} */
export const emptyReview = () => ({schemaVersion: 1, revision: 0, active: null, previous: null, excluded: []});

/**
 * Encode canonical ReviewState into compact schemaVersion 2 persisted payload.
 * @param {ReviewState} state
 * @returns {PersistedReviewStateV2}
 */
export function encodeReview(state) {
  /** @type {PersistedReviewStateV2} */
  const out = {
    schemaVersion: 2,
    revision: state.revision,
    active: state.active ? encodeSnapshot(state.active) : null,
    previous: state.previous ? {
      active: state.previous.active ? encodeSnapshot(state.previous.active) : null,
      ...(state.previous.sameActive !== undefined ? {sameActive: state.previous.sameActive} : {}),
      excluded: [...state.previous.excluded]
    } : null,
    excluded: [...state.excluded]
  };
  if (state.publisherId !== undefined) out.publisherId = state.publisherId;
  if (state.publishedAt !== undefined) out.publishedAt = state.publishedAt;
  if (state.operation !== undefined) out.operation = state.operation;
  return out;
}

/**
 * @param {any} value
 * @returns {ReviewState}
 */
export function readReview(value) {
  if (value == null) return emptyReview();
  if (typeof value !== 'object' || Array.isArray(value)
      || (value.schemaVersion !== 1 && value.schemaVersion !== 2)
      || !Number.isSafeInteger(value.revision) || value.revision < 0
      || !Array.isArray(value.excluded) || value.excluded.some((/** @type {unknown} */ id) => typeof id !== 'string')) {
    throw new Error('Invalid review cache');
  }
  const decodeSnap = value.schemaVersion === 2 ? decodeCompactSnapshot : validateAndCloneSnapshot;
  /** @type {ReviewSnapshot | null} */
  let active = null;
  if (value.active !== null) {
    active = decodeSnap(value.active);
    if (!active) throw new Error('Invalid review cache');
  }
  /** @type {ReviewState['previous']} */
  let previous = null;
  if (value.previous !== null) {
    const prev = value.previous;
    if (!prev || typeof prev !== 'object' || Array.isArray(prev)
        || (prev.sameActive !== undefined && typeof prev.sameActive !== 'boolean')
        || !Array.isArray(prev.excluded) || prev.excluded.some((/** @type {unknown} */ id) => typeof id !== 'string')) {
      throw new Error('Invalid undo state');
    }
    /** @type {ReviewSnapshot | null} */
    let prevActive = null;
    if (prev.sameActive === true) {
      if (prev.active !== null || active === null) throw new Error('Invalid undo state');
    } else if (prev.active !== null) {
      prevActive = decodeSnap(prev.active);
      if (!prevActive) throw new Error('Invalid undo state');
    }
    previous = {
      active: prevActive,
      ...(prev.sameActive !== undefined ? {sameActive: prev.sameActive} : {}),
      excluded: [...prev.excluded]
    };
  }
  /** @type {ReviewState} */
  const out = {
    schemaVersion: 1,
    revision: value.revision,
    active,
    previous,
    excluded: [...value.excluded]
  };
  if (value.publisherId !== undefined) out.publisherId = value.publisherId;
  if (value.publishedAt !== undefined) out.publishedAt = value.publishedAt;
  if (value.operation !== undefined) out.operation = value.operation;
  return out;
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
