/* Guided setup on the canvas (/v2/today.html?canvas=beacon).
 *
 * A company that starts on the canvas has its owner's setup open there by
 * itself, on the step they left, through to their first question. Everyone
 * else -- a company without the flag, a teammate who is not the owner, an
 * owner who finished -- gets the canvas and nothing more. Old setup links and
 * the way back from connecting a store arrive at the same saved progress.
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('canvas-setup');
const MUT = process.env.CANVAS_SETUP_MUTATION || '';
const CS = '/canvas-setup.js', OC = '/onboarding-conversation.js', TC = '/today-canvas.js';
const MUTATIONS = {
  // Setup opens for a company that never asked to start on the canvas.
  everycompany: [CS, "if (!_on) { _why = 'off'; return null; }", ''],
  // Anyone in the company is walked into setup.
  anyrole: [CS, "if (me.data?.role !== 'owner_admin')", 'if (!me.data)'],
  // Somebody who finished, or put it off, is sent back in.
  alwaysopen: [CS, "if (_saved) return _saved.status === 'active';", 'if (_saved) return true;'],
  // A second owner is walked through a setup already done.
  secondowner: [CS, 'return !stores.error && !(stores.data || []).length;', 'return true;'],
  // It opens over what the person is already doing.
  takesover: [CS, 'if (go && !o.busy())', 'if (go)'],
  halftyped: [TC, ' || !!input()?.value; }', '; }'],
  // An old link leaves the person on Today, or is asked for again on reload.
  linklost: [CS, "const asked = url.searchParams.has('setup');", 'const asked = false;'],
  linkstays: [CS, "url.searchParams.delete('setup');", ''],
  // The person moved on while the link was opening.
  linkovertakes: [CS, 'if (!mine()) return;', ''],
  // Finished setup still leads the home.
  rowstays: [CS, "(_saved && _saved.status === 'finished')", 'false'],
  // "Continue setup" goes to the model.
  wordsignored: [TC, 'if (S.setup && S.setup.command(q)) return;', ''],
  // A question asked over setup loses the way back.
  losesplace: [TC, "a.setup = S.mode === 'setup' || ", 'a.setup = false && '],
  // Pressed with nothing connected, an app is taken as connected.
  takesword: [OC, '(on ? advanceApp(app.key, app.label + \' is connected.\') : checkApp(app))', "advanceApp(app.key, 'I have connected ' + app.label + '.')"],
  // A check says nothing.
  silentcheck: [OC, "setStatus('Checked ' + at", "void ('Checked ' + at"],
  // A background read empties the field being typed in.
  wipestyping: [OC, 'if (!((o.quiet || o.keep) && editing())) {', 'if (true) {'],
  // Coming back from a question empties what was typed and not saved.
  losesdraft: [CS, '_talk.refresh({ keep: true, reopened: true })', '_talk.refresh()'],
  // On a phone, coming back from a question shows the top again.
  reopentop: [OC, '(!o.keep || o.reopened)', '!o.keep'],
  // Ownership taken away does not stop it.
  keepsgoing: [OC, "if (_state.membershipRead && _state.membership !== 'owner_admin') { stop('not_owner'); return false; }", ''],
  // On a phone, coming back shows the top of a long conversation.
  phonetop: [OC, '    said[said.length - 1]?.scrollIntoView', '    if (false) said[said.length - 1]?.scrollIntoView'],
  toosoon: [OC, 'if (tries < 60) requestAnimationFrame(() => toCurrentAsk(tries + 1)); return;', 'return;'],
  // The workspace changed in another tab, and the second press writes there.
  otherworkspace: [OC, '      // `_co` is never moved to the new company', '      _co.id = now.id;\n      // `_co` is never moved to the new company'],
  // The canvas' own page for an old link, with a lapsed plan, is a wall.
  walled: ['/onboarding.html', "if (!(bill.ok && bill.value?.state === 'locked')) {", 'if (true) {'],
  // An existing company's setup page is sent to a canvas it does not have.
  sendsall: ['/onboarding.html', 'if (entity.ok && window.SiloCanvasHome.on(entity.value?.meta)) {', 'if (entity.ok) {'],
  // Back from Shopify, the marker names any address.
  // Sign-in, signup and the workspace picker forget where a new company starts.
  signinold: ['pages/login.html', '(startsOnCanvas ? canvas.HOME : getRouteFromProfile(profile))', 'getRouteFromProfile(profile)'],
  ownpage: ['pages/login.html', '\n          && !isSafeInternalPath((profile.default_page || "").trim());', ';'],
  signupold: ['/company-onboarding.html', 'if (window.SiloCanvasHome && window.SiloCanvasHome.on(data.meta)) {', 'if (false) {'],
  pickerold: ['/company-picker.html', "const destFor = (c) => NEXT || (", "const destFor = (c) => NEXT || (false && "],
  anymarker: ['/integrations.html', "if (!mark || !['/v2/onboarding.html', window.SiloCanvasHome.SETUP].includes(mark.to)) return null;", 'if (!mark) return null;'],
};
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const transform = (rel, source) => {
  // With &hold in the address, finding the saved progress waits for the test.
  if (rel.endsWith('/v2' + CS)) source = source.replace("const saved = await o.db.from('onboarding_sessions')", "if (window.__HOLD_SETUP__) await window.__HOLD_SETUP__;\n      const saved = await o.db.from('onboarding_sessions')")
    .replace("'use strict';", "'use strict'; if (location.search.includes('hold')) window.__HOLD_SETUP__ = new Promise((ok) => { window.__RELEASE_SETUP__ = ok; });")
    // Whether setup opens is decided once, here: the tests wait for that decision itself.
    .replace('host, row, start, open,', 'host, row, open, start: () => (window.__SETUP_DECIDED__ = start()),');
  // The sign-in page wants a real project address and the two-step module's
  // answer; neither is under test here.
  if (rel.endsWith('pages/login.html')) source = source.replace('<script src="./mfa.js"></script>', `<script src="./mfa.js"></script><script>
    window.__SILO_CONFIG__.SUPABASE_URL = 'https://fixture.supabase.co'; window.__SILO_CONFIG__.SUPABASE_ANON_KEY = 'fixture-'.repeat(8); window.SiloMfa = { needsCode: async () => false };
    const make = window.supabase.createClient;
    window.supabase.createClient = (...a) => { const c = make(...a); c.auth.onAuthStateChange = () => ({ data: { subscription: { unsubscribe() {} } } }); return c; };
  </script>`);
  for (const [name, [file, from, to]] of Object.entries(MUTATIONS)) {
    if (!rel.endsWith(file.startsWith('/') ? '/v2' + file : file)) continue;
    if (!source.includes(from)) { console.error(`mutation ${name}: pattern missing in ${rel}`); process.exit(3); }
    if (name === MUT) source = source.split(from).join(to);
  }
  return source;
};

const ME = 'test-user';
const CO = { id: '11111111-1111-4111-8111-111111111111', title: 'Northfield Goods', entity_key: 'northfield' };
const BOARD = '22222222-2222-4222-8222-222222222221';
const REPORT = {
  id: '5110de50-0000-4000-a000-000000000001', title: 'Daily Sales', archived_at: null,
  queries_run: ['select DAYS where {{date_from}} <= {{date_to}}'],
  parameters: [{ key: 'date_from', type: 'date', label: 'From', default: 'today-60d' }, { key: 'date_to', type: 'date', label: 'Through', default: 'today-1d' }],
  columns_metadata: { day_date: { label: 'Day', semantic: 'date' }, net_sales: { label: 'Net Sales', semantic: 'currency' } },
};
const STORE = { id: 'conn-1', shop_domain: 'northfield.myshopify.com', shop_name: 'Northfield', is_active: true, sync_enabled: true, company_entity_id: CO.id };
const IMPORTED = {
  shopify_connections: [STORE],
  integration_bootstrap_jobs: [{ id: 'j1', integration: 'shopify', connection_id: 'conn-1', status: 'done', attempts: 1, last_error: null, stages: { sales_history: { status: 'done' } }, finished_at: '2026-12-28T08:00:00Z', company_entity_id: CO.id }],
  sync_jobs: [{ connection_id: 'conn-1', job_type: 'history_import', status: 'success', finished_at: '2026-12-28T08:00:00Z', company_entity_id: CO.id }],
};
const company = (meta, more) => [{ id: CO.id, title: CO.title, entity_type: 'company', created_by: ME, meta, ...more }];
const NEW = { onboarding_chat: true, canvas_home: 'on' };
const role = (r) => [{ entity_id: CO.id, user_id: ME, role: r }];
const session = (more) => [{ id: 'sess-1', company_entity_id: CO.id, user_id: ME, status: 'active', step: 'settings', answers: {}, first_dashboard_id: null, ...more }];
const T = (more) => ({
  entities: company(NEW), entity_memberships: role('owner_admin'),
  profiles: [{ id: ME, name: 'Dana Reyes', role: 'owner', is_active: true, active_company_id: CO.id }],
  company_settings: [{ company_entity_id: CO.id, business_timezone: 'America/New_York', default_currency: 'USD', logo_url: null }],
  supported_business_timezones: [{ tz_name: 'America/New_York', is_supported: true }, { tz_name: 'America/Phoenix', is_supported: true }],
  silo_today_checks: [], silo_board_areas: [], silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [],
  silo_today_kept: [], silo_chat_saved_reports: [REPORT], silo_chat_responses: [], silo_builds: [],
  shopify_connections: [], shopify_location_mappings: [], ad_platform_connections: [], klaviyo_connections: [],
  affiliate_payout_connection_status_v: [], company_notification_contacts: [], quickbooks_connections: [], accounting_settings: [],
  integration_bootstrap_jobs: [], sync_jobs: [], onboarding_sessions: [],
  dashboards: [{ id: BOARD, name: 'Northfield Goods — first dashboard', visibility: 'private' }], dashboard_widgets: [{ id: 'w1', dashboard_id: BOARD }],
  dashboards_v: [{ id: BOARD, name: 'Northfield Goods — first dashboard', visibility: 'private', source: 'user', created_by: ME, company_entity_id: CO.id, updated_at: '2026-12-28T10:00:00Z', filter_state: {}, widget_count: 1 }],
  dashboard_widgets_v: [{ id: 'w1', dashboard_id: BOARD, title: 'Net sales', visual_type: 'kpi', visual_config: { y_field: 'net_sales', aggregate: 'sum' }, layout: { x: 0, y: 0, w: 6, h: 2 }, sort_order: 0,
    report_id: REPORT.id, report_title: 'Daily Sales', query_sql: 'select DAYS', query_index: 0, report_query_count: 1, report_source: 'ask_silo', report_visibility: 'company', report_columns_metadata: REPORT.columns_metadata, report_parameters: null }],
  ...more,
});
const RPC = {
  billing_entitlement: () => ({ state: 'trialing', days_left: 14 }),
  billing_usage_summary: () => ({ ok: true, enabled: false }),
  list_org_invites: () => [],
  is_admin_user: () => true,
  wow_channel_status: () => ({ configured: true, location_tags: ['ONLINE'], location_tag_count: 1, unclassified_count: 0, unclassified_tags: [] }),
  chat_run_readonly_query: (a) => (String(a?.query || '').includes('DAYS') ? [{ day_date: '2026-12-20', net_sales: 1234.5 }] : []),
  silo_business_timezone: () => 'America/New_York',
  onboarding_first_dashboard: () => {
    const row = window.__FIXTURE_TABLES__.onboarding_sessions[0];
    row.first_dashboard_id = '22222222-2222-4222-8222-222222222221';
    return { dashboard_id: row.first_dashboard_id, created: true };
  },
};
const EDGE = { 'silo-chat': { body: { answer: 'You sold $1,234 yesterday.', queries_run: [] } } };
const CANVAS = '/v2/today.html?canvas=beacon';

const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 9000 });
const press = (page, scope, label) => page.$$eval(scope + ' button', (ns, l) => {
  const b = ns.find((x) => x.textContent.trim() === l);
  if (!b) throw new Error('no button ' + l + ' among ' + ns.map((x) => x.textContent).join(' | '));
  b.click();
}, label);
const chip = async (page, label, expect) => { await press(page, '#chips', label); await until(page, (t) => document.querySelector('#thread')?.textContent.includes(t), expect); };
const thread = (page) => page.$eval('#thread', (n) => n.textContent);
const status = (page) => page.$eval('#status', (n) => (n.hidden ? '' : n.textContent));
const inSetup = (page) => page.evaluate(() => !!document.querySelector('[data-head] [data-canvas-setup]'));
const row = (page) => page.evaluate(() => { const r = document.querySelector('[data-head] [data-continue-setup]'); return r && !r.hidden ? r.textContent : ''; });
const sessionOps = (page) => page.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'onboarding_sessions').map((q) => q._op));
const asks = (page) => page.evaluate(() => (window.__EDGE_CALLS__ || []).filter((c) => c.name === 'silo-chat').length);
const type = async (page, q) => { await page.fill('.tc-cmd input', q); await page.press('.tc-cmd input', 'Enter'); };
/** Today has decided whether setup opens, and nothing more is being read. */
const settled = async (page) => {
  await page.waitForFunction(() => location.pathname !== '/v2/today.html' || !!window.__SETUP_DECIDED__, null, { timeout: 20000 });
  await page.waitForFunction(() => Promise.resolve(window.__SETUP_DECIDED__).then(() => true), null, { timeout: 20000 });
  await page.waitForTimeout(900);
  const reads = () => page.evaluate(() => location.pathname + (window.__QUERIES__ || []).length + ':' + (window.__EDGE_CALLS__ || []).length);
  let was = await reads();
  for (let quiet = 0, left = 60; quiet < 4; left -= 1) {
    if (!left) throw new Error('the page never stopped reading');
    await page.waitForTimeout(150);
    const now = await reads();
    quiet = now === was ? quiet + 1 : 0;
    was = now;
  }
};
const rowSays = (page, t) => until(page, (x) => { const r = document.querySelector('[data-head] [data-continue-setup]'); return !!r && !r.hidden && r.textContent.includes(x); }, t);
/** Saves land in the fixture, as they do in a database. */
const remember = (page) => page.evaluate(() => {
  window.__FIXTURE_UPDATE_RETURNS__ = (table, patch) => {
    if (table !== 'onboarding_sessions') return undefined;
    const rows = window.__FIXTURE_TABLES__.onboarding_sessions;
    if (!rows.length) rows.push({ id: 'sess-1', user_id: 'test-user', status: 'active', answers: {} });
    Object.assign(rows[0], patch);
    return [rows[0]];
  };
});
async function check(name, fn) {
  try { await fn(); R.ok(name, true); } catch (e) { R.ok(name, false, e && e.message ? e.message : String(e)); }
}
const yes = (v, why) => { if (!v) throw new Error(why || 'expected true'); };
const same = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); };

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  const on = async (tables, more = {}, path = CANVAS) => {
    const page = await suite.open(path, T(tables), { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: { ...RPC, ...more.rpc }, edge: EDGE, ...more.opts });
    await remember(page);
    return page;
  };
  const talking = (page) => until(page, () => document.querySelectorAll('[data-canvas-setup] #chips button').length > 0);
  // Each group has its own tab, so they run side by side.
  const groups = [];
  const group = (fn) => groups.push(fn);
  try {
    // ── Invite to first question ──
    group(async () => {
    let page = await on({ ...IMPORTED });
    await check('a new owner lands in setup, on the canvas, without pressing anything', async () => {
      await talking(page);
      yes((await thread(page)).includes('get your workspace set up'));
      yes(page.url().includes('/v2/today.html?canvas=beacon'));
      same((await sessionOps(page)).filter((o) => o === 'insert').length, 1);
    });
    await check('and walks it to a first dashboard', async () => {
      await chip(page, 'These look right', 'Your plan and billing');
      await chip(page, 'Got it', 'connect your apps');
      await chip(page, 'Not now', 'small settings');
      await press(page, '#chips', (await page.$$eval('#chips button', (ns) => ns.map((n) => n.textContent))).includes('Continue') ? 'Continue' : 'Skip these for now');
      await until(page, () => document.querySelector('#thread').textContent.includes('Teammates next'));
      await chip(page, 'Not now', 'Are you done connecting');
      await chip(page, 'Yes, done for now', 'I can build your first dashboard now');
      await press(page, '#panel', 'Build my first dashboard');
      await until(page, () => document.querySelector('#thread').textContent.includes('Your first dashboard is saved'));
    });
    await check('the dashboard opens here, and setup is where they left it', async () => {
      await press(page, '#panel', 'Open your dashboard');
      await until(page, (id) => new URL(location.href).searchParams.get('board') === id, BOARD);
      await type(page, 'continue setup');
      await until(page, () => document.querySelector('[data-head] #thread')?.textContent.includes('Your first dashboard is saved'));
      same(await asks(page), 0);
    });
    await check('finishing hands them to their first question, answered on the canvas', async () => {
      await chip(page, 'Ready to finish', 'What do you want to know first?');
      await press(page, '#chips', 'Ask a question');
      await until(page, () => document.activeElement === document.querySelector('.tc-cmd input'));
      await type(page, 'What did we sell yesterday?');
      await until(page, () => document.querySelector('[data-head]').textContent.includes('You sold $1,234 yesterday.'));
      same(await asks(page), 1);
    });
    await check('and the home no longer asks for setup', async () => {
      await page.$eval('[data-head] .tc-back', (n) => n.click());
      await until(page, () => !!document.querySelector('.tc-beacon-landing'));
      same(await row(page), '');
    });
    await page.close();
    });

    // ── Interrupted, resumed ──
    group(async () => {
    let page = await on({ onboarding_sessions: session({ step: 'apps', answers: { apps_answers: { shopify: 'We don’t use Shopify.' } } }) });
    await check('an interrupted owner comes back to the question they left', async () => {
      await talking(page);
      yes((await page.$$eval('#chips button', (ns) => ns.map((n) => n.textContent))).some((t) => /^We don’t use /.test(t) && !/Shopify/.test(t)));
      yes(!(await sessionOps(page)).includes('insert'));
    });
    await check('an app that is not connected is not taken as connected', async () => {
      const before = await thread(page);
      await press(page, '#chips', 'I have connected it');
      await until(page, () => /cannot see a .* connection yet/.test(document.getElementById('status').textContent));
      same(await thread(page), before);
    });
    await check('a check says what it found, or that nothing is new', async () => {
      await press(page, '#panel', 'Check again');
      await until(page, () => /^Checked .* Nothing new\./.test(document.getElementById('status').textContent));
      await page.evaluate((c) => { window.__FIXTURE_TABLES__.shopify_connections = [c]; }, STORE);
      await page.$eval('#btnRefresh', (n) => n.click());
      await until(page, () => /^Checked .*Shopify: connected/.test(document.getElementById('status').textContent));
    });
    await check('a question asked over setup comes back to setup', async () => {
      await type(page, 'What is a Shopify app?');
      await until(page, () => document.querySelector('[data-head]').textContent.includes('You sold $1,234 yesterday.'));
      same(await page.$eval('[data-head] .tc-back', (n) => n.textContent), '← Setup');
      const sent = await page.evaluate(() => JSON.stringify(window.__EDGE_CALLS__.slice(-1)[0].body));
      yes(sent.includes('guided setup of this workspace'), sent.slice(0, 400));
      await page.$eval('[data-head] .tc-back', (n) => n.click());
      await until(page, () => !!document.querySelector('[data-head] #thread'));
    });
    await page.close();
    });

    group(async () => {
    let page = await on({ onboarding_sessions: session() });
    await check('a background read leaves a half-typed field alone', async () => {
      await talking(page);
      await page.fill('#panel input', 'Northfield Outdoor');
      await page.$eval('#panel input', (n) => n.blur());
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await settled(page);
      same(await page.$eval('#panel input', (n) => n.value), 'Northfield Outdoor');
    });
    await check('typed and not saved, it is still there after a question', async () => {
      await type(page, 'What does the time zone change?');
      await until(page, () => document.querySelector('[data-head]').textContent.includes('You sold $1,234 yesterday.'));
      await page.$eval('[data-head] .tc-back', (n) => n.click());
      await until(page, () => !!document.querySelector('[data-head] #thread'));
      await settled(page);
      same(await page.$eval('#panel input', (n) => n.value), 'Northfield Outdoor');
    });
    await check('a workspace switched in another tab is never written to', async () => {
      await page.evaluate(() => { window.__SILO_CONFIG__.ensureActiveCompany = async () => ({ id: 'other', title: 'Other Co' }); });
      const saves = async () => (await sessionOps(page)).filter((o) => o === 'update').length;
      const before = await saves();
      // The message leaves by itself after a few seconds, so it is read as each press lands.
      for (let n = 0; n < 2; n += 1) {
        await page.evaluate(() => { document.querySelector('#status').hidden = true; });
        await press(page, '#chips', 'These look right');
        await until(page, () => { const n = document.querySelector('#status'); return !n.hidden && n.textContent.includes('changed in another tab'); });
      }
      await settled(page);
      same(await saves(), before);
    });
    await page.close();
    });

    group(async () => {
    let page = await on({ onboarding_sessions: session() });
    await check('ownership taken away while it is open closes it', async () => {
      await talking(page);
      await page.evaluate(() => { window.__FIXTURE_TABLES__.entity_memberships[0].role = 'admin'; });
      await page.$eval('#btnRefresh', (n) => n.click());
      await until(page, () => !document.querySelector('[data-head] [data-canvas-setup]'));
      same(await status(page), 'Setup is for the workspace owner.');
      same(await row(page), '');
    });
    await page.close();
    });

    // ── Who it does not open for ──
    group(async () => {
    let page = await on({ onboarding_sessions: session({ status: 'finished', step: 'dashboard' }) });
    await settled(page);
    await check('an owner who finished lands on the canvas itself', async () => {
      same(await inSetup(page), false);
      same(await row(page), '');
      yes(!(await sessionOps(page)).some((o) => o !== 'select'));
    });
    await page.close();
    });

    group(async () => {
    let page = await on({ onboarding_sessions: session({ status: 'deferred', step: 'dashboard' }) });
    await settled(page);
    await check('one who put it off is not pulled in, and can pick it up', async () => {
      await rowSays(page, 'Continue setup');
      same(await inSetup(page), false);
      await page.$eval('[data-continue-setup]', (n) => n.click());
      await talking(page);
      yes((await thread(page)).includes('I will finish this later.'));
    });
    await page.close();
    });

    for (const who of ['admin', 'member', 'viewer']) {
      group(async () => {
      let page = await on({ entity_memberships: role(who), onboarding_sessions: session() });
      await settled(page);
      await check('a teammate (' + who + ') is never put into setup, by landing, link or words', async () => {
        same(await inSetup(page), false);
        same(await row(page), '');
        await type(page, 'Continue setup');
        await until(page, () => document.getElementById('status').textContent === 'Setup is for the workspace owner.');
        same(await inSetup(page), false);
        same(await asks(page), 0);
        same(await sessionOps(page), []);
      });
      await page.close();
      });
    }
    group(async () => {
    let page = await on({ entity_memberships: role('admin') }, {}, CANVAS + '&setup=1');
    await check('and their setup link opens the canvas and says who setup is for', async () => {
      await until(page, () => document.getElementById('status').textContent === 'Setup is for the workspace owner.');
      same(await inSetup(page), false);
      same(await sessionOps(page), []);
    });
    await page.close();
    });

    group(async () => {
    let page = await on({ entities: company({ onboarding_chat: true }), onboarding_sessions: session({ step: 'apps' }) });
    await settled(page);
    await check('a company already on SILO sees no change', async () => {
      same(await inSetup(page), false);
      same(await row(page), '');
      same(await sessionOps(page), []);
      same(await page.evaluate(() => typeof window.SiloOnboarding), 'undefined');
    });
    await page.close();
    });

    group(async () => {
    let page = await on({ entities: company(NEW, { created_by: 'the-founder' }), ...IMPORTED });
    await settled(page);
    await check('a second owner is not sent back through a setup with a store in it', async () => {
      await rowSays(page, 'Set up your workspace');
      same(await inSetup(page), false);
      yes(!(await sessionOps(page)).includes('insert'));
    });
    await page.close();
    });
    group(async () => {
    let page = await on({ entities: company(NEW, { created_by: 'the-founder' }) });
    await check('but is when nothing is connected yet', async () => { await talking(page); });
    await page.close();
    });

    // ── It never takes the page from somebody ──
    group(async () => {
    let page = await on({ onboarding_sessions: session() }, {}, CANVAS + '&hold=1');
    await check('a half-typed question keeps the page', async () => {
      await page.fill('.tc-cmd input', 'What did we');
      await page.evaluate(() => window.__RELEASE_SETUP__());
      await settled(page);
      await rowSays(page, 'Continue setup');
      same(await inSetup(page), false);
    });
    await page.close();
    });
    group(async () => {
    let page = await on({ onboarding_sessions: session() }, {}, CANVAS + '&hold=1');
    await check('and so does a question already asked', async () => {
      await type(page, 'What did we sell yesterday?');
      await until(page, () => document.querySelector('[data-head]').textContent.includes('You sold $1,234 yesterday.'));
      await page.evaluate(() => window.__RELEASE_SETUP__());
      await settled(page);
      same(await inSetup(page), false);
    });
    await page.close();
    });
    group(async () => {
    let page = await on({ onboarding_sessions: session({ status: 'finished' }) }, {}, CANVAS + '&setup=1&hold=1');
    await check('a link still opening gives way to what was asked meanwhile', async () => {
      await type(page, 'What did we sell yesterday?');
      await until(page, () => document.querySelector('[data-head]').textContent.includes('You sold $1,234 yesterday.'));
      await page.evaluate(() => window.__RELEASE_SETUP__());
      await settled(page);
      same(await inSetup(page), false);
    });
    await page.close();
    });

    // ── Old links, and back from connecting a store ──
    const gone = () => location.pathname === '/v2/today.html' && !!document.querySelector('[data-canvas-setup] #chips button');
    for (const path of ['/v2/onboarding.html', '/v2/onboarding.html?welcome=1']) {
      group(async () => {
      let page = await suite.open(path, T({ onboarding_sessions: session({ status: 'deferred', step: 'team' }) }), { cachedCompany: CO, ready: gone, rpc: RPC, edge: EDGE });
      await check(path + ' opens the same progress on the canvas', async () => {
        yes((await thread(page)).includes('Teammates next'));
        same(new URL(page.url()).search, '?canvas=beacon');
      });
      await page.close();
      });
    }
    group(async () => {
    let page = await suite.open('/v2/onboarding.html?returned=shopify', T({ onboarding_sessions: session(), ...IMPORTED }), { cachedCompany: CO, ready: gone, rpc: RPC, edge: EDGE });
    await check('back from Integrations, it is on the apps step and says so', async () => {
      const step = await page.evaluate(() => window.__QUERIES__.filter((q) => q.table === 'onboarding_sessions' && q._op === 'update').map((q) => q.patch.step));
      same(step, ['apps']);
      same(await page.evaluate(() => localStorage.getItem('silo:onboarding:return')), null);
    });
    await page.close();
    });
    const still = () => location.pathname === '/v2/onboarding.html' && !!document.querySelector('#chips button');
    group(async () => {
    let page = await suite.open('/v2/onboarding.html', T({ entities: company({ onboarding_chat: true }), onboarding_sessions: session() }), { cachedCompany: CO, ready: still, rpc: RPC });
    await check('a company without the canvas keeps its setup page', async () => { await settled(page); yes(page.url().includes('/v2/onboarding.html')); });
    await page.close();
    });
    group(async () => {
    let page = await suite.open('/v2/onboarding.html', T({ onboarding_sessions: session() }), { cachedCompany: CO, ready: still, rpc: { ...RPC, billing_entitlement: () => ({ state: 'locked' }) } });
    await check('and a lapsed plan is not walled out of setup', async () => { await settled(page); yes(page.url().includes('/v2/onboarding.html')); });
    await page.close();
    });

    group(async () => {
      // Sized before the saved progress is found, so it opens at this width.
      const phone = await on({ onboarding_sessions: session({ step: 'team' }) }, {}, CANVAS + '&hold=1');
      await phone.setViewportSize({ width: 390, height: 844 });
      await phone.evaluate(() => window.__RELEASE_SETUP__());
      await check('on a phone it comes back to the current question, not the top', async () => {
        await talking(phone);
        await until(phone, () => {
          const all = document.querySelectorAll('#thread .ac-msg--assistant'), top = all[all.length - 1].getBoundingClientRect().top;
          return top >= 0 && top < 600;
        });
      });
      await check('and again after a question', async () => {
        await type(phone, 'Who should I invite?');
        await until(phone, () => document.querySelector('[data-head]').textContent.includes('You sold $1,234 yesterday.'));
        await phone.evaluate(() => window.scrollTo(0, 0));
        await phone.$eval('[data-head] .tc-back', (n) => n.click());
        await until(phone, () => {
          const all = document.querySelectorAll('[data-head] #thread .ac-msg--assistant'), last = all[all.length - 1];
          return !!last && last.getBoundingClientRect().top >= 0 && last.getBoundingClientRect().top < 600;
        });
      });
      await phone.close();
    });

    // ── Signing up and signing in ──
    const member = (meta) => [{ role: 'owner_admin', entity_id: CO.id, user_id: ME, entity: { ...CO, meta } }];
    const landed = () => /^\/v2\/(today|finance|onboarding|setup-checklist|reports)\.html$/.test(location.pathname);
    const at = async (name, path, tables, opts, want) => group(async () => {
      const page = await suite.open(path, T(tables), { cachedCompany: CO, rpc: RPC, edge: EDGE, ready: landed, ...opts });
      await check(name, async () => {
        const url = new URL(page.url());
        same(url.pathname + url.search, want);
        if (want === CANVAS) await talking(page);
      });
      await page.close();
    });
    const signedIn = (more) => [{ id: ME, name: 'Dana Reyes', role: 'owner', is_active: true, default_page: null, ...more }];
    at('signing in to a new company lands on the canvas, in setup', '/pages/login.html', { entity_memberships: member(NEW), profiles: signedIn() }, {}, CANVAS);
    at('a Default page of their own still wins', '/pages/login.html', { entity_memberships: member(NEW), profiles: signedIn({ default_page: '/v2/reports.html' }) }, {}, '/v2/reports.html');
    at('a page they were heading for still wins', '/pages/login.html?next=/v2/finance.html', { entity_memberships: member(NEW), profiles: signedIn() }, {}, '/v2/finance.html');
    at('signing in to a company already on SILO is unchanged', '/pages/login.html', { entity_memberships: member({ onboarding_chat: true }), profiles: signedIn() }, {}, '/v2/finance.html');
    for (const [meta, want] of [[NEW, '/v2/today.html'], [{ onboarding_chat: true }, '/v2/onboarding.html'], [{}, '/v2/setup-checklist.html']]) group(async () => {
      const page = await suite.open('/v2/company-onboarding.html?invite=tok', T({ entities: company(meta) }), { cachedCompany: null, edge: EDGE,
        ready: () => !!document.getElementById('btnResume') && !document.getElementById('obResume').hidden,
        rpc: { ...RPC, peek_platform_invite: () => ({ ok: true, valid: true, already_redeemed: true, email: 'test@baseballism.com' }), redeem_platform_invite: () => ({ ok: true, entity_id: '11111111-1111-4111-8111-111111111111', company: 'Northfield Goods', entity_key: 'northfield' }) } });
      await check('a company created with ' + JSON.stringify(meta) + ' opens on ' + want, async () => {
        await page.click('#btnResume');
        await page.waitForURL((u) => u.pathname === want, { timeout: 9000, waitUntil: 'domcontentloaded' });
      });
      await page.close();
    });
    group(async () => {
      const page = await suite.open('/v2/company-picker.html', T({ entity_memberships: member(NEW) }), { cachedCompany: null, rpc: { ...RPC, set_active_company: () => ({}) }, edge: EDGE, ready: () => !!document.querySelector('#companyList button') });
      await check('choosing a new company opens the canvas', async () => {
        await page.click('#companyList button');
        await page.waitForURL((u) => u.pathname + u.search === CANVAS, { timeout: 9000, waitUntil: 'domcontentloaded' });
      });
      await page.close();
    });

    const queue = groups.slice();
    await Promise.all([1, 2, 3, 4, 5].map(async () => {
      while (queue.length) {
        const next = queue.shift();
        try { await next(); } catch (e) { R.ok('a group ran without throwing', false, String((e && e.stack) || e)); }
      }
    }));

    // The way back is one marker in this browser, so these take turns.
    for (const [to, want] of [['/v2/today.html?canvas=beacon&setup=1', '/v2/today.html'], ['/v2/onboarding.html', '/v2/today.html'], ['/v2/finance.html', '/v2/integrations.html']]) {
      let page = await suite.open('/v2/help.html', T({ onboarding_sessions: session({ step: 'apps' }) }), { cachedCompany: CO, ready: () => true, rpc: RPC, edge: EDGE });
      await page.evaluate(([co, dest]) => localStorage.setItem('silo:onboarding:return', JSON.stringify({ company_entity_id: co, at: Date.now(), to: dest })), [CO.id, to]);
      await page.goto(new URL('/v2/integrations.html?oauth_connected=1', page.url()).href, { waitUntil: 'domcontentloaded' });
      await check('a store connected from ' + to + ' returns to ' + want, async () => {
        if (want === '/v2/today.html') await until(page, gone);
        else await page.waitForTimeout(2500);
        same(new URL(page.url()).pathname, want);
      });
      await page.close();
    }
  } finally {
    await suite.close();
  }
  process.exit(R.summary().fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
