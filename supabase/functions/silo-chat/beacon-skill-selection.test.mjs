import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {BEACON_SKILL_TOOL,beaconSkillOffer,readBeaconSkillChoice} from './beacon-skill-selection.mjs';
const row=(extra={})=>({capability:'field_task_due_date',label:'Change a task due date',allowed:true,money:false,service_kind:'reviewed_field',press:'person',safeguards:[],...extra});
const use=input=>({name:BEACON_SKILL_TOOL,input});
test('paraphrase opens a review using literal inputs, not arbitrary or restricted tools',()=>{
 const q='Can we push Supply Review out to 2027-01-20?';
 const a={skill:'task_due_date',name:'Supply Review',value:'2027-01-20'};
 const o=beaconSkillOffer([row(),row({allowed:false,capability:'field_task_complete'}),row({money:true,capability:'field_task_priority'}),row({safeguards:['pending'],capability:'field_task_reopen'}),row({capability:'field_unknown'})]);
 assert.deepEqual(o.tool.input_schema.properties.skill.enum,['task_due_date']);
 assert.deepEqual(readBeaconSkillChoice(o,use(a),q),{id:'reviewed_native_field',intent:{id:'task_due_date',name:'Supply Review',value:'2027-01-20'}});
 for(const edit of [{workspace:'other'},{name:'invented'},{skill:'task_complete'},{skill:'field_unknown'}]) assert.equal(readBeaconSkillChoice(o,use({...a,...edit}),q),null);
});
test('draft new purchase order chooses a blank PO draft only',()=>{
 const po=row({capability:'draft_po',service_kind:'rpc',verb:'prepare',label:'Draft a PO'});
 const o=beaconSkillOffer([po]), q='draft new purchase order';
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'purchase_order_draft'}),q),{id:'purchase_order_draft'});
 assert.equal(readBeaconSkillChoice(o,use({skill:'purchase_order_draft',name:'purchase order'}),q),null);
 assert.equal(beaconSkillOffer([{...po,allowed:false}]),null);
});
test('all reviewed renderer IDs are supported by the server selection allowlist',async()=>{
 const src=await readFile(new URL('../../../v2/beacon-reviewed-fields.mjs',import.meta.url),'utf8');
 const ids=[...src.matchAll(/^  ([a-z_]+): Object\.freeze/gm)].map(m=>m[1]).sort();
 assert.ok(ids.length>=28);
 const o=beaconSkillOffer(ids.map(id=>row({capability:'field_'+id})));
 assert.deepEqual([...o.eligible.keys()].sort(),ids);
});
