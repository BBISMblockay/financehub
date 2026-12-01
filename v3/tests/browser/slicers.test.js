/* Dashboard slicers: a report declares parameters, the header supplies
 * them, one control drives every tile sharing a key.
 *
 * The injection cases go at the RUNTIME (setParamValues) rather than through
 * the inputs on purpose: input[type=number] already refuses "1 or 1=1", so
 * typing it would prove nothing about the substitution layer. */
'use strict';
const { startSuite } = require('../lib/harness');

let fails = 0, checks = 0;
const ok = (n, c, extra) => { checks++; if (c) console.log('  ok   ' + n); else { console.log('  FAIL ' + n + (extra ? '\n        ' + extra : '')); fails++; } };

const isoToday = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 } });
  const { BASE, ctx } = suite;
  const { page, errors } = await suite.newPage();

  const T = isoToday();

  // The stub DB resets per navigation unless asked to persist; this suite
  // seeds rows and then reloads, so it needs the DB to survive like a real
  // one would.
  await page.addInitScript(() => {
    try { sessionStorage.setItem('__PERSIST_FAKE_DB__', '1'); } catch {}
  });

  // The stub persists only on writes through its own query builder, so a
  // test that seeds rows directly has to write the snapshot itself.
  const seed = (fn) => page.evaluate((body) => {
    // eslint-disable-next-line no-new-func
    new Function('db', body)(window.__FAKE_DB__);
    sessionStorage.setItem('__FAKE_DB_STATE__', JSON.stringify({
      dashboards: window.__FAKE_DB__.dashboards,
      dashboard_widgets: window.__FAKE_DB__.dashboard_widgets,
      silo_chat_saved_reports: window.__FAKE_DB__.silo_chat_saved_reports,
    }));
  }, fn);

  // ── 1. A board with no parameters hides the slicer bar ───────────────
  await page.goto(`${BASE}/v3/dashboard.html?id=D1`);
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await seed(`db.dashboard_widgets.push({ id: 'W0', dashboard_id: 'D1', report_id: 'R1', query_index: 0,
      title: 'Plain', visual_type: 'table', visual_config: {}, layout: { x: 0, y: 0, w: 6, h: 4 }, sort_order: 0 });`);
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForTimeout(400);
  ok('unparameterised board hides the slicer bar',
    await page.locator('#slicerBar').isHidden());

  // ── 2. Parameterised widgets raise the bar, unioned by key ───────────
  await seed(`db.dashboard_widgets.length = 0;
    db.dashboard_widgets.push(
      { id: 'W1', dashboard_id: 'D1', report_id: 'P1', query_index: 0, title: 'KPIs',
        visual_type: 'table', visual_config: {}, layout: { x: 0, y: 0, w: 6, h: 4 }, sort_order: 0 },
      { id: 'W2', dashboard_id: 'D1', report_id: 'P2', query_index: 0, title: 'Channels',
        visual_type: 'table', visual_config: {}, layout: { x: 6, y: 0, w: 6, h: 4 }, sort_order: 1 });`);
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForTimeout(600);

  ok('parameterised board shows the slicer bar', await page.locator('#slicerBar').isVisible());

  const keys = await page.$$eval('#slicerFields [data-param]', (els) => els.map((e) => e.dataset.param));
  ok('one control per key, unioned across reports (grain once, not twice)',
    JSON.stringify(keys.sort()) === JSON.stringify(['grain', 'min_sales', 'report_date']),
    'got ' + JSON.stringify(keys));

  const grainOpts = await page.$$eval('#slicerFields [data-param="grain"] option', (o) => o.map((x) => x.value));
  ok('enum options are INTERSECTED so a pick cannot break a tile (no ytd)',
    JSON.stringify(grainOpts) === JSON.stringify(['day', 'week', 'month']),
    'got ' + JSON.stringify(grainOpts));

  // ── 3. First load already ran the resolved SQL ───────────────────────
  // Filtered by NAME throughout this file: these assertions count the SQL the
  // dashboard ran, and the chrome calls an RPC of its own on every page (the
  // notification bell's unread counts), which carries no `query`.
  let calls = await page.evaluate(() => window.__FAKE_DB__.rpcCalls.filter((c) => c.name === 'chat_run_readonly_query').map((c) => (c.args || {}).query));
  ok('first load substituted the date default into real SQL',
    calls.includes(`select metric, current_period from k(d => date '${T}', g => 'week')`),
    'got ' + JSON.stringify(calls));
  ok('no {{token}} ever reached the RPC',
    !calls.some((q) => /\{\{/.test(q)), 'got ' + JSON.stringify(calls));
  ok('two widgets on the same params cost two queries, not more', calls.length === 2,
    'got ' + calls.length);

  // ── 4. Moving a slicer re-runs only the affected widgets ─────────────
  await page.evaluate(() => { window.__FAKE_DB__.rpcCalls.length = 0; });
  await page.selectOption('#slicerFields [data-param="grain"]', 'day');
  await page.waitForTimeout(600);
  calls = await page.evaluate(() => window.__FAKE_DB__.rpcCalls.filter((c) => c.name === 'chat_run_readonly_query').map((c) => (c.args || {}).query));
  ok('changing grain re-ran BOTH widgets that declare it', calls.length === 2, 'got ' + calls.length);
  ok('grain change reached the RPC as a quoted literal',
    calls.includes(`select metric, current_period from k(d => date '${T}', g => 'day')`),
    'got ' + JSON.stringify(calls));
  ok('the tile redrew with the new grain’s rows',
    (await page.locator('.dw').first().innerText()).includes('net_sales@day'));

  await page.evaluate(() => { window.__FAKE_DB__.rpcCalls.length = 0; });
  await page.fill('#slicerFields [data-param="min_sales"]', '500');
  await page.locator('#slicerFields [data-param="min_sales"]').press('Enter');
  await page.waitForTimeout(600);
  calls = await page.evaluate(() => window.__FAKE_DB__.rpcCalls.filter((c) => c.name === 'chat_run_readonly_query').map((c) => (c.args || {}).query));
  ok('a key only one widget declares re-runs only that widget', calls.length === 1, 'got ' + calls.length);

  // ── 5. Validation happens in the RUNTIME, not just in the input ──────
  // input[type=number] already refuses "1 or 1=1", so typing it proves
  // nothing about the substitution layer. These go straight at the runtime,
  // which is what a hostile client (or a bad saved filter_state) would hit.
  for (const [label, value, expect] of [
    ['a non-numeric number param', '1 or 1=1', /must be a number/i],
    ['a quote-break in a number param', "0) union select 1 --", /must be a number/i],
    ['an undeclared enum value', 'DROP', /must be one of/i],
  ]) {
    await page.evaluate(() => { window.__FAKE_DB__.rpcCalls.length = 0; });
    const key = label.includes('enum') ? 'grain' : 'min_sales';
    await page.evaluate(([k, v]) => window.__siloDashboard.runtime.setParamValues({ [k]: v }), [key, value]);
    await page.waitForTimeout(400);
    calls = await page.evaluate(() => window.__FAKE_DB__.rpcCalls.filter((c) => c.name === 'chat_run_readonly_query').map((c) => (c.args || {}).query));
    ok(`${label} never reaches the RPC`, calls.length === 0, 'got ' + JSON.stringify(calls));
    const body = await page.locator('.dw').allInnerTexts();
    ok(`${label} shows the reason on the tile`, expect.test(body.join(' ')),
      'got ' + body.join(' | ').slice(0, 160));
    // Put it back so the next case starts from a working board.
    await page.evaluate(([k, v]) => window.__siloDashboard.runtime.setParamValues({ [k]: v }),
      [key, key === 'grain' ? 'week' : '0']);
    await page.waitForTimeout(300);
  }
  await page.evaluate(() => window.__siloDashboard.runtime.setParamValues({ grain: 'week', min_sales: '0' }));
  await page.waitForTimeout(300);

  // ── 6. Reset returns to the saved position ───────────────────────────
  await page.selectOption('#slicerFields [data-param="grain"]', 'day');
  await page.waitForTimeout(400);
  await page.click('#btnResetFilters');
  await page.waitForTimeout(600);
  const resetGrain = await page.inputValue('#slicerFields [data-param="grain"]');
  ok('Reset restores the declared defaults', resetGrain === 'week', 'got ' + resetGrain);

  // ── 7. Date presets store the TOKEN, not the resolved date ───────────
  await page.evaluate(() => { window.__FAKE_DB__.rpcCalls.length = 0; });
  await page.selectOption('#slicerFields [data-param="report_date"]', 'today-7d');
  await page.waitForTimeout(600);
  const stored = await page.evaluate(() => window.__siloDashboard.runtime.getParamValues().report_date);
  ok('a relative preset is stored as a token, so the board keeps rolling',
    stored === 'today-7d', 'got ' + stored);
  const d7 = new Date(); d7.setDate(d7.getDate() - 7);
  const p = (n) => String(n).padStart(2, '0');
  const want = `${d7.getFullYear()}-${p(d7.getMonth() + 1)}-${p(d7.getDate())}`;
  calls = await page.evaluate(() => window.__FAKE_DB__.rpcCalls.filter((c) => c.name === 'chat_run_readonly_query').map((c) => (c.args || {}).query));
  ok('…but the RPC got the resolved date',
    calls.some((q) => q.includes(`date '${want}'`)), 'got ' + JSON.stringify(calls));
  ok('the resolved date is shown next to the control',
    (await page.locator('#slicerBar').innerText()).includes(want));

  // A prior-period boundary is a real option in the real control, and it
  // stores the token like any other preset. This is what a scheduled
  // "prior month" CSV is built on: if the dropdown resolved it to a date
  // here, the schedule would be frozen on the month it was created in.
  await page.evaluate(() => { window.__FAKE_DB__.rpcCalls.length = 0; });
  await page.selectOption('#slicerFields [data-param="report_date"]', 'prior_month_start');
  await page.waitForTimeout(600);
  const priorStored = await page.evaluate(() => window.__siloDashboard.runtime.getParamValues().report_date);
  ok('a prior-period preset is offered and stored as a token',
    priorStored === 'prior_month_start', 'got ' + priorStored);
  const pm = new Date();
  const wantPrior = `${pm.getMonth() === 0 ? pm.getFullYear() - 1 : pm.getFullYear()}-${
    p(pm.getMonth() === 0 ? 12 : pm.getMonth())}-01`;
  calls = await page.evaluate(() => window.__FAKE_DB__.rpcCalls.filter((c) => c.name === 'chat_run_readonly_query').map((c) => (c.args || {}).query));
  ok('…and the RPC got the first day of last month',
    calls.some((q) => q.includes(`date '${wantPrior}'`)), 'wanted ' + wantPrior + ', got ' + JSON.stringify(calls));

  // ── 8. Saving persists filter_state; a viewer's change does not ──────
  await page.goto(`${BASE}/v3/dashboard.html?id=D1&edit=1`);
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await seed(`db.dashboard_widgets.length = 0;
    db.dashboard_widgets.push(
      { id: 'W1', dashboard_id: 'D1', report_id: 'P1', query_index: 0, title: 'KPIs',
        visual_type: 'table', visual_config: {}, layout: { x: 0, y: 0, w: 6, h: 4 }, sort_order: 0 });`);
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard && window.__siloDashboard.builder, { timeout: 10000 });
  await page.waitForTimeout(500);
  await page.selectOption('#slicerFields [data-param="grain"]', 'month');
  await page.waitForTimeout(500);
  ok('a slicer change in edit mode marks the dashboard dirty',
    await page.evaluate(() => window.__siloDashboard.builder.isDirty()));
  await page.click('#btnSave');
  await page.waitForTimeout(700);
  const saved = await page.evaluate(() =>
    (window.__FAKE_DB__.dashboards.find((d) => d.id === 'D1') || {}).filter_state);
  ok('Save writes filter_state', saved && saved.grain === 'month',
    'got ' + JSON.stringify(saved));
  ok('filter_state stores only DECLARED keys',
    saved && Object.keys(saved).every((k) => ['grain', 'report_date', 'min_sales'].includes(k)),
    'got ' + JSON.stringify(saved));

  // ── The filter bar collapses ────────────────────────────────────────
  // A board with seven filters spent ~230px restating itself: two rows of
  // controls, then a chip for each one underneath.
  console.log('\n── the filter bar collapses ──');

  await seed(`
    db.silo_chat_saved_reports.push({
      id: 'BIG', title: 'Sales Explorer', question: null, description: null,
      source: 'manual', company_entity_id: 'C1', visibility: 'company',
      created_by: 'U1', created_by_name: 'Blake', created_at: '2026-09-05T00:00:00Z',
      parameters: [
        { key: 'date_from', type: 'date', label: 'From', default: '2026-01-01' },
        { key: 'date_to', type: 'date', label: 'To', default: '2026-09-08' },
        { key: 'store', type: 'text', label: 'Store', default: 'all' },
        { key: 'store_group', type: 'enum', label: 'Store group', options: ['all','retail'], default: 'all' },
        { key: 'mlb_rule', type: 'enum', label: 'MLB', options: ['all','mlb'], default: 'all' },
        { key: 'product_type', type: 'text', label: 'Product type', default: 'all' },
        { key: 'name_contains', type: 'text', label: 'Name contains', default: 'all' },
        { key: 'demand_rate', type: 'enum', label: 'Demand rate', options: ['recent_3m','recent_12m'], default: 'recent_3m' },
      ],
      queries_run: ['select a from s where d between {{date_from}} and {{date_to}} and st = {{store}} and g = {{store_group}} and m = {{mlb_rule}} and pt = {{product_type}} and n = {{name_contains}} and dr = {{demand_rate}}'],
    });
    db.dashboard_widgets.length = 0;
    db.dashboard_widgets.push({ id: 'BW', dashboard_id: 'D1', report_id: 'BIG', query_index: 0,
      title: 'Explorer', visual_type: 'table', visual_config: {},
      layout: { x: 0, y: 0, w: 12, h: 6 }, sort_order: 0 });`);
  await page.evaluate(() => { try { localStorage.removeItem('silo.v3.filters.collapsed'); } catch (e) {} });
  await page.goto(`${BASE}/v3/dashboard.html?id=D1`);
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForTimeout(900);

  const canvasTop = () => page.evaluate(() =>
    Math.round(document.getElementById('canvas').getBoundingClientRect().top));

  ok('the start/end pair counts as ONE range control, so the label matches what opens',
    (await page.textContent('#filterCount')) === '(7)', await page.textContent('#filterCount'));
  ok('a bar this size starts collapsed', await page.isHidden('#slicerFields'));
  // The chips are the whole reason collapsing is honest: they carry the
  // applied values, the resolved dates and the tile reach. A collapsed bar
  // that dropped them would be smaller and would stop saying what is applied.
  ok('...but the applied values are still on screen', await page.isVisible('#filterChips'));
  ok('...including the resolved date range',
    (await page.textContent('#filterChips')).includes('2026-01-01'));

  const collapsedTop = await canvasTop();
  await page.click('#btnFilters');
  await page.waitForTimeout(350);
  const expandedTop = await canvasTop();

  ok('expanding reveals the controls', await page.isVisible('#slicerFields'));
  // This is the assertion that matters. `.v3-slicer-fields` sets
  // `display: flex`, an author declaration that beats the UA's
  // `[hidden] { display: none }` -- so the first cut of this flipped .hidden
  // and aria-expanded, looked correct in the DOM, and moved the canvas by
  // FOUR pixels. Assert the space, not the attribute.
  ok('...and collapsing genuinely reclaims the space, not just the attribute',
    expandedTop - collapsedTop > 100, `collapsed ${collapsedTop}px, expanded ${expandedTop}px`);
  ok('the toggle states which way it is', (await page.getAttribute('#btnFilters', 'aria-expanded')) === 'true');

  await page.click('#btnFilters');
  await page.waitForTimeout(300);
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForTimeout(900);
  ok('an explicit choice outlives a reload', await page.isHidden('#slicerFields'));
  ok('...and still shows what is applied', await page.isVisible('#filterChips'));

  // A small bar is in nobody's way, and hiding it would cost a click for
  // nothing.
  await seed(`db.dashboard_widgets.length = 0;
    db.dashboard_widgets.push({ id: 'W1', dashboard_id: 'D1', report_id: 'P3', query_index: 0,
      title: 'One store', visual_type: 'table', visual_config: {},
      layout: { x: 0, y: 0, w: 6, h: 4 }, sort_order: 0 });`);
  await page.evaluate(() => { try { localStorage.removeItem('silo.v3.filters.collapsed'); } catch (e) {} });
  await page.goto(`${BASE}/v3/dashboard.html?id=D1`);
  await page.waitForFunction(() => window.__siloDashboard, { timeout: 10000 });
  await page.waitForTimeout(900);
  ok('a one-filter bar is left open', await page.isVisible('#slicerFields'));

  await seed(`db.silo_chat_saved_reports.push({id:'COMPANY',title:'Company dates',source:'system',company_entity_id:null,
    parameters:[{key:'date_from',type:'date',label:'From',default:'today-60d',date_basis:'company'},
                {key:'date_to',type:'date',label:'Through',default:'today-1d',date_basis:'company'}],
    queries_run:['select {{date_from}} as from_day, {{date_to}} as to_day']});
    db.dashboards[0].filter_state={}; db.dashboard_widgets.length=0;
    db.dashboard_widgets.push({id:'CW',dashboard_id:'D1',report_id:'COMPANY',query_index:0,title:'Company dates',
      visual_type:'table',visual_config:{},layout:{x:0,y:0,w:6,h:4},sort_order:0});`);
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard);
  await page.waitForTimeout(600);
  ok('a 60-day default remains a rolling option',await page.inputValue('[data-param="date_from"]')==='today-60d');
  ok('company-relative dates do not show a browser-local date',
    (await page.textContent('#filterChips')).includes('Company calendar'));
  calls=await page.evaluate(()=>window.__FAKE_DB__.rpcCalls.filter(c=>c.name==='chat_run_readonly_query').map(c=>(c.args||{}).query));
  ok('the actual RPC carries company-relative SQL',calls.some(q=>q.includes('public.silo_business_today()')&&q.includes('- 60')));
  await page.selectOption('[data-param="date_from"]','__custom');
  await page.fill('[data-param-date="date_from"]','2024-02-29');
  await page.locator('[data-param-date="date_from"]').dispatchEvent('change');
  await page.waitForTimeout(500);
  calls=await page.evaluate(()=>window.__FAKE_DB__.rpcCalls.filter(c=>c.name==='chat_run_readonly_query').map(c=>(c.args||{}).query));
  ok('an explicit company date is still an exact override',calls.some(q=>q.includes("date '2024-02-29'")));
  await page.selectOption('[data-param="date_from"]','today-60d');
  await page.waitForTimeout(500);
  await page.reload(); await page.waitForFunction(()=>window.__siloDashboard); await page.waitForTimeout(500);
  ok('reload preserves the rolling token, not a frozen date',await page.inputValue('[data-param="date_from"]')==='today-60d');
  // ── a choice slicer whose options arrive after the bar is built ──────
  // The page reads silo_report_locations_v per company, which lands AFTER
  // the field is on screen. The first version shipped with only the "All
  // locations" option visible forever, because setChoices() repainted
  // values and a <select>'s options are only written when the field is
  // rebuilt. Asserted on the real control, not on the helper.
  await seed(`db.silo_chat_saved_reports.push({id:'LOC',title:'By location',source:'system',company_entity_id:null,
    parameters:[{key:'location',type:'text',label:'Location',default:'all',options_source:'location'}],
    queries_run:["select 1 where ({{location}} = 'all' or location_tag = {{location}})"]});
    db.dashboards[0].filter_state={}; db.dashboard_widgets.length=0;
    db.dashboard_widgets.push({id:'LW',dashboard_id:'D1',report_id:'LOC',query_index:0,title:'By location',
      visual_type:'table',visual_config:{},layout:{x:0,y:0,w:6,h:4},sort_order:0});`);
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard);
  await page.waitForTimeout(700);
  {
    const opts = await page.$$eval('[data-param="location"] option',
      (os) => os.map((o) => `${o.value}|${o.textContent.trim()}`));
    ok('the company\'s locations are listed, not just the All option',
      opts.length === 4, JSON.stringify(opts));
    ok('All is first and is the sentinel the report declares',
      opts[0] === 'all|All locations', JSON.stringify(opts[0]));
    ok('each choice shows the human name and submits the slug',
      opts.includes('st_louis|St. Louis') && opts.includes('mission_viejo|Mission Viejo'),
      JSON.stringify(opts));
    // And the mechanism itself, isolated from how fast the page's own read
    // happens to resolve: hand an ALREADY-BUILT bar a new list. A <select>'s
    // options are only written when the field is rebuilt, so a setChoices
    // that merely repaints leaves whatever was on screen at build time.
    await page.evaluate(() => window.__siloDashboard.filterBar.setChoices('location', [
      { value: 'denver', label: 'Denver' }, { value: 'tempe', label: 'Tempe' }]));
    await page.waitForTimeout(200);
    const later = await page.$$eval('[data-param="location"] option', (os) => os.map((o) => o.value));
    ok('a list handed to a bar that is already on screen replaces its options',
      later.join(',') === 'all,denver,tempe', JSON.stringify(later));
    await page.evaluate(() => window.__siloDashboard.filterBar.setChoices('location', [
      { value: 'st_louis', label: 'St. Louis' }, { value: 'mission_viejo', label: 'Mission Viejo' },
      { value: 'wholesale', label: 'Wholesale' }]));
    await page.waitForTimeout(200);
    await page.selectOption('[data-param="location"]', 'st_louis');
    await page.waitForTimeout(500);
    const calls = await page.evaluate(() => window.__FAKE_DB__.rpcCalls.filter((c) => c.name === 'chat_run_readonly_query').map((c) => (c.args || {}).query));
    ok('picking one filters the query, quoted as text',
      calls.some((q) => q.includes("location_tag = 'st_louis'")), calls.slice(-2).join(' | '));

    // A FAILED read must not read as an empty workspace. The live bug was
    // exactly this: the view blew the 8s statement timeout, the page caught
    // it, and the control said "Nothing to choose from yet" -- which points
    // at the data, not at the query that died.
    const hint = () => page.textContent('[data-param="location"] ~ .v3-slicer-hint');
    await page.evaluate(() => window.__siloDashboard.filterBar.setChoices('location', null));
    await page.waitForTimeout(200);
    ok('a failed read says so, it does not claim the workspace has no locations',
      (await hint()).includes('could not be loaded'), await hint());
    await page.evaluate(() => window.__siloDashboard.filterBar.setChoices('location', []));
    await page.waitForTimeout(200);
    ok('a workspace that really has none still says nothing to choose from',
      (await hint()).includes('Nothing to choose from yet'), await hint());
  }

  // The same thing through the page's own read, which is where it went
  // wrong on production: the view exceeded the 8s statement timeout.
  await page.evaluate(() => sessionStorage.setItem('__FAKE_SELECT_ERRORS__',
    JSON.stringify({ silo_report_locations_v: 'canceling statement due to statement timeout' })));
  await page.reload();
  await page.waitForFunction(() => window.__siloDashboard);
  await page.waitForTimeout(700);
  {
    const note = await page.textContent('[data-param="location"] ~ .v3-slicer-hint');
    ok('a read that fails on the page itself reaches the control as a failure',
      note.includes('could not be loaded'), note);
    const opts = await page.$$eval('[data-param="location"] option', (os) => os.map((o) => o.value));
    ok('and the report default is still selectable, so the page is usable',
      opts.join(',') === 'all', JSON.stringify(opts));
  }
  await page.evaluate(() => sessionStorage.removeItem('__FAKE_SELECT_ERRORS__'));

  ok('no page errors throughout', errors.length === 0, errors.slice(0, 4).join('\n        '));

  console.log(`\n${checks - fails}/${checks} checks passed\n`);
  await suite.close();
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
