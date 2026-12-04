// @ts-check
import {createRefreshQueue} from './names/refresh.mjs';
import {createPlutoniumCnProvider} from './providers/plutonium-cn.mjs';
import {createPublisher} from './catalog/publisher.mjs';
import {CatalogService, CatalogError} from './catalog/service.mjs';
import {GROUP_INDEX_FIELDS, canonicalUuid} from './catalog/identity.mjs';
import {classifyChange, isLocalDocumentChange, isEmbeddedActorItem, isTokenDocument, INDEXED_DOCUMENT_TYPES} from './changes.mjs';

/**
 * @typedef {import('../../types/api-v1.d.ts').CatalogStatus} CatalogStatus
 * @typedef {import('../../types/api-v1.d.ts').CatalogStatusState} CatalogStatusState
 * @typedef {import('../../types/api-v1.d.ts').ChangeDomain} ChangeDomain
 * @typedef {import('../../types/api-v1.d.ts').LookupCollection<import('../../types/api-v1.d.ts').VirtualPackLike>} VirtualPackCollection
 * @typedef {import('../../types/api-v1.d.ts').PackProviderInput} PackProviderInput
 * @typedef {import('../../types/api-v1.d.ts').PublicationInput} PublicationInput
 * @typedef {import('../../types/api-v1.d.ts').PersistedReviewStateV2} PersistedReviewStateV2
 * @typedef {import('../../types/api-v1.d.ts').VirtualPackLike} VirtualPackLike
 * @typedef {import('../../types/foundry.d.ts').ParserGlobal} ParserGlobal
 * @typedef {import('../../types/foundry.d.ts').PersistedReviewSetting} PersistedReviewSetting
 * @typedef {import('../../types/foundry.d.ts').PlutoniumDataLoader} PlutoniumDataLoader
 * @typedef {import('../../types/foundry.d.ts').PlutoniumDataUtil} PlutoniumDataUtil
 * @typedef {import('../../types/foundry.d.ts').PlutoniumUrlUtil} PlutoniumUrlUtil
 * @typedef {import('../../types/foundry.d.ts').QuickInsertGlobal} QuickInsertGlobal
 * @typedef {import('../../types/foundry.d.ts').QuickInsertSearchResult} QuickInsertSearchResult
 * @typedef {import('../../types/foundry.d.ts').TruesightChangedPayload} TruesightChangedPayload
 * @typedef {import('../../types/internal.d.ts').CatalogIndexPack} CatalogIndexPack
 * @typedef {import('../../types/internal.d.ts').CatalogInputEnvironment} CatalogInputEnvironment
 * @typedef {{
 *   ready?: boolean;
 *   world?: { id?: string | null; title?: string; flags?: Record<string, any> } | null;
 *   system: { id: string; title?: string; documentTypes?: Record<string, Record<string, unknown> | string[] | undefined>; flags?: Record<string, any> };
 *   user?: { id?: string | null; isGM?: boolean; can?: (permission: 'SETTINGS_MODIFY') => boolean } | null;
 *   users?: { activeGM?: { id?: string | null } | null; get?: (id: string) => { isGM?: boolean } | undefined } | null;
 *   socket?: import('./catalog/publisher.mjs').PublisherSocket | null;
 *   i18n?: { lang: string; localize: (key: string) => string } | null;
 *   modules: {
 *     get: (id: string) => { active?: boolean } | undefined;
 *     values: () => IterableIterator<{ active?: boolean; title?: string; flags?: Record<string, any> }>;
 *   };
 *   packs?: {
 *     get?: (id: string) => (CatalogIndexPack & { visible?: boolean }) | undefined;
 *     entries?: () => IterableIterator<[string, CatalogIndexPack]>;
 *     values?: () => IterableIterator<CatalogIndexPack>;
 *   } | null;
 *   collections?: { get: (type: string) => { get: (id: string) => { visible?: boolean } | undefined } | undefined } | null;
 *   items?: { get: (id: string) => { visible?: boolean } | undefined } | null;
 *   actors?: { get: (id: string) => { visible?: boolean; testUserPermission?: (user: any, permission: 'OBSERVER') => boolean } | undefined } | null;
 *   settings: Pick<foundry.helpers.ClientSettings, 'register' | 'get' | 'set'>;
 * }} RuntimeGame
 * @typedef {{
 *   on: <K extends Hooks.HookName>(hook: K, fn: Hooks.Function<K>) => unknown;
 *   off: <K extends Hooks.HookName>(hook: K, fn: any) => void;
 *   callAll: <K extends Hooks.HookName>(hook: K, ...args: Hooks.HookParameters<K>) => unknown;
 * }} RuntimeHooks
 * @typedef {Partial<typeof CONFIG> & { DND5E?: { sourceBooks?: Record<string, string> } }} RuntimeConfig
 * @typedef {{
 *   game: RuntimeGame;
 *   hooks: RuntimeHooks;
 *   config: RuntimeConfig;
 *   quickInsert?: () => QuickInsertGlobal | undefined;
 *   parser?: () => ParserGlobal | undefined;
 *   publisher?: ReturnType<typeof createPublisher>;
 *   reportError?: (code: string, error: unknown) => void;
 *   providerCapabilities?: () => { loader?: PlutoniumDataLoader; data?: PlutoniumDataUtil; urls?: PlutoniumUrlUtil };
 * }} CreateRuntimeOptions
 */

export const MODULE_ID = 'truesight';
export const CHANGED = 'truesightChanged';
export const ITEM_FIELDS = [...GROUP_INDEX_FIELDS, 'system.identifier', 'system.source', 'system.level', 'system.school'];

/**
 * @param {{ package?: string | null; uuid?: string | null } | null | undefined} item
 * @returns {string | undefined}
 */
function compendiumPackId(item) {
  if (item?.package) return item.package;
  const uuid = item?.uuid;
  if (typeof uuid !== 'string' || !uuid.startsWith('Compendium.')) return undefined;
  const firstDot = uuid.indexOf('.', 11);
  if (firstDot < 0) return undefined;
  const secondDot = uuid.indexOf('.', firstDot + 1);
  return secondDot > firstDot + 1 ? uuid.slice(11, secondDot) : undefined;
}

/** QI defines index scope; Foundry permissions are checked again before any
 * persisted relation is materialized. Never load documents to resolve access. */
/**
 * @param {{ package?: string | null; uuid?: string | null } | null | undefined} item
 * @param {Pick<RuntimeGame, 'packs' | 'items' | 'actors' | 'collections' | 'user'>} game
 * @param {RuntimeGame['packs']} [packs]
 * @returns {boolean}
 */
export function permitted(item, game, packs = game?.packs) {
  const uuid = item?.uuid ?? '';
  const packId = compendiumPackId(item);
  if (packId) return packs?.get?.(packId)?.visible === true;
  const dot1 = uuid.indexOf('.');
  if (dot1 > 0) {
    const type = uuid.slice(0, dot1);
    const rest = dot1 + 1;
    const dot2 = uuid.indexOf('.', rest);
    const docId = dot2 >= 0 ? uuid.slice(rest, dot2) : uuid.slice(rest);
    if (type === 'Item') return game.items?.get(docId)?.visible === true;
    if (type === 'Actor') {
      const actor = game.actors?.get(docId);
      return dot2 >= 0 ? (Boolean(game.user) && actor?.testUserPermission?.(game.user, 'OBSERVER') === true) : actor?.visible === true;
    }
    const collection = game.collections?.get(type);
    if (collection) return collection.get(docId)?.visible === true;
  }
  // Importer records are already limited by QI; missing identity metadata
  // keeps them independent with a specific diagnostic.
  return uuid.startsWith('@');
}

/** @param {CreateRuntimeOptions} options */
export function createRuntime({game, hooks, config, quickInsert = () => globalThis.QuickInsert, parser = () => globalThis.Parser, publisher: injectedPublisher, reportError, providerCapabilities = () => ({loader:globalThis.DataLoader,data:globalThis.DataUtil,urls:globalThis.UrlUtil})}) {
  const key = 'review';
  /** @type {CatalogService} */
  let service;
  /** @type {string | undefined} */
  let publisherStatus;
  let started = false;
  /** @type {Promise<void> | null | undefined} */
  let resetPromise;
  /** @type {string | undefined} */
  let attemptedReset;
  /** @type {string | undefined} */
  let reportedInvalid;
  /**
   * @param {string} code
   * @param {unknown} error
   */
  const report = reportError ?? ((code, error) => {
    console.error('Truesight | ' + code, error);
    const activeUi = typeof ui !== 'undefined' ? ui : undefined;
    activeUi?.notifications?.error(game.i18n?.localize('TRUESIGHT.Error.' + code) ?? ('TRUESIGHT.Error.' + code), {permanent: true});
  });
  const maintainReviewCache = () => {
    if (!started || service?.disposed) return;
    if (!service?.failure || !['invalid-review','review-conflict'].includes(service.failure.code)) {attemptedReset=reportedInvalid=undefined;return;}
    const token=service.rejectedReview;
    if (reportedInvalid!==token) {reportedInvalid=token;report(service.failure.code,service.failure);}
    if (resetPromise || attemptedReset===token || !service.publication().canPublish) return;
    attemptedReset=token;
    resetPromise=Promise.resolve().then(()=>service.discardInvalidReview()).then(()=>undefined).catch(error=>report('cache-reset-failed',error)).finally(()=>{
      resetPromise=null;
      if (service.rejectedReview!==token) maintainReviewCache();
    });
  };
  const publisher = injectedPublisher ?? createPublisher({game, hooks, changed: () => {
    const status = JSON.stringify(publisher.status());
    if (!service || status === publisherStatus) return;
    publisherStatus = status; service.previews.clear(); service.invalidate('publication', ['publication']);
  }});
  const external = createPlutoniumCnProvider({module:()=>game.modules.get('plutonium-cn'),capabilities:providerCapabilities});
  const providerQueue=createRefreshQueue({
    invalidate:()=>{external.invalidate();service.invalidate('provider-loading',['identity','names']);},
    build:async isCurrent=>{
      const qi = quickInsert();
      if(service.disposed||!qi?.hasIndex||typeof qi.search!=='function')return;
      // Never pass records outside this client's visible index to a provider.
      const packs = resolvePacks();
      const rows = qi.search('', () => true, Number.MAX_SAFE_INTEGER);
      const visibleItems = [];
      for (let i = 0; i < rows.length; i++) {
        const item = rows[i].item;
        if (permitted(item, game, packs)) visibleItems.push(item);
      }
      const changed = await external.refresh(visibleItems);
      if(changed&&isCurrent()&&!service.disposed)service.invalidate('provider-ready',['identity','names']);
    }
  });
  const hydrate=()=>{
    if(service?.disposed||!quickInsert()?.hasIndex||(!game.modules.get('plutonium-cn')?.active&&!external.records.size))return Promise.resolve();
    return providerQueue.request();
  };
  /** @type {Map<string, readonly PublicationInput[]>} */
  const providers = new Map();
  /** @type {Map<string, PackProviderInput>} */
  const packProviders = new Map();
  /**
   * @param {unknown} key
   * @param {any} pack
   * @returns {string | null}
   */
  const resolvePackCollectionId = (key, pack) => {
    if (typeof key === 'string' && key) return key;
    if (typeof pack?.collection === 'string' && pack.collection) return pack.collection;
    return null;
  };
  /**
   * @param {Map<string, VirtualPackLike>} extra
   * @param {RuntimeGame['packs']} primary
   * @param {any} source
   */
  const addProviderEntries = (extra, primary, source) => {
    if (!source || typeof source !== 'object') return;
    if (typeof source.entries === 'function') {
      for (const entry of source.entries()) {
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const [rawKey, pack] = entry;
        const id = resolvePackCollectionId(rawKey, pack);
        if (!id || !pack || typeof pack !== 'object') continue;
        if (primary?.get?.(id) !== undefined || extra.has(id)) continue;
        extra.set(id, pack);
      }
      return;
    }
    if (typeof source[Symbol.iterator] === 'function') {
      for (const entry of source) {
        if (Array.isArray(entry) && entry.length >= 2) {
          const [rawKey, pack] = entry;
          const id = resolvePackCollectionId(rawKey, pack);
          if (!id || !pack || typeof pack !== 'object') continue;
          if (primary?.get?.(id) !== undefined || extra.has(id)) continue;
          extra.set(id, pack);
        } else if (entry && typeof entry === 'object') {
          const id = resolvePackCollectionId(null, entry);
          if (!id || primary?.get?.(id) !== undefined || extra.has(id)) continue;
          extra.set(id, entry);
        }
      }
      return;
    }
    if (typeof source.values === 'function') {
      for (const pack of source.values()) {
        const id = resolvePackCollectionId(null, pack);
        if (!id || !pack || typeof pack !== 'object') continue;
        if (primary?.get?.(id) !== undefined || extra.has(id)) continue;
        extra.set(id, pack);
      }
    }
  };
  /** @returns {RuntimeGame['packs']} */
  const resolvePacks = () => {
    const primary = game.packs;
    if (packProviders.size === 0) return primary;
    /** @type {Map<string, VirtualPackLike>} */
    const extra = new Map();
    for (const provider of packProviders.values()) {
      try {
        const provided = typeof provider === 'function' ? provider() : provider;
        addProviderEntries(extra, primary, provided);
      } catch (error) {
        console.warn('Truesight | Pack provider read failed', error);
      }
    }
    if (extra.size === 0) return primary;
    /** @type {{ get: (id: string) => CatalogIndexPack | undefined; has: (id: string) => boolean; entries: () => IterableIterator<[string, CatalogIndexPack]>; values: () => IterableIterator<CatalogIndexPack>; [Symbol.iterator]: () => IterableIterator<CatalogIndexPack> }} */
    const composite = {
      get: id => primary?.get?.(id) ?? /** @type {CatalogIndexPack | undefined} */ (extra.get(id)),
      has: id => primary?.get?.(id) !== undefined || extra.has(id),
      *entries() {
        const seen = new Set();
        if (typeof primary?.entries === 'function') {
          for (const [id, pack] of primary.entries()) {
            seen.add(id);
            yield [id, pack];
          }
        } else if (typeof primary?.values === 'function') {
          for (const pack of primary.values()) {
            const id = resolvePackCollectionId(null, pack);
            if (!id || seen.has(id)) continue;
            seen.add(id);
            yield [id, pack];
          }
        }
        for (const [id, pack] of extra.entries()) {
          if (!seen.has(id)) yield [id, /** @type {CatalogIndexPack} */ (pack)];
        }
      },
      *values() {
        for (const [, pack] of composite.entries()) yield pack;
      },
      [Symbol.iterator]() {
        return composite.values();
      }
    };
    return composite;
  };
  let indexing = false;
  /** @type {string | null} */
  let failure = null;
  /** @type {Array<[string, unknown]>} */
  const subscriptions = [];
  /** @param {string} type */
  const docConfig = type => /** @type {{ compendiumIndexFields?: string[] } | undefined} */ (/** @type {Record<string, unknown>} */ (config)[type]);
  const documentTypes = [...new Set([
    ...INDEXED_DOCUMENT_TYPES,
    ...Object.keys(game.system.documentTypes ?? {}).filter(type => Array.isArray(docConfig(type)?.compendiumIndexFields))
  ])];
  const indexedTypes = new Set(documentTypes);
  const embeddedIndexingEnabled = () => {
    try { return Boolean(game.settings?.get?.('quick-insert', 'embeddedIndexing')); }
    catch { return false; }
  };
  /**
   * @param {string} event
   * @param {any} document
   * @returns {string | null}
   */
  const documentUuid = (event, document) => {
    const type = event.replace(/^(?:create|update|delete)/, '');
    if (typeof document?.uuid === 'string' && document.uuid.trim()) {
      return canonicalUuid({uuid: document.uuid, documentType: type});
    }
    const id = document?.id ?? document?._id;
    if (typeof id === 'string' && id.trim() && !document.pack && !document.parent) return `${type}.${id.trim()}`;
    return null;
  };
  game.settings.register(MODULE_ID, key, {scope: 'world', config: false, type: Object, default: null,
    onChange: (/** @type {PersistedReviewSetting | null} */ value) => service?.receive(value, value?.operation ?? 'review')});
  for (const type of documentTypes) {
    const fields = type === 'Item' ? ITEM_FIELDS : ['system.source', '_stats.compendiumSource', 'originalName', 'flags.babele.originalName', 'flags.neptunium.englishName'];
    const entryConfig = docConfig(type);
    if (!entryConfig?.compendiumIndexFields) continue;
    for (const field of fields) if (!entryConfig.compendiumIndexFields.includes(field)) entryConfig.compendiumIndexFields.push(field);
  }
  /** @type {QuickInsertSearchResult[] | null | undefined} */
  let indexed;
  /** @type {QuickInsertSearchResult[] | null | undefined} */
  let visible;
  let indexRevision = -1;
  /** @type {unknown} */
  let indexIdentity;
  /** @type {Set<string> | null} */
  let dirtyUuids = null;
  /** @type {Set<string> | null} */
  let lastDirty = null;
  /** @type {Array<string | undefined> | null} */
  let rowPackIds = null;
  /** @type {string[] | null} */
  let uniquePackIds = null;
  /** @type {number[] | null} */
  let nonPackIndices = null;
  /** @type {Map<string, boolean> | null} */
  let packVis = null;
  /** @type {boolean[] | null} */
  let nonPackVis = null;
  /** @returns {{ status: CatalogStatusState; reason?: string }} */
  const indexStatus = () => {
    if (!game.modules.get('quick-insert')?.active) return {status: 'unavailable', reason: 'quick-insert-inactive'};
    if (!game.user?.isGM && game.settings.get('quick-insert', 'gmOnly')) return {status: 'unavailable', reason: 'quick-insert-gm-only'};
    if (failure) return {status: 'failed', reason: failure};
    const qi = quickInsert();
    if (!game.ready || indexing || !qi?.hasIndex) return {status: 'not-ready', reason: 'index-loading'};
    if (typeof qi.search !== 'function') return {status: 'failed', reason: 'unsupported-quick-insert'};
    return {status: 'ready'};
  };
  service = new CatalogService({
    canManage: () => game.user?.isGM === true,
    publication: () => publisher.status(),
    indexStatus,
    index: ({fresh = false} = {}) => {
      const status = indexStatus();
      if (status.status !== 'ready') throw new Error(status.reason);
      const qi = quickInsert();
      if (!qi || typeof qi.search !== 'function') throw new Error('unsupported-quick-insert');
      const identity = qi.searchLib?.index ?? qi;
      if (fresh || !indexed || indexRevision !== service.revisions.index || indexIdentity !== identity) {
        if (fresh || !indexed || indexIdentity !== identity) dirtyUuids = null;
        indexed = qi.search('', () => true, Number.MAX_SAFE_INTEGER);
        indexRevision = service.revisions.index; indexIdentity = identity; visible = null;
        lastDirty = dirtyUuids;
        // Another hook can read us before QI finishes updating the same item
        // object. Replay these dirty UUIDs at the deferred notification.
        dirtyUuids = service.pendingChange?.deferred && service.pendingChange.indexChanged
          ? (lastDirty && new Set(lastDirty)) : new Set();
        rowPackIds = new Array(indexed.length);
        uniquePackIds = [];
        nonPackIndices = [];
        const seenPacks = new Set();
        for (let i = 0; i < indexed.length; i++) {
          const packId = compendiumPackId(indexed[i].item);
          rowPackIds[i] = packId;
          if (packId) {
            if (!seenPacks.has(packId)) { seenPacks.add(packId); uniquePackIds.push(packId); }
          } else {
            nonPackIndices.push(i);
          }
        }
        packVis = new Map();
        nonPackVis = [];
      } else {
        lastDirty = new Set();
      }
      // A cached index never substitutes for current permission checks. Verify
      // current visibility of every referenced pack and non-pack record first.
      const packs = resolvePacks();
      const packIds = /** @type {string[]} */ (uniquePackIds);
      const nonPacks = /** @type {number[]} */ (nonPackIndices);
      const packVisMap = /** @type {Map<string, boolean>} */ (packVis);
      const nonPackVisArr = /** @type {boolean[]} */ (nonPackVis);
      const rowPacks = /** @type {Array<string | undefined>} */ (rowPackIds);
      if (visible !== null && visible !== undefined) {
        let unchanged = true;
        for (let i = 0; i < packIds.length; i++) {
          const packId = packIds[i];
          if ((packs?.get?.(packId)?.visible === true) !== packVisMap.get(packId)) { unchanged = false; break; }
        }
        if (unchanged) {
          for (let i = 0; i < nonPacks.length; i++) {
            if (permitted(indexed[nonPacks[i]].item, game, packs) !== nonPackVisArr[i]) { unchanged = false; break; }
          }
        }
        if (unchanged) {
          return {status: 'ready', results: /** @type {import('../../types/internal.d.ts').CatalogSearchResult[]} */ (/** @type {unknown} */ (visible)), revision: visible, dirty: lastDirty, full: lastDirty === null};
        }
      }
      for (let i = 0; i < packIds.length; i++) {
        const packId = packIds[i];
        packVisMap.set(packId, packs?.get?.(packId)?.visible === true);
      }
      const nonPackAllow = nonPacks.length ? new Uint8Array(indexed.length) : null;
      nonPackVis = new Array(nonPacks.length);
      for (let i = 0; i < nonPacks.length; i++) {
        const idx = nonPacks[i];
        const allow = permitted(indexed[idx].item, game, packs);
        nonPackVis[i] = allow;
        if (allow && nonPackAllow) nonPackAllow[idx] = 1;
      }
      /** @type {QuickInsertSearchResult[]} */
      const next = [];
      for (let i = 0; i < indexed.length; i++) {
        const packId = rowPacks[i];
        if (packId ? packVisMap.get(packId) : nonPackAllow?.[i]) next.push(indexed[i]);
      }
      if (!visible || visible.length !== next.length || visible.some((row, i) => row !== next[i])) visible = next;
      return {status: 'ready', results: /** @type {import('../../types/internal.d.ts').CatalogSearchResult[]} */ (/** @type {unknown} */ (visible)), revision: visible, dirty: lastDirty, full: lastDirty === null};
    },
    environment: () => {
      const p = parser();
      /** @type {CatalogInputEnvironment} */
      const env = {packs: /** @type {CatalogInputEnvironment['packs']} */ (resolvePacks()), collections: game.collections, items: game.items, actors: game.actors, modules: game.modules, system: game.system, world: game.world,
        externalIdentities: external.records, lang: game.i18n?.lang ?? 'en', localize: name => game.i18n?.localize(name) ?? name, sourceBooks: config.DND5E?.sourceBooks,
        publications: game.system.id === 'dnd5e' ? undefined : [], publicationProviders: providers,
        externalPublications: {titles: p?.SOURCE_JSON_TO_FULL, abbreviations: p?.SOURCE_JSON_TO_ABV, dates: p?.SOURCE_JSON_TO_DATE}};
      Object.defineProperty(env, 'clientPacks', {value: game.packs, enumerable: false, configurable: true});
      return env;
    },
    load: () => game.settings.get(MODULE_ID, key),
    save: async (state, {revision, reason, expectedReview}) => {
      publisher.begin();
      try {
        const current = game.settings.get(MODULE_ID, key);
        if (expectedReview!==undefined ? JSON.stringify(current)!==expectedReview : (current?.revision ?? 0)!==revision) {
          service.receive(current);
          throw new CatalogError('preview-stale');
        }
        const status = publisher.status();
        if (!status.canPublish) throw new CatalogError(status.publishReason ?? 'review-forbidden');
        /** @type {PersistedReviewStateV2} */
        const next = {...state, publisherId: game.user?.id ?? undefined, publishedAt: Date.now(), operation: reason};
        await game.settings.set(MODULE_ID, key, next);
        return next;
      } finally { publisher.end(); }
    },
    notify: status => {
      hooks.callAll(CHANGED, status);
      maintainReviewCache();
      if (status.reason==='review-reset') {
        const activeUi = typeof ui !== 'undefined' ? ui : undefined;
        activeUi?.notifications?.warn(game.i18n?.localize('TRUESIGHT.UI.CacheCleared') ?? 'TRUESIGHT.UI.CacheCleared', {permanent: true});
        if (started && indexStatus().status==='not-ready' && !indexing) void service.start?.();
      }
    }
  });
  /** @param {string} id */
  const unregisterPublications = id => {
    const removed = providers.delete(id);
    if (removed) service.invalidate('sources', ['sources']);
    return removed;
  };
  service.registerPublications = (id, records) => {
    if (typeof id !== 'string' || !id.trim() || !Array.isArray(records)) throw new TypeError('Expected a publication provider id and records');
    const registered = structuredClone(records);
    providers.set(id, registered); service.invalidate('sources', ['sources']);
    return () => providers.get(id) === registered && unregisterPublications(id);
  };
  service.unregisterPublications = unregisterPublications;
  /** @param {string} id */
  const unregisterPackProvider = id => {
    const removed = packProviders.delete(id);
    if (removed) {
      dirtyUuids = null;
      service.invalidate('pack-provider', ['identity', 'names', 'access', 'sources'], {packs: true, index: true, incremental: false, defer: false});
    }
    return removed;
  };
  service.registerPackProvider = (id, provider) => {
    if (typeof id !== 'string' || !id.trim() || (!provider || (typeof provider !== 'object' && typeof provider !== 'function'))) {
      throw new TypeError('Expected a pack provider id and collection or resolver');
    }
    packProviders.set(id, provider);
    dirtyUuids = null;
    service.invalidate('pack-provider', ['identity', 'names', 'access', 'sources'], {packs: true, index: true, incremental: false, defer: false});
    return () => packProviders.get(id) === provider && unregisterPackProvider(id);
  };
  service.unregisterPackProvider = unregisterPackProvider;
  /**
   * @param {string} name
   * @param {(...args: any[]) => void} callback
   */
  const on = (name, callback) => subscriptions.push([name, hooks.on(/** @type {Hooks.HookName} */ (name), callback)]);
  /**
   * @param {string} reason
   * @param {readonly ChangeDomain[] | undefined} changes
   * @param {{ index?: boolean; uuid?: string | null; full?: boolean; packs?: boolean; affectsNames?: boolean; namesAffectIdentity?: boolean }} [options]
   */
  const invalidate = (reason, changes, options = {}) => {
    if (options.index !== false && (!changes || changes.some(d => ['identity', 'names', 'access', 'display'].includes(d)))) {
      if (typeof options.uuid === 'string' && !options.full && dirtyUuids !== null && dirtyUuids.size < 100) {
        dirtyUuids.add(options.uuid);
      } else {
        dirtyUuids = null;
      }
    }
    const access = changes?.includes('access');
    const incremental = Boolean(typeof options.uuid === 'string' && !options.full);
    service.invalidate(reason, changes, {...options, incremental, defer: !access});
    // Retract immediately, then refresh once after QI's remaining document
    // hooks. Otherwise a cache filled during revocation/grant dispatch could
    // retain the pre-update index indefinitely (incremental QI updates have no
    // IndexCompleted event).
    if (access) service.invalidate(reason, changes, {...options, incremental: false, defer: true});
  };
  for (const event of ['babele.ready', 'babele.dataLoaded', 'babele.reinitialized']) on(event, () => invalidate(event, ['names', 'identity'], {full: true}));
  on('QuickInsert:IndexCompleted', () => { indexing = false; failure = null; void hydrate(); invalidate('index', undefined, {full: true}); });
  on('srd5e.configUpdate',()=>{void hydrate();});
  for (const event of [...documentTypes.flatMap(type => ['create', 'update', 'delete'].map(action => action + type)),
    'createCompendium', 'updateCompendium', 'deleteCompendium', 'createFolder', 'updateFolder', 'deleteFolder', 'updateUser', 'updateSetting']) {
    on(event, (document, delta) => {
      if (isTokenDocument(document)) return;
      const embeddedIndexing = embeddedIndexingEnabled();
      const changes = classifyChange(event, document, delta, {userId: game.user?.id ?? undefined, embeddedIndexing, indexedTypes});
      if (!changes.length) return;
      const local = isLocalDocumentChange(event, document, {indexedTypes});
      const embeddedActorItem = isEmbeddedActorItem(event, document) && !embeddedIndexing;
      const isItem = /^(?:create|update|delete)Item$/.test(event);
      const isCompendiumOrFolder = /^(?:create|update|delete)(?:Compendium|Folder)$/.test(event);
      const affectsNames = changes.includes('names') || changes.includes('access')
        || isCompendiumOrFolder
        // Even an English-only indexed Item can change which compendium
        // siblings are unique. Invalidate name plans, not the local pack cache.
        || (isItem && changes.includes('identity'));
      const uuid = !changes.includes('access') && !isCompendiumOrFolder && event !== 'updateUser' && event !== 'updateSetting'
        && !(embeddedIndexing && event === 'updateActor')
        ? documentUuid(event, document) : null;
      invalidate(event, changes, {
        packs: !local,
        index: !embeddedActorItem,
        affectsNames, namesAffectIdentity: false,
        uuid,
        full: uuid === null
      });
      if (changes.includes('access') && external.records.size) void hydrate();
    });
  }
  service.start = async () => {
    started=true;publisher.start();maintainReviewCache();
    await hydrate();
    if (service.getStatus().status !== 'not-ready') { service.invalidate('ready'); return; }
    // A hidden/disabled Slow Insert panel is not responsible for starting QI.
    // Yield past other ready callbacks before requesting its public index API.
    await new Promise(resolve => setTimeout(resolve, 0));
    if (service.disposed) return;
    const qi = quickInsert();
    if (qi?.hasIndex) { service.invalidate('ready'); return; }
    if (indexing) return;
    indexing = true;
    try {
      if (typeof qi?.forceIndex !== 'function') throw Error('unsupported-quick-insert');
      await qi.forceIndex();
      // QI may return while another build runs. Its completion hook owns ready.
    } catch (error) { indexing = false; failure = String(error); service.invalidate('index-failed'); }
  };
  service.destroy = () => { providerQueue.stop(); external.stop(); publisher.destroy(); service.dispose(); packProviders.clear(); indexed = visible = rowPackIds = uniquePackIds = nonPackIndices = packVis = nonPackVis = null; for (const [name, id] of subscriptions) hooks.off(/** @type {Hooks.HookName} */ (name), id); };
  return service;
}
