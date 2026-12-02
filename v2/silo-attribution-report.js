import {classify,journeyVisits} from './silo-attribution-model.js';
import {trendChart,platformMark} from './silo-attribution-visuals.js';
export {platformMark};
import {summarizeSpend,spendTotal} from './silo-attribution-spend.js';
import {mountOverview} from './silo-attribution-overview-ui.js';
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
    return `<li class="attr-step ${credited?'attr-step--credited':''} ${!inside?'attr-step--outside':''}"><div class="attr-node">${platformMark(channel)}</div><div class="attr-step-body"><div class="attr-step-title">${escapeHtml(channel)} ${roles.map(r=>`<span class="bcn-pill ${r==='Credited touch'?'bcn-pill--accent':''}">${escapeHtml(r)}</span>`).join(' ')}</div><div class="bcn-mono attr-time">${escapeHtml(formatTime(v.occurredAt))}</div><p>${escapeHtml(v.utmParameters?.campaign||'No campaign identified')}</p><details><summary>Visit evidence</summary><div>Source: ${escapeHtml(v.utmParameters?.source||v.source||'Unknown')} · Medium: ${escapeHtml(v.utmParameters?.medium||'Unknown')}</div><div class="attr-url">${escapeHtml(v.landingPage||'No landing page')}</div></details></div></li>`;
  });
  if(!visits.length)steps.push('<li class="attr-step"><div class="attr-node">?</div><div class="attr-step-body">No captured visits. Missing evidence is not Direct.</div></li>');
  if(allocation?.assignment==='first_touch_fallback')steps.push(`<li class="attr-step attr-step--credited"><div class="attr-node">${platformMark(allocation.channel)}</div><div class="attr-step-body"><div class="attr-step-title">${escapeHtml(allocation.channel)} <span class="bcn-pill bcn-pill--accent">Credited first-touch fallback</span></div><div class="attr-time">Order landing evidence · visit time unavailable</div><p>${escapeHtml(allocation.campaign_name||allocation.campaign||'No campaign identified')}</p><details><summary>Landing evidence</summary><div>Source: ${escapeHtml(allocation.source||'Unknown')} · Medium: ${escapeHtml(allocation.medium||'Unknown')}</div><div class="attr-url">${escapeHtml(evidence.raw?.landing_path||'No landing path')}</div></details></div></li>`);
  steps.push(`<li class="attr-step attr-step--purchase"><div class="attr-node">${platformMark('Shopify')}</div><div class="attr-step-body"><strong>Purchase ${escapeHtml(order.name)}</strong><div class="bcn-mono attr-time">${escapeHtml(formatTime(order.createdAt))}</div><p>${escapeHtml(new Intl.NumberFormat('en-US',{style:'currency',currency}).format(netCents/100))} net sales activity in the selected reporting period</p></div></li>`);
  const summary=`<div class="attr-journey-summary"><div class="attr-path-stage">${platformMark(allocation?.introduced_channel||'Unknown')}<small>Observed introduction</small><strong>${escapeHtml(allocation?.introduced_channel||'Not identified')}</strong></div><span class="attr-path-arrow">→</span><div class="attr-path-stage">${platformMark(allocation?.channel||'Unattributed')}<small>Revenue credit</small><strong>${escapeHtml(allocation?.channel||'Unattributed')}</strong></div><span class="attr-path-arrow">→</span><div class="attr-path-stage">${platformMark('Shopify')}<small>Purchase</small><strong>${escapeHtml(order.name)}</strong></div></div><p class="attr-context">Role summary for the ${windowDays}-day window. Other observed assists: ${escapeHtml((allocation?.assisting_channels||[]).join(', ')||'None identified')}.</p>`;
  return summary+`<details class="attr-all-visits"><summary>Explore ${visits.length} observed visits and supporting evidence</summary><ol class="attr-flow" aria-label="Customer journey in chronological order">${steps.join('')}</ol></details>`;
}
// `select *` shipped the whole allocation object: 15MB of a 30-day store's 25MB, most of it keys
// the page never reads plus the key names themselves repeated once per row. These are the columns
// and allocation keys the page actually reads -- summarize(), the order list's search, journeyFlow()
// and observedJourney(). Projecting them here is page-only: the view, its grants and the reporting
// engine are untouched, and an allocation that exists but holds none of these keys stays an empty
// object rather than becoming null, so a row still reads as backfilled.
const ALLOCATION_KEYS=['assignment','assisting_channels','campaign','campaign_name','channel','introduced_channel','introduced_visit_id','medium','reason','source','visit_id','window_days'];
export const LEDGER_SELECT=`select l.company_entity_id, l.connection_id, l.day, l.order_id, l.order_name, l.channel, l.net_cents, l.total_cents, l.window_days, l.extracted_at, l.evidence_fetched_at, case when l.allocation is null then null else coalesce((select jsonb_object_agg(k,v) from jsonb_each(l.allocation) a(k,v) where k in (${ALLOCATION_KEYS.map(k=>`'${k}'`).join(',')})),'{}'::jsonb) end as allocation from public.silo_attribution_ledger_v l`;
// `onProgress(daysDone, daysTotal)` is optional and purely for the page's loading signal: the
// loader already walks a day at a time, four in flight, so how far it has got is a real number
// rather than an animation. A day's report can take a few seconds per batch, and the page used to
// show one static "Loading…" for the whole of it.
export async function loadRows(db,companyId,connectionId,start,end,windowDays,onProgress) {
  if(![companyId,connectionId].every(v=>/^[0-9a-f-]{36}$/i.test(v))||![start,end].every(v=>/^\d{4}-\d{2}-\d{2}$/.test(v))||![7,14,30,60].includes(windowDays))throw Error('Invalid report filters');
  const {data:controls,error}=await db.from('shopify_attribution_days').select('day,currency,shop_timezone,net_cents,total_cents,extracted_at').eq('company_entity_id',companyId).eq('connection_id',connectionId).gte('day',start).lte('day',end).order('day');
  if(error)throw error;
  const expected=Math.round((Date.parse(end)-Date.parse(start))/86400000)+1;
  if(expected<1||expected>31)throw Error('Choose an inclusive period of 1–31 days');
  if(controls.length!==expected)throw Error('Some days have not been backfilled. No full-period report is available yet.');
  // One request per day, four in flight. The reporting engine caps a page at 1000 rows and
  // honours an offset only after building the whole result, so walking a period-wide offset
  // re-expanded and re-sorted every day of the period on every page -- about 400ms each for a
  // 30-day store, spilling 19MB to disk on the later pages. A day is the natural page: it is one
  // index row in shopify_attribution_days, and a day with more than 1000 ledger rows continues
  // by order_id within that day. Four at a time, not all of them: a wide burst of concurrent
  // report RPCs is what made the WoW report cancel its own queries.
  const loadDay=async day=>{
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('Unexpected snapshot day');
    const out=[];let after=null;
    for(let request=0;request<60;request++){
      const keyset=after?` and order_id > '${after}'`:'';
      const {data,error}=await db.rpc('chat_run_readonly_query',{query:`${LEDGER_SELECT} where company_entity_id='${companyId}'::uuid and connection_id='${connectionId}'::uuid and window_days=${windowDays} and day='${day}'::date${keyset} order by order_id`,p_offset:0});
      if(error)throw error;if(!Array.isArray(data))throw Error('Unexpected reporting result');
      out.push(...data);
      if(data.length<1000)return out;
      const last=String(data[data.length-1].order_id);
      if(!/^[0-9]+$/.test(last))throw Error('Unexpected order identifier');
      after=last;
    }
    throw Error('Report row limit reached; choose a smaller period');
  };
  const rows=[];
  try{onProgress?.(0,controls.length);}catch{/* a broken signal never fails a report */}
  for(let i=0;i<controls.length;i+=4){
    const batch=await Promise.all(controls.slice(i,i+4).map(c=>loadDay(c.day)));
    for(const part of batch)rows.push(...part);
    try{onProgress?.(Math.min(i+4,controls.length),controls.length);}catch{}
  }
  return summarize(rows,controls,windowDays);
}
// `ai` is the optional AI summary card ({setData, clear}) from
// silo-attribution-ai-summary.js. Optional on purpose: without it the page is
// exactly what it was, which is also what happens if its configuration is
// missing.
export function mountReport(root,{load,evidence,journeys,spend,ai=null}) {
  let report=null,page=0,sequence=0;
  const $=id=>root.querySelector('#'+id),money=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:report.currency}).format(n/100);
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
    const rows=report.orders.filter(a=>(!channel||plays(a))&&[a.order_name,a.order_id,a.channel,a.allocation?.campaign_name,a.allocation?.campaign,a.allocation?.reason].join(' ').toLowerCase().includes(query));
    page=Math.min(page,Math.max(0,Math.ceil(rows.length/PAGE_SIZE)-1));
    const cell=name=>`${platformMark(name)}<span>${escapeHtml(name)}</span>`;
    $('orders').innerHTML=rows.length
      ? `<div class="attr-table-wrap"><table class="bcn-table attr-order-table"><thead><tr><th>Order</th><th>Net sales</th><th>Introduced</th><th>Credited</th><th>Other assists</th><th></th></tr></thead><tbody>${rows.slice(page*PAGE_SIZE,page*PAGE_SIZE+PAGE_SIZE).map(a=>`<tr tabindex="0" role="button" data-order="${escapeHtml(a.order_id)}" title="Open this customer's journey"><td><strong>${escapeHtml(a.order_name||a.order_id)}</strong></td><td class="bcn-mono">${money(a.net_cents)}</td><td><span class="attr-chan">${cell(a.allocation?.introduced_channel||'Not identified')}</span></td><td><span class="attr-chan">${cell(a.channel)}</span></td><td class="attr-assists">${escapeHtml((a.allocation?.assisting_channels||[]).join(', ')||'None observed')}</td><td class="attr-open">Journey ↗</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="attr-context">No orders match these filters.</p>';
    $('count').textContent=`${rows.length.toLocaleString()} orders${channel?` where ${channel} ${role==='credited'?'was the last click':role==='started'?'started the journey':'appears'}`:''} · Page ${page+1} of ${Math.max(1,Math.ceil(rows.length/PAGE_SIZE))}`;
    $('previous').disabled=page===0;$('next').disabled=(page+1)*PAGE_SIZE>=rows.length;
  }
  function draw(){
    $('trend').innerHTML=trendChart(report);
    $('net').textContent=money(report.net);$('total').textContent=money(report.total);$('ordercount').textContent=report.orders.length.toLocaleString();$('reconciled').textContent=`${report.days} of ${report.days} day${report.days===1?'':'s'} matched`;
    $('proof').textContent=`✓ Matches Shopify for ${report.days===1?'the 1 day':`all ${report.days} days`} · credit goes to the last channel within ${$('window').value} days of the order.`;
    $('spend').textContent='Loading…';$('spendnote').textContent='';$('roas').textContent='—';
    const selected=$('channel').value,names=new Set(report.channels.map(c=>c.channel));
    for(const o of report.orders)for(const c of [o.allocation?.introduced_channel,...(o.allocation?.assisting_channels||[])])if(c)names.add(c);
    $('channel').innerHTML='<option value="">All channels</option>'+[...names].sort().map(c=>`<option>${escapeHtml(c)}</option>`).join('');$('channel').value=names.has(selected)?selected:'';
    $('channels').innerHTML=report.channels.map(c=>`<tr><td><button class="bcn-btn bcn-btn--ghost" data-channel="${escapeHtml(c.channel)}">${platformMark(c.channel)} ${escapeHtml(c.channel)}</button></td><td class="bcn-mono">${money(c.net_cents)}</td><td class="bcn-mono">${c.orders.toLocaleString()}</td><td class="bcn-mono">${c.introduced_orders.toLocaleString()}</td><td class="bcn-mono">${c.assisted_orders.toLocaleString()}</td></tr>`).join('');
    $('daily').innerHTML=report.reconciliation.map(d=>`<tr><td>${escapeHtml(d.day)}</td><td class="bcn-mono">${money(Number(d.net_cents))}</td><td class="bcn-mono">${money(Number(d.total_cents))}</td><td class="bcn-mono">${money(0)}</td><td class="bcn-mono">${money(0)}</td></tr>`).join('');
    $('results').hidden=false;drawOrders();
  }
  function drawSpend(summary,error){
    if(error){$('spend').textContent='Unavailable';$('spendnote').textContent=error;return;}
    // Only a complete-period total is "marketing spend" and a valid return denominator.
    const t=spendTotal(summary);
    $('spend').textContent=t.complete?money(t.cents):t.anyKnown?`${money(t.cents)} so far`:'Unknown';
    $('roas').textContent=t.complete&&t.cents>0?`${(report.net/t.cents).toFixed(1)}x`:'—';
    $('spendnote').textContent=t.complete?'All ads + Redo sending costs':`Still missing: ${t.gaps.map(g=>g.channel).join(', ')||'no spend source'}. Return hidden until complete.`;
  }
  const filters=()=>({start:$('start').value,end:$('end').value,windowDays:Number($('window').value),connectionId:$('store').value});
  function showJourneys(show){$('ordersection').hidden=!show;$('overview').hidden=show;$('overview-tables').hidden=show;for(const [id,on] of [['overview-tab',!show],['journeys-tab',show]]){$(id).classList.toggle('bcn-tab--active',on);$(id).setAttribute('aria-pressed',String(on));}}
  $('overview-tab').onclick=()=>showJourneys(false);$('journeys-tab').onclick=()=>showJourneys(true);
  // Exactly what the tables above show, flattened for the summary prompt.
  // Nothing is derived here that is not already on screen.
  function summaryData(result,overview,spendSummary,args){
    const total=spendTotal(spendSummary);
    return {
      store:$('store').selectedOptions[0]?.textContent||'',
      start:args.start,end:args.end,windowDays:args.windowDays,days:result.days,
      currency:result.currency,netCents:result.net,totalCents:result.total,orderCount:result.orders.length,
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
  async function refresh(){
    const current=++sequence,args=filters();report=null;ai?.setData(null);$('results').hidden=true;$('journey').close();
    root.querySelectorAll('#overview dialog[open]').forEach(d=>d.close());
    status('');busy(true);loading('Reading your orders day by day…');
    try{
      const result=await load({...args,onProgress:(done,total)=>{if(current===sequence)loading('Reading your orders day by day…',done,total);}});
      if(current!==sequence)return;report=result;page=0;
      loading('Matching journeys and ad spend…');
      draw();
      $('overview').innerHTML='<p class="attr-context attr-inline-loading"><span class="attr-spinner" aria-hidden="true"></span>Matching customer journeys and ad spend…</p>';$('trust-analysis').textContent='';
      const [j,s]=await Promise.allSettled([journeys(result.orders,args),spend(args).then(raw=>summarizeSpend(raw,{start:args.start,end:args.end,currency:result.currency}))]);
      if(current!==sequence)return;
      const why=r=>r.status==='rejected'?(r.reason?.message||String(r.reason)):null;
      drawSpend(s.value,why(s));
      let overview=null;
      try{overview=mountOverview($('overview'),$('trust-analysis'),{report:result,records:j.value||null,journeyError:why(j),spend:s.value||null,spendError:why(s)});}
      catch(e){$('overview').textContent='Overview unavailable: '+e.message+'. Orders remain available under Journeys.';}
      // The AI summary is handed the figures that were just rendered. An
      // overview that failed to render leaves it with the report-level figures
      // only rather than nothing, since those are reconciled on their own.
      ai?.setData(summaryData(result,overview,s.value,args));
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
  $('window').onchange=refresh;$('search').oninput=()=>{page=0;drawOrders();};$('channel').onchange=$('role').onchange=()=>{page=0;drawOrders();};$('previous').onclick=()=>{page--;drawOrders();};$('next').onclick=()=>{page++;drawOrders();};$('close').onclick=()=>$('journey').close();
  root.addEventListener('click',async event=>{
    const channel=event.target.closest('[data-channel]');if(channel){showJourneys(true);if(![...$('channel').options].some(o=>o.value===channel.dataset.channel))$('channel').append(new Option(channel.dataset.channel));$('channel').value=channel.dataset.channel;$('role').value=channel.dataset.role||'any';page=0;drawOrders();$('ordersection').scrollIntoView({behavior:'smooth'});}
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
