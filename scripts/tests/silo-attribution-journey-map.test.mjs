import test from 'node:test';
import assert from 'node:assert/strict';
import {allocate} from '../../v2/silo-attribution-model.js';
import {analyzeJourneys} from '../../v2/silo-attribution-overview.js';
import {journeyMap,bucketIndex,laneFloor,colorScale,channelColor,channelHue,BUCKETS,foldMatrix,MATRIX_CAP,MATRIX_OTHER} from '../../v2/silo-attribution-journey-map.js';
import {flowLayout} from '../../v2/silo-attribution-journey-map-ui.js';

const company='00000000-0000-0000-0000-000000000001',store='00000000-0000-0000-0000-000000000002';
const HOUR=3600000,DAY=86400000;
const CREATED='2026-09-15T10:00:00Z';

// visits: [{source,medium,hoursBefore}], oldest first.
function makeOrder(id,visits,net=10000,created=CREATED){
  const createdMs=Date.parse(created);
  const nodes=visits.map((v,i)=>({id:`o${id}v${i}`,occurredAt:new Date(createdMs-v.hoursBefore*HOUR).toISOString(),utmParameters:{source:v.source,medium:v.medium}}));
  const order={id:`gid://shopify/Order/${id}`,name:'#O'+id,sourceName:'web',createdAt:created,
    customerJourneySummary:{ready:true,firstVisit:nodes[0],lastVisit:nodes.at(-1),moments:{nodes,pageInfo:{hasNextPage:false}}}};
  const allocation=allocate(order,null,null,{windowDays:30});
  const row={company_entity_id:company,connection_id:store,order_id:String(id),order_name:order.name,window_days:30,
    allocation,channel:allocation.channel,net_cents:net,total_cents:net,evidence_fetched_at:'2026-09-16T00:00:00Z'};
  return {row,record:{...row,evidence:{order,own_hosts:['store.test']},fetched_at:row.evidence_fetched_at}};
}
const meta=h=>({source:'facebook',medium:'paid',hoursBefore:h});
const sms=h=>({source:'redo',medium:'sms',hoursBefore:h});
const google=h=>({source:'google',medium:'cpc',hoursBefore:h});

function build(specs){
  const made=specs.map((s,i)=>makeOrder(i+1,s.visits,s.net??10000));
  const orders=made.map(m=>m.row),net=orders.reduce((t,o)=>t+o.net_cents,0);
  const report={orders,net,total:net,currency:'USD'};
  return {report,records:made.map(m=>m.record),analysis:analyzeJourneys(report,made.map(m=>m.record))};
}

test('the matrix counts each order once, by the channel that started it and the one that closed it',()=>{
  const {report,analysis}=build([
    {visits:[meta(72),sms(2)]},
    {visits:[meta(96),sms(3)]},
    {visits:[meta(48),sms(1)]},
    {visits:[meta(30),meta(4)]},
    {visits:[meta(20),meta(5)]},
    {visits:[google(50)]},
  ]);
  const map=journeyMap(report,analysis);
  assert.equal(map.eligible,6);
  assert.equal(map.total,6);
  const cell=(a,b)=>map.matrix.cells.find(c=>c.start===a&&c.close===b);
  assert.equal(cell('Meta Ads','Redo SMS').count,3,'three orders Meta started and SMS closed');
  assert.equal(cell('Meta Ads','Meta Ads').count,2);
  assert.equal(cell('Google Ads','Google Ads').count,1);
  assert.equal(cell('Meta Ads','Redo SMS').net_cents,30000);
  // Every order lands in exactly one cell, so the cells add up to the eligible journeys.
  assert.equal(map.matrix.cells.reduce((t,c)=>t+c.count,0),map.eligible);
  assert.equal(map.matrix.rows.find(r=>r.channel==='Meta Ads').count,5);
  assert.equal(map.matrix.cols.find(c=>c.channel==='Redo SMS').count,3);
  assert.deepEqual(cell('Meta Ads','Redo SMS').orderIds,['1','2','3']);
});

test('a lane is one entry per channel per order, timed from that channel LAST being seen',()=>{
  // Meta is seen 96h out and again 2h out on both orders. Counting every visit, or timing from
  // the first, would make Meta look like a 4-day channel; it was last seen 2 hours before.
  const {report,analysis}=build([
    {visits:[meta(96),meta(2),sms(1)]},
    {visits:[meta(96),meta(2),sms(1)]},
  ]);
  const map=journeyMap(report,analysis);
  const lane=c=>map.lanes.find(l=>l.channel===c);
  assert.equal(lane('Meta Ads').count,2,'two orders, not four visits');
  assert.equal(lane('Meta Ads').medianMs,2*HOUR);
  assert.equal(lane('Redo SMS').medianMs,1*HOUR);
  assert.equal(lane('Meta Ads').buckets.reduce((a,b)=>a+b,0),2);
  assert.equal(lane('Meta Ads').buckets[bucketIndex(2*HOUR)],2);
  // Sorted quickest to slowest.
  assert.deepEqual(map.lanes.map(l=>l.channel),['Redo SMS','Meta Ads']);
});

test('timing callouts read first visit, last visit and the ranked channels',()=>{
  const {report,analysis}=build([
    {visits:[meta(48),sms(2)]},
    {visits:[meta(48),sms(2)]},
    {visits:[meta(48),sms(2)]},
    {visits:[meta(48),sms(2)]},
    {visits:[meta(48),sms(2)]},
  ]);
  const map=journeyMap(report,analysis);
  assert.equal(map.timing.firstMs,48*HOUR,'first visit to order');
  assert.equal(map.timing.lastMs,2*HOUR,'last visit to order');
  assert.equal(map.timing.fastest.channel,'Redo SMS');
  assert.equal(map.timing.slowest.channel,'Meta Ads');
});

test('a channel too small to be representative is not named quickest or slowest',()=>{
  const specs=[];
  for(let i=0;i<200;i++)specs.push({visits:[meta(48),sms(2)]});
  specs.push({visits:[google(1)]});           // one order: under the floor
  const {report,analysis}=build(specs);
  const map=journeyMap(report,analysis);
  assert.equal(laneFloor(map.eligible),5,'1% of 201, floored at 5');
  assert.ok(map.lanes.some(l=>l.channel==='Google Ads'),'it still has a lane');
  assert.notEqual(map.timing.fastest.channel,'Google Ads','but one order does not name the quickest');
  assert.equal(map.timing.fastest.channel,'Redo SMS');
});

test('depth counts distinct channels, not visits, and carries the money',()=>{
  const {report,analysis}=build([
    {visits:[meta(5),meta(4),meta(3)],net:1000},   // three visits, one channel
    {visits:[meta(5),sms(2)],net:2000},
    {visits:[meta(9),sms(5),google(2)],net:4000},
  ]);
  const map=journeyMap(report,analysis);
  const band=n=>map.depth.find(d=>d.channels===n);
  assert.equal(band(1).orders,1);assert.equal(band(1).net_cents,1000);
  assert.equal(band(2).orders,1);assert.equal(band(2).net_cents,2000);
  assert.equal(band(3).orders,1);assert.equal(band(3).net_cents,4000);
  assert.equal(band(4).orders,0);
  assert.equal(map.depth.reduce((t,d)=>t+d.orders,0),map.eligible);
  assert.equal(map.depth.reduce((t,d)=>t+d.net_cents,0),map.net_cents);
});

test('ineligible journeys are left out of the map, and the tab can say so',()=>{
  const made=[makeOrder(1,[meta(10),sms(2)]),makeOrder(2,[meta(10),sms(2)])];
  const report={orders:made.map(m=>m.row),net:20000,total:20000,currency:'USD'};
  const broken=structuredClone(made[1].record);
  broken.evidence.order.customerJourneySummary.ready=false;
  const analysis=analyzeJourneys(report,[made[0].record,broken]);
  const map=journeyMap(report,analysis);
  assert.equal(map.eligible,1);
  assert.equal(map.total,2);
  assert.equal(map.matrix.cells.reduce((t,c)=>t+c.count,0),1);
  assert.equal(journeyMap(report,null),null,'no analysis, no map');
});

test('time buckets cover every gap with no overlap',()=>{
  assert.equal(bucketIndex(0),0);
  assert.equal(bucketIndex(HOUR-1),0);
  assert.equal(bucketIndex(HOUR),1,'exactly one hour is the next bucket up');
  assert.equal(bucketIndex(DAY),3);
  assert.equal(bucketIndex(59*DAY),BUCKETS.length-1,'a 60-day window still lands somewhere');
  assert.throws(()=>bucketIndex(-1),/Invalid time/);
});

test('a channel keeps its colour whatever else is in the period',()=>{
  const channels=['Amazon','Google Ads','Meta Ads','Redo SMS'];
  const color=colorScale(channels);
  // The complaint this answers: a 7-day report and a 30-day report see different channels, and
  // the whole picture repainted, because the colour used to be the position in this list.
  for(const other of [
    ['Meta Ads'],
    ['Amazon','Google Ads','Meta Ads','Redo SMS','TikTok Ads','Direct','Referral','Paid — Other'],
    ['Meta Ads','Redo SMS'],
    [...channels].reverse(),
    [],
  ]){
    const shifted=colorScale(other);
    for(const channel of channels)
      assert.equal(shifted(channel),color(channel),`${channel} keeps its colour beside ${other.length} others`);
  }
  assert.equal(color('Meta Ads'),channelColor('Meta Ads'),'and it is the colour its own name alone gives');
  // Sixteen real channel names, all legible and none identical: the hue space is the name's,
  // not a short list two names can land on together.
  const real=['Meta Ads','Organic Search','Redo Email','Google Ads','Redo SMS','Referral',
    'Meta Social — Unspecified','Paid — Other','Google Organic Shopping','Email — Other',
    'TikTok Ads','Other Tagged','SMS — Other','Search — Unspecified','Attentive Email','Attentive SMS'];
  assert.equal(new Set(real.map(channelColor)).size,real.length,'no two of them share a colour');
  // Two names CAN land on a near hue -- that is the price of a colour that depends on nothing
  // but the name -- so a second hash gives each a shade, and every node, lane and cell carries
  // its name in text. Nothing here is read by colour alone.
  assert.ok(real.every(c=>/^hsl\(\d+ \d+% \d+%\)$/.test(channelColor(c))));
  assert.ok(new Set(real.map(channelHue)).size>=real.length-2,'hues are spread, not bunched');
});

test('the flow lays every node out inside the box, and handoffs-only drops the straight bands',()=>{
  const {report,analysis}=build([
    {visits:[meta(72),sms(2)]},
    {visits:[meta(72),sms(2)]},
    {visits:[meta(30),meta(4)]},
    {visits:[google(50)]},
  ]);
  const map=journeyMap(report,analysis);
  const all=flowLayout(map);
  assert.equal(all.links.reduce((t,l)=>t+l.count,0),map.eligible);
  for(const n of all.nodes){
    assert.ok(n.h>=12,`${n.channel} is at least minH tall so its label is readable`);
    assert.ok(n.y>=0&&n.y+n.h<=all.height+0.01,`${n.channel} stays inside the box`);
  }
  for(const l of all.links)assert.ok(Number.isFinite(l.y0)&&Number.isFinite(l.y1),'both ends placed');
  // Ribbons stack down the node they leave and the node they arrive at. Two drawn from the
  // same offset would overlap and the picture would quietly double-count.
  for(const n of all.nodes){
    const side=n.side==='start'?'start':'close',y0=n.side==='start'?'y0':'y1',h=n.side==='start'?'h0':'h1';
    let y=n.y;
    for(const l of all.links.filter(x=>x[side]===n.channel).sort((a,b)=>a[y0]-b[y0])){
      assert.ok(Math.abs(l[y0]-y)<0.01,`${n.channel} stacks its ribbons instead of piling them at one offset`);
      y+=l[h];
    }
    assert.ok(y<=n.y+n.h+0.01,`${n.channel}'s ribbons fit the node they attach to`);
  }

  const cross=flowLayout(map,{crossOnly:true});
  assert.ok(cross.links.every(l=>l.start!==l.close),'no straight bands left');
  assert.equal(cross.links.reduce((t,l)=>t+l.count,0),2,'only the two handoffs');
  assert.ok(flowLayout(journeyMap(report,analysis),{crossOnly:true}).nodes.length>0);

  // The picture is laid out in the pixels it is drawn at and is never stretched to the window:
  // the box it asks for is the width it was given, and its height is capped however many
  // channels there are. Drawn from a fixed 1000-unit box at 100% width, every node and label
  // inflated with the screen, which is what a wide monitor made of the first version.
  for(const width of [640,900,1400]){
    const sized=flowLayout(map,{width});
    assert.equal(sized.width,width,'it draws at the width it is given');
    assert.ok(sized.height<=560,`height is capped, not ${sized.height}`);
    assert.ok(sized.rightX>sized.leftX+sized.nodeW+80,'and the two columns stay apart');
    assert.ok(sized.rightX+sized.nodeW<width,'with room for the closing labels');
  }
  // A workspace with many channels must not grow the picture off the screen: Baseballism's own
  // 30-day read has sixteen, and the first version made that about a thousand pixels tall.
  const thirty={eligible:300,matrix:{rows:[],cols:[],cells:Array.from({length:30},(_,i)=>
    ({start:'Channel '+i,close:'Channel '+i,count:10,net_cents:1000,orderIds:[]}))}};
  const crowded=flowLayout(thirty,{width:900});
  assert.ok(crowded.height<=560,`thirty channels still fit in one screen, not ${crowded.height}px`);
  assert.equal(crowded.nodes.filter(n=>n.side==='start').length,30,'and all of them are drawn');
  for(const n of crowded.nodes)assert.ok(n.y+n.h<=crowded.height+0.01,`${n.channel} stays inside the capped box`);

  const none=flowLayout({matrix:{cells:[{start:'A',close:'A',count:1,net_cents:1,orderIds:['1']}],rows:[],cols:[]},eligible:1},{crossOnly:true});
  assert.equal(none.empty,true,'nothing to draw says so rather than dividing by zero');

  // A channel with a few orders beside one with hundreds is a sliver a pixel high: without a
  // floor its name sits on top of its neighbour's and neither can be read or pressed.
  const lopsided=[];
  for(let i=0;i<300;i++)lopsided.push({visits:[meta(30),meta(4)]});
  lopsided.push({visits:[google(50)]});
  const big=build(lopsided),wide=flowLayout(journeyMap(big.report,big.analysis));
  const tiny=wide.nodes.filter(n=>n.channel==='Google Ads');
  assert.equal(tiny.length,2,'it is on both sides');
  for(const n of tiny)assert.ok(n.h>=12,`a 1-in-301 channel is still ${n.h.toFixed(1)}px tall, not a hairline`);
  const sorted=wide.nodes.filter(n=>n.side==='start').sort((a,b)=>a.y-b.y);
  for(let i=1;i<sorted.length;i++)assert.ok(sorted[i].y>=sorted[i-1].y+sorted[i-1].h,'nodes never overlap');
  assert.ok(wide.nodes.every(n=>n.y+n.h<=wide.height+0.01),'and the floor does not push one out of the box');
});

test('the grid keeps the busiest channels and folds the rest into one row and one column', () => {
  // Twenty channels is a twenty-column grid: the labels overlap their own numbers and the
  // headers clip. Folding is the only thing that makes it readable, so nothing may be lost in
  // it: every order stays in a cell and both totals still add up.
  const rows=[],cols=[],cells=[];
  for(let i=0;i<20;i++){
    const channel='Channel '+String(i).padStart(2,'0');
    rows.push({channel,count:100-i});cols.push({channel,count:100-i});
    cells.push({start:channel,close:channel,count:100-i,net_cents:(100-i)*10,orderIds:[channel]});
  }
  // one handoff between two channels that are both folded away
  cells.push({start:'Channel 18',close:'Channel 19',count:7,net_cents:70,orderIds:['x']});
  const folded=foldMatrix(rows,cols,cells);

  assert.equal(folded.rows.length,MATRIX_CAP+1,'the cap plus the folded entry');
  assert.equal(folded.cols.length,MATRIX_CAP+1);
  assert.equal(folded.rows.at(-1).channel,MATRIX_OTHER,'the folded entry sits last however big it is');
  assert.equal(folded.cols.at(-1).channel,MATRIX_OTHER);
  assert.deepEqual(folded.rows.slice(0,3).map(r=>r.channel),['Channel 00','Channel 01','Channel 02'],'busiest first');

  const sum=list=>list.reduce((t,x)=>t+x.count,0);
  assert.equal(sum(folded.rows),sum(rows),'every started order is still counted somewhere');
  assert.equal(sum(folded.cols),sum(cols));
  assert.equal(folded.cells.reduce((t,c)=>t+c.count,0),cells.reduce((t,c)=>t+c.count,0),'and so is every cell');
  assert.equal(folded.cells.reduce((t,c)=>t+c.orderIds.length,0),cells.reduce((t,c)=>t+c.orderIds.length,0),'with their orders');

  const other=folded.cells.find(c=>c.start===MATRIX_OTHER&&c.close===MATRIX_OTHER);
  assert.ok(other.count>7,'the handoff between two folded channels lands in the folded cell');

  // A workspace inside the cap is left exactly as it was: no "Other channels" row appears
  // for a grid that already fits.
  const small=foldMatrix(rows.slice(0,4),cols.slice(0,4),cells.slice(0,4));
  assert.equal(small.rows.length,4);
  assert.ok(!small.rows.some(r=>r.channel===MATRIX_OTHER));
  assert.equal(small.cells.length,4);
});

test('folding the grid does not fold the flow', () => {
  // A handoff between two channels that are both folded away would read Other -> Other in the
  // flow, and "Handoffs only" drops a cell whose two ends match -- so the journey would be in
  // no picture at all. The grid folds; the flow keeps every channel.
  // Twelve distinct channels, so two of them fall outside the cap of ten.
  const KIND=[['facebook','paid'],['google','cpc'],['redo','email'],['klaviyo','email'],
    ['tiktok','cpc'],['bing','cpc'],['attentive','email'],['facebook','referral'],
    ['google','referral'],['tiktok','referral'],['pinterest','referral'],['x','cpc']];
  const at=(i,hoursBefore)=>({source:KIND[i][0],medium:KIND[i][1],hoursBefore});
  const orders=[];
  for(let i=0;i<KIND.length;i++)for(let n=0;n<(40-i*3);n++)orders.push({visits:[at(i,6),at(i,1)]});
  // one order that starts in the twelfth channel and closes in the eleventh: both folded
  orders.push({visits:[at(11,9),at(10,2)]});
  const {report,analysis}=build(orders);
  const map=journeyMap(report,analysis);

  assert.ok(map.matrix.rows.some(r=>r.channel===MATRIX_OTHER),'the grid folded its tail');
  assert.ok(!map.flow.rows.some(r=>r.channel===MATRIX_OTHER),'the flow did not');
  const [startName,closeName]=['Paid — Other','Other Tagged'];   // the two smallest, both folded in the grid
  const inFlow=map.flow.cells.find(c=>c.start===startName&&c.close===closeName);
  assert.ok(inFlow,'the handoff between two folded channels is still its own cell in the flow');

  const handoffs=flowLayout(map,{crossOnly:true});
  assert.ok(handoffs.links.some(l=>l.start===startName&&l.close===closeName),'and it is drawn in Handoffs only');
  assert.ok(!handoffs.nodes.some(n=>n.channel===MATRIX_OTHER),'no folded node appears in the flow');
});
