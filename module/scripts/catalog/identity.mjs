// @ts-check
import { identifySource, prepareSourceEnvironment, extractPackId, extractPackIdFromUuid, getPackSourceMeta } from "./source-resolution.mjs";
import {IDENTITY_FIELDS, DOCUMENT_TYPES, validIdentifier, prepareOwners, itemContext} from "./item-identity.mjs";
import {fingerprintHash} from "./fingerprint.mjs";

import {decisionCurrent, buildDecisionSides, normalizeName} from './name-review.mjs';
import {projectDeterministicCandidate} from './deterministic.mjs';

/**
 * @typedef {import('../../../types/api-v1.d.ts').CanonicalUuidInput} CanonicalUuidInput
 * @typedef {import('../../../types/api-v1.d.ts').CatalogMemberStatus} CatalogMemberStatus
 * @typedef {import('../../../types/api-v1.d.ts').ReviewDecision} ReviewDecision
 * @typedef {import('../../../types/api-v1.d.ts').ReviewGroup} ReviewGroup
 * @typedef {import('../../../types/api-v1.d.ts').ReviewReason} ReviewReason
 * @typedef {import('../../../types/api-v1.d.ts').ReviewRecord} ReviewRecord
 * @typedef {import('../../../types/api-v1.d.ts').ReviewSnapshot} ReviewSnapshot
 * @typedef {import('../../../types/api-v1.d.ts').RulesEdition} RulesEdition
 * @typedef {import('../../../types/internal.d.ts').CatalogInputEnvironment} CatalogInputEnvironment
 * @typedef {import('../../../types/internal.d.ts').CatalogPreparedEnvironment} CatalogPreparedEnvironment
 * @typedef {import('../../../types/internal.d.ts').CatalogSearchItem} CatalogSearchItem
 * @typedef {import('../../../types/internal.d.ts').CatalogSearchResult} CatalogSearchResult
 * @typedef {import('../../../types/internal.d.ts').DescribedEntry} DescribedEntry
 * @typedef {import('../../../types/internal.d.ts').OwnerRegistry} OwnerRegistry
 * @typedef {ReturnType<typeof getPackSourceMeta>} PackSourceMeta
 */

// Metadata only: never load documents, descriptions, activities or effects.
/** @type {readonly string[]} */
export const GROUP_INDEX_FIELDS = Object.freeze(["originalName", "flags.babele.originalName", "flags.neptunium.englishName", "flags.chris-premades.info.identifier", "flags.gambits-premades.gpsUuid", ...IDENTITY_FIELDS]);
export const GROUP_RULE_VERSION = 3;

const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;
const SAFE_JSON_ASCII = /^[\x20-\x21\x23-\x5B\x5D-\x7E]*$/;
const MULTISPACE = /\s\s+|[\t\r\n\f\v]/;
const SRD_PATTERN = /\bsrd(?:\b|\d)|\bsystem reference document\b/i;
const CANONICAL_TYPES = new Set(["Item", ...DOCUMENT_TYPES]);
const DOCUMENT_TYPE_SET = new Set(DOCUMENT_TYPES);
const SPELL_SCHOOLS = new Set(["abj", "con", "div", "enc", "evo", "ill", "nec", "trs"]);

/**
 * @param {unknown} value
 * @returns {string}
 */
function jsonAtom(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return SAFE_JSON_ASCII.test(value) ? '"' + value + '"' : JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return JSON.stringify(value);
}

/** @param {unknown} value */
const text = value => typeof value === "string" ? value.trim() : "";
/** @param {unknown} value */
const english = value => /^[a-z][a-z0-9\s'’:,()&.!+/-]*$/.test(normalizeName(value));
/** @param {unknown} value */
const nameKey = value => {
  const s = text(value);
  if (!s) return "";
  if (PRINTABLE_ASCII.test(s)) {
    const lower = s.toLowerCase();
    return MULTISPACE.test(lower) ? lower.replace(/\s+/g, " ") : lower;
  }
  return s.normalize("NFKC").toLowerCase().replace(/’/g,"'").replace(/\s+/g," ");
};
/** @param {unknown} value */
const slug = value => nameKey(value).replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
const identifier = validIdentifier;
// Current Quick Insert compendium results omit the document type segment.
/**
 * @param {CanonicalUuidInput} item
 * @returns {string}
 */
export function canonicalUuid(item) {
  const uuid = text(typeof item === "string" ? item : item?.uuid);
  if (!uuid.startsWith("Compendium.")) return uuid;
  const type = typeof item === "string" ? "Item" : item?.documentType;
  if (!type || !CANONICAL_TYPES.has(type)) return uuid;
  const d1 = uuid.indexOf(".", 11);
  if (d1 <= 11) return uuid;
  const d2 = uuid.indexOf(".", d1 + 1);
  if (d2 <= d1 + 1 || d2 + 1 >= uuid.length) return uuid;
  if (uuid.indexOf(".", d2 + 1) !== -1) return uuid;
  return uuid.slice(0, d2 + 1) + type + uuid.slice(d2);
}
/**
 * @param {{ excluded?: unknown[] }} [value]
 * @returns {{ excluded: string[] }}
 */
export function normalizeGrouping(value = {}) {
  return {excluded: [...new Set((Array.isArray(value.excluded) ? value.excluded : []).filter(/** @returns {id is string} */ id => typeof id === 'string' && id.length < 500))]};
}
/**
 * @param {CatalogSearchItem} item
 * @param {CatalogInputEnvironment} [environment]
 * @returns {{ rules: RulesEdition | null; conflict: boolean }}
 */
export function editionEvidence(item, environment={}) {
  const source=identifySource(item,environment);
  return {rules:source.rules,conflict:source.status==="edition-conflict"};
}

/**
 * @param {CatalogSearchItem} item
 * @param {string | undefined} packId
 * @param {CatalogInputEnvironment} environment
 * @param {PackSourceMeta} [packMeta]
 * @returns {boolean}
 */
function isSrdItem(item, packId, environment, packMeta = null) {
  /** @type {any} */
  const source = item.system?.source;
  if ((typeof source === "string" && SRD_PATTERN.test(source))
    || (typeof source?.book === "string" && SRD_PATTERN.test(source.book))
    || (typeof source?.custom === "string" && SRD_PATTERN.test(source.custom))
    || (typeof item.packageName === "string" && SRD_PATTERN.test(item.packageName))) {
    return true;
  }
  if (!packId) return false;
  if (packMeta) return packMeta.isSrdPack === true;
  if (environment.packMetaCache) {
    return getPackSourceMeta(packId, /** @type {CatalogPreparedEnvironment} */ (environment))?.isSrdPack === true;
  }
  const pack = environment.packs?.get(packId);
  if (!pack) return false;
  if (SRD_PATTERN.test(text(pack.metadata?.flags?.dnd5e?.sourceBook))
    || SRD_PATTERN.test(text(pack.title))
    || SRD_PATTERN.test(text(pack.metadata?.label))) return true;
  const pkg = pack.metadata?.packageType === "system" ? environment.system : pack.metadata?.packageName ? environment.modules?.get(pack.metadata.packageName) : undefined;
  const map = pkg?.flags?.dnd5e?.sourceBooks;
  if (map && typeof map === "object") {
    let first = null;
    for (const key in map) {
      if (!Object.hasOwn(map, key)) continue;
      if (first !== null) { first = null; break; }
      first = key;
    }
    if (first && SRD_PATTERN.test(text(first))) return true;
  }
  return false;
}

/**
 * @param {CatalogSearchItem} item
 * @param {CatalogInputEnvironment} [environment]
 * @returns {boolean}
 */
export function isSrdSource(item, environment={}) {
  const packId = item.package || extractPackId({uuid: canonicalUuid(item)});
  return isSrdItem(item, packId, environment);
}

/**
 * @param {CatalogSearchItem} item
 * @param {string} uuid
 * @param {string | undefined} packId
 * @param {CatalogPreparedEnvironment} environment
 * @param {PackSourceMeta} [packMeta]
 * @returns {Record<string, any>}
 */
function indexEntry(item, uuid, packId, environment, packMeta = null) {
  if (packId) {
    const lastDot = uuid.lastIndexOf(".");
    const id = lastDot >= 0 ? uuid.slice(lastDot + 1) : uuid;
    const pack = /** @type {{ index?: { get(key: string): Record<string, any> | undefined } } | undefined} */ (packMeta ? packMeta.pack : environment.packs?.get(packId));
    return pack?.index?.get(id) ?? item;
  }
  const parts=uuid.split('.');
  const collection=environment.collections?.get(parts[0]) ?? (parts[0]==='Item'?environment.items:parts[0]==='Actor'?environment.actors:null);
  const document=collection?.get(parts[1]);
  if(parts.length===4) return (parts[2]==='Item'?document?.items:parts[2]==='JournalEntryPage'?document?.pages:null)?.get(parts[3])??item;
  return document??item;
}
/**
 * @param {CatalogSearchItem} item
 * @param {Record<string, any>} entry
 * @param {string | null} identifier
 * @param {string | null | undefined} supplied
 */
function originalNames(item, entry, identifier, supplied) {
  // Preserve the attributed spelling for display/risk review. Automatic
  // correspondence additionally requires unanimous direct English evidence.
  const fields = [supplied, entry.originalName, entry.flags?.babele?.originalName, entry.flags?.neptunium?.englishName];
  if (entry !== item) fields.push(item.originalName, item.flags?.babele?.originalName, item.flags?.neptunium?.englishName);
  let original = '', key = '', conflict = false;
  for (const field of fields) {
    if (!english(field)) continue;
    const normalized = normalizeName(field);
    if (!original) { original = text(field); key = normalized; }
    else if (normalized !== key) conflict = true;
  }
  if (original) return {original, englishKey: conflict ? '' : key};
  // For untranslated or natively bilingual packs without originalName, require
  // the COMPLETE English segment to reproduce the COMPLETE stored identifier.
  // A bilingual prefix may contain only Han text/separators, never skipped
  // English qualifiers. This is corroboration, not arbitrary tail stripping.
  const name=text(item.name).normalize("NFKC");
  let candidate;
  if (english(name)) {
    candidate = name;
  } else if (name.indexOf(' ') !== -1 || /\s/.test(name)) {
    const bilingual = name.match(/^[\p{Script=Han}\s·，、：:（）()《》“”「」『』—-]+\s+([A-Za-z][A-Za-z0-9\s'’:,()&.!+/-]*)$/u);
    candidate = bilingual?.[1];
  }
  const corroborated = candidate && slug(candidate) === identifier ? text(candidate) : '';
  return {original: corroborated, englishKey: normalizeName(corroborated)};
}
/**
 * @param {CatalogSearchResult} result
 * @param {CatalogPreparedEnvironment} environment
 * @returns {DescribedEntry}
 */
function describe(result, environment) {
  const item=result.item,uuid=canonicalUuid(item),external=environment.externalIdentities?.get(uuid),
    supplied=external?.status==='ready'?external:null;
  const packId = item.package || extractPackIdFromUuid(uuid);
  const packMeta = packId && environment.packMetaCache ? getPackSourceMeta(packId, environment) : null;
  const indexed=indexEntry(item,uuid,packId,environment,packMeta);
  const system = indexed === item || item.system === indexed.system ? (item.system ?? {}) : !item.system ? (indexed.system ?? {}) : !indexed.system ? item.system : {...item.system,...indexed.system};
  const type=supplied?.type??item.subType??'';
  const sourceSystem=supplied ? {...system,source:{...system.source,rules:supplied.rules,page:supplied.page}} : system;
  const source=identifySource(sourceSystem.source === item.system?.source ? item :
    {uuid:item.uuid,package:item.package,packageName:item.packageName,source:item.source,system:sourceSystem},environment);
  const id=supplied?.identifier??identifier(system.identifier);
  const {original: name, englishKey}=originalNames(item,indexed,id,supplied?.originalName);
  const spell=(!environment.system?.id||environment.system.id==="dnd5e")&&item.documentType==="Item"&&item.subType==="spell";
  const suppliedConflict=Boolean(supplied&&((system.identifier&&system.identifier!==supplied.identifier)||(item.subType&&item.subType!==supplied.type)));
  const suppliedEdition=Boolean(supplied&&['2014','2024'].includes(system.source?.rules)&&system.source.rules!==supplied.rules);
  /** @type {ReviewReason | null} */
  const warning=suppliedEdition?'edition':suppliedConflict?'context-conflict':external&&!supplied?(external.warning??null):source.status==="edition-conflict"?"edition":source.status==="source-conflict"?"source":
    !spell?null:!source.rules?"rules":!id?"identifier":
    !Number.isInteger(system.level)||system.level<0||system.level>9||!SPELL_SCHOOLS.has(system.school)?"spell":null;
  let base = '';
  /** @type {string | null} */
  let suffixBook = null;
  /** @type {string | null} */
  let nameFingerprint = null;
  let fingerprint = '';
  if (spell) {
    base = nameKey(name);
    if (name.endsWith(')')) {
      const suffix = name.match(/^(.+?)\s+\(([^()]+)\)$/);
      if (suffix) {
        const candidates = environment.sourceCatalog.lookup(suffix[2]);
        if (candidates.length) {
          /** @type {string[]} */
          const references = [];
          for (let i = 0; i < source.references.length; i++) {
            const record = source.references[i].record;
            if (record) references.push(record.id);
          }
          let matched = null, matchCount = 0;
          for (let i = 0; i < candidates.length; i++) if (references.includes(candidates[i].id)) { matched = candidates[i]; if (++matchCount > 1) break; }
          if (matchCount === 1 && matched) { base = nameKey(suffix[1]); suffixBook = matched.id; }
        }
      }
    }
    const statusTag = source.status === "edition-conflict" || source.status === "source-conflict" ? source.status : null;
    fingerprint = fingerprintHash('[' + jsonAtom(item.documentType) + ',' + jsonAtom(item.subType) + ',' + jsonAtom(id) + ',' + jsonAtom(source.rules) + ',' + jsonAtom(system.level ?? null) + ',' + jsonAtom(system.school ?? null) + ',' + jsonAtom(statusTag) + ']');
    nameFingerprint = '[' + jsonAtom(base) + ',' + jsonAtom(suffixBook) + ']';
  }
  const automated=Boolean(indexed.flags?.["chris-premades"]?.info?.identifier || indexed.flags?.["gambits-premades"]?.gpsUuid);
  const packObj = packMeta ? packMeta.pack : (packId ? environment.packs?.get(packId) : undefined);
  const delivery = packObj?.metadata?.flags?.truesight?.delivery;
  /** @type {string[]} */
  const tags = automated ? ["automation"] : [];
  if (delivery === "cold" || delivery === "fallback") tags.push(delivery);
  const names = item.name ? (name ? [item.name, name] : [item.name]) : (name ? [name] : []);
  return {result,uuid,spell,id,rules:source.rules,level:system.level,school:system.school,warning,fingerprint,nameFingerprint,
    subType:item.subType,img:typeof item.img==='string'?item.img:null,contextJson:'null',
    type,system,source,externalContext:supplied?.context,trace:supplied?.trace,
    englishKey,nameEvidence:null,_indexed:indexed,_originalName:name,_suppliedName:Boolean(supplied),
    documentType:item.documentType,sourceConflict:Boolean(suppliedEdition)||["edition-conflict","source-conflict"].includes(source.status),
    origin:text(indexed._stats?.compendiumSource ?? item._stats?.compendiumSource),
    base,suffixBook,names,tags,srd:isSrdItem(item,packId,environment,packMeta),key:null,risk:null,kind:null,
    context:null,reason:null,groupReason:'identifier'};
}
/** @param {DescribedEntry | null | undefined} entry */
const isOwnerEntry = entry => entry?.documentType === 'Item' && ['class', 'subclass', 'race', 'background'].includes(entry.type);

/**
 * @param {string} origin
 * @param {string} documentType
 * @returns {boolean}
 */
function isValidCompendiumOrigin(origin, documentType) {
  if (!origin.startsWith("Compendium.")) return false;
  const d1 = origin.indexOf(".", 11);
  if (d1 <= 11) return false;
  const d2 = origin.indexOf(".", d1 + 1);
  if (d2 <= d1 + 1) return false;
  const d3 = origin.indexOf(".", d2 + 1);
  if (d3 <= d2 + 1) return false;
  return origin.slice(d2 + 1, d3) === documentType && origin.indexOf(".", d3 + 1) === -1 && d3 + 1 < origin.length;
}

/**
 * @param {DescribedEntry} entry
 * @param {OwnerRegistry} owners
 * @param {CatalogPreparedEnvironment} environment
 */
function finalizeEntry(entry, owners, environment) {
  entry.kind=entry.spell?'spell':entry.documentType==='Item'?entry.type:'document';
  entry.context=null;entry.contextJson='null';entry.reason=null;entry.groupReason='identifier';
  if (entry.spell) return;
  const knownDocument=entry.documentType==='Item'||DOCUMENT_TYPE_SET.has(entry.documentType)
    || Object.hasOwn(environment.system?.documentTypes??{},entry.documentType);
  const isItem=entry.documentType==='Item'&&(!environment.system?.id||environment.system.id==='dnd5e');
  /** @type {{ context?: Record<string, unknown>; warning?: ReviewReason }} */
  const identity=isItem?(entry.externalContext?{context:entry.externalContext}:itemContext(entry,owners,environment)):{context:{documentType:entry.documentType,type:entry.type??null}};
  entry.warning=entry.warning||(!knownDocument||identity.warning==='unknown-type'?'unknown-type':isItem&&!entry.rules?'rules':isItem&&!entry.id?'identifier':identity.warning??null);
  entry.context=identity.context??null;
  const origin=entry.origin ? canonicalUuid({uuid:entry.origin,documentType:entry.documentType}) : '';
  const validOrigin=origin ? isValidCompendiumOrigin(origin, entry.documentType) : false;
  if (!isItem) {
    entry.kind='document';
    const selfOrigin=isValidCompendiumOrigin(entry.uuid, entry.documentType)?entry.uuid:null;
    entry.groupReason='origin';
    entry.context={...entry.context,origin:validOrigin?origin:selfOrigin};
    if (!validOrigin&&!selfOrigin) entry.reason='origin';
  } else {
    entry.warning=entry.warning||(!entry.rules?'rules':!entry.id?'identifier':null);
    // Provenance can supply otherwise missing ownership, never resolve an
    // explicit conflict or erase the item's type/generation constraints.
    if (entry.warning==='owner-context'&&validOrigin&&entry.rules&&entry.id) {
      entry.warning=null;entry.groupReason='origin';
      entry.context={origin,category:text(entry.system.type?.value),subtype:text(entry.system.type?.subtype),
        requirements:nameKey(entry.system.requirements),level:entry.system.prerequisites?.level??null,
        prerequisites:[...(entry.system.prerequisites?.items??[])].sort(),classIdentifier:text(entry.system.classIdentifier)};
    }
  }
  const contextJson = entry.context == null ? 'null' : JSON.stringify(entry.context);
  entry.contextJson = contextJson;
  let rawFingerprint = '["identity-v2",' + jsonAtom(entry.documentType) + ',' + jsonAtom(entry.type) + ',' + jsonAtom(entry.id) + ',' + jsonAtom(entry.rules) + ',' + contextJson + ',' + jsonAtom(entry.warning) + ']';
  if(rawFingerprint.length>2000) {
    entry.warning='context-size';entry.context=null;entry.contextJson='null';
    // Oversized metadata never participates in grouping. Bound its diagnostic
    // record without using a lossy signature to establish identity.
    rawFingerprint=JSON.stringify(['context-size',rawFingerprint.length,rawFingerprint.slice(0,1000)]);
  }
  entry.fingerprint = fingerprintHash(rawFingerprint);
}

/**
 * @param {readonly CatalogSearchResult[]} results
 * @param {CatalogInputEnvironment} [environment]
 * @returns {{ entries: Map<string, DescribedEntry>; owners: OwnerRegistry; environment: CatalogPreparedEnvironment }}
 */
export function describeGroupingIndexWithOwners(results, environment={}) {
  const prepared=/** @type {CatalogPreparedEnvironment} */ (prepareSourceEnvironment(environment));
  /** @type {Map<string, DescribedEntry>} */
  const entries=new Map();
  for (let i = 0; i < results.length; i++) {
    const entry=describe(results[i],prepared);
    entries.set(entry.uuid,entry);
  }
  const owners=prepareOwners(entries);
  for (const entry of entries.values()) finalizeEntry(entry, owners, prepared);
  return {entries, owners, environment: prepared};
}

/**
 * @param {readonly CatalogSearchResult[]} results
 * @param {CatalogInputEnvironment} [environment]
 * @returns {Map<string, DescribedEntry>}
 */
export function describeGroupingIndex(results, environment={}) {
  return describeGroupingIndexWithOwners(results, environment).entries;
}

/**
 * @param {Map<string, DescribedEntry> | null | undefined} previousDescribed
 * @param {OwnerRegistry | null | undefined} previousOwners
 * @param {readonly CatalogSearchResult[]} results
 * @param {CatalogInputEnvironment} environment
 * @param {Set<string> | null | undefined} dirtyUuids
 * @returns {{ entries: Map<string, DescribedEntry>; owners: OwnerRegistry; environment: CatalogPreparedEnvironment }}
 */
export function updateDescribedGroupingIndex(previousDescribed, previousOwners, results, environment, dirtyUuids) {
  if (!previousDescribed || !previousOwners || !(dirtyUuids instanceof Set)) {
    return describeGroupingIndexWithOwners(results, environment);
  }
  const prepared = /** @type {CatalogPreparedEnvironment} */ (prepareSourceEnvironment(environment));
  /** @type {Map<string, DescribedEntry>} */
  const nextEntries = new Map();
  /** @type {DescribedEntry[]} */
  const toFinalize = [];
  let ownersChanged = false;
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    const uuid = canonicalUuid(result.item);
    const prev = previousDescribed.get(uuid);
    if (prev && !dirtyUuids.has(uuid) && prev.result.item === result.item) {
      nextEntries.set(uuid, prev.result === result ? prev : {...prev, result});
      continue;
    }
    if (prev && isOwnerEntry(prev)) { ownersChanged = true; break; }
    prepared.sourceCache?.delete(result.item);
    const entry = describe(result, prepared);
    if (isOwnerEntry(entry)) { ownersChanged = true; break; }
    nextEntries.set(uuid, entry);
    toFinalize.push(entry);
  }
  if (!ownersChanged) {
    for (const [uuid, prev] of previousDescribed) {
      if (!nextEntries.has(uuid) && isOwnerEntry(prev)) { ownersChanged = true; break; }
    }
  }
  if (ownersChanged) {
    return describeGroupingIndexWithOwners(results, {...prepared, sourceCache: new WeakMap()});
  }
  for (let i = 0; i < toFinalize.length; i++) finalizeEntry(toFinalize[i], previousOwners, prepared);
  return {entries: nextEntries, owners: previousOwners, environment: prepared};
}
/**
 * @template K, V
 * @param {Map<K, V[]>} map
 * @param {K} key
 * @param {V} value
 */
function addTo(map,key,value) {
  let list = map.get(key);
  if (!list) { list = []; map.set(key, list); }
  list.push(value);
}

/** Construct review records only on request. Projection shares the identity buckets below. */
/**
 * @param {readonly CatalogSearchResult[]} results
 * @param {CatalogInputEnvironment} [environment]
 * @param {{ excluded: string[] }} [preferences]
 * @param {{ includeRisk?: boolean }} [options]
 * @returns {ReviewSnapshot}
 */
export function calculateGrouping(results,environment={},preferences=normalizeGrouping(),{includeRisk=false}={}) {
  return calculateDescribedGrouping(describeGroupingIndex(results,environment),preferences,{includeRisk});
}

// Work on fresh entry records: normalized metadata can be shared across reads
// and previews, while candidate warnings and membership remain computation-local.
/**
 * @param {Map<string, DescribedEntry>} entries
 * @returns {Map<string, DescribedEntry>}
 */
function copyEntries(entries) {
  /** @type {Map<string, DescribedEntry>} */
  const out = new Map();
  for (const [id, entry] of entries) out.set(id, {...entry});
  return out;
}
/**
 * @typedef {{ key: string; members: DescribedEntry[]; risk: 'implementation' | null; reason: string }} GroupingCandidate
 */
/**
 * @param {Map<string, DescribedEntry>} described
 * @param {Set<string>} excluded
 * @param {boolean} includeRisk
 * @param {Record<string, ReviewRecord>} [records] Review diagnostics, not needed to project strict candidates.
 */
function groupingCandidates(described, excluded, includeRisk, records) {
  /** @type {Map<string, DescribedEntry | DescribedEntry[]>} */
  const buckets=new Map();
  for(const entry of described.values()) {
    if(!entry.warning&&!excluded.has(entry.uuid)&&(entry.groupReason!=='origin'||entry.context?.origin)) {
      const key=entry.spell?`spell:${entry.rules}:${entry.id}`:
        '['+jsonAtom(entry.documentType)+','+jsonAtom(entry.type)+','+jsonAtom(entry.rules)+','+jsonAtom(entry.groupReason==='origin'?entry.context?.origin:entry.id)+']';
      const existing = buckets.get(key);
      if (existing === undefined) buckets.set(key, entry);
      else if (Array.isArray(existing)) existing.push(entry);
      else buckets.set(key, [existing, entry]);
    }
  }
  /** @type {Map<string, GroupingCandidate>} */
  const candidates=new Map();
  /** @type {Map<string, GroupingCandidate[]> | null} */
  const names=includeRisk?new Map():null;
  for(const [key,bucket] of buckets) {
    if (!Array.isArray(bucket)) {
      const m = bucket;
      if (m.spell) {
        if (names) {
          /** @type {GroupingCandidate} */
          const candidate = {key, members: [m], risk: null, reason: "identifier"};
          candidates.set(key, candidate);
          if (m.base) addTo(names, `${m.rules}:${m.base}`, candidate);
        }
      } else {
        const contextJson = m.contextJson ?? (m.context == null ? 'null' : JSON.stringify(m.context));
        if (records && key.length + contextJson.length + 1 > 500) {
          const rec = records[m.uuid];
          rec.warning = 'context-size';
          rec.reason = 'context-size';
        }
      }
      continue;
    }
    const members = bucket;
    if(members[0].spell) {
      const level0=members[0].level,school0=members[0].school;
      let spellConflict=false;
      for(let i=1;i<members.length;i++)if(members[i].level!==level0||members[i].school!==school0){spellConflict=true;break;}
      if(spellConflict){
        if (records) for(let i=0;i<members.length;i++){
          const rec=records[members[i].uuid];
          rec.warning="spell";
          rec.reason="spell";
        }
        continue;
      }
      /** @type {GroupingCandidate} */
      const candidate={key,members,risk:null,reason:"identifier"};candidates.set(key,candidate);
      if(names){
        if(members[0].base)addTo(names,`${members[0].rules}:${members[0].base}`,candidate);
        for(let i=1;i<members.length;i++)if(members[i].base&&members[i].base!==members[0].base)addTo(names,`${members[0].rules}:${members[i].base}`,candidate);
      }
    } else {
      /** @type {Map<string, DescribedEntry[]>} */
      const contexts=new Map();
      for (let i=0;i<members.length;i++){
        const m=members[i];
        const contextJson=m.contextJson??(m.context==null?'null':JSON.stringify(m.context));
        addTo(contexts,contextJson,m);
      }
      for (const [contextJson, compatible] of contexts) {
        if (records && contexts.size>1) for (let i=0;i<compatible.length;i++) records[compatible[i].uuid].reason='context-difference';
        const contextKey=key.slice(0,-1)+','+contextJson+']';
        if(contextKey.length>500){
          if (records) for (let i=0;i<compatible.length;i++){
            const rec=records[compatible[i].uuid];
            rec.warning='context-size';
            rec.reason='context-size';
          }
          continue;
        }
        if(compatible.length>1){
          candidates.set(contextKey,{key:contextKey,members:compatible,risk:null,
            reason:compatible[0].groupReason==='origin'?'origin':'item-identity'});
        }
      }
    }
  }
  if(names) for(const related of names.values()) {
    /** @type {GroupingCandidate[]} */
    const clusters=[];
    const seenCluster=new Set();
    for(let i=0;i<related.length;i++){
      const c=related[i];
      if(!seenCluster.has(c)&&candidates.has(c.key)){seenCluster.add(c);clusters.push(c);}
    }
    if(clusters.length<2)continue;
    const members=clusters.flatMap(c=>c.members);
    let baseName=null,baseConflict=false,sig=null,sigConflict=false,hasSuffix=false;
    for(let i=0;i<members.length;i++){
      const e=members[i];
      if(e.base){if(baseName===null)baseName=e.base;else if(baseName!==e.base){baseConflict=true;break;}}
      const s=`${e.level}:${e.school}`;
      if(sig===null)sig=s;else if(sig!==s){sigConflict=true;break;}
      if(e.suffixBook)hasSuffix=true;
    }
    if(baseConflict||sigConflict||baseName===null||!hasSuffix)continue;
    let root=null,rootCount=0;
    for(let i=0;i<clusters.length;i++){
      const c=clusters[i];
      if(c.members.some(e=>e.base&&!e.suffixBook)){root=c;if(++rootCount>1)break;}
    }
    if(rootCount!==1||!root)continue;
    if(clusters.some(c=>c!==root&&c.members.some(e=>!e.suffixBook)))continue;
    for(let i=0;i<clusters.length;i++)if(clusters[i]!==root)candidates.delete(clusters[i].key);
    root.members=members;root.risk="implementation";root.reason="source-suffix";
  }
  return candidates.values();
}

/** @param {DescribedEntry} first @param {ReviewGroup['risk']} risk @param {string} reason @param {string[]} members @returns {ReviewGroup} */
function groupRecord(first, risk, reason, members) {
  /** @type {ReviewGroup} */
  const group = {kind: first.kind ?? 'document', context: first.context, rules: first.rules, risk, reason, members};
  if (typeof first.level === 'number') group.level = first.level;
  if (typeof first.school === 'string') group.school = first.school;
  return group;
}

/**
 * @param {Map<string, DescribedEntry>} described
 * @param {{ excluded?: string[] }} [preferences]
 * @param {{ includeRisk?: boolean }} [options]
 * @returns {ReviewSnapshot}
 */
export function calculateDescribedGrouping(described,preferences=normalizeGrouping(),{includeRisk=false}={}) {
  const excluded=new Set(preferences.excluded??[]);
  /** @type {Record<string, ReviewGroup>} */
  const groups=Object.create(null);
  /** @type {Record<string, ReviewRecord>} */
  const records=Object.create(null);
  for (const entry of described.values()) {
    const warning = excluded.has(entry.uuid) ? 'excluded' : entry.warning;
    records[entry.uuid] = {fingerprint: entry.fingerprint, nameFingerprint: null, key: null, warning,
      reason: warning ?? /** @type {ReviewReason | null} */ (entry.reason) ?? 'no-match'};
  }
  for(const candidate of groupingCandidates(described, excluded, includeRisk, records))if(candidate.members.length>1) {
    const first=candidate.members[0];
    const memberIds=new Array(candidate.members.length);
    for(let i=0;i<candidate.members.length;i++){
      const e=candidate.members[i];
      memberIds[i]=e.uuid;
      const rec=records[e.uuid];
      rec.key=candidate.key;
      rec.reason=null;
      if(candidate.risk)rec.nameFingerprint=e.nameFingerprint;
    }
    memberIds.sort();
    groups[candidate.key]=groupRecord(first, candidate.risk, candidate.reason, memberIds);
  }
  return {version:1,ruleVersion:GROUP_RULE_VERSION,createdAt:Date.now(),includeRisk,records,groups,decisions:[]};
}

/** Project applied review first, then prove any additional links in the visible index. */
/**
 * @param {readonly CatalogSearchResult[]} results
 * @param {CatalogInputEnvironment} [environment]
 * @param {ReviewSnapshot | null} [snapshot]
 * @param {{ excluded?: string[] }} [preferences]
 */
export function buildGroupingCatalog(results,environment={},snapshot=null,preferences=normalizeGrouping()) {
  return buildDescribedGroupingCatalog(describeGroupingIndex(results,environment),snapshot,preferences);
}
/**
 * @param {Map<string, DescribedEntry>} described
 * @param {ReviewSnapshot | null} [snapshot]
 * @param {{ excluded?: readonly string[] }} [preferences]
 * @returns {{ entries: Map<string, DescribedEntry>; groups: Map<string, DescribedEntry[]>; groupRecords: Map<string, ReviewGroup>; changed: number }}
 */
export function buildDescribedGroupingCatalog(described,snapshot=null,preferences=normalizeGrouping()) {
  const entries=copyEntries(described);
  /** @type {Map<string, DescribedEntry[]>} */
  const groups=new Map();
  /** @type {Map<string, ReviewGroup>} */
  const groupRecords=new Map();
  /** @param {string} key @param {DescribedEntry} entry @param {ReviewGroup} [reviewed] */
  function addMember(key, entry, reviewed) {
    addTo(groups, key, entry);
    let record = groupRecords.get(key);
    if (!record) {
      // Membership lists belong to this visible projection, never the world snapshot.
      record = reviewed ? {...reviewed, members: []} : groupRecord(entry, null, 'deterministic', []);
      groupRecords.set(key, record);
    }
    record.members.push(entry.uuid);
  }
  const excluded=new Set(preferences.excluded??[]);
  const confirmed=new Set();
  const decisions=snapshot?.ruleVersion===GROUP_RULE_VERSION
    ? snapshot.decisions.filter(d=>decisionCurrent(d,described)) : [];
  for (const d of decisions) if (d.kind==='same') confirmed.add(d.key);
  const snapRecords=snapshot?.records,snapGroups=snapshot?.groups,validRule=snapshot?.ruleVersion===GROUP_RULE_VERSION;
  /** @type {Map<string, Set<string>>} */
  const memberSets=new Map();
  let changed=0;
  for(const entry of entries.values()) {
    const previous=snapRecords?.[entry.uuid];
    const prevKey=previous?.key;
    const group=prevKey&&snapGroups?snapGroups[prevKey]:undefined,manual=group?.reason==='reviewed-name';
    const current=Boolean(previous&&previous.fingerprint===entry.fingerprint&&(!previous.nameFingerprint||previous.nameFingerprint===entry.nameFingerprint)&&(!manual||confirmed.has(/** @type {string} */ (prevKey))));
    const isExcluded=excluded.has(entry.uuid);
    if(!current||!validRule||(previous?.warning==="excluded")!==isExcluded)changed++;
    if(prevKey&&!current)entry.warning=entry.warning||"identity";
    if(isExcluded)entry.warning="excluded";
    let inGroup=false;
    if(validRule&&current&&(!entry.warning||manual)&&!isExcluded&&group&&prevKey){
      if(group.members.length<=4) inGroup=group.members.includes(entry.uuid);
      else {
        let mset=memberSets.get(prevKey);
        if(!mset){mset=new Set(group.members);memberSets.set(prevKey,mset);}
        inGroup=mset.has(entry.uuid);
      }
    }
    if(inGroup && prevKey && group) {
      entry.key=prevKey;entry.risk=group.risk;entry.kind=group.kind;
      addMember(prevKey, entry, group);
    } else if(current&&previous?.warning&&previous.warning!=="excluded"&&!entry.warning)entry.warning=previous.warning;
    entry.reason=entry.key?null:entry.warning??(current&&previous&&previous.reason!=='excluded'?previous.reason:entry.reason??'awaiting-review');
    entry.status=entry.key?'member':entry.warning==='identity'?'invalidated':
      (entry.warning==='edition'||entry.warning==='source'||entry.warning==='spell'||entry.warning==='context-conflict')?'conflict':
      entry.reason==='awaiting-review'?'pending':'independent';
    entry.effectiveReason=inGroup&&group?(group.reason??entry.reason):entry.reason;
  }
  if(snapRecords)for(const uuid in snapRecords)if(Object.hasOwn(snapRecords,uuid)&&!entries.has(uuid))changed++;
  const sides = buildDecisionSides(decisions);
  for (const candidate of groupingCandidates(described, excluded, false)) {
    for (const [key, additions] of projectDeterministicCandidate(candidate, entries, snapshot, sides)) {
      for (const entry of additions) {
        entry.key = key;
        entry.effectiveReason = entry.reason = 'deterministic';
        entry.status = 'member';
        addMember(key, entry);
      }
    }
  }
  return {entries,groups,groupRecords,changed};
}

/**
 * @param {ReviewSnapshot | { groups?: Record<string, { members: string[] }> } | null | undefined} previous
 * @param {ReviewSnapshot | { records: Record<string, { key: string | null }>; groups: Record<string, { members: string[]; risk?: string | null }> }} next
 * @param {{ excluded?: string[] }} [preferences]
 * @returns {{ added: number; merged: number; split: number; groups: number; joined: number; independent: number; risky: number }}
 */
export function groupingDiff(previous,next,preferences=normalizeGrouping()) {
  const old=previous?.groups??{},groups=next.groups;
  /** @type {Map<string, string>} */
  const before=new Map();
  /** @type {Map<string, string>} */
  const after=new Map();
  for(const key in old){
    if(!Object.hasOwn(old,key))continue;
    const members=old[key].members;
    for(let i=0;i<members.length;i++)before.set(members[i],key);
  }
  for(const key in groups){
    if(!Object.hasOwn(groups,key))continue;
    const members=groups[key].members;
    for(let i=0;i<members.length;i++)after.set(members[i],key);
  }
  let added=0,merged=0,split=0,groupCount=0,risky=0;
  for(const key in groups){
    if(!Object.hasOwn(groups,key))continue;
    groupCount++;
    const g=groups[key];
    if(g.risk)risky++;
    let firstParent=null,hasMultiple=false;
    for(let i=0;i<g.members.length;i++){
      const p=before.get(g.members[i]);
      if(!p)continue;
      if(firstParent===null)firstParent=p;
      else if(firstParent!==p){hasMultiple=true;break;}
    }
    if(firstParent===null)added++;
    if(hasMultiple)merged++;
  }
  for(const key in old){
    if(!Object.hasOwn(old,key))continue;
    const members=old[key].members;
    let firstAfter=null;
    for(let i=0;i<members.length;i++){
      const id=members[i];
      const a=after.get(id)??id;
      if(firstAfter===null)firstAfter=a;
      else if(firstAfter!==a){split++;break;}
    }
  }
  let independent=0;
  const nextRecords=next.records;
  for(const uuid in nextRecords){
    if(Object.hasOwn(nextRecords,uuid)&&!nextRecords[uuid].key)independent++;
  }
  return {added,merged,split,groups:groupCount,joined:after.size,independent,risky};
}
