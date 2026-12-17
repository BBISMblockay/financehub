/* TYPING THE VERDICT ON A CARD, in the real page.
 *
 * Pressing a card was always free: the browser calls the runner and no model
 * is involved. Typing "approved" cost a whole model round, because it reached
 * the model like any other question -- so the server now settles the one
 * waiting card itself and hands the runner's own answer back on
 * `settled_action`.
 *
 * What this asserts, because these are the ways that could mislead:
 *
 *   - the browser does NOT call the runner for a typed verdict. The server
 *     already ran it; a second call would be a second write.
 *   - the card above is painted from the runner's answer, exactly as a press
 *     paints it, so it stops offering a button for work already done.
 *   - a typed decline paints the card as left alone and sends nothing.
 *   - an outcome the runner could not confirm stays UNKNOWN on the card,
 *     rather than being painted as a failure a person would retry.
 *
 * Mutations (each must fail this suite):
 *   ASK_SILO_VERDICT_MUTATION=ignoresettled  a settled verdict paints nothing
 *   ASK_SILO_VERDICT_MUTATION=ignorecancel   a decline is painted as a run
 *   ASK_SILO_VERDICT_MUTATION=rerun          the browser runs it again itself
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const MUTATIONS = {
  // The card above goes on offering a button for work already done.
  ignoresettled: ['/silo-chat-workspace.js', 'if (data.settled_action?.action_id) {', 'if (false) {'],
  // A decline is painted with the runner's painter, which reads a cancel as
  // an outcome it has no answer for.
  ignorecancel: ['/silo-chat-workspace.js', '        if (settled.cancelled) {', '        if (false) {'],
  // The browser runs the action a second time, which is a second write.
  rerun: ['/silo-chat-workspace.js', '        if (settled.cancelled) {',
    '        if (settled.action_id) { await approveServerAction(settled.action_id); }\n        if (settled.cancelled) {'],
};
const MUT = process.env.ASK_SILO_VERDICT_MUTATION || '';
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const stale = (name, rel) => {
  console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`);
  process.exit(3);
};
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, [file, from]] of Object.entries(MUTATIONS)) {
      if (rel.endsWith(file) && !source.includes(from)) stale(name, rel);
    }
    return source;
  }
  if (!rel.endsWith(MUTATIONS[MUT][0])) return source;
  const [, from, to] = MUTATIONS[MUT];
  if (!source.includes(from)) stale(MUT, rel);
  return source.split(from).join(to);
};

const ACTION = '77777777-7777-4777-8777-777777777777';

const CARD = {
  id: ACTION,
  capability: 'send_po_email',
  title: 'Send PO 341 to orders@factory.example',
  po_name: 'PO 341',
  to: 'orders@factory.example',
  cc: [],
  via: 'Mailbox',
};

const PROPOSAL = {
  answer: 'Nothing has been sent. PO 341 is waiting on the card below.',
  proposed_actions: [CARD],
  queries_run: [],
  route: 'action',
};

const APPROVED = {
  answer: 'Sent PO 341 to orders@factory.example.',
  settled_action: {
    action_id: ACTION,
    ok: true,
    http_status: 200,
    run: { ok: true, status: 'done', outcome: 'ok', message: 'Sent PO 341 to orders@factory.example.', via: 'Mailbox', evidence: 'msg-1', po_moved_to: 'Sent to Factory' },
  },
  queries_run: [],
  route: 'action',
};

const UNKNOWN = {
  answer: 'SILO cannot tell whether it went out.',
  settled_action: {
    action_id: ACTION,
    ok: false,
    http_status: 504,
    run: { ok: false, outcome: 'timeout', message: 'The mailbox did not answer in time.' },
  },
  queries_run: [],
  route: 'action',
};

const CANCELLED = {
  answer: 'Cancelled. Send PO 341 to orders@factory.example was not carried out and nothing changed.',
  settled_action: { action_id: ACTION, cancelled: true },
  queries_run: [],
  route: 'action',
};

const r = createReporter('ask-silo-typed-verdict');

(async () => {
  const suite = await startSuite({ viewport: { width: 1280, height: 900 }, secureContext: true, transform });

  let chatReply = PROPOSAL;
  await suite.context.route('**/functions/v1/silo-chat', async (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(chatReply),
  }));

  // Every call the BROWSER makes to the runner. For a typed verdict this list
  // must stay empty: the server has already run it.
  const runner = [];
  await suite.context.route('**/functions/v1/silo-action-run', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    runner.push(body);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body.action_id
        ? { ok: true, status: 'done', message: 'Sent.' }
        : { ok: true, via: null, blocked: null, waiting: [] }),
    });
  });

  const page = await suite.open('/v2/silo-chat.html', {}, {
    rpc: { silo_actions_enabled: () => true },
    ready: () => !!document.getElementById('input'),
  });

  const propose = async () => {
    chatReply = PROPOSAL;
    await page.fill('#input', 'send PO 341');
    await page.click('#btnSend');
    await page.waitForTimeout(700);
  };
  const verdict = async (text, reply) => {
    chatReply = reply;
    await page.fill('#input', text);
    await page.click('#btnSend');
    await page.waitForTimeout(800);
  };

  // ── 1. a typed approval paints the card, and calls nothing ────────────
  await propose();
  r.ok('the card is on the page', await page.$(`[data-action-card="${ACTION}"]`) !== null);
  const before = runner.filter((c) => c.action_id).length;
  await verdict('approved', APPROVED);
  r.test('the browser did not run the action a second time',
    () => r.eq(runner.filter((c) => c.action_id).length, before));
  const done = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('the card says it was sent', /Sent\./.test(done));
  r.ok('...and carries what the runner reported', /Mailbox/.test(done) && /Sent to Factory/.test(done));
  const classes = await page.getAttribute(`[data-action-card="${ACTION}"]`, 'class');
  r.ok('...and is painted done', /ac-action--done/.test(classes));
  r.ok('the button is gone, so nothing invites a second send',
    await page.$(`[data-action-card="${ACTION}"] [data-approve]`) === null);

  // ── 2. an outcome SILO cannot confirm is not painted as a failure ─────
  await propose();
  await verdict('approved', UNKNOWN);
  const unsure = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('the card says SILO cannot tell', /cannot tell whether it went out/i.test(unsure));
  r.ok('...and never that it was not sent', !/^Not sent/i.test(unsure.trim()));

  // ── 3. a typed decline leaves it alone, and sends nothing ─────────────
  await propose();
  const beforeCancel = runner.filter((c) => c.action_id).length;
  await verdict('no', CANCELLED);
  r.test('nothing was run', () => r.eq(runner.filter((c) => c.action_id).length, beforeCancel));
  const left = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('the card says it was left alone', /Left alone/.test(left));
  r.ok('...and that nothing was sent', /Nothing was sent or filed/.test(left));

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
