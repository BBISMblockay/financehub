/* A provider that created the record and then lost the reply, end to end in the
 * real page.
 *
 * This is the one failure in the whole outside-actions path that can cost a
 * person something they cannot take back: a second record in somebody else's
 * system. Everything else is recoverable. So the flow is asserted against the
 * page a person actually presses:
 *
 *   - the button says what the action DOES. An issue in a connected tracker is
 *     created; it is not "filed" and it is not "sent".
 *   - the reply is lost: the card says OUTCOME UNKNOWN, offers to go and look,
 *     and claims nothing either way.
 *   - exactly ONE create leaves the page, counted across the whole flow --
 *     including after the recovery, which is a read.
 *   - what the recovery finds is a CLICKABLE link to the record itself.
 *
 * The runner is stubbed at the network boundary and every posted body is
 * recorded, so the count of creates is the count of calls that would really
 * have gone out.
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const ACTION = '99999999-9999-4999-8999-999999999999';
const MARKER = 'SILO-A1B2C3D4E5F6';
const ISSUE_URL = 'https://tracker.example/ISSUE-7';

// What silo-chat answers: one card, for the non-email capability.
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

// The provider created it and the connection broke before the reply.
const LOST_REPLY = {
  status: 502,
  body: {
    ok: false,
    status: 'unknown',
    action_id: ACTION,
    outcome: 'unknown',
    marker: MARKER,
    recoverable: true,
    message: 'Tracker broke off after SILO asked it to create this, so SILO cannot say whether it was created.'
      + ` If it was, it carries the reference ${MARKER} -- SILO can look for that rather than creating a second one.`,
  },
};

// The read found it.
const FOUND = {
  status: 200,
  body: {
    ok: true,
    status: 'done',
    action_id: ACTION,
    outcome: 'ok',
    recovered: true,
    marker: MARKER,
    external_id: 'ISSUE-7',
    external_url: ISSUE_URL,
    evidence: ISSUE_URL,
    searched_with: 'search_issues',
    message: `Found it in Tracker: ${ISSUE_URL}. The action is recorded as done, and nothing was created.`,
  },
};

const r = createReporter('ask-silo-unknown-outcome');

(async () => {
  const suite = await startSuite({ viewport: { width: 1280, height: 900 }, secureContext: true });

  await suite.context.route('**/functions/v1/silo-chat', async (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(ANSWER),
  }));

  // Every call to the runner, in order, with the body the page posted.
  // Answered BY MODE, not by call order: the page reads what is waiting as it
  // loads, and a flat script would hand that read the create's answer.
  const runner = [];
  const WAITING = { status: 200, body: { ok: true, via: 'Tracker', blocked: null, waiting: [] } };
  let recoverAnswer = FOUND;
  await suite.context.route('**/functions/v1/silo-action-run', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    runner.push(body);
    const next = body.mode === 'recover' ? recoverAnswer
      : body.mode ? WAITING
        : LOST_REPLY;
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

  // ── 1. the card, before anything is pressed ────────────────────────────
  const press = await page.textContent('[data-approve]');
  r.ok('the button says what it does', /create it/i.test(press));
  r.ok('it is not called filing', !/file it/i.test(press));
  r.ok('it is not called sending', !/send/i.test(press));
  r.test('nothing has gone out yet', () => r.eq(creates().length, 0));

  // ── 2. the provider creates it and loses the reply ─────────────────────
  await page.click('[data-approve]');
  await page.waitForTimeout(900);

  const card = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('the card says the outcome is unknown', /outcome unknown/i.test(card));
  r.ok('it does not claim it was created', !/^created\.$/im.test(card));
  r.ok('nor that it failed', !/not created|nothing was created/i.test(card));
  r.ok('it names the reference the record carries', card.includes(MARKER));
  r.ok('and it offers to go and look', await page.$('[data-recover-action]') !== null);
  r.ok('there is no second create button', await page.$(`[data-action-card="${ACTION}"] [data-approve]`) === null);
  r.test('exactly one create left the page', () => r.eq(creates().length, 1));

  // ── 3. the read finds the record it did create ─────────────────────────
  await page.click('[data-recover-action]');
  await page.waitForTimeout(900);

  const recovery = runner[runner.length - 1];
  r.test('the recovery is a read, by mode', () => r.eq(recovery.mode, 'recover'));
  r.test('...of that action', () => r.eq(recovery.action_id, ACTION));
  r.test('STILL exactly one create, after recovering', () => r.eq(creates().length, 1));

  const found = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('the card says it was found', /found it/i.test(found));
  r.ok('and that it is created', /created/i.test(found));
  const link = await page.$(`[data-action-link="${ACTION}"]`);
  r.ok('the record itself is a link', link !== null);
  r.test('...to the record the provider made',
    async () => r.eq(await page.getAttribute(`[data-action-link="${ACTION}"]`, 'href'), ISSUE_URL));
  r.ok('opened away from SILO, with no referrer',
    (await page.getAttribute(`[data-action-link="${ACTION}"]`, 'rel') || '').includes('noopener'));

  // ── 4. a search that finds nothing is not a verdict ────────────────────
  recoverAnswer = {
    status: 404,
    body: {
      ok: false,
      status: 'unknown',
      action_id: ACTION,
      marker: MARKER,
      message: `Tracker returned nothing carrying ${MARKER}, so the outcome is still unknown. Nothing was changed, and nothing was created.`,
    },
  };
  await page.evaluate(() => {
    // Put the card back into the unknown state the page renders, so the
    // not-found path is exercised on the real card rather than a new one.
    const el = document.querySelector('[data-action-card]');
    el.classList.remove('ac-action--done');
    el.innerHTML = '<div class="ac-action-title">Outcome unknown.</div>'
      + '<div class="ac-action-acts"><button type="button" class="ac-save-btn" '
      + `data-recover-action="${el.getAttribute('data-action-card')}">Find existing</button></div>`;
  });
  await page.click('[data-recover-action]');
  await page.waitForTimeout(900);
  const still = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('a search that finds nothing leaves it unknown', /outcome unknown/i.test(still));
  r.ok('and says nothing was created', /nothing was created/i.test(still));
  r.ok('the offer to look again stays', await page.$('[data-recover-action]') !== null);
  r.test('and still no second create', () => r.eq(creates().length, 1));

  // ── 5. a link is only ever a link ──────────────────────────────────────
  // What comes back here was written by whatever server the workspace
  // connected, and it lands in an href. A scheme that is not http(s) is not
  // rendered at all, so a connected server cannot put code behind "Open it".
  recoverAnswer = {
    status: 200,
    body: {
      ok: true, status: 'done', action_id: ACTION, outcome: 'ok', recovered: true,
      marker: MARKER, external_id: 'ISSUE-7',
      // eslint-disable-next-line no-script-url
      external_url: 'javascript:alert(1)',
      message: 'Found it in Tracker.',
    },
  };
  await page.evaluate(() => {
    const el = document.querySelector('[data-action-card]');
    el.innerHTML = '<div class="ac-action-title">Outcome unknown.</div>'
      + '<div class="ac-action-acts"><button type="button" class="ac-save-btn" '
      + `data-recover-action="${el.getAttribute('data-action-card')}">Find existing</button></div>`;
  });
  await page.click('[data-recover-action]');
  await page.waitForTimeout(900);
  r.ok('a non-http link is not rendered', await page.$(`[data-action-link="${ACTION}"]`) === null);
  r.ok('and the card still reports what happened', /found it/i.test(await page.textContent(`[data-action-card="${ACTION}"]`)));

  await page.close();
  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
