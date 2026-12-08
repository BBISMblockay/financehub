/* The Routines page, in the real v2/routines.html.
 *
 * What this asserts, because these are the ways the page could mislead a
 * person about work that happens while nobody is watching:
 *
 *   - keeping a card sends the cadence the two pickers COMPOSE
 *     (Mondays + 4:00 PM -> 'monday_1600'), not one the page invented.
 *   - every reason the database can store for a skipped firing is rendered
 *     as a sentence. A raw token like `card_waiting` on screen is the page
 *     silently failing to explain why nothing happened.
 *   - a paused routine says Paused and carries the reason the clock wrote, so
 *     "the owner may no longer do this" is not mistaken for "nothing was due".
 *   - Remove asks first, and reaches the database only on a yes -- it is the
 *     one press on this page that cannot be undone from here.
 *   - a card already kept is not offered again, because the database refuses
 *     a second routine for the same record and offering one offers an error.
 *
 * Mutations (each must make this suite fail):
 *   ROUTINES_UI_MUTATION=rawreason    a stored skip reason is printed as its token
 *   ROUTINES_UI_MUTATION=fixedcadence the time picker is ignored and 7:00 is always sent
 *   ROUTINES_UI_MUTATION=removesilent Remove deletes without asking
 *   ROUTINES_UI_MUTATION=keptagain    a card a routine already keeps is offered again
 *   ROUTINES_UI_MUTATION=rawrefusal   a refusal is shown as the database wrote it
 *   ROUTINES_UI_MUTATION=pausedcounts a paused routine counts as running
 */
'use strict';

const assert = require('node:assert');
const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

// Each entry breaks ONE thing the page promises. A plain run re-checks every
// pattern against the page, because a pattern that has drifted out of the
// source fails for the wrong reason and reads exactly like a guard under test.
const PAGE = '/v2/routines.html';
const MUTATIONS = {
  rawreason: [PAGE, 'return SKIPS[run.reason] ? SKIPS[run.reason] : `Skipped — ${esc(run.reason || \'no reason recorded\')}`;',
    'return `Skipped — ${esc(run.reason || \'no reason recorded\')}`;'],
  fixedcadence: [PAGE, "p_cadence: `${freq}_${time}`,", "p_cadence: `${freq}_0700`,"],
  removesilent: [PAGE, 'if (!window.confirm(`Remove “${routine.name}”? Cards it already raised are left alone.`)) return;', ''],
  keptagain: [PAGE, 'if (kept.has(key) || seen.has(key)) return false;', 'if (seen.has(key)) return false;'],
  rawrefusal: [PAGE, "if (/already_a_routine/.test(m)) return 'You already keep that one.';", ''],
  pausedcounts: [PAGE, 'const active = ROUTINES.filter((r) => !r.is_paused).length;', 'const active = ROUTINES.length;'],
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
const CARD_KEPT = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const CARD_FREE = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const PO = '55555555-5555-4555-8555-555555555555';

// Every reason silo_routines_raise_due can store. A reason the page has no
// sentence for is caught here rather than on someone's screen.
const REASONS = [
  'card_waiting', 'card_waiting_race', 'already_set', 'daily_ceiling',
  'authority_lost', 'actions_off', 'tool_not_allowed', 'capability_withdrawn',
  'record_gone',
];

const routine = (over) => Object.assign({
  id: R1,
  company_entity_id: CO,
  name: 'Move finished POs on',
  card_title: 'Move it to Sent to Factory: PO-341',
  capability: 'set_po_status',
  connection_id: null,
  detail: { becomes: 'Sent to Factory' },
  target_id: PO,
  firing: 'clock',
  cadence_preset: 'weekdays_0700',
  timezone: 'America/Los_Angeles',
  is_paused: false,
  paused_reason: null,
  next_run_at: '2026-12-09T15:00:00Z',
  last_run_at: '2026-12-08T15:00:00Z',
  max_firings_per_day: 4,
  created_by: ME,
  created_at: '2026-12-01T00:00:00Z',
}, over || {});

const card = (over) => Object.assign({
  id: CARD_FREE,
  company_entity_id: CO,
  title: 'create_item on Tracker',
  capability: 'call_connected_tool',
  detail: { tool: 'create_item', arguments: '{"name":"Pack samples"}' },
  target_id: null,
  status: 'done',
  settled_at: '2026-12-08T16:00:00Z',
  requested_by: ME,
}, over || {});

const run = (over) => Object.assign({
  id: 1,
  routine_id: R1,
  company_entity_id: CO,
  outcome: 'skipped',
  reason: 'card_waiting',
  fired_at: '2026-12-08T15:00:00Z',
  cost_cents: 0,
  action_id: null,
}, over || {});

const r = createReporter('routines-page');

const RPC_RECORDER = '(args) => { window.__RPC__ = (window.__RPC__ || []).concat([args]); return []; }';

(async () => {
  const suite = await startSuite({ viewport: { width: 1360, height: 950 }, transform });
  const ready = () => {
    const n = document.getElementById('listBody');
    return n && !/Loading/.test(n.textContent);
  };
  const recorders = {
    silo_routine_save_from_action: RPC_RECORDER,
    silo_routine_delete: RPC_RECORDER,
    silo_routine_set_paused: RPC_RECORDER,
  };

  // ---- one routine, nine stored reasons, one keepable card
  {
    const page = await suite.open('/v2/routines.html', {
      silo_routines: [routine()],
      silo_routine_runs: REASONS.map((reason, i) => run({ id: i + 1, reason })),
      silo_action_requests: [
        card(),
        // The same record this routine already keeps: offering it again would
        // offer `already_a_routine`.
        card({ id: CARD_KEPT, title: 'Move it to Sent to Factory: PO-341', capability: 'set_po_status', target_id: PO, detail: {} }),
      ],
      profiles: [{ id: ME, role: 'admin' }],
    }, { ready, rpc: recorders });

    const listText = await page.textContent('#listBody');
    r.ok('the routine is listed by its name', /Move finished POs on/.test(listText));
    r.ok('the stored preset is read back in words', /Weekdays, 7:00 AM/.test(listText));
    r.not(listText, 'weekdays_0700', 'the raw preset token is not on screen');
    r.ok('it says it raises a card -- the one level a routine is pinned to', /Raises a card/.test(listText));
    r.eq(await page.textContent('#kpiActive'), '1', 'one routine is running');

    await page.click('[data-history]');
    const hist = await page.textContent('#listBody');
    REASONS.forEach((reason) => r.not(hist, reason, `the raw reason ${reason} is not shown to a person`));
    r.has(hist, 'a card for this was still waiting on someone', 'card_waiting is explained');
    r.has(hist, 'something else raised this card first', 'card_waiting_race is its own sentence');
    r.has(hist, 'it was already done', 'already_set is explained');
    r.has(hist, 'reached its limit for the day', 'daily_ceiling is explained');
    r.has(hist, 'may no longer do this', 'authority_lost is explained');
    r.has(hist, 'not acting outside SILO', 'actions_off is explained');
    r.has(hist, 'the app no longer allows that action', 'tool_not_allowed is explained');
    r.has(hist, 'SILO no longer carries out that action', 'capability_withdrawn is explained');
    r.has(hist, 'record is no longer there', 'record_gone is explained');

    const keep = await page.textContent('#keepBody');
    r.has(keep, 'create_item on Tracker', 'a settled card of mine can be kept');
    r.not(keep, 'PO-341', 'the card whose record is already kept is not offered again');

    await page.selectOption(`[data-freq="${CARD_FREE}"]`, 'monday');
    await page.selectOption(`[data-time="${CARD_FREE}"]`, '1600');
    await page.fill(`[data-name="${CARD_FREE}"]`, 'File the samples ticket');
    await page.click(`[data-keep="${CARD_FREE}"]`);
    await page.waitForFunction(() => (window.__RPC__ || []).length > 0);
    const saved = await page.evaluate(() => window.__RPC__[0]);
    r.eq(saved.p_action_id, CARD_FREE, 'the card id goes with it');
    r.eq(saved.p_cadence, 'monday_1600', 'the cadence is the two pickers composed, in the vocabulary the database parses');
    r.eq(saved.p_name, 'File the samples ticket', 'the name the person typed is what is stored');
    r.eq(saved.p_firing, 'clock', 'it is kept on the clock');
    r.has(await page.textContent('#status'), 'Kept', 'the person is told it was kept');

    await page.close();
  }

  // ---- a paused routine, and Remove answered no
  {
    const page = await suite.open('/v2/routines.html', {
      silo_routines: [routine({ is_paused: true, paused_reason: 'Paused: the person this routine runs as may no longer do this.' })],
      silo_routine_runs: [],
      silo_action_requests: [],
      profiles: [{ id: ME, role: 'admin' }],
    }, { ready, dialogAction: 'dismiss', rpc: recorders });

    const text = await page.textContent('#listBody');
    r.has(text, 'Paused', 'a paused routine says Paused');
    r.has(text, 'may no longer do this', 'and carries the reason the clock wrote');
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
      silo_action_requests: [card()],
      profiles: [{ id: ME, role: 'admin' }],
    }, {
      ready,
      rpc: { silo_routine_save_from_action: '() => ({ __error: { message: "already_a_routine", code: "P0001" } })' },
    });

    await page.click(`[data-keep="${CARD_FREE}"]`);
    await page.waitForFunction(() => /already keep/.test(document.getElementById('status').textContent || ''));
    const status = await page.textContent('#status');
    r.has(status, 'You already keep that one', 'already_a_routine is a sentence');
    r.not(status, 'P0001', 'and carries no Postgres code');

    await page.close();
  }

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
