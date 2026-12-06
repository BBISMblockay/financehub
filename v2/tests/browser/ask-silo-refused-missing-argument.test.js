/* A connected server that requires more than its schema declares, end to end
 * in the real page.
 *
 * `required` is what a server chooses to publish. Linear publishes `team` as
 * an optional property of its issue create and then answers "team is required
 * when creating an issue" -- so the write fails for a reason only the server
 * knows, and nothing a person does in SILO fixes it. What this asserts:
 *
 *   - the card settles as NOT created, because the server answered and
 *     declined: no "outcome unknown", no offer to go looking for a record
 *     that does not exist.
 *   - the server's own argument comes back as a QUESTION, worded for the
 *     action it belongs to -- an issue is created, not sent.
 *   - answering it re-prepares the write with the answer attached, and offers
 *     to keep it on the connection for next time.
 *   - exactly ONE create leaves the page across the whole flow. The refused
 *     attempt is not retried behind the person's back, and preparing the
 *     second card is not a create.
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const ACTION = '99999999-9999-4999-8999-999999999999';
const SECOND = '88888888-8888-4888-8888-888888888888';
const MARKER = 'SILO-A1B2C3D4E5F6';
const TASK = '55555555-5555-4555-8555-555555555555';

const ANSWER = {
  answer: 'That is waiting on you.',
  proposed_actions: [{
    id: ACTION,
    capability: 'create_tracker_issue',
    title: 'Create "Pack samples" in Tracker',
    facts: 'Created in Tracker, the account this workspace connected',
    via: 'Tracker',
  }],
};

// The server answered and declined, naming one of its OWN arguments.
const REFUSED = {
  status: 502,
  body: {
    ok: false,
    status: 'failed',
    action_id: ACTION,
    outcome: 'refused',
    marker: MARKER,
    message: 'Nothing was created: the tool reported a failure: Error: team is required when creating an issue.',
    capability: 'create_tracker_issue',
    target: TASK,
    what: 'Pack samples',
    via: 'Tracker',
    needs_input: [{
      key: 'tool_default:team',
      kind: 'text',
      question: 'Tracker needs team for every task in a connected tracker. What should SILO use?'
        + ' It will remember it for next time.',
      save_to: { record: 'silo_mcp_connections', column: 'tool_defaults.team', label: 'Tracker' },
    }],
  },
};

// The second draft, built with the answer.
const REDRAFT = {
  status: 200,
  body: {
    ok: true,
    action: {
      id: SECOND,
      capability: 'create_tracker_issue',
      title: 'Create "Pack samples" in Tracker',
      what: 'Pack samples',
      via: 'Tracker',
      marker: MARKER,
    },
    what: 'Pack samples',
    saved: [{ record: 'silo_mcp_connections', column: 'tool_defaults.team' }],
    not_saved: [],
  },
};

const r = createReporter('ask-silo-refused-missing-argument');

(async () => {
  const suite = await startSuite({ viewport: { width: 1280, height: 900 }, secureContext: true });

  await suite.context.route('**/functions/v1/silo-chat', async (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(ANSWER),
  }));

  const runner = [];
  const WAITING = { status: 200, body: { ok: true, via: 'Tracker', blocked: null, waiting: [] } };
  await suite.context.route('**/functions/v1/silo-action-run', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    runner.push(body);
    const next = body.mode === 'draft' ? REDRAFT
      : body.mode ? WAITING
        : REFUSED;
    return route.fulfill({
      status: next.status, contentType: 'application/json', body: JSON.stringify(next.body),
    });
  });

  const page = await suite.open('/v2/silo-chat.html', {}, {
    rpc: { silo_actions_enabled: () => true },
    ready: () => !!document.getElementById('input'),
  });

  // A create is a call carrying no mode: the default mode IS the write.
  const creates = () => runner.filter((c) => !c.mode && c.action_id);

  await page.fill('#input', 'create task PACK-12 in Tracker');
  await page.click('#btnSend');
  await page.waitForTimeout(700);
  r.test('nothing has gone out yet', () => r.eq(creates().length, 0));

  // ── 1. the server declines, naming its own argument ────────────────────
  await page.click('[data-approve]');
  await page.waitForTimeout(900);

  const card = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('the card says nothing was created', /not created|nothing was created/i.test(card));
  r.ok('it does not call a refusal an unknown', !/outcome unknown/i.test(card));
  r.ok('and it does not claim it was created', !/^created\.$/im.test(card));
  r.ok('there is nothing to go and look for', await page.$('[data-recover-action]') === null);
  r.test('exactly one create left the page', () => r.eq(creates().length, 1));

  // ── 2. the refusal is a question, in this action's own words ───────────
  const ask = await page.$('[data-ask-card]');
  r.ok('the server\'s own argument is asked for', ask !== null);
  const askText = await page.textContent('[data-ask-card]');
  r.ok('under the server\'s own property name', /needs team/i.test(askText));
  r.ok('it says the answer will be kept', /remember it for next time/i.test(askText));
  r.ok('the card is about creating', /create/i.test(askText));
  r.ok('not about sending', !/send/i.test(askText));
  r.ok('there is somewhere to type it', await page.$('[data-ask-input="tool_default:team"]') !== null);
  const saveBtn = await page.textContent('[data-ask-send="save"]');
  r.ok('and keeping it names where it goes', /tracker/i.test(saveBtn));

  // ── 3. answering it prepares the write again, with the answer ──────────
  await page.fill('[data-ask-input="tool_default:team"]', 'ENG');
  await page.click('[data-ask-send="save"]');
  await page.waitForTimeout(900);

  // The draft call itself, not the last call: preparing a card is followed by
  // a read of what is still waiting.
  const redraft = runner.filter((c) => c.mode === 'draft').pop() || {};
  r.test('the answer goes back as a draft', () => r.eq(redraft.mode, 'draft'));
  r.test('...once, not twice', () => r.eq(runner.filter((c) => c.mode === 'draft').length, 1));
  r.test('...for the same task', () => r.eq(redraft.target, TASK));
  r.test('...carrying what was typed, under the server\'s property name',
    () => r.eq(redraft.inputs['tool_default:team'], 'ENG'));
  r.test('...and asking SILO to keep it', () => r.eq(redraft.save_inputs, true));
  r.test('STILL exactly one create', () => r.eq(creates().length, 1));

  const second = await page.$(`[data-action-card="${SECOND}"]`);
  r.ok('a fresh card is offered, not a silent retry', second !== null);
  const log = await page.textContent('#log');
  r.ok('and it says nothing has been created yet', /nothing has been created yet/i.test(log));
  r.ok('not that nothing has been sent', !/nothing has been sent/i.test(log));
  r.ok('the question is gone once answered', await page.$('[data-ask-card]') === null);

  await page.close();
  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
