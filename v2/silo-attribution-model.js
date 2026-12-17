// v1.7 (2026-12-16): a single-visit journey whose only visit is an untagged Snapchat referral is
// rescued by Snapchat's own evidence in the order's landing. `Snapchat Social — Unspecified` was
// not in the list of channels that upgrade, so such an order credited no ad money at all -- the
// twin of the gap #1770 closes for TikTok, found while reviewing it. Snap's in-app browser OFTEN
// sends no referrer, and such a visit is `Direct` and was always rescued; this is the measured
// remainder where Shopify did record `snapchat.com` as the visit's referrer or source and the
// tags were lost -- 6 such orders in the window measured 2026-12-16. This layers on v1.6.
//
// v1.6 (2026-12-16): TikTok's `ttclid` joins the click ids a visit carries, so a TikTok ad click
// whose UTMs fell off the end of a truncated landing URL is paid evidence instead of nothing.
// Measured before building it: `ttclid` appeared ZERO times in 16,418 orders of stored evidence
// over a fortnight -- not because TikTok does not send it, but because nothing kept it -- while
// 23% of those orders carry a landing URL Shopify truncated.
//
// Nothing branches on the version string; it is a record of which rules produced a stored
// allocation.
//
// v1.5 (2026-12-16): ChatGPT is TWO channels, `ChatGPT Paid` and `ChatGPT Organic`, never one --
// traffic that used to land on `Other Tagged` and, for an ad, on `Paid — Other`. That record is
// the whole reason the version moves with the rules: the SAME stored visit gives a different
// channel before and after such a change, and a reconciliation that saw one version on both could
// not tell which rules produced which number.
//
// v1.4 (2026-12-16): Snapchat classifies as its own channel, and each VISIT carries the paid
// click ids off its own landing page -- which is the only copy of them Shopify does not truncate.
export const MODEL_VERSION = 'silo-last-non-direct-v1.7';
const DAY = 86400000;
export const WINDOWS = [7,14,30,60];
const ignoreHosts = /(^|\.)(paypal\.com|shopify\.com|shop\.app|klarna\.com|affirm\.com|afterpay\.com|shopifypay\.com)$/;
export const cents = value => {
  const s=String(value ?? '0');
  if(!/^-?\d+(\.\d{1,2})?$/.test(s)) throw new Error('Invalid monetary value: '+s);
  const [whole,frac='']=s.replace('-','').split('.');
  const n=(Number(whole)*100+Number(frac.padEnd(2,'0')))*(s.startsWith('-')?-1:1);
  if(!Number.isSafeInteger(n))throw Error('Monetary value exceeds integer range');
  return n;
};
export function tracking(raw={}) {
  const result={};
  for(const [key,value] of Object.entries(raw)) {
    try { result[key.toLowerCase()]=decodeURIComponent(String(value).replace(/\+/g,' ')).trim(); }
    catch { result[key.toLowerCase()]=String(value).trim(); }
  }
  return result;
}
export function domain(value) { try { return new URL(value).hostname.toLowerCase(); } catch { return ''; } }
function path(value) { try { return new URL(value,'https://invalid.local').pathname.replace(/\/$/,'')||'/'; } catch { return ''; } }
export function classify(v, {ownHosts=[]}={}) {
  ownHosts = new Set(ownHosts.map(h=>String(h).toLowerCase()));
  const u=v.utmParameters||{},s=(u.source||'').trim().toLowerCase(),m=(u.medium||'').trim().toLowerCase();
  const source=(v.source||'').trim().toLowerCase(),type=v.sourceType||'',host=domain(v.referrerUrl)||domain(v.source);
  // `clicks`, and the v1.3 `sccid` marker it replaced. An order synced while v1.3 was live
  // stores `sccid:'present'` on the visit and NO `clicks`, and that evidence is never
  // rewritten -- the collector re-derives allocations from what is stored. Dropping the
  // legacy marker here would take the Snap signal off every such visit and hand a
  // Meta-then-Snap order back to Meta without a single new Shopify event. Read both.
  const c=v.clicks&&typeof v.clicks==='object'?v.clicks:(v.sccid?{sccid:v.sccid}:null);
  const result=(channel,reason)=>({channel,reason,source:u.source||v.source||'',medium:u.medium||'',campaign:u.campaign||'',ad:u.content||'',adset:u.term||''});
  if(s==='website'||m==='internal'||ownHosts.has(host)||ignoreHosts.test(host))return result(null,'Internal or checkout referral excluded');
  if(s==='redo'&&/^(email|sms)$/.test(m))return result('Redo '+(m==='email'?'Email':'SMS'),'Explicit Redo source and medium');
  if(s==='klaviyo'&&/^(email|sms)$/.test(m))return result('Klaviyo '+(m==='email'?'Email':'SMS'),'Explicit Klaviyo source and medium');
  if(s==='attentive'&&/sms/.test(m))return result('Attentive SMS','Explicit Attentive SMS UTM');
  if(s==='attentive'&&/email/.test(m))return result('Attentive Email','Explicit Attentive email UTM');
  if(/^(facebook|fb|instagram|ig|meta)$/.test(s)&&/paid|cpc|ppc/.test(m))return result('Meta Ads','Explicit Meta paid UTM');
  if(/^(google|googleads|google_ads|adwords)$/.test(s)&&/paid|cpc|ppc/.test(m))return result('Google Ads','Explicit Google paid UTM');
  if(s==='google'&&m==='product_sync')return result('Google Organic Shopping','Google product_sync UTM');
  if(/^(tiktok|tik_tok)$/.test(s)&&/paid|cpc|ppc/.test(m))return result('TikTok Ads','Explicit TikTok paid UTM');
  // Snapchat. Measured on production 2026-12-16 over the 40,000 most recently fetched orders:
  // every Snap visit in the journeys carries utm_source=snapchat, utm_medium=paid_social and
  // sourceType AD -- 68 of them. Without this rule `paid_social` matched the generic paid test
  // below and they were all filed as `Paid — Other`, while the Snapchat Ads row carried the
  // spend, so that row showed money out and no revenue. The channel NAME has to be the spend
  // source's own string ('Snapchat Ads' in SPEND_SOURCES) or the report draws two rows.
  // `([-_]?ads)?` because a hand-tagged link spells it snapchat-ads or snapads as readily as
  // snapchat. `sourceType==='AD'` counts as the paid evidence too: Shopify says AD on every Snap
  // ad click measured, and a dropped or oddly spelled medium should not cost the row its revenue.
  if(/^(snapchat|snap)([-_]?ads)?$/.test(s)&&(/paid|cpc|ppc/.test(m)||type==='AD'))return result('Snapchat Ads','Explicit Snapchat paid UTM');
  // THE VISIT'S OWN CLICK IDS. A click id exists only inside the landing URL, and the only copy
  // SILO used to keep was the ORDER's, which Shopify cuts at 255 characters -- so a paid click
  // whose identifier fell off the end was invisible, and even an intact one reaches the model
  // through a route that requires a journey of ONE visit. These sit on the visit, which carries a
  // timestamp, so a Google or Snap click arriving after an earlier Meta touch takes part in
  // last-non-direct like any other. Below every UTM rule above: a link tagged for another
  // platform was that platform's click first. The platform's own tag beside its own click id
  // counts though -- `utm_source=snapchat` with a dropped medium is `Other Tagged` on its own.
  if(c){
    const own=re=>!s||re.test(s);
    if(c.gclid||c.gbraid||c.wbraid){if(own(/^(google|googleads|google_ads|adwords)$/))return result('Google Ads','Google click identifier on the visit');}
    if(c.msclkid&&own(/^(bing|microsoft|microsoftads)$/))return result('Microsoft Ads','Microsoft click identifier on the visit');
    if(c.sccid&&own(/^(snapchat|snap)([-_]?ads)?$/))return result('Snapchat Ads','Snapchat click identifier on the visit');
    if(c.ttclid&&own(/^(tiktok|tik[-_]?tok)([-_]?ads)?$/))return result('TikTok Ads','TikTok click identifier on the visit');
  }
  // ChatGPT. Two different things arrive from it and they must not share a row.
  //
  // PAID: an ad inside ChatGPT, tagged by hand on the destination URL. Measured on production
  // over 68,600 orders (2026-11-16 to 2026-12-14) there is not one paid-tagged ChatGPT visit yet,
  // so this rule is for the tagging the ads will carry rather than tagging already seen. Without
  // it `utm_medium=paid` matches the generic paid test below and the sale is `Paid — Other`.
  // The medium test is a substring, so `paid`, `paid_ai` and `paid-ai` -- the spellings the
  // agency guides each recommend differently -- all land here.
  //
  // ORGANIC: what the 107 real ChatGPT visits in that window actually look like. Every one
  // carries `utm_source=chatgpt.com` with Shopify's own `source: 'ChatGPT'` and either NO medium
  // (86 visits) or `utm_medium=feed` (21, the product feed), and they were all `Other Tagged`.
  // That is a citation or a feed placement, not an ad, and calling it paid would invent ad
  // spend from an order. `feed` is named rather than matched loosely so a future paid feed
  // placement cannot slip in as organic.
  if(/^(chatgpt|chat-gpt|chatgpt\.com|openai|chat\.openai\.com)$/.test(s)) {
    if(/paid|cpc|ppc/.test(m))return result('ChatGPT Paid','Explicit ChatGPT paid UTM');
    if(!m||m==='feed'||m==='referral'||m==='organic')return result('ChatGPT Organic','ChatGPT source tag without paid evidence');
  }
  if(/^(bing|microsoft|microsoftads)$/.test(s)&&/paid|cpc|ppc/.test(m))return result('Microsoft Ads','Explicit Microsoft paid UTM');
  if(s==='shopify_email'&&m==='email')return result('Shopify Email','Explicit Shopify email UTM');
  if(/sms/.test(m))return result('SMS — Other','SMS medium; provider not mapped');
  if(/email|newsletter/.test(m))return result('Email — Other','Email medium; provider not mapped');
  if(s&&/paid|cpc|ppc/.test(m))return result('Paid — Other','Paid medium; platform not mapped');
  if(s&&/affiliate/.test(m))return result('Affiliate','Explicit affiliate medium');
  if(s&&/organic/.test(m)&&/facebook|instagram|^fb$|^ig$/.test(s))return result('Meta Organic Social','Explicit organic medium');
  if(s&&/social/.test(m)&&/facebook|instagram|^fb$|^ig$/.test(s))return result('Meta Social — Unspecified','Social medium does not establish paid versus organic');
  if(s==='website'||m==='internal'||ownHosts.has(host)||ignoreHosts.test(host))return result(null,'Internal or checkout referral excluded');
  if(s==='direct'||source==='direct')return result('Direct','Observed direct visit');
  if(source==='email'||type==='NEWSLETTER'||/mail\.google|google\.android\.gm|mail\.yahoo|outlook/.test(source+' '+host))return result('Email — Other','Email referral without provider UTM');
  if(type==='SEO')return result('Organic Search','Shopify SEO source type');
  if(/google|bing|yahoo|duckduckgo/.test(s+' '+source)||/(^|\.)(google|bing|yahoo)\./.test(host))return result('Search — Unspecified','Search referral without paid or organic source type');
  if(/facebook|instagram|m\.facebook|l\.facebook/.test(s+' '+source+' '+host))return result('Meta Social — Unspecified','Meta referral without evidence separating paid and organic');
  if(/tiktok/.test(s+' '+source+' '+host))return result('TikTok Social — Unspecified','TikTok referral without paid evidence');
  // A snapchat.com referrer with NO UTM at all: six such visits in the same sample, which used to
  // read as a bare `Referral`. Below the UTM rules on purpose -- a Meta-tagged link shared
  // through Snapchat (three visits, utm_source=facebook) is still Meta's click.
  //
  // `!s` is load-bearing, not tidiness. A snapchat-TAGGED visit whose medium is missing falls to
  // `Other Tagged`, which the single-visit raw-landing upgrade below is allowed to replace with
  // the order's own landing evidence -- often the very `paid_social` tag that makes it Snapchat
  // Ads. Catching tagged visits here would park them on a channel that upgrade cannot touch, and
  // take the revenue off the Snapchat Ads row again. The host is anchored for the same reason the
  // UTM is: `snapchat-tips.example` is somebody else's blog.
  if(!s&&/(^|\.)snapchat\.com$/.test(host))return result('Snapchat Social — Unspecified','Snapchat referral without paid evidence');
  // An UNTAGGED ChatGPT referral: the referrer is the assistant itself and nothing says paid, so
  // it is the organic case above arriving without its tag. Only the assistant's own hosts count
  // as that evidence -- `openai.com` is the company's website, where a link in a blog post is an
  // ordinary referral and crediting it to ChatGPT would be a guess. And `!s` for the reason the
  // Snapchat rule above carries it: a visit tagged for another platform was that platform's.
  if(!s&&/(^|\.)(chatgpt\.com|chat\.openai\.com)$/.test(host))return result('ChatGPT Organic','ChatGPT referral without paid evidence');
  if(s&&s!=='unknown'&&s!=='(not set)')return result('Other Tagged','Identified UTM source without a mapped medium');
  if(host)return result('Referral','External referral');
  return result(null,'No usable source evidence');
}
function rawClassification(raw) {
  const t=tracking(raw?.tracking),s=(t.utm_source||t.tw_source||'').toLowerCase();
  if(t.gclid||t.gbraid||t.wbraid||s==='google'&&(t.tw_adid||t.tw_campaign))return {channel:'Google Ads',source:'google',medium:'paid',campaign:t.utm_campaign||t.gad_campaignid||t.tw_campaign||'',ad:t.tw_adid||'',adset:'',reason:'Google click/campaign identifier in order landing evidence'};
  if((t.fbadid||t.tw_adid)&&/^(facebook|fb|instagram|ig|meta)$/.test(s))return {channel:'Meta Ads',source:s,medium:'paid',campaign:t.utm_campaign||t.campaign_id||t.utm_id||'',ad:t.fbadid||t.tw_adid||t.ad_id||'',adset:t.adset_id||t.utm_term||'',reason:'Meta ad identifier and source in order landing evidence'};
  // Snapchat appends `ScCid` to the destination URL of every ad click, so its presence in
  // the order's own landing evidence is proof of a Snap ad click the way `gclid` is proof of
  // a Google one -- and it is the ONLY proof for an untagged campaign, because Snapchat's
  // in-app browser usually sends no referrer and the visit arrives looking Direct. Usually, not
  // always: Shopify does sometimes record `snapchat.com` as the visit's source, which classifies
  // `Snapchat Social — Unspecified` instead, and the upgrade above has to allow for that too. Below Google and
  // Meta deliberately: a link carrying another platform's click id was that platform's click
  // first, and a Snap-shared Meta link is the case already measured. Its source must not
  // contradict Snapchat, just as in the visit classifier.
  if(t.sccid&&(!s||/^(snapchat|snap)([-_]?ads)?$/.test(s)))return {channel:'Snapchat Ads',source:t.utm_source||'snapchat',medium:t.utm_medium||'paid',campaign:t.utm_campaign||t.utm_id||'',ad:t.ad_id||'',adset:t.adset_id||'',reason:'Snapchat click identifier in order landing evidence'};
  // TikTok's own click id, read the same way and below the same platforms -- with the source
  // guard the visit rule carries. The Meta branch above fires only
  // where an ad identifier rides along, so without this a landing URL tagged
  // `utm_source=facebook&utm_medium=paid_social` that also carried a `ttclid` would charge
  // TikTok's row for Meta's click. Review cycle 1 found that by running `allocate()`.
  if(t.ttclid&&(!s||/^(tiktok|tik[-_]?tok)([-_]?ads)?$/.test(s)))return {channel:'TikTok Ads',source:t.utm_source||'tiktok',medium:t.utm_medium||'paid',campaign:t.utm_campaign||t.utm_id||'',ad:t.ad_id||'',adset:t.adset_id||'',reason:'TikTok click identifier in order landing evidence'};
  const c=classify({utmParameters:{source:t.utm_source,medium:t.utm_medium,campaign:t.utm_campaign||t.utm_id,content:t.utm_content,term:t.utm_term}});
  return c.channel&&c.channel!=='Direct'?c:null;
}
// Which sales channel an order arrived through, and whether that channel is
// one where the sale belongs to the channel itself.
//
// A marketplace, a till or a wholesale portal hands over an order that is
// ALREADY attributed: there is no storefront journey to read, and running the
// advertising model over it credits an ad channel for a sale it never touched.
// So those orders are assigned their own channel and stop there.
//
// WHERE THE ANSWER COMES FROM. The company's own `shopify_channel_map`, via
// catalog.channels -- one row per Shopify source_name, carrying the label the
// company chose and whether it is such a channel. This file used to carry that
// list hardcoded, one company's Shopify app ids included, which was wrong twice
// over: company facts belong in data, and every OTHER company's marketplace
// orders matched none of those keys and fell through to the advertising model.
//
// DEFAULTS, for a company that has not answered yet. These are Shopify's own
// source names, identical in every store that installs the channel -- never an
// app id, which is per store. A company that has filled its map overrides them
// row by row; one that has never opened the page is still not told its Amazon
// sales came from Meta.
const DEFAULT_COMMERCE_CHANNELS={pos:'Retail (POS)',tiktok:'TikTok Shop',amazon:'Amazon','amazon-us':'Amazon','sell-on-amazon':'Amazon',faire:'Faire Wholesale',shopify_draft_order:'Draft / Assisted Sales'};
const DEFAULT_SALES_CHANNELS={...DEFAULT_COMMERCE_CHANNELS,web:'Online Store',shopify_draft_order:'Draft Orders'};

/** The company's row for this source_name, or null. */
function channelRow(catalog,sourceName){
  const row=catalog?.channels instanceof Map?catalog.channels.get(sourceName):null;
  return row||null;
}
/** Label for the channel an order came through -- display only. */
export function salesChannelOf(catalog,sourceName){
  return channelRow(catalog,sourceName)?.label||DEFAULT_SALES_CHANNELS[sourceName]||sourceName||'Unknown';
}
/** The channel a sale belongs to outright, or null to run the ad model.
 *
 *  The CREDITED name is credit_name when the company set one, because
 *  display_name is published elsewhere (shopify_orders_v) and because stored
 *  allocations carry the name they were credited under -- renaming a channel
 *  splits its history across two rows of the report. */
export function commerceChannelOf(catalog,sourceName){
  const row=channelRow(catalog,sourceName);
  // An explicit FALSE is an answer: this channel's orders go through the model
  // even if Shopify's own name for it would have defaulted the other way.
  if(row&&row.commerce===false)return null;
  if(row&&row.commerce===true)return row.creditName||row.label||DEFAULT_COMMERCE_CHANNELS[sourceName]||sourceName;
  return DEFAULT_COMMERCE_CHANNELS[sourceName]||null;
}
function allocateCredit(order,raw,catalog,{windowDays,ownHosts}) {
  const id=order.id.split('/').at(-1),j=order.customerJourneySummary;
  const base={order_id:id,order_name:order.name,created_at:order.createdAt,sales_source:order.sourceName||'',sales_channel:salesChannelOf(catalog,order.sourceName),model_version:MODEL_VERSION,weight:1,window_days:windowDays,campaign_id:'',campaign_name:'',ad_id:'',ad_name:'',campaign_match:'none',visit_id:'',visit_time:'',source:'',medium:'',campaign:'',content:'',term:'',evidence_type:'',raw_landing_truncated:!!raw?.landing_truncated};
  const commerce=commerceChannelOf(catalog,order.sourceName);
  if(commerce)return {...base,channel:commerce,assignment:'sales_channel',reason:'Commerce channel identified by Shopify; no advertising credit inferred'};
  if(!j||!j.ready)return {...base,channel:j?'Pending':'Unattributed',assignment:j?'pending':'missing_journey',reason:j?'Shopify journey is not ready':'Shopify supplied no journey'};
  if(j.moments?.pageInfo?.hasNextPage)throw new Error('Unpaginated journey for '+id);
  const unique=new Map();for(const v of [j.firstVisit,...(j.moments?.nodes||[]),j.lastVisit])if(v?.id&&(!v.__typename||v.__typename==='CustomerVisit'))unique.set(v.id,v);
  const created=Date.parse(order.createdAt),visits=[...unique.values()].filter(v=>Date.parse(v.occurredAt)<=created&&Date.parse(v.occurredAt)>=created-windowDays*DAY).sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt)||a.id.localeCompare(b.id));
  const firstId=j.firstVisit?.id,rawC=rawClassification(raw);
  const candidates=visits.map(v=>{
    let c=classify(v,{ownHosts}),evidence='shopify_journey';
    const mappedAd=catalog?.ads?.get(c.ad);
    if(c.channel==='Meta Social — Unspecified'&&mappedAd&&(!/^\d+$/.test(c.campaign)||mappedAd.campaign_id===c.campaign))c={...c,channel:'Meta Ads',reason:'Meta social UTM identifies a stored ad'};
    // Only attach raw first-touch evidence to Shopify's sole captured visit.
    // A matching path across multiple visits does not establish chronology.
    //
    // Snap and TikTok each name a platform. A matching raw landing path alone cannot
    // tie first-touch data to this visit, and a paid UTM is not a click identifier.
    // Require the classified platform AND its own click ID; when another platform's
    // evidence wins raw classification, leave the timestamped visit alone.
    const vague=['Direct','Organic Search','Search — Unspecified','Meta Social — Unspecified','Other Tagged'].includes(c.channel);
    const ownSnapRescue=c.channel==='Snapchat Social — Unspecified'&&rawC?.channel==='Snapchat Ads'&&!!tracking(raw?.tracking).sccid;
    const ownTikTokRescue=c.channel==='TikTok Social — Unspecified'&&rawC?.channel==='TikTok Ads'&&!!tracking(raw?.tracking).ttclid;
    if(rawC&&c.reason!=='Internal or checkout referral excluded'&&visits.length===1&&v.id===firstId&&j.lastVisit?.id===firstId&&path(v.landingPage)===path(raw.landing_path)&&(!c.channel||vague||ownSnapRescue||ownTikTokRescue)) {c=rawC;evidence='single_visit_plus_order_landing';}
    return {v,c,evidence};
  });
  const qualifying=candidates.filter(x=>x.c.channel&&x.c.channel!=='Direct');
  const chosen=qualifying.at(-1);
  if(!chosen){
    // Missing/unknown evidence never becomes Direct by default.
    if(visits.length&&candidates.every(x=>x.c.channel==='Direct'))return {...base,channel:'Direct',assignment:'observed_direct',reason:'All eligible observed visits are direct',visit_id:visits.at(-1).id,visit_time:visits.at(-1).occurredAt,evidence_type:'shopify_journey'};
    // A raw landing is useful fallback evidence, but not a timestamped last click.
    if(rawC&&visits.length===0&&unique.size===0)return {...base,channel:rawC.channel,assignment:'first_touch_fallback',reason:'No eligible journey visit; '+rawC.reason,source:rawC.source,medium:rawC.medium,campaign:rawC.campaign,content:rawC.ad,term:rawC.adset,evidence_type:'order_landing_first_touch'};
    return {...base,channel:'Unattributed',assignment:'insufficient_evidence',reason:order.sourceName==='3426665'?'AfterSell order origin not linked to a parent order':'No eligible identifiable non-direct visit; missing evidence retained'};
  }
  const {v,c,evidence}=chosen;
  const result={...base,channel:c.channel,assignment:'last_non_direct',reason:c.reason,visit_id:v.id,visit_time:v.occurredAt,source:c.source,medium:c.medium,campaign:c.campaign,content:c.ad,term:c.adset,evidence_type:evidence};
  if(c.channel==='Meta Ads') {
    const ad=catalog?.ads?.get(c.ad);
    const campaign=catalog?.campaigns?.get(c.campaign);
    if(ad&&(!/^\d+$/.test(c.campaign)||ad.campaign_id===c.campaign))Object.assign(result,{ad_id:ad.ad_id,ad_name:ad.ad_name,campaign_id:ad.campaign_id,campaign_name:catalog.campaigns.get(ad.campaign_id)?.name||'',campaign_match:'ad_id'});
    else if(campaign)Object.assign(result,{campaign_id:c.campaign,campaign_name:campaign.name,campaign_match:'campaign_id'});
    else {const matches=catalog?.campaignNames?.get(c.campaign)||[];if(matches.length===1)Object.assign(result,{campaign_id:matches[0].id,campaign_name:c.campaign,campaign_match:'unique_campaign_name'});}
  }
  return result;
}

export function journeyVisits(order) {
 const j=order.customerJourneySummary, seen=new Map();
 for(const v of [j?.firstVisit,...(j?.moments?.nodes||[]),j?.lastVisit])if(v?.id&&(!v.__typename||v.__typename==='CustomerVisit'))seen.set(v.id,v);
 return [...seen.values()].sort((a,b)=>Date.parse(a.occurredAt)-Date.parse(b.occurredAt)||a.id.localeCompare(b.id));
}
export function allocate(order,raw,catalog,{windowDays=30,ownHosts=[]}={}) {
 if(!WINDOWS.includes(windowDays))throw Error('Unsupported attribution window');
 const result=allocateCredit(order,raw,catalog,{windowDays,ownHosts});
 if(['sales_channel','pending','missing_journey'].includes(result.assignment))return {...result,introduced_channel:null,introduced_visit_id:null,assisting_channels:[]};
 const created=Date.parse(order.createdAt);
 const eligible=journeyVisits(order).filter(v=>Date.parse(v.occurredAt)<=created&&Date.parse(v.occurredAt)>=created-windowDays*DAY);
 const touches=eligible.map(v=>{
   let c=classify(v,{ownHosts});
   if(v.id===result.visit_id&&result.evidence_type==='single_visit_plus_order_landing')c={...c,channel:result.channel};
   const ad=catalog?.ads?.get(c.ad);
   if(c.channel==='Meta Social — Unspecified'&&ad&&(!/^\d+$/.test(c.campaign)||ad.campaign_id===c.campaign))c={...c,channel:'Meta Ads'};
   return {visit_id:v.id,channel:c.channel};
 }).filter(t=>t.channel&&t.channel!=='Direct');
 if(result.channel==='Google Ads'&&catalog?.googleCampaigns?.has(result.campaign))Object.assign(result,{campaign_id:result.campaign,campaign_name:catalog.googleCampaigns.get(result.campaign),campaign_match:'campaign_id'});
 return {...result,introduced_channel:touches[0]?.channel||null,introduced_visit_id:touches[0]?.visit_id||null,
   assisting_channels:[...new Set(touches.filter(t=>t.visit_id!==result.visit_id&&t.channel!==result.channel).map(t=>t.channel))]};
}
export function allocationWindows(evidence,catalog) {
 return Object.fromEntries(WINDOWS.map(windowDays=>[windowDays,allocate(evidence.order,evidence.raw,catalog,{windowDays,ownHosts:evidence.own_hosts||[]})]));
}
