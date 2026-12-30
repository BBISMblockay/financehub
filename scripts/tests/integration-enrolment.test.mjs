// Which Shopify connections the Integrations page may offer to enrol, and --
// the part that matters -- which it must leave alone.
//
// Audited live on 2026-10-13. Four connections had `sync_enabled = false`
// with `last_test_success = true`, and they fall into two groups that the
// row itself cannot tell apart:
//
//   suticompany        0 sync_jobs ever, 0 rows in sales_by_day   stranded
//   baseballismmlb     0 sync_jobs ever                           stranded
//   baseballismchicago 1,526 sync_jobs, last 2026-09-20           paused on purpose
//   baseballismdsg     1,545 sync_jobs, last 2026-09-20           paused on purpose
//
// Offering "Start first import" on either of the last two would re-import a
// store somebody switched off. So the gate is evidence from sync_jobs, and
// an absent or failed probe reads as paused, never as fresh.
//
// The module is a browser IIFE (it hangs SiloEnrolment on window), so it is
// executed in a vm sandbox the way integration-bootstrap.test.mjs does it.

import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import { createFakeSupabase } from './lib/fake-supabase.mjs';

const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(
  fs.readFileSync(new URL('../../v2/integration-enrolment.js', import.meta.url), 'utf8'),
  sandbox,
);
const {
  enrolmentState, describeState, withPauseStamp, withoutPauseStamp, needsEvidence,
  jobCountsAsQueued, IMPORT_EVIDENCE, everImported,
  pauseConnection, resumeConnection, enrolConnection, stampPause, patchMeta,
} = sandbox.window.SiloEnrolment;

const tested = (over = {}) => ({ last_test_status: 'ok', sync_enabled: false, meta: {}, ...over });

test('a store that tested OK and never ran a job is the one to offer', () => {
  // suticompany: tested 2026-10-08, zero sync_jobs, zero sales rows.
  assert.equal(enrolmentState(tested(), false), 'never_imported');
  assert.equal(describeState('never_imported').offerStart, true);
  assert.equal(describeState('never_imported').attention, true,
    'a connected store holding no data at all is not simply "Connected"');
});

test('a store with sync history behind it is paused, not stranded', () => {
  // baseballismchicago / baseballismdsg: ~1,500 jobs each, switched off.
  assert.equal(enrolmentState(tested(), true), 'paused');
  assert.equal(describeState('paused').offerStart, false,
    'offering Start here would re-import a store somebody deliberately switched off');
});

test('evidence we do not have never reads as fresh', () => {
  for (const unknown of [null, undefined]) {
    assert.equal(enrolmentState(tested(), unknown), 'paused',
      'a failed sync_jobs probe must fall back to the safe state, not the actionable one');
  }
  assert.equal(describeState(enrolmentState(tested(), null)).offerStart, false);
});

test('an explicit pause outranks the evidence', () => {
  // Switched off by a person after one failed import: zero jobs, but the
  // stamp says somebody meant it.
  const stamped = tested({ meta: { sync_paused_at: '2026-10-10T12:00:00Z' } });
  assert.equal(enrolmentState(stamped, false), 'paused');
  assert.equal(needsEvidence(stamped), false, 'a stamped row has its answer; do not probe it');
});

test('a syncing store and a failed one are neither', () => {
  assert.equal(enrolmentState(tested({ sync_enabled: true }), false), 'syncing');
  assert.equal(enrolmentState({ last_test_status: 'error', sync_enabled: false }, false), 'needs_attention');
  assert.equal(enrolmentState({ last_test_status: null, sync_enabled: false }, false), 'not_tested');
  for (const state of ['syncing', 'needs_attention', 'not_tested']) {
    assert.equal(describeState(state).offerStart, false);
  }
});

test('only the rows whose state is still open are probed', () => {
  assert.equal(needsEvidence(tested()), true);
  assert.equal(needsEvidence(tested({ sync_enabled: true })), false);
  assert.equal(needsEvidence({ last_test_status: 'error', sync_enabled: false }), false);
});

test('stamping a pause keeps everything else in meta', () => {
  // The history import writes history_backfill to this same column, so a
  // stamp that replaced meta would roll a running import back to its start.
  const live = { history_backfill: { status: 'running', cursor: '2026-03-01' }, scopes_fetch_error: null };
  const paused = withPauseStamp(live, { at: '2026-10-13T17:00:00Z', by: 'user-1' });
  assert.deepEqual(paused.history_backfill, live.history_backfill);
  assert.equal(paused.sync_paused_at, '2026-10-13T17:00:00Z');
  assert.equal(paused.sync_paused_by, 'user-1');

  const resumed = withoutPauseStamp(paused);
  assert.equal(resumed.sync_paused_at, null, 'switching sync back on is un-pausing');
  assert.equal(resumed.sync_paused_by, null);
  assert.deepEqual(resumed.history_backfill, live.history_backfill);

  // A row whose meta is null must not throw on the way to being stamped.
  assert.equal(withPauseStamp(null, { at: 'x' }).sync_paused_at, 'x');
  assert.equal(withoutPauseStamp(undefined).sync_paused_at, null);
});

test('a stamped pause survives a round trip through the state machine', () => {
  const stamped = tested({ meta: withPauseStamp({}, { at: '2026-10-13T17:00:00Z' }) });
  assert.equal(enrolmentState(stamped, false), 'paused');
  const unstamped = tested({ meta: withoutPauseStamp(stamped.meta) });
  assert.equal(enrolmentState(unstamped, false), 'never_imported',
    'un-pausing a store that never imported leaves it offerable again');
});

// ── Cycle-1 review findings ───────────────────────────────────────────────

// P1. The queue keeps done/partial/error/cancelled rows as the record of what
// was imported, and the unique index that stops a duplicate covers
// ('pending','running') only. So a terminal row claims nothing and blocks
// nothing -- a store whose first job was cancelled before it ran still has no
// import, and reporting "already queued" for it would promise work that will
// never happen.
test('only an open queue row means an import is coming', () => {
  for (const status of ['pending', 'running']) {
    assert.equal(jobCountsAsQueued({ status }), true, `${status} is claimable`);
  }
  for (const status of ['done', 'partial', 'error', 'cancelled']) {
    assert.equal(jobCountsAsQueued({ status }), false,
      `${status} is a record of the past, not an import on its way`);
  }
  assert.equal(jobCountsAsQueued(null), false);
  assert.equal(jobCountsAsQueued(undefined), false);
});

// P2. A connection test writes a sync_jobs row and imports nothing. The
// bootstrap runner excludes the same job_type from the same question; without
// it, a legacy store whose only row is a successful test reads as "has
// synced" and never gets offered its first import.
test('a connection test is not evidence of an import', () => {
  const { job_type: type, status } = IMPORT_EVIDENCE;
  assert.deepEqual([type, status], ['history_import', 'success']);
  // Pinned to the runner, which asks the same question of the same table.
  const runner = fs.readFileSync(
    new URL('../lib/integration-bootstrap-runner.mjs', import.meta.url), 'utf8',
  );
  assert.ok(runner.includes(`.eq('job_type', '${type}').eq('status', '${status}')`),
    'the runner must count the same evidence as the page');
  // And the page's probe must carry the exclusion, or the evidence it feeds
  // enrolmentState() is wrong before the rule above ever runs.
  const page = fs.readFileSync(new URL('../../v2/integrations.html', import.meta.url), 'utf8');
  const probe = page.slice(page.indexOf('async function loadEnrolmentEvidence'));
  assert.match(probe.slice(0, 1200), /SiloEnrolment\.everImported\(db, \{ connectionId: row\.id/);
  // The database asks it too, when a store is connected.
  const sql = fs.readFileSync(new URL('../../supabase/migrations/20261230090000_shopify_reconnect_registers_webhooks.sql', import.meta.url), 'utf8');
  assert.ok(sql.includes(`s.job_type = '${type}' and s.status = '${status}'`),
    'shopify_start_first_import() must count the same evidence');
});

test('everImported: only a history import that succeeded counts, and a failed read is not a no', async () => {
  const ask = async (rows, error = null, conn = { data: { reopened_at: null }, error: null }) => {
    const want = [];
    let since = '';
    const c = { select: () => c, eq: () => c, maybeSingle: async () => conn };
    const q = {
      select: () => q, eq: (c, v) => { if (c === 'job_type' || c === 'status') want.push([c, v]); return q; },
      gt: (_c, v) => { since = v; return q; },
      limit: async () => ({ data: error ? null : rows.filter((r) => want.every(([k, v]) => r[k] === v) && (!since || r.created_at > since)), error }),
    };
    return everImported({ from: (t) => (t === 'shopify_connections' ? c : q) }, { connectionId: 'c', companyId: 'co' });
  };
  assert.equal(await ask([{ job_type: 'inventory_snapshot', status: 'success' }, { job_type: 'history_import', status: 'error' }]), false);
  assert.equal(await ask([{ job_type: 'history_import', status: 'error' }, { job_type: 'history_import', status: 'success' }]), true);
  assert.equal(await ask([], { message: 'timeout' }), null);
  // Closed and connected again: the import from before does not cover the gap.
  const done = [{ job_type: 'history_import', status: 'success', created_at: '2026-12-01' }];
  assert.equal(await ask(done, null, { data: { reopened_at: '2026-12-20' }, error: null }), false);
  assert.equal(await ask(done, null, { data: { reopened_at: '2026-11-20' }, error: null }), true);
  assert.equal(await ask(done, null, { data: null, error: { code: '57014' } }), null);
  assert.equal(await ask(done, null, { data: null, error: { code: '42703' } }), true, 'before the migration');
});

// ── Cycle-2 review findings: run the interleavings, don't assert the shape ──
//
// Cycle 1's corrections were checked with regexes over the page, which prove
// a guard exists and nothing about what happens when two admins write at
// once. These drive the real functions against the fake PostgREST, which
// applies `.eq()`/`.is()` filters -- including JSON paths -- inside the
// UPDATE, exactly as the server does.

const CONN = 'conn-1';
const seed = (meta = {}, syncEnabled = false) => {
  const db = createFakeSupabase();
  db.from('shopify_connections').insert({
    id: CONN, sync_enabled: syncEnabled, meta, updated_at: 'U0', last_test_status: 'ok',
  });
  return db;
};
const rowOf = (db) => db.tables.get('shopify_connections')[0];

/** Run `hook` once, after this db's next write has landed.
 *
 * pauseConnection is two statements. The question cycle 2 raised is what a
 * stale Start click does if it arrives BETWEEN them, and the only way to
 * answer it is to put the click there.
 */
function interleaveAfterFirstWrite(db, hook) {
  const realFrom = db.from.bind(db);
  let fired = false;
  db.from = (table) => {
    const builder = realFrom(table);
    const realUpdate = builder.update.bind(builder);
    builder.update = (patch) => {
      const chain = realUpdate(patch);
      const realThen = chain.then.bind(chain);
      chain.then = (resolve, reject) => realThen(async (value) => {
        if (!fired) { fired = true; await hook(); }
        return resolve(value);
      }, reject);
      return chain;
    };
    return builder;
  };
}

test('a stale Start landing BETWEEN the pause\'s two writes still loses', async () => {
  // The order of pauseConnection's two statements is the whole defence: the
  // note goes first, so the enrolment condition sees it. Written the other
  // way round -- flag first, note second -- this click lands in the middle
  // and the store ends up ON with a pause recorded against it.
  const db = seed();
  interleaveAfterFirstWrite(db, async () => {
    await enrolConnection(db, { connectionId: CONN, expectedUpdatedAt: 'U0' });
  });
  const res = await pauseConnection(db, { connectionId: CONN, userId: 'user-b', at: 'T0' });
  assert.equal(res.ok, true);
  assert.equal(rowOf(db).sync_enabled, false,
    'a pause half-applied must never be observable as "switched on with a pause stamp"');
  assert.equal(rowOf(db).meta.sync_paused_at, 'T0');
});

test('a stale Start cannot land inside a pause and leave the store switched on', async () => {
  // Admin B pauses while admin A's page still shows the Start button. The
  // pause is two writes; A's click is one. Whatever the order, the store
  // must end up OFF -- that is the decision B just made about their spend.
  const db = seed();
  // B's first write (the note), then A's stale click, then B's second.
  const stamp = await stampPause(db, { table: 'shopify_connections', connectionId: CONN, at: 'T1' });
  assert.equal(stamp.stamped, true);
  const stale = await enrolConnection(db, { connectionId: CONN, expectedUpdatedAt: 'U0' });
  assert.equal(stale.enabled, false, 'the stamp is already on the row, so the enable must match nothing');
  await db.from('shopify_connections').update({ sync_enabled: false }).eq('id', CONN);
  assert.equal(rowOf(db).sync_enabled, false);
});

test('and if the click gets in first, the pause still wins', async () => {
  const db = seed();
  // A's click lands before B has written anything.
  assert.equal((await enrolConnection(db, { connectionId: CONN, expectedUpdatedAt: 'U0' })).enabled, true);
  // B's pause follows in full. Its disable is the last write, so the row is
  // off -- never "on with a pause recorded", which is what the two-write
  // order is chosen to prevent.
  const paused = await pauseConnection(db, { connectionId: CONN, userId: 'user-b', at: 'T2' });
  assert.equal(paused.ok, true);
  assert.equal(rowOf(db).sync_enabled, false);
  assert.equal(rowOf(db).meta.sync_paused_at, 'T2');
});

test('an import that moves during a pause keeps its progress', async () => {
  // The pause note replaces the whole meta object -- the browser cannot
  // patch two JSONB keys -- so the UPDATE pins the import's own fields. A
  // window that lands between the read and the write must not be rolled
  // back to where the pause found it.
  const db = seed({ history_backfill: { status: 'running', cursor: '2026-03-01', windows_done: 3 } });
  const moved = { status: 'running', cursor: '2026-05-01', windows_done: 5 };

  // Interleave: read the row as stampPause does, let a window land, then
  // let the pinned write go out.
  const { data: fresh } = await db.from('shopify_connections').select('meta').eq('id', CONN).maybeSingle();
  rowOf(db).meta = { history_backfill: moved };
  const { query, pinned } = sandbox.window.SiloEnrolment.pinImportState(
    db.from('shopify_connections')
      .update({ meta: { ...fresh.meta, sync_paused_at: 'T3' } })
      .eq('id', CONN),
    fresh.meta.history_backfill,
  );
  assert.equal(pinned, true);
  const { data } = await query.select('id');
  assert.equal((data || []).length, 0, 'the pinned update must match nothing once the import has moved');
  assert.deepEqual(rowOf(db).meta.history_backfill, moved, 'the newer plan stands');
  assert.equal(rowOf(db).meta.sync_paused_at, undefined, 'and no stamp was written over it');
});

test('a pause during a quiet import preserves the import exactly', async () => {
  const bf = { status: 'running', cursor: '2026-03-01', windows_done: 3 };
  const db = seed({ history_backfill: bf, last_order_sync_at: 'yesterday' });
  const res = await pauseConnection(db, { connectionId: CONN, userId: 'user-b', at: 'T4' });
  assert.equal(res.stamped, true);
  assert.equal(rowOf(db).sync_enabled, false);
  assert.deepEqual(rowOf(db).meta.history_backfill, bf, 'nothing about the import changed');
  assert.equal(rowOf(db).meta.last_order_sync_at, 'yesterday', 'and nothing else in meta was lost');
  assert.equal(rowOf(db).meta.sync_paused_at, 'T4');
});

test('a failed disable takes the pause note back', async () => {
  // A stamp with the sync still ON reads as paused while the nightly keeps
  // running -- the one state worse than no stamp at all.
  const db = seed({}, true);
  const realFrom = db.from.bind(db);
  let updates = 0;
  db.from = (table) => {
    const builder = realFrom(table);
    const realUpdate = builder.update.bind(builder);
    builder.update = (patch) => {
      const u = realUpdate(patch);
      // Fail only the sync_enabled write, which is the second update.
      if ('sync_enabled' in patch && ++updates === 1) {
        const failed = { then: (r) => r({ data: null, error: { message: 'boom' } }) };
        return { ...u, eq: () => ({ ...failed, select: () => failed }) };
      }
      return u;
    };
    return builder;
  };
  const res = await pauseConnection(db, { connectionId: CONN, userId: 'user-b', at: 'T5' });
  assert.equal(res.ok, false);
  assert.equal(rowOf(db).sync_enabled, true, 'the setting did not change');
  assert.ok(!rowOf(db).meta.sync_paused_at, 'so the note must not be left behind either');
});

test('enrolling refuses a store that is already on, and resume clears the note', async () => {
  const on = seed({}, true);
  assert.equal((await enrolConnection(on, { connectionId: CONN, expectedUpdatedAt: 'U0' })).enabled, false);

  const paused = seed({ sync_paused_at: 'T6', sync_paused_by: 'user-b' }, false);
  assert.equal((await enrolConnection(paused, { connectionId: CONN, expectedUpdatedAt: 'U0' })).enabled, false,
    'a paused store is not enrolled by a button click');
  const resumed = await resumeConnection(paused, { connectionId: CONN, at: 'T7' });
  assert.equal(resumed.ok, true);
  assert.equal(rowOf(paused).sync_enabled, true);
  assert.equal(rowOf(paused).meta.sync_paused_at, null, 'resuming takes the note off');
  // And now it is enrollable again if it never imported.
  assert.equal(enrolmentState(rowOf(paused), false), 'syncing');
});

test('a row that cannot be re-read is not stamped from a guess', async () => {
  const db = createFakeSupabase();
  const res = await stampPause(db, { table: 'shopify_connections', connectionId: 'missing', at: 'T8' });
  assert.equal(res.stamped, false);
  assert.equal(res.reason, 'unreadable');
});

// ── The remaining hole: a pause whose NOTE did not land ──────────────────────
//
// Everything above leans on the note: enrolment refuses a stamped store. But
// the note can miss (an import moved under it and kept moving) or fail, and a
// paused store with no note looks, to that condition, like one nobody touched.
// The version condition closes it: the page's Start carries the updated_at it
// loaded, and the pause's disable moved it.

/** Make every pause-note write fail; leave every other write alone. */
function failNoteWrites(db) {
  const realFrom = db.from.bind(db);
  db.from = (table) => {
    const builder = realFrom(table);
    const realUpdate = builder.update.bind(builder);
    builder.update = (patch) => {
      const u = realUpdate(patch);
      if ('meta' in patch && !('sync_enabled' in patch)) {
        const fail = { then: (r) => r({ data: null, error: { message: 'note write refused' } }) };
        const chain = new Proxy({}, { get: (_, k) => (k === 'then' ? fail.then : () => chain) });
        return chain;
      }
      return u;
    };
    return builder;
  };
}

test('a pause whose note failed still beats a Start from a page loaded before it', async () => {
  const db = seed();
  const pageLoadedAt = rowOf(db).updated_at; // admin A's page, rendered with "Start first import"
  failNoteWrites(db);
  const res = await pauseConnection(db, { connectionId: CONN, userId: 'user-b', at: 'T10' });
  assert.equal(res.ok, true, 'the store is off -- that is what B asked for');
  assert.equal(res.stamped, false, 'and the missing note is REPORTED, not passed off as a clean pause');
  assert.ok(!rowOf(db).meta.sync_paused_at, 'precondition: no note on the row');
  assert.equal(rowOf(db).sync_enabled, false);

  const stale = await enrolConnection(db, { connectionId: CONN, expectedUpdatedAt: pageLoadedAt });
  assert.equal(stale.enabled, false, "A's click was rendered before B's pause and must not undo it");
  assert.equal(rowOf(db).sync_enabled, false, 'the store stays off');
});

test('a Start with no version to act on writes nothing', async () => {
  const db = seed();
  for (const v of [undefined, null, '']) {
    const res = await enrolConnection(db, { connectionId: CONN, expectedUpdatedAt: v });
    assert.equal(res.enabled, false, String(v));
    assert.equal(res.reason, 'no_version');
  }
  assert.equal(rowOf(db).sync_enabled, false);
});

test('a page that loaded after the pause is not refused by the version', async () => {
  // The version guards against STALE pages, nothing more: a page reloaded
  // after the pause sees the new updated_at, and a store with no note and no
  // import evidence is then offered Start deliberately -- which is why the
  // pause has to say when its note did not land.
  const db = seed();
  failNoteWrites(db);
  await pauseConnection(db, { connectionId: CONN, userId: 'user-b', at: 'T11' });
  const fresh = await enrolConnection(db, { connectionId: CONN, expectedUpdatedAt: rowOf(db).updated_at });
  assert.equal(fresh.enabled, true);
});

test('a note that missed because an import moved is retried, not given up', async () => {
  const db = seed({ history_backfill: { status: 'running', cursor: '2026-03-01', windows_done: 3 } });
  // One import window lands between the first note's read and its write.
  const realFrom = db.from.bind(db);
  let reads = 0;
  db.from = (table) => {
    const builder = realFrom(table);
    const realSelect = builder.select.bind(builder);
    builder.select = (...args) => {
      const q = realSelect(...args);
      if (args[0] === 'meta' && ++reads === 1) {
        const realMaybe = q.maybeSingle.bind(q);
        q.maybeSingle = async () => {
          const out = await realMaybe();
          rowOf(db).meta = { history_backfill: { status: 'running', cursor: '2026-04-01', windows_done: 4 } };
          return out;
        };
      }
      return q;
    };
    return builder;
  };
  const res = await pauseConnection(db, { connectionId: CONN, userId: 'user-b', at: 'T12' });
  assert.equal(res.stamped, true, 'the second attempt reads the moved import and pins to it');
  assert.equal(rowOf(db).meta.sync_paused_at, 'T12');
  assert.deepEqual(rowOf(db).meta.history_backfill, { status: 'running', cursor: '2026-04-01', windows_done: 4 },
    'and the newer import state is what it kept');
  assert.equal(rowOf(db).sync_enabled, false);
});

test('the page passes its loaded version and says when a pause note did not land', () => {
  const page = fs.readFileSync(new URL('../../v2/integrations.html', import.meta.url), 'utf8');
  const start = page.slice(page.indexOf('async function startFirstImport'));
  assert.match(start.slice(0, 3000), /enrolConnection\(db, \{ connectionId, expectedUpdatedAt: row\.updated_at \}\)/);
  assert.match(start.slice(0, 1200), /if \(!row \|\| \(enrol && !enrol\.offerStart\)\)/, 'no row, no click');
  const toggle = page.slice(page.indexOf('async function toggleSyncEnabled'));
  assert.match(toggle.slice(0, 2000), /res\.stamped === false/);
  assert.match(page, /'updated_at'/, 'the connection query loads updated_at');
});

// ── Pre-merge review (after cycle 2) ─────────────────────────────────────────

test('Re-test changes one key of meta and keeps the pause note and the import record', async () => {
  // retest() used to write `meta: { scopes_fetch_error }`, replacing the whole
  // object: the pause note went with it, and a never-imported store a person
  // had switched off was offered "Start first import" again.
  const bf = { status: 'complete', cursor: '2026-01-01', windows_done: 9 };
  const db = seed({ sync_paused_at: 'T20', sync_paused_by: 'user-b', history_backfill: bf });
  const res = await patchMeta(db, {
    table: 'shopify_connections', connectionId: CONN,
    change: (meta) => ({ ...meta, scopes_fetch_error: 'scope fetch failed' }),
  });
  assert.equal(res.written, true);
  const meta = rowOf(db).meta;
  assert.equal(meta.scopes_fetch_error, 'scope fetch failed');
  assert.equal(meta.sync_paused_at, 'T20', 'the pause note survives a Test');
  assert.deepEqual(meta.history_backfill, bf, 'and so does the import record');

  const page = fs.readFileSync(new URL('../../v2/integrations.html', import.meta.url), 'utf8');
  const retest = page.slice(page.indexOf('async function retest'), page.indexOf('async function retest') + 6000);
  const updateObj = retest.slice(retest.indexOf('const update = data.ok'), retest.indexOf("db.from('shopify_connections').update(update)"));
  assert.doesNotMatch(updateObj, /\bmeta:/, 'the Test write must not replace meta');
  assert.match(retest, /SiloEnrolment\.patchMeta\(db,/, 'it changes the one key through patchMeta');
});

test('a disable that matched no row is a failed pause, not a quiet success', async () => {
  // An RLS-refused UPDATE succeeds with zero rows (supabase/CLAUDE.md).
  const db = seed({}, true);
  const realFrom = db.from.bind(db);
  db.from = (table) => {
    const b = realFrom(table);
    const realUpdate = b.update.bind(b);
    b.update = (patch) => {
      if (!('sync_enabled' in patch)) return realUpdate(patch);
      const none = { then: (r) => r({ data: [], error: null }) };
      const chain = new Proxy({}, { get: (_, k) => (k === 'then' ? none.then : () => chain) });
      return chain;
    };
    return b;
  };
  const res = await pauseConnection(db, { connectionId: CONN, userId: 'user-b', at: 'T21' });
  assert.equal(res.ok, false);
  assert.match(res.error, /not permitted/);
  assert.equal(rowOf(db).sync_enabled, true, 'nothing was switched off');
  assert.ok(!rowOf(db).meta.sync_paused_at, 'so the note is taken back');
});

test('Start does not report an import it could not queue', () => {
  const page = fs.readFileSync(new URL('../../v2/integrations.html', import.meta.url), 'utf8');
  const boot = page.slice(page.indexOf('async function firstConnectBootstrap'));
  const failAt = boot.indexOf('its first sync could not be queued');
  const kickAt = boot.indexOf('if (kick)');
  assert.ok(failAt > 0 && kickAt > failAt);
  assert.match(boot.slice(failAt, kickAt), /if \(requeueTerminal\) return \{ queued: false, error: res\.error \};/,
    'the explicit Start returns before its kick, whose message and inventory job would claim success');
});

test('"has not synced" is never cached; only "has synced" is final', () => {
  const page = fs.readFileSync(new URL('../../v2/integrations.html', import.meta.url), 'utf8');
  const probe = page.slice(page.indexOf('async function loadEnrolmentEvidence'), page.indexOf('async function loadEnrolmentEvidence') + 1500);
  assert.match(probe, /if \(_everSynced\.get\(row\.id\) === true\) return;/);
  assert.doesNotMatch(probe, /_everSynced\.get\(row\.id\) === false\) return/);
});
