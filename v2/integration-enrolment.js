/* v2/integration-enrolment.js -- is this connection enrolled, paused, or
 * stranded?
 *
 * The Integrations page had no answer to that question. `retest()` gated the
 * first-connect enable-and-enqueue on `!sync_enabled && !last_test_success`,
 * and `last_test_success` LATCHES true on the first successful test, so the
 * branch became unreachable for all time the moment a store tested OK. Every
 * connection made before first-connect auto sync shipped (PR #958,
 * 2026-10-13) is in that class: pressing Re-test on it can never switch its
 * sync on or queue an import. Live at audit time, 2026-10-13:
 * suticompany.myshopify.com had tested OK on 2026-10-08, had never run a
 * single sync_jobs row, and had ZERO rows in sales_by_day -- and the page
 * counted it as "Connected".
 *
 * The hard part is not finding those stores. It is telling them apart from
 * the ones somebody switched off ON PURPOSE: baseballismchicago and
 * baseballismdsg are also `sync_enabled = false` with `last_test_success =
 * true`, and they have ~1,500 sync_jobs rows each, up to 2026-09-20. Turning
 * those back on would re-import two stores nobody asked for. So:
 *
 *   EVIDENCE, NEVER INFERENCE. "Has this connection ever run a sync job"
 *   separates intent from accident perfectly on live data; the test flag does
 *   not. A connection we cannot prove is fresh is treated as paused, and the
 *   page offers no enrolment button for it. Nothing here enables anything by
 *   itself: `never_imported` only means the page may OFFER the operator a
 *   button, and the operator presses it.
 *
 * Going forward the guesswork is unnecessary: switching a store off stamps
 * `meta.sync_paused_at`, which says "a person did this" without depending on
 * how long sync_jobs rows are kept. An old pause carries no stamp, hence the
 * sync_jobs evidence stays the primary signal rather than a migration step.
 */
(function () {
  /** What state is this connection in, for enrolment purposes?
   *
   * @param {object} connection      a shopify_connections row
   * @param {boolean|null} everSynced  has it EVER written a sync_jobs row?
   *        null means the probe did not answer (an error, or it was not run).
   *        Unknown must never read as "fresh": a store with 1,500 jobs whose
   *        probe failed would otherwise be labelled "never imported" and
   *        offered a Start button, which is the one mistake this file exists
   *        to prevent.
   * @returns {'not_tested'|'needs_attention'|'syncing'|'never_imported'|'paused'}
   */
  function enrolmentState(connection, everSynced) {
    const row = connection || {};
    if (row.last_test_status === 'error') return 'needs_attention';
    if (row.last_test_status !== 'ok') return 'not_tested';
    if (row.sync_enabled) return 'syncing';
    // An explicit pause outranks the evidence: a store somebody switched off
    // after one failed import would otherwise look fresh again.
    if (row.meta && row.meta.sync_paused_at) return 'paused';
    if (everSynced === false) return 'never_imported';
    return 'paused';
  }

  /** The one line the row shows, and whether it is worth the operator's eye. */
  function describeState(state) {
    switch (state) {
      case 'never_imported':
        return {
          tone: 'warn',
          label: 'Never imported',
          hint: 'Connected and tested, but nothing from this store has ever been imported. Start the first import to switch its nightly sync on and queue the history.',
          offerStart: true,
          attention: true,
        };
      case 'paused':
        return {
          tone: 'muted',
          label: 'Paused',
          hint: 'Nightly sync is off for this store. Its existing data stays as it is.',
          offerStart: false,
          attention: false,
        };
      case 'syncing':
        return { tone: 'ok', label: 'Syncing', hint: '', offerStart: false, attention: false };
      case 'needs_attention':
        return { tone: 'neg', label: 'Connection failed', hint: '', offerStart: false, attention: true };
      default:
        return { tone: 'muted', label: 'Not tested', hint: '', offerStart: false, attention: false };
    }
  }

  /** meta with a pause stamped on it, everything else left alone.
   *
   * Merged onto the meta as it stands rather than onto whatever the page
   * loaded, because a history import writes history_backfill to the same
   * column and this must not roll it back.
   */
  function withPauseStamp(meta, { at = new Date().toISOString(), by = null } = {}) {
    const base = meta && typeof meta === 'object' ? meta : {};
    return { ...base, sync_paused_at: at, sync_paused_by: by };
  }

  /** meta with the pause cleared -- switching sync back on is un-pausing. */
  function withoutPauseStamp(meta) {
    const base = meta && typeof meta === 'object' ? meta : {};
    return { ...base, sync_paused_at: null, sync_paused_by: null };
  }

  /** Which connections is it worth probing sync_jobs for?
   *
   * Only the ones whose state could still turn out to be `never_imported`:
   * a store that is syncing, failed its test, or carries a pause stamp has
   * its answer already, and probing it would be a query per row per page
   * load for nothing.
   */
  function needsEvidence(connection) {
    const row = connection || {};
    return row.last_test_status === 'ok'
      && !row.sync_enabled
      && !(row.meta && row.meta.sync_paused_at);
  }

  /** Does this bootstrap job mean an import is actually coming?
   *
   * Only `pending` and `running` do. The queue keeps `done`, `partial`,
   * `error` and `cancelled` rows as the record of what was imported, and the
   * unique index that stops a duplicate covers the open states ONLY -- so a
   * terminal row blocks nothing and claims nothing. Treating one as "already
   * queued" would tell the operator an import exists when the queue holds a
   * job that will never run again, which is precisely the state a store
   * whose first job was cancelled before it ran is in.
   */
  function jobCountsAsQueued(job) {
    return job ? job.status === 'pending' || job.status === 'running' : false;
  }

  /** The sync_jobs row that proves a store was IMPORTED: a history import that
   * succeeded. A test, a stock snapshot, a catalog sync or an import that
   * failed is not one, and neither is one from before the store was last
   * reconnected, because the gap since was never synced (all 26 stores imported before 2026-12-29 have it).
   * scripts/lib/integration-bootstrap-runner.mjs and
   * shopify_start_first_import() ask the same question the same way.
   */
  const IMPORT_EVIDENCE = { job_type: 'history_import', status: 'success' };

  /** Has this store been imported since it was last connected? true, false,
   * or null when a read failed -- and null must never be treated as "no". */
  async function everImported(db, { connectionId, companyId = null }) {
    const { data: conn, error: connErr } = await db.from('shopify_connections')
      .select('reopened_at').eq('id', connectionId).maybeSingle();
    // 42703: the page went live before 20261229230000 added the column.
    if (connErr && connErr.code !== '42703') return null;
    let q = db.from('sync_jobs').select('id').eq('connection_id', connectionId)
      .eq('job_type', IMPORT_EVIDENCE.job_type).eq('status', IMPORT_EVIDENCE.status);
    if (companyId) q = q.eq('company_entity_id', companyId);
    if (conn?.reopened_at) q = q.gt('created_at', conn.reopened_at);
    const { data, error } = await q.limit(1);
    return error ? null : (data || []).length > 0;
  }

  /** Pin the UPDATE to the import state we just read.
   *
   * meta is shared: a history window, a cancel or a fresh Start writes
   * meta.history_backfill to the same column, and the browser cannot patch
   * two JSONB keys without replacing the object. So the replacement carries
   * the import's own fields as conditions -- PostgREST applies them inside
   * the statement, and if anything touched the import between the read and
   * the write the statement matches no rows and the stamp is simply not
   * written. A missing stamp is harmless; a reverted import cursor is not.
   */
  function pinImportState(query, backfill) {
    if (!backfill || typeof backfill !== 'object') {
      return { query: query.is('meta->>history_backfill', null), pinned: true };
    }
    let q = query;
    let pinned = false;
    for (const field of ['status', 'cursor', 'windows_done']) {
      if (backfill[field] === undefined || backfill[field] === null) continue;
      q = q.eq(`meta->history_backfill->>${field}`, String(backfill[field]));
      pinned = true;
    }
    // An import record with none of those fields cannot be pinned, and a
    // blind replacement is exactly what must not happen.
    return { query: q, pinned };
  }

  /** How many times a pause re-reads and re-pins its note when an import
   * moved between the read and the write. */
  const PAUSE_STAMP_ATTEMPTS = 3;

  /** Change some keys of `meta`, keeping every other key, or write nothing.
   *
   * The browser cannot patch JSONB keys in place, so this reads `meta`,
   * builds the replacement from it, and pins the UPDATE to the import state
   * it read (pinImportState). Every client write to `meta` goes through here:
   * a bare `update({ meta: {...} })` replaces the whole object and wipes the
   * pause note and the import record with it (the Re-test button did exactly
   * that until PR #971's pre-merge review).
   */
  async function patchMeta(db, { table, connectionId, change }) {
    const { data: fresh, error } = await db.from(table)
      .select('meta').eq('id', connectionId).maybeSingle();
    if (error || !fresh) return { written: false, reason: 'unreadable' };
    const meta = fresh.meta && typeof fresh.meta === 'object' ? fresh.meta : {};
    const next = change(meta);
    const { query, pinned } = pinImportState(
      db.from(table).update({ meta: next }).eq('id', connectionId),
      meta.history_backfill,
    );
    if (!pinned) return { written: false, reason: 'unpinnable' };
    const { data, error: writeErr } = await query.select('id');
    if (writeErr) return { written: false, reason: 'error' };
    return { written: (data || []).length > 0, reason: (data || []).length ? 'written' : 'import_moved' };
  }

  /** Write the pause note, or write nothing. Never a blind replacement. */
  async function stampPause(db, { table, connectionId, userId = null, at, clear = false }) {
    const res = await patchMeta(db, {
      table,
      connectionId,
      change: (meta) => (clear ? withoutPauseStamp(meta) : withPauseStamp(meta, { at, by: userId })),
    });
    return { stamped: res.written, reason: res.reason };
  }

  /** Switch a store off, with the pause NOTE written before the setting.
   *
   * Order is the whole point. Enrolment refuses a store that carries a
   * stamp, so stamping first means a stale "Start first import" click can
   * never land in the middle of a pause and leave the row switched ON with a
   * pause recorded: either the click arrives before the stamp, and the
   * disable that follows overrides it, or it arrives after and is refused.
   */
  async function pauseConnection(db, { table = 'shopify_connections', connectionId, userId = null, at = new Date().toISOString() }) {
    // A note that missed because an import window landed between its read
    // and its write is worth another try: the miss is a moving cursor, not a
    // refusal. Bounded, because a busy import must not hold the pause up.
    let stamp = await stampPause(db, { table, connectionId, userId, at });
    for (let i = 1; i < PAUSE_STAMP_ATTEMPTS && stamp.reason === 'import_moved'; i++) {
      stamp = await stampPause(db, { table, connectionId, userId, at });
    }
    const { data: disabled, error } = await db.from(table)
      .update({ sync_enabled: false, updated_at: at })
      .eq('id', connectionId)
      .select('id');
    // An RLS-refused UPDATE succeeds with zero rows rather than erroring
    // (supabase/CLAUDE.md), and "nothing was switched off" is a failure.
    const failure = error ? error.message : ((disabled || []).length ? null : 'not permitted to change this store');
    if (failure) {
      // A stamp with the sync still ON would read as paused while the
      // nightly keeps running. Take the note back rather than leave that.
      if (stamp.stamped) await stampPause(db, { table, connectionId, at, clear: true });
      return { ok: false, error: failure, stamped: false };
    }
    // The setting is off either way -- that is what the person asked for.
    // Whether the NOTE landed is reported, not hidden: without it a later
    // load cannot tell this store from one that was never enrolled, so the
    // caller has to say so. A stale Start from a page loaded before this is
    // refused by enrolConnection's version condition whether or not the
    // note landed, because the disable above moved updated_at.
    return { ok: true, stamped: stamp.stamped, reason: stamp.reason };
  }

  /** Switch a store back on, then take the pause note off. */
  async function resumeConnection(db, { table = 'shopify_connections', connectionId, at = new Date().toISOString() }) {
    const { error } = await db.from(table)
      .update({ sync_enabled: true, updated_at: at })
      .eq('id', connectionId);
    if (error) return { ok: false, error: error.message };
    const cleared = await stampPause(db, { table, connectionId, at, clear: true });
    return { ok: true, cleared: cleared.stamped };
  }

  /** Enrol a store: switch its sync on only if it is still waiting for it,
   * AND nobody has written to the row since this page read it.
   *
   * The conditions live in the statement, so a pause another admin made
   * while the page sat open wins over a click on a button rendered before
   * it. The pause note alone cannot guarantee that: its write can miss (an
   * import moved under it) or fail, and a pause without a note looks, to
   * the note condition, exactly like a store nobody has touched. So the
   * click also carries the `updated_at` the page loaded, which every write
   * to the row moves (shopify_connections' BEFORE UPDATE trigger, and the
   * pause's own disable writes it explicitly). A pause of any kind since the
   * page loaded therefore makes this match nothing.
   *
   * No version, no write: a caller that cannot say which version it is
   * acting on is exactly the stale page this exists to stop. Zero rows back
   * also covers an RLS refusal, which from here is the same answer: this
   * page did not change anything.
   */
  async function enrolConnection(db, { table = 'shopify_connections', connectionId, expectedUpdatedAt, at = new Date().toISOString() }) {
    if (expectedUpdatedAt === undefined || expectedUpdatedAt === null || expectedUpdatedAt === '') {
      return { enabled: false, reason: 'no_version' };
    }
    const { data, error } = await db.from(table)
      .update({ sync_enabled: true, updated_at: at })
      .eq('id', connectionId)
      .eq('sync_enabled', false)
      .is('meta->>sync_paused_at', null)
      .eq('updated_at', expectedUpdatedAt)
      .select('id');
    if (error) return { enabled: false, error: error.message };
    return { enabled: (data || []).length > 0 };
  }

  window.SiloEnrolment = {
    pinImportState, patchMeta, stampPause, pauseConnection, resumeConnection, enrolConnection, PAUSE_STAMP_ATTEMPTS,
    jobCountsAsQueued, IMPORT_EVIDENCE, everImported,
    enrolmentState, describeState, withPauseStamp, withoutPauseStamp, needsEvidence,
  };
})();
