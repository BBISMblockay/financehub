// ChatGPT ad traffic on the REAL Attribution page: the page itself, its own modules, its own
// Channel handoffs grid and its own order table, against explicitly synthetic data and no
// external requests. The unit acceptance suite is scripts/tests/silo-attribution-chatgpt.test.mjs;
// this is Blake's "verify the synthetic order through the actual Attribution UI".
//
// A sibling of silo-attribution-overview.test.js rather than another order in its fixture: that
// suite pins its grid at ONE cell reading 7, so a ChatGPT order added there would fail it for a
// reason that has nothing to do with ChatGPT. The harness below (server, Supabase stub, journey
// dictionary) is that suite's, unchanged.
const {chromium}=require('playwright');
const fs=require('fs'),path=require('path'),http=require('http'),assert=require('assert/strict');
(async()=>{
 const root=path.resolve(__dirname,'../../..');
 const {allocate}=await import('../../../v2/silo-attribution-model.js');
 const company='3bd934c9-4cdd-429b-9076-f8f6b45d4eb7',store='00000000-0000-0000-0000-000000000002';
 const stamp='2026-10-09T10:00:00Z',rows=[],records=[];
 // Three orders, each a journey the page has to draw:
 //  1  the acceptance case -- a ChatGPT ad click, a return through Google Organic, one sale.
 //  2  an UNTAGGED chatgpt.com referral, which is organic and must not read as an ad.
 //  3  a Meta ad closing on Google Organic, so the grid still carries the channels it always did
 //     and the ChatGPT rows can be told apart from them on screen.
 const journeys=[
  [{utmParameters:{source:'chatgpt',medium:'paid',campaign:'launch'},day:1},{sourceType:'SEO',referrerUrl:'https://www.google.com/',day:4}],
  [{referrerUrl:'https://chatgpt.com/',day:2}],
  [{utmParameters:{source:'facebook',medium:'paid'},day:1},{sourceType:'SEO',referrerUrl:'https://www.google.com/',day:4}],
 ];
 journeys.forEach((spec,n0)=>{
  const n=n0+1;
  const visits=spec.map((v,i)=>({id:`gid://shopify/CustomerVisit/${n}-${i}`,occurredAt:`2026-09-0${v.day}T12:00:00Z`,
   source:v.source||'',sourceType:v.sourceType||null,referrerUrl:v.referrerUrl||'',landingPage:'https://synthetic.example.test/p',
   utmParameters:v.utmParameters||{}}));
  const order={id:'gid://shopify/Order/'+n,name:'#SYNTHETIC-'+n,sourceName:'web',createdAt:'2026-09-05T12:00:00Z',
   customerJourneySummary:{ready:true,firstVisit:visits[0],lastVisit:visits.at(-1),moments:{nodes:visits,pageInfo:{hasNextPage:false}}}};
  const allocation=allocate(order,null,null,{windowDays:30});
  const row={company_entity_id:company,connection_id:store,order_id:String(n),order_name:order.name,window_days:30,
   allocation,channel:allocation.channel,net_cents:12500,total_cents:13500,evidence_fetched_at:stamp,extracted_at:stamp,day:'2026-09-30'};
  rows.push(row);records.push({...row,fetched_at:stamp,evidence:{order,own_hosts:[]}});
 });
 const controls=[{day:'2026-09-30',currency:'USD',shop_timezone:'UTC',net_cents:rows.reduce((s,r)=>s+r.net_cents,0),total_cents:rows.reduce((s,r)=>s+r.total_cents,0),extracted_at:stamp}];
 const server=http.createServer((req,res)=>{const file=path.resolve(root,'.'+decodeURIComponent(req.url.split('?')[0]));if(!file.startsWith(root+path.sep)){res.writeHead(403).end();return;}try{res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(fs.readFileSync(file));}catch{res.writeHead(404).end();}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({headless:true,...(process.env.SILO_CHROMIUM?{executablePath:process.env.SILO_CHROMIUM}:{})});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1050}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>route.request().url().startsWith('http://127.0.0.1:')?route.continue():route.abort());
  await page.route('**/pages/config.js',r=>r.fulfill({contentType:'text/javascript',body:`window.__SILO_CONFIG__={SUPABASE_URL:'synthetic',SUPABASE_ANON_KEY:'synthetic',ensureActiveCompany:async()=>({id:'${company}',entity_key:'baseballism'})};`}));
  await page.route('**/lib/supabase-js.min.js',r=>r.fulfill({contentType:'text/javascript',body:`
   window.fixture=${JSON.stringify({rows,records,controls,company,store})};
   // Every read this page makes, in order, with its start and its end: what proves the boot
   // reads overlap and that ad spend is asked for alongside the orders rather than after them.
   window.callLog=[];const log=e=>window.callLog.push(e);
   // Every query this page sends to shopify_order_lines, verbatim: one probe that carries an
   // order id list is one that grows with the period (2026-12-11).
   window.orderLineQueries=[];window.productTypeQueries=[];
   // When the report FIRST becomes visible. A read that starts after this cannot have held up
   // the first paint, which is the only thing that makes a discovery probe safe.
   (()=>{const results=document.getElementById('results');if(!results)return;
    new MutationObserver(()=>{if(!results.hidden&&!window.callLog.includes('paint results'))log('paint results');}).observe(results,{attributes:true,attributeFilter:['hidden']});})();
   window.supabase={createClient:()=>({auth:{getSession:async()=>({data:{session:{user:{id:'synthetic-user',email:'fixture@example.test'}}}})},rpc:async(name,args)=>{const tag=/shopify_order_lines/.test(args&&args.query||'')?'order-lines':/products_master/.test(args&&args.query||'')?'product-types':/as days_collected/.test(args&&args.query||'')?'coverage':/jsonb_array_elements/.test(args&&args.query||'')?'ledger-day':/shopify_attribution_orders/.test(args&&args.query||'')?'journeys':name;log('start '+tag);await new Promise(r=>setTimeout(r,window.slowRpc||2));const out={data:name==='nav_badge_counts'?{}:name==='is_admin_user'?!window.nonAdmin
    // Both report reads go through the reporting engine: the ledger rows, and the journeys
    // projected to the fields the rollup classifies.
    :/as days_collected/.test(args&&args.query||'')?[{connection_id:fixture.store,first_day:'2026-08-01',last_day:'2026-09-30',days_collected:61,funded_days:61}]
    // The ledger read names the day's ledger array; it also mentions shopify_attribution_orders
    // (it looks the day's order ids up there by id, which is what makes it fast), so it has to be
    // recognised BEFORE the journey read. It answers in chunks of up to 2000 entries, not rows.
    // Product scope (2026-12-11). The match query names the day ledger too -- it reads the
    // period there instead of being handed order ids -- so it has to be recognised BEFORE the
    // ledger read. One row: the count, and the ids only while the answer is worth carrying.
    // lineFixture gives the store two matching orders; manyLines answers past the cap, which
    // is the only way to reach the refusal.
    // The category list: the store's own order-line types, read only when somebody opens the
    // control. It reads the same table the match does, so it is routed on its own shape -- a
    // loose index scan -- and must be matched BEFORE the match query below.
    :/with recursive walk/.test(args&&args.query||'')?(()=>{
      window.productTypeQueries.push(String(args&&args.query||''));
      return window.lineFixture?[{product_type:'Hats'},{product_type:'Tees'}]:[];
    })()
    :/shopify_order_lines/.test(args&&args.query||'')?(()=>{
      window.orderLineQueries.push(String(args&&args.query||''));
      // Nothing matched: array_agg over no rows is SQL NULL, not an empty array. The stub used
      // to answer [] -- a value the real query never returns -- which hid that an empty match
      // and an answer too big to carry arrive in the same shape (review cycle 1).
      if(!window.lineFixture)return [{period_orders:null,too_wide:false,matched_orders:0,order_ids:null,titles:null}];
      // A range too wide to match: the query measures the range, skips the join and says so
      // itself, so matched_orders is 0 and that is NOT "no matches".
      if(window.widePeriod)return [{period_orders:400000,too_wide:true,matched_orders:0,order_ids:null,titles:null}];
      if(window.manyLines)return [{period_orders:8,too_wide:false,matched_orders:30000,order_ids:null,titles:null}];
      return [{period_orders:8,too_wide:false,matched_orders:2,order_ids:['1','2'],titles:['Synthetic tee','Synthetic tee']}];
    })()
    :String(args&&args.query||'').includes('jsonb_array_elements(d.ledger)')?(window.emptyFixture?[]:[{chunk:0,rows:fixture.rows}])
    // The journey read answers with ONE row: the five fields classify() reads, once per distinct
    // combination, plus one compact entry per order referring to them by index.
    :/shopify_attribution_orders/.test(args&&args.query||'')?[(()=>{
      const PREFIX='gid://shopify/CustomerVisit/',combinations=[],hostsets=[];
      const originRe=new RegExp('^[a-zA-Z]+://[^/?#]+');
      const origin=u=>{const m=originRe.exec(String(u==null?'':u));return m?m[0]:null;};
      const index=(list,value)=>{const key=JSON.stringify(value);const at=list.findIndex(x=>JSON.stringify(x)===key);if(at>=0)return at;list.push(value);return list.length-1;};
      const orders=fixture.records.map(r=>{
       const order=r.evidence.order,j=order.customerJourneySummary;
       const hosts=index(hostsets,r.evidence.own_hosts||[]);
       const seen=new Map();
       [j&&j.firstVisit,...((j&&j.moments&&j.moments.nodes)||[]),j&&j.lastVisit].forEach((v,i)=>{if(v&&v.id)seen.set(v.id,{v,i});});
       const visits=[...seen.values()].sort((a,b)=>a.i-b.i).map(({v})=>[String(v.id).indexOf(PREFIX)===0?String(v.id).slice(PREFIX.length):v.id,v.occurredAt===undefined?null:v.occurredAt,
         index(combinations,[v.source==null?null:v.source,v.sourceType==null?null:v.sourceType,(v.utmParameters||{}).source==null?null:v.utmParameters.source,(v.utmParameters||{}).medium==null?null:v.utmParameters.medium,origin(v.referrerUrl),v.clicks==null?null:v.clicks,v.sccid==null?null:v.sccid])]);
       const summary=j&&typeof j==='object'?[j.ready,(j.moments&&j.moments.pageInfo)||null,visits]:(j==null?null:j);
       if(window.allPending)return [r.order_id,r.fetched_at,order.id,order.createdAt,hosts,[false,null,[]]];
       return [r.order_id,window.staleFixture?'changed':r.fetched_at,order.id,order.createdAt===undefined?null:order.createdAt,hosts,summary];
      });
      const prefixed=fixture.records.every(r=>(((r.evidence.order.customerJourneySummary||{}).moments||{}).nodes||[]).every(v=>String(v.id).indexOf(PREFIX)===0));
      return {visit_id_prefix:prefixed?PREFIX:'',combinations,hostsets,orders};
    })()]

    :(()=>{throw Error('unexpected reporting query: '+(args&&args.query||''))})()};if(window.cancelJourneyOnce&&/wanted as materialized/.test(args&&args.query||'')){window.cancelJourneyOnce=false;log('cancel journeys');return {data:null,error:{code:'57014',message:'canceling statement due to statement timeout'}};}log('end '+tag);return out;},from(table){log('start '+table);const filters={};let mode='select',payload;
    const q={select(){return q;},range(){return q;},eq(k,v){filters[k]=v;return q;},gte(){return q;},lte(){return q;},in(k,v){filters[k]=v;return q;},order(){return q;},limit(){return q;},single(){return q;},maybeSingle(){return q;},insert(p){mode='insert';payload=p;return q;},then(settle){const resolve=v=>{setTimeout(()=>{log('end '+table);settle(v);},2);};
     if(mode==='insert')return resolve({error:{message:'unexpected write'}});
     let data=[];if(table==='profiles')data=typeof filters.id==='string'?{role:'admin',active_company_id:fixture.company}:[{id:'synthetic-user',name:'Synthetic reviewer'}];
     if(table==='entity_memberships')data=filters.user_id?{user_id:'synthetic-user'}:[{user_id:'synthetic-user'}];
     if(table==='shopify_connections')data=[{id:fixture.store,shop_domain:'synthetic.example.test'}];
     if(table==='shopify_attribution_days')data=window.emptyFixture?fixture.controls.map(c=>({...c,net_cents:0,total_cents:0})):fixture.controls;
     // Only the drilldown reads a row of this table now, and it reads one order's whole evidence.
     if(table==='shopify_attribution_orders')data=fixture.records.find(r=>r.order_id===filters.order_id)||null;
     if(window.spendFail&&table==='marketing_kpis_daily')return resolve({data:null,error:{message:'spend read refused'}});
     if(table==='marketing_kpis_daily')data=[{platform:'meta_ads',day_date:'2026-09-30',spend:300},{platform:'google_ads',day_date:'2026-09-30',spend:50},
      // A marketplace platform nobody has linked by hand: amazonFixture is the
      // company that has connected it and never edited shopify_channel_map.
      ...(window.amazonFixture?[{platform:'amazon_ads',day_date:'2026-09-30',spend:40,connection_id:'a'}]:[])];
     if(table==='shopify_channel_map')data=window.amazonFixture?[{source_name:'amazon',display_name:'Amazon',credit_name:'Amazon',commerce_channel:true,ad_platform:null},{source_name:'faire',display_name:'Faire (Wholesale)',credit_name:'Faire Wholesale',commerce_channel:true,ad_platform:null},{source_name:'web',display_name:'Online Store',commerce_channel:false,ad_platform:null}]:[];
     if(table==='redo_marketing_daily')data=[{channel:'SMS',day_date:'2026-09-30',spend:12.5,spend_currency:'USD'}];
     // Completed sync windows; partialSpend leaves the ad platforms without one.
     // Completed sync windows, and the "has this ever run" probe, both read
     // this table; the probe asks per job_type, so the stub has to honour that
     // filter. Without it every spend source looks connected in this fixture,
     // including one this synthetic company does not use, and the total reads
     // as incomplete for a reason that does not exist.
     if(table==='sync_jobs')data=['meta_ads_kpis','google_ads_kpis','tiktok_ads_kpis','redo_marketing',...(window.amazonFixture?['amazon_ads_kpis']:[])].filter(j=>!window.partialSpend||j==='redo_marketing').filter(j=>!filters.job_type||(Array.isArray(filters.job_type)?filters.job_type.includes(j):j===filters.job_type)).map(job_type=>({job_type,window:{startDate:'2026-09-01',endDate:'2026-10-01'}}));
     resolve({data,count:Array.isArray(data)?data.length:null});}};return q;}})};` }));
  const url=`http://127.0.0.1:${server.address().port}/v2/silo-attribution.html?start=2026-09-30&end=2026-09-30`;
  await page.goto(url);await page.waitForSelector('.attr-map-card',{timeout:10000}).catch(async e=>{console.error(await page.locator('body').innerText(),errors);throw e;});

  // ---- The acceptance case, on the page itself -------------------------------------------
  // "Order detail and Channel Handoffs show ChatGPT Paid -> Google Organic. The order and its
  // revenue count once in totals." Google Organic is this model's `Organic Search` (Shopify's
  // own SEO source type); the label on screen is the one the page has always drawn for it.
  // Each cell carries its own pair on the button, which is exactly what the page would act on
  // when somebody presses it. (Reading the row label instead picks up `platformMark()`'s bullet
  // span, since ChatGPT has no artwork in the sprite -- the same as Organic Search and Referral.)
  const cells=await page.evaluate(()=>[...document.querySelectorAll('.attr-matrix tbody td.attr-cell button')]
   .map(b=>({start:b.dataset.start,close:b.dataset.close,text:b.textContent.trim(),title:b.title})));
  const handoff=cells.find(c=>c.start==='ChatGPT Paid'&&c.close==='Organic Search');
  assert.ok(handoff,'the grid draws ChatGPT Paid -> Organic Search (saw '+JSON.stringify(cells)+')');
  assert.equal(handoff.text,'1','one order on that handoff, counted once');
  // The untagged referral is a journey of ONE touch, so it starts and closes on itself -- it must
  // never appear as an ad that handed off to something, and above all never as ChatGPT Paid.
  assert.deepEqual(cells.filter(c=>c.start==='ChatGPT Organic').map(c=>c.close),['ChatGPT Organic'],
   'the untagged referral starts and closes on its own channel and nowhere else');
  assert.deepEqual(cells.filter(c=>c.start==='ChatGPT Paid').map(c=>c.close),['Organic Search'],
   'and the ad opens exactly one handoff');
  // The cell opens exactly that order, named as the handoff.
  await page.locator('.attr-matrix tbody td.attr-cell button[data-start="ChatGPT Paid"][data-close="Organic Search"]').click();
  await page.waitForSelector('#path-detail[open]');
  assert.match(await page.locator('#path-title').innerText(),/ChatGPT Paid started · Organic Search closed/);
  assert.match(await page.locator('#path-content').innerText(),/1 order/);
  assert.equal(await page.locator('#path-detail [data-order]').count(),1,'and it is the one order, not a repeat of it');
  await page.locator('#path-detail [data-close]').click();

  // Order detail: the ad touch and the return, in order, in the page's own journey dialog.
  await page.locator('#orders-tab').click();
  await page.waitForSelector('.attr-order-table');
  assert.equal(await page.locator('.attr-order-table tbody tr').count(),3,'three synthetic orders, no duplicates');
  const chatRow=page.locator('.attr-order-table tbody tr').filter({hasText:'#SYNTHETIC-1'});
  assert.equal(await chatRow.count(),1,'the ChatGPT order appears once in the order table');
  await chatRow.click();
  await page.waitForSelector('#journey[open]');
  const flow=await page.locator('#flow').innerText();
  assert.match(flow,/ChatGPT Paid/,'the journey names the ad touch');
  assert.ok(flow.indexOf('ChatGPT Paid')<flow.indexOf('Organic Search'),
   'in order: the ad first, the return second (saw '+JSON.stringify(flow)+')');
  await page.locator('#close').click();await page.keyboard.press('Escape');

  // ---- Totals: once, and the organic referral is a channel of its own ----------------------
  await page.locator('#channels-tab').click();
  await page.waitForSelector('.attr-scorecard');
  const table=await page.evaluate(()=>{
   const t=document.querySelector('.attr-scorecard');
   const head=[...t.querySelectorAll('thead th')].map(h=>h.textContent.trim());
   const at=name=>head.findIndex(h=>h===name);
   const sales=at('Last-click sales'),closed=at('Closed'),started=at('Started');
   return {head,rows:[...t.querySelectorAll('tbody tr')].map(tr=>({
    channel:tr.children[0].textContent.trim(),sales:tr.children[sales]?.textContent.trim(),
    closed:tr.children[closed]?.textContent.trim(),started:tr.children[started]?.textContent.trim()})),
    total:[...t.querySelectorAll('tfoot tr>*')].map(c=>c.textContent.trim())};
  });
  assert.ok(table.head.includes('Last-click sales')&&table.head.includes('Closed'),
   'the channel table still carries the columns it always did (saw '+JSON.stringify(table.head)+')');
  // Credit is last-non-direct, so order 1 is credited to the RETURN, not the ad -- the same rule
  // every other channel on this page lives by, and the reason the handoff grid exists at all.
  // The ad is still visible here, as a channel that STARTED a journey.
  const paid=table.rows.find(r=>/ChatGPT Paid$/.test(r.channel));
  assert.ok(paid,'ChatGPT Paid has its own row (saw '+JSON.stringify(table.rows.map(r=>r.channel))+')');
  assert.equal(paid.started,'1','it started one journey');
  assert.equal(paid.closed,'0','and closed none, because the shopper came back through search');
  const organic=table.rows.find(r=>/ChatGPT Organic$/.test(r.channel));
  assert.ok(organic,'the untagged referral is credited as ChatGPT Organic');
  assert.equal(organic.closed,'1');
  assert.equal(organic.sales,'$125','with its own revenue, once');
  // Nothing on this fixture lands on the generic paid bucket, which is where a ChatGPT ad went
  // before this rule existed.
  assert.deepEqual(table.rows.filter(r=>/Paid \u2014 Other$/.test(r.channel)).map(r=>r.channel),[],
   'no ChatGPT sale falls through to Paid \u2014 Other');
  // Three orders and their money, once each: the credited rows close three journeys between them
  // and the table's own total is the three orders' net.
  const closed=table.rows.reduce((t,r)=>t+Number(String(r.closed).replace(/[^0-9-]/g,'')||0),0);
  assert.equal(closed,3,'every order is closed by exactly one channel (saw '+JSON.stringify(table.rows)+')');
  assert.ok(table.total.includes('$375'),'and the total is the three orders once each (saw '+JSON.stringify(table.total)+')');
  assert.equal(await page.locator('#tieout').innerText(),'\u2713 Matches Shopify \u00b7 1/1 days',
   'and the report still ties out to Shopify');
  if(process.env.SILO_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SILO_SCREENSHOT_DIR,'attribution-chatgpt.png'),fullPage:true});

  assert.deepEqual(errors,[]);console.log('Attribution browser (ChatGPT): the handoff grid draws ChatGPT Paid → Organic Search once, the order dialog names both touches in order, an untagged chatgpt.com referral is credited ChatGPT Organic and nothing falls through to Paid — Other');
 }finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
