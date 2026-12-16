// Real page/module rendering against explicitly synthetic data; no external requests.
const {chromium}=require('playwright');
const fs=require('fs'),path=require('path'),http=require('http'),assert=require('assert/strict');
(async()=>{
 const root=path.resolve(__dirname,'../../..');
 const {allocate}=await import('../../../v2/silo-attribution-model.js');
 const company='3bd934c9-4cdd-429b-9076-f8f6b45d4eb7',store='00000000-0000-0000-0000-000000000002';
 const stamp='2026-10-09T10:00:00Z',rows=[],records=[];
 for(let n=1;n<=8;n++){
  const visits=[['facebook','paid',1],['redo','sms',3],['google','cpc',4]].map(([source,medium,day],i)=>({id:`${n}-${i}`,occurredAt:`2026-09-0${day}T12:00:00Z`,utmParameters:{source,medium}}));
  const order={id:'gid://shopify/Order/'+n,name:'#SYNTHETIC-'+n,sourceName:'web',createdAt:'2026-09-05T12:00:00Z',customerJourneySummary:n===8?{ready:false}:{ready:true,firstVisit:visits[0],lastVisit:visits[2],moments:{nodes:visits,pageInfo:{hasNextPage:false}}}};
  const allocation=allocate(order,null,null,{windowDays:30});
  const row={company_entity_id:company,connection_id:store,order_id:String(n),order_name:order.name,window_days:30,allocation,channel:allocation.channel,net_cents:n===7?-5000:12501,total_cents:n===7?-5500:13503,evidence_fetched_at:stamp,extracted_at:stamp,day:'2026-09-30'};
  rows.push(row);records.push({...row,fetched_at:stamp,evidence:{order,own_hosts:[]}});
 }
 const controls=[{day:'2026-09-30',currency:'USD',shop_timezone:'UTC',net_cents:rows.reduce((s,r)=>s+r.net_cents,0),total_cents:rows.reduce((s,r)=>s+r.total_cents,0),extracted_at:stamp}];
 // Typing a range. Each field's own change fires as it is edited, so setting the two one at a
 // time can pass through a backwards pair, which the shared control refuses and repaints. A
 // person using the native picker hits the same rule; a test should state the range it means.
 const setRange=async(page,start,end)=>{
  await page.evaluate(([s,e])=>{
   const [a,b]=[...document.querySelectorAll('#rangeCtl .sdr-range input[type=date]')];
   a.value=s;b.value=e;b.dispatchEvent(new Event('change',{bubbles:true}));
  },[start,end]);
 };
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

  // ---- How long the page waits before it can show anything (2026-12-07) -------------------
  // Blake: "attribution still loading too slow to show ui". Two of the waits were self-inflicted
  // and neither showed up in any assertion about what the page DRAWS, so they are pinned here as
  // the order of the reads themselves.
  const log=await page.evaluate(()=>window.callLog.slice());
  const first=entry=>log.indexOf(entry);
  // 1. The four boot reads are one round trip, not four. Each one is started before ANY of them
  //    has answered; serially, the page had six round trips to get through before the report's
  //    own chrome could be mounted at all.
  const bootReads=['profiles','shopify_connections','coverage','company_settings'];
  for(const read of bootReads)assert.ok(first('start '+read)>=0,'boot reads '+read);
  const lastStart=Math.max(...bootReads.map(r=>first('start '+r)));
  const firstEnd=Math.min(...bootReads.map(r=>first('end '+r)));
  assert.ok(lastStart<firstEnd,
    'every boot read starts before the first one answers (saw '+JSON.stringify(log.slice(0,12))+')');
  // 2. Ad spend does not depend on a single order, so its first read goes out BEFORE the first
  //    day of the ledger, not after the last one. It used to be two waits end to end.
  assert.ok(first('start shopify_channel_map')>=0&&first('start ledger-day')>=0,'both reads happen');
  assert.ok(first('start shopify_channel_map')<first('start ledger-day'),
    'the spend read is in flight alongside the orders (saw '+JSON.stringify(log)+')');

  // ---- Overview: the four journey pictures, ahead of the other three tabs ------------------
  // Additive (2026-12-07). It opens first, and it took nothing off the tabs behind it.
  assert.equal(await page.locator('#v-overview').isVisible(),true,'Overview is the tab a visit lands on');
  assert.equal(await page.locator('#v-channels').isVisible(),false);
  assert.equal(await page.locator('.attr-map-card').count(),4,'handoffs, what to check next, flow, depth -- the time-to-order lanes were dropped 2026-12-07');
  // Heatmap is first after the journey KPI strip; "What to check next" is folded shut.
  assert.ok((await page.locator('.attr-map-card').first().innerText()).includes('Channel handoffs'),'heatmap is the first card after KPIs');
  const checks=page.locator('.attr-checks');
  assert.equal(await checks.count(),1);
  assert.equal(await page.evaluate(()=>document.getElementById('checksfold')?.open),false,'what to check next opens shut');
  assert.match(await checks.locator('summary').innerText(),/What to check next/);
  await checks.locator('summary').click();
  await page.waitForTimeout(40);
  assert.match(await checks.innerText(),/7 of 8 orders have a full visit history/);
  assert.match(await checks.innerText(),/Pending journey \(1\)/);
  assert.equal(await checks.locator('[data-check]').count(),0,'no drill-down, because there is no recommendation');
  assert.equal(/more orders than it/.test(await checks.innerText()),false,'and no channel is named either way');
  assert.equal(await page.locator('.attr-lanes').count(),0,'the lanes card is gone, its medians stay in the callouts');
  // The flow is folded away behind the heatmap + checks.
  const fold=page.locator('#flowfold');
  assert.equal(await fold.count(),1,'the flow is present, folded');
  assert.equal(await page.evaluate(()=>document.getElementById('flowfold').open),false,'and it opens shut');
  assert.equal(await page.locator('.attr-flowmap').isVisible(),false,'nothing of the flow is on screen until it is opened');
  await fold.locator('summary').click();
  await page.waitForTimeout(80);
  assert.equal(await page.locator('.attr-flowmap').isVisible(),true,'pressing the summary opens it');
  // Every one of the 7 complete journeys runs Meta -> Redo SMS -> Google, so the whole flow is
  // one ribbon: Meta started it, Google closed it. A count that is not 7 means the map is
  // counting visits, or ineligible orders, rather than journeys.
  const ribbon=page.locator('.attr-ribbon');
  assert.equal(await ribbon.count(),1);
  assert.match(await ribbon.first().getAttribute('data-start'),/^Meta Ads$/);
  assert.match(await ribbon.first().getAttribute('data-close'),/^Google Ads$/);
  assert.deepEqual(await page.locator('.attr-flowmap .attr-node-label').allTextContents(),['Meta Ads','Google Ads'],'one node a side');
  assert.deepEqual(await page.locator('.attr-flowmap .attr-node-count').allTextContents(),['7','7']);
  assert.match(await fold.innerText(),/7 of 8 orders have a full visit history/);
  assert.ok(!(await page.locator('.attr-map-card').first().innerText()).includes('Straight bands'),'the explainer sentence is gone');
  // The picture is drawn at the size it asks for. `.attr-node` already belonged to the journey
  // dialog's 44px round step markers, and CSS width/height beat an SVG element's own
  // attributes, so every node in the flow came out 44x44 whatever the data said; and a
  // 1000-unit box at width:100% inflated the whole drawing on a wide screen.
  const sizing=await page.evaluate(()=>{
    const svg=document.querySelector('.attr-flowmap');
    const node=svg.querySelector('rect[height]');
    return {
      drawn:svg.getBoundingClientRect().width,
      asked:Number(svg.getAttribute('width')),
      height:Number(svg.getAttribute('height')),
      nodeAttr:Number(node.getAttribute('width')),
      nodeDrawn:node.getBoundingClientRect().width,
    };
  });
  assert.equal(sizing.drawn,sizing.asked,'the flow is drawn at the width it asked for, not stretched');
  assert.ok(sizing.height<=560,`and its height is capped (${sizing.height})`);
  assert.equal(sizing.nodeDrawn,sizing.nodeAttr,'a node is its own width, not a class collision\'s 44px');
  // And it is not scaled the other way either. The layout has a 560px floor, so on a phone the
  // card is narrower than the drawing: the box must SCROLL rather than shrink a 13px node.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);   // the redraw is debounced
  const narrow=await page.evaluate(()=>{
    const svg=document.querySelector('.attr-flowmap');
    const node=svg.querySelector('rect[height]');
    const box=document.getElementById('flowbox');
    return {
      drawn:svg.getBoundingClientRect().width,
      asked:Number(svg.getAttribute('width')),
      nodeAttr:Number(node.getAttribute('width')),
      nodeDrawn:node.getBoundingClientRect().width,
      boxWidth:box.clientWidth,
      scrolls:box.scrollWidth>box.clientWidth+1,
      overflowX:getComputedStyle(box).overflowX,
    };
  });
  assert.ok(narrow.boxWidth<narrow.asked,`the phone card is narrower than the drawing (${narrow.boxWidth} < ${narrow.asked})`);
  assert.equal(narrow.drawn,narrow.asked,'the flow keeps its own width on a phone, it is not shrunk to fit');
  assert.equal(narrow.nodeDrawn,narrow.nodeAttr,'and a node is still its declared width on a phone');
  assert.equal(narrow.overflowX,'auto');
  assert.ok(narrow.scrolls,'the flow box scrolls sideways instead');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'and the page itself does not overflow');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(250);
  // Time to order survives the lanes card as the two callouts: each median is still measured
  // from the channel LAST being seen, which is what makes Google the quickest and Meta slowest.
  const kpis=await page.locator('.attr-journey-kpis').innerText();
  assert.match(kpis,/FIRST VISIT TO ORDER[\s\S]*4\.0 days/);
  assert.match(kpis,/LAST VISIT TO ORDER[\s\S]*1\.0 days/);
  assert.match(kpis,/QUICKEST TO CLOSE[\s\S]*Google Ads/);
  assert.match(kpis,/SLOWEST TO CLOSE[\s\S]*Meta Ads/);
  // The grid fits: a row label is a fixed column that truncates instead of spilling over the
  // first number, and no column header is clipped. Blake's screenshot had "Meta Social —
  // Unspecified" sitting on its own count and a header reading "Unspecifie".
  const grid=await page.evaluate(()=>{
    const table=document.querySelector('.attr-matrix');
    const heads=[...table.querySelectorAll('thead th')];
    const names=[...table.querySelectorAll('.attr-rowname>span')];
    // The MATRIX's own head: since 2026-12-08 the first .attr-map-card on the tab is the checks
    // card, so a document-wide selector here would measure the wrong one.
    const head=table.closest('.attr-map-card').querySelector(':scope>.bcn-card-body>.attr-view-head');
    return {
      clipped:heads.filter(h=>h.scrollWidth>h.clientWidth+1).map(h=>h.textContent.trim()),
      spilled:names.filter(s=>s.getBoundingClientRect().right>s.closest('th').getBoundingClientRect().right+1)
        .map(s=>s.textContent),
      truncates:names.every(s=>getComputedStyle(s).textOverflow==='ellipsis'),
      labelWidth:table.querySelector('.attr-rowname').getBoundingClientRect().width,
      centred:getComputedStyle(head).justifyContent,
      title:head.querySelector('strong').textContent,
      lead:head.textContent.trim(),
    };
  });
  assert.deepEqual(grid.clipped,[],'no column header is cut off');
  assert.deepEqual(grid.spilled,[],'no row label spills over the first number');
  assert.equal(grid.truncates,true,'a long channel name truncates');
  assert.ok(grid.labelWidth<=170,`the label is capped, whatever the table does with the cell (${grid.labelWidth}px)`);
  assert.equal(grid.centred,'center','the card title is centred');
  assert.equal(grid.title,'Channel handoffs','and short');
  assert.equal(grid.lead,'Channel handoffs','with no explainer sentence after it');
  // The matrix is the same 7 orders, and a cell opens them.
  assert.equal(await page.locator('.attr-matrix tbody td.attr-cell button').innerText(),'7');
  await page.locator('.attr-matrix tbody td.attr-cell button').click();
  await page.waitForSelector('#path-detail[open]');
  assert.match(await page.locator('#path-title').innerText(),/Meta Ads started · Google Ads closed/);
  assert.match(await page.locator('#path-content').innerText(),/7 orders/);
  assert.ok(await page.locator('#path-detail [data-order]').count()>0,'and the orders themselves');
  await page.locator('#path-detail [data-close]').click();
  // Handoffs only keeps the cross-channel journeys; with no same-channel ones it keeps all 7.
  await page.locator('#flowmode [data-mode="cross"]').click();
  assert.equal(await page.locator('.attr-ribbon').count(),1);
  await page.locator('#flowmode [data-mode="all"]').click();
  // Depth: three channels on every complete journey, and the money rides with it.
  const depth=await page.locator('.attr-depth tbody').innerText();
  assert.match(depth,/^1\s+0/m,'no single-channel journeys in this fixture');
  assert.match(depth,/^3\s+7\s+\$700/m);
  if(process.env.SILO_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SILO_SCREENSHOT_DIR,'attribution-overview.png'),fullPage:true});
  // Overview is a TAB, not a block that happens to be on screen first: leaving it puts it away,
  // and its own button brings it back with the others put away.
  await page.locator('#channels-tab').click();
  assert.equal(await page.locator('#v-overview').isVisible(),false,'leaving Overview puts it away');
  await page.locator('#overview-tab').click();
  assert.equal(await page.locator('#v-overview').isVisible(),true);
  assert.equal(await page.locator('#v-channels').isVisible(),false);

  // ---- Channels --------------------------------------------------------------------------
  await page.locator('#channels-tab').click();
  await page.waitForSelector('.attr-channels');
  // 2026-12-07 streamline: one table each, and nothing explaining itself. Channels carries the
  // KPIs, the strongest finding as ONE line, and the one channel table.
  assert.equal(await page.locator('#spend').innerText(),'$362.50');assert.match(await page.locator('#roas').innerText(),/^2\.3x$/);
  assert.ok(await page.locator('.attr-scorecard').isVisible());
  assert.equal(await page.locator('#tieout').innerText(),'\u2713 Matches Shopify \u00b7 1/1 days');
  // The duplicate surfaces are gone, not hidden: a second channel table, a second path design,
  // a second copy of the multi-channel figure, the model lab and the whole explainer.
  for(const dead of ['#trust','#overview-tables','#channels','.attr-together','.attr-pairs','.attr-path-spotlight','.attr-journey-path','#compare-models','#decay-days','#proof'])
   assert.equal(await page.locator(dead).count(),0,dead+' is gone');
  const meta=page.locator('.attr-scorecard tbody tr',{hasText:'Meta Ads'});
  assert.match(await meta.innerText(),/\$300\s+\$0\s+0\.0x\s+0%\s+7\s+0\s+0/);
  // The same row under shared credit: one toggle, same table, no second card.
  await page.locator('#credit [data-credit="shared"]').click();
  assert.match(await page.locator('.attr-scorecard thead').innerText(),/Shared sales/);
  assert.match(await meta.innerText(),/\$300\s+\$233\s+0\.8x\s+28%\s+7\s+0\s+0/);
  await page.locator('#credit [data-credit="last"]').click();
  assert.match(await page.locator('.attr-scorecard thead').innerText(),/Last-click sales/);
  assert.match(await page.locator('.attr-scorecard tbody tr',{hasText:'Redo SMS'}).innerText(),/sending cost/);
  // The three finding cards became ONE line. The strongest one is still the one shown.
  assert.match(await page.locator('#lead').innerText(),/Meta Ads starts more sales than it gets credit for/);
  await page.locator('[data-support="0"]').click();assert.match(await page.locator('#path-title').innerText(),/Meta Ads starts/);await page.keyboard.press('Escape');
  // Journeys: one ranked list of paths, each row opening its orders, each order its journey.
  await page.locator('#journeys-tab').click();
  assert.match(await page.locator('.attr-journeys').innerText(),/88% of orders touched more than one channel/);
  assert.match(await page.locator('.attr-journeys').innerText(),/7 of 8 orders have a full visit history/);
  const topPath=page.locator('.attr-paths tbody tr').first();
  assert.match(await topPath.innerText(),/Meta Ads[\s\S]*Redo SMS[\s\S]*Google Ads[\s\S]*Purchase/);
  assert.match(await topPath.innerText(),/7\s+\$700/);
  assert.equal(await topPath.locator('.attr-flow-node').count(),4,'three channel steps plus Purchase');
  for(const sel of ['.attr-scorecard tbody tr','.attr-paths tbody tr'])assert.ok(await page.locator(`${sel} .attr-logo`).count()>0,sel+' has logos');
  if(process.env.SILO_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SILO_SCREENSHOT_DIR,'attribution-journeys.png'),fullPage:true});
  await topPath.click();await page.locator('#path-detail [data-order]').first().click();await page.waitForSelector('#journey[open]');assert.match(await page.locator('#flow').innerText(),/Meta Ads/);
  // The journey is simply there; it is no longer folded again inside the dialog that opened it.
  assert.equal(await page.locator('#journey details').count(),0);
  await page.locator('#close').click();await page.keyboard.press('Escape');
  await page.locator('#channels-tab').click();
  // A channel opens Journeys filtered to every order it appears in, not only the ones it was credited.
  await meta.locator('[data-channel]').click();assert.equal(await page.locator('#v-orders').isVisible(),true);assert.equal(await page.locator('#v-channels').isVisible(),false);assert.equal(await page.locator('#v-journeys').isVisible(),false);
  assert.match(await page.locator('#count').innerText(),/^7 orders where Meta Ads appears/);
  await page.locator('#role').selectOption('credited');assert.match(await page.locator('#count').innerText(),/^0 orders/);
  await page.locator('#role').selectOption('started');assert.match(await page.locator('#count').innerText(),/^7 orders where Meta Ads started/);
  await page.locator('#channels-tab').click();
  // Scroll the Channels body so sticky chrome engages, then open the Shopify
  // tie-out — tabs alone used to stick over #tieout (cycle-1 P2).
  await page.locator('#overview .attr-scorecard').evaluate(el=>el.scrollIntoView({block:'end'}));
  await page.waitForTimeout(40);
  assert.equal(await page.evaluate(()=>{
    const tie=document.getElementById('tieout').getBoundingClientRect();
    const tabs=document.querySelector('.attr-view-tabs').getBoundingClientRect();
    return tie.bottom<=tabs.top+1;
  }),true,'sticky chrome keeps #tieout above the tab bar after scroll');
  // The day-by-day tie-out is behind the pill, asked for rather than carried; and the two columns
  // that were always exactly zero are gone with it.
  await page.locator('#tieout').click({force:false});await page.waitForSelector('#tieout-detail[open]');
  assert.equal(await page.locator('#tieout-detail thead th').count(),3);
  assert.match(await page.locator('#daily').innerText(),/2026-09-30/);
  await page.locator('#tieout-detail [data-close]').click();
  for(const theme of ['light','dark']){
   await page.evaluate(t=>{document.documentElement.setAttribute('data-theme',t);(document.querySelector('#fixturebanner')||document.querySelector('.bcn-header-title').appendChild(Object.assign(document.createElement('span'),{id:'fixturebanner',className:'attr-coverage bcn-mono'}))).textContent='SYNTHETIC FIXTURE PREVIEW — no production data';document.querySelector('.silo-main').scrollTop=0;window.scrollTo(0,0);},theme);
   assert.equal(await page.locator('#v-orders').isVisible(),false);
   const output=process.env.SILO_SCREENSHOT_DIR;if(output){fs.mkdirSync(output,{recursive:true});await page.screenshot({path:path.join(output,`attribution-desktop-${theme}.png`),fullPage:true});}
  }
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(250);await page.evaluate(()=>{document.querySelector('.silo-main').scrollTop=0;window.scrollTo(0,0);});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));if(process.env.SILO_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SILO_SCREENSHOT_DIR,'attribution-mobile.png'),fullPage:true});
  // Dates, filters and coverage (2026-12-01 audit). The Period select and the hidden From/To are
  // gone: the shared calendar control carries both fields on screen all the time with the presets
  // as quick picks, and a change LOADS rather than putting up "Press Load report".
  await page.setViewportSize({width:1440,height:1050});await page.waitForTimeout(150);
  assert.equal(await page.locator('#period').count(),0,'no Period select left');
  assert.equal(await page.locator('#rangeCtl .sdr-range input[type=date]').count(),2,'both calendar fields are always on screen');
  assert.match(await page.locator('#coverage').innerText(),/^61 days available: Aug 1, 2026 – Sep 30, 2026\. Up to 31 days per report\.$/);
  // The calendar cannot offer a day the store has no data for.
  assert.deepEqual(await page.locator('#rangeCtl .sdr-range input[type=date]').first().evaluate(i=>[i.min,i.max]),['2026-08-01','2026-09-30']);
  // The credit window is a CONTROL, so it is in the filter bar with the other two things that
  // decide what the report covers, not folded inside an explainer that no longer exists.
  assert.equal(await page.locator('.attr-controls #window').count(),1);
  assert.equal(await page.locator('.attr-controls #window').inputValue(),'30');
  // A quick pick computes its dates and reloads on its own. This fixture holds ONE collected day,
  // so a 7-day period is one the loader refuses -- which is the point of the bounds and the
  // coverage line: the refusal now says which days exist instead of being the only way to find out.
  await page.locator('#rangeCtl .sdr-presets .bcn-btn',{hasText:'7d'}).click();
  await page.waitForFunction(()=>document.querySelector('#start').value==='2026-09-24');
  assert.equal(await page.locator('#rangeCtl .sdr-range input[type=date]').first().inputValue(),'2026-09-24');
  await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('backfilled'));
  // Back to the one day this fixture holds, slowly, so the loading state is observable: what it is
  // doing, how far it has got, and a skeleton where the tables will be. Before, a slow load left
  // the whole page below the filter bar blank behind one static "Loading…" line.
  await page.evaluate(()=>{window.slowRpc=500;});
  await setRange(page,'2026-09-30','2026-09-30');
  await page.waitForSelector('#loading:not([hidden])',{timeout:10000});
  assert.match(await page.locator('#loadingwhat').innerText(),/Reading your orders day by day/);
  assert.ok(await page.locator('#loading .attr-spinner').isVisible());
  assert.ok(await page.locator('#loading .attr-skeleton span').count()>0);
  assert.equal(await page.locator('#load').isDisabled(),true,'the bar says it is working');
  assert.match(await page.locator('#loadingcount').innerText(),/^0 of 1 day$/);
  if(process.env.SILO_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SILO_SCREENSHOT_DIR,'attribution-loading.png')});
  await page.evaluate(()=>{window.slowRpc=0;});
  await page.waitForSelector('.attr-scorecard',{timeout:20000});
  await page.waitForFunction(()=>document.querySelector('#loading').hidden,null,{timeout:20000});
  assert.equal(await page.locator('#load').isDisabled(),false);
  // Orders are rows now, not three big cards, and the row itself opens the journey.
  await page.locator('#orders-tab').click();
  // The channel filter set above is still on, and still filters -- rows did not lose that.
  assert.equal(await page.locator('.attr-order-table tbody tr').count(),7);
  await page.locator('#channel').selectOption('');await page.locator('#role').selectOption('any');
  // All 8 synthetic orders on ONE page: three big cards across fitted nine per screen and said
  // "Introduced / Credited / Purchased" on every one of them.
  assert.equal(await page.locator('.attr-order-table tbody tr').count(),8);
  assert.equal(await page.locator('.attr-order-card').count(),0,'the order cards are gone');
  assert.ok(await page.locator('.attr-order-table tbody tr .attr-logo').count()>0,'rows keep the platform logos');
  if(process.env.SILO_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SILO_SCREENSHOT_DIR,'attribution-orders.png'),fullPage:true});
  await page.locator('.attr-order-table tbody tr').first().click();await page.waitForSelector('#journey[open]');
  assert.match(await page.locator('#flow').innerText(),/Google Ads|Meta Ads/);
  await page.locator('#close').click();await page.keyboard.press('Escape');
  await page.locator('#channels-tab').click();
  await page.evaluate(()=>window.staleFixture=true);await page.locator('#load').click();await page.waitForFunction(()=>document.querySelector('#overview').textContent.includes('refreshed since'));assert.ok(await page.locator('.attr-scorecard').isVisible(),'stale journeys keep the scorecard');assert.equal(await page.locator('#spend').innerText(),'$362.50');assert.equal(await page.locator('#results').isVisible(),true);
  // Spend that does not cover the period is labelled known, and no return is computed from it.
  await page.evaluate(()=>{window.staleFixture=false;window.partialSpend=true;});await page.locator('#load').click();await page.waitForSelector('.attr-scorecard');
  assert.equal(await page.locator('#spend').innerText(),'$362.50 so far');assert.equal(await page.locator('#roas').innerText(),'—');assert.match(await page.locator('#spendnote').innerText(),/Still missing: Meta Ads, Google Ads[^.]*\. Return hidden until complete/);
  assert.match(await page.locator('.attr-scorecard tbody tr',{hasText:'Meta Ads'}).innerText(),/\$300 partial\s+\$0\s+—/);assert.match(await page.locator('.attr-scorecard tfoot').innerText(),/\$363 so far\s+\$825\s+—/);
  await page.evaluate(()=>{window.partialSpend=false;});
  // A non-admin cannot see the connection list, so spend cannot be confirmed complete: no return.
  await page.evaluate(()=>{window.nonAdmin=true;});await page.locator('#load').click();await page.waitForSelector('.attr-scorecard');
  assert.equal(await page.locator('#spend').innerText(),'$362.50 so far');assert.equal(await page.locator('#roas').innerText(),'—');
  assert.match(await page.locator('.attr-scorecard tbody tr',{hasText:'Meta Ads'}).innerText(),/\$300 unconfirmed\s+\$0\s+—/);
  await page.evaluate(()=>{window.nonAdmin=false;});
  // One journeys request cancelled at the 8s cap must not take the whole panel with it. Blake,
  // 2026-12-15: "Shared credit and journeys aren't available right now: canceling statement due
  // to statement timeout" -- one request of 35, and the other 34 were thrown away with it.
  await page.evaluate(()=>{window.spendFail=false;window.cancelJourneyOnce=true;});
  await page.locator('#load').click();
  // The load wipes #overview for its own spinner, so waiting on that first is what keeps the
  // assertions below off the render this click replaced.
  await page.waitForFunction(()=>/Matching customer journeys/.test(document.querySelector('#overview')?.textContent||''),null,{timeout:20000});
  await page.waitForFunction(()=>window.cancelJourneyOnce===false,null,{timeout:20000});
  await page.waitForFunction(()=>/88% of orders/.test(document.querySelector('.attr-journeys')?.textContent||''),null,{timeout:20000});
  assert.doesNotMatch(await page.locator('#overview').textContent(),/aren't available right now/,'the panel draws anyway');

  // Spend failing never blanks the attribution; it says spend is unavailable.
  await page.evaluate(()=>{window.staleFixture=false;window.spendFail=true;});await page.locator('#load').click();await page.waitForSelector('.attr-scorecard');
  assert.equal(await page.locator('#spend').innerText(),'Unavailable');assert.match(await page.locator('#spendnote').innerText(),/spend read refused/);assert.match(await page.locator('.attr-journeys').textContent(),/88% of orders/);
  // A period with orders whose journeys are ALL still pending has nothing to draw -- which is
  // exactly when the tracking gap is worth stating, rather than one generic line. (#1603 cycle 1.)
  await page.evaluate(()=>{window.allPending=true;});
  await page.locator('#load').click();
  await page.locator('#overview-tab').click();
  await page.waitForFunction(()=>/0 of 8 orders/.test(document.querySelector('#journeymap')?.textContent||''),null,{timeout:20000});
  // "What to check next" opens shut; open it before reading visible copy.
  assert.equal(await page.evaluate(()=>document.getElementById('checksfold')?.open),false,'pending-only checks card opens shut');
  await page.locator('.attr-checks summary').click();
  await page.waitForTimeout(40);
  const pending=await page.locator('#journeymap').innerText();
  assert.match(pending,/What to check next/);
  assert.match(pending,/0 of 8 orders have a full visit history/);
  assert.match(pending,/Biggest gap: Pending journey \(8\)/);
  assert.match(pending,/Shopify is still building these journeys/);
  assert.equal(await page.locator('.attr-flowmap').count(),0,'and no empty picture beside it');
  assert.equal(await page.locator('.attr-matrix').count(),0);
  await page.evaluate(()=>{window.allPending=false;});
  await page.locator('#load').click();
  await page.waitForFunction(()=>document.querySelector('.attr-matrix')!==null,null,{timeout:20000});
  await page.locator('#channels-tab').click();

  await page.evaluate(()=>{window.spendFail=false;window.emptyFixture=true;});await page.locator('#load').click();
  await page.waitForFunction(()=>/No identified channel journeys/.test(document.querySelector('.attr-journeys')?.textContent||''),null,{timeout:20000});
  assert.match(await page.locator('.attr-journeys').textContent(),/No identified channel journeys/);
  // A marketplace channel's own ad spend, with no hand-set link anywhere: the
  // platform is matched to the channel by the channel's own name, shows under
  // that name, and says so. A channel nothing answers to (Faire) never appears.
  await page.evaluate(()=>{window.emptyFixture=false;window.amazonFixture=true;});
  await page.locator('#load').click();await page.waitForSelector('.attr-scorecard');
  // "Where spend comes from" was a table inside the explainer. The one thing it said that the
  // table did not -- why a figure is what it is -- rides on the spend cell itself.
  const scorecard=await page.locator('.attr-scorecard').innerText();
  assert.match(scorecard,/Amazon/,'the marketplace channel carries its own ad spend');
  const amazon=page.locator('.attr-scorecard tbody tr',{hasText:'Amazon'});
  assert.match(await amazon.locator('[title]').first().getAttribute('title'),/Matched to this sales channel by name/,'the whole sentence is still there');
  // VISIBLE, not a tooltip: `title` reaches neither a touch screen nor a keyboard, and this
  // qualification changes what the figure means (review of #1572). innerText excludes
  // attributes, so matching it is the proof.
  assert.match(await amazon.innerText(),/matched by name/,'an inferred link is written out, not hovered for');
  assert.ok(await amazon.locator('.attr-cell-note').first().isVisible());
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(150);
  assert.match(await amazon.innerText(),/matched by name/,'and on a phone too');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.setViewportSize({width:1440,height:1050});await page.waitForTimeout(150);
  assert.ok(!/Faire/.test(scorecard),'a channel no ad platform answers to is not invented as a spend source');
  assert.equal(await page.locator('#spend').innerText(),'$402.50','Amazon spend joins the marketing total');

  // ---- A control's own data never delays the first paint (2026-12-11) ---------------------
  // The Category dropdown's probe shipped AWAITED BEFORE draw(), chunked over every order id in
  // the period at 400 a query: ~170 round trips in front of the first paint on a real 30-day
  // period. Nothing that only fills a control belongs in that path, and nothing in it may scale
  // with the number of rows. Both halves are pinned here because neither changes what the page
  // DRAWS, so no assertion about the drawing could have caught it.
  await page.evaluate(()=>{window.callLog.length=0;window.orderLineQueries.length=0;window.productTypeQueries.length=0;});
  await page.locator('#load').click();
  await page.waitForFunction(()=>!document.querySelector('#load').disabled,null,{timeout:20000});
  const probeLog=await page.evaluate(()=>window.callLog.slice());
  assert.ok(probeLog.includes('paint results'),'the report became visible');
  assert.deepEqual(await page.evaluate(()=>window.productTypeQueries.slice()),[],
    'a whole load reads the category list zero times (saw '+JSON.stringify(probeLog)+')');
  assert.deepEqual(await page.evaluate(()=>window.orderLineQueries.slice()),[],
    'and an idle product filter asks nothing of the order lines');
  // Opening the control is what reads its data, once, from the store's own order lines.
  const openCategory=()=>page.evaluate(()=>{
   const sel=document.querySelector('#category');
   sel.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
   sel.dispatchEvent(new FocusEvent('focus',{bubbles:false}));
  });
  await page.evaluate(()=>{window.lineFixture=true;});
  await openCategory();
  await page.waitForFunction(()=>window.productTypeQueries.length>0,null,{timeout:20000});
  // Opening it again reads nothing: the list belongs to the store, not to this press.
  await openCategory();await page.waitForTimeout(250);
  const typeQueries=await page.evaluate(()=>window.productTypeQueries.slice());
  assert.equal(typeQueries.length,1,'read once, not once per open');
  assert.deepEqual(await page.evaluate(()=>[...document.querySelector('#category').options].map(o=>o.value)),
    ['all','Hats','Tees'],'and the control offers exactly what the read returned');
  assert.ok(!/unnest\(array\[/.test(typeQueries[0]),'the list carries no order id list');
  // The list comes from the rows the filter MATCHES. Reading it from the catalogue is what
  // offered Blake "T-Shirt" when every line says "T-Shirts" (2026-12-15), so a filter he
  // picked from the control could not match and took 2.5s-8s to say so.
  assert.ok(/shopify_order_lines/.test(typeQueries[0]),'the list is the order lines\' own types');
  assert.ok(!/products_master/.test(typeQueries[0]),'never the catalogue, which disagrees with them');
  // And read as a loose index scan -- one probe per type -- not a distinct over every line
  // (2.6M rows, 8.4s, measured 2026-12-11).
  assert.ok(/with recursive walk/.test(typeQueries[0])&&!/select distinct/.test(typeQueries[0]),
    'read one type at a time through the index, not scanned');

  // ---- A category the control offers is a category the match reads (2026-12-15) -----------
  // Picking one must issue the shape that reads the LINES first, through
  // shopify_order_lines_co_conn_type_order_idx, and narrow by the period: period-first is one
  // index probe per order in the range, which is the timeout Blake photographed.
  await page.evaluate(()=>{window.orderLineQueries.length=0;});
  await page.evaluate(()=>{const c=document.querySelector('#category');c.value='Tees';c.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.waitForFunction(()=>window.orderLineQueries.length>0,null,{timeout:20000});
  await page.waitForFunction(()=>!document.querySelector('#load').disabled,null,{timeout:20000});
  const catQuery=(await page.evaluate(()=>window.orderLineQueries.slice()))[0];
  assert.ok(/lines as materialized/.test(catQuery),'the category is read from the lines side');
  assert.ok(catQuery.indexOf('lines as materialized')<catQuery.indexOf('matched as materialized'),
    'and the period narrows it, not the other way round');
  assert.ok(/product_type = 'Tees'/.test(catQuery),'with the value the control offered');
  assert.match(await page.locator('#scopechips').innerText(),/Category · Tees/,'and the chip says so');
  await page.evaluate(()=>{const c=document.querySelector('#category');c.value='all';c.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.waitForFunction(()=>!document.querySelector('#load').disabled,null,{timeout:20000});

  // ---- A refusal outlives the load that produced it (2026-12-11) --------------------------
  // refresh() clears #status when it finishes, so a notice parked there is wiped by its own
  // load a few seconds later -- leaving a filter filled in and nothing saying why it did
  // nothing. The scope chip row sits beside the filters and survives the load.
  await page.evaluate(()=>{window.amazonFixture=false;window.lineFixture=true;window.manyLines=true;window.orderLineQueries.length=0;});
  await page.evaluate(()=>{const p=document.querySelector('#product');p.value='tee';p.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.waitForFunction(()=>/too many orders/i.test(document.querySelector('#scopechips')?.innerText||''),null,{timeout:20000});
  await page.waitForFunction(()=>!document.querySelector('#load').disabled,null,{timeout:20000});
  await page.waitForFunction(()=>document.querySelector('#status').hidden,null,{timeout:20000});
  assert.match(await page.locator('#scopechips').innerText(),/too many orders/i,
    'the refusal is still on screen after the load that raised it finished');
  assert.match(await page.locator('#scopechips').innerText(),/tee/,'next to the filter it refused');
  // ONE query for the whole period, reading the period from the day ledger. Chunks of 400
  // order ids were 172 round trips on a real 30-day window (measured 2026-12-11).
  const matchQueries=await page.evaluate(()=>window.orderLineQueries.slice());
  assert.equal(matchQueries.length,1,'one match query per search, whatever the order count');
  assert.ok(/jsonb_array_elements\(d\.ledger\)/.test(matchQueries[0]),'the period is read in the query');
  assert.ok(!/unnest\(array\[/.test(matchQueries[0]),'so the browser sends no order id list');
  // And the report it could not scope is the full one, not an empty screen.
  assert.equal(await page.locator('#tieout').innerText(),'✓ Matches Shopify · 1/1 days');

  // ---- A range too wide to match says so instead of timing out (2026-12-11) ---------------
  // The match costs one index probe per order in the range: 71k orders ran 1.3-3.9s on a live
  // store, 336k took 40.5s, and `authenticated` is cut off at 8s. The query measures the range
  // from the day rows alone and gates the join on it, so this comes back at once -- with the
  // size, and with the one thing that fixes it.
  await page.evaluate(()=>{window.manyLines=false;window.widePeriod=true;window.orderLineQueries.length=0;});
  await page.evaluate(()=>{const p=document.querySelector('#product');p.value='tee wide';p.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.waitForFunction(()=>/shorten the date range/i.test(document.querySelector('#scopechips')?.innerText||''),null,{timeout:20000});
  await page.waitForFunction(()=>!document.querySelector('#load').disabled,null,{timeout:20000});
  const wide=await page.locator('#scopechips').innerText();
  assert.match(wide,/400,000/,'it names how many orders are in the range');
  assert.equal(/no matches|0 matches|matched too many/i.test(wide),false,
    'a skipped join is not reported as a filter that matched nothing');
  assert.equal(await page.locator('#tieout').innerText(),'✓ Matches Shopify · 1/1 days',
    'and the full report stays on screen');
  assert.equal((await page.evaluate(()=>window.orderLineQueries.slice())).length,1,'one query, not a retry loop');
  await page.evaluate(()=>{window.widePeriod=false;});

  // ---- An optional column never steals another column's rule (2026-12-11) -----------------
  // Both of this page's conditional columns -- "vs prior" when compare is on, "Product" when a
  // scope matches -- were inserted in front of rules written as nth-child, so turning either on
  // moved a width and an alignment onto the wrong cell and hid the wrong header on a phone.
  // Column rules are classes now; these are the assertions that keep them that way.
  await page.evaluate(()=>{window.manyLines=false;});
  await page.evaluate(()=>{const c=document.querySelector('#compare');c.value='prior';c.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.waitForFunction(()=>/vs prior/i.test(document.querySelector('.attr-scorecard thead')?.innerText||''),null,{timeout:20000});
  await page.waitForFunction(()=>!document.querySelector('#load').disabled,null,{timeout:20000});
  await page.locator('#orders-tab').click();
  await page.waitForSelector('.attr-order-table');
  assert.match(await page.locator('.attr-order-table thead').innerText(),/Product/,'a scoped report names the product it matched');
  const columns=await page.evaluate(()=>{
   const tables=[...document.querySelectorAll('table.bcn-table')].filter(t=>t.offsetParent&&t.querySelector('tbody tr'))
    .map(t=>({name:t.className,head:t.querySelectorAll('thead th').length,body:t.querySelector('tbody tr').children.length}));
   const at=sel=>{const el=document.querySelector(sel);return el?getComputedStyle(el).textAlign:null;};
   return {tables,share:at('.attr-scorecard td.attr-share-cell'),delta:at('.attr-scorecard tbody tr td.bcn-mono:nth-child(5)')};
  });
  assert.ok(columns.tables.length>=1,'a table with rows is on screen');
  for(const t of columns.tables)assert.equal(t.body,t.head,`header and body cells agree on ${t.name} (${t.head} vs ${t.body})`);
  // The share column's rule is the one an inserted column used to take.
  assert.equal(columns.share,'left','the share cell keeps its own alignment with vs prior in front of it');
  assert.equal(columns.delta,'right','and the inserted column did not inherit it');
  // On a phone the two columns hidden by class are still the assists and the journey
  // affordance, however many optional columns sit between them.
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(150);
  // WHICH columns, not how many: hiding the wrong header leaves the same count on both rows
  // while the body sits one column off its heading, which is how the nth-child rule read.
  const narrowCols=await page.evaluate(()=>{
   const t=document.querySelector('.attr-order-table');
   const shown=els=>[...els].map((el,i)=>el.offsetParent!==null?i:null).filter(i=>i!==null);
   return {heads:shown(t.querySelectorAll('thead th')),cells:shown(t.querySelector('tbody tr').children)};
  });
  assert.deepEqual(narrowCols.cells,narrowCols.heads,
    `a phone hides the same columns in the head and the body (headers ${narrowCols.heads} vs cells ${narrowCols.cells})`);
  await page.setViewportSize({width:1440,height:1050});await page.waitForTimeout(150);

  // ---- A product-scoped report shows no return on spend (2026-12-11) ----------------------
  // Spend is always the whole store's. Under a scope the sales are a slice, so sales / spend
  // is not a return -- the figure is withheld in the KPI, in the table's Return column, in the
  // total and in the prose, the same thing buildSummaryPrompt tells the model.
  await page.locator('#channels-tab').click();
  await page.waitForSelector('.attr-scorecard');
  assert.match(await page.locator('#tieout').innerText(),/Product scope/,'the report on screen is scoped');
  assert.equal(await page.locator('#roas').innerText(),'—','no return on spend under product scope');
  assert.match(await page.locator('#roasdelta').innerText(),/Not available under product scope/);
  const returns=await page.evaluate(()=>{
   const t=document.querySelector('.attr-scorecard');
   const col=[...t.querySelectorAll('thead th')].findIndex(th=>th.textContent.trim()==='Return');
   const cell=tr=>tr.children[col]?.textContent.trim();
   return {col,rows:[...t.querySelectorAll('tbody tr')].map(cell),total:cell(t.querySelector('tfoot tr')),
    prose:t.closest('.attr-view')?.innerText||''};
  });
  assert.ok(returns.col>0,'the Return column is still there');
  assert.ok(returns.rows.length>0,'and the table has rows');
  for(const v of returns.rows)assert.equal(v,'—','every Return cell is withheld under scope');
  assert.equal(returns.total,'—','including the total');
  assert.equal(/return \d/i.test(returns.prose),false,'and no finding narrates one either');
  // It comes back when the scope comes off.
  await page.evaluate(()=>{const p=document.querySelector('#product');p.value='';p.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.waitForFunction(()=>/Matches Shopify/.test(document.querySelector('#tieout')?.innerText||''),null,{timeout:20000});
  await page.waitForFunction(()=>!document.querySelector('#load').disabled,null,{timeout:20000});
  assert.match(await page.locator('#roas').innerText(),/x$/,'an unscoped report shows it again');

  assert.deepEqual(errors,[]);console.log('Attribution browser: four tabs, the Overview journey map, one channel table + credit toggle, path list, tie-out dialog, role filter, desktop/mobile, light/dark, stale/spend-failure/empty states, the discovery probe off the paint path, a refusal that outlives its load, a range too wide to match, conditional columns that steal no rules and no return on spend under product scope passed');
 }finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
