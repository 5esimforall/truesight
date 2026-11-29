import { identifySource, prepareSourceEnvironment, extractPackId, extractPackIdFromUuid, getPackSourceMeta } from "./source-resolution.mjs";
import {IDENTITY_FIELDS, DOCUMENT_TYPES, validIdentifier, prepareOwners, itemContext} from "./item-identity.mjs";
import {fingerprintHash, fingerprintsMatch} from "./fingerprint.mjs";

import {decisionCurrent} from './name-review.mjs';

// Metadata only: never load documents, descriptions, activities or effects.
/** @type {readonly string[]} */
export const GROUP_INDEX_FIELDS = Object.freeze(["originalName", "flags.babele.originalName", "flags.chris-premades.info.identifier", "flags.gambits-premades.gpsUuid", ...IDENTITY_FIELDS]);
export const GROUP_RULE_VERSION = 3;

const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;
const SAFE_JSON_ASCII = /^[\x20-\x21\x23-\x5B\x5D-\x7E]*$/;
const MULTISPACE = /\s\s+|[\t\r\n\f\v]/;
const SRD_PATTERN = /\bsrd(?:\b|\d)|\bsystem reference document\b/i;
const CANONICAL_TYPES = new Set(["Item", ...DOCUMENT_TYPES]);
const DOCUMENT_TYPE_SET = new Set(DOCUMENT_TYPES);
const SPELL_SCHOOLS = new Set(["abj", "con", "div", "enc", "evo", "ill", "nec", "trs"]);

function jsonAtom(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return SAFE_JSON_ASCII.test(value) ? '"' + value + '"' : JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return JSON.stringify(value);
}

const text = value => typeof value === "string" ? value.trim() : "";
const english = value => /^[A-Za-z][A-Za-z0-9\s'’:,()&.!+/-]*$/.test(text(value));
const nameKey = value => {
  const s = text(value);
  if (!s) return "";
  if (PRINTABLE_ASCII.test(s)) {
    const lower = s.toLowerCase();
    return MULTISPACE.test(lower) ? lower.replace(/\s+/g, " ") : lower;
  }
  return s.normalize("NFKC").toLowerCase().replace(/’/g,"'").replace(/\s+/g," ");
};
const slug = value => nameKey(value).replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
const identifier = validIdentifier;
// Current Quick Insert compendium results omit the document type segment.
/**
 * @param {import('../../../types/api-v1.d.ts').CanonicalUuidInput} item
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
export function normalizeGrouping(value = {}) {
  return {excluded: [...new Set((Array.isArray(value.excluded) ? value.excluded : []).filter(id => typeof id === 'string' && id.length < 500))]};
}
export function editionEvidence(item, environment={}) {
  const source=identifySource(item,environment);
  return {rules:source.rules,conflict:source.status==="edition-conflict"};
}

function isSrdItem(item, packId, environment, packMeta = null) {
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
    return getPackSourceMeta(packId, environment)?.isSrdPack === true;
  }
  const pack = environment.packs?.get(packId);
  if (!pack) return false;
  if (SRD_PATTERN.test(text(pack.metadata?.flags?.dnd5e?.sourceBook))
    || SRD_PATTERN.test(text(pack.title))
    || SRD_PATTERN.test(text(pack.metadata?.label))) return true;
  const pkg = pack.metadata?.packageType === "system" ? environment.system : environment.modules?.get(pack.metadata?.packageName);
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

export function isSrdSource(item, environment={}) {
  const packId = item.package || extractPackId({uuid: canonicalUuid(item)});
  return isSrdItem(item, packId, environment);
}

function indexEntry(item, uuid, packId, environment, packMeta = null) {
  if (packId) {
    const lastDot = uuid.lastIndexOf(".");
    const id = lastDot >= 0 ? uuid.slice(lastDot + 1) : uuid;
    return (packMeta ? packMeta.pack : environment.packs?.get(packId))?.index?.get(id) ?? item;
  }
  const parts=uuid.split('.');
  const collection=environment.collections?.get(parts[0]) ?? (parts[0]==='Item'?environment.items:parts[0]==='Actor'?environment.actors:null);
  const document=collection?.get(parts[1]);
  if(parts.length===4) return (parts[2]==='Item'?document?.items:parts[2]==='JournalEntryPage'?document?.pages:null)?.get(parts[3])??item;
  return document??item;
}
function originalName(item, entry) {
  let original = null;
  if (english(entry.originalName)) original = entry.originalName;
  else if (english(entry.flags?.babele?.originalName)) original = entry.flags.babele.originalName;
  else if (english(item.originalName)) original = item.originalName;
  else if (english(item.flags?.babele?.originalName)) original = item.flags.babele.originalName;
  if (original !== null) return text(original);
  // For untranslated or natively bilingual packs without originalName, require
  // the COMPLETE English segment to reproduce the COMPLETE stored identifier.
  // A bilingual prefix may contain only Han text/separators, never skipped
  // English qualifiers. This is corroboration, not arbitrary tail stripping.
  const name=text(item.name);
  let candidate;
  if (english(name)) {
    candidate = name;
  } else if (name.indexOf(' ') !== -1 || /\s/.test(name)) {
    const bilingual = name.match(/^[\p{Script=Han}\s·，、：:（）()《》“”「」『』—-]+\s+([A-Za-z][A-Za-z0-9\s'’:,()&.!+/-]*)$/u);
    candidate = bilingual?.[1];
  }
  return candidate&&slug(candidate)===item.system?.identifier?text(candidate):"";
}
function describe(result, environment) {
  const item=result.item,uuid=canonicalUuid(item),external=environment.externalIdentities?.get(uuid),
    supplied=external?.status==='ready'?external:null;
  const packId = item.package || extractPackIdFromUuid(uuid);
  const packMeta = packId && environment.packMetaCache ? getPackSourceMeta(packId, environment) : null;
  const indexed=indexEntry(item,uuid,packId,environment,packMeta);
  const system = indexed === item || item.system === indexed.system ? (item.system ?? {}) : !item.system ? (indexed.system ?? {}) : !indexed.system ? item.system : {...item.system,...indexed.system};
  const type=supplied?.type??item.subType;
  const source=identifySource(supplied?{uuid:item.uuid,source:item.source,system:{...system,source:{...system.source,rules:supplied.rules,page:supplied.page}}}:item,environment);
  const id=supplied?.identifier??identifier(system.identifier),name=supplied?.originalName??originalName(item,indexed);
  const spell=(!environment.system?.id||environment.system.id==="dnd5e")&&item.documentType==="Item"&&item.subType==="spell";
  const suppliedConflict=supplied&&((system.identifier&&system.identifier!==supplied.identifier)||(item.subType&&item.subType!==supplied.type));
  const suppliedEdition=supplied&&['2014','2024'].includes(system.source?.rules)&&system.source.rules!==supplied.rules;
  const warning=suppliedEdition?'edition':suppliedConflict?'context-conflict':external&&!supplied?external.warning:source.status==="edition-conflict"?"edition":source.status==="source-conflict"?"source":
    !spell?null:!source.rules?"rules":!id?"identifier":
    !Number.isInteger(system.level)||system.level<0||system.level>9||!SPELL_SCHOOLS.has(system.school)?"spell":null;
  let base = '', suffixBook = null, nameFingerprint = null, fingerprint = '';
  if (spell) {
    base = nameKey(name);
    if (name.endsWith(')')) {
      const suffix = name.match(/^(.+?)\s+\(([^()]+)\)$/);
      if (suffix) {
        const candidates = environment.sourceCatalog.lookup(suffix[2]);
        if (candidates.length) {
          const references = [];
          for (let i = 0; i < source.references.length; i++) if (source.references[i].record) references.push(source.references[i].record.id);
          let matched = null, matchCount = 0;
          for (let i = 0; i < candidates.length; i++) if (references.includes(candidates[i].id)) { matched = candidates[i]; if (++matchCount > 1) break; }
          if (matchCount === 1) { base = nameKey(suffix[1]); suffixBook = matched.id; }
        }
      }
    }
    const statusTag = source.status === "edition-conflict" || source.status === "source-conflict" ? source.status : null;
    fingerprint = fingerprintHash('[' + jsonAtom(item.documentType) + ',' + jsonAtom(item.subType) + ',' + jsonAtom(id) + ',' + jsonAtom(source.rules) + ',' + jsonAtom(system.level ?? null) + ',' + jsonAtom(system.school ?? null) + ',' + jsonAtom(statusTag) + ']');
    nameFingerprint = '[' + jsonAtom(base) + ',' + jsonAtom(suffixBook) + ']';
  }
  const automated=Boolean(indexed.flags?.["chris-premades"]?.info?.identifier || indexed.flags?.["gambits-premades"]?.gpsUuid);
  const names = item.name ? (name ? [item.name, name] : [item.name]) : (name ? [name] : []);
  return {result,uuid,spell,id,rules:source.rules,level:system.level,school:system.school,warning,fingerprint,nameFingerprint,
    subType:item.subType,img:typeof item.img==='string'?item.img:null,contextJson:'null',
    type,system,source,externalContext:supplied?.context,trace:supplied?.trace,
    nameEvidence:null,_indexed:indexed,_originalName:name,_suppliedName:Boolean(supplied),
    documentType:item.documentType,sourceConflict:Boolean(suppliedEdition)||["edition-conflict","source-conflict"].includes(source.status),
    origin:text(indexed._stats?.compendiumSource ?? item._stats?.compendiumSource),
    base,suffixBook,names,tags:automated?["automation"]:[],srd:isSrdItem(item,packId,environment,packMeta),key:null,risk:null,kind:null};
}
const isOwnerEntry = entry => entry?.documentType === 'Item' && ['class', 'subclass', 'race', 'background'].includes(entry.type);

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

function finalizeEntry(entry, owners, environment) {
  entry.kind=entry.spell?'spell':entry.documentType==='Item'?entry.type:'document';
  entry.context=null;entry.contextJson='null';entry.reason=null;entry.groupReason='identifier';
  if (entry.spell) return;
  const knownDocument=entry.documentType==='Item'||DOCUMENT_TYPE_SET.has(entry.documentType)
    || Object.hasOwn(environment.system?.documentTypes??{},entry.documentType);
  const isItem=entry.documentType==='Item'&&(!environment.system?.id||environment.system.id==='dnd5e');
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

export function describeGroupingIndexWithOwners(results, environment={}) {
  environment=prepareSourceEnvironment(environment);
  const entries=new Map();
  for (let i = 0; i < results.length; i++) {
    const entry=describe(results[i],environment);
    entries.set(entry.uuid,entry);
  }
  const owners=prepareOwners(entries);
  for (const entry of entries.values()) finalizeEntry(entry, owners, environment);
  return {entries, owners, environment};
}

export function describeGroupingIndex(results, environment={}) {
  return describeGroupingIndexWithOwners(results, environment).entries;
}

export function updateDescribedGroupingIndex(previousDescribed, previousOwners, results, environment, dirtyUuids) {
  if (!previousDescribed || !previousOwners || !(dirtyUuids instanceof Set)) {
    return describeGroupingIndexWithOwners(results, environment);
  }
  environment = prepareSourceEnvironment(environment);
  const nextEntries = new Map();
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
    environment.sourceCache?.delete(result.item);
    const entry = describe(result, environment);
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
    return describeGroupingIndexWithOwners(results, {...environment, sourceCache: new WeakMap()});
  }
  for (let i = 0; i < toFinalize.length; i++) finalizeEntry(toFinalize[i], previousOwners, environment);
  return {entries: nextEntries, owners: previousOwners, environment};
}
function addTo(map,key,value) {
  let list = map.get(key);
  if (!list) { list = []; map.set(key, list); }
  list.push(value);
}

/** Explicit computation, never invoked by ordinary search/index refresh. */
export function calculateGrouping(results,environment={},preferences=normalizeGrouping(),{includeRisk=false}={}) {
  return calculateDescribedGrouping(describeGroupingIndex(results,environment),preferences,{includeRisk});
}

// Work on fresh entry records: normalized metadata can be shared across reads
// and previews, while candidate warnings and membership remain computation-local.
function copyEntries(entries) {
  const out = new Map();
  for (const [id, entry] of entries) out.set(id, {...entry});
  return out;
}
export function calculateDescribedGrouping(described,preferences=normalizeGrouping(),{includeRisk=false}={}) {
  const buckets=new Map(),excluded=new Set(preferences.excluded??[]);
  const groups=Object.create(null),records=Object.create(null);
  for(const entry of described.values()) {
    const isExcluded = excluded.has(entry.uuid);
    records[entry.uuid] = {
      fingerprint: entry.fingerprint,
      nameFingerprint: null,
      key: null,
      warning: isExcluded ? "excluded" : entry.warning,
      reason: isExcluded ? "excluded" : entry.warning ?? entry.reason ?? "no-match"
    };
    if(!entry.warning&&!isExcluded&&(entry.groupReason!=='origin'||entry.context?.origin)) {
      const key=entry.spell?`spell:${entry.rules}:${entry.id}`:
        '['+jsonAtom(entry.documentType)+','+jsonAtom(entry.type)+','+jsonAtom(entry.rules)+','+jsonAtom(entry.groupReason==='origin'?entry.context.origin:entry.id)+']';
      const existing = buckets.get(key);
      if (existing === undefined) buckets.set(key, entry);
      else if (Array.isArray(existing)) existing.push(entry);
      else buckets.set(key, [existing, entry]);
    }
  }
  const candidates=new Map(),names=includeRisk?new Map():null;
  for(const [key,bucket] of buckets) {
    if (!Array.isArray(bucket)) {
      const m = bucket;
      if (m.spell) {
        if (names) {
          const candidate = {key, members: [m], risk: null, reason: "identifier"};
          candidates.set(key, candidate);
          if (m.base) addTo(names, `${m.rules}:${m.base}`, candidate);
        }
      } else {
        const contextJson = m.contextJson ?? (m.context == null ? 'null' : JSON.stringify(m.context));
        if (key.length + contextJson.length + 1 > 500) {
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
        for(let i=0;i<members.length;i++){
          const rec=records[members[i].uuid];
          rec.warning="spell";
          rec.reason="spell";
        }
        continue;
      }
      const candidate={key,members,risk:null,reason:"identifier"};candidates.set(key,candidate);
      if(names){
        if(members[0].base)addTo(names,`${members[0].rules}:${members[0].base}`,candidate);
        for(let i=1;i<members.length;i++)if(members[i].base&&members[i].base!==members[0].base)addTo(names,`${members[0].rules}:${members[i].base}`,candidate);
      }
    } else {
      const contexts=new Map();
      for (let i=0;i<members.length;i++){
        const m=members[i];
        const contextJson=m.contextJson??(m.context==null?'null':JSON.stringify(m.context));
        addTo(contexts,contextJson,m);
      }
      for (const [contextJson, compatible] of contexts) {
        if (contexts.size>1) for (let i=0;i<compatible.length;i++) records[compatible[i].uuid].reason='context-difference';
        const contextKey=key.slice(0,-1)+','+contextJson+']';
        if(contextKey.length>500){
          for (let i=0;i<compatible.length;i++){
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
  for(const candidate of candidates.values())if(candidate.members.length>1) {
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
    groups[candidate.key]={kind:first.kind,context:first.context,rules:first.rules,level:first.level,school:first.school,risk:candidate.risk,reason:candidate.reason,members:memberIds};
  }
  return {version:1,ruleVersion:GROUP_RULE_VERSION,createdAt:Date.now(),includeRisk,records,groups,decisions:[]};
}

/** Applied membership only. New/changed/unauthorized records never acquire a
 * family during refresh; names and package versions are not identities. */
export function buildGroupingCatalog(results,environment={},snapshot=null,preferences=normalizeGrouping()) {
  return buildDescribedGroupingCatalog(describeGroupingIndex(results,environment),snapshot,preferences);
}
export function buildDescribedGroupingCatalog(described,snapshot=null,preferences=normalizeGrouping()) {
  const entries=copyEntries(described),groups=new Map(),groupMemberIds=new Map(),excluded=new Set(preferences.excluded??[]);
  const confirmed=new Set();
  const decisions=snapshot?.decisions;
  if(decisions?.length){
    for(let i=0;i<decisions.length;i++){
      const d=decisions[i];
      if(d.kind==='same'&&decisionCurrent(d,described))confirmed.add(d.key);
    }
  }
  const snapRecords=snapshot?.records,snapGroups=snapshot?.groups,validRule=snapshot?.ruleVersion===GROUP_RULE_VERSION;
  const memberSets=new Map();
  let changed=0;
  for(const entry of entries.values()) {
    const previous=snapRecords?.[entry.uuid];
    const prevKey=previous?.key;
    const group=prevKey&&snapGroups?.[prevKey],manual=group?.reason==='reviewed-name';
    const current=previous&&fingerprintsMatch(previous.fingerprint,entry.fingerprint)&&(!previous.nameFingerprint||previous.nameFingerprint===entry.nameFingerprint)&&(!manual||confirmed.has(prevKey));
    const isExcluded=excluded.has(entry.uuid);
    if(!current||!validRule||(previous?.warning==="excluded")!==isExcluded)changed++;
    if(prevKey&&!current)entry.warning=entry.warning||"identity";
    if(isExcluded)entry.warning="excluded";
    let inGroup=false;
    if(validRule&&current&&(!entry.warning||manual)&&!isExcluded&&group){
      if(group.members.length<=4) inGroup=group.members.includes(entry.uuid);
      else {
        let mset=memberSets.get(prevKey);
        if(!mset){mset=new Set(group.members);memberSets.set(prevKey,mset);}
        inGroup=mset.has(entry.uuid);
      }
    }
    if(inGroup) {
      entry.key=prevKey;entry.risk=group.risk;entry.kind=group.kind;
      let bucket=groups.get(prevKey);
      let idList;
      if(!bucket){
        bucket=[];groups.set(prevKey,bucket);
        idList=[];groupMemberIds.set(prevKey,idList);
      }else{
        idList=groupMemberIds.get(prevKey);
      }
      bucket.push(entry);
      idList.push(entry.uuid);
    } else if(current&&previous?.warning&&previous.warning!=="excluded"&&!entry.warning)entry.warning=previous.warning;
    entry.reason=entry.key?null:entry.warning??(current&&previous.reason!=='excluded'?previous.reason:entry.reason??'awaiting-review');
    entry.status=entry.key?'member':entry.warning==='identity'?'invalidated':
      (entry.warning==='edition'||entry.warning==='source'||entry.warning==='spell'||entry.warning==='context-conflict')?'conflict':
      entry.reason==='awaiting-review'?'pending':'independent';
    entry.effectiveReason=inGroup?(group.reason??entry.reason):entry.reason;
  }
  if(snapRecords)for(const uuid in snapRecords)if(Object.hasOwn(snapRecords,uuid)&&!entries.has(uuid))changed++;
  return {entries,groups,groupMemberIds,changed};
}

export function groupingDiff(previous,next,preferences=normalizeGrouping()) {
  const old=previous?.groups??{},groups=next.groups;
  const before=new Map(),after=new Map();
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
