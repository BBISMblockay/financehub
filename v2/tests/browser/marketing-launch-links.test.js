/* The real Marketing Performance and Launch Workbench pages, with an isolated
 * Supabase fixture. Check the association written and both navigation paths. */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const R = createReporter('marketing-launch-links');

(async () => {
  const suite = await startSuite();
  try {
    const today = new Date().toISOString().slice(0, 10);
    const link = { id:'link-1', launch_id:'launch-1', company_entity_id:'test-company',
      link_type:'campaign', ref_table:'meta_ad_creatives', ref_id:'ad-1', ref_label:'Sonic video' };
    const tables = {
      marketing_kpis_daily: [{id:'kpi-1',company_entity_id:'test-company',platform:'meta_ads',day_date:today,campaign_id:'campaign-1',campaign_name:'Sonic campaign',spend:100,impressions:1000,clicks:20,conversions:2,conversion_value:200}], v_marketing_mer_daily: [], facebook_page_insights_daily: [],
      instagram_media_insights: [{company_entity_id:'test-company',media_id:'m1',media_type:'IMAGE',caption:'Sonic reel',permalink:'https://instagram.com/p/x',posted_at:today,views:900,reach:700,likes:30,comments:4,shares:2,saved:1}],
      instagram_account_profile: [{company_entity_id:'test-company',ig_user_id:'ig1',username:'demoshop',name:'Demo Shop',biography:'bio',followers_count:1234,media_count:56,views_window:4321,accounts_engaged_window:77,total_interactions_window:88,window_start:today,window_end:today}],
      instagram_account_insights_daily: [{id:'iga-1',company_entity_id:'test-company',day_date:today,reach:900}],
      facebook_page_posts: [{company_entity_id:'test-company',post_id:'p1_1',message:'Opening day',permalink:'https://facebook.com/p1_1',posted_at:today,likes:7,comments:2,shares:1}],
      redo_marketing_daily_v: [{company_entity_id:'test-company',kind:'campaign',redo_id:'redo-1',name:'Sonic email',channel:'EMAIL',day_date:today,sends:500,orders:4,revenue:190,revenue_currency:'USD'}],
      // The same Klaviyo campaign measured against two conversion metrics:
      // two rows on screen, one message, so ONE launch link covers both.
      klaviyo_message_performance_v: [
        {company_entity_id:'test-company',kind:'campaign',klaviyo_id:'kl-1',message_name:'Sonic Klaviyo email',parent_name:null,channel:'email',timeframe_start:today,timeframe_end:today,conversion_metric_id:'MET1',recipients:800,conversions:6,conversion_value:240},
        {company_entity_id:'test-company',kind:'campaign',klaviyo_id:'kl-1',message_name:'Sonic Klaviyo email',parent_name:null,channel:'email',timeframe_start:today,timeframe_end:today,conversion_metric_id:'MET2',recipients:800,conversions:2,conversion_value:60},
      ],
      meta_ad_performance_daily: [
        { id:'perf-1', company_entity_id:'test-company', day_date:today, ad_id:'ad-1', ad_name:'Sonic video', campaign_name:'Sonic', spend:100, impressions:1000, clicks:20, conversions:2, conversion_value:200 },
        { id:'perf-2', company_entity_id:'test-company', day_date:today, ad_id:'ad-2', ad_name:'Other ad', campaign_name:'Other', spend:50, impressions:500, clicks:10, conversions:1, conversion_value:60 },
      ],
      meta_ad_creatives: [
        { company_entity_id:'test-company', ad_id:'ad-1', ad_name:'Sonic video', effective_status:'ACTIVE' },
        { company_entity_id:'test-company', ad_id:'ad-2', ad_name:'Other ad', effective_status:'ACTIVE' },
      ],
      launch_calendar: [
        { id:'launch-1', company_entity_id:'test-company', title:'Sonic launch', launch_date:today, status:'planned', launch_readiness:'not_reviewed' },
        { id:'other-company-launch', company_entity_id:'other-company', title:'Private launch', launch_date:today },
      ],
      launch_system_links: [], launch_channel_items: [
        {id:'init-meta',launch_id:'launch-1',company_entity_id:'test-company',channel:'meta',item_title:'Paid launch push',scheduled_date:today},
        {id:'init-email',launch_id:'launch-1',company_entity_id:'test-company',channel:'email',item_title:'Launch email',scheduled_date:today},
        {id:'init-other-company',launch_id:'other-company-launch',company_entity_id:'other-company',channel:'meta',item_title:'Private initiative',scheduled_date:today},
      ], launch_tasks: [], launch_assets: [],
      launch_comments: [], launch_product_readiness: [], product_tracker: [], profiles: [],
    };
    const ready = () => /\d[\d,]* rows/.test(document.getElementById('statusText')?.textContent || '');
    const page = await suite.open('/v2/marketing-overview.html', tables, { ready });
    await page.click('[data-tab="creatives"]');
    R.ok('creative has Link control', await page.locator('[data-link-source="meta_ad_creatives"][data-link-id="ad-1"]').count() === 1);
    await page.click('[data-link-source="meta_ad_creatives"][data-link-id="ad-1"]');
    R.has(await page.textContent('#creativeLaunchSelect'), 'Sonic launch');
    R.not(await page.textContent('#creativeLaunchSelect'), 'Private launch');
    R.has(await page.textContent('#creativeInitiativeSelect'),'Paid launch push');
    R.not(await page.textContent('#creativeInitiativeSelect'),'Private initiative');
    R.eq(await page.locator('#creativeInitiativeSelect option').nth(1).getAttribute('value'),'init-meta','matching channel first');
    await page.selectOption('#creativeInitiativeSelect','init-meta');
    await page.click('#creativeLaunchSave');
    await page.waitForFunction(() => !document.getElementById('creativeLaunchDialog').open);
    const writes = await page.evaluate(() => window.__QUERIES__.filter(q => q.table === 'launch_system_links' && q._op === 'insert').map(q => q.rows));
    R.eq(writes.length, 1, 'one link written');
    R.eq(writes[0].company_entity_id, 'test-company', 'company scoped');
    R.eq(writes[0].ref_table, 'meta_ad_creatives', 'exact source');
    R.eq(writes[0].ref_id, 'ad-1', 'exact ad id');
    R.eq(writes[0].launch_id, 'launch-1', 'selected launch');
    R.eq(writes[0].channel_item_id,'init-meta','exact initiative attached');
    R.has(await page.locator('#creativeBody').innerText(), 'Sonic launch');
    R.ok('creative links to launch drawer', (await page.locator('#creativeBody a[href*="launch=launch-1"]').count()) === 1);
    await page.click('[data-tab="campaigns"]');
    // The tab opens on the platform level since the Explorer fold: campaign
    // rows, and so their launch chips, are one drill in.
    await page.waitForFunction(() => document.querySelectorAll('#mxBody tr[data-idx]').length > 0);
    await page.locator('#mxBody tr[data-idx]', { hasText: 'Meta Ads' }).click();
    await page.click('[data-link-source="marketing_kpis_daily"][data-link-id="campaign-1"]');
    await page.selectOption('#creativeInitiativeSelect','init-meta');
    await page.click('#creativeLaunchSave');
    await page.waitForFunction(() => !document.getElementById('creativeLaunchDialog').open);
    await page.click('[data-tab="redo"]');
    R.has(await page.locator('#redoBody').innerText(),'Sonic email');
    await page.click('[data-link-source="redo_marketing_messages"][data-link-id="campaign:redo-1"]');
    R.eq(await page.locator('#creativeInitiativeSelect option').nth(1).getAttribute('value'),'init-email','email channel first');
    await page.selectOption('#creativeInitiativeSelect','init-email');
    await page.click('#creativeLaunchSave');
    await page.waitForFunction(() => !document.getElementById('creativeLaunchDialog').open);
    R.has(await page.locator('#redoBody').innerText(),'Sonic Klaviyo email');
    // A Klaviyo message links by its own identity (kind:klaviyo_id), not by the
    // measurement row, so both conversion-metric rows offer the same control.
    R.eq(await page.locator('#redoBody [data-link-source="klaviyo_messages"][data-link-id="campaign:kl-1"]').count(),2,
      'both metric rows of the Klaviyo message offer the same link');
    await page.locator('[data-link-source="klaviyo_messages"][data-link-id="campaign:kl-1"]').first().click();
    R.has(await page.textContent('#creativeLaunchTitle'),'Link message to launch');
    R.eq(await page.locator('#creativeInitiativeSelect option').nth(1).getAttribute('value'),'init-email','Klaviyo email channel first');
    await page.selectOption('#creativeInitiativeSelect','init-email');
    await page.click('#creativeLaunchSave');
    await page.waitForFunction(() => !document.getElementById('creativeLaunchDialog').open);
    const allWrites=await page.evaluate(()=>window.__QUERIES__.filter(q=>q.table==='launch_system_links'&&q._op==='insert').map(q=>q.rows));
    R.eq(allWrites.length,4,'four source associations written');
    R.eq(allWrites[3].ref_table,'klaviyo_messages','Klaviyo links to its own message table');
    R.eq(allWrites[3].ref_id,'campaign:kl-1','the MESSAGE identity, not the measurement row');
    R.eq(allWrites[3].ref_label,'Sonic Klaviyo email','the link carries the message name');
    R.eq(allWrites[3].company_entity_id,'test-company','Klaviyo link company scoped');
    R.eq(allWrites[3].channel_item_id,'init-email','Klaviyo linked to the email initiative');
    R.eq(allWrites[1].ref_id,'campaign-1','campaign ID retained');
    R.eq(allWrites[2].ref_id,'campaign:redo-1','Redo kind and ID retained');
    R.eq(allWrites[2].company_entity_id,'test-company','Redo link company scoped');
    R.eq(allWrites[2].channel_item_id,'init-email','Redo linked to email initiative');
    await page.close();

    tables.launch_system_links = [link,
      {id:'link-2',launch_id:'launch-1',company_entity_id:'test-company',channel_item_id:'init-meta',link_type:'campaign',ref_table:'marketing_kpis_daily',ref_id:'campaign-1',ref_label:'Sonic campaign'},
      {id:'link-3',launch_id:'launch-1',company_entity_id:'test-company',channel_item_id:'init-email',link_type:'campaign',ref_table:'redo_marketing_messages',ref_id:'campaign:redo-1',ref_label:'Sonic email'},
      {id:'link-4',launch_id:'launch-1',company_entity_id:'test-company',channel_item_id:'init-email',link_type:'campaign',ref_table:'klaviyo_messages',ref_id:'campaign:kl-1',ref_label:'Sonic Klaviyo email'},
    ];
    const launch = await suite.open('/v2/launch-calendar.html?launch=launch-1', tables, {
      ready: () => document.getElementById('page-status')?.textContent.includes('Ready.'),
    });
    await launch.waitForSelector('#lc2-summary');
    R.has(await launch.locator('#lc2-summary').innerText(), 'Linked marketing (4)');
    R.has(await launch.locator('#lc2-summary').innerText(),'Klaviyo message','the launch names the platform the link points at');
    R.has(await launch.locator('#lc2-summary').innerText(),'Initiative: Paid launch push');
    R.has(await launch.locator('#lc2-summary').innerText(),'Initiative: Launch email');
    R.has(await launch.locator('#lc2-summary').innerText(),'Launch only');
    R.ok('launch links to exact creative', (await launch.locator('#lc2-summary a[href*="ad=ad-1"]').count()) === 1);
    R.ok('launch links to exact campaign',(await launch.locator('#lc2-summary a[href*="campaign=campaign-1"]').count())===1);
    R.ok('launch links to exact Redo message',(await launch.locator('#lc2-summary a[href*="redo=campaign%3Aredo-1"]').count())===1);
    R.ok('launch links to exact Klaviyo message',(await launch.locator('#lc2-summary a[href*="klaviyo=campaign%3Akl-1"]').count())===1);
    await launch.close();

    const focused = await suite.open('/v2/marketing-overview.html?ad=ad-1', tables, { ready });
    R.ok('deep link opens Creatives tab', await focused.locator('[data-panel="creatives"]').isVisible());
    R.has(await focused.locator('#creativeBody').innerText(), 'Sonic video');
    R.not(await focused.locator('#creativeBody').innerText(), 'Other ad');
    await focused.click('[data-link-source="meta_ad_creatives"][data-link-id="ad-1"]');
    R.ok('same launch cannot be linked twice', await focused.locator('#creativeLaunchSave').isDisabled());
    await focused.click('#creativeLaunchCancel');
    await focused.click('#clearCreativeFocus');
    R.has(await focused.locator('#creativeBody').innerText(), 'Other ad');
    await focused.close();

    const focusedCampaign=await suite.open('/v2/marketing-overview.html?campaign=campaign-1',tables,{ready});
    R.ok('campaign deep link opens Campaigns',await focusedCampaign.locator('[data-panel="campaigns"]').isVisible());
    // A campaign in the address bar drills INTO that campaign (the Explorer
    // behaviour, which is the tab's behaviour since 2026-12-01), so its own
    // launch chip is one crumb up, on the campaign row itself.
    await focusedCampaign.waitForFunction(() => !!document.querySelector('#mxTrail'));
    R.has(await focusedCampaign.locator('#mxTrail').innerText(),'Sonic campaign');
    await focusedCampaign.locator('#mxTrail button', { hasText: 'Meta Ads' }).click();
    await focusedCampaign.click('[data-link-source="marketing_kpis_daily"][data-link-id="campaign-1"]');
    R.ok('campaign duplicate excluded',await focusedCampaign.locator('#creativeLaunchSave').isDisabled());
    await focusedCampaign.close();

    const focusedMessage=await suite.open('/v2/marketing-overview.html?redo=campaign%3Aredo-1',tables,{ready});
    R.ok('Redo deep link opens Email & SMS',await focusedMessage.locator('[data-panel="redo"]').isVisible());
    R.has(await focusedMessage.locator('#redoBody').innerText(),'Sonic email');
    await focusedMessage.click('[data-link-source="redo_marketing_messages"][data-link-id="campaign:redo-1"]');
    R.ok('Redo duplicate excluded',await focusedMessage.locator('#creativeLaunchSave').isDisabled());
    R.not(await focusedMessage.locator('#redoBody').innerText(),'Sonic Klaviyo email','a Redo focus shows no Klaviyo row');
    await focusedMessage.close();

    const focusedKlaviyo=await suite.open('/v2/marketing-overview.html?klaviyo=campaign%3Akl-1',tables,{ready});
    R.ok('Klaviyo deep link opens Email & SMS',await focusedKlaviyo.locator('[data-panel="redo"]').isVisible());
    R.has(await focusedKlaviyo.locator('#redoBody').innerText(),'Sonic Klaviyo email');
    R.not(await focusedKlaviyo.locator('#redoBody').innerText(),'Sonic email','the focus excludes the other vendor\'s message');
    await focusedKlaviyo.locator('[data-link-source="klaviyo_messages"][data-link-id="campaign:kl-1"]').first().click();
    R.ok('Klaviyo duplicate excluded',await focusedKlaviyo.locator('#creativeLaunchSave').isDisabled());
    await focusedKlaviyo.click('#creativeLaunchCancel');
    await focusedKlaviyo.click('#clearRedoFocus');
    R.has(await focusedKlaviyo.locator('#redoBody').innerText(),'Sonic email','Show all brings both vendors back');
    await focusedKlaviyo.close();

    // ── Unlink ──────────────────────────────────────────────────────────────
    // A link written by mistake is only visible on this page, so this is where
    // it has to come off. Confirm first, then ONE delete by row id -- never a
    // filter that could take the launch's other associations with it.
    const unlinking=await suite.open('/v2/marketing-overview.html',tables,{ready});
    await unlinking.click('[data-tab="redo"]');
    R.eq(await unlinking.locator('#redoBody [data-unlink-id="link-3"]').count(),1,'Redo row offers an unlink control');
    await unlinking.click('#redoBody [data-unlink-id="link-3"]');
    R.ok('unlink asks before it deletes',await unlinking.locator('#unlinkDialog').isVisible());
    R.has(await unlinking.textContent('#unlinkName'),'Sonic email','the confirm names what it removes');
    R.has(await unlinking.textContent('#unlinkDetail'),'Sonic launch','the confirm names the launch it comes off');
    await unlinking.click('#unlinkCancel');
    R.eq(await unlinking.evaluate(()=>window.__QUERIES__.filter(q=>q.table==='launch_system_links'&&q._op==='delete').length),0,'cancel writes nothing');
    R.has(await unlinking.locator('#redoBody').innerText(),'Sonic launch','cancel leaves the link in place');
    await unlinking.click('#redoBody [data-unlink-id="link-3"]');
    await unlinking.click('#unlinkConfirm');
    await unlinking.waitForFunction(()=>!document.getElementById('unlinkDialog').open);
    const deletes=await unlinking.evaluate(()=>window.__QUERIES__.filter(q=>q.table==='launch_system_links'&&q._op==='delete'));
    R.eq(deletes.length,1,'one delete, not a bulk clear');
    R.eq(JSON.stringify(deletes[0].filters),JSON.stringify([{op:'eq',col:'id',val:'link-3'}]),'deleted by row id alone');
    // Scoped to the Redo row: the Klaviyo message's own link must survive a
    // delete aimed at this one, which a whole-table check could not tell apart.
    R.not(await unlinking.locator('#redoBody tr',{hasText:'Sonic email'}).innerText(),'Sonic launch','the chip leaves the Redo row');
    R.has(await unlinking.locator('#redoBody tr',{hasText:'Sonic Klaviyo email'}).first().innerText(),'Sonic launch','the Klaviyo message keeps its own link');
    await unlinking.click('[data-tab="creatives"]');
    R.has(await unlinking.locator('#creativeBody').innerText(),'Sonic launch','the creative\'s own link is untouched');
    await unlinking.close();

    // ── Organic tab: the Instagram ACCOUNT and the Page's own posts ──────────
    // Added 2026-10-26. Before this, the tab showed posts with nothing naming
    // the account they belong to, and said nothing about what the Page
    // published -- the three gaps Meta's App Review rejected.
    const organic=await suite.open('/v2/marketing-overview.html',tables,{ready});
    await organic.click('[data-tab="organic"]');
    R.has(await organic.textContent('#igAccountMeta'),'@demoshop','the Instagram handle names the account above its posts');
    R.ok('account stats shown',await organic.locator('#igStats').isVisible());
    R.eq(await organic.textContent('#igFollowers'),'1,234','followers');
    R.eq(await organic.textContent('#igPosts'),'56','post count');
    R.eq(await organic.textContent('#igReach'),'900','ACCOUNT-level reach, not the sum of the posts\' reach');
    R.eq(await organic.textContent('#igViews'),'4,321','window total views');
    // A total_value metric is a total over a WINDOW; showing it without the
    // window it covers is wrong by however wide that window is.
    R.has(await organic.textContent('#igViewsSub'),today,'the window the total covers is shown with it');
    R.has(await organic.locator('#fbPostsBody').innerText(),'Opening day','the Page\'s own published post');
    R.ok('Page post links out',(await organic.locator('#fbPostsBody a[href="https://facebook.com/p1_1"]').count())===1);
    await organic.close();

    // The page merges BEFORE its migration is applied, so for that gap the
    // three tables do not exist. The Organic tab must still load and keep its
    // empty states rather than breaking.
    const preMigration=await suite.open('/v2/marketing-overview.html',tables,{
      ready,broken:['instagram_account_profile','instagram_account_insights_daily','facebook_page_posts'],
    });
    await preMigration.click('[data-tab="organic"]');
    R.ok('Organic tab still renders without the new tables',await preMigration.locator('[data-panel="organic"]').isVisible());
    R.ok('account stats stay hidden',await preMigration.locator('#igStats').isHidden());
    R.eq(await preMigration.textContent('#igAccountMeta'),'','no account header without the table');
    R.has(await preMigration.locator('#fbPostsBody').innerText(),'No Page posts yet','Page posts keep their empty state');
    // The card that existed before the migration is unaffected by its absence.
    R.has(await preMigration.locator('#organicBody').innerText(),'Sonic reel','the existing Instagram posts card still loads');
    await preMigration.close();

    tables.launch_system_links=[];
    const beforeMigration=await suite.open('/v2/marketing-overview.html',tables,{
      ready,missingColumns:{launch_system_links:['channel_item_id']},
    });
    await beforeMigration.click('[data-tab="creatives"]');
    await beforeMigration.click('[data-link-source="meta_ad_creatives"][data-link-id="ad-1"]');
    R.ok('initiative picker hidden until migration',await beforeMigration.locator('#creativeInitiativeSelect').isHidden());
    await beforeMigration.click('#creativeLaunchSave');
    await beforeMigration.waitForFunction(()=>!document.getElementById('creativeLaunchDialog').open);
    const oldWrite=await beforeMigration.evaluate(()=>window.__QUERIES__.filter(q=>q.table==='launch_system_links'&&q._op==='insert').at(-1).rows);
    R.ok('old schema gets launch-level link only',!Object.hasOwn(oldWrite,'channel_item_id'));
    await beforeMigration.close();

    // A workspace with no launches of its own (another company's do not
    // count) is not "already linked to every launch": it says there are none
    // yet and where to make one.
    const noLaunches=await suite.open('/v2/marketing-overview.html',{...tables,
      launch_calendar:tables.launch_calendar.filter(l=>l.company_entity_id!=='test-company')},{ready});
    await noLaunches.click('[data-tab="creatives"]');
    await noLaunches.click('[data-link-source="meta_ad_creatives"][data-link-id="ad-1"]');
    const emptyMsg=await noLaunches.textContent('#creativeLaunchError');
    R.has(emptyMsg,'no launches yet');
    R.not(emptyMsg,'already linked');
    R.eq(await noLaunches.locator('#creativeLaunchError a').getAttribute('href'),'/v2/launch-calendar.html','it links to where a launch is made');
    R.ok('nothing to save without a launch',await noLaunches.locator('#creativeLaunchSave').isDisabled());
    await noLaunches.close();
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
