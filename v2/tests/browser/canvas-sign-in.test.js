/* The canvas: an app that has to be signed in to is signed in to from the answer.
 *
 * Blake, 2026-12-24, on "Pull up Gmail connector to reconnect" answered with
 * a sentence and nothing to press: SILO should bring up the connect option.
 * The server sent the sign-in; the canvas dropped it.
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS.
 */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('canvas-sign-in');

const MUTATIONS = {
  dropped: ['/today-ask.js', 'signIn: ok ? signInOf(data.sign_in) : null,', 'signIn: null,'],
  skipunsaid: ['/today-ask.js', "...(o.skipSignIn ? { skip_sign_in: true } : {}), ", ''],
  noresume: ['/today-canvas.js', '&& !resumeAfterSignIn(toolsReturn)', ''],
  askedtwice: ['/today-canvas.js', '    app.pressed = 0;\n', ''],
  failedresumes: ['/today-canvas.js', "back.has('mcp_error') || back.get('mcp_connected') !== app.connection_id", 'false'],
  anyapp: ['/today-canvas.js', "back.get('mcp_connected') !== app.connection_id", "!back.has('mcp_connected')"],
  chatreruns: ['/today-canvas.js', ' || (a.fromChat && !a.alone)', ''],
  chatnever: ['/today-canvas.js', 'turn.alone = true;', ''],
  boardlost: ['/today-canvas.js', 'a.artifactRevision, skip, a.sent, a.about);', 'a.artifactRevision, skip);'],
  staleoffer: ['/today-canvas.js', '    if (res.signIn) await stillNeeded(res);\n', ''],
  keyunheard: ['/mcp-connect.js', 'if (existing) onKeySaved(existing.id);', ''],
  anykey: ['/today-canvas.js', '!app || app.connection_id !== id || S.ask !== a', '!app || S.ask !== a'],
  onlyreruns: ['/today-canvas.js', "if (app.only || app.stay) signedIn(asked", "if (false) signedIn(asked"],
  twoanswers: ['/today-canvas.js', 'if (!app.only && !app.answered)', 'if (!app.only)'],
  lostcontext: ['/today-canvas.js', "if (app.only || app.stay) signedIn(asked", "if (app.only) signedIn(asked"],
  forgotten: ['/today-canvas.js', 'signIn: last[1].sign_in || null }', 'signIn: null }'],
  silentfail: ['/today-canvas.js', "        line.textContent = message || '';\n        line.hidden = !message;\n", ''],
};
const MUT = process.env.CANVAS_SIGN_IN_MUTATION || '';
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const stale = (name, rel) => {
  console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`);
  process.exit(3);
};
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, spec] of Object.entries(MUTATIONS)) {
      if (rel.endsWith(spec[0]) && !source.includes(spec[1])) stale(name, rel);
    }
    return source;
  }
  const [file, from, to] = MUTATIONS[MUT];
  if (!rel.endsWith(file)) return source;
  if (!source.includes(from)) stale(MUT, rel);
  return source.split(from).join(to);
};

const USER = 'test-user';
const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };

const BASE = () => ({
  profiles: [{ id: USER, name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: USER, entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [
    { check_key: 'money.bills_due', area_key: 'ap', title: 'Bills falling due', slot: 50, origin: 'shipped', active: true,
      query: `select 'BILLDAYS' as m from t where company_entity_id = {{company}}`,
      drill_by: 'day', drill_query: `select 'DRILL' as m, {{key}} as k from t where company_entity_id = {{company}}` },
  ],
  silo_board_areas: [
    { area_key: 'sales', label: 'Sales', slot: 70, open_href: '/v2/sales.html', active: true },
    { area_key: 'marketing', label: 'Marketing', slot: 50, open_href: '/v2/ads.html', active: true },
    { area_key: 'ap', label: 'Money owed', slot: 110, open_href: '/v2/request_manager.html', active: true },
  ],
  silo_today_event_sources: [
    { table_name: 'shopify_orders', area_key: 'sales', noun: 'order', nouns: 'orders', active: true },
    { table_name: 'payment_requests', area_key: 'ap', noun: 'payment request', nouns: 'payment requests', active: true },
  ],
  company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_area_handoffs: [{ from_area: 'sales', to_area: 'marketing', company_entity_id: null, active: true,
    query: `select 'HOBREAKX' as m from t where company_entity_id = {{company}}` }],
  silo_today_kept: [],
  silo_chat_saved_reports: [],
  silo_chat_responses: [],
  report_email_schedules: [],
  supported_business_timezones: [],
});


const APP = { connection_id: '33333333-3333-4333-8333-333333333333', label: 'Mailbox' };
const CONNECTION = {
  id: APP.connection_id, label: APP.label, server_url: 'https://mail.example/mcp', has_token: true, is_shared: false,
  is_mine: true, catalog_slug: null, registration_route: 'discover', needs_reauth: true, is_actions_only: false,
  tool_allowlist: ['search'], write_allowlist: [], enabled: true, last_error: 'Sign in again to reconnect this app.',
};
const needs = (more) => ({ answer: 'Mailbox needs you to sign in again.', sign_in: { ...APP, ...more }, queries_run: [], route: 'fix' });
const ANSWERED = { answer: 'Three carrier invoices came in this week.', queries_run: [] };
const READY = () => { const c = document.querySelector('[data-clock]'); return !!c && !!document.querySelector('.tc-cmd input'); };

(async () => {
  const suite = await startSuite({ viewport: { width: 1280, height: 900 }, secureContext: true, transform });
  let needsKey = false;
  let reply = ANSWERED, back = 'mcp_connected=' + APP.connection_id, refuse = null;
  const asked = [], signIns = [];
  await suite.context.route('**/functions/v1/silo-chat', async (route) => {
    asked.push(JSON.parse(route.request().postData() || '{}'));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(reply) });
  });
  await suite.context.route('**/functions/v1/mcp-oauth-start', async (route) => {
    signIns.push(JSON.parse(route.request().postData() || '{}'));
    if (needsKey) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'needs_key', error: 'Paste a new key.' }) });
    if (refuse) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: refuse }) });
    const origin = new URL(route.request().headers().referer).origin;
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ url: `${origin}/v2/today.html?${back}&canvas=beacon` }) });
  });
  const open = (more, at) => suite.open('/v2/today.html?canvas=beacon' + (at || ''), { ...BASE(), silo_mcp_connections_v: [CONNECTION], silo_mcp_catalog_v: [], ...more }, {
    cachedCompany: CO, ready: READY,
    rpc: { silo_actions_enabled: true, silo_operation_on_for_me: true, chat_run_readonly_query: () => [], silo_mcp_connection_save: () => 'c' },
  });
  const ask = async (page, q, r) => {
    reply = r;
    await page.fill('.tc-cmd input', q);
    await page.keyboard.press('Enter');
    await page.locator('[data-current-beacon-answer]').filter({ hasText: r.answer }).waitFor();
  };
  const signIn = async (page) => {
    await Promise.all([page.waitForURL(/mcp_(connected|error)=/, { timeout: 8000, waitUntil: 'commit' }),
      page.getByRole('button', { name: 'Sign in to Mailbox' }).click()]);
    await page.waitForFunction(READY);
  };
  const words = (n) => String(asked[n].history[asked[n].history.length - 1].content).split('\n\n')[0];
  const current = (page) => page.locator('[data-current-beacon-answer]').innerText();
  const shot = async (page, name) => { if (process.env.V2_SHOT_DIR) { await page.waitForTimeout(900); await page.screenshot({ path: `${process.env.V2_SHOT_DIR}/${name}.png` }); } };

  try {
    // 1. A request that names the app: sign in, and it runs.
    let page = await open();
    await ask(page, 'find the carrier invoices in Mailbox', needs());
    const go = page.getByRole('button', { name: 'Sign in to Mailbox' });
    R.ok('the answer holds the sign-in', await go.isVisible());
    R.ok('...and a way on without it', await page.getByRole('button', { name: 'Answer without it' }).isVisible());
    R.eq(await page.locator('[data-send]').count(), 0, 'nothing here to share');
    await shot(page, 'sign-in-rerun');
    // It survives a reload, where the answer is restored.
    await page.reload();
    await page.waitForFunction(READY);
    R.ok('a reload keeps the button', await go.isVisible());
    reply = ANSWERED;
    const n = asked.length;
    await signIn(page);
    await page.locator('[data-current-beacon-answer]').filter({ hasText: 'Three carrier' }).waitFor({ timeout: 8000 }).catch(() => {});
    R.eq(signIns[0], { connection_id: APP.connection_id, from: 'beacon' }, 'that connection, back to the canvas');
    R.eq(asked.length, n + 1, 'the question ran again, once');
    R.eq(asked.length > n ? words(n) : '', 'find the carrier invoices in Mailbox', 'the same question');
    R.ok('without the sign-in in what it follows', !JSON.stringify(asked[asked.length - 1].history).includes('sign in again'));
    R.eq(await page.locator('dialog[open]').count(), 0, 'no tools dialog in the way');
    R.ok('the address is clean', !/mcp_/.test(page.url()));
    await page.reload();
    await page.waitForFunction(READY);
    await page.waitForTimeout(500);
    R.eq(asked.length, n + 1, 'a reload does not ask again');
    await page.close();

    // 2. An ask for the sign-in itself: nothing to run afterwards.
    page = await open();
    await ask(page, 'Pull up Mailbox connector to reconnect', needs({ only: true }));
    R.eq(await page.getByRole('button', { name: 'Answer without it' }).count(), 0, 'there is no answer without it');
    R.eq(await page.getByRole('button', { name: 'Connect a tool' }).count(), 0, 'one way in, not two');
    await shot(page, 'sign-in-only');
    const m = asked.length;
    await signIn(page);
    await page.waitForTimeout(600);
    R.eq(asked.length, m, 'nothing is asked');
    R.eq(await current(page), 'Mailbox is connected.');
    R.eq(await page.getByRole('button', { name: 'Sign in to Mailbox' }).count(), 0, 'the spent button is gone');
    await shot(page, 'sign-in-done');
    await page.close();

    // 3. A sign-in that failed says so, asks nothing, and can be tried again.
    page = await open();
    await ask(page, 'find the carrier invoices in Mailbox', needs());
    back = 'mcp_error=access_denied';
    const f = asked.length;
    await signIn(page);
    const tools = page.getByRole('dialog', { name: 'Tools SILO can use' });
    await tools.waitFor();
    R.ok('it says how it ended', await tools.getByText('The sign-in was declined.').waitFor({ timeout: 4000 }).then(() => true, () => false));
    R.eq(asked.length, f, 'nothing was asked');
    await tools.getByRole('button', { name: 'Close', exact: true }).click();
    R.ok('the button is still there', await page.getByRole('button', { name: 'Sign in to Mailbox' }).isVisible());
    // Coming back connected later, from a sign-in started elsewhere, runs nothing.
    await page.goto(page.url().split('?')[0] + '?canvas=beacon&mcp_connected=' + APP.connection_id);
    await page.waitForFunction(READY);
    await page.waitForTimeout(500);
    R.eq(asked.length, f, 'a press already spent is not used again');
    back = 'mcp_connected=' + APP.connection_id;
    await page.keyboard.press('Escape');

    // 4. Answer without it, said once.
    reply = ANSWERED;
    await page.getByRole('button', { name: 'Answer without it' }).click();
    await page.locator('[data-current-beacon-answer]').filter({ hasText: 'Three carrier' }).waitFor();
    R.eq(asked[asked.length - 1].skip_sign_in, true, "the person's say-so");
    await ask(page, 'and last week?', { ...ANSWERED, answer: 'Two came in.' });
    R.eq(asked[asked.length - 1].skip_sign_in, undefined, 'not carried to the next question');
    // The app lapsed while SILO was answering: the answer, and the sign-in.
    await ask(page, 'who emailed about the caps?', { answer: 'I could not read Mailbox: it needs to be reconnected.', queries_run: [], sign_in: { ...APP, answered: true } });
    R.ok('the answer brings the sign-in', await page.getByRole('button', { name: 'Sign in to Mailbox' }).isVisible());
    R.eq(await page.getByRole('button', { name: 'Answer without it' }).count(), 0, 'this was the answer without it');
    await page.close();

    // 5. The app could not start a sign-in: the reason is on screen.
    refuse = 'Mailbox did not answer. Try again.';
    page = await open();
    await page.setViewportSize({ width: 390, height: 844 });
    await ask(page, 'reconnect Mailbox', needs({ only: true }));
    await shot(page, 'sign-in-phone');
    R.ok('it fits a phone', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await page.getByRole('button', { name: 'Sign in to Mailbox' }).click();
    R.ok('a refusal is said', await page.getByText('Mailbox did not answer. Try again.').waitFor({ timeout: 4000 }).then(() => true, () => false));
    refuse = null;
    await page.close();

    // 6. Asked from a draft, the words alone are not the question: it is not
    //    sent on its own after the page has been left.
    page = await open({ beacon_private_trackers: [] });
    await ask(page, 'Make a vendor follow-up tracker', { answer: 'Here is a tracker draft.', queries_run: [],
      canvas_tracker_draft: { title: 'Vendor follow-up', items: [{ item: 'Review sample status', status: 'Not started', notes: '' }] } });
    await ask(page, 'Add the Mailbox threads to this draft', needs());
    R.ok('a revision was asked for', !!asked[asked.length - 1].canvas_artifact_context);
    const d = asked.length;
    await signIn(page);
    await page.waitForTimeout(600);
    R.eq(asked.length, d, 'the revision is not sent without its draft');
    R.eq(await current(page), 'Mailbox is connected.');
    await page.close();

    // 7. Another app's sign-in is not this one's.
    page = await open();
    await ask(page, 'find the carrier invoices in Mailbox', needs());
    for (const other of ['mcp_connected=99999999-9999-4999-8999-999999999999', 'mcp_connected=']) {
      back = other;
      const o = asked.length;
      await signIn(page);
      await page.waitForTimeout(500);
      R.eq(asked.length, o, 'nothing is asked after ' + other);
      R.eq(await current(page), 'Mailbox needs you to sign in again.', 'and Mailbox is not said to be connected');
      await page.getByRole('dialog', { name: 'Tools SILO can use' }).getByRole('button', { name: 'Close', exact: true }).click();
    }
    back = 'mcp_connected=' + APP.connection_id;
    await page.close();

    // 8. A saved chat opened again: the question is asked only where it was
    //    kept as one that stands on its own.
    const REQ = '77777777-7777-4777-8777-777777777777', CHAT = '66666666-6666-4666-8666-666666666666';
    for (const alone of [false, true]) {
      page = await open({
        beacon_chats: [{ id: CHAT, company_entity_id: CO.id, user_id: USER, title: 'Which of these came by email', archived_at: null, updated_at: '2026-12-20T10:00:00Z',
          turns: [{ q: 'which of these are in Mailbox?', request_id: REQ, at: '2026-12-20T10:00:00Z', ...(alone ? { alone: true } : {}) }] }],
        silo_chat_responses: [{ request_id: REQ, http_status: 200, response: needs() }],
      });
      await page.getByRole('button', { name: 'Chats', exact: true }).click();
      await page.locator(`[data-chat="${CHAT}"]`).click();
      await page.getByRole('button', { name: 'Sign in to Mailbox' }).waitFor();
      reply = ANSWERED;
      const c = asked.length;
      await signIn(page);
      await page.waitForTimeout(700);
      R.eq(asked.length, c + (alone ? 1 : 0), alone ? 'a question kept as its own is asked' : 'one that was about something is not');
      await page.close();
    }
    page = await open({ beacon_chats: [] });
    await ask(page, 'find the carrier invoices in Mailbox', { ...needs(), request_id: REQ });
    await page.waitForFunction(() => window.__QUERIES__.some((q) => q.table === 'beacon_chats' && q._op === 'insert'));
    const kept = await page.evaluate(() => [].concat(window.__QUERIES__.find((q) => q.table === 'beacon_chats' && q._op === 'insert').rows)[0].turns[0]);
    R.eq(kept.alone, true, 'and that is written down when it is');
    await page.close();

    // 9. A connection that takes a key: the new key is the way back.
    needsKey = true;
    const OTHER = { ...CONNECTION, id: '44444444-4444-4444-8444-444444444444', label: 'Ledger', server_url: 'https://ledger.example/mcp' };
    page = await open({ silo_mcp_connections_v: [CONNECTION, OTHER] });
    await ask(page, 'find the carrier invoices in Mailbox', needs());
    const paste = async (row) => {
      if (row) await page.click(`[data-mcp-row="${row}"] [data-mcp-signin]`);
      await page.locator('[data-mcp-paste-token]').waitFor();
      await page.waitForTimeout(300);
      await page.fill('[data-mcp-paste-token]', 'a-new-key');
      await page.click('[data-mcp-paste-go]');
      await page.waitForTimeout(700);
    };
    reply = ANSWERED;
    const k = asked.length;
    await page.getByRole('button', { name: 'Sign in to Mailbox' }).click();
    await page.locator('[data-mcp-paste-token]').waitFor();
    await page.click('[data-mcp-view="paste"] [data-mcp-close]').catch(() => {});
    await paste(OTHER.id);
    R.eq(asked.length, k, "another app's key asks nothing");
    await paste(CONNECTION.id);
    R.eq(asked.length, k + 1, 'the new key asks the question again');
    R.eq(await page.locator('dialog[open]').count(), 0, 'and the answer is in view');
    await page.locator('[data-current-beacon-answer]').filter({ hasText: 'Three carrier' }).waitFor();
    await ask(page, 'reconnect Mailbox', needs({ only: true }));
    reply = ANSWERED;
    await page.getByRole('button', { name: 'Sign in to Mailbox' }).click();
    await paste();
    R.eq(asked.length, k + 2, 'an ask for the sign-in alone asks nothing more');
    R.eq(await current(page), 'Mailbox has a new key.');
    await page.close();

    // Asked over a board, it goes again with the same board in it, by a new
    // key or without the app.
    const BOARD = '22222222-2222-4222-8222-222222222221';
    for (const how of ['a new key', 'Answer without it']) {
      page = await open({ dashboard_filter_views: [], dashboard_widgets_v: [], dashboards_v: [{ id: BOARD, name: 'Carrier invoices', description: null, visibility: 'company', source: 'user',
        created_by: USER, created_by_name: 'Jenny', company_entity_id: CO.id, updated_at: '2026-12-21T10:00:00Z', filter_state: {}, widget_count: 0 }] }, '&board=' + BOARD);
      await page.waitForFunction(() => (document.getElementById('headerName') || {}).textContent === 'Carrier invoices');
      await ask(page, 'which of these came through Mailbox?', needs());
      const sent = () => String(asked[asked.length - 1].history.slice(-1)[0].content);
      const first = sent(), b = asked.length;
      R.ok('the board is in the question', first.includes('"Carrier invoices" open'));
      reply = ANSWERED;
      if (how === 'a new key') { await page.getByRole('button', { name: 'Sign in to Mailbox' }).click(); await paste(); }
      else { await page.getByRole('button', { name: how }).click(); await page.waitForTimeout(500); }
      R.eq(asked.length, b + 1, 'asked again by ' + how);
      R.eq(sent(), first, 'with the same board in it');
      await page.close();
    }
    needsKey = false;

    // 10. A saved chat asks for a sign-in only while the app needs one.
    for (const done of [true, false]) {
      page = await open({
        silo_mcp_connections_v: [{ ...CONNECTION, needs_reauth: !done }],
        beacon_chats: [{ id: CHAT, company_entity_id: CO.id, user_id: USER, title: 'Reconnect Mailbox', archived_at: null, updated_at: '2026-12-20T10:00:00Z',
          turns: [{ q: 'reconnect Mailbox', request_id: REQ, at: '2026-12-20T10:00:00Z', alone: true }] }],
        silo_chat_responses: [{ request_id: REQ, http_status: 200, response: needs({ only: true }) }],
      });
      await page.getByRole('button', { name: 'Chats', exact: true }).click();
      await page.locator(`[data-chat="${CHAT}"]`).click();
      await page.locator('[data-current-beacon-answer]').waitFor();
      R.eq(await current(page), done ? 'Mailbox no longer needs you to sign in.' : 'Mailbox needs you to sign in again.');
      R.eq(await page.getByRole('button', { name: 'Sign in to Mailbox' }).count(), done ? 0 : 1);
      await page.close();
    }
  } catch (e) {
    R.ok('suite ran without throwing', false, String((e && e.stack) || e));
  } finally {
    await suite.close();
  }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
