import test from 'node:test';
import assert from 'node:assert/strict';
import {CatalogService} from '../module/scripts/catalog/service.mjs';
import {readReview, snapshotsEqual, encodeReview, encodeSnapshot, decodeCompactSnapshot} from '../module/scripts/catalog/state.mjs';
import {describeGroupingIndex, calculateDescribedGrouping, GROUP_RULE_VERSION} from '../module/scripts/catalog/identity.mjs';
import {fingerprintHash} from '../module/scripts/catalog/fingerprint.mjs';
import {buildPublicationCatalog, parseCitations} from '../module/scripts/catalog/publications.mjs';
import {prepareSourceEnvironment, identifySource} from '../module/scripts/catalog/source-resolution.mjs';
import {planAliases} from '../module/scripts/names/resolver.mjs';
import {connectCatalog, catalog} from '../module/scripts/catalog/api.mjs';
import {loadGrouping, itemGroups} from '../module/scripts/names/groups.mjs';
import {createRuntime, permitted} from '../module/scripts/runtime.mjs';
import {core} from '../module/scripts/names/api.mjs';
import {groupingFixture, spell} from './catalog-fixture.mjs';

function fixture(options = {}) {
  const f = {...groupingFixture(), events: [], status: 'ready', saved: options.saved ?? null, failSave: false};
  f.service = new CatalogService({indexStatus: () => ({status:f.status}), index: () => ({status:f.status, results:f.rows}), environment: () => f.environment,
    load: () => f.saved, save: async value => {if(f.failSave) throw Error('quota'); f.saved = value;},
    notify: event => f.events.push(event)});
  f.apply = async () => f.service.apply(f.service.preview({includeRisk:true}).id);
  return f;
}

test('shared catalog has explicit readiness and no review is not failure', async () => {
  const f = fixture();
  assert.equal(f.service.getStatus().status, 'unreviewed');
  assert.equal(f.service.read().groups.size, 0);
  f.status = 'not-ready';
  assert.throws(() => f.service.read(), {code:'not-ready'});
  const waiting = f.service.whenReady({timeout:100});
  f.status = 'ready'; f.service.invalidate();
  assert.equal((await waiting).status,'unreviewed');
  f.status = 'unavailable';
  await assert.rejects(f.service.whenReady(), {code:'unavailable'});
  f.status = 'not-ready';
  await assert.rejects(f.service.whenReady({timeout:1}), {code:'index-timeout'});
});

test('preview does not apply; application and undo notify and retain separate editions', async () => {
  const f = fixture(), p = f.service.preview({includeRisk:true});
  assert.equal(p.diff.groups,3); assert.equal(f.service.read().groups.size,0);
  await f.service.apply(p.id);
  const result = f.service.read();
  assert.equal(result.groups.size,3); assert.equal(result.revision,1);
  assert.notEqual(result.entries.get(f.rows[0].item.uuid).key,result.entries.get(f.rows[2].item.uuid).key);
  assert.equal(f.events.length,1);
  assert.ok(!JSON.stringify(f.events).includes('Compendium.'));
  await f.service.undo();
  assert.equal(f.service.read().status,'unreviewed'); assert.equal(f.service.getStatus().revision,2);
  assert.equal(f.events.length,2); assert.equal(f.service.getStatus().canUndo,false);
});

test('publication remains on the previous review when client storage fails', async () => {
  const f = fixture(); await f.apply(); const before = f.service.read();
  f.rows.push(spell('later')); const preview = f.service.preview(); f.failSave = true;
  await assert.rejects(f.service.apply(preview.id),/quota/);
  assert.equal(f.service.read().revision,before.revision); assert.equal(f.events.length,1);
  assert.equal(f.service.getMember(f.rows.at(-1).item.uuid).key,null);
});

test('new and changed entries stay independent after refresh, reload and undo', async () => {
  const f = fixture(); await f.apply(); f.rows.push(spell('later'));
  f.rows[0].item.system.school = 'evo'; f.service.invalidate('index');
  assert.equal(f.service.getMember(f.rows.at(-1).item.uuid).status,'pending');
  assert.equal(f.service.getMember(f.rows[0].item.uuid).status,'invalidated');
  const reload = fixture({saved:f.saved}); reload.rows = f.rows;
  assert.equal(reload.service.getMember(f.rows.at(-1).item.uuid).key,null);
  await reload.apply(); await reload.service.undo();
  assert.equal(reload.service.getMember(f.rows[0].item.uuid).key,null);
});

test('changed evidence or applied review rejects an old preview', async () => {
  const f = fixture(), p = f.service.preview();
  f.rows[0].item.system.level = 2;
  await assert.rejects(f.service.apply(p.id),{code:'preview-stale'});
  const next = f.service.preview(); await f.service.apply(next.id);
  await assert.rejects(f.service.apply(p.id),{code:'preview-stale'});
});

test('names and catalog consumers get identical approved membership without Slow Insert', async () => {
  const f = fixture(); await f.apply(); connectCatalog(f.service);
  const indexes = new Map([['fixture.spells',new Map(f.rows.map(({item}) => [item.uuid.split('.').at(-1),
    {_id:item.uuid.split('.').at(-1),name:item.name,type:'spell',system:item.system,originalName:item.originalName}]))]]);
  const groups = itemGroups(indexes,await loadGrouping());
  for (const [key, group] of catalog.read().groups) assert.deepEqual(groups.get(key).map(member=>member.source).sort(),group.members.toSorted());
  const namesBefore = JSON.stringify([...groups]);
  // Unrelated UI preferences never enter the service API.
  f.preferences = {query:'anything', filters:{}, pins:{bad:'another'}, enabled:false};
  assert.equal(JSON.stringify([...itemGroups(indexes,await loadGrouping())]),namesBefore);
});

test('public results are detached metadata; no document, search wrapper or functions escape', async () => {
  const f = fixture(); for(const {item} of f.rows) item.show=()=>assert.fail('must not load');
  await f.apply(); const data=f.service.read();
  for(const entry of data.entries.values()) {assert.equal(entry.result,undefined);assert.equal(entry.item,undefined);}
  const uuid=f.rows[0].item.uuid;data.entries.get(uuid).key='corrupted';data.groups.clear();
  assert.notEqual(f.service.getMember(uuid).key,'corrupted');assert.equal(f.service.read().groups.size,3);
});

test('denied members disappear from reads but world review preserves absent relationships', async () => {
  const f = fixture(); await f.apply();
  const hidden=f.rows[0]; hidden.item.name='SECRET TITLE'; f.rows=f.rows.slice(1);
  const result=f.service.read();
  const text=JSON.stringify({entries:[...result.entries],groups:[...result.groups]});
  assert.ok(!text.includes(hidden.item.uuid));assert.ok(!text.includes('SECRET TITLE'));
  await f.apply();
  const savedReview = readReview(f.saved);
  assert.ok(JSON.stringify(savedReview).includes(hidden.item.uuid));
  assert.ok(savedReview.active.groups[savedReview.active.records[hidden.item.uuid].key].members.includes(hidden.item.uuid));
});

test('identity exclusion is shared and undoable, not a browser preference', async () => {
  const f=fixture();await f.apply();const uuid=f.rows[0].item.uuid;
  await f.service.apply(f.service.previewExclusion({uuid, excluded:true}).id);assert.equal(f.service.getMember(uuid).key,null);
  assert.equal(f.service.read().excludedCount,1);await f.service.undo();assert.ok(f.service.getMember(uuid).key);
  await f.service.apply(f.service.previewExclusion({uuid, excluded:true}).id);await f.service.apply(f.service.previewExclusion({uuid, excluded:false}).id);assert.ok(f.service.getMember(uuid).key);
});

test('corrupt or incompatible persisted review is an explicit failure, not no-review', () => {
  for(const saved of [
    {schemaVersion:99},
    {schemaVersion:1,revision:0,active:null,previous:null,excluded:[]},
    {schemaVersion:2,revision:0,active:{bad:true},excluded:[]}
  ]) {
    const f=fixture({saved});assert.equal(f.service.getStatus().status,'failed');assert.throws(()=>f.service.read(),{code:'invalid-review'});
  }
  assert.equal(decodeCompactSnapshot({version:1,ruleVersion:99,p:[],r:[],g:[],d:[]}),null);
});

function runtimeFixture() {
  const handlers=new Map(),settings=new Map([['quick-insert.gmOnly',false]]),rows=groupingFixture().rows;
  const hooks={on:(name,cb)=>{handlers.set(name,cb);return cb;},off:name=>handlers.delete(name),callAll:(name,...args)=>handlers.get(name)?.(...args)};
  const game={ready:true,world:{id:'world'},user:{id:'gm',isGM:true,can:()=>true},system:{id:'dnd5e'},i18n:{lang:'en',localize:key=>key},
    modules:new Map([['quick-insert',{active:true}]]),packs:new Map([['fixture.spells',{visible:true}]]),items:new Map(),actors:new Map(),
    settings:{register:(id,key,def)=>{if(!settings.has(id+'.'+key))settings.set(id+'.'+key,def.default);},get:(id,key)=>settings.get(id+'.'+key),set:async(id,key,value)=>settings.set(id+'.'+key,value)}};
  const config={Item:{compendiumIndexFields:[]},Actor:{compendiumIndexFields:[]}};
  const qi={hasIndex:false,search:()=>rows,forceIndex:async()=>{qi.hasIndex=true;hooks.callAll('QuickInsert:IndexCompleted');}};
  const service=createRuntime({game,hooks,config,quickInsert:()=>qi,parser:()=>null, publisher:{status:()=>({canPublish:true}),start(){},begin(){},end(){},destroy(){}}});
  return {service,game,config,qi,hooks,settings,rows};
}

test('runtime starts and indexes with Quick Insert only; no panel, translator, CPR or GPS', async () => {
  const f=runtimeFixture();await f.service.start();await f.service.whenReady({timeout:100});
  assert.equal(f.service.read().entries.size,6);assert.equal(f.game.modules.size,1);
  assert.ok(f.config.Item.compendiumIndexFields.includes('system.identifier'));
  f.service.destroy();
});

test('runtime permissions never rely solely on old QI search results', async () => {
  const f=runtimeFixture();f.qi.hasIndex=true;
  await f.service.apply(f.service.preview().id);f.game.packs.get('fixture.spells').visible=false;
  assert.equal(f.service.read().entries.size,0);
  f.game.user.isGM=false;f.settings.set('quick-insert.gmOnly',true);assert.equal(f.service.getStatus().status,'unavailable');
  assert.throws(()=>f.service.read(),{code:'quick-insert-gm-only'});
  f.game.user.isGM=true;assert.equal(f.service.getStatus().status,'ready');
  assert.equal(permitted({uuid:'Item.secret'},f.game),false);
  assert.equal(permitted({uuid:'Actor.secret.Item.secret'},f.game),false);f.service.destroy();
});

test('source providers have one shared owner and stale disposers cannot remove replacements', () => {
  const f=runtimeFixture();f.qi.hasIndex=true;
  const first=f.service.registerPublications('test',[{id:'a',title:'A',label:'A'}]);
  const second=f.service.registerPublications('test',[{id:'b',title:'B',label:'B'}]);
  assert.equal(first(),false);assert.equal(f.service.environment().publicationProviders.get('test')[0].id,'b');
  assert.equal(second(),true);assert.equal(f.service.getStatus().generation,3);f.service.destroy();
});

test('name evidence works without a Chinese translation module and never fetches missing assets', async t => {
  const f=fixture();connectCatalog(f.service);
  const old=globalThis.game,oldFetch=globalThis.fetch;
  t.after(()=>{globalThis.game=old;globalThis.fetch=oldFetch;});
  globalThis.game={modules:new Map(),packs:new Map(),items:new Map(),actors:new Map(),user:{}};
  globalThis.fetch=()=>assert.fail('optional translation must not fetch');
  const corpus=await core.loadCorpus();assert.equal(corpus.indexes.size,0);assert.equal(corpus.titleIndex,null);
  assert.deepEqual(core.collectNamePairs(new Map(),corpus.titleIndex,new Set(),['provider.actions']),[]);
});

test('unrelated updates preserve previews; indexed name, identity and access evidence invalidate stale previews', async () => {
  const f=runtimeFixture();f.qi.hasIndex=true;
  let notices=0;f.hooks.on('truesightChanged',()=>notices++);
  const preview=f.service.preview();
  f.hooks.callAll('updateActor',{}, {'system.attributes.hp.value':1});
  f.hooks.callAll('updateSetting',{key:'slow-insert.grouping'},{value:{}});
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(notices,0);assert.ok(f.service.previews.has(preview.id));
  f.rows[0].item.name='Changed display';
  f.hooks.callAll('updateItem',{}, {name:'Changed display'});
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(notices,1);assert.equal(f.service.previews.has(preview.id),false);
  await assert.rejects(f.service.apply(preview.id),{code:'preview-stale'});
  const next=f.service.preview();
  f.hooks.callAll('updateItem',{}, {'system.school':'evo'});
  await assert.rejects(f.service.apply(next.id),{code:'preview-stale'});
  const risk=f.service.preview({includeRisk:true});
  f.hooks.callAll('updateItem',{}, {name:'Risk rename'});
  assert.equal(f.service.previews.has(risk.id),false);
  f.game.packs.get('fixture.spells').visible=false;
  f.hooks.callAll('updateCompendium',{}, {ownership:{default:0}});
  assert.equal(f.service.read().entries.size,0);
  f.service.destroy();
});
test('batched notifications retain all domains and immediate access revocation flushes pending changes', async () => {
  const f=fixture();
  f.service.invalidate('rename',['names'],{defer:true});
  f.service.invalidate('image',['display'],{defer:true});
  assert.equal(f.events.length,0);
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(f.events.length,1);assert.deepEqual(f.events[0].changes.sort(),['display','identity','names']);
  f.service.invalidate('rename',['names'],{defer:true});
  f.service.invalidate('permission',['access']);
  assert.equal(f.events.length,2);
  assert.ok(f.events[1].changes.includes('access'));
  await new Promise(resolve=>setTimeout(resolve,5));assert.equal(f.events.length,2);
});

test('status never scans; a revision reuses the QI scan and normalized metadata across consumers', async () => {
  const f=runtimeFixture();f.qi.hasIndex=true;let scans=0;
  f.qi.search=()=>{scans++;return f.rows;};
  for(let i=0;i<100;i++)f.service.getStatus();assert.equal(scans,0);
  f.service.read();const metadata=f.service.metadataCache;
  f.service.read();f.service.getMember(f.rows[0].item.uuid);f.service.preview();
  assert.equal(scans,1);assert.equal(f.service.metadataCache,metadata);
  const preview=f.service.preview();await f.service.apply(preview.id);
  assert.equal(scans,2); // One fresh evidence check at apply, never a cached authorization.
  const applied=f.service.metadataCache;f.service.read();f.service.preview();assert.equal(f.service.metadataCache,applied);
  assert.equal(scans,2);
  f.hooks.callAll('updateActor',{}, {'system.attributes.hp.value':0});await new Promise(r=>setTimeout(r,5));
  f.service.read();assert.equal(scans,2);
  f.rows[0].item.name='New name';f.hooks.callAll('updateItem',{}, {name:'New name'});await new Promise(r=>setTimeout(r,5));
  assert.equal(f.service.getMember(f.rows[0].item.uuid).names[0],'New name');assert.equal(scans,3);
  // Permission checks are performed even on a cache hit, without a hook.
  f.game.packs.get('fixture.spells').visible=false;
  assert.equal(f.service.read().entries.size,0);assert.equal(scans,3);
  f.service.destroy();
});
test('index object replacement and source revisions invalidate metadata without changing the algorithm', () => {
  const f=runtimeFixture();f.qi.hasIndex=true;f.qi.searchLib={index:{}};
  f.service.read();const before=f.service.metadataCache;
  f.qi.searchLib.index={};f.service.read();assert.notEqual(f.service.metadataCache,before);
  const next=f.service.metadataCache;f.service.registerPublications('test',[]);f.service.read();assert.notEqual(f.service.metadataCache,next);
  f.service.destroy();
});

test('destroy cancels readiness waiters and pending notifications', async () => {
  const f=runtimeFixture();const waiting=f.service.whenReady();
  f.service.invalidate('index',undefined,{defer:true});f.service.destroy();
  await assert.rejects(waiting,{code:'stopped'});assert.equal(f.service.waiters.size,0);
  assert.equal(f.service.getStatus().reason,'stopped');
});

test('production corpus shares requested fields across consumers and rechecks access before using its cache', async t => {
  const f=runtimeFixture();f.qi.hasIndex=true;const old=globalThis.game;t.after(()=>{globalThis.game=old;f.service.destroy();});
  globalThis.game=f.game;connectCatalog(f.service);
  let reads=0;const fields=[];const pack=f.game.packs.get('fixture.spells');pack.documentName='Item';
  pack.getIndex=async request=>{reads++;fields.push(request.fields);return new Map([['a',{_id:'a',name:'例子',type:'spell',system:{identifier:'example-spell',source:{rules:'2014'},level:4,school:'con'},flags:{test:{id:'extra'}},folderId:'folder'}]]);};
  const [a,b]=await Promise.all([core.loadCorpus({fields:['flags.test.id']}),core.loadCorpus({fields:['folderId']})]);
  assert.equal(reads,1);assert.ok(fields[0].includes('folderId'));assert.ok(fields[0].includes('flags.test.id'));
  a.indexes.get('fixture.spells').get('a').name='changed';assert.equal(b.indexes.get('fixture.spells').get('a').name,'例子');
  await core.loadCorpus();assert.equal(reads,1);
  pack.visible=false;assert.equal(a.isCurrent(),false);const denied=await core.loadCorpus();assert.equal(denied.indexes.size,0);assert.equal(reads,1);
  pack.visible=true;await core.loadCorpus();assert.equal(reads,2);
  f.hooks.callAll('updateItem',{}, {name:'new'});await new Promise(r=>setTimeout(r,5));await core.loadCorpus();assert.equal(reads,3);
});

test('local item creates and renames reuse pack indexes and title fetches while tracking access changes', async t => {
  const f = runtimeFixture(); f.qi.hasIndex = true;
  const old = globalThis.game, oldFetch = globalThis.fetch, oldFoundry = globalThis.foundry;
  t.after(() => { globalThis.game = old; globalThis.fetch = oldFetch; globalThis.foundry = oldFoundry; f.service.destroy(); });
  globalThis.game = f.game;
  globalThis.foundry = {utils: {getRoute: path => '/' + path}};
  f.game.modules.set('dnd-simplified-chinese-babele-patch', {active: true});
  f.game.items = new Map();
  let packReads = 0, titleFetches = 0;
  const pack = f.game.packs.get('fixture.spells');
  pack.documentName = 'Item';
  pack.getIndex = async () => { packReads++; return new Map([['a', {_id: 'a', name: '迷踪步', type: 'spell', system: {source: {rules: '2014'}}}]]); };
  globalThis.fetch = async () => { titleFetches++; return {ok: true, json: async () => ({})}; };
  connectCatalog(f.service);

  const initial = await core.loadCorpus();
  assert.equal(packReads, 1);
  assert.equal(titleFetches, 1);
  assert.equal(initial.isAccessCurrent(), true);

  const localItem = {id: 'local1', uuid: 'Item.local1', name: '不屈', visible: true, type: 'feat', system: {identifier: 'indomitable'}};
  f.game.items.set('local1', localItem);
  f.hooks.callAll('createItem', localItem, {});
  await new Promise(r => setTimeout(r, 5));
  assert.equal(initial.isAccessCurrent(), true);
  assert.equal(initial.isCurrent(), false);
  const afterCreate = await core.loadCorpus();
  assert.equal(packReads, 1);
  assert.equal(titleFetches, 1);
  assert.equal(afterCreate.localItems.length, 1);
  assert.equal(afterCreate.localItems[0].name, '不屈');

  localItem.name = '新不屈';
  f.hooks.callAll('updateItem', localItem, {name: '新不屈'});
  await new Promise(r => setTimeout(r, 5));
  assert.equal(afterCreate.isAccessCurrent(), true);
  const afterRename = await core.loadCorpus();
  assert.equal(packReads, 1);
  assert.equal(titleFetches, 1);
  assert.equal(afterRename.localItems[0].name, '新不屈');

  pack.visible = false;
  assert.equal(afterRename.isAccessCurrent(), false);
  pack.visible = true;
  f.hooks.callAll('babele.dataLoaded');
  await new Promise(r => setTimeout(r, 5));
  await core.loadCorpus();
  assert.equal(packReads, 2);
  assert.equal(titleFetches, 2);
});

test('access changes retract immediately and settle again after later QI hooks update the index', async () => {
  const f=runtimeFixture();f.qi.hasIndex=true;let rows=f.rows.slice(0,1);f.qi.search=()=>rows;
  const sizes=[];f.hooks.on('truesightChanged',()=>sizes.push(f.service.read().entries.size));
  f.service.read();f.hooks.callAll('updateActor',{}, {ownership:{default:2}});
  assert.equal(sizes.length,1);assert.equal(sizes[0],1);
  rows=f.rows; // Simulate QI's document hook running after Truesight's hook.
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(sizes,[1,6]);assert.equal(f.service.read().entries.size,6);f.service.destroy();
});

test('invalid input retracts a previously valid projection and clears preview and normalized caches immediately', async () => {
  const f=fixture();await f.apply();f.service.preview();f.service.read();
  assert.ok(f.service.metadataCache);assert.ok(f.service.state.active);
  f.service.receive({schemaVersion:99,revision:9});
  assert.equal(f.service.state.active,null);assert.equal(f.service.state.previous,null);
  assert.equal(f.service.previews.size,0);assert.equal(f.service.metadataCache,null);assert.equal(f.service.currentCache,null);
  assert.throws(()=>f.service.read(),{code:'invalid-review'});
  await f.service.discardInvalidReview();assert.equal(f.service.state.revision,10);assert.equal(f.saved.previous,null);
  assert.deepEqual(f.saved.excluded,[]);assert.equal(f.service.read().groups.size,0);
  assert.ok(f.events.some(e=>e.reason==='review-reset'));f.service.dispose();
});

test('late cleanup receipts cannot overwrite a newer review and players cannot clear world caches', async () => {
  const f=fixture({saved:{schemaVersion:99,revision:3}});
  f.service.canManage=()=>false;
  await assert.rejects(f.service.discardInvalidReview(),{code:'review-forbidden'});
  f.service.canManage=()=>true;
  let finish;f.service.save=()=>new Promise(resolve=>{finish=resolve;});
  const clearing=f.service.discardInvalidReview();
  f.service.receive({schemaVersion:2,revision:5,active:null,previous:null,excluded:[]});
  finish();await clearing;
  assert.equal(f.service.state.revision,5);assert.equal(f.service.failure,null);f.service.dispose();
});

test('exclusion previews are read-only, show full effects and restore only the selected UUID', async () => {
  const f=fixture();await f.apply();const [a,b]=f.rows.map(r=>r.item.uuid),s=f.service;
  const original=s.getMember(a).key,revision=s.state.revision;
  const p=s.previewExclusion({uuid:a,excluded:true});
  assert.equal(s.state.revision,revision);assert.equal(s.getMember(a).key,original);
  assert.deepEqual(p.exclusion.beforeMembers.sort(),[a,b].sort());
  assert.equal(p.independent.find(e=>e.uuid===a).reason,'excluded');
  assert.deepEqual(p.groups.find(g=>g.key===original).members.map(m=>m.uuid),[b]);
  await s.apply(p.id);await s.apply(s.previewExclusion({uuid:b,excluded:true}).id);
  const restore=s.previewExclusion({uuid:a,excluded:false});
  assert.equal(s.getMember(a).reason,'excluded');assert.equal(restore.exclusion.restored,true);
  await s.apply(restore.id);
  assert.equal(s.getMember(a).key,original);assert.equal(s.getMember(b).reason,'excluded');
  assert.deepEqual(s.state.excluded,[b]);await s.undo();assert.deepEqual(s.state.excluded,[a,b]);
});

test('restoration after recalculation removes quarantine without inventing membership or an excluded reason', async () => {
  const f=fixture();await f.apply();const uuid=f.rows[0].item.uuid,s=f.service;
  await s.apply(s.previewExclusion({uuid,excluded:true}).id);await f.apply();
  const p=s.previewExclusion({uuid,excluded:false});assert.equal(p.exclusion.restored,false);
  assert.equal(p.independent.find(e=>e.uuid===uuid).reason,'awaiting-review');
  await s.apply(p.id);assert.equal(s.getMember(uuid).key,null);assert.equal(s.getMember(uuid).reason,'awaiting-review');
  assert.throws(()=>s.previewExclusion({uuid,excluded:false}),{code:'not-excluded'});
  await f.apply();assert.ok(s.getMember(uuid).key);
});

test('exclusion rejects malformed, absent, nonmember and incomplete-group targets', async () => {
  const f=fixture(),s=f.service,uuid=f.rows[0].item.uuid;
  for(const request of [null,{},[],{uuid,excluded:'true'},{uuid:'',excluded:true},{uuid,excluded:true,extra:1}]) {
    assert.throws(()=>s.previewExclusion(request),{code:'invalid-options'});
  }
  assert.throws(()=>s.previewExclusion({uuid,excluded:true}),{code:'not-a-member'});
  assert.throws(()=>s.previewExclusion({uuid:'Item.missing',excluded:true}),{code:'outside-index'});
  await f.apply();f.rows.splice(1,1);
  assert.throws(()=>s.previewExclusion({uuid,excluded:true}),{code:'incomplete-group'});
});

test('exclusion apply revalidates evidence, access, revisions, publishing authority and failed saves', async () => {
  for(const mutation of ['evidence','access','review','publisher','storage']) {
    const f=fixture();await f.apply();const s=f.service,uuid=f.rows[0].item.uuid;
    const p=s.previewExclusion({uuid,excluded:true});
    if(mutation==='evidence')f.rows[0].item.system.level=2;
    if(mutation==='access')f.rows.shift();
    if(mutation==='review')await f.apply();
    if(mutation==='publisher')s.publication=()=>({canPublish:false,publishReason:'review-forbidden'});
    if(mutation==='storage')f.failSave=true;
    const before=structuredClone(s.state);
    await assert.rejects(s.apply(p.id),mutation==='storage'?/quota/:{code:mutation==='publisher'?'review-forbidden':'preview-stale'});
    assert.deepEqual(s.state,before);
  }
});

test('runtime filters non-indexed types, token docs, blank actors and embedded Han items without unnecessary scans', async () => {
  const f = runtimeFixture();
  f.qi.hasIndex = true;
  let scans = 0;
  f.qi.search = () => { scans++; return f.rows; };
  f.game.system.documentTypes = {Item: {}, Actor: {}, ActiveEffect: {}, ChatMessage: {}, Combatant: {}};
  const config = {Item: {compendiumIndexFields: []}, Actor: {compendiumIndexFields: []}};
  const settings = new Map([['quick-insert.gmOnly', false], ['quick-insert.embeddedIndexing', false]]);
  f.game.settings.get = (id, key) => settings.get(id + '.' + key);
  const service = createRuntime({
    game: f.game, hooks: f.hooks, config, quickInsert: () => f.qi, parser: () => null,
    publisher: {status: () => ({canPublish: true}), start(){}, begin(){}, end(){}, destroy(){}}
  });
  const events = [];
  f.hooks.on('truesightChanged', change => events.push(change));
  service.read();
  assert.equal(scans, 1);
  const preview = service.preview({includeRisk: true});
  const baseRevs = {...service.getStatus().revisions};

  f.hooks.callAll('createActiveEffect', {id: 'ef1'}, {});
  f.hooks.callAll('deleteActiveEffect', {id: 'ef1'}, {});
  f.hooks.callAll('createChatMessage', {id: 'cm1'}, {});
  f.hooks.callAll('createItem', {id: 'ti1', isToken: true, name: '狂暴'}, {});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(events.length, 0);
  assert.equal(scans, 1);
  assert.deepEqual(service.getStatus().revisions, baseRevs);
  assert.ok(service.previews.has(preview.id));

  // Blank actor notifies identity only, not names or packs
  f.hooks.callAll('createActor', {id: 'a1', uuid: 'Actor.a1', items: new Map()}, {});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].changes, ['identity']);
  assert.equal(service.getStatus().revisions.packs, baseRevs.packs);

  // Embedded Han item notifies names only without touching index, packs, metadataCache or previews
  const previewBeforeEmbedded = service.preview({includeRisk: true});
  const cachedMeta = service.metadataCache;
  const beforeEmbeddedScans = scans;
  const beforeIndexRev = service.getStatus().revisions.index;
  f.hooks.callAll('createItem', {id: 'i1', uuid: 'Actor.a1.Item.i1', name: '狂暴', parent: {documentName: 'Actor', id: 'a1'}}, {});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(events.length, 2);
  assert.deepEqual(events[1].changes, ['names']);
  assert.equal(service.getStatus().revisions.index, beforeIndexRev);
  assert.equal(service.getStatus().revisions.packs, baseRevs.packs);
  assert.ok(service.previews.has(previewBeforeEmbedded.id));
  service.read();
  assert.equal(service.metadataCache, cachedMeta);
  assert.equal(scans, beforeEmbeddedScans);
  service.destroy();
});

test('incremental describeGroupingIndex reuses untouched entries, detects owner changes, and readMembership stays lightweight', async () => {
  const f = runtimeFixture();
  f.qi.hasIndex = true;
  const fighter = {item: {uuid: 'Item.fighter', package: undefined, name: '战士 Fighter', documentType: 'Item', subType: 'class',
    system: {identifier: 'fighter', source: {book: 'PHB', rules: '2014'}}}};
  const feat = {item: {uuid: 'Item.secondwind', package: undefined, name: '回气 Second Wind', documentType: 'Item', subType: 'feat',
    system: {identifier: 'second-wind', type: {value: 'class'}, requirements: 'Fighter', source: {book: 'PHB', rules: '2014'}}}};
  f.rows.push(fighter, feat);
  f.game.items.set('fighter', {...fighter.item, visible: true});
  f.game.items.set('secondwind', {...feat.item, visible: true});

  const before = f.service.read();
  const cachedFighter = f.service.metadataCache.described.get('Item.fighter');
  const cachedFeat = f.service.metadataCache.described.get('Item.secondwind');

  // Mutate one non-owner spell and notify with its document UUID
  f.rows[0].item.name = 'Updated Spell';
  f.hooks.callAll('updateItem', f.rows[0].item, {name: 'Updated Spell'});
  await new Promise(resolve => setTimeout(resolve, 10));
  const afterNonOwner = f.service.read();
  assert.equal(afterNonOwner.entries.get(f.rows[0].item.uuid).names[0], 'Updated Spell');
  assert.equal(f.service.metadataCache.described.get('Item.fighter'), cachedFighter);
  assert.equal(f.service.metadataCache.described.get('Item.secondwind'), cachedFeat);

  // read() returns deeply detached copies
  afterNonOwner.entries.get(f.rows[0].item.uuid).evidence.source.book = 'CORRUPTED';
  assert.notEqual(f.service.getMember(f.rows[0].item.uuid).evidence.source.book, 'CORRUPTED');

  // readMembership matches read() keys and rules
  const mem = f.service.readMembership([f.rows[0].item.uuid, 'Item.missing']);
  assert.equal(mem.entries.get(f.rows[0].item.uuid).rules, afterNonOwner.entries.get(f.rows[0].item.uuid).rules);
  assert.equal(mem.entries.get('Item.missing').key, null);

  // Adding or modifying an owner triggers full owner recalculation so dependent feats update
  const newClass = {item: {uuid: 'Item.barbarian', package: undefined, name: '野蛮人 Barbarian', documentType: 'Item', subType: 'class',
    system: {identifier: 'barbarian', source: {book: 'PHB', rules: '2014'}}}};
  f.rows.push(newClass);
  f.game.items.set('barbarian', {...newClass.item, visible: true});
  f.hooks.callAll('createItem', f.game.items.get('barbarian'), {});
  await new Promise(resolve => setTimeout(resolve, 10));
  const afterOwner = f.service.read();
  assert.ok(afterOwner.entries.has('Item.barbarian'));
  assert.notEqual(f.service.metadataCache.described.get('Item.secondwind'), cachedFeat);
  assert.equal(before.entries.has('Item.barbarian'), false);
  f.service.destroy();
});

test('creating/deleting monsters, non-item documents, and folder moves skip names/access while updating catalog and visibleLocalItems', async t => {
  const f = runtimeFixture();
  f.qi.hasIndex = true;
  const old = globalThis.game;
  t.after(() => { globalThis.game = old; f.service.destroy(); });
  globalThis.game = f.game;
  connectCatalog(f.service);
  f.game.packs.get('fixture.spells').documentName = 'Item';
  f.game.packs.get('fixture.spells').getIndex = async () => new Map();
  const events = [];
  f.hooks.on('truesightChanged', change => events.push(change));
  f.service.read();
  const baseRevs = {...f.service.getStatus().revisions};

  const monsterRow = {item: {uuid: 'Actor.m1', package: undefined, name: '哥布林', documentType: 'Actor', subType: 'npc', system: {source: {rules: '2014'}}}};
  const monsterDoc = {
    id: 'm1', uuid: 'Actor.m1', type: 'npc', name: '哥布林', visible: true,
    testUserPermission: () => true,
    items: new Map([
      ['f1', {id: 'f1', uuid: 'Actor.m1.Item.f1', name: '狂暴', type: 'feat'}],
      ['s1', {id: 's1', uuid: 'Actor.m1.Item.s1', name: '火球术', type: 'spell'}]
    ])
  };
  for (const item of monsterDoc.items.values()) item.parent = monsterDoc;
  f.rows.push(monsterRow);
  f.game.actors.set('m1', monsterDoc);
  f.hooks.callAll('createActor', monsterDoc, {});
  for (const item of monsterDoc.items.values()) {
    f.hooks.callAll('createItem', item, {});
    f.hooks.callAll('updateItem', item, {name: item.name + '改'});
    f.hooks.callAll('deleteItem', item, {});
  }
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].changes, ['identity']);
  assert.equal(f.service.getStatus().revisions.names, baseRevs.names);
  assert.equal(f.service.getStatus().revisions.access, baseRevs.access);
  assert.equal(f.service.getStatus().revisions.packs, baseRevs.packs);
  assert.ok(f.service.read().entries.has('Actor.m1'));

  f.rows.pop();
  f.game.actors.delete('m1');
  f.hooks.callAll('deleteActor', monsterDoc, {});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(events.length, 2);
  assert.deepEqual(events[1].changes, ['identity']);
  assert.equal(f.service.read().entries.has('Actor.m1'), false);

  for (const type of ['Scene', 'JournalEntry', 'Macro', 'RollTable']) {
    const doc = {id: 'd1', uuid: `${type}.d1`, name: '测试'};
    f.hooks.callAll(`create${type}`, doc, {});
    f.hooks.callAll(`update${type}`, doc, {name: '测试改'});
    f.hooks.callAll(`update${type}`, doc, {folder: 'folder1'});
    f.hooks.callAll(`delete${type}`, doc, {});
  }
  f.hooks.callAll('createFolder', {id: 'f1', type: 'Actor', name: 'Monsters'}, {});
  f.hooks.callAll('updateFolder', {id: 'f1', type: 'Actor', name: 'Monsters 2'}, {name: 'Monsters 2'});
  f.hooks.callAll('deleteFolder', {id: 'f1', type: 'Actor', name: 'Monsters 2'}, {});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(events.every(e => !e.changes.includes('names') && !e.changes.includes('access')), true);
  assert.equal(f.service.getStatus().revisions.names, baseRevs.names);
  assert.equal(f.service.getStatus().revisions.access, baseRevs.access);
  assert.equal(f.service.getStatus().revisions.packs, baseRevs.packs);

  f.game.items.set('w1', {id: 'w1', uuid: 'Item.w1', name: '迷踪步', type: 'spell', visible: true});
  f.game.actors.set('npc1', {
    id: 'npc1', type: 'npc', testUserPermission: () => true,
    items: new Map([['i1', {uuid: 'Actor.npc1.Item.i1', name: '狂暴', type: 'feat'}]])
  });
  f.game.actors.set('veh1', {
    id: 'veh1', type: 'vehicle', testUserPermission: () => true,
    items: new Map([['i1', {uuid: 'Actor.veh1.Item.i1', name: '攻城锤', type: 'weapon'}]])
  });
  f.game.actors.set('pc1', {
    id: 'pc1', type: 'character', testUserPermission: () => true,
    items: new Map([['i1', {uuid: 'Actor.pc1.Item.i1', name: '不屈', type: 'feat'}]])
  });
  f.game.actors.set('npcClassed', {
    id: 'npcClassed', type: 'npc', testUserPermission: () => true,
    items: new Map([
      ['c1', {uuid: 'Actor.npcClassed.Item.c1', name: 'Fighter', type: 'class'}],
      ['i2', {uuid: 'Actor.npcClassed.Item.i2', name: '动作如潮', type: 'feat'}]
    ])
  });
  const corpus = await core.loadCorpus();
  assert.deepEqual(corpus.localItems.map(item => item.uuid).sort(), ['Actor.npcClassed.Item.i2', 'Actor.pc1.Item.i1', 'Item.w1']);
});

test('sameActive undo compression handles exclusions, no-ops, includeRisk transitions, and invalid payloads', async () => {
  const f = fixture();
  await f.apply();
  const uuid = f.rows[0].item.uuid;
  const fullSnap = structuredClone(f.service.state.active);

  // Exclude stores previous.sameActive: true with previous.active: null and reloads cleanly.
  await f.service.apply(f.service.previewExclusion({uuid, excluded: true}).id);
  assert.equal(f.saved.previous.sameActive, true);
  assert.equal(f.saved.previous.active, null);
  assert.deepEqual(f.saved.previous.excluded, []);
  const reloadedAfterExclude = readReview(structuredClone(f.saved));
  assert.equal(reloadedAfterExclude.previous.sameActive, true);
  assert.equal(reloadedAfterExclude.previous.active, null);

  await f.service.undo();
  assert.deepEqual(f.service.state.excluded, []);
  assert.deepEqual(f.service.state.active, fullSnap);

  // Re-applying with identical includeRisk uses sameActive: true.
  const sameRiskPreview = f.service.preview({includeRisk: true});
  await f.service.apply(sameRiskPreview.id);
  assert.equal(f.saved.previous.sameActive, true);
  assert.equal(f.saved.previous.active, null);
  await f.service.undo();
  assert.equal(snapshotsEqual(f.service.state.active, fullSnap), true);
  assert.deepEqual(f.service.state.active.groups, fullSnap.groups);
  assert.deepEqual(f.service.state.active.records, fullSnap.records);

  // Changing includeRisk on identical group membership must preserve previous.includeRisk via full active snapshot.
  const noRiskRows = [spell('nr1'), spell('nr2')];
  const noRiskEnv = groupingFixture().environment;
  let noRiskSaved = null;
  const riskSvc = new CatalogService({
    index: () => ({status: 'ready', results: noRiskRows}),
    environment: () => noRiskEnv,
    load: () => noRiskSaved,
    save: async value => { noRiskSaved = value; }
  });
  await riskSvc.apply(riskSvc.preview({includeRisk: false}).id);
  assert.equal(riskSvc.getStatus().includeRisk, false);
  await riskSvc.apply(riskSvc.preview({includeRisk: true}).id);
  assert.equal(riskSvc.getStatus().includeRisk, true);
  assert.notEqual(noRiskSaved.previous.sameActive, true);
  assert.equal(noRiskSaved.previous.active.includeRisk, false);
  await riskSvc.undo();
  assert.equal(riskSvc.getStatus().includeRisk, false);

  // Invalid sameActive combinations must fail readReview explicitly.
  const compactFullSnap = encodeSnapshot(fullSnap);
  assert.throws(() => readReview({
    schemaVersion: 2, revision: 2, active: compactFullSnap,
    previous: {active: compactFullSnap, sameActive: true, excluded: []}, excluded: []
  }), /Invalid undo state/);
  assert.throws(() => readReview({
    schemaVersion: 2, revision: 2, active: null,
    previous: {active: null, sameActive: true, excluded: []}, excluded: []
  }), /Invalid undo state/);
  assert.throws(() => readReview({
    schemaVersion: 2, revision: 2, active: compactFullSnap,
    previous: {active: null, sameActive: 'yes', excluded: []}, excluded: []
  }), /Invalid undo state/);
});

test('encodeSnapshot and decodeCompactSnapshot reject orphan record keys, missing or duplicate members, and mismatched decision sets', () => {
  const validateCompact = s => { try { return decodeCompactSnapshot(encodeSnapshot(s)); } catch { return null; } };
  const f = fixture();
  const snap = f.service.preview({includeRisk: false}).groups.length
    ? structuredClone(f.service.makeSnapshot({includeRisk: false}))
    : null;
  assert.ok(snap && validateCompact(snap));

  const groupKeys = Object.keys(snap.groups);
  const firstKey = groupKeys[0];
  const firstMembers = snap.groups[firstKey].members;

  // Orphan record key pointing to nonexistent group.
  const orphanKey = structuredClone(snap);
  orphanKey.records[firstMembers[0]].key = 'missing-group-key';
  assert.equal(validateCompact(orphanKey), null);

  // Group referencing missing record UUID.
  const missingRec = structuredClone(snap);
  delete missingRec.records[firstMembers[0]];
  assert.equal(validateCompact(missingRec), null);

  // Duplicate member in a 2-member group.
  const dup2 = structuredClone(snap);
  dup2.groups[firstKey].members = [firstMembers[0], firstMembers[0]];
  dup2.records[firstMembers[1]].key = null;
  dup2.records[firstMembers[1]].reason = 'no-match';
  assert.equal(validateCompact(dup2), null);

  // Duplicate member in a 3-member group.
  const r3 = [spell('d3a'), spell('d3b'), spell('d3c')];
  const d3Snap = calculateDescribedGrouping(describeGroupingIndex(r3, groupingFixture().environment));
  const d3Key = Object.keys(d3Snap.groups)[0];
  const dup3 = structuredClone(d3Snap);
  dup3.groups[d3Key].members = [dup3.groups[d3Key].members[0], dup3.groups[d3Key].members[1], dup3.groups[d3Key].members[0]];
  assert.equal(validateCompact(dup3), null);

  // Mismatched reviewed-name group vs same decision, and invalid different decision sides.
  const left = f.rows[0].item.uuid, right = f.rows[1].item.uuid;
  const fSame = fixture();
  fSame.rows[1].item.system.school = 'evo';
  const sameSnap = fSame.service.makeNameDecision({left, right, kind: 'same', reason: 'Confirmed same spell'});
  assert.ok(validateCompact(sameSnap));

  const mismatchDecision = structuredClone(sameSnap);
  mismatchDecision.decisions[0].members.pop();
  assert.equal(validateCompact(mismatchDecision), null);

  const diffSnap = fSame.service.makeNameDecision({left, right, kind: 'different', reason: 'Confirmed different spells'});
  assert.ok(validateCompact(diffSnap));

  const dupSide = structuredClone(diffSnap);
  dupSide.decisions[0].sides = [[left, right], [left]];
  assert.equal(validateCompact(dupSide), null);

  const missingSide = structuredClone(diffSnap);
  missingSide.decisions[0].sides = [[left], [left]];
  assert.equal(validateCompact(missingSide), null);
});

test('runtime permission cache tracks pack, world item, actor, and embedded permissions without hooks', () => {
  const f = runtimeFixture();
  f.qi.hasIndex = true;
  let scans = 0;
  const packRow = f.rows[0];
  const worldItem = {id: 'wi1', visible: true, item: {uuid: 'Item.wi1', name: 'World Spell', documentType: 'Item', subType: 'spell', system: {identifier: 'world-spell', source: {book: 'PHB', rules: '2014'}, level: 1, school: 'abj'}}};
  const worldActor = {id: 'wa1', visible: true, testUserPermission: (_u, level) => actorEmbPerm && level === 'OBSERVER'};
  let actorEmbPerm = true;
  const actorDocRow = {item: {uuid: 'Actor.wa1', name: 'Hero', documentType: 'Actor', subType: 'character', system: {source: {book: 'PHB', rules: '2014'}}}};
  const actorEmbRow = {item: {uuid: 'Actor.wa1.Item.ei1', name: 'Embedded Spell', documentType: 'Item', subType: 'spell', system: {identifier: 'emb-spell', source: {book: 'PHB', rules: '2014'}, level: 1, school: 'abj'}}};
  f.game.items.set('wi1', worldItem);
  f.game.actors.set('wa1', worldActor);
  f.rows.push(worldItem, actorDocRow, actorEmbRow);
  f.qi.search = () => { scans++; return f.rows; };

  assert.equal(f.service.read().entries.has(packRow.item.uuid), true);
  assert.equal(f.service.read().entries.has('Item.wi1'), true);
  assert.equal(f.service.read().entries.has('Actor.wa1'), true);
  assert.equal(f.service.read().entries.has('Actor.wa1.Item.ei1'), true);
  assert.equal(scans, 1);

  // Pack visibility revoke -> restore without hooks or QI rescan.
  f.game.packs.get('fixture.spells').visible = false;
  assert.equal(f.service.read().entries.has(packRow.item.uuid), false);
  assert.equal(f.service.getMember(packRow.item.uuid).status, 'not-indexed');
  assert.equal(f.service.read().entries.has('Item.wi1'), true);
  f.game.packs.get('fixture.spells').visible = true;
  assert.equal(f.service.read().entries.has(packRow.item.uuid), true);
  assert.equal(f.service.getMember(packRow.item.uuid).status, 'pending');

  // World item visibility toggle without hooks.
  worldItem.visible = false;
  assert.equal(f.service.read().entries.has('Item.wi1'), false);
  worldItem.visible = true;
  assert.equal(f.service.read().entries.has('Item.wi1'), true);

  // Actor embedded permission & Actor visibility toggle without hooks.
  actorEmbPerm = false;
  assert.equal(f.service.read().entries.has('Actor.wa1.Item.ei1'), false);
  assert.equal(f.service.read().entries.has('Actor.wa1'), true);
  worldActor.visible = false;
  assert.equal(f.service.read().entries.has('Actor.wa1'), false);

  assert.equal(scans, 1);
  f.service.destroy();
});

test('PublicationCatalog and identifySource tuple caches invalidate when publications are added or declared', () => {
  const catalog = buildPublicationCatalog();
  const env = prepareSourceEnvironment({
    sourceCatalog: catalog,
    packs: new Map([['custom.pack', {visible: true, title: 'Custom Pack', metadata: {packageName: 'custom', label: 'Custom Pack'}}]])
  });
  const addItem = {uuid: 'Compendium.custom.pack.Item.i1', package: 'custom.pack', system: {source: {book: 'CUSTOMBOOK', rules: '2014'}}};
  const addItem2 = {uuid: 'Compendium.custom.pack.Item.i2', package: 'custom.pack', system: {source: {book: 'CUSTOMBOOK', rules: '2014'}}};
  const declItem = {uuid: 'Item.decl1', system: {source: {book: 'DECLBOOK', rules: '2024'}}};

  assert.equal(parseCitations('CUSTOMBOOK', catalog).every(c => !c.candidates.length), true);
  assert.equal(identifySource(addItem, env).status, 'unknown');
  assert.equal(identifySource(declItem, env).status, 'unknown');

  catalog.add({id: 'custom-book', label: 'CUSTOMBOOK', title: 'Custom Book', aliases: ['CUSTOMBOOK']});
  catalog.declare('DECLBOOK', 'Declared Book');

  assert.equal(parseCitations('CUSTOMBOOK', catalog)[0].candidates[0].id, 'custom-book');
  assert.equal(identifySource(addItem2, env).references[0].record.id, 'custom-book');
  const worldResult = identifySource({uuid: 'Item.decl2', system: {source: {book: 'DECLBOOK', rules: '2024'}}}, env);
  assert.equal(worldResult.status, 'confirmed');
  assert.equal(worldResult.references[0].record.label, 'DECLBOOK');
});

test('calculateDescribedGrouping does not mutate shared described entries across excluded or includeRisk runs', () => {
  const s1 = spell('s1', {name: 'Alpha', originalName: 'Alpha', system: {identifier: 'alpha', source: {book: 'TCE', rules: '2014'}, level: 1, school: 'abj'}});
  const s2 = spell('s2', {name: 'Alpha (TCE)', originalName: 'Alpha (TCE)', system: {identifier: 'alpha-tce', source: {book: 'TCE', rules: '2014'}, level: 1, school: 'abj'}});
  const env = prepareSourceEnvironment(groupingFixture().environment);
  const described = describeGroupingIndex([s1, s2], env);
  for (const e of described.values()) { e.key = null; e.risk = null; }

  const first = calculateDescribedGrouping(described, {excluded: [s1.item.uuid]}, {includeRisk: false});
  assert.equal(first.records[s1.item.uuid].warning, 'excluded');
  assert.equal(first.records[s1.item.uuid].key, null);

  const second = calculateDescribedGrouping(described, {excluded: []}, {includeRisk: true});
  assert.equal(second.records[s1.item.uuid].warning, null);
  assert.ok(second.records[s1.item.uuid].key);
  assert.equal(second.records[s2.item.uuid].key, second.records[s1.item.uuid].key);
  assert.equal(second.groups[second.records[s1.item.uuid].key].risk, 'implementation');
  for (const e of described.values()) {
    assert.equal(e.key, null);
    assert.equal(e.risk, null);
    assert.equal(e.warning, null);
  }
});

test('compact v2 encodeReview and decodeCompactSnapshot round-trip all record/group/decision variants losslessly and reject malformed wire data', () => {
  const mkSpell = key => ({
    kind: 'spell', context: null, rules: '2014', risk: 'implementation', reason: 'source-suffix',
    level: 3, school: 'evo', members: ['Compendium.a.b.Item.1', 'Compendium.a.b.Item.2']
  });
  const mkFeat = () => ({
    kind: 'feat', rules: '2024', risk: null, reason: 'item-identity',
    context: {category: 'class', subtype: '', baseItem: '', owners: [], level: 2, prerequisites: [], requirements: null},
    members: ['Compendium.a.b.Item.3', 'Item.worldFeat']
  });
  const mkManual = () => ({
    kind: 'spell', context: {}, rules: null, risk: null, reason: 'reviewed-name',
    members: ['Compendium.c.d.Item.z', 'Compendium.c.d.Item.a'] // deliberately unsorted to exercise len-8 meta.members
  });
  const decSame = {
    key: 'reviewed-name:5', kind: 'same', reason: 'Manual merge',
    members: ['Compendium.c.d.Item.z', 'Compendium.c.d.Item.a'], sides: null,
    evidence: {'Compendium.c.d.Item.z': 'ev1', 'Compendium.c.d.Item.a': 'ev2'}
  };
  const decDiff = {
    key: 'reviewed-name:6', kind: 'different', reason: 'Distinct rules',
    members: ['Item.indNomatch', 'Item.indRules'], sides: [['Item.indNomatch'], ['Item.indRules']],
    evidence: {'Item.indNomatch': 'ev3', 'Item.indRules': 'ev4'}
  };
  const snap = {
    version: 1, ruleVersion: GROUP_RULE_VERSION, createdAt: 1700000000000, includeRisk: true,
    records: {
      'Compendium.a.b.Item.1': {fingerprint: fingerprintHash('s1'), nameFingerprint: '["alpha",null]', key: 'g:spell', warning: null, reason: null},
      'Compendium.a.b.Item.2': {fingerprint: fingerprintHash('s2'), nameFingerprint: '["alpha","phb"]', key: 'g:spell', warning: null, reason: null},
      'Compendium.a.b.Item.3': {fingerprint: fingerprintHash('f1'), nameFingerprint: null, key: 'g:feat', warning: null, reason: null},
      'Item.worldFeat': {fingerprint: fingerprintHash('f2'), nameFingerprint: null, key: 'g:feat', warning: null, reason: null},
      'Compendium.c.d.Item.z': {fingerprint: fingerprintHash('m1'), nameFingerprint: null, key: 'reviewed-name:5', warning: 'spell', reason: null},
      'Compendium.c.d.Item.a': {fingerprint: fingerprintHash('m2'), nameFingerprint: null, key: 'reviewed-name:5', warning: null, reason: null},
      'Item.indNomatch': {fingerprint: fingerprintHash('n1'), nameFingerprint: null, key: null, warning: null, reason: 'no-match'},
      'Item.indRules': {fingerprint: fingerprintHash('r1'), nameFingerprint: null, key: null, warning: 'rules', reason: 'rules'},
      'Item.indOrigin': {fingerprint: fingerprintHash('o1'), nameFingerprint: null, key: null, warning: null, reason: 'origin'},
      'Compendium.x.y.Item.dupWarn': {fingerprint: fingerprintHash('w1'), nameFingerprint: null, key: null, warning: 'identity', reason: 'awaiting-review'}
    },
    groups: {'g:spell': mkSpell('g:spell'), 'g:feat': mkFeat(), 'reviewed-name:5': mkManual()},
    decisions: [decSame, decDiff]
  };
  const state = {
    schemaVersion: 2, revision: 7, active: snap,
    previous: {active: null, sameActive: true, excluded: ['Item.indRules']},
    excluded: [], publisherId: 'gm1', publishedAt: 1700000001234, operation: 'apply'
  };
  const encoded = encodeReview(state);
  assert.equal(encoded.schemaVersion, 2);
  const wire = JSON.parse(JSON.stringify(encoded));
  const roundTripped = readReview(wire);
  assert.deepEqual(roundTripped, state);

  // Also test encoding a state with full previous.active and __proto__ UUID safety.
  const snapWithProto = structuredClone(snap);
  Object.defineProperty(snapWithProto.records, '__proto__', {
    value: {fingerprint: fingerprintHash('p'), nameFingerprint: null, key: null, warning: null, reason: 'origin'},
    enumerable: true, writable: true, configurable: true
  });
  const fullPrevState = {schemaVersion: 2, revision: 8, active: snapWithProto, previous: {active: snap, excluded: []}, excluded: ['__proto__']};
  const wireFull = JSON.parse(JSON.stringify(encodeReview(fullPrevState)));
  const decodedFull = readReview(wireFull);
  assert.equal(Object.hasOwn(decodedFull.active.records, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(decodedFull.active.records), Object.prototype);
  assert.deepEqual(decodedFull, fullPrevState);

  // Strict rejection on malformed compact v2 structures.
  const baseCompact = JSON.parse(JSON.stringify(encodeSnapshot(snap)));
  assert.ok(decodeCompactSnapshot(baseCompact));
  const badCases = [
    c => { c.p.push('extra'); },
    c => { c.r[0][0][2] = 999; },
    c => { c.r[c.p.indexOf('')].find(t => t[0] === 'Item.indRules')[2] = -999; },
    c => { c.p.push('Compendium.a.b.Item.'); c.r.push([['1', fingerprintHash('dup')]]); },
    c => { c.r[0] = c.r[0].filter(t => t[0] !== '1'); c.r[0].push(['1', fingerprintHash('x')]); },
    c => { c.r[0][0][1] = '["Item","spell","alpha","2014",1,"abj",null]'; },
    c => { c.g[0][0] = c.g[1][0]; },
    c => { c.d[0].members.pop(); },
    c => { c.g[2][7].members = ['Item.worldFeat']; }
  ];
  for (const mutate of badCases) {
    const copy = structuredClone(baseCompact);
    mutate(copy);
    assert.equal(decodeCompactSnapshot(copy), null);
  }
  assert.throws(() => readReview({
    schemaVersion: 2, revision: 1, active: baseCompact,
    previous: {active: baseCompact, sameActive: true, excluded: []}, excluded: []
  }), /Invalid undo state/);
});

test('hashed fingerprints detect mutations and legacy schemaVersion 1 or raw-JSON fingerprints are rejected', () => {
  const fpA = fingerprintHash('["Item","spell","alpha","2014",1,"abj",null]');
  const fpB = fingerprintHash('["Item","spell","alpha","2014",2,"abj",null]');
  assert.match(fpA, /^h1:[A-Za-z0-9_-]{22}$/);
  assert.equal(fpA, fingerprintHash('["Item","spell","alpha","2014",1,"abj",null]'));
  assert.notEqual(fpA, fpB);

  const s1 = spell('s1', {name: 'Alpha', system: {identifier: 'alpha', source: {book: 'PHB', rules: '2014'}, level: 1, school: 'abj'}});
  const s2 = spell('s2', {name: 'Alpha 2', system: {identifier: 'alpha', source: {book: 'PHB', rules: '2014'}, level: 1, school: 'abj'}});
  const f1 = {item: {uuid: 'Compendium.fixture.spells.Item.f1', package: 'fixture.spells', name: 'Feat 1', documentType: 'Item', subType: 'feat', system: {identifier: 'feat-1', type: {value: 'feat', subtype: '', baseItem: ''}, requirements: '', prerequisites: {}, source: {book: 'PHB', rules: '2014'}}}};
  const f2 = {item: {uuid: 'Compendium.fixture.spells.Item.f2', package: 'fixture.spells', name: 'Feat 2', documentType: 'Item', subType: 'feat', system: {identifier: 'feat-1', type: {value: 'feat', subtype: '', baseItem: ''}, requirements: '', prerequisites: {}, source: {book: 'PHB', rules: '2014'}}}};
  const rows = [s1, s2, f1, f2];
  const env = groupingFixture().environment;

  const legacyV1 = {
    schemaVersion: 1, revision: 1, excluded: [], previous: null,
    active: {
      version: 1, ruleVersion: GROUP_RULE_VERSION, createdAt: 1, includeRisk: false, decisions: [],
      records: {
        [s1.item.uuid]: {fingerprint: fpA, nameFingerprint: null, key: 'spell:2014:alpha', warning: null, reason: null},
        [s2.item.uuid]: {fingerprint: fpA, nameFingerprint: null, key: 'spell:2014:alpha', warning: null, reason: null}
      },
      groups: {
        'spell:2014:alpha': {kind: 'spell', context: null, rules: '2014', level: 1, school: 'abj', risk: null, reason: 'identifier', members: [s1.item.uuid, s2.item.uuid]}
      }
    }
  };
  for (const bad of [
    legacyV1,
    {
      schemaVersion: 2, revision: 1, excluded: [], previous: null,
      active: {
        version: 1, ruleVersion: GROUP_RULE_VERSION,
        p: ['Compendium.fixture.spells.Item.'],
        r: [[['s1', '["Item","spell","alpha","2014",1,"abj",null]', 0], ['s2', fpA, 0]]],
        g: [['spell:2014:alpha', 'spell', '2014', null, 'identifier', 1, 'abj']],
        d: []
      }
    }
  ]) {
    const rejected = new CatalogService({
      index: () => ({status: 'ready', results: rows}),
      environment: () => env,
      load: () => bad,
      save: async () => {}
    });
    assert.equal(rejected.getStatus().status, 'failed');
    assert.equal(rejected.getStatus().reason, 'invalid-review');
    assert.throws(() => rejected.read(), {code: 'invalid-review'});
  }

  const svc = new CatalogService({
    index: () => ({status: 'ready', results: rows}),
    environment: () => env,
    load: () => null,
    save: async () => {}
  });
  const validSnap = svc.makeSnapshot({includeRisk: false});
  const reloaded = new CatalogService({
    index: () => ({status: 'ready', results: rows}),
    environment: () => env,
    load: () => encodeReview({schemaVersion: 2, revision: 1, active: validSnap, previous: null, excluded: []}),
    save: async () => {}
  });
  const view = reloaded.read();
  assert.equal(view.groups.size, 2);
  assert.equal(view.entries.get(s1.item.uuid).key, 'spell:2014:alpha');
  assert.equal(view.entries.get(s1.item.uuid).warning, null);

  // Mutating an item immediately invalidates hashed fingerprint match.
  s1.item.system.level = 3;
  reloaded.invalidate('index', ['identity']);
  assert.equal(reloaded.getMember(s1.item.uuid).warning, 'identity');
  assert.equal(reloaded.getMember(s1.item.uuid).key, null);
});

test('lazy nameEvidence skips normal reads and planAliases handles single-to-multi candidate promotion accurately', () => {
  const s1 = spell('s1', {name: '火球术', originalName: 'Fireball', system: {identifier: 'fireball', source: {book: 'PHB', rules: '2014'}, level: 3, school: 'evo'}});
  const s2 = spell('s2', {name: '火球术', originalName: 'Fireball', system: {identifier: 'fireball-alt', source: {book: 'PHB', rules: '2014'}, level: 3, school: 'abj'}});
  const env = groupingFixture().environment;
  const described = describeGroupingIndex([s1, s2], env);
  assert.equal(described.get(s1.item.uuid).nameEvidence, null);

  const svc = new CatalogService({index: () => ({status: 'ready', results: [s1, s2]}), environment: () => env, load: () => null, save: async () => {}});
  svc.read();
  assert.equal(svc.metadataCache.described.get(s1.item.uuid).nameEvidence, null);
  const nr = svc.readNameReview();
  assert.equal(nr.count, 1);
  assert.ok(Array.isArray(svc.metadataCache.described.get(s1.item.uuid).nameEvidence));

  const lookupNames = new Set(['Fireball', 'Light', 'Radiance']);
  const groups = new Map([
    ['g:single', [{displayName: '单一法术', originalName: 'Light', source: 'Compendium.p.p.Item.1', type: 'spell', rules: '2014', lookupNames: []}]],
    ['g:conflict', [{displayName: '光亮冲突', originalName: 'Light', source: 'Compendium.p.p.Item.2', type: 'spell', rules: '2014', lookupNames: []}]],
    ['g:null', [{displayName: '纯中无原名', originalName: undefined, source: 'Compendium.p.p.Item.3', type: 'spell', rules: '2014', lookupNames: []}]]
  ]);
  const pairs = [
    {translatedName: '光亮冲突', englishName: 'Radiance', source: 'p#2', type: 'spell', rules: '2014'},
    {translatedName: '无英名', englishName: null, source: 'p#3', type: 'spell', rules: '2014'}
  ];
  const plan = planAliases({pairs, lookupNames, groups});
  assert.equal(plan.aliases.get('单一法术'), 'Light');
  assert.equal(plan.aliases.has('光亮冲突'), false);
  assert.equal(plan.report.clusterErrors.length, 1);
  assert.equal(plan.report.conflicts.some(c => c.displayName === '无英名' && c.reason === 'unknown-original'), true);
  assert.equal(plan.report.unsupported, 1);
});

test('virtual pack providers integrate behind game.packs for permissions, source metadata, rule evidence, and names corpus', async t => {
  const f = runtimeFixture();
  f.qi.hasIndex = true;
  const oldGame = globalThis.game;
  t.after(() => {
    globalThis.game = oldGame;
    f.service.destroy();
  });
  globalThis.game = f.game;
  connectCatalog(f.service);

  const coldUuid = 'Compendium.cold-mod.spells.Item.cold1';
  const coldItem = {
    item: {
      uuid: coldUuid,
      package: 'cold-mod.spells',
      packageName: 'Cold Spells',
      name: '冷库火球',
      originalName: 'Cold Fireball',
      documentType: 'Item',
      subType: 'spell',
      system: {identifier: 'cold-fireball', source: {rules: '2014', book: 'CUSTOMBOOK'}, level: 3, school: 'evo'}
    }
  };
  f.rows.push(coldItem);

  // Without provider, cold pack missing from game.packs is excluded
  assert.equal(f.service.read().entries.has(coldUuid), false);

  let visible = true;
  const coldRow = {
    _id: 'cold1',
    uuid: coldUuid,
    name: '冷库火球',
    type: 'spell',
    originalName: 'Cold Fireball',
    system: {identifier: 'cold-fireball', source: {rules: '2014', book: 'CUSTOMBOOK'}, level: 3, school: 'evo'},
    flags: {babele: {originalName: 'Cold Fireball'}}
  };
  const coldIndex = new Map([['cold1', coldRow]]);
  const makeProvider = (title, ruleText) => new Map([
    ['cold-mod.spells', {
      collection: 'cold-mod.spells',
      get visible() { return visible; },
      documentName: 'Item',
      title,
      metadata: {packageName: 'cold-mod', packageType: 'module', label: title, flags: {dnd5e: {sourceBook: 'CUSTOMBOOK'}}},
      index: coldIndex,
      getIndex: async () => coldIndex,
      getDocument: async id => (id === 'cold1' ? {_id: 'cold1', system: {description: {value: ruleText}}} : null)
    }],
    // Must NEVER shadow an existing hot pack in game.packs
    ['fixture.spells', {
      visible: false,
      documentName: 'Item',
      title: 'Shadow Attempt',
      metadata: {packageName: 'shadow', label: 'Shadow'}
    }]
  ]);

  const events = [];
  f.hooks.on('truesightChanged', ev => events.push(ev));

  const disposeFirst = f.service.registerPackProvider('cold-fish', makeProvider('Old Cold Spells', '<p>Old text</p>'));
  const disposeSecond = f.service.registerPackProvider('cold-fish', () => makeProvider('Cold Spells Vault', '<p>Cold boom rule text</p>'));
  // Stale disposer cannot remove replacement provider
  assert.equal(disposeFirst(), false);

  // Catalog reads cold item with pack sourceBook fallback and hot game.packs precedence preserved
  const catalogView = f.service.read();
  assert.equal(catalogView.entries.size, 7);
  const coldEntry = catalogView.entries.get(coldUuid);
  assert.ok(coldEntry);
  assert.equal(coldEntry.evidence.source.status, 'confirmed');
  assert.equal(events.some(e => catalog.affects(e, ['identity', 'names', 'access', 'sources'])), true);

  // Rule evidence reads virtual pack on demand
  const evidence = await f.service.loadRuleEvidence([coldUuid]);
  assert.equal(evidence[0].status, 'ready');
  assert.equal(evidence[0].text, 'Cold boom rule text');

  // Names corpus includes visible virtual pack
  const corpus = await core.loadCorpus();
  assert.equal(corpus.indexes.has('cold-mod.spells'), true);
  assert.equal(corpus.indexes.get('cold-mod.spells').get('cold1').originalName, 'Cold Fireball');

  // Dynamic visibility toggle removes cold item without re-scanning QI and drops corpus entry
  visible = false;
  assert.equal(f.service.read().entries.has(coldUuid), false);
  assert.equal(corpus.isAccessCurrent(), false);
  const hiddenCorpus = await core.loadCorpus();
  assert.equal(hiddenCorpus.indexes.has('cold-mod.spells'), false);

  // Disposing active provider cleanly removes virtual packs and invalidates catalog
  visible = true;
  assert.equal(disposeSecond(), true);
  assert.equal(disposeSecond(), false);
  assert.equal(f.service.read().entries.has(coldUuid), false);
});

test('catalog propagates pack delivery tier tags without altering grouping fingerprints', async t => {
  const f = runtimeFixture();
  f.qi.hasIndex = true;
  const oldGame = globalThis.game;
  t.after(() => {
    globalThis.game = oldGame;
    f.service.destroy();
  });
  globalThis.game = f.game;
  connectCatalog(f.service);

  const makeEntry = (id, packId, extraFlags = {}) => ({
    _id: id,
    uuid: `Compendium.${packId}.Item.${id}`,
    package: packId,
    packageName: packId,
    documentType: 'Item',
    subType: 'spell',
    name: `Spell ${id}`,
    originalName: 'Example Spell',
    type: 'spell',
    flags: extraFlags,
    system: {identifier: 'example-spell', level: 4, school: 'con', source: {rules: '2014', book: 'PHB'}},
  });

  const makeVirtualPack = (id, entry, delivery) => [id, {
    collection: id,
    visible: true,
    documentName: 'Item',
    title: id,
    metadata: {
      packageName: id.split('.')[0],
      packageType: 'module',
      label: id,
      flags: delivery !== undefined ? {truesight: {delivery}} : {},
    },
    index: new Map([[entry._id, entry]]),
    async getIndex() {
      if (delivery === 'fallback') throw new Error('fallback pack should not be indexed by names.loadCorpus');
      return new Map([[entry._id, entry]]);
    },
  }];

  const coldItem = makeEntry('c1', 'cold.spells', {'chris-premades': {info: {identifier: 'example-spell'}}});
  const fallbackItem = makeEntry('f1', 'fallback.spells');
  const invalidItem = makeEntry('x1', 'invalid.spells');
  f.rows.push({item: coldItem}, {item: fallbackItem}, {item: invalidItem});

  f.service.registerPackProvider('delivery-test', new Map([
    makeVirtualPack('cold.spells', coldItem, 'cold'),
    makeVirtualPack('fallback.spells', fallbackItem, 'fallback'),
    makeVirtualPack('invalid.spells', invalidItem, 'bogus'),
  ]));

  const baselineHotUuid = 'Compendium.fixture.spells.Item.old1';
  const coldUuid = 'Compendium.cold.spells.Item.c1';
  const fallbackUuid = 'Compendium.fallback.spells.Item.f1';
  const invalidUuid = 'Compendium.invalid.spells.Item.x1';

  const cat = f.service.read();
  assert.deepEqual(cat.entries.get(coldUuid).tags, ['automation', 'cold']);
  assert.deepEqual(cat.entries.get(fallbackUuid).tags, ['fallback']);
  assert.deepEqual(cat.entries.get(invalidUuid).tags, []);

  // Preview + Apply groups all delivery tiers together and calculates identical fingerprints
  const preview = f.service.preview({includeRisk: true});
  await f.service.apply(preview.id);
  const applied = f.service.read();
  const hotKey = applied.entries.get(baselineHotUuid)?.key;
  assert.ok(hotKey);
  assert.equal(applied.entries.get(coldUuid)?.key, hotKey);
  assert.equal(applied.entries.get(fallbackUuid)?.key, hotKey);
  assert.equal(applied.entries.get(invalidUuid)?.key, hotKey);

  const described = f.service.metadataCache.described;
  const hotFp = described.get(baselineHotUuid)?.fingerprint;
  assert.ok(hotFp);
  assert.equal(described.get(coldUuid)?.fingerprint, hotFp);
  assert.equal(described.get(fallbackUuid)?.fingerprint, hotFp);

  // names.loadCorpus includes cold and invalid-delivery packs while isolating fallback packs
  const corpus = await core.loadCorpus();
  assert.equal(corpus.indexes.has('cold.spells'), true);
  assert.equal(corpus.indexes.has('invalid.spells'), true);
  assert.equal(corpus.indexes.has('fallback.spells'), false);
  assert.equal(corpus.sources.has('fallback.spells'), false);
});

test('settled index, source and access notifications refresh deterministic membership for both consumers without publishing review', async t => {
  const f=runtimeFixture(), s=f.service, [a,b]=f.rows;
  f.qi.hasIndex=true; f.rows.splice(2); t.after(()=>s.destroy());
  b.item.package='srd.spells'; b.item.uuid='Compendium.srd.spells.Item.srd';
  f.game.packs.set(b.item.package,{visible:true});
  const notices=[];
  f.hooks.on('truesightChanged',change=>{
    const member=s.readMembership([a.item.uuid]).entries.get(a.item.uuid);
    notices.push({changes:change.changes, key:member.key});
  });
  const settle=()=>new Promise(resolve=>setTimeout(resolve,5));
  const key=s.getMember(a.item.uuid).key; assert.ok(key);
  const untouched=s.metadataCache.described.get(a.item.uuid);
  // Simulate a competing early read and a later in-place QI hook update.
  f.hooks.callAll('updateItem',b.item,{'flags.neptunium.englishName':'Unrelated'});
  assert.equal(s.getMember(a.item.uuid).key,key);
  b.item.flags={neptunium:{englishName:'Unrelated'}};
  await settle();
  assert.deepEqual(notices.at(-1),{changes:['identity','names'], key:null});
  assert.equal(s.metadataCache.described.get(a.item.uuid),untouched);
  delete b.item.flags;
  b.item.system.source.book='Unregistered Book';
  f.hooks.callAll('updateItem',b.item,{'system.source.book':'Unregistered Book'});
  await settle(); assert.equal(s.read().groups.size,0);
  const unregister=s.registerPublications('fixture',[{id:'srd51',label:'SRD 5.1',title:'System Reference Document 5.1',aliases:['Unregistered Book']}]);
  assert.ok(notices.at(-1).changes.includes('sources'));assert.equal(notices.at(-1).key,key);
  unregister(); assert.equal(notices.at(-1).key,null);
  b.item.system.source.book='SRD 5.1'; f.hooks.callAll('updateItem',b.item,{'system.source.book':'SRD 5.1'});
  await settle(); assert.equal(notices.at(-1).key,key);
  f.game.packs.get(b.item.package).visible=false;
  f.hooks.callAll('updateCompendium',{}, {ownership:{default:0}});
  assert.ok(notices.at(-1).changes.includes('access')); assert.equal(notices.at(-1).key,null);
  assert.equal(s.getMember(b.item.uuid).status,'not-indexed');
  assert.ok(notices.every(n=>!n.changes.includes('review'))); assert.equal(s.revisions.review,0);
  assert.equal(s.state.revision,0); assert.equal(f.settings.get('truesight.review'),null);
});
