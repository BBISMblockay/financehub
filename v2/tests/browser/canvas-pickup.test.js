/* "Pick up where you left off" on the canvas home (v2/canvas-pickup.js).
 *
 *   1. straight under what needs them, up to three of their OWN chats, boards
 *      and trackers, newest first; another person's never, and a scheduled run
 *      is not the person's work
 *   2. each opens the thing it names; work not saved leads and is said once
 *   3. on a phone too, and not again under "Everything else"; with SILO's own
 *      findings on or off
 *   4. nothing to pick up, or a list that could not be read: no section
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('canvas-pickup');
const MUT = process.env.CANVAS_PICKUP_MUTATION || '';
const JS = '/canvas-pickup.js', PAGE = '/today-canvas.js';
const MUTATIONS = {
  // A scheduled run brings its build to the top.
  runiswork: [JS, "mine('silo_build_versions', 'build_id, created_at').order('created_at'", "mine('silo_builds', 'id, updated_at').order('updated_at'"],
  // Chosen among what ran last, not what they changed last.
  crowdedout: [JS, 'var top = Object.keys(last).map(', "var ran = (await mine('silo_builds', 'id').order('updated_at', { ascending: false }).limit(100)).data.map(function (b) { return b.id; }); var top = Object.keys(last).filter(function (id) { return ran.indexOf(id) >= 0; }).map("],
  stillthere: [PAGE, 'S.pickups = (S.pickups || []).filter(function (x) { return x.id !== id; });', ''],
  latesave: [PAGE, "if (beaconLanding()) { render(); void loadPickups().catch(function () {}); }\n      }, onDeleted", '}, onDeleted'],
  olderwins: [PAGE, 'S.pickupTurn !== turn || ', ''],
  everyones: [JS, ".eq('created_by', userId)", ''],
  endless: [JS, 'open.concat(rest).slice(0, SHOWN)', 'open.concat(rest)'],
  oldestfirst: [JS, 'return String(b.at) > String(a.at) ? 1', 'return String(b.at) > String(a.at) ? -1'],
  saidtwice: [JS, 'held.indexOf(x.id) < 0', 'true'],
  unsavedlast: [JS, 'open.concat(rest).slice', 'rest.concat(open).slice'],
  emptybox: [JS, 'if (!items || !items.length) return null;', 'items = items || [];'],
  guesses: [JS, 'if (bad) throw bad.error;', ''],
  neverback: [PAGE, 'if (!wasHome && beaconLanding()) void loadPickups()', 'if (false) void loadPickups()'],
  listonly: [PAGE, 'if (mine) pane.appendChild(mine);', ''],
  crammed: ['/canvas-finish.css', '.tc-pickup { margin-top: 28px; }', '.tc-pickup { margin-top: 4px; }'],
  wrongdoor: [PAGE, "if (x.kind === 'chat') void openChat(x.id); else if (x.build)", "if (x.kind === 'chat') void openChat(x.id); else if (false)"],
};
if (MUT && !MUTATIONS[MUT]) { console.error('Unknown mutation ' + MUT); process.exit(3); }
const transform = (rel, source) => {
  const m = MUTATIONS[MUT];
  if (!m || !rel.endsWith(m[0])) return source;
  if (source.split(m[1]).length !== 2) throw new Error('Mutation ' + MUT + ' pattern missing, or not unique');
  return source.replace(m[1], m[2]);
};

const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const ME = 'test-user', MATE = 'someone-else';
const D = '22222222-2222-4222-8222-222222222221';
const own = (x) => ({ company_entity_id: CO.id, created_by: ME, ...x });
const at = (d) => `2026-12-${d}T18:00:00.000Z`;
const grid = { sources: [], blocks: [{ type: 'grid', title: 'Bills', columns: [{ name: 'Vendor', type: 'text' }, { name: 'Notes', type: 'text' }] }] };
const build = (id, title, made, moved, more) => own({ id, title, version: 1, shared: false, schedule: null, spec: grid, rows: [{ _key: 'k1', Vendor: 'Beam', Notes: '' }], created_at: made, updated_at: moved, ...more });
const TABLES = (more) => ({
  profiles: [{ id: ME, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: ME, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [], silo_board_areas: [{ area_key: 'cash', label: 'Cash', slot: 10, open_href: '/v2/tasks.html', active: true }],
  silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [], company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], silo_record_types: [], silo_action_capabilities: [], silo_chat_audit_log: [],
  dashboard_filter_views: [], report_email_schedules: [],
  // "Nightly" last ran on the 28th; its owner last touched it on the 3rd.
  silo_builds: [build('b-run', 'Nightly emails', at('01'), at('28'), { last_run_at: at('28') }), build('b-1', 'Bills to clear', at('02'), at('27')),
    { ...build('b-x', 'Not yours', at('28'), at('28')), created_by: MATE }],
  silo_build_versions: [{ ...own({ build_id: 'b-run', created_at: at('28') }), created_by: null }, own({ build_id: 'b-1', created_at: at('27') }), own({ build_id: 'b-run', created_at: at('03') })],
  dashboards_v: [own({ id: D, name: 'Weekly trading', description: null, visibility: 'company', source: 'user', created_by_name: 'Jenny', updated_at: at('26'), filter_state: {}, widget_count: 0 }),
    { ...own({ id: 'd-x', name: 'Their board', updated_at: at('28') }), created_by: MATE }],
  dashboard_widgets_v: [],
  beacon_chats: [own({ id: 'c-1', title: 'Which orders land first?', turns: [{ q: 'Which orders land first?', request_id: 'r-1', at: at('25') }], updated_at: at('25'), archived_at: null }),
    own({ id: 'c-0', title: 'An older one', turns: [], updated_at: at('04'), archived_at: null })],
  ...more,
});
const RPC = { chat_run_readonly_query: () => [], silo_build_run_now: () => null };
const FOUND = { ...RPC, silo_findings_state: () => ({ on: true, live: true, reading: 0, covers: [], unread: [], checked_at: '2026-12-28T15:00:00Z', expires_at: '2030-01-01T00:00:00Z' }), silo_findings_list: () => [], silo_today_desk: () => null };

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  const open = async (tables, rpc, q) => {
    const p = await suite.open('/v2/today.html?canvas=beacon' + (q || ''), tables, { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: rpc || RPC });
    return p;
  };
  const seen = (p) => p.locator('.tc-pickup-row').evaluateAll((es) => es.map((e) => e.querySelector('.tc-pickup-words').firstChild.textContent + ' | ' + e.querySelector('small').textContent.replace(/, 2026$/, '')));
  const rows = (p, n) => p.waitForFunction((x) => document.querySelectorAll('.tc-pickup-row').length === x, n, { timeout: 6000 }).catch(() => {});
  const THREE = ['Bills to clear | Tracker · Dec 27', 'Weekly trading | Board · Dec 26', 'Which orders land first? | Chat · Dec 25'];
  const home = (p) => p.locator('.tc-back', { hasText: 'Today' }).filter({ visible: true }).first().click();
  try {
    for (const [what, rpc] of [['with findings off', RPC], ['with findings on', FOUND]]) {
      R.test('1. their own, newest first, ' + what, async () => {});
      const p = await open(TABLES(), rpc);
      await rows(p, 3);
      R.eq((await seen(p)).join('; '), THREE.join('; '), 'three of their own, by when they worked on them');
      R.ok('under what needs them', await p.evaluate(() => { const h = document.querySelector('#tc-beacon-attention'), s = document.querySelector('.tc-pickup'); return !!s && !!(h.compareDocumentPosition(s) & 4) && s.closest('.tc-beacon-landing') !== null; }));
      R.eq(await p.locator('.tc-pickup').count(), 1, 'once');

      R.test('2. each opens what it names, ' + what, async () => {});
      await p.click('[data-pickup="tracker:b-1"]');
      R.ok('the tracker', await p.waitForSelector('[data-silo-build="b-1"], [data-build-grid]', { timeout: 6000 }).then(() => true, () => false));
      await p.locator('[data-build-grid] tbody tr').first().waitFor({ timeout: 6000 }).catch(() => {});
      await p.evaluate((x) => { window.__FIXTURE_TABLES__.silo_build_versions.unshift(x); }, own({ build_id: 'b-run', created_at: at('29') }));
      await home(p);
      await p.waitForFunction(() => /Nightly/.test((document.querySelector('.tc-pickup-row') || {}).textContent), null, { timeout: 4000 }).catch(() => {});
      R.eq((await seen(p))[0].split(' | ')[0], 'Nightly emails', 'back home, what was just worked on leads');
      await p.click('[data-pickup="board:' + D + '"]');
      R.ok('the board', await p.waitForFunction((d) => new URL(location.href).searchParams.get('board') === d, D, { timeout: 6000 }).then(() => true, () => false));
      await home(p);
      await p.close();
    }

    R.test('2. work not saved leads', async () => {});
    const items = await open(TABLES());
    await rows(items, 3);
    R.eq(JSON.stringify(await items.evaluate(() => window.SiloPickup.merge([{ key: 'build:x', of: 'b-1', kind: 'tracker', title: 'Bills to clear', note: 'Not saved' }],
      [{ id: 'c-1', title: 'A chat', updated_at: '2026-12-25T18:00:00Z' }], [{ kind: 'tracker', id: 'b-1', title: 'Bills to clear', at: '2026-12-27T18:00:00Z' }, { kind: 'board', id: 'd', title: 'Weekly', at: '2026-12-26T18:00:00Z' }]).map((x) => x.key))),
    JSON.stringify(['build:x', 'board:d', 'chat:c-1']), 'first, and its saved copy is not said again');
    await items.click('[data-pickup="chat:c-1"]');
    R.ok('a chat opens', await items.waitForFunction(() => /Which orders land first/.test(document.querySelector('[data-head]').textContent) && !document.querySelector('.tc-pickup'), null, { timeout: 6000 }).then(() => true, () => false));
    await items.close();

    R.test('It keeps up with what they do', async () => {});
    const crowd = Array.from({ length: 120 }, (_, i) => build('b-r' + i, 'Runner ' + i, at('01'), at('28')));
    const many = TABLES(); many.silo_builds = [...crowd, ...many.silo_builds];
    const busy = await open(many);
    await rows(busy, 3);
    R.eq((await seen(busy))[0], THREE[0], 'a hundred trackers that ran since do not crowd out the one they changed');
    await busy.close();

    const gone = await open(TABLES());
    await rows(gone, 3);
    await gone.evaluate(() => { window.SiloPickup = { ...window.SiloPickup, load: () => new Promise(() => {}) }; });
    await gone.click('.tc-workflows-open');
    await gone.locator('.tc-workflow-nav button', { hasText: /^Boards$/ }).click();
    const row = gone.locator('tr', { hasText: 'Bills to clear' });
    await row.locator('[data-build-delete]').click(); await row.locator('[data-build-delete-yes]').click();
    await gone.waitForFunction(() => /Deleted “Bills to clear”/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
    await gone.waitForTimeout(200);
    R.eq(await gone.locator('[data-pickup="tracker:b-1"]').count(), 0, 'one deleted from the library leaves the home behind it');
    await gone.close();

    const late = await open(TABLES());
    await rows(late, 3);
    await late.click('[data-pickup="tracker:b-1"]');
    const note = late.locator('[data-build-grid] tbody tr input[aria-label="Notes"]').first();
    await note.waitFor({ timeout: 6000 });
    await late.evaluate(() => { window.__LOADS__ = []; window.SiloPickup = { ...window.SiloPickup, load: () => new Promise((done) => window.__LOADS__.push(done)) }; });
    await note.fill('Called them'); await home(late);
    await late.waitForFunction(() => window.__LOADS__.length >= 2, null, { timeout: 8000 }).catch(() => {});
    R.ok('a save that lands after they went home is read again', await late.evaluate(() => window.__LOADS__.length >= 2));
    await late.evaluate(() => { const item = (title) => [{ kind: 'tracker', id: title, title, at: '2026-12-29T18:00:00Z', build: true }]; const l = window.__LOADS__; l[l.length - 1](item('Newer')); setTimeout(() => l[0](item('Older')), 50); });
    await late.waitForTimeout(400);
    R.eq((await seen(late))[0].split(' | ')[0], 'Newer', 'and an older read that answers last changes nothing');
    await late.close();

    R.test('Its heading stands as clear of the box above as the first one does', async () => {});
    const checks = Array.from({ length: 7 }, (_, i) => ({ check_key: 'x.c' + i, area_key: 'cash', title: 'Check ' + i, slot: i, origin: 'shipped', active: true, query: `select 'X${i}' as m from t where company_entity_id = {{company}}` }));
    const long = await open(TABLES({ silo_today_checks: checks }), { ...RPC, chat_run_readonly_query: () => [{ headline: 'Bills are due.', stake_usd: null, stake_label: null, forecast: null, as_of: new Date().toISOString(), records: [], watch: 'w', open_href: null, day: '2026-12-28', amount: 1 }] });
    await rows(long, 3);
    await long.locator('.tc-beacon-queue-more > summary').click({ timeout: 4000 });
    const gap = await long.evaluate(() => {
      const box = (s) => document.querySelector(s).getBoundingClientRect();
      return { first: box('#tc-beacon-attention').top - box('.tc-cmd').bottom, mine: box('.tc-pickup h2').top - box('.tc-beacon-queue-more .tc-beacon-queue').bottom };
    });
    R.ok('with the rest of the list open', Math.abs(gap.mine - gap.first) <= 4);
    await long.close();

    R.test('3. on a phone', async () => {});
    const ph = await open(TABLES(), FOUND);
    await ph.setViewportSize({ width: 390, height: 844 });
    await rows(ph, 3);
    R.eq((await seen(ph)).join('; '), THREE.join('; '), 'the same three');
    R.ok('a thumb can press each, and nothing scrolls sideways', await ph.evaluate(() => [...document.querySelectorAll('.tc-pickup-row')].every((e) => e.getBoundingClientRect().height >= 44) && document.documentElement.scrollWidth <= innerWidth));
    R.eq(await ph.evaluate(() => document.body.textContent.split('Pick up where you left off').length - 1), 1, 'and not again under everything else');
    await ph.close();

    R.test('4. nothing to say, nothing shown', async () => {});
    const none = await open(TABLES({ silo_builds: [], silo_build_versions: [], dashboards_v: [], beacon_chats: [] }), FOUND);
    await none.waitForSelector('#tc-beacon-attention'); await none.waitForTimeout(500);
    R.eq(await none.locator('.tc-pickup').count(), 0, 'no empty box');
    await none.close();
    const bad = await open(TABLES({ beacon_chats: [] }), { ...RPC, });
    await rows(bad, 3);
    R.eq(await bad.evaluate(async () => { const db = { from: (t) => { const q = { select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => q, then: (ok) => ok(t === 'silo_build_versions' ? { error: new Error('down') } : { data: [] }) }; return q; } }; return window.SiloPickup.load(db, 'c', 'u').then(() => 'shown', (e) => e.message); }), 'down', 'a date that could not be read is not guessed');
    await bad.close();
  } catch (error) { R.ok('no error stopped the suite', false, String((error && error.stack) || error)); }
  finally { await suite.close(); }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
