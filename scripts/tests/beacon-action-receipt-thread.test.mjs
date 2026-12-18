import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const canvas = await readFile(new URL('../../v2/today-canvas.js', import.meta.url), 'utf8');
const todayAsk = await readFile(new URL('../../v2/today-ask.js', import.meta.url), 'utf8');
const section = (a,b) => canvas.slice(canvas.indexOf(a),canvas.indexOf(b,canvas.indexOf(a)));
const provenance = 'Waiting for you to approve. Nothing changed.';
const id = '12345678-1234-1234-1234-123456789012';
const act = {id,kind:'record_write'};
function setup(result) {
  const map=new Map(), render=()=>{};
  const S={preview:true,userId:'actor',company:{id:'workspace'},mode:'ask',askConversationId:'thread',askLog:[]};
  const replyTurn={role:'assistant',content:provenance,action_id:id};
  const a={acts:{},replyTurn,res:{answer:provenance}};
  S.ask=a; S.askLog=[{role:'user',content:'Confirm this order'},replyTurn];
  let calls=0;
  const ctx={S,render,purchaseStepWorkspace:async()=>({id:S.company.id}),URL,window:{SiloTodayAsk:{newConversationId:()=> 'new'}},callRun:async () => {calls++;return await result;},
    sessionStorage:{setItem:(k,v)=>map.set(k,v),getItem:k=>map.get(k)}};
  const ui=vm.runInNewContext(section('  var ASK = function','  function tablesIn')+
    section('  function captureBeaconApprovalScope','  /* ---------------------------------------------------- kept on Today')+
    '\n({ runCard, saveBeaconThread, loadBeaconThread })',ctx);
  return {S,a,turn:replyTurn,ui,calls:()=>calls};
}
const done={ok:true,out:{ok:true,status:'done',action_id:id,outcome:'ok',records:1,changed_records:1,per_record:[{record:'PO-43',value:'Confirmed',changed:true}],message:'PO-43 is now Confirmed.'}};
test('real exact PO receipt updates current answer, prior message reference, and same-tab reload; proposal stays historical',async()=>{
  const {S,a,turn,ui}=setup(done);
  const captured=S.askLog.slice();
  await ui.runCard(a,act);
  assert.equal(a.acts['card:'+id].state,'done');
  assert.equal(a.res.answer,'Confirmed after your approval. Changed PO-43 to Confirmed when the action ran.');
  assert.doesNotMatch(a.res.answer,/is now|\d{4}-\d{2}-\d{2}/);
  assert.equal(captured[1].content,a.res.answer);
  assert.equal(turn.proposal,provenance);
  S.askLog=[];S.ask=null;
  ui.loadBeaconThread();
  assert.equal(S.ask.res.answer,a.res.answer);
  assert.equal(S.ask.replyTurn.proposal,provenance);
  assert.equal(S.ask.replyTurn.action_id,id);
});
test('an exact completed replay is not a new write or green confirmation',async()=>{
  const {a,ui,turn,calls}=setup({ok:true,out:{ok:true,status:'done',action_id:id,replayed:true}});
  await ui.runCard(a,act);
  assert.equal(a.acts['card:'+id].state,'replayed');
  assert.match(turn.content,/already recorded.*Nothing was run again.*current state/);
  assert.doesNotMatch(turn.content,/^Confirmed|Changed .* now/);
  await ui.runCard(a,act);
  assert.equal(calls(),1);
});
test('a native result with proven total but missing per-record detail does not guess the status',async()=>{
  const {a,ui}=setup({ok:true,out:{...done.out,per_record:undefined}});
  await ui.runCard(a,act);
  assert.match(a.res.answer,/Changed one record when the action ran/);
  assert.doesNotMatch(a.res.answer,/PO-43|is now/);
});
test('a proposed card alone cannot confirm anything after reload',()=>{
  const {S,ui}=setup(done);
  ui.saveBeaconThread();
  S.askLog=[];S.ask=null;
  ui.loadBeaconThread();
  assert.equal(S.ask.res.answer,provenance);
  assert.equal(S.ask.replyTurn.proposal,undefined);
});
test('partial, explicit no-change, and unverified/external error never become a green success',async()=>{
  for(const [r,state] of [
    [{ok:true,out:{...done.out,status:'partial',outcome:'partial',records:2,changed_records:1,message:'1 of 2 changed.'}},'partial'],
    [{ok:false,out:{...done.out,ok:false,status:'failed',outcome:'error',changed_records:0,message:'No change.'}},'failed'],
    [{ok:true,out:{...done.out,action_id:'not-the-card'}},'unconfirmed'],
    [{ok:true,out:{}},'unconfirmed'],
    [{ok:true,out:{...done.out,changed_records:0}},'unconfirmed'],
    [{ok:true,out:{...done.out,outcome:'unknown'}},'unconfirmed'],
  ]){
    const {a,ui,turn}=setup(r);
    await ui.runCard(a,act);
    assert.equal(a.acts['card:'+id].state,state);
    assert.doesNotMatch(turn.content,/^Confirmed/);
    assert.equal(turn.proposal,provenance);
  }
});
test('workspace or conversation switch while approval is in flight keeps its result out of the new transcript',async()=>{
  for(const change of [S=>S.company={id:'other'},S=>S.userId='other',S=>S.askConversationId='new']){
    let finish;
    const pending=new Promise(r=>finish=r);
    const {S,a,ui,turn,calls}=setup(pending);
    const action=ui.runCard(a,act);
    for (let i=0;!calls()&&i<40;i++) await Promise.resolve();
    assert.equal(calls(),1);
    change(S); finish(done); await action;
    assert.equal(turn.content,provenance);
    assert.equal(turn.proposal,undefined);
  }
});
test('chat request forwards only exact action provenance ID and canonical response, not archived proposal text',async()=>{
  let wire;
  const window={crypto:globalThis.crypto};
  vm.runInNewContext(todayAsk,{window,Intl,fetch:async (url,o)=>{wire=JSON.parse(o.body);return {status:200,json:async()=>({answer:'checked'})};}});
  await window.SiloTodayAsk.send({beacon:true,db:{auth:{getSession:async()=>({data:{session:{access_token:'fixture'}}})}},
    question:'Did it work?',history:[{role:'assistant',content:'Confirmed',action_id:id,proposal:provenance},{role:'user',content:'Question',action_id:id}]});
  assert.deepEqual(wire.history,[{role:'assistant',content:'Confirmed',action_id:id},{role:'user',content:'Question'},{role:'user',content:'Did it work?'}]);
});

test('an archived proposal in a prior turn is never selected as the new current answer',()=>{
  class Element {
    constructor(tag,classes,text){this.tag=tag;this.classes=classes||'';this.textContent=text||'';this.children=[];this.attrs={};}
    get classList(){return {contains:c=>this.classes.split(' ').includes(c)};}
    setAttribute(k,v){this.attrs[k]=v;}
    appendChild(child){this.children.push(child);return child;}
  }
  const helper=section('  function appendOriginalProposal','  function wantsMcpSetup');
  const transcript=vm.runInNewContext(helper+'\nbeaconTranscript',{
    el:(...args)=>new Element(...args),window:{},BEACON_REPLY_MAX:4000,formattedPriorAnswers:new WeakMap(),
  });
  const previous=[{role:'user',content:'Move the PO'},{role:'assistant',content:'Changed PO-43 to Confirmed when the action ran.',proposal:provenance}];
  const old=transcript(previous,{plain:x=>x});
  const all=n=>[n,...n.children.flatMap(all)];
  const archive=all(old).find(n=>n.classList.contains('tc-receipt-original-answer'));
  assert.equal(archive.textContent,provenance);
  assert(archive.classList.contains('tc-prior-answer'));
  assert.equal(all(old).filter(n=>n.classList.contains('tc-beacon-answer')&&!n.classList.contains('tc-prior-answer')).length,0);
  const current=section('  function focusAsk','  function beaconCardOutcome');
  assert.match(current,/var answer = el\('article', 'tc-beacon-answer'\);\s*answer.setAttribute\('data-current-beacon-answer', ''\)/);
});

const sentNotRecorded = {ok:false,status:502,out:{ok:false,status:'failed',action_id:id,outcome:'sent_not_recorded',
  evidence:'gmail-message-proof',message:'The email was sent (gmail-message-proof) but SILO could not record it against the purchase order. Do not send it again; mark the PO by hand.'}};
const realMcp = {ok:true,status:200,out:{ok:true,status:'done',action_id:id,outcome:'ok',
  marker:'SILO-X',external_id:'LEV-123',external_url:'https://linear.app/example/issue/LEV-123',evidence:'LEV-123',recorded:false,
  message:'Created in Linear: https://linear.app/example/issue/LEV-123 -- but SILO could not save that link against this task, so keep it. SILO will not create it again.'}};
test('sent-but-not-recorded runner proof never becomes generic failure or a second send',async()=>{
  const {a,ui,turn,calls}=setup(sentNotRecorded);
  await ui.runCard(a,{id,kind:'tool_call'});
  assert.equal(a.acts['card:'+id].state,'sent_not_recorded');
  assert.match(turn.content,/email was sent.*could not record.*Do not send it again.*gmail-message-proof/);
  await ui.runCard(a,{id,kind:'tool_call'});
  assert.equal(calls(),1);
  const withoutEvidence=setup({...sentNotRecorded,out:{...sentNotRecorded.out,evidence:null}});
  await withoutEvidence.ui.runCard(withoutEvidence.a,{id,kind:'tool_call'});
  assert.equal(withoutEvidence.a.acts['card:'+id].state,'unconfirmed');
});

test('only verified exact connector success exposes safe explicit HTTPS URL, with the runner warning',async()=>{
  for(const [url,returned] of [[realMcp.out.external_url,realMcp.out.external_url],['javascript:alert(1)',null],
    ['https://a:b@example.com/path',null],['http://example.test/a',null],['/users/123',null]]) {
    const {a,ui,turn}=setup({...realMcp,out:{...realMcp.out,external_url:url}});
    await ui.runCard(a,{id,kind:'tool_call'});
    assert.equal(a.acts['card:'+id].state,'done');
    assert.equal(a.acts['card:'+id].externalUrl,returned);
    assert.match(turn.content,/could not save that link/);
  }
});

function otherSurface(result,{preview=true,serverCompany='workspace'}={}) {
  const d={state:'ready',action:act}, st={row:{id:'read-row'}};
  const offer={key:'key',entry:{},rec:{key:'PO-43',type:'po'},cap:{}};
  let sent=0, watch=0, notes=0, refreshed=0;
  const S={preview,company:{id:'workspace'},userId:'actor',drafts:{key:d},cards:{}};
  const ctx={S,URL,BEACON_ACTION_ID:/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,render(){},
    purchaseStepWorkspace:async()=>({id:serverCompany}),
    callRun:async()=>{sent++;return await result;},verb:()=> 'Move the order',mark:async()=>{watch++;},noteMove:async()=>{notes++;},
    refresh:async()=>{refreshed++;}};
  const ui=vm.runInNewContext(section('  async function approve(offer)','\n  }\n')+'\n  }'+
    section('  async function readMove','  async function noteMove')+
    section('  function captureBeaconApprovalScope','  function reconcileBeaconCard')+
    '\n({approve,readMove})',ctx);
  return {d,st,offer,ui,S,server(c){serverCompany=c;},counts:()=>[sent,watch,notes,refreshed]};
}

test('story approval and saved-read move never watch or note partial, pending, unknown, replay, or sent-not-recorded',async()=>{
  for(const [r,state] of [
    [{ok:true,status:200,out:{...done.out,status:'partial',outcome:'partial',records:2,changed_records:1,
      message:'1 of 2 changed. The rest are not yours to change in SILO.'}},'partial'],
    [{ok:true,status:200,out:{ok:true,action_id:id,status:'running'}},'unconfirmed'],
    [{ok:true,status:200,out:{ok:true,action_id:id,status:'done',replayed:true}},'replayed'],
    [sentNotRecorded,'sent_not_recorded']
  ]) {
    const t=otherSurface(r);
    await t.ui.approve(t.offer);await t.ui.readMove(t.st,act);
    assert.deepEqual([t.d.state,t.st.act.state],[state,state]);
    assert.deepEqual(t.counts(),[2,0,0,0]);
    await t.ui.approve(t.offer);await t.ui.readMove(t.st,act);
    assert.deepEqual(t.counts(),[2,0,0,0]);
  }
  const t=otherSurface(done);
  await t.ui.approve(t.offer);await t.ui.readMove(t.st,act);
  assert.deepEqual([t.d.state,t.st.act.state],['done','done']);
  assert.deepEqual(t.counts(),[2,1,1,2]);
});

test('story and saved-read approval omit receipt/watch/note after UI or server workspace drift',async()=>{
  for(const [run,change] of [
    [(t)=>t.ui.approve(t.offer),t=>{t.S.company={id:'another'};}],
    [(t)=>t.ui.readMove(t.st,act),t=>t.server('another')]
  ]) {
    let resolve;
    const t=otherSurface(new Promise(r=>{resolve=r;}));
    const p=run(t);
    for(let i=0;!t.counts()[0]&&i<40;i++)await Promise.resolve();
    assert.equal(t.counts()[0],1);
    change(t);resolve(done);await p;
    assert.deepEqual(t.counts(),[1,0,0,0]);
    assert.notEqual(t.d.state,'done');
    assert.notEqual(t.st.act?.state,'done');
  }
});
