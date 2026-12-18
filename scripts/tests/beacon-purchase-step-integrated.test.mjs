import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPurchaseStepReview } from '../../v2/beacon-purchase-step-review.mjs';

const source = readFileSync(new URL('../../v2/today-canvas.js', import.meta.url), 'utf8');
const actions = source.slice(source.indexOf('  // Bind the exact PO'), source.indexOf('  async function mark(entry'));
const receipt = source.slice(source.indexOf('  function captureBeaconApprovalScope'), source.indexOf('  function reconcileBeaconCard'));
const actionIdPattern = source.match(/^  var BEACON_ACTION_ID = .*;$/m)?.[0];
assert.ok(receipt && actionIdPattern, 'the production receipt and scope helpers must be present');
const compiled = new Function('S','callRun','render','loadModule','mark','refresh','verb',
  actionIdPattern + '\n' + receipt + '\n' + actions.replace("import('./beacon-purchase-step-review.mjs')", 'loadModule()') + 'return {prepare,approve};');
const company = 'b3edb49b-a8ef-4bf6-860a-fd8738efbc49';
const id = 'f6642ca0-f67d-46e9-8643-d0c64e4cff70';
const cardId = 'b9cbc0a5-6d8c-4645-801c-4b5ae5135a74';
const offer = { key:'set_po_status|PO-200',cap:{capability:'set_po_status',target_table:'po_headers'},
  rec:{key:'PO-200',type:'po'},entry:{ rows:[] } };

function setup({ ambiguous = false } = {}) {
  const calls = [], lookups = [], events = [];
  let workspace = company;
  let table;
  const S = { company:{id:company}, userId:'actor', preview:true, drafts:{}, cards:{}, db:{
    auth:{ getSession:async()=>({data:{session:{user:{id:'actor'}}}}) },
    from(t) { table=t; return this; }, select() { return this; },
    eq(key,value) { lookups.push([table,key,value]); return this; },
    async maybeSingle() { return table === 'profiles' ? {data:{active_company_id:workspace}} :
      ambiguous ? {error:{message:'multiple rows'}} : {data:{id}}; }
  } };
  const callRun = async (body) => {
    calls.push(body);
    if (body.action_id) return {ok:true,out:{ok:true,action_id:cardId,status:'done',outcome:'ok',records:1,changed_records:1,per_record:[{record:'PO-200',value:'In Transit',changed:true}]}};
    return {ok:true,out:body.inputs.value ? {ok:true,action:{id:cardId,kind:'record_write',capability:'set_po_status',
      value:body.inputs.value,records:[{ record:'PO-200' }]}} :
      {ok:true,capability:'set_po_status',target:id,what:'PO-200',
        needs_input:[{key:'value',kind:'choice',choices:[{value:'In Transit'}]}]}};
  };
  const f = compiled(S,callRun,()=>{},async()=>({createPurchaseStepReview}),async()=>events.push('watch'),
    async()=>events.push('refresh'),()=> 'Move');
  return { ...f, S,calls,lookups,events, moveWorkspace(){workspace=id;} };
}
test('Beacon prepares only exact current PO, renders a native card and approves through normal button path', async () => {
  const f=setup();
  await f.prepare(offer);
  assert.equal(f.S.drafts[offer.key].state,'needs');
  assert.deepEqual(f.lookups.filter(x=>x[0]==='po_headers'), [['po_headers','company_entity_id',company],['po_headers','po_name','PO-200']]);
  await f.prepare(offer,{value:'In Transit'});
  assert.equal(f.S.drafts[offer.key].state,'ready');
  assert.equal(f.S.drafts[offer.key].action.id,cardId);
  assert.ok(f.calls.every(body=>body.mode==='draft_native_record' && body.expected_company===company && body.target===id));
  await f.approve(offer);
  assert.deepEqual(f.calls[2],{action_id:cardId});
  assert.deepEqual(f.events,['watch','refresh']);
  assert.equal(f.S.drafts[offer.key].state,'done');
  assert.match(f.S.drafts[offer.key].message,/Changed PO-200 to In Transit/);
  assert.match(source,/box\.appendChild\(draftSheet\(dr\.action\)\);/);
  assert.match(source,/isPurchaseStep\(offer\)\)\) p\.setAttribute\('data-explicit-confirmation'/);
});
test('Ambiguous exact name refuses without raising any card', async () => {
  const f=setup({ambiguous:true});
  await f.prepare(offer);
  assert.equal(f.S.drafts[offer.key].state,'failed');
  assert.deepEqual(f.calls,[]);
});
test('Workspace switch after a proposed card prevents the old card from running', async () => {
  const f=setup();
  await f.prepare(offer);
  await f.prepare(offer,{value:'In Transit'});
  f.moveWorkspace();
  await f.approve(offer);
  assert.equal(f.S.drafts[offer.key].state,'unconfirmed');
  assert.equal(f.calls.length,2);
  assert.deepEqual(f.events,[]);
});
