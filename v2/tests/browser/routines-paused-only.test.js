/* What is left of v2/routines.html after the page was retired 2026-12-10.
 *
 * Blake: "remove current routines as roles will pick up routines later." The
 * surface went, but the pg_cron clock did not, so a routine saved before today
 * still fires. An independent review of #1638 put it plainly: keep a way to
 * pause any schedules that still run. This screen is that way and nothing
 * else -- it has no entry point in the nav or the Ask SILO header, and it is
 * asserted here to offer NO way to create a routine, because re-growing the
 * retired interface one control at a time is the regression worth catching.
 *
 * Mutations (each must make this suite fail):
 *   ROUTINES_PAUSE_MUTATION=nopause     the Pause button stops reaching the database
 *   ROUTINES_PAUSE_MUTATION=pausestuck  Resume sends "pause" again, so nothing can restart
 */
'use strict';

const assert = require('node:assert');
const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const PAGE = '/v2/routines.html';
const MUTATIONS = {
  nopause: [PAGE, "const { error } = await db.rpc('silo_routine_set_paused', { p_id: id, p_paused: !routine.is_paused, p_reason: null });",
    'const error = null;'],
  pausestuck: [PAGE, 'p_paused: !routine.is_paused', 'p_paused: true'],
};
const MUT = process.env.ROUTINES_PAUSE_MUTATION || '';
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
const routine = (over) => Object.assign({
  id: R1,
  company_entity_id: CO,
  name: 'every product concept still a draft more than 60 days after it was written',
  card_title: 'Every product concept still a draft more than 60 days after it was written',
  capability: 'set_concept_status',
  finder_key: 'concepts_stale_draft',
  is_paused: false,
  paused_reason: null,
  next_run_at: '2026-12-11T15:00:00Z',
  created_by: ME,
  created_at: '2026-12-09T21:01:00Z',
}, over || {});

const RPC_RECORDER = '(args) => { window.__RPC__ = (window.__RPC__ || []).concat([args]); return []; }';
const r = createReporter('routines-paused-only');

(async () => {
  const suite = await startSuite({ viewport: { width: 1360, height: 950 }, transform });
  const ready = () => {
    const n = document.getElementById('listBody');
    return n && !/Loading/.test(n.textContent);
  };
  const rpc = { silo_routine_set_paused: RPC_RECORDER };

  // ---- something is still scheduled: it can be stopped, and only stopped ----
  {
    const page = await suite.open(PAGE, {
      silo_routines: [routine()],
      profiles: [{ id: ME, role: 'admin' }],
    }, { ready, rpc });

    const text = await page.textContent('#listBody');
    r.has(text, 'every product concept still a draft', 'what is scheduled is named');
    r.ok('and when it next runs', /Dec 11/.test(text));

    // The one thing this screen exists for.
    r.ok('a scheduled routine offers Pause', (await page.textContent('[data-pause]')).trim() === 'Pause');
    await page.click('[data-pause]');
    await page.waitForFunction(() => (window.__RPC__ || []).length > 0);
    const sent = await page.evaluate(() => window.__RPC__[0]);
    r.eq(sent.p_id, R1, 'Pause reaches the database for that routine');
    r.eq(sent.p_paused, true, 'and asks for it to be paused');

    // The retired interface must not grow back one control at a time.
    const body = await page.content();
    r.ok('there is no way to create a routine', !/data-keep|Keep this rule/.test(body));
    r.ok('no cadence picker', !/data-freq|data-time/.test(body));
    r.ok('no number to tune', !/data-param|type="number"/.test(body));
    r.ok('no rules are offered', !/Rules you can keep/.test(body));
    r.not(await page.textContent('body'), 'set_concept_status', 'and no capability id reaches the screen');
  }

  // ---- a paused one can be started again, which a one-way switch would not ----
  {
    const page = await suite.open(PAGE, {
      silo_routines: [routine({ is_paused: true, paused_reason: 'owner can no longer act in this workspace', next_run_at: null })],
      profiles: [{ id: ME, role: 'admin' }],
    }, { ready, rpc });

    const text = await page.textContent('#listBody');
    r.has(text, 'paused', 'a paused routine says so');
    r.has(text, 'owner can no longer act', 'with the reason the clock wrote');
    r.ok('and offers Resume', (await page.textContent('[data-pause]')).trim() === 'Resume');
    await page.click('[data-pause]');
    await page.waitForFunction(() => (window.__RPC__ || []).length > 0);
    r.eq((await page.evaluate(() => window.__RPC__[0])).p_paused, false, 'Resume asks for it to run again');
  }

  // ---- nothing scheduled: say so, rather than an empty table ----
  {
    const page = await suite.open(PAGE, {
      silo_routines: [],
      profiles: [{ id: ME, role: 'admin' }],
    }, { ready, rpc });
    r.has(await page.textContent('#listBody'), 'Nothing is scheduled', 'an empty workspace is told so');
  }

  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
