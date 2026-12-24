import test from 'node:test';
import assert from 'node:assert/strict';
import {matchReviewedFieldIntent,readReviewableField,saveReviewedField,mountReviewedField} from '../../v2/beacon-reviewed-fields.mjs';
function fixture({ active='co', rows, stale=false, switchOnSave=false, receipt='rcpt-1' }={}) {
  const writes=[], matches=[], rpcs=[];
  const db={auth:{getUser:async()=>({data:{user:{id:'actor'}}})},
    // Emulates beacon_save_reviewed_field through the same chain the
    // per-test overrides hook, so a test can still shape the stored row.
    async rpc(name,args){
      rpcs.push([name,args]);
      if(receipt instanceof Error)throw receipt;
      if(receipt===null)return {error:{message:'refused'}};
      const q=db.from(args.p_table).update(args.p_patch).eq('company_entity_id','co').eq('id',args.p_id).eq(args.p_name_column,args.p_name);
      for(const [key,value] of Object.entries(args.p_expect)) q.eq(key,value);
      const r=await q.maybeSingle();
      return {data:r.data?{row:r.data,receipt}:null};
    },
    from(table) {
      let patch;
      const q={select:()=>q,eq:(field,value)=>{if(table!=='profiles')matches.push([table,field,value]);return q;},
        is:(field,value)=>q.eq(field,value),update:value=>{patch=value;writes.push([table,value]);return q;},
        single:async()=>({data:{is_active:true,active_company_id:active}}),
        limit:async()=>({data:rows??[{id:'task-1',company_entity_id:'co',task_title:'Review samples',due_date:null}]}),
        maybeSingle:async()=>{
          if(switchOnSave) active='other';
          return {data:stale?null:{id:table==='factories'?'factory-1':'task-1',company_entity_id:'co',task_title:'Review samples',factory_name:'Test factory',...(rows?.[0]||{}),...patch}};
        }};
      return q;
    }
  };return {writes,matches,rpcs,ctx:{db,companyId:'co',userId:'actor'}};
}
test('explicit narrow match selects native task and factory actions, not other changes',()=>{
  assert.equal(matchReviewedFieldIntent('Set task due date for "Review samples" to 2027-01-12')?.id,'task_due_date');
  assert.equal(matchReviewedFieldIntent('Update factory contact phone for "Test factory" to +1 503 555 0100')?.id,'factory_contact_phone');
  assert.equal(matchReviewedFieldIntent('Update customer email for "Test factory" to mail@example.test'),null);
  assert.equal(matchReviewedFieldIntent('Set task due date for "Review samples" to 2027-01-12 and email me'),null);
});
test('task date action reads then compares reviewed old value and emits a native result',async()=>{
  const f=fixture();const [review]=await readReviewableField(f.ctx,'task_due_date','Review samples');
  assert.equal(f.writes.length,0);
  await assert.rejects(saveReviewedField(f.ctx,review,'2027-01-12',false),/Review/);
  await assert.rejects(saveReviewedField(f.ctx,review,'2027-02-31',true),/valid calendar/);
  assert.equal(f.writes.length,0);
  const result=await saveReviewedField(f.ctx,review,'2027-01-12',true);
  assert.deepEqual(f.writes,[['launch_tasks',{due_date:'2027-01-12'}]]);
  assert.deepEqual(f.matches.slice(-4),[['launch_tasks','company_entity_id','co'],['launch_tasks','id','task-1'],['launch_tasks','task_title','Review samples'],['launch_tasks','due_date',null]]);
  assert.equal(result.native,'Tasks');assert.equal(result.after,'2027-01-12');
});
test('factory contact action uses native factories phone only; stale/other company never reported saved',async()=>{
  const review={id:'factory-1',companyId:'co',name:'Test factory',before:'+1 503 555 0100',operation:'factory_contact_phone'};
  const f=fixture();const r=await saveReviewedField(f.ctx,review,'+1 503 555 0101',true);
  assert.equal(r.native,'Factories'); assert.deepEqual(f.writes,[['factories',{phone:'+1 503 555 0101'}]]);
  const switchFixture=fixture({active:'other'});
  await assert.rejects(saveReviewedField(switchFixture.ctx,review,'+1 503 555 0101',true),/workspace changed/);
  assert.equal(switchFixture.writes.length,0);
  const stale=fixture({stale:true});
  await assert.rejects(saveReviewedField(stale.ctx,review,'+1 503 555 0101',true),/changed or cannot/);
});

test('a workspace switch after the write returns no native receipt and does not imply rollback',async()=>{
  const f=fixture({switchOnSave:true});
  const [review]=await readReviewableField(f.ctx,'task_due_date','Review samples');
  await assert.rejects(saveReviewedField(f.ctx,review,'2027-01-12',true),e=>{
    assert.match(e.message,/active workspace.*may have saved/);
    assert.doesNotMatch(e.message,/Review samples|task-1|2027-01-12/);
    return true;
  });
  assert.deepEqual(f.writes,[['launch_tasks',{due_date:'2027-01-12'}]]);
});

test('missing or non-string values cannot implicitly clear a field',async()=>{
  const f=fixture({rows:[{id:'task-1',company_entity_id:'co',task_title:'Review samples',due_date:'2027-01-10'}]});
  const [review]=await readReviewableField(f.ctx,'task_due_date','Review samples');
  for(const v of [undefined,null,false,0,{},[]])await assert.rejects(saveReviewedField(f.ctx,review,v,true),/explicitly/);
  assert.equal(f.writes.length,0);
  const receipt=await saveReviewedField(f.ctx,review,'',true);
  assert.equal(receipt.after,null);
  assert.deepEqual(f.writes,[['launch_tasks',{due_date:null}]]);
});

function domNode(tag,doc){
  return {tag,ownerDocument:doc,children:[],attrs:{},events:{},value:'',
    setAttribute(k,v){this.attrs[k]=v;},
    append(...nodes){this.children.push(...nodes);},
    replaceChildren(...nodes){this.children=nodes;},
    addEventListener(k,fn){this.events[k]=fn;},
    find(fn){return fn(this)?this:this.children.map(c=>c.find(fn)).find(Boolean);},
    reportValidity(){return true;},
    remove(){this.removed=true;},
    fire(k,ev){return this.events[k]?.(ev);}
  };
}
test('ordinary Enter or form submit cannot save; reviewed change requires the explicit control',async()=>{
  const f=fixture();
  const doc={createElement:t=>domNode(t,doc)},root=domNode('div',doc);
  mountReviewedField(root,{id:'task_due_date',name:'Review samples',value:'2027-01-12'},f.ctx);
  await new Promise(resolve=>setImmediate(resolve));
  const form=root.find(x=>x.tag==='form'),card=root.find(x=>x.tag==='section');
  const save=form.find(x=>x.textContent==='Approve and save');
  assert.equal(save.type,'button');
  assert.equal(save.disabled,false);
  let stopped=false,prevented=false;
  card.fire('keydown',{key:'Enter',stopPropagation(){stopped=true;}});
  await form.fire('submit',{preventDefault(){prevented=true;}});
  assert.equal(stopped,true);
  assert.equal(prevented,true);
  assert.equal(f.writes.length,0);
  await save.fire('click');
  assert.deepEqual(f.writes,[['launch_tasks',{due_date:'2027-01-12'}]]);
  assert.ok(card.find(x=>x.textContent==='Due date updated'));
});

test('an omitted proposal cannot default to clearing an existing value',async()=>{
  const f=fixture({rows:[{id:'task-1',company_entity_id:'co',task_title:'Review samples',due_date:'2027-01-10'}]});
  const doc={createElement:t=>domNode(t,doc)},root=domNode('div',doc);
  mountReviewedField(root,{id:'task_due_date',name:'Review samples',value:''},f.ctx);
  await new Promise(resolve=>setImmediate(resolve));
  const save=root.find(x=>x.textContent==='Approve and save');
  assert.equal(save.disabled,true);
  await save.fire('click');
  assert.equal(f.writes.length,0);
  root.find(x=>x.textContent==='Propose clearing this value').fire('click');
  assert.equal(save.disabled,false);
  assert.equal(f.writes.length,0,'choosing Clear proposes rather than saves');
  await save.fire('click');
  assert.deepEqual(f.writes,[['launch_tasks',{due_date:null}]]);
});

test('an asked-for clear opens proposed, saves only on the press, and never where a value is required',async()=>{
  const f=fixture({rows:[{id:'task-1',company_entity_id:'co',task_title:'Review samples',due_date:'2027-01-10',priority:'high'}]});
  const doc={createElement:t=>domNode(t,doc)},root=domNode('div',doc);
  mountReviewedField(root,{id:'task_due_date',name:'Review samples',clear:true},f.ctx);
  await new Promise(resolve=>setImmediate(resolve));
  const save=root.find(x=>x.textContent==='Approve and save');
  assert.equal(save.disabled,false);
  assert.equal(f.writes.length,0);
  await save.fire('click');
  assert.deepEqual(f.writes,[['launch_tasks',{due_date:null}]]);
  const g=fixture({rows:[{id:'task-1',company_entity_id:'co',task_title:'Review samples',priority:'high'}]}),other=domNode('div',doc);
  mountReviewedField(other,{id:'task_priority',name:'Review samples',clear:true},g.ctx);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(other.find(x=>x.textContent==='Approve and save').disabled,true);
});

test('a dismissed view cannot report a successful write after the request was dispatched',async()=>{
  const f=fixture();let current=true;
  const ctx={...f.ctx,isCurrent:()=>current};
  const [review]=await readReviewableField(ctx,'task_due_date','Review samples');
  const original=f.ctx.db.from;
  f.ctx.db.from=function(table){
    const q=original(table);
    if(table==='launch_tasks'){
      const settle=q.maybeSingle;
      q.maybeSingle=async()=>{const r=await settle();current=false;return r;};
    }
    return q;
  };
  await assert.rejects(saveReviewedField(ctx,review,'2027-01-12',true),/may have saved/);
  assert.equal(f.writes.length,1);
});

test('factory and shipment review operations reuse exact native fields, scoped CAS and definitive receipt',async()=>{
  for(const [id,table,identity,column,name,wanted] of [["factory_contact_name","factories","factory_name","contact_name","Factory contact name","Example verified value"],["factory_contact_email","factories","factory_name","contact_email","Factory contact email","factory@example.test"],["factory_payment_terms","factories","factory_name","payment_terms","Factory payment terms","Example verified value"],["factory_shipping_terms","factories","factory_name","shipping_terms","Factory shipping terms","Example verified value"],["booking_eta","shipment_bookings","booking_ref","eta","Shipment booking ETA","2027-01-12"],["booking_etd","shipment_bookings","booking_ref","etd","Shipment booking ETD","2027-01-12"],["booking_forwarder","shipment_bookings","booking_ref","forwarder","Shipment booking forwarder","Example verified value"],["booking_container","shipment_bookings","booking_ref","container_ref","Shipment booking container","Example verified value"],["incoming_shipment_eta","incoming_shipments","tracking_number","eta","Incoming shipment ETA","2027-01-12"],["incoming_shipment_carrier","incoming_shipments","tracking_number","carrier","Incoming shipment carrier","Example verified value"]]) {
    const before=column==='eta'||column==='etd'?'2027-01-11':'old value';
    const row={id:'record',company_entity_id:'co',[identity]:'Exact record',[column]:before};
    const f=fixture({rows:[row]});
    const from=f.ctx.db.from;
    f.ctx.db.from=function(t){
      const q=from(t);
      if(t===table) q.maybeSingle=async()=>({data:{...row,...f.writes.at(-1)?.[1]}});
      return q;
    };
    const intent=matchReviewedFieldIntent('Change '+name+' for "Exact record" to '+wanted);
    assert.deepEqual(intent,{id,name:'Exact record',value:wanted});
    const [review]=await readReviewableField(f.ctx,id,intent.name);
    await assert.rejects(saveReviewedField(f.ctx,review,wanted,false),/Review/);
    assert.equal(f.writes.length,0);
    const receipt=await saveReviewedField(f.ctx,review,wanted,true);
    assert.deepEqual(f.writes,[[table,{[column]:wanted}]]);
    assert.deepEqual(f.matches.slice(-4),[[table,'company_entity_id','co'],[table,'id','record'],[table,identity,'Exact record'],[table,column,before]]);
    assert.equal(receipt.after,wanted);
  }
});
test('cannot save invalid booking date or multiple factory contact emails',async()=>{
  for(const [operation,value] of [['booking_eta','2027-02-31'],['factory_contact_email','a@example.test,b@example.test']]){
    const f=fixture();
    await assert.rejects(saveReviewedField(f.ctx,{id:'1',companyId:'co',name:'Exact',before:null,operation},value,true),/valid/);
    assert.equal(f.writes.length,0);
  }
});
test('completing a task retains native attribution and compares the reviewed state',async()=>{
  const f=fixture({rows:[{id:'task-1',company_entity_id:'co',task_title:'Review samples',status:'open',completed_by:null,completed_at:null}]});
  const intent=matchReviewedFieldIntent('Mark task "Review samples" as done');
  const [review]=await readReviewableField(f.ctx,intent.id,intent.name);
  await assert.rejects(saveReviewedField(f.ctx,review,intent.value,false),/Review/);
  assert.equal(f.writes.length,0);
  const saved=await saveReviewedField(f.ctx,review,intent.value,true);
  const [[table,patch]]=f.writes;
  assert.equal(table,'launch_tasks');assert.equal(saved.after,'done');
  assert.equal(patch.completed_by,'actor');assert.ok(Number.isFinite(Date.parse(patch.completed_at)));
  assert.deepEqual(f.matches.slice(-3),[['launch_tasks','status','open'],['launch_tasks','completed_at',null],['launch_tasks','completed_by',null]]);
});
test('a multi-day launch keeps its duration and CAS checks the entire reviewed date range',async()=>{
  const row={id:'launch-1',company_entity_id:'co',title:'Holiday',launch_date:'2026-12-21',launch_end_date:'2026-12-23'};
  const f=fixture({rows:[row]});
  const i=matchReviewedFieldIntent('Reschedule launch "Holiday" to 2026-12-24');
  const [review]=await readReviewableField(f.ctx,i.id,i.name);
  await saveReviewedField(f.ctx,review,i.value,true);
  assert.deepEqual(f.writes,[['launch_calendar',{launch_date:'2026-12-24',launch_end_date:'2026-12-26'}]]);
  assert.deepEqual(f.matches.slice(-2),[['launch_calendar','launch_date',row.launch_date],['launch_calendar','launch_end_date',row.launch_end_date]]);
  const stale=fixture({stale:true});
  await assert.rejects(saveReviewedField(stale.ctx,review,i.value,true),/changed or cannot/);
});
test('calendar item reschedule changes only its own date, not publishing or a launch',async()=>{
  const row={id:'item-1',company_entity_id:'co',item_title:'Brief',scheduled_date:'2026-12-21'};
  const f=fixture({rows:[row]});
  const i=matchReviewedFieldIntent('Move marketing calendar item "Brief" to 2026-12-24');
  const [review]=await readReviewableField(f.ctx,i.id,i.name);
  const result=await saveReviewedField(f.ctx,review,i.value,true);
  assert.equal(result.native,'Marketing Calendar');
  assert.deepEqual(f.writes,[['launch_channel_items',{scheduled_date:'2026-12-24'}]]);
  assert.deepEqual(f.matches.slice(-1),[['launch_channel_items','scheduled_date',row.scheduled_date]]);
});

test('second ops matrix verifies native columns, workspace CAS, and definitive readback',async()=>{
 for(const [operation,label,table,key,column,value] of [["factory_address","factory address","factories","factory_name","address","Verified metadata"],["factory_country","factory country","factories","factory_name","country","Verified metadata"],["factory_short_code","factory short code","factories","factory_name","short_code","Verified metadata"],["factory_notes","factory notes","factories","factory_name","notes","Verified metadata"],["booking_mode","shipment booking mode","shipment_bookings","booking_ref","mode","Air"],["incoming_shipment_ship_date","incoming shipment ship date","incoming_shipments","tracking_number","ship_date","2027-02-02"],["incoming_shipment_notes","incoming shipment notes","incoming_shipments","tracking_number","notes","Verified metadata"]]){
  const row={id:'record',company_entity_id:'co',[key]:'Exact record',[column]:null};
  const f=fixture({rows:[row]});
  const from=f.ctx.db.from;
  f.ctx.db.from=function(t){
    const q=from(t);
    if(t===table) q.maybeSingle=async()=>({data:{...row,...f.writes.at(-1)?.[1]}});
    return q;
  };
  const intent=matchReviewedFieldIntent('Update '+label+' for "Exact record" to '+value);
  assert.deepEqual(intent,{id:operation,name:'Exact record',value});
  const [review]=await readReviewableField(f.ctx,operation,intent.name);
  await assert.rejects(saveReviewedField(f.ctx,review,value,false),/Review/);
  assert.equal(f.writes.length,0);
  const receipt=await saveReviewedField(f.ctx,review,operation==='booking_mode'?'air':value,true);
  assert.deepEqual(f.writes,[[table,{[column]:value}]]);
  assert.deepEqual(f.matches.slice(-4),[[table,'company_entity_id','co'],[table,'id','record'],[table,key,'Exact record'],[table,column,null]]);
  assert.equal(receipt.after,value);
 }
});
test('booking mode does not accept a fictional transport option',async()=>{
 const f=fixture();
 await assert.rejects(saveReviewedField(f.ctx,{id:'record',companyId:'co',name:'Exact',before:null,operation:'booking_mode'},'spaceship',true),/booking mode/);
 assert.equal(f.writes.length,0);
});

test('reopening a completed task clears the native completion fields, but never an active task',async()=>{
  const done={id:'task-1',company_entity_id:'co',task_title:'Review samples',status:'done',completed_at:'2026-12-18T16:00:00Z',completed_by:'prior'};
  const f=fixture({rows:[done]});
  const i=matchReviewedFieldIntent('Reopen task "Review samples"');
  const [review]=await readReviewableField(f.ctx,i.id,i.name);
  await assert.rejects(saveReviewedField(f.ctx,review,'open',false),/Review/);
  assert.equal(f.writes.length,0);
  const result=await saveReviewedField(f.ctx,review,i.value,true);
  assert.equal(result.after,'open');
  assert.deepEqual(f.writes,[['launch_tasks',{status:'open',completed_at:null,completed_by:null}]]);
  assert.deepEqual(f.matches.slice(-3),[['launch_tasks','status','done'],['launch_tasks','completed_at',done.completed_at],['launch_tasks','completed_by','prior']]);
  const g=fixture({rows:[{...done,status:'in_progress',completed_at:null,completed_by:null}]});
  const [active]=await readReviewableField(g.ctx,i.id,i.name);
  await assert.rejects(saveReviewedField(g.ctx,active,'open',true),/Only a completed task/);
  assert.equal(g.writes.length,0);
});

test('task priority uses the native enum and changes no other field',async()=>{
  const f=fixture({rows:[{id:'task-1',company_entity_id:'co',task_title:'Review samples',priority:'normal'}]});
  const i=matchReviewedFieldIntent('Set task priority for "Review samples" to HIGH');
  const [review]=await readReviewableField(f.ctx,i.id,i.name);
  for(const x of ['','blocker']) await assert.rejects(saveReviewedField(f.ctx,review,x,true),/SILO task priority/);
  assert.equal(f.writes.length,0);
  const result=await saveReviewedField(f.ctx,review,i.value,true);
  assert.equal(result.after,'high');
  assert.deepEqual(f.writes,[['launch_tasks',{priority:'high'}]]);
  assert.deepEqual(f.matches.slice(-1),[['launch_tasks','priority','normal']]);
});

test('each launch and marketing text surface changes only the explicitly approved native column',async()=>{
  for(const [prompt,table,row,column] of [
    ['Edit launch details for "Holiday" to "Fixture copy."', 'launch_calendar', {title:'Holiday'}, 'details'],
    ['Edit launch notes for "Holiday" to "Fixture copy."', 'launch_calendar', {title:'Holiday'}, 'notes'],
    ['Edit owner label for marketing item "Brief" to "Fixture copy."', 'launch_channel_items', {item_title:'Brief'}, 'owner'],
    ['Edit notes for marketing item "Brief" to "Fixture copy."', 'launch_channel_items', {item_title:'Brief'}, 'notes'],
  ]){
    const f=fixture({rows:[{id:'fixture-1',company_entity_id:'co',...row,[column]:'old'}]});
    const i=matchReviewedFieldIntent(prompt);
    const [review]=await readReviewableField(f.ctx,i.id,i.name);
    assert.equal(f.writes.length,0);
    const r=await saveReviewedField(f.ctx,review,i.value,true);
    assert.equal(r.after,'Fixture copy.');
    assert.deepEqual(f.writes,[[table,{[column]:'Fixture copy.'}]]);
    assert.deepEqual(f.matches.slice(-1),[[table,column,'old']]);
  }
  assert.equal(matchReviewedFieldIntent('Assign marketing item "Brief" to Daniel'),null);
  assert.equal(matchReviewedFieldIntent('Publish marketing item "Brief"'),null);
});
test('duplicate task titles use native date/status context or fail closed', async()=>{
  const row={id:'task-1',company_entity_id:'co',task_title:'Review samples',due_date:'2027-01-10',status:'open',priority:'normal'};
  const f=fixture({rows:[row,{...row,id:'task-2',due_date:'2027-02-10'}]});
  const rows=await readReviewableField(f.ctx,'task_due_date','Review samples');
  assert.deepEqual(rows.map(r=>r.context),['Due: 2027-01-10 · Status: open · Priority: normal','Due: 2027-02-10 · Status: open · Priority: normal']);
  assert.equal(f.writes.length,0);
  const indistinguishable=fixture({rows:[row,{...row,id:'other'}]});
  await assert.rejects(readReviewableField(indistinguishable.ctx,'task_due_date','Review samples'),/cannot be safely distinguished/);
  assert.equal(indistinguishable.writes.length,0);
});
test('factory notes preserve text longer than the former 70-character limit',async()=>{
  const row={id:'factory-1',company_entity_id:'co',factory_name:'Exact factory',notes:null};
  const f=fixture({rows:[row]}); const from=f.ctx.db.from;
  f.ctx.db.from=function(table){const q=from(table);
    if(table==='factories')q.maybeSingle=async()=>({data:{...row,...f.writes.at(-1)?.[1]}});
    return q;
  };
  const [review]=await readReviewableField(f.ctx,'factory_notes','Exact factory');
  const note='Keep the shipment reference on carton labels and use the updated warehouse instructions on every master carton.';
  assert.equal((await saveReviewedField(f.ctx,review,note,true)).after,note);
  assert.equal(f.writes[0][1].notes,note);
});

test('the save and its receipt are one database call; a refused call never reads as saved',async()=>{
  const f=fixture();const [review]=await readReviewableField(f.ctx,'task_due_date','Review samples');
  const r=await saveReviewedField(f.ctx,review,'2027-01-12',true);
  assert.equal(r.receipt,'rcpt-1');
  assert.deepEqual(f.rpcs,[['beacon_save_reviewed_field',{p_operation:'task_due_date',p_table:'launch_tasks',p_id:'task-1',
    p_name_column:'task_title',p_name:'Review samples',p_column:'due_date',p_patch:{due_date:'2027-01-12'},p_expect:{due_date:null}}]]);
  const stale=fixture({stale:true});
  await assert.rejects(saveReviewedField(stale.ctx,review,'2027-01-12',true),/changed or cannot/);
  for (const [receipt, message] of [[null, /did not confirm/], [Error('down'), /did not confirm/]]) {
    const g=fixture({receipt});const [again]=await readReviewableField(g.ctx,'task_due_date','Review samples');
    await assert.rejects(saveReviewedField(g.ctx,again,'2027-01-12',true),message);
  }
});
