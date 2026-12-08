import test from 'node:test';
import assert from 'node:assert/strict';
import {allocate} from '../../v2/silo-attribution-model.js';
import {analyzeJourneys} from '../../v2/silo-attribution-overview.js';
import {journeyMap} from '../../v2/silo-attribution-journey-map.js';
import {checksMarkup} from '../../v2/silo-attribution-journey-map-ui.js';
import {nextChecks,imbalance,referringDomains,reportRange,
  MIN_ELIGIBLE,MIN_CHANNEL,MIN_GAP,MIN_GAP_SHARE,MIN_HANDOFF,MAX_SUGGESTIONS} from '../../v2/silo-attribution-next-checks.js';

const company='00000000-0000-0000-0000-000000000001',store='00000000-0000-0000-0000-000000000002';
const HOUR=3600000,CREATED='2026-09-15T10:00:00Z';

// visits: [{source,medium,ref,hoursBefore}], oldest first. `ref` is a referring URL, which is
// what makes a visit a referral at all and what the domain breakdown reads.
function makeOrder(id,visits,{net=10000,ready=true}={}){
  const createdMs=Date.parse(CREATED);
  const nodes=visits.map((v,i)=>({id:`o${id}v${i}`,occurredAt:new Date(createdMs-v.hoursBefore*HOUR).toISOString(),
    utmParameters:{source:v.source,medium:v.medium},referrerUrl:v.ref}));
  const order={id:`gid://shopify/Order/${id}`,name:'#O'+id,sourceName:'web',createdAt:CREATED,
    customerJourneySummary:ready?{ready:true,firstVisit:nodes[0],lastVisit:nodes.at(-1),moments:{nodes,pageInfo:{hasNextPage:false}}}:{ready:false}};
  const allocation=allocate(order,null,null,{windowDays:30});
  const row={company_entity_id:company,connection_id:store,order_id:String(id),order_name:'#O'+id,window_days:30,
    allocation,channel:allocation.channel,net_cents:net,total_cents:net,evidence_fetched_at:'2026-09-16T00:00:00Z'};
  return {row,record:{...row,evidence:{order,own_hosts:['store.test']},fetched_at:row.evidence_fetched_at}};
}
const meta=h=>({source:'facebook',medium:'paid',hoursBefore:h});
const google=h=>({source:'google',medium:'cpc',hoursBefore:h});
const sms=h=>({source:'redo',medium:'sms',hoursBefore:h});
const email=h=>({source:'mailer',medium:'email',hoursBefore:h});
const referral=(h,host)=>({ref:`https://${host}/page`,hoursBefore:h});
const search=h=>({source:'google',medium:'organic',hoursBefore:h});

// `times` copies of one journey shape. A rule with a minimum cannot be tested at all on a
// handful of orders, so these fixtures are built at the size the rules are written for.
function build(groups){
  const made=[];let id=0;
  for(const {times,visits,ready} of groups)for(let i=0;i<times;i++)made.push(makeOrder(++id,visits,{ready}));
  const orders=made.map(m=>m.row),net=orders.reduce((t,o)=>t+o.net_cents,0);
  const day='2026-09-15';
  const report={orders,net,total:net,currency:'USD',
    reconciliation:[{day:'2026-09-01'},{day},{day:'2026-09-30'}]};
  const analysis=analyzeJourneys(report,made.map(m=>m.record));
  return {report,analysis,map:journeyMap(report,analysis),
    checks:nextChecks(journeyMap(report,analysis),{exclusions:analysis.exclusions,journeys:analysis.journeys})};
}

// ---- Store one: paid social opens, paid search closes --------------------------------------
const storeOne=()=>build([
  {times:90,visits:[meta(72),google(2)]},   // Meta starts, Google closes
  {times:40,visits:[google(5)]},            // Google both ends
  {times:30,visits:[sms(9)]},               // balanced, never a suggestion
]);

test('a channel that starts far more than it closes is named with its biggest handoff',()=>{
  const {checks}=storeOne();
  assert.equal(checks.blocked,null);
  assert.equal(checks.items.length,2);
  const opener=checks.items.find(i=>i.channel==='Meta Ads');
  assert.ok(opener,'Meta Ads opens 90 and closes none');
  assert.equal(opener.kind,'starts');
  assert.deepEqual([opener.starts,opener.closes,opener.gap],[90,0,90]);
  assert.equal(opener.partner.channel,'Google Ads');
  assert.equal(opener.partner.count,90);
  assert.equal(opener.orderIds.length,90,'the drill-down is those orders, not the whole channel');
  assert.match(opener.step,/Follow the Meta Ads to Google Ads path before cutting Meta Ads on last click\./);
  // The balanced channel is never mentioned, whichever way it is read.
  assert.equal(checks.items.some(i=>i.channel==='Redo SMS'),false);
});

test('a channel that closes far more than it starts is named with where those orders began',()=>{
  const {checks}=storeOne();
  const closer=checks.items.find(i=>i.channel==='Google Ads');
  assert.equal(closer.kind,'closes');
  assert.deepEqual([closer.starts,closer.closes,closer.gap],[40,130,90]);
  assert.deepEqual(closer.origins.map(o=>[o.channel,o.count]),[['Meta Ads',90]]);
  assert.equal(closer.orderIds.length,90);
  assert.match(closer.step,/Check where these orders begin before moving spend to Google Ads\./);
  // No referring domain exists for a UTM-tagged paid channel, so none is offered or implied.
  assert.deepEqual(closer.domains,[]);
});

// ---- Store two: a different mix entirely, and real referring domains -----------------------
const storeTwo=()=>build([
  {times:50,visits:[email(48),referral(3,'partner-one.test')]},
  {times:30,visits:[email(40),referral(4,'partner-two.test')]},
  {times:40,visits:[referral(6,'partner-one.test')]},
  {times:30,visits:[search(8)]},
]);

test('the same rules on a different channel mix name different channels',()=>{
  const {checks}=storeTwo();
  assert.equal(checks.blocked,null);
  assert.deepEqual(checks.items.map(i=>[i.channel,i.kind]),[['Email — Other','starts'],['Referral','closes']]);
  const [opener,closer]=checks.items;
  assert.deepEqual([opener.starts,opener.closes],[80,0]);
  assert.equal(opener.partner.channel,'Referral');
  assert.deepEqual([closer.starts,closer.closes],[40,120]);
  assert.deepEqual(closer.origins.map(o=>o.channel),['Email — Other']);
});

test('a referring-domain breakdown is offered where the data exists, busiest first',()=>{
  const {checks}=storeTwo();
  const closer=checks.items.find(i=>i.channel==='Referral');
  assert.deepEqual(closer.domains,[{domain:'partner-one.test',count:50},{domain:'partner-two.test',count:30}]);
  assert.match(closer.step,/Check which referring domains below are a real partner before moving spend to Referral\./);
  const {analysis,map}=storeTwo();
  const all=referringDomains(analysis.journeys,'Referral',map.flow.cells.filter(c=>c.close==='Referral'&&c.start!=='Referral').flatMap(c=>c.orderIds));
  assert.equal(all.reduce((t,d)=>t+d.count,0),80,'every one of those orders is counted once');
});

test('a referring domain is counted once per ORDER, however many times that journey touched it',()=>{
  // A journey that bounced through the same partner four times would otherwise outweigh four
  // journeys that each came through a different one, and the breakdown would name the loudest
  // referrer rather than the biggest.
  const touch=host=>({channel:'Referral',host,time:1,id:host+Math.random()});
  const journeys=new Map([
    ['1',{eligible:true,touches:[touch('loud.test'),touch('loud.test'),touch('loud.test'),touch('loud.test')]}],
    ['2',{eligible:true,touches:[touch('quiet.test')]}],
    ['3',{eligible:true,touches:[touch('quiet.test')]}],
    ['4',{eligible:false,touches:[touch('ignored.test')]}],
    ['5',{eligible:true,touches:[{channel:'Email — Other',host:'other.test',time:1,id:'x'}]}],
  ]);
  assert.deepEqual(referringDomains(journeys,'Referral',['1','2','3','4','5']),
    [{domain:'quiet.test',count:2},{domain:'loud.test',count:1}]);
  // An order outside the suggestion's own set is never counted, and a channel with no referring
  // host at all gets an empty list rather than a misleading one.
  assert.deepEqual(referringDomains(journeys,'Referral',['1']),[{domain:'loud.test',count:1}]);
  assert.deepEqual(referringDomains(journeys,'Email — Other',['5']),[{domain:'other.test',count:1}]);
  assert.deepEqual(referringDomains(journeys,'Google Ads',['1','2']),[]);
  assert.deepEqual(referringDomains(null,'Referral',['1']),[]);
});

// ---- Too little to read: no budget advice, ever --------------------------------------------
test('a sparse period shows the tracking gap and one step instead of a recommendation',()=>{
  const {checks}=build([
    {times:5,visits:[meta(72),google(2)]},
    {times:3,visits:[google(5)]},
  ]);
  assert.deepEqual(checks.items,[]);
  assert.equal(checks.coverage.eligible,8);
  assert.equal(checks.coverage.share,1,'every order has a full history -- it is the VOLUME that is short');
  assert.match(checks.blocked.step,/Widen the date range\. 8 orders with a full visit history is too few/);
});

test('poor coverage shows the biggest gap by name, and never a budget recommendation',()=>{
  // The imbalance here is enormous and would otherwise produce two confident suggestions.
  const {checks}=build([
    {times:120,visits:[meta(72),google(2)]},
    {times:200,visits:[meta(5)],ready:false},
  ]);
  assert.deepEqual(checks.items,[]);
  assert.equal(checks.coverage.eligible,120);
  assert.ok(checks.coverage.share<0.7);
  assert.equal(checks.blocked.reason,'Pending journey');
  assert.equal(checks.blocked.count,200);
  assert.match(checks.blocked.step,/Shopify is still building these journeys/);
});

// ---- The minimums themselves ---------------------------------------------------------------
test('the minimums are the only thing that decides a suggestion',()=>{
  assert.equal(imbalance(MIN_CHANNEL-1,0),null,'a channel smaller than the floor is never named');
  assert.equal(imbalance(1000,1000-(MIN_GAP-1)),null,'a difference under the absolute minimum');
  assert.equal(imbalance(1000,1000*(1-MIN_GAP_SHARE)+1),null,'...and one under the share, however many orders it is');
  assert.deepEqual(imbalance(100,40),{gap:60,bigger:100,kind:'starts'});
  assert.deepEqual(imbalance(40,100),{gap:60,bigger:100,kind:'closes'});
  assert.equal(imbalance(0,0),null);
});

test('an imbalance spread across handoffs too small to name produces no suggestion',()=>{
  // 120 orders open on one channel and close on twelve others, none reaching MIN_HANDOFF: the
  // imbalance is real, but there is no path to point at, so the card says nothing.
  const closers=[['redo','sms'],['redo','email'],['klaviyo','sms'],['klaviyo','email'],['attentive','sms'],
    ['attentive','email'],['google','cpc'],['google','product_sync'],['tiktok','cpc'],['bing','cpc'],
    ['shopify_email','email'],['anything','affiliate']];
  const spread=closers.map(([source,medium])=>({times:MIN_HANDOFF-1,visits:[meta(72),{source,medium,hoursBefore:2}]}));
  spread.push({times:MIN_ELIGIBLE,visits:[search(8)]});
  const {checks}=build(spread);
  assert.equal(checks.blocked,null);
  assert.equal(checks.items.some(i=>i.channel==='Meta Ads'),false,'no handoff is big enough to open');
});

test('at most two suggestions, biggest imbalance first',()=>{
  const {checks}=build([
    {times:100,visits:[meta(72),google(2)]},
    {times:60,visits:[email(48),google(3)]},
    {times:40,visits:[sms(20),google(4)]},
    {times:50,visits:[google(5)]},
  ]);
  assert.equal(checks.items.length,MAX_SUGGESTIONS);
  assert.ok(checks.considered>MAX_SUGGESTIONS,'and it says how many it had to choose from');
  const gaps=checks.items.map(i=>i.gap);
  assert.deepEqual(gaps,[...gaps].sort((a,b)=>b-a));
  assert.equal(checks.items[0].gap,Math.max(...gaps));
});

test('the period comes from the days the report reconciled',()=>{
  assert.deepEqual(reportRange({reconciliation:[{day:'2026-09-30'},{day:'2026-09-01'}]}),{start:'2026-09-01',end:'2026-09-30',days:2});
  assert.equal(reportRange({}),null);
  assert.equal(reportRange(null),null);
});

test('no map, no orders, no card',()=>{
  assert.equal(nextChecks(null),null);
  assert.equal(nextChecks({eligible:0,total:0,flow:{rows:[],cols:[],cells:[]}}),null,'an empty period is not a tracking gap');
});

test('a period whose journeys are ALL pending still gets the gap, the reason and a step',()=>{
  // This is the case the card exists for. The Overview has nothing to draw, so it used to show
  // one generic line -- exactly when a person most needs the count and the reason. (#1603 review.)
  const {checks,map}=build([{times:40,visits:[meta(72),google(2)],ready:false}]);
  assert.equal(map.eligible,0);
  assert.equal(checks.items.length,0);
  assert.deepEqual([checks.coverage.eligible,checks.coverage.total],[0,40]);
  assert.equal(checks.blocked.reason,'Pending journey');
  assert.equal(checks.blocked.count,40);
  const html=checksMarkup(checks,'2026-09-01 to 2026-09-30');
  assert.match(html,/0 of 40 orders have a full visit history/);
  assert.match(html,/Biggest gap: Pending journey \(40\)/);
  assert.match(html,/Shopify is still building these journeys/);
});

// ---- What the card actually says -----------------------------------------------------------
// checksMarkup is a pure function of the rules' output, so the words on screen are asserted here
// rather than only in a browser.
test('the card states the counts, the period, the next step and nothing it cannot support',()=>{
  const {checks,report}=storeTwo();
  const html=checksMarkup(checks,`${reportRange(report).start} to ${reportRange(report).end}`);
  assert.match(html,/What to check next<\/strong> 2026-09-01 to 2026-09-30/);
  assert.match(html,/Email — Other<\/strong> starts more orders than it closes/);
  assert.match(html,/Starts 80<\/span><span class="bcn-pill attr-check-count">Closes 0/);
  assert.match(html,/Biggest handoff: <strong>Email — Other<\/strong> → <strong>Referral<\/strong>, 80 orders\./);
  assert.match(html,/Referral<\/strong> closes more orders than it starts/);
  assert.match(html,/partner-one\.test<\/span> <span class="attr-context">50/);
  assert.match(html,/An observed handoff is not proof that a channel caused the sale\./);
  // One drill-down per suggestion, naming the suggestion rather than a channel on its own.
  assert.equal((html.match(/data-check="/g)||[]).length,2);
  // Nothing about the tie-out, coverage or spend: those three are kept apart on purpose.
  for(const word of ['tie-out','Matches Shopify','ROAS','spend ÷','coverage'])assert.equal(html.includes(word),false,word);
});

test('the blocked card shows the gap and the step, and offers no channel advice',()=>{
  const {checks}=build([{times:5,visits:[meta(72),google(2)]}]);
  const html=checksMarkup(checks,'2026-09-01 to 2026-09-30');
  assert.match(html,/5 of 5 orders have a full visit history/);
  assert.match(html,/Widen the date range/);
  assert.equal(html.includes('data-check="'),false,'no drill-down, because there is no recommendation');
  assert.equal(html.includes('more orders than it'),false);
});

test('a channel name is escaped, not injected',()=>{
  const html=checksMarkup({coverage:{eligible:200,total:200,share:1},blocked:null,considered:1,
    items:[{kind:'starts',channel:'<img src=x onerror=alert(1)>',starts:100,closes:10,gap:90,
      partner:{channel:'B&B',count:50,orderIds:['1']},origins:[],domains:[],orderIds:['1'],step:'x'}]},'');
  assert.equal(html.includes('<img src=x'),false);
  assert.match(html,/&lt;img src=x/);
  assert.match(html,/B&amp;B/);
});

test('no suggestions and no block renders nothing at all',()=>{
  assert.equal(checksMarkup({coverage:{eligible:200,total:200,share:1},blocked:null,items:[],considered:0},''),'');
  assert.equal(checksMarkup(null,''),'');
});
