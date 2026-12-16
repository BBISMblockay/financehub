import {inFlight,retrying,retryBudget} from './silo-attribution-pool.js';
// Read-only sensitivity analysis. Published ledger allocations remain authoritative.
import {classify, journeyVisits, WINDOWS, domain} from './silo-attribution-model.js';
const DAY=86400000;
export const median=values=>{const a=values.filter(Number.isFinite).sort((a,b)=>a-b),n=a.length;return n?(a[Math.floor((n-1)/2)]+a[Math.floor(n/2)])/2:null;};
const safe=n=>{if(!Number.isSafeInteger(n))throw Error('Unsafe revenue cents');return n;};

export function observedJourney(row,record) {
  const unavailable=reason=>({orderId:row.order_id,reason,touches:[],eligible:false});
  if(!record)return unavailable('Missing evidence');
  if(record.company_entity_id!==row.company_entity_id||record.connection_id!==row.connection_id||record.order_id!==row.order_id)throw Error('Journey identity mismatch');
  if(record.fetched_at!==row.evidence_fetched_at)throw Error('Journey refreshed since report loaded; reload the report');
  const order=record.evidence?.order,j=order?.customerJourneySummary,a=row.allocation;
  if(order?.id?.split('/').at(-1)!==row.order_id)return unavailable('Order identity unavailable');
  if(!WINDOWS.includes(row.window_days))throw Error('Unsupported journey window');
  if(!a)return unavailable('Model not backfilled');
  if(a.assignment==='sales_channel')return unavailable('Commerce channel');
  if(!j)return unavailable('Missing journey');
  if(!j.ready)return unavailable('Pending journey');
  if(!j.moments?.pageInfo||j.moments.pageInfo.hasNextPage)return unavailable('Incomplete pagination');
  const created=Date.parse(order.createdAt),visits=journeyVisits(order);
  if(!Number.isFinite(created)||visits.some(v=>!Number.isFinite(Date.parse(v.occurredAt))||Date.parse(v.occurredAt)>created))return unavailable('Invalid chronology');
  let unknown=0,direct=0,internal=0;
  const touches=visits.filter(v=>Date.parse(v.occurredAt)>=created-row.window_days*DAY).flatMap(v=>{
    // `__classified` is the decoded journey's own cached classification -- `classify()` run once
    // per distinct visit combination rather than once per visit. It is the SAME call: the payload
    // test runs classify() per visit and asserts every channel and reason matches.
    const c=v.__classified||classify(v,{ownHosts:record.evidence.own_hosts||[]});
    // Use only classifications recorded by the published allocation. Do not join
    // a current campaign catalog to historical evidence or guess missing labels.
    const channel=v.id===a.visit_id?a.channel:v.id===a.introduced_visit_id?a.introduced_channel:c.channel;
    if(channel==='Direct'){direct++;return [];}
    if(!channel){if(c.reason==='Internal or checkout referral excluded')internal++;else unknown++;return [];}
    return [{id:v.id,channel,time:Date.parse(v.occurredAt),host:domain(v.referrerUrl)||domain(v.source)}];
  });
  if(!touches.length)return unavailable(direct&&!unknown?'Direct only':'No eligible non-direct touches');
  if(unknown)return unavailable('Unknown source in journey');
  if(a.assignment!=='last_non_direct'||touches.at(-1).id!==a.visit_id||touches.at(-1).channel!==row.channel)return unavailable('Baseline cannot be reproduced');
  const observedAssists=[...new Set(touches.filter(t=>t.id!==a.visit_id&&t.channel!==row.channel).map(t=>t.channel))].sort();
  if(touches[0].channel!==a.introduced_channel||JSON.stringify(observedAssists)!==JSON.stringify([...(a.assisting_channels||[])].sort()))return unavailable('Historical channel mapping unavailable');
  return {orderId:row.order_id,eligible:true,touches,created,direct,internal,reason:null};
}

// Largest remainder, at channel level. Negative amounts mirror positive amounts,
// including residual cents. Deterministic lexical ties; no lost reversal cents.
export function splitCents(amount,weights) {
  safe(amount);
  const entries=[...weights].filter(([,w])=>w>0).sort(([a],[b])=>a.localeCompare(b));
  if(!entries.length||entries.some(([,w])=>!Number.isFinite(w)))throw Error('Invalid model weights');
  const total=entries.reduce((s,[,w])=>s+w,0),magnitude=Math.abs(amount);
  const shares=entries.map(([channel,w])=>{const raw=magnitude*(w/total);return {channel,value:Math.floor(raw),remainder:raw-Math.floor(raw)};});
  let rest=magnitude-shares.reduce((s,x)=>s+x.value,0);
  if(rest<0||rest>shares.length)throw Error('Model rounding exceeds precision');
  const priority=[...shares].sort((a,b)=>b.remainder-a.remainder||a.channel.localeCompare(b.channel));
  for(let i=0;i<rest;i++)priority[i].value++;
  return new Map(shares.map(x=>[x.channel,(amount<0?-1:1)*x.value]));
}

export function touchWeights(journey,model,{halfLifeDays=7,roles=[40,20,40]}={}) {
  if(!Number.isFinite(halfLifeDays)||halfLifeDays<1||halfLifeDays>60)throw Error('Half-life must be 1–60 days');
  if(roles.length!==3||roles.some(n=>!Number.isFinite(n)||n<0)||roles.reduce((a,b)=>a+b,0)<=0)throw Error('Role weights must be nonnegative with a positive sum');
  const t=journey.touches,n=t.length,weights=new Map();
  const add=(channel,w)=>weights.set(channel,(weights.get(channel)||0)+w);
  if(model==='equal')for(const channel of new Set(t.map(x=>x.channel)))add(channel,1);
  else if(model==='decay') {
    // One weight per channel: latest eligible touch prevents repeat-volume bias.
    for(const x of t)weights.set(x.channel,Math.pow(2,-(journey.created-x.time)/DAY/halfLifeDays));
  } else if(model==='roles') {
    if(n===1)add(t[0].channel,1);
    else {
      const assists=[...new Set(t.slice(1,-1).map(x=>x.channel))];
      add(t[0].channel,roles[0]);add(t.at(-1).channel,roles[2]);
      if(assists.length)for(const channel of assists)add(channel,roles[1]/assists.length);
      // No eligible assist => normalize intro/close. Assist-only settings have
      // no available role on a two-touch path, so use equal-share explicitly.
      if(![...weights.values()].some(w=>w>0))for(const channel of new Set(t.map(x=>x.channel)))add(channel,1);
    }
  } else throw Error('Unknown comparison model');
  return weights;
}

export function analyzeJourneys(report,records,settings={}) {
  touchWeights({touches:[{channel:'validation'}]},'roles',settings);
  const byId=new Map();for(const r of records){if(byId.has(r.order_id))throw Error('Duplicate journey evidence');byId.set(r.order_id,r);}
  const groups=new Map(),exclusions=new Map(),roles=new Map(),journeys=new Map();
  const models=Object.fromEntries(['baseline','equal','decay','roles'].map(k=>[k,new Map()]));
  const add=(model,channel,net,total)=>{const c=models[model].get(channel)||{channel,net_cents:0,total_cents:0};c.net_cents=safe(c.net_cents+net);c.total_cents=safe(c.total_cents+total);models[model].set(channel,c);};
  const seen=new Set();let eligible=0;
  for(const row of report.orders) {
    if(seen.has(row.order_id))throw Error('Expected unique orders, not day rows');seen.add(row.order_id);
    const j=observedJourney(row,byId.get(row.order_id));journeys.set(row.order_id,j);
    add('baseline',row.channel,row.net_cents,row.total_cents);
    if(!j.eligible)exclusions.set(j.reason,(exclusions.get(j.reason)||0)+1);
    else {
      eligible++;
      // Consecutive repeats collapse into a channel run; a later return remains
      // a separate step. Timing uses each run's first observed touch.
      const runs=[];for(const t of j.touches){if(runs.at(-1)?.channel!==t.channel)runs.push(t);}
      const path=runs.map(t=>t.channel),key=JSON.stringify(path);
      const g=groups.get(key)||{key,path,orderIds:[],durations:[],intervals:Array.from({length:runs.length},()=>[])};
      g.orderIds.push(row.order_id);g.durations.push(j.created-runs[0].time);
      runs.forEach((t,i)=>g.intervals[i].push((runs[i+1]?.time??j.created)-t.time));groups.set(key,g);
      const intro=j.touches[0].channel,close=j.touches.at(-1).channel;
      const assists=new Set(j.touches.filter(t=>t.id!==row.allocation.visit_id&&t.channel!==close).map(t=>t.channel));
      for(const channel of new Set([intro,close,...assists])){
        const r=roles.get(channel)||{channel,introductions:0,assists:0,closes:0};
        r.introductions+=Number(channel===intro);r.assists+=Number(assists.has(channel));r.closes+=Number(channel===close);roles.set(channel,r);
      }
    }
    for(const model of ['equal','decay','roles']) {
      if(!j.eligible){add(model,row.channel,row.net_cents,row.total_cents);continue;}
      const weights=touchWeights(j,model,settings),net=splitCents(row.net_cents,weights),total=splitCents(row.total_cents,weights);
      for(const channel of weights.keys())add(model,channel,net.get(channel)||0,total.get(channel)||0);
    }
  }
  for(const model of Object.values(models))if([...model.values()].reduce((s,c)=>s+c.net_cents,0)!==report.net||[...model.values()].reduce((s,c)=>s+c.total_cents,0)!==report.total)throw Error('Comparison reconciliation failed');
  const paths=[...groups.values()].map(g=>({...g,count:g.orderIds.length,medianMs:median(g.durations),steps:g.intervals.map(x=>({medianMs:median(x),count:x.length}))})).sort((a,b)=>b.count-a.count||a.key.localeCompare(b.key));
  return {paths,roles:[...roles.values()],eligible,total:seen.size,exclusions:[...exclusions].map(([reason,count])=>({reason,count})),journeys,models};
}

// What the rollup actually reads, and why the journey read is encoded rather than projected.
//
// `observedJourney()` below reads, per VISIT, only what `classify()` reads -- `source`,
// `sourceType`, `utmParameters.source`, `utmParameters.medium` and the HOST of `referrerUrl` --
// plus the visit's `id` and `occurredAt` for identity and chronology. It never reads
// `landingPage`, a campaign, a term or anything else; those belong to the drilldown, which reads
// one order's whole evidence on demand. Shipping Shopify's visit objects therefore sent about
// four times more bytes than the page can use: measured on production 2026-12-02, seven days of
// Baseballism Online came to 35,861 orders and 230,328 visits at 1,910 bytes an order --
// **65.3 MB in 72 requests**, which is the "Matching journeys and ad spend…" wait.
//
// Two things make that small. First, only the fields above are sent, with `referrerUrl` cut to
// its scheme and authority (`new URL(...).hostname`, which is all `domain()` keeps, is unchanged
// by that cut) and the times sent as epoch milliseconds. Second, those five fields repeat
// enormously: the same 230,328 visits hold **352 distinct combinations**, so the request sends
// each combination ONCE in a dictionary and each visit refers to it by index. `own_hosts` is
// dictionary-encoded the same way. 81 KB of dictionaries replaced 11.4 MB of repeated strings.
//
// The payload is one row, not one row per order, so a request carries thousands of orders
// instead of the reporting engine's 1000-row page: seven days is ~18 requests of ~400 KB.
//
// THE RISK THIS CARRIES, and the guard. If `classify()` ever starts reading a sixth field, this
// request would stop sending it and every channel it decides would quietly change. So
// `scripts/tests/silo-attribution-journey-payload.test.mjs` calls `classify()` through a Proxy
// that records every property read and fails if it reads anything outside CLASSIFY_FIELDS, and
// `decodeJourneys()` caches one classification per (combination, own_hosts) pair, which the same
// test checks against `classify()` run per visit. Add a field to `classify()` and the test names
// it.
// TIMES ARE SENT VERBATIM, on purpose. An earlier version of this sent them as epoch
// milliseconds -- `(n->>'occurredAt')::timestamptz` -- which is smaller and was wrong twice over:
// a single stored visit whose `occurredAt` is not a date makes PostgreSQL reject the WHOLE
// 2,000-order request, so one bad row in years of evidence would stop the page loading, where
// `observedJourney()` marks that one order 'Invalid chronology' and reports the rest; and a
// MISSING date came back as null and decoded to 1970-01-01, which passes the chronology check
// instead of failing it. The stored value is passed through untouched, so `Date.parse()` in the
// page decides exactly what it decided when the whole blob was sent.
const CLASSIFY_FIELDS=['source','sourceType','utmParameters','clicks','sccid'];
// Shopify's visit ids are `gid://shopify/CustomerVisit/<digits>`: 41 bytes to say 13, repeated
// 231,579 times. The shared prefix is sent ONCE as `visit_id_prefix` and each id as the rest,
// and only when EVERY id in the answer starts with it -- otherwise the prefix is empty and the
// ids go whole. So the decode is `prefix + rest` with nothing to guess, and every id comparison
// and the localeCompare tie-break in journeyVisits() still see the string Shopify sent.
const VISIT_ID_PREFIX='gid://shopify/CustomerVisit/';
const COMBINATION=`jsonb_build_array(n->'source', n->'sourceType', n->'utmParameters'->'source', n->'utmParameters'->'medium',
   to_jsonb(substring(n->>'referrerUrl' from '^[a-zA-Z]+://[^/?#]+')), n->'clicks', n->'sccid')`;

export const journeyQuery=(companyId,connectionId,ids)=>`with wanted as materialized (select x as order_id from unnest(array[${ids.map(id=>`'${id}'`).join(',')}]::text[]) x),
ev as materialized (
 select e.order_id, e.fetched_at, e.evidence->'order' as o, e.evidence->'order'->'customerJourneySummary' as cjs,
  case when jsonb_typeof(e.evidence->'own_hosts')='array' then e.evidence->'own_hosts' else '[]'::jsonb end as hosts
 from public.shopify_attribution_orders e join wanted w on w.order_id=e.order_id
 where e.company_entity_id='${companyId}'::uuid and e.connection_id='${connectionId}'::uuid),
touched as (
 select ev.*, (case when jsonb_typeof(cjs->'firstVisit')='object' then jsonb_build_array(cjs->'firstVisit') else '[]'::jsonb end)
  || (case when jsonb_typeof(cjs->'moments'->'nodes')='array' then cjs->'moments'->'nodes' else '[]'::jsonb end)
  || (case when jsonb_typeof(cjs->'lastVisit')='object' then jsonb_build_array(cjs->'lastVisit') else '[]'::jsonb end) as arr
 from ev),
-- The first/nodes/last union deduped by visit id, keeping the LAST copy of a repeated id, which
-- is what journeyVisits()'s Map.set() keeps when two copies of one visit disagree. A moment that
-- is not a CustomerVisit is dropped here rather than there.
visit as (
 select distinct on (touched.order_id, n->>'id') touched.order_id, seen, n->>'id' as vid,
  n->'occurredAt' as at, ${COMBINATION} as combination
 from touched cross join lateral jsonb_array_elements(touched.arr) with ordinality t(n,seen)
 where n->>'id' is not null and (n->>'__typename' is null or n->>'__typename'='CustomerVisit')
 order by touched.order_id, n->>'id', seen desc),
prefix as (select case when count(*)>0 and count(*)=count(*) filter (where vid like '${VISIT_ID_PREFIX}%')
 then '${VISIT_ID_PREFIX}' else '' end as p from visit),
combinations as (select combination, (row_number() over (order by combination::text))-1 as idx from (select distinct combination from visit) d),
hostsets as (select hosts, (row_number() over (order by hosts::text))-1 as idx from (select distinct hosts from ev) d),
packed as (
 select visit.order_id, jsonb_agg(jsonb_build_array(substring(visit.vid from length(prefix.p)+1),visit.at,c.idx) order by visit.seen) as visits
 from visit cross join prefix join combinations c on c.combination::text=visit.combination::text group by visit.order_id)
select
 (select p from prefix) as visit_id_prefix,
 (select coalesce(jsonb_agg(combination order by idx),'[]'::jsonb) from combinations) as combinations,
 (select coalesce(jsonb_agg(hosts order by idx),'[]'::jsonb) from hostsets) as hostsets,
 (select coalesce(jsonb_agg(jsonb_build_array(
   ev.order_id, to_jsonb(ev.fetched_at), ev.o->'id', ev.o->'createdAt', to_jsonb(h.idx),
   case when jsonb_typeof(ev.cjs)<>'object' then ev.cjs
        else jsonb_build_array(ev.cjs->'ready', ev.cjs->'moments'->'pageInfo', coalesce(packed.visits,'[]'::jsonb)) end
  ) order by ev.order_id),'[]'::jsonb) from ev left join packed on packed.order_id=ev.order_id join hostsets h on h.hosts::text=ev.hosts::text) as orders`;

// The decode, and the one classification cache. Every field the rollup reads is rebuilt here;
// nothing is inferred and no id is reconstructed from the order's own key, so the identity
// checks in observedJourney() still have something to check.
export function decodeJourneys(payload,companyId,connectionId,classifier=classifyVisit) {
  const combinations=payload?.combinations,hostsets=payload?.hostsets,orders=payload?.orders;
  if(!Array.isArray(combinations)||!Array.isArray(hostsets)||!Array.isArray(orders))throw Error('Unexpected journey response');
  if(combinations.some(c=>!Array.isArray(c)||c.length!==7)||hostsets.some(h=>!Array.isArray(h)))throw Error('Unexpected journey response');
  const visitOf=combinations.map(([source,sourceType,utmSource,utmMedium,referrerUrl,clicks,sccid])=>({source,sourceType,utmParameters:{source:utmSource,medium:utmMedium},referrerUrl,clicks,sccid}));
  const cache=new Map();
  const classified=(combination,hosts)=>{
    const key=combination+'|'+hosts;
    if(!cache.has(key)){
      const visit=visitOf[combination],hostList=hostsets[hosts];
      if(!visit||!hostList)throw Error('Unexpected journey response');
      cache.set(key,classifier(visit,hostList));
    }
    return cache.get(key);
  };
  const prefix=typeof payload.visit_id_prefix==='string'?payload.visit_id_prefix:'';

  return orders.map(entry=>{
    if(!Array.isArray(entry)||entry.length!==6)throw Error('Unexpected journey response');
    const [orderId,fetchedAt,orderGid,createdAt,hosts,summary]=entry;
    const ownHosts=hostsets[hosts];
    if(!ownHosts)throw Error('Unexpected journey response');
    const journey=Array.isArray(summary)?{
      ready:summary[0],
      moments:{pageInfo:summary[1],nodes:(summary[2]||[]).map(([id,at,combination])=>{
        const v={id:prefix+id,occurredAt:at,...visitOf[combination]};
        // The classification travels with the visit, computed once per combination instead of
        // once per visit: 352 calls where there were 230,328, which is ~1s of the main thread
        // back on a seven-day report.
        Object.defineProperty(v,'__classified',{value:classified(combination,hosts),enumerable:false});
        return v;
      })},
    }:summary??null;
    return {company_entity_id:companyId,connection_id:connectionId,order_id:orderId,fetched_at:fetchedAt,
      evidence:{order:{id:orderGid,createdAt:createdAt,customerJourneySummary:journey},own_hosts:ownHosts}};
  });
}
const classifyVisit=(visit,ownHosts)=>classify(visit,{ownHosts});

export const JOURNEY_BATCH=1000;
export async function loadJourneyRecords(db,companyId,connectionId,orders) {
  if(![companyId,connectionId].every(v=>/^[0-9a-f-]{36}$/i.test(v)))throw Error('Invalid journey scope');
  const batches=[];
  // One row of output, so the engine's 1000-row page is no longer the batch size. The id list is
  // what bounds a request now: 1,000 ids is a ~13 KB statement and a ~200 KB answer.
  //
  // It was 2,000 until 2026-12-15, when three of these were cancelled mid-read on a 30-day
  // report. Measured on production against Baseballism's largest store, a 2,000-order batch is
  // ~310ms with the pages warm and ~1,060ms cold against a 2.8 GB table of journey JSON on an
  // instance with 512 MB of cache -- so it is only ever cancelled under load, and halving it
  // halves what one statement has to finish before its deadline. The window still holds six in
  // flight, so the read does the same total work in about the same wall time, in twice as many
  // smaller statements. The retry is what actually saves the panel; this just makes a cancel
  // rarer.
  for(let i=0;i<orders.length;i+=JOURNEY_BATCH)batches.push(orders.slice(i,i+JOURNEY_BATCH).map(o=>String(o.order_id)));
  // One budget for the whole read, not one per batch -- see retryBudget().
  const budget=retryBudget();
  const fetchBatch=async (ids,_i,stopped)=>{
    if(!ids.every(id=>/^[0-9]+$/.test(id)))throw Error('Unexpected order identifier');
    const wanted=new Set(ids);
    const data=await retrying(async()=>{
      const {data:d,error}=await db.rpc('chat_run_readonly_query',{query:journeyQuery(companyId,connectionId,ids),p_offset:0});
      if(error)throw error;
      return d;
    },{stop:stopped,budget});
    if(!Array.isArray(data)||data.length!==1)throw Error('Unexpected journey response');
    const records=decodeJourneys(data[0],companyId,connectionId);
    if(records.length>ids.length)throw Error('Unexpected journey response');
    if(records.some(r=>!wanted.has(r.order_id)))throw Error('Journey scope mismatch');
    return records;
  };
  const records=[];
  // Six in flight, held there rather than rebuilt every six batches -- see silo-attribution-pool.js.
  for(const part of await inFlight(batches,6,fetchBatch))records.push(...part);
  return records;
}
