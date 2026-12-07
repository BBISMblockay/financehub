/* More than one connected system could do the same thing, end to end in the
 * real page.
 *
 * Live, 2026-12-07: a workspace with a tracker on two connections was told,
 * in grey text under the chat, "more than one connected system could send
 * this (Linear, monday.com). Say which one." -- a sentence asking a person to
 * retype a name SILO already knew. Nothing happened, and nothing said what to
 * press. What this asserts:
 *
 *   - the chat's choice comes back as BUTTONS, one per connected system,
 *     named with the system's own label.
 *   - the answer beside them says plainly that nothing has happened yet.
 *   - pressing one re-runs the SAME draft with that system chosen, and the
 *     label travels as `inputs.connection` -- never as a retyped message.
 *   - the card goes when it is answered, so a second press cannot send twice.
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const TASK = '55555555-5555-4555-8555-555555555555';
const ACTION = '99999999-9999-4999-8999-999999999999';

// What silo-chat answers when the runner refused with a choice.
const CHOICE = {
  answer: 'Nothing has happened yet. More than one connected system could do that (Tracker A, Tracker B) -- choose one below.',
  choose_connection: {
    capability: 'create_tracker_issue',
    target: TASK,
    choices: ['Tracker A', 'Tracker B'],
  },
  queries_run: [],
  route: 'action',
};

const DRAFT = {
  status: 200,
  body: {
    ok: true,
    action: {
      id: ACTION,
      capability: 'create_tracker_issue',
      title: 'Create "Pack samples" in Tracker B',
      what: 'Pack samples',
      via: 'Tracker B',
      marker: 'SILO-A1B2C3D4E5F6',
    },
    what: 'Pack samples',
    saved: [],
    not_saved: [],
  },
};

const r = createReporter('ask-silo-choose-connection');

(async () => {
  const suite = await startSuite({ viewport: { width: 1280, height: 900 }, secureContext: true });

  await suite.context.route('**/functions/v1/silo-chat', async (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(CHOICE),
  }));

  const runner = [];
  const WAITING = { status: 200, body: { ok: true, via: null, blocked: null, waiting: [] } };
  await suite.context.route('**/functions/v1/silo-action-run', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    runner.push(body);
    const next = body.mode === 'draft' ? DRAFT : WAITING;
    return route.fulfill({
      status: next.status, contentType: 'application/json', body: JSON.stringify(next.body),
    });
  });

  const page = await suite.open('/v2/silo-chat.html', {}, {
    rpc: { silo_actions_enabled: () => true },
    ready: () => !!document.getElementById('input'),
  });

  await page.fill('#input', 'create task PACK-12 in a tracker');
  await page.click('#btnSend');
  await page.waitForTimeout(700);

  // ── 1. the choice is buttons, not a sentence to answer by typing ───────
  const pickCard = await page.$('[data-pick-card]');
  r.ok('the choice is offered as a card', pickCard !== null);
  const picks = await page.$$eval('[data-pick-connection]', (els) => els.map((e) => e.textContent.trim()));
  r.test('one button per connected system', () => r.eq(picks.length, 2));
  r.ok('...named with the system\'s own label', picks.includes('Tracker A') && picks.includes('Tracker B'));
  const log = await page.textContent('#log');
  r.ok('and the answer says nothing has happened', /nothing has happened yet/i.test(log));
  r.test('nothing was drafted while the choice stood',
    () => r.eq(runner.filter((c) => c.mode === 'draft').length, 0));

  // ── 2. pressing one carries the label, and the ask is not retyped ──────
  await page.click('[data-pick-connection="Tracker B"]');
  await page.waitForTimeout(800);

  const draft = runner.filter((c) => c.mode === 'draft').pop() || {};
  r.test('the pick runs the same draft', () => r.eq(draft.capability, 'create_tracker_issue'));
  r.test('...for the same thing', () => r.eq(draft.target, TASK));
  r.test('...with the chosen system attached', () => r.eq(draft.inputs?.connection, 'Tracker B'));
  r.test('...once', () => r.eq(runner.filter((c) => c.mode === 'draft').length, 1));

  // ── 3. the card goes, so it cannot be answered twice ───────────────────
  r.ok('the choice card is gone once answered', await page.$('[data-pick-card]') === null);
  const card = await page.$(`[data-action-card="${ACTION}"]`);
  r.ok('and the real card is in its place', card !== null);
  const cardText = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('naming the system that was chosen', /Tracker B/.test(cardText));

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
