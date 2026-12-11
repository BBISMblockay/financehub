// Overview: the whole customer journey as four pictures, above Channels / Journeys / Orders.
//
// Additive. Nothing that was on the page moved here and nothing here is on another tab: the
// other three tabs answer "who earns what", "which path", "which order"; this one answers
// "what does a journey look like at all". Every figure comes from journeyMap(), which is a
// cut of the journeys the page already decoded -- no new query, no second model.
import {journeyMap,colorScale} from './silo-attribution-journey-map.js';
import {nextChecks,reportRange} from './silo-attribution-next-checks.js';
import {duration} from './silo-attribution-overview-ui.js';
import {platformMark} from './silo-attribution-visuals.js';
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=n=>Number(n||0).toLocaleString('en-US');

// A left column of start nodes, a right column of close nodes, one ribbon per observed
// start->close pair. A node too small to carry its own label still has to be clickable and
// readable, which is what `minH` and the one-line label are for.
export const LABEL_GUTTER=190;
// `width` and the height this returns are PIXELS, measured from the card, not an arbitrary
// viewBox the browser then scales. A 1000-unit box drawn at 100% width is 2.5x on a wide
// screen: every node, every label and every ribbon inflates with the window, which is what
// this costs if it is ever reintroduced.
export function flowLayout(map,{width=900,gap=10,minH=12,nodeW=13,padTop=34,padBottom=12,crossOnly=false,maxHeight=560,rowHeight=28}={}){
  // The flow draws every channel; only the GRID folds its tail into "Other channels", and a
  // handoff between two folded channels must not become Other -> Other, which crossOnly drops.
  const source=map.flow||map.matrix;
  const cells=source.cells.filter(c=>!crossOnly||c.start!==c.close);
  const tot=side=>{const m=new Map();for(const c of cells)m.set(c[side],(m.get(c[side])||0)+c.count);return m;};
  const left=tot('start'),right=tot('close');
  const order=m=>[...m].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([c])=>c);
  const lOrder=order(left),rOrder=order(right);
  if(!cells.length)return {nodes:[],links:[],width,height:120,empty:true};
  const sum=[...left.values()].reduce((a,b)=>a+b,0);
  const rows=Math.max(lOrder.length,rOrder.length);
  let height=Math.min(maxHeight,Math.max(240,padTop+padBottom+rows*rowHeight));
  // A workspace with many channels tightens the spacing rather than growing the picture off
  // the screen; only when even the tightest spacing will not fit does the box get taller.
  const need=(m,g)=>rows*m+(rows-1)*g;
  if(need(minH,gap)>height-padTop-padBottom){
    const scale=(height-padTop-padBottom)/need(minH,gap);
    gap=Math.max(3,gap*scale);minH=Math.max(6,minH*scale);
    if(need(minH,gap)>height-padTop-padBottom)height=padTop+padBottom+need(minH,gap);
  }
  // Scale so the taller column fills the box once every node has at least `minH`.
  const fit=side=>{const list=side==='l'?lOrder:rOrder,m=side==='l'?left:right;
    const space=height-padTop-padBottom-gap*(list.length-1);
    let k=space/sum,guard=0;
    while(guard++<40){const small=list.filter(c=>m.get(c)*k<minH);
      const rest=space-small.length*minH,big=list.filter(c=>!small.includes(c)).reduce((a,c)=>a+m.get(c),0);
      const next=big>0?rest/big:k;if(!Number.isFinite(next)||Math.abs(next-k)<1e-6)break;k=next;}
    return k;};
  const kL=fit('l'),kR=fit('r');
  const h=(c,m,k)=>Math.max(minH,m.get(c)*k);
  const place=(list,m,k)=>{const out=new Map();let y=padTop;for(const c of list){out.set(c,y);y+=h(c,m,k)+gap;}return out;};
  const lY=place(lOrder,left,kL),rY=place(rOrder,right,kR);
  const gutter=Math.min(LABEL_GUTTER,Math.max(96,(width-nodeW*2-80)/2));
  const leftX=gutter,rightX=width-gutter-nodeW;

  const lCur=new Map(lY),rCur=new Map(rY);
  const links=[];
  for(const c of lOrder)for(const cell of cells.filter(x=>x.start===c).sort((a,b)=>rOrder.indexOf(a.close)-rOrder.indexOf(b.close))){
    const w=cell.count*kL;links.push({...cell,y0:lCur.get(c),h0:w});lCur.set(c,lCur.get(c)+w);
  }
  for(const c of rOrder)for(const link of links.filter(x=>x.close===c).sort((a,b)=>lOrder.indexOf(a.start)-lOrder.indexOf(b.start))){
    const w=link.count*kR;link.y1=rCur.get(c);link.h1=w;rCur.set(c,rCur.get(c)+w);
  }
  const nodes=[
    ...lOrder.map(c=>({channel:c,side:'start',x:leftX,y:lY.get(c),h:h(c,left,kL),count:left.get(c)})),
    ...rOrder.map(c=>({channel:c,side:'close',x:rightX,y:rY.get(c),h:h(c,right,kR),count:right.get(c)})),
  ];
  return {nodes,links,width,height,leftX,rightX,nodeW,empty:false};
}

function flowSvg(map,color,money,crossOnly,width){
  const L=flowLayout(map,{crossOnly,width});
  if(L.empty)return '<p class="attr-context">No handoffs between channels in this period.</p>';
  const ribbon=l=>{
    const x0=L.leftX+L.nodeW,x1=L.rightX,cx=(x0+x1)/2;
    const d=`M${x0},${l.y0} C${cx},${l.y0} ${cx},${l.y1} ${x1},${l.y1} L${x1},${l.y1+l.h1} C${cx},${l.y1+l.h1} ${cx},${l.y0+l.h0} ${x0},${l.y0+l.h0} Z`;
    const same=l.start===l.close;
    return `<path class="attr-ribbon" d="${d}" fill="${color(l.start)}" fill-opacity="${same?0.16:0.42}" tabindex="0" role="button"
      data-start="${esc(l.start)}" data-close="${esc(l.close)}"><title>${esc(l.start)} started, ${esc(l.close)} closed · ${num(l.count)} orders · ${esc(money(l.net_cents))}</title></path>`;
  };
  const label=n=>{
    const cy=n.y+n.h/2,x=n.side==='start'?n.x-10:n.x+L.nodeW+10,anchor=n.side==='start'?' text-anchor="end"':'';
    if(n.h>=30)return `<text class="attr-node-label" x="${x}" y="${cy-1}"${anchor}>${esc(n.channel)}</text><text class="attr-node-count bcn-mono" x="${x}" y="${cy+14}"${anchor}>${num(n.count)}</text>`;
    return `<text class="attr-node-label" x="${x}" y="${cy+4}"${anchor}>${esc(n.channel)} <tspan class="attr-node-count bcn-mono">${num(n.count)}</tspan></text>`;
  };
  return `<svg class="attr-flowmap" width="${L.width}" height="${L.height}" viewBox="0 0 ${L.width} ${L.height}" role="img" aria-label="Orders flowing from the channel that started the journey to the channel that closed the sale">
  <text class="attr-axis" x="${L.leftX+L.nodeW}" y="16" text-anchor="end">Started the journey</text>
  <text class="attr-axis" x="${L.rightX}" y="16">Closed the sale</text>
  ${[...L.links].sort((a,b)=>b.count-a.count).map(ribbon).join('')}
  ${L.nodes.map(n=>`<rect class="attr-mapnode" x="${n.x}" y="${n.y}" width="${L.nodeW}" height="${n.h}" rx="2" fill="${color(n.channel)}"><title>${esc(n.channel)} · ${num(n.count)} orders ${n.side==='start'?'started':'closed'}</title></rect>${label(n)}`).join('')}
  </svg>`;
}

function matrix(map,money){
  const {rows,cols,cells}=map.matrix;
  const at=(r,c)=>cells.find(x=>x.start===r&&x.close===c);
  const peak=new Map(cols.map(c=>[c.channel,Math.max(0,...cells.filter(x=>x.close===c.channel&&x.start!==x.close).map(x=>x.count))]));
  const cell=(r,c)=>{
    const v=at(r.channel,c.channel),same=r.channel===c.channel,top=peak.get(c.channel)||0;
    const weight=same||!v||!top?0:Math.pow(v.count/top,0.6);
    const shade=same?'':`background:color-mix(in srgb, var(--bcn-accent) ${(6+weight*72).toFixed(0)}%, transparent);`;
    if(!v)return `<td class="bcn-mono attr-cell${same?' attr-cell-same':''}">—</td>`;
    return `<td class="bcn-mono attr-cell${same?' attr-cell-same':''}" style="${shade}"><button type="button" data-start="${esc(r.channel)}" data-close="${esc(c.channel)}" title="${esc(r.channel)} started, ${esc(c.channel)} closed · ${esc(money(v.net_cents))}">${num(v.count)}</button></td>`;
  };
  // Fixed layout with declared column widths, and a table minimum that fits them: with auto
  // layout the label column was squeezed to 90px on a phone whatever its min-width said, and
  // every channel name became "Or…".
  const nameW=168,numW=66,least=nameW+numW*(cols.length+1);
  return `<div class="attr-table-wrap"><table class="bcn-table attr-matrix" style="min-width:${least}px">
  <colgroup><col style="width:${nameW}px">${cols.map(()=>`<col style="width:${numW}px">`).join('')}<col style="width:${numW}px"></colgroup><thead><tr><th>Started ↓ &nbsp;Closed →</th>${cols.map(c=>`<th><span title="${esc(c.channel)}">${esc(c.channel)}</span></th>`).join('')}<th>Started</th></tr></thead><tbody>
  ${rows.map(r=>`<tr><th scope="row"><span class="attr-rowname" title="${esc(r.channel)}">${platformMark(r.channel)}<span>${esc(r.channel)}</span></span></th>${cols.map(c=>cell(r,c)).join('')}<td class="bcn-mono">${num(r.count)}</td></tr>`).join('')}
  </tbody><tfoot><tr><th>Closed</th>${cols.map(c=>`<td class="bcn-mono">${num(c.count)}</td>`).join('')}<td class="bcn-mono">${num(map.eligible)}</td></tr></tfoot></table></div>`;
}

function depth(map,money){
  const cap=Math.max(1,...map.depth.map(d=>d.orders));
  return `<div class="attr-table-wrap"><table class="bcn-table attr-depth"><thead><tr><th>Channels involved</th><th>Orders</th><th></th><th>Sales</th><th>Average order</th></tr></thead><tbody>
  ${map.depth.map(d=>`<tr><td>${esc(d.label)}</td><td class="bcn-mono">${num(d.orders)}</td><td><span class="attr-bar-track"><span style="width:${d.orders/cap*100}%"></span></span></td><td class="bcn-mono">${esc(money(d.net_cents))}</td><td class="bcn-mono">${d.orders?esc(money(Math.round(d.net_cents/d.orders))):'—'}</td></tr>`).join('')}
  </tbody></table></div>`;
}

// root: the Overview tab. `openOrders(title, orderIds)` raises the page-level orders dialog.
// The card itself, as markup: a pure function of the rules' output, so what it says can be
// asserted without a browser -- the same reason flowLayout is exported below.
export function checksMarkup(checks,period=''){
  if(!checks)return '';
  // Folded shut by default — same disclosure pattern as Sales-by-day / the flow map.
  // The handoff heatmap sits above this so the tab opens on the picture, not the prose.
  const summary=`<summary class="attr-fold-head"><span class="attr-lead-text"><strong>What to check next</strong>${period?` ${esc(period)}`:''}</span></summary>`;
  if(checks.blocked){
    const {reason,count,step}=checks.blocked;
    return `<section class="bcn-card attr-map-card attr-checks"><div class="bcn-card-body"><details class="attr-fold" id="checksfold">${summary}
     <div class="attr-fold-body">
     <p class="attr-check-gap"><span class="bcn-pill">${num(checks.coverage.eligible)} of ${num(checks.coverage.total)} orders have a full visit history</span>${reason?` <span class="attr-context">Biggest gap: ${esc(reason)} (${num(count)})</span>`:''}</p>
     <p class="attr-check-step">${esc(step)}</p>
     </div></details></div></section>`;
  }
  if(!checks.items.length)return '';
  const suggestion=item=>{
    const counts=`<span class="bcn-pill attr-check-count">Starts ${num(item.starts)}</span><span class="bcn-pill attr-check-count">Closes ${num(item.closes)}</span>`;
    const where=item.kind==='starts'
      ? `<p class="attr-check-where">Biggest handoff: <strong>${esc(item.channel)}</strong> \u2192 <strong>${esc(item.partner.channel)}</strong>, ${num(item.partner.count)} ${item.partner.count===1?'order':'orders'}.</p>`
      : `<p class="attr-check-where">Began at: ${item.origins.map(o=>`<strong>${esc(o.channel)}</strong> (${num(o.count)})`).join(', ')}.</p>`;
    const domains=item.domains.length
      ? `<ul class="attr-check-domains">${item.domains.map(d=>`<li><span class="bcn-mono">${esc(d.domain)}</span> <span class="attr-context">${num(d.count)}</span></li>`).join('')}</ul>`
      : '';
    return `<li class="attr-check"><p class="attr-check-head"><strong>${esc(item.channel)}</strong> ${item.kind==='starts'?'starts more orders than it closes':'closes more orders than it starts'} ${counts}</p>
     ${where}<p class="attr-check-step">${esc(item.step)}</p>${domains}
     <p><button class="bcn-btn attr-check-open" data-check="${esc(String(item.kind))}" data-channel="${esc(item.channel)}">Open these orders</button></p></li>`;
  };
  return `<section class="bcn-card attr-map-card attr-checks"><div class="bcn-card-body"><details class="attr-fold" id="checksfold">${summary}
   <div class="attr-fold-body">
   <ul class="attr-check-list">${checks.items.map(suggestion).join('')}</ul>
   <p class="attr-context attr-check-foot">An observed handoff is not proof that a channel caused the sale.</p>
   </div></details></div></section>`;
}

export function mountJourneyMap(root,{report,analysis=null,journeyError=null,openOrders=null}){
  const map=journeyMap(report,analysis);
  const range=reportRange(report);
  const period=range?`${range.start} to ${range.end}`:'';
  const checks=nextChecks(map,{exclusions:analysis?.exclusions||[],journeys:analysis?.journeys||null});
  if(!map||!map.eligible){
    // NO eligible journey is the case the tracking-gap card exists for, not the one to hide it
    // in: a period whose journeys are all pending or missing is exactly when a person needs the
    // count, the reason by name and one step. The pictures are omitted because there is nothing
    // to draw, and the generic line is kept only where there is no analysis to count at all.
    const gap=checksMarkup(checks,period);
    root.innerHTML=gap||`<section class="bcn-card"><div class="bcn-card-body"><p class="attr-context">${esc(journeyError||'No complete customer journeys in this period, so there is nothing to map yet. The orders themselves are on the Orders tab.')}</p></div></section>`;
    return null;
  }
  const money=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:report.currency,maximumFractionDigits:0}).format(n/100);
  const color=colorScale(map.channels);
  let crossOnly=false,flowOpen=false;

  const stat=(label,value,note)=>`<div class="bcn-kpi"><div class="bcn-kpi-label">${esc(label)}</div><div class="bcn-kpi-value">${esc(value)}</div>${note?`<div class="attr-kpi-note">${esc(note)}</div>`:''}</div>`;
  const strip=`<section class="bcn-kpi-band attr-journey-kpis">
   ${stat('First visit to order',duration(map.timing.firstMs),'Half of orders are quicker')}
   ${stat('Last visit to order',duration(map.timing.lastMs),'How late the closing visit lands')}
   ${stat('Quickest to close',map.timing.fastest?map.timing.fastest.channel:'—',map.timing.fastest?duration(map.timing.fastest.medianMs):'')}
   ${stat('Slowest to close',map.timing.slowest?map.timing.slowest.channel:'—',map.timing.slowest?duration(map.timing.slowest.medianMs):'')}
  </section>`;

  const card=(title,lead,body,extra='')=>`<section class="bcn-card attr-map-card"><div class="bcn-card-body">
   <div class="attr-view-head"><div class="attr-lead"><span class="attr-lead-text"><strong>${title}</strong> ${lead}</span></div>${extra}</div>${body}</div></section>`;
  // The flow is the big picture and is folded away by default, so the Overview opens on the
  // numbers. `<details>` because it must still be in the DOM when shut, and because the browser
  // gives it a keyboard-reachable disclosure for free.
  const foldedCard=(title,lead,body,extra='')=>`<section class="bcn-card attr-map-card"><div class="bcn-card-body">
   <details class="attr-fold" id="flowfold"${flowOpen?' open':''}><summary class="attr-fold-head"><span class="attr-lead-text"><strong>${title}</strong> ${lead}</span></summary>
   <div class="attr-fold-body"><div class="attr-view-head">${extra}</div>${body}</div></details></div></section>`;

  // "What to check next": folded shut by default (Blake). Deterministic — see
  // silo-attribution-next-checks.js. Heatmap sits directly under the KPI strip.
  const checksCard=()=>checksMarkup(checks,period);

  // The drawing width is the card's own inner width, in CSS pixels, so the picture is the
  // same size on a laptop and on a 32-inch monitor rather than being stretched to fill it.
  const flowWidth=()=>Math.max(560,Math.min(1100,(root.clientWidth||900)-44));
  let lastWidth=flowWidth();
  function draw(){
    root.innerHTML=strip
     +card('Channel handoffs','',matrix(map,money))
     +checksCard()
     +foldedCard('Where orders start and close',
        `${num(map.eligible)} of ${num(map.total)} orders have a full visit history.`,
        `<div id="flowbox">${flowSvg(map,color,money,crossOnly,flowWidth())}</div>`,
        `<div class="bcn-tabs attr-credit" id="flowmode" role="group" aria-label="Which journeys to show"><button class="bcn-tab${crossOnly?'':' bcn-tab--active'}" data-mode="all" aria-pressed="${!crossOnly}">All journeys</button><button class="bcn-tab${crossOnly?' bcn-tab--active':''}" data-mode="cross" aria-pressed="${crossOnly}">Handoffs only</button></div>`)
     +card('Channels per order','',depth(map,money));

    const mode=root.querySelector('#flowmode');
    if(mode)mode.onclick=event=>{
      const button=event.target.closest('[data-mode]');if(!button)return;
      crossOnly=button.dataset.mode==='cross';draw();
    };
    const fold=root.querySelector('#flowfold');
    if(fold)fold.addEventListener('toggle',()=>{
      flowOpen=fold.open;
      // A shut `<details>` has no layout, so the width measured while it was shut is not the
      // width it opens at. Redraw at the real one.
      if(!flowOpen)return;
      const next=flowWidth();
      if(Math.abs(next-lastWidth)<1)return;
      lastWidth=next;
      const box=root.querySelector('#flowbox');
      if(box)box.innerHTML=flowSvg(map,color,money,crossOnly,next);
    });
  }
  draw();
  // Only the flow is laid out in pixels, so only it has to be redrawn when the window changes.
  let resizeTimer=null;
  const onResize=()=>{
    clearTimeout(resizeTimer);
    resizeTimer=setTimeout(()=>{
      const next=flowWidth();
      if(Math.abs(next-lastWidth)<24||!flowOpen)return;
      lastWidth=next;
      const box=root.querySelector('#flowbox');
      if(box)box.innerHTML=flowSvg(map,color,money,crossOnly,next);
    },150);
  };
  root.ownerDocument.defaultView.addEventListener('resize',onResize);

  const openCell=el=>{
    const {start,close}=el.dataset;
    // A ribbon names a real channel pair, a grid cell may name the folded "Other channels":
    // look in the flow's own cells first, then in the grid's.
    const find=list=>list.find(c=>c.start===start&&c.close===close);
    const cell=find(map.flow?.cells||[])||find(map.matrix.cells);
    if(!cell||!openOrders)return;
    openOrders(`${start} started · ${close} closed`,cell.orderIds,`${num(cell.count)} orders · ${money(cell.net_cents)} in sales.`);
  };
  // The suggestion's own drill-down: the orders the counts on it were taken from, nothing wider.
  const openCheck=el=>{
    const item=(checks?.items||[]).find(i=>i.kind===el.dataset.check&&i.channel===el.dataset.channel);
    if(!item||!openOrders)return;
    const title=item.kind==='starts'
      ? `${item.channel} started \u00b7 ${item.partner.channel} closed`
      : `${item.channel} closed \u00b7 began elsewhere`;
    openOrders(title,item.orderIds,`${num(item.orderIds.length)} orders${period?` \u00b7 ${period}`:''}.`);
  };
  root.addEventListener('click',event=>{
    const check=event.target.closest('[data-check]');if(check){openCheck(check);return;}
    const el=event.target.closest('[data-start]');if(el)openCell(el);});
  root.addEventListener('keydown',event=>{
    if(event.key!=='Enter'&&event.key!==' ')return;
    const el=event.target.closest('[data-start]');if(!el)return;event.preventDefault();openCell(el);
  });
  return map;
}
