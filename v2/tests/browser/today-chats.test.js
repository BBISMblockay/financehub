/* /v2/today.html?canvas=beacon — chats a person can come back to.
 *
 * Blake, 2026-12-21: "hard to recover from chat, things like 'dissapear' when
 * refreshed or come back to chat. chat needs a button, new chat etc." Signed
 * off on the mockup the same day (https://claude.ai/artifact/89HzWwEiPKcEXqE5t6YKNU).
 *
 * What this suite holds:
 *   1. the person's own past chats are listed, with New chat
 *   2. an answered question saves the chat: its conversation id, a title from
 *      the first question, and the turn with its answer's request id -- never
 *      the answer itself
 *   3. a past chat opens WHOLE: the last answer's board is drawn again from
 *      the stored response, and an approval from history is never offered
 *   4. New chat starts a fresh conversation
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('today-chats');

const MUT = process.env.TODAY_CHATS_MUTATION || '';
const MUTATIONS = {
  // The answer is shown but the chat is never saved.
  norecord: ['/today-canvas.js', "    if (S.preview && !a.fromChat && res.requestId) void recordChatTurn(a.q, res.requestId,", "    if (false) void recordChatTurn(a.q, res.requestId,"],
  // A past chat comes back as its text only (the old reload).
  textonly: ['/today-canvas.js', "    await answered(a, res, last.q);", "    a.phase = 'done'; a.res = res; render();"],
  // An approval stored with an old answer is offered again.
  reoffer: ['/today-canvas.js', "    res.actions = [];\n    res.canvasNativeSkill", "    res.canvasNativeSkill"],
  // A review the old answer offered opens again from history.
  renative: ['/today-canvas.js', "    res.canvasNativeSkill = null;\n", ""],
  // A turn saved from another device is overwritten by this tab's stale copy.
  overwrite: ['/today-canvas.js', ".eq('id', id).eq('updated_at', have.updated_at)", ".eq('id', id)"],
  // New chat keeps the old conversation.
  samechat: ['/today-canvas.js', "    S.askConversationId = ASK() ? ASK().newConversationId() : null;", "    void 0;"],
};
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, spec] of Object.entries(MUTATIONS)) {
      if (rel.endsWith(spec[0]) && !source.includes(spec[1])) { console.error(`mutation ${name}: pattern missing in ${rel}`); process.exit(3); }
    }
    return source;
  }
  const [file, from, to] = MUTATIONS[MUT];
  if (!rel.endsWith(file)) return source;
  if (!source.includes(from)) { console.error(`mutation ${MUT}: pattern missing in ${rel}`); process.exit(3); }
  return source.split(from).join(to);
};

const USER = 'test-user';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const OLD = '22222222-2222-4222-8222-222222222222';
const OLD_REQ = '33333333-3333-4333-8333-333333333333';
const SQL = 'select po_name, status, total_units, total_cost from v_po_open where OPENPOS';
const REVIEW_CHAT = '66666666-6666-4666-8666-666666666666';
const REVIEW_REQ = '77777777-7777-4777-8777-777777777777';
const OTHER_REQ = '88888888-8888-4888-8888-888888888888';
const BOARD = {
  answer: 'Five POs are open, $322 committed.',
  queries_run: [SQL], successful_query_indices: [0],
  canvas_tiles: { title: 'Open purchase orders', tiles: [{ query_index: 0, sql: SQL, kind: 'table', title: 'Open POs' }] },
  proposed_actions: [{ id: '44444444-4444-4444-8444-444444444444', kind: 'set_po_status', title: 'Mark BANK-PO-104 sent' }],
};
const NEW_ANSWER = { answer: 'Net sales were $2,361 in the last 30 days.', queries_run: [], successful_query_indices: [] };
const BASE = () => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [],
  silo_board_areas: [{ area_key: 'sales', label: 'Sales', slot: 70, open_href: '/v2/sales.html', active: true }],
  silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], report_email_schedules: [], supported_business_timezones: [],
  dashboards: [], dashboard_widgets: [],
  beacon_chats: [{ id: OLD, company_entity_id: CO.id, created_by: USER, title: 'Open purchase orders', archived_at: null,
    turns: [{ q: 'show me open purchase orders', request_id: OLD_REQ, at: '2026-12-21T17:00:00Z' }], updated_at: '2026-12-21T17:00:00.000001+00:00' },
    { id: REVIEW_CHAT, company_entity_id: CO.id, created_by: USER, title: 'Draft a PO', archived_at: null,
      turns: [{ q: 'draft a PO for BANK Vendor A', request_id: REVIEW_REQ, at: '2026-12-21T16:00:00Z' }], updated_at: '2026-12-21T16:00:00.000001+00:00' }],
  silo_chat_responses: [{ request_id: OLD_REQ, company_entity_id: CO.id, created_by: USER, http_status: 200, response: BOARD },
    { request_id: REVIEW_REQ, company_entity_id: CO.id, created_by: USER, http_status: 200,
      response: { answer: 'Here is the PO.', queries_run: [], successful_query_indices: [], canvas_native_skill: { id: 'purchase_order_draft' } } }],
});
const RPC = {
  chat_run_readonly_query: (args) => (String(args.query || '').includes('OPENPOS')
    ? [{ po_name: 'BANK-PO-104', status: 'Confirmed', total_units: 20, total_cost: 80 }] : []),
  silo_business_timezone: () => 'America/Los_Angeles',
};
const READY = () => !!document.querySelector('.tc-cmd input') && !!document.querySelector('[data-chat-list] [data-chat]');
const until = (page, fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 6000 });
const press = (page, sel) => page.evaluate((s) => document.querySelector(s).dispatchEvent(new MouseEvent('click', { bubbles: true })), sel);

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  try {
    const page = await suite.open('/v2/today.html?canvas=beacon', BASE(), { cachedCompany: CO, ready: READY, rpc: RPC,
      edge: { 'silo-chat': { body: NEW_ANSWER } } });

    R.test('the person\'s own chats are listed, with New chat', async () => {});
    R.ok('chats do not inset the Beacon canvas on a wide screen', await page.evaluate(() => {
      const root = document.querySelector('.tc-preview-beacon');
      // No inset for the panel: the left gutter is the page's ordinary one,
      // the same as the right (.tc-wrap pads both sides alike).
      const cs = root && getComputedStyle(root);
      return !!root && cs.paddingLeft === cs.paddingRight && parseFloat(cs.paddingLeft) < 100;
    }));
    R.ok('Chats control is an icon in the header actions', await page.evaluate(() => {
      const b = document.querySelector('header .tc-bar-r [data-chats-toggle]');
      return !!b && !!b.querySelector('.tc-chats-ico') && b.getAttribute('aria-label') === 'Chats';
    }));
    R.ok('New chat is there', await page.$('[data-new-chat]') !== null);
    R.eq(await page.$eval('[data-chat]', (e) => e.querySelector('.tc-chat-title').textContent), 'Open purchase orders', 'the past chat by its title');

    R.test('an answered question saves the chat: its id, a title, the question and its request id', async () => {});
    await page.fill('.tc-cmd input', 'what were net sales last 30 days');
    await page.keyboard.press('Enter');
    await until(page, () => (window.__QUERIES__ || []).some((q) => q.table === 'beacon_chats' && q._op === 'insert'));
    const saved = await page.evaluate(() => (window.__QUERIES__ || []).filter((q) => q.table === 'beacon_chats' && q._op === 'insert').map((q) => q.rows)[0]);
    const sentConv = await page.evaluate(() => {
      const call = (window.__EDGE_CALLS__ || []).filter((c) => /silo-chat/.test(c.url)).pop();
      try { return JSON.parse(call.body).conversation_id || null; } catch (e) { return null; }
    });
    if (process.env.TODAY_CHATS_SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: require('path').join(process.env.TODAY_CHATS_SHOTS, 'chats-1.png') }); }
    R.eq(saved.title, 'what were net sales last 30 days', 'titled by its first question');
    R.eq(saved.company_entity_id, CO.id, 'filed under the active company');
    R.eq(saved.turns.length, 1, 'one turn');
    R.eq(saved.turns[0].q, 'what were net sales last 30 days', 'the question');
    R.ok('the answer is referenced by its request id, never copied', /^[0-9a-f-]{36}$/.test(saved.turns[0].request_id) && !JSON.stringify(saved).includes('2,361'));
    if (sentConv) R.eq(saved.id, sentConv, 'the chat is the conversation SILO was asked in');
    R.ok('the new chat leads the list', await page.$eval('[data-chat-list] [data-chat]', (e) => e.textContent.includes('what were net sales')));

    R.test('a past chat opens whole: its board drawn again, no approval offered from history', async () => {});
    await press(page, `[data-chat="${OLD}"]`);
    await until(page, () => !!document.querySelector('[data-ask="done"] [data-build-figures] [data-reader-kind="table"] tbody tr'));
    R.ok('the question it was asked', (await page.textContent('[data-ask="done"]')).includes('show me open purchase orders'));
    R.ok('the board, read again', (await page.textContent('[data-build-figures]')).includes('BANK-PO-104'));
    R.ok('no approval offered again', !(await page.textContent('[data-ask="done"]')).includes('Mark BANK-PO-104 sent'));
    if (process.env.TODAY_CHATS_SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: require('path').join(process.env.TODAY_CHATS_SHOTS, 'chats-2.png') }); }
    R.ok('it is the current chat', await page.$eval(`[data-chat="${OLD}"]`, (e) => e.getAttribute('aria-current') === 'true'));

    R.test('a turn saved from another device meanwhile is kept, not overwritten', async () => {});
    await page.evaluate(({ OLD, OTHER_REQ }) => {
      // A NEW object: the tab's cached copy must stay the stale one.
      const list = window.__FIXTURE_TABLES__.beacon_chats;
      const i = list.findIndex((c) => c.id === OLD);
      const row = Object.assign({}, list[i], { updated_at: '2026-12-21T17:30:00.000001+00:00',
        turns: list[i].turns.concat([{ q: 'asked on the phone', request_id: OTHER_REQ, at: '2026-12-21T17:30:00Z' }]) });
      list[i] = row;
      window.__FIXTURE_UPDATE_ONE__ = (table, patch, filters) => {
        if (table !== 'beacon_chats') return undefined;
        const at = filters.find((f) => f.op === 'eq' && f.col === 'updated_at');
        if (at && at.val !== row.updated_at) return null;
        Object.assign(row, patch, { updated_at: '2026-12-21T18:00:00.000001+00:00' });
        return Object.assign({}, row);
      };
    }, { OLD, OTHER_REQ });
    await page.fill('.tc-cmd input', 'and last week');
    await page.keyboard.press('Enter');
    await until(page, () => (window.__QUERIES__ || []).filter((q) => q.table === 'beacon_chats' && q._op === 'update').length >= 1
      && window.__FIXTURE_TABLES__.beacon_chats[0].turns.some((t) => t.q === 'and last week'));
    const kept = await page.evaluate((OLD) => window.__FIXTURE_TABLES__.beacon_chats.find((c) => c.id === OLD).turns.map((t) => t.q), OLD);
    R.ok('the other device\'s turn is still there', kept.includes('asked on the phone'), JSON.stringify(kept));
    R.ok('and this one is added after it', kept[kept.length - 1] === 'and last week' && kept.length === 3, JSON.stringify(kept));

    R.test('New chat starts a fresh conversation', async () => {});
    await press(page, '[data-new-chat]');
    await until(page, () => !document.querySelector('[data-ask="done"]'));
    await page.fill('.tc-cmd input', 'how many open POs');
    await page.keyboard.press('Enter');
    await until(page, () => (window.__QUERIES__ || []).filter((q) => q.table === 'beacon_chats' && q._op === 'insert').length === 2);
    const ids = await page.evaluate(() => (window.__QUERIES__ || []).filter((q) => q.table === 'beacon_chats' && q._op === 'insert').map((q) => q.rows.id));
    R.ok('a different chat id', ids[1] && ids[1] !== ids[0] && ids[1] !== '22222222-2222-4222-8222-222222222222', JSON.stringify(ids));
    if (process.env.TODAY_CHATS_SHOTS) await page.screenshot({ path: require('path').join(process.env.TODAY_CHATS_SHOTS, 'chats.png') });

    R.test('a past chat that offered a review does not open it again', async () => {});
    await press(page, `[data-chat="${REVIEW_CHAT}"]`);
    await until(page, () => !!document.querySelector('[data-ask="done"]') && document.querySelector('[data-ask="done"]').textContent.includes('draft a PO'));
    await page.waitForTimeout(200);
    const done = await page.textContent('[data-ask="done"]');
    R.ok('the stored answer is shown', done.includes('Here is the PO.'), done.slice(0, 200));
    R.ok('no review is offered from history', !done.includes('review is ready') && !(await page.$('.tc-native-work')));
  } catch (e) {
    R.ok('suite ran without throwing', false, String(e && e.stack || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
