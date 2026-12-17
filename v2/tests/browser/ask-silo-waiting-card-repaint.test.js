/* THE CARD THAT IS ALREADY WAITING COMES BACK, AND THERE IS ONLY ONE OF IT.
 *
 * Blake, 2026-12-08, on his own chat: "Idk why it feels so locked down. It's
 * not being helpful it's more blockful." A card had died hours earlier but
 * still held the one-open-card slot, so the same ask could never be raised
 * again -- and being told "that is already waiting", with no card on screen,
 * the model invented somewhere to look ("check your Gmail connection
 * directly"). Since 20261208020000 the server hands THE SAME CARD back, so
 * there is something to press.
 *
 * That makes one id reachable from two messages, and every settle helper on
 * this page resolves an id with `document.querySelector`, which finds the
 * FIRST node. So this asserts the thing that would otherwise mislead worst:
 *
 *   - the repainted card appears ONCE, in the newest message, not twice
 *   - pressing it settles the card you pressed: the outcome is painted on it
 *     and no pressable copy is left anywhere
 *
 * Mutations (each must fail this suite):
 *   ASK_SILO_REPAINT_MUTATION=twocards   the earlier copy is left on the page
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const MUTATIONS = {
  // The earlier copy stays, so the id matches two nodes and the first one --
  // the stale card higher up the thread -- is what every helper finds.
  twocards: ['/silo-chat-workspace.js', "    wrap.querySelectorAll('[data-action-card]').forEach((card) => {",
    "    if (false) wrap.querySelectorAll('[data-action-card]').forEach((card) => {"],
};
const MUT = process.env.ASK_SILO_REPAINT_MUTATION || '';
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

const ACTION = '88888888-8888-4888-8888-888888888888';

const CARD = {
  id: ACTION,
  capability: 'call_connected_tool',
  title: 'Forward the invoice to blake@example.com',
  kind: 'tool_call',
  tool: 'forward',
  via: 'Mailbox',
  arguments: { messageId: '1a250d', to: 'blake@example.com' },
};

const PROPOSAL = {
  answer: 'Nothing has been sent. It is waiting on the card below.',
  proposed_actions: [CARD],
  queries_run: [],
  route: 'action',
};

// The same card, handed back because the ask was already waiting.
const REPAINT = {
  answer: 'That is the card from before, still waiting. Its button settles it.',
  proposed_actions: [{ ...CARD, already_waiting: true }],
  queries_run: [],
  route: 'action',
};

const r = createReporter('ask-silo-waiting-card-repaint');

(async () => {
  const suite = await startSuite({ viewport: { width: 1280, height: 900 }, secureContext: true, transform });

  let chatReply = PROPOSAL;
  await suite.context.route('**/functions/v1/silo-chat', async (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(chatReply),
  }));

  const runner = [];
  await suite.context.route('**/functions/v1/silo-action-run', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    runner.push(body);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body.action_id
        ? { ok: true, status: 'done', outcome: 'ok', message: 'Forwarded it.', via: 'Mailbox', evidence: 'msg-9' }
        : { ok: true, via: null, blocked: null, waiting: [] }),
    });
  });

  const page = await suite.open('/v2/silo-chat.html', {}, {
    rpc: { silo_actions_enabled: () => true },
    ready: () => !!document.getElementById('input'),
  });

  const ask = async (text, reply) => {
    chatReply = reply;
    await page.fill('#input', text);
    await page.click('#btnSend');
    await page.waitForTimeout(800);
  };

  // -- 1. the card is proposed once -------------------------------------
  await ask('forward that invoice to me', PROPOSAL);
  r.test('the card is on the page', async () => r.eq((await page.$$(`[data-action-card="${ACTION}"]`)).length, 1));

  // -- 2. the same card comes back, and there is still only one ----------
  await ask('conform', REPAINT);
  r.test('the repainted card appears once, not twice',
    async () => r.eq((await page.$$(`[data-action-card="${ACTION}"]`)).length, 1));
  const inLast = await page.evaluate((id) => {
    const msgs = document.querySelectorAll('#log .ac-msg');
    const last = msgs[msgs.length - 1];
    return !!last && !!last.querySelector(`[data-action-card="${id}"]`);
  }, ACTION);
  r.ok('...and it is the one under the newest answer', inLast);

  // -- 3. pressing it settles the card that was pressed ------------------
  const before = runner.filter((c) => c.action_id).length;
  await page.click(`[data-action-card="${ACTION}"] [data-approve]`);
  await page.waitForTimeout(900);
  r.test('the runner was called once, for this card',
    () => r.eq(runner.filter((c) => c.action_id === ACTION).length, before + 1));
  const painted = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('the card says what happened, with the runner’s own evidence',
    /Done/i.test(painted) && /Mailbox/.test(painted) && /msg-9/.test(painted));
  r.test('no pressable copy is left anywhere',
    async () => r.eq((await page.$$(`[data-action-card="${ACTION}"] [data-approve]`)).length, 0));

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
