// Runner for report_email_schedules rows that are due. Invokes
// report-email-deliver once per schedule with the cron secret.
//
// It CLAIMS each row before invoking: next_run_at is advanced with a
// compare-and-swap on its current value, and a row whose swap loses is skipped.
// Without that claim two runs that overlap -- a workflow_dispatch during a
// scheduled run, or the same slot retried -- both select the same due row and
// both deliver, so recipients get the export twice. next_run_at is the lease,
// which is why the edge function no longer writes it: whoever claims the row
// owns the next slot, whether the delivery then succeeds or fails.

import {
  claimSchedule, planRetry, RUN_STUCK_AFTER_MS, STUCK_RUN_MESSAGE,
} from './lib/report-email-deliver-core.mjs';

// Read at call time, not at import time, so the claim helper below is testable
// without a live project in the environment.
const env = () => ({
  url: process.env.SUPABASE_URL,
  key: process.env.SUPABASE_SERVICE_ROLE_KEY,
  cronSecret: process.env.REPORT_EMAIL_CRON_SECRET || '',
});

// `deps` exists so the claim -> deliver -> retry path can be exercised whole
// in a test: that path is the one that silently dropped December's send, and a
// unit test of planRetry alone would not have caught a runner that never
// called it.
export async function main(deps = {}) {
  // Imported here, not at the top: the workflow installs @supabase/supabase-js
  // before running this, but the runner test does not need it at all, and a
  // top-level import makes the module unloadable without it.
  const makeClient = deps.createClient
    || (await import('@supabase/supabase-js')).createClient;
  const doFetch = deps.fetch || fetch;
  const { url, key, cronSecret } = env();
  if (!url || !key) throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  if (!cronSecret) {
    console.log('[report-email] REPORT_EMAIL_CRON_SECRET unset — skipping (safe no-op)');
    return;
  }
  const fnBase = `${url.replace(/\/$/, '')}/functions/v1/report-email-deliver`;
  const sb = makeClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const now = new Date();
  await finishStuckRuns(sb, now);

  const { data: due, error } = await sb.from('report_email_schedules')
    .select('id, name, next_run_at, cadence_preset, timezone, consecutive_failures')
    .eq('is_active', true)
    .eq('is_paused', false)
    .not('next_run_at', 'is', null)
    .lte('next_run_at', now.toISOString());
  if (error) throw new Error(error.message);
  if (!due?.length) {
    console.log('[report-email] no schedules due');
    return;
  }
  let failed = false;
  for (const row of due) {
    // Declared OUTSIDE the try: the catch needs the slot the claim wrote, to
    // bound the retry by it.
    let claimedNext = null;
    try {
      claimedNext = await claimSchedule(sb, row, now);
      if (!claimedNext) {
        console.log(`[report-email] skip ${row.id} — claimed by another run`);
        continue;
      }
      const res = await doFetch(fnBase, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          apikey: key,
          'Content-Type': 'application/json',
          'x-silo-report-email-cron': cronSecret,
        },
        body: JSON.stringify({ schedule_id: row.id, trigger: 'schedule' }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      console.log(`[report-email] ok ${row.id} ${row.name || ''} rows=${body.rows ?? '?'}`);
      // Only on a send that actually went out. A schedule that fails three
      // times and then succeeds starts its next failure run from zero.
      if (row.consecutive_failures) {
        await sb.from('report_email_schedules')
          .update({ consecutive_failures: 0 })
          .eq('id', row.id);
      }
    } catch (err) {
      failed = true;
      console.error(`[report-email] fail ${row.id}: ${err?.message || err}`);
      // The claim above already moved next_run_at to the next natural slot, so
      // without this the failed delivery is simply skipped -- a month, on a
      // monthly schedule. planRetry pulls it back in, a bounded number of
      // times, and never past that natural slot.
      try {
        const plan = planRetry(row.consecutive_failures, claimedNext, new Date());
        await sb.from('report_email_schedules').update(plan).eq('id', row.id);
        console.log(plan.next_run_at
          ? `[report-email] retry ${row.id} at ${plan.next_run_at} (attempt ${plan.consecutive_failures})`
          : `[report-email] no retry left for ${row.id}; waiting for its next slot`);
      } catch (e2) {
        console.error(`[report-email] could not schedule a retry for ${row.id}: ${e2?.message || e2}`);
      }
    }
  }
  if (failed) process.exit(1);
}

// A run is written `running` before the export and updated when it ends. An
// edge worker killed mid-export never writes that update, so the row reads as
// still going for ever and the history says a send that died weeks ago has not
// finished. Whoever comes past next closes it as the failure it was.
async function finishStuckRuns(sb, now) {
  const cutoff = new Date(now.getTime() - RUN_STUCK_AFTER_MS).toISOString();
  const { data, error } = await sb.from('report_email_runs')
    .update({ status: 'failed', finished_at: now.toISOString(), error_message: STUCK_RUN_MESSAGE })
    .eq('status', 'running')
    .lt('started_at', cutoff)
    .select('id');
  if (error) {
    console.error(`[report-email] could not close stuck runs: ${error.message}`);
    return;
  }
  if (data?.length) console.log(`[report-email] closed ${data.length} run(s) left mid-flight`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error('[report-email]', e?.message || e);
    process.exit(1);
  });
}
