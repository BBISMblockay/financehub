/* The two new card kinds, in the real page: a change to one of SILO's own
 * records, and a call to any tool a workspace switched on.
 *
 * What this asserts, because these are the ways the cards could mislead:
 *
 *   - a step a person did not name arrives as BUTTONS carrying the
 *     workspace's own words, not a text box they have to spell right.
 *   - pressing one re-runs the same draft with that answer, once.
 *   - the card for a SILO change says what the record is NOW and what it
 *     becomes, and nothing about sending anything.
 *   - the card for a tool call shows EVERY argument that would be sent.
 *   - the button and the settled line say what the action DOES: a status
 *     change was not "Sent", and a tool call was not "Created".
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const PO = '55555555-5555-4555-8555-555555555555';
const ACTION = '99999999-9999-4999-8999-999999999999';
const TOOL_ACTION = '99999999-9999-4999-8999-99999999999b';

// What silo-chat answers for "mark PO 341 as sent" when the person named no
// step: the runner's own question, with the workspace's own options.
const ASK = {
  answer: 'Move it to ...?',
  needs_input: {
    capability: 'set_po_status',
    target: PO,
    what: 'PO-341',
    via: null,
    inputs: [{
      key: 'value',
      kind: 'choice',
      question: 'Move it to ...?',
      choices: [
        { value: 'Sent to Factory', label: 'Sent to Factory' },
        { value: 'In Production', label: 'In Production' },
      ],
    }],
  },
  queries_run: [],
  route: 'action',
};

const RECORD_DRAFT = {
  ok: true,
  action: {
    id: ACTION,
    capability: 'set_po_status',
    kind: 'record_write',
    title: 'Move it to Sent to Factory: PO-341',
    what: 'PO-341',
    via: 'SILO',
    value: 'Sent to Factory',
    value_label: 'Sent to Factory',
    was: 'Draft',
  },
  saved: [],
  not_saved: [],
};

const TOOL_DRAFT = {
  ok: true,
  action: {
    id: TOOL_ACTION,
    capability: 'call_connected_tool',
    kind: 'tool_call',
    title: 'create_item on Tracker',
    what: 'create_item',
    via: 'Tracker',
    arguments: { name: 'Pack samples', board: 'Ops' },
  },
  saved: [],
  not_saved: [],
};

const r = createReporter('ask-silo-record-cards');

(async () => {
  const suite = await startSuite({ viewport: { width: 1280, height: 900 }, secureContext: true });

  // The first typed message gets the question; the second gets a tool card,
  // so both kinds are rendered by the page's own renderer rather than by
  // anything this test reaches into.
  let chatReply = ASK;
  await suite.context.route('**/functions/v1/silo-chat', async (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(chatReply),
  }));

  const runner = [];
  let draftReply = RECORD_DRAFT;
  const WAITING = { ok: true, via: null, blocked: null, waiting: [] };
  await suite.context.route('**/functions/v1/silo-action-run', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    runner.push(body);
    const payload = body.mode === 'draft'
      ? draftReply
      : (body.action_id
        ? { ok: true, status: 'done', action_id: body.action_id, outcome: 'ok', message: 'PO-341 is now Sent to Factory.' }
        : WAITING);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
  });

  const page = await suite.open('/v2/silo-chat.html', {}, {
    rpc: { silo_actions_enabled: () => true },
    ready: () => !!document.getElementById('input'),
  });

  await page.fill('#input', 'mark PO 341 as sent');
  await page.click('#btnSend');
  await page.waitForTimeout(700);

  // ── 1. the step is a press, not typing ────────────────────────────────
  r.ok('the question arrives as a card', await page.$('[data-pick-card]') !== null);
  const choices = await page.$$eval('[data-pick-value]', (els) => els.map((e) => e.textContent.trim()));
  r.test('one button per step the workspace allows', () => r.eq(choices.length, 2));
  r.ok('...in the workspace\'s own words', choices.includes('Sent to Factory'));
  r.ok('no text box to spell it into', await page.$('[data-ask-input]') === null);
  const asked = await page.textContent('#log');
  r.ok('and it says nothing has changed yet', /nothing has changed yet/i.test(asked));
  r.test('nothing was drafted while the question stood',
    () => r.eq(runner.filter((c) => c.mode === 'draft').length, 0));

  // ── 2. the press carries the answer, once ─────────────────────────────
  await page.click('[data-pick-value="Sent to Factory"]');
  await page.waitForTimeout(800);
  const draft = runner.filter((c) => c.mode === 'draft').pop() || {};
  r.test('the press runs the same draft', () => r.eq(draft.capability, 'set_po_status'));
  r.test('...for the same record', () => r.eq(draft.target, PO));
  r.test('...carrying the step chosen', () => r.eq(draft.inputs?.value, 'Sent to Factory'));
  r.test('...once', () => r.eq(runner.filter((c) => c.mode === 'draft').length, 1));
  r.ok('the question card is gone', await page.$('[data-pick-card]') === null);

  // ── 3. the card says what it changes, and claims nothing leaves SILO ──
  const cardText = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('the card names the record', /PO-341/.test(cardText));
  r.ok('...says what it is now', /now Draft/.test(cardText));
  r.ok('...and what it becomes', /becomes Sent to Factory/.test(cardText));
  r.ok('...and that nothing leaves SILO', /changes nothing outside SILO/i.test(cardText));
  r.ok('the button says what it does', /Change it/.test(cardText));
  r.ok('and it does not say sent', !/Send it/.test(cardText));

  // ── 4. pressing it reports the change, in SILO's words ────────────────
  await page.click(`[data-action-card="${ACTION}"] [data-approve]`);
  await page.waitForTimeout(800);
  const settled = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('the settled card says Changed', /Changed/.test(settled));
  r.ok('and never says Sent', !/\bSent\.\b/.test(settled));

  // ── 5. a tool call shows EVERY argument that would be sent ────────────
  // The same page, the same card renderer, a different kind: this is what a
  // person sees before anything reaches somebody else's system.
  chatReply = {
    answer: 'Nothing has happened yet. create_item on Tracker is waiting on the card below, with exactly the arguments shown.',
    proposed_actions: [TOOL_DRAFT.action],
    queries_run: [],
    route: 'action',
  };
  await page.fill('#input', 'add an item to the tracker');
  await page.click('#btnSend');
  await page.waitForTimeout(700);
  const toolCard = await page.textContent(`[data-action-card="${TOOL_ACTION}"]`);
  r.ok('the tool card names the tool and the system', /create_item/.test(toolCard) && /Tracker/.test(toolCard));
  // In PLAIN WORDS, one per line: Blake, 2026-12-07, on a card reading
  // "messageId: 1a250d... · forwardText: ...". The server's property names are
  // not something a person should have to read.
  r.ok('...shows the first argument', /Name\s+Pack samples/.test(toolCard));
  r.ok('...and every other one', /Board\s+Ops/.test(toolCard));
  r.ok('...and never the server\'s own property name', !/messageId|forwardText/.test(toolCard));
  r.ok('the button says what it does', /Do it/.test(toolCard));
  r.ok('and it does not say created', !/Create it/.test(toolCard));

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
