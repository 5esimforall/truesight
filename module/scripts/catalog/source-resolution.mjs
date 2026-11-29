// @ts-check
/** @typedef {import('../../../types/api-v1.d.ts').IdentifiedSource} IdentifiedSource */
/** @typedef {import('../../../types/api-v1.d.ts').ParsedCitation} ParsedCitation */
/** @typedef {import('../../../types/api-v1.d.ts').PreparedSourceEnvironment} PreparedSourceEnvironment */
/** @typedef {import('../../../types/api-v1.d.ts').PublicationCatalogInstance} PublicationCatalogInstance */
/** @typedef {import('../../../types/api-v1.d.ts').PublicationRecord} PublicationRecord */
/** @typedef {import('../../../types/api-v1.d.ts').RawSourceField} RawSourceField */
/** @typedef {import('../../../types/api-v1.d.ts').RulesEdition} RulesEdition */
/** @typedef {import('../../../types/api-v1.d.ts').SourceConfidence} SourceConfidence */
/** @typedef {import('../../../types/api-v1.d.ts').SourceContext} SourceContext */
/** @typedef {import('../../../types/api-v1.d.ts').SourceEnvironment} SourceEnvironment */
/** @typedef {import('../../../types/api-v1.d.ts').SourceItemInput} SourceItemInput */
/** @typedef {import('../../../types/api-v1.d.ts').SourcePackLike} SourcePackLike */
/** @typedef {import('../../../types/api-v1.d.ts').SourceReference} SourceReference */
/** @typedef {import('../../../types/api-v1.d.ts').SourceStatus} SourceStatus */
import { buildPublicationCatalog, DEFAULT_PUBLICATION_CATALOG, PublicationCatalog, parseCitationsCached, isVersionNumber, publicationKey } from "./publications.mjs";

const SRD_PATTERN = /\bsrd(?:\b|\d)|\bsystem reference document\b/i;
const EXTERNAL_UUID_PATTERN = /^@[\w]+\[/;
const PACK_TUPLE_CACHE_LIMIT = 2048;
const WORLD_TUPLE_CACHE_LIMIT = 4096;

/** @param {unknown} value */
const text = value => {
  if (typeof value !== "string") return "";
  const len = value.length;
  if (len === 0) return "";
  const c0 = value.charCodeAt(0), cLast = value.charCodeAt(len - 1);
  return c0 > 32 && c0 < 127 && cLast > 32 && cLast < 127 ? value : value.trim();
};
/** @template T @param {T[]} values */
const unique = values => values.length <= 1 ? [...values] : [...new Set(values)];
/** @param {readonly ParsedCitation[]} citations */
const known = citations => {
  if (!citations.length) return [];
  if (citations.length === 1) return citations[0].candidates.length ? citations : [];
  return citations.filter(citation => citation.candidates.length);
};
/** @param {readonly ParsedCitation[]} citations */
const families = citations => {
  /** @type {Set<string>} */
  const set = new Set();
  for (let i = 0; i < citations.length; i++) {
    const candidates = citations[i].candidates;
    for (let j = 0; j < candidates.length; j++) set.add(candidates[j].family);
  }
  return set;
};
/** @param {unknown} value @returns {RulesEdition | null} */
const generation = value => value === "2014" || value === "2024" ? value : null;
/** @param {unknown} value */
const pageText = value => typeof value === "number" && Number.isFinite(value) ? String(value) : text(value);

/**
 * @param {unknown} uuid
 * @returns {string | undefined}
 */
export function extractPackIdFromUuid(uuid) {
  if (typeof uuid !== "string" || !uuid.startsWith("Compendium.")) return undefined;
  const firstDot = uuid.indexOf(".", 11);
  if (firstDot <= 11) return undefined;
  const secondDot = uuid.indexOf(".", firstDot + 1);
  return secondDot > firstDot + 1 ? uuid.slice(11, secondDot) : undefined;
}

/**
 * @param {{ package?: string | null; uuid?: string | null }} item
 * @returns {string | undefined}
 */
export function extractPackId(item) {
  return item.package || extractPackIdFromUuid(item.uuid);
}

/**
 * @param {any} pkg
 * @returns {string}
 */
function singleSourceBook(pkg) {
  const map = pkg?.flags?.dnd5e?.sourceBooks;
  if (!map || typeof map !== "object") return "";
  let first = "";
  for (const key in map) {
    if (!Object.hasOwn(map, key)) continue;
    if (first) return "";
    first = key;
  }
  return first;
}

/**
 * @typedef {{
 *   pack: SourcePackLike | undefined;
 *   packLocation: string;
 *   packageName: string;
 *   packBook: string;
 *   packageBook: string;
 *   packCitations: readonly ParsedCitation[];
 *   pkgCitations: readonly ParsedCitation[];
 *   fallbackKnown: readonly ParsedCitation[];
 *   isSrdPack: boolean;
 *   catalogVersion: number;
 *   tupleCache: Map<string, IdentifiedSource>;
 *   fast14: Map<string, IdentifiedSource>;
 *   fast24: Map<string, IdentifiedSource>;
 *   fastNull: Map<string, IdentifiedSource>;
 * }} PackSourceMeta
 */

/**
 * @param {string | undefined} packId
 * @param {PreparedSourceEnvironment} prepared
 * @returns {PackSourceMeta | null}
 */
export function getPackSourceMeta(packId, prepared) {
  if (!packId) return null;
  const pack = prepared.packs?.get(packId);
  const cache = /** @type {Map<string, PackSourceMeta> | undefined} */ (prepared.packMetaCache);
  const catalog = prepared.sourceCatalog;
  const catalogVersion = catalog instanceof PublicationCatalog ? catalog._version : -1;
  const cached = cache?.get(packId);
  if (cached && cached.pack === pack && (catalogVersion === -1 || cached.catalogVersion === catalogVersion)) return cached;
  const metadata = pack?.metadata;
  const pkg = metadata?.packageType === "system" ? prepared.system : metadata?.packageType === "world" ? prepared.world
    : metadata?.packageName ? prepared.modules?.get(metadata.packageName) : undefined;
  const packLocation = text(pack?.title) || text(metadata?.label);
  const packageName = text(pkg?.title) || text(metadata?.packageName);
  const packBook = text(metadata?.flags?.dnd5e?.sourceBook);
  const packageBook = singleSourceBook(pkg);
  const packCitations = packBook ? parseCitationsCached(packBook, prepared.sourceCatalog, { external: false }) : [];
  const pkgCitations = packageBook ? parseCitationsCached(packageBook, prepared.sourceCatalog, { external: false }) : [];
  const packKnown = known(packCitations);
  const fallbackKnown = packKnown.length ? packKnown : known(pkgCitations);
  const isSrdPack = SRD_PATTERN.test(packBook) || SRD_PATTERN.test(packageBook)
    || SRD_PATTERN.test(text(pack?.title)) || SRD_PATTERN.test(text(metadata?.label));
  /** @type {PackSourceMeta} */
  const meta = {
    pack, packLocation, packageName, packBook, packageBook,
    packCitations, pkgCitations, fallbackKnown, isSrdPack,
    catalogVersion, tupleCache: new Map(),
    fast14: new Map(), fast24: new Map(), fastNull: new Map()
  };
  cache?.set(packId, meta);
  return meta;
}

/** Construct once per permitted index / provider revision, not per keystroke.
 * The cache contains only derived display data and never mutates index entries. */
/**
 * @param {SourceEnvironment} [environment]
 * @returns {PreparedSourceEnvironment}
 */
export function prepareSourceEnvironment(environment = {}) {
  if (environment.sourceCatalog && environment.sourceCache && environment.packMetaCache && environment.sourceTupleCache) {
    return /** @type {PreparedSourceEnvironment} */ (environment);
  }
  const hasProviders = environment.packs || environment.modules || environment.system || environment.sourceBooks
    || environment.externalPublications || environment.publicationProviders || environment.publications;
  const sourceCatalog = environment.sourceCatalog ?? (hasProviders ? buildPublicationCatalog(environment) : DEFAULT_PUBLICATION_CATALOG);
  const catalogVersion = sourceCatalog instanceof PublicationCatalog ? sourceCatalog._version : -1;
  return { ...environment,
    sourceCatalog,
    sourceCache: environment.sourceCache ?? new WeakMap(),
    packMetaCache: environment.packMetaCache ?? new Map(),
    sourceTupleCache: environment.sourceTupleCache ?? { version: catalogVersion, map: new Map() }
  };
}

/**
 * @param {SourceItemInput} item
 * @param {SourceEnvironment} [environment]
 * @returns {SourceContext}
 */
export function sourceContext(item, environment = {}) {
  const uuid = item.uuid ?? "";
  const external = uuid.length > 2 && uuid.charCodeAt(0) === 64 && EXTERNAL_UUID_PATTERN.test(uuid);
  const packId = extractPackId(item);
  const meta = packId && environment.packMetaCache
    ? getPackSourceMeta(packId, /** @type {PreparedSourceEnvironment} */ (environment))
    : null;
  let location, packageName, packBook, packageBook;
  if (meta) {
    location = meta.packLocation || text(item.packageName);
    packageName = meta.packageName;
    packBook = meta.packBook;
    packageBook = meta.packageBook;
  } else {
    const pack = packId ? environment.packs?.get(packId) : undefined, metadata = pack?.metadata;
    const pkg = metadata?.packageType === "system" ? environment.system : metadata?.packageType === "world" ? environment.world
      : metadata?.packageName ? environment.modules?.get(metadata.packageName) : undefined;
    location = text(pack?.title) || text(metadata?.label) || text(item.packageName);
    packageName = text(pkg?.title) || text(metadata?.packageName);
    packBook = text(metadata?.flags?.dnd5e?.sourceBook);
    packageBook = singleSourceBook(pkg);
  }
  const source = item.system?.source;
  const data = source && typeof source === "object" ? source : null;
  return {
    external, origin: external ? "external" : packId ? "compendium" : "world", packId,
    location,
    packageName,
    book: data ? text(data.book) : "", custom: data ? text(data.custom) : "",
    externalSource: external ? text(item.source) : "", rules: data ? generation(text(data.rules)) : null,
    page: data ? pageText(data.page) : "",
    packBook, packageBook
  };
}

/** Resolve independent citation evidence. Raw free text is not a new book.
 * Explicit conflicting evidence is retained, not silently won by a priority
 * order. Containers only supply missing metadata / disambiguate the same family.
 */
/**
 * @param {SourceItemInput} item
 * @param {SourceEnvironment} [environment]
 * @returns {IdentifiedSource}
 */
export function identifySource(item, environment = {}) {
  const cached = environment.sourceCache?.get(item);
  if (cached) return cached;
  const prepared = prepareSourceEnvironment(environment), catalog = prepared.sourceCatalog;
  const uuid = item.uuid ?? "";
  const external = uuid.length > 2 && uuid.charCodeAt(0) === 64 && EXTERNAL_UUID_PATTERN.test(uuid);
  const packId = extractPackId(item);
  const packMeta = packId ? getPackSourceMeta(packId, prepared) : null;
  const source = item.system?.source;
  const data = source && typeof source === "object" ? source : null;
  const book = data ? text(data.book) : "";
  const custom = data ? text(data.custom) : "";
  const externalSource = external ? text(item.source) : "";
  const rules = data ? generation(text(data.rules)) : null;
  const page = data ? pageText(data.page) : "";

  /** @type {Map<string, IdentifiedSource> | null} */
  let tupleMap = null;
  let tupleKey = "";
  let tupleLimit = 0;
  if (catalog instanceof PublicationCatalog) {
    if (!external && packMeta) {
      tupleLimit = PACK_TUPLE_CACHE_LIMIT;
      if (packMeta.packLocation && !custom && !page) {
        tupleMap = rules === "2014" ? packMeta.fast14 : rules === "2024" ? packMeta.fast24 : packMeta.fastNull;
        tupleKey = book;
      } else {
        tupleMap = packMeta.tupleCache;
        tupleKey = packMeta.packLocation
          ? `${book}\0${custom}\0${rules ?? ""}\0${page}`
          : `${book}\0${custom}\0${rules ?? ""}\0${page}\0${text(item.packageName)}`;
      }
    } else if (!packId && prepared.sourceTupleCache) {
      const tupleCache = prepared.sourceTupleCache;
      if (tupleCache.version !== catalog._version) {
        tupleCache.map.clear();
        tupleCache.version = catalog._version;
      }
      tupleMap = tupleCache.map;
      tupleLimit = WORLD_TUPLE_CACHE_LIMIT;
      tupleKey = `${external ? "e" : "w"}\0${text(item.packageName)}\0${external ? externalSource : `${book}\0${custom}`}\0${rules ?? ""}\0${page}`;
    }
    if (tupleMap) {
      const hit = tupleMap.get(tupleKey);
      if (hit) {
        prepared.sourceCache.set(item, hit);
        return hit;
      }
    }
  }

  let location, packageName, packBook, packageBook;
  if (packMeta) {
    location = packMeta.packLocation || text(item.packageName);
    packageName = packMeta.packageName;
    packBook = packMeta.packBook;
    packageBook = packMeta.packageBook;
  } else {
    location = text(item.packageName);
    packageName = "";
    packBook = "";
    packageBook = "";
  }
  const pack = packMeta?.packCitations ?? [];
  const pkg = packMeta?.pkgCitations ?? [];
  const fallback = packMeta?.fallbackKnown ?? [];

  /** @type {readonly ParsedCitation[]} */
  let citations = [];
  /** @type {string[]} */
  let unresolved = [];
  /** @type {'document' | 'external' | 'pack' | 'package'} */
  let basis = "document";
  /** @type {'edition-conflict' | 'source-conflict' | null} */
  let conflict = null;

  if (external) {
    citations = parseCitationsCached(externalSource, catalog, { external: true });
    basis = "external";
  } else {
    const bookCitations = book ? parseCitationsCached(book, catalog, { external: false }) : [];
    const customCitations = custom ? parseCitationsCached(custom, catalog, { external: false }) : [];
    const bookKnown = known(bookCitations), customKnown = known(customCitations);
    if (customKnown.length) {
      citations = customCitations;
      if (bookKnown.length) {
        const customFamilies = families(customKnown), bookFamilies = families(bookKnown);
        for (const family of bookFamilies) {
          if (!customFamilies.has(family)) { conflict = "source-conflict"; break; }
        }
        // A generic PHB citation and explicit PHB 2024 field corroborate each
        // other; PHB 2014 vs PHB 2024 is a conflict, not an arbitrary override.
        /** @type {ParsedCitation[]} */
        const refined = new Array(citations.length);
        for (let i = 0; i < citations.length; i++) {
          const citation = citations[i];
          const cands = citation.candidates;
          /** @type {PublicationRecord[]} */
          const related = [];
          for (let j = 0; j < bookKnown.length; j++) {
            const bCands = bookKnown[j].candidates;
            for (let k = 0; k < bCands.length; k++) {
              const candidate = bCands[k];
              if (cands.some(b => b.family === candidate.family)) related.push(candidate);
            }
          }
          if (!related.length) { refined[i] = citation; continue; }
          const intersection = cands.filter(candidate => related.some(b => b.id === candidate.id));
          if (!intersection.length) { conflict = "edition-conflict"; refined[i] = citation; continue; }
          refined[i] = { ...citation, candidates: intersection };
        }
        citations = refined;
      }
    } else if (bookKnown.length) {
      // Custom text often records the automation version or a credit. It stays
      // in the tooltip but does not hide a valid structured source.book.
      citations = bookCitations;
    } else {
      const explicit = book || custom;
      let implementation = !explicit;
      if (!implementation) {
        if (isVersionNumber(explicit) || /^(?:[\p{L}\s_-]+\s*)?v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(explicit)) {
          implementation = true;
        } else {
          const explicitKey = publicationKey(explicit);
          implementation = (Boolean(location) && publicationKey(location) === explicitKey)
            || (Boolean(packageName) && publicationKey(packageName) === explicitKey)
            || (Boolean(packId) && publicationKey(packId) === explicitKey);
        }
      }
      if (implementation) {
        if (known(pack).length) { citations = pack; basis = "pack"; }
        else if (known(pkg).length) { citations = pkg; basis = "package"; }
      }
      if (!citations.length && explicit) unresolved = [explicit];
    }
  }

  /** @type {SourceReference[]} */
  const references = [];
  /** @type {RulesEdition | null} */
  let edition1 = null;
  let multipleEditions = false;
  let hasAmbiguous = false;
  let hasMultiFamilyAmbiguous = false;

  for (let i = 0; i < citations.length; i++) {
    const citation = citations[i];
    let candidates = citation.candidates;
    if (!candidates.length) { unresolved.push(citation.raw); continue; }
    /** @type {SourceConfidence} */
    let confidence = candidates.length === 1 ? basis : "ambiguous";
    // Only contextual metadata for the SAME book family can disambiguate it.
    if (candidates.length > 1 && !external && fallback.length) {
      /** @type {PublicationRecord | null} */
      let soleMatch = null;
      let matchCount = 0;
      for (let j = 0; j < fallback.length; j++) {
        const fbCands = fallback[j].candidates;
        for (let k = 0; k < fbCands.length; k++) {
          const fbBook = fbCands[k];
          if (candidates.some(b => b.family === fbBook.family)) {
            soleMatch = fbBook;
            if (++matchCount > 1) break;
          }
        }
        if (matchCount > 1) break;
      }
      if (matchCount === 1 && soleMatch) {
        const selected = candidates.filter(b => b.id === soleMatch.id);
        if (selected.length) { candidates = selected; confidence = "container"; }
      }
    }
    if (candidates.length > 1 && rules) {
      const selected = candidates.filter(b => b.rules === rules);
      if (selected.length === 1) { candidates = selected; confidence = "rules"; }
    }
    const record = candidates.length === 1 ? candidates[0] : null;
    if (record) {
      if (record.strictRules && rules && record.rules !== rules) conflict = "edition-conflict";
      if (record.strictRules && record.rules) {
        if (edition1 === null) edition1 = record.rules;
        else if (edition1 !== record.rules) multipleEditions = true;
      }
    } else {
      hasAmbiguous = true;
      if (!hasMultiFamilyAmbiguous && candidates.length > 1) {
        const firstFamily = candidates[0].family;
        for (let k = 1; k < candidates.length; k++) {
          if (candidates[k].family !== firstFamily) { hasMultiFamilyAmbiguous = true; break; }
        }
      }
    }
    references.push({ record, candidates: [...candidates], page: citation.page || (citations.length === 1 ? page : ""), raw: citation.raw, confidence });
  }
  // Two explicit generations in one citation must not leak into either edition
  // filter as a confirmed implementation.
  if (multipleEditions) conflict = "edition-conflict";
  /** @type {SourceStatus} */
  const status = conflict || (!references.length ? "unknown" : hasAmbiguous ? (hasMultiFamilyAmbiguous ? "ambiguous" : "edition-unknown") : unresolved.length ? "partial" : "confirmed");
  /** @type {RawSourceField[]} */
  const raw = [];
  if (book) raw.push({ field: "book", value: book });
  if (custom) raw.push({ field: "custom", value: custom });
  if (externalSource) raw.push({ field: "external", value: externalSource });
  if (packBook) raw.push({ field: "pack", value: packBook });
  if (packageBook) raw.push({ field: "package", value: packageBook });
  /** @type {IdentifiedSource} */
  const result = {
    external, origin: external ? "external" : packId ? "compendium" : "world", packId,
    location, packageName, book, custom, externalSource,
    documentRules: rules, page, packBook, packageBook,
    status, references, unresolved: unique(unresolved),
    rules: conflict === "edition-conflict" ? null : rules || (!multipleEditions ? edition1 : null),
    raw
  };
  if (tupleMap && tupleMap.size < tupleLimit) tupleMap.set(tupleKey, result);
  prepared.sourceCache.set(item, result);
  return result;
}
