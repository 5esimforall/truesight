// @ts-check
/** Name collisions are review candidates, never identity or alias evidence. */
/**
 * @typedef {import('../../../types/api-v1.d.ts').ComparedPair} ComparedPair
 * @typedef {import('../../../types/api-v1.d.ts').NameSetGroupSummary} NameSetGroupSummary
 * @typedef {import('../../../types/api-v1.d.ts').NameSetSummary} NameSetSummary
 * @typedef {import('../../../types/api-v1.d.ts').PairClue} PairClue
 * @typedef {import('../../../types/api-v1.d.ts').ReviewDecision} ReviewDecision
 * @typedef {import('../../../types/api-v1.d.ts').ReviewReason} ReviewReason
 * @typedef {import('../../../types/api-v1.d.ts').ReviewSnapshot} ReviewSnapshot
 * @typedef {import('../../../types/internal.d.ts').DescribedEntry} DescribedEntry
 * @typedef {import('../../../types/internal.d.ts').NameEvidenceItem} NameEvidenceItem
 * @typedef {Map<string, string | null | { key?: string | null; effectiveReason?: string | null }>} KeyMap
 */
const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;
const MULTISPACE = /\s\s+|[\t\r\n\f\v]/;
const ENGLISH_ORIGINAL = /^[A-Za-z][A-Za-z0-9\s'’:,()&.!+/-]*$/;
const BILINGUAL_PREFIX = /^([\p{Script=Han}\s·，、：:（）()《》“”「」『』—-]+)\s+([A-Za-z][A-Za-z0-9\s'’:,()&.!+/-]*)$/u;

/** @param {unknown} value @returns {string} */
export const normalizeName = value => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (PRINTABLE_ASCII.test(trimmed)) {
    const lower = trimmed.toLowerCase();
    return MULTISPACE.test(lower) ? lower.replace(/\s+/g, ' ') : lower;
  }
  return trimmed.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
};
/** @param {readonly string[]} values */
const unique = values => values.length <= 1 ? [...values] : [...new Set(values)].sort();
/** @param {unknown} value @returns {string} */
const json = value => JSON.stringify(value ?? null,(_key,val)=>val instanceof Set?[...val].sort():val===undefined?null:val);
/** @param {unknown} value */
const present = value => value !== undefined && value !== null && value !== '';

/**
 * @param {unknown} value
 * @returns {unknown}
 */
function normalizeFieldValue(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object') return value;
  if (value instanceof Set) {
    /** @type {unknown[]} */
    const out = [];
    for (const v of value) out.push(normalizeFieldValue(v));
    return out.sort();
  }
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) out[i] = normalizeFieldValue(value[i]);
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return JSON.parse(json(value));
  /** @type {Record<string, unknown>} */
  const out = {};
  const record = /** @type {Record<string, unknown>} */ (value);
  for (const key in record) {
    if (Object.hasOwn(record, key)) out[key] = normalizeFieldValue(record[key]);
  }
  return out;
}

/**
 * @param {Record<string, any>} item
 * @param {Record<string, any>} indexed
 * @param {string} original
 * @param {string | null} identifier
 * @returns {NameEvidenceItem[]}
 */
export function nameEvidence(item, indexed, original, identifier) {
  /** @type {NameEvidenceItem[]} */
  const evidence = [];
  const displayKey = normalizeName(item.name);
  if (displayKey && typeof item.name === 'string') evidence.push({key: displayKey, value: item.name, source: 'display'});
  const neptuniumEnglish = (/** @type {unknown} */ v) => (typeof v === 'string' && ENGLISH_ORIGINAL.test(normalizeName(v)) ? v : undefined);
  const originals = [
    indexed.originalName,
    indexed.flags?.babele?.originalName,
    neptuniumEnglish(indexed.flags?.neptunium?.englishName),
    item.originalName,
    item.flags?.babele?.originalName,
    neptuniumEnglish(item.flags?.neptunium?.englishName),
  ];
  let firstOrigKey = '';
  /** @type {Set<string>} */
  const seenOrigKeys = new Set();
  for (let i = 0; i < originals.length; i++) {
    const val = originals[i];
    if (typeof val !== 'string') continue;
    const k = normalizeName(val);
    if (!k || seenOrigKeys.has(k)) continue;
    seenOrigKeys.add(k);
    if (i === 0) firstOrigKey = k;
    evidence.push({key: k, value: val, source: 'original'});
  }
  // Only a complete, corroborated bilingual pair can supply a translated name.
  if (typeof item.name === 'string' && (item.name.indexOf(' ') !== -1 || /\s/.test(item.name))) {
    const bilingual = item.name.normalize('NFKC').match(BILINGUAL_PREFIX);
    if (bilingual) {
      const engNorm = normalizeName(bilingual[2]);
      const origNorm = original && original === indexed.originalName ? firstOrigKey : original ? normalizeName(original) : '';
      if (engNorm === origNorm || engNorm.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') === identifier) {
        const trimmedCn = bilingual[1].trim();
        const k1 = normalizeName(trimmedCn);
        if (k1) evidence.push({key: k1, value: trimmedCn, source: 'bilingual'});
        if (engNorm && engNorm !== k1) evidence.push({key: engNorm, value: bilingual[2], source: 'bilingual'});
      }
    }
  }
  return evidence;
}

/**
 * @param {DescribedEntry} entry
 * @returns {NameEvidenceItem[]}
 */
export function entryNameEvidence(entry) {
  if (entry.nameEvidence) return entry.nameEvidence;
  const item = entry.result.item;
  const indexed = entry._indexed ?? item;
  const orig = entry._originalName ?? '';
  const ev = nameEvidence(item, entry._suppliedName ? {...indexed, originalName: orig} : indexed, orig, entry.id);
  entry.nameEvidence = ev;
  return ev;
}

/**
 * @param {KeyMap} keys
 * @param {string} id
 * @returns {string | null}
 */
function keyOf(keys, id) {
  const v = keys.get(id);
  if (v === undefined || v === null || typeof v === 'string') return v ?? null;
  return v.key ?? null;
}

/** @param {KeyMap} keys @param {string} id */
function isDeterministic(keys, id) {
  const entry=keys.get(id);
  return entry != null && typeof entry === 'object' && entry.effectiveReason === 'deterministic';
}

/**
 * @param {DescribedEntry} entry
 * @returns {Record<string, unknown>}
 */
export function comparisonFields(entry) {
  const system = entry.system, context = entry.context;
  return {
    documentType: entry.documentType ?? null,
    type: entry.type ?? null,
    rules: entry.rules ?? null,
    identifier: entry.id ?? null,
    category: normalizeFieldValue(system.type?.value),
    subtype: normalizeFieldValue(system.type?.subtype),
    baseItem: normalizeFieldValue(system.type?.baseItem),
    owners: normalizeFieldValue(context?.owners),
    requirements: normalizeFieldValue(system.requirements),
    level: normalizeFieldValue(entry.spell ? entry.level : context?.level ?? system.prerequisites?.level),
    prerequisites: normalizeFieldValue(system.prerequisites),
    school: normalizeFieldValue(entry.school),
    rarity: normalizeFieldValue(system.rarity),
    magicalBonus: normalizeFieldValue(system.magicalBonus)
  };
}

// Bind decisions to their complete inputs, including missing/conflicting raw
// context. Changing those inputs reopens review; renaming case/spacing does not.
/**
 * @param {DescribedEntry} entry
 * @returns {string}
 */
export function decisionEvidence(entry) {
  return json([entry.fingerprint,comparisonFields(entry),unique(entryNameEvidence(entry).map(e=>e.key)),entry.system.source??null]);
}
/**
 * @param {ReviewDecision} decision
 * @param {Map<string, DescribedEntry>} described
 * @returns {boolean}
 */
export function decisionCurrent(decision, described) {
  return decision.members.every(id=>{
    const entry=described.get(id);
    return Boolean(entry&&decision.evidence[id]===decisionEvidence(entry));
  });
}
/**
 * @param {ReviewDecision} decision
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
const separatedBy = (decision,a,b) => {
  const sides = decision.sides;
  return Boolean(sides && sides.some((side,index)=>side.includes(a)&&sides[1-index].includes(b)));
};

const physical=new Set(['weapon','equipment','consumable','tool','loot','container','backpack']);
const ruleKinds=new Set(['spell','feat','class','subclass','race','background','facility']);
/** @param {DescribedEntry} e */
const domainOf=e=>e.documentType!=='Item'?e.documentType:ruleKinds.has(e.type)?e.type:physical.has(e.type)?'physical':null;

/**
 * @param {DescribedEntry} a
 * @param {DescribedEntry} b
 * @param {{ keys?: KeyMap; decisions?: readonly ReviewDecision[] }} [options]
 * @returns {Pick<ComparedPair, 'status' | 'basis' | 'reason'>}
 */
export function compareRelationship(a,b,{keys=new Map(),decisions=[]}={}) {
  const ka=keyOf(keys,a.uuid);
  if(ka&&ka===keyOf(keys,b.uuid))return {status:'grouped',
    basis:isDeterministic(keys,a.uuid)||isDeterministic(keys,b.uuid)?'deterministic':'reviewed-group'};
  const explicit=decisions.find(d=>d.kind==='different'&&separatedBy(d,a.uuid,b.uuid));
  if(explicit)return {status:'separate',basis:'user',reason:explicit.reason};
  // Conflicting source evidence cannot prove a generation boundary. Unknown
  // type/category values cannot prove a different kind of rule object either.
  if(!a.sourceConflict&&!b.sourceConflict) {
    if(a.rules&&b.rules&&a.rules!==b.rules)return {status:'separate',basis:'generation'};
    const da=domainOf(a),db=domainOf(b);
    if(da&&db&&da!==db&&a.warning!=='unknown-type'&&a.warning!=='type-context'&&b.warning!=='unknown-type'&&b.warning!=='type-context')return {status:'separate',basis:'object'};
  }
  return {status:'pending',basis:'unresolved'};
}


/**
 * @param {DescribedEntry} a
 * @param {DescribedEntry} b
 * @param {{ keys?: KeyMap; decisions?: readonly ReviewDecision[] }} [options]
 * @returns {Pick<ComparedPair, 'status' | 'basis' | 'reason' | 'clues'>}
 */
export function comparePair(a,b,options={}) {
  const fieldsA=comparisonFields(a),fieldsB=comparisonFields(b);
  /** @type {PairClue[]} */
  const clues=[];
  for(const field in fieldsA) {
    const left=fieldsA[field],right=fieldsB[field];
    const same = left === right || (typeof left === 'object' && typeof right === 'object' && left !== null && right !== null && json(left) === json(right));
    if(!same) clues.push({field,left:left??null,right:right??null,kind:present(left)&&present(right)?'difference':'missing'});
  }
  for(const entry of [a,b])if(entry.warning)clues.push({field:'diagnostic',member:entry.uuid,code:entry.warning,kind:'diagnostic'});
  return {...compareRelationship(a,b,options),clues};
}

/**
 * @param {readonly ReviewDecision[]} decisions
 * @returns {Map<string, Array<[string, number]>>}
 */
export function buildDecisionSides(decisions) {
  /** @type {Map<string, Array<[string, number]>>} */
  const sides = new Map();
  for (let i = 0; i < decisions.length; i++) {
    const decision = decisions[i];
    if (decision.kind !== 'different' || !decision.sides) continue;
    for (let index = 0; index < decision.sides.length; index++) {
      const side = decision.sides[index];
      for (let j = 0; j < side.length; j++) {
        const id = side[j];
        let list = sides.get(id);
        if (!list) { list = []; sides.set(id, list); }
        list.push([decision.key, index]);
      }
    }
  }
  return sides;
}

// Cells share effective membership, its basis and every input that can explain separation.
// Comparing representatives avoids quadratic scans of large edition families;
// member-level differences are still computed for each displayed pair.
/**
 * @param {readonly string[]} members
 * @param {Map<string, DescribedEntry>} described
 * @param {KeyMap} keys
 * @param {Map<string, Array<[string, number]>>} sides
 * @returns {string[][]}
 */
function relationshipCells(members,described,keys,sides) {
  /** @type {Map<string, string[]>} */
  const cells=new Map();
  for(let i=0;i<members.length;i++) {
    const id=members[i], e=/** @type {DescribedEntry} */ (described.get(id)), memberSides=sides.get(id);
    const k=keyOf(keys,id);
    const automatic=isDeterministic(keys,id);
    const typeWarn=e.warning==='unknown-type'||e.warning==='type-context';
    const signature=memberSides
      ? json([k??id,automatic,e.rules,e.sourceConflict,e.documentType,e.type,typeWarn,memberSides])
      : `${k??id}\0${automatic}\0${e.rules}\0${e.sourceConflict}\0${e.documentType}\0${e.type}\0${typeWarn}`;
    let cell=cells.get(signature);
    if(!cell){cell=[];cells.set(signature,cell);}
    cell.push(id);
  }
  return [...cells.values()];
}
/**
 * @param {readonly string[][]} cells
 * @returns {Generator<[string[], string[]], void, undefined>}
 */
function* cellPairs(cells) {
  for(let i=0;i<cells.length;i++)for(let j=i;j<cells.length;j++)if(i!==j||cells[i].length>1)yield [cells[i],cells[j]];
}
/**
 * @param {Map<string, DescribedEntry>} described
 * @param {KeyMap} keys
 * @param {readonly ReviewDecision[]} [decisions]
 * @param {{includeDeterministic?: boolean}} [options]
 * @returns {NameSetSummary[]}
 */
export function buildNameSets(described, keys, decisions=[], {includeDeterministic=false}={}) {
  /** @type {Map<string, string | Set<string>>} */
  const buckets=new Map();
  /** @type {Map<string, NameSetSummary>} */
  const sets=new Map();
  const current=decisions.length?decisions.filter(d=>decisionCurrent(d,described)):[];
  const sides=current.length?buildDecisionSides(current):new Map();
  for(const entry of described.values()){
    const evList=entryNameEvidence(entry);
    for(let i=0;i<evList.length;i++){
      const key=evList[i].key;
      const existing=buckets.get(key);
      if(existing===undefined){
        buckets.set(key,entry.uuid);
      }else if(typeof existing==='string'){
        if(existing!==entry.uuid){
          /** @type {Set<string>} */
          const set=new Set();
          set.add(existing);
          set.add(entry.uuid);
          buckets.set(key,set);
        }
      }else{
        existing.add(entry.uuid);
      }
    }
  }
  for(const [name,ids] of buckets) {
    if(typeof ids==='string'||ids.size<2)continue;
    const members=[...ids].sort();
    const signature=members.some(id=>id.includes('\0'))?JSON.stringify(members):members.join('\0');
    const existingSet=sets.get(signature);
    if(existingSet){existingSet.matches.push(name);continue;}
    // Keep existing reviewed units intact in the presentation.
    let pending=false;
    const cells=relationshipCells(members,described,keys,sides);
    if(cells.length>1 || (cells.length===1 && cells[0].length>1)){
      outerCheck: for(let i=0;i<cells.length;i++){
        for(let j=i;j<cells.length;j++){
          if(i===j && cells[i].length<=1)continue;
          const leftEntry=/** @type {DescribedEntry} */ (described.get(cells[i][0]));
          const rightEntry=/** @type {DescribedEntry} */ (described.get(cells[j][0]));
          const pair=compareRelationship(leftEntry,rightEntry,{keys,decisions:current});
          if(pair.status==='pending'||(includeDeterministic&&pair.basis==='deterministic')){pending=true;break outerCheck;}
        }
      }
    }
    if(!pending)continue;
    /** @type {Map<string, string[]>} */
    const units=new Map();
    let groupCount=0;
    for(let i=0;i<members.length;i++){
      const id=members[i], entryKey=keyOf(keys,id), unitKey=entryKey??id;
      let list=units.get(unitKey);
      if(!list){list=[];units.set(unitKey,list);if(entryKey)groupCount++;}
      list.push(id);
    }
    /** @type {DescribedEntry[]} */
    const entries=new Array(members.length);
    /** @type {Array<Record<string, unknown>>} */
    const fields=new Array(members.length);
    /** @type {Set<ReviewReason>} */
    const warningsSet=new Set();
    for(let i=0;i<members.length;i++){
      const e=/** @type {DescribedEntry} */ (described.get(members[i]));
      entries[i]=e;
      fields[i]=comparisonFields(e);
      if(e.warning)warningsSet.add(e.warning);
    }
    const firstFields=fields[0];
    /** @type {string[]} */
    const differences=[];
    for(const field in firstFields){
      const base=firstFields[field];
      const baseIsObj=typeof base==='object'&&base!==null;
      const baseJson=baseIsObj?json(base):null;
      for(let i=1;i<fields.length;i++){
        const val=fields[i][field];
        if(baseIsObj || (typeof val==='object'&&val!==null)){
          if((baseJson??json(base))!==json(val)){differences.push(field);break;}
        }else if(val!==base){
          differences.push(field);break;
        }
      }
    }
    /** @type {NameSetGroupSummary[]} */
    const groups=[];
    for(const [, unitIds] of units) groups.push({key:keyOf(keys,unitIds[0]),members:unitIds});
    sets.set(signature,{differences,warnings:[...warningsSet].sort(),key:name,name:entries[0].names[0],members,matches:[name],
      groups,entryCount:members.length,groupCount});
  }
  return [...sets.values()].sort((a,b)=>a.key.localeCompare(b.key));
}

/**
 * @param {NameSetSummary} set
 * @param {Map<string, DescribedEntry>} described
 * @param {KeyMap} keys
 * @param {readonly ReviewDecision[]} decisions
 * @param {{ offset?: number; limit?: number }} [options]
 * @returns {{ pairs: ComparedPair[]; total: number; offset: number; limit: number }}
 */
export function nameSetPairs(set,described,keys,decisions,{offset=0,limit=25}={}) {
  const current=decisions.length?decisions.filter(d=>decisionCurrent(d,described)):[];
  /** @type {ComparedPair[]} */
  const result=[];
  const sides=current.length?buildDecisionSides(current):new Map();
  let position=0;
  const cells=relationshipCells(set.members,described,keys,sides);
  outer:for(const status of ['pending','separate','grouped'])for(const [lefts,rights] of cellPairs(cells)) {
    const repLeft=/** @type {DescribedEntry} */ (described.get(lefts[0]));
    const repRight=/** @type {DescribedEntry} */ (described.get(rights[0]));
    if(compareRelationship(repLeft,repRight,{keys,decisions:current}).status!==status)continue;
    const count=lefts===rights?lefts.length*(lefts.length-1)/2:lefts.length*rights.length;
    if(position+count<=offset){position+=count;continue;}
    for(let i=0;i<lefts.length;i++)for(let j=lefts===rights?i+1:0;j<rights.length;j++) {
      if(position++<offset)continue;
      const left=lefts[i],right=rights[j];
      const leftEntry=/** @type {DescribedEntry} */ (described.get(left));
      const rightEntry=/** @type {DescribedEntry} */ (described.get(right));
      result.push({left,right,...comparePair(leftEntry,rightEntry,{keys,decisions:current})});
      if(result.length===limit)break outer;
    }
  }
  return {pairs:result,total:set.members.length*(set.members.length-1)/2,offset,limit};
}

/** Decisions are explicit review records. Incomplete observation retains them
 * but cannot activate them or supply missing evidence. */
/**
 * @param {ReviewSnapshot} snapshot
 * @param {Map<string, DescribedEntry>} described
 * @param {readonly ReviewDecision[]} decisions
 * @param {readonly string[]} [excluded]
 * @returns {ReviewSnapshot}
 */
export function applyNameDecisions(snapshot,described,decisions,excluded=[]) {
  if (!decisions || !decisions.length) {
    snapshot.decisions = [];
    return snapshot;
  }
  snapshot.decisions=structuredClone(/** @type {ReviewDecision[]} */ (decisions));
  const current=decisions.filter(d=>decisionCurrent(d,described)),blocked=new Set(excluded);
  /** @param {string} id */
  const detach=id=>{
    const record=snapshot.records[id];if(!record)return;
    const group=record.key?snapshot.groups[record.key]:undefined;
    if(group){group.members=group.members.filter(member=>member!==id);if(group.members.length<2){
      for(const member of group.members){snapshot.records[member].key=null;snapshot.records[member].reason='no-match';}
      if(record.key)delete snapshot.groups[record.key];
    }}
    record.key=null;record.reason=record.warning??'no-match';
  };
  // Explicit separation wins over automatic identity on later recalculation.
  for(const d of current.filter(d=>d.kind==='different')) {
    const sides=d.sides;
    if(!sides)continue;
    let serial=0;
    for(const [key,group] of Object.entries(snapshot.groups)) {
      if(!sides.every(side=>side.some(id=>group.members.includes(id))))continue;
      // Split a conflicting automatic family along the two reviewed sides.
      // Unmentioned members form their own remainder, never an inferred side.
      const parts=[...sides.map(side=>group.members.filter(id=>side.includes(id))),group.members.filter(id=>!d.members.includes(id))];
      delete snapshot.groups[key];
      for(const part of parts) {
        const splitKey=`reviewed-split:${d.key}:${serial++}`;
        if(part.length>1)snapshot.groups[splitKey]={...group,members:part};
        for(const id of part){snapshot.records[id].key=part.length>1?splitKey:null;snapshot.records[id].reason=part.length>1?null:snapshot.records[id].warning??'no-match';}
      }
    }
  }
  for(const d of current.filter(d=>d.kind==='same')) {
    if(d.members.some(id=>blocked.has(id)))continue;
    if(current.some(other=>other.kind==='different'&&other.sides?.every(side=>side.some(id=>d.members.includes(id)))))continue;
    for(const id of d.members)detach(id);
    const key=d.key,first=described.get(d.members[0]);
    if(!first)continue;
    snapshot.groups[key]={kind:first.kind??'document',rules:first.rules,context:{},risk:null,reason:'reviewed-name',members:[...d.members]};
    for(const id of d.members){
      const e=described.get(id);
      if(!e)continue;
      snapshot.records[id]={fingerprint:e.fingerprint,nameFingerprint:null,key,warning:e.warning,reason:null};
    }
  }
  return snapshot;
}
