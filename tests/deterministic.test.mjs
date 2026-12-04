import test from 'node:test';
import assert from 'node:assert/strict';
import {CatalogService} from '../module/scripts/catalog/service.mjs';
import {connectCatalog} from '../module/scripts/catalog/api.mjs';
import {itemGroups, loadGrouping} from '../module/scripts/names/groups.mjs';
import {buildGroupingCatalog} from '../module/scripts/catalog/identity.mjs';
import {readReview} from '../module/scripts/catalog/state.mjs';
import {reviewRows, filterReviewRows} from '../module/scripts/review-model.mjs';
import {spell} from './catalog-fixture.mjs';

function copy(id, book, {pack = 'fixture.' + id, rules = '2014', ...patch} = {}) {
  return spell(id, {package: pack, uuid: `Compendium.${pack}.Item.${id}`, ...patch,
    system: {source: {book, rules}, ...patch.system}});
}
const uuid = row => row.item.uuid;
const ids = rows => rows.map(uuid).sort();
function fixture(rows, saved = null, canManage = true) {
  const events = [], writes = [];
  const service = new CatalogService({index: () => ({results: rows}), environment: () => ({}), load: () => saved,
    save: async value => { writes.push(value); }, notify: change => events.push(change), canManage: () => canManage});
  return {service, events, writes};
}
const decide = (kind, left, right) => ({kind, left: uuid(left), right: uuid(right), reason: 'Checked the printed rule.'});

test('PHB and SRD project one detached, read-only group before any world review', async () => {
  const rows = [
    copy('phb', 'PHB', {name: '示例', flags: {babele: {originalName: 'Ｅｘａｍｐｌｅ　Ｓｐｅｌｌ'}}}),
    copy('srd', 'SRD 5.1', {name: '示例法术', flags: {neptunium: {englishName: '  EXAMPLE   Spell  '}}})
  ];
  const {service, writes, events} = fixture(rows);
  const view = service.read([uuid(rows[1])]), [group] = view.groups.values();
  assert.equal(view.status, 'unreviewed');
  assert.equal(group.reason, 'deterministic');
  assert.deepEqual(group.members.sort(), ids(rows));
  assert.equal(view.entries.size, 1);
  for (const e of service.read().entries.values()) {
    assert.deepEqual([e.key, e.status, e.reason, e.warning, e.risk], [group.key, 'member', 'deterministic', null, null]);
    assert.equal(service.readMembership([e.uuid]).entries.get(e.uuid).key, group.key);
  }
  group.members.length = 0;
  const p = service.preview();
  assert.equal(p.diff.added, 0);
  assert.equal(p.applicable, false);
  assert.deepEqual(filterReviewRows(reviewRows(service.read(), p), view, 'changes'), []);
  await service.apply(p.id);
  assert.equal(service.state.active, null);
  assert.equal(service.state.revision, 0);
  assert.equal(service.getStatus().canUndo, false);
  assert.deepEqual(writes, []); assert.deepEqual(events, []);
  assert.equal(fixture(rows, null, false).service.read().groups.get(group.key).members.length, 2);
});

test('name evidence shares live membership for indexed compendium and world copies without reading full DTOs', async t => {
  const pack=copy('phb','PHB',{name:'示例法术',originalName:'Example Spell'}), local=copy('world','SRD 5.1',{name:'例术',originalName:'Example Spell'});
  local.item.uuid='Item.world'; delete local.item.package;
  const rows=[pack,local], {service:s}=fixture(rows,null,false);
  connectCatalog(s); t.after(()=>connectCatalog(null));
  const [group]=s.read().groups.values(), catalogFor=await loadGrouping();
  const indexes=new Map([[pack.item.package,new Map([['phb',{...pack.item,_id:'phb',type:'spell'}]])]]);
  const locals=[{...local.item,type:'spell'},{...local.item,type:'spell',uuid:'Actor.pc.Item.unindexed'}];
  s.read=()=>assert.fail('names must use lightweight membership');
  const names=()=>itemGroups(indexes,catalogFor,locals);
  assert.deepEqual(names().get(group.key).map(e=>e.source).sort(),group.members.sort());
  assert.deepEqual(names().get(locals[1].uuid).map(e=>e.source),[locals[1].uuid]);
  local.item.system.source.book='TCE'; s.invalidate('index',['identity']);
  assert.deepEqual([...names().keys()].sort(),[uuid(pack),uuid(local),locals[1].uuid].sort());
});

test('reference publications match only their edition of each core book, including MM 2025', () => {
  for (const [rules, references, books] of [
    ['2014', ['Basic Rules (2014)', 'SRD 5.1'], ['PHB', 'DMG', 'MM']],
    ['2024', ['Free Rules 2024', 'SRD 5.2'], ['XPHB', 'XDMG', 'XMM']]
  ]) for (const ref of references) for (const book of books) {
    const result = buildGroupingCatalog([copy('ref', ref, {rules}), copy('book', book, {rules})]);
    assert.equal(result.entries.get('Compendium.fixture.ref.Item.ref').effectiveReason, 'deterministic', ref + ' / ' + book);
  }
});

test('incomplete, conflicting, excluded and source-suffix evidence never proves automatic membership', () => {
  const a = copy('a', 'PHB');
  const cases = [
    copy('differentName', 'PHB', {originalName: 'Unrelated'}),
    copy('noEnglish', 'PHB', {name: '没有英文'}),
    copy('conflictingNames', 'PHB', {originalName: 'Example Spell', flags: {babele: {originalName: 'Other Spell'}}}),
    copy('differentBook', 'TCE'), copy('unknownBook', 'Unregistered Source'), copy('unknownRules', 'TCE', {rules: null}),
    copy('sourceConflict', '', {system: {source: {book: 'PHB', rules: '2014', custom: 'TCE'}}}),
    copy('editionConflict', 'SRD 5.2'), copy('differentEdition', 'XPHB', {rules: '2024'}),
    copy('wrongContext', 'PHB', {system: {school: 'abj'}}),
    copy('noIdentity', 'PHB', {system: {identifier: ''}}),
    copy('differentIdentity', 'PHB', {system: {identifier: 'another-spell'}})
  ];
  for (const row of cases) assert.equal(buildGroupingCatalog([a, row]).groups.size, 0, uuid(row));
  const b = copy('b', 'SRD 5.1');
  const excluded = buildGroupingCatalog([a,b], {}, null, {excluded: [uuid(b)]});
  assert.equal(excluded.groups.size, 0); assert.equal(excluded.entries.get(uuid(b)).reason, 'excluded');
  const suffix = copy('suffix', 'PHB', {originalName: 'Example Spell (PHB)', system: {identifier: 'example-spell-phb'}});
  const {service} = fixture([a, suffix]);
  assert.equal(service.read().groups.size, 0);
  const risk = service.preview({includeRisk: true});
  assert.deepEqual(risk.groups.map(g => [g.reason, g.risk]), [['source-suffix','implementation']]);
  assert.equal(service.read().groups.size, 0);
});

test('identity buckets use document origin and type context, never a shared display name alone', () => {
  const original = copy('actor', 'MM', {documentType: 'Actor', subType:'npc', originalName:'Example Monster'});
  original.item.uuid = 'Compendium.fixture.actor.Actor.actor';
  const clone = {...original.item, package: undefined, uuid: 'Actor.world', _stats: {compendiumSource: uuid(original)}};
  assert.equal(buildGroupingCatalog([original, {item:clone}]).entries.get(clone.uuid).reason, 'deterministic');
  clone._stats.compendiumSource = 'Compendium.fixture.actor.Actor.other';
  assert.equal(buildGroupingCatalog([original, {item:clone}]).groups.size, 0);
  const a = copy('class1', 'PHB', {subType:'subclass', system:{classIdentifier:'fighter'}}),
    b = copy('class2', 'SRD 5.1', {subType:'subclass', system:{classIdentifier:'barbarian'}});
  assert.equal(buildGroupingCatalog([a,b]).groups.size, 0);
  b.item.system.classIdentifier='fighter';
  assert.equal(buildGroupingCatalog([a,b]).groups.size, 1);
});

test('a unique largest pairwise-compatible subset wins; ties and same-side alternatives stay pending in either order', () => {
  const phb = copy('phb', 'PHB'), srd = copy('srd', 'SRD 5.1'), dmg = copy('dmg', 'DMG'), other = copy('phb2', 'PHB');
  const ambiguous = [phb, srd, dmg], majority = [...ambiguous, other];
  for (const rows of [ambiguous, ambiguous.toReversed(), [phb, copy('duplicate', 'PHB', {pack:phb.item.package}), srd]]) {
    const s=fixture(rows).service;
    assert.equal(s.read().groups.size, 0);
    assert.ok([...s.read().entries.values()].every(e => e.reason === 'awaiting-review'));
    assert.equal(s.preview().diff.added, 1); // A judgment call, still available for GM review.
  }
  for (const rows of [majority, majority.toReversed()]) {
    const s=fixture(rows).service, [g]=s.read().groups.values();
    assert.deepEqual(g.members.sort(), ids([phb,srd,other])); assert.equal(s.getMember(uuid(dmg)).reason, 'awaiting-review');
  }
  // Nonempty pairwise intersections suffice; no one book is common to all three.
  const triangle = ['PHB / TCE', 'TCE / XGE', 'XGE / PHB'].map((source,i)=>copy(String(i),source));
  assert.deepEqual([...fixture(triangle).service.read().groups.values()][0].members.sort(), ids(triangle));
});

test('large disjoint publication families are compared by size, not by first match', () => {
  const phb=Array.from({length:32},(_,i)=>copy('phb'+i,'PHB')), tce=Array.from({length:32},(_,i)=>copy('tce'+i,'TCE'));
  assert.equal(buildGroupingCatalog([...phb,...tce]).groups.size,0);
  phb.push(copy('more','PHB'));
  const view=buildGroupingCatalog([...tce,...phb]);
  assert.deepEqual([...view.groupRecords.values()].map(g=>g.members.sort()),[ids(phb)]);
});

test('different can override an effective deterministic pair through name review; undo, revocation and staleness re-evaluate it', async () => {
  const rows=[copy('a','PHB'),copy('b','SRD 5.1')], {service:s,writes}=fixture(rows);
  assert.equal(s.readNameReview().count,0);
  const options={includeDeterministic:true}, [set]=s.readNameReview(options).sets;
  const [pair]=s.readNameSet(set.key, options).pairs;
  assert.deepEqual([pair.status,pair.basis],['grouped','deterministic']);
  assert.throws(()=>s.previewNameDecision(decide('same',...rows)),{code:'already-grouped'});
  const preview=s.previewNameDecision(decide('different',...rows));
  assert.deepEqual(preview.decision.sides, rows.map(row=>[uuid(row)]));
  assert.equal(preview.groups.length,0); assert.equal(s.read().groups.size,1);
  await s.apply(preview.id);
  assert.equal(s.read().groups.size,0); assert.equal(s.readNameReview(options).count,0);
  const split=readReview(writes.at(-1)); assert.deepEqual(Object.keys(split.active.groups), []);
  const player=fixture(rows,writes.at(-1),false).service; assert.equal(player.read().groups.size,0);
  const [d]=s.readNameDecisions();
  assert.equal(s.preview().diff.added,0);
  await s.apply(s.previewNameDecision({kind:'revoke',key:d.key}).id);
  assert.equal([...s.read().groups.values()][0].reason,'deterministic');
  const auto=s.preview(), revision=s.state.revision; assert.equal(auto.applicable,false);
  await s.apply(auto.id); assert.equal(s.state.revision,revision);
  await s.undo(); assert.equal(s.read().groups.size,0);
  rows[0].item.system.source={book:'Basic Rules',rules:'2014'};
  assert.equal(s.readNameDecisions()[0].current,false);
  assert.equal([...s.read().groups.values()][0].reason,'deterministic');
});

test('an applied same decision anchors compatible newcomers without recording them or depending on anchor order', async () => {
  const a=copy('a','PHB'), b=copy('b','DMG'), rows=[a,b], {service:s,writes}=fixture(rows);
  await s.apply(s.previewNameDecision(decide('same',a,b)).id);
  const key=s.getMember(uuid(a)).key, c=copy('c','SRD 5.1'); rows.unshift(c);
  assert.equal(s.getMember(uuid(c)).reason,'deterministic');
  assert.equal(s.read([uuid(c)]).groups.get(key).reason,'reviewed-name');
  assert.equal(s.getMember(uuid(b)).reason,'reviewed-name');
  await s.apply(s.preview().id);
  const stored=readReview(writes.at(-1)).active;
  assert.deepEqual(stored.groups[key].members,ids([a,b])); assert.equal(stored.records[uuid(c)],undefined);
  const split=s.previewNameDecision(decide('different',a,c));
  assert.deepEqual(split.decision.sides,[ids([a,b]),[uuid(c)]]);
  await s.apply(split.id);
  assert.deepEqual(s.read().groups.get(key).members.sort(),ids([a,b]));
  assert.equal(s.getMember(uuid(c)).key,null);
  const x=copy('x','TCE'), y=copy('y','TCE');rows.push(x,y);
  assert.equal(s.getMember(uuid(x)).reason,'deterministic');
  assert.notEqual(s.getMember(uuid(x)).key,key); assert.equal(s.getMember(uuid(y)).key,s.getMember(uuid(x)).key);
});

test('ordinary reviewed groups take precedence; incomplete anchors do not acquire new members', async () => {
  const a=copy('a','PHB'), b=copy('b','DMG'), c=copy('c','SRD 5.1'), rows=[a,b];
  const {service:s,writes}=fixture(rows);
  await s.apply(s.preview().id);
  const key=s.getMember(uuid(a)).key;
  rows.push(c); assert.equal(s.getMember(uuid(c)).key,key); assert.equal(s.getMember(uuid(c)).reason,'deterministic');
  const p=s.preview(); assert.equal(p.diff.added,0);
  await s.apply(p.id); assert.deepEqual(readReview(writes.at(-1)).active.groups[key].members,ids([a,b]));
  const restricted=fixture([a,c],writes.at(-1),false).service;
  assert.deepEqual(restricted.read().groups.get(key).members,[uuid(a)]); assert.equal(restricted.getMember(uuid(c)).key,null);
  rows.splice(rows.indexOf(c),1); assert.deepEqual(s.read().groups.get(key).members.sort(),ids([a,b]));
});

test('multiple compatible reviewed anchors or tied extensions do not select an arbitrary winner', async () => {
  const a=copy('a','PHB'), b=copy('b','DMG'), c=copy('c','PHB'), d=copy('d','DMG'), rows=[a,b];
  const {service:s}=fixture(rows);
  await s.apply(s.previewNameDecision(decide('same',a,b)).id);
  rows.push(c,d);
  await s.apply(s.previewNameDecision(decide('same',c,d)).id);
  const both=copy('both','Basic Rules (2014)'); rows.unshift(both);
  assert.equal(s.read().groups.size,2); assert.equal(s.getMember(uuid(both)).reason,'awaiting-review');
  const anchors=[copy('ref','SRD 5.1'),copy('ref2','Basic Rules (2014)',{pack:'fixture.ref'})];
  const {service:extension}=fixture(anchors);
  await extension.apply(extension.preview().id);
  anchors.push(a,b);
  for(const r of [a,b]) assert.equal(extension.getMember(uuid(r)).reason,'awaiting-review');
  assert.equal([...extension.read().groups.values()][0].members.length,2);
});

test('restoring an excluded competitor shows all affected members even when the target remains independent', async () => {
  const ref=copy('srd','SRD 5.1'), dmg=copy('dmg','DMG'), phb=copy('phb','PHB'), rows=[ref,dmg];
  const {service:s}=fixture(rows);
  await s.apply(s.previewExclusion({uuid:uuid(dmg),excluded:true}).id);
  rows.push(phb);
  assert.deepEqual([...s.read().groups.values()][0].members.sort(),ids([ref,phb]));
  const p=s.previewExclusion({uuid:uuid(dmg),excluded:false});
  assert.deepEqual(p.exclusion.members,ids(rows)); assert.deepEqual(p.exclusion.afterMembers,[uuid(dmg)]);
  assert.equal(p.diff.split,1); await s.apply(p.id); assert.equal(s.read().groups.size,0);
});

test('previewing and applying unrelated judgments never freezes the deterministic layer', async () => {
  const auto=[copy('a','PHB'),copy('b','SRD 5.1')], review=['PHB','DMG'].map((book,i)=>copy('r'+i,book,{system:{identifier:'other'}}));
  const {service:s,writes}=fixture([...auto,...review]);
  const preview=s.preview(); assert.equal(preview.applicable,true);assert.equal(preview.diff.added,1);
  await s.apply(preview.id);
  const stored=readReview(writes[0]).active;
  assert.deepEqual(Object.values(stored.groups).map(g=>g.members),[ids(review)]);
  for(const id of ids(auto))assert.equal(stored.records[id],undefined);
  auto[1].item.originalName='Changed Original';
  assert.equal(s.getMember(uuid(auto[0])).key,null); assert.ok(s.getMember(uuid(review[0])).key);
  await s.undo(); assert.equal(s.read().groups.size,0);
});
