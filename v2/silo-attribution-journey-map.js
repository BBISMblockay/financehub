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

// A channel's colour is a function of its NAME and nothing else. Keyed by position in this
// report's channel list, every colour moved whenever that list changed -- a different date
// range, or one channel appearing or disappearing, repainted the whole picture, which reads
// as the page being unreliable. Hashing the name keeps a channel the same colour in every
// period, every tab and every workspace, and still puts no company's name in code.
//
// The cost is deliberate: with more channels than swatches two names can land on the same
// colour. That is why every node, lane and cell is LABELLED, and why no reading here depends
// on telling two colours apart. Resolving collisions by probing was tried and reverted -- it
// makes a colour depend on which OTHER channels happen to be in the period, which is the
// instability this exists to remove.
// Hue comes from the name's own hash rather than from a fixed list of swatches: a list short
// enough to be distinct is short enough for two channels to land on the same entry, and
// resolving that by probing would make a colour depend on which OTHER channels are in the
// period -- the instability this exists to remove. Lightness is pulled down through the
// yellow-green band, where a mid lightness washes out on white.
const fnv=(text,seed)=>{let h=seed>>>0;for(const ch of String(text)){h^=ch.charCodeAt(0);h=Math.imul(h,16777619)>>>0;}return h;};
export const channelHue=channel=>fnv(channel,2166136261)%360;
// A second, independent hash picks one of three shades, so two names that happen to land on
// a near hue are still told apart. Lightness is pulled down through the yellow-green band,
// where a mid lightness washes out on white, and up through the blues, where it goes muddy.
export function channelColor(channel){
  const hue=channelHue(channel);
  const base=hue>=40&&hue<=170?38:hue>=200&&hue<=280?52:46;
  const tier=fnv(channel,2654435761)%3;
  return `hsl(${hue} ${[72,58,64][tier]}% ${base+[0,9,-6][tier]}%)`;
}
export const colorScale=()=>channelColor;
