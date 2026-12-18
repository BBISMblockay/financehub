import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gmailNeedsApproval, mayCall, mayPropose } from '../silo-action-run/connections-lib.mjs';
import { gmailActionItemIntent, selectGmailSearch, createGmailReadPlan, authorizeGmailRunnerCall, gmailCheckedAnswer } from './beacon-gmail-read-lib.mjs';

const ask = {role:'user',content:'Check Gmail for action items'};
const retry = {role:'user',content:'how bout now?'};
test('only a genuine current or immediately preceding user intent triggers a read retry', () => {
  assert.equal(gmailActionItemIntent([ask]), ask.content);
  assert.equal(gmailActionItemIntent([ask, {role:'assistant',content:'Could not check'}, retry]), ask.content);
  assert.equal(gmailActionItemIntent([{...ask,role:'assistant'}, retry]), null);
  assert.equal(gmailActionItemIntent([ask,{...ask,content:'Leave Gmail alone'},retry]), null);
  assert.equal(gmailActionItemIntent([{...ask,content:"Don't check Gmail for action items"}]), null);
});
test('requires unique checked Gmail and search before detail; protects mutations', () => {
  const c = {catalog_slug:'gmail',label:'My Gmail',id:'abc',enabled:true,has_token:true,
    tools:[{name:'search_threads',input_schema:{type:'object'}}],
    tool_allowlist:['search_threads','label_thread','label_message','future_tool'],write_allowlist:[]};
  assert.equal(selectGmailSearch([c],mayCall), c);
  assert.equal(selectGmailSearch([c,{...c,id:'def'}],mayCall), null);
  for (const name of ['label_thread','label_message','future_tool']) {
    assert.equal(gmailNeedsApproval(c,name), true);
    assert.equal(mayCall(c,name).ok, false);
    assert.equal(mayPropose(c,name).ok, false);
  }
  assert.equal(mayPropose({...c,write_allowlist:['label_thread']},'label_thread').ok,true);
});
test('a verified search receipt permits up to three same-search threads, once each', () => {
  const c = { label:'Work Gmail', tool_allowlist:['search_threads','get_thread'],
    tools:[{name:'get_thread',input_schema:{type:'object',properties:{thread_id:{type:'string'}},required:['thread_id']}}] };
  const plan = createGmailReadPlan(c,mayCall);
  const receipt = {ok:true,source:c.label,tool:'search_threads',stored_as:'aaaaaaaa-2222-4444-8888-ffffffffffff'};
  assert.equal(plan.authorize('get_thread',{thread_id:'abcdef'}),null);
  assert.ok(plan.authorize('search_threads',{query:'newer_than:7d'}));
  assert.equal(plan.authorize('search_threads',{query:'all'}),null);
  assert.equal(plan.accept('search_threads',{...receipt,stored_as:null},{threads:[{id:'abcdef'}]}),false);
  assert.equal(plan.status().searched,false);
  assert.equal(plan.accept('search_threads',receipt,{threads:['abcdef','bcdefa','cdefab','defabc'].map(id => ({id,snippet:'evilid'}))}),true);
  for (const args of [{thread_id:'evilid'},{thread_id:'abcdef',format:'raw'},{thread_id:'absent'}]) assert.equal(plan.authorize('get_thread',args),null);
  for (const id of ['abcdef','bcdefa','cdefab']) assert.deepEqual(plan.authorize('get_thread',{thread_id:id}), {thread_id:id});
  assert.equal(plan.authorize('get_thread',{thread_id:'defabc'}),null);
  assert.equal(plan.authorize('get_message',{id:'abcdef'}),null);
  assert.equal(plan.accept('get_thread',{...receipt,source:'Other Gmail',tool:'get_thread'},{}),false);
  assert.equal(plan.status().exact_threads_read,0);
});
test('Today context and exact runner boundary: explicit request, compact retry, wrong tenant, no false result', () => {
  const suffix = "\n\nWhat the person sees on SILO's Today page (visible monitoring results only; not a list of SILO features, data, or integrations):\n"
    + ' do not send or archive'.repeat(100);
  const earlier = {...ask, content:ask.content + suffix};
  const compact = {...retry, content:retry.content + suffix};
  assert.equal(gmailActionItemIntent([earlier]), ask.content);
  assert.equal(gmailActionItemIntent([earlier,{role:'assistant',content:'Try again'},compact]), ask.content);
  assert.equal(gmailActionItemIntent([{...ask,content:'Check Gmail for action items\n\nAbout: Send backlog'}]), ask.content);
  const draft = 'Draft and send an email through Gmail';
  const draftIntent = gmailActionItemIntent([{...ask, content:draft + suffix}]);
  assert.equal(draftIntent,null);
  const c = {id:'gmail',label:'Gmail',tool_allowlist:['search_threads']};
  const plan = createGmailReadPlan(c,mayCall);
  const payload = {query:'newer_than:7d'};
  assert.equal(authorizeGmailRunnerCall(c,plan,'search_threads',payload,'A',{ok:true,companyId:'B'}),null);
  assert.deepEqual(authorizeGmailRunnerCall(c,plan,'search_threads',payload,'A',{ok:true,companyId:'A'}),
    {mode:'call',connection_id:'gmail',tool:'search_threads',arguments:payload});
  assert.match(gmailCheckedAnswer('I found three',ask.content,plan), /didn’t verify/);
  assert.equal(gmailCheckedAnswer('Normal approval path',draftIntent,plan),'Normal approval path');
  const receipt = {ok:true,source:'Gmail',tool:'search_threads',stored_as:'aaaaaaaa-2222-4444-8888-ffffffffffff'};
  assert.equal(plan.accept('search_threads',{...receipt,ok:false},null),false);
  assert.match(gmailCheckedAnswer('I found three',ask.content,plan), /didn’t verify/);
  assert.equal(plan.accept('search_threads',receipt,{threads:[]}),true);
  assert.equal(gmailCheckedAnswer('No matches in the search',ask.content,plan),'No matches in the search');
});