/* The canvas says what SILO is really reading, then keeps one quiet line of it.
 *
 *   1. while a question is read, only the sources the server recorded are
 *      named, with the state each one is in; before the first one, none is
 *   2. the answer's foot is three small presses and one closed list of
 *      sources: read, nothing matched, partly read, could not be read
 *   3. no statement, table name or id is ever shown
 *   4. the old behaviours stand: Save opens the build, Schedule its schedule,
 *      Share puts the ask in the bar, Enter still saves
 *   5. Today's watching line stays off an answer
 *   6. it fits a phone, light and dark
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-sources');
const MUT = process.env.TODAY_SOURCES_MUTATION || '';
const MUTATIONS = {
  // A list invented before the server has said anything.
  invented: ['/today-canvas.js', 'liveSources(asked, a.live);', "liveSources(asked, a.live || [{ label: 'Purchase orders', state: 'checking' }]);"],
  // The server's row never read.
  nofollow: ['/today-ask.js', 'if (o.onProgress) void follow(', 'if (false) void follow('],
  // A source that failed shown as read.
  allread: ['/today-canvas.js', "x.state === 'unavailable' ? 'Couldn’t be read'", "x.state === 'never' ? ''"],
  // An empty source shown as if it held something.
  emptyread: ['/today-canvas.js', "x.empty ? 'Nothing matched' : 'Read'", "'Read'"],
  // The watching line back under the answer.
  watchline: ['/today-canvas.css', '.tc-preview-beacon.tc-at-work :is(.tc-now, [data-rest]) { display: none; }', ''],
  // The list shut again by the next redraw.
  shuts: ['/today-canvas.js', 'work.open = !!a.sourcesOpen;', ''],
  // Stop only leaves the question.
  onlyhides: ['/today-canvas.js', 'if (!a.requestId) return status(', 'if (true) return status('],
  // Enter no longer saves.
  noenter: ['/today-canvas.js', "if (!acts.length) saveB.setAttribute('data-primary', '');", ''],
};
const transform = (rel, source) => {
  const m = MUTATIONS[MUT];
  if (!m || !rel.endsWith(m[0])) return source;
  if (source.split(m[1]).length !== 2) { console.error('pattern missing for ' + MUT); process.exit(3); }
  return source.replace(m[1], m[2]);
};

const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const TABLES = () => ({
  profiles: [{ id: 'test-user', name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: 'test-user', entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [], silo_board_areas: [{ area_key: 'ap', label: 'Money owed', slot: 10, open_href: '/v2/request_manager.html', active: true }],
  silo_today_event_sources: [{ table_name: 'payment_requests', area_key: 'ap', noun: 'payment request', nouns: 'payment requests', active: true }],
  silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [], company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], silo_chat_progress: [], silo_builds: [], dashboards_v: [],
  silo_record_types: [], silo_action_capabilities: [],
});
const RPC = { chat_run_readonly_query: (args) => (/BILLS/.test(String(args && args.query))
  ? { __delay: 2500, rows: [{ vendor: 'Northwind', amount: 1210 }, { vendor: 'Contoso', amount: 86 }] } : []) };
const SQL = 'select vendor, amount from public.payment_requests where BILLS';
const ANSWER = { answer: 'Two bills are due this week: **$1,296** in total.', queries_run: ['select x from public.secret_table where NOTHING', SQL], successful_query_indices: [0, 1],
  sources_checked: [
    { label: 'Bills and payment requests', state: 'read', read_at: '2026-12-23T23:21:00Z' },
    { label: 'Purchase orders', state: 'read', read_at: '2026-12-23T23:21:02Z', empty: true },
    { label: 'Gmail', state: 'unavailable' },
    { label: 'Inventory', state: 'partial', read_at: '2026-12-23T23:21:03Z' },
    { label: 'Made up', state: 'guessed' }] };

(async () => {
  const suite = await startSuite({ viewport: { width: 390, height: 844 }, transform, secureContext: true });
  const open = (edge) => suite.open('/v2/today.html?canvas=beacon', TABLES(), { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge: { 'silo-chat': edge } });
  const ask = async (p, q) => { await p.fill('.tc-cmd input', q); await p.press('.tc-cmd input', 'Enter'); };
  const wait = (p, fn, arg, ms) => p.waitForFunction(fn, arg, { timeout: ms || 7000 });
  const list = (p, sel) => p.$$eval(sel + ' .tc-src', (n) => n.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
  const shot = async (p, name) => { if (process.env.TODAY_SOURCES_SHOTS) { await p.waitForTimeout(700); await p.screenshot({ path: process.env.TODAY_SOURCES_SHOTS + '/' + name + '.png', fullPage: true }); } };
  const tell = (p, sources) => p.evaluate((s) => {
    const id = window.__EDGE_CALLS__.filter((c) => c.name === 'silo-chat').pop().body.request_id;
    window.__FIXTURE_TABLES__.silo_chat_progress.splice(0, 9, { request_id: id, sources: s });
  }, sources);
  try {
    R.test('1. only what is really being read', async () => {});
    const p = await open({ status: 202, body: { pending: true } });
    await ask(p, 'what bills are due?');
    await wait(p, () => !!document.querySelector('[data-ask="reading"]'));
    await p.waitForTimeout(1800);
    R.eq((await list(p, '[data-live-sources]')).length, 0, 'nothing is named before the server names it');
    R.has(await p.textContent('[data-ask="reading"]'), 'Reading your question…');
    await tell(p, [{ label: 'Bills and payment requests', state: 'checking' }]);
    await wait(p, () => document.querySelectorAll('[data-live-sources] .tc-src').length === 1);
    R.eq(JSON.stringify(await list(p, '[data-live-sources]')), '["Bills and payment requestsChecking…"]');
    R.eq(await p.isVisible('.tc-sheet--busy'), false, 'the plain line gives way to it');
    await tell(p, [{ label: 'Bills and payment requests', state: 'read', read_at: '2026-12-23T23:21:00Z' }, { label: 'Gmail', state: 'unavailable' }, { label: 'Purchase orders', state: 'checking' }]);
    await wait(p, () => document.querySelectorAll('[data-live-sources] .tc-src').length === 3);
    const live = await list(p, '[data-live-sources]');
    R.ok('read, failed and still checking are told apart', /^✓Bills and payment requestsRead \d/.test(live[0]) && live[1] === '!GmailCouldn’t be read' && live[2] === 'Purchase ordersChecking…', JSON.stringify(live));
    await shot(p, 'reading-phone');
    await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await shot(p, 'reading-phone-dark');
    await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    await p.evaluate((a) => {
      const id = window.__EDGE_CALLS__.filter((c) => c.name === 'silo-chat').pop().body.request_id;
      window.__FIXTURE_TABLES__.silo_chat_progress.length = 0;
      window.__FIXTURE_TABLES__.silo_chat_responses.push({ request_id: id, http_status: 200, response: a });
    }, ANSWER);
    await wait(p, () => !!document.querySelector('[data-ask="done"] .tc-acts'));
    R.eq(await p.locator('[data-live-sources]').count(), 0, 'the live list ends with the answer');

    R.test('2. a quiet foot', async () => {});
    R.eq(JSON.stringify(await p.$$eval('.tc-acts button', (n) => n.map((b) => b.getAttribute('aria-label')))), '["Save","Schedule","Share"]');
    const acts = await p.$$eval('.tc-acts button', (n) => n.map((b) => { const r = b.getBoundingClientRect(); return { y: r.top, h: r.height, w: r.width }; }));
    R.ok('one row of small presses, each a thumb high', acts.every((b) => b.y === acts[0].y && b.h >= 44 && b.w < 140), JSON.stringify(acts));
    R.eq(await p.$eval('.tc-ask-work > summary', (e) => e.textContent), 'Sources checked · 42 not fully read');
    R.eq(await p.$eval('.tc-ask-work', (e) => e.open), false, 'closed until asked for');
    R.eq(await p.locator('.tc-focus-ask .tc-scope-k').count(), 0, 'no separate read count');
    await shot(p, 'answer-phone');
    await p.click('.tc-ask-work > summary');
    const said = await list(p, '.tc-ask-work');
    R.ok('each source says what came of it', said.length === 4 && /Read \d/.test(said[0]) && /Nothing matched/.test(said[1]) && said[2] === '!GmailCouldn’t be read' && /Partly read/.test(said[3]), JSON.stringify(said));

    R.test('3. no statement, table or id', async () => {});
    const words = await p.textContent('.tc-focus-ask');
    R.ok('none on the page', !/select |secret_table|payment_requests|public\.|came back with no rows|Made up/i.test(words), words.slice(-400));

    R.test('5. Today\'s watching line', async () => {});
    R.eq(await p.isVisible('.tc-now'), false, 'is not under an answer');

    R.test('6. a phone, light and dark', async () => {});
    for (const w of [390, 320]) {
      await p.setViewportSize({ width: w, height: 844 });
      R.ok('nothing overflows at ' + w, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      R.ok('one row at ' + w, new Set(await p.$$eval('.tc-acts button', (n) => n.map((b) => b.getBoundingClientRect().top))).size === 1);
    }
    await p.setViewportSize({ width: 390, height: 844 });
    await wait(p, () => !!document.querySelector('.tc-sheet--ask svg.tc-viz'));
    R.eq(await p.$eval('.tc-ask-work', (e) => e.open), true, 'the list stays open through a redraw');
    for (const theme of ['light', 'dark']) {
      await p.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      const low = await p.evaluate(() => {
        const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const px = (v) => { c.clearRect(0, 0, 1, 1); c.fillStyle = v; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data]; };
        const lum = (r) => r.slice(0, 3).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
        const back = (e) => { for (; e; e = e.parentElement) { const b = px(getComputedStyle(e).backgroundColor); if (b[3] === 255) return b; } return [255, 255, 255, 255]; };
        return [...document.querySelectorAll('.tc-act, .tc-ask-work > summary, .tc-src-missed, .tc-src-name, .tc-src-state')].map((e) => {
          const a = lum(px(getComputedStyle(e).color)), b = lum(back(e)); return [e.className, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)];
        }).filter((x) => x[1] < 4.5);
      });
      R.eq(JSON.stringify(low), '[]', 'every word is readable, ' + theme);
      await shot(p, 'answer-phone-open-' + theme);
    }
    await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));

    R.test('4. the presses do what they did', async () => {});
    await p.click('[data-send]');
    R.eq(await p.inputValue('.tc-cmd input'), 'Email this answer to ');
    await p.fill('.tc-cmd input', '');
    await p.evaluate(() => document.activeElement.blur());
    await p.keyboard.press('Enter');
    await wait(p, () => !!document.querySelector('[data-canvas-build]'));
    R.ok('Enter saves, as before', await p.locator('[data-canvas-build]').isVisible());
    await p.close();

    const wide = await open({ body: ANSWER });
    await wide.setViewportSize({ width: 1440, height: 900 });
    await ask(wide, 'what bills are due?');
    await wait(wide, () => !!document.querySelector('.tc-acts'));
    await wide.waitForTimeout(400);
    await shot(wide, 'answer-desktop');
    await wide.click('[data-build-schedule-answer]');
    await wait(wide, () => !!document.querySelector('[data-canvas-build]'));
    R.ok('Schedule opens the build with its schedule', await wide.locator('[data-canvas-build] :is(select, input[type="time"])').first().isVisible());
    await wide.close();

    R.test('an answer from before the list', async () => {});
    const old = await open({ body: { ...ANSWER, sources_checked: undefined, successful_query_indices: [1] } });
    await ask(old, 'what bills are due?');
    await wait(old, () => !!document.querySelector('.tc-ask-work'));
    await old.click('.tc-ask-work > summary');
    R.eq(JSON.stringify(await list(old, '.tc-ask-work')), JSON.stringify(['!Other SILO recordsCouldn’t be read', '✓Payment requestsRead']), 'says only what its own statements show');
    await old.close();

    R.test('no source at all', async () => {});
    const none = await open({ body: { answer: 'Hello. What would you like to look at?', queries_run: [], successful_query_indices: [] } });
    await ask(none, 'hi');
    await wait(none, () => !!document.querySelector('[data-ask="done"]'));
    R.eq(await none.locator('.tc-ask-work').count(), 0, 'claims none');
    await none.close();

    R.test('Stop ends it, and says so', async () => {});
    const stopped = await open({ status: 202, body: { pending: true } });
    await ask(stopped, 'what bills are due?');
    await stopped.waitForFunction(() => window.__EDGE_CALLS__.some((c) => c.name === 'silo-chat'));
    await stopped.locator('[data-ask="reading"]').getByRole('button', { name: 'Stop' }).click();
    await wait(stopped, () => /Stopped\. Anything already started will still finish/.test(document.querySelector('#status')?.textContent || ''));
    const mark = await stopped.evaluate(() => ({ id: window.__EDGE_CALLS__.filter((c) => c.name === 'silo-chat').pop().body.request_id,
      rows: window.__QUERIES__.filter((q) => q.table === 'silo_chat_progress' && q._op === 'upsert').map((q) => q.rows) }));
    R.ok('its own question, in this company, once', mark.rows.length === 1 && mark.rows[0].request_id === mark.id && mark.rows[0].company_entity_id === CO.id && !!mark.rows[0].stopped_at && !('sources' in mark.rows[0]), JSON.stringify(mark));
    // The page fades from one view to the next, so the old one goes a moment later.
    await wait(stopped, () => !document.querySelector('[data-ask]'));
    await stopped.close();
  } catch (error) { R.ok('no error stopped the suite', false, String((error && error.stack) || error)); }
  finally { await suite.close(); }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
