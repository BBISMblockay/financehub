// scripts/lib/sync-progress.mjs -- how a running sync says how far it has got,
// so the Integrations page can draw a bar out of server facts.
//
// WHAT IT IS. A first-connect sync runs as a child process of
// scripts/integration-bootstrap.mjs, which spawns it with stdio inherited --
// so its output goes to the Actions log and nowhere a browser can read. The
// only thing both ends already share is the queue row, so that is the channel:
// a stage reports `{ done, total, unit, note }` and this module writes it to
// `integration_bootstrap_jobs.progress` with the service-role client the
// script already holds. One small UPDATE, throttled.
//
// WHAT IT REFUSES TO DO.
//   * It never invents a number. A caller with no total sends none, and the
//     page then shows the count without a percentage rather than a percentage
//     nobody measured.
//   * It never fails a sync. Every write is caught; a progress column that
//     cannot be written costs a bar, and a sync that died reporting its own
//     progress would be a self-inflicted outage. Errors are logged once.
//   * It does nothing at all unless the bootstrap env vars are present, so
//     the nightly workflows and the edge functions that import the same cores
//     are byte-for-byte unaffected: `createProgressReporter` returns a
//     no-op reporter whose `enabled` is false.
//
// WHY THE ATTEMPT IS PART OF THE WRITE. A stage killed by the lease-loss
// abort can still be mid-flight for a moment while another runner has already
// claimed the job (claim increments `attempts`, which is the ownership
// generation -- see integration-bootstrap-runner.mjs). Matching on `attempts`
// means a dying child cannot write stale progress over its successor's.

/** The env a spawned stage is given to report against. Pure. */
export function progressEnv({ job, stage, stageIndex, stageCount }) {
  return {
    SILO_BOOTSTRAP_JOB_ID: String(job.id),
    SILO_BOOTSTRAP_ATTEMPT: String(job.attempts),
    SILO_BOOTSTRAP_STAGE: String(stage),
    SILO_BOOTSTRAP_STAGE_INDEX: String(stageIndex),
    SILO_BOOTSTRAP_STAGE_COUNT: String(stageCount),
  };
}

/** What the env says, or null when this process is not a bootstrap stage. Pure. */
export function readProgressEnv(env = {}) {
  const jobId = env.SILO_BOOTSTRAP_JOB_ID || '';
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return null;
  const attempt = Number(env.SILO_BOOTSTRAP_ATTEMPT);
  const index = Number(env.SILO_BOOTSTRAP_STAGE_INDEX);
  const count = Number(env.SILO_BOOTSTRAP_STAGE_COUNT);
  return {
    jobId,
    // An attempt that is not a number is not matched on: writing nothing at
    // all would be the alternative, and the guard above is a safety net, not
    // the correctness of the display.
    attempt: Number.isFinite(attempt) ? attempt : null,
    stage: env.SILO_BOOTSTRAP_STAGE || null,
    stageIndex: Number.isFinite(index) ? index : null,
    stageCount: Number.isFinite(count) ? count : null,
  };
}

/** The row patch for one report. Pure, so a test can assert the shape without
 * a database -- the page reads these keys and nothing else.
 *
 * `total` is omitted rather than nulled when the caller does not have one:
 * the page tests for its presence to decide whether a percentage is honest.
 */
export function progressPatch(ctx, { done = null, total = null, unit = null, note = null } = {}, at = new Date()) {
  // Number(null) is 0 and Number('') is 0, so an absent value has to be
  // rejected BEFORE the cast -- otherwise "I cannot say how much is left"
  // would be stored as a measured zero and the page would draw a percentage
  // for it.
  const n = (v) => {
    if (v === null || v === undefined || v === '') return null;
    return Number.isFinite(Number(v)) ? Number(v) : null;
  };
  return {
    stage: ctx.stage,
    stage_index: ctx.stageIndex,
    stage_count: ctx.stageCount,
    at: at.toISOString(),
    ...(n(done) === null ? {} : { done: n(done) }),
    ...(n(total) === null ? {} : { total: n(total) }),
    ...(unit ? { unit: String(unit).slice(0, 40) } : {}),
    ...(note ? { note: String(note).slice(0, 160) } : {}),
  };
}

/** A reporter bound to a service-role client.
 *
 * `report()` returns a promise but a caller is free to ignore it: it never
 * rejects. `minIntervalMs` collapses a chatty loop into one write every few
 * seconds -- these are display updates and a 4s floor is below what anyone
 * can read, while a per-row write on a 700-window import would be 700 writes.
 * `force` is for the final report of a stage, which must not be the one the
 * throttle eats.
 */
export function createProgressReporter({
  db,
  env = (typeof process !== 'undefined' ? process.env : {}) || {},
  now = () => new Date(),
  minIntervalMs = 4000,
  log = console,
} = {}) {
  const ctx = readProgressEnv(env);
  if (!ctx || !db) {
    return { enabled: false, report: async () => false, stage: ctx?.stage ?? null };
  }
  let lastAt = 0;
  let warned = false;
  let inFlight = null;

  async function write(patch) {
    let q = db
      .from('integration_bootstrap_jobs')
      .update({ progress: patch, updated_at: new Date().toISOString() })
      .eq('id', ctx.jobId);
    if (ctx.attempt !== null) q = q.eq('attempts', ctx.attempt);
    const { error } = await q;
    if (error && !warned) {
      warned = true;
      log.warn?.(`[progress] could not record progress (reporting only, sync continues): ${error.message}`);
    }
    return !error;
  }

  return {
    enabled: true,
    stage: ctx.stage,
    async report(values = {}, { force = false } = {}) {
      try {
        const at = now();
        if (!force && at.getTime() - lastAt < minIntervalMs) return false;
        lastAt = at.getTime();
        // One write at a time: a slow UPDATE must not queue up behind a loop
        // that reports faster than the database answers.
        if (inFlight) await inFlight.catch(() => {});
        inFlight = write(progressPatch(ctx, values, at));
        return await inFlight;
      } catch (err) {
        if (!warned) {
          warned = true;
          log.warn?.(`[progress] reporting failed (sync continues): ${err?.message || err}`);
        }
        return false;
      }
    },
  };
}
