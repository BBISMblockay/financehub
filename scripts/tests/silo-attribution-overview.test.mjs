import test from 'node:test';
import assert from 'node:assert/strict';
import {allocate,classify} from '../../v2/silo-attribution-model.js';
import {analyzeJourneys,observedJourney,splitCents,touchWeights,loadJourneyRecords,decodeJourneys,JOURNEY_BATCH} from '../../v2/silo-attribution-overview.js';
import {channelTeamwork,findings,pathRevenue} from '../../v2/silo-attribution-together.js';
const company='00000000-0000-0000-0000-000000000001',store='00000000-0000-0000-0000-000000000002';
export function fixture(){
  const sources=[['facebook','paid'],['facebook','paid'],['redo','sms'],['google','cpc'],['direct','']];
  const visits=sources.map(([source,medium],i)=>({id:'v'+i,occurredAt:`2026-09-${String(10+i).padStart(2,'0')}T10:00:00Z`,utmParameters:{source,medium}}));
  const order={id:'gid://shopify/Order/1',name:'#SYNTHETIC-1',sourceName:'web',createdAt:'2026-09-15T10:00:00Z',customerJourneySummary:{ready:true,firstVisit:visits[0],lastVisit:visits.at(-1),moments:{nodes:visits,pageInfo:{hasNextPage:false}}}};
  const allocation=allocate(order,null,null,{windowDays:30});
  const row={company_entity_id:company,connection_id:store,order_id:'1',order_name:order.name,window_days:30,allocation,channel:allocation.channel,net_cents:10001,total_cents:11003,evidence_fetched_at:'2026-09-16T00:00:00Z'};
  const record={...row,evidence:{order,own_hosts:['store.test']},fetched_at:row.evidence_fetched_at};
  const report={orders:[row],net:row.net_cents,total:row.total_cents,currency:'USD'};
  return {row,record,report};
}
test('synthetic repeated touches, medians, overlapping roles and signed cent conservation',()=>{
  const {row,record,report}=fixture(),a=analyzeJourneys(report,[record]);
  assert.deepEqual(a.paths[0].path,['Meta Ads','Redo SMS','Google Ads']);assert.equal(a.paths[0].medianMs,5*86400000);assert.equal(a.paths[0].steps[0].medianMs,2*86400000);
  assert.deepEqual(a.roles.find(r=>r.channel==='Meta Ads'),{channel:'Meta Ads',introductions:1,assists:1,closes:0});
  for(const m of Object.values(a.models)){assert.equal([...m.values()].reduce((s,c)=>s+c.net_cents,0),10001);assert.equal([...m.values()].reduce((s,c)=>s+c.total_cents,0),11003);}
  const reversed=analyzeJourneys({...report,net:-10001,total:-11003,orders:[{...row,net_cents:-10001,total_cents:-11003}]},[record]);
  for(const name of Object.keys(a.models))for(const [c,x] of a.models[name])assert.equal(reversed.models[name].get(c).net_cents,-x.net_cents);
  const rows=channelTeamwork(report,a,null);
  assert.equal(rows.reduce((t,r)=>t+r.net_cents,0),10001);assert.equal(rows.reduce((t,r)=>t+r.shared_cents,0),10001);
  assert.equal(rows.find(r=>r.channel==='Meta Ads').shared_cents,3334);assert.equal(pathRevenue(report,a.paths)[0].net_cents,10001);
  assert.ok(findings(report,rows,a,n=>String(n)).some(f=>f.key==='path'&&f.text.includes('1 order,')));assert.throws(()=>analyzeJourneys({...report,orders:[row,row]},[record]),/unique orders/);
});
test('a product scope never turns store-wide spend into "no sales"',()=>{
  // Spend is always the whole store's. Under a scope a channel can have its full spend and no
  // sales OF THE FILTERED PRODUCT, and "spent $X with no sales -- check its tracking links"
  // would blame the UTMs for a filter the person set (review cycle 1 on #1649).
  const {report}=fixture();
  const spender={channel:'Amazon Ads',orders:0,net_cents:0,total_cents:0,introduced_orders:0,assisted_orders:0,
    started:0,assisted:0,closed:0,touched:0,closed_after_other:0,shared_cents:0,spend:{cents:250000,status:'complete'}};
  const rows=[spender];
  const idleOf=r=>findings(r,rows,null,n=>String(n)).find(f=>f.key==='idle');
  const unscoped=idleOf(report);
  assert.ok(unscoped,'unscoped, a channel that spent and sold nothing is still worth saying');
  assert.match(unscoped.title,/Amazon Ads spent 250000 with no sales/);
  assert.equal(idleOf({...report,scoped:true}),undefined,'but never under a product scope');
});
test('stale, tenant, pending, unknown, incomplete and future evidence fail honestly',()=>{
  const {row,record,report}=fixture();
  assert.throws(()=>observedJourney(row,{...record,company_entity_id:'other'}),/identity/);
  assert.throws(()=>observedJourney(row,{...record,fetched_at:'new'}),/refreshed/);
  for(const kind of ['pending','incomplete','future','unknown']){
    const r=structuredClone(record),j=r.evidence.order.customerJourneySummary;
    if(kind==='pending')j.ready=false;
    if(kind==='incomplete')j.moments.pageInfo.hasNextPage=true;
    if(kind==='future')j.moments.nodes.push({id:'future',occurredAt:'2027-01-01'});
    if(kind==='unknown')j.moments.nodes.push({id:'unknown',occurredAt:'2026-09-12T12:00:00Z'});
    const a=analyzeJourneys(report,[r]);assert.equal(a.eligible,0);assert.equal(a.paths.length,0);assert.equal(a.models.equal.get(row.channel).net_cents,row.net_cents);
  }
  assert.equal(analyzeJourneys(report,[]).exclusions[0].reason,'Missing evidence');
});
test('rounding, zero and custom role settings',()=>{
  const weights=new Map([['A',1],['B',1],['C',1]]);
  assert.deepEqual([...splitCents(2,weights)],[['A',1],['B',1],['C',0]]);
  for(let n=-100;n<=100;n++)assert.equal([...splitCents(n,weights).values()].reduce((a,b)=>a+b,0),n);
  const j={created:20,touches:[{channel:'A',time:10},{channel:'B',time:15}]};
  assert.deepEqual([...touchWeights(j,'roles',{roles:[0,1,0]})],[['A',1],['B',1]]);
  assert.throws(()=>touchWeights(j,'roles',{roles:[0,0,0]}),/positive/);
  assert.throws(()=>touchWeights(j,'decay',{halfLifeDays:0}),/Half-life/);
  assert.equal(touchWeights({...j,touches:[j.touches[0]]},'roles').get('A'),1);
});
test('historical catalog labels must reconcile before changing credit rules',()=>{
  const {row,record,report}=fixture();
  row.allocation.assisting_channels=['Meta Ads','Historically mapped provider'];
  assert.equal(analyzeJourneys(report,[record]).exclusions[0].reason,'Historical channel mapping unavailable');
});
// The server no longer sends Shopify's visit objects: it sends the five fields classify() reads,
// once per DISTINCT combination, and each visit refers to one by index. `encode` below is that
// encoding done in JS, so these tests drive the real decoder; the same encoding done in SQL is
// checked against the real tables in scripts/tests/shopify-attribution-database.test.mjs.
const PREFIX='gid://shopify/CustomerVisit/';
const origin=url=>{const m=/^[a-zA-Z]+:\/\/[^/?#]+/.exec(String(url??''));return m?m[0]:null;};
const combinationOf=v=>[v.source??null,v.sourceType??null,v.utmParameters?.source??null,v.utmParameters?.medium??null,origin(v.referrerUrl),v.clicks??null,v.sccid??null];
function encode(records){
  const combinations=[],hostsets=[],index=(list,value)=>{
    const key=JSON.stringify(value),at=list.findIndex(x=>JSON.stringify(x)===key);
    if(at>=0)return at;list.push(value);return list.length-1;
  };
  const orders=records.map(r=>{
    const order=r.evidence.order,j=order.customerJourneySummary;
    const hosts=index(hostsets,r.evidence.own_hosts||[]);
    // firstVisit || nodes || lastVisit, deduped by id keeping the LAST copy, in `seen` order.
    const seen=new Map();
    [j?.firstVisit,...(j?.moments?.nodes||[]),j?.lastVisit].forEach((v,i)=>{
      if(v?.id&&(!v.__typename||v.__typename==='CustomerVisit'))seen.set(v.id,{v,i});
    });
    const visits=[...seen.values()].sort((a,b)=>a.i-b.i)
      .map(({v})=>[v.id.startsWith(PREFIX)?v.id.slice(PREFIX.length):v.id,v.occurredAt===undefined?null:v.occurredAt,index(combinations,combinationOf(v))]);
    const summary=j&&typeof j==='object'?[j.ready,j.moments?.pageInfo??null,visits]:(j??null);
    return [r.order_id,r.fetched_at,order.id,order.createdAt===undefined?null:order.createdAt,hosts,summary];
  });
  // The shared visit-id prefix is sent once, and only when every id carries it.
  const prefixed=records.every(r=>(r.evidence.order.customerJourneySummary?.moments?.nodes||[]).every(v=>String(v.id).startsWith(PREFIX)));
  return {visit_id_prefix:prefixed?PREFIX:'',combinations,hostsets,orders};
}
function journeyDb(records,calls,track={inFlight:0,peak:0}){
  const byId=new Map(records.map(r=>[r.order_id,r]));
  return {track,rpc(name,args){
    assert.equal(name,'chat_run_readonly_query');
    assert.equal(args.p_offset,0);
    const ids=[...args.query.matchAll(/'(\d+)'(?=[,\]])/g)].map(m=>m[1]);
    calls.push({...args,ids});
    track.inFlight++;track.peak=Math.max(track.peak,track.inFlight);
    // Resolve on a later tick so overlapping requests are observable.
    return new Promise(resolve=>setTimeout(()=>{track.inFlight--;resolve({data:[encode(ids.map(id=>byId.get(id)).filter(Boolean))]});},0));
  }};
}
test('loader enforces tenant/store scope and asks only for the fields the rollup reads',async()=>{
  const {row,record}=fixture(),calls=[];
  const db=journeyDb([record],calls);
  const loaded=await loadJourneyRecords(db,company,store,[row]);
  assert.equal(loaded.length,1);
  const [{query}]=calls;
  assert.ok(query.includes(`'${company}'::uuid`)&&query.includes(`'${store}'::uuid`),'both scope predicates must be in the query');
  // The five fields classify() reads, and the two the chronology and identity checks read. A
  // field classify() reads that is NOT here would be sent as null and silently change every
  // channel, which is what the Proxy test below exists to catch.
  for(const field of ["n->'source'","n->'sourceType'","n->'utmParameters'->'source'","n->'utmParameters'->'medium'","n->>'referrerUrl'"])
    assert.ok(query.includes(field),`visit field ${field} is read by classify() and must be sent`);
  for(const field of ["n->>'id'","n->'occurredAt'"])assert.ok(query.includes(field),`${field} is read by observedJourney() and must be sent`);
  for(const field of ['ready','pageInfo',"ev.o->'createdAt'"])assert.ok(query.includes(field),`${field} is read by observedJourney() and must be sent`);
  // Times go VERBATIM: casting them in SQL let one unparseable stored date reject the whole
  // 2,000-order request, and a missing one decode to 1970 and pass the chronology check.
  assert.ok(!/extract\(epoch from \(n->>'occurredAt'\)/.test(query)&&!/extract\(epoch from \(ev\.o->>'createdAt'\)/.test(query),'a date must not be cast in SQL');
  // And NOT the fields only the drilldown reads, which were four fifths of the old payload.
  for(const unread of ["'landingPage'","'campaign'","'content'","'term'"])assert.ok(!query.includes(unread),`${unread} is read only by the drilldown and must not be sent`);
  assert.ok(!/e\.evidence(?!\s*->)/.test(query),'the whole evidence blob must not be requested, only keys of it');
  assert.ok(query.includes("distinct on (touched.order_id, n->>'id')"),'firstVisit and lastVisit repeat two of the nodes');
  assert.ok(query.includes("'__typename'='CustomerVisit'"),'a moment that is not a visit must be dropped');
  assert.ok(/as materialized/.test(query),'the id set must be materialised so the orders side is a pkey lookup');
  // The decoded journey must roll up to exactly what the whole stored evidence rolls up to.
  const base={orders:[row],net:row.net_cents,total:row.total_cents,currency:'USD'};
  const decoded=analyzeJourneys(base,loaded),whole=analyzeJourneys(base,[record]);
  assert.deepEqual(decoded.paths,whole.paths);assert.deepEqual(decoded.roles,whole.roles);
  assert.deepEqual(decoded.exclusions,whole.exclusions);assert.equal(decoded.eligible,whole.eligible);
  for(const model of Object.keys(whole.models))assert.deepEqual([...decoded.models[model]],[...whole.models[model]]);
  assert.deepEqual([...decoded.journeys.values()],[...whole.journeys.values()]);
  assert.equal(loaded[0].fetched_at,record.fetched_at);
  assert.equal(loaded[0].evidence.order.id,record.evidence.order.id);
  assert.deepEqual(loaded[0].evidence.own_hosts,record.evidence.own_hosts);
  await assert.rejects(loadJourneyRecords(db,'other',store,[row]),/scope/);
  // Order ids reach the query as literals, so anything but digits is refused before it gets there.
  await assert.rejects(loadJourneyRecords(db,company,store,[{...row,order_id:"1' or '1"}]),/Unexpected order identifier/);
  // One row of dictionaries and orders is the whole answer; anything else is a shape change.
  for(const data of [[],[encode([record]),encode([record])],[{combinations:[],hostsets:[],orders:'x'}]])
    await assert.rejects(loadJourneyRecords({rpc:()=>Promise.resolve({data})},company,store,[row]),/Unexpected journey response/);
  // An order the request did not ask for is never folded into the rollup.
  const other={...record,order_id:'999'};
  await assert.rejects(loadJourneyRecords({rpc:()=>Promise.resolve({data:[encode([other])]})},company,store,[row]),/scope mismatch/);
});
// THE GUARD on the whole scheme: the request sends exactly the fields per visit that classify()
// reads. If it starts reading one more, the decoded visit would carry `undefined` for it and
// every channel could change without a single test failing. So classify() is run against a visit
// whose every property access is recorded, and anything outside the sent set fails here by name.
// This is what caught the per-visit click ids on 2026-12-16 and sent them to the dictionary
// instead of letting a paid click classify as whatever `undefined` happens to mean.
test('classify() reads only the visit fields the journey request sends',()=>{
  const sent=new Set(['source','sourceType','utmParameters','referrerUrl','id','occurredAt','clicks','sccid']);
  const read=new Set();
  const watch=obj=>new Proxy(obj,{get(target,key){if(typeof key==='string')read.add(key);return target[key];}});
  const visits=[
    {id:'v1',occurredAt:'2026-09-10T10:00:00Z',utmParameters:{source:'facebook',medium:'paid',campaign:'c',content:'ad',term:'t'},source:'facebook',sourceType:'UNKNOWN',referrerUrl:'https://l.facebook.com/x?y=1',landingPage:'https://store.test/a?utm_source=facebook'},
    {id:'v2',occurredAt:'2026-09-11T10:00:00Z',utmParameters:{},source:'direct',sourceType:'SEO',referrerUrl:null,landingPage:'https://store.test/b'},
    {id:'v3',occurredAt:'2026-09-12T10:00:00Z',source:'',sourceType:'NEWSLETTER',referrerUrl:'https://mail.google.com/',landingPage:'/c'},
    {id:'v4',occurredAt:'2026-09-13T10:00:00Z',utmParameters:{source:'klaviyo',medium:'email'},referrerUrl:'https://store.test/d'},
    {id:'v5',occurredAt:'2026-09-14T10:00:00Z',utmParameters:{},sourceType:'UNKNOWN',referrerUrl:null,clicks:{sccid:'present'},landingPage:'https://store.test/e'},
  ];
  for(const v of visits)classify(watch(v),{ownHosts:['store.test']});
  const extra=[...read].filter(k=>!sent.has(k));
  assert.deepEqual(extra,[],`classify() reads ${extra.join(', ')}, which the journey request does not send`);
  // utmParameters' own keys, the same way. `source` and `medium` are the two the request sends;
  // `campaign`, `content` and `term` are read only into classify()'s RETURN value, which this
  // path never looks at (observedJourney reads `channel` and `reason` alone) -- so they are
  // allowed to be read and are not sent. A key outside both sets is new, and has to be decided
  // on rather than silently dropped, which is why this list is exhaustive and not a prefix test.
  const utmKnown=new Set(['source','medium','campaign','content','term']);
  const utmRead=new Set();
  for(const v of visits)classify({...v,utmParameters:new Proxy(v.utmParameters||{},{get(t,k){if(typeof k==='string')utmRead.add(k);return t[k];}})},{ownHosts:[]});
  const newUtm=[...utmRead].filter(k=>!utmKnown.has(k));
  assert.deepEqual(newUtm,[],`classify() reads UTM ${newUtm.join(', ')}, which the journey request does not send`);
  // The property that actually matters: the slim visit must classify exactly as the whole one.
  for(const v of visits){
    const slim={id:v.id,occurredAt:v.occurredAt,source:v.source??null,sourceType:v.sourceType??null,
      utmParameters:{source:v.utmParameters?.source??null,medium:v.utmParameters?.medium??null},referrerUrl:origin(v.referrerUrl),clicks:v.clicks??null,sccid:v.sccid??null};
    for(const hosts of [[],['store.test'],['shop.test']]){
      const a=classify(slim,{ownHosts:hosts}),b=classify(v,{ownHosts:hosts});
      assert.equal(a.channel,b.channel,`slim visit ${v.id} changed channel with hosts ${hosts}`);
      assert.equal(a.reason,b.reason,`slim visit ${v.id} changed reason with hosts ${hosts}`);
    }
  }
  // And the cached classification the decoder attaches is the same call, not an approximation:
  // every visit of every combination must classify exactly as classify() does on its own.
  const {row,record}=fixture();
  const mixed={...record,evidence:{...record.evidence,order:{...record.evidence.order,
    customerJourneySummary:{...record.evidence.order.customerJourneySummary,moments:{pageInfo:{hasNextPage:false},nodes:visits}}}}};
  const payload=encode([mixed]);
  const decoded=decodeJourneys(payload,company,store);
  for(const v of decoded[0].evidence.order.customerJourneySummary.moments.nodes){
    const direct=classify(v,{ownHosts:record.evidence.own_hosts});
    assert.equal(v.__classified.channel,direct.channel,`cached channel for ${v.id}`);
    assert.equal(v.__classified.reason,direct.reason,`cached reason for ${v.id}`);
  }
  // The referrer is sent cut to its origin; the HOST is all classify() keeps of it (`domain()` is
  // `new URL(...).hostname`), so cutting must never change a host. These shapes are not invented:
  // they are every unusual referrer among the 15,623 distinct ones stored for the largest store
  // on production (2026-12-02) -- two with no scheme and two with a port -- plus the cases that
  // would break a naive cut: userinfo, a wrapped URL in the query, a mixed-case host, no path at
  // all, and a backslash separator.
  const shapes=['/null','null/','http://192.168.1.249:8880/','http://23.227.38.74:6080/',
    'https://user:pass@host.test/x?y','https://l.facebook.com/l.php?u=http%3A%2F%2Fevil.test',
    'https://HOST.TEST/x','https://host.test','https://host.test\\weird','',null];
  const host=value=>{try{return new URL(value).hostname.toLowerCase();}catch{return '';}};
  for(const url of shapes)assert.equal(host(origin(url)),host(url),`cutting ${url} to its origin changed its host`);
  // own_hosts is part of the classification, so it must be part of what the cache is keyed on:
  // the SAME combination classifies as an internal referral for a store that owns that host and
  // as a referral for one that does not. Two orders, two host sets, one combination.
  const sameVisit=i=>({id:'c'+i,occurredAt:'2026-09-11T10:00:00Z',source:'',sourceType:null,referrerUrl:'https://owned.test/x',utmParameters:{source:'',medium:''}});
  const withHosts=(id,hosts,i)=>({...record,order_id:id,evidence:{order:{...record.evidence.order,id:'gid://shopify/Order/'+id,
    customerJourneySummary:{ready:true,moments:{pageInfo:{hasNextPage:false},nodes:[sameVisit(i)]}}},own_hosts:hosts}});
  const pair=[withHosts('11',['owned.test'],1),withHosts('12',[],1)];
  const two=decodeJourneys(encode(pair),company,store);
  assert.equal(new Set(encode(pair).combinations.map(c=>JSON.stringify(c))).size,1,'the two orders must share one combination for this to prove anything');
  for(const r of two){
    const v=r.evidence.order.customerJourneySummary.moments.nodes[0];
    const direct=classify(v,{ownHosts:r.evidence.own_hosts});
    assert.equal(v.__classified.channel,direct.channel,`cached channel for own_hosts ${JSON.stringify(r.evidence.own_hosts)}`);
    assert.equal(v.__classified.reason,direct.reason,`cached reason for own_hosts ${JSON.stringify(r.evidence.own_hosts)}`);
  }
  assert.notEqual(two[0].evidence.order.customerJourneySummary.moments.nodes[0].__classified.channel,
                  two[1].evidence.order.customerJourneySummary.moments.nodes[0].__classified.channel,
                  'the two host sets must disagree, or the cache key is untested');
  // Shopify's ids arrive with the shared prefix stripped and must come back whole: every id
  // comparison against the allocation, and journeyVisits()'s localeCompare tie-break, use them.
  const gid=n=>'gid://shopify/CustomerVisit/'+n;
  const prefixed={...record,order_id:'13',evidence:{order:{...record.evidence.order,id:'gid://shopify/Order/13',
    customerJourneySummary:{ready:true,moments:{pageInfo:{hasNextPage:false},nodes:[
      {id:gid('900'),occurredAt:'2026-09-10T10:00:00Z',utmParameters:{source:'facebook',medium:'paid'}},
      {id:gid('901'),occurredAt:'2026-09-11T10:00:00Z',utmParameters:{source:'redo',medium:'sms'}}]}}},own_hosts:[]}};
  const encoded=encode([prefixed]);
  assert.equal(encoded.visit_id_prefix,'gid://shopify/CustomerVisit/');
  assert.deepEqual(encoded.orders[0][5][2].map(v=>v[0]),['900','901'],'the prefix must be sent once, not per visit');
  assert.deepEqual(decodeJourneys(encoded,company,store)[0].evidence.order.customerJourneySummary.moments.nodes.map(v=>v.id),[gid('900'),gid('901')]);

  for(const v of visits)for(const url of shapes){
    const whole={...v,referrerUrl:url},cut={...v,referrerUrl:origin(url)};
    assert.equal(classify(cut,{ownHosts:['store.test']}).channel,classify(whole,{ownHosts:['store.test']}).channel,`cutting ${url} changed the channel`);
    assert.equal(classify(cut,{ownHosts:['host.test']}).reason,classify(whole,{ownHosts:['host.test']}).reason,`cutting ${url} changed the reason`);
  }
  assert.ok(row);
});
test('one unparseable stored date excludes its own order, not the whole batch',async()=>{
  // The review that caught this (PR #1475, cycle 1) is the reason it is a test: casting the date
  // in SQL made ONE bad visit in years of stored evidence reject the entire 2,000-order request,
  // so the page could not finish loading at all. The page's own rule is per order: observedJourney()
  // marks that order 'Invalid chronology' and every other order still reports.
  const {row,record}=fixture();
  const good=n=>({...record,order_id:String(n),evidence:{...record.evidence,order:{...record.evidence.order,id:'gid://shopify/Order/'+n}}});
  const broken=(n,visitAt,createdAt)=>({...record,order_id:String(n),evidence:{...record.evidence,order:{
    ...record.evidence.order,id:'gid://shopify/Order/'+n,...(createdAt===undefined?{}:{createdAt}),
    customerJourneySummary:{ready:true,moments:{pageInfo:{hasNextPage:false},nodes:[
      {id:'b'+n,occurredAt:visitAt,utmParameters:{source:'facebook',medium:'paid'}},
      {id:'c'+n,occurredAt:'2026-09-11T10:00:00Z',utmParameters:{source:'redo',medium:'sms'}}]}}}}});
  const records=[good(1),broken(2,'not a date'),broken(3,undefined),broken(4,'2026-09-10T10:00:00Z',null),good(5)];
  const rows=records.map(r=>({...row,order_id:r.order_id}));
  const loaded=await loadJourneyRecords(journeyDb(records,[]),company,store,rows);
  assert.equal(loaded.length,5,'every order still comes back');
  const report={orders:rows,net:row.net_cents*5,total:row.total_cents*5,currency:'USD'};
  const decoded=analyzeJourneys(report,loaded),whole=analyzeJourneys(report,records);
  // Two good orders are eligible; the three with a broken date are excluded by name, and the
  // decoded answer matches what the whole stored evidence gives, order for order.
  assert.equal(decoded.eligible,2);
  assert.equal(whole.eligible,2);
  assert.deepEqual(decoded.exclusions,whole.exclusions);
  for(const id of ['2','3','4'])assert.equal(decoded.journeys.get(id).reason,'Invalid chronology',`order ${id}`);
  for(const id of ['1','5'])assert.equal(decoded.journeys.get(id).eligible,true,`order ${id}`);
  assert.deepEqual([...decoded.journeys.values()],[...whole.journeys.values()]);
  assert.deepEqual(decoded.paths,whole.paths);
});
test('batches run several at a time and return every order exactly once',async()=>{
  const {row,record}=fixture(),calls=[];
  // Eight batches, so the six-request ceiling is actually crossed: five would overlap fully
  // and prove nothing about the bound.
  const orders=Array.from({length:16000},(_,i)=>({...row,order_id:String(100000+i)}));
  const records=orders.map(o=>({...record,order_id:o.order_id}));
  const db=journeyDb(records,calls);
  const loaded=await loadJourneyRecords(db,company,store,orders);
  assert.equal(loaded.length,16000);
  assert.equal(new Set(loaded.map(r=>r.order_id)).size,16000);
  assert.equal(calls.length,16,'16,000 orders in batches of 1,000');
  assert.ok(calls.every(c=>c.ids.length<=JOURNEY_BATCH));
  // 2,000 until 2026-12-15: six of those in flight put the slowest within reach of the 8s cap as
  // soon as anything else was running on the instance.
  assert.equal(JOURNEY_BATCH,1000);
  // Sequential batches were the whole cost for a 30-day store: ~95 round trips end to end.
  assert.ok(db.track.peak>1,'batches must overlap');
  assert.ok(db.track.peak<=6,'and must not all be fired at once');
});

test('a cancelled batch is retried, so one cancel out of many does not lose the rest',async()=>{
  const {row,record}=fixture(),calls=[];
  const orders=Array.from({length:3000},(_,i)=>({...row,order_id:String(200000+i)}));
  const records=orders.map(o=>({...record,order_id:o.order_id}));
  const db=journeyDb(records,calls);
  // The first attempt at ONE batch is cancelled. Before 2026-12-15 that lost the other two
  // batches with it and the page read "Shared credit and journeys aren't available right now".
  const inner=db.rpc.bind(db);
  let cancelled=false;
  db.rpc=(name,args)=>{
    if(!cancelled&&/\'200001\'/.test(args.query)){
      cancelled=true;
      return Promise.resolve({data:null,error:{code:'57014',message:'canceling statement due to statement timeout'}});
    }
    return inner(name,args);
  };
  const loaded=await loadJourneyRecords(db,company,store,orders);
  assert.equal(loaded.length,3000,'every order still comes back');
  assert.equal(new Set(loaded.map(r=>r.order_id)).size,3000);
  assert.ok(cancelled,'the cancel really happened');
});
test('a batch that is wrong, not cancelled, still fails at once',async()=>{
  const {row,record}=fixture(),calls=[];
  const orders=Array.from({length:3000},(_,i)=>({...row,order_id:String(300000+i)}));
  const db=journeyDb(orders.map(o=>({...record,order_id:o.order_id})),calls);
  const inner=db.rpc.bind(db);
  let seen=0;
  db.rpc=(name,args)=>{
    if(/\'300001\'/.test(args.query)){seen+=1;return Promise.resolve({data:null,error:{code:'42501',message:'permission denied for table shopify_attribution_orders'}});}
    return inner(name,args);
  };
  await assert.rejects(loadJourneyRecords(db,company,store,orders),e=>e.code==='42501');
  assert.equal(seen,1,'a refusal is not repeated');
});

test('a batch waiting in a backoff stops once another batch has failed the read',async()=>{
  const {row,record}=fixture(),calls=[];
  const orders=Array.from({length:2000},(_,i)=>({...row,order_id:String(400000+i)}));
  const db=journeyDb(orders.map(o=>({...record,order_id:o.order_id})),calls);
  const asked=[];
  db.rpc=(name,args)=>{
    const first=/\'400000\'/.test(args.query);
    asked.push(first?'A':'B');
    return Promise.resolve(first
      ? {data:null,error:{message:'permission denied'}}                                  // fails the read
      : {data:null,error:{code:'57014',message:'canceling statement due to statement timeout'}});
  };
  await assert.rejects(loadJourneyRecords(db,company,store,orders),e=>/permission denied/.test(e.message));
  // Batch B cancelled, so it sleeps -- and must then ask the window, which has already failed on
  // A, rather than firing two more statements at a database that has given up. (#1741 cycle 1.)
  assert.equal(asked.filter(x=>x==='B').length,1,'the cancelled batch asks once');
});
