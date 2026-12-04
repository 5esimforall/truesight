// @ts-check
import {catalog} from './catalog/api.mjs';
import {renderNameSet,renderDecisionPreview} from './review-names.mjs';
import {memberSources} from './review-member.mjs';
import {reviewRows, filterReviewRows} from './review-model.mjs';
/**
 * @typedef {import('../../types/api-v1.d.ts').CatalogIndexedMemberEntry} CatalogIndexedMemberEntry
 * @typedef {import('../../types/api-v1.d.ts').CatalogPreview} CatalogPreview
 * @typedef {import('../../types/api-v1.d.ts').CatalogReadResult} CatalogReadResult
 * @typedef {import('../../types/api-v1.d.ts').NameDecisionSummary} NameDecisionSummary
 * @typedef {import('../../types/api-v1.d.ts').NameReviewSummary} NameReviewSummary
 * @typedef {import('../../types/api-v1.d.ts').NameSetSummary} NameSetSummary
 * @typedef {import('../../types/api-v1.d.ts').RuleEvidenceResult} RuleEvidenceResult
 * @typedef {import('./review-model.mjs').ReviewRow} ReviewRow
 * @typedef {NameSetSummary & { nameReview: true; rules?: undefined; change?: undefined; risk?: undefined }} NameReviewRow
 * @typedef {NameDecisionSummary & { nameDecision: true; name: string; rules?: undefined }} NameDecisionRow
 * @typedef {ReviewRow | NameReviewRow | NameDecisionRow} AnyDisplayRow
 * @typedef {{
 *   view: CatalogReadResult;
 *   preview: CatalogPreview | null;
 *   rows: ReviewRow[];
 *   names: NameReviewSummary;
 *   nameRows: NameReviewRow[];
 *   independentReasons: string[];
 *   counts: { names: number; all: number; changes: number; added: number; adjusted: number; removed: number; risk: number; independent: number };
 * }} RenderModelCache
 */
/**
 * @param {string} key
 * @param {object} [data]
 * @returns {string}
 */
const t = (key, data = {}) => {
  const i18n = typeof game !== 'undefined' ? game.i18n : undefined;
  const template = i18n ? i18n.localize(`TRUESIGHT.${key}`) : `TRUESIGHT.${key}`;
  const record = /** @type {Record<string, unknown>} */ (data);
  return template.replace(/\{([^}]+)\}/g, (token, name) => Object.hasOwn(record, name) ? String(record[name]) : token);
};
/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string | null} [text]
 * @param {string} [cls]
 * @returns {HTMLElementTagNameMap[K]}
 */
const node = (tag, text, cls) => {const el=document.createElement(tag);if(text)el.textContent=text;if(cls)el.className=cls;return el;};
export function reviewWindowClass() {
 const BaseApplicationV2 = /** @type {typeof foundry.applications.api.ApplicationV2} */ (
  typeof foundry !== 'undefined' && foundry?.applications?.api?.ApplicationV2
   ? foundry.applications.api.ApplicationV2
   : class {}
 );
 return class ReviewWindow extends BaseApplicationV2 {
  static DEFAULT_OPTIONS={classes:['truesight-review','truesight-theme'],window:{title:'TRUESIGHT.Menu.Name',resizable:true,minimizable:true},position:{width:880,height:680}};
  /**
   * @param {{ memberUuid?: string | null; window?: Record<string, unknown>; [key: string]: unknown }} [options]
   */
  constructor({memberUuid = null, ...options}={}) {
   const windowOptions = options.window && typeof options.window === 'object' ? options.window : undefined;
   super(/** @type {Record<string, any>} */ ({...options,window:{...windowOptions,title:t('Menu.Name')}}));
   if (memberUuid !== null && (typeof memberUuid !== 'string' || !memberUuid.trim())) throw new Error(t('Error.invalid-options'));
   /** @type {string | null} */
   this.memberUuid = memberUuid;
   /** @type {boolean} */
   this.focusContext = Boolean(memberUuid);
   /** @type {Element | null} */
   this.returnFocus = memberUuid && typeof document !== 'undefined' ? document.activeElement : null;
   /** @type {number | null} */
   this.reviewHook = null;
  }
  /** @override */
  async _renderHTML() {
   if (!catalog.getStatus().canManage) throw new Error(t('UI.Forbidden'));
   /** @type {CatalogReadResult | null} */
   let view = null;
   /** @type {CatalogPreview | null} */
   let preview = null;
   let mode='current', filter='all', page=0, busy=false, pairOffset=0;
   /** @type {string | undefined} */
   let selected;
   let locateUuid = this.memberUuid, focusPreview=false, focusSelection=false;
   /** @type {Map<string, string>} */
   const nameDrafts=new Map();
   const root=node('div',null,'ts-review'), toolbar=node('header',null,'ts-toolbar'), tabs=node('nav',null,'ts-tabs'), filters=node('nav',null,'ts-filters');
   const message=node('p',null,'ts-message');message.setAttribute('role','status');
   const error=node('p',null,'ts-error');error.setAttribute('role','alert');
   const search=node('input');search.type='search';search.placeholder=t('Grouping.Find');search.setAttribute('aria-label',t('Grouping.Find'));
   const reason=node('select');reason.setAttribute('aria-label',t('UI.ReasonFilter'));reason.value='';
   const body=node('div',null,'ts-body'), rail=node('div',null,'ts-rail'), list=node('div',null,'ts-list'), pagination=node('nav',null,'ts-pagination'), detail=node('section',null,'ts-detail');
   detail.setAttribute('aria-label',t('UI.Details'));
   const footer=node('footer',null,'ts-footer'), summary=node('span'), actions=node('div',null,'ts-actions');
   /** @type {Map<string, RuleEvidenceResult>} */
   const ruleEvidence=new Map();
   /** @param {unknown} err @returns {string} */
   const errorText = err => {
    const code = err && typeof err === 'object' && 'code' in err && typeof err.code === 'string' ? err.code : '';
    const msg = err instanceof Error ? err.message : String(err);
    const i18n = typeof game !== 'undefined' ? game.i18n : undefined;
    return t('Grouping.Error',{message:code && i18n?.has?.(`TRUESIGHT.Error.${code}`)?t(`Error.${code}`):msg});
   };
   /** @param {any} el @returns {number} */
   const readScrollTop = el => (el && typeof el.scrollTop === 'number' && Number.isFinite(el.scrollTop) ? el.scrollTop : 0);
   /** @param {any} el @param {number} value */
   const writeScrollTop = (el, value) => {
    if (el && typeof el.scrollTop === 'number') el.scrollTop = Math.max(0, value);
   };
   /**
    * @param {string} key
    * @param {() => void | Promise<void>} action
    * @returns {HTMLButtonElement}
    */
   const button=(key,action)=>{const b=node('button',t(key));b.type='button';b.onclick=async()=>{if(busy||b.disabled)return;const focusKey=document.activeElement===b?b.getAttribute?.('data-ts-focus'):null;busy=true;error.textContent='';refreshActions();try{await action();}catch(e){if(e&&typeof e==='object'&&'code' in e&&e.code==='preview-stale'){resetPreview();load();}error.textContent=errorText(e);}finally{busy=false;render();if(focusPreview){/** @type {HTMLElement | null} */ (detail.querySelector?.('.ts-exclusion-preview'))?.focus?.({preventScroll:true});focusPreview=false;}else if(focusSelection){/** @type {HTMLElement | null} */ (list.querySelector?.('.ts-row[aria-pressed=true]'))?.focus?.({preventScroll:true});focusSelection=false;}else if(focusKey)/** @type {HTMLElement | undefined} */ ([...(root.querySelectorAll?.('[data-ts-focus]')??[])].find(el=>el.getAttribute('data-ts-focus')===focusKey))?.focus?.({preventScroll:true});}};return b;};
   const risk=node('input');risk.type='checkbox';risk.checked=Boolean(catalog.getStatus().includeRisk);
   const options=node('details',null,'ts-options'), optionLabel=node('label');optionLabel.append(risk,node('span',t('Grouping.IncludeRisk')));const optionMenu=node('div',null,'ts-menu');optionMenu.append(optionLabel);options.append(node('summary',t('UI.Options')),optionMenu);
   const resetPreview=()=>{preview=null;mode='current';filter='all';page=0;selected=undefined;};
   const load=()=>{try{view=catalog.read();}catch(e){view=null;error.textContent=errorText(e);}render();};
   const rebuild=button('UI.Recalculate',async()=>{message.textContent=t('UI.Computing');await catalog.whenReady();view=catalog.read();preview=catalog.preview({includeRisk:risk.checked});mode='preview';filter='changes';page=0;selected=undefined;render();});
   const current=button('UI.Current',()=>{mode='current';filter=filter==='names'?'names':'all';page=0;selected=undefined;render();});
   const pending=button('UI.Preview',()=>{mode='preview';filter='changes';page=0;selected=undefined;render();});
   const discard=button('UI.Discard',()=>{const names=filter==='names',target=preview?.exclusion?.request.uuid;resetPreview();if(names)filter='names';if(target){locateUuid=target;focusSelection=true;}render();});
   const apply=button('UI.Apply',async()=>{if(!preview)return;message.textContent=t('UI.Saving');const names=filter==='names',target=preview.exclusion?.request.uuid;await catalog.apply(preview.id);resetPreview();if(names)filter='names';if(target){locateUuid=target;focusSelection=true;}load();});apply.className='ts-primary';
   const undo=button('Grouping.Undo',async()=>{await catalog.undo();resetPreview();load();});
   const excluded=button('UI.Excluded',()=>{mode='current';filter='excluded';page=0;selected=undefined;render();});
   const decisions=button('Names.Decisions',()=>{mode='current';filter='decisions';page=0;selected=undefined;render();});
   const more=node('details',null,'ts-options');const moreMenu=node('div',null,'ts-menu');moreMenu.append(decisions,excluded,undo);more.append(node('summary',t('UI.More')),moreMenu);
   tabs.append(current,pending);toolbar.append(tabs,options,rebuild,more);
   const choices=/** @type {const} */ (['names','all','changes','added','adjusted','removed','risk','independent']);
   /** @type {Map<typeof choices[number], HTMLButtonElement>} */
   const filterButtons=new Map();
   for(const key of choices){const b=button(`UI.Filter.${key}`,()=>{filter=key;page=0;selected=undefined;pairOffset=0;render();});filterButtons.set(key,b);filters.append(b);}
   const includeDeterministic=node('input');includeDeterministic.type='checkbox';
   const deterministicOption=node('label');deterministicOption.append(includeDeterministic,node('span',t('Names.IncludeDeterministic')));
   const prev=button('UI.Previous',()=>{page--;render();}), next=button('UI.Next',()=>{page++;render();}), pageLabel=node('span');pagination.append(prev,pageLabel,next);
   const refreshActions=()=>{const s=catalog.getStatus();rebuild.disabled=busy||!['ready','unreviewed'].includes(s.status);apply.disabled=busy||!s.canPublish||!preview?.applicable||mode!=='preview';discard.disabled=busy;pending.disabled=busy||!preview;current.disabled=busy;undo.disabled=busy||!s.canPublish||!s.canUndo;risk.disabled=busy;for(const b of filterButtons.values())b.disabled=busy;};
   /** @param {string} id */
   const member=(id)=>{
    const rawEntry=view?.entries.get(id);
    const e=rawEntry && 'names' in rawEntry ? rawEntry : undefined;
    const card=node('article',null,'ts-member'),row=node('div',null,'ts-member-row');
    if(e?.img){const image=node('img',null,'ts-member-image');image.src=e.img;image.alt='';image.loading='lazy';image.onerror=()=>{image.hidden=true;};row.append(image);}
    const text=node('div',null,'ts-member-text'),name=node('span',e?.names?.[0]??id,'ts-member-name');name.title=name.textContent;
    const source=e?.evidence?.source;
    const subtitle=node('span',[e?.rules,source?.packageName,source?.location].filter(Boolean).join(' · '),'ts-member-subtitle');subtitle.title=subtitle.textContent;
    text.append(name,subtitle);row.append(text);
    const badges=node('div',null,'ts-sources');
    for(const data of memberSources(source,status=>t('UI.Source.'+status))){const badge=node('span',data.label,'ts-source'+(data.warning?' ts-source-warning':''));badge.title=data.title||data.label;badges.append(badge);}
    row.append(badges);card.append(row);
    const tech=node('details',null,'ts-technical');tech.append(node('summary',t('UI.Technical')),node('code',id));
    const copy=button('UI.Copy',()=>navigator.clipboard.writeText(id));tech.append(copy);card.append(tech);
    if(mode==='current' && (e?.key || rawEntry?.reason==='excluded')) {
      const advanced=node('details',null,'ts-exclusion-actions');
      advanced.append(node('summary',t('Exclusion.Advanced')),node('p',t('Exclusion.Scope')));
      const restore=rawEntry?.reason==='excluded';
      const action=button(restore?'Exclusion.Restore':'Exclusion.Exclude',()=>{
        preview=catalog.previewExclusion({uuid:id,excluded:!restore});focusPreview=true;mode='preview';filter='all';page=0;selected=undefined;render();
      });
      action.setAttribute('data-ts-focus',`exclusion:${id}`);
      advanced.append(action);card.append(advanced);
    }
    return card;
   };
   /** @type {RenderModelCache | null} */
   let renderCache = null;
   /** @type {{ model: RenderModelCache; filter: string; query: string; reasonValue: string; visible: AnyDisplayRow[] } | null} */
   let visibleCache = null;
   /** @type {Map<string, HTMLButtonElement>} */
   let renderedRowByKey = new Map();
   /** @type {Map<string, AnyDisplayRow>} */
   let currentSliceByKey = new Map();
   /** @type {RenderModelCache | null} */
   let renderedListModel = null;
   let renderedListSig = '';
   let renderedListContext = '';
   /** @type {string | null} */
   let renderedDetailKey = null;

   /** @param {AnyDisplayRow | undefined} row @returns {string | null} */
   const detailKeyFor = row => {
    if (!view) return null;
    if (mode === 'preview' && preview?.exclusion) {
     return `exclusion:${preview.exclusion.request.uuid}:${preview.id}`;
    }
    if (!row) return `${mode}:empty`;
    return `${mode}:${filter}:${row.key}`;
   };

   /** @param {AnyDisplayRow | undefined} row */
   const populateDetail = row => {detail.replaceChildren();
    if(mode==='preview' && view)renderDecisionPreview({preview,detail,view,t,node});
    if(mode==='preview' && preview?.exclusion && view) {
      const change=preview.exclusion,section=node('section',null,'ts-risk ts-exclusion-preview');
      section.setAttribute('role','status');section.tabIndex=-1;
      section.append(node('h2',t(change.request.excluded?'Exclusion.PreviewExclude':'Exclusion.PreviewRestore')),
        node('p',t('Exclusion.Scope')),node('h3',t('Exclusion.Target')),member(change.request.uuid),
        node('h3',t('UI.Before')));
      const affected=new Set(change.members);
      for(const group of view.groups.values()) if (group.members.some(id=>affected.has(id))) {
        const groupSection=node('section',null,'ts-exclusion-group');
        groupSection.append(node('h4',t('UI.Members',{count:group.members.length})));
        for(const id of group.members)groupSection.append(member(id));section.append(groupSection);
      }
      for(const id of affected)if(!view.entries.get(id)?.key)section.append(member(id));
      section.append(node('h3',t('UI.After')));
      for(const group of preview.groups.filter(g=>g.members.some(m=>affected.has(m.uuid)))) {
        const groupSection=node('section',null,'ts-exclusion-group');
        groupSection.append(node('h4',t('UI.Members',{count:group.members.length})));
        for(const m of group.members)groupSection.append(member(m.uuid));section.append(groupSection);
      }
      for(const item of preview.independent.filter(e=>affected.has(e.uuid))) {
        section.append(node('p',t('Grouping.Review.'+item.reason)),member(item.uuid));
      }
      section.append(node('p',t(change.request.excluded?'Exclusion.ExcludeEffect':change.restored?'Exclusion.RestoreEffect':'Exclusion.RestorePending')));
      detail.append(section);return;
    }
    if(row && 'nameDecision' in row && row.nameDecision){
      detail.append(node('h2',row.name),node('p',t('Names.Decision.'+row.kind)),node('p',row.reason),node('p',t(row.current?'Names.EvidenceCurrent':'Names.EvidenceChanged')));
      for(const [index,side] of (row.sides??[row.members]).entries()){if(row.sides)detail.append(node('h3',t('Names.Side',{number:index+1})));for(const id of side)detail.append(member(id));}
      detail.append(button('Names.Revoke',()=>{preview=catalog.previewNameDecision({kind:'revoke',key:row.key});mode='preview';filter='names';page=0;selected=undefined;pairOffset=0;render();}));return;
    }
    if(row && 'nameReview' in row && row.nameReview && view){renderNameSet({row,detail,view,includeDeterministic:includeDeterministic.checked,previewId:mode==='preview'?preview?.id:undefined,catalog,t,node,button,member,pairOffset,drafts:nameDrafts,ruleEvidence,
      onPairPage:offset=>{pairOffset=offset;render();},onDecision:request=>{
        preview=catalog.previewNameDecision(request);mode='preview';filter='names';page=0;selected=undefined;pairOffset=0;render();
      }});return;}
    if(!row){detail.append(node('p',t('UI.Select')));return;}
    const reviewRow=/** @type {ReviewRow} */ (row);
    detail.append(node('h2',reviewRow.name),node('p',[reviewRow.rules,t(`UI.Change.${reviewRow.change}`)].filter(Boolean).join(' · ')));
    if(reviewRow.risk)detail.append(node('p',t('UI.RiskHint'),'ts-risk'));
    detail.append(node('h3',t('UI.Basis')),node('p',t(reviewRow.independent?`Grouping.Review.${reviewRow.reason}`:`Grouping.Reason.${reviewRow.reason}`)));
    const rawFirst=view?.entries.get(reviewRow.members[0]);
    const first=rawFirst && 'evidence' in rawFirst ? rawFirst : undefined;
    if(first?.evidence)detail.append(node('p',[first.evidence.identifier,first.evidence.level!=null?t('UI.Level',{level:first.evidence.level}):null,first.evidence.school?t('UI.School.'+first.evidence.school):null].filter(Boolean).join(' · ')));
    if(first?.type)detail.append(node('p',t('UI.IdentityType',{type:first.type})));
    const identity=/** @type {{ category?: string; subtype?: string; owners?: Array<{ type?: string; identifier?: string; classIdentifier?: string }>; level?: number; origin?: string } | null | undefined} */ (first?.evidence?.context);
    if(identity?.category)detail.append(node('p',t('UI.IdentityCategory',{category:[identity.category,identity.subtype].filter(Boolean).join(' / ')})));
    if(identity?.owners?.length)detail.append(node('p',t('UI.IdentityOwner',{owner:identity.owners.map(o=>[o.type,o.identifier,o.classIdentifier].filter(Boolean).join(' / ')).join(', ')})));
    if(identity?.level!=null)detail.append(node('p',t('UI.PrerequisiteLevel',{level:identity.level})));
    if(identity?.origin)detail.append(node('p',t('UI.IdentityOrigin',{origin:identity.origin})));
    if(mode==='preview'&&['adjusted','removed'].includes(reviewRow.change)){detail.append(node('h3',t('UI.Before')));for(const old of reviewRow.previous){const section=node('section');section.append(node('p',t('UI.Members',{count:old.members.length})));for(const id of old.members)section.append(member(id));detail.append(section);}detail.append(node('h3',t('UI.After')));}
    if(reviewRow.change==='removed')detail.append(node('p',t('UI.Dissolved')));else for(const id of reviewRow.members)detail.append(member(id));
   };

   /** @param {AnyDisplayRow | undefined} row */
   const showDetail = row => {
    const nextDetailKey = detailKeyFor(row);
    const prevDetailScrollTop = nextDetailKey && nextDetailKey === renderedDetailKey ? readScrollTop(detail) : 0;
    populateDetail(row);
    writeScrollTop(detail, prevDetailScrollTop);
    renderedDetailKey = nextDetailKey;
   };

   const syncRowSelection = () => {
    for (const [key, btn] of renderedRowByKey) {
     btn.setAttribute('aria-pressed', String(selected === key));
    }
   };
   /**
    * @param {boolean} isPreview
    * @param {CatalogReadResult} currentView
    * @returns {RenderModelCache}
    */
   const getModel = (isPreview, currentView) => {
    const previewRef = isPreview ? preview : null;
    if (renderCache && renderCache.view === currentView && renderCache.preview === previewRef) return renderCache;
    const rows = reviewRows(currentView, previewRef);
    const names = catalog.readNameReview({previewId: previewRef?.id,includeDeterministic:includeDeterministic.checked});
    /** @type {NameReviewRow[]} */
    const nameRows = names.sets.map(set => ({...set, nameReview: true}));
    /** @type {Set<string>} */
    const reasonsSet = new Set();
    const counts = {names: names.count, all: 0, changes: 0, added: 0, adjusted: 0, removed: 0, risk: 0, independent: 0};
    for (let i = 0; i < rows.length; i++) {
     const r = rows[i];
     if (r.independent) {
      counts.independent++;
      if (r.reason != null) reasonsSet.add(r.reason);
     } else {
      counts.all++;
      if (r.risk) counts.risk++;
      if (r.change === 'added') { counts.added++; counts.changes++; }
      else if (r.change === 'adjusted') { counts.adjusted++; counts.changes++; }
      else if (r.change === 'removed') { counts.removed++; counts.changes++; }
     }
    }
    const independentReasons = ['', ...reasonsSet];
    visibleCache = null;
    renderCache = {view: currentView, preview: previewRef, rows, names, nameRows, independentReasons, counts};
    return renderCache;
   };
   const render=()=>{
    if(!catalog.getStatus().canManage){void this.close();return;}
    const isPreview=Boolean(mode==='preview'&&preview);current.setAttribute('aria-pressed',String(!isPreview));pending.setAttribute('aria-pressed',String(isPreview));
    apply.hidden=discard.hidden=!isPreview;
    const status=catalog.getStatus();
    message.textContent=preview?.retained?t('UI.Retained',{count:preview.retained}):status.canPublish?'':t(`Error.${status.publishReason}`);
    const focusedRow=document.activeElement?.getAttribute?.('data-row-key');
    if(!view){
      renderedRowByKey.clear();currentSliceByKey.clear();renderedListModel=null;renderedListSig='';renderedListContext='';renderedDetailKey=null;
      list.replaceChildren();detail.replaceChildren();summary.textContent='';prev.disabled=next.disabled=true;refreshActions();return;
    }
    const activeView=view;
    const model=getModel(isPreview, activeView);
    const rows=model.rows;
    let contextMissing=false;
    /** @type {string | null} */
    let locatedKey=null;
    if(locateUuid) {
      const targetUuid=locateUuid;
      const target=rows.find(row=>row.members.includes(targetUuid));
      if(target) {
        filter=target.independent?(target.reason==='excluded'?'excluded':'independent'):'all';
        search.value='';reason.value='';selected=target.key;locatedKey=target.key;
        page=Math.floor(filterReviewRows(rows,activeView,filter).findIndex(row=>row.key===target.key)/50);
        error.textContent='';
      } else {contextMissing=true;error.textContent=t('Exclusion.ContextUnavailable');}
      locateUuid=null;
    }
    const nameRows=model.nameRows;
    const query=search.value, needle=query.trim().toLocaleLowerCase();
    /** @param {string} id */
    const entryNames = id => {
      const e = activeView.entries.get(id);
      return e && 'names' in e ? e.names : [];
    };
    const matchedNames=filter==='names'
      ?(needle?nameRows.filter(row=>[row.name,...row.matches,...row.members.flatMap(entryNames)].join(' ').toLocaleLowerCase().includes(needle)):nameRows)
      :nameRows;
    deterministicOption.hidden=filter!=='names';
    reason.hidden=filter!=='independent';const reasonValue=reason.value;reason.replaceChildren();
    for(const key of model.independentReasons){const option=node('option',key?t('Grouping.Review.'+key):t('UI.AllReasons'));option.value=key;reason.append(option);}reason.value=reasonValue;
    /** @type {NameDecisionRow[]} */
    const decisionRows=filter==='decisions'?catalog.readNameDecisions().map(d=>({...d,nameDecision:/** @type {const} */ (true),name:entryNames(d.members[0])[0]??d.key})).filter(d=>!needle||[d.name,d.reason].join(' ').toLocaleLowerCase().includes(needle)):[];
    /** @type {AnyDisplayRow[]} */
    let visible;
    if (filter==='decisions') visible=decisionRows;
    else if (filter==='names') visible=matchedNames;
    else if (visibleCache && visibleCache.model===model && visibleCache.filter===filter && visibleCache.query===query && visibleCache.reasonValue===reasonValue) {
      visible=visibleCache.visible;
    } else {
      visible=filterReviewRows(rows,activeView,filter,query);
      if (filter==='independent' && reasonValue) visible=visible.filter(row=>('reason' in row ? row.reason : undefined)===reasonValue);
      visibleCache={model,filter,query,reasonValue,visible};
    }
    for(const [key,b]of filterButtons){b.hidden=!isPreview&&['changes','added','adjusted','removed'].includes(key);b.setAttribute('aria-pressed',String(filter===key));b.textContent=`${t('UI.Filter.'+key)} · ${model.counts[key]}`;}
    page=Math.max(0,Math.min(page,Math.ceil(visible.length/50)-1));const slice=visible.slice(page*50,page*50+50);
    if(!slice.some(r=>r.key===selected)){selected=contextMissing?undefined:slice[0]?.key;pairOffset=0;}
    currentSliceByKey=new Map(slice.map(r=>[r.key,r]));
    const listContext=JSON.stringify([isPreview,filter,query,reasonValue,page]);
    const listSig=JSON.stringify([listContext,slice.map(r=>r.key)]);
    const canReuseList=filter!=='decisions'&&slice.length>0&&renderedListModel===model&&renderedListSig===listSig&&renderedRowByKey.size===slice.length;
    if(canReuseList){
      syncRowSelection();
    } else {
      const prevListScrollTop=listContext===renderedListContext?readScrollTop(list):0;
      list.replaceChildren();
      renderedRowByKey.clear();
      for(const row of slice){
        const b=node('button');b.type='button';b.className='ts-row';b.setAttribute('data-row-key',row.key);b.setAttribute('aria-pressed',String(selected===row.key));b.title=row.name;
        b.onclick=()=>{
          if(busy||b.disabled)return;
          if(selected===row.key)return;
          selected=row.key;pairOffset=0;
          syncRowSelection();
          showDetail(currentSliceByKey.get(row.key));
          refreshActions();
        };
        if('nameReview' in row && row.nameReview){
          const nameRow = row;
          const countText = t('Names.SetSummary',{entries:nameRow.entryCount,groups:nameRow.groupCount});
          b.replaceChildren(node('strong',nameRow.name),node('span',[nameRow.rules,countText,''].filter(Boolean).join(' · ')));
          const clues=[...nameRow.differences.map(field=>t('Names.Field.'+field)),...nameRow.warnings.map(code=>t('Grouping.Review.'+code))].join(' · ');
          if(clues){const note=node('span',t('Names.Clues',{clues}));note.title=note.textContent;b.append(note);}
        } else {
          const countText = t('UI.Members',{count:row.members.length});
          const changeText = isPreview && 'change' in row ? t('UI.Change.'+row.change) : ('risk' in row && row.risk ? '⚠' : '');
          b.replaceChildren(node('strong',row.name),node('span',[row.rules,countText,changeText].filter(Boolean).join(' · ')));
        }
        renderedRowByKey.set(row.key,b);
        list.append(b);
      }
      if(!slice.length)list.append(node('p',t(!activeView.reviewed&&!isPreview&&filter==='all'&&!search.value?'UI.Empty':'UI.NoResults')));
      writeScrollTop(list,prevListScrollTop);
      if(focusedRow){renderedRowByKey.get(focusedRow)?.focus?.({preventScroll:true});}
      renderedListModel=model;renderedListSig=listSig;renderedListContext=listContext;
    }
    if(locatedKey){renderedRowByKey.get(locatedKey)?.scrollIntoView?.({block:'nearest'});}
    prev.disabled=page===0;next.disabled=(page+1)*50>=visible.length;pageLabel.textContent=`${page+1} / ${Math.max(1,Math.ceil(visible.length/50))}`;
    summary.textContent=filter==='decisions'?t('Names.DecisionCount',{count:decisionRows.length}):filter==='names'?t(isPreview?'Names.PreviewSummary':'Names.Summary',{sets:matchedNames.length,entries:new Set(matchedNames.flatMap(row=>row.members)).size}):isPreview&&preview?t('UI.Diff',preview.diff):t('UI.Revision',{revision:activeView.revision,groups:activeView.groups.size});
    showDetail(slice.find(r=>r.key===selected));refreshActions();
   };
   includeDeterministic.onchange=()=>{renderCache=null;page=pairOffset=0;selected=undefined;render();};
   reason.onchange=()=>{page=0;selected=undefined;render();};
   search.oninput=()=>{page=0;selected=undefined;render();};risk.onchange=()=>{if(preview){resetPreview();render();error.textContent=t('UI.Stale');}};
   rail.append(list,pagination);body.append(rail,detail);actions.append(discard,apply);footer.append(summary,actions);root.append(toolbar,message,search,filters,deterministicOption,reason,error,body,footer);
   if(this.reviewHook !== null)Hooks.off('truesightChanged',this.reviewHook);
   this.reviewHook=Hooks.on('truesightChanged',change=>{if(change.reason!=='review-reset'&&!catalog.affects(change,['publication'])&&view?.revisions&&change.revisions&&view.revisions.index===change.revisions.index&&view.revisions.sources===change.revisions.sources&&view.revisions.review===change.revisions.review&&view.revisions.access===change.revisions.access)return;ruleEvidence.clear();if(!catalog.getStatus().canManage){void this.close();return;}const invalid=catalog.affects(change,['identity','access','review','sources','publication'])||Boolean(preview?.decision&&catalog.affects(change,['names']));const stale=invalid&&Boolean(preview);if(invalid)nameDrafts.clear();if(invalid&&preview)resetPreview();if(change.reason==='review-reset')error.textContent='';load();if(stale&&!busy)error.textContent=t('UI.Stale');});
   for(const menu of [options,more])menu.ontoggle=()=>{if(menu.open)for(const other of [options,more])if(other!==menu)other.open=false;};
   root.addEventListener?.('click',event=>{const target=/** @type {Element | null} */ (event.target);if(!target?.closest?.('.ts-options')){options.open=false;more.open=false;}});
   root.addEventListener?.('keydown',event=>{if(event.key==='Escape'&&(options.open||more.open)){const menu=options.open?options:more;menu.open=false;menu.querySelector('summary')?.focus();event.stopPropagation();}});
   load();return root;
  }
  /**
   * @override
   * @param {unknown} content
   * @param {HTMLElement} host
   */
  _replaceHTML(content,host){host.replaceChildren(/** @type {Node} */ (content));}
  /**
   * @override
   * @param {Record<string, unknown>} context
   * @param {Record<string, unknown>} options
   */
  async _onRender(context, options) {
   await super._onRender(context, options);
   if(this.focusContext) {
    /** @type {HTMLElement | null} */ (this.element.querySelector('.ts-row[aria-pressed=true]')??this.element.querySelector('input[type=search]'))?.focus?.({preventScroll:true});
    this.focusContext=false;
   }
  }
  /**
   * @override
   * @param {Record<string, unknown>} options
   */
  _onClose(options){if(this.reviewHook!==null){Hooks.off('truesightChanged',this.reviewHook);this.reviewHook=null;}super._onClose(options);if(this.returnFocus?.isConnected&&typeof /** @type {HTMLElement} */ (this.returnFocus).focus==='function')/** @type {HTMLElement} */ (this.returnFocus).focus({preventScroll:true});}
 };
}
