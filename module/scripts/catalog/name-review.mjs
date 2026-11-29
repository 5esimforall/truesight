/** Name collisions are review candidates, never identity or alias evidence. */
const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;
const MULTISPACE = /\s\s+|[\t\r\n\f\v]/;
const BILINGUAL_PREFIX = /^([\p{Script=Han}\s·，、：:（）()《》“”「」『』—-]+)\s+([A-Za-z][A-Za-z0-9\s'’:,()&.!+/-]*)$/u;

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
const unique = values => values.length <= 1 ? [...values] : [...new Set(values)].sort();
const json = value => JSON.stringify(value ?? null,(_key,value)=>value instanceof Set?[...value].sort():value===undefined?null:value);
const present = value => value !== undefined && value !== null && value !== '';

function normalizeFieldValue(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object') return value;
  if (value instanceof Set) {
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
  const out = {};
  for (const key in value) {
    if (Object.hasOwn(value, key)) out[key] = normalizeFieldValue(value[key]);
  }
  return out;
}

export function nameEvidence(item, indexed, original, identifier) {
  const evidence = [];
  const displayKey = normalizeName(item.name);
  if (displayKey) evidence.push({key: displayKey, value: item.name, source: 'display'});
  const o1 = indexed.originalName, o2 = indexed.flags?.babele?.originalName, o3 = item.originalName, o4 = item.flags?.babele?.originalName;
  const o1Key = o1 !== undefined ? normalizeName(o1) : '';
  if (o1Key) evidence.push({key: o1Key, value: o1, source: 'original'});
  let seen2 = '', seen3 = '';
  if (o2 !== undefined && o2 !== o1) {
    const k = normalizeName(o2);
    if (k && k !== o1Key) { seen2 = k; evidence.push({key: k, value: o2, source: 'original'}); }
  }
  if (o3 !== undefined && o3 !== o1 && o3 !== o2) {
    const k = normalizeName(o3);
    if (k && k !== o1Key && k !== seen2) { seen3 = k; evidence.push({key: k, value: o3, source: 'original'}); }
  }
  if (o4 !== undefined && o4 !== o1 && o4 !== o2 && o4 !== o3) {
    const k = normalizeName(o4);
    if (k && k !== o1Key && k !== seen2 && k !== seen3) evidence.push({key: k, value: o4, source: 'original'});
  }
  // Only a complete, corroborated bilingual pair can supply a translated name.
  if (typeof item.name === 'string' && (item.name.indexOf(' ') !== -1 || /\s/.test(item.name))) {
    const bilingual = item.name.match(BILINGUAL_PREFIX);
    if (bilingual) {
      const engNorm = normalizeName(bilingual[2]);
      const origNorm = original === o1 ? o1Key : original ? normalizeName(original) : '';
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

export function entryNameEvidence(entry) {
  if (entry.nameEvidence) return entry.nameEvidence;
  const item = entry.result.item;
  const indexed = entry._indexed ?? item;
  const orig = entry._originalName ?? '';
  const ev = nameEvidence(item, entry._suppliedName ? {...indexed, originalName: orig} : indexed, orig, entry.id);
  entry.nameEvidence = ev;
  return ev;
}

function keyOf(keys, id) {
  const v = keys.get(id);
  if (v === undefined || v === null || typeof v === 'string') return v ?? null;
  return v.key ?? null;
}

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
export function decisionEvidence(entry) {
  return json([entry.fingerprint,comparisonFields(entry),unique(entryNameEvidence(entry).map(e=>e.key)),entry.system.source??null]);
}
export function decisionCurrent(decision, described) {
  return decision.members.every(id=>described.has(id)&&decision.evidence[id]===decisionEvidence(described.get(id)));
}
const separatedBy = (decision,a,b) => decision.sides.some((side,index)=>side.includes(a)&&decision.sides[1-index].includes(b));

const physical=new Set(['weapon','equipment','consumable','tool','loot','container','backpack']);
const ruleKinds=new Set(['spell','feat','class','subclass','race','background','facility']);
const domainOf=e=>e.documentType!=='Item'?e.documentType:ruleKinds.has(e.type)?e.type:physical.has(e.type)?'physical':null;

export function compareRelationship(a,b,{keys=new Map(),decisions=[]}={}) {
  const ka=keyOf(keys,a.uuid);
  if(ka&&ka===keyOf(keys,b.uuid))return {status:'grouped',basis:'reviewed-group'};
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


export function comparePair(a,b,options={}) {
  const fieldsA=comparisonFields(a),fieldsB=comparisonFields(b),clues=[];
  for(const field in fieldsA) {
    const left=fieldsA[field],right=fieldsB[field];
    const same = left === right || (typeof left === 'object' && typeof right === 'object' && left !== null && right !== null && json(left) === json(right));
    if(!same) clues.push({field,left:left??null,right:right??null,kind:present(left)&&present(right)?'difference':'missing'});
  }
  for(const entry of [a,b])if(entry.warning)clues.push({field:'diagnostic',member:entry.uuid,code:entry.warning,kind:'diagnostic'});
  return {...compareRelationship(a,b,options),clues};
}

function buildDecisionSides(decisions) {
  const sides = new Map();
  for (let i = 0; i < decisions.length; i++) {
    const decision = decisions[i];
    if (decision.kind !== 'different') continue;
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

// Cells share applied membership and every input that can explain separation.
// Comparing representatives avoids quadratic scans of large edition families;
// member-level differences are still computed for each displayed pair.
function relationshipCells(members,described,keys,sides) {
  const cells=new Map();
  for(let i=0;i<members.length;i++) {
    const id=members[i], e=described.get(id), memberSides=sides.get(id);
    const k=keyOf(keys,id);
    const typeWarn=e.warning==='unknown-type'||e.warning==='type-context';
    const signature=memberSides
      ? json([k??id,e.rules,e.sourceConflict,e.documentType,e.type,typeWarn,memberSides])
      : `${k??id}\0${e.rules}\0${e.sourceConflict}\0${e.documentType}\0${e.type}\0${typeWarn}`;
    let cell=cells.get(signature);
    if(!cell){cell=[];cells.set(signature,cell);}
    cell.push(id);
  }
  return [...cells.values()];
}
function* cellPairs(cells) {
  for(let i=0;i<cells.length;i++)for(let j=i;j<cells.length;j++)if(i!==j||cells[i].length>1)yield [cells[i],cells[j]];
}
export function buildNameSets(described, keys, decisions=[]) {
  const buckets=new Map(),sets=new Map();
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
          if(compareRelationship(described.get(cells[i][0]),described.get(cells[j][0]),{keys,decisions:current}).status==='pending'){pending=true;break outerCheck;}
        }
      }
    }
    if(!pending)continue;
    const units=new Map();
    let groupCount=0;
    for(let i=0;i<members.length;i++){
      const id=members[i], entryKey=keyOf(keys,id), unitKey=entryKey??id;
      let list=units.get(unitKey);
      if(!list){list=[];units.set(unitKey,list);if(entryKey)groupCount++;}
      list.push(id);
    }
    const entries=new Array(members.length), fields=new Array(members.length);
    const warningsSet=new Set();
    for(let i=0;i<members.length;i++){
      const e=described.get(members[i]);
      entries[i]=e;
      fields[i]=comparisonFields(e);
      if(e.warning)warningsSet.add(e.warning);
    }
    const firstFields=fields[0], differences=[];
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
    const groups=[];
    for(const [, unitIds] of units) groups.push({key:keyOf(keys,unitIds[0]),members:unitIds});
    sets.set(signature,{differences,warnings:[...warningsSet].sort(),key:name,name:entries[0].names[0],members,matches:[name],
      groups,entryCount:members.length,groupCount});
  }
  return [...sets.values()].sort((a,b)=>a.key.localeCompare(b.key));
}

export function nameSetPairs(set,described,keys,decisions,{offset=0,limit=25}={}) {
  const current=decisions.length?decisions.filter(d=>decisionCurrent(d,described)):[],result=[];
  const sides=current.length?buildDecisionSides(current):new Map();
  let position=0;
  const cells=relationshipCells(set.members,described,keys,sides);
  outer:for(const status of ['pending','separate','grouped'])for(const [lefts,rights] of cellPairs(cells)) {
    if(compareRelationship(described.get(lefts[0]),described.get(rights[0]),{keys,decisions:current}).status!==status)continue;
    const count=lefts===rights?lefts.length*(lefts.length-1)/2:lefts.length*rights.length;
    if(position+count<=offset){position+=count;continue;}
    for(let i=0;i<lefts.length;i++)for(let j=lefts===rights?i+1:0;j<rights.length;j++) {
      if(position++<offset)continue;
      const left=lefts[i],right=rights[j];
      result.push({left,right,...comparePair(described.get(left),described.get(right),{keys,decisions:current})});
      if(result.length===limit)break outer;
    }
  }
  return {pairs:result,total:set.members.length*(set.members.length-1)/2,offset,limit};
}

/** Decisions are explicit review records. Incomplete observation retains them
 * but cannot activate them or supply missing evidence. */
export function applyNameDecisions(snapshot,described,decisions,excluded=[]) {
  if (!decisions || !decisions.length) {
    snapshot.decisions = [];
    return snapshot;
  }
  snapshot.decisions=structuredClone(decisions);
  const current=decisions.filter(d=>decisionCurrent(d,described)),blocked=new Set(excluded);
  const detach=id=>{
    const record=snapshot.records[id];if(!record)return;
    const group=snapshot.groups[record.key];
    if(group){group.members=group.members.filter(member=>member!==id);if(group.members.length<2){
      for(const member of group.members){snapshot.records[member].key=null;snapshot.records[member].reason='no-match';}
      delete snapshot.groups[record.key];
    }}
    record.key=null;record.reason=record.warning??'no-match';
  };
  // Explicit separation wins over automatic identity on later recalculation.
  for(const d of current.filter(d=>d.kind==='different')) {
    let serial=0;
    for(const [key,group] of Object.entries(snapshot.groups)) {
      if(!d.sides.every(side=>side.some(id=>group.members.includes(id))))continue;
      // Split a conflicting automatic family along the two reviewed sides.
      // Unmentioned members form their own remainder, never an inferred side.
      const parts=[...d.sides.map(side=>group.members.filter(id=>side.includes(id))),group.members.filter(id=>!d.members.includes(id))];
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
    if(current.some(other=>other.kind==='different'&&other.sides.every(side=>side.some(id=>d.members.includes(id)))))continue;
    for(const id of d.members)detach(id);
    const key=d.key,first=described.get(d.members[0]);
    snapshot.groups[key]={kind:first.kind,rules:first.rules,context:{},risk:null,reason:'reviewed-name',members:[...d.members]};
    for(const id of d.members){const e=described.get(id);snapshot.records[id]={fingerprint:e.fingerprint,nameFingerprint:null,key,warning:e.warning,reason:null};}
  }
  return snapshot;
}
