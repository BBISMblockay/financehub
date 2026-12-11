// The two data views of the Attribution page.
//
// 2026-12-07 streamline. This file used to render FIVE cards into one Overview tab -- a journey
// spotlight, a "how your channels work together" card with three prose findings, a nine-column
// scorecard, a "last click vs shared" bar card, and a "more journey patterns" card -- plus the
// whole of "How this works", including a half-life / Start-Middle-End model lab. The same channel
// numbers were on screen three times and the same paths were drawn twice in two designs.
//
// Now there are two: ONE channel table (Channels) and ONE ranked list of paths (Journeys).
// Last click and shared credit are the same table under a toggle rather than two column pairs,
// a second card and a lab. Nothing that was a FIGURE was dropped; what went is the duplication
// and the prose. The analysis behind it (analyzeJourneys) is unchanged.
import {analyzeJourneys} from './silo-attribution-overview.js';
import {channelTeamwork,findings,pathRevenue,ratio,days,GAPS} from './silo-attribution-together.js';
import {spendTotal,spendNote} from './silo-attribution-spend.js';
import {platformMark} from './silo-attribution-visuals.js';
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const duration=ms=>ms==null?'Unavailable':ms<3600000?`${Math.round(ms/60000)} min`:ms<86400000?`${(ms/3600000).toFixed(1)} hr`:`${(ms/86400000).toFixed(1)} days`;

// Share of ALL orders whose observed journey touched more than one channel;
// `any` (orders with identified channel evidence) is context, not the denominator.
export function multiChannelShare(report){
  let any=0,multi=0;const total=report.orders.length;
  for(const o of report.orders){const a=o.allocation||{},set=new Set([o.channel,a.introduced_channel,...(a.assisting_channels||[])].filter(c=>c&&!GAPS.includes(c)));if(set.size)any++;if(set.size>1)multi++;}
  return {any,multi,total};
}

// root: the Channels tab. journeysRoot: the Journeys tab.
// records/spend are null when their load failed.
export function mountOverview(root,journeysRoot,{report,records=null,journeyError=null,spend=null,spendError=null,priorReport=null}){
  // Stale or inconsistent journeys drop shared credit and paths, not the table or spend.
  let analysis=null;if(records){try{analysis=analyzeJourneys(report,records);}catch(e){journeyError=e.message;}}
  const money=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:report.currency,maximumFractionDigits:0}).format(n/100);
  // A spend source with no spend and no orders in the period is left out entirely.
  const rows=channelTeamwork(report,analysis,spend).filter(r=>r.orders||r.touched||r.started||r.assisted||r.spend?.cents)
    // Spend is always the whole store's, so under a product scope these sales are a slice and
    // the ratio of the two is not a return. Dropped here, which covers the Return column, the
    // total and the prose findings at once; the KPI and the AI summary withhold it too.
    .map(r=>report.scoped?{...r,roas:null,shared_roas:null}:r),items=findings(report,rows,analysis,money),paths=analysis?pathRevenue(report,analysis.paths):[];
  const share=multiChannelShare(report),pct=share.total?Math.round(share.multi/share.total*100):0;
  const priorByChannel=new Map((priorReport?.channels||[]).map(c=>[c.channel,c]));
  // "Where spend comes from" was a five-column table inside the explainer. Its one column that
  // was not already here -- why this figure is what it is -- rides on the cell itself.
  //
  // Two of those qualifications CHANGE WHAT THE FIGURE MEANS and so are written out, not left to
  // a `title`: a hover tooltip reaches neither a touch screen nor a keyboard, and an inferred
  // link ("SILO matched this ad platform to this sales channel by the channel's own name") would
  // otherwise read as a link the company configured. The full sentence stays on the title.
  const cellNote=spend=>[
    spend.inferred?'matched by name':null,
    spend.assumed?`assumed ${spend.assumed}`:null,
    spend.kind==='Sending cost'?'sending cost':null,
  ].filter(Boolean).join(' \u00b7 ');
  const spendCell=r=>{if(GAPS.includes(r.channel))return '';if(!r.spend||r.spend.status==='none')return '<span class="attr-context">Not tracked</span>';if(r.spend.cents==null)return `<span class="attr-context" title="${esc(spendNote(r.spend))}">${r.spend.status==='currency'?'Currency unknown':'Not synced'}</span>${cellNote(r.spend)?`<small class="attr-cell-note">${esc(cellNote(r.spend))}</small>`:''}`;return `<span title="${esc(spendNote(r.spend))}">${money(r.spend.cents)}</span>${r.spend.status!=='complete'?` <span class="bcn-pill" title="${esc(spendNote(r.spend))}">${r.spend.status==='unverified'?'unconfirmed':r.spend.status==='incomplete'?'part-counted':'partial'}</span>`:''}${cellNote(r.spend)?`<small class="attr-cell-note">${esc(cellNote(r.spend))}</small>`:''}`;};
  const total=spendTotal(spend);

  // ---- Channels: one table, one toggle ----------------------------------------------------
  // `credit` picks which column of the SAME row is shown as Sales and which return goes with it.
  // Both add up to the period's net sales, which is why one table can carry them.
  let credit='last';
  const sales=r=>credit==='shared'?(r.shared_cents||0):r.net_cents;
  const back=r=>credit==='shared'?r.shared_roas:r.roas;
  // Prior channel nets are last-click only (the published allocation). Shared credit needs a
  // prior journey analysis we do not load, so the vs-prior cell is labelled — never compared
  // against last-click — while Shared is selected (review cycle 1).
  const salesDelta=(channel,current)=>{
    if(!priorReport)return '';
    if(credit==='shared')return '<span class="attr-kpi-delta--flat" title="vs prior is last-click only">n/a</span>';
    const prior=priorByChannel.get(channel)?.net_cents;
    if(prior==null||prior===0)return current?`<span class="attr-kpi-delta--flat">no prior</span>`:`<span class="attr-kpi-delta--flat">—</span>`;
    const pctChange=(current-prior)/Math.abs(prior);
    const cls=pctChange>=0?'attr-kpi-delta--pos':'attr-kpi-delta--neg';
    return `<span class="${cls}">${pctChange>=0?'▲':'▼'} ${(Math.abs(pctChange)*100).toFixed(0)}%</span>`;
  };
  const lead=()=>{
    const f=items[0];
    if(!f)return '<span class="attr-context">Not enough data yet to point out a pattern.</span>';
    return `<span class="attr-lead-text"><strong>${esc(f.title)}</strong> ${esc(f.text)}</span>${f.orderIds.length?`<button class="bcn-btn bcn-btn--ghost" data-support="0">See ${f.orderIds.length.toLocaleString()} orders</button>`:''}`;
  };
  function table(){
    const cap=Math.max(1,...rows.map(r=>Math.abs(sales(r))));
    const showPrior=!!priorReport;
    return `<table class="bcn-table attr-scorecard"><thead><tr><th>Channel</th><th>Spend</th><th>${credit==='shared'?'Shared sales':'Last-click sales'}</th><th>Return</th>${showPrior?'<th>vs prior</th>':''}<th>Share of sales</th><th>Started</th><th>Helped</th><th>Closed</th></tr></thead><tbody>
    ${rows.map(r=>{const v=sales(r);return `<tr class="${GAPS.includes(r.channel)?'attr-row-gap':''}"><td><button class="bcn-btn bcn-btn--ghost" data-channel="${esc(r.channel)}" data-role="any">${platformMark(r.channel)} ${esc(r.channel)}</button></td><td class="bcn-mono">${spendCell(r)}</td><td class="bcn-mono">${money(v)}</td><td class="bcn-mono">${ratio(back(r))}</td>${showPrior?`<td class="bcn-mono">${GAPS.includes(r.channel)?'':salesDelta(r.channel,v)}</td>`:''}<td class="attr-share-cell"><span class="attr-share"><span class="attr-bar-track"><span style="width:${Math.abs(v)/cap*100}%" class="${v<0?'attr-bar-negative':''}${GAPS.includes(r.channel)?' attr-bar-gap':''}"></span></span><span class="bcn-mono attr-share-pct">${report.net?Math.round(v/report.net*100):0}%</span></span></td><td class="bcn-mono">${GAPS.includes(r.channel)?'—':r.started.toLocaleString()}</td><td class="bcn-mono">${GAPS.includes(r.channel)?'—':r.assisted.toLocaleString()}</td><td class="bcn-mono">${GAPS.includes(r.channel)?'—':r.closed.toLocaleString()}</td></tr>`;}).join('')}
    </tbody><tfoot><tr><th>Total</th><td class="bcn-mono">${!spend?'—':total.complete?money(total.cents):total.anyKnown?`${money(total.cents)} so far`:'Unknown'}</td><td class="bcn-mono">${money(report.net)}</td><td class="bcn-mono">${ratio(!report.scoped&&total.complete&&total.cents>0?report.net/total.cents:null)}</td>${showPrior?'<td></td>':''}<td colspan="4"></td></tr></tfoot></table>`;
  }
  const sharedReady=!!analysis;
  root.innerHTML=`<section class="bcn-card attr-channels"><div class="bcn-card-body">
   <div class="attr-view-head"><div class="attr-lead" id="lead">${lead()}</div>
    <div class="attr-credit bcn-tabs" id="credit" role="group" aria-label="Credit model"><button class="bcn-tab bcn-tab--active" data-credit="last" aria-pressed="true">Last click</button><button class="bcn-tab" data-credit="shared" aria-pressed="false"${sharedReady?'':' disabled title="Shared credit needs complete journeys"'}>Shared</button></div></div>
   ${spendError?`<p class="attr-context attr-warn">Spend isn't available right now: ${esc(spendError)}</p>`:''}
   ${journeyError&&!analysis?`<p class="attr-context attr-warn">Shared credit and journeys aren't available right now: ${esc(journeyError)}</p>`:''}
   <div class="attr-table-wrap" id="scorecard">${table()}</div></div></section>
`;

  // ---- Journeys: one ranked list of paths --------------------------------------------------
  // The spotlight card and the "more journey patterns" card drew the same thing two ways. One
  // row design, ranked by sales, and the row opens its orders.
  const evidence=analysis
    ? `${analysis.eligible.toLocaleString()} of ${analysis.total.toLocaleString()} orders have a full visit history${analysis.exclusions.length?` · biggest gap: ${esc([...analysis.exclusions].sort((a,b)=>b.count-a.count)[0].reason)} (${[...analysis.exclusions].sort((a,b)=>b.count-a.count)[0].count.toLocaleString()})`:''}`
    : esc(journeyError||'Journey data unavailable');
  const topSales=Math.max(1,...paths.map(p=>Math.abs(p.net_cents)));
  journeysRoot.innerHTML=`<section class="bcn-card attr-journeys"><div class="bcn-card-body">
   <div class="attr-view-head"><div class="attr-lead"><span class="attr-lead-text">${share.any?`<strong>${pct}% of orders touched more than one channel before purchase.</strong> ${share.multi.toLocaleString()} of ${share.total.toLocaleString()}.`:'<strong>No identified channel journeys in this period.</strong>'}</span></div>
    <span class="attr-context bcn-mono" id="evidence">${evidence}</span></div>
   ${paths.length?`<div class="attr-table-wrap"><table class="bcn-table attr-paths"><thead><tr><th>Path</th><th>Orders</th><th>Sales</th><th>First visit → buy</th><th>Share</th></tr></thead><tbody>
   ${paths.slice(0,25).map((p,i)=>`<tr tabindex="0" role="button" data-path="${i}" title="See these orders"><td><span class="attr-flow">${p.path.map((c,j)=>`<span class="attr-flow-node" title="${esc(duration(p.steps[j].medianMs))} to ${j===p.path.length-1?'purchase':'next step'}">${platformMark(c)}${esc(c)}</span>`).join('<span class="attr-flow-arrow">›</span>')}<span class="attr-flow-arrow">›</span><span class="attr-flow-node">${platformMark('Shopify')}Purchase</span></span></td><td class="bcn-mono">${p.count.toLocaleString()}</td><td class="bcn-mono">${money(p.net_cents)}</td><td class="bcn-mono">${esc(days(p.medianMs))}</td><td><span class="attr-bar-track"><span style="width:${Math.abs(p.net_cents)/topSales*100}%"></span></span></td></tr>`).join('')}
   </tbody></table></div>`:`<p class="attr-context">${analysis?'No complete journeys in this period.':'Journey patterns are unavailable.'}</p>`}
   </div></section>`;

  const $=id=>root.querySelector('#'+id)||journeysRoot.querySelector('#'+id)||root.ownerDocument.getElementById(id);
  const orderList=ids=>`<p class="attr-context">Showing up to 50 orders. Open one to see its full journey; the Orders tab has all of them.</p><div class="attr-order-links">${ids.slice(0,50).map(id=>`<button class="bcn-btn" data-order="${esc(id)}">${esc(report.orders.find(r=>r.order_id===id)?.order_name||id)}</button>`).join('')}</div>`;
  const pathSteps=p=>`<ol class="attr-overview-path" aria-label="Observed channel sequence">${p.path.map((c,j)=>`<li>${platformMark(c)}<strong>${esc(c)}</strong><small>${esc(duration(p.steps[j].medianMs))} to ${j===p.path.length-1?'purchase':'next step'} · ${p.steps[j].count.toLocaleString()} order${p.steps[j].count===1?'':'s'}</small></li>`).join('')}<li>${platformMark('Shopify')}<strong>Purchase</strong></li></ol>`;
  const openPath=i=>{const p=paths[i];if(!p)return;$('path-title').textContent=p.path.join(' → ')+' → Purchase';$('path-content').innerHTML=pathSteps(p)+`<p>${p.count.toLocaleString()} orders · ${esc(money(p.net_cents))} in sales · about ${esc(days(p.medianMs))} from first visit to purchase.</p>`+orderList(p.orderIds);$('path-detail').showModal();};

  root.querySelector('#credit').onclick=event=>{
    const button=event.target.closest('[data-credit]');if(!button||button.disabled)return;
    credit=button.dataset.credit;
    for(const b of root.querySelectorAll('[data-credit]')){const on=b===button;b.classList.toggle('bcn-tab--active',on);b.setAttribute('aria-pressed',String(on));}
    root.querySelector('#scorecard').innerHTML=table();
  };
  // The orders dialog is a page-level element (both tabs open the same one), so its Close is
  // wired here rather than through a click handler on a panel it no longer sits in.
  $('path-detail').querySelector('[data-close]').onclick=()=>$('path-detail').close();
  root.onclick=event=>{
    const support=event.target.closest('[data-support]');if(support){const f=items[Number(support.dataset.support)];$('path-title').textContent=f.title;$('path-content').innerHTML=`<p>${esc(f.text)}</p>`+orderList(f.orderIds);$('path-detail').showModal();}
  };
  const openRow=event=>{const row=event.target.closest('[data-path]');if(row)openPath(Number(row.dataset.path));};
  journeysRoot.onclick=openRow;
  journeysRoot.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){const row=event.target.closest('[data-path]');if(row){event.preventDefault();openPath(Number(row.dataset.path));}}};

  // `paths` and `share` ride along for the AI summary card, which must describe
  // the SAME figures this tab rendered rather than recompute them.
  return {analysis,rows,findings:items,paths,share};
}
