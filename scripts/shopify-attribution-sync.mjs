// Manual bounded backfill, or opt-in scheduled trailing-seven-day refresh.
import { createClient } from '@supabase/supabase-js';
import { logJson } from './lib/public-log.mjs';
import { ensureShopifyAccessToken } from './lib/shopify-auth-lib.mjs';
import { shopifyGraphql,shopifyql,fetchWithRetry } from './lib/shopify-sync-core.mjs';
import { normalizeShopDomain } from './lib/shopify-auth-lib.mjs';
import { collectDay,dayRange } from './lib/shopify-attribution-evidence.mjs';

import { recordComponents } from './lib/shopify-attribution-components.mjs';
import {allocationWindows} from '../v2/silo-attribution-model.js';
import {loadCatalog} from './lib/silo-attribution-catalog.mjs';
import {coverageConfig,runCoverage,canPublish,storeToday} from './lib/shopify-attribution-coverage.mjs';

const env=process.env, scheduled=env.ATTRIBUTION_MODE === 'scheduled';
// Days at or below the threshold publish in the single call they always have; only a day
// too large to send whole takes the staged path.
//
// The default used to sit ABOVE the largest day ever published successfully (5,000 against
// 4,118), on the reasoning that nothing already working should change path. The first day
// past that ceiling proved the reasoning backwards: a 4,122-order day failed its single
// publish call on 2026-11-15 and again on 2026-11-17, landed on 2026-11-16, and so turned
// the nightly run red on two nights out of three while its own snapshot was fine. The
// single call is not reliable at that size for any store, so the default now sits BELOW
// the sizes that have been seen to fail: a day of more than 2,000 orders goes up in
// slices and still commits in one transaction. Raise it per repository only to reproduce
// the old path deliberately.
// An unset GitHub repo variable arrives as '' rather than undefined, and Number('') is 0.
const positive=(value,fallback)=>{const n=Number(value===undefined||value===''?fallback:value);if(!Number.isInteger(n)||n<1)throw Error('Publish chunking must be positive integers');return n;};
const publishChunk=positive(env.ATTRIBUTION_PUBLISH_CHUNK,500), publishThreshold=positive(env.ATTRIBUTION_PUBLISH_THRESHOLD,2000);
// Collection speed. Both batch sizes default to 1, which is the serial order-at-a-time path
// that has published every snapshot so far, so an unset variable changes nothing. A day used
// to be two sequential HTTP calls per order -- a 4,103-order day measured 32 minutes at a
// dead-flat 2.13 orders/sec, which is pure round-trip latency. Batching is the fix; the sizes
// are variables because the right journey batch depends on Shopify's calculated query cost,
// which has to be measured per shop rather than assumed.
const journeyBatch=positive(env.ATTRIBUTION_JOURNEY_BATCH,1), journeyMoments=positive(env.ATTRIBUTION_JOURNEY_MOMENTS,10);
const landingBatch=positive(env.ATTRIBUTION_LANDING_BATCH,1);
// REST caps a single ids= list at 250.
if(landingBatch>250)throw Error('Landing batch cannot exceed the REST page limit of 250');
const maxDayRows=positive(env.ATTRIBUTION_MAX_DAY_ROWS,10000);
// Incremental refresh. 0 is off, and off is what every run has done so far: collect every
// order of every day in the window. The nightly coverage run re-collects the trailing SEVEN
// days in full, so a store doing 4,000 orders a day re-read ~28,000 orders a night to learn
// almost nothing. Set to a number of days and an order whose evidence is younger than that,
// was readable, had a ready journey and has not been touched in Shopify since, is not
// fetched again. The number is also the staleness bound: every order in the window is still
// re-read within that many days, so nothing depends on assuming that a journey change moves
// an order's updatedAt.
const reuseMaxAgeDays=Number(env.ATTRIBUTION_REUSE_MAX_AGE_DAYS===undefined||env.ATTRIBUTION_REUSE_MAX_AGE_DAYS===''?0:env.ATTRIBUTION_REUSE_MAX_AGE_DAYS);
if(!Number.isInteger(reuseMaxAgeDays)||reuseMaxAgeDays<0||reuseMaxAgeDays>60)throw Error('Evidence reuse age must be 0-60 whole days');
const changeBatch=positive(env.ATTRIBUTION_CHANGE_BATCH,250);
const coverage=env.ATTRIBUTION_MODE === 'coverage';
if (coverage && env.ATTRIBUTION_COVERAGE_ENABLED !== 'true') {
  console.log('Attribution coverage disabled'); process.exit(0);
}
if (scheduled && env.ATTRIBUTION_SYNC_ENABLED !== 'true') {
  console.log('Attribution scheduled sync disabled'); process.exit(0);
}
if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || (!coverage && !env.ATTRIBUTION_CONNECTION_ID)) throw Error('Supabase credentials and one explicit connection required');
const db=createClient(env.SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
if (coverage) {
  if (env.ATTRIBUTION_START || env.ATTRIBUTION_END || env.ATTRIBUTION_CONNECTION_ID) throw Error('Coverage cannot also supply single-store inputs');
  const config=coverageConfig(env), catalogs=new Map();
  const checked=async query=>{const {data,error}=await query;if(error)throw Error('Coverage database operation failed');return data;};
  const result=await runCoverage({config,deadline:Date.now()+270*60*1000,
    listConnections:async()=>{
      const rows=[];
      for(let offset=0;;offset+=500){
        let q=db.from('shopify_connections').select('id,company_entity_id,is_active,sync_enabled').eq('is_active',true).eq('sync_enabled',true).order('id').range(offset,offset+499);
        if(!config.companies.includes('*'))q=q.in('company_entity_id',config.companies);
        const page=await checked(q);rows.push(...page);if(page.length<500)return rows;
      }
    },
    currentConnection:id=>checked(db.from('shopify_connections').select('*').eq('id',id).maybeSingle()),
    loadState:id=>checked(db.from('shopify_attribution_coverage').select('*').eq('connection_id',id).maybeSingle()),
    saveState:state=>checked(db.from('shopify_attribution_coverage').upsert(state,{onConflict:'connection_id'})),
    loadSnapshots:async(id,start)=>{
      const rows=[];
      for(let offset=0;;offset+=500){
        const page=await checked(db.from('shopify_attribution_days').select('day,extracted_at').eq('connection_id',id).gte('day',start).order('day').range(offset,offset+499));
        rows.push(...page);if(page.length<500)return rows;
      }
    },
    prepare:async connection=>{
      if(!normalizeShopDomain(connection.shop_domain))throw Error('Invalid Shopify domain');
      await ensureShopifyAccessToken(db,connection,{env:process.env});connection.api_version='2026-07';
      const shop=(await shopifyGraphql(connection,'query AttributionCalendar { shop { ianaTimezone } }')).shop;
      connection.coverageTimezone=shop.ianaTimezone;
      catalogs.set(connection.id,await loadCatalog(db,connection.company_entity_id));
      // The shop's own creation day, in the shop's own calendar, is the hard bottom of the
      // automatic history walk: there is nothing to collect for a day on which the store
      // did not exist. Asked SEPARATELY and best-effort on purpose -- a store's calendar is
      // what the run cannot proceed without, and no new field may ever be able to turn the
      // nightly run that keeps every store current into a failure. Unknown simply means the
      // walk is bounded by its configured depth alone.
      let createdDay=null;
      try{
        const born=Date.parse((await shopifyGraphql(connection,'query AttributionShopAge { shop { createdAt } }')).shop?.createdAt||'');
        if(Number.isFinite(born))createdDay=storeToday(shop.ianaTimezone,new Date(born));
      }catch{console.log(JSON.stringify({connection_id:connection.id,event:'shop_age_unavailable'}));}
      return {timeZone:shop.ianaTimezone,createdDay};
    },
    runDay:(connection,day)=>publishDay(connection,day,true,catalogs.get(connection.id),async()=>{
      const fresh=await checked(db.from('shopify_connections').select('*').eq('id',connection.id).maybeSingle());
      if(!canPublish(fresh,connection,config,day,storeToday(connection.coverageTimezone))) throw Error('Coverage eligibility changed');
    }),
  });
  if(result.failures)process.exitCode=1;
} else {
const {data:connection,error}=await db.from('shopify_connections').select('*').eq('id',env.ATTRIBUTION_CONNECTION_ID).single();
if(error || !connection?.is_active || !connection.sync_enabled) throw Error('Active sync-enabled connection required');
if (!normalizeShopDomain(connection.shop_domain)) throw Error('Invalid Shopify domain');
await ensureShopifyAccessToken(db,connection,{env:process.env});
// Pin the version measured by the pilot rather than an old connection default.
connection.api_version='2026-07';
let start=env.ATTRIBUTION_START,end=env.ATTRIBUTION_END;
if(scheduled){
  if(start || end)throw Error('Scheduled mode cannot also supply explicit dates');
  const shop=(await shopifyGraphql(connection,'query AttributionCalendar { shop { ianaTimezone } }')).shop;
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:shop.ianaTimezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const shift=n=>new Date(Date.parse(today)-n*86400000).toISOString().slice(0,10);
  start=shift(7);end=shift(1);
}
const catalog=await loadCatalog(db,connection.company_entity_id);
const days=dayRange(start,end),commit=scheduled || env.ATTRIBUTION_COMMIT === 'true';
for(const day of days){
  await publishDay(connection,day,commit,catalog);
}
}
async function publishDay(connection,day,commit,catalog,beforePublish=async()=>{}){
  console.log(JSON.stringify({day,status:'collecting',commit}));
  const result=await collectDay(connection,day,{
    ql:shopifyql,gql:shopifyGraphql,commit,decorate:evidence=>allocationWindows(evidence,catalog),
    chunk:publishChunk,threshold:publishThreshold,
    journeyBatch,landingBatch,journeyMoments,maxRows:maxDayRows,reuseMaxAgeDays,
    // What is already stored for these orders. Read in pages because a day's ledger can
    // run to five figures and PostgREST filters travel in the URL.
    storedEvidence:async ids=>{
      const out=new Map();
      for(let i=0;i<ids.length;i+=500){
        const {data,error}=await db.from('shopify_attribution_orders')
          .select('order_id,evidence,fetched_at').eq('connection_id',connection.id).in('order_id',ids.slice(i,i+500));
        if(error)throw Error('Stored evidence read failed: '+error.message);
        for(const row of data||[])out.set(String(row.order_id),{evidence:row.evidence,fetched_at:row.fetched_at});
      }
      return out;
    },
    // The cheap half of the decision: one tiny request per 250 orders asking nothing but
    // whether each has been touched since we last read it. Orders with nothing stored are
    // never asked about, so a first collection or a manual backfill pays nothing for this.
    orderChanges:async ids=>{
      const out=new Map();
      for(let i=0;i<ids.length;i+=changeBatch){
        const slice=ids.slice(i,i+changeBatch);
        const data=await shopifyGraphql(connection,'query AttributionOrderChanges($ids: [ID!]!) { nodes(ids: $ids) { __typename ... on Order { id updatedAt } } }',
          {ids:slice.map(id=>'gid://shopify/Order/'+id)});
        for(const node of data?.nodes||[]){
          if(node?.__typename==='Order'&&node.updatedAt)out.set(String(node.id).split('/').pop(),node.updatedAt);
        }
      }
      return out;
    },
    onReuse:info=>console.log(JSON.stringify({day,event:'evidence_reuse',...info})),
    // A journey batch that Shopify refuses halves itself and tries again, so a throttle
    // costs speed rather than the day. Logged so a batch size that is permanently too
    // large for this shop shows up as itself, not as the speedup mysteriously missing.
    onSplit:info=>console.log(JSON.stringify({day,event:'journey_batch_split',...info})),
    rest:async(c,id)=>{
      const response=await fetchWithRetry(`https://${c.shop_domain}/admin/api/${c.api_version}/orders/${id}.json?fields=id,landing_site`,{headers:{'X-Shopify-Access-Token':c.access_token}});
      if(!response.ok)throw Error('Order landing fetch failed: '+response.status);
      return (await response.json()).order;
    },
    // Many orders' landing sites in one call. A batch that fails for any reason returns
    // nothing rather than throwing, and fetchLandingSites() then re-asks each id the way it
    // always has -- so the worst case is today's speed, not a lost day. The refusal is
    // logged because a batch quietly degrading to serial would otherwise look like the
    // speedup simply not working.
    restBatch:async(c,ids)=>{
      const url=`https://${c.shop_domain}/admin/api/${c.api_version}/orders.json?ids=${ids.join(',')}&fields=id,landing_site&limit=${ids.length}&status=any`;
      let response;
      try{response=await fetchWithRetry(url,{headers:{'X-Shopify-Access-Token':c.access_token}});}
      catch{console.log(JSON.stringify({day,event:'landing_batch_unavailable',size:ids.length}));return [];}
      if(!response.ok){console.log(JSON.stringify({day,event:'landing_batch_refused',size:ids.length,status:response.status}));return [];}
      return (await response.json()).orders||[];
    },
    publish:async args=>{await beforePublish();const {data,error}=await db.rpc('publish_shopify_attribution_day',args);if(error)throw Error('Snapshot publication failed: '+error.message);if(!data)throw Error('Snapshot superseded by a newer extraction');},
    // Staging writes evidence only, which no reader can reach without a day row, but the
    // eligibility re-check still runs before every chunk and before the day lands: a
    // connection that loses eligibility mid-day stops writing at the next slice. That is
    // one extra connection read per chunk, twenty for the largest day we have.
    stage:async args=>{await beforePublish();const {error}=await db.rpc('stage_shopify_attribution_orders',args);if(error)throw Error('Evidence staging failed: '+error.message);},
    finalize:async args=>{await beforePublish();const {data,error}=await db.rpc('finalize_shopify_attribution_day',args);if(error)throw Error('Snapshot publication failed: '+error.message);if(!data)throw Error('Snapshot superseded by a newer extraction');},
    // Shopify's gross, discounts and returns for the same orders, for comparison only. The
    // status is logged; amounts never are, because these logs are public.
    afterPublish:(ledger,extracted)=>recordComponents({connection,day,ledger,extracted,ql:shopifyql,maxRows:maxDayRows,save:async args=>{
      await beforePublish();
      const {data,error}=await db.rpc('save_shopify_attribution_components',args);
      if(error)throw Error('Component save failed');
      return data;
    }}),
  });
  console.log(logJson({...result,status:'success'}));
}
