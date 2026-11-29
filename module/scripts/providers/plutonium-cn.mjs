// @ts-check
import {validIdentifier} from '../catalog/item-identity.mjs';
import {clonePlain} from '../catalog/state.mjs';
/**
 * @typedef {import('../../../types/foundry.d.ts').PlutoniumDataLoader} PlutoniumDataLoader
 * @typedef {import('../../../types/foundry.d.ts').PlutoniumDataUtil} PlutoniumDataUtil
 * @typedef {import('../../../types/foundry.d.ts').PlutoniumEntity} PlutoniumEntity
 * @typedef {import('../../../types/foundry.d.ts').PlutoniumUrlUtil} PlutoniumUrlUtil
 * @typedef {import('../../../types/foundry.d.ts').QuickInsertSearchItem} QuickInsertSearchItem
 * @typedef {import('../../../types/api-v1.d.ts').RulesEdition} RulesEdition
 * @typedef {import('../../../types/internal.d.ts').ExternalIdentityRecord} ExternalIdentityRecord
 * @typedef {{ tag: string; uid: string; page: string; source: string; hash: string }} CnReference
 */
/** @param {unknown} value */
const key=value=>typeof value==='string'?value.normalize('NFKC').trim().toLowerCase():'';
/** @param {PlutoniumEntity | null | undefined} entity @returns {string | null} */
const english=entity=>[entity?.ENG_name,entity?.name].find(/** @returns {value is string} */ value=>typeof value==='string'&&/^[A-Za-z][A-Za-z\d '\u2019:(),.&!+/-]*$/.test(value))??null;
/** @param {PlutoniumEntity | null | undefined} entity */
const slug=entity=>validIdentifier(key(english(entity)).replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''));
/** @type {Record<string, RulesEdition>} */
const editions={classic:'2014',one:'2024'};
const supported=new Set(['class','classFeature','subclassFeature']);
/**
 * @param {QuickInsertSearchItem | null | undefined} item
 * @returns {CnReference | { error: 'provider-identity' } | null}
 */
export function cnReference(item) {
  if(item?.__source!=='quick-insert'||!/^@(class|classFeature|subclassFeature)\[/.test(item.uuid??''))return null;
  const drag=item.dragData,match=item.uuid?.match(/^@(\w+)\[([^\]]+)\]$/);
  if(!drag||!match||typeof drag.tagTag!=='string'||drag.tagTag!==match[1]||!supported.has(drag.tagTag)||typeof drag.tagText!=='string'
    ||!match[2].startsWith(drag.tagText+'|')||typeof drag.page!=='string'||typeof drag.source!=='string'||typeof drag.hash!=='string')return {error:'provider-identity'};
  return {tag:drag.tagTag,uid:drag.tagText,page:drag.page,source:drag.source,hash:drag.hash};
}

/** Optional read-only provider. No imports, patches, document creation, or
 * static dependency on the CN bundle. All calls use its already-loaded data APIs. */
/**
 * @param {{
 *   module: () => { active?: boolean } | null | undefined;
 *   capabilities: () => { loader?: PlutoniumDataLoader; data?: PlutoniumDataUtil; urls?: PlutoniumUrlUtil };
 * }} deps
 */
export function createPlutoniumCnProvider({module,capabilities}) {
  let epoch=0,loading=false,stopped=false;
  /** @type {Map<string, ExternalIdentityRecord>} */
  let records=new Map();
  return {
    get records(){return records;},get loading(){return loading;},
    invalidate(){epoch++;records=new Map([...records].map(([id])=>[id,{status:'pending',warning:'provider-loading'}]));loading=false;},
    stop(){stopped=true;epoch++;records=new Map();loading=false;},
    /** @param {readonly QuickInsertSearchItem[]} items */
    async refresh(items) {
      if(stopped)return false;
      const turn=++epoch;
      /** @type {Array<{ item: QuickInsertSearchItem; ref: CnReference | { error: 'provider-identity' } }>} */
      const references=[];
      for(let i=0;i<items.length;i++){const item=items[i],ref=cnReference(item);if(ref&&item.uuid)references.push({item,ref});}
      const active=module()?.active===true,api=capabilities();
      const loaderFn=api.loader?.pCacheAndGet,unpackUid=api.data?.proxy?.unpackUid,hashBuilders=api.urls?.URL_TO_HASH_BUILDER;
      const usable=active&&typeof loaderFn==='function'&&typeof unpackUid==='function'
        &&typeof hashBuilders?.['classes.html']==='function';
      records=new Map(references.map(({item,ref})=>[/** @type {string} */ (item.uuid),{status:'pending',warning:'error' in ref?ref.error:(usable?'provider-loading':'provider-unavailable')} ]));
      loading=usable&&references.length>0;
      if(!loading||!loaderFn||!unpackUid||!hashBuilders)return true;
      /** @type {Map<string, Promise<PlutoniumEntity | null | undefined>>} */
      const cache=new Map();
      /** @type {Map<string, ExternalIdentityRecord>} */
      const next=new Map();
      /**
       * @param {string} page
       * @param {string} source
       * @param {string} hash
       */
      const load=(page,source,hash)=>{
        const id=`${page}\0${source}\0${hash}`;
        let cached=cache.get(id);
        if(!cached){cached=Promise.resolve().then(()=>loaderFn(page,source,hash,{isCopy:true}));cache.set(id,cached);}
        return cached;
      };
      let cursor=0;
      const worker=async()=>{while(cursor<references.length&&!stopped&&turn===epoch){const {item,ref}=references[cursor++];
        const itemUuid=/** @type {string} */ (item.uuid);
        try {
          if('error' in ref||(ref.tag==='class'&&item.subType!=='class'))throw Error('provider-identity');
          const entity=await load(ref.page,ref.source,ref.hash);
          if(!entity||key(entity.source)!==key(ref.source))throw Error('provider-identity');
          const uid=unpackUid(ref.tag,ref.uid);
          if(key(uid.name)!==key(entity.name)||key(uid.source)!==key(entity.source))throw Error('provider-identity');
          /** @type {PlutoniumEntity | null | undefined} */
          let parent=entity;
          /** @type {PlutoniumEntity | null | undefined} */
          let child=null;
          if(ref.tag!=='class') {
            if(typeof entity.level!=='number'||!Number.isInteger(entity.level)||entity.level<1||entity.level>20||uid.level!==entity.level
              ||key(uid.className)!==key(entity.className)||key(uid.classSource)!==key(entity.classSource))throw Error('provider-identity');
            const buildClassHash=hashBuilders['classes.html'];
            if(typeof buildClassHash!=='function')throw Error('provider-identity');
            parent=await load('raw_class',String(entity.classSource),buildClassHash({name:entity.className,source:entity.classSource}));
            if(!parent||key(parent.name)!==key(entity.className)||key(parent.source)!==key(entity.classSource))throw Error('provider-identity');
            if(ref.tag==='subclassFeature') {
              const buildSubclassHash=hashBuilders.subclass;
              if(key(uid.subclassShortName)!==key(entity.subclassShortName)||key(uid.subclassSource)!==key(entity.subclassSource)
                ||typeof buildSubclassHash!=='function')throw Error('provider-identity');
              child=await load('raw_subclass',String(entity.subclassSource),buildSubclassHash({name:entity.subclassShortName,shortName:entity.subclassShortName,source:entity.subclassSource,className:entity.className,classSource:entity.classSource}));
              if(!child||key(child.className)!==key(entity.className)||key(child.classSource)!==key(entity.classSource)||key(child.shortName??child.name)!==key(entity.subclassShortName)||key(child.source)!==key(entity.subclassSource))throw Error('provider-identity');
            }
          }
          const rules=typeof parent.edition==='string'?editions[parent.edition]:undefined,identifier=slug(entity),owner=slug(parent),subclass=child&&slug(child);
          const entityEdition=typeof entity.edition==='string'?editions[entity.edition]:undefined;
          if(!rules||!identifier||!owner||(child&&!subclass)||(entityEdition&&entityEdition!==rules))throw Error('provider-identity');
          const context=ref.tag==='class'?{category:'',subtype:'',baseItem:''}:
            {category:'class',subtype:'',baseItem:'',owners:[{type:child?'subclass':'class',identifier:child?subclass:owner,classIdentifier:child?owner:null}],
              level:entity.level,prerequisites:[],requirements:null};
          // Undeclared constraints cannot be silently discarded to form a group.
          if(entity.prerequisite||entity.prerequisites)throw Error('provider-identity');
          next.set(itemUuid,{status:'ready',identifier,rules,context,originalName:english(entity),
            type:ref.tag==='class'?'class':'feat',trace:{provider:'plutonium-cn',...ref,ownerName:english(child??parent),ownerSource:(child??parent).source,edition:parent.edition},
            ruleEntries:clonePlain(entity.entries??[]),page:entity.page??null});
        }catch(error){const msg=error instanceof Error?error.message:'';next.set(itemUuid,{status:'failed',warning:msg==='provider-identity'?'provider-identity':'provider-unavailable',trace:{provider:'plutonium-cn',...ref}});}
      }};
      await Promise.all(Array.from({length:Math.min(8,references.length)},worker));
      if(stopped||turn!==epoch)return false;
      records=module()?.active===true?next:new Map(references.map(({item})=>[/** @type {string} */ (item.uuid),{status:'failed',warning:'provider-unavailable'}]));loading=false;return true;
    }
  };
}
