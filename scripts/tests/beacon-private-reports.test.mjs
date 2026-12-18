import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewedReport, saveReviewedReport, renameReviewedReport, listOwnPrivateReports, mountPrivateReportRename, mountPrivateReportSave } from '../../v2/beacon-private-reports.mjs';

const id = (end) => '11111111-1111-4111-8111-11111111111' + end;
const report = { id:id(3), company_entity_id:id(1), created_by:id(2), visibility:'private', title:'Last 7 days' };
const answer = { q:'Show the last 7 days', res:{ answer:'Two rows', queries:['failed nonsense', 'select 1'],good:[1] } };
function fake(rows = [], on = () => {}) {
  const calls = [];
  let company=id(1);
  const db = { auth: { getUser: async () => ({data:{user:{id:id(2)}}}) }, from(table) {
    let filters=[], insert, update;
    const matched = (row) => filters.every(([k,v]) => row[k] === v);
    const settle = () => {
      if (table === 'profiles') return [{active_company_id:company, is_active:true}];
      assert.equal(table,'silo_chat_saved_reports');
      if (insert) { calls.push(['insert',insert]); rows.push(insert); on('insert', () => { company=id(4); }); return [insert]; }
      if (update) { calls.push(['update',update,filters]); const affected=rows.filter(matched); affected.forEach(r=>Object.assign(r,update)); on('update', () => { company=id(4); }); return affected; }
      const result = rows.filter(row=>row.company_entity_id===company && row.created_by===id(2) && matched(row));
      on('read', () => { company=id(4); }); return result;
    };
    const q = { select:()=>q, eq:(key,value)=>(filters.push([key,value]),q),
      insert:(value)=>(insert=value,q), update:(value)=>(update=value,q), limit:async()=>({data:settle()}),
      maybeSingle:async()=>({data:settle()[0]||null}), single:async()=>({data:settle()[0]||null}) };
    return q;
  }};
  return { context:{db,companyId:id(1),userId:id(2)},calls, switchWorkspace:(value)=>{company=value;} };
}
test('report draft keeps verified separate datasets and native adjustable date parameters', () => {
  const dateHelper = { forAutoSave:(queries)=> {
    assert.deepEqual(queries,['select 1']);
    return {plan:{queries:['select :from'],parameters:[{key:'from',default:'yesterday'}]}};
  }};
  assert.deepEqual(reviewedReport(answer,'Sales',dateHelper).queries_run,['select :from']);
  assert.equal(reviewedReport(answer,'Sales',dateHelper).parameters[0].default,'yesterday');
  const multiple = {...answer,res:{...answer.res,queries:['select 1','failed','select 2'],good:[2,0,0]}};
  assert.deepEqual(reviewedReport(multiple,'Sales',{forAutoSave: () => ({plan:{queries:['select only_one'],parameters:[]}})}).queries_run, ['select 1','select 2']);
  assert.deepEqual(reviewedReport(multiple,'Sales',{forAutoSave: () => ({plan:{queries:['select :first','select :second'],parameters:[]}})}).queries_run, ['select :first','select :second']);
  assert.throws(()=>reviewedReport({ ...answer,res:{...answer.res,good:[]} },'Sales'), /completed data query/);
});
test('explicitly saves one private report; exact retry reuses the receipt; workspace switch refuses', async () => {
  const {context,calls,switchWorkspace}=fake();
  const requestId=id(3);
  await assert.rejects(saveReviewedReport(context,answer,{title:'Sales',requestId}), /Review/);
  assert.equal(calls.length,0);
  const quoted = { title:'Sales',requestId,reviewed:true };
  assert.deepEqual(await saveReviewedReport(context,answer,quoted),{id:requestId,title:'Sales',repeated:false});
  assert.equal((await saveReviewedReport(context,answer,quoted)).repeated,true);
  await assert.rejects(saveReviewedReport(context,answer,{...quoted,title:'Other'}), /different report/);
  switchWorkspace(id(4));
  await assert.rejects(saveReviewedReport(context,answer,{...quoted,requestId:id(5)}), /workspace changed/);
  assert.equal(calls.length,1);
  assert.equal(calls[0][1].visibility,'private');
  assert.equal(calls[0][1].company_entity_id,id(1));
});
test('rename only edits its exact selected own private report and refuses a stale different title', async () => {
  const {context,calls}=fake([{...report},{...report,id:id(4),created_by:id(5)},{...report,id:id(6),visibility:'company'}]);
  assert.deepEqual((await listOwnPrivateReports(context,'Last 7 days')).map(x=>x.id),[report.id]);
  const change={report,next:'Rolling sales',reviewed:true};
  await assert.rejects(renameReviewedReport(context,{...change,reviewed:false}), /Review/);
  await assert.rejects(renameReviewedReport(context,{...change,report:{...report,visibility:'company'}}), /Review/);
  assert.equal(calls.length,0);
  assert.deepEqual(await renameReviewedReport(context,change),{id:report.id,title:'Rolling sales',repeated:false});
  assert.equal((await renameReviewedReport(context,change)).repeated,true);
  await assert.rejects(renameReviewedReport(context,{...change,next:'Different change'}), /changed since/);
  assert.deepEqual(calls[0], ['update',{title:'Rolling sales'},[['id',report.id],['company_entity_id',id(1)],['created_by',id(2)],['visibility','private'],['title','Last 7 days']]]);
});

test('stale workspace discards already-read private rows; does not reveal old receipt after an in-flight write', async () => {
  const lookup=fake([{...report}],(event,switchWorkspace)=>{ if (event==='read') switchWorkspace(); });
  await assert.rejects(listOwnPrivateReports(lookup.context,report.title), e=>/workspace changed/i.test(e.message)&&!e.message.includes(report.title));
  const save=fake([],(event,switchWorkspace)=>{ if (event==='insert') switchWorkspace(); });
  await assert.rejects(saveReviewedReport(save.context,answer,{title:'Secret report',requestId:report.id,reviewed:true}),
    e=>/workspace changed/i.test(e.message)&&!e.message.includes('Secret report'));
  const rename=fake([{...report}],(event,switchWorkspace)=>{ if (event==='update') switchWorkspace(); });
  await assert.rejects(renameReviewedReport(rename.context,{report,next:'Secret title',reviewed:true}),
    e=>/workspace changed/i.test(e.message)&&!e.message.includes('Secret title'));
});
test('lost save or rename response is reconciled in the same scope, not retried under a new id', async () => {
  const save=fake([],(event)=>{ if (event==='insert') throw Error('transport reset'); });
  const received=await saveReviewedReport(save.context,answer,{title:'Sales',requestId:report.id,reviewed:true});
  assert.equal(received.repeated,true);
  assert.equal(save.calls.filter(([verb])=>verb==='insert').length,1);
  const rename=fake([{...report}],(event)=>{ if (event==='update') throw Error('transport reset'); });
  const result=await renameReviewedReport(rename.context,{report,next:'Rolling sales',reviewed:true});
  assert.deepEqual(result,{id:report.id,title:'Rolling sales',repeated:true});
  assert.equal(rename.calls.filter(([verb])=>verb==='update').length,1);
});

test('mount replaces the opening placeholder and a stale view never paints source data', () => {
  const doc = {createElement(tag) { return {tag,children:[],appendChild(n){this.children.push(n);},
    setAttribute(){},addEventListener(){}}; }};
  const container = () => ({ownerDocument:doc,children:[{textContent:'Opening private report review…'}],
    appendChild(n){this.children.push(n);},replaceChildren(){this.children=[];}});
  const saving=container();
  mountPrivateReportSave(saving, {}, {answer});
  assert.equal(saving.children[0].textContent,'Save a private report');
  assert.ok(saving.children.some(x=>x.tag==='details'));
  const renaming=container();
  mountPrivateReportRename(renaming,{}, {});
  assert.equal(renaming.children[0].textContent,'Rename a private report');
  const stale=container();
  mountPrivateReportSave(stale,{isCurrent:()=>false},{answer});
  assert.deepEqual(stale.children,[]);
});
