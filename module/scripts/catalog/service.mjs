// @ts-check
import {describeGroupingIndexWithOwners, updateDescribedGroupingIndex, buildDescribedGroupingCatalog, calculateDescribedGrouping, canonicalUuid, groupingDiff, GROUP_RULE_VERSION} from './identity.mjs';
import {prepareSourceEnvironment} from './source-resolution.mjs';
import {emptyReview, readReview, encodeReview, mergeReviewSnapshot, clonePlain, cloneSnapshot, snapshotsEqual, reviewStatesEqual} from './state.mjs';
import {buildNameSets, nameSetPairs, decisionEvidence, decisionCurrent, comparePair, compareRelationship, applyNameDecisions, comparisonFields, entryNameEvidence} from './name-review.mjs';
import {readRuleEvidence} from './rule-evidence.mjs';
import {ALL_CHANGES, affects} from '../changes.mjs';

/**
 * @typedef {import('../../../types/api-v1.d.ts').CanonicalUuidInput} CanonicalUuidInput
 * @typedef {import('../../../types/api-v1.d.ts').CatalogGroupEntry} CatalogGroupEntry
 * @typedef {import('../../../types/api-v1.d.ts').CatalogMemberEntry} CatalogMemberEntry
 * @typedef {import('../../../types/api-v1.d.ts').CatalogMembershipEntry} CatalogMembershipEntry
 * @typedef {import('../../../types/api-v1.d.ts').CatalogMembershipResult} CatalogMembershipResult
 * @typedef {import('../../../types/api-v1.d.ts').CatalogPreview} CatalogPreview
 * @typedef {import('../../../types/api-v1.d.ts').CatalogReadResult} CatalogReadResult
 * @typedef {import('../../../types/api-v1.d.ts').CatalogRevisions} CatalogRevisions
 * @typedef {import('../../../types/api-v1.d.ts').CatalogStatus} CatalogStatus
 * @typedef {import('../../../types/api-v1.d.ts').CatalogStatusState} CatalogStatusState
 * @typedef {import('../../../types/api-v1.d.ts').ChangeDomain} ChangeDomain
 * @typedef {import('../../../types/api-v1.d.ts').ExclusionRequest} ExclusionRequest
 * @typedef {import('../../../types/api-v1.d.ts').IdentifiedSource} IdentifiedSource
 * @typedef {import('../../../types/api-v1.d.ts').NameDecisionPreview} NameDecisionPreview
 * @typedef {import('../../../types/api-v1.d.ts').NameDecisionRequest} NameDecisionRequest
 * @typedef {import('../../../types/api-v1.d.ts').NameDecisionSummary} NameDecisionSummary
 * @typedef {import('../../../types/api-v1.d.ts').NameReviewOptions} NameReviewOptions
 * @typedef {import('../../../types/api-v1.d.ts').NameReviewSummary} NameReviewSummary
 * @typedef {import('../../../types/api-v1.d.ts').NameSetDetail} NameSetDetail
 * @typedef {import('../../../types/api-v1.d.ts').NameSetOptions} NameSetOptions
 * @typedef {import('../../../types/api-v1.d.ts').NameSetSummary} NameSetSummary
 * @typedef {import('../../../types/api-v1.d.ts').PackProviderInput} PackProviderInput
 * @typedef {import('../../../types/api-v1.d.ts').PersistedReviewStateV2} PersistedReviewStateV2
 * @typedef {import('../../../types/api-v1.d.ts').PreviewOptions} PreviewOptions
 * @typedef {import('../../../types/api-v1.d.ts').PublicationInput} PublicationInput
 * @typedef {import('../../../types/api-v1.d.ts').ReviewDecision} ReviewDecision
 * @typedef {import('../../../types/api-v1.d.ts').ReviewGroup} ReviewGroup
 * @typedef {import('../../../types/api-v1.d.ts').ReviewReason} ReviewReason
 * @typedef {import('../../../types/api-v1.d.ts').ReviewSnapshot} ReviewSnapshot
 * @typedef {import('../../../types/api-v1.d.ts').ReviewState} ReviewState
 * @typedef {import('../../../types/api-v1.d.ts').ReviewUndoState} ReviewUndoState
 * @typedef {import('../../../types/api-v1.d.ts').RuleEvidenceResult} RuleEvidenceResult
 * @typedef {import('../../../types/api-v1.d.ts').SourceEnvironment} SourceEnvironment
 * @typedef {import('../../../types/api-v1.d.ts').WhenReadyOptions} WhenReadyOptions
 * @typedef {import('../../../types/internal.d.ts').CatalogInputEnvironment} CatalogInputEnvironment
 * @typedef {import('../../../types/internal.d.ts').CatalogPreparedEnvironment} CatalogPreparedEnvironment
 * @typedef {import('../../../types/internal.d.ts').CatalogSearchResult} CatalogSearchResult
 * @typedef {import('../../../types/internal.d.ts').DescribedEntry} DescribedEntry
 * @typedef {import('../../../types/internal.d.ts').OwnerRegistry} OwnerRegistry
 * @typedef {{
 *   status: string;
 *   reason?: string;
 *   results?: readonly CatalogSearchResult[];
 *   revision?: unknown;
 *   dirty?: Set<string> | null;
 *   full?: boolean;
 * }} ServiceIndexSnapshot
 * @typedef {{
 *   index: (options?: { fresh?: boolean }) => ServiceIndexSnapshot;
 *   indexStatus?: () => { status: CatalogStatusState; reason?: string };
 *   environment: () => CatalogInputEnvironment;
 *   load: () => unknown;
 *   save: (state: PersistedReviewStateV2, meta: { revision: number; reason: string; expectedReview?: string }) => Promise<unknown>;
 *   notify?: (status: CatalogStatus & { reason: string; changes: ChangeDomain[] }) => void;
 *   canManage?: () => boolean;
 *   publication?: () => { canPublish: boolean; publishReason?: string | null; publisherId?: string | null };
 * }} CatalogServiceConfig
 * @typedef {{
 *   snapshot: ReviewSnapshot | null;
 *   options: PreviewOptions;
 *   revision: number;
 *   decision: NameDecisionPreview | null;
 *   exclusion: ExclusionComputation | null;
 * }} StoredPreview
 * @typedef {{
 *   request: ExclusionRequest;
 *   excluded: string[];
 *   members: string[];
 *   beforeMembers: string[];
 *   afterMembers: string[];
 *   restored: boolean;
 *   evidence: Array<{ uuid: string; fingerprint: string; nameFingerprint: string | null; before: string | null; after: string | null }>;
 * }} ExclusionComputation
 */

const PHYSICAL_ITEM_TYPES = new Set(['weapon', 'equipment', 'consumable', 'tool', 'loot', 'container', 'backpack']);

/**
 * @param {import('../../../types/api-v1.d.ts').PublicationRecord} r
 * @returns {import('../../../types/api-v1.d.ts').PublicationRecord}
 */
function clonePublicationRecord(r) {
  return {
    id: r.id,
    family: r.family,
    familyLabel: r.familyLabel,
    label: r.label,
    title: r.title,
    rules: r.rules,
    strictRules: r.strictRules,
    year: r.year,
    category: r.category
  };
}

/**
 * @param {IdentifiedSource | null | undefined} s
 * @returns {IdentifiedSource | null}
 */
function cloneSource(s) {
  if (!s) return null;
  const refs = s.references;
  /** @type {import('../../../types/api-v1.d.ts').SourceReference[]} */
  let references;
  if (refs.length === 0) {
    references = [];
  } else if (refs.length === 1 && refs[0].candidates.length === 1 && refs[0].record === refs[0].candidates[0]) {
    const ref = refs[0];
    const clonedRecord = clonePublicationRecord(/** @type {import('../../../types/api-v1.d.ts').PublicationRecord} */ (ref.record));
    references = [{
      record: clonedRecord,
      candidates: [clonedRecord],
      page: ref.page,
      raw: ref.raw,
      confidence: ref.confidence
    }];
  } else {
    references = new Array(refs.length);
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      const cands = ref.candidates;
      const candidates = new Array(cands.length);
      let clonedRecord = null;
      for (let j = 0; j < cands.length; j++) {
        const cloned = clonePublicationRecord(cands[j]);
        candidates[j] = cloned;
        if (cands[j] === ref.record) clonedRecord = cloned;
      }
      references[i] = {
        record: ref.record ? (clonedRecord ?? clonePublicationRecord(ref.record)) : null,
        candidates,
        page: ref.page,
        raw: ref.raw,
        confidence: ref.confidence
      };
    }
  }
  const raw = s.raw;
  /** @type {import('../../../types/api-v1.d.ts').RawSourceField[]} */
  let rawCopy;
  if (raw.length === 0) {
    rawCopy = [];
  } else if (raw.length === 1) {
    rawCopy = [{field: raw[0].field, value: raw[0].value}];
  } else {
    rawCopy = new Array(raw.length);
    for (let i = 0; i < raw.length; i++) rawCopy[i] = {field: raw[i].field, value: raw[i].value};
  }
  return {
    external: s.external,
    origin: s.origin,
    packId: s.packId,
    location: s.location,
    packageName: s.packageName,
    book: s.book,
    custom: s.custom,
    externalSource: s.externalSource,
    rules: s.rules,
    page: s.page,
    packBook: s.packBook,
    packageBook: s.packageBook,
    status: s.status,
    references,
    unresolved: s.unresolved.length ? s.unresolved.slice() : [],
    documentRules: s.documentRules,
    raw: rawCopy
  };
}

/**
 * @template T
 * @param {T} c
 * @returns {T}
 */
function cloneContext(c) {
  if (c === null || typeof c !== 'object') return c;
  if (Array.isArray(c)) {
    const out = new Array(c.length);
    for (let i = 0; i < c.length; i++) out[i] = cloneContext(c[i]);
    return /** @type {T} */ (/** @type {unknown} */ (out));
  }
  /** @type {Record<string, unknown>} */
  const out = {};
  const record = /** @type {Record<string, unknown>} */ (c);
  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue;
    const v = record[key];
    if (v === null || typeof v !== 'object') {
      out[key] = v;
    } else if (key === 'owners' && Array.isArray(v)) {
      const owners = new Array(v.length);
      for (let i = 0; i < v.length; i++) {
        const o = v[i];
        owners[i] = {type: o.type, identifier: o.identifier, classIdentifier: o.classIdentifier};
      }
      out[key] = owners;
    } else if (key === 'prerequisites' && Array.isArray(v)) {
      out[key] = [...v];
    } else {
      out[key] = clonePlain(v);
    }
  }
  return /** @type {T} */ (out);
}

/**
 * @param {DescribedEntry} entry
 * @returns {Record<string, unknown> | null}
 */
function cloneEntryContext(entry) {
  const c = entry.context;
  if (c === null) return null;
  if (!entry.externalContext && entry.groupReason !== 'origin' && entry.documentType === 'Item') {
    const type = entry.type;
    if (PHYSICAL_ITEM_TYPES.has(type)) {
      return {category: c.category, subtype: c.subtype, baseItem: c.baseItem, rarity: c.rarity, magicalBonus: c.magicalBonus};
    }
    if (type === 'subclass') {
      return {category: c.category, subtype: c.subtype, baseItem: c.baseItem, classIdentifier: c.classIdentifier};
    }
    if (type === 'feat') {
      const srcOwners = c.owners;
      const owners = new Array(srcOwners.length);
      for (let i = 0; i < srcOwners.length; i++) {
        const o = srcOwners[i];
        owners[i] = {type: o.type, identifier: o.identifier, classIdentifier: o.classIdentifier};
      }
      return {
        category: c.category, subtype: c.subtype, baseItem: c.baseItem,
        owners, level: c.level, prerequisites: c.prerequisites.slice(), requirements: c.requirements
      };
    }
    return {category: c.category, subtype: c.subtype, baseItem: c.baseItem};
  }
  return cloneContext(c);
}

/**
 * @param {NameSetSummary} set
 * @returns {NameSetSummary}
 */
function cloneNameSetSummary(set) {
  const groups = set.groups;
  const groupsCopy = new Array(groups.length);
  for (let i = 0; i < groups.length; i++) {
    groupsCopy[i] = {key: groups[i].key, members: [...groups[i].members]};
  }
  return {
    differences: [...set.differences],
    warnings: [...set.warnings],
    key: set.key,
    name: set.name,
    members: [...set.members],
    matches: [...set.matches],
    groups: groupsCopy,
    entryCount: set.entryCount,
    groupCount: set.groupCount
  };
}

export class CatalogError extends Error {
  /**
   * @param {string} code
   * @param {string} [message]
   */
  constructor(code, message = code) {
    super(message);
    this.name = 'CatalogError';
    /** @type {string} */
    this.code = code;
    /** @type {string} */
    this.source = 'truesight';
  }
}

/** World review with permission-filtered client projections. Dependencies are injected so the algorithm can be
 * tested without Foundry, Quick Insert, a search panel or any name resolver. */
export class CatalogService {
  /** @param {CatalogServiceConfig} config */
  constructor({index, indexStatus = () => ({status: 'ready'}), environment, load, save, notify = () => {}, canManage = () => true, publication = () => ({canPublish: true})}) {
    this.index = index;
    this.indexStatus = indexStatus;
    this.environment = environment;
    this.load = load;
    this.save = save;
    this.notify = notify;
    this.canManage = canManage;
    this.publication = publication;
    this.generation = 0;
    /** @type {CatalogRevisions} */
    this.revisions = {index: 0, sources: 0, names: 0, access: 0, review: 0, packs: 0};
    /** @type {Map<string, StoredPreview>} */
    this.previews = new Map();
    /** @type {Set<(() => void) & { cancel: () => void }>} */
    this.waiters = new Set();
    this.serial = 0;
    this.fullMetadataRequired = true;
    this.disposed = false;
    this.saving = false;
    /** @type {CatalogError | null} */
    this.failure = null;
    /** @type {string | undefined} */
    this.rejectedReview = undefined;
    /** @type {{ key: unknown; sources: number; environment: CatalogPreparedEnvironment; owners: OwnerRegistry; described: Map<string, DescribedEntry> } | null} */
    this.metadataCache = null;
    /** @type {{ revision: number; data: ReturnType<typeof buildDescribedGroupingCatalog> } | null} */
    this.currentCache = null;
    /** @type {{ described: Map<string, DescribedEntry>; snapshot: ReviewSnapshot | null; generation: number; previewId: string | null | undefined; keys: Map<string, DescribedEntry>; decisions: ReviewDecision[]; sets: NameSetSummary[] } | null} */
    this.nameReviewCache = null;
    /** @type {{ changes: Set<ChangeDomain>; reason?: string; deferred?: boolean; indexChanged?: boolean } | null} */
    this.pendingChange = null;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    this.changeTimer = undefined;
    /** @type {ReviewState} */
    this.state = emptyReview();
    /** @type {((id: string, records: readonly PublicationInput[]) => () => boolean) | undefined} */
    this.registerPublications = undefined;
    /** @type {((id: string) => boolean) | undefined} */
    this.unregisterPublications = undefined;
    /** @type {((id: string, provider: PackProviderInput) => () => boolean) | undefined} */
    this.registerPackProvider = undefined;
    /** @type {((id: string) => boolean) | undefined} */
    this.unregisterPackProvider = undefined;
    /** @type {(() => Promise<void>) | undefined} */
    this.start = undefined;
    /** @type {(() => void) | undefined} */
    this.destroy = undefined;
    const value=load();
    try { this.state = readReview(value); }
    catch (error) { this.rejectReview(value, error); }
  }

  /** @returns {CatalogStatus} */
  getStatus() {
    if (this.disposed) return {apiVersion: 1, status: 'unavailable', reason: 'stopped'};
    const meta = {apiVersion: /** @type {const} */ (1), ruleVersion: GROUP_RULE_VERSION, revision: this.state.revision,
      generation: this.generation, revisions: {...this.revisions}, scope: /** @type {const} */ ('world'), reviewed: Boolean(this.state.active),
      canManage: this.canManage(), ...(this.canManage() ? {...this.publication(), canUndo: Boolean(this.state.previous), includeRisk: this.state.active?.includeRisk === true} : {})};
    if (this.failure) return {...meta, status: 'failed', reason: this.failure.code, message: this.failure.message};
    try {
      const index = this.indexStatus();
      if (index.status !== 'ready') return {...meta, status: index.status, reason: index.reason};
      return {...meta, status: this.state.active ? 'ready' : 'unreviewed'};
    } catch (error) { return {...meta, status: 'failed', reason: 'index-error', message: String(error)}; }
  }

  assertManager() {
    if (!this.canManage()) throw new CatalogError('review-forbidden');
  }

  assertPublisher() {
    this.assertManager();
    const status = this.publication();
    if (!status.canPublish) throw new CatalogError(status.publishReason ?? 'review-forbidden');
  }

  /**
   * @param {unknown} value
   * @param {string} [reason]
   */
  receive(value, reason = 'review') {
    let next;
    try { next = readReview(value); }
    catch (error) {this.rejectReview(value,error); this.invalidate('invalid-review', ['identity','names','review']); return;}
    if (next.revision < this.state.revision) return;
    if (next.revision === this.state.revision) {
      if (!this.failure && reviewStatesEqual(next, this.state)) return;
      if (next.revision > 0) {
        this.rejectReview(value,new CatalogError('review-conflict'),'review-conflict');
        this.invalidate('review-conflict', ['identity','names','review']); return;
      }
    }
    this.state = next; this.failure = null; this.rejectedReview = undefined;
    this.invalidate(reason, ['review']);
  }

  /**
   * @param {unknown} value
   * @param {unknown} error
   * @param {string} [code]
   */
  rejectReview(value, error, code = 'invalid-review') {
    this.state = emptyReview();
    const rawRev = /** @type {{ revision?: unknown } | null | undefined} */ (value)?.revision;
    this.state.revision = typeof rawRev === 'number' && Number.isSafeInteger(rawRev) && rawRev >= 0
      && rawRev < Number.MAX_SAFE_INTEGER ? rawRev : 0;
    this.failure = new CatalogError(code, error instanceof Error ? error.message : String(error));
    // Retain only the compare-before-write token; never consume rejected members.
    this.rejectedReview = JSON.stringify(value);
    this.previews.clear(); this.metadataCache = this.currentCache = this.nameReviewCache = null;
  }

  /** @returns {Promise<CatalogStatus>} */
  async discardInvalidReview() {
    this.assertManager();
    this.assertPublisher();
    if (!this.failure || !['invalid-review','review-conflict'].includes(this.failure.code)) return this.getStatus();
    if (this.saving) throw new CatalogError('save-in-progress');
    this.saving = true;
    const expectedReview = this.rejectedReview, revision = this.state.revision;
    const persisted = encodeReview({...emptyReview(), revision: revision + 1});
    try {
      const saved = await this.save(persisted, {revision, reason: 'review-reset', expectedReview});
      if (this.rejectedReview === expectedReview && this.state.revision <= persisted.revision) {
        this.receive(saved ?? persisted, 'review-reset');
      }
      return this.getStatus();
    } finally { this.saving = false; }
  }

  /** @returns {CatalogStatus & { ruleVersion: number; revision: number; generation: number }} */
  assertReadable() {
    const status = this.getStatus();
    if (!['ready', 'unreviewed'].includes(status.status)) throw new CatalogError(status.reason ?? status.status, status.message ?? status.reason ?? status.status);
    return /** @type {CatalogStatus & { ruleVersion: number; revision: number; generation: number }} */ (status);
  }

  /**
   * @param {WhenReadyOptions} [options]
   * @returns {Promise<CatalogStatus>}
   */
  whenReady({timeout = 60000} = {}) {
    const status = this.getStatus();
    if (['ready', 'unreviewed'].includes(status.status)) return Promise.resolve(status);
    if (status.status !== 'not-ready') return Promise.reject(new CatalogError(status.reason ?? status.status, status.message));
    return new Promise((resolve, reject) => {
      /** @type {ReturnType<typeof setTimeout>} */
      let timer;
      const check = Object.assign(() => {
        const next = this.getStatus();
        if (next.status === 'not-ready') return;
        clearTimeout(timer); this.waiters.delete(check);
        if (['ready', 'unreviewed'].includes(next.status)) resolve(next);
        else reject(new CatalogError(next.reason ?? next.status, next.message));
      }, {
        cancel: () => { clearTimeout(timer); reject(new CatalogError('stopped')); }
      });
      timer = setTimeout(() => {
        this.waiters.delete(check);
        reject(new CatalogError('index-timeout', 'Quick Insert index did not become ready'));
      }, timeout);
      this.waiters.add(check);
    });
  }

  /**
   * @param {string} [reason]
   * @param {readonly ChangeDomain[]} [changes]
   * @param {{ defer?: boolean; packs?: boolean; index?: boolean; affectsNames?: boolean; incremental?: boolean }} [options]
   */
  invalidate(reason = 'index', changes = ALL_CHANGES, {defer = false, packs = true, index = true, affectsNames = true, incremental = false} = {}) {
    if (this.disposed || !changes.length) return;
    /** @type {Set<ChangeDomain>} */
    const domains = new Set(changes);
    // Names corroborate identity in risk previews, including candidates which
    // have not yet joined any applied group. Ordinary renames keep previews.
    if (index && domains.has('names')) {
      let needsIdentity = false;
      if (this.state.active) {
        if (this.state.active.decisions.length > 0) needsIdentity = true;
        else {
          for (const key in this.state.active.groups) {
            if (Object.hasOwn(this.state.active.groups, key) && this.state.active.groups[key].risk) {
              needsIdentity = true;
              break;
            }
          }
        }
      }
      if (!needsIdentity) {
        for (const p of this.previews.values()) {
          if (p.options.includeRisk || p.decision) { needsIdentity = true; break; }
        }
      }
      if (needsIdentity) domains.add('identity');
    }
    if (domains.has('sources')) domains.add('identity');
    if (domains.has('access') || domains.has('review') || domains.has('sources') || (domains.has('identity') && affectsNames)) domains.add('names');
    this.generation++;
    for (const domain of /** @type {const} */ (['sources', 'access', 'review'])) if (changes.includes(domain)) this.revisions[domain]++;
    if (changes.includes('names') || (domains.has('names') && domains.has('identity') && affectsNames)) this.revisions.names++;
    if (packs && ['identity', 'names', 'access', 'sources'].some(domain => domains.has(/** @type {ChangeDomain} */ (domain)))) this.revisions.packs++;
    const indexChanged = index && ['identity', 'names', 'access', 'display'].some(domain => changes.includes(/** @type {ChangeDomain} */ (domain)));
    if (indexChanged) {
      this.revisions.index++;
      if (!incremental) this.fullMetadataRequired = true;
    }
    if (indexChanged || domains.has('sources') || domains.has('review') || domains.has('access')) {
      this.currentCache = this.nameReviewCache = null;
    }
    if (affects({changes: [...domains]}, ['identity', 'access', 'review'])) this.previews.clear();
    const pending = this.pendingChange ?? {changes: new Set()};
    for (const domain of domains) pending.changes.add(domain);
    pending.reason = reason;
    pending.deferred ||= defer;
    pending.indexChanged ||= indexChanged;
    this.pendingChange = pending;
    clearTimeout(this.changeTimer);
    if (defer) this.changeTimer = setTimeout(() => this.publishChange(), 0);
    else this.publishChange();
  }

  publishChange() {
    const pending = this.pendingChange;
    if (!pending) return;
    this.pendingChange = null;
    // QI document hooks may run after ours. Drop any index captured during hook
    // dispatch once more before notifying consumers at the settled boundary.
    if (pending.deferred && pending.indexChanged) this.revisions.index++;
    for (const check of this.waiters) check();
    // Events contain no UUIDs, names, source evidence or cached members.
    this.notify({...this.getStatus(), reason: pending.reason ?? 'index', changes: [...pending.changes]});
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.changeTimer); this.pendingChange = null;
    for (const check of this.waiters) check.cancel();
    this.waiters.clear(); this.previews.clear(); this.metadataCache = this.currentCache = this.nameReviewCache = null;
  }

  /**
   * @param {{ fresh?: boolean; withCatalog?: boolean }} [options]
   * @returns {{
   *   status: CatalogStatus & { ruleVersion: number; revision: number; generation: number };
   *   results: readonly CatalogSearchResult[];
   *   environment: CatalogPreparedEnvironment;
   *   described: Map<string, DescribedEntry>;
   *   data: ReturnType<typeof buildDescribedGroupingCatalog> | null;
   * }}
   */
  current({fresh = false, withCatalog = true} = {}) {
    const status = this.assertReadable();
    const index = this.index({fresh});
    const results = index.results ?? [];
    let metadata = this.metadataCache;
    // Injected sources without a revision are deliberately uncached. Runtime
    // revisions change on metadata, index replacement and visible projection.
    if (!metadata || index.revision === undefined || metadata.key !== index.revision || metadata.sources !== this.revisions.sources) {
      if (!fresh && metadata && index.revision !== undefined && metadata.sources === this.revisions.sources
        && !this.fullMetadataRequired && !index.full && index.dirty instanceof Set) {
        const updated = updateDescribedGroupingIndex(metadata.described, metadata.owners, results, metadata.environment, index.dirty);
        metadata = {key: index.revision, sources: this.revisions.sources, environment: updated.environment,
          owners: updated.owners, described: updated.entries};
      } else {
        const environment = /** @type {CatalogPreparedEnvironment} */ (prepareSourceEnvironment(this.environment()));
        const built = describeGroupingIndexWithOwners(results, environment);
        metadata = {key: index.revision, sources: this.revisions.sources, environment: built.environment,
          owners: built.owners, described: built.entries};
      }
      this.metadataCache = metadata;
      this.fullMetadataRequired = false;
      this.currentCache = null;
    }
    const {environment, described} = metadata;
    let data = null;
    if (withCatalog) {
      if (!this.currentCache || this.currentCache.revision !== this.state.revision) {
        this.currentCache = {revision: this.state.revision,
          data: buildDescribedGroupingCatalog(described, this.state.active, {excluded: this.state.excluded})};
      }
      data = this.currentCache.data;
    }
    return {status, results, environment, described, data};
  }

  /**
   * @param {readonly CanonicalUuidInput[] | null} [uuids]
   * @returns {CatalogReadResult}
   */
  read(uuids) {
    const {status, data} = this.current();
    if (!data) throw new CatalogError('not-ready');
    const wanted = uuids ? new Set(uuids.map(uuid => canonicalUuid(uuid))) : null;
    /** @type {Map<string, CatalogMemberEntry>} */
    const entries = new Map();
    /** @type {Map<string, CatalogGroupEntry>} */
    const groups = new Map();
    const activeGroups = this.state.active?.groups;
    const groupMemberIds = data.groupMemberIds;
    // Construct a public DTO, never return a Quick Insert item, document,
    // search-result wrapper or the underlying persisted snapshot.
    /** @param {DescribedEntry} entry */
    const addEntry = entry => {
      const key = entry.key;
      const group = key && activeGroups ? activeGroups[key] : undefined;
      const names = entry.names;
      const tags = entry.tags;
      const img = entry.img !== undefined ? entry.img : (typeof entry.result.item.img === 'string' ? entry.result.item.img : null);
      entries.set(entry.uuid, {
        uuid: entry.uuid, documentType: entry.documentType, key, type: entry.subType ?? entry.result.item.subType ?? '',
        img,
        kind: entry.kind ?? 'document', rules: entry.rules, warning: entry.warning, risk: entry.risk,
        status: entry.status ?? (key ? 'member' : entry.warning === 'identity' ? 'invalidated'
          : (entry.warning === 'edition' || entry.warning === 'source' || entry.warning === 'spell' || entry.warning === 'context-conflict') ? 'conflict'
          : entry.reason === 'awaiting-review' ? 'pending' : 'independent'),
        names: names.length === 1 ? [names[0]] : names.length === 2 ? [names[0], names[1]] : names.slice(),
        tags: tags.length === 0 ? [] : tags.length === 1 ? [tags[0]] : tags.slice(),
        srd: entry.srd,
        reason: entry.effectiveReason !== undefined ? entry.effectiveReason : (group?.reason ?? entry.reason),
        evidence: {identifier: entry.id, level: entry.level, school: entry.school,
          context: cloneEntryContext(entry),
          source: cloneSource(entry.source),
          provider: entry.trace ? clonePlain(entry.trace) : null}
      });
      if (key && group && !groups.has(key)) {
        let memberIds = groupMemberIds?.get(key);
        if (memberIds) {
          memberIds = memberIds.slice();
        } else {
          const members = data.groups.get(key) ?? [];
          memberIds = new Array(members.length);
          for (let i = 0; i < members.length; i++) memberIds[i] = members[i].uuid;
        }
        groups.set(key, {
          key, kind: entry.kind ?? 'document', rules: entry.rules, reason: group.reason,
          risk: entry.risk, members: memberIds
        });
      }
    };
    if (wanted && wanted.size < data.entries.size) {
      for (const uuid of wanted) {
        const entry = data.entries.get(uuid);
        if (entry) addEntry(entry);
        else entries.set(uuid, {uuid, key: null, status: 'not-indexed', warning: null, reason: 'outside-index'});
      }
    } else {
      for (const entry of data.entries.values()) if (!wanted || wanted.has(entry.uuid)) addEntry(entry);
      // Callers may query visible non-indexed items. These stay independent;
      // absence is not an index/API failure and never implies an approved link.
      for (const uuid of wanted ?? []) if (!entries.has(uuid)) entries.set(uuid,
        {uuid, key: null, status: 'not-indexed', warning: null, reason: 'outside-index'});
    }
    const statusCopy = {...status, ...(status.revisions ? {revisions: {...status.revisions}} : {})};
    let excludedCount;
    if (this.canManage()) {
      let count = 0;
      for (let i = 0; i < this.state.excluded.length; i++) if (data.entries.has(this.state.excluded[i])) count++;
      excludedCount = count;
    }
    return {...statusCopy, changed: data.changed, ...(excludedCount !== undefined ? {excludedCount} : {}), entries, groups};
  }

  /**
   * @param {readonly CanonicalUuidInput[] | null} [uuids]
   * @returns {CatalogMembershipResult}
   */
  readMembership(uuids) {
    const {status, data} = this.current();
    if (!data) throw new CatalogError('not-ready');
    /** @type {Map<string, CatalogMembershipEntry>} */
    const entries = new Map();
    if (uuids) {
      for (let i = 0; i < uuids.length; i++) {
        const uuid = canonicalUuid(uuids[i]);
        const entry = data.entries.get(uuid);
        entries.set(uuid, entry ? {key: entry.key, rules: entry.rules} : {key: null, rules: null});
      }
    } else {
      for (const [uuid, entry] of data.entries) entries.set(uuid, {key: entry.key, rules: entry.rules});
    }
    return {apiVersion: status.apiVersion, status: status.status, entries};
  }

  /**
   * @param {CanonicalUuidInput} uuid
   * @returns {CatalogMemberEntry | undefined}
   */
  getMember(uuid) { return this.read([uuid]).entries.get(canonicalUuid(uuid)); }

  /**
   * @param {string | null | undefined} previewId
   */
  nameReviewContext(previewId) {
    this.assertManager();
    const current=this.current();
    const preview=previewId==null?null:this.previews.get(previewId);
    if(previewId!=null&&(!preview||preview.revision!==this.state.revision))throw new CatalogError('preview-stale');
    const snapshot=preview?.snapshot??this.state.active;
    let cache=this.nameReviewCache;
    if(!cache||cache.described!==current.described||cache.snapshot!==snapshot||cache.generation!==this.generation||cache.previewId!==previewId) {
      const data=preview?buildDescribedGroupingCatalog(current.described,snapshot,{excluded:preview.exclusion?.excluded??this.state.excluded}):current.data;
      if(!data)throw new CatalogError('not-ready');
      const decisions = snapshot?.decisions ?? [];
      cache={described:current.described,snapshot,generation:this.generation,previewId,keys:data.entries,decisions,
        sets:buildNameSets(current.described,data.entries,decisions)};
      this.nameReviewCache=cache;
    }
    return {...current,keys:cache.keys,decisions:cache.decisions,sets:cache.sets};
  }

  /**
   * @param {NameReviewOptions} [options]
   * @returns {NameReviewSummary}
   */
  readNameReview({previewId}={}) {
    const {sets}=this.nameReviewContext(previewId);
    const uniqueEntries = new Set();
    const copiedSets = new Array(sets.length);
    for (let i = 0; i < sets.length; i++) {
      const set = sets[i];
      copiedSets[i] = cloneNameSetSummary(set);
      for (let j = 0; j < set.members.length; j++) uniqueEntries.add(set.members[j]);
    }
    return {sets: copiedSets, count: copiedSets.length, entries: uniqueEntries.size, previewId: previewId ?? null};
  }

  /**
   * @param {string} key
   * @param {NameSetOptions} [options]
   * @returns {NameSetDetail}
   */
  readNameSet(key,{previewId,offset=0,limit=25}={}) {
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>100)throw new CatalogError('invalid-options');
    const {sets,described,keys,decisions}=this.nameReviewContext(previewId),set=sets.find(s=>s.key===key);
    if(!set)throw new CatalogError('name-set-unavailable');
    /** @type {NameSetDetail['evidence']} */
    const evidence = {};
    for (let i = 0; i < set.members.length; i++) {
      const id = set.members[i];
      const e = /** @type {DescribedEntry} */ (described.get(id));
      evidence[id] = {names: clonePlain(entryNameEvidence(e)), fields: comparisonFields(e), warning: e.warning};
    }
    return {...cloneNameSetSummary(set), ...clonePlain(nameSetPairs(set,described,keys,decisions,{offset,limit})), evidence};
  }

  /**
   * @param {readonly string[]} uuids
   * @returns {Promise<RuleEvidenceResult[]>}
   */
  async loadRuleEvidence(uuids) {
    this.assertManager();
    if(!Array.isArray(uuids)||!uuids.length||uuids.length>50||uuids.some(id=>typeof id!=='string'))throw new CatalogError('invalid-options');
    const ids=[...new Set(uuids.map(canonicalUuid))],before=this.current(),generation=this.generation;
    if(ids.some(id=>!before.described.has(id)))throw new CatalogError('name-set-unavailable');
    const results=await Promise.all(ids.map(async id=>{
      try{
        const entry = /** @type {DescribedEntry} */ (before.described.get(id));
        return await readRuleEvidence(entry,before.environment,before.described);
      }
      catch{return /** @type {RuleEvidenceResult} */ ({uuid:id,status:'unavailable'});}
    }));
    this.assertManager();
    const after=this.current();
    const evidenceIds=new Set([...ids,...results.flatMap(result=>(result.progressions??[]).map(p=>p.uuid))]);
    if(generation!==this.generation||[...evidenceIds].some(id=>!after.described.has(id)||after.described.get(id)?.fingerprint!==before.described.get(id)?.fingerprint))throw new CatalogError('preview-stale');
    return structuredClone(results);
  }

  /** @returns {NameDecisionSummary[]} */
  readNameDecisions() {
    this.assertManager();
    const {described}=this.current();
    return (this.state.active?.decisions??[]).filter(d=>d.members.every(id=>described.has(id)))
      .map(d=>({key:d.key,kind:d.kind,reason:d.reason,members:[...d.members],sides:d.sides?[[...d.sides[0]],[...d.sides[1]]]:null,current:decisionCurrent(d,described)}));
  }

  /**
   * @param {{ kind: 'revoke'; key: string }} request
   * @param {{ fresh?: boolean }} [options]
   * @returns {ReviewSnapshot}
   */
  makeNameRevocation(request,{fresh=false}={}) {
    if(Object.keys(request).some(k=>!['kind','key'].includes(k))||typeof request.key!=='string')throw new CatalogError('invalid-decision');
    const {described}=this.current({fresh});
    if(!this.state.active)throw new CatalogError('name-set-unavailable');
    const snapshot=cloneSnapshot(this.state.active);
    const decision=snapshot.decisions.find(d=>d.key===request.key);
    if(!decision||decision.members.some(id=>!described.has(id)))throw new CatalogError('name-set-unavailable');
    snapshot.decisions=snapshot.decisions.filter(d=>d.key!==request.key);
    const group=snapshot.groups[request.key];
    if(group){for(const id of group.members){snapshot.records[id].key=null;snapshot.records[id].reason=snapshot.records[id].warning??'awaiting-review';}delete snapshot.groups[request.key];}
    return snapshot;
  }

  /**
   * @param {NameDecisionRequest} request
   * @param {{ fresh?: boolean }} [options]
   * @returns {ReviewSnapshot}
   */
  makeNameDecision(request,{fresh=false}={}) {
    this.assertManager();
    if(request?.kind==='revoke')return this.makeNameRevocation(request,{fresh});
    if(!request||typeof request!=='object'||Object.keys(request).some(k=>!['left','right','kind','reason'].includes(k))
      ||!['same','different'].includes(request.kind)||typeof request.left!=='string'||typeof request.right!=='string'||request.left===request.right
      ||typeof request.reason!=='string'||!request.reason.trim()||request.reason.length>1000)throw new CatalogError('invalid-decision');
    const {described,data}=this.current({fresh});
    if(!data)throw new CatalogError('not-ready');
    const left=described.get(request.left),right=described.get(request.right);
    if(!left||!right||!entryNameEvidence(left).some(a=>entryNameEvidence(right).some(b=>a.key===b.key)))throw new CatalogError('name-set-unavailable');
    if(data.entries.get(left.uuid)?.key&&data.entries.get(left.uuid)?.key===data.entries.get(right.uuid)?.key)throw new CatalogError('already-grouped');
    const decisions=(this.state.active?.decisions??[]).filter(d=>decisionCurrent(d,described));
    /** @param {string} id @returns {string[]} */
    const expand=id=>{
      const key=data.entries.get(id)?.key,group=key&&this.state.active?.groups[key];
      if(group){if(group.members.some(uuid=>!described.has(uuid)||data.entries.get(uuid)?.key!==key))throw new CatalogError('incomplete-group');return [...group.members].sort();}
      return [id];
    };
    /** @type {[string[], string[]]} */
    const sides=[expand(left.uuid),expand(right.uuid)];
    const members=[...new Set(sides.flat())].sort();
    if(members.length>500)throw new CatalogError('decision-size');
    if(request.kind==='same') {
      if(members.some(id=>this.state.excluded.includes(id)))throw new CatalogError('excluded-decision');
      for(let i=0;i<members.length;i++)for(let j=i+1;j<members.length;j++) {
        const leftMember = /** @type {DescribedEntry} */ (described.get(members[i]));
        const rightMember = /** @type {DescribedEntry} */ (described.get(members[j]));
        const pair=compareRelationship(leftMember,rightMember,{decisions});
        if(pair.status==='separate')throw new CatalogError('separation-conflict');
      }
    }
    const evidence=Object.fromEntries(members.map(id=>[id,decisionEvidence(/** @type {DescribedEntry} */ (described.get(id)))]));
    if(Object.values(evidence).some(value=>value.length>12000))throw new CatalogError('decision-size');
    /** @type {ReviewSnapshot} */
    let snapshot;
    if(this.state.active)snapshot=cloneSnapshot(this.state.active);
    else {
      snapshot=calculateDescribedGrouping(described,{excluded:this.state.excluded});snapshot.groups=Object.create(null);
      for(const uuid in snapshot.records){
        if(!Object.hasOwn(snapshot.records,uuid))continue;
        const record=snapshot.records[uuid];
        record.key=null;record.reason=record.warning??'awaiting-review';
      }
    }
    for(const id of members){const entry=/** @type {DescribedEntry} */ (described.get(id));if(!snapshot.records[id])snapshot.records[id]={fingerprint:entry.fingerprint,nameFingerprint:null,key:null,warning:entry.warning,reason:entry.warning??'awaiting-review'};}
    // Preserve unobserved decisions, replace only the exact pair or same-group
    // decisions wholly absorbed by this explicitly previewed merge.
    const kept=(snapshot.decisions??[]).filter(d=>{
      if(request.kind!==d.kind)return true;
      if(d.kind==='same')return !d.members.every(id=>members.includes(id));
      const dSides = d.sides;
      if (!dSides) return true;
      /** @param {boolean} reverse */
      const covered=reverse=>dSides.every((side,index)=>side.every(id=>sides[reverse?1-index:index].includes(id)));
      return !covered(false)&&!covered(true);
    });
    /** @type {ReviewDecision} */
    const decision={key:`reviewed-name:${this.state.revision+1}`,kind:request.kind,members,sides:request.kind==='different'?sides:null,evidence,reason:request.reason.trim()};
    if(kept.length>=10000)throw new CatalogError('decision-size');
    return applyNameDecisions(snapshot,described,[...kept,decision],this.state.excluded);
  }

  /**
   * @param {NameDecisionRequest} request
   * @returns {CatalogPreview}
   */
  previewNameDecision(request) {
    const snapshot=this.makeNameDecision(request);
    const decision=/** @type {ReviewDecision} */ (request.kind==='revoke'?this.state.active?.decisions.find(d=>d.key===request.key):snapshot.decisions.at(-1));
    const {described}=this.current();
    const [left,right]=request.kind==='revoke'?decision.members:[request.left,request.right];
    const leftEntry = /** @type {DescribedEntry} */ (described.get(left));
    const rightEntry = /** @type {DescribedEntry} */ (described.get(right));
    const clues=[{left,right,...comparePair(leftEntry,rightEntry)}];
    const entries=decision.members.map(uuid=>{
      const entry = /** @type {DescribedEntry} */ (described.get(uuid));
      return {uuid,fields:comparisonFields(entry),warning:entry.warning};
    });
    const fields=Object.keys(entries[0].fields).filter(field=>new Set(entries.map(e=>JSON.stringify(e.fields[field]))).size>1);
    return this.storePreview(snapshot,{}, {request:clonePlain(request),members:decision.members,sides:decision.sides?[[...decision.sides[0]],[...decision.sides[1]]]:null,
      reason:decision.reason,clues,comparison:{fields,entries}});
  }

  /**
   * @param {PreviewOptions} [options]
   * @param {{ fresh?: boolean }} [mode]
   * @returns {ReviewSnapshot}
   */
  makeSnapshot({includeRisk = false} = {}, {fresh = false} = {}) {
    const {described} = this.current({fresh, withCatalog: false});
    const snapshot = mergeReviewSnapshot(
      this.state.active,
      calculateDescribedGrouping(described, {excluded: this.state.excluded}, {includeRisk}),
      {mutateCalculated: true}
    );
    return applyNameDecisions(snapshot, described, this.state.active?.decisions ?? [], this.state.excluded);
  }

  /**
   * @param {PreviewOptions} [options]
   * @returns {CatalogPreview}
   */
  preview(options = {}) {
    this.assertManager();
    if (!options || typeof options!=='object' || Array.isArray(options) || Object.keys(options).some(key=>key!=='includeRisk')
      || (options.includeRisk!==undefined&&typeof options.includeRisk!=='boolean')) throw new CatalogError('invalid-options');
    const snapshot = this.makeSnapshot(options);
    return this.storePreview(snapshot,options);
  }

  // Exclusion quarantines a UUID from grouping; it does not assert a pairwise difference.
  /**
   * @param {ExclusionRequest} request
   * @param {{ fresh?: boolean }} [options]
   * @returns {ExclusionComputation}
   */
  makeExclusion(request, {fresh = false} = {}) {
    this.assertManager();
    if (!request || typeof request !== 'object' || Array.isArray(request)
      || Object.keys(request).some(key => !['uuid', 'excluded'].includes(key))
      || typeof request.uuid !== 'string' || !request.uuid.trim() || typeof request.excluded !== 'boolean') {
      throw new CatalogError('invalid-options');
    }
    const uuid = canonicalUuid(request.uuid);
    const {described, data} = this.current({fresh});
    if (!data) throw new CatalogError('not-ready');
    const entry = data.entries.get(uuid);
    if (!entry) throw new CatalogError('outside-index');
    if (request.excluded ? !entry.key : !this.state.excluded.includes(uuid)) {
      throw new CatalogError(request.excluded ? 'not-a-member' : 'not-excluded');
    }
    const excluded = request.excluded ? [...new Set([...this.state.excluded, uuid])]
      : this.state.excluded.filter(id => id !== uuid);
    const after = buildDescribedGroupingCatalog(described, this.state.active, {excluded});
    const beforeKey = entry.key, afterKey = after.entries.get(uuid)?.key ?? null;
    const beforeMembers = beforeKey ? (data.groups.get(beforeKey) ?? []).map(e => e.uuid) : [uuid];
    const afterMembers = afterKey ? (after.groups.get(afterKey) ?? []).map(e => e.uuid) : [uuid];
    for (const key of new Set([beforeKey, afterKey].filter(/** @returns {k is string} */ k => Boolean(k)))) {
      if (this.state.active?.groups[key]?.members.some(id => !described.has(id))) throw new CatalogError('incomplete-group');
    }
    const members = [...new Set([...beforeMembers, ...afterMembers])].sort();
    const evidence = members.map(id => {
      const e = /** @type {DescribedEntry} */ (described.get(id));
      return {uuid: id, fingerprint: e.fingerprint, nameFingerprint: e.nameFingerprint,
        before: data.entries.get(id)?.key ?? null, after: after.entries.get(id)?.key ?? null};
    });
    return {request: {uuid, excluded: request.excluded}, excluded, members, beforeMembers, afterMembers,
      restored: !request.excluded && Boolean(afterKey), evidence};
  }

  /**
   * @param {ExclusionRequest} request
   * @returns {CatalogPreview}
   */
  previewExclusion(request) {
    const exclusion = this.makeExclusion(request);
    return this.storePreview(this.state.active ? cloneSnapshot(this.state.active) : null, {}, null, exclusion);
  }

  /**
   * @param {ReviewSnapshot | null} snapshot
   * @param {readonly string[]} excluded
   * @returns {{ records: Record<string, { key: string | null; reason: ReviewReason | string | null }>; groups: Record<string, { members: string[]; risk?: 'implementation' | null }> }}
   */
  effectiveSnapshot(snapshot, excluded) {
    const {described} = this.current();
    const data = buildDescribedGroupingCatalog(described, snapshot, {excluded});
    /** @type {Record<string, { key: string | null; reason: ReviewReason | string | null }>} */
    const records = {};
    for (const [id, e] of data.entries) records[id] = {key: e.key, reason: e.reason};
    /** @type {Record<string, any>} */
    const groups = {};
    for (const [key, entries] of data.groups) {
      const memberIds = new Array(entries.length);
      for (let i = 0; i < entries.length; i++) memberIds[i] = entries[i].uuid;
      groups[key] = {...snapshot?.groups[key], members: memberIds};
    }
    return {records, groups};
  }

  /**
   * @param {ReviewSnapshot | null} snapshot
   * @param {PreviewOptions} options
   * @param {NameDecisionPreview | null} [decision]
   * @param {ExclusionComputation | null} [exclusion]
   * @returns {CatalogPreview}
   */
  storePreview(snapshot,options,decision=null,exclusion=null) {
    const id = String(++this.serial);
    // Only a bounded set of open previews lives in memory.
    if (this.previews.size >= 8) {
      const oldest = this.previews.keys().next().value;
      if (oldest !== undefined) this.previews.delete(oldest);
    }
    this.previews.set(id, {snapshot, options: {...options}, revision: this.state.revision, decision, exclusion});
    const results = this.current().results;
    /** @type {Map<string, string | undefined>} */
    const names = new Map();
    for (let i = 0; i < results.length; i++) {
      const item = results[i].item;
      names.set(canonicalUuid(item), item.name);
    }
    const projected = exclusion ? this.effectiveSnapshot(snapshot, exclusion.excluded) : snapshot;
    const before = exclusion ? this.effectiveSnapshot(this.state.active, this.state.excluded) : this.state.active;
    let retained = 0;
    const snapRecords = snapshot?.records;
    if (snapRecords) {
      for (const uuid in snapRecords) if (Object.hasOwn(snapRecords, uuid) && !names.has(uuid)) retained++;
    }
    /** @type {CatalogPreview['groups']} */
    const groups = [];
    const projGroups = projected?.groups ?? {};
    for (const key in projGroups) {
      if (!Object.hasOwn(projGroups, key)) continue;
      const group = /** @type {ReviewGroup} */ (projGroups[key]);
      const memberObjs = new Array(group.members.length);
      for (let i = 0; i < group.members.length; i++) {
        const uuid = group.members[i];
        memberObjs[i] = {uuid, name: names.get(uuid)};
      }
      groups.push({key, ...group, members: memberObjs});
    }
    /** @type {CatalogPreview['independent']} */
    const independent = [];
    const projRecords = projected?.records ?? {};
    for (const uuid in projRecords) {
      if (!Object.hasOwn(projRecords, uuid)) continue;
      const record = projRecords[uuid];
      if (!record.key) independent.push({uuid, name: names.get(uuid), reason: /** @type {ReviewReason | null} */ (record.reason)});
    }
    const status = /** @type {CatalogStatus & { ruleVersion: number; revision: number; generation: number }} */ (this.getStatus());
    return {
      id, ...status,
      decision: decision ? clonePlain(decision) : null,
      exclusion: exclusion ? {
        request: {...exclusion.request},
        members: [...exclusion.members],
        beforeMembers: [...exclusion.beforeMembers],
        afterMembers: [...exclusion.afterMembers],
        restored: exclusion.restored
      } : null,
      retained,
      diff: groupingDiff(before, projected ?? {records: {}, groups: {}}),
      groups,
      independent
    };
  }

  /**
   * @param {ReviewSnapshot | null} active
   * @param {readonly string[]} excluded
   * @param {ReviewUndoState | null | undefined} previous
   * @param {string} [reason]
   * @returns {Promise<CatalogStatus>}
   */
  async commit(active, excluded, previous, reason = 'review') {
    this.assertPublisher();
    if (this.saving) throw new CatalogError('save-in-progress');
    this.saving = true;
    try {
      const revision = this.state.revision;
      let resolvedPrevious = previous;
      if (resolvedPrevious === undefined) {
        const same = this.state.active !== null && active !== null && (
          active === this.state.active
          || (active.includeRisk === this.state.active.includeRisk
            && active.version === this.state.active.version
            && active.ruleVersion === this.state.active.ruleVersion
            && snapshotsEqual(active, this.state.active))
        );
        resolvedPrevious = same
          ? {active: null, sameActive: true, excluded: this.state.excluded}
          : {active: this.state.active, excluded: this.state.excluded};
      }
      const encoded = encodeReview({
        schemaVersion: 2,
        revision: revision + 1,
        active,
        excluded: [...new Set(excluded)],
        previous: resolvedPrevious
      });
      const next = readReview(encoded);
      const saved = await this.save(encoded, {revision, reason});
      // Runtime onChange may already have installed the committed value.
      // Never restore a stale asynchronous completion over a later revision.
      if (saved == null) {
        if (this.state.revision === next.revision && !this.failure && reviewStatesEqual(next, this.state)) {
          return this.getStatus();
        }
        if (this.state.revision <= next.revision) {
          if (this.state.revision === next.revision && next.revision > 0) {
            this.rejectReview(encoded, new CatalogError('review-conflict'), 'review-conflict');
            this.invalidate('review-conflict', ['identity', 'names', 'review']);
          } else {
            this.state = next;
            this.failure = null;
            this.rejectedReview = undefined;
            this.invalidate(reason, ['review']);
          }
        }
        return this.getStatus();
      }
      if (this.state.revision <= next.revision) this.receive(saved, reason);
      return this.getStatus();
    } finally { this.saving = false; }
  }

  /**
   * @param {string} id
   * @returns {Promise<CatalogStatus>}
   */
  async apply(id) {
    this.assertPublisher();
    this.assertReadable();
    const preview = this.previews.get(id);
    if (preview?.exclusion) {
      let expected;
      if (preview.revision === this.state.revision) {
        try { expected = this.makeExclusion(preview.exclusion.request, {fresh:true}); }
        catch (error) { if (!(error instanceof CatalogError)) throw error; }
      }
      if (!expected || JSON.stringify(expected) !== JSON.stringify(preview.exclusion)) throw new CatalogError('preview-stale');
      return this.commit(this.state.active, expected.excluded, undefined, expected.request.excluded ? 'exclude' : 'restore');
    }
    let expected;
    if(preview&&preview.revision===this.state.revision) {
      try {expected=preview.decision?this.makeNameDecision(preview.decision.request,{fresh:true}):this.makeSnapshot(preview.options,{fresh:true});}
      catch(error) {if(!preview.decision||!(error instanceof CatalogError))throw error;throw new CatalogError('preview-stale');}
    }
    if (!preview || preview.revision !== this.state.revision || !expected || !snapshotsEqual(expected, preview.snapshot)) {
      throw new CatalogError('preview-stale', 'The index or review changed; preview again');
    }
    return this.commit(preview.snapshot, this.state.excluded, undefined, 'apply');
  }

  /** @returns {Promise<CatalogStatus>} */
  async undo() {
    this.assertPublisher();
    this.assertReadable();
    if (!this.state.previous) return this.getStatus();
    const nextActive = this.state.previous.sameActive ? this.state.active : this.state.previous.active;
    return this.commit(nextActive, this.state.previous.excluded, null, 'undo');
  }

}
