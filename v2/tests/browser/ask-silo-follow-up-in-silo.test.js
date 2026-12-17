/* After the outside write: what changes in SILO, asked and then done.
 *
 * Blake, on the first live tracker issue: "Ask silo should have asked if
 * something to change on task in silo. Then if user said yes make the change."
 * The create had left the SILO task exactly as it was, so the owning page
 * showed nothing. What this asserts, in the real page:
 *
 *   - the question comes from the capability ROW, not from this page: the
 *     wording and the options are whatever the database declares.
 *   - it is asked only after a success, and only where SILO recorded the write
 *     itself -- a question resting on an unproven write is worse than silence.
 *   - a yes calls the database function with the chosen value and nothing else,
 *     and the card then says what changed.
 *   - a refusal that changes no row (RLS) is NOT reported as done.
 *   - "Leave it" writes nothing at all.
 *
 * Mutations (each must fail this suite):
 *   ASK_SILO_FOLLOW_UP_MUTATION=ownwords   the page asks its own question instead of the declared one
 *   ASK_SILO_FOLLOW_UP_MUTATION=anyvalue   a press applies a fixed value, not the one pressed
 *   ASK_SILO_FOLLOW_UP_MUTATION=optimistic a change that changed no row is reported as done
 *   ASK_SILO_FOLLOW_UP_MUTATION=leaveapplies "Leave it" writes the first option anyway
 *   ASK_SILO_FOLLOW_UP_MUTATION=unproven   the question is asked even where SILO could not record the write
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const ACTION = '99999999-9999-4999-8999-999999999999';
const ACTION2 = '88888888-8888-4888-8888-888888888888';
const MARKER = 'SILO-A1B2C3D4E5F6';
const ISSUE_URL = 'https://tracker.example/ISSUE-7';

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

const CREATED = {
  status: 200,
  body: {
    ok: true, status: 'done', action_id: ACTION, outcome: 'ok', marker: MARKER,
    external_id: 'ISSUE-7', external_url: ISSUE_URL, evidence: ISSUE_URL,
    via: 'Tracker', recorded: true,
    message: `Created in Tracker: ${ISSUE_URL}.`,
  },
};

// What the capability row declares. The page must use these words, not its own.
const FOLLOW_UP = {
  ask: 'Anything to change on the task in SILO?',
  column: 'status',
  done_value: 'done',
  options: [
    { value: 'in_progress', label: 'Mark it in progress' },
    { value: 'done', label: 'Mark it done' },
  ],
};

// A deliberately broken copy of the page, served instead of the real one, so
// every guard above is proved to be doing the work rather than passing by
// accident. A pattern that no longer matches the source exits 3: a stale
// mutation fails the suite for the wrong reason and reads exactly like a guard
// under test.
const MUTATIONS = {
  ownwords: ['/silo-chat-workspace.js', 'data-follow-ask="${esc(id)}">${esc(offer.ask)}<', 'data-follow-ask="${esc(id)}">Update the record?<'],
  anyvalue: ['/silo-chat-workspace.js', "{ p_action_id: id, p_value: value }", "{ p_action_id: id, p_value: 'in_progress' }"],
  optimistic: ['/silo-chat-workspace.js', 'if (data && data.changed === true) {', 'if (data || true) {'],
  leaveapplies: ['/silo-chat-workspace.js', "const followLeave = ev.target.closest('[data-follow-leave]');",
    "const followLeave = null; { const l = ev.target.closest('[data-follow-leave]'); if (l) await applyFollowUp(l.dataset.followLeave, 'in_progress'); }"],
  unproven: ['/silo-chat-workspace.js', 'followUp: unrecorded ? null : FOLLOW_UPS.get(card?.dataset.capability) || null,',
    'followUp: FOLLOW_UPS.get(card?.dataset.capability) || null,'],
};
const MUT = process.env.ASK_SILO_FOLLOW_UP_MUTATION || '';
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

const r = createReporter('ask-silo-follow-up-in-silo');

(async () => {
  const suite = await startSuite({ viewport: { width: 1280, height: 900 }, secureContext: true, transform });

  // The second question proposes a SECOND action, whose write SILO cannot
  // record (section 5).
  let turn = 0;
  await suite.context.route('**/functions/v1/silo-chat', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(turn++ === 0 ? ANSWER : {
      ...ANSWER,
      proposed_actions: [{ ...ANSWER.proposed_actions[0], id: ACTION2 }],
    }),
  }));

  const runner = [];
  const WAITING = { status: 200, body: { ok: true, via: 'Tracker', blocked: null, waiting: [] } };
  await suite.context.route('**/functions/v1/silo-action-run', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    runner.push(body);
    const next = body.mode
      ? WAITING
      : (body.action_id === ACTION2
        ? { status: 200, body: { ...CREATED.body, action_id: ACTION2, recorded: false } }
        : CREATED);
    return route.fulfill({
      status: next.status, contentType: 'application/json', body: JSON.stringify(next.body),
    });
  });

  // Every call to the follow-up function, and what it is told to answer.
  const page = await suite.open('/v2/silo-chat.html', {
    // The capability rows, exactly as the page reads them.
    silo_action_capabilities: [
      { capability: 'create_tracker_issue', follow_up: FOLLOW_UP },
      { capability: 'send_po_email', follow_up: null },
    ],
  }, {
    rpc: {
      silo_actions_enabled: () => true,
      silo_action_apply_follow_up: (args) => {
        window.__applied = window.__applied || [];
        window.__applied.push(args);
        return { changed: window.__followUpChanges !== false, table: 'launch_tasks', column: 'status', value: args.p_value };
      },
    },
    ready: () => !!document.getElementById('input'),
  });

  await page.fill('#input', 'create task PACK-12 in Tracker');
  await page.click('#btnSend');
  await page.waitForTimeout(700);
  await page.click('[data-approve]');
  await page.waitForTimeout(900);

  // ── 1. the question, in the database's words ───────────────────────────
  const card = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('the card says it was created', /created/i.test(card));
  r.ok('the question is the one the capability declares', card.includes(FOLLOW_UP.ask));
  r.ok('and so are the options', /mark it in progress/i.test(card) && /mark it done/i.test(card));
  r.ok('leaving it alone is offered too', await page.$('[data-follow-leave]') !== null);

  // ── 2. a yes changes the record, once ──────────────────────────────────
  await page.click('[data-follow-up][data-follow-value="done"]');
  await page.waitForTimeout(700);

  const calls = await page.evaluate(() => window.__applied || []);
  r.test('the database was asked to apply it', () => r.eq(calls.length, 1));
  r.test('...for that action', () => r.eq(calls[0].p_action_id, ACTION));
  r.test('...with the value that was pressed', () => r.eq(calls[0].p_value, 'done'));
  const after = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('the card says what changed', /mark it done in silo|marked|done in silo/i.test(after));
  r.ok('and stops asking', await page.$('[data-follow-up]') === null);
  r.ok('the link to the record is still there', await page.$(`[data-action-link="${ACTION}"]`) !== null);

  // ── 3. a change that changed nothing is not reported as done ───────────
  await page.evaluate(() => {
    window.__followUpChanges = false;
    window.__applied = [];
    const el = document.querySelector('[data-action-card]');
    const id = el.getAttribute('data-action-card');
    el.innerHTML = '<div class="ac-action-title">Created.</div>'
      + `<div class="ac-action-facts" data-follow-ask="${id}">Anything to change on the task in SILO?</div>`
      + `<div class="ac-action-acts" data-follow-acts="${id}">`
      + `<button type="button" class="ac-save-btn" data-follow-up="${id}" data-follow-value="done">Mark it done</button></div>`;
  });
  await page.click('[data-follow-up][data-follow-value="done"]');
  await page.waitForTimeout(700);
  const refused = await page.textContent(`[data-action-card="${ACTION}"]`);
  r.ok('the question stays, because nothing changed', refused.includes('Anything to change'));
  r.ok('and the card does not claim it was done', !/done in silo/i.test(refused));
  r.ok('the person is told why', /permission/i.test(await page.textContent('#status')));

  // ── 4. Leave it writes nothing ─────────────────────────────────────────
  await page.evaluate(() => {
    window.__applied = [];
    const el = document.querySelector('[data-action-card]');
    const id = el.getAttribute('data-action-card');
    el.innerHTML = `<div class="ac-action-facts" data-follow-ask="${id}">Anything to change on the task in SILO?</div>`
      + `<div class="ac-action-acts" data-follow-acts="${id}">`
      + `<button type="button" class="ac-save-btn" data-follow-leave="${id}">Leave it</button></div>`;
  });
  await page.click('[data-follow-leave]');
  await page.waitForTimeout(400);
  const left = await page.evaluate(() => (window.__applied || []).length);
  r.test('nothing was applied', () => r.eq(left, 0));
  r.ok('and the question is gone', !(await page.textContent(`[data-action-card="${ACTION}"]`)).includes('Anything to change'));

  // ── 5. no question where SILO could not record the write ──────────────
  // A question about changing SILO's own record would rest on a write SILO
  // itself did not save -- and the person's attention belongs on keeping the
  // link instead.
  await page.fill('#input', 'create task PACK-13 in Tracker');
  await page.click('#btnSend');
  await page.waitForTimeout(700);
  await page.click(`[data-approve="${ACTION2}"]`);
  await page.waitForTimeout(900);
  const unrec = await page.textContent(`[data-action-card="${ACTION2}"]`);
  r.ok('an unrecorded write says so', /could not save the link/i.test(unrec));
  r.ok('and is asked nothing about SILO', !unrec.includes(FOLLOW_UP.ask));
  r.ok('with no button to change the record', await page.$(`[data-follow-up="${ACTION2}"]`) === null);

  await page.close();
  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
