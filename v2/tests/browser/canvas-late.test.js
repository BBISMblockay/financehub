/* /v2/today.html?canvas=beacon — two things on their way at once.
 *
 * What was asked for last is what stays on the page: a board looked up by
 * name, a past chat, an answer or a review that comes back after the person
 * opened something else waits, and says so. And the list offered when a name
 * fits more than one board is exactly those boards, or says what is missing.
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('canvas-late');

const MUT = process.env.CANVAS_LATE_MUTATION || '';
const MUTATIONS = {
  // The boards a name fits are searched for again by their literal title.
  literalfind: ['/silo-builds.mjs', "tr.hidden = fits.size > 0 && !fits.has((b.dashboard ? 'd:' : 'b:') + b.id);", "tr.hidden = !!o.find && !b.title.toLowerCase().includes(o.find.rows[0].title.toLowerCase());"],
  // One that fits, older than the hundred listed, is left out.
  onlyrecent: ['/silo-builds.mjs', 'if (older.length && !r.error) {', 'if (false) {'],
  // A list that could not be read counts as empty.
  halfread: ['/silo-builds.mjs', 'if (bad) throw bad.error;', ''],
  // A slow lookup opens over the board asked for after it.
  overtaken: ['/today-canvas.js', '        else if (!latest()) return;\n', ''],
  // So does a slow build.
  slowbuild: ['/today-canvas.js', 'if (!latest() || !m) {', 'if (!m) {'],
  // A late answer takes the page from the board opened since.
  latetakes: ['/today-canvas.js', 'if (S.preview && !stillViewing(a)) { landed(a); return; }', "if (S.preview && !stillViewing(a)) { go('ask', null, true); return; }"],
  // So does a late build.
  buildtakes: ['/today-canvas.js', 'if (!S.preview || stillViewing(a)) go(', 'if (true) go('],
  // A late failure, or a late review, is lost without a word.
  latefail: ['/today-canvas.js', "a.phase = 'failed'; landed(a); return;", "a.phase = 'failed'; render(); return;"],
  latereview: ['/today-canvas.js', 'if (a.nativeSkill) { landed(a); return; }', 'if (a.nativeSkill) { render(); return; }'],
  // A purchase order that arrives takes the page from the board being found.
  potakes: ['/today-canvas.js', " && S.moves === a.move) {", ') {'],
  // A past chat, slow to read, opens over the board asked for after it.
  chattakes: ['/today-canvas.js', 'if (S.chatOpening === id && latest()) return false;', 'if (S.chatOpening === id) return false;'],
  // A question left behind while its name was looked up is dropped.
  dropsquestion: ['/today-canvas.js', 'if (!latest()) return unsent(q);', 'if (!latest()) return;'],
  // An answer with its picture still being read shows as one without.
  nopicture: ['/today-canvas.js', '      a.picturePending = true;\n', '      a.picturePending = stillViewing(a);\n'],
  // A list's question, read where it was reopened, is still called unread.
  drillunread: ['/today-canvas.js', "(S.mode === 'ask' || besideNow() === a || !!(a.drill && S.drill && S.drill.ask === a))", '(a.drill ? !!(S.drill && S.drill.ask === a) : S.mode === \'ask\')'],
  // Pressed twice, a past chat never opens.
  pressedtwice: ['/today-canvas.js', 'if (S.chatPress === press) {', 'if (S.chatOpening === id) {'],
  // The chat a reload comes back to opens over what was asked for meanwhile.
  boottakes: ['/today-canvas.js', '!boardAsked && S.moves === bootMove && ', '!boardAsked && '],
  // An answer already read is announced again when its picture lands.
  saidtwice: ['/today-canvas.js', ' && !stillViewing(a) && !a.shown) {', ' && !stillViewing(a)) {'],
  // Only the first list that could not be read is named.
  onebad: ['/silo-builds.mjs', ".filter(Boolean).join(', ');", ".filter(Boolean).slice(0, 1).join(', ');"],
  // A shared match that could not be read again is left out without a word.
  quietloss: ['/silo-builds.mjs', "sh.error && 'shared boards', ", ''],
  // An answer landing meanwhile loses the board that was asked for.
  answerdrops: ['/today-canvas.js', 'if (!arrived) S.moves += 1;', 'S.moves += 1;'],
};
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const transform = (rel, source) => {
  // A picture's read waits on window.__PICTURE__ where a test sets it.
  if (rel.endsWith('/today-canvas.js')) source = source.replace('a.rows = await runAny(sql);', 'await window.__PICTURE__; a.rows = await runAny(sql);');
  for (const [name, [file, from, to]] of Object.entries(MUTATIONS)) {
    if (!rel.endsWith(file)) continue;
    if (!source.includes(from)) { console.error(`mutation ${name}: pattern missing in ${rel}`); process.exit(3); }
    if (name === MUT) return source.split(from).join(to);
  }
  return source;
};

const USER = 'test-user';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const D1 = '22222222-2222-4222-8222-222222222221';
const D2 = '22222222-2222-4222-8222-222222222222';
const report = (id, title, sql, extra) => ({ report_id: id, report_title: title, query_sql: sql, query_index: 0, report_query_count: 1, report_source: 'ask_silo',
  report_visibility: 'company', report_columns_metadata: null, report_parameters: null, ...extra });
const REGION = { report_parameters: [{ key: 'region', type: 'enum', label: 'Region', default: 'All', options: ['All', 'North', 'South'] }] };
const widget = (id, dash, title, visual_type, visual_config, layout, r) => ({ id, dashboard_id: dash, title, visual_type, visual_config, layout, sort_order: layout.y * 12 + layout.x, ...r });
const TYPES = report('R1', 'Types', "select TYPES where {{region}} = 'All' or region = {{region}}", REGION);
const DAYS = report('R2', 'Days', 'select DAYS');
const TABLES = (more) => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [], silo_board_areas: [{ area_key: 'sales', label: 'Sales', slot: 70, open_href: '/v2/sales.html', active: true }],
  silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], report_email_schedules: [], supported_business_timezones: [],
  silo_build_versions: [], dashboard_filter_views: [],
  silo_builds: [{ id: 'b-1', title: 'Vendor tracker', company_entity_id: CO.id, created_by: USER, version: 1, shared: false, updated_at: '2026-12-20T10:00:00Z',
    spec: { sources: [], blocks: [{ type: 'grid', title: 'Vendors', columns: [{ name: 'Vendor', type: 'text' }] }] }, rows: [], schedule: null },
  { id: 'b-2', title: 'Launch notes', company_entity_id: CO.id, created_by: USER, version: 1, shared: false, updated_at: '2026-12-18T10:00:00Z',
    spec: { sources: [], blocks: [{ type: 'grid', title: 'Launches', columns: [{ name: 'Launch', type: 'text' }] }] }, rows: [], schedule: null }],
  dashboards_v: [
    { id: D1, name: 'Stock to buy', description: 'What to reorder', visibility: 'company', source: 'user', created_by: USER, created_by_name: 'Jenny', company_entity_id: CO.id, updated_at: '2026-12-21T10:00:00Z', filter_state: {}, widget_count: 5 },
    { id: D2, name: 'Sales week', description: null, visibility: 'company', source: 'system', created_by: null, created_by_name: 'SILO', updated_at: '2026-12-19T10:00:00Z', filter_state: {}, widget_count: 1 }],
  dashboard_widgets_v: [
    widget('K1', D1, 'Net sales', 'kpi', { y_field: 'net_sales', aggregate: 'sum', abbreviate: true }, { x: 0, y: 0, w: 6, h: 2 }, TYPES),
    widget('K2', D1, 'On hand', 'kpi', { y_field: 'on_hand', aggregate: 'sum' }, { x: 6, y: 0, w: 6, h: 2 }, TYPES),
    widget('C1', D1, 'Sales by day', 'line', { x_field: 'day_date', y_field: 'net_sales', measures: ['net_sales'], sort: 'x_asc' }, { x: 0, y: 2, w: 7, h: 4 }, DAYS),
    widget('C2', D1, 'On hand by type', 'bar', { x_field: 'product_type', y_field: 'on_hand' }, { x: 7, y: 2, w: 5, h: 4 }, TYPES),
    widget('T1', D1, 'Types', 'table', {}, { x: 0, y: 6, w: 12, h: 5 }, TYPES),
    widget('Z1', D2, 'Week sales', 'kpi', { y_field: 'net_sales', aggregate: 'sum' }, { x: 0, y: 0, w: 6, h: 2 }, DAYS)],
  ...more,
});
const RPC = {
  chat_run_readonly_query: (args) => {
    const q = String((args && args.query) || '');
    if (q.includes('DAYS')) return Array.from({ length: 14 }, (_, i) => ({ day_date: '2026-12-' + String(i + 1).padStart(2, '0'), net_sales: 40000 + (i * 7919) % 26000 }));
    if (!q.includes('TYPES')) return [];
    const all = [['Shorts', 'North', 530000, 4600], ['Tees', 'South', 520000, 5700], ['Hoodies', 'North', 200000, 900], ['Caps', 'South', 150000, 4100]]
      .map(([product_type, region, net_sales, on_hand]) => ({ product_type, region, net_sales, on_hand }));
    return q.includes("'North'") ? all.filter((r) => r.region === 'North') : all;
  },
  silo_business_timezone: () => 'America/Los_Angeles',
};
const EDGE = { 'silo-chat': { body: { answer: 'Hoodies first.', queries_run: [] } } };

const CANVAS = '/v2/today.html?canvas=beacon';
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 8000 });
const status = (page) => page.$eval('#status', (e) => (e.hidden ? '' : e.textContent));

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  const opts = (more) => ({ cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: EDGE, ...more });
  try {
    const base2 = TABLES();
    R.test('the boards offered are the ones the name fits', async () => {});
    const many = Array.from({ length: 101 }, (_, i) => ({ ...base2.silo_builds[1], id: 'n-' + i, title: 'Note ' + i, updated_at: '2026-12-21T10:00:00Z' }));
    const aging = (id, title, at) => ({ ...base2.silo_builds[1], id, title, updated_at: at });
    const fits = await suite.open(CANVAS, TABLES({
      silo_builds: [aging('a-new', 'AP – Aging', '2026-12-22T10:00:00Z'), aging('a-long', 'AP – Aging by vendor', '2026-12-22T09:00:00Z'), ...many, aging('a-old', 'AP Aging', '2026-01-02T10:00:00Z')],
      dashboards_v: [...base2.dashboards_v, { ...base2.dashboards_v[0], id: 'd-ap', name: 'AP aging board' }],
    }), opts());
    const offered = () => fits.evaluate(() => [...document.querySelectorAll('[data-build-list] tbody tr:not([hidden]) .sb-open')].map((b) => b.textContent));
    await fits.fill('.tc-cmd input', 'open AP aging'); await fits.press('.tc-cmd input', 'Enter');
    await until(fits, () => !!document.querySelector('[data-build-list] tbody tr'));
    R.eq(JSON.stringify((await offered()).sort()), JSON.stringify(['AP Aging', 'AP – Aging']), 'however each is punctuated, however old, and no longer name');
    await fits.fill('.sb-find', 'by vendor');
    R.eq(JSON.stringify(await offered()), JSON.stringify(['AP – Aging by vendor']), 'the box still searches the whole list');
    await fits.close();

    R.test('a list that cannot be read is not an empty one', async () => {});
    for (const table of ['silo_builds', 'dashboards_v']) {
      const half = await suite.open(CANVAS, TABLES({
        silo_builds: [{ ...base2.silo_builds[0], title: 'Stock to buy' }],
      }), opts());
      await half.evaluate((t) => { window.__FIXTURE_FAIL_ONCE__ = { [t]: true }; }, table);
      await half.fill('.tc-cmd input', 'open stock to buy'); await half.press('.tc-cmd input', 'Enter');
      await until(half, () => window.__EDGE_CALLS__.some((c) => c.name === 'silo-chat'));
      R.eq(await half.evaluate(() => document.querySelectorAll('[data-silo-build], #grid .dw').length), 0, table + ' failing sends it to SILO');
      await half.close();
    }

    R.test('the last thing asked for wins', async () => {});
    const race = await suite.open(CANVAS, TABLES(), opts());
    const tell = async (q) => { await race.fill('.tc-cmd input', q); await race.press('.tc-cmd input', 'Enter'); };
    const title = () => race.evaluate(() => (document.getElementById('headerName') || {}).textContent);
    // Holds the first read of a table (its columns matching) until let go.
    const hold = (table, cols) => race.evaluate(([t, c]) => {
      window.__HELD__ = null;
      window.__HOLD_READ__ = (q) => (!window.__HELD__ && q.table === t && q.columns === c ? new Promise((done) => { window.__HELD__ = done; }) : null);
    }, [table, cols]);
    const letGo = async () => { await race.evaluate(() => { window.__HOLD_READ__ = null; window.__HELD__(); }); await race.waitForTimeout(400); };
    await tell('open sales week');
    await until(race, () => (document.getElementById('headerName') || {}).textContent === 'Sales week');
    await hold('silo_builds', 'id, title');
    await tell('open vendor tracker');
    await until(race, () => !!window.__HELD__);
    await tell('open stock to buy');
    await until(race, () => (document.getElementById('headerName') || {}).textContent === 'Stock to buy');
    await letGo();
    R.eq(await race.locator('[data-silo-build]').count(), 0, 'a slow lookup does not open over a newer one');
    await race.evaluate(() => {
      const real = window.SiloBuilds;
      window.__HELD__ = null;
      window.SiloBuilds = { ...real, load: async (...a) => { const m = await real.load(...a); window.SiloBuilds = real; await new Promise((done) => { window.__HELD__ = done; }); return m; } };
    });
    await tell('open vendor tracker');
    await until(race, () => !!window.__HELD__);
    await tell('open sales week');
    await until(race, () => (document.getElementById('headerName') || {}).textContent === 'Sales week');
    await letGo();
    R.eq(await race.locator('[data-silo-build]').count(), 0, 'nor does a slow build');
    R.eq(await title(), 'Sales week');
    // An answer that arrives while a board is being found does not lose it.
    await race.evaluate(() => {
      const real = window.fetch;
      window.fetch = async (...a) => { const r = await real(...a); if (String(a[0] && a[0].url || a[0]).includes('silo-chat')) await new Promise((done) => { window.__ANSWER__ = done; }); return r; };
    });
    await tell('how did hoodies do');
    await until(race, () => !!window.__ANSWER__);
    await hold('silo_builds', 'id, title');
    await tell('open vendor tracker');
    await until(race, () => !!window.__HELD__);
    await race.evaluate(() => window.__ANSWER__());
    await until(race, () => !!document.querySelector('[data-ask="done"]'));
    await letGo();
    R.eq(await race.locator('[data-silo-build="b-1"]').count(), 1, 'an answer landing meanwhile does not lose the board');
    await race.close();

    R.test('an answer that comes late leaves the board that was opened', async () => {});
    const late = await suite.open(CANVAS, TABLES(), opts());
    await late.evaluate(() => {
      const real = window.fetch;
      window.fetch = async (...a) => { const r = await real(...a); if (String(a[0] && a[0].url || a[0]).includes('silo-chat')) await new Promise((done) => { window.__ANSWER__ = done; }); return r; };
    });
    await late.fill('.tc-cmd input', 'how did hoodies do'); await late.press('.tc-cmd input', 'Enter');
    await until(late, () => !!window.__ANSWER__);
    await late.fill('.tc-cmd input', 'open vendor tracker'); await late.press('.tc-cmd input', 'Enter');
    await until(late, () => !!document.querySelector('[data-silo-build="b-1"]'));
    await late.evaluate(() => window.__ANSWER__());
    await until(late, () => /SILO answered/.test(document.getElementById('status').textContent));
    await late.waitForTimeout(400);
    R.eq(await late.locator('[data-silo-build="b-1"]').filter({ visible: true }).count(), 1, 'the board is still there');
    R.eq(await late.locator('[data-ask]').filter({ visible: true }).count(), 0, 'and the answer is not over it');
    await late.close();

    R.test('whatever arrives late waits, and says so', async () => {});
    const HOME = { ...RPC, silo_findings_state: () => ({ on: true, live: true, covers: [] }), silo_findings_list: () => [], silo_today_desk: () => null, silo_operation_on_for_me: () => true };
    // Opens the canvas with SILO's answers held until let go, and reads held by name.
    const slow = async (answer, more, rpc) => {
      const p = await suite.open(CANVAS, TABLES(more), opts({ rpc: { ...HOME, ...rpc }, edge: { 'silo-chat': answer } }));
      await p.evaluate(() => {
        const real = window.fetch;
        window.fetch = async (...a) => { const r = await real(...a); if (String(a[0] && a[0].url || a[0]).includes('silo-chat')) await new Promise((done) => { window.__ANSWER__ = done; }); return r; };
        window.__HELD__ = {};
        window.__HOLD__ = (...tables) => { window.__HOLD_READ__ = (q) => (tables.includes(q.table) && !window.__HELD__[q.table] && (q.table !== 'silo_builds' || q.columns === 'id, title') ? new Promise((done) => { window.__HELD__[q.table] = done; }) : null); };
      });
      const act = {
        page: p,
        say: async (q) => { await p.fill('.tc-cmd input', q); await p.press('.tc-cmd input', 'Enter'); },
        asked: async (q) => { await act.say(q); await until(p, () => !!window.__ANSWER__); },
        answer: async () => { await p.evaluate(() => window.__ANSWER__()); await p.waitForTimeout(300); },
        held: (t) => until(p, (x) => !!window.__HELD__[x], t),
        free: async (t) => { await p.evaluate((x) => window.__HELD__[x](), t); await p.waitForTimeout(300); },
        board: () => until(p, () => !!document.querySelector('[data-silo-build="b-1"]')),
        onBoard: () => p.locator('[data-silo-build="b-1"]').count(),
        home: async () => { await p.locator('.tc-back', { hasText: 'Today' }).filter({ visible: true }).first().click(); await until(p, () => /Needs you/.test(document.querySelector('[data-head]').innerText)); },
        // Folded lists count: textContent, not what is unfolded.
        head: () => p.locator('[data-head]').textContent(),
        resume: () => p.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.dataset.pickup && /hoodies|which one/.test(b.textContent)).click()),
      };
      return act;
    };
    for (const [what, answer, said, note] of [
      ['a failure', { status: 500, body: { error: 'model down' } }, 'could not answer', 'Could not be answered'],
      ['a review', { body: { answer: 'x', queries_run: [], canvas_native_skill: { id: 'po_expected_arrival', values: { poName: 'PO-1' } } } }, 'SILO answered', 'Answered'],
      ['a build', { body: { answer: 'Here it is.', queries_run: [], canvas_build: { title: 'Hoodies', spec: { sources: [], blocks: [{ type: 'grid', title: 'Hoodies', columns: [{ name: 'Color', type: 'text' }] }] } } } }, 'SILO answered', 'Answered']]) {
      const s = await slow(answer);
      await s.asked('how did hoodies do'); await s.say('open vendor tracker'); await s.board(); await s.answer();
      R.ok(what + ' is said over the board', (await status(s.page)).includes(said), await status(s.page));
      R.eq(await s.onBoard(), 1, 'which stays');
      await s.home();
      R.ok('and waits on the home', (await s.head()).includes(note), await s.head());
      await s.page.close();
    }
    const po = await slow({ body: { answer: 'x', queries_run: [], canvas_native_skill: { id: 'purchase_order_draft' } } });
    await po.asked('how did hoodies do'); await po.page.evaluate(() => window.__HOLD__('silo_builds')); await po.say('open vendor tracker');
    await po.held('silo_builds'); await po.answer(); await po.free('silo_builds');
    R.eq(await po.onBoard(), 1, 'a purchase order arriving does not lose the board being found');
    await po.page.close();

    const CHAT = { beacon_chats: [{ id: 'c-1', company_entity_id: CO.id, created_by: USER, title: 'Old chat', archived_at: null, turns: [{ q: 'old q', request_id: 'r-1', at: '2026-12-21T17:00:00Z' }], updated_at: '2026-12-21T17:00:00Z' }],
      silo_chat_responses: [{ request_id: 'r-1', company_entity_id: CO.id, created_by: USER, http_status: 200, response: { answer: 'Old answer', queries_run: [] } }] };
    for (const first of ['silo_builds', 'silo_chat_responses']) {
      const s = await slow(EDGE['silo-chat'], CHAT);
      await until(s.page, () => !!document.querySelector('[data-chat]'));
      await s.page.evaluate(() => { window.__HOLD__('silo_builds', 'silo_chat_responses'); document.querySelector('[data-chat]').click(); });
      await s.say('open vendor tracker'); await s.held('silo_builds'); await s.held('silo_chat_responses');
      await s.free(first); await s.free(first === 'silo_builds' ? 'silo_chat_responses' : 'silo_builds');
      R.eq(await s.onBoard(), 1, 'a past chat opens over nothing asked for after it, ' + first + ' first');
      await s.page.close();
    }

    const twice = await slow(EDGE['silo-chat'], CHAT);
    await until(twice.page, () => !!document.querySelector('[data-chat]'));
    await twice.page.evaluate(() => {
      const waits = []; window.__ALL__ = () => waits.forEach((go) => go()); window.__WAITS__ = waits;
      window.__HOLD_READ__ = (q) => (q.table === 'silo_chat_responses' ? new Promise((done) => waits.push(done)) : null);
      document.querySelector('[data-chat]').click();
    });
    await until(twice.page, () => window.__WAITS__.length === 1);
    await twice.page.evaluate(() => document.querySelector('[data-chat]').click());
    await until(twice.page, () => window.__WAITS__.length === 2);
    await twice.page.evaluate(() => window.__ALL__());
    await until(twice.page, () => /Old answer/.test(document.querySelector('[data-head]').textContent));
    R.ok('a slow past chat pressed twice still opens', true);
    await twice.page.close();

    // A reload, with the person typing before the chats are read.
    const again = async (hold) => {
      const s = await slow(EDGE['silo-chat'], CHAT);
      await s.page.addInitScript(([u, c, tables]) => {
        sessionStorage.setItem('silo_beacon_thread_v1:' + u + ':' + c, JSON.stringify({ user: u, company: c, id: 'c-1', showAnswer: true, history: [{ role: 'user', content: 'old q' }, { role: 'assistant', content: 'Old answer' }] }));
        window.__HELD__ = {};
        window.__HOLD_READ__ = (q) => (tables.includes(q.table) && !window.__HELD__[q.table] && (q.table !== 'silo_builds' || q.columns === 'id, title') ? new Promise((done) => { window.__HELD__[q.table] = done; }) : null);
      }, [USER, CO.id, hold]);
      await s.page.reload(); await s.held('beacon_chats');
      return s;
    };
    const back = await again(['beacon_chats', 'silo_chat_responses']);
    await back.free('beacon_chats'); await back.held('silo_chat_responses'); await back.free('silo_chat_responses');
    R.ok('a reload comes back to its chat', /Old answer/.test(await back.head()), await back.head());
    await back.page.close();
    const typed = await again(['beacon_chats', 'silo_builds']);
    await typed.say('open vendor tracker'); await typed.held('silo_builds'); await typed.free('beacon_chats'); await typed.free('silo_builds');
    R.eq(await typed.onBoard(), 1, 'but not over a board asked for meanwhile');
    await typed.page.close();

    const left = await slow(EDGE['silo-chat']);
    await left.page.evaluate(() => window.__HOLD__('silo_builds')); await left.say('show me the returns dashboard'); await left.held('silo_builds');
    await left.page.evaluate(() => document.querySelector('.tc-workflows-open').click()); await left.free('silo_builds');
    R.eq(await left.page.inputValue('.tc-cmd input'), 'show me the returns dashboard', 'a question left behind before it was sent is back in the box');
    R.ok('and said', /Not asked/.test(await status(left.page)));
    await left.page.close();

    R.test('an answer reopened before it is whole', async () => {});
    const pic = await slow({ body: { answer: 'Hoodies first.', queries_run: ['select product_type, net_sales from TYPES_t'], successful_query_indices: [0] } });
    await pic.asked('how did hoodies do'); await pic.home();
    await pic.page.evaluate(() => { window.__PICTURE__ = new Promise((done) => { window.__DRAW__ = done; }); });
    await pic.answer();
    R.ok('it is still listed while its picture is read', /SILO is working on this/.test(await pic.head()), await pic.head());
    await pic.resume(); await until(pic.page, () => !!document.querySelector('[data-ask="done"]'));
    R.ok('and says the picture is coming', /Loading the evidence/.test(await pic.head()), await pic.head());
    await pic.page.evaluate(() => window.__DRAW__());
    await until(pic.page, () => /530k/.test(document.querySelector('[data-head]').innerText));
    await pic.page.close();

    const read = await slow({ body: { answer: 'Hoodies first.', queries_run: ['select product_type, net_sales from TYPES_t'], successful_query_indices: [0] } });
    await read.page.evaluate(() => { window.__PICTURE__ = new Promise((done) => { window.__DRAW__ = done; }); });
    await read.asked('how did hoodies do'); await read.answer(); await until(read.page, () => !!document.querySelector('[data-ask="done"]'));
    await read.home(); await read.page.evaluate(() => window.__DRAW__()); await read.page.waitForTimeout(400);
    R.ok('an answer already read is not announced when its picture lands', !/SILO answered/.test(await status(read.page)) && !/how did hoodies doChat · (Answered|SILO)/.test(await read.head()), await status(read.page) + ' | ' + await read.head());
    await read.page.close();

    const BILLS = [{ check_key: 'money.bills_due', area_key: 'sales', title: 'Bills falling due', slot: 50, origin: 'shipped', active: true,
      query: "select 'BILLDAYS' as m from t where company_entity_id = {{company}}", drill_by: 'day', drill_query: "select 'DRILL' as m, {{key}} as k from t where company_entity_id = {{company}}" }];
    const drill = await slow({ body: { answer: 'The first one.', queries_run: [] } }, { silo_today_checks: BILLS }, { chat_run_readonly_query: (args) => {
      const s = String(args.query || '');
      if (s.includes('BILLDAYS')) return ['2026-12-15', '2026-12-16', '2026-12-17'].map((day, i) => ({ headline: '$300,000 of bills fall due.', stake_usd: 300000, stake_label: 'x', forecast: null, as_of: new Date().toISOString(), records: [], watch: 'w', open_href: '/v2/request_manager.html', day, amount: [5, 9, 3][i] * 1000 }));
      return s.includes('DRILL') ? [{ record_id: 'b1', label: 'MTAR', detail: '1', day: '2026-12-16', amount: 5, status: 'approved', status_tone: 'ok', can: [], batch: [] }] : [];
    } });
    await until(drill.page, () => [...document.querySelectorAll('[data-head] button')].some((b) => /of bills fall due/.test(b.textContent)));
    await drill.page.evaluate(() => [...document.querySelectorAll('[data-head] button')].find((b) => /of bills fall due/.test(b.textContent)).click());
    await until(drill.page, () => !!document.querySelector('rect.tc-part'));
    await drill.page.evaluate(() => document.querySelector('rect.tc-part').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await until(drill.page, () => !!document.querySelector('[data-drill] table'));
    await drill.asked('which one is late'); await drill.say('open vendor tracker'); await drill.board(); await drill.home();
    await drill.resume(); await until(drill.page, () => !!document.querySelector('[data-ask="reading"]')); await drill.answer();
    R.ok('a question about a list is read where it was reopened', /The first one/.test(await drill.head()), await drill.head());
    await drill.home();
    R.ok('and is not called unread after', !/which one is lateChat · (Answered|SILO)/.test(await drill.head()), await drill.head());
    await drill.page.close();

    R.test('a match that cannot be read again is said', async () => {});
    const dark = await suite.open(CANVAS, TABLES(), opts());
    await dark.evaluate(() => {
      const real = window.SiloBuilds, down = { data: null, error: { message: 'down' } };
      const read = () => { const x = { then: (f, g) => Promise.resolve({ ...down }).then(f, g) }; ['select', 'eq', 'order', 'limit', 'in'].forEach((k) => { x[k] = () => x; }); return x; };
      window.SiloBuilds = { ...real, list: (host, o) => real.list(host, { ...o, db: { from: read, rpc: async () => ({ ...down }) } }) };
      document.querySelector('.tc-workflows-open').click();
    });
    await dark.locator('.tc-workflow-nav button', { hasText: 'Boards' }).click();
    await until(dark, () => !!document.querySelector('.sb-error'));
    R.ok('every list that could not be read is named', /Builds, shared boards, dashboards could not be read/.test(await dark.locator('.sb-error').innerText()), await dark.locator('.sb-error').innerText());
    await dark.close();
    const lost = await suite.open(CANVAS, TABLES({ silo_builds: [{ ...base2.silo_builds[0], id: 'b-9' }] }), opts({ rpc: { ...RPC,
      silo_builds_shared: () => [{ id: 's-1', title: 'Vendor Tracker', created_by: 'other', shared: true, updated_at: '2026-12-01T10:00:00Z', spec: { sources: [], blocks: [] } }] } }));
    await lost.evaluate(() => {
      const real = window.SiloBuilds;
      window.SiloBuilds = { ...real, list: (host, o) => real.list(host, { ...o, db: { from: (t) => o.db.from(t),
        rpc: (n, a) => (window.__SECOND__ = (window.__SECOND__ || 0) + 1) === 1 ? Promise.resolve({ data: null, error: { message: 'down' } }) : o.db.rpc(n, a) } }) };
    });
    await lost.fill('.tc-cmd input', 'open vendor tracker'); await lost.press('.tc-cmd input', 'Enter');
    await until(lost, () => !!document.querySelector('[data-build-list] tbody tr'));
    R.ok('the shared boards that could not be read are named', /Shared boards could not be read/.test(await lost.locator('[data-build-list]').innerText()));
    await lost.locator('[data-build-list] button', { hasText: 'Try again' }).click();
    await until(lost, () => document.querySelectorAll('[data-build-list] tbody tr:not([hidden])').length === 2);
    R.eq(await lost.locator('[data-build-list] .sb-error').count(), 0, 'and trying again brings both');
    await lost.close();
  } catch (e) {
    R.ok('suite ran without throwing', false, String(e && e.stack || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
