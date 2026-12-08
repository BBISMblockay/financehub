// "What to check next": deterministic reading hints over the SAME figures the Overview tab
// already draws. No query, no model call, no company or channel name anywhere in here -- a
// suggestion is produced by arithmetic on this report's own starts, closes and handoffs, so a
// workspace with a different channel mix gets different suggestions from the same code.
//
// What this is NOT. An observed handoff is not proof that one channel caused the sale, so every
// suggestion is phrased as something to CHECK and nothing here moves money. The three numbers
// Attribution keeps apart stay apart: the Shopify tie-out, visit-history coverage, and sales
// divided by marketing spend are each about a different thing, and no suggestion mixes them.

// The minimums, all explicit, all shares or counts of this report's own data.
export const MIN_ELIGIBLE=100;    // journeys with a full visit history before any advice at all
export const MIN_COVERAGE=0.7;    // ...and that must be at least this share of the orders
export const MIN_CHANNEL=30;      // orders on the BIGGER side of a channel's imbalance
export const MIN_GAP=20;          // the imbalance itself, in orders
export const MIN_GAP_SHARE=0.25;  // ...and as a share of that bigger side
export const MIN_HANDOFF=10;      // orders behind a handoff worth naming
export const MAX_SUGGESTIONS=2;
export const MAX_ORIGINS=3;
export const MAX_DOMAINS=4;

// One step per exclusion reason SILO itself records. These are SILO's own vocabulary, not a
// company's data, which is why they can be named here.
const STEPS=new Map([
  ['Missing evidence','The journey sync has not reached these orders yet. Reload this period once it has.'],
  ['Missing journey','The journey sync has not reached these orders yet. Reload this period once it has.'],
  ['Pending journey','Shopify is still building these journeys. Reload this period later today.'],
  ['Commerce channel','These orders came through a sales channel rather than the storefront, so visits will never cover them. Report on the storefront period instead.'],
  ['Direct only','These orders show only direct visits. Check that your campaigns carry UTM tags.'],
  ['No eligible non-direct touches','These orders show only direct visits. Check that your campaigns carry UTM tags.'],
  ['Unknown source in journey','Some visits carry a source SILO cannot map. Check the UTM tags on your campaigns, then reload.'],
]);
const FALLBACK_STEP='Open the Journeys tab to see which orders are missing a visit history before reading anything into the channel numbers.';

// The imbalance a suggestion is built on: it must be big in orders AND big relative to the
// channel, so neither a huge channel's rounding nor a tiny channel's two orders qualifies.
export function imbalance(starts,closes){
  const bigger=Math.max(starts,closes),gap=Math.abs(starts-closes);
  if(bigger<MIN_CHANNEL||gap<MIN_GAP||gap<bigger*MIN_GAP_SHARE)return null;
  return {gap,bigger,kind:starts>closes?'starts':'closes'};
}

function byCount(a,b){return b.count-a.count||a.channel.localeCompare(b.channel);}

// One entry per ORDER per host, so a journey that touched the same referrer five times does not
// outweigh five journeys. Returns [] when nothing in those journeys carries a referring host,
// which is the honest answer for a channel whose visits have none.
export function referringDomains(journeys,channel,orderIds,limit=MAX_DOMAINS){
  if(!journeys)return [];
  const wanted=new Set(orderIds),counts=new Map();
  for(const orderId of wanted){
    const j=journeys.get?.(orderId);
    if(!j||!j.eligible)continue;
    for(const host of new Set(j.touches.filter(t=>t.channel===channel&&t.host).map(t=>t.host)))
      counts.set(host,(counts.get(host)||0)+1);
  }
  return [...counts].map(([domain,count])=>({domain,count}))
    .sort((a,b)=>b.count-a.count||a.domain.localeCompare(b.domain)).slice(0,limit);
}

export function nextChecks(map,{exclusions=[],journeys=null}={}){
  // No map, or no orders at all: a coverage line reading "0 of 0" is not a tracking gap, it is
  // an empty period, and the page already says so in its own words.
  if(!map||!map.total)return null;
  const eligible=map.eligible,total=map.total;
  const share=total?eligible/total:0;
  const coverage={eligible,total,share};

  // Rule three, and it comes first: too little to read means no budget advice at all. The gap
  // and one step take the place of the suggestions rather than sitting beside them.
  if(eligible<MIN_ELIGIBLE||share<MIN_COVERAGE){
    const biggest=[...exclusions].sort((a,b)=>b.count-a.count||String(a.reason).localeCompare(String(b.reason)))[0]||null;
    const thin=eligible<MIN_ELIGIBLE&&share>=MIN_COVERAGE;
    return {coverage,items:[],blocked:{
      reason:biggest?.reason||null,count:biggest?.count||0,
      // A period that is simply SMALL is a different problem from one that is badly covered, and
      // the step differs: widen the period, versus fix the tracking.
      step:thin?`Widen the date range. ${eligible} ${eligible===1?'order':'orders'} with a full visit history is too few to tell a pattern from noise.`
        :(STEPS.get(biggest?.reason)||FALLBACK_STEP),
    }};
  }

  const starts=new Map(map.flow.rows.map(r=>[r.channel,r.count]));
  const closes=new Map(map.flow.cols.map(c=>[c.channel,c.count]));
  const items=[];
  for(const channel of new Set([...starts.keys(),...closes.keys()])){
    const s=starts.get(channel)||0,c=closes.get(channel)||0;
    const off=imbalance(s,c);
    if(!off)continue;

    if(off.kind==='starts'){
      // Where the orders this channel OPENS are closing instead. Named only when one handoff is
      // big enough to be worth opening; otherwise the imbalance is spread too thin to point at.
      const away=map.flow.cells.filter(cell=>cell.start===channel&&cell.close!==channel)
        .map(cell=>({channel:cell.close,count:cell.count,orderIds:cell.orderIds})).sort(byCount);
      if(!away.length||away[0].count<MIN_HANDOFF)continue;
      const partner=away[0];
      items.push({kind:'starts',channel,starts:s,closes:c,gap:off.gap,partner,origins:[],domains:[],
        orderIds:partner.orderIds,
        step:`Follow the ${channel} to ${partner.channel} path before cutting ${channel} on last click.`});
      continue;
    }

    // Where the orders this channel CLOSES began. The referring domains are offered only where
    // the journeys carry them: that is what separates a real partner from a self-referral, and
    // SILO already drops a visit referred by the store's own hosts or a checkout provider, so a
    // domain that survives to here is one worth looking at.
    const from=map.flow.cells.filter(cell=>cell.close===channel&&cell.start!==channel)
      .map(cell=>({channel:cell.start,count:cell.count,orderIds:cell.orderIds})).sort(byCount);
    if(!from.length||from[0].count<MIN_HANDOFF)continue;
    const origins=from.slice(0,MAX_ORIGINS);
    const orderIds=from.flatMap(o=>o.orderIds);
    const domains=referringDomains(journeys,channel,orderIds);
    items.push({kind:'closes',channel,starts:s,closes:c,gap:off.gap,partner:null,origins,domains,orderIds,
      step:domains.length
        ?`Check which referring domains below are a real partner before moving spend to ${channel}.`
        :`Check where these orders begin before moving spend to ${channel}.`});
  }

  // The biggest imbalance first, and at most two: a list of suggestions is a list nobody reads.
  items.sort((a,b)=>b.gap-a.gap
    ||(a.kind==='starts'?0:1)-(b.kind==='starts'?0:1)
    ||a.channel.localeCompare(b.channel));
  return {coverage,blocked:null,items:items.slice(0,MAX_SUGGESTIONS),considered:items.length};
}

// The report's own period, from the days it reconciled -- the page has no start/end of its own.
export function reportRange(report){
  const days=(report?.reconciliation||[]).map(r=>r.day).filter(Boolean).sort();
  return days.length?{start:days[0],end:days.at(-1),days:days.length}:null;
}
