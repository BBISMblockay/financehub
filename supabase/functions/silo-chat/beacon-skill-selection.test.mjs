import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {BEACON_SKILL_TOOL,beaconSkillOffer,beaconFieldClarification,readBeaconSkillChoice, beaconSkillInputHelp, beaconSkillUnfilled, scrubInternalNames} from './beacon-skill-selection.mjs';
const row=(extra={})=>({capability:'field_task_due_date',label:'Change a task due date',allowed:true,money:false,service_kind:'reviewed_field',press:'person',safeguards:[],...extra});
const use=input=>({name:BEACON_SKILL_TOOL,input});
// What does not fit a review is left out and named; the review still opens
// with the rest, for the person to check (bank run 5: whole reviews turned
// down for one stray key, so the canvas said the card did not open).
const opensWithout=(o,input,q,want,label)=>{const c=readBeaconSkillChoice(o,use(input),q);assert.deepEqual(c,want,label);assert.ok(c.dropped?.length,'names what it left out: '+label);};
test('paraphrase opens a prefilled review (values the person implied, not only verbatim), not arbitrary or restricted tools',()=>{
 const q='Can we push Supply Review out to 2027-01-20?';
 const a={skill:'task_due_date',name:'Supply Review',value:'2027-01-20'};
 const o=beaconSkillOffer([row(),row({allowed:false,capability:'field_task_complete'}),row({money:true,capability:'field_task_priority'}),row({safeguards:['pending'],capability:'field_task_reopen'}),row({capability:'field_unknown'})]);
 assert.deepEqual(o.tool.input_schema.properties.skill.enum,['task_due_date']);
 assert.deepEqual(readBeaconSkillChoice(o,use(a),q),{id:'reviewed_native_field',intent:{id:'task_due_date',name:'Supply Review',value:'2027-01-20'}});
 for(const edit of [{skill:'task_complete'},{skill:'field_unknown'}]) assert.equal(readBeaconSkillChoice(o,use({...a,...edit}),q),null,'not an offered review');
 const full={id:'reviewed_native_field',intent:{id:'task_due_date',name:'Supply Review',value:'2027-01-20'}};
 opensWithout(o,{...a,workspace:'other'},q,full,'stray key');
 opensWithout(o,{...a,name:'  '},q,{id:'reviewed_native_field',intent:{id:'task_due_date',value:'2027-01-20'}},'blank name');
 opensWithout(o,{...a,value:7},q,{id:'reviewed_native_field',intent:{id:'task_due_date',name:'Supply Review'}},'non-text value');
 assert.equal(readBeaconSkillChoice(o,use(a),q).dropped,undefined,'a clean call drops nothing');
 assert.deepEqual(readBeaconSkillChoice(o,use({...a,value:'  '}),q),{id:'reviewed_native_field',intent:{id:'task_due_date',name:'Supply Review'}},'open the edit with nothing said yet opens it empty');
});
test('draft new purchase order chooses a blank PO draft only',()=>{
 const po=row({capability:'draft_po',service_kind:'rpc',verb:'prepare',label:'Draft a PO'});
 const o=beaconSkillOffer([po]), q='draft new purchase order';
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'purchase_order_draft'}),q),{id:'purchase_order_draft'});
 opensWithout(o,{skill:'purchase_order_draft',name:'purchase order'},q,{id:'purchase_order_draft'},'a PO draft takes no name');
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'purchase_order_draft',factory:'Pilot Test Vendor',sku:'TEE-XL',quantity:24}),'need 24 tees from pilot'),
  {id:'purchase_order_draft',values:{factory:'Pilot Test Vendor',sku:'TEE-XL',quantity:24}});
 for(const bad of [{quantity:0},{quantity:2.5},{quantity:'24'},{cost:4},{factory:'x'.repeat(151)}])
  opensWithout(o,{skill:'purchase_order_draft',sku:'TEE-XL',...bad},q,{id:'purchase_order_draft',values:{sku:'TEE-XL'}},JSON.stringify(bad));
 opensWithout(o,{skill:'purchase_order_draft',sku:''},q,{id:'purchase_order_draft'},'blank sku');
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
 for(const bad of [{date:'2026-02-30'},{date:'12/25/2026'},{value:'x'},{archive:true}])
  opensWithout(o,{skill:'po_expected_arrival',po:'BANK-PO-104',...bad},'q',{id:'po_expected_arrival',values:{poName:'BANK-PO-104'}},JSON.stringify(bad));
 opensWithout(o,{skill:'po_expected_arrival',po:'',date:'2026-12-25'},'q',{id:'po_expected_arrival',values:{next:'2026-12-25'}},'blank po');
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'launch_archive_review',archive:true,title:'BANK Test Launch'}),'archive it'),
  {id:'launch_archive_review',values:{archive:true,title:'BANK Test Launch'}});
 for(const bad of [{},{archive:'yes'}])
  assert.equal(readBeaconSkillChoice(o,use({skill:'launch_archive_review',...bad}),'q'),null,'archive or restore is the action: '+JSON.stringify(bad));
 opensWithout(o,{skill:'launch_archive_review',archive:true,po:'x'},'q',{id:'launch_archive_review',values:{archive:true}},'stray key');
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
 const plain={id:'record_create',values:{capability:'create_ad_idea',fields:{format:'video'}}};
 for(const bad of [{fields:{format:'video',status:'live'}},{fields:{format:'video',title:{}}},{fields:{format:'video',title:'x'.repeat(21)}},{fields:{format:'video'},name:'x'}])
  opensWithout(o,{skill:'create_ad_idea',...bad},'q',plain,JSON.stringify(bad));
 opensWithout(o,{skill:'create_ad_idea',fields:[]},'q',{id:'record_create',values:{capability:'create_ad_idea',fields:{}}},'fields not an object');
 opensWithout(o,{skill:'create_ad_idea',fields:{title:'a'},value:'b'},'q',{id:'record_create',values:{capability:'create_ad_idea',fields:{title:'a'}}},'stray value');
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'create_ad_idea',fields:{title:7}}),'q'),{id:'record_create',values:{capability:'create_ad_idea',fields:{title:'7'}}},'a number is text the person checks');
 assert.equal(beaconSkillOffer([{...cr,allowed:false}]),null,'not allowed, not offered');
});
test('a declared edit row opens the shared edit review for the named or newest record',()=>{
 const inputs={type:'object','x-silo-edit':true,required:['body'],'x-target':{find_by:'subject'},properties:{subject:{type:'string',maxLength:300},body:{type:'string',maxLength:20000}}};
 const ed=row({capability:'rewrite_outreach_draft',service_kind:'record_write',catalog_state:'canvas',label:'Rewrite an outreach draft',inputs});
 const o=beaconSkillOffer([ed]);
 assert.deepEqual(o.tool.input_schema.properties.skill.enum,['rewrite_outreach_draft']);
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'rewrite_outreach_draft',fields:{body:'Short note.'}}),'q'),
  {id:'record_edit',values:{capability:'rewrite_outreach_draft',fields:{body:'Short note.'}}});
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'rewrite_outreach_draft',name:'Partner with us',fields:{subject:'Quick idea'}}),'q'),
  {id:'record_edit',values:{capability:'rewrite_outreach_draft',name:'Partner with us',fields:{subject:'Quick idea'}}});
 for(const bad of [{fields:{body:'Hi.',state:'sent'}},{fields:{body:'Hi.'},name:''},{fields:{body:'Hi.'},name:7},{fields:{body:'Hi.'},value:'x'}])
  opensWithout(o,{skill:'rewrite_outreach_draft',...bad},'q',{id:'record_edit',values:{capability:'rewrite_outreach_draft',fields:{body:'Hi.'}}},JSON.stringify(bad));
 const cr=beaconSkillOffer([row({capability:'create_ad_idea',service_kind:'record_write',catalog_state:'canvas',label:'Create',inputs:{'x-silo-create':true,properties:{title:{}}}})]);
 opensWithout(cr,{skill:'create_ad_idea',name:'x'},'q',{id:'record_create',values:{capability:'create_ad_idea',fields:{}}},'a create takes no name');
});
test('every declared member action is offered as one review, money and person-press rows too; owed or not-allowed rows are not',()=>{
 const rec=row({capability:'edit_ad_idea',service_kind:'record_write',catalog_state:'canvas',label:'Edit an ad idea',money:false,press:'person',
  inputs:{'x-silo-record':true,'x-silo-modes':['edit','delete'],properties:{title:{type:'string'},budget:{type:'number'}},'x-target':{find_by:'title'}}});
 const fn=row({capability:'approve_journal',service_kind:'rpc',catalog_state:'canvas',label:'Approve a journal',money:true,press:'person_only',
  inputs:{'x-silo-call':true,properties:{p_adjustment_id:{type:'string'}}}});
 const owed={...fn,capability:'approve_payment_request',safeguards:['atomic review']};
 const no={...rec,capability:'edit_other',allowed:false};
 const o=beaconSkillOffer([rec,fn,owed,no]);
 assert.deepEqual(o.tool.input_schema.properties.skill.enum,['edit_ad_idea','approve_journal']);
 assert.match(o.tool.input_schema.properties.skill.description,/edit_ad_idea: Edit an ad idea \[edit\/delete\] \(fields: title, budget\)/);
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'edit_ad_idea',mode:'edit',name:'Bundle',fields:{budget:'300'}}),'q'),
  {id:'record_work',values:{capability:'edit_ad_idea',mode:'edit',name:'Bundle',fields:{budget:'300'}}});
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'approve_journal',fields:{p_adjustment_id:'JE-12'}}),'q'),
  {id:'record_work',values:{capability:'approve_journal',fields:{p_adjustment_id:'JE-12'}}});
 const base={id:'record_work',values:{capability:'edit_ad_idea',name:'Bundle',fields:{title:'Bundle'}}};
 for(const bad of [{mode:'create'},{mode:'run'},{fields:{title:'Bundle',notes:'x'}},{value:'x'}])
  opensWithout(o,{skill:'edit_ad_idea',name:'Bundle',fields:{title:'Bundle'},...bad},'q',base,JSON.stringify(bad));
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'edit_ad_idea',name:'Bundle',fields:{budget:3}}),'q'),{id:'record_work',values:{capability:'edit_ad_idea',name:'Bundle',fields:{budget:'3'}}},'a number is text the person checks');
 // A create asked as an edit: new values and no record named does not open;
 // an empty edit (the person fills it) still does.
 assert.equal(readBeaconSkillChoice(o,use({skill:'edit_ad_idea',fields:{title:'New idea'}}),'q'),null,'new values with no record is not an edit');
 assert.equal(readBeaconSkillChoice(o,use({skill:'edit_ad_idea',mode:'edit',name:'',fields:{title:'New idea'}}),'q'),null);
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'edit_ad_idea'}),'q'),{id:'record_work',values:{capability:'edit_ad_idea',fields:{}}},'an empty edit opens for the person to fill');
 assert.match(beaconSkillInputHelp(o,use({skill:'edit_ad_idea',fields:{title:'x'}})),/for something new use a create/);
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

test('a shipment field review says what names the shipment, and takes a date sent as date', () => {
  const offer = beaconSkillOffer(['incoming_shipment_eta','booking_eta','factory_shipping_terms'].map(id => row({capability:'field_'+id})));
  assert.match(offer.eligible.get('incoming_shipment_eta'), /tracking number/);
  assert.match(offer.eligible.get('booking_eta'), /booking reference/);
  assert.doesNotMatch(offer.eligible.get('factory_shipping_terms'), /name =/);
  const got = readBeaconSkillChoice(offer,use({skill:'incoming_shipment_eta',name:'BANK-TRACK-104',date:'2026-12-25'}),'q');
  assert.deepEqual(got,{id:'reviewed_native_field',intent:{id:'incoming_shipment_eta',name:'BANK-TRACK-104',value:'2026-12-25'}});
  assert.equal(got.dropped, undefined, 'date is not reported dropped');
  const both = readBeaconSkillChoice(offer,use({skill:'incoming_shipment_eta',name:'T',value:'2026-12-26',date:'2026-12-25'}),'q');
  assert.equal(both.intent.value,'2026-12-26','value wins over date');
  assert.deepEqual(both.dropped,['date']);
});
test('line costs, receiving, approval and the customer invoice open as their own reviews, with only what fits',()=>{
 const rows=[row({capability:'set_po_line_costs',service_kind:'record_write'}),row({capability:'receive_shipment',service_kind:'record_write'}),
  row({capability:'approve_payment_request',service_kind:'rpc',money:true,press:'person_only'}),
  row({capability:'draft_customer_invoice',service_kind:'edge',money:true,press:'person_only'})];
 const o=beaconSkillOffer(rows);
 assert.deepEqual(o.tool.input_schema.properties.skill.enum,['po_line_costs','shipment_receive','payment_approve','customer_invoice_draft']);
 // Not offered: a row still owed a safeguard, a row not allowed, or a row of another kind.
 const none=beaconSkillOffer([row({capability:'approve_payment_request',service_kind:'rpc',money:true,safeguards:['owed']}),
  row({capability:'set_po_line_costs',service_kind:'record_write',allowed:false}),row({capability:'draft_customer_invoice',service_kind:'rpc'})]);
 assert.equal(none,null);
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'po_line_costs',po:'BANK-PO-104',fields:{'01-2XL':'4.20'}}),'q'),
  {id:'po_line_costs',values:{poName:'BANK-PO-104',lines:{'01-2XL':'4.2'}}});
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'shipment_receive',po:'BANK-PO-104',date:'2026-12-21',fields:{'01-2XL':18}}),'q'),
  {id:'shipment_receive',values:{poName:'BANK-PO-104',date:'2026-12-21',lines:{'01-2XL':'18'}}});
 opensWithout(o,{skill:'shipment_receive',po:'P',date:'2026-02-30',fields:{A:'-1',B:'lots',C:'2'}},'q',{id:'shipment_receive',values:{poName:'P',lines:{C:'2'}}},'bad date and numbers');
 opensWithout(o,{skill:'po_line_costs',po:'P',date:'2026-12-21'},'q',{id:'po_line_costs',values:{poName:'P'}},'a cost review takes no date');
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'payment_approve',name:'BANK-491'}),'q'),{id:'payment_approve',values:{name:'BANK-491'}});
 // Nothing the model says reaches the invoice: the person picks the customer.
 opensWithout(o,{skill:'customer_invoice_draft',name:'cus_123',fields:{amount:'60'}},'q',{id:'customer_invoice_draft'},'invoice takes nothing');
});
test('a bill the person typed opens the payment request form with what they said, and only what fits',()=>{
 const bill=row({capability:'file_invoice_as_payment_request',service_kind:'runner',verb:'prepare',label:'File an invoice as a payment request'});
 const o=beaconSkillOffer([bill]);
 assert.deepEqual(o.tool.input_schema.properties.skill.enum,['payment_request_draft']);
 for(const no of [{allowed:false},{safeguards:['owed']},{service_kind:'rpc'}]) assert.equal(beaconSkillOffer([{...bill,...no}]),null);
 const said={vendor_name:'BANK Vendor A',invoice_number:'WEEK-704',amount_due:301,due_date:'2026-12-25'};
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'payment_request_draft',fields:said}),'wait its 301 not 310'),
  {id:'payment_request_draft',values:{...said,amount_due:'301'}});
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'payment_request_draft',name:'Acme',date:'2026-12-25',fields:{amount_due:'$1,210.55'}}),'q'),
  {id:'payment_request_draft',values:{amount_due:'1210.55',vendor_name:'Acme',due_date:'2026-12-25'}});
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'payment_request_draft',mode:'edit',fields:{invoice_number:'W-2'}}),'q'),{id:'payment_request_draft',values:{invoice_number:'W-2'},correction:true});
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'payment_request_draft',mode:'create',fields:{vendor_name:'Acme'}}),'q'),{id:'payment_request_draft',values:{vendor_name:'Acme'}},'a second bill is not a correction');
 opensWithout(o,{skill:'payment_request_draft',mode:'run',fields:{vendor_name:'Acme',amount_due:'about 300',due_date:'2026-02-30',request_type:'wire',requester_email:'x@example.com',workflow_status:'approved'}},'q',
  {id:'payment_request_draft',values:{vendor_name:'Acme'}},'a state, a requester or a guess never reaches the form');
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'payment_request_draft'}),'add a bill'),{id:'payment_request_draft'});
 assert.match(beaconSkillInputHelp(o,use({skill:'payment_request_draft'})),/vendor_name, amount_due/);
});
test('PO line quantities open as their own review with whole numbers only',()=>{
 const o=beaconSkillOffer([row({capability:'edit_po_lines',service_kind:'record_write'})]);
 assert.deepEqual(o.tool.input_schema.properties.skill.enum,['po_line_qty']);
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'po_line_qty',po:'BANK-PO-104',fields:{'01-2XL':200}}),'q'),
  {id:'po_line_qty',values:{poName:'BANK-PO-104',lines:{'01-2XL':'200'}}});
});
test('"create a task to …" offers task_create beside edit_task, and an edit with no name points to it',()=>{
 const editTask=row({capability:'edit_task',service_kind:'record_write',catalog_state:'canvas',label:'Edit a task',
  inputs:{type:'object','x-silo-record':true,'x-silo-modes':['edit'],required:['task_title'],properties:{task_title:{type:'string'},notes:{type:'string'}}}});
 const create=row({capability:'create_silo_task',service_kind:'runner',label:'Create a task',inputs:{}});
 const o=beaconSkillOffer([editTask,create]);
 assert.ok(o.eligible.has('task_create'),'create path offered');
 assert.ok(o.tool.input_schema.properties.skill.enum.includes('task_create'));
 const q='create a task to sync my gmail with my silo tracker for action tems';
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'task_create',title:'Sync my Gmail with my SILO tracker for action items'}),q),
  {id:'task_create',title:'Sync my Gmail with my SILO tracker for action items'});
 assert.deepEqual(readBeaconSkillChoice(o,use({skill:'task_create',fields:{task_title:'Sync Gmail'}}),q),{id:'task_create',title:'Sync Gmail'});
 assert.equal(readBeaconSkillChoice(o,use({skill:'task_create'}),q),null,'no title, no card');
 assert.match(beaconSkillInputHelp(o,use({skill:'task_create'})),/title/);
 assert.match(beaconSkillInputHelp(o,use({skill:'edit_task',fields:{notes:'x'}})),/task_create/,'retry points to the create');
 for(const r of [{...create,allowed:false},{...create,safeguards:['pending']},{...create,service_kind:'rpc'}])
  assert.equal(beaconSkillOffer([r])?.eligible.has('task_create')??false,false,'only the allowed runner row');
});
test('internal ids never reach the answer',()=>{
 const names=['edit_task','task_create','select_beacon_canvas_review','run_sql'];
 assert.equal(scrubInternalNames("I couldn't use `edit_task` here, and task_create wasn't run.",names),"I couldn't use edit task here, and task create wasn't run.");
 assert.equal(scrubInternalNames('Run sql edit, not edit_tasks or my_edit_task_x.',names),'Run sql edit, not edit_tasks or my_edit_task_x.','whole ids only');
 assert.equal(scrubInternalNames('plain words',['plain','words']),'plain words','single words never touched');
});
test('emptying a field is said by name, never read from a blank value',()=>{
 const o=beaconSkillOffer([row({capability:'field_marketing_item_notes'}),row({capability:'edit_ad_idea',service_kind:'record_write',catalog_state:'canvas',label:'Edit an ad idea',
  inputs:{'x-silo-record':true,'x-silo-modes':['edit','delete'],properties:{title:{type:'string'},hook:{type:'string'}},'x-target':{find_by:'title'}}})]);
 const note={skill:'marketing_item_notes',name:'Weekend promo'};
 assert.deepEqual(readBeaconSkillChoice(o,use({...note,clear:['value']}),'q'),{id:'reviewed_native_field',intent:{id:'marketing_item_notes',name:'Weekend promo',clear:true}});
 assert.deepEqual(readBeaconSkillChoice(o,use({...note,value:''}),'q').intent,{id:'marketing_item_notes',name:'Weekend promo'},'a blank value is not a clear');
 assert.deepEqual(readBeaconSkillChoice(o,use({...note,value:'New',clear:['value']}),'q').intent,{id:'marketing_item_notes',name:'Weekend promo',value:'New'},'a value wins');
 const idea={skill:'edit_ad_idea',mode:'edit',name:'Bundle'};
 assert.deepEqual(readBeaconSkillChoice(o,use({...idea,clear:['hook','made_up']}),'q').values.fields,{hook:''});
 assert.deepEqual(readBeaconSkillChoice(o,use({...idea,fields:{hook:'x'},clear:['hook']}),'q').values.fields,{hook:'x'});
 assert.deepEqual(readBeaconSkillChoice(o,use({...idea,mode:'delete',clear:['hook']}),'q').values.fields,{});
});
test('an edit with no change in it is sent back, unless the person only asked to open it',()=>{
 const o=beaconSkillOffer([row({capability:'field_marketing_item_notes'}),row({capability:'field_task_complete'}),row({capability:'edit_ad_idea',service_kind:'record_write',catalog_state:'canvas',label:'Edit an ad idea',
  inputs:{'x-silo-record':true,'x-silo-modes':['edit','delete'],properties:{title:{type:'string'}},'x-target':{find_by:'title'}}})]);
 const back=(input,q='put it back')=>beaconSkillUnfilled(o,readBeaconSkillChoice(o,use(input),q),q);
 assert.match(back({skill:'edit_ad_idea',mode:'edit',name:'Bundle'}),/fields .*earlier wording/);
 assert.match(back({skill:'edit_ad_idea',name:'Bundle'}),/fields/,'edit is the default mode');
 assert.match(back({skill:'marketing_item_notes',name:'Promo',value:''}),/clear with \["value"\]/);
 for(const input of [{skill:'edit_ad_idea',mode:'edit',name:'Bundle',fields:{title:'New'}},{skill:'edit_ad_idea',mode:'delete',name:'Bundle'},
  {skill:'marketing_item_notes',name:'Promo',value:'x'},{skill:'marketing_item_notes',name:'Promo',clear:['value']},{skill:'task_complete',name:'Count stock'}])
  assert.equal(back(input),null,JSON.stringify(input));
 assert.equal(back({skill:'edit_ad_idea',mode:'edit',name:'Bundle'},'open the edit for Bundle'),null);
});
test('only ["value"] empties a single-value review; any other clear is dropped and named',()=>{
 const o=beaconSkillOffer([row({capability:'field_marketing_item_notes'})]);
 for(const clear of [['unrelated'],['notes'],['value','unrelated'],['VALUE'],[7],'value',true]){
  const got=readBeaconSkillChoice(o,use({skill:'marketing_item_notes',name:'Promo',clear}),'q');
  assert.deepEqual(got.intent,{id:'marketing_item_notes',name:'Promo'},JSON.stringify(clear));
  assert.deepEqual(got.dropped,['clear'],JSON.stringify(clear));
 }
 assert.equal(readBeaconSkillChoice(o,use({skill:'marketing_item_notes',name:'Promo',clear:[]}),'q').dropped,undefined);
});
test('an asked-for clear is not asked for a new value, but still needs its record',()=>{
 for(const id of ['factory_shipping_terms','incoming_shipment_eta','booking_eta']){
  const o=beaconSkillOffer([row({capability:'field_'+id})]);
  const pick=(input)=>readBeaconSkillChoice(o,use({skill:id,...input}),'take that off');
  assert.equal(beaconFieldClarification(pick({name:'BK-1',clear:['value']}),'take that off'),null,id);
  assert.match(beaconFieldClarification(pick({clear:['value']}),'take that off'),/^Which /,id+': no record named');
  assert.match(beaconFieldClarification(pick({name:'BK-1',clear:['unrelated']}),'take that off'),/^What should the new /,id+': not a clear');
 }
});
test('an action on one record with none named is sent back to name it or ask which',()=>{
 const call=(required)=>beaconSkillOffer([row({capability:'edit_payment_request',service_kind:'rpc',catalog_state:'canvas',label:'Edit a payment request',money:true,
  inputs:{'x-silo-call':true,required,properties:{p_payment_request_id:{type:'string','x-record':{table:'payment_requests',find_by:'invoice_number'}},p_amount_due:{type:'number'}}}})]);
 const o=call(['p_payment_request_id']);
 const back=(input,offer=o,q='its 480 now, fix that one')=>beaconSkillUnfilled(offer,readBeaconSkillChoice(offer,use({skill:'edit_payment_request',...input}),q),q);
 assert.match(back({fields:{p_amount_due:'480'}}),/which record.*more than one fits, call offer_choice/s);
 assert.equal(back({name:'WEEK-701',fields:{p_amount_due:'480'}}),null);
 assert.equal(back({fields:{p_payment_request_id:'11111111-1111-4111-8111-111111111111',p_amount_due:'480'}}),null);
 assert.equal(back({fields:{p_amount_due:'480'}},call([])),null,'an optional record is not asked for');
 assert.equal(back({},o,'open the bill edit'),null,'asked to open it, it opens');
});
