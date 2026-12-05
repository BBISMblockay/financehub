// The database's hand on the starter button.
//
// Supabase Cron is SILO's clock as of 20261205020000, because GitHub's
// scheduler stopped keeping time: measured over the seven days to 2026-12-04,
// workflows asking for a slot every 15 minutes fired 2% of the time and the
// daily ones ran a median eight hours away from the hour they asked for.
//
// What moved is ONLY the clock. Each job's workflow, its Node driver, its
// identity and its logs are untouched -- a cron job in the database asks this
// function to start one of them, by name, at the minute it is due. Each
// workflow's own `schedule:` block was deleted in the same commit, so there is
// exactly one clock and no job can be started by two of them.
//
// WHY AN ALLOWLIST AND NOT A WORKFLOW NAME
//
// The caller names a JOB; this file decides which workflow that is. Nothing a
// caller sends reaches GitHub: not a workflow file, not a ref, not an input.
// A key that leaked could therefore start a job early -- which the jobs are
// all built to survive, being idempotent -- and could not reach any other
// workflow, branch or repository, nor the token that does it.

// Job key -> the workflow it starts. The keys match silo_cron_jobs.job_key in
// the database (minus its `silo_` prefix), and verify_v2_schema.sql checks
// that the two lists still agree.
export const JOBS = Object.freeze({
  affiliate_autopay: 'affiliate-autopay.yml',
  integration_bootstrap: 'integration-bootstrap.yml',
  report_email_sync: 'report-email-sync.yml',
  affiliate_code_schedules: 'affiliate-code-schedules.yml',
  affiliate_commissions: 'affiliate-commissions.yml',
  on_deck_prepare: 'on-deck-prepare.yml',
  card_coding_prepare: 'card-coding-prepare.yml',
  quickbooks_ledger_mirror: 'quickbooks-ledger-mirror.yml',
  billing_usage_post: 'billing-usage-post.yml',
  // Phase 2 (20261205130000): the nine nightly jobs. Three workflows are
  // deliberately absent. `shopify-sync` and `ad-platforms-sync` were measured,
  // they arrive on time, and a dropped run of either loses data nothing can
  // recover. `deployment-drift-check` is the one production run of
  // verify_v2_schema.sql, which is what reports the watchdog's silence from
  // OUTSIDE this clock -- the watchdog skips itself, so nothing inside pg_cron
  // can say pg_cron has stopped.
  shopify_attribution: 'shopify-attribution.yml',
  shopify_attribution_coverage: 'shopify-attribution-coverage.yml',
  windsor_sync: 'windsor-sync.yml',
  report_tieouts: 'report-tieouts-nightly.yml',
  affiliate_nightly_find: 'affiliate-nightly-find.yml',
  reconcile_integrations: 'reconcile-integrations.yml',
  klaviyo_sync: 'klaviyo-sync.yml',
  redo_marketing_sync: 'redo-marketing-sync.yml',
  forecast_candidate_run: 'forecast-candidate-run.yml',
});

// Fixed inputs a job's workflow needs in order to tell "the clock started me"
// from "a person pressed Run workflow". They are CONSTANTS here, not anything a
// caller can influence, which is the whole point: a dispatch is only ever the
// clock speaking, so a workflow may trust this.
//
// Why it is needed: GitHub's own `github.event_name` was the signal, and on a
// dispatched run it reads `workflow_dispatch` whoever started it. The one job
// that branches on it is the first-sync drainer, which exits nonzero on a
// per-tenant failure ONLY for a person watching one job -- on the clock's run
// the failure is already recorded on the row and will be retried, and going red
// every time one tenant's token expires would make the workflow's colour
// meaningless.
export const DISPATCH_INPUTS = Object.freeze({
  integration_bootstrap: Object.freeze({ started_by: 'silo-cron' }),
  // The attribution collector is the second job that must be able to tell the
  // clock from a person, and for it the stake is higher than a red check: its
  // `if` lets a DISPATCHED run bypass the repo variables that decide which
  // half of the attribution pair is live. Without this input, moving it to the
  // database's clock would start the collector AND the coverage walk every
  // night, and both publish.
  shopify_attribution: Object.freeze({ started_by: 'silo-cron' }),
});

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-silo-cron-key',
  'Content-Type': 'application/json',
};

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: CORS });

// Compared byte by byte in constant time: a plain === on a secret leaks its
// prefix through timing, and this is the only thing standing between anybody
// and the starter button.
export function sameSecret(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  if (!x || !y || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

export function createCronDispatchHandler(deps = {}) {
  const env = deps.env ?? Deno.env.toObject();
  const fetchImpl = deps.fetchImpl ?? fetch;

  return async function handler(req) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (req.method !== 'POST') return reply({ error_code: 'method_not_allowed' }, 405);

    const secret = env.SILO_CRON_KEY || '';
    if (!secret) return reply({ error_code: 'scheduler_not_configured' }, 503);
    if (!sameSecret(req.headers.get('x-silo-cron-key'), secret)) {
      return reply({ error_code: 'scheduler_key_rejected' }, 401);
    }

    let body;
    try { body = await req.json(); } catch { body = {}; }
    const job = typeof body?.job === 'string' ? body.job : '';
    const workflow = Object.prototype.hasOwnProperty.call(JOBS, job) ? JOBS[job] : null;
    if (!workflow) return reply({ error_code: 'unknown_job' }, 400);
    const inputs = Object.prototype.hasOwnProperty.call(DISPATCH_INPUTS, job)
      ? DISPATCH_INPUTS[job]
      : null;

    // The repository is configuration, not a constant in the code: SILO runs
    // for other companies now, and a repository name baked in here would be
    // one more thing to edit per install.
    const repo = env.SILO_CRON_GITHUB_REPO || '';
    // The scheduler may be given its own token; until it is, it uses the one
    // the immediate-first-sync dispatch already holds, so no new secret is
    // needed to turn this on.
    const token = env.SILO_CRON_GITHUB_TOKEN || env.INTEGRATION_BOOTSTRAP_GITHUB_TOKEN || '';
    if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !token) {
      return reply({ error_code: 'scheduler_not_configured' }, 503);
    }

    let response;
    try {
      response = await fetchImpl(
        `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'silo-scheduler',
          },
          // `ref` and `inputs` are both fixed here. A caller cannot ask for
          // another branch, and every one of these workflows refuses to do its
          // work off main anyway.
          body: JSON.stringify(
            inputs ? { ref: 'main', inputs } : { ref: 'main' },
          ),
          signal: AbortSignal.timeout(10_000),
        },
      );
    } catch {
      // Could not reach GitHub. The cron job records the failure and the next
      // tick is the retry; nothing here is worth a second attempt inside one
      // call, because every one of these jobs runs again shortly.
      return reply({ error_code: 'dispatch_unreachable', job }, 503);
    }

    // GitHub answers 204 and nothing else on success.
    if (response.status !== 204) {
      // 401 means the token has expired, which is the one failure here that a
      // person has to fix, so it is named rather than folded into a generic
      // error. The watchdog turns this into a bell.
      return reply({
        error_code: response.status === 401 ? 'github_token_rejected' : 'dispatch_refused',
        job,
        status: response.status,
      }, 503);
    }

    return reply({ dispatched: true, job }, 202);
  };
}
