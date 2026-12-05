// scripts/integration-bootstrap.mjs -- drains integration_bootstrap_jobs:
// the first full sync of an integration somebody just connected, run on the
// server so it finishes whether or not they stay on the page.
//
// The plan and the judgement live in scripts/lib/integration-bootstrap-core.mjs
// (pure, tested). This file does the three things that need the outside
// world: claim rows under a lease, spawn each stage's real sync script, and
// keep the row honest about what happened.
//
// Env:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY     -- required
//   BOOTSTRAP_MAX_JOBS       default 5    jobs this run will take, one at a
//                                        time (never leased before its turn)
//   BOOTSTRAP_LEASE_SECONDS  default 900  lease length, renewed while a stage runs
//   BOOTSTRAP_MAX_ATTEMPTS   default 5    attempts before a row is left alone
//   BOOTSTRAP_STAGE_TIMEOUT_MS default 3300000 (55m) per stage
//   BOOTSTRAP_ONLY_JOB_ID    optional     one row, for debugging a single job
//   Everything each stage's own script needs (Shopify, Google, Meta, Redo
//   credentials) is inherited from the environment -- the workflow passes the
//   same secrets the scheduled syncs use.

import { spawn } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { createRunner } from './lib/integration-bootstrap-runner.mjs';
import { STAGE_EXIT_DEFERRED, STAGE_EXIT_NOTHING_TO_DO } from './lib/stage-exit-codes.mjs';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
}

const MAX_JOBS = Number(process.env.BOOTSTRAP_MAX_JOBS || 5);
const LEASE_SECONDS = Number(process.env.BOOTSTRAP_LEASE_SECONDS || 900);
const MAX_ATTEMPTS = Number(process.env.BOOTSTRAP_MAX_ATTEMPTS || 5);
const STAGE_TIMEOUT_MS = Number(process.env.BOOTSTRAP_STAGE_TIMEOUT_MS || 55 * 60 * 1000);
const ONLY_JOB_ID = process.env.BOOTSTRAP_ONLY_JOB_ID || '';
// "Somebody is watching this run", which is what decides whether a per-tenant
// stage failure fails the whole workflow. Every periodic run is a dispatch
// since Supabase Cron became the clock (20261205021000), so the event name no
// longer separates them: the scheduler identifies itself with a fixed
// `started_by` input that silo-cron-dispatch hardcodes. Treat anything else,
// including a blank, as a person -- an unknown caller gets the exit code.
const STARTED_BY = process.env.BOOTSTRAP_STARTED_BY || '';
const MANUAL = (process.env.GITHUB_EVENT_NAME || '') === 'workflow_dispatch'
  && STARTED_BY !== 'silo-cron';

const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

/** Run one stage as its own process.
 *
 * Its own process, rather than an import, because these entry points are
 * written as scripts: they read process.env at module load, call
 * process.exit, and several of them set an exit code to mean "this stage
 * failed". A child keeps all of that intact, keeps one stage's env out of the
 * next one's, and means a stage that hangs can be killed without taking the
 * drainer with it.
 */
function runStage(stage, extraEnv, signal) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [stage.script], {
      // GITHUB_EVENT_NAME is dropped rather than inherited: the drainer uses
      // it to decide whether ITS run should go red, and a stage that read it
      // would judge a first import by the schedule that happened to drain the
      // queue. Each stage's own strictness is set explicitly in its env (see
      // SHOPIFY_RUN_KIND in integration-bootstrap-core.mjs).
      env: { ...process.env, GITHUB_EVENT_NAME: '', ...extraEnv },
      stdio: ['ignore', 'inherit', 'inherit'],
      signal,
    });
    const onAbort = () => { child.kill('SIGKILL'); };
    signal?.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const timeoutMs = stage.timeoutMs || STAGE_TIMEOUT_MS;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      // A stage that ignores SIGTERM still has to end, or the drainer never
      // releases the row.
      setTimeout(() => child.kill('SIGKILL'), 20_000).unref?.();
    }, timeoutMs);
    timer.unref?.();
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, detail: `could not start: ${err.message}` });
    });
    child.on('close', (code, exitSignal) => {
      signal?.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      if (timedOut) {
        resolve({ ok: false, detail: `timed out after ${Math.round(timeoutMs / 60000)}m` });
        return;
      }
      if (code === STAGE_EXIT_DEFERRED && extraEnv.ADS_BOOTSTRAP_STRICT === 'true') {
        resolve({ ok: false, deferred: true, detail: 'Another sync is running; queued to retry' }); return;
      }
      // The stage ran and found the server unable to reach this provider. Not
      // a failure to retry five times, and emphatically not a success: see
      // lib/stage-exit-codes.mjs.
      if (code === STAGE_EXIT_NOTHING_TO_DO) {
        resolve({
          ok: false,
          skipped: true,
          detail: 'nothing was imported — this provider is not configured on the server (see the Actions log)',
        });
        return;
      }
      if (code === 0) { resolve({ ok: true, detail: null }); return; }
      resolve({
        ok: false,
        detail: exitSignal ? `killed by ${exitSignal}` : `exit code ${code}`,
      });
    });
  });
}

// Everything a job does to its row lives in the runner module, bound here to
// the real database and the real child-process launcher.
const { runJob } = createRunner({
  db,
  runStage,
  maxAttempts: MAX_ATTEMPTS,
  leaseSeconds: LEASE_SECONDS,
});

/** Claim ONE job, leased from this moment.
 *
 * One at a time, not a batch: a batch is leased when it is claimed, and a
 * Shopify history stage can run most of an hour, so jobs sitting in the array
 * behind it would lose their lease while doing nothing -- and the next
 * quarter-hour run would claim one and start it while this process still
 * intends to. The lease is only honest if it starts when the work does.
 */
async function claimJob() {
  const { data, error } = await db.rpc('claim_integration_bootstrap_job', {
    p_job_id: ONLY_JOB_ID || null,
    p_limit: 1,
    p_lease_seconds: LEASE_SECONDS,
    p_max_attempts: MAX_ATTEMPTS,
  });
  if (error) throw new Error(`Could not claim jobs: ${error.message}`);
  return (data || [])[0] || null;
}

async function main() {
  const results = [];
  // Sequential on purpose: these stages are the same syncs the nightlies run,
  // against the same APIs and the same rate limits, and two of them at once
  // on one runner is how a first sync starts getting throttled. MAX_JOBS is
  // how many this run will take, not how many it holds at once.
  for (let i = 0; i < Math.max(MAX_JOBS, 1); i++) {
    const job = await claimJob();
    if (!job) break;
    results.push(await runJob(job));
    if (ONLY_JOB_ID) break;
  }
  if (!results.length) {
    console.log('[bootstrap] nothing to do');
    return;
  }
  const failed = results.filter((r) => r.status === 'error' || r.status === 'partial');
  console.log(
    `[bootstrap] ${results.length} job(s): `
    + ['done', 'partial', 'error', 'cancelled', 'pending']
      .map((s) => `${results.filter((r) => r.status === s).length} ${s}`)
      .join(', '),
  );
  // A scheduled run that hit a stage failure has already recorded it on the
  // row and will retry it; going red every time one tenant's token expires
  // would make the workflow's colour meaningless. A hand-dispatched run is
  // somebody watching one job, and they want the exit code.
  if (failed.length && MANUAL) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[bootstrap] fatal: ${err.message}`);
  process.exitCode = 1;
});
