import {inFlight,retrying,retryBudget} from './silo-attribution-pool.js';
import {classify,journeyVisits} from './silo-attribution-model.js';
import {trendChart,platformMark} from './silo-attribution-visuals.js';
export {platformMark};
import {summarizeSpend,spendTotal} from './silo-attribution-spend.js';
import {mountOverview} from './silo-attribution-overview-ui.js';
import {mountJourneyMap} from './silo-attribution-journey-map-ui.js';
import {resolveCompareRange,formatDelta,deltaPct} from './silo-period-compare.js';
import {scopeReport,sanitizeTitleQuery,sanitizeCategory} from './silo-attribution-product-scope.js';
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function summarize(rows,controls,windowDays) {
  const unique=new Set(),byDay=new Map(),orders=new Map(),channels=new Map();
  if(!controls.length)throw Error('No published snapshots for this period');
  if(new Set(controls.map(d=>d.currency)).size!==1||new Set(controls.map(d=>d.shop_timezone)).size!==1)throw Error('Currency or store timezone changed within this period');
  for(const r of rows){
    if(r.window_days!==windowDays)throw Error('Mixed attribution windows');
    const key=r.day+'|'+r.order_id;if(unique.has(key))throw Error('Duplicate order/day revenue');unique.add(key);
    if(!Number.isSafeInteger(Number(r.net_cents))||!Number.isSafeInteger(Number(r.total_cents)))throw Error('Invalid revenue cents');
    const d=byDay.get(r.day)||{net:0,total:0,stamp:r.extracted_at};
    if(d.stamp!==r.extracted_at)throw Error('Snapshots changed during load; reload');
    d.net+=Number(r.net_cents);d.total+=Number(r.total_cents);byDay.set(r.day,d);
    const prior=orders.get(r.order_id);
    if(prior && (prior.channel!==r.channel || prior.evidence_fetched_at!==r.evidence_fetched_at))throw Error('Order evidence changed during load; reload');
    const a=prior||{...r,net_cents:0,total_cents:0};a.net_cents+=Number(r.net_cents);a.total_cents+=Number(r.total_cents);orders.set(r.order_id,a);
  }
  for(const c of controls){const d=byDay.get(c.day)||{net:0,total:0,stamp:c.extracted_at};if(d.stamp!==c.extracted_at||d.net!==Number(c.net_cents)||d.total!==Number(c.total_cents))throw Error('Shopify reconciliation failed; reload or refresh snapshots');byDay.delete(c.day);}
  if(byDay.size)throw Error('Revenue without a daily control');
  for(const a of orders.values()){
    const c=channels.get(a.channel)||{channel:a.channel,orders:0,net_cents:0,total_cents:0,introduced_orders:0,assisted_orders:0};
    c.orders++;c.net_cents+=a.net_cents;c.total_cents+=a.total_cents;channels.set(a.channel,c);
  }
  for(const a of orders.values()){
    for(const channel of new Set([a.allocation?.introduced_channel,...(a.allocation?.assisting_channels||[])].filter(Boolean))){
      const c=channels.get(channel)||{channel,orders:0,net_cents:0,total_cents:0,introduced_orders:0,assisted_orders:0};
      c.introduced_orders+=a.allocation?.introduced_channel===channel?1:0;
      c.assisted_orders+=(a.allocation?.assisting_channels||[]).includes(channel)?1:0;channels.set(channel,c);
    }
  }
  return {reconciliation:controls.map(c=>({...c,net_difference:0,total_difference:0})),orders:[...orders.values()],channels:[...channels.values()].sort((a,b)=>b.net_cents-a.net_cents),net:controls.reduce((s,c)=>s+Number(c.net_cents),0),total:controls.reduce((s,c)=>s+Number(c.total_cents),0),currency:controls[0].currency,timezone:controls[0].shop_timezone,days:controls.length};
}
export function journeyFlow(evidence,allocation,timezone,currency,netCents,windowDays=allocation?.window_days||30) {
  if(![7,14,30,60].includes(windowDays))throw Error('Unsupported journey window');
  const order=evidence.order,created=Date.parse(order.createdAt);
  const formatTime=value=>value&&Number.isFinite(Date.parse(value))?new Intl.DateTimeFormat('en-US',{timeZone:timezone,dateStyle:'medium',timeStyle:'short'}).format(new Date(value)):'Purchase time unavailable';
  const visits=journeyVisits(order).filter(v=>Date.parse(v.occurredAt)<=created);
  const steps=visits.map(v=>{
    let channel=classify(v,{ownHosts:evidence.own_hosts||[]}).channel||'Unknown source';
    const credited=v.id===allocation?.visit_id;
    if(credited)channel=allocation.channel;
    const inside=Date.parse(v.occurredAt)<=created&&Date.parse(v.occurredAt)>=created-windowDays*86400000;
    const roles=[credited?'Credited touch':null,v.id===allocation?.introduced_visit_id?'Introducing touch':null,!inside?'Outside selected window':null,inside&&channel==='Direct'?'Direct visit':null,inside&&!credited&&(allocation?.assisting_channels||[]).includes(channel)?'Assist':null].filter(Boolean);
    return `<li class="attr-step ${credited?'attr-step--credited':''} ${!inside?'attr-step--outside':''}"><div class="attr-node">${platformMark(channel)}</div><div class="attr-step-body"><div class="attr-step-title">${escapeHtml(channel)} ${roles.map(r=>`<span class="bcn-pill ${r==='Credited touch'?'bcn-pill--accent':''}">${escapeHtml(r)}</span>`).join(' ')}</div><div class="bcn-mono attr-time">${escapeHtml(formatTime(v.occurredAt))}</div><p>${escapeHtml(v.utmParameters?.campaign||'No campaign identified')}</p><div class="bcn-mono attr-evidence">${escapeHtml(v.utmParameters?.source||v.source||'Unknown')} · ${escapeHtml(v.utmParameters?.medium||'Unknown')}</div><div class="attr-url">${escapeHtml(v.landingPage||'No landing page')}</div></div></li>`;
  });
  if(!visits.length)steps.push('<li class="attr-step"><div class="attr-node">?</div><div class="attr-step-body">No captured visits. Missing evidence is not Direct.</div></li>');
  if(allocation?.assignment==='first_touch_fallback')steps.push(`<li class="attr-step attr-step--credited"><div class="attr-node">${platformMark(allocation.channel)}</div><div class="attr-step-body"><div class="attr-step-title">${escapeHtml(allocation.channel)} <span class="bcn-pill bcn-pill--accent">Credited first-touch fallback</span></div><div class="attr-time">Order landing evidence · visit time unavailable</div><p>${escapeHtml(allocation.campaign_name||allocation.campaign||'No campaign identified')}</p><div class="bcn-mono attr-evidence">${escapeHtml(allocation.source||'Unknown')} · ${escapeHtml(allocation.medium||'Unknown')}</div><div class="attr-url">${escapeHtml(evidence.raw?.landing_path||'No landing path')}</div></div></li>`);
  steps.push(`<li class="attr-step attr-step--purchase"><div class="attr-node">${platformMark('Shopify')}</div><div class="attr-step-body"><strong>Purchase ${escapeHtml(order.name)}</strong><div class="bcn-mono attr-time">${escapeHtml(formatTime(order.createdAt))}</div><p>${escapeHtml(new Intl.NumberFormat('en-US',{style:'currency',currency}).format(netCents/100))} net sales activity in the selected reporting period</p></div></li>`);
  const summary=`<div class="attr-journey-summary"><div class="attr-path-stage">${platformMark(allocation?.introduced_channel||'Unknown')}<small>Observed introduction</small><strong>${escapeHtml(allocation?.introduced_channel||'Not identified')}</strong></div><span class="attr-path-arrow">→</span><div class="attr-path-stage">${platformMark(allocation?.channel||'Unattributed')}<small>Revenue credit</small><strong>${escapeHtml(allocation?.channel||'Unattributed')}</strong></div><span class="attr-path-arrow">→</span><div class="attr-path-stage">${platformMark('Shopify')}<small>Purchase</small><strong>${escapeHtml(order.name)}</strong></div></div><p class="attr-context">Role summary for the ${windowDays}-day window. Other observed assists: ${escapeHtml((allocation?.assisting_channels||[]).join(', ')||'None identified')}.</p>`;
  // The visits were behind a disclosure inside a dialog that was itself a drill-in. Opening an
  // order means wanting its journey, so the journey is simply there.
  return summary+`<p class="attr-context bcn-mono attr-visit-count">${visits.length} observed visit${visits.length===1?'':'s'}</p><ol class="attr-flow" aria-label="Customer journey in chronological order">${steps.join('')}</ol>`;
}
// What one day of the ledger costs, and why it is not `select ... from silo_attribution_ledger_v`.
//
// The view LEFT JOINs each day's ledger entries to shopify_attribution_orders for the order name,
// the channel, the allocation and the evidence stamp. Under RLS that join cannot be a per-order
// primary-key lookup: the policy's `(select active_company_id())` becomes an InitPlan, which
// Postgres renders as a One-Time Filter above the scan, and a node under a One-Time Filter cannot
// be parameterised by the row being joined. So the planner hash-joins instead and reads EVERY
// order row the store has. Measured on production 2026-12-02 as the signed-in user: 461,190 rows
// scanned, 4.7s per request, warm -- and the reporting engine pages at 1000 rows, so Baseballism
// Online's 8,577-row Black Friday needed NINE of those scans. Four days run at once, they
// contend, and `chat_run_readonly_query`'s 30s statement_timeout fires: "canceling statement due
// to statement timeout" on a seven-day report (Blake, 2026-12-02).
//
// This does the same join the other way round, which is the way RLS can serve: read the day's
// ledger entries, collect their order ids into a MATERIALIZED cte, then look the orders up BY ID.
// An id list is a materialised set rather than a lateral, so the orders side becomes a nested
// loop on shopify_attribution_orders_pkey -- the same plan journeyQuery() already gets from its
// explicit id list. The same worst day: 0.67s, one request.
//
// One request per day, not nine: the day comes back as a handful of rows, each holding up to
// CHUNK_ROWS entries as a JSON array, grouped on the ledger array's own ordinality so the
// grouping needs no sort. The engine's 1000-row cap then bounds a day at 1000 * CHUNK_ROWS
// entries rather than 1000, which is two million, so the keyset walk this replaces is gone.
const ALLOCATION_KEYS=['assignment','assisting_channels','campaign','campaign_name','channel','introduced_channel','introduced_visit_id','medium','reason','source','visit_id','window_days'];
const CHUNK_ROWS=2000;
// Exported so a test can assert the shape that keeps the fast plan: the ids cte must be
// MATERIALIZED (without it Postgres inlines the subquery and the hash join comes back), and the
// orders side must be joined on that cte rather than on the day's lateral.
export const dayLedgerQuery=(companyId,connectionId,day,windowDays)=>`with entries as materialized (
 select d.extracted_at, (e.seen-1)/${CHUNK_ROWS} as chunk, e.value->>'order_id' as order_id,
  (e.value->>'net_cents')::bigint as net_cents, (e.value->>'total_cents')::bigint as total_cents
 from public.shopify_attribution_days d
 cross join lateral jsonb_array_elements(d.ledger) with ordinality e(value,seen)
 where d.company_entity_id='${companyId}'::uuid and d.connection_id='${connectionId}'::uuid and d.day='${day}'::date),
ids as materialized (select distinct order_id from entries),
meta as materialized (
 select o.order_id, (o.evidence->'order')->>'name' as order_name,
  coalesce(((o.evidence->'allocations')->'${windowDays}')->>'channel','Unattributed') as channel,
  case when (o.evidence->'allocations')->'${windowDays}' is null then null else coalesce((select jsonb_object_agg(k,v) from jsonb_each((o.evidence->'allocations')->'${windowDays}') a(k,v) where k in (${ALLOCATION_KEYS.map(k=>`'${k}'`).join(',')})),'{}'::jsonb) end as allocation,
  o.fetched_at
 from public.shopify_attribution_orders o join ids on ids.order_id=o.order_id
 where o.company_entity_id='${companyId}'::uuid and o.connection_id='${connectionId}'::uuid)
select en.chunk, json_agg(json_build_object(
  'order_id',en.order_id,'net_cents',en.net_cents,'total_cents',en.total_cents,'extracted_at',en.extracted_at,
  'order_name',m.order_name,'channel',coalesce(m.channel,'Unattributed'),
  'allocation',m.allocation,'evidence_fetched_at',m.fetched_at) order by en.order_id) as rows
from entries en left join meta m on m.order_id=en.order_id group by en.chunk order by en.chunk`;

export async function loadRows(db,companyId,connectionId,start,end,windowDays,onProgress) {
  if(![companyId,connectionId].every(v=>/^[0-9a-f-]{36}$/i.test(v))||![start,end].every(v=>/^\d{4}-\d{2}-\d{2}$/.test(v))||![7,14,30,60].includes(windowDays))throw Error('Invalid report filters');
  const {data:controls,error}=await db.from('shopify_attribution_days').select('day,currency,shop_timezone,net_cents,total_cents,extracted_at').eq('company_entity_id',companyId).eq('connection_id',connectionId).gte('day',start).lte('day',end).order('day');
  if(error)throw error;
  const expected=Math.round((Date.parse(end)-Date.parse(start))/86400000)+1;
  if(expected<1||expected>31)throw Error('Choose an inclusive period of 1–31 days');
  if(controls.length!==expected)throw Error('Some days have not been backfilled. No full-period report is available yet.');
  // One request per day, four in flight. Not a wide burst: a wide burst of concurrent report RPCs
  // is what made the WoW report cancel its own queries.
  // One budget for the whole period, not one per day -- see retryBudget().
  const budget=retryBudget();
  const loadDay=async (day,stopped)=>{
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('Unexpected snapshot day');
    // A cancelled day is retried, not fatal -- see retrying() in silo-attribution-pool.js. One
    // day out of 31 meeting its statement timeout used to lose the whole report.
    const data=await retrying(async()=>{
      const {data:d,error}=await db.rpc('chat_run_readonly_query',{query:dayLedgerQuery(companyId,connectionId,day,windowDays),p_offset:0});
      if(error)throw error;
      return d;
    },{stop:stopped,budget});
    if(!Array.isArray(data))throw Error('Unexpected reporting result');
    // A full page of CHUNKS is the engine's cap, which would be a silently truncated day.
    if(data.length>=1000)throw Error('Report row limit reached; choose a smaller period');
    const out=[];
    for(const chunk of data){
      if(!Array.isArray(chunk?.rows))throw Error('Unexpected reporting result');
      // The day and the window are this request's own arguments, not something the row carries,
      // so summarize() keeps checking exactly what it checked before.
      for(const row of chunk.rows)out.push({company_entity_id:companyId,connection_id:connectionId,day,window_days:windowDays,...row});
    }
    return out;
  };
  const rows=[];
  try{onProgress?.(0,controls.length);}catch{/* a broken signal never fails a report */}
  const parts=await inFlight(controls,4,(c,_i,stopped)=>loadDay(c.day,stopped),onProgress);
  for(const part of parts)rows.push(...part);
  return summarize(rows,controls,windowDays);
}
// `ai` is the optional AI summary card ({setData, clear}) from
// silo-attribution-ai-summary.js. Optional on purpose: without it the page is
// exactly what it was, which is also what happens if its configuration is
// missing.
//
// `matchProducts` / `listProductTypes` are optional product-scope hooks
// (silo-attribution-product-scope.js). Without them the Product / Category
// controls stay idle and the full report draws as before. `matchProducts` takes
// the PERIOD, not a list of order ids: one query for the whole window. The
// category list is read on first use of the control, never during a load, and once per store.
export function mountReport(root,{load,evidence,journeys,spend,ai=null,matchProducts=null,listProductTypes=null}) {
  let report=null,fullReport=null,priorReport=null,priorUnavailable=false,scopeNotice='',page=0,sequence=0,productTypes=[];
  const $=id=>root.querySelector('#'+id),money=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:report.currency}).format(n/100);
  const deltaClass=pct=>pct==null?'attr-kpi-delta--flat':pct>=0?'attr-kpi-delta--pos':'attr-kpi-delta--neg';
  function setDelta(id,current,prior,suffix=''){
    const el=$(id);if(!el)return;
    if(priorUnavailable){
      el.innerHTML=`<span class="attr-kpi-delta--flat">prior unavailable</span>${suffix?` · ${escapeHtml(suffix)}`:''}`;
      el.className='attr-kpi-note';return;
    }
    if(prior==null||priorReport==null){el.textContent=suffix;el.className='attr-kpi-note';return;}
    const label=formatDelta(current,prior,{empty:'no prior'});
    const pct=deltaPct(current,prior);
    el.innerHTML=`<span class="${deltaClass(pct)}">${escapeHtml(label)}</span>${suffix?` · ${escapeHtml(suffix)}`:''}`;
    el.className='attr-kpi-note';
  }
  function status(message,type='info'){$('status').textContent=message;$('status').className='bcn-status bcn-status--'+type;$('status').hidden=!message;}
  // One order per ROW, not per card. Three big cards across used a screen for nine orders and
  // repeated "Introduced / Credited / Purchased" nine times; the same information is four columns
  // read once at the top, and a page now holds 25 orders. Every order still opens its journey --
  // the row is the button -- and nothing that was on a card is missing from a row.
  const PAGE_SIZE=25;
  function drawOrders(){
    if(!report)return;
    const query=$('search').value.toLowerCase(),channel=$('channel').value,role=$('role').value;
    const plays=a=>role==='credited'?a.channel===channel:role==='started'?a.allocation?.introduced_channel===channel:[a.channel,a.allocation?.introduced_channel,...(a.allocation?.assisting_channels||[])].includes(channel);
    const rows=report.orders.filter(a=>(!channel||plays(a))&&[a.order_name,a.order_id,a.channel,a.allocation?.campaign_name,a.allocation?.campaign,a.allocation?.reason,a.product_hit].join(' ').toLowerCase().includes(query));
    page=Math.min(page,Math.max(0,Math.ceil(rows.length/PAGE_SIZE)-1));
    const cell=name=>`${platformMark(name)}<span>${escapeHtml(name)}</span>`;
    const showHit=report.scoped||rows.some(a=>a.product_hit);
    $('orders').innerHTML=rows.length
      ? `<div class="attr-table-wrap"><table class="bcn-table attr-order-table"><thead><tr><th>Order</th><th>Net sales</th><th>Introduced</th><th>Credited</th><th class="attr-assists">Other assists</th>${showHit?'<th class="attr-product">Product</th>':''}<th class="attr-open"></th></tr></thead><tbody>${rows.slice(page*PAGE_SIZE,page*PAGE_SIZE+PAGE_SIZE).map(a=>`<tr tabindex="0" role="button" data-order="${escapeHtml(a.order_id)}" title="Open this customer's journey"><td><strong>${escapeHtml(a.order_name||a.order_id)}</strong></td><td class="bcn-mono">${money(a.net_cents)}</td><td><span class="attr-chan">${cell(a.allocation?.introduced_channel||'Not identified')}</span></td><td><span class="attr-chan">${cell(a.channel)}</span></td><td class="attr-assists">${escapeHtml((a.allocation?.assisting_channels||[]).join(', ')||'None observed')}</td>${showHit?`<td class="attr-product">${escapeHtml(a.product_hit||'—')}</td>`:''}<td class="attr-open">Journey ↗</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="attr-context">No orders match these filters.</p>';
    $('count').textContent=`${rows.length.toLocaleString()} orders${channel?` where ${channel} ${role==='credited'?'was the last click':role==='started'?'started the journey':'appears'}`:''} · Page ${page+1} of ${Math.max(1,Math.ceil(rows.length/PAGE_SIZE))}`;
    $('previous').disabled=page===0;$('next').disabled=(page+1)*PAGE_SIZE>=rows.length;
  }
  function drawScopeChips(active){
    // Scope chips also carry a refused/failed product filter: #status is cleared at the end of
    // every successful refresh, so a too-many / match-error notice parked there vanishes once
    // journeys finish (Blake). The chip row sits next to the filled-in filters and survives.
    const box=$('scopechips');if(!box)return;
    if(!active&&!scopeNotice){box.hidden=true;box.innerHTML='';return;}
    const title=sanitizeTitleQuery($('product')?.value||'');
    const cat=sanitizeCategory($('category')?.value||'');
    const bits=[];
    if(title)bits.push(`<span class="bcn-pill bcn-pill--accent">Title · ${escapeHtml(title)}</span>`);
    if(cat)bits.push(`<span class="bcn-pill bcn-pill--accent">Category · ${escapeHtml(cat)}</span>`);
    if(active)bits.push(`<span>${(report?.orders.length||0).toLocaleString()} of ${(fullReport?.orders.length||0).toLocaleString()} orders</span>`);
    if(scopeNotice)bits.push(`<span class="attr-warn">${escapeHtml(scopeNotice)}</span>`);
    box.innerHTML=`<span>${active?'Journey scope':'Product filter'}</span>${bits.join('')}`;
    box.hidden=false;
  }
  function fillCategoryOptions(types){
    const sel=$('category');if(!sel)return;
    const keep=sel.value||'all';
    const opts=['<option value="all">All categories</option>',...types.map(t=>`<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`)];
    // Preserve a deep-linked category that this period's types have not listed yet
    // (e.g. the URL arrived before the type probe finished).
    if(keep&&keep!=='all'&&!types.includes(keep))opts.push(`<option value="${escapeHtml(keep)}">${escapeHtml(keep)}</option>`);
    sel.innerHTML=opts.join('');
    sel.value=[...sel.options].some(o=>o.value===keep)?keep:'all';
  }
  function draw(){
    $('trend').innerHTML=trendChart(report);
    $('net').textContent=money(report.net);$('ordercount').textContent=report.orders.length.toLocaleString();
    setDelta('netdelta',report.net,priorReport?.net,report.scoped?'product-scoped':'');
    setDelta('orderdelta',report.orders.length,priorReport?.orders?.length||null,'');
    // The tie-out was a sentence under the figures ("Matches Shopify for all 30 days · credit
    // goes to the last channel within 30 days"), plus a daily table folded inside an explainer.
    // Half of that sentence is now the credit-window control in the filter bar, and the rest is
    // one pill beside the title that opens the day list when somebody asks for it.
    // A product-scoped net is NOT the Shopify day total, so the pill says so instead of claiming
    // a full-period match.
    const tieout=$('tieout');
    if(tieout){
      tieout.hidden=false;
      tieout.textContent=report.scoped
        ? `Product scope · ${(fullReport?.days||report.days)}/${(fullReport?.days||report.days)} days`
        : `\u2713 Matches Shopify \u00b7 ${report.days}/${report.days} days`;
    }
    $('spend').textContent='Loading…';$('spendnote').textContent='';$('roas').textContent='—';
    if($('roasdelta'))$('roasdelta').textContent=report.scoped?'Not available under product scope':'Sales ÷ spend';
    const selected=$('channel').value,names=new Set(report.channels.map(c=>c.channel));
    for(const o of report.orders)for(const c of [o.allocation?.introduced_channel,...(o.allocation?.assisting_channels||[])])if(c)names.add(c);
    $('channel').innerHTML='<option value="">All channels</option>'+[...names].sort().map(c=>`<option>${escapeHtml(c)}</option>`).join('');$('channel').value=names.has(selected)?selected:'';
    // Two of this table's five columns were always exactly zero -- the reconciliation is what
    // makes summarize() return at all, so a difference cannot reach here. They are gone.
    const recon=fullReport?.reconciliation||report.reconciliation;
    $('daily').innerHTML=recon.map(d=>`<tr><td>${escapeHtml(d.day)}</td><td class="bcn-mono">${money(Number(d.net_cents))}</td><td class="bcn-mono">${money(Number(d.total_cents))}</td></tr>`).join('');
    drawScopeChips(!!report.scoped);
    $('results').hidden=false;drawOrders();
  }
  function drawSpend(summary,error,priorSpendSummary=null){
    if(error){$('spend').textContent='Unavailable';$('spendnote').textContent=error;return;}
    // Only a complete-period total is "marketing spend" and a valid return denominator.
    const t=spendTotal(summary);
    $('spend').textContent=t.complete?money(t.cents):t.anyKnown?`${money(t.cents)} so far`:'Unknown';
    // Spend is always the whole store's; a product-scoped net is a slice of the sales. The
    // ratio of the two is not a return on spend, so under scope the figure is withheld rather
    // than shown small. buildSummaryPrompt tells the model the same thing.
    const scoped=!!report.scoped;
    const roas=!scoped&&t.complete&&t.cents>0?report.net/t.cents:null;
    $('roas').textContent=roas==null?'—':`${roas.toFixed(1)}x`;
    $('spendnote').textContent=t.complete?'All ads + Redo sending costs':`Still missing: ${t.gaps.map(g=>g.channel).join(', ')||'no spend source'}. Return hidden until complete.`;
    const priorT=priorSpendSummary?spendTotal(priorSpendSummary):null;
    const priorSpend=priorT?.complete?priorT.cents:null;
    const priorRoas=priorSpend&&priorReport?priorReport.net/priorSpend:null;
    if(priorSpend!=null)setDelta('spendnote',t.complete?t.cents:null,priorSpend,t.complete?'All ads + Redo sending costs':$('spendnote').textContent);
    if($('roasdelta')){
      if(scoped){$('roasdelta').textContent='Not available under product scope';$('roasdelta').className='attr-kpi-note';}
      else if(priorRoas==null||roas==null){$('roasdelta').textContent='Sales ÷ spend';$('roasdelta').className='attr-kpi-note';}
      else{
        const pct=deltaPct(roas,priorRoas);
        $('roasdelta').innerHTML=`<span class="${deltaClass(pct)}">${escapeHtml(formatDelta(roas,priorRoas))}</span> · Sales ÷ spend`;
        $('roasdelta').className='attr-kpi-note';
      }
    }
  }
  const filters=()=>({
    start:$('start').value,end:$('end').value,windowDays:Number($('window').value),connectionId:$('store').value,
    compare:$('compare')?.value||'off',
    product:$('product')?.value||'',category:$('category')?.value||'all',
  });
  // Four tabs, one screen each: Overview (what a journey looks like at all), Channels (who
  // earns what), Journeys (which path), Orders (the orders themselves). Nothing is shown on
  // two of them -- Overview is additive and took nothing from the other three.
  const TABS=['overview','channels','journeys','orders'];
  function showTab(name){
    for(const tab of TABS){
      $('v-'+tab).hidden=tab!==name;
      const button=$(tab+'-tab');if(!button)continue;
      button.classList.toggle('bcn-tab--active',tab===name);button.setAttribute('aria-pressed',String(tab===name));
    }
  }
  for(const tab of TABS)if($(tab+'-tab'))$(tab+'-tab').onclick=()=>showTab(tab);
  // The page-level orders dialog, raised by the Overview tab exactly as the Journeys tab raises
  // it for a path. Each button is the same [data-order] the page already opens a journey from.
  function openOrders(title,orderIds,lead=''){
    $('path-title').textContent=title;
    const names=orderIds.slice(0,50).map(id=>`<button class="bcn-btn" data-order="${escapeHtml(id)}">${escapeHtml(report?.orders.find(r=>r.order_id===id)?.order_name||id)}</button>`).join('');
    $('path-content').innerHTML=(lead?`<p>${escapeHtml(lead)}</p>`:'')
      +`<p class="attr-context">Showing up to 50 orders. Open one to see its full journey; the Orders tab has all of them.</p><div class="attr-order-links">${names}</div>`;
    $('path-detail').showModal();
  }
  $('path-detail').querySelector('[data-close]').onclick=()=>$('path-detail').close();
  // Exactly what the tables above show, flattened for the summary prompt.
  // Nothing is derived here that is not already on screen.
  function summaryData(result,overview,spendSummary,args){
    const total=spendTotal(spendSummary);
    const title=sanitizeTitleQuery(args.product||'');
    const category=sanitizeCategory(args.category||'');
    return {
      store:$('store').selectedOptions[0]?.textContent||'',
      start:args.start,end:args.end,windowDays:args.windowDays,days:result.days,
      currency:result.currency,netCents:result.net,totalCents:result.total,orderCount:result.orders.length,
      // Product scope is a cool breakout of the same period — not a different spend story.
      // The model must know the nets are product-scoped so it does not narrate full-store spend.
      productScope:result.scoped?{
        active:true,
        title:title||null,
        category:category||null,
        scopedOrders:result.orders.length,
        periodOrders:(fullReport?.orders||result.orders).length,
      }:{active:false},
      spend:spendSummary?{cents:total.anyKnown?total.cents:null,complete:total.complete,gaps:(total.gaps||[]).map(g=>g.channel)}:{cents:null,complete:false,gaps:[]},
      multiChannel:overview?.share||null,
      journeys:overview?.analysis?{eligible:overview.analysis.eligible,total:overview.analysis.total}:null,
      channels:(overview?.rows||result.channels.map(c=>({channel:c.channel,net_cents:c.net_cents,started:c.introduced_orders,assisted:c.assisted_orders,closed:c.orders}))).map(r=>({
        channel:r.channel,netCents:r.net_cents,sharedCents:r.shared_cents==null?null:r.shared_cents,
        spendCents:r.spend?(r.spend.cents==null?null:r.spend.cents):null,spendStatus:r.spend?.status||null,
        started:r.started,assisted:r.assisted,closed:r.closed,
      })),
      paths:(overview?.paths||[]).map(p=>({path:p.path,count:p.count,netCents:p.net_cents})),
      findings:(overview?.findings||[]).map(f=>({title:f.title,text:f.text})),
    };
  }
  // What the page shows while it works. Everything below the bar is empty during a load, so a
  // single "Loading…" in the status strip read as a page that had done nothing -- the report walks
  // the period a day at a time and can take a while. This says what it is doing, how far it has
  // got, and leaves a skeleton where the tables will be, so a slow load never reads as broken.
  function loading(what,done,total){
    const box=$('loading');if(!box)return;
    box.hidden=false;
    $('loadingwhat').textContent=what;
    const known=Number.isFinite(done)&&Number.isFinite(total)&&total>0&&done>0;
    $('loadingcount').textContent=Number.isFinite(total)&&total>0?`${Math.min(done||0,total)} of ${total} day${total===1?'':'s'}`:'';
    const bar=$('loadingbar');
    if(!bar)return;
    bar.parentElement?.classList.toggle('is-indeterminate',!known);
    bar.style.width=known?`${Math.round(Math.min(done,total)/total*100)}%`:'100%';
  }
  function loaded(){const box=$('loading');if(box)box.hidden=true;}
  // The bar itself says it is working: the control that was just used cannot be pressed again
  // into a second overlapping load, and the Reload button names its own state.
  function busy(on){
    const reload=$('load');
    if(reload){reload.disabled=on;reload.textContent=on?'Loading…':'Reload';reload.setAttribute('aria-busy',String(on));}
    root.querySelector('.attr-controls')?.classList.toggle('is-busy',on);
  }
  function syncFilterUrl(args){
    try{
      const url=new URL(location.href);
      if(args.compare&&args.compare!=='off')url.searchParams.set('compare',args.compare);else url.searchParams.delete('compare');
      const product=String(args.product||'').trim();
      if(product)url.searchParams.set('product',product);else url.searchParams.delete('product');
      const category=args.category&&args.category!=='all'?args.category:'';
      if(category)url.searchParams.set('category',category);else url.searchParams.delete('category');
      history.replaceState(null,'',url);
    }catch{/* address-bar sync never fails a report */}
  }
  async function refresh(){
    const current=++sequence,args=filters();report=null;fullReport=null;priorReport=null;priorUnavailable=false;scopeNotice='';ai?.setData(null);$('results').hidden=true;$('journey').close();$('tieout-detail').close();
    drawScopeChips(false);syncFilterUrl(args);
    root.querySelectorAll('#overview dialog[open],#journeys dialog[open]').forEach(d=>d.close());
    status('');busy(true);loading('Reading your orders day by day…');
    try{
      // Ad spend does not depend on a single order, so it is asked for NOW, alongside the ledger,
      // instead of after it. It used to wait for the last day of orders to land before its own
      // request even left the page, which put two waits end to end for no reason. Inside the try:
      // a read that refuses on the spot belongs to the same failure path as the ledger's.
      // The catch is only to keep an early rejection from going unobserved while the ledger is
      // still reading; Promise.allSettled below is what reads the outcome.
      const compareRange=resolveCompareRange(args.compare,args.start,args.end);
      const spendPending=spend(args);spendPending.catch(()=>{});
      // Prior-period KPIs are opt-in (Compare to). They load in parallel with the current window
      // so a visit with compare off stays as fast as before.
      let priorSpendPending=null,priorLoadPending=null;
      if(compareRange){
        priorSpendPending=spend({...args,start:compareRange.start,end:compareRange.end});
        priorSpendPending.catch(()=>{});
        priorLoadPending=load({...args,start:compareRange.start,end:compareRange.end,onProgress:null}).catch(err=>err);
      }
      const result=await load({...args,onProgress:(done,total)=>{if(current===sequence)loading('Reading your orders day by day…',done,total);}});
      if(current!==sequence)return;fullReport=result;page=0;
      let drawn=result;
      // Product / category scope filters AFTER the full-period reconciliation, so the Shopify
      // day check stays intact on the unscoped report while journeys answer the scoped question.
      // Scope failures keep the full report on screen — never discard a landed ledger (Blake #2).
      if(matchProducts){
        const title=sanitizeTitleQuery(args.product),category=sanitizeCategory(args.category);
        if(title||category){
          loading('Filtering to matching products…');
          try{
            const matched=await matchProducts({
              connectionId:args.connectionId,start:args.start,end:args.end,
              title:args.product,category:args.category,
            });
            if(current!==sequence)return;
            if(matched.tooWide){
              // The match costs one index probe per order in the range, so past ~80k orders it
              // cannot finish inside the 8s statement timeout. The query measures the range and
              // skips the join rather than timing out, and this says which knob fixes it.
              scopeNotice=`Too many orders in these dates (${(matched.periodOrders||0).toLocaleString()}) to filter by product — showing the full period. Shorten the date range.`;
            }else if(matched.tooMany){
              // Stay on the unscoped report; explain via chips (not #status — cleared below).
              scopeNotice='Matched too many orders — showing the full period. Narrow the search.';
            }else if(matched.active)drawn=scopeReport(result,matched.orderIds,matched.hits);
          }catch(e){
            if(current!==sequence)return;
            scopeNotice=(e.message||'Product filter failed')+' — showing the full period.';
          }
        }
      }
      report=drawn;
      if(priorLoadPending){
        const prior=await priorLoadPending;
        if(current!==sequence)return;
        if(prior&&!prior.message&&prior.orders){
          // Apply the same product scope to the prior window so deltas compare like with like.
          // A failed prior-scope match must NOT fall back to the unscoped prior: that would
          // compare a product slice to every prior order (review cycle 1).
          if(report.scoped&&matchProducts){
            try{
              const matched=await matchProducts({
                connectionId:args.connectionId,start:compareRange.start,end:compareRange.end,
                title:args.product,category:args.category,
              });
              if(matched.active)priorReport=scopeReport(prior,matched.orderIds,matched.hits);
              else{priorReport=null;priorUnavailable=true;}
            }catch{priorReport=null;priorUnavailable=true;}
          }else priorReport=prior;
        }else if(compareRange){
          // Prior window refused (coverage, timeout, etc.): say so rather than leaving quiet blanks.
          priorUnavailable=true;
        }
      }
      loading('Matching journeys and ad spend…');
      draw();
      $('overview').innerHTML='<p class="attr-context attr-inline-loading"><span class="attr-spinner" aria-hidden="true"></span>Matching customer journeys and ad spend…</p>';$('journeys').textContent='';
      $('journeymap').innerHTML='<p class="attr-context attr-inline-loading"><span class="attr-spinner" aria-hidden="true"></span>Mapping customer journeys…</p>';
      const [j,s,ps]=await Promise.allSettled([
        journeys(drawn.orders,args),
        spendPending.then(raw=>summarizeSpend(raw,{start:args.start,end:args.end,currency:result.currency})),
        priorSpendPending
          ? priorSpendPending.then(raw=>summarizeSpend(raw,{start:compareRange.start,end:compareRange.end,currency:result.currency}))
          : Promise.resolve(null),
      ]);
      if(current!==sequence)return;
      const why=r=>r.status==='rejected'?(r.reason?.message||String(r.reason)):null;
      drawSpend(s.value,why(s),ps.status==='fulfilled'?ps.value:null);
      let overview=null;
      try{overview=mountOverview($('overview'),$('journeys'),{report:drawn,records:j.value||null,journeyError:why(j),spend:s.value||null,spendError:why(s),priorReport});}
      catch(e){$('overview').textContent='Channels unavailable: '+e.message+'. The orders themselves are still on the Orders tab.';}
      // Overview is drawn from the SAME analysis the Channels and Journeys tabs just used, so a
      // journey load that failed leaves one honest line here rather than a second failure path.
      try{mountJourneyMap($('journeymap'),{report:drawn,analysis:overview?.analysis||null,journeyError:why(j),openOrders});}
      catch(e){$('journeymap').textContent='Overview unavailable: '+e.message+'. Everything else on this page is unaffected.';}
      // The AI summary is handed the figures that were just rendered. An
      // overview that failed to render leaves it with the report-level figures
      // only rather than nothing, since those are reconciled on their own.
      ai?.setData(summaryData(drawn,overview,s.value,args));
      status('');
    }catch(e){if(current===sequence)status(e.message||String(e),'neg');}
    finally{if(current===sequence){loaded();busy(false);}}
  }
  // Changing a filter LOADS. The bar used to split them: the credit window reloaded itself while
  // a new store or a new date only put up "Filters changed. Press Load report." and waited, so the
  // same bar behaved two ways and the figures on screen were briefly for a period nobody had
  // selected. Dates and store are re-anchored by the page before it calls refresh(), which is why
  // they are not wired here. refresh() already discards a load whose filters have moved on.
  if($('load'))$('load').onclick=refresh;
  $('window').onchange=refresh;
  if($('compare'))$('compare').onchange=refresh;
  // Product title: Enter or blur reloads; category change reloads immediately. Typing alone does
  // not, so a half-typed title never fires a scoped report mid-keystroke.
  if($('product')){
    $('product').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();refresh();}});
    $('product').addEventListener('change',refresh);
  }
  if($('category'))$('category').onchange=refresh;
  // The category list is the CONTROL'S OWN data: nothing on the page needs it until somebody
  // opens the control. Reading it during every load cost a 2.6M-row scan on a live store
  // (8.4s, measured 2026-12-11), so it is read on first use and never inside a load.
  // Read PER STORE, not once: the types are the chosen store's own order lines, so a workspace
  // with two stores must not offer one store's categories while reporting on the other.
  let typesFor=null;
  async function ensureProductTypes(){
    const connectionId=$('store')?.value||'';
    if(!listProductTypes||!connectionId||typesFor===connectionId)return;
    typesFor=connectionId;
    try{
      const types=await listProductTypes({connectionId});
      // The read is the slow one on this page, and the store can change while it is in flight:
      // answering with the store it was asked for puts one store's categories in front of
      // another store's report, which is the same unmatchable option from the other side.
      if(($('store')?.value||'')!==connectionId)return;
      productTypes=types;fillCategoryOptions(productTypes);
    }
    catch{if(typesFor===connectionId)typesFor=null;/* a miss leaves "All categories" and tries again next time */}
  }
  if($('category')){
    $('category').addEventListener('pointerdown',ensureProductTypes);
    $('category').addEventListener('focus',ensureProductTypes);
  }
  // A category belongs to the STORE whose lines it was read from. Switching store drops both
  // the list and the choice -- the page's own store handler reloads immediately, and this
  // listener is registered first, so the reload goes out unscoped rather than filtering the
  // new store by a word its lines may not carry (review cycle 1). The page re-reads the list
  // when somebody next opens the control.
  if($('store'))$('store').addEventListener('change',()=>{
    typesFor=null;productTypes=[];
    const sel=$('category');
    if(!sel)return;
    sel.value='all';fillCategoryOptions([]);
  });
  $('search').oninput=()=>{page=0;drawOrders();};$('channel').onchange=$('role').onchange=()=>{page=0;drawOrders();};$('previous').onclick=()=>{page--;drawOrders();};$('next').onclick=()=>{page++;drawOrders();};$('close').onclick=()=>$('journey').close();
  if($('tieout'))$('tieout').onclick=()=>$('tieout-detail').showModal();
  $('tieout-detail').querySelector('[data-close]').onclick=()=>$('tieout-detail').close();
  root.addEventListener('click',async event=>{
    const channel=event.target.closest('[data-channel]');if(channel){showTab('orders');if(![...$('channel').options].some(o=>o.value===channel.dataset.channel))$('channel').append(new Option(channel.dataset.channel));$('channel').value=channel.dataset.channel;$('role').value=channel.dataset.role||'any';page=0;drawOrders();$('v-orders').scrollIntoView({behavior:'smooth'});}
    const button=event.target.closest('[data-order]');if(!button||!report)return;
    const a=report.orders.find(r=>r.order_id===button.dataset.order),stamp=sequence;if(!a)return;
    // The row is the button now, and a <tr> has no `disabled`: mark it instead, and refuse a
    // second click while its evidence is in flight exactly as the card's disabled state did.
    if(button.dataset.busy)return;button.dataset.busy='1';
    const open=button.querySelector?.('.attr-open'),openWas=open?.textContent;
    if(open)open.textContent='Loading…';
    try{
      const e=await evidence(a);
      if(stamp!==sequence)return;
      if(e.fetched_at&&e.fetched_at!==a.evidence_fetched_at)throw Error('Journey refreshed since report loaded; reload the report');
      const payload=e.evidence||e;
      $('journeytitle').textContent=`${a.order_name||a.order_id} · ${a.channel}`;
      $('journeyreason').textContent=a.allocation?.reason||'Model not yet backfilled';
      $('flow').innerHTML=journeyFlow(payload,a.allocation,report.timezone,report.currency,a.net_cents,a.window_days);
      $('journey').showModal();
    }catch(e){status(e.message,'neg');}finally{delete button.dataset.busy;if(open)open.textContent=openWas;}
  });
  // Keyboard: a row carries role="button", so Enter and Space open it like one.
  root.addEventListener('keydown',event=>{
    const row=event.target.closest?.('tr[data-order]');
    if(!row||(event.key!=='Enter'&&event.key!==' '))return;
    event.preventDefault();row.click();
  });
  return {refresh};
}
