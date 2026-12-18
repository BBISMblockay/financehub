import test from 'node:test';
import assert from 'node:assert/strict';
import {matchReviewedFieldIntent,readReviewableField,saveReviewedField,mountReviewedField} from '../../v2/beacon-reviewed-fields.mjs';
function fixture({ active='co', rows, stale=false, switchOnSave=false }={}) {
  const writes=[], matches=[];
  const db={auth:{getUser:async()=>({data:{user:{id:'actor'}}})},
    from(table) {
      let patch;
      const q={select:()=>q,eq:(field,value)=>{if(table!=='profiles')matches.push([table,field,value]);return q;},
        is:(field,value)=>q.eq(field,value),update:value=>{patch=value;writes.push([table,value]);return q;},
        single:async()=>({data:{is_active:true,active_company_id:active}}),
        limit:async()=>({data:rows??[{id:'task-1',company_entity_id:'co',task_title:'Review samples',due_date:null}]}),
        maybeSingle:async()=>{
          if(switchOnSave) active='other';
          return {data:stale?null:{id:table==='factories'?'factory-1':'task-1',company_entity_id:'co',task_title:'Review samples',factory_name:'Test factory',...patch}};
        }};
      return q;
    }
  };return {writes,matches,ctx:{db,companyId:'co',userId:'actor'}};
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
