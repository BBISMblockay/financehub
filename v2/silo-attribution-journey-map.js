// The Overview tab's four pictures of the whole customer journey, derived from the SAME
// observed journeys the Journeys tab ranks (analyzeJourneys). Nothing here re-reads the
// database, re-classifies a visit or changes a published allocation: every figure is a
// different cut of `analysis.journeys`, which is why the Overview tab costs no extra query.
//
// Ineligible journeys are left out of all four, exactly as they are left out of the ranked
// path list -- `eligible` and `total` ride along so the tab can say so on screen.
import {median} from './silo-attribution-overview.js';
const HOUR=3600000,DAY=86400000;

// How long before the order a visit happened. The last bucket is open-ended: a report can
// run a 60-day credit window, so there is no fixed ceiling.
export const BUCKETS=[
  {label:'<1h',max:HOUR},
  {label:'1-6h',max:6*HOUR},
  {label:'6-24h',max:DAY},
  {label:'1-3d',max:3*DAY},
  {label:'3-7d',max:7*DAY},
  {label:'7-14d',max:14*DAY},
  {label:'14d+',max:Infinity},
];
export function bucketIndex(ms){
  if(!Number.isFinite(ms)||ms<0)throw Error('Invalid time before order');
  const i=BUCKETS.findIndex(b=>ms<b.max);
  return i===-1?BUCKETS.length-1:i;
}

// Enough of a channel to name it the fastest or the slowest without a handful of orders
// deciding it. Generic: a share of this report's own eligible journeys, with a small floor.
export const laneFloor=eligible=>Math.max(5,Math.round(eligible*0.01));

export function journeyMap(report,analysis){
  if(!analysis)return null;
  const value=new Map(report.orders.map(o=>[o.order_id,o.net_cents]));
  const cells=new Map(),startTot=new Map(),closeTot=new Map(),lanes=new Map();
  const depthBuckets=[0,1,2,3].map(i=>({label:i===3?'4 or more':String(i+1),channels:i+1,orders:0,net_cents:0}));
  const firstGaps=[],lastGaps=[];
  let eligible=0,net_cents=0;

  for(const [orderId,j] of analysis.journeys){
    if(!j.eligible)continue;
    const money=value.get(orderId)||0;
    eligible++;net_cents+=money;

    const start=j.touches[0].channel,close=j.touches.at(-1).channel,key=start+'\u0000'+close;
    const cell=cells.get(key)||{start,close,count:0,net_cents:0,orderIds:[]};
    cell.count++;cell.net_cents+=money;cell.orderIds.push(orderId);cells.set(key,cell);
    startTot.set(start,(startTot.get(start)||0)+1);
    closeTot.set(close,(closeTot.get(close)||0)+1);

    firstGaps.push(j.created-j.touches[0].time);
    lastGaps.push(j.created-j.touches.at(-1).time);

    // One entry per channel per order: the LAST time that channel was seen before the
    // order. Counting every repeat visit would let one chatty channel set its own median.
    const lastSeen=new Map();
    for(const t of j.touches)lastSeen.set(t.channel,j.created-t.time);
    for(const [channel,gap] of lastSeen){
      const lane=lanes.get(channel)||{channel,count:0,buckets:BUCKETS.map(()=>0),gaps:[]};
      lane.count++;lane.buckets[bucketIndex(gap)]++;lane.gaps.push(gap);lanes.set(channel,lane);
    }

    const d=depthBuckets[Math.min(lastSeen.size,4)-1];
    d.orders++;d.net_cents+=money;
  }

  const byCount=(a,b)=>b.count-a.count||a.channel.localeCompare(b.channel);
  const rows=[...startTot].map(([channel,count])=>({channel,count})).sort(byCount);
  const cols=[...closeTot].map(([channel,count])=>({channel,count})).sort(byCount);
  const laneRows=[...lanes.values()]
    .map(l=>({channel:l.channel,count:l.count,buckets:l.buckets,medianMs:median(l.gaps)}))
    .sort((a,b)=>a.medianMs-b.medianMs||a.channel.localeCompare(b.channel));

  const floor=laneFloor(eligible);
  const named=laneRows.filter(l=>l.count>=floor);
  const ranked=named.length?named:laneRows;

  return {
    eligible,total:analysis.total,net_cents,
    // Every channel that appears anywhere, in one stable order, so a colour never moves
    // between the flow, the lanes and the matrix.
    channels:[...new Set([...rows.map(r=>r.channel),...cols.map(c=>c.channel),...laneRows.map(l=>l.channel)])].sort(),
    matrix:{rows,cols,cells:[...cells.values()].sort((a,b)=>b.count-a.count)},
    lanes:laneRows,
    depth:depthBuckets,
    timing:{
      firstMs:median(firstGaps),
      lastMs:median(lastGaps),
      fastest:ranked[0]||null,
      slowest:ranked.at(-1)||null,
    },
  };
}

// Colour by position in the report's own sorted channel list: deterministic for a given
// report, never a name baked into code, and no two channels share a colour until there are
// more channels than swatches.
export const SWATCHES=['#2563eb','#0d9488','#9333ea','#c026d3','#16a34a','#ea580c','#ca8a04','#e11d48','#0891b2','#7c3aed','#65a30d','#db2777'];
export function colorScale(channels){
  const index=new Map(channels.map((c,i)=>[c,i]));
  return channel=>SWATCHES[(index.get(channel)??0)%SWATCHES.length];
}
