/* Work waiting in SILO, offered in Ask SILO itself -- and what pressing it does.
 *
 * This is the cheap route, against the real page: SILO already knows what a
 * person queued, so it offers it above the message box and builds the card
 * from that row. Nothing here involves a model, and nothing here sends: the
 * card that appears is the same card a model-proposed action produces, and it
 * still waits for a person to press Send on it.
 *
 * What must hold:
 *
 *   on, with something queued
 *     - the strip appears, naming what is waiting and who it would go to
 *     - pressing Send asks silo-action-run to DRAFT it, and renders the card
 *
 *   on, with something missing
 *     - the answer is a question, with the input it asked for and the record
 *       it would be kept on -- not a card
 *     - answering it carries the value back, and "save" is a SEPARATE press:
 *       sending once does not write anything to the record
 *
 *   off
 *     - no strip, and silo-action-run is not asked anything at all
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const PO = '55555555-5555-4555-8555-555555555555';

const WAITING = {
  status: 200,
  body: {
    ok: true,
    via: 'Mailbox',
    blocked: null,
    waiting: [{
      capability: 'send_po_email',
      target: PO,
      title: 'Send PO 341 to its vendor',
      what: 'PO 341',
      to: 'orders@factory.example',
      cc: [],
    }],
  },
};

const DRAFTED = {
  status: 200,
  body: {
    ok: true,
    saved: [],
    not_saved: [],
    action: {
      id: '99999999-9999-4999-8999-999999999999',
      capability: 'send_po_email',
      title: 'Send PO 341 to orders@factory.example',
      po_name: 'PO 341',
      to: 'orders@factory.example',
      cc: [],
      via: 'Mailbox',
    },
  },
};

const NEEDS_INPUT = {
  status: 200,
  body: {
    ok: true,
    capability: 'send_po_email',
    target: PO,
    what: 'PO 341',
    via: 'Mailbox',
    needs_input: [{
      key: 'to',
      kind: 'email',
      question: 'Pilot Test Vendor has no email address in SILO. Who should this purchase order go to?',
      save_to: { record: 'factories', column: 'contact_email', label: 'Pilot Test Vendor' },
    }],
  },
};

const r = createReporter('ask-silo-waiting-work');

(async () => {
  const suite = await startSuite({ viewport: { width: 1280, height: 900 }, secureContext: true });

  const GATES = {
    on: { silo_actions_enabled: () => true },
    off: { silo_actions_enabled: () => false },
  };
  const open = (gate, answers) => suite.open('/v2/silo-chat.html', {}, {
    rpc: GATES[gate],
    edge: { 'silo-action-run': answers },
    ready: () => !!document.getElementById('input'),
  });
  const calls = (page) => page.evaluate(() => (window.__EDGE_CALLS__ || [])
    .filter((c) => c.name === 'silo-action-run').map((c) => c.body));

  // ── 1. something queued, offered and pressed ───────────────────────────
  const on = await open('on', [WAITING, DRAFTED, WAITING]);
  await on.waitForTimeout(700);

  const strip = await on.textContent('#waiting');
  r.ok('the strip names what is waiting', /PO 341/.test(strip));
  r.ok('and who it would go to', /orders@factory\.example/.test(strip));
  r.ok('with one press to send it', await on.$('#waiting [data-send-waiting]') !== null);
  r.ok('it does not say what anything costs',
    !/cent|¢|\$|free|cost/i.test(strip));

  await on.click('#waiting [data-send-waiting]');
  await on.waitForTimeout(900);

  const asked = await calls(on);
  r.test('the first thing it did was read what is waiting', () => r.eq(asked[0].mode, 'waiting'));
  r.test('pressing it asked for a draft', () => r.eq(asked[1].mode, 'draft'));
  r.test('...of that purchase order', () => r.eq(asked[1].target, PO));
  r.test('...and sent no answers it was not given', () => r.eq(asked[1].inputs, undefined));
  r.ok('nothing was asked to be saved', asked[1].save_inputs === undefined);

  const log = await on.textContent('#log');
  r.ok('the card is in the conversation', /Send PO 341 to orders@factory\.example/.test(log));
  // The sentence is the capability's own since 2026-12-05 (a tracker issue is
  // not "sent"), so this asserts the PO capability's wording, not a shared one.
  r.ok('and it says plainly that nothing has gone out', /Nothing has gone out yet/i.test(log));
  r.ok('the card waits for a person', await on.$('[data-approve]') !== null);
  await on.close();

  // ── 2. something missing: asked once, saved on a second press ──────────
  const ask = await open('on', [WAITING, NEEDS_INPUT, DRAFTED, WAITING]);
  await ask.waitForTimeout(700);
  await ask.click('#waiting [data-send-waiting]');
  await ask.waitForTimeout(700);

  const askCard = await ask.$('[data-ask-card]');
  r.ok('a question is asked, not a card offered', askCard !== null);
  r.ok('no send card is offered yet', await ask.$('[data-approve]') === null);
  const askText = await ask.textContent('#log');
  r.ok('the question is the one the registry wrote', /has no email address in SILO/.test(askText));
  r.ok('and it offers to keep it on the record that owns it', /save it on Pilot Test Vendor/i.test(askText));
  r.ok('sending once without keeping it is also offered', /just this once/i.test(askText));

  await ask.fill('[data-ask-input="to"]', 'orders@factory.example');
  await ask.click('[data-ask-send="save"]');
  await ask.waitForTimeout(900);

  const answered = await calls(ask);
  const draft = answered.filter((c) => c.mode === 'draft').pop();
  r.test('the answer is carried back', () => r.eq(draft.inputs.to, 'orders@factory.example'));
  r.test('and keeping it was asked for explicitly', () => r.eq(draft.save_inputs, true));
  r.ok('the question card is gone once it is answered', await ask.$('[data-ask-card]') === null);
  await ask.close();

  // ── 3. a workspace nobody switched on ──────────────────────────────────
  const off = await open('off', [WAITING]);
  await off.waitForTimeout(700);
  r.ok('the strip is not shown', await off.getAttribute('#waiting', 'hidden') !== null);
  r.test('and the runner is not asked anything', async () => r.eq((await calls(off)).length, 0));
  await off.close();

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
