import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {BEACON_SKILL_TOOL,beaconSkillOffer,beaconFieldClarification,readBeaconSkillChoice} from './beacon-skill-selection.mjs';
const row=(extra={})=>({capability:'field_task_due_date',label:'Change a task due date',allowed:true,money:false,service_kind:'reviewed_field',press:'person',safeguards:[],...extra});
const use=input=>({name:BEACON_SKILL_TOOL,input});
test('paraphrase opens a prefilled review (values the person implied, not only verbatim), not arbitrary or restricted tools',()=>{
 const q='Can we push Supply Review out to 2027-01-20?';
 const a={skill:'task_due_date',name:'Supply Review',value:'2027-01-20'};
 const o=beaconSkillOffer([row(),row({allowed:false,capability:'field_task_complete'}),row({money:true,capability:'field_task_priority'}),row({safeguards:['pending'],capability:'field_task_reopen'}),row({capability:'field_unknown'})]);
 assert.deepEqual(o.tool.input_schema.properties.skill.enum,['task_due_date']);
 assert.deepEqual(readBeaconSkillChoice(o,use(a),q),{id:'reviewed_native_field',intent:{id:'task_due_date',name:'Supply Review',value:'2027-01-20'}});
 for(const edit of [{workspace:'other'},{name:'  '},{value:7},{skill:'task_complete'},{skill:'field_unknown'}]) assert.equal(readBeaconSkillChoice(o,use({...a,...edit}),q),null);
 assert.deepEqual(readBeaconSkillChoice(o,use({...a,value:'  '}),q),{id:'reviewed_native_field',intent:{id:'task_due_date',name:'Supply Review'}},'open the edit with nothing said yet opens it empty');
});
test('draft new purchase order chooses a blank PO draft only',()=>{
 const po=row({capability:'draft_po',service_kind:'rpc',verb:'prepare',label:'Draft a PO'});
 const o=beaconSkillOffer([po]), q='draft new purchase order';
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'purchase_order_draft'}),q),{id:'purchase_order_draft'});
 assert.equal(readBeaconSkillChoice(o,use({skill:'purchase_order_draft',name:'purchase order'}),q),null);
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'purchase_order_draft',factory:'Pilot Test Vendor',sku:'TEE-XL',quantity:24}),'need 24 tees from pilot'),
  {id:'purchase_order_draft',values:{factory:'Pilot Test Vendor',sku:'TEE-XL',quantity:24}});
 for(const bad of [{quantity:0},{quantity:2.5},{quantity:'24'},{sku:''},{cost:4},{factory:'x'.repeat(151)}]) assert.equal(readBeaconSkillChoice(o,use({skill:'purchase_order_draft',...bad}),q),null);
 // A plain "the task" still reaches a review: the record is found there, not here.
 const f=beaconSkillOffer([row()]);
 assert.deepEqual(readBeaconSkillChoice(f,use({skill:'task_due_date',name:'Supply Review',value:'2027-01-27'}),'push the supply review a week'),{id:'reviewed_native_field',intent:{id:'task_due_date',name:'Supply Review',value:'2027-01-27'}});
 assert.equal(beaconSkillOffer([{...po,allowed:false}]),null);
});
test('all reviewed renderer IDs are supported by the server selection allowlist',async()=>{
 const src=await readFile(new URL('../../../v2/beacon-reviewed-fields.mjs',import.meta.url),'utf8');
 const ids=[...src.matchAll(/^  ([a-z_]+): Object\.freeze/gm)].map(m=>m[1]).sort();
 assert.ok(ids.length>=28);
 const o=beaconSkillOffer(ids.map(id=>row({capability:'field_'+id})));
 assert.deepEqual([...o.eligible.keys()].sort(),ids);
});
test('the canvas arrival and launch-archive reviews open from what the person said, checked here and again there',()=>{
 const arr=row({capability:'set_po_arrival',service_kind:'record_write',label:"Change a PO's expected arrival"});
 const arc=row({capability:'archive_launch',service_kind:'record_write',label:'Archive a launch'});
 const o=beaconSkillOffer([arr,arc,row({capability:'set_po_arrival_other',service_kind:'record_write'})]);
 assert.deepEqual(o.tool.input_schema.properties.skill.enum,['po_expected_arrival','launch_archive_review']);
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'po_expected_arrival',po:'BANK-PO-104',date:'2026-12-25'}),'move it'),
  {id:'po_expected_arrival',values:{poName:'BANK-PO-104',next:'2026-12-25'}});
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'po_expected_arrival'}),'move a PO'),{id:'po_expected_arrival',values:{}},'opens empty');
 for(const bad of [{date:'2026-02-30'},{date:'12/25/2026'},{po:''},{value:'x'},{archive:true}])
  assert.equal(readBeaconSkillChoice(o,use({skill:'po_expected_arrival',...bad}),'q'),null,JSON.stringify(bad));
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'launch_archive_review',archive:true,title:'BANK Test Launch'}),'archive it'),
  {id:'launch_archive_review',values:{archive:true,title:'BANK Test Launch'}});
 for(const bad of [{},{archive:'yes'},{archive:true,po:'x'}])
  assert.equal(readBeaconSkillChoice(o,use({skill:'launch_archive_review',...bad}),'q'),null,JSON.stringify(bad));
 assert.equal(beaconSkillOffer([{...arr,allowed:false}]),null,'not allowed, not offered');
});
test('a declared create row opens the shared create review with only its own fields',()=>{
 const inputs={type:'object','x-silo-create':true,required:['title'],properties:{title:{type:'string',maxLength:20},format:{type:'string',enum:['video']},launch:{type:'string','x-record':{table:'launch_calendar'}}}};
 const cr=row({capability:'create_ad_idea',service_kind:'record_write',catalog_state:'canvas',label:'Create an ad idea',inputs});
 const o=beaconSkillOffer([cr,row({capability:'create_launch',service_kind:'record_write',catalog_state:'page',label:'Create a launch',inputs}),
  row({capability:'edit_x',service_kind:'record_write',catalog_state:'canvas',label:'Edit',inputs:{type:'object',properties:{a:{}}}})]);
 assert.deepEqual(o.tool.input_schema.properties.skill.enum,['create_ad_idea'],'page-only and undeclared rows are not offered');
 assert.match(o.eligible.get('create_ad_idea'),/fields: title, format, launch/);
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'create_ad_idea',fields:{title:' Dugout reveal ',format:'video',launch:'Spring Drop'}}),'q'),
  {id:'record_create',values:{capability:'create_ad_idea',fields:{title:'Dugout reveal',format:'video',launch:'Spring Drop'}}});
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'create_ad_idea'}),'q'),{id:'record_create',values:{capability:'create_ad_idea',fields:{}}},'opens empty');
 for(const bad of [{fields:{status:'live'}},{fields:{title:7}},{fields:{title:'x'.repeat(21)}},{fields:[]},{name:'x'},{fields:{title:'a'},value:'b'}])
  assert.equal(readBeaconSkillChoice(o,use({skill:'create_ad_idea',...bad}),'q'),null,JSON.stringify(bad));
 assert.equal(beaconSkillOffer([{...cr,allowed:false}]),null,'not allowed, not offered');
});

test('existing vendor terms and shipment ETA ask for the missing target without opening a review', () => {
  const offer = beaconSkillOffer(['factory_shipping_terms','incoming_shipment_eta','booking_eta'].map(id => row({capability:'field_'+id})));
  for (const [skill, question, value, target] of [
    ['factory_shipping_terms','terms changed to FOB','FOB','vendor record'],
    ['incoming_shipment_eta','ETA is friday now','2026-12-25','shipment'],
    ['booking_eta','ETA is friday now','2026-12-25','booking'],
  ]) {
    const selected = readBeaconSkillChoice(offer,use({skill,value}),question);
    assert.equal(beaconFieldClarification(selected,question), 'Which '+target+' should I update?');
    const complete = readBeaconSkillChoice(offer,use({skill,name:'BANK QA',value}),question);
    assert.equal(beaconFieldClarification(complete,question),null);
  }
  const selected = readBeaconSkillChoice(offer,use({skill:'incoming_shipment_eta',name:'BANK QA'}),'update its ETA');
  assert.equal(beaconFieldClarification(selected,'update its ETA'),'What should the new ETA be?');
  assert.equal(beaconFieldClarification(selected,'open the edit review'),null);
});
