/* Contextual Beacon action discovery: use the same module and composer
 * function the browser runs, with policy reads and rendered controls mocked. */
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const uiSource = readFileSync(new URL('../../v2/beacon-available-actions.js', import.meta.url), 'utf8');
const canvasSource = readFileSync(new URL('../../v2/today-canvas.js', import.meta.url), 'utf8');
function fakeNode(tag, doc) {
  return {
    tag, ownerDocument:doc, children:[], attrs:{}, disabled:false, events:{},
    setAttribute(k,v){this.attrs[k]=v;},
    appendChild(n){this.children.push(n);return n;},
    append(...nodes){nodes.forEach(n=>this.appendChild(n));},
    prepend(n){this.children.unshift(n);},
    addEventListener(type,fn){this.events[type]=fn;},
    getAttribute(k){return this.attrs[k]??null;},
    closest(sel){return sel==='[data-beacon-action-choices]' && this.attrs['data-beacon-action-choices']!==undefined ? this : null;},
    find(fn){return fn(this)?this:this.children.map(x=>x.find(fn)).find(Boolean);},
    click(){if(!this.disabled)this.events.click?.();}
  };
}
function fixture() {
  const doc={createElement:tag=>fakeNode(tag,doc)};
  const window={};
  new Function('window', uiSource)(window);
  return {doc,window,api:window.SiloBeaconAvailableActions};
}
function offer(cap, type='task', key='task-1', table='launch_tasks', extras={}) {
  return {key: cap + '|' + key, rec:{type,key}, cap:{active:true, capability:cap,target_table:table,
    noun:'task',record_write:{column:'stage_key'},...extras}};
}

test('only exact requests enter discovery outside ordinary chat', () => {
  const {api}=fixture();
  for(const q of ['show available actions','What actions are available here?', 'What can I do here?','what could i review with this', 'what can you build?', 'what can you do']) assert.equal(api.isQuestion(q),true,q);
  for(const q of ['send PO 341','show orders','list available actions, then approve them','what can I do here to pay these?','list available actions for account X']) assert.equal(api.isQuestion(q),false,q);
});

test('only live, typed, independently read records are eligible; denied/error cases fail closed', async () => {
  const {api}=fixture();
  const recs={'task-1':{key:'task-1',name:'Update artwork'}, 'po-1':{key:'po-1',name:'PO-301'}};
  const task=offer('set_task_stage'), po=offer('set_po_status','po','po-1','po_headers');
  const raw=[task,task,po,offer('disabled','task','task-1','launch_tasks',{active:false}),
    offer('planned','task','task-1','launch_tasks',{record_write:null}),
    offer('connected_tool','task','task-1','launch_tasks',{record_write:[]}),
    offer('sensitive','task','missing','launch_tasks'),offer('bad','task','task-1','launch_tasks',{record_write:{column:'x;hack'}})];
  const found=api.collect(raw,r=>recs[r.key],c=>'Change '+c.noun);
  assert.deepEqual(found.map(x=>[x.capability,x.name]),[['set_task_stage','Update artwork'],['set_po_status','PO-301']]);
  assert.deepEqual(api.collect([task],()=>({key:'someone-else',name:'Never show'}),()=> 'Never'),[]);
  const checks=[];
  const verified=await api.verify(found,async key=>{
    checks.push(key);
    if(key==='set_po_status')throw Error('Not permitted');
    return {data:[{value:'active',label:'Active'}]};
  });
  assert.deepEqual(checks.sort(),['set_po_status','set_task_stage']);
  assert.deepEqual(verified.map(v=>v.recordKey),['task-1']);
  assert.deepEqual(await api.verify(found,async()=>({error:{message:'not allowed'},data:[{value:'fake'}]})),[]);
  assert.deepEqual(await api.verify(found,async()=>({data:[{value:''}]})),[]);
});

test('composer opens review, checks scope, and dispatches only the existing draft callback on a press', async() => {
  const {doc,window}=fixture();
  const record=offer('set_task_stage');
  const entry={check:{check_key:'launch-warning'}};
  const calls=[];
  const S={preview:true,mode:'story',company:{id:'a'},userId:'u',pick:{},cards:{'task|task-1':{key:'task-1',name:'Update artwork'}},
    db:{rpc:(name,args)=>{if(name==='silo_operation_catalog'){catalogReads.push(args);return Promise.resolve({data:[]});}calls.push([name,args]);return Promise.resolve({data:[{value:'ready'}]});}}
  };
  const catalogReads=[];
  const from=canvasSource.indexOf('  function choicesScope(');
  const until=canvasSource.indexOf('  function ask(q, revision, skipSignIn)',from);
  assert.ok(from>0&&until>from,'composer uses the production discovery hooks');
  const node = fakeNode('div',doc);
  const bind=new Function('S','window','current','offersFor','verb','render','ask','canvasArtifactIntent','prepare',
    canvasSource.slice(from,until)+'\nreturn { submitCanvasQuestion, addActionChoices };'
  )(S,window,()=>entry,()=>[record],()=> 'Move the task',()=>{},q=>calls.push(['ordinary ask',q]),()=> '',o=>calls.push(['review existing card',o.key]));
  bind.submitCanvasQuestion('What can I do here?');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[['silo_action_record_write_options',{p_capability:'set_task_stage'}]]);
  assert.deepEqual(catalogReads,[{p_surface:'canvas'}],'the catalog is read once, for the canvas');
  bind.addActionChoices(node);
  const btn=node.find(e=>e.tag==='button'&&e.textContent==='Review: Move the task · Update artwork');
  assert.ok(btn);
  assert.equal(btn.type,'button');
  btn.click();
  btn.click();
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1],['review existing card','set_task_stage|task-1']);
  bind.submitCanvasQuestion('Send PO 341');
  assert.deepEqual(calls[2],['ordinary ask','Send PO 341']);
  bind.submitCanvasQuestion('What can I do here?');
  await new Promise(resolve=>setImmediate(resolve));
  const next=fakeNode('div',doc);
  bind.addActionChoices(next);
  S.company.id='b';
  next.find(e=>e.tag==='button'&&/^Review:/.test(e.textContent)).click();
  assert.equal(calls.filter(x=>x[0]==='review existing card').length,1);
});

test('composer on blank offers only a new build and overlay Enter cannot approve the old card', async () => {
  const {doc,window}=fixture();
  const events=[];
  let starts=0;
  window.SiloBuilds={normalise:x=>x};
  const blank={preview:true,mode:'story',company:{id:'a'},userId:'u',db:{rpc(){throw Error('blank should not query');}}};
  const primary={protected:false,calls:0,hasAttribute(){return this.protected;},click(){this.calls++;}};
  const composer={focus(){events.push('focus returned');},closest(){return null;},matches(){return true;}};
  const stage={querySelector:sel=>sel==='.tc-cmd input'?composer:sel.includes('data-primary')?primary:null};
  blank.root=stage;
  const from=canvasSource.indexOf('  function choicesScope(');
  const until=canvasSource.indexOf('  function ask(q, revision, skipSignIn)',from);
  const bind=new Function('S','window','current','offersFor','verb','render','ask','prepare','openSiloBuild','blankBuild',
    canvasSource.slice(from,until)+'\nreturn { openActionChoices, addActionChoices, handleActionChoiceKey };'
  )(blank,window,()=>null,()=>[],()=>'',()=>{},()=>{throw Error('should not ask');},()=>{throw Error('should not prepare');},draft=>{
    assert.deepEqual(draft,{blank:true});starts++;
  },()=>({blank:true}));
  bind.openActionChoices();
  await new Promise(resolve=>setImmediate(resolve));
  const host=fakeNode('div',doc);
  bind.addActionChoices(host);
  assert.equal(host.find(x=>x.textContent?.startsWith('Review: ')),undefined);
  host.find(x=>x.textContent==='Start a build').click();
  assert.equal(starts,1);
  const begin=canvasSource.lastIndexOf("    document.addEventListener('keydown', function (ev) {");
  const end=canvasSource.indexOf("    });",begin)+7;
  assert.ok(begin>0&&end>begin);
  const document={body:{},querySelector:()=>null,addEventListener:(name,cb)=>{document.listener=cb;}};
  new Function('S','document','mapDialog','beaconTools','handleActionChoiceKey','palOpen','go','step',
    canvasSource.slice(begin,end)
  )(blank,document,null,null,bind.handleActionChoiceKey,()=>{},()=>{},()=>{});
  let prevented=false;
  function key(key,target) {
    prevented=false;
    document.listener({key,target,preventDefault(){prevented=true;}});
  }
  key('Enter',document.body);
  assert.equal(prevented,true);
  assert.equal(primary.calls,0,'the already-present primary is not triggered by body Enter');
  key('Enter',composer);
  assert.equal(prevented,false,'ordinary chat remains keyboard operable');
  key('Escape',document.body);
  assert.equal(prevented,true);
  assert.deepEqual(events,['focus returned']);
  primary.protected=true;
  key('Enter',document.body);
  assert.equal(primary.calls,0,'an approval uncovered after closing the picker still needs explicit button focus');
});

test('"what can you do" answers from the catalog: runnable rows ask here, the rest open their page, refused rows are absent', async () => {
  const {doc,window}=fixture();
  window.SiloBeaconTrackers={mount(){}};
  const asked=[];
  const CATALOG=[
    {capability:'read_stock',suite:'Inventory',label:'Stock position and runway',phrases:['how much stock do we have'],allowed:true,runnable:true,catalog_state:'tool',page_href:'/v2/inventory.html'},
    {capability:'tag_products',suite:'Inventory',label:'Tag products',phrases:[],allowed:true,runnable:false,catalog_state:'page',page_href:'/v2/products.html'},
    {capability:'post_journal',suite:'GL',label:'Post a journal to QuickBooks',phrases:[],allowed:false,runnable:false,catalog_state:'page',page_href:'/v2/je.html'},
    {capability:'transfer_stock',suite:'Inventory',label:'Transfer stock',phrases:[],allowed:true,runnable:false,catalog_state:'new',page_href:'/v2/inventory.html'},
    {capability:'evil',suite:'X',label:'Evil',phrases:[],allowed:true,runnable:false,catalog_state:'page',page_href:'https://evil.example/x.html'},
  ];
  const composer={value:'',focus(){}};
  const blank={preview:true,mode:'story',company:{id:'a'},userId:'u',root:{querySelector:sel=>sel==='.tc-cmd input'?composer:null},
    db:{rpc:(name)=>name==='silo_operation_catalog'?Promise.resolve({data:CATALOG}):Promise.reject(Error('unexpected '+name))}};
  const from=canvasSource.indexOf('  function choicesScope(');
  const until=canvasSource.indexOf('  function ask(q, revision, skipSignIn)',from);
  const bind=new Function('S','window','current','offersFor','verb','render','ask','prepare','openPrivateBuild','canvasArtifactIntent',
    canvasSource.slice(from,until)+'\nreturn { submitCanvasQuestion, openActionChoices, addActionChoices };'
  )(blank,window,()=>null,()=>[],()=>'',()=>{},q=>asked.push(q),()=>{},()=>{},()=>null);
  // Off a record, the question goes to SILO, which answers it.
  bind.submitCanvasQuestion('What can you do?');
  assert.deepEqual(asked,['What can you do?'],'SILO answers the question');
  asked.length=0;
  // The full list opens from that answer.
  bind.openActionChoices();
  const before=fakeNode('div',doc);
  bind.addActionChoices(before);
  assert.ok(before.find(x=>x.textContent==='Checking what you can do…'),'says it is checking until the catalog answers');
  await new Promise(resolve=>setImmediate(resolve));
  await new Promise(resolve=>setImmediate(resolve));
  const host=fakeNode('div',doc);
  bind.addActionChoices(host);
  const ops=[];
  host.find(x=>{if(x.attrs?.['data-catalog-op'])ops.push([x.tag,x.attrs['data-catalog-op'],x.href||null]);
    if(x.attrs?.['data-catalog-ops'])ops.push(['page',x.attrs['data-catalog-ops'].trim(),x.children.find(c=>c.tag==='a')?.href||null]);return false;});
  assert.deepEqual(ops,[['button','read_stock',null],['page','tag_products','/v2/products.html']],'runnable here, the rest under their page once; refused, unbuilt and off-site rows absent');
  const area=host.find(x=>x.attrs?.['data-catalog-suite']==='Inventory');
  assert.equal(area.tag,'details','an area opens for its actions');
  assert.ok(area.find(x=>x.textContent==='1 here')&&area.find(x=>x.textContent==='1 on pages'),'the area line counts what is here and on pages');
  assert.equal(host.find(x=>x.textContent==='Choose an action to prepare its review card. SILO will check access and show any missing details before approval.'),undefined,'no how-it-works copy');
  assert.equal(host.find(x=>x.textContent==='No reviewable actions were verified for the current records.'),undefined);
  host.find(x=>x.attrs?.['data-catalog-op']==='read_stock').click();
  assert.deepEqual(asked,[],'nothing is sent on a click');
  assert.equal(composer.value,'Stock position and runway: ','the action starts in the composer for the person to finish');
});
