import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
import test from 'node:test';
let source=await readFile(new URL('../../supabase/functions/quickbooks-report/index.ts',import.meta.url),'utf8');
source=stripTypeScriptTypes(source.replace(/import \{ createClient \} from 'https:[^']+';/,'').replace("import { checkMfaSession } from './mfa-gate.mjs';",'').replace("import { checkIntegrationToken } from './integration-gate.mjs';",''),{mode:'strip'});
async function call(connection_id,{withoutActiveCompanyConnection=false,gates={can_manage_journal_entries:true,is_exec_or_owner:false},body={report_name:'TrialBalance',params:{end_date:'2026-08-31'}}}={}){let handler;const requests=[],writes=[],asked=[];
 const records={profiles:[{id:'user',active_company_id:'company',is_active:true}],entity_memberships:[{user_id:'user',entity_id:'company',role:'member'}],quickbooks_connections:[
  {id:'inactive',company_entity_id:'company',realm_id:'inactive-realm',is_active:false},
  {id:'first',company_entity_id:'company',realm_id:'first-realm',is_active:true},
  {id:'selected',company_entity_id:'company',realm_id:'selected-realm',is_active:true},
  {id:'foreign',company_entity_id:'other-company',realm_id:'foreign-realm',is_active:true},
 ].filter(r=>!withoutActiveCompanyConnection||!['first','selected'].includes(r.id)).map(r=>({...r,environment:'sandbox',access_token:'synthetic',token_expires_at:'2099-01-01'}))};
 const db={auth:{getUser:async()=>({data:{user:{id:'user'}}})},from(table){let filters=[];let insert;return {select(){return this},eq(k,v){filters.push([k,v]);return this},limit(){return this},insert(v){writes.push(v);insert=v;return this},single(){return this},maybeSingle(){return this},then(resolve){const row=insert?{id:'run',fetched_at:'2026-09-12'}:(records[table]||[]).find(r=>filters.every(([k,v])=>r[k]===v));return Promise.resolve({data:row||null,error:null}).then(resolve);}};}};
 vm.runInNewContext(source,{checkMfaSession:async()=>({ok:true}),checkIntegrationToken:()=>({ok:true}),createClient:(_url,_key,options)=>options?{rpc:async(name)=>{asked.push([name,options.global.headers.Authorization]);return gates[name]==='error'?{data:null,error:{message:'down'}}:{data:gates[name],error:null};}}:db,Deno:{env:{get:()=>''},serve:fn=>handler=fn},Response,Request,URLSearchParams,Date,console,fetch:async(url,opts)=>{requests.push({url,method:opts?.method||'GET'});return new Response(JSON.stringify({Header:{ReportName:'TrialBalance'},Rows:{Row:[]}}),{status:200});}});
 const response=await handler(new Request('https://synthetic.test',{method:'POST',headers:{Authorization:'Bearer synthetic'},body:JSON.stringify({connection_id,...body})}));
 return {status:response.status,body:await response.json(),requests,writes,asked};
}
test('selected QBO connection reaches the actual read-only report fetch and stored provenance',async()=>{const r=await call('selected');assert.equal(r.status,200,JSON.stringify(r.body));assert.ok(r.requests[0].url.includes('/company/selected-realm/reports/TrialBalance'));assert.equal(r.requests[0].method,'GET');assert.equal(r.writes[0].connection_id,'selected');});
test('foreign and inactive connections never reach QBO',async()=>{for(const id of ['foreign','inactive']){const r=await call(id);assert.equal(r.status,404);assert.equal(r.requests.length,0);}});

test('legacy request without connection_id skips inactive connections and uses an active company connection',async()=>{
 const r=await call(undefined);
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.requests.length,1);
 assert.ok(r.requests[0].url.includes('/company/first-realm/reports/TrialBalance'));
 assert.equal(r.requests[0].method,'GET');assert.equal(r.writes[0].connection_id,'first');
});
test('legacy request without an active company connection fails before QBO even when another company is connected',async()=>{
 const r=await call(undefined,{withoutActiveCompanyConnection:true});
 assert.equal(r.status,404);assert.equal(r.requests.length,0);assert.equal(r.writes.length,0);
});

// Saved QuickBooks reports are read by finance, executives and owners (20261223230000).
// The function fetches with the service role, so it has to ask as the caller.
test('a member outside finance is refused before QuickBooks, for a report and for one journal entry',async()=>{
 for(const body of [{report_name:'ProfitAndLoss'},{journal_entry_id:'42'}]){
  const r=await call('selected',{body,gates:{can_manage_journal_entries:false,is_exec_or_owner:false}});
  assert.equal(r.status,403);assert.equal(r.requests.length,0);assert.equal(r.writes.length,0);
  assert.deepEqual(r.asked.map(a=>a[1]),['Bearer synthetic','Bearer synthetic'],'asked as the caller, not the service role');
 }
});
test('an executive outside finance may read; a check that fails to answer refuses',async()=>{
 assert.equal((await call('selected',{gates:{can_manage_journal_entries:false,is_exec_or_owner:true}})).status,200);
 const down=await call('selected',{gates:{can_manage_journal_entries:'error',is_exec_or_owner:false}});
 assert.equal(down.status,503);assert.equal(down.requests.length,0);
});
