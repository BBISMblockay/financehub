import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {PGlite} from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
const db=new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
create table entities(id uuid primary key); create table shopify_connections(id uuid primary key,company_entity_id uuid references entities);
create function active_company_id() returns uuid language sql as $$ select nullif(current_setting('test.company',true),'')::uuid $$;
create function attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;`);
const files=await readdir(new URL('../../supabase/migrations/',import.meta.url));
const coverageSql=await readFile(new URL('../../supabase/migrations/'+files.find(n=>n.endsWith('_attribution_coverage.sql')),import.meta.url),'utf8');
await db.exec(coverageSql);await db.exec(coverageSql);
assert.equal((await db.query("select relrowsecurity from pg_class where oid='shopify_attribution_coverage'::regclass")).rows[0].relrowsecurity,true);
for(const role of ['anon','authenticated']) {
 await db.exec('set role '+role);
 await assert.rejects(db.query('select * from shopify_attribution_coverage'),/permission denied/);
 await assert.rejects(db.query("insert into shopify_attribution_coverage(connection_id) values(null)"),/permission denied/);
 await db.exec('reset role');
}
let migration=await readFile(new URL('../../supabase/migrations/'+files.find(n=>n.endsWith('_silo_attribution_evidence.sql')),import.meta.url),'utf8');
if(process.env.ATTRIBUTION_DB_MUTATION==='rls')migration=migration.replaceAll('enable row level security','disable row level security');
if(process.env.ATTRIBUTION_DB_MUTATION==='reconciliation')migration=migration.replace('n <> p_net or t <> p_total','false');
await db.exec(migration);await db.exec(migration);
await db.exec("create table marketing_kpis_daily(company_entity_id uuid,platform text,campaign_id text,campaign_name text,day_date date,synced_at timestamptz); alter table marketing_kpis_daily enable row level security; grant select on marketing_kpis_daily to authenticated,service_role;");
const report=files.find(n=>n.endsWith('_silo_attribution_report.sql'));
if(report)await db.exec(await readFile(new URL('../../supabase/migrations/'+report,import.meta.url),'utf8'));
const discounts=files.find(n=>n.endsWith('_attribution_discount_codes.sql'));
if(report&&discounts){
 let sql=await readFile(new URL('../../supabase/migrations/'+discounts,import.meta.url),'utf8');
 if(process.env.ATTRIBUTION_DB_MUTATION==='discounts')sql=sql.replaceAll("jsonb_typeof(o.evidence->'order'->'discountCodes')='array'","true");
 await db.exec(sql);await db.exec(sql);
}
const co='00000000-0000-0000-0000-000000000001',other='00000000-0000-0000-0000-000000000002',conn='00000000-0000-0000-0000-000000000003';
await db.query('insert into entities values($1),($2)',[co,other]);await db.query('insert into shopify_connections values($1,$2)',[conn,co]);
await db.exec('grant select on shopify_connections to service_role');
const publish=(net=-100,stamp='2026-10-01T00:00:00Z',id='1')=>db.query(`select publish_shopify_attribution_day($1,'2026-09-01','USD','America/Los_Angeles',$2::jsonb,$3::jsonb,$4,-100,$5) as ok`,[conn,JSON.stringify([{order_id:id,net_cents:-100,total_cents:-100}]),JSON.stringify([{order_id:id,evidence:{order:{customerJourneySummary:{ready:true}}}}]),net,stamp]);
await db.exec('set role service_role');assert.equal((await publish()).rows[0].ok,true);
if(report){
 await db.exec('reset role');
 await db.query("insert into marketing_kpis_daily values($1,'google','123','Spring','2026-03-01','2026-03-02'),($1,'google','123','Fall','2026-09-01','2026-09-02'),($1,'google','123','','2026-10-01','2026-10-02')",[co]);
 await db.exec('set role service_role');
 assert.equal((await db.query('select campaign_name from silo_attribution_campaigns_v')).rows[0].campaign_name,'Fall');
}
assert.equal((await publish(-100,'2026-09-01T00:00:00Z','2')).rows[0].ok,false);
await assert.rejects(publish(0,'2026-10-02T00:00:00Z'),/mismatch/);
assert.equal((await db.query('select ledger from shopify_attribution_days')).rows[0].ledger[0].order_id,'1');
assert.equal((await publish(-100,'2026-10-02T00:00:00Z','2')).rows[0].ok,true);
assert.equal((await db.query('select ledger from shopify_attribution_days')).rows[0].ledger.length,1);
await db.exec('reset role; set role authenticated');await db.query("select set_config('test.company',$1,false)",[co]);
assert.equal((await db.query('select * from shopify_attribution_days')).rows.length,1);
if(report){const rows=(await db.query('select window_days,sum(net_cents) as net from silo_attribution_ledger_v group by window_days')).rows;assert.equal(rows.length,4);for(const r of rows)assert.equal(Number(r.net),-100);}
if(report){
 // The Attribution page's own projection, run against the real view. Its unit tests feed the
 // loader mock rows, so this is the only place that SQL executes: every column it keeps must
 // match `select *`, and an allocation holding none of the kept keys must stay an empty object,
 // which is what keeps such an order reading as backfilled rather than "Model not backfilled".
 // The Attribution page no longer reads silo_attribution_ledger_v: under RLS that view's join to
 // shopify_attribution_orders hash-joins every order row the store has (461,190 rows, 4.7s per
 // request on production 2026-12-02), so the page collects the day's order ids into a MATERIALIZED
 // cte and looks the orders up BY ID instead. The view stays the public/report-engine surface, so
 // what must hold is that the two agree ROW FOR ROW. Both run here against the real tables.
 const {dayLedgerQuery}=await import('../../v2/silo-attribution-report.js');
 const KEPT=['assignment','assisting_channels','campaign','campaign_name','channel','introduced_channel','introduced_visit_id','medium','reason','source','visit_id','window_days'];
 const scope=` where company_entity_id='${co}'::uuid and connection_id='${conn}'::uuid and window_days=30 and day='2026-09-01'::date order by order_id`;
 const fast=async()=>{
  const chunks=(await db.query(dayLedgerQuery(co,conn,'2026-09-01',30))).rows;
  const out=[];
  for(const c of chunks.sort((a,b)=>Number(a.chunk)-Number(b.chunk)))out.push(...c.rows);
  return out;
 };
 const same=(a,b,why)=>{
  assert.ok(a.length&&a.length===b.length,`${why}: the fast read must return the same rows as the view`);
  for(const [i,row] of a.entries()){
   assert.equal(row.order_id,b[i].order_id,`${why}: order_id`);
   assert.equal(row.order_name,b[i].order_name,`${why}: order_name`);
   assert.equal(row.channel,b[i].channel,`${why}: channel`);
   // The view ships the WHOLE allocation; the page keeps only the keys it reads (15MB of a 30-day
   // store's 25MB was unread model internals), so the view's side is narrowed the same way here.
   assert.deepEqual(row.allocation,b[i].allocation==null?null:Object.fromEntries(Object.entries(b[i].allocation).filter(([k])=>KEPT.includes(k))),`${why}: allocation`);
   for(const cents of ['net_cents','total_cents'])assert.equal(Number(row[cents]),Number(b[i][cents]),`${why}: ${cents}`);
   for(const at of ['extracted_at','evidence_fetched_at'])
    assert.equal(row[at]==null?null:Date.parse(row[at]),b[i][at]==null?null:Date.parse(b[i][at]),`${why}: ${at}`);
  }
 };
 let projected=await fast(),full=(await db.query('select * from silo_attribution_ledger_v'+scope)).rows;
 same(projected,full,'baseline');
 for(const dropped of ['currency','shop_timezone','day','window_days'])assert.ok(!(dropped in projected[0]),`${dropped} is this request's own argument or comes from the daily controls, not from every ledger row`);
 await db.exec('reset role; set role service_role');
 await db.query(`update shopify_attribution_orders set evidence=evidence||'{"allocations":{"30":{"model_version":"1"}}}'::jsonb`);
 await db.exec("reset role; set role authenticated");await db.query("select set_config('test.company',$1,false)",[co]);
 projected=await fast();
 assert.deepEqual(projected[0].allocation,{},'an allocation with no kept keys must stay an empty object');
 same(projected,(await db.query('select * from silo_attribution_ledger_v'+scope)).rows,'allocation with no kept keys');
 await db.exec('reset role; set role service_role');
 await db.query(`update shopify_attribution_orders set evidence=evidence-'allocations'`);
 await db.exec("reset role; set role authenticated");await db.query("select set_config('test.company',$1,false)",[co]);
 projected=await fast();
 assert.equal(projected[0].allocation,null,'a missing allocation must stay null');
 same(projected,(await db.query('select * from silo_attribution_ledger_v'+scope)).rows,'missing allocation');
 // A ledger entry whose order row is gone kept its figures and read as Unattributed through the
 // view's LEFT JOIN. The id-join must keep doing that, or a deleted order would vanish from the
 // day and the reconciliation against the control row would fail instead.
 await db.exec('reset role; set role service_role');
 await db.exec('create temp table _kept_orders as select * from shopify_attribution_orders');
 await db.query('delete from shopify_attribution_orders');
 await db.exec("reset role; set role authenticated");await db.query("select set_config('test.company',$1,false)",[co]);
 projected=await fast();
 assert.ok(projected.length,'a ledger entry with no order row must survive');
 assert.equal(projected[0].channel,'Unattributed');assert.equal(projected[0].order_name,null);assert.equal(projected[0].allocation,null);
 same(projected,(await db.query('select * from silo_attribution_ledger_v'+scope)).rows,'order row deleted');
 await db.exec('reset role; set role service_role');
 await db.exec('insert into shopify_attribution_orders select * from _kept_orders; drop table _kept_orders');
 await db.exec("reset role; set role authenticated");await db.query("select set_config('test.company',$1,false)",[co]);
 await db.exec("reset role; set role authenticated");await db.query("select set_config('test.company',$1,false)",[co]);
}
if(report){
 // The journey read's SQL projection, run against the real view's table: the page classifies the
 // visits it gets back, so what must hold is that the projected journey yields the same visits,
 // with the same classification, as the whole stored blob. Visits repeated as firstVisit and
 // lastVisit collapse, a moment that is not a CustomerVisit is dropped in SQL instead of in the
 // page, and no field classify() reads is left behind.
 const {journeyQuery,decodeJourneys}=await import('../../v2/silo-attribution-overview.js');
 const {journeyVisits,classify}=await import('../../v2/silo-attribution-model.js');
 const visit=(n,extra={})=>({id:'gid://shopify/CustomerVisit/'+n,occurredAt:`2026-09-0${n}T10:00:00Z`,source:'https://facebook.com/',sourceType:null,referrerUrl:'https://facebook.com/',landingPage:'https://shop.test/products/cap',utmParameters:{source:'facebook',medium:'paid',campaign:'fall',content:'ad-1',term:''},__typename:'CustomerVisit',...extra});
 // Visit 5 classifies from its referrer alone and visit 6 from its sourceType, so a field
 // dropped from the request changes a channel rather than nothing.
 // Visit 7 carries nothing but Snapchat's stored click id in its `clicks` object, so the dictionary dropping that field
 // changes a channel from Snapchat Ads to nothing at all rather than changing no test.
 // Visit 8 is the SAME click id in the shape v1.3 stored it -- a bare `sccid` on the visit and no
 // `clicks` object. Evidence written while v1.3 was live is never rewritten (the collector
 // re-derives allocations from what is STORED), so the dictionary has to carry both spellings or
 // a Snap click already in the database stops being paid evidence the day this ships.
 // Visit 9 is TikTok's `ttclid` and nothing else, which needs NO new dictionary element because it
 // rides inside the same `clicks` object -- and that is exactly why it is pinned here: the SQL
 // sends `clicks` whole, so anyone narrowing it to named keys would take this channel off every
 // TikTok ad click without touching the element count any other assertion reads.
 const nodes=[visit(1),visit(2),visit(3,{__typename:'CustomerPageView'}),{occurredAt:'2026-09-04T10:00:00Z'},
  visit(5,{source:'',referrerUrl:'https://l.facebook.com/',utmParameters:{source:'',medium:'',campaign:'',content:'',term:''}}),
  visit(6,{source:'',referrerUrl:'',sourceType:'SEO',utmParameters:{source:'',medium:'',campaign:'',content:'',term:''}}),
  visit(7,{source:'',referrerUrl:'',sourceType:null,clicks:{sccid:'present'},utmParameters:{source:'',medium:'',campaign:'',content:'',term:''}}),
  visit(8,{source:'',referrerUrl:'',sourceType:null,sccid:'present',utmParameters:{source:'',medium:'',campaign:'',content:'',term:''}}),
  visit(9,{source:'',referrerUrl:'',sourceType:null,clicks:{ttclid:'present'},utmParameters:{source:'',medium:'',campaign:'',content:'',term:''}})];
 // firstVisit and lastVisit are STALE copies that disagree with the nodes: journeyVisits() keeps
 // the last copy of a repeated id (Map.set), so the SQL dedup has to keep the last one too, or a
 // visit would classify differently in the page than it does here.
 const stale=utm=>({...visit(1),utmParameters:{source:utm,medium:'paid',campaign:'',content:'',term:''}});
 const order={id:'gid://shopify/Order/1',name:'#1',createdAt:'2026-09-05T10:00:00Z',sourceName:'web',customerJourneySummary:{ready:true,firstVisit:stale('google'),lastVisit:{...visit(2),utmParameters:{source:'redo',medium:'sms',campaign:'',content:'',term:''}},moments:{pageInfo:{hasNextPage:false},nodes}}};
 await db.exec('reset role; set role service_role');
 const orderId=(await db.query('select order_id from shopify_attribution_orders limit 1')).rows[0].order_id;
 await db.query('update shopify_attribution_orders set evidence=$1::jsonb where order_id=$2',[JSON.stringify({order,own_hosts:['shop.test']}),orderId]);
 await db.exec('reset role; set role authenticated');await db.query("select set_config('test.company',$1,false)",[co]);
 // The request now sends dictionaries plus one compact entry per order, in ONE row, so the SQL
 // and the page's decoder are two halves of one thing and are tested as one: the decoded journey
 // must classify identically to the whole stored blob, visit for visit.
 const answer=(await db.query(journeyQuery(co,conn,[orderId]))).rows;
 assert.equal(answer.length,1,'dictionaries and orders arrive as one row');
 const decoded=decodeJourneys(answer[0],co,conn);
 assert.equal(decoded.length,1,'the request must return the order');
 // channel and reason are what the rollup reads from classify(); its campaign/content/term
 // outputs come from UTM fields this request deliberately does not send and nothing here uses.
 const shape=o=>journeyVisits(o).map(v=>{const c=classify(v,{ownHosts:['shop.test']});return {id:v.id,at:Date.parse(v.occurredAt),channel:c.channel,reason:c.reason};});
 assert.deepEqual(shape(decoded[0].evidence.order),shape(order),'the decoded journey must classify identically to the whole blob');
 assert.equal(shape(decoded[0].evidence.order).length,7,'seven visits survive: a repeat, a non-visit moment and a moment without an id are dropped');
 // Visit 1 keeps the nodes copy (Meta Ads, not the stale google firstVisit) and visit 2 keeps the
 // lastVisit copy (Redo SMS, not the nodes copy), in both the decoded journey and the whole blob.
 assert.deepEqual(shape(decoded[0].evidence.order).map(v=>v.channel),['Meta Ads','Redo SMS','Meta Social — Unspecified','Organic Search','Snapchat Ads','Snapchat Ads','TikTok Ads']);
 // And the cached classification the decoder attaches is that same call.
 for(const v of decoded[0].evidence.order.customerJourneySummary.moments.nodes){
  const direct=classify(v,{ownHosts:['shop.test']});
  assert.equal(v.__classified.channel,direct.channel,`cached channel for ${v.id}`);
  assert.equal(v.__classified.reason,direct.reason,`cached reason for ${v.id}`);
 }
 assert.equal(answer[0].visit_id_prefix,'gid://shopify/CustomerVisit/','the shared id prefix is sent once, not 231,579 times');
 // Deduped in SQL, not left to the page: the repeats are what made this payload worth trimming.
 assert.equal(decoded[0].evidence.order.customerJourneySummary.moments.nodes.length,7,'the visits must already be deduped in SQL');
 assert.equal(decoded[0].evidence.order.customerJourneySummary.ready,true);
 assert.equal(decoded[0].evidence.order.customerJourneySummary.moments.pageInfo.hasNextPage,false);
 assert.deepEqual(decoded[0].evidence.own_hosts,['shop.test']);
 assert.equal(decoded[0].evidence.order.id,'gid://shopify/Order/1','the order gid is sent, not rebuilt from its key, so the identity check still checks something');
 // The fields classify() reads, sent ONCE per distinct combination. The surviving visits of this
 // one order happen to differ from each other in every field.
 assert.ok(Array.isArray(answer[0].combinations)&&answer[0].combinations.length===7,'one dictionary entry per distinct combination, and these seven visits differ in all of them');
 assert.ok(answer[0].combinations.every(c=>c.length===7));
 assert.equal(answer[0].combinations.filter(c=>c[5]&&c[5].sccid==='present').length,1,'the stored visit click ids travel in the dictionary');
 assert.equal(answer[0].combinations.filter(c=>c[5]&&c[5].ttclid==='present').length,1,'every key of `clicks` travels, not a named few');
 assert.equal(answer[0].combinations.filter(c=>c[6]==='present').length,1,'and so does the v1.3 marker they replaced, which stored evidence still carries');
 assert.deepEqual(answer[0].hostsets,[['shop.test']]);
 const text=JSON.stringify(answer[0]);
 for(const dropped of ['sourceName','__typename','firstVisit','lastVisit','landingPage','products/cap','fall','ad-1'])
  assert.ok(!text.includes(dropped),`${dropped} is not read by the rollup and must not be sent`);
 // A stored date PostgreSQL cannot parse must not reject the request. Casting these in SQL did,
 // and one such visit in years of evidence would have stopped the page loading entirely -- which
 // is only provable against a real server, so it is proved here: the request still answers, the
 // value comes back exactly as stored, and the page's own per-order chronology check excludes
 // that order alone.
 await db.exec('reset role; set role service_role');
 await db.query(`update shopify_attribution_orders set evidence=jsonb_set(evidence,'{order,customerJourneySummary,moments,nodes,0,occurredAt}','"not a date"'::jsonb) where order_id=$1`,[orderId]);
 await db.exec("reset role; set role authenticated");await db.query("select set_config('test.company',$1,false)",[co]);
 const withBadDate=(await db.query(journeyQuery(co,conn,[orderId]))).rows;
 assert.equal(withBadDate.length,1,'an unparseable stored date must not reject the request');
 const badDecoded=decodeJourneys(withBadDate[0],co,conn);
 assert.ok(badDecoded[0].evidence.order.customerJourneySummary.moments.nodes.some(v=>v.occurredAt==='not a date'),'the stored value must arrive exactly as stored');
 // Date.parse() of that value is what decides, exactly as it did when the whole blob was sent;
 // the per-order 'Invalid chronology' exclusion it produces is proved in the unit suite.
 assert.ok(Number.isNaN(Date.parse(badDecoded[0].evidence.order.customerJourneySummary.moments.nodes.find(v=>v.occurredAt==='not a date').occurredAt)));
 // And a date that is simply absent must stay absent rather than becoming an epoch.
 await db.exec('reset role; set role service_role');
 await db.query(`update shopify_attribution_orders set evidence=jsonb_set(evidence#-'{order,customerJourneySummary,moments,nodes,0,occurredAt}','{order,createdAt}','null'::jsonb) where order_id=$1`,[orderId]);
 await db.exec("reset role; set role authenticated");await db.query("select set_config('test.company',$1,false)",[co]);
 const missing=decodeJourneys((await db.query(journeyQuery(co,conn,[orderId]))).rows[0],co,conn);
 assert.equal(missing[0].evidence.order.createdAt,null,'a null createdAt must stay null, not 1970');
 assert.equal(missing[0].evidence.order.customerJourneySummary.moments.nodes[0].occurredAt,null,'a missing occurredAt must stay null, not 1970');
 // The referrer is cut to its origin, which is all domain() keeps.
 assert.ok(text.includes('https://l.facebook.com')&&!text.includes('https://l.facebook.com/'),'the referrer must arrive cut to its origin');
}
if(report&&discounts){
 // Codes ride along on the evidence the journey fetch already stores, so the view must report
 // three states apart: an array of codes, an order collected with none, and evidence written
 // before the sync captured codes at all. The last is NOT "no code used" -- coalescing it to an
 // empty array would turn every pre-change order into a sale that bought nothing on a code.
 const codes=async()=>{
  await db.exec('reset role; set role authenticated');await db.query("select set_config('test.company',$1,false)",[co]);
  const rows=(await db.query("select distinct discount_codes, discount_code from silo_attribution_ledger_v where day='2026-09-01'::date")).rows;
  assert.equal(rows.length,1,'one order, one code shape');
  return rows[0];
 };
 const setEvidence=async order=>{
  await db.exec('reset role; set role service_role');
  await db.query('update shopify_attribution_orders set evidence=jsonb_set(evidence,$1,$2::jsonb)',['{order}',JSON.stringify(order)]);
 };
 await setEvidence({name:'#1',discountCodes:['TEAM50','PRESTON30']});
 assert.deepEqual((await codes()).discount_codes,['TEAM50','PRESTON30'],'every applied code is kept');
 assert.equal((await codes()).discount_code,'TEAM50','the first code applied is the one to group on');
 await setEvidence({name:'#1',discountCodes:[]});
 assert.deepEqual((await codes()).discount_codes,[],'an order collected with no code is an empty array');
 assert.equal((await codes()).discount_code,null,'no code to group on');
 await setEvidence({name:'#1'});
 assert.equal((await codes()).discount_codes,null,'evidence from before the change is NOT MEASURED, not empty');
 assert.equal((await codes()).discount_code,null);
 // A non-array value is malformed evidence, not a code list to read through.
 await setEvidence({name:'#1',discountCodes:'TEAM50'});
 assert.equal((await codes()).discount_codes,null,'a malformed discountCodes must read as not measured');
 await setEvidence({name:'#1',discountCodes:['TEAM50']});
 await db.exec('reset role; set role authenticated');await db.query("select set_config('test.company',$1,false)",[co]);
 // The page's own projection must be unaffected by the new columns.
 const {dayLedgerQuery}=await import('../../v2/silo-attribution-report.js');
 const chunk=(await db.query(dayLedgerQuery(co,conn,'2026-09-01',30))).rows[0];
 const projected=chunk.rows[0];
 for(const added of ['discount_codes','discount_code'])assert.ok(!(added in projected),`${added} must not be added to the Attribution page's payload`);
}
// ---- Chunked publish (20261105060000): a day too large to send in one request ----
// The request is split; the COMMIT is not. Chunks land in a staging table no reader can
// reach, and finalize promotes them into the evidence table and writes the day row in one
// transaction. Review cycle 1 of #1142 is why: writing evidence in place would have
// changed an already-published day's channels chunk by chunk.
{
 await db.exec('reset role');
 const chunked=files.find(n=>n.endsWith('_attribution_chunked_publish.sql'));
 assert.ok(chunked,'the chunked publish migration must be present');
 let sql=await readFile(new URL('../../supabase/migrations/'+chunked,import.meta.url),'utf8');
 if(process.env.ATTRIBUTION_DB_MUTATION==='chunked_evidence')
  sql=sql.replace(" raise exception 'Missing order evidence'; end if;"," null; end if;");
 if(process.env.ATTRIBUTION_DB_MUTATION==='chunked_downgrade')
  sql=sql.replace(" and not coalesce((excluded.evidence#>>'{order,customerJourneySummary,ready}')::boolean,false));"," and false);");
 // The design review cycle 1 rejected, restored in full: chunks written straight into the
 // live evidence table, with finalize judging presence there. Each chunk then commits on
 // its own, so a part-staged refresh of an already-published day moves that day.
 if(process.env.ATTRIBUTION_DB_MUTATION==='chunked_inplace'){
  sql=sql.replace(` insert into public.shopify_attribution_orders_staged(company_entity_id,connection_id,day,order_id,evidence,extracted_at)
 select co,p_connection,p_day,o->>'order_id',o->'evidence',p_extracted from jsonb_array_elements(p_orders) o
 on conflict(connection_id,day,order_id) do update set evidence=excluded.evidence,extracted_at=excluded.extracted_at;`,
   ` insert into public.shopify_attribution_orders(company_entity_id,connection_id,order_id,evidence,fetched_at)
 select co,p_connection,o->>'order_id',o->'evidence',p_extracted from jsonb_array_elements(p_orders) o
 on conflict(connection_id,order_id) do update set evidence=excluded.evidence,fetched_at=excluded.fetched_at;`);
  sql=sql.replace(`public.shopify_attribution_orders_staged s
            where s.connection_id=p_connection and s.day=p_day
              and s.order_id=l->>'order_id' and s.extracted_at=p_extracted`,
   `public.shopify_attribution_orders o2
            where o2.connection_id=p_connection and o2.order_id=l->>'order_id'`);
 }
 await db.exec(sql);await db.exec(sql);

 await db.exec('reset role; set role service_role');
 const d2='2026-09-02',d3='2026-09-03';
 const stage=(day,orders,stamp)=>db.query('select stage_shopify_attribution_orders($1,$2,$3::jsonb,$4) as n',[conn,day,JSON.stringify(orders),stamp]);
 const finalize=(day,ledger,net,total,stamp)=>db.query('select finalize_shopify_attribution_day($1,$2,$3,$4,$5::jsonb,$6,$7,$8) as ok',
  [conn,day,'USD','America/Los_Angeles',JSON.stringify(ledger),net,total,stamp]);
 const ev=(id,channel='Meta Ads',ready=true)=>({order_id:id,
  evidence:{order:{name:'#'+id,customerJourneySummary:{ready}},allocations:{30:{channel}}}});
 const line=id=>({order_id:id,net_cents:-100,total_cents:-100});
 const channelOf=async(day,id)=>report
  ? (await db.query('select channel from silo_attribution_ledger_v where day=$1 and order_id=$2 and window_days=30',[day,id])).rows[0]?.channel
  : null;
 const stampOf=async day=>(await db.query('select extracted_at from shopify_attribution_days where day=$1',[day])).rows[0]?.extracted_at;

 // Nothing lands until every order the day names has evidence from THIS extraction.
 await assert.rejects(finalize(d2,[line('a')],-100,-100,'2026-10-05T00:00:00Z'),/Missing order evidence/);
 assert.equal(Number((await db.query('select count(*) c from shopify_attribution_days where day=$1',[d2])).rows[0].c),0,
  'a refused finalize leaves no day row behind');

 // Staged evidence is not evidence: it reaches no reader and no table a reader joins.
 const evidenceRows=async()=>Number((await db.query('select count(*) c from shopify_attribution_orders')).rows[0].c);
 const beforeStaging=await evidenceRows();
 assert.equal((await stage(d2,[ev('a'),ev('b')],'2026-10-05T00:00:00Z')).rows[0].n,2);
 assert.equal(await evidenceRows(),beforeStaging,'staging writes nothing into the evidence table');
 if(report)assert.equal(Number((await db.query('select count(*) c from silo_attribution_ledger_v where day=$1',[d2])).rows[0].c),0,
  'staged evidence with no day row must not reach the ledger');

 await assert.rejects(finalize(d2,[line('a'),line('b')],0,-200,'2026-10-05T00:00:00Z'),/Revenue or identity mismatch/);
 assert.equal((await finalize(d2,[line('a'),line('b')],-200,-200,'2026-10-05T00:00:00Z')).rows[0].ok,true);
 assert.equal(Number((await db.query('select net_cents from shopify_attribution_days where day=$1',[d2])).rows[0].net_cents),-200);
 assert.equal(await channelOf(d2,'a'),report?'Meta Ads':null);
 assert.equal(Number((await db.query('select count(*) c from shopify_attribution_orders_staged')).rows[0].c),0,
  'a finalized day leaves no staging behind');

 // THE REGRESSION review cycle 1 asked for. Re-collect a day that is already published,
 // stage only its first chunk with a different channel, and fail before the rest: the
 // published day must read exactly as it did, timestamp included.
 const before=await stampOf(d2);
 assert.equal((await stage(d2,[ev('a','Google Ads')],'2026-10-09T00:00:00Z')).rows[0].n,1);
 assert.equal(await channelOf(d2,'a'),report?'Meta Ads':null,'a partly staged refresh must not move a published day');
 assert.deepEqual(await stampOf(d2),before,'nor its extraction stamp');
 await assert.rejects(finalize(d2,[line('a'),line('b')],-200,-200,'2026-10-09T00:00:00Z'),/Missing order evidence/);
 assert.equal(await channelOf(d2,'a'),report?'Meta Ads':null,'and a refused finalize changes nothing either');
 assert.deepEqual(await stampOf(d2),before);
 // Complete the refresh and the whole day moves at once.
 await stage(d2,[ev('b','Google Ads')],'2026-10-09T00:00:00Z');
 assert.equal((await finalize(d2,[line('a'),line('b')],-200,-200,'2026-10-09T00:00:00Z')).rows[0].ok,true);
 assert.equal(await channelOf(d2,'a'),report?'Google Ads':null);
 assert.equal(await channelOf(d2,'b'),report?'Google Ads':null);

 // An order whose evidence another published day also joins is equally untouched while
 // a second day is only part-staged.
 await stage(d3,[ev('a','Attentive SMS')],'2026-10-10T00:00:00Z');
 assert.equal(await channelOf(d2,'a'),report?'Google Ads':null,"another day's staging must not reach a published day");
 await db.query('delete from shopify_attribution_orders_staged where day=$1',[d3]);

 // Same supersede rule as the whole-day publish: an older extraction is refused, not
 // raised, and its staging is cleared rather than left for nobody.
 await stage(d2,[ev('a','Referral'),ev('b','Referral')],'2026-10-08T00:00:00Z');
 assert.equal((await finalize(d2,[line('a'),line('b')],-200,-200,'2026-10-08T00:00:00Z')).rows[0].ok,false);
 assert.equal(await channelOf(d2,'a'),report?'Google Ads':null,'a superseded finalize promotes nothing');
 assert.equal(Number((await db.query('select count(*) c from shopify_attribution_orders_staged')).rows[0].c),0,
  'a superseded run clears its own staging');

 // A chunk must be internally coherent before any of it is written.
 await assert.rejects(stage(d2,[ev('c'),ev('c')],'2026-10-11T00:00:00Z'),/Duplicate evidence/);
 await assert.rejects(stage(d2,[{order_id:'',evidence:{}}],'2026-10-11T00:00:00Z'),/Invalid evidence chunk/);
 await assert.rejects(stage(d2,[{order_id:'c'}],'2026-10-11T00:00:00Z'),/Invalid evidence chunk/);
 assert.equal(Number((await db.query("select count(*) c from shopify_attribution_orders_staged where order_id='c'")).rows[0].c),0);

 // The ready-journey downgrade guard survives promotion, exactly as in the whole-day path.
 await stage(d3,[ev('e'),ev('a','Google Ads')],'2026-10-12T00:00:00Z');
 assert.equal((await finalize(d3,[line('e'),line('a')],-200,-200,'2026-10-12T00:00:00Z')).rows[0].ok,true);
 await stage(d3,[{...ev('e','Google Ads',false)},ev('a','Google Ads')],'2026-10-13T00:00:00Z');
 assert.equal((await finalize(d3,[line('e'),line('a')],-200,-200,'2026-10-13T00:00:00Z')).rows[0].ok,true);
 assert.equal((await db.query("select evidence#>>'{order,customerJourneySummary,ready}' r from shopify_attribution_orders where order_id='e'")).rows[0].r,'true',
  'a ready journey is never downgraded by a later extraction');

 await db.exec('reset role');
 for(const role of ['anon','authenticated']) {
  await db.exec('set role '+role);
  await assert.rejects(db.query('select stage_shopify_attribution_orders($1,$2,$3::jsonb,$4)',[conn,d2,'[]','2026-10-05T00:00:00Z']),/permission denied/);
  await assert.rejects(db.query('select finalize_shopify_attribution_day($1,$2,$3,$4,$5::jsonb,$6,$7,$8)',[conn,d2,'USD','UTC','[]',0,0,'2026-10-05T00:00:00Z']),/permission denied/);
  await assert.rejects(db.query('select * from shopify_attribution_orders_staged'),/permission denied/);
  await db.exec('reset role');
 }
 await db.exec('set role service_role');
 await db.query('delete from shopify_attribution_days where day in ($1,$2)',[d2,d3]);
 await db.query("delete from shopify_attribution_orders where order_id in ('a','b','e')");
}

await db.exec('reset role; set role authenticated');await db.query("select set_config('test.company',$1,false)",[co]);
await assert.rejects(publish(),/permission denied/);
await assert.rejects(db.exec('delete from shopify_attribution_orders'),/permission denied/);
await db.query("select set_config('test.company',$1,false)",[other]);
assert.equal((await db.query('select * from shopify_attribution_days')).rows.length,0);
assert.equal((await db.query('select * from shopify_attribution_orders')).rows.length,0);
// The journey read goes through the reporting engine now, so prove that path is RLS-bounded too.
if(report){
 const {journeyQuery,decodeJourneys}=await import('../../v2/silo-attribution-overview.js');
 // The answer is always ONE row of dictionaries and orders, so "read nothing" is an empty
 // `orders` array rather than no row -- and the decoder must turn that into no records, not an
 // error, because a period whose orders another tenant cannot see must read as absent evidence.
 const blocked=(await db.query(journeyQuery(co,conn,['1','2']))).rows;
 assert.equal(blocked.length,1);
 assert.deepEqual(blocked[0].orders,[],'another company must read no journeys');
 assert.deepEqual(decodeJourneys(blocked[0],co,conn),[]);
}
if(report)assert.equal((await db.query('select * from silo_attribution_ledger_v')).rows.length,0);
await db.exec('reset role; set role anon');await assert.rejects(db.query('select * from shopify_attribution_days'),/permission denied/);
await db.close();console.log('Attribution DB: atomic replacement, stale writes, RLS and grants passed');
