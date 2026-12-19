import test from 'node:test';
import assert from 'node:assert/strict';
import {cancellable,hasOpenSibling} from '../cancel-branch-ci.mjs';
const scope={branch:'feature',defaultBranch:'main',repo:'owner/repo',repoId:9,pr:3,headSha:'a'.repeat(40),closedAt:'2026-12-18T10:00:00Z',selfRunId:7};
const repo={id:9,full_name:'owner/repo'}, head={ref:'feature',sha:scope.headSha,repo:{id:9}};
const pr={number:3,head,base:{ref:'main',repo:{id:9}}};
const exact={id:1,head_branch:'feature',head_sha:scope.headSha,repository:repo,head_repository:repo,path:'.github/workflows/v2-inventory-tests.yml',event:'pull_request',status:'queued',created_at:'2026-12-18T09:00:00Z',pull_requests:[pr]};
test('exact closed PR, repo, commit, event and test workflow or no cancellation',()=>{
 assert.deepEqual(cancellable([exact],scope).map(r=>r.id),[1]);
 for(const patch of [{path:'.github/workflows/deploy.yml',name:'v2 page tests'},{path:undefined},{head_repository:{id:10}},{repository:{id:10}},{head_branch:'main'},{head_sha:'b'.repeat(40)},{pull_requests:undefined},{pull_requests:[{...pr,number:4}]},{pull_requests:[pr,{...pr,number:4}]},{pull_requests:[{...pr,base:{...pr.base,ref:'staging'}}]},{created_at:'2026-12-19T09:00:00Z'},{id:7},{id:'1/cancel'},{status:'completed'}]) assert.deepEqual(cancellable([{...exact,...patch}],scope),[]);
 for(const event of ['push','pull_request_target','merge_group','workflow_dispatch','repository_dispatch','schedule']) assert.deepEqual(cancellable([{...exact,event}],scope),[]);
 assert.deepEqual(cancellable([exact],{...scope,pr:null}),[]);
 assert.deepEqual(cancellable([exact],{...scope,defaultBranch:'feature'}),[]);
});
test('a closed PR empties pull_requests, and the run is still cancelled',()=>{
 // GitHub drops the association the moment the PR closes, which is the only
 // moment this runs. Requiring an entry made the job cancel nothing, ever.
 assert.deepEqual(cancellable([{...exact,pull_requests:[]}],scope).map(r=>r.id),[1]);
 // Without the association the remaining checks have to carry it alone.
 for(const patch of [{head_sha:'b'.repeat(40)},{head_branch:'main'},{repository:{id:10}},{head_repository:{id:10}},{event:'push'},{path:'.github/workflows/deploy.yml'},{created_at:'2026-12-19T09:00:00Z'},{status:'completed'}])
  assert.deepEqual(cancellable([{...exact,...patch,pull_requests:[]}],scope),[]);
});
test('open PR check protects same-head reuse and a reopened closing PR; malformed is refused',()=>{
 assert.equal(hasOpenSibling([],scope),false);
 for(const number of [3,4]) assert.equal(hasOpenSibling([{number,state:'open',head}],scope),true);
 assert.throws(()=>hasOpenSibling({message:'error'},scope),/authoritative/);
 assert.throws(()=>hasOpenSibling([{number:4,state:'open'}],scope),/Malformed/);
});
