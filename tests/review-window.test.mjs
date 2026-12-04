import test from 'node:test';
import assert from 'node:assert/strict';
import {connectCatalog} from '../module/scripts/catalog/api.mjs';
import {reviewWindowClass} from '../module/scripts/review-window.mjs';
import {CatalogService} from '../module/scripts/catalog/service.mjs';
import {groupingFixture} from './catalog-fixture.mjs';
import {reviewRows,filterReviewRows} from '../module/scripts/review-model.mjs';
class Element {
 constructor(tag,text=''){this.tag=tag;this.textContent=text;this.children=[];this.value='';this.attributes={};}
 append(...nodes){this.children.push(...nodes);}
 replaceChildren(...nodes){this.children=nodes;}
 setAttribute(k,v){this.attributes[k]=v;}
}
const descendants=n=>[n,...n.children.flatMap(descendants)];
function fixture(){const f=groupingFixture();return new CatalogService({index:()=>({status:'ready',results:f.rows}),environment:()=>f.environment,load:()=>null,save:async()=>{}});}
test('review opens current state without calculating, previews explicitly, and applies only on confirmation',async t=>{
 const keys=['game','document','foundry','Hooks'];const before=Object.fromEntries(keys.map(k=>[k,globalThis[k]]));t.after(()=>Object.assign(globalThis,before));
 globalThis.game={i18n:{localize:k=>k}};globalThis.document={createElement:t=>new Element(t)};
 globalThis.foundry={applications:{api:{ApplicationV2:class{}}}};
 let hook;globalThis.Hooks={on:(_,cb)=>{hook=cb;return 1;},off:()=>{}};
 const service=fixture();let calculations=0;const calculate=service.preview.bind(service);service.preview=(...args)=>{calculations++;return calculate(...args);};connectCatalog(service);
 const Window=reviewWindowClass(),root=await new Window()._renderHTML();
 assert.equal(root.children[0].children[0].className,'ts-tabs');
 const find=key=>descendants(root).find(n=>n.tag==='button'&&n.textContent.startsWith('TRUESIGHT.'+key));
 assert.equal(descendants(root).find(n=>n.className==='ts-message').textContent,'');
 assert.equal(calculations,0);assert.equal(find('UI.Apply').hidden,true);
 await find('UI.Recalculate').onclick();assert.equal(calculations,1);assert.equal(service.getStatus().reviewed,false);assert.equal(find('UI.Apply').hidden,false);
 await find('UI.Discard').onclick();assert.equal(service.getStatus().reviewed,false);assert.equal(find('UI.Apply').hidden,true);
 await find('UI.Recalculate').onclick();await find('UI.Apply').onclick();assert.equal(service.getStatus().reviewed,true);assert.equal(find('UI.Apply').hidden,true);
 await find('UI.Recalculate').onclick();hook({changes:['names']});assert.equal(find('UI.Apply').hidden,false);hook({changes:['display']});assert.equal(find('UI.Apply').hidden,false);hook({changes:['identity']});assert.equal(find('UI.Apply').hidden,true);
 assert.ok(descendants(root).find(n=>n.className==='ts-error').textContent.includes('Stale'));
});
test('review model distinguishes unchanged, added, adjusted and dissolved groups and isolates independent entries',()=>{
 const entries=new Map(['a','b','c','d','e','f'].map(id=>[id,{uuid:id,names:['Name '+id],key:id<'e'?'g':null,evidence:{identifier:'identifier-'+id,source:{raw:[{value:'Book'}]}}}]));
 const view={entries,groups:new Map([['g',{key:'g',members:['a','b']}],['h',{key:'h',members:['c','d']}]])};
 const preview={groups:[{key:'g',members:[{uuid:'a'},{uuid:'e'}]},{key:'new',members:[{uuid:'f'}]}],independent:[{uuid:'b',reason:'excluded'}]};
 const rows=reviewRows(view,preview);assert.deepEqual(rows.map(r=>r.change),['adjusted','added','removed','independent']);
 assert.equal(filterReviewRows(rows,view,'changes').length,3);assert.equal(filterReviewRows(rows,view,'excluded').length,1);
 assert.equal(filterReviewRows(rows,view,'all','identifier-e').length,1);assert.equal(filterReviewRows(rows,view,'all','Book').length,3);
 assert.equal(reviewRows(view)[0].change,'current');
 const unchanged=reviewRows(view,{groups:[{key:'different',members:[{uuid:'b'},{uuid:'a'}]}],independent:[]});assert.equal(unchanged[0].change,'unchanged');
});

test('direct construction cannot render the review workbench for players', async t => {
 const previous=globalThis.foundry,oldGame=globalThis.game;
 t.after(()=>{globalThis.foundry=previous;globalThis.game=oldGame;});
 globalThis.foundry={applications:{api:{ApplicationV2:class{}}}};
 globalThis.game={i18n:{localize:k=>k}};
 const service=fixture();service.canManage=()=>false;connectCatalog(service);
 const Window=reviewWindowClass();await assert.rejects(new Window()._renderHTML(),/Forbidden/);
});

test('same-name UI retains clues, requires reasons, previews without publishing and supports decision revocation',async t=>{
 const keys=['game','document','foundry','Hooks'],before=Object.fromEntries(keys.map(k=>[k,globalThis[k]]));t.after(()=>Object.assign(globalThis,before));
 globalThis.game={i18n:{localize:k=>k}};globalThis.document={createElement:t=>new Element(t)};
 globalThis.foundry={applications:{api:{ApplicationV2:class{}}}};globalThis.Hooks={on:()=>1,off:()=>{}};
 const service=fixture();connectCatalog(service);const root=await new (reviewWindowClass())()._renderHTML();
 const find=key=>descendants(root).find(n=>n.tag==='button'&&n.textContent.startsWith('TRUESIGHT.'+key));
 await find('UI.Filter.names').onclick();
 assert.ok(descendants(root).some(n=>n.className==='ts-name-pair'));
 const textarea=descendants(root).find(n=>n.tag==='textarea');assert.equal(find('Names.Same').disabled,true);
 textarea.value='Compared the source rules';textarea.oninput();assert.equal(find('Names.Same').disabled,false);
 await find('Names.Same').onclick();assert.equal(service.state.active,null);assert.ok(descendants(root).some(n=>n.className==='ts-risk ts-decision-preview'));
 await find('UI.Discard').onclick();assert.equal(service.state.active,null);assert.ok(descendants(root).some(n=>n.className==='ts-name-pair'));
 const text2=descendants(root).find(n=>n.tag==='textarea');text2.value='Different rules in the source';text2.oninput();await find('Names.Different').onclick();
 await find('UI.Apply').onclick();assert.equal(service.state.active.decisions.length,1);assert.equal(service.state.active.decisions[0].kind,'different');
 await find('Names.Decisions').onclick();assert.ok(find('Names.Revoke'));
 await find('Names.Revoke').onclick();assert.equal(service.state.active.decisions.length,1);await find('UI.Apply').onclick();assert.equal(service.state.active.decisions.length,0);
});

test('rule comparison loads only the selected pair and clears displayed evidence on change',async t=>{
 const keys=['game','document','foundry','Hooks'],before=Object.fromEntries(keys.map(k=>[k,globalThis[k]]));t.after(()=>Object.assign(globalThis,before));
 globalThis.game={i18n:{localize:k=>k}};globalThis.document={createElement:t=>new Element(t)};
 globalThis.foundry={applications:{api:{ApplicationV2:class{}}}};let hook;globalThis.Hooks={on:(_event,fn)=>{hook=fn;return 1;},off(){}};
 const service=fixture(),requested=[];service.loadRuleEvidence=async ids=>{requested.push(ids);return ids.map((uuid,i)=>({uuid,status:'ready',text:i?'Twice at level 18':'Twice at level 13',usage:{max:i?'2':'3'},progressions:[]}));};
 connectCatalog(service);const root=await new (reviewWindowClass())()._renderHTML();
 const find=key=>descendants(root).find(n=>n.tag==='button'&&n.textContent.startsWith('TRUESIGHT.'+key));
 await find('UI.Filter.names').onclick();assert.equal(requested.length,0);
 await find('Names.CompareRules').onclick();assert.equal(requested.length,1);assert.equal(requested[0].length,2);
 const comparison=descendants(root).find(n=>n.className==='ts-rule-comparison');assert.ok(comparison);
 assert.ok(descendants(comparison).some(n=>n.textContent==='Twice at level 13'));
 assert.ok(descendants(comparison).some(n=>n.textContent==='Twice at level 18'));
 assert.equal(service.state.active,null,'reading never publishes review');
 hook({changes:['display']});assert.equal(descendants(root).some(n=>n.className==='ts-rule-comparison'),false);
});

function uiFixture(t,service) {
 const keys=['game','document','foundry','Hooks'],before=Object.fromEntries(keys.map(k=>[k,globalThis[k]]));t.after(()=>Object.assign(globalThis,before));
 globalThis.game={i18n:{localize:k=>k}};globalThis.document={createElement:t=>new Element(t)};
 globalThis.foundry={applications:{api:{ApplicationV2:class{}}}};globalThis.Hooks={on:()=>1,off(){}};
 connectCatalog(service);
}
const findButton=(root,key)=>descendants(root).find(n=>n.tag==='button'&&n.textContent.startsWith('TRUESIGHT.'+key));
test('context entry selects the full group and exclusion/restoration require explicit application',async t=>{
 const service=fixture();await service.apply(service.preview().id);uiFixture(t,service);
 const view=service.read(),group=[...view.groups.values()][1],uuid=group.members[0],revision=view.revision;
 const root=await new (reviewWindowClass())({memberUuid:uuid})._renderHTML();
 assert.equal(service.state.revision,revision);
 assert.equal(descendants(root).find(n=>n.className==='ts-row'&&n.attributes['aria-pressed']==='true').attributes['data-row-key'],group.key);
 assert.equal(descendants(root).filter(n=>n.tag==='code'&&group.members.includes(n.textContent)).length,group.members.length);
 assert.ok(findButton(root,'Exclusion.Exclude'));assert.equal(findButton(root,'Grouping.RestoreExcluded'),undefined);
 await findButton(root,'Exclusion.Exclude').onclick();
 assert.equal(service.state.revision,revision);assert.ok(descendants(root).some(n=>n.className==='ts-risk ts-exclusion-preview'));
 await findButton(root,'UI.Discard').onclick();assert.equal(service.state.revision,revision);
 await findButton(root,'Exclusion.Exclude').onclick();await findButton(root,'UI.Apply').onclick();
 assert.equal(service.state.excluded.length,1);assert.ok(findButton(root,'Exclusion.Restore'));
 await findButton(root,'Exclusion.Restore').onclick();assert.equal(service.state.excluded.length,1);
 await findButton(root,'UI.Apply').onclick();assert.deepEqual(service.state.excluded,[]);
});

test('missing context reports a problem without silently selecting an unrelated group',async t=>{
 const service=fixture();await service.apply(service.preview().id);uiFixture(t,service);
 const root=await new (reviewWindowClass())({memberUuid:'Item.missing'})._renderHTML();
 assert.equal(descendants(root).find(n=>n.className==='ts-error').textContent,'TRUESIGHT.Exclusion.ContextUnavailable');
 assert.equal(descendants(root).some(n=>n.className==='ts-row'&&n.attributes['aria-pressed']==='true'),false);
 assert.equal(findButton(root,'Exclusion.Exclude'),undefined);
 assert.throws(()=>new (reviewWindowClass())({memberUuid:3}),/invalid-options/);
});

test('context navigation finds groups beyond the first page and tracks independent members',async t=>{
 const {spell}=await import('./catalog-fixture.mjs');
 const rows=Array.from({length:60},(_,i)=>['a','b'].map(suffix=>spell(`${i}${suffix}`,{name:`Spell ${i}`,system:{identifier:`spell-${i}`}}))).flat();
 const service=new CatalogService({index:()=>({status:'ready',results:rows}),environment:()=>groupingFixture().environment,load:()=>null,save:async()=>{}});
 await service.apply(service.preview().id);uiFixture(t,service);
 const group=[...service.read().groups.values()][55],uuid=group.members[0];
 let root=await new (reviewWindowClass())({memberUuid:uuid})._renderHTML();
 assert.equal(descendants(root).find(n=>n.className==='ts-row'&&n.attributes['aria-pressed']==='true').attributes['data-row-key'],group.key);
 assert.ok(descendants(root).some(n=>n.textContent==='2 / 2'));
 await service.apply(service.previewExclusion({uuid,excluded:true}).id);
 root=await new (reviewWindowClass())({memberUuid:uuid})._renderHTML();
 assert.equal(descendants(root).find(n=>n.className==='ts-row'&&n.attributes['aria-pressed']==='true').attributes['data-row-key'],uuid);
 assert.ok(findButton(root,'Exclusion.Restore'));
});

test('review model handles splits, multi-group merges, reordered unchanged groups, and multi-word queries', () => {
 const mk = (id, extra = {}) => [id, {uuid: id, names: ['Name ' + id, 'Alt ' + id], key: null, evidence: {identifier: 'ident-' + id, source: {raw: [{value: 'PHB ' + id}]}} , ...extra}];
 const entries = new Map(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(id => mk(id)));
 entries.get('a').key = 'g1';
 entries.get('b').key = 'g1';
 entries.get('c').key = 'g2';
 entries.get('d').key = 'g2';
 entries.get('e').key = 'g3';
 entries.get('f').key = 'g3';
 const view = {
  entries,
  groups: new Map([
   ['g1', {key: 'g1', members: ['a', 'b'], rules: '2014', reason: 'identifier'}],
   ['g2', {key: 'g2', members: ['c', 'd'], rules: '2014', reason: 'identifier'}],
   ['g3', {key: 'g3', members: ['e', 'f'], rules: '2014', reason: 'identifier'}],
   ['g4', {key: 'g4', members: ['g', 'h'], rules: '2014', reason: 'identifier'}]
  ])
 };
 const preview = {
  groups: [
   {key: 'merged', members: [{uuid: 'c'}, {uuid: 'a'}, {uuid: 'd'}, {uuid: 'b'}], rules: '2014', reason: 'identifier'},
   {key: 'reordered', members: [{uuid: 'f'}, {uuid: 'e'}], rules: '2014', reason: 'identifier'}
  ],
  independent: [{uuid: 'g', reason: 'excluded'}, {uuid: 'h', reason: 'no-match'}]
 };
 const rows = reviewRows(view, preview);
 assert.equal(rows[0].change, 'adjusted');
 assert.deepEqual(rows[0].previous.map(p => p.key), ['g1', 'g2']);
 assert.equal(rows[1].change, 'unchanged');
 assert.equal(rows[2].change, 'removed');
 assert.equal(rows[2].key, 'g4');
 assert.equal(rows[3].change, 'independent');

 // Single-field and cross-field multi-word search matching.
 assert.equal(filterReviewRows(rows, view, 'all', 'ident-d').length, 1);
 assert.equal(filterReviewRows(rows, view, 'all', 'Alt f').length, 1);
 assert.equal(filterReviewRows(rows, view, 'all', 'Name f reordered').length, 1);
 assert.equal(filterReviewRows(rows, view, 'all', 'Alt f ident-f').length, 1);
 assert.equal(filterReviewRows(rows, view, 'all', 'PHB e').length, 1);
 assert.equal(filterReviewRows(rows, view, 'all', 'Name e missing-word').length, 0);
 assert.equal(filterReviewRows(rows, view, 'removed', 'Name g').length, 1);
 assert.equal(filterReviewRows(rows, view, 'independent', 'ident-g').length, 1);
});

test('ReviewWindow render cache updates across filter switches, search, pagination, selection, and hooks', async t => {
 const {spell} = await import('./catalog-fixture.mjs');
 const rows = Array.from({length: 60}, (_, i) => ['a', 'b'].map(suffix => spell(`${i}${suffix}`, {name: `GroupSpell ${i}`, system: {identifier: `gs-${i}`}}))).flat();
 rows.push(spell('ind1', {name: 'UniqueSolo', system: {identifier: ''}}));
 const baseEnv = groupingFixture().environment;
 const service = new CatalogService({index: () => ({status: 'ready', results: rows}), environment: () => baseEnv, load: () => null, save: async () => {}});
 await service.apply(service.preview().id);
 const keys = ['game', 'document', 'foundry', 'Hooks'], before = Object.fromEntries(keys.map(k => [k, globalThis[k]]));
 t.after(() => Object.assign(globalThis, before));
 globalThis.game = {i18n: {localize: k => k}};
 globalThis.document = {createElement: t => new Element(t)};
 globalThis.foundry = {applications: {api: {ApplicationV2: class {}}}};
 let hook;
 globalThis.Hooks = {on: (_e, fn) => { hook = fn; return 1; }, off: () => {}};
 connectCatalog(service);
 const root = await new (reviewWindowClass())()._renderHTML();
 const searchInput = descendants(root).find(n => n.tag === 'input' && n.type === 'search');
 const pageLabel = () => descendants(root).find(n => n.className === 'ts-pagination').children[1].textContent;
 assert.equal(pageLabel(), '1 / 2');

 // Page switch updates rendered slice.
 await findButton(root, 'UI.Next').onclick();
 assert.equal(pageLabel(), '2 / 2');

 // Filter to independent updates counts and visible rows.
 await findButton(root, 'UI.Filter.independent').onclick();
 assert.equal(pageLabel(), '1 / 1');
 assert.ok(descendants(root).some(n => n.className === 'ts-row' && n.title === 'UniqueSolo'));

 // Search query filters rows and clears when emptied.
 searchInput.value = 'MissingQuery';
 searchInput.oninput();
 assert.equal(descendants(root).some(n => n.className === 'ts-row'), false);
 searchInput.value = '';
 searchInput.oninput();
 assert.equal(descendants(root).some(n => n.className === 'ts-row' && n.title === 'UniqueSolo'), true);

 // Back to all + search by group item updates properly, then external notification refreshes view.
 await findButton(root, 'UI.Filter.all').onclick();
 searchInput.value = 'GroupSpell 55';
 searchInput.oninput();
 const hits = descendants(root).filter(n => n.className === 'ts-row');
 assert.equal(hits.length, 1);
 assert.equal(hits[0].title, 'GroupSpell 55');
 await hits[0].onclick();
 assert.equal(hits[0].attributes['aria-pressed'], 'true');

 searchInput.value = '';
 searchInput.oninput();
 await findButton(root, 'UI.Recalculate').onclick();
 assert.equal(findButton(root, 'UI.Apply').hidden, false);
 hook({changes: ['review'], reason: 'review-reset'});
 assert.equal(findButton(root, 'UI.Apply').hidden, true);
});

test('ReviewWindow preserves list and detail scroll positions on row selection and same-row re-renders', async t => {
 const {spell} = await import('./catalog-fixture.mjs');
 const {rows: baseRows, environment: baseEnv} = groupingFixture();
 const rows = [
  ...baseRows,
  spell('mirrorA', {name: 'Mirror Spell', system: {identifier: 'mirror-a', source: {rules: '2014', book: 'PHB'}}}),
  spell('mirrorB', {name: 'Mirror Spell', system: {identifier: 'mirror-b', source: {rules: '2014', book: 'TCE'}}}),
  ...Array.from({length: 60}, (_, i) => [
   spell(`${i}a`, {name: `GroupSpell ${i}`, system: {identifier: `gs-${i}`}}),
   spell(`${i}b`, {name: `GroupSpell ${i}`, system: {identifier: `gs-${i}`}})
  ]).flat()
 ];
 const service = new CatalogService({
  index: () => ({status: 'ready', results: rows}),
  environment: () => baseEnv,
  load: () => null,
  save: async () => {}
 });
 service.loadRuleEvidence = async ids => ids.map(uuid => ({uuid, status: 'ready', text: 'Rule text for ' + uuid}));
 await service.apply(service.preview().id);
 const keys = ['game', 'document', 'foundry', 'Hooks'], before = Object.fromEntries(keys.map(k => [k, globalThis[k]]));
 t.after(() => Object.assign(globalThis, before));
 globalThis.game = {i18n: {localize: k => k}};
 globalThis.document = {createElement: t => new Element(t), activeElement: null};
 globalThis.foundry = {applications: {api: {ApplicationV2: class {}}}};
 let hook;
 globalThis.Hooks = {on: (_e, fn) => { hook = fn; return 1; }, off: () => {}};
 connectCatalog(service);
 const root = await new (reviewWindowClass())()._renderHTML();
 const list = descendants(root).find(n => n.className === 'ts-list');
 const detail = descendants(root).find(n => n.className === 'ts-detail');
 list.scrollTop = 0;
 detail.scrollTop = 0;

 let listRebuilds = 0;
 const origListReplace = list.replaceChildren.bind(list);
 list.replaceChildren = (...nodes) => {
  listRebuilds += 1;
  list.scrollTop = 0;
  return origListReplace(...nodes);
 };
 const origDetailReplace = detail.replaceChildren.bind(detail);
 detail.replaceChildren = (...nodes) => {
  detail.scrollTop = 0;
  return origDetailReplace(...nodes);
 };

 // Selecting a different row reuses DOM buttons and preserves list scroll while resetting detail scroll.
 list.scrollTop = 320;
 detail.scrollTop = 180;
 const initialRows = descendants(list).filter(n => n.className === 'ts-row');
 const secondRow = initialRows[1];
 await secondRow.onclick();
 assert.equal(listRebuilds, 0);
 assert.equal(descendants(list).filter(n => n.className === 'ts-row')[1], secondRow);
 assert.equal(initialRows[0].attributes['aria-pressed'], 'false');
 assert.equal(secondRow.attributes['aria-pressed'], 'true');
 assert.equal(list.scrollTop, 320);
 assert.equal(detail.scrollTop, 0);

 // Hook refresh on the same view/row preserves both list and detail scroll positions.
 detail.scrollTop = 180;
 hook({changes: ['publication'], reason: 'publication'});
 assert.equal(list.scrollTop, 320);
 assert.equal(detail.scrollTop, 180);

 // Changing page resets list scroll to top.
 await findButton(root, 'UI.Next').onclick();
 assert.equal(list.scrollTop, 0);

 // In Name Review mode, loading pair rule comparison preserves both list and detail scroll positions.
 await findButton(root, 'UI.Filter.names').onclick();
 list.scrollTop = 210;
 detail.scrollTop = 145;
 listRebuilds = 0;
 await findButton(detail, 'Names.CompareRules').onclick();
 assert.equal(listRebuilds, 0);
 assert.equal(list.scrollTop, 210);
 assert.equal(detail.scrollTop, 145);

 // Changing search query resets list scroll to top.
 const searchInput = descendants(root).find(n => n.tag === 'input' && n.type === 'search');
 searchInput.value = 'GroupSpell 1';
 searchInput.oninput();
 assert.equal(list.scrollTop, 0);
});

test('automatic matches are read-only in recalculation and opt-in name comparisons expose only Different', async t=>{
 const {rows,environment}=groupingFixture();rows.splice(2);
 rows[1].item.package='srd.spells'; rows[1].item.uuid='Compendium.srd.spells.Item.srd';
 const s=new CatalogService({index:()=>({results:rows}),environment:()=>environment,load:()=>null,save:async()=>{}});
 uiFixture(t,s);
 const root=await new (reviewWindowClass())()._renderHTML();
 assert.ok(descendants(root).some(n=>n.textContent==='TRUESIGHT.Grouping.Reason.deterministic'));
 await findButton(root,'UI.Recalculate').onclick();
 assert.equal(findButton(root,'UI.Apply').disabled,true);
 assert.equal(descendants(root).some(n=>n.className==='ts-row'),false);
 await findButton(root,'UI.Discard').onclick(); await findButton(root,'UI.Filter.names').onclick();
 assert.equal(descendants(root).some(n=>n.className==='ts-name-pair'),false);
 const label=descendants(root).find(n=>n.tag==='label' && n.children.some(c=>c.textContent==='TRUESIGHT.Names.IncludeDeterministic'));
 label.children[0].checked=true;label.children[0].onchange();
 assert.equal(findButton(root,'Names.Same'),undefined);
 const reason=descendants(root).find(n=>n.tag==='textarea');reason.value='Checked a mislabelled reprint';reason.oninput();
 await findButton(root,'Names.Different').onclick();assert.equal(s.read().groups.size,1);
 await findButton(root,'UI.Apply').onclick();assert.equal(s.read().groups.size,0);
 await findButton(root,'Grouping.Undo').onclick();assert.equal(s.read().groups.size,1);
});
