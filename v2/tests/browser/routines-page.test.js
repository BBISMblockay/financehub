/* The Routines page, in the real v2/routines.html.
 *
 * A routine is a RULE since 20261209190000: a sentence, a number and a clock,
 * never one record. What this asserts, because these are the ways the page
 * could mislead a person about work that happens while nobody is watching:
 *
 *   - the rules on offer are SENTENCES. No capability id, no column name and
 *     no SQL reaches the screen -- Blake's screenshot of the old page
 *     (2026-12-08) had `call_connected_tool` and `send_po_email` on it, and
 *     "Save issue on Linear" with no issue behind it.
 *   - keeping a rule sends the cadence the two pickers COMPOSE (Mondays +
 *     4:00 PM -> 'monday_1600') and the number the person typed, not one the
 *     page invented.
 *   - a rule says how many records it matches RIGHT NOW, so nobody keeps a
 *     rule that would do nothing; a count past the card's cap reads "25+"
 *     rather than a number that is wrong.
 *   - a firing says how many records went on the card and how many are
 *     waiting for the next run. "Raised a card" alone hides the batch.
 *   - every reason the database can store for a skipped firing is rendered as
 *     a sentence. A raw token like `already_raised` on screen is the page
 *     silently failing to explain why nothing happened.
 *   - a paused routine says Paused and carries the reason the clock wrote.
 *   - Remove asks first, and reaches the database only on a yes.
 *   - a rule already kept is not offered again, because the database refuses a
 *     second routine per rule and offering one offers an error.
 *
 * Mutations (each must make this suite fail):
 *   ROUTINES_UI_MUTATION=rawreason    a stored skip reason is printed as its token
 *   ROUTINES_UI_MUTATION=fixedcadence the time picker is ignored and 7:00 is always sent
 *   ROUTINES_UI_MUTATION=fixednumber  the number the person typed is dropped
 *   ROUTINES_UI_MUTATION=removesilent Remove deletes without asking
 *   ROUTINES_UI_MUTATION=keptagain    a rule this person already keeps is offered again
 *   ROUTINES_UI_MUTATION=rawrefusal   a refusal is shown as the database wrote it
 *   ROUTINES_UI_MUTATION=pausedcounts a paused routine counts as running
 *   ROUTINES_UI_MUTATION=hidebatch    a firing no longer says how many records it carried
 *   ROUTINES_UI_MUTATION=exactcount   a count past the cap is printed as if it were exact
 *   ROUTINES_UI_MUTATION=exactbacklog a backlog deeper than one scan is stated as the whole truth
 */
'use strict';

const assert = require('node:assert');
const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const PAGE = '/v2/routines.html';
const MUTATIONS = {
  rawreason: [PAGE, 'return SKIPS[run.reason] ? SKIPS[run.reason] : `Skipped — ${esc(run.reason || \'no reason recorded\')}`;',
    'return `Skipped — ${esc(run.reason || \'no reason recorded\')}`;'],
  fixedcadence: [PAGE, "p_cadence: `${freq}_${time}`,", "p_cadence: `${freq}_0700`,"],
  fixednumber: [PAGE, "p_param: param === undefined || param === '' ? null : Number(param),", 'p_param: null,'],
  removesilent: [PAGE, 'if (!window.confirm(`Remove “${routine.name}”? Cards it already raised are left alone.`)) return;', ''],
  keptagain: [PAGE, 'const list = RULES.filter((r) => !r.kept);', 'const list = RULES;'],
  rawrefusal: [PAGE, "if (/already_a_routine/.test(m)) return 'You already keep that rule.';", ''],
  pausedcounts: [PAGE, 'const active = ROUTINES.filter((r) => !r.is_paused).length;', 'const active = ROUTINES.length;'],
  hidebatch: [PAGE, "const main = n === 1 ? 'Raised a card for 1 record' : `Raised one card for ${n} records`;",
    "const main = 'Raised a card';"],
  exactcount: [PAGE, "const matchText = (n) => (Number(n) > 25 ? '25+' : String(Number(n || 0)));",
    'const matchText = (n) => String(Number(n || 0));'],
  exactbacklog: [PAGE, "const overText = run.detail?.left_over_capped ? `${over}+` : String(over);",
    'const overText = String(over);'],
};

const MUT = process.env.ROUTINES_UI_MUTATION || '';
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);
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

const CO = 'test-company';
const ME = 'test-user';
const R1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';

// Every reason silo_routines_raise_due can store. A reason the page has no
// sentence for is caught here rather than on someone's screen.
const REASONS = [
  'nothing_matched', 'already_raised', 'no_authority', 'owner_gone',
  'card_waiting', 'card_waiting_race', 'daily_ceiling', 'value_not_offered',
  'actions_off', 'tool_not_allowed', 'capability_withdrawn',
];

const routine = (over) => Object.assign({
  id: R1,
  company_entity_id: CO,
  name: 'every request finished more than 30 days ago and still not archived',
  card_title: 'Every request finished more than 30 days ago and still not archived',
  capability: 'set_request_status',
  detail: { becomes: 'archived', finder_key: 'requests_done_not_archived', param: 30 },
  finder_key: 'requests_done_not_archived',
  finder_param: 30,
  firing: 'clock',
  cadence_preset: 'weekdays_0700',
  timezone: 'America/Los_Angeles',
  is_paused: false,
  paused_reason: null,
  next_run_at: '2026-12-10T15:00:00Z',
  last_run_at: '2026-12-09T15:00:00Z',
  max_firings_per_day: 4,
  created_by: ME,
  created_at: '2026-12-01T00:00:00Z',
}, over || {});

// What silo_routine_rules_available() answers: sentences, and nothing a
// database would recognise.
const KEPT_RULE = {
  finder_key: 'requests_done_not_archived',
  sentence: 'every request finished more than N days ago and still not archived',
  title: 'Every request finished more than 30 days ago and still not archived',
  noun: 'request',
  becomes: 'archived',
  becomes_label: 'Archived',
  param_label: 'days since it was finished',
  param_default: 30,
  param_min: 1,
  param_max: 365,
  matches_now: 4,
  kept: true,
};
const FREE_RULE = {
  finder_key: 'bookings_in_transit_past_eta',
  sentence: 'every container still in transit N days after the day it was due to arrive',
  title: 'Every container still in transit 3 days after the day it was due to arrive',
  noun: 'shipment booking',
  becomes: 'Delayed',
  becomes_label: 'Delayed',
  param_label: 'days past its ETA',
  param_default: 3,
  param_min: 0,
  param_max: 120,
  matches_now: 26,
  kept: false,
};

const run = (over) => Object.assign({
  id: 1,
  routine_id: R1,
  company_entity_id: CO,
  outcome: 'skipped',
  reason: 'already_raised',
  fired_at: '2026-12-08T15:00:00Z',
  cost_cents: 0,
  action_id: null,
  detail: {},
}, over || {});

const r = createReporter('routines-page');

const RPC_RECORDER = '(args) => { window.__RPC__ = (window.__RPC__ || []).concat([args]); return []; }';

(async () => {
  const suite = await startSuite({ viewport: { width: 1360, height: 950 }, transform });
  const ready = () => {
    const n = document.getElementById('listBody');
    return n && !/Loading/.test(n.textContent);
  };
  const rulesRpc = (rules) => `() => (${JSON.stringify(rules)})`;
  const recorders = (rules) => ({
    silo_routine_rules_available: rulesRpc(rules),
    silo_routine_save_rule: RPC_RECORDER,
    silo_routine_delete: RPC_RECORDER,
    silo_routine_set_paused: RPC_RECORDER,
    silo_routine_set_param: RPC_RECORDER,
  });

  // ---- one kept rule, every stored reason, one rule still on offer
  {
    const page = await suite.open('/v2/routines.html', {
      silo_routines: [routine()],
      silo_routine_runs: [
        // The most recent firing, so the row's "last run" is the raised one:
        // highest id and latest time, however the fixture is read back.
        run({ id: 99, outcome: 'raised', reason: null, fired_at: '2026-12-09T15:00:00Z',
          detail: { records: 7, new: 9, left_over: 2 } }),
        // A firing that hit the scan's own ceiling: what is waiting is at
        // least this many, which is a different sentence from a count.
        run({ id: 98, outcome: 'raised', reason: null, fired_at: '2026-12-09T05:00:00Z',
          detail: { records: 25, new: 525, left_over: 500, left_over_capped: true } }),
        ...REASONS.map((reason, i) => run({ id: i + 1, reason })),
      ],
      silo_action_requests: [
        { id: 'p1', company_entity_id: CO, requested_by: ME, status: 'proposed' },
        { id: 'p2', company_entity_id: CO, requested_by: ME, status: 'proposed' },
      ],
      profiles: [{ id: ME, role: 'admin' }],
    }, { ready, rpc: recorders([KEPT_RULE, FREE_RULE]) });

    const listText = await page.textContent('#listBody');
    r.has(listText, 'Every request finished more than 30 days ago', 'the rule is listed as a sentence, with its number in it');
    r.has(listText, 'Moves each one to Archived', 'and what it does to each record it finds');
    r.ok('the stored preset is read back in words', /Weekdays, 7:00 AM/.test(listText));
    r.not(listText, 'weekdays_0700', 'the raw preset token is not on screen');
    r.not(listText, 'set_request_status', 'no capability id reaches the screen');
    r.not(listText, 'mail_items', 'nor a table name');
    r.eq(await page.textContent('#kpiActive'), '1', 'one rule is running');
    r.eq(await page.textContent('#kpiWaiting'), '2', 'and the cards waiting on a person are counted');

    // A firing says what it carried, which is the whole point of a rule.
    r.has(listText, 'Raised one card for 7 records', 'a firing says how many records went on the card');
    r.has(listText, '2 more are waiting', 'and what the cap left for the next run');

    await page.click('[data-history]');
    const hist = await page.textContent('#listBody');
    // A firing looks no deeper than 500 records still to ask about, so past
    // that the number waiting is a floor, and the page says so rather than
    // stating a count it cannot stand behind.
    r.has(hist, 'Raised one card for 25 records — 500+ more are waiting',
      'a backlog deeper than one scan is shown as a floor, never as the whole truth');
    REASONS.forEach((reason) => r.not(hist, reason, `the raw reason ${reason} is not shown to a person`));
    r.has(hist, 'Nothing matched', 'nothing_matched is explained');
    r.has(hist, 'already asked about all of them', 'already_raised is its own sentence, not the same silence');
    r.has(hist, 'not yours to move', 'no_authority is explained');
    r.has(hist, 'can no longer act here', 'owner_gone is explained');
    r.has(hist, 'still waiting on someone', 'card_waiting is explained');
    r.has(hist, 'something else raised those records first', 'card_waiting_race is its own sentence');
    r.has(hist, 'reached its limit for the day', 'daily_ceiling is explained');
    r.has(hist, 'no longer one this workspace offers', 'value_not_offered is explained');
    r.has(hist, 'not acting outside SILO', 'actions_off is explained');
    r.has(hist, 'the app no longer allows that action', 'tool_not_allowed is explained');
    r.has(hist, 'SILO no longer carries out that action', 'capability_withdrawn is explained');

    // ---- the rules on offer
    const keep = await page.textContent('#keepBody');
    r.has(keep, 'Every container still in transit 3 days', 'a rule on offer is a sentence');
    r.has(keep, 'Moves each one to Delayed', 'with what it would set');
    r.has(keep, '25+', 'a count past the card’s cap is said as 25+, not as a number that is wrong');
    r.not(keep, 'Every request finished', 'a rule this person already keeps is not offered again');
    r.not(keep, 'set_booking_status', 'and no capability id is offered either');
    r.not(keep, 'select ', 'nor any SQL');

    await page.selectOption(`[data-freq="${FREE_RULE.finder_key}"]`, 'monday');
    await page.selectOption(`[data-time="${FREE_RULE.finder_key}"]`, '1600');
    await page.fill(`[data-param="${FREE_RULE.finder_key}"]`, '9');
    await page.click(`[data-keep="${FREE_RULE.finder_key}"]`);
    await page.waitForFunction(() => (window.__RPC__ || []).length > 0);
    const saved = await page.evaluate(() => window.__RPC__[0]);
    r.eq(saved.p_finder_key, FREE_RULE.finder_key, 'the rule goes with it');
    r.eq(saved.p_cadence, 'monday_1600', 'the cadence is the two pickers composed, in the vocabulary the database parses');
    r.eq(saved.p_param, 9, 'and the number the person typed');
    r.has(await page.textContent('#status'), 'Kept', 'the person is told it was kept');

    await page.close();
  }

  // ---- a rule's number, changed in place
  {
    const page = await suite.open('/v2/routines.html', {
      silo_routines: [routine()],
      silo_routine_runs: [],
      silo_action_requests: [],
      profiles: [{ id: ME, role: 'admin' }],
    }, { ready, rpc: recorders([KEPT_RULE]) });

    await page.fill(`[data-num="${R1}"]`, '90');
    await page.click(`[data-savenum="${R1}"]`);
    await page.waitForFunction(() => (window.__RPC__ || []).length > 0);
    const call = await page.evaluate(() => window.__RPC__[0]);
    r.eq(call.p_id, R1, 'the routine whose number it is');
    r.eq(call.p_param, 90, 'and the new number');
    await page.close();
  }

  // ---- a paused routine, and Remove answered no
  {
    const page = await suite.open('/v2/routines.html', {
      silo_routines: [routine({ is_paused: true, paused_reason: 'Paused: the person this routine runs as can no longer act in this workspace.' })],
      silo_routine_runs: [],
      silo_action_requests: [],
      profiles: [{ id: ME, role: 'admin' }],
    }, { ready, dialogAction: 'dismiss', rpc: recorders([KEPT_RULE]) });

    const text = await page.textContent('#listBody');
    r.has(text, 'Paused', 'a paused routine says Paused');
    r.has(text, 'can no longer act in this workspace', 'and carries the reason the clock wrote');
    r.has(text, 'Resume', 'its button offers Resume, not Pause');
    r.eq(await page.textContent('#kpiActive'), '0', 'a paused routine does not count as running');

    await page.click('[data-delete]');
    await page.waitForTimeout(300);
    r.eq(await page.evaluate(() => (window.__RPC__ || []).length), 0, 'saying no to Remove calls nothing');
    r.ok('Remove asked first', page.__dialogs.some((m) => /Remove/.test(m)));

    await page.click('[data-pause]');
    await page.waitForFunction(() => (window.__RPC__ || []).length > 0);
    const call = await page.evaluate(() => window.__RPC__[0]);
    r.eq(call.p_paused, false, 'Resume asks for paused = false');
    r.eq(call.p_id, R1, 'for that routine');

    await page.close();
  }

  // ---- a refusal from the database is a sentence, not a Postgres error
  {
    const page = await suite.open('/v2/routines.html', {
      silo_routines: [],
      silo_routine_runs: [],
      silo_action_requests: [],
      profiles: [{ id: ME, role: 'admin' }],
    }, {
      ready,
      rpc: {
        silo_routine_rules_available: rulesRpc([FREE_RULE]),
        silo_routine_save_rule: '() => ({ __error: { message: "already_a_routine", code: "P0001" } })',
      },
    });

    r.has(await page.textContent('#listBody'), 'No rules yet', 'with nothing kept, the page says so and offers the list');
    await page.click(`[data-keep="${FREE_RULE.finder_key}"]`);
    await page.waitForFunction(() => /already keep/.test(document.getElementById('status').textContent || ''));
    const status = await page.textContent('#status');
    r.has(status, 'You already keep that rule', 'already_a_routine is a sentence');
    r.not(status, 'P0001', 'and carries no Postgres code');

    await page.close();
  }

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
