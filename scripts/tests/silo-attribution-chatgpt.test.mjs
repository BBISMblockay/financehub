// ChatGPT traffic through the EXISTING Shopify journey pipeline — the three acceptance cases
// Blake set on 2026-12-16, each named here as he wrote it. There is no new attribution system,
// no page and no spend here: every assertion goes through `classify()`, `allocate()`,
// `analyzeJourneys()` and `journeyMap()` exactly as the Attribution page calls them.
//
// Measured on production first, over 68,600 orders of the largest store (2026-11-16 to
// 2026-12-14): 90 orders carry a ChatGPT touch, and every one of the 107 visits behind them is
// `utm_source=chatgpt.com` with Shopify's own `source: 'ChatGPT'` and either no medium (86) or
// `utm_medium=feed` (21). Not ONE paid-tagged ChatGPT visit exists yet, so the paid rule is for
// the tagging the ads will carry, while the organic rule is what the real traffic needs today.
import test from 'node:test';
import assert from 'node:assert/strict';
import {allocate,classify,MODEL_VERSION} from '../../v2/silo-attribution-model.js';
import {analyzeJourneys} from '../../v2/silo-attribution-overview.js';
import {journeyMap} from '../../v2/silo-attribution-journey-map.js';

const company='00000000-0000-0000-0000-000000000001',store='00000000-0000-0000-0000-000000000002';
const HOUR=3600000, CREATED='2026-09-15T10:00:00Z';

// One order, its visits oldest first. Mirrors the shape the journey map's own suite builds, so
// this exercises the same arithmetic the page runs rather than a fixture of its own.
function makeOrder(id,visits,net=10000){
  const createdMs=Date.parse(CREATED);
  const nodes=visits.map((v,i)=>({id:`o${id}v${i}`,__typename:'CustomerVisit',
    occurredAt:new Date(createdMs-v.hoursBefore*HOUR).toISOString(),
    source:v.src??'',sourceType:v.sourceType??null,referrerUrl:v.referrerUrl??'',
    landingPage:v.landingPage??'https://store.test/p',
    utmParameters:{source:v.source??'',medium:v.medium??'',campaign:'',content:'',term:''}}));
  const order={id:`gid://shopify/Order/${id}`,name:'#O'+id,sourceName:'web',createdAt:CREATED,
    customerJourneySummary:{ready:true,firstVisit:nodes[0],lastVisit:nodes.at(-1),moments:{nodes,pageInfo:{hasNextPage:false}}}};
  const allocation=allocate(order,null,null,{windowDays:30});
  const row={company_entity_id:company,connection_id:store,order_id:String(id),order_name:order.name,
    window_days:30,allocation,channel:allocation.channel,net_cents:net,total_cents:net,
    evidence_fetched_at:'2026-09-16T00:00:00Z'};
  return {row,record:{...row,evidence:{order,own_hosts:['store.test']},fetched_at:row.evidence_fetched_at}};
}
function build(specs){
  const made=specs.map((s,i)=>makeOrder(i+1,s.visits,s.net??10000));
  const orders=made.map(m=>m.row),net=orders.reduce((t,o)=>t+o.net_cents,0);
  const report={orders,net,total:net,currency:'USD'};
  return {report,analysis:analyzeJourneys(report,made.map(m=>m.record))};
}
const chatgptPaid=h=>({source:'chatgpt',medium:'paid',hoursBefore:h});
const googleOrganic=h=>({src:'',sourceType:'SEO',referrerUrl:'https://www.google.com/',hoursBefore:h});

test('a ChatGPT ad click, a return through Google Organic, and one sale counted once',()=>{
  const {report,analysis}=build([{visits:[chatgptPaid(72),googleOrganic(2)],net:12500}]);
  // The order detail: both touches named, in order, with the credit on the last non-direct one.
  const journey=analysis.journeys.get('1');
  assert.equal(journey.eligible,true,journey.reason||'the journey must be readable');
  assert.deepEqual(journey.touches.map(t=>t.channel),['ChatGPT Paid','Organic Search'],
    'both touches are named, and the ad is not swallowed by `Paid — Other`');
  assert.equal(report.orders[0].channel,'Organic Search','the last non-direct touch still decides the credit');
  assert.equal(report.orders[0].allocation.assignment,'last_non_direct');
  assert.equal(report.orders[0].allocation.introduced_channel,'ChatGPT Paid','and the ad is recorded as the introduction');
  // The shared-credit path names the same two, in the same order.
  assert.deepEqual(analysis.paths.find(p=>p.count===1).path,['ChatGPT Paid','Organic Search']);
  // Channel Handoffs: started by the ad, closed by the return.
  const map=journeyMap(report,analysis);
  const cell=map.matrix.cells.find(c=>c.start==='ChatGPT Paid'&&c.close==='Organic Search');
  assert.ok(cell,'the handoff matrix carries ChatGPT Paid -> Organic Search');
  assert.equal(cell.count,1);
  assert.deepEqual(cell.orderIds,['1']);
  // ONCE in the totals, by every measure the page shows.
  assert.equal(report.orders.length,1);
  assert.equal(report.net,12500);
  assert.equal(cell.net_cents,12500,'the revenue is on the handoff once, not once per touch');
  assert.equal(map.matrix.cells.reduce((t,c)=>t+c.count,0),1);
  assert.equal(map.eligible,1);
  // The stored allocation records WHICH rules produced that channel. The same stored ChatGPT
  // visit gives a different channel before and after this change, so an allocation written under
  // the old rules and one recalculated under these must not share a version -- a reconciliation
  // reading both could not otherwise tell which number came from which. Review cycle 1 on #1764.
  assert.equal(report.orders[0].allocation.model_version,MODEL_VERSION);
  assert.notEqual(MODEL_VERSION,'silo-last-non-direct-v1.3','ChatGPT changes channels, so it changes the version');
  assert.notEqual(MODEL_VERSION,'silo-last-non-direct-v1.4','and v1.4 is the click-id PR beside this one, not this one');
});

test('an untagged ChatGPT referral is not paid',()=>{
  // Referrer evidence supports the organic reading, and nothing here says an ad was involved.
  assert.equal(classify({utmParameters:{},referrerUrl:'https://chatgpt.com/'}).channel,'ChatGPT Organic');
  assert.equal(classify({utmParameters:{},referrerUrl:'https://chat.openai.com/c/x'}).channel,'ChatGPT Organic');
  // The real production shape: tagged with the assistant's host, no medium or the product feed.
  assert.equal(classify({utmParameters:{source:'chatgpt.com'},source:'ChatGPT'}).channel,'ChatGPT Organic');
  assert.equal(classify({utmParameters:{source:'chatgpt.com',medium:'feed'},source:'ChatGPT'}).channel,'ChatGPT Organic');
  // openai.com is the COMPANY's site. A link in a blog post there is an ordinary referral, and
  // crediting it to the assistant would be a guess about where the person was.
  assert.equal(classify({utmParameters:{},referrerUrl:'https://openai.com/index/something'}).channel,'Referral');
  // A link tagged for another platform that someone pasted into a chat was that platform's click.
  assert.equal(classify({utmParameters:{source:'facebook',medium:'paid_social'},referrerUrl:'https://chatgpt.com/'}).channel,'Meta Ads');
  // Missing journey history stays unknown: no journey, no inference from the order existing.
  const noJourney={id:'gid://shopify/Order/9',name:'#9',sourceName:'web',createdAt:CREATED,customerJourneySummary:null};
  assert.equal(allocate(noJourney,null,null,{windowDays:30}).channel,'Unattributed');
  const empty={...noJourney,customerJourneySummary:{ready:true,firstVisit:null,lastVisit:null,moments:{nodes:[],pageInfo:{hasNextPage:false}}}};
  assert.equal(allocate(empty,null,null,{windowDays:30}).channel,'Unattributed');
  // And an order with no ChatGPT evidence at all is never given a ChatGPT channel, which is the
  // "don't infer an ad impression from an order" case stated as an assertion.
  const plain=makeOrder(1,[{source:'',medium:'',hoursBefore:2,referrerUrl:'https://store.test/x'}]);
  assert.notEqual(plain.row.channel,'ChatGPT Paid');
  assert.notEqual(plain.row.channel,'ChatGPT Organic');
});

test('paid ChatGPT tagging lands on its own channel, whichever spelling the ad carries',()=>{
  // The agency guides each recommend a different medium; the test is a substring, so all three
  // spellings land on the same row rather than on `Paid — Other`.
  for(const medium of ['paid','paid_ai','paid-ai','cpc','ppc','paid_social'])
    assert.equal(classify({utmParameters:{source:'chatgpt',medium}}).channel,'ChatGPT Paid',medium);
  for(const source of ['chatgpt','chat-gpt','chatgpt.com','openai','chat.openai.com'])
    assert.equal(classify({utmParameters:{source,medium:'paid'}}).channel,'ChatGPT Paid',source);
  // Paid and organic must never share a row: that is the whole reason this is two channels.
  assert.notEqual(classify({utmParameters:{source:'chatgpt',medium:'paid'}}).channel,
                  classify({utmParameters:{source:'chatgpt.com'}}).channel);
});

test('no existing classification moves',()=>{
  // The same shapes the other suites pin, re-asserted here so a ChatGPT rule inserted in the
  // wrong place in the chain fails THIS file by name rather than somewhere unrelated.
  const unchanged=[
    [{utmParameters:{source:'facebook',medium:'paid_social'}},'Meta Ads'],
    [{utmParameters:{source:'google',medium:'cpc'}},'Google Ads'],
    [{utmParameters:{source:'google',medium:'product_sync'}},'Google Organic Shopping'],
    [{utmParameters:{source:'tiktok',medium:'paid'}},'TikTok Ads'],
    [{utmParameters:{source:'snapchat',medium:'paid_social'}},'Snapchat Ads'],
    [{utmParameters:{source:'bing',medium:'cpc'}},'Microsoft Ads'],
    [{utmParameters:{source:'klaviyo',medium:'email'}},'Klaviyo Email'],
    [{utmParameters:{source:'redo',medium:'sms'}},'Redo SMS'],
    [{utmParameters:{source:'partnerstack',medium:'paid'}},'Paid — Other'],
    [{utmParameters:{source:'partnerstack'}},'Other Tagged'],
    [{utmParameters:{},referrerUrl:'https://news.example/post'},'Referral'],
    [{utmParameters:{},referrerUrl:'https://www.google.com/',sourceType:'SEO'},'Organic Search'],
    [{utmParameters:{}},null],
  ];
  for(const [visit,channel] of unchanged)
    assert.equal(classify(visit,{ownHosts:['store.test']}).channel,channel,JSON.stringify(visit));
  // And the totals on a fixture with no ChatGPT in it are untouched: three orders, three credits.
  const {report}=build([
    {visits:[{source:'facebook',medium:'paid',hoursBefore:40}],net:5000},
    {visits:[{source:'redo',medium:'sms',hoursBefore:5}],net:7000},
    {visits:[{source:'google',medium:'cpc',hoursBefore:9}],net:9000},
  ]);
  assert.deepEqual(report.orders.map(o=>o.channel),['Meta Ads','Redo SMS','Google Ads']);
  assert.equal(report.net,21000);
});
