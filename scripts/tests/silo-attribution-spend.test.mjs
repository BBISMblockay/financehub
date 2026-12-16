import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSpend,summarizeSpend,knownSpend,spendTotal,spendNote,mapChannelSources,inferChannelSources,keepEvidenced,inferredPlatformKey} from '../../v2/silo-attribution-spend.js';
const company='00000000-0000-0000-0000-000000000001',period={start:'2026-09-01',end:'2026-09-30',currency:'USD'};
const win=(job_type,startDate,endDate)=>({job_type,window:{startDate,endDate}});
const allJobs=['meta_ads_kpis','google_ads_kpis','tiktok_ads_kpis','redo_marketing'];
const fullWindows=allJobs.map(j=>win(j,'2026-08-31','2026-10-01'));
const attemptedAll=Object.fromEntries(allJobs.map(j=>[j,true]));
// What an admin sees: one connection per platform in use.
const admin={ads:[{id:'m',platform:'meta_ads'},{id:'g',platform:'google_ads'}],redo:[{id:'r'}]};

test('spend sums per channel; a fully synced source with no rows is $0',()=>{
  const out=summarizeSpend({kpi:[{platform:'meta_ads',day_date:'2026-09-01',spend:'100.10'},{platform:'meta_ads',day_date:'2026-09-30',spend:200.2},{platform:'google_ads',day_date:'2026-09-02',spend:'5'}],
    redo:Array.from({length:1000},()=>({channel:'SMS',day_date:'2026-09-03',spend:0.0075,spend_currency:'USD'})),windows:fullWindows,attempted:attemptedAll,connections:admin},period);
  assert.equal(out.get('Meta Ads').cents,30030);assert.equal(out.get('Google Ads').cents,500);
  assert.equal(out.get('Redo SMS').cents,750,'fractional sending costs sum before rounding');
  assert.equal(out.get('TikTok Ads').cents,0);assert.equal(out.get('TikTok Ads').status,'complete');
  const t=spendTotal(out);assert.equal(t.cents,31280);assert.equal(t.complete,true);
});
test('a later row does not prove the period was synced: history before the first sync is unknown, not $0',()=>{
  // Redo connected Oct 1: its only completed window starts after September.
  const out=summarizeSpend({redo:[],windows:[...allJobs.filter(j=>j!=='redo_marketing').map(j=>win(j,'2026-09-01','2026-09-30')),win('redo_marketing','2026-10-01','2026-10-10')],attempted:attemptedAll,connections:admin},period);
  for(const c of ['Redo Email','Redo SMS']){assert.equal(out.get(c).status,'unknown');assert.equal(out.get(c).cents,null);assert.match(spendNote(out.get(c)),/this period hasn't synced/);}
  const t=spendTotal(out);assert.equal(t.complete,false);assert.deepEqual(t.gaps.map(g=>g.channel),['Redo Email','Redo SMS']);
});
test('a window covering part of the period is partial: subtotal kept, total not complete',()=>{
  const out=summarizeSpend({kpi:[{platform:'meta_ads',day_date:'2026-09-02',spend:100}],windows:[win('meta_ads_kpis','2026-08-20','2026-09-15'),...allJobs.slice(1).map(j=>win(j,'2026-09-01','2026-09-30'))],attempted:attemptedAll,connections:admin},period);
  const meta=out.get('Meta Ads');assert.equal(meta.status,'partial');assert.equal(meta.cents,10000);assert.equal(meta.covered,15);assert.match(spendNote(meta),/Synced 15 of 30 days/);
  const t=spendTotal(out);assert.equal(t.complete,false);assert.equal(t.anyKnown,true);assert.equal(t.cents,10000);
});
test('windows join: two runs that together cover the period make it complete',()=>{
  const out=summarizeSpend({windows:[win('meta_ads_kpis','2026-09-01','2026-09-14'),win('meta_ads_kpis','2026-09-15','2026-09-30')],attempted:attemptedAll,connections:admin},period);
  assert.equal(out.get('Meta Ads').status,'complete');assert.equal(out.get('Google Ads').status,'unknown');
});
test('all sources connected but none synced for the period: spend is unknown, not $0',()=>{
  const t=spendTotal(summarizeSpend({windows:[],attempted:attemptedAll,connections:admin},period));
  assert.equal(t.anyKnown,false);assert.equal(t.complete,false);assert.equal(t.gaps.length,5);
});
test('a source with no connection, run or rows is untracked and does not block the total',()=>{
  const out=summarizeSpend({windows:allJobs.filter(j=>j!=='tiktok_ads_kpis').map(j=>win(j,'2026-09-01','2026-09-30')),attempted:{...attemptedAll,tiktok_ads_kpis:false},connections:admin},period);
  assert.equal(out.get('TikTok Ads').status,'none');assert.equal(out.get('TikTok Ads').cents,null);assert.equal(spendTotal(out).complete,true);
  // A failed run alone still means connected: no rows is then unknown, never untracked.
  assert.equal(summarizeSpend({windows:[],attempted:{tiktok_ads_kpis:true},connections:admin},period).get('TikTok Ads').status,'unknown');
});
test('more than one connection cannot be confirmed from company-level windows',()=>{
  const fresh={platform:'meta_ads',day_date:'2026-09-02',spend:5,connection_id:'a'};
  const viaRows=summarizeSpend({kpi:[fresh,{...fresh,connection_id:'b'}],windows:fullWindows,attempted:attemptedAll,connections:admin},period).get('Meta Ads');
  assert.equal(viaRows.status,'unverified');assert.equal(viaRows.cents,1000);assert.match(spendNote(viaRows),/2 connected accounts/);
  // A stale second connection with no rows is still seen when the connection list is readable.
  const viaList=summarizeSpend({kpi:[fresh],windows:fullWindows,attempted:attemptedAll,connections:{ads:[{id:'a',platform:'meta_ads'},{id:'b',platform:'meta_ads'}]}},period);
  assert.equal(viaList.get('Meta Ads').status,'unverified');assert.equal(spendTotal(viaList).complete,false);
});
test('a non-admin cannot see the connection list, so coverage fails closed: no return',()=>{
  // Meta has accounts A and B; only A has rows and a full window. RLS hides both
  // connection rows from a non-admin, which must not read as "one connection".
  const a={platform:'meta_ads',day_date:'2026-09-02',spend:5,connection_id:'a'};
  for(const connections of [{ads:null,redo:null},undefined]){
    const out=summarizeSpend({kpi:[a],windows:fullWindows,attempted:attemptedAll,connections},period);
    const meta=out.get('Meta Ads');assert.equal(meta.status,'unverified');assert.equal(meta.cents,500);assert.match(spendNote(meta),/Only admins can confirm this spend is complete/);
    const t=spendTotal(out);assert.equal(t.complete,false);assert.equal(t.anyKnown,true);
  }
  // The same data seen by an admin with both accounts listed is also unverified; with one, complete.
  assert.equal(summarizeSpend({kpi:[a],windows:fullWindows,attempted:attemptedAll,connections:{...admin,ads:[{id:'a',platform:'meta_ads'},{id:'b',platform:'meta_ads'}]}},period).get('Meta Ads').status,'unverified');
  assert.equal(summarizeSpend({kpi:[a],windows:fullWindows,attempted:attemptedAll,connections:{...admin,ads:[{id:'a',platform:'meta_ads'}]}},period).get('Meta Ads').status,'complete');
});
test('currency: ad spend needs a USD store; Redo rows in another currency are excluded',()=>{
  const raw={kpi:[{platform:'meta_ads',day_date:'2026-09-01',spend:10}],redo:[{channel:'EMAIL',day_date:'2026-09-01',spend:2,spend_currency:'CAD'},{channel:'EMAIL',day_date:'2026-09-01',spend:1,spend_currency:'USD'}],windows:fullWindows,attempted:attemptedAll,connections:admin};
  const cad=summarizeSpend(raw,{...period,currency:'CAD'});
  assert.equal(cad.get('Meta Ads').status,'currency');assert.equal(cad.get('Meta Ads').cents,null);
  assert.equal(cad.get('Redo Email').cents,200);assert.equal(cad.get('Redo Email').excluded,1);
  const usd=summarizeSpend(raw,period);assert.equal(usd.get('Redo Email').cents,100);assert.match(spendNote(usd.get('Redo Email')),/1 rows in another currency left out/);
  assert.ok(!knownSpend(cad).some(s=>s.channel==='Meta Ads'));
});
test('invalid or out-of-period rows fail instead of skewing spend',()=>{
  assert.throws(()=>summarizeSpend({kpi:[{platform:'meta_ads',day_date:'2026-09-01',spend:'abc'}],windows:fullWindows},period),/Invalid spend/);
  assert.throws(()=>summarizeSpend({kpi:[{platform:'meta_ads',day_date:'2026-10-01',spend:1}],windows:fullWindows},period),/outside/);
});

// Minimal PostgREST-shaped mock: every builder is thenable; range() pages; limit() ends.
function mockDb({fail=false,cap=400,redoTotal=1500,windows=fullWindows,isAdmin=true,channel=null}={}){
  const calls=[];
  const db={calls,rpc:async name=>(calls.push({rpc:name}),name==='is_admin_user'?(isAdmin==='error'?{data:null,error:{message:'rpc failed'}}:{data:isAdmin,error:null}):{data:null,error:{message:'unexpected rpc'}}),from(table){const q={table,eq:{},filters:[],range:null};const rows=()=>table==='redo_marketing_daily'?Array.from({length:redoTotal},()=>({channel:'SMS',day_date:'2026-09-02',spend:1,spend_currency:'USD',connection_id:'r'})):table==='sync_jobs'?windows:[];
    const chain={select(cols){q.cols=cols;return chain;},eq(k,v){q.eq[k]=v;return chain;},in(){return chain;},gte(k,v){q.filters.push(['gte',k,v]);return chain;},lte(k,v){q.filters.push(['lte',k,v]);return chain;},order(){return chain;},
      limit(){calls.push(q);return Promise.resolve({data:table==='sync_jobs'?[{id:1}]:[],error:null});},
      range(a,b){q.range=[a,b];calls.push(q);if(fail&&table==='redo_marketing_daily')return Promise.resolve({data:null,error:Error('denied')});
        // The server caps pages below the 1,000 asked for.
        const all=rows(),n=Math.max(0,Math.min(cap,b-a+1,all.length-a));return Promise.resolve({data:all.slice(a,a+n),error:null,count:all.length});},
      then(resolve){calls.push(q);resolve(table==='shopify_channel_map'?(channel||{data:[],error:null}):table==='ad_platform_connections'?{data:[{id:'m',platform:'meta_ads'}],error:null}:table==='redo_connections'?{data:[{id:'r'}],error:null}:table==='klaviyo_connections'?{data:[{id:'k'}],error:null}:{data:[],error:null});}};
    return chain;}};
  return db;
}
test('loader scopes every query to the company, pages past a server cap, reads completed windows and surfaces errors',async()=>{
  const db=mockDb(),raw=await loadSpend(db,company,'2026-09-01','2026-09-30');
  assert.equal(raw.redo.length,1500);assert.deepEqual(db.calls.filter(c=>c.table==='redo_marketing_daily'&&c.range).map(c=>c.range[0]),[0,400,800,1200]);
  assert.ok(db.calls.length>0&&db.calls.filter(c=>c.table).every(c=>c.eq.company_entity_id===company));
  const jobs=db.calls.find(c=>c.table==='sync_jobs'&&c.range);
  assert.equal(jobs.eq.status,'success');assert.deepEqual(jobs.filters,[['lte','result->window->>startDate','2026-09-30'],['gte','result->window->>endDate','2026-09-01']]);
  assert.deepEqual(raw.connections,{ads:[{id:'m',platform:'meta_ads'}],redo:[{id:'r'}],klaviyo:[{id:'k'}]});
  // Campaign SMS cost is read for the completeness check: campaigns only, SMS
  // only, and every window that OVERLAPS the period (not only ones inside it).
  const camp=db.calls.find(c=>c.table==='klaviyo_message_performance'&&c.range);
  assert.ok(camp,'campaign sending cost is read');
  assert.equal(camp.eq.kind,'campaign');assert.equal(camp.eq.channel,'sms');
  assert.deepEqual(camp.filters,[['lte','timeframe_start','2026-09-30T23:59:59Z'],['gte','timeframe_end','2026-09-01T00:00:00Z']]);
  // A non-admin's (RLS-empty) connection read is never trusted, or even made.
  const viewer=mockDb({isAdmin:false}),seen=await loadSpend(viewer,company,'2026-09-01','2026-09-30');
  assert.deepEqual(seen.connections,{ads:null,redo:null,klaviyo:null});assert.ok(!viewer.calls.some(c=>/connections$/.test(c.table||'')));
  assert.equal(summarizeSpend(seen,period).get('Redo SMS').status,'unverified');
  // If the admin check itself fails, the list is unknown too: fail closed.
  assert.deepEqual((await loadSpend(mockDb({isAdmin:'error'}),company,'2026-09-01','2026-09-30')).connections,{ads:null,redo:null,klaviyo:null});
  const out=summarizeSpend(raw,period);assert.equal(out.get('Redo SMS').cents,150000);assert.equal(out.get('Redo SMS').status,'complete');
  await assert.rejects(loadSpend(mockDb({fail:true}),company,'2026-09-01','2026-09-30'),/denied/);
  await assert.rejects(loadSpend(mockDb(),'not-a-company','2026-09-01','2026-09-30'),/Invalid/);
  await assert.rejects(loadSpend(mockDb(),company,'2026-09-30','2026-09-01'),/Invalid/);
});
test('a row count that moves or a read that stops short fails instead of undercounting',async()=>{
  const db=(pagesOut)=>({rpc:async()=>({data:true,error:null}),from(table){const chain={select(){return chain;},eq(){return chain;},in(){return chain;},gte(){return chain;},lte(){return chain;},order(){return chain;},
    limit:()=>Promise.resolve({data:[],error:null}),then(resolve){resolve({data:[],error:null});},range(a){const r=table==='redo_marketing_daily'?pagesOut(a):{data:[],count:0};return Promise.resolve({error:null,...r});}};return chain;}});
  const row={channel:'SMS',day_date:'2026-09-02',spend:1,spend_currency:'USD'};
  await assert.rejects(loadSpend(db(a=>({data:Array(400).fill(row),count:a?900:800})),company,'2026-09-01','2026-09-30'),/changed while loading/);
  await assert.rejects(loadSpend(db(a=>({data:a?[]:Array(400).fill(row),count:800})),company,'2026-09-01','2026-09-30'),/ended early/);
  await assert.rejects(loadSpend(db(()=>({data:[row],count:undefined})),company,'2026-09-01','2026-09-30'),/Unexpected/);
});

// ── Klaviyo: a second vendor's sending cost, with no currency of its own ────
const klaviyoWindows=[...fullWindows,win('klaviyo','2026-08-31','2026-10-01')];
const klaviyoAttempted={...attemptedAll,klaviyo:true};
const klaviyoAdmin={...admin,klaviyo:[{id:'k'}]};
test("Klaviyo SMS sending cost counts, in USD by Klaviyo's own definition",()=>{
  const out=summarizeSpend({klaviyo:[
    {channel:'sms',day_date:'2026-09-02',text_message_spend:'12.34',connection_id:'k'},
    {channel:'sms',day_date:'2026-09-03',text_message_spend:0.0075,connection_id:'k'},
    // Klaviyo charges for email by plan, not per send: an email row carries no
    // sending cost and must not be counted as a zero-cost SMS day.
    {channel:'email',day_date:'2026-09-04',text_message_spend:null,connection_id:'k'},
  ],windows:klaviyoWindows,attempted:klaviyoAttempted,connections:klaviyoAdmin},period);
  const k=out.get('Klaviyo SMS (flows)');
  assert.equal(k.status,'complete');
  assert.equal(k.cents,1235,'fractional sending costs sum before rounding');
  assert.equal(k.kind,'Sending cost','not ad spend: it never belongs in MER or ROAS');
  // Klaviyo's Reporting API defines text_message_spend as USD, so there is
  // nothing to caveat: it is not an assumption any more.
  assert.equal(spendNote(k),'','USD is stated by Klaviyo, so the figure carries no "assumed" caveat');
  assert.ok(!out.has('Klaviyo Email'),'Klaviyo charges for email by plan, so there is no email cost row');
});
test("a store on another currency gets no Klaviyo figure, because Klaviyo reports none",()=>{
  const out=summarizeSpend({klaviyo:[{channel:'sms',day_date:'2026-09-02',text_message_spend:50,connection_id:'k'}],
    windows:klaviyoWindows,attempted:klaviyoAttempted,connections:klaviyoAdmin},{...period,currency:'CAD'});
  const k=out.get('Klaviyo SMS (flows)');
  assert.equal(k.status,'currency');assert.equal(k.cents,null);
  assert.match(spendNote(k),/Can't confirm the currency/);
});
test("Klaviyo with nothing connected is not tracked, and does not make the total incomplete",()=>{
  const out=summarizeSpend({kpi:[{platform:'meta_ads',day_date:'2026-09-01',spend:10}],
    windows:fullWindows,attempted:attemptedAll,connections:admin},period);
  assert.equal(out.get('Klaviyo SMS (flows)').status,'none');
  assert.equal(out.get('Klaviyo SMS (flows)').cents,null);
  assert.equal(spendTotal(out).complete,true,'a vendor nobody uses cannot hold the total open');
});

// ── What this source cannot cost ───────────────────────────────────────────
// Two ways a synced Klaviyo period can still be missing money, both of which
// previously read as a COMPLETE total and so as a trustworthy denominator.
test("campaign sending cost is not daily, so its existence keeps the flow source from reading complete",()=>{
  // A real case: paid SMS campaigns, no flows at all. Flow rows: none.
  const out=summarizeSpend({kpi:[{platform:'meta_ads',day_date:'2026-09-01',spend:100}],klaviyo:[],
    klaviyoCampaign:[{kind:'campaign',channel:'sms',timeframe_start:'2026-09-01T00:00:00Z',timeframe_end:'2026-09-30T00:00:00Z',text_message_spend:75,connection_id:'k'}],
    windows:klaviyoWindows,attempted:klaviyoAttempted,connections:klaviyoAdmin},period);
  const k=out.get('Klaviyo SMS (flows)');
  assert.notEqual(k.status,'complete','a complete $0 here would overstate return');
  assert.equal(k.status,'incomplete');
  assert.equal(k.uncostedRows,1);
  assert.match(spendNote(k),/campaign cost rows not included/);
  assert.match(spendNote(k),/per measurement window/);
  const t=spendTotal(out);
  assert.equal(t.complete,false,'the marketing-spend denominator cannot be certified');
  assert.deepEqual(t.gaps.map(g=>g.channel),['Klaviyo SMS (flows)']);
  // A campaign that genuinely cost nothing hides nothing, so it holds nothing open.
  const free=summarizeSpend({klaviyo:[],klaviyoCampaign:[{kind:'campaign',channel:'sms',timeframe_start:'2026-09-01T00:00:00Z',timeframe_end:'2026-09-30T00:00:00Z',text_message_spend:0,connection_id:'k'}],
    windows:klaviyoWindows,attempted:klaviyoAttempted,connections:klaviyoAdmin},period);
  assert.equal(free.get('Klaviyo SMS (flows)').status,'complete');
  // A campaign row reporting NO cost is unknown cost, not free.
  const silent=summarizeSpend({klaviyo:[],klaviyoCampaign:[{kind:'campaign',channel:'sms',timeframe_start:'2026-09-01T00:00:00Z',timeframe_end:'2026-09-30T00:00:00Z',text_message_spend:null,connection_id:'k'}],
    windows:klaviyoWindows,attempted:klaviyoAttempted,connections:klaviyoAdmin},period);
  assert.equal(silent.get('Klaviyo SMS (flows)').status,'incomplete');
});
test("an unreported sending cost stays unreported: null is not a free send",()=>{
  // Klaviyo leaves text_message_spend null on a contracted plan and before its
  // supported date. Number(null) is 0 and finite, which is how it used to pass.
  const nulls=summarizeSpend({klaviyo:[{channel:'sms',day_date:'2026-09-02',text_message_spend:null,recipients:5000,connection_id:'k'}],
    windows:klaviyoWindows,attempted:klaviyoAttempted,connections:klaviyoAdmin},period);
  const only=nulls.get('Klaviyo SMS (flows)');
  assert.equal(only.status,'incomplete','5,000 texts of unknown cost is not $0 of cost');
  assert.equal(only.cents,0,'nothing known to add');
  assert.equal(only.unreported,1);
  assert.match(spendNote(only),/1 rows report no cost/);
  assert.equal(spendTotal(nulls).complete,false);
  // Mixed known and null understates, so it cannot read complete either.
  const mixed=summarizeSpend({klaviyo:[
    {channel:'sms',day_date:'2026-09-02',text_message_spend:10,connection_id:'k'},
    {channel:'sms',day_date:'2026-09-03',text_message_spend:null,connection_id:'k'},
  ],windows:klaviyoWindows,attempted:klaviyoAttempted,connections:klaviyoAdmin},period);
  const m=mixed.get('Klaviyo SMS (flows)');
  assert.equal(m.status,'incomplete');assert.equal(m.cents,1000,'the known part is still shown');
  assert.equal(m.unreported,1);
  // An email row carries no SMS cost by design and is filtered out before this,
  // so it must not be counted as an unreported SMS cost.
  const email=summarizeSpend({klaviyo:[
    {channel:'sms',day_date:'2026-09-02',text_message_spend:10,connection_id:'k'},
    {channel:'email',day_date:'2026-09-02',text_message_spend:null,connection_id:'k'},
  ],windows:klaviyoWindows,attempted:klaviyoAttempted,connections:klaviyoAdmin},period);
  assert.equal(email.get('Klaviyo SMS (flows)').status,'complete');
  assert.equal(email.get('Klaviyo SMS (flows)').unreported,0);
});

// A company can set its own ad spend beside its own commerce channel.
//
// This is the Amazon case and nothing about it names Amazon: a row in
// shopify_channel_map says "this channel's revenue is what this platform's
// spend buys", and the source takes the company's own label, which is also the
// name the model credits those orders to -- so spend and revenue meet on the
// page without a lookup.
test('a channel linked to an ad platform gets its own spend source, once', () => {
  const rows=[
    {source_name:'amazon',display_name:'Amazon',ad_platform:'amazon_ads'},
    {source_name:'amazon-us',display_name:'Amazon',ad_platform:'amazon_ads'},
    {source_name:'web',display_name:'Online Store',ad_platform:null},
    // Already a SPEND_SOURCES platform: counted once, against the channel it
    // is already set beside, never twice.
    {source_name:'tiktok',display_name:'TikTok Shop',ad_platform:'tiktok_ads'},
  ];
  const mappedSources=mapChannelSources(rows);
  assert.deepEqual(mappedSources.map(s=>[s.channel,s.key,s.job]),[['Amazon','amazon_ads','amazon_ads_kpis']]);

  // The scorecard joins spend to revenue by exact channel name, and the model
  // credits revenue under credit_name. A mapped source that took display_name
  // would put a company's marketplace revenue and that marketplace's ad spend
  // in two different rows, and the return -- the only reason this source
  // exists -- could not be computed.
  assert.deepEqual(
    mapChannelSources([{source_name:'amazon',display_name:'Amazon Marketplace',credit_name:'Amazon',ad_platform:'amazon_ads'}]).map(s=>s.channel),
    ['Amazon'],
    'a mapped spend source is named by credit_name, the name revenue is credited under');
  assert.deepEqual(
    mapChannelSources([{source_name:'amazon',display_name:'Amazon Marketplace',ad_platform:'amazon_ads'}]).map(s=>s.channel),
    ['Amazon Marketplace'],
    'and falls back to display_name when no credit name is set');

  const period={start:'2026-09-01',end:'2026-09-02',currency:'USD'};
  const windows=[{job_type:'amazon_ads_kpis',window:{startDate:'2026-09-01',endDate:'2026-09-02'}}];
  const spend=summarizeSpend({
    kpi:[
      {platform:'amazon_ads',day_date:'2026-09-01',spend:100,connection_id:'a'},
      {platform:'amazon_ads',day_date:'2026-09-02',spend:50.25,connection_id:'a'},
    ],
    windows,mappedSources,attempted:{amazon_ads_kpis:true},
    connections:{ads:[{id:'a',platform:'amazon_ads'}],redo:[],klaviyo:[]},
  },period);
  const amazon=spend.get('Amazon');
  assert.equal(amazon.cents,15025);
  assert.equal(amazon.status,'complete');
  // And it has not been added to any storefront-attributed channel.
  assert.equal(spend.get('Meta Ads').cents,null);
  assert.equal(spend.get('TikTok Ads').cents,null);
});

// The channel -> ad platform link is read from a column that arrives in a
// migration queued minutes behind the static deploy, and Postgres refuses a
// select that merely NAMES a missing column. That read must therefore never be
// what empties the spend panel: no link read means no extra spend source,
// which is exactly the behaviour before this column existed.
test('a channel-map read that fails leaves the rest of the spend panel intact',async()=>{
  const broken=await loadSpend(mockDb({channel:{data:null,error:{message:'column shopify_channel_map.ad_platform does not exist'}}}),company,'2026-09-01','2026-09-30');
  assert.deepEqual(broken.mappedSources,[],'no extra source is invented from a failed read');
  assert.equal(broken.redo.length,1500,'and every other read still landed');
  const out=summarizeSpend(broken,period);
  assert.equal(out.get('Redo SMS').cents,150000);
  assert.equal(out.get('Meta Ads').status,'complete');
  // A readable link still produces its source, so the fallback is not a
  // permanent "never read the map".
  const live=await loadSpend(mockDb({channel:{data:[{source_name:'amazon',display_name:'Amazon',ad_platform:'amazon_ads'}],error:null}}),company,'2026-09-01','2026-09-30');
  assert.deepEqual(live.mappedSources.map(s=>s.key),['amazon_ads']);
});

// ── A link nobody set by hand ──────────────────────────────────────────────
//
// Nothing in SILO writes shopify_channel_map.ad_platform, so until a company
// edits that column directly its marketplace ad spend appears NOWHERE on this
// page: not beside storefront revenue (where it would be dishonest) and not
// beside its own channel (where no link says it belongs). Measured on
// production 2026-12-04: Amazon Ads connected, 138 days of spend in
// marketing_kpis_daily, two Amazon commerce channels, zero ad_platform links,
// and no Amazon row in the spend panel.
//
// The inference closes that gap without naming a company or a marketplace: the
// first word of the channel's OWN label proposes a platform key, and evidence
// decides. Mutations confirmed to fail these tests:
//   * infer for storefront channels too        -> Online Store proposes a platform
//   * let an inferred key beat an explicit one -> the company's own link is overridden
//   * infer a SPEND_SOURCES platform           -> TikTok/Meta spend counted twice
//   * keep a candidate with no evidence        -> "Faire Ads, not connected" rows
test('a marketplace channel with no hand-set link still gets its ad spend, by name',()=>{
  const links=[
    {source_name:'amazon',display_name:'Amazon',credit_name:'Amazon',commerce_channel:true,ad_platform:null},
    {source_name:'amazon-us',display_name:'Amazon',credit_name:'Amazon',commerce_channel:true,ad_platform:null},
    {source_name:'faire',display_name:'Faire (Wholesale)',credit_name:'Faire Wholesale',commerce_channel:true,ad_platform:null},
    // Storefront traffic: the attribution model already divides the ad
    // platforms into it, so a spend source here would double-count.
    {source_name:'web',display_name:'Online Store',commerce_channel:false,ad_platform:null},
    // Already counted against storefront revenue by SPEND_SOURCES.
    {source_name:'tiktok',display_name:'TikTok Shop',credit_name:'TikTok Shop',commerce_channel:true,ad_platform:null},
    {source_name:'2329312',display_name:'Instagram / Facebook',credit_name:'Meta Shop',commerce_channel:true,ad_platform:null},
    // A Shopify app id and a two-letter label name no platform.
    {source_name:'3890849',display_name:'3890849',commerce_channel:true,ad_platform:null},
  ];
  const proposed=inferChannelSources(links,mapChannelSources(links));
  assert.deepEqual(proposed.map(s=>s.key),['amazon_ads','faire_ads'],
    'one per channel name, never a platform already set beside storefront revenue');
  assert.equal(proposed[0].channel,'Amazon','named by credit_name, so spend meets revenue in one row');
  assert.ok(proposed.every(s=>s.inferred===true&&s.commerceChannel===true));

  // Evidence, not the guess, is what survives: Amazon has rows, Faire answers
  // to nothing and is dropped rather than shown as an unconnected channel.
  const kpi=[{platform:'amazon_ads',day_date:'2026-09-01',spend:100,connection_id:'a'}];
  const kept=keepEvidenced(proposed,{kpi,adConnections:[{id:'a',platform:'amazon_ads'}],attempted:{}});
  assert.deepEqual(kept.map(s=>s.key),['amazon_ads']);
  // A connection or a sync run is evidence too, so a connected account with no
  // rows yet still shows as "connected, not synced" rather than vanishing.
  assert.deepEqual(keepEvidenced(proposed,{kpi:[],adConnections:[{id:'a',platform:'amazon_ads'}],attempted:{}}).map(s=>s.key),['amazon_ads']);
  assert.deepEqual(keepEvidenced(proposed,{kpi:[],adConnections:null,attempted:{amazon_ads_kpis:true}}).map(s=>s.key),['amazon_ads']);
  assert.deepEqual(keepEvidenced(proposed,{kpi:[],adConnections:null,attempted:{}}),[]);

  // And it adds up on the page, under the channel's own name.
  const p={start:'2026-09-01',end:'2026-09-02',currency:'USD'};
  const out=summarizeSpend({
    kpi:[...kpi,{platform:'amazon_ads',day_date:'2026-09-02',spend:'50.25',connection_id:'a'}],
    windows:[{job_type:'amazon_ads_kpis',window:{startDate:'2026-09-01',endDate:'2026-09-02'}}],
    mappedSources:kept,attempted:{amazon_ads_kpis:true},
    connections:{ads:[{id:'a',platform:'amazon_ads'}],redo:[],klaviyo:[]},
  },p);
  assert.equal(out.get('Amazon').cents,15025);
  assert.equal(out.get('Amazon').status,'complete');
  assert.equal(spendNote(out.get('Amazon')),'Matched to this sales channel by name',
    'an inferred link is never silent');
  // Storefront platforms are untouched by it.
  assert.equal(out.get('Meta Ads').cents,null);
  assert.equal(out.get('TikTok Ads').cents,null);
});

test("a company's own link always beats the guess",()=>{
  const links=[{source_name:'amazon',display_name:'Amazon',credit_name:'Amazon',commerce_channel:true,ad_platform:'google_ads'}];
  const mapped=mapChannelSources(links);
  assert.deepEqual(mapped.map(s=>s.key),[],'google_ads is already a storefront source, so the link adds nothing');
  assert.deepEqual(inferChannelSources(links,mapped),[],'and a row that HAS a link is never guessed at');
  const own=[{source_name:'amazon',display_name:'Amazon',credit_name:'Amazon',commerce_channel:true,ad_platform:'amzn_ads'}];
  assert.deepEqual(mapChannelSources(own).map(s=>s.key),['amzn_ads']);
  assert.deepEqual(inferChannelSources(own,mapChannelSources(own)).map(s=>s.key),[],'no second Amazon source');
});

test('the loader asks for the flag the inference depends on',async()=>{
  // PostgREST returns ONLY the selected fields. The first version of this
  // feature left commerce_channel out of the select, so every live row read as
  // "not a commerce channel" and the inference was dead on production while
  // every mocked test passed -- the mock hands over whatever the fixture holds.
  const db=mockDb();await loadSpend(db,company,'2026-09-01','2026-09-30');
  const cols=db.calls.find(c=>c.table==='shopify_channel_map').cols.split(',');
  for(const col of ['source_name','display_name','credit_name','ad_platform','commerce_channel']){
    assert.ok(cols.includes(col),`the channel map read must select ${col}`);
  }
});

test('an inferred link is disclosed even when the row has a gap to report',()=>{
  const p={start:'2026-09-01',end:'2026-09-10',currency:'USD'};
  const src=inferChannelSources([{source_name:'amazon',credit_name:'Amazon',commerce_channel:true,ad_platform:null}],[]);
  // Partly synced.
  const partial=summarizeSpend({kpi:[{platform:'amazon_ads',day_date:'2026-09-01',spend:10,connection_id:'a'}],
    windows:[{job_type:'amazon_ads_kpis',window:{startDate:'2026-09-01',endDate:'2026-09-05'}}],
    mappedSources:src,attempted:{amazon_ads_kpis:true},connections:{ads:[{id:'a',platform:'amazon_ads'}],redo:[],klaviyo:[]}},p).get('Amazon');
  assert.equal(partial.status,'partial');
  assert.match(spendNote(partial),/Synced 5 of 10 days/);
  assert.match(spendNote(partial),/Matched to this sales channel by name/,'a gap must not hide that the link was guessed');
  // Connected, nothing synced for the period.
  const unknown=summarizeSpend({kpi:[],windows:[],mappedSources:src,attempted:{amazon_ads_kpis:true},
    connections:{ads:[{id:'a',platform:'amazon_ads'}],redo:[],klaviyo:[]}},p).get('Amazon');
  assert.equal(unknown.status,'unknown');
  assert.match(spendNote(unknown),/this period hasn't synced · Matched to this sales channel by name/);
  // A source nobody guessed at still reads exactly as it did before.
  assert.equal(spendNote({status:'unknown'}),"Connected, but this period hasn't synced");
});

test('the loader proposes, reads and keeps the inferred source end to end',async()=>{
  const channel={data:[
    {source_name:'amazon',display_name:'Amazon',credit_name:'Amazon',commerce_channel:true,ad_platform:null},
    {source_name:'web',display_name:'Online Store',commerce_channel:false,ad_platform:null},
  ],error:null};
  const raw=await loadSpend(mockDb({channel}),company,'2026-09-01','2026-09-30');
  assert.deepEqual(raw.mappedSources.map(s=>[s.channel,s.key]),[['Amazon','amazon_ads']]);
  // A channel-map read that fails still invents nothing.
  const broken=await loadSpend(mockDb({channel:{data:null,error:{message:'nope'}}}),company,'2026-09-01','2026-09-30');
  assert.deepEqual(broken.mappedSources,[]);
});

// Blake, 2026-12-15, on the live page: "attribution page in 'Channels' missing snapchat ads
// logo". Snapchat Ads had been a spend source since 2026-12-14 and platformMark() had never
// heard of it, so the row drew the bullet fallback. Two ways that happens and both are checked
// here: a platform the mark does not name, and a mark naming a symbol the sprite does not hold
// -- a <use href> pointing at a missing id renders NOTHING and raises no error, so only reading
// the sprite catches it.
test('every spend platform has a logo, and every logo names a symbol the sprite holds',async()=>{
  const {platformMark,SPRITE,MARKS}=await import('../../v2/silo-attribution-visuals.js');
  const {readFile}=await import('node:fs/promises');
  // The sprite is found the way the BROWSER finds it -- by resolving the href platformMark
  // itself emits, relative to v2/. Hard-coding the path here would leave this test green while
  // every logo 404s, which is the silent failure it exists to stop. (There is a second copy of
  // this sprite under assets/landing-v2/, referenced by index.html, so the path matters.)
  const href=SPRITE.split('#')[0].split('?')[0];
  const sprite=await readFile(new URL(`../../v2/${href}`,import.meta.url),'utf8');
  const {SPEND_SOURCES}=await import('../../v2/silo-attribution-spend.js');
  // Every id the mark can emit must exist in the sprite. The ids come from MARKS, the mapping
  // itself -- scraping this module's SOURCE for quoted strings failed open: an id carrying an
  // underscore or a capital (snapchat_ads is the repo's own spelling elsewhere) matched no
  // pattern, was never checked, and the cell went blank with the suite green.
  const ids=MARKS.map(([,id])=>id);
  assert.ok(ids.includes('snapchat-ads'),'platformMark should know Snapchat');
  for(const id of ids){
    assert.ok(sprite.includes(`id="icon-${id}"`),`sprite is missing icon-${id}`);
  }
  // And MARKS must be what the mark EMITS, not a list sitting beside it.
  for(const [re,id] of MARKS){
    const sample=re.source.replace(/^\^/,'')+' sample';
    assert.match(platformMark(sample),new RegExp(`#icon-${id}\\b`),`${sample} should wear icon-${id}`);
  }
  // And the set of spend platforms with NO mark is pinned, not merely allowed. Adding a
  // platform to SPEND_SOURCES then has to either map a logo or name itself here with a
  // reason -- which is the step that was skipped when Snapchat Ads was added. A channel a
  // COMPANY maps itself (a marketplace in shopify_channel_map) is not in SPEND_SOURCES and
  // keeps the bullet on purpose: SILO ships no artwork for a name it has never seen.
  const noMark=['Klaviyo SMS (flows)']; // no Klaviyo artwork anywhere in the repo yet.
  const unmarked=SPEND_SOURCES.map(s=>s.channel).filter(c=>!/<use href=/.test(platformMark(c)));
  assert.deepEqual([...new Set(unmarked)].sort(),noMark.sort(),'a spend platform gained or lost its logo');
  // A new symbol with a stale cache key is a BLANK cell, not a bullet: the browser resolves the
  // new id against the sprite it already holds. So the key has to move with the artwork.
  assert.match(SPRITE,/\?v=\d{8}/,'the sprite href needs a cache key');
});
