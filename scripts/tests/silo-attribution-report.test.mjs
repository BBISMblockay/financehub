import assert from 'node:assert/strict';
import {summarize,journeyFlow,escapeHtml,platformMark,loadRows,dayLedgerQuery} from '../../v2/silo-attribution-report.js';
import {trendChart} from '../../v2/silo-attribution-visuals.js';
import {channelTeamwork,findings} from '../../v2/silo-attribution-together.js';
import {multiChannelShare} from '../../v2/silo-attribution-overview-ui.js';
const controls=[{day:'2026-09-01',currency:'USD',shop_timezone:'America/Los_Angeles',net_cents:100,total_cents:120,extracted_at:'snapshot'}];
const allocation={channel:'Redo Email',window_days:30,visit_id:'r',introduced_channel:'Meta Ads',introduced_visit_id:'m',assisting_channels:['Meta Ads']};
const rows=[{...controls[0],order_id:'1',order_name:'#1',window_days:30,channel:'Redo Email',allocation,net_cents:100,total_cents:120,evidence_fetched_at:'e'}];
let result=summarize(rows,controls,30);
assert.equal(result.net,100);assert.equal(result.channels.find(c=>c.channel==='Meta Ads').net_cents,0);assert.equal(result.channels.find(c=>c.channel==='Meta Ads').assisted_orders,1);
assert.throws(()=>summarize([...rows,...rows],controls,30),/Duplicate/);
assert.throws(()=>summarize(rows,controls,7),/Mixed/);
assert.throws(()=>summarize(rows,[{...controls[0],net_cents:101}],30),/reconciliation/);
assert.throws(()=>summarize(rows,[{...controls[0],extracted_at:'new'}],30),/reconciliation/);
assert.throws(()=>summarize(rows,[],30),/No published/);
result=summarize([...rows,{...rows[0],day:'2026-09-02',net_cents:-100,total_cents:-120}],[...controls,{...controls[0],day:'2026-09-02',net_cents:-100,total_cents:-120}],30);
assert.equal(result.net,0);assert.equal(result.orders.length,1);assert.equal(result.orders[0].net_cents,0);
assert.equal(escapeHtml('<img onerror="x">'),'&lt;img onerror=&quot;x&quot;&gt;');
assert.ok(platformMark('Meta Ads').includes('#icon-meta'));assert.ok(platformMark('Unknown').includes('attr-fallback'));
const visit=(id,source,medium,time)=>({id,occurredAt:time,utmParameters:{source,medium,campaign:'<script>bad</script>'}});
const m=visit('m','facebook','paid','2026-09-01T08:00:00Z'),r=visit('r','redo','email','2026-09-01T09:00:00Z');
const e={order:{name:'#1',createdAt:'2026-09-01T10:00:00Z',customerJourneySummary:{firstVisit:m,lastVisit:r,moments:{nodes:[m,r]}}}};
const flow=journeyFlow(e,allocation,'America/Los_Angeles','USD',100);
assert.ok(flow.includes('<ol'));assert.ok(!flow.includes('<table'));assert.ok(flow.indexOf('Meta Ads')<flow.indexOf('Redo Email'));assert.ok(flow.includes('Credited touch'));assert.ok(flow.includes('Introducing touch'));assert.ok(!flow.includes('<script>bad'));
const calls=[];
const tenant='00000000-0000-0000-0000-000000000001',store='00000000-0000-0000-0000-000000000002';
const db={rpc(name,args){assert.equal(name,'chat_run_readonly_query');assert.ok(args.query.includes(tenant)&&args.query.includes(store));return Promise.resolve({data:[{chunk:0,rows}],error:null});},from(table){const q={table,filters:[]};const chain={select(){return chain;},eq(k,v){q.filters.push([k,v]);return chain;},gte(){return chain;},lte(){return chain;},order(){return chain;},range(){return chain;},then(resolve){calls.push(q);resolve({data:table==='shopify_attribution_days'?controls:rows,error:null});}};return chain;}};
assert.equal((await loadRows(db,tenant,store,'2026-09-01','2026-09-01',30)).net,100);
assert.ok(calls.every(q=>q.filters.some(([k,v])=>k==='company_entity_id'&&v===tenant)&&q.filters.some(([k,v])=>k==='connection_id'&&v===store)));
await assert.rejects(loadRows(db,tenant,store,'2026-09-01','2026-09-02',30),/not been backfilled/);
console.log('Attribution report: reconciliation, overlaps, reversals, escaped flow and tenant-scoped loader passed');
const old=visit('old','facebook','paid','2026-07-23T10:00:00Z');
const partial={order:{name:'#partial',createdAt:'2026-09-01T10:00:00Z',customerJourneySummary:{firstVisit:old,lastVisit:old,moments:{nodes:[old]}}}};
assert.ok(journeyFlow(partial,null,'UTC','USD',100,7).includes('Outside selected window'));
assert.ok(!journeyFlow(partial,null,'UTC','USD',100,60).includes('Outside selected window'));
const fallback={...allocation,channel:'Google Ads',assignment:'first_touch_fallback',visit_id:'',campaign:'<script>landing</script>',source:'google',medium:'paid'};
const missing={order:{name:'#fallback',createdAt:'2026-09-01T10:00:00Z',customerJourneySummary:null},raw:{landing_path:'/caps'}};
const fallbackFlow=journeyFlow(missing,fallback,'UTC','USD',100,30);
assert.ok(fallbackFlow.includes('Credited first-touch fallback'));assert.ok(fallbackFlow.includes('visit time unavailable'));// The landing evidence is a line, not a nested disclosure inside a dialog (2026-12-07).
assert.ok(fallbackFlow.includes('attr-evidence'));assert.ok(/google[^<]*\u00b7[^<]*paid/.test(fallbackFlow));assert.ok(!fallbackFlow.includes('<details'));assert.ok(!fallbackFlow.includes('<script>landing'));
assert.ok(journeyFlow({order:{name:'#old',createdAt:null,customerJourneySummary:null}},null,'UTC','USD',-100,7).includes('Purchase time unavailable'));
const visual=trendChart(summarize(rows,controls,30));
assert.ok(visual.includes('Daily Shopify net sales'));assert.ok(!visual.includes('NaN'));
const negative=summarize([{...rows[0],net_cents:-100,total_cents:-120}],[{...controls[0],net_cents:-100,total_cents:-120}],30);
const snapshot=JSON.stringify(negative);
assert.ok(!trendChart(negative).includes('NaN'));assert.ok(trendChart(negative).includes('-$1'));assert.equal(JSON.stringify(negative),snapshot);
assert.ok(!trendChart({...negative,reconciliation:[{...negative.reconciliation[0],day:'<script>bad</script>'}]}).includes('<script>bad'));
// Teamwork rows: last-click credit and roles come from the published allocation.
const usd=n=>'$'+(n/100).toFixed(0);
const team=channelTeamwork(summarize(rows,controls,30),null,null);
const meta=team.find(r=>r.channel==='Meta Ads'),redo=team.find(r=>r.channel==='Redo Email');
assert.deepEqual([meta.net_cents,meta.started,meta.assisted,meta.closed,meta.touched_net],[0,1,0,0,100],'an introducer is not also counted as an assist');
assert.deepEqual([redo.net_cents,redo.closed,redo.closed_after_other,redo.shared_cents,redo.roas],[100,1,1,null,null]);
// Evidence gaps are never headlined as a channel; spend without credit is called out, not hidden.
const gapReport={orders:[{order_id:'9',channel:'Unattributed',net_cents:900,allocation:{introduced_channel:null}},{order_id:'1',channel:'Redo Email',net_cents:100,allocation:{introduced_channel:'Meta Ads',assisting_channels:[]}}],net:1000};
const spend=new Map([['Google Ads',{channel:'Google Ads',cents:5000,status:'complete'}]]);
const gapRows=channelTeamwork(gapReport,null,spend),gapFindings=findings(gapReport,gapRows,null,usd);
assert.equal(gapRows.at(-1).channel,'Unattributed');assert.equal(gapRows[0].channel,'Google Ads');
assert.ok(gapFindings.every(f=>!f.title.startsWith('Unattributed')));
assert.ok(gapFindings.some(f=>f.title==='Meta Ads starts more sales than it gets credit for'));
assert.ok(gapFindings.some(f=>f.title==='Redo Email mostly finishes what others start'&&f.text.includes('100% of its 1 order was started')&&f.text.includes('Meta Ads')));
assert.ok(gapFindings.some(f=>f.title==='Google Ads spent $50 with no sales'));
// An evidence gap can carry an observed introducer; it still never "closes" or headlines.
const introGap={...gapReport,orders:[...Array.from({length:3},(_,i)=>({order_id:'g'+i,channel:'Pending',net_cents:10,allocation:{introduced_channel:'Meta Ads',assisting_channels:[]}})),...gapReport.orders]};
const introRows=channelTeamwork(introGap,null,null);
assert.equal(introRows.find(r=>r.channel==='Pending').closed,0);assert.equal(introRows.find(r=>r.channel==='Meta Ads').started,4);
assert.ok(findings(introGap,introRows,null,usd).every(f=>!/^(Pending|Unattributed)/.test(f.title)));
// Return needs complete spend: partial or unverified spend shows the amount but no return.
for(const status of ['partial','unverified']){
  const r=channelTeamwork(gapReport,null,new Map([['Redo Email',{channel:'Redo Email',cents:50,status}]])).find(x=>x.channel==='Redo Email');
  assert.equal(r.spend.cents,50);assert.equal(r.roas,null,status+' spend has no return');
}
assert.equal(channelTeamwork(gapReport,null,new Map([['Redo Email',{channel:'Redo Email',cents:50,status:'complete'}]])).find(x=>x.channel==='Redo Email').roas,2);
// The headline divides by all orders: 90 Unattributed + 10 multi-channel is 10%, not 100%.
const mixed={orders:[...Array.from({length:90},(_,i)=>({order_id:'u'+i,channel:'Unattributed',net_cents:1,allocation:{}})),...Array.from({length:10},(_,i)=>({order_id:'m'+i,channel:'Google Ads',net_cents:1,allocation:{introduced_channel:'Meta Ads',assisting_channels:[]}}))]};
assert.deepEqual(multiChannelShare(mixed),{any:10,multi:10,total:100});
console.log('Attribution report: trend, teamwork rows and findings exclude evidence gaps');

// One request per snapshot day, never a period-wide offset walk and never a keyset walk inside the
// day. Each request answers with CHUNK rows, each holding up to 2000 ledger entries as a JSON
// array, so the reporting engine's 1000-row page cap bounds a day at two million entries instead
// of 1000. Before 2026-12-02 a 8,577-order Black Friday took nine requests of a 461k-row scan
// each and the engine cancelled them at its 30s statement timeout.
const threeDays=['2026-09-01','2026-09-02','2026-09-03'].map(day=>({...controls[0],day,net_cents:1000,total_cents:1000}));
const entry=(day,i,cents)=>({order_id:String(1000000000000+i),order_name:'#'+i,channel:'Redo Email',allocation,net_cents:cents,total_cents:cents,extracted_at:'snapshot',evidence_fetched_at:'e'});
const paged=[];
const pagedDb={
  rpc(name,args){
    paged.push(args);
    assert.equal(args.p_offset,0,'a page must never be fetched by offset');
    const day=args.query.match(/day='(\d{4}-\d{2}-\d{2})'/)[1];
    if(day!=='2026-09-02')return Promise.resolve({data:[{chunk:0,rows:[{...entry(day,0,1000)}]}],error:null});
    // 2026-09-02 holds 1500 entries in two chunks, and must still arrive in ONE request.
    const all=[...Array.from({length:1000},(_,i)=>entry(day,i,1)),...Array.from({length:500},(_,i)=>entry(day,1000+i,0))];
    return Promise.resolve({data:[{chunk:0,rows:all.slice(0,1000)},{chunk:1,rows:all.slice(1000)}],error:null});
  },
  from(){const chain={select(){return chain;},eq(){return chain;},gte(){return chain;},lte(){return chain;},order(){return chain;},then(resolve){resolve({data:threeDays,error:null});}};return chain;}
};
const pagedResult=await loadRows(pagedDb,tenant,store,'2026-09-01','2026-09-03',30);
assert.equal(pagedResult.days,3);
assert.equal(pagedResult.net,3000);
assert.equal(pagedResult.orders.length,1500,'every entry of every chunk is read (the other two days reuse ids)');
assert.equal(paged.length,3,'one request per day, including the 1500-entry day');
assert.ok(paged.every(a=>!/between/.test(a.query)),'a request must ask for one day, not the period');
assert.ok(paged.every(a=>!/order_id > /.test(a.query)),'the keyset walk is gone');
// A full page of CHUNKS is the engine's cap, so the day would be silently truncated: refuse it.
const capped={
  rpc:()=>Promise.resolve({data:Array.from({length:1000},(_,c)=>({chunk:c,rows:[entry('2026-09-01',c,1)]})),error:null}),
  from(){const chain={select(){return chain;},eq(){return chain;},gte(){return chain;},lte(){return chain;},order(){return chain;},then(resolve){resolve({data:[{...controls[0],net_cents:1000,total_cents:1000}],error:null});}};return chain;}
};
await assert.rejects(loadRows(capped,tenant,store,'2026-09-01','2026-09-01',30),/row limit reached/);
// A chunk that is not an array of entries is a shape change, not something to summarise.
const malformed={
  rpc:()=>Promise.resolve({data:[{chunk:0,rows:null}],error:null}),
  from(){const chain={select(){return chain;},eq(){return chain;},gte(){return chain;},lte(){return chain;},order(){return chain;},then(resolve){resolve({data:[controls[0]],error:null});}};return chain;}
};
await assert.rejects(loadRows(malformed,tenant,store,'2026-09-01','2026-09-01',30),/Unexpected reporting result/);
console.log('Attribution report: one chunked request per day, the engine cap and the shape guard passed');
// A cancelled day is the 8s cap meeting a busy database, not a fault in the report: before
// 2026-12-15 one cancelled day out of 31 lost the whole period.
{
  const tries=[];
  const flaky={
    rpc(name,args){
      const day=args.query.match(/day='(\d{4}-\d{2}-\d{2})'/)[1];
      tries.push(day);
      if(day==='2026-09-02'&&tries.filter(d=>d==='2026-09-02').length===1)
        return Promise.resolve({data:null,error:{code:'57014',message:'canceling statement due to statement timeout'}});
      return Promise.resolve({data:[{chunk:0,rows:[entry(day,0,1000)]}],error:null});
    },
    from(){const chain={select(){return chain;},eq(){return chain;},gte(){return chain;},lte(){return chain;},order(){return chain;},then(resolve){resolve({data:threeDays,error:null});}};return chain;}
  };
  const got=await loadRows(flaky,tenant,store,'2026-09-01','2026-09-03',30);
  assert.equal(got.days,3,'all three days are reported');
  assert.equal(got.net,3000);
  assert.equal(tries.filter(d=>d==='2026-09-02').length,2,'the cancelled day is asked again');
  // And a refusal is still a refusal: repeating it only repeats it.
  const refused={
    rpc:()=>{refused.n=(refused.n||0)+1;return Promise.resolve({data:null,error:{code:'42501',message:'permission denied'}});},
    from(){const chain={select(){return chain;},eq(){return chain;},gte(){return chain;},lte(){return chain;},order(){return chain;},then(resolve){resolve({data:[controls[0]],error:null});}};return chain;}
  };
  await assert.rejects(loadRows(refused,tenant,store,'2026-09-01','2026-09-01',30),e=>e.code==='42501');
  assert.equal(refused.n,1,'asked once');
  // A day waiting in a backoff must ask the window before trying again: another day has already
  // failed the report, and firing more statements at a database that has given up only overlaps
  // the person's retry. (#1741 review cycle 1.)
  const asked=[];
  const twoDays={
    rpc(name,args){
      const day=args.query.match(/day='(\d{4}-\d{2}-\d{2})'/)[1];
      asked.push(day);
      return Promise.resolve(day==='2026-09-01'
        ? {data:null,error:{message:'permission denied'}}
        : {data:null,error:{code:'57014',message:'canceling statement due to statement timeout'}});
    },
    from(){const chain={select(){return chain;},eq(){return chain;},gte(){return chain;},lte(){return chain;},order(){return chain;},then(resolve){resolve({data:threeDays.slice(0,2),error:null});}};return chain;}
  };
  await assert.rejects(loadRows(twoDays,tenant,store,'2026-09-01','2026-09-02',30),e=>/permission denied/.test(e.message));
  assert.equal(asked.filter(d=>d==='2026-09-02').length,1,'the cancelled day asks once');
  console.log('Attribution report: a cancelled day retries, a refused one does not, and a backoff stops');
}
// THE PLAN IS THE POINT. Under RLS the policy's `(select active_company_id())` becomes a One-Time
// Filter, and a node beneath one cannot be parameterised -- so joining shopify_attribution_orders
// to the day's lateral hash-joins EVERY order row the store has (461,190 rows, 4.7s, measured on
// production 2026-12-02 as the signed-in user). Collecting the ids into a MATERIALIZED cte first
// and joining the orders BY ID is what restores the primary-key nested loop: 0.67s. Drop the
// `materialized` and Postgres inlines the cte and the hash join comes straight back, so these
// assertions are what stop the slow shape returning.
const projected=paged[0].query;
assert.ok(!/select \*/.test(projected),'the loader must name its columns');
assert.ok(!/silo_attribution_ledger_v/.test(projected),'the view join is the slow plan; read the day and the orders separately');
assert.ok(/with entries as materialized \(/.test(projected),"the day's entries must be materialised, not inlined into the orders scan");
assert.ok(/ids as materialized \(select distinct order_id from entries\)/.test(projected),'the order ids must be a materialised set so the orders side is a pkey lookup');
assert.ok(/join ids on ids\.order_id=o\.order_id/.test(projected),'the orders must be looked up BY ID');
assert.ok(/left join meta/.test(projected),"a ledger entry with no order row must survive as 'Unattributed', as the view's LEFT JOIN did");
assert.ok(/with ordinality/.test(projected)&&/\(e\.seen-1\)\/2000 as chunk/.test(projected),"chunking on the ledger array's own ordinality needs no sort");
assert.ok(!/row_number\(\)|over \(/.test(projected),'a window function here sorts the whole day');
// Every column and allocation key the page reads is asserted: drop one and this fails rather than
// the page silently losing a field.
for(const column of ['order_id','order_name','channel','net_cents','total_cents','extracted_at','evidence_fetched_at','allocation'])
  assert.ok(projected.includes(`'${column}',`),`column ${column} is read by the page and must be requested`);
for(const key of ['assignment','assisting_channels','campaign','campaign_name','channel','introduced_channel','introduced_visit_id','medium','reason','source','visit_id','window_days'])
  assert.ok(projected.includes(`'${key}'`),`allocation key ${key} is read by the page and must be requested`);
// An allocation that exists but carries none of those keys stays an empty object, so the page
// still reads the order as backfilled instead of 'Model not backfilled'.
assert.ok(/coalesce\(\(select jsonb_object_agg/.test(projected)&&projected.includes("'{}'::jsonb"),'an empty allocation must not become null');
// The day, the window and both tenant keys are this request's own arguments, and the window picks
// the allocation out of the evidence -- a report for 7 days must not read the 30-day allocation.
assert.ok(dayLedgerQuery(tenant,store,'2026-09-01',7).includes("'allocations')->'7'"));
assert.ok(dayLedgerQuery(tenant,store,'2026-09-01',7).includes(tenant)&&dayLedgerQuery(tenant,store,'2026-09-01',7).includes(store));
console.log('Attribution report: the fast plan shape, the columns and the window are locked in');

