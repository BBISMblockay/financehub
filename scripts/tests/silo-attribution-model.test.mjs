import assert from 'node:assert/strict';
import {allocate,classify,cents,salesChannelOf,commerceChannelOf} from '../../v2/silo-attribution-model.js';
import {buildCatalog} from '../lib/silo-attribution-catalog.mjs';
import {clickIds} from '../lib/shopify-attribution-evidence.mjs';
const visit=(id,source,medium='',campaign='',time='2026-09-20T10:00:00Z')=>({id,occurredAt:time,source:source==='direct'?'direct':'an unknown source',landingPage:'https://www.baseballism.com/collections/caps',utmParameters:source==='direct'?null:{source,medium,campaign},__typename:'CustomerVisit'});
const order=(visits,extra={})=>({id:'gid://shopify/Order/123',name:'#123',createdAt:'2026-09-21T12:00:00Z',sourceName:'web',customerJourneySummary:{ready:true,firstVisit:visits[0]||null,lastVisit:visits.at(-1)||null,moments:{nodes:visits,pageInfo:{hasNextPage:false}}},...extra});
const meta=visit('m','facebook','paid','campaign');
const direct=visit('d','direct','','','2026-09-21T10:00:00Z');
assert.equal(allocate(order([meta,direct])).channel,'Meta Ads');
assert.equal(allocate(order([meta,visit('r','redo','sms','sale','2026-09-21T11:00:00Z')])).channel,'Redo SMS');
assert.equal(allocate(order([direct])).channel,'Direct');
assert.equal(allocate(order([])).channel,'Unattributed');
assert.equal(allocate(order([meta],{sourceName:'tiktok'})).channel,'TikTok Shop');
// A numeric Shopify APP ID is per store, so it is no longer in the model's
// defaults: the company's own shopify_channel_map answers for it, through the
// catalog. Without that row the order falls to the advertising model, which is
// the honest default -- the model cannot know a store's app ids.
const chanCatalog=rows=>buildCatalog([],[],rows);
assert.equal(allocate(order([meta],{sourceName:'2329312'})).channel,'Meta Ads');
assert.equal(
  allocate(order([meta],{sourceName:'2329312'}),null,chanCatalog([{source_name:'2329312',display_name:'Meta Shop',commerce_channel:true}])).channel,
  'Meta Shop');
// Shopify's own universal source names still default to commerce channels, so
// a company that has never filled its map is not told its marketplace sales
// came from an ad.
assert.equal(allocate(order([meta],{sourceName:'amazon'})).channel,'Amazon');
assert.equal(allocate(order([meta],{sourceName:'sell-on-amazon'})).channel,'Amazon');
// An explicit FALSE overrides that default: this company runs the model on it.
assert.equal(
  allocate(order([meta],{sourceName:'amazon'}),null,chanCatalog([{source_name:'amazon',display_name:'Amazon',commerce_channel:false}])).channel,
  'Meta Ads');
// A company's own label wins over the default label.
assert.equal(
  allocate(order([meta],{sourceName:'amazon'}),null,chanCatalog([{source_name:'amazon',display_name:'Amazon US',commerce_channel:true}])).channel,
  'Amazon US');
// credit_name wins over display_name for the CREDITED channel, which is how a
// company keeps its published label (shopify_orders_v.resolved_channel_name)
// while leaving the attribution report's history under one name.
assert.equal(
  allocate(order([meta],{sourceName:'2329312'}),null,chanCatalog([{source_name:'2329312',display_name:'Instagram / Facebook',credit_name:'Meta Shop',commerce_channel:true}])).channel,
  'Meta Shop');
assert.equal(
  allocate(order([meta],{sourceName:'2329312'}),null,chanCatalog([{source_name:'2329312',display_name:'Instagram / Facebook',credit_name:'Meta Shop',commerce_channel:true}])).sales_channel,
  'Instagram / Facebook');
// The sales_channel label is display only and follows the same data.
assert.equal(
  allocate(order([meta],{sourceName:'tiktok'}),null,chanCatalog([{source_name:'tiktok',display_name:'TikTok Shop US',commerce_channel:true}])).sales_channel,
  'TikTok Shop US');
assert.equal(allocate(order([visit('old','facebook','paid','','2026-08-01T10:00:00Z')])).channel,'Unattributed');
assert.equal(allocate(order([visit('future','facebook','paid','','2026-09-22T10:00:00Z')])).channel,'Unattributed');
assert.equal(allocate(order([meta],{customerJourneySummary:{ready:false}})).channel,'Pending');
assert.throws(()=>allocate(order([meta],{customerJourneySummary:{ready:true,moments:{pageInfo:{hasNextPage:true}}}})),/Unpaginated/);
assert.equal(classify({source:'Facebook'}).channel,'Meta Social — Unspecified');
assert.equal(classify({source:'Google',sourceType:'SEO'}).channel,'Organic Search');
assert.equal(classify({source:'https://mail.yahoo.com/'}).channel,'Email — Other');
assert.equal(classify({source:'https://www.baseballism.com/'},{ownHosts:['www.baseballism.com']}).channel,null);
assert.equal(classify({source:'https://paypal.com/'}).channel,null);
assert.equal(classify({utmParameters:{source:'google',medium:'product_sync'}}).channel,'Google Organic Shopping');
assert.equal(classify({utmParameters:{source:'attentive',medium:'sms'}}).channel,'Attentive SMS');
const google={...visit('g','google'),source:'Google',sourceType:'SEO',utmParameters:null};
const raw={landing_path:'/collections/caps',tracking:{gclid:'click',gad_campaignid:'987'}};
assert.equal(allocate(order([google]),raw).channel,'Google Ads');
assert.equal(allocate(order([google,direct]),raw).channel,'Organic Search');
assert.equal(allocate(order([]),raw).assignment,'first_touch_fallback');
assert.equal(allocate(order([meta]),{...raw,tracking:{fbclid:'click'}}).channel,'Meta Ads');
assert.equal(allocate(order([google]),{...raw,tracking:{fbclid:'click'}}).channel,'Organic Search');
assert.equal(cents('0.01'),1);assert.equal(cents('-123.45'),-12345);assert.throws(()=>cents('1.005'));
console.log('25 attribution and monetary checks passed');

const early=visit('early','facebook','paid','','2026-09-01T12:00:00Z');
const redo=visit('redo','redo','email','','2026-09-21T10:00:00Z');
const chain=order([early,redo,direct]);
for(const days of [7,14,30,60]){
 const a=allocate(chain,null,null,{windowDays:days});
 assert.equal(a.channel,'Redo Email');assert.equal(a.weight,1);assert.equal(a.window_days,days);
 assert.equal(a.introduced_channel,days<30?'Redo Email':'Meta Ads');
 assert.deepEqual(a.assisting_channels,days<30?[]:['Meta Ads']);
}
assert.equal(allocate(order([early]),null,null,{windowDays:14}).channel,'Unattributed');
assert.equal(allocate(order([early]),null,null,{windowDays:30}).channel,'Meta Ads');
assert.throws(()=>allocate(chain,null,null,{windowDays:45}),/Unsupported/);
assert.equal(classify({source:'https://another-store.test/p'},{ownHosts:['another-store.test']}).channel,null);
assert.deepEqual(allocate(chain,null,null).assisting_channels,['Meta Ads']);
console.log('Window, introducing, assists and tenant storefront checks passed');

assert.equal(allocate(order([early]),raw,null,{windowDays:7}).channel,'Unattributed');
for(const [source,medium] of [['redo','email'],['facebook','paid']]){
 const internal={...visit('internal',source,medium),referrerUrl:'https://another-store.test/collections'};
 const options={ownHosts:['another-store.test']};
 assert.equal(classify(internal,options).channel,null);
 assert.equal(allocate(order([meta,internal]),raw,null,options).channel,'Meta Ads');
 const only=allocate(order([internal]),raw,null,options);
 assert.equal(only.channel,'Unattributed');assert.equal(only.introduced_channel,null);assert.deepEqual(only.assisting_channels,[]);
}
assert.equal(classify({...visit('checkout','redo','email'),referrerUrl:'https://paypal.com/checkout'}).channel,null);

// Klaviyo gets its own channel, like Redo and Attentive. Before this it fell
// through to the generic buckets, so a store's Klaviyo sales were already on
// the attribution page, labelled "Email — Other" and "SMS — Other".
assert.equal(classify(visit('k','klaviyo','email','november-drop')).channel,'Klaviyo Email');
assert.equal(classify(visit('k','klaviyo','sms')).channel,'Klaviyo SMS');
assert.equal(classify(visit('k','Klaviyo','EMAIL')).channel,'Klaviyo Email');
assert.equal(allocate(order([meta,visit('k','klaviyo','email','drop','2026-09-21T11:00:00Z')])).channel,'Klaviyo Email');
// An unmapped provider must still land in the generic bucket, not in Klaviyo's.
assert.equal(classify(visit('o','mailchimp','email')).channel,'Email — Other');
// And Klaviyo with a medium that is neither falls through rather than being
// claimed: a push or a web notification is not email or SMS.
assert.equal(classify(visit('k','klaviyo','push')).channel,'Other Tagged');
// The internal and checkout exclusions come first for Klaviyo too.
assert.equal(classify({...visit('checkout','klaviyo','email'),referrerUrl:'https://paypal.com/checkout'}).channel,null);
console.log('Klaviyo channel checks passed');

// The three attribution columns arrive in a migration that queues behind a
// GitHub runner while the static site deploys in seconds. Postgres refuses a
// select that merely NAMES a column it does not have, so without a fallback
// every attribution surface would error for the length of that gap -- the
// shape of the 2026-12-01 Integrations outage. The fallback must keep the
// company's labels and leave the model on its universal defaults.
{
  const {loadCatalog}=await import('../lib/silo-attribution-catalog.mjs');
  const asked=[];
  const fakeDb={from(table){return {
    select(cols){asked.push(`${table}:${cols}`);const self={
      eq(){return self;},order(){return self;},
      range(){
        if(cols.includes('commerce_channel'))return Promise.resolve({data:null,error:{message:'column shopify_channel_map.commerce_channel does not exist'}});
        if(table!=='shopify_channel_map')return Promise.resolve({data:[],error:null});
        return Promise.resolve({data:[{source_name:'2329312',display_name:'Instagram / Facebook'}],error:null});
      }};
    return self;},
  };}};
  const catalog=await loadCatalog(fakeDb,'00000000-0000-0000-0000-000000000001');
  assert.ok(asked.some(a=>a==='shopify_channel_map:source_name,display_name'),'it retries with the columns that have always existed');
  assert.equal(salesChannelOf(catalog,'2329312'),'Instagram / Facebook','the company label survives the fallback');
  assert.equal(commerceChannelOf(catalog,'2329312'),null,'with no commerce_channel read, an app id falls to the universal defaults');
  assert.equal(commerceChannelOf(catalog,'pos'),'Retail (POS)','and a universal source name still works');
}

// ── every platform SILO buys on must be classifiable, not just drawable ──────────────
//
// Blake, 2026-12-16: "Snapchat not showing revenue". Snapchat Ads was added to SPEND_SOURCES on
// 2026-12-14 and classify() had no rule for it, so `utm_medium=paid_social` matched the generic
// paid test and every Snap visit was filed as `Paid — Other`. The Snapchat row then carried the
// spend with no sales under it -- money out, no revenue, and the checks card blaming its
// tracking links. The logo guard in silo-attribution-spend.test.mjs pins the MARK for each spend
// platform; this pins the CHANNEL, which is the half that decides the money.
//
// Each tagging below is the real one, read off production: the 40,000 most recently fetched
// orders for the largest store, counted per utm_source/utm_medium pair.
{
  const {SPEND_SOURCES}=await import('../../v2/silo-attribution-spend.js');
  const TAGGING={
    'Meta Ads':{utmParameters:{source:'facebook',medium:'paid_social'}},         // 898 orders
    'Google Ads':{utmParameters:{source:'google',medium:'cpc'}},                 // 556 orders
    'TikTok Ads':{utmParameters:{source:'tiktok',medium:'paid'}},                //   8 orders
    'Snapchat Ads':{utmParameters:{source:'snapchat',medium:'paid_social'}},     //  12 orders, 68 visits
    'Redo Email':{utmParameters:{source:'redo',medium:'email'}},                 // 763 orders
    'Redo SMS':{utmParameters:{source:'redo',medium:'sms'}},                     // 548 orders
  };
  for(const [channel,visit] of Object.entries(TAGGING)){
    assert.equal(classify(visit).channel,channel,`${channel} must classify under its own spend-row name`);
  }
  // A spend platform with no tagging here is a row that can show money and never revenue, so the
  // set is pinned: adding one to SPEND_SOURCES forces either a rule and a fixture, or a named
  // exemption with a reason.
  const unclassifiable=['Klaviyo SMS (flows)']; // spend is flows only; classify() credits all Klaviyo SMS to 'Klaviyo SMS'.
  const missing=SPEND_SOURCES.map(s=>s.channel).filter(c=>!TAGGING[c]);
  assert.deepEqual([...new Set(missing)].sort(),unclassifiable.sort(),'a spend platform gained or lost its classify() rule');
  // And the rules stay in the right order: an explicit Meta tag on a link shared through
  // Snapchat is still Meta's click, not Snapchat's.
  assert.equal(classify({utmParameters:{source:'facebook',medium:'paid'},referrerUrl:'https://www.snapchat.com/'}).channel,'Meta Ads');
  assert.equal(classify({source:'https://snapchat.com/',referrerUrl:'https://snapchat.com/'}).channel,'Snapchat Social — Unspecified');
  // The generic bucket still exists for a platform SILO does not buy on.
  assert.equal(classify({utmParameters:{source:'rokt',medium:'paid'}}).channel,'Paid — Other');
  // Spellings a person types by hand, and the AD source type standing in for a medium that was
  // dropped. Each of these used to be `Paid — Other` or `Other Tagged`, which is money on the
  // Snapchat row with no revenue under it.
  assert.equal(classify({utmParameters:{source:'snapchat-ads',medium:'paid_social'}}).channel,'Snapchat Ads');
  assert.equal(classify({utmParameters:{source:'snapads',medium:'cpc'}}).channel,'Snapchat Ads');
  assert.equal(classify({utmParameters:{source:'snapchat',medium:''},sourceType:'AD'}).channel,'Snapchat Ads');
  // Somebody else's blog is not Snapchat, however the domain reads.
  assert.equal(classify({referrerUrl:'https://snapchat-tips.example/post'}).channel,'Referral');
  // THE ONE THAT BITES. A snapchat-TAGGED visit whose medium is missing has to stay in a channel
  // the single-visit raw-landing upgrade may replace -- otherwise the order's own landing
  // evidence, which carries the paid_social tag, can never reach it and the revenue stays off
  // the Snapchat Ads row. Found by review cycle 1; it is the PR's own symptom, re-introduced.
  // (The referrer is Snapchat's own domain here on purpose: that is the only shape where the
  // referral rule below could out-rank `Other Tagged`, so a case without it proves nothing.)
  assert.equal(classify({utmParameters:{source:'snapchat',medium:'referral'},referrerUrl:'https://www.snapchat.com/'}).channel,'Other Tagged');
  {
    const v={id:'v1',occurredAt:'2026-09-21T10:00:00Z',landingPage:'https://shop.test/c/caps',referrerUrl:'https://www.snapchat.com/',utmParameters:{source:'snapchat',medium:'referral'},__typename:'CustomerVisit'};
    const o={id:'gid://shopify/Order/1',name:'#1',createdAt:'2026-09-21T12:00:00Z',sourceName:'web',
      customerJourneySummary:{ready:true,firstVisit:v,lastVisit:v,moments:{nodes:[v],pageInfo:{hasNextPage:false}}}};
    const a=allocate(o,{landing_path:'/c/caps',tracking:{utm_source:'snapchat',utm_medium:'paid_social'}});
    assert.equal(a.channel,'Snapchat Ads','the order landing upgrades a single untagged-medium Snap visit');
    assert.equal(a.evidence_type,'single_visit_plus_order_landing');
  }
  // THE UNTAGGED SNAP CLICK, which is most of them. Snapchat appends `ScCid` to the
  // destination URL of every ad click and opens the link in its own in-app browser, which
  // sends no referrer -- so with no UTM on the campaign the visit carries no usable source at
  // all (Direct at best, more often nothing) and the only evidence left is that click id in
  // the order's own landing page.
  {
    const v={id:'v1',occurredAt:'2026-09-21T10:00:00Z',landingPage:'https://shop.test/c/caps',utmParameters:{},__typename:'CustomerVisit'};
    const o={id:'gid://shopify/Order/9',name:'#9',createdAt:'2026-09-21T12:00:00Z',sourceName:'web',
      customerJourneySummary:{ready:true,firstVisit:v,lastVisit:v,moments:{nodes:[v],pageInfo:{hasNextPage:false}}}};
    assert.equal(allocate(o,{landing_path:'/c/caps',tracking:{}}).channel,'Unattributed','without the click id a sourceless visit credits nothing');
    const a=allocate(o,{landing_path:'/c/caps',tracking:{sccid:'present'}});
    assert.equal(a.channel,'Snapchat Ads','a stored Snap click id credits the click that carried no UTM');
    assert.equal(a.evidence_type,'single_visit_plus_order_landing');
    // And where Shopify captured no visit at all, the same evidence is a first-touch fallback
    // rather than nothing: `Unattributed` is what a dropped click id looks like.
    const none={...o,customerJourneySummary:{ready:true,firstVisit:null,lastVisit:null,moments:{nodes:[],pageInfo:{hasNextPage:false}}}};
    assert.equal(allocate(none,{landing_path:'/c/caps',tracking:{}}).channel,'Unattributed');
    const f=allocate(none,{landing_path:'/c/caps',tracking:{sccid:'present'}});
    assert.equal(f.channel,'Snapchat Ads');
    assert.equal(f.assignment,'first_touch_fallback');
    // A link carrying another platform's click id was that platform's click first. Google is
    // above Snap in rawClassification for the same reason the UTM rules are above the referral
    // rule: the stronger, earlier identifier wins.
    assert.equal(allocate(o,{landing_path:'/c/caps',tracking:{sccid:'present',gclid:'present'}}).channel,'Google Ads');
  }
  // THE MULTI-VISIT CASE, which is the one the order-level evidence can never reach: the raw
  // landing upgrade applies only where the journey holds ONE visit, so a Meta visit followed by
  // an untagged Snap ad click credited Meta however loudly the order's own landing page said
  // Snapchat. The click id now rides on the VISIT, which has a timestamp, so it takes part in
  // last-non-direct like any other touch.
  {
    const meta={id:'v1',occurredAt:'2026-09-20T10:00:00Z',landingPage:'https://shop.test/a',utmParameters:{source:'facebook',medium:'paid_social'},__typename:'CustomerVisit'};
    const snap={id:'v2',occurredAt:'2026-09-21T10:00:00Z',landingPage:'https://shop.test/c/caps',utmParameters:{},clicks:{sccid:'present'},__typename:'CustomerVisit'};
    const o={id:'gid://shopify/Order/10',name:'#10',createdAt:'2026-09-21T12:00:00Z',sourceName:'web',
      customerJourneySummary:{ready:true,firstVisit:meta,lastVisit:snap,moments:{nodes:[meta,snap],pageInfo:{hasNextPage:false}}}};
    const a=allocate(o,{landing_path:'/c/caps',tracking:{sccid:'present'}});
    assert.equal(a.channel,'Snapchat Ads','the later untagged Snap click is the last non-direct touch');
    assert.equal(a.evidence_type,'shopify_journey','and it is credited as a timestamped visit, not as order landing evidence');
    assert.equal(a.visit_id,'v2');
    // Without the id on the visit the same journey credits Meta, which is what shipped before.
    assert.equal(allocate({...o,customerJourneySummary:{...o.customerJourneySummary,
      firstVisit:meta,lastVisit:{...snap,clicks:undefined},moments:{nodes:[meta,{...snap,clicks:undefined}],pageInfo:{hasNextPage:false}}}},
      {landing_path:'/c/caps',tracking:{}}).channel,'Meta Ads');
    // Snap's own tag with the medium dropped is `Other Tagged` on its own; beside the click id it
    // is the Snap click it plainly is.
    assert.equal(classify({utmParameters:{source:'snapchat'},clicks:{sccid:'present'}}).channel,'Snapchat Ads');
    // Another platform's tag beside the click id stays that platform's.
    assert.equal(classify({utmParameters:{source:'facebook',medium:'paid_social'},clicks:{sccid:'present'}}).channel,'Meta Ads');
    // THE v1.3 TRANSITION. Evidence ingested while v1.3 was live stores a bare `sccid` on the
    // visit and no `clicks` object, and it is never rewritten -- the collector re-derives
    // allocations from what is STORED. So the legacy marker has to keep classifying, or this
    // exact journey hands itself back to Meta the day v1.4 ships, with no new Shopify event
    // behind the change. Review cycle 1 on #1763.
    const legacy={...snap,clicks:undefined,sccid:'present'};
    assert.equal(classify(legacy).channel,'Snapchat Ads','a v1.3 stored visit still carries its Snap click');
    assert.equal(allocate({...o,customerJourneySummary:{...o.customerJourneySummary,
      lastVisit:legacy,moments:{nodes:[meta,legacy],pageInfo:{hasNextPage:false}}}},
      {landing_path:'/c/caps',tracking:{sccid:'present'}}).channel,'Snapchat Ads',
      'and the order it closes is not re-credited to Meta');
    // The two spellings are the same evidence, never two different answers.
    assert.equal(classify({utmParameters:{source:'facebook',medium:'paid_social'},sccid:'present'}).channel,'Meta Ads');
    assert.equal(classify({utmParameters:{source:'snapchat'},sccid:'present'}).channel,'Snapchat Ads');
  }
  // EVERY PAID CLICK ID, not just Snapchat's -- the same 255-character truncation loses Google's
  // and Microsoft's, and the same per-visit route recovers them.
  {
    assert.equal(classify({utmParameters:{},clicks:{gclid:'present'}}).channel,'Google Ads');
    assert.equal(classify({utmParameters:{},clicks:{gbraid:'present'}}).channel,'Google Ads','the iOS app-campaign replacement counts as the same click');
    assert.equal(classify({utmParameters:{},clicks:{wbraid:'present'}}).channel,'Google Ads');
    assert.equal(classify({utmParameters:{},clicks:{msclkid:'present'}}).channel,'Microsoft Ads');
    // `fbclid` is NOT a paid click: Meta sets it on any link, organic posts and shares included.
    // `rawClassification()` has always refused to credit Meta Ads on it alone, and a visit must
    // not say otherwise -- an organic Instagram link would start charging Meta's ad row.
    assert.equal(clickIds('https://s.test/p?fbclid=x'),undefined,'fbclid is not kept as a paid click id');
    assert.equal(classify({utmParameters:{},clicks:{fbclid:'present'}}).channel,null,'and it credits nothing even if some older row carries it');
    // Another platform's tag beats its click id, the same way round as the UTM rules.
    assert.equal(classify({utmParameters:{source:'tiktok',medium:'paid'},clicks:{gclid:'present'}}).channel,'TikTok Ads');
    // And where no rule above has fired, the tag still decides who the click belonged to, however
    // a `gclid` came to be on the link. This is the assertion the `own()` test exists for -- the
    // case above is settled by the TikTok paid rule before the click ids are ever reached.
    assert.equal(classify({utmParameters:{source:'tiktok'},clicks:{gclid:'present'}}).channel,'TikTok Social — Unspecified');
    assert.equal(classify({utmParameters:{source:'partnerstack'},clicks:{gclid:'present'}}).channel,'Other Tagged','a source with no rule of its own still is not Google');
    assert.equal(classify({utmParameters:{source:'google'},clicks:{gclid:'present'}}).channel,'Google Ads','its OWN tag with the medium dropped is still its click');
    // A later Google click after an earlier Meta visit: the whole point of putting these on the
    // visit rather than the order, which only one-visit journeys could ever use.
    const meta={id:'v1',occurredAt:'2026-10-01T10:00:00Z',landingPage:'https://shop.test/a',utmParameters:{source:'facebook',medium:'paid_social'},__typename:'CustomerVisit'};
    const g={id:'v2',occurredAt:'2026-10-02T10:00:00Z',landingPage:'https://shop.test/b',utmParameters:{},clicks:{gclid:'present'},__typename:'CustomerVisit'};
    const o={id:'gid://shopify/Order/11',name:'#11',createdAt:'2026-10-02T12:00:00Z',sourceName:'web',
      customerJourneySummary:{ready:true,firstVisit:meta,lastVisit:g,moments:{nodes:[meta,g],pageInfo:{hasNextPage:false}}}};
    const a=allocate(o,{landing_path:'/b',tracking:{}});
    assert.equal(a.channel,'Google Ads');
    assert.equal(a.visit_id,'v2');
    assert.equal(a.evidence_type,'shopify_journey');
  }
  // TIKTOK'S OWN CLICK ID. Measured before this was built: `ttclid` appeared zero times in 16,418
  // orders of stored evidence, because nothing kept it -- while 23% of those orders carry a
  // landing URL Shopify truncated at 255 characters, which is where the UTMs live. That is the
  // shape of TikTok's $155k of 30-day spend against 235 credited orders.
  {
    assert.deepEqual(clickIds('https://s.test/p?TTCLID=abc'),{ttclid:'present'},'case folded, value dropped');
    assert.equal(classify({utmParameters:{},clicks:{ttclid:'present'}}).channel,'TikTok Ads');
    // The case this exists for: TikTok's in-app browser sends the referrer but the tags are gone,
    // so without the click id the visit is `TikTok Social — Unspecified` and carries no ad money.
    // That referral rule sits BELOW the click ids, which is what makes the id decide.
    assert.equal(classify({utmParameters:{},referrerUrl:'https://www.tiktok.com/',clicks:{ttclid:'present'}}).channel,
      'TikTok Ads','a referral WITH the click id is the ad click, not unspecified social');
    assert.equal(classify({utmParameters:{},referrerUrl:'https://www.tiktok.com/'}).channel,
      'TikTok Social — Unspecified','and without it nothing has changed');
    // Its own tag with the medium dropped is still its click; another platform's tag is not.
    assert.equal(classify({utmParameters:{source:'tiktok'},clicks:{ttclid:'present'}}).channel,'TikTok Ads');
    assert.equal(classify({utmParameters:{source:'tiktok_ads'},clicks:{ttclid:'present'}}).channel,'TikTok Ads');
    assert.equal(classify({utmParameters:{source:'tiktok-ads'},clicks:{ttclid:'present'}}).channel,'TikTok Ads',
      'a hand-tagged link spells it tiktok-ads as readily as tiktok, and the click id proves the ad');
    assert.equal(classify({utmParameters:{source:'tik-tok'},clicks:{ttclid:'present'}}).channel,'TikTok Ads',
      'and the brand itself is hyphenated as often as it is not');
    // Another platform's tag keeps the visit. NOT a Meta paid UTM, which the explicit Meta rule
    // settles long before the click ids are read -- an assertion like that passes with this whole
    // rule deleted, which is what review cycle 1 caught. These reach the `own()` guard itself.
    assert.equal(classify({utmParameters:{source:'snapchat'},clicks:{ttclid:'present'}}).channel,
      'Other Tagged','another platform\'s tag is not TikTok\'s click');
    assert.equal(classify({utmParameters:{source:'partnerstack'},clicks:{ttclid:'present'}}).channel,
      'Other Tagged','and nor is a source with no rule of its own');
    // A later TikTok click after an earlier Meta touch, which is the whole reason the ids sit on
    // the VISIT: `allocateCredit()` applies the order's own landing evidence only to a journey of
    // one visit, so an order-level id alone would leave this crediting Meta.
    const meta={id:'v1',occurredAt:'2026-11-01T10:00:00Z',landingPage:'https://shop.test/a',utmParameters:{source:'facebook',medium:'paid_social'},__typename:'CustomerVisit'};
    const tt={id:'v2',occurredAt:'2026-11-02T10:00:00Z',landingPage:'https://shop.test/b',utmParameters:{},clicks:{ttclid:'present'},__typename:'CustomerVisit'};
    const order={id:'gid://shopify/Order/12',name:'#12',createdAt:'2026-11-02T12:00:00Z',sourceName:'web',
      customerJourneySummary:{ready:true,firstVisit:meta,lastVisit:tt,moments:{nodes:[meta,tt],pageInfo:{hasNextPage:false}}}};
    const later=allocate(order,{landing_path:'/b',tracking:{}});
    assert.equal(later.channel,'TikTok Ads');
    assert.equal(later.visit_id,'v2');
    // And the ORDER's own landing evidence credits it where Shopify captured no visit at all,
    // the same backstop Snapchat's id has.
    const none={...order,customerJourneySummary:{ready:true,firstVisit:null,lastVisit:null,moments:{nodes:[],pageInfo:{hasNextPage:false}}}};
    const fallback=allocate(none,{landing_path:'/b',tracking:{ttclid:'present'}});
    assert.equal(fallback.channel,'TikTok Ads');
    assert.equal(fallback.evidence_type,'order_landing_first_touch');
    // Below Google and Meta there too: a link carrying two ids was the other platform's click.
    assert.equal(allocate(none,{landing_path:'/b',tracking:{ttclid:'present',gclid:'present'}}).channel,'Google Ads');
    // AND the order-level rule carries the visit rule's source guard. The Meta branch above it
    // fires only where an ad identifier rides along, so a landing URL tagged for Meta that also
    // carried a `ttclid` charged TikTok's row for Meta's click until review cycle 1 ran this.
    assert.equal(allocate(none,{landing_path:'/b',tracking:{utm_source:'facebook',utm_medium:'paid_social',ttclid:'present'}}).channel,
      'Meta Ads','a Meta-tagged landing URL is Meta\'s click, click id or not');
    assert.equal(allocate(none,{landing_path:'/b',tracking:{utm_source:'snapchat',utm_medium:'paid_social',ttclid:'present'}}).channel,
      'Snapchat Ads','and so is any other platform\'s');
    assert.equal(allocate(none,{landing_path:'/b',tracking:{utm_source:'tiktok-ads',ttclid:'present'}}).channel,
      'TikTok Ads','its own tag with the medium dropped is still its click, here too');
    // The single-visit upgrade: a visit from TikTok's in-app browser sends the referrer but no
    // tags, so it classifies `TikTok Social — Unspecified` and carried no ad money -- and that
    // channel was not in the allowlist that lets the ORDER's landing evidence rescue it.
    const stripped={id:'v1',occurredAt:'2026-11-02T10:00:00Z',landingPage:'https://shop.test/b',referrerUrl:'https://www.tiktok.com/',utmParameters:{},__typename:'CustomerVisit'};
    const one={...order,customerJourneySummary:{ready:true,firstVisit:stripped,lastVisit:stripped,moments:{nodes:[stripped],pageInfo:{hasNextPage:false}}}};
    assert.equal(allocate(one,{landing_path:'/b',tracking:{}}).channel,'TikTok Social — Unspecified','unchanged with nothing to read');
    const upgraded=allocate(one,{landing_path:'/b',tracking:{ttclid:'present'}});
    assert.equal(upgraded.channel,'TikTok Ads');
    assert.equal(upgraded.evidence_type,'single_visit_plus_order_landing');
    // But ONLY by TikTok's own click id. A channel that names a platform is a timestamped reading,
    // and a matching path does not establish that the order's landing evidence belongs to this
    // visit -- so another platform's raw evidence on the same path must not take the visit.
    const crossed=allocate(one,{landing_path:'/b',tracking:{gclid:'present'}});
    assert.equal(crossed.channel,'TikTok Social — Unspecified','a Google landing on the same path is a coincidence, not this visit');
    assert.equal(crossed.evidence_type,'shopify_journey');
    const paidUtmOnly=allocate(one,{landing_path:'/b',tracking:{utm_source:'tiktok',utm_medium:'paid_social'}});
    assert.equal(paidUtmOnly.channel,'TikTok Social — Unspecified','a paid UTM on the same path is first-touch, not this click');
    assert.equal(paidUtmOnly.evidence_type,'shopify_journey');
    assert.equal(allocate(one,{landing_path:'/b',tracking:{sccid:'present'}}).channel,'TikTok Social — Unspecified','Snapchat click evidence is not TikTok evidence');
  }
  // THE SINGLE-VISIT SNAPCHAT RESCUE. Snap's in-app browser sends the referrer, so a tag-stripped
  // ad click classifies `Snapchat Social — Unspecified` -- which was not in the list of channels
  // the order's own landing evidence may upgrade, so an order whose landing carried `ScCid` still
  // credited no ad money. The twin of the gap closed for TikTok in #1770.
  {
    const snap={id:'v1',occurredAt:'2026-11-02T10:00:00Z',landingPage:'https://shop.test/b',referrerUrl:'https://www.snapchat.com/',utmParameters:{},__typename:'CustomerVisit'};
    const order={id:'gid://shopify/Order/13',name:'#13',createdAt:'2026-11-02T12:00:00Z',sourceName:'web',
      customerJourneySummary:{ready:true,firstVisit:snap,lastVisit:snap,moments:{nodes:[snap],pageInfo:{hasNextPage:false}}}};
    assert.equal(allocate(order,{landing_path:'/b',tracking:{}}).channel,'Snapchat Social — Unspecified','unchanged with nothing to read');
    const upgraded=allocate(order,{landing_path:'/b',tracking:{sccid:'present'}});
    assert.equal(upgraded.channel,'Snapchat Ads');
    assert.equal(upgraded.evidence_type,'single_visit_plus_order_landing');
    // ONLY by Snapchat's own id. A channel that names a platform is a timestamped reading, and a
    // matching path does not establish that the order's landing evidence belongs to this visit.
    const crossed=allocate(order,{landing_path:'/b',tracking:{gclid:'present'}});
    assert.equal(crossed.channel,'Snapchat Social — Unspecified','a Google landing on the same path is a coincidence, not this visit');
    assert.equal(allocate(order,{landing_path:'/b',tracking:{ttclid:'present'}}).channel,'Snapchat Social — Unspecified','TikTok click evidence is not Snapchat evidence');
    assert.equal(crossed.evidence_type,'shopify_journey');
    assert.equal(upgraded.model_version,'silo-last-non-direct-v1.7','the stored allocation records WHICH rules credited it, so this moves with them');
    // A raw click ID on a URL explicitly tagged for another platform must not replace the
    // timestamped Snapchat referral. This is the same source guard as on the visit.
    const none={...order,customerJourneySummary:{ready:true,firstVisit:null,lastVisit:null,moments:{nodes:[],pageInfo:{hasNextPage:false}}}};
    for(const [source,channel] of [['facebook','Meta Ads'],['tiktok','TikTok Ads']]) {
      const tracking={utm_source:source,utm_medium:'paid_social',sccid:'present'};
      assert.equal(allocate(none,{landing_path:'/b',tracking}).channel,channel,'the explicitly tagged campaign keeps its click');
      assert.equal(allocate(order,{landing_path:'/b',tracking}).channel,'Snapchat Social — Unspecified','another paid platform cannot rescue a timestamped Snap referral');
    }
    assert.equal(allocate(none,{landing_path:'/b',tracking:{utm_source:'snapchat-ads',sccid:'present'}}).channel,
      'Snapchat Ads','Snapchat’s own source tag can still use its click id with no medium');

    // A paid UTM alone does NOT rescue. It is a first-touch tag that an earlier, differently-timed
    // Snap landing on the same product path would carry just as well; only `ScCid`, which rides on
    // the destination URL of the click that landed here, makes the evidence this visit's.
    assert.equal(allocate(order,{landing_path:'/b',tracking:{utm_source:'snapchat',utm_medium:'paid_social'}}).channel,
      'Snapchat Social — Unspecified','a paid UTM on the same path is first-touch, not this click');
    // And the known limit: another platform's click id beside `ScCid` outranks it in
    // `rawClassification()`, so the rescue does not fire and the order keeps the social channel.
    assert.equal(allocate(order,{landing_path:'/b',tracking:{sccid:'present',gclid:'present'}}).channel,'Snapchat Social — Unspecified');
  }
}
