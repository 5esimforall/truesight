// @ts-check
import {catalog} from '../catalog/api.mjs';
import {clonePlain} from '../catalog/state.mjs';
import {effectiveActorType, isNonCharacterActor} from '../changes.mjs';
import {GROUP_FIELDS, loadGrouping} from './groups.mjs';
import {TRANSLATION_MODULE} from './translations.mjs';

/**
 * @typedef {import('../../../types/api-v1.d.ts').CatalogMembershipLookup} CatalogMembershipLookup
 * @typedef {import('../../../types/api-v1.d.ts').CorpusItemMetadata} CorpusItemMetadata
 * @typedef {import('../../../types/api-v1.d.ts').CorpusItemRow} CorpusItemRow
 * @typedef {import('../../../types/api-v1.d.ts').CorpusSnapshot} CorpusSnapshot
 * @typedef {import('../../../types/api-v1.d.ts').LoadCorpusOptions} LoadCorpusOptions
 * @typedef {import('../../../types/api-v1.d.ts').PackLike} PackLike
 * @typedef {import('../../../types/api-v1.d.ts').PackMapLike} PackMapLike
 * @typedef {import('../../../types/api-v1.d.ts').RawCorpusData} RawCorpusData
 * @typedef {import('../../../types/api-v1.d.ts').ReadCorpusOptions} ReadCorpusOptions
 * @typedef {import('../../../types/api-v1.d.ts').SourceErrorReport} SourceErrorReport
 * @typedef {import('../../../types/api-v1.d.ts').TitleIndex} TitleIndex
 * @typedef {{
 *   world?: { id?: string | null } | null;
 *   user?: { id?: string | null; role?: number; isGM?: boolean } | null;
 *   i18n?: { lang?: string } | null;
 *   modules: { get(id: string): { active?: boolean } | undefined };
 *   packs: PackMapLike;
 *   items?: { values(): IterableIterator<CorpusItemRow & { visible?: boolean }> } | null;
 *   actors?: { values(): IterableIterator<{ items?: { values?: () => IterableIterator<CorpusItemRow> }; testUserPermission?: (user: any, perm: any) => boolean }> } | null;
 * }} CorpusGameClient
 */

/**
 * @param {unknown} error
 * @param {string | null} [source]
 * @returns {SourceErrorReport}
 */
export function sourceError(error, source = /** @type {{ source?: string } | null | undefined} */ (error)?.source ?? null) {
  const cause = /** @type {{ cause?: unknown } | null | undefined} */ (error)?.cause;
  return {status: 'source-error', source, detail: String(cause ?? error)};
}

/**
 * @param {CorpusItemRow | null | undefined} row
 * @returns {string | undefined}
 */
function rowActorType(row) {
  if (typeof row?.actorType === 'string' && row.actorType) return row.actorType;
  const actor = row?.actor ?? (row?.parent?.items ? row.parent : null);
  return effectiveActorType(actor) ?? undefined;
}

const HAN = /\p{Script=Han}/u;
const BASE_METADATA_FIELDS = ['_id', 'uuid', 'name', 'type', 'originalName'];
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);
/** @param {PackLike | null | undefined} pack */
const isFallbackPack = pack => pack?.metadata?.flags?.truesight?.delivery === 'fallback';

/**
 * @param {readonly string[]} fields
 * @returns {string[][]}
 */
function compileFieldPaths(fields) {
  const paths = new Set(BASE_METADATA_FIELDS);
  for (let i = 0; i < fields.length; i++) paths.add(fields[i]);
  const compiled = [];
  for (const path of paths) {
    const keys = path.split('.');
    for (let i = 0; i < keys.length; i++) {
      if (FORBIDDEN_SEGMENTS.has(keys[i])) throw new TypeError('Invalid metadata field');
    }
    compiled.push(keys);
  }
  return compiled;
}

/**
 * @template T
 * @param {T} data
 * @returns {T}
 */
function cloneCorpusData(data) {
  if (!data || typeof data !== 'object' || !('indexes' in data) || !('sources' in data)
    || !(data.indexes instanceof Map) || !(data.sources instanceof Map)) {
    return clonePlain(data);
  }
  const indexes = new Map();
  for (const [packId, index] of data.indexes) {
    if (index instanceof Map) {
      const copy = new Map();
      for (const [id, row] of index) copy.set(id, clonePlain(row));
      indexes.set(packId, copy);
    } else {
      indexes.set(packId, clonePlain(index));
    }
  }
  const sources = new Map();
  for (const [packId, src] of data.sources) {
    if (!src || typeof src !== 'object') { sources.set(packId, clonePlain(src)); continue; }
    /** @type {Record<string, unknown>} */
    const copy = {};
    for (const key in src) {
      if (!Object.hasOwn(src, key)) continue;
      if (key === 'index' && src.index === data.indexes.get(packId)) copy.index = indexes.get(packId);
      else copy[key] = clonePlain(src[key]);
    }
    sources.set(packId, copy);
  }
  /** @type {Record<string, unknown>} */
  const out = {};
  const record = /** @type {Record<string, unknown>} */ (data);
  for (const key in record) {
    if (!Object.hasOwn(record, key) || key === 'catalogFor') continue;
    if (key === 'indexes') out.indexes = indexes;
    else if (key === 'sources') out.sources = sources;
    else out[key] = clonePlain(record[key]);
  }
  return /** @type {T} */ (out);
}

// Copy only requested metadata, never retain live Documents or mutable pack
// indexes. Each consumer receives its own copy, including nested flags.
/**
 * @param {CorpusItemRow} row
 * @param {readonly string[][]} compiledPaths
 * @returns {CorpusItemMetadata}
 */
function metadata(row, compiledPaths) {
  /** @type {Record<string, any>} */
  const result = {};
  for (let i = 0; i < compiledPaths.length; i++) {
    const keys = compiledPaths[i];
    const len = keys.length;
    /** @type {any} */
    let value = row;
    for (let j = 0; j < len; j++) {
      value = value?.[keys[j]];
      if (value === undefined) break;
    }
    if (value === undefined) continue;
    let target = result;
    for (let j = 0; j < len - 1; j++) {
      const key = keys[j];
      target = target[key] ??= {};
    }
    target[keys[len - 1]] = typeof value === 'object' && value !== null ? clonePlain(value) : value;
  }
  const actorType = rowActorType(row);
  if (actorType) result.actorType = actorType;
  return result;
}

/**
 * @param {PackMapLike} packs
 * @param {readonly string[]} [fields]
 */
async function readPackIndexes(packs, fields = []) {
  /** @type {Map<string, Map<string | number, CorpusItemMetadata>>} */
  const indexes = new Map();
  // Foundry Collection iterates values by default, unlike Map. Keep one
  // explicit entry snapshot for both index reads and translation sources.
  const entries = [...packs.entries()];
  /** @type {Array<[string, PackLike]>} */
  const visible = [];
  for (let i = 0; i < entries.length; i++) {
    const [, pack] = entries[i];
    if (pack.visible && pack.documentName === 'Item' && !isFallbackPack(pack)) visible.push(entries[i]);
  }
  const requested = [...new Set([...GROUP_FIELDS, 'flags.babele.originalName', 'flags.neptunium.englishName', ...fields])];
  const compiled = compileFieldPaths(requested);
  // Bound concurrency and read each visible pack only once in this snapshot.
  for (let i = 0; i < visible.length; i += 8) {
    const batch = await Promise.allSettled(visible.slice(i, i + 8).map(async ([id, pack]) => {
      try {
        if (!pack.visible) throw new Error('Pack access revoked');
        const index = await pack.getIndex?.({fields: requested});
        if (!index || typeof index.values !== 'function') throw new TypeError('Expected a pack index');
        /** @type {Map<string | number, CorpusItemMetadata>} */
        const packMap = new Map();
        let idx = 0;
        for (const row of index.values()) {
          packMap.set(row._id ?? idx, metadata(row, compiled));
          idx++;
        }
        indexes.set(id, packMap);
      } catch (cause) {
        throw Object.assign(new Error('Index unavailable', {cause}), {source: id});
      }
    }));
    const failed = batch.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
  // Translation ID recovery must use this snapshot, never a stale pack.index.
  /** @type {Map<string, { visible: boolean; documentName: string; index: Map<string | number, CorpusItemMetadata> | undefined }>} */
  const sources = new Map();
  for (let i = 0; i < entries.length; i++) {
    const [id, pack] = entries[i];
    if (isFallbackPack(pack)) continue;
    sources.set(id, {visible: pack.visible, documentName: pack.documentName, index: indexes.get(id)});
  }
  /** @type {string[]} */
  const visibleIds = new Array(visible.length);
  for (let i = 0; i < visible.length; i++) visibleIds[i] = visible[i][0];
  return {indexes, sources, visibleIds, requested, compiled};
}

/**
 * @param {ReadCorpusOptions} options
 * @returns {Promise<RawCorpusData>}
 */
export async function readCorpus({packs, loadTitleIndex, loadGrouping, localItems = [], fields = []}) {
  let catalogFor;
  try {
    catalogFor = await loadGrouping();
  } catch (cause) {
    throw Object.assign(new Error('Grouping unavailable', {cause}), {source: 'truesight'});
  }
  const {indexes, sources, visibleIds, compiled} = await readPackIndexes(packs, fields);
  const titleIndex = await loadTitleIndex();
  if (visibleIds.some(id => {
    const live = packs.get(id);
    return !live?.visible || isFallbackPack(live);
  })) throw Object.assign(new Error('Permissions changed while reading indexes'), {source: 'truesight'});
  const localOut = [];
  for (const row of localItems) localOut.push(metadata(row, compiled));
  return {indexes, sources, titleIndex, catalogFor, localItems: localOut};
}

/**
 * @param {CorpusGameClient} game
 * @returns {Generator<CorpusItemRow, void, undefined>}
 */
function* visibleLocalItems(game) {
  for (const item of game.items?.values() ?? []) {
    if (item.visible && typeof item.name === 'string' && HAN.test(item.name)) yield item;
  }
  for (const actor of game.actors?.values() ?? []) {
    if (isNonCharacterActor(actor)) continue;
    if (game.user && actor.testUserPermission?.(game.user, 'OBSERVER')) {
      for (const item of actor.items?.values?.() ?? []) {
        if (typeof item.name === 'string' && HAN.test(item.name)) yield item;
      }
    }
  }
}

/** Single-client evidence cache. A late result never enters the cache; a new
 * field requirement waits behind the current read rather than starting another.
 * Failed reads are retryable, and only one revision is retained. */
/**
 * @param {{
 *   key: () => unknown;
 *   accessKey?: () => unknown;
 *   read: (options: { fields: string[] }) => Promise<RawCorpusData>;
 * }} config
 * @returns {(options?: LoadCorpusOptions) => Promise<CorpusSnapshot>}
 */
export function createCorpusLoader({key, accessKey, read}) {
  /** @type {Set<string>} */
  const fields = new Set();
  /** @type {{ token: string; data: RawCorpusData } | undefined} */
  let cached;
  /** @type {Promise<void> | null | undefined} */
  let running;
  const evidenceKey = () => JSON.stringify(key());
  const accessToken = () => JSON.stringify((accessKey ?? key)());
  /** @param {string} evidence */
  const tokenFrom = evidence => JSON.stringify([evidence, [...fields].sort()]);
  return async ({fields: requested = []} = {}) => {
    for (let i = 0; i < requested.length; i++) fields.add(requested[i]);
    while (true) {
      const evidence = evidenceKey();
      const current = tokenFrom(evidence);
      if (cached?.token === current) {
        const {catalogFor, ...data} = cached.data, access = accessToken();
        return {
          ...cloneCorpusData(data), catalogFor,
          isCurrent: () => evidenceKey() === evidence,
          isAccessCurrent: () => accessToken() === access
        };
      }
      if (!running) {
        running = Promise.resolve().then(async () => {
          const started = tokenFrom(evidenceKey());
          try {
            const data = await read({fields: [...fields].sort()});
            if (tokenFrom(evidenceKey()) === started) cached = {token: started, data};
          } catch (error) {
            if (tokenFrom(evidenceKey()) === started) throw error;
          } finally { running = null; }
        });
      }
      await running;
    }
  };
}

/** @type {WeakMap<object, (options?: LoadCorpusOptions) => Promise<CorpusSnapshot>>} */
const loaders = new WeakMap();
/**
 * @param {CorpusGameClient} game
 * @returns {PackMapLike}
 */
function resolveClientPacks(game) {
  try {
    const env = catalog.sourceEnvironment();
    if (env && env.clientPacks === game?.packs && env.packs) return /** @type {PackMapLike} */ (env.packs);
  } catch {
    // Catalog runtime may be disconnected in isolated unit tests.
  }
  return game.packs;
}
/**
 * @param {CorpusGameClient} game
 * @returns {Array<[string, boolean, string]>}
 */
function packEntriesSummary(game) {
  /** @type {Array<[string, boolean, string]>} */
  const out = [];
  const packs = resolveClientPacks(game);
  if (!packs) return out;
  for (const [id, pack] of packs.entries()) {
    if (isFallbackPack(pack)) continue;
    out.push([id, pack.visible, pack.documentName]);
  }
  return out;
}
/** @param {CorpusGameClient} game */
function accessContextKey(game) {
  const status = catalog.getStatus();
  return [
    ['ready', 'unreviewed'].includes(status.status) ? 'readable' : status.status,
    status.revisions?.access,
    game.world?.id, game.user?.id, game.user?.role, game.user?.isGM,
    packEntriesSummary(game)
  ];
}
/**
 * @param {CorpusGameClient} game
 * @param {readonly string[]} fields
 */
function packSnapshotKey(game, fields) {
  const status = catalog.getStatus();
  return JSON.stringify([
    ['ready', 'unreviewed'].includes(status.status) ? 'readable' : status.status,
    status.revisions?.packs, status.revisions?.sources,
    game.world?.id, game.user?.id, game.user?.role, game.user?.isGM,
    game.i18n?.lang,
    Boolean(game.modules.get(TRANSLATION_MODULE)?.active),
    packEntriesSummary(game),
    [...fields].sort()
  ]);
}
/** @param {CorpusGameClient} game */
function titleSnapshotKey(game) {
  const status = catalog.getStatus();
  return JSON.stringify([
    status.revisions?.packs,
    game.i18n?.lang,
    Boolean(game.modules.get(TRANSLATION_MODULE)?.active)
  ]);
}
/** @param {CorpusGameClient} game */
function contextKey(game) {
  const status = catalog.getStatus();
  // Check access on every request/completion, even if no hook was received.
  // Review changes alter catalogFor's live projection, not pack metadata.
  const localSummary = [];
  for (const item of visibleLocalItems(game)) {
    localSummary.push([
      item.uuid, item.name, item.flags?.babele?.originalName ?? item.flags?.neptunium?.englishName ?? item.originalName ?? null,
      item.system?.identifier ?? null, item.system?.type?.value ?? null
    ]);
  }
  return [
    ...accessContextKey(game),
    status.revisions?.review, status.revisions?.names, status.revisions?.sources, status.revisions?.packs,
    game.i18n?.lang,
    Boolean(game.modules.get(TRANSLATION_MODULE)?.active),
    localSummary
  ];
}
/**
 * @param {CorpusGameClient} client
 * @returns {Promise<TitleIndex | null>}
 */
async function fetchTitleIndex(client) {
  if (!client.modules.get(TRANSLATION_MODULE)?.active) return null;
  const path = 'modules/' + TRANSLATION_MODULE + '/translation/cn/titles.json';
  const response = await fetch(foundry.utils.getRoute(path));
  if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), {source: TRANSLATION_MODULE});
  return response.json();
}
/**
 * @param {LoadCorpusOptions} [options]
 * @returns {Promise<CorpusSnapshot>}
 */
export function loadCorpus(options = {}) {
  const rawGame = typeof game !== 'undefined' ? game : undefined;
  if (!rawGame || typeof rawGame !== 'object' || !('modules' in rawGame) || !rawGame.modules) {
    return Promise.reject(new Error('Foundry game is not initialized'));
  }
  const client = /** @type {CorpusGameClient} */ (/** @type {unknown} */ (rawGame));
  let load = loaders.get(client);
  if (!load) {
    /** @type {{ key: string; visibleIds: string[]; data: Awaited<ReturnType<typeof readPackIndexes>> } | null} */
    let cachedPacks = null;
    /** @type {{ key: string; data: TitleIndex | null } | null} */
    let cachedTitles = null;
    load = createCorpusLoader({
      key: () => contextKey(client),
      accessKey: () => accessContextKey(client),
      read: async ({fields}) => {
        let catalogFor;
        try {
          catalogFor = await loadGrouping();
        } catch (cause) {
          throw Object.assign(new Error('Grouping unavailable', {cause}), {source: 'truesight'});
        }
        const packs = resolveClientPacks(client);
        const nextPackKey = packSnapshotKey(client, fields);
        let packData = cachedPacks?.key === nextPackKey
          && !cachedPacks.visibleIds.some(id => packs.get(id)?.visible !== true)
          ? cachedPacks.data : null;
        if (!packData) {
          cachedPacks = null;
          packData = await readPackIndexes(packs, fields);
          if (packSnapshotKey(client, fields) === nextPackKey) cachedPacks = {key: nextPackKey, visibleIds: packData.visibleIds, data: packData};
        }
        const nextTitleKey = titleSnapshotKey(client);
        let titleIndex;
        if (cachedTitles?.key === nextTitleKey) {
          titleIndex = cachedTitles.data;
        } else {
          cachedTitles = null;
          titleIndex = await fetchTitleIndex(client);
          if (titleSnapshotKey(client) === nextTitleKey) cachedTitles = {key: nextTitleKey, data: titleIndex};
        }
        const livePacks = resolveClientPacks(client);
        if (packData.visibleIds.some(id => {
          const live = livePacks.get(id);
          return live?.visible !== true || isFallbackPack(live);
        })
          || [...livePacks.entries()].some(([id, pack]) => pack.visible && pack.documentName === 'Item' && !isFallbackPack(pack) && !packData.indexes.has(id))) {
          throw Object.assign(new Error('Permissions changed while reading indexes'), {source: 'truesight'});
        }
        const localOut = [];
        for (const row of visibleLocalItems(client)) localOut.push(metadata(row, packData.compiled));
        return {
          indexes: packData.indexes,
          sources: packData.sources,
          titleIndex,
          catalogFor,
          localItems: localOut
        };
      }
    });
    loaders.set(client, load);
  }
  return load(options);
}
