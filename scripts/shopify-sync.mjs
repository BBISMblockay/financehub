// scripts/shopify-sync.mjs — nightly GHA orchestrator (incremental + optional windowed history).
// User-initiated backfill runs via edge function shopify-sync-run + Integrations UI.

import { createClient } from '@supabase/supabase-js';
import { ensureShopifyAccessToken } from './lib/shopify-auth-lib.mjs';
import {
  connectionReadyForSync,
} from './lib/shopify-scopes.mjs';
import {
  buildSyncPlan, classifyPlatformRefusal, runOutcomeReport, shouldRecordSkippedJob,
} from './lib/sync-plan.mjs';
import { runCustomersSync } from './lib/shopify-customers-core.mjs';
import { runCommissions, CHAINED_LOOKBACK_DAYS } from './lib/affiliate-commissions-core.mjs';
import { readDemoCompanies } from './lib/demo-companies.mjs';
import { orderFactsHeldElsewhere } from './lib/shopify-tenant-guard.mjs';
import { ensureOrderWebhooks } from './lib/shopify-webhooks-lib.mjs';
import { landingPagesProgress, landingPagesCoverage } from './lib/sync-reporting.mjs';
import {
  DEFAULT_CHUNK_DAYS,
  runCatalogSync,
  runDraftOrdersSync,
  runIncrementalSales,
  runInventorySnapshot,
  runPayoutsSync,
  runSessionsSync,
  runLandingPagesSync,
  runCollectionsSync,
  runShopDomainsSync,
  runDiscountCodesSync,
  runWindowedHistory,
  shopifyqlMissingScopes,
} from './lib/shopify-sync-core.mjs';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
}

const SYNC_MODE = (process.env.SHOPIFY_SYNC_MODE || 'incremental').toLowerCase();
const DAYS_BACK = Number(process.env.SHOPIFY_DAYS_BACK || 2);
const HISTORY_DAYS = process.env.SHOPIFY_HISTORY_DAYS
  ? Number(process.env.SHOPIFY_HISTORY_DAYS)
  : null;
const HISTORY_CHUNK_DAYS = Number(process.env.SHOPIFY_HISTORY_CHUNK_DAYS || DEFAULT_CHUNK_DAYS);
const ONLY_COMPANY_ID = process.env.SHOPIFY_ONLY_COMPANY_ID || '';
const ONLY_CONNECTION_ID = process.env.SHOPIFY_ONLY_CONNECTION_ID || '';
// The SHOPIFY_SKIP_* flags are no longer read individually here. Every stage
// gate goes through the plan (see PLAN below) so that turning a stage off
// produces a record instead of silence.
// 90 days keeps the nightly call small while re-stating recent history, since
// Shopify revises analytics for a few days after the fact. Raise it once (or
// run with SHOPIFY_SESSIONS_DAYS=365) to seed as much history as Shopify will
// serve -- how far back that goes is recorded per run as
// earliest_day_returned, and it decides when year-over-year becomes possible.
const SESSIONS_DAYS = Number(process.env.SHOPIFY_SESSIONS_DAYS || 90);
// Landing pages cost one ShopifyQL query PER DAY (see runLandingPagesSync for
// why it cannot be one wide window), so the default window is much shorter
// than sessions'. The weekly report needs two weeks; 30 gives margin.
const LANDING_PAGES_DAYS = Number(process.env.SHOPIFY_LANDING_PAGES_DAYS || 30);
// The collections registry: what pages exist, as opposed to what got
// traffic. Cheap relative to sales (one GraphQL page per 50 collections
// plus follow-ups only for collections with >250 products).
//
// OPT-IN, unlike its siblings, which are opt-OUT skips. It started that way
// because it had never run against live Shopify and a SKIP_ flag defaulting
// to false would have switched it on for the nightly, the catch-up AND the
// two-hourly refresh the moment it merged -- "we'll run it manually for one
// shop first" is not a plan if the code does not enforce it.
//
// It stays opt-in now that it IS enabled, because the workflow turns it on
// for the 08:30 nightly ONLY (see shopify-sync.yml). An opt-out flag would
// make "on everywhere" the default again the next time someone adds a cron.
// (The flag itself is now read by buildSyncPlan, as SYNC_STAGES' one enableEnv.)
const DISCOUNT_CODES_DAYS = Number(process.env.SHOPIFY_DISCOUNT_CODES_DAYS || 30);
const SKIP_SUMMARY_REFRESH = process.env.SHOPIFY_SKIP_SUMMARY_REFRESH === 'true';

const BATCH_ID =
  process.env.SHOPIFY_SYNC_BATCH_ID ||
  `shopify-${new Date().toISOString().replace(/[:.]/g, '-')}`;

// What this run was ASKED to do. Every stage gate below reads this instead of
// re-deriving `!SKIP_X && mode-is-right` at the point of use, so that a stage
// which does not run leaves the same trail as one that does. See
// scripts/lib/sync-plan.mjs for why (short version: a manual backfill once
// finished green having written nothing, because a skipped stage produced no
// record of any kind).
const PLAN = buildSyncPlan(process.env);
const STAGES = new Map(PLAN.stages.map((s) => [s.jobType, s]));
const stageEnabled = (jobType) => STAGES.get(jobType)?.enabled === true;

// Every stage outcome across every connection, for the exit-code decision.
const OUTCOMES = [];
// A step that failed WITHOUT abandoning the rest of the run. It used to reach
// the per-connection catch, which failed the run whatever kind it was; keeping
// that is the point -- a payouts endpoint failing every night with 5xx must
// not leave a green nightly over stale payout rows, and no freshness check
// covers payouts.
let STEP_ERROR = false;
// Companies whose failure warns instead of failing the run: demo workspaces,
// and only on an unattended run of every store (see main()).
let DEMO_COMPANIES = new Set();
const record = (connection, jobType, state, detail = null) => {
  OUTCOMES.push({
    shopDomain: connection?.shop_domain ?? null,
    jobType,
    state,
    requested: STAGES.get(jobType)?.requested ?? true,
    detail,
  });
};

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function startJob(connection, jobType) {
  const { data, error } = await supabase
    .from('sync_jobs')
    .insert({
      company_entity_id: connection.company_entity_id,
      connection_id: connection.id,
      job_type: jobType,
      status: 'running',
      started_at: new Date().toISOString(),
    })
    .select('id')
    .single();
  if (error) throw new Error(`sync_jobs insert failed: ${error.message}`);
  return data.id;
}

async function finishJob(jobId, status, payload) {
  const update = {
    status,
    finished_at: new Date().toISOString(),
  };
  // `result` is written whatever the status, which it was not before. A stage
  // that fetched 100 days and then hit a rate limit HAS 100 days in the
  // table; if the only record of a failed run is an error string, the next
  // person cannot tell that from a run that wrote nothing, and the safe
  // assumption ("nothing was written") is the wrong one -- it invites a
  // pointless re-run of work already done.
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) update.result = payload;
  // 'skipped' is not an error and must not populate `error` -- the reason it
  // did not run lives in `result`, and writing it here too would make a
  // deliberate skip indistinguishable from a failure in every error report.
  if (status !== 'success' && status !== 'skipped') {
    update.error = String(
      payload?.error || payload?.failure?.message || payload?.reason || payload,
    ).slice(0, 2000);
  }
  await supabase.from('sync_jobs').update(update).eq('id', jobId);
}

/** Finish a stage that ran but declined to do anything, because the store has
 * not granted the Shopify scope it needs.
 *
 * Recorded as 'skipped', NOT 'success'. It was 'success' until review caught
 * it, and that is the same misleading green as run #354 wearing a different
 * hat: the row said the stage succeeded, when what happened is that it did
 * nothing and said why in a field nobody reads. A stage that returns no data
 * is not a stage that succeeded.
 */
/** A step that did not run, and WHY -- which is three different things, not
 *  one. Calling all of them "missing scope" put a false reason in the stored
 *  record, and judging all of them `scope_skipped` made the third one fail the
 *  run:
 *
 *   - a scope SILO needs and does not have: `scope_skipped`, which fails a
 *     MANUAL run (NOT_DONE in sync-plan.mjs) because a backfill asked for by
 *     hand did not happen. Any skip not named below keeps this verdict, so a
 *     missing migration or a refusal still shows up;
 *   - the store has NOTHING THERE -- no Shopify Payments, so no payouts:
 *     `nothing_to_read`, a completed step with an empty answer. The
 *     bootstrap's first import is a MANUAL run, so judging this one a failure
 *     is what kept the storefront stage red and retrying for a development
 *     store -- the fault this change is about. Named reasons only, because
 *     "the store has nothing" is a claim, and a claim made wrongly hides a
 *     feed that should be flowing;
 *   - Shopify refused the call: still a failure, because a refusal can mean
 *     the live token's scopes no longer match SILO's stored copy.
 */
const NOTHING_TO_READ = new Set(['no_shopify_payments']);

// A reason whose fix belongs to the platform and the app, not to the merchant
// or to this run. See skippedForRefusal below for the one that is here now.
const APP_NOT_APPROVED = new Set(['shopifyql_app_not_approved']);

async function finishStepSkipped(jobId, connection, jobType, result) {
  const scopeMissing = result.missing?.length ? result.missing.join(', ') : null;
  const nothingThere = !scopeMissing && NOTHING_TO_READ.has(result.reason);
  const notApproved = !scopeMissing && APP_NOT_APPROVED.has(result.reason);
  const why = scopeMissing
    ? `missing Shopify scope(s): ${scopeMissing}`
    : notApproved
      // Deliberately does NOT say a scope is missing: the store granted what
      // was named, and the approval that is absent is the app's.
      ? 'Shopify refused this read for an approval the APP does not hold '
        + '(its scopes are granted); Shopify said: '
        + (result.detail || 'no detail given')
      : `${nothingThere ? 'nothing to read' : 'did not run'}: ${result.reason || 'unknown'}`
        + (result.detail ? ` -- ${result.detail}` : '');
  await finishJob(jobId, 'skipped', {
    ...result,
    reason: why,
    scope_skipped: !!scopeMissing,
    nothing_to_read: nothingThere,
    app_not_approved: notApproved,
  });
  const state = scopeMissing ? 'scope_skipped'
    : notApproved ? 'app_not_approved'
      : nothingThere ? 'nothing_to_read' : 'scope_skipped';
  record(connection, jobType, state, why);
  console.log(`[skip] ${connection.shop_domain} ${jobType}: ${why}`);
}

/** A ShopifyQL step the platform refused, and which of the two refusals it is.
 *
 * Shopify answers a ShopifyQL query it will not serve with `Access denied for
 * shopifyqlQuery field. Required access: `read_reports` access scope. Also:
 * Level 2 access to Customer data ...`. Two quite different situations arrive
 * wearing that one sentence, and telling them apart is the whole point:
 *
 *   the scope is NOT in scopes_granted -> the merchant never granted it, and
 *     reconnecting the store does. Recorded as `scope_skipped`, which fails a
 *     manual run, because there IS a fix and someone should see it.
 *
 *   every named scope IS granted -> the refusal is not about the store at
 *     all. The approval that is missing belongs to the app and is Shopify's
 *     to give: Protected Customer Data Level 2, requested per app in the
 *     Partner Dashboard. Recorded as `app_not_approved`, non-fatal, because
 *     no merchant action, no reconnect and no retry resolves it.
 *
 * Why this is worth the branch: on 2026-12-15 the public app's own first
 * import hit the second case -- `read_reports` granted, ShopifyQL refused
 * regardless -- three ShopifyQL steps recorded errors, the storefront stage
 * exited 1, the rest of its steps never ran, and the bootstrap job was left
 * `pending` after its retries, so the import never reported done. Calling
 * that a missing scope would have put a reason in the log that is not true,
 * and sent whoever read it to re-grant a scope the store already has. A log
 * that names the wrong cause is as bad as no log.
 *
 * Returns true when it handled the error, so each caller reads as
 * `if (await skippedForRefusal(...)) { } else { ...record the error... }`.
 */
async function skippedForRefusal(jobId, connection, jobType, err) {
  const named = shopifyqlMissingScopes(err)
    || (err?.scope_missing ? (err.missing_scopes || []) : null);
  if (!named) return false;
  const verdict = classifyPlatformRefusal({ named, granted: connection.scopes_granted });
  await finishStepSkipped(jobId, connection, jobType, {
    skipped: true,
    reason: verdict.state === 'scope_skipped'
      ? 'shopifyql_scope_not_granted' : 'shopifyql_app_not_approved',
    // finishStepSkipped words the reason from `missing`, so only a genuinely
    // ungranted scope goes there. The platform's own sentence is the detail
    // either way, because it is the only account of what was refused.
    ...(verdict.missing.length ? { missing: verdict.missing } : {}),
    scopes_named: named,
    detail: err?.message || String(err),
  });
  return true;
}

/** Record a stage that was NOT run, and why./** Record a stage that was NOT run, and why.
 *
 * This is the whole point of the 2026-09-09 fix: a step that does not run has
 * to leave the same kind of trace as one that does, or "the backfill didn't
 * happen" and "the backfill happened and found nothing" are indistinguishable
 * from outside.
 *
 * Only on manual runs, and only for stages gated by their own flag. A
 * scheduled light refresh turns four stages off by design twelve times a day
 * across every connection -- writing that down would add ~900 rows a day
 * saying nothing, and bury the rows that mean something. A contradiction is
 * always recorded, whoever triggered it.
 */
async function recordSkippedJob(connection, stage) {
  const now = new Date().toISOString();
  const { error } = await supabase.from('sync_jobs').insert({
    company_entity_id: connection.company_entity_id,
    connection_id: connection.id,
    job_type: stage.jobType,
    status: 'skipped',
    started_at: now,
    finished_at: now,
    result: {
      skipped: true,
      reason: stage.skipReason,
      requested: stage.requested,
      contradiction: stage.contradiction,
      parameter_supplied: stage.parameterSupplied
        ? { env: stage.daysEnv, value: stage.parameterValue }
        : null,
      sync_mode: PLAN.mode,
      run_kind: PLAN.manual ? 'manual' : 'scheduled',
      batch_id: BATCH_ID,
    },
  });
  // A failure to record the skip must not be silent either -- that would
  // reintroduce the exact invisibility this function exists to remove.
  if (error) console.warn(`[warn] ${connection.shop_domain} could not record skipped ${stage.jobType}: ${error.message}`);
}

/** Announce and (where it matters) persist every stage this run will not do. */
async function reportSkippedStages(connection) {
  for (const stage of PLAN.stages) {
    if (stage.enabled) continue;
    record(connection, stage.jobType, 'skipped', stage.skipReason);

    const line = `${connection.shop_domain} ${stage.jobType}: ${stage.skipReason}`;
    if (stage.contradiction) console.warn(`[warn] NOT RUN — ${line}`);
    else console.log(`[skip] ${line}`);

    if (shouldRecordSkippedJob(stage, { manual: PLAN.manual })) {
      await recordSkippedJob(connection, stage);
    }
  }
}

async function loadConnections() {
  let q = supabase
    .from('shopify_connections')
    .select('*')
    .eq('is_active', true)
    .eq('sync_enabled', true)
    .not('access_token', 'is', null);

  if (ONLY_COMPANY_ID) q = q.eq('company_entity_id', ONLY_COMPANY_ID);
  if (ONLY_CONNECTION_ID) q = q.eq('id', ONLY_CONNECTION_ID);

  const { data, error } = await q.order('shop_domain');
  if (error) throw new Error(`shopify_connections load failed: ${error.message}`);
  return (data || []).filter(connectionReadyForSync);
}

// The list can be an hour old when a store's turn comes. One removed, paused or
// reconnected since is synced as it is now: its old tokens stop working the
// moment it is connected again. Null = nothing to sync any more. A read that
// failed throws: the store may have been paused, so it is not synced.
async function currentConnection(listed) {
  const { data, error } = await supabase
    .from('shopify_connections').select('*').eq('id', listed.id).maybeSingle();
  if (error) throw new Error(`could not check that the store is still connected: ${error.message}`);
  return data?.is_active && data.sync_enabled && connectionReadyForSync(data) ? data : null;
}

async function syncInventory(connection, results) {
  const jobId = await startJob(connection, 'inventory_snapshot');
  try {
    const result = await runInventorySnapshot(supabase, connection, { batchId: BATCH_ID });
    await finishJob(jobId, 'success', result);
    // `results` is printed at the end of the run and this repository's logs are
    // public. A company's units and their value stay in its own sync_jobs row.
    const { no_sku_stock: _private, ...printable } = result;
    results.jobs.push(printable);
    record(connection, 'inventory_snapshot', 'success');
    console.log(`[ok] ${connection.shop_domain} inventory_snapshot: ${result.inventory_rows_upserted} rows`);
  } catch (err) {
    await finishJob(jobId, 'error', { error: err.message || String(err) });
    record(connection, 'inventory_snapshot', 'error', err.message || String(err));
    throw err;
  }
}

async function syncConnection(connection) {
  const results = { shop_domain: connection.shop_domain, jobs: [] };
  // A client-credentials connection (the store's own Dev Dashboard app) holds a
  // 24-hour token: mint a fresh one before any request. A no-op for every
  // other connection. A refusal fails THIS store only -- the caller catches it.
  await ensureShopifyAccessToken(supabase, connection, { env: process.env });

  // Before anything runs, say what will not run and why.
  await reportSkippedStages(connection);

  // Order webhooks, so this store's sales move during the day and not only
  // here (20261214100000). Self-healing and off the critical path: Shopify
  // drops a store's subscriptions on reinstall and tells nobody, so this is
  // re-checked weekly, and a failure to register leaves the store exactly
  // where every store was before webhooks existed -- as current as this run.
  const webhooks = await ensureOrderWebhooks(supabase, connection, { env: process.env });
  if (webhooks.registered === false && webhooks.topics) {
    console.log(`[warn] ${connection.shop_domain} order webhooks not registered: ${JSON.stringify(webhooks.topics)}`);
  } else if (webhooks.registered) {
    console.log(`[ok] ${connection.shop_domain} order webhooks registered at ${webhooks.address}`);
  }

  if (stageEnabled('history_import')) {
    const days = HISTORY_DAYS || connection.history_days_default || 90;
    const jobId = await startJob(connection, 'history_import');
    try {
      const result = await runWindowedHistory(supabase, connection, {
        batchId: BATCH_ID,
        historyDays: days,
        chunkDays: HISTORY_CHUNK_DAYS,
      });
      // An operator cancelled it mid-import: not a success (the window plan is
      // unfinished) and not an error (nothing failed). Recording it as
      // `success` would let the next run resume a plan the record calls
      // complete; the reason lives in `result.status`.
      if (result.status === 'cancelled') {
        await finishJob(jobId, 'skipped', result);
        results.jobs.push(result);
        record(connection, 'history_import', 'skipped', 'cancelled by operator');
        console.log(`[cancelled] ${connection.shop_domain} history_import at window ${result.windows_done}/${result.windows_total}`);
      } else {
        await finishJob(jobId, 'success', result);
        results.jobs.push(result);
        record(connection, 'history_import', 'success');
        console.log(`[ok] ${connection.shop_domain} history_import: ${result.sales_rows_total} sales rows`);
        if (result.plan_mismatch) {
          console.log(`[warn] ${connection.shop_domain} history_import resumed a stored ${result.history_days}-day plan; the requested ${result.requested_days} days were NOT applied (pass replan to change the plan)`);
        }
      }
    } catch (err) {
      await finishJob(jobId, 'error', { error: err.message || String(err) });
      record(connection, 'history_import', 'error', err.message || String(err));
      throw err;
    }
  }

  if (stageEnabled('incremental_sales')) {
    const jobId = await startJob(connection, 'incremental_sales');
    try {
      const result = await runIncrementalSales(supabase, connection, {
        batchId: BATCH_ID,
        daysBack: DAYS_BACK,
      });
      if (result.last_order_sync_at) {
        const meta = { ...(connection.meta || {}), last_order_sync_at: result.last_order_sync_at, last_sales_sync_at: result.last_sales_sync_at };
        // Only a run that made the two-day pass moves its own stamp.
        if (result.last_deep_order_sync_at) meta.last_deep_order_sync_at = result.last_deep_order_sync_at;
        const { error: metaErr } = await supabase.from('shopify_connections').update({ meta }).eq('id', connection.id);
        if (metaErr) throw new Error(`meta update failed: ${metaErr.message}`);
        // Without this, connection.meta stays the stale pre-run snapshot for
        // the rest of this function -- the draft_orders_sync block below
        // does its own read-modify-write off connection.meta, so it would
        // silently stomp the last_order_sync_at/last_sales_sync_at written
        // above back to whatever they were before this run even started.
        // That's exactly what happened in production: last_order_sync_at
        // was pinned to 2026-07-22 for weeks (draft_orders_sync always ran
        // after and always won) while sync_jobs.result showed it computing
        // the correct, advancing date every single day -- the write was
        // never failing, it was being overwritten a few lines later. Each
        // day's incremental_sales then re-fetched the same ~3-week-old
        // "touched since" backlog instead of the intended ~2 days, and that
        // compounding backlog is what finally OOM-crashed the flagship
        // store's sync on 2026-08-13.
        connection.meta = meta;
      }
      await finishJob(jobId, 'success', result);
      results.jobs.push(result);
      record(connection, 'incremental_sales', 'success');
      console.log(`[ok] ${connection.shop_domain} incremental_sales: ${result.sales_rows_upserted} rows`);
    } catch (err) {
      await finishJob(jobId, 'error', { error: err.message || String(err) });
      record(connection, 'incremental_sales', 'error', err.message || String(err));
      // Inventory reads Shopify directly, independently of the sales rollup.
      // Keep sales red while taking this store's already-scheduled snapshot.
      results.error = String(err);
      if (stageEnabled('inventory_snapshot')) {
        try {
          await syncInventory(connection, results);
        } catch (inventoryError) {
          results.inventory_error = String(inventoryError);
          console.error(`[error] ${connection.shop_domain} inventory_snapshot: ${inventoryError.message || inventoryError}`);
        }
      }
      return results;
    }
  }

  if (stageEnabled('payouts_sync')) {
    const jobId = await startJob(connection, 'payouts_sync');
    try {
      const result = await runPayoutsSync(supabase, connection, { batchId: BATCH_ID });
      results.jobs.push(result);
      if (result.skipped) {
        await finishStepSkipped(jobId, connection, 'payouts_sync', result);
      } else {
        await finishJob(jobId, 'success', result);
        record(connection, 'payouts_sync', 'success');
        console.log(`[ok] ${connection.shop_domain} payouts_sync: ${result.payouts_upserted} payouts since ${result.since}`);
      }
    } catch (err) {
      // Recorded, not raised. Nothing after this step reads payouts, and
      // raising here abandoned the rest of the run -- collections, draft
      // orders, customers, inventory and the catalog all went unimported
      // because a store could not answer one financial endpoint. The run
      // run still ends non-zero (STEP_ERROR), so the failure is not hidden.
      await finishJob(jobId, 'error', { error: err.message || String(err) });
      record(connection, 'payouts_sync', 'error', err.message || String(err));
      if (storeFailureFailsRun(connection, `${connection.shop_domain} payouts_sync: ${err.message || err}`)) STEP_ERROR = true;
    }
  }

  // Storefront funnel + customer mix from ShopifyQL. Cheap -- two aggregated
  // queries returning one row per day -- and it is what the Week over Week
  // conversion funnel and returning-customer rate read.
  if (stageEnabled('sessions_sync')) {
    const jobId = await startJob(connection, 'sessions_sync');
    try {
      const result = await runSessionsSync(supabase, connection, {
        batchId: BATCH_ID,
        sinceDays: SESSIONS_DAYS,
      });
      results.jobs.push(result);
      if (result.skipped) {
        await finishStepSkipped(jobId, connection, 'sessions_sync', result);
      } else {
        await finishJob(jobId, 'success', result);
        record(connection, 'sessions_sync', 'success');
        console.log(
          `[ok] ${connection.shop_domain} sessions_sync: ${result.sessions_rows_upserted} session days, ` +
          `${result.customer_rows_upserted} customer days, earliest ${result.earliest_day_returned || 'n/a'}`,
        );
      }
    } catch (err) {
      // Analytics is a nice-to-have next to sales and inventory, so this does
      // not throw: a ShopifyQL wobble must not take the nightly's sales sync
      // down with it. On a MANUAL run the recorded outcome still fails the
      // workflow at the end -- see runOutcomeReport. Non-fatal here means
      // "keep going", not "pretend it worked".
      if (!await skippedForRefusal(jobId, connection, 'sessions_sync', err)) {
        await finishJob(jobId, 'error', { error: err.message || String(err) });
        record(connection, 'sessions_sync', 'error', err.message || String(err));
        console.warn(`[warn] ${connection.shop_domain} sessions_sync failed: ${err.message || err}`);
      }
    }
  }

  if (stageEnabled('landing_pages_sync')) {
    const jobId = await startJob(connection, 'landing_pages_sync');
    try {
      const result = await runLandingPagesSync(supabase, connection, {
        batchId: BATCH_ID,
        sinceDays: LANDING_PAGES_DAYS,
        // A 730-day window is ~12 minutes of per-day queries plus whatever
        // backoff it takes. Without this the run looks hung.
        //
        // Built by a factory rather than written inline HERE, on purpose: the
        // inline version referenced `result` -- the very const it was an
        // initializer argument to -- and threw a temporal-dead-zone
        // ReferenceError on the first sweep failure, inside the day loop's
        // try, aborting the rest of the backfill. See sync-reporting.mjs.
        onProgress: landingPagesProgress({ shopDomain: connection.shop_domain }),
      });
      const coverage = landingPagesCoverage(result);

      // A window that did not complete is recorded as an ERROR carrying its
      // real progress, never as a success. The rows it wrote are good and are
      // kept; what is not true is that the backfill happened.
      results.jobs.push(result);
      if (result.complete) {
        await finishJob(jobId, 'success', result);
        record(connection, 'landing_pages_sync', 'success');
        console.log(`[ok] ${connection.shop_domain} landing_pages_sync: ${coverage}`);
      } else if (result.failure?.scope_missing) {
        // Not an incomplete backfill: a window we are not permitted to read
        // at all. Recording it as partial would fail the run forever, since
        // no retry earns the scope.
        {
          const named = result.failure.missing_scopes || [];
          const verdict = classifyPlatformRefusal({ named, granted: connection.scopes_granted });
          await finishStepSkipped(jobId, connection, 'landing_pages_sync', {
            ...result,
            skipped: true,
            reason: verdict.state === 'scope_skipped'
              ? 'shopifyql_scope_not_granted' : 'shopifyql_app_not_approved',
            ...(verdict.missing.length ? { missing: verdict.missing } : {}),
            scopes_named: named,
            detail: `${result.failure.message} (kept ${coverage})`,
          });
        }
      } else {
        await finishJob(jobId, 'error', result);
        record(connection, 'landing_pages_sync', 'partial',
          `kept ${coverage}; stopped at ${result.failure?.day} — ${result.failure?.message}`);
        console.warn(
          `[warn] ${connection.shop_domain} landing_pages_sync INCOMPLETE: kept ${coverage}; ` +
          `stopped at ${result.failure?.day}: ${result.failure?.message}`,
        );
      }
    } catch (err) {
      // Same stance as sessions: analytics must not take down sales sync.
      // runLandingPagesSync catches its own per-day failures, so reaching here
      // means something outside the day loop broke.
      if (!await skippedForRefusal(jobId, connection, 'landing_pages_sync', err)) {
        await finishJob(jobId, 'error', { error: err.message || String(err) });
        record(connection, 'landing_pages_sync', 'error', err.message || String(err));
        console.warn(`[warn] ${connection.shop_domain} landing_pages_sync failed: ${err.message || err}`);
      }
    }
  }

  if (SYNC_MODE === 'incremental' || SYNC_MODE === 'full') {
    // One request, and it is what authorises page-inspect to fetch anything at
    // all. Deliberately NOT wrapped in a sync_jobs row: it needs no job_type
    // CHECK extension, and its own failure is already non-fatal — a shop whose
    // domains we cannot read simply has no inspectable pages, which is the
    // correct outcome rather than an error worth a job record.
    try {
      const result = await runShopDomainsSync(supabase, connection);
      if (result.skipped) {
        console.warn(`[warn] ${connection.shop_domain} shop_domains: ${result.error}`);
      } else if (result.sweep_error) {
        // The upsert succeeding and the sweep failing is the dangerous
        // combination, and it is the one that used to be reported as success:
        // new hosts are authorised while retired ones stay authorised too, so
        // a domain that was sold or transferred keeps its permission to be
        // fetched, indefinitely and invisibly. Never log this as [ok].
        console.warn(
          `[warn] ${connection.shop_domain} shop_domains: hosts written (${result.hosts.join(', ')}) ` +
          `but RETIREMENT FAILED (${result.sweep_error}) — stale domains may still be authorised for page-inspect`,
        );
      } else {
        const retired = (result.hosts_retired || []).length
          ? `, retired ${result.hosts_retired.join(', ')}`
          : '';
        console.log(`[ok] ${connection.shop_domain} shop_domains: ${result.hosts.join(', ')}${retired}`);
      }
    } catch (err) {
      console.warn(`[warn] ${connection.shop_domain} shop_domains failed: ${err.message || err}`);
    }
  }

  if (stageEnabled('collections_sync')) {
    const jobId = await startJob(connection, 'collections_sync');
    try {
      const result = await runCollectionsSync(supabase, connection, { batchId: BATCH_ID });
      await finishJob(jobId, 'success', result);
      results.jobs.push(result);
      record(connection, 'collections_sync', 'success');
      console.log(
        `[ok] ${connection.shop_domain} collections_sync: ${result.collections_seen} collections, ` +
        `${result.memberships_seen} memberships, ${result.pages_fetched} pages` +
        (result.publication_resolved ? '' : ` — publication UNKNOWN (${result.publication_error})`),
      );
    } catch (err) {
      // Same stance as sessions/landing pages: the registry must not take
      // down sales sync. A failed run leaves completed_at null, so nothing
      // downstream will read the partial fetch as a set of deletions.
      await finishJob(jobId, 'error', { error: err.message || String(err) });
      record(connection, 'collections_sync', 'error', err.message || String(err));
      console.warn(`[warn] ${connection.shop_domain} collections_sync failed: ${err.message || err}`);
    }
  }

  if (stageEnabled('discount_codes_sync')) {
    const jobId = await startJob(connection, 'discount_codes_sync');
    try {
      const result = await runDiscountCodesSync(supabase, connection, {
        batchId: BATCH_ID,
        sinceDays: DISCOUNT_CODES_DAYS,
      });
      await finishJob(jobId, 'success', result);
      results.jobs.push(result);
      record(connection, 'discount_codes_sync', 'success');
      console.log(
        `[ok] ${connection.shop_domain} discount_codes_sync: ${result.rows_upserted} rows, ` +
        `${result.distinct_codes} codes`,
      );
    } catch (err) {
      if (!await skippedForRefusal(jobId, connection, 'discount_codes_sync', err)) {
        await finishJob(jobId, 'error', { error: err.message || String(err) });
        record(connection, 'discount_codes_sync', 'error', err.message || String(err));
        console.warn(`[warn] ${connection.shop_domain} discount_codes_sync failed: ${err.message || err}`);
      }
    }
  }

  if (stageEnabled('draft_orders_sync')) {
    const jobId = await startJob(connection, 'draft_orders_sync');
    try {
      const result = await runDraftOrdersSync(supabase, connection, { batchId: BATCH_ID, daysBack: DAYS_BACK });
      if (result.last_draft_order_sync_at) {
        const meta = { ...(connection.meta || {}), last_draft_order_sync_at: result.last_draft_order_sync_at };
        const { error: metaErr } = await supabase.from('shopify_connections').update({ meta }).eq('id', connection.id);
        if (metaErr) throw new Error(`meta update failed: ${metaErr.message}`);
        connection.meta = meta;
      }
      results.jobs.push(result);
      if (result.skipped) {
        await finishStepSkipped(jobId, connection, 'draft_orders_sync', result);
      } else {
        await finishJob(jobId, 'success', result);
        record(connection, 'draft_orders_sync', 'success');
        console.log(`[ok] ${connection.shop_domain} draft_orders_sync: ${result.draft_orders_upserted} drafts`);
      }
    } catch (err) {
      await finishJob(jobId, 'error', { error: err.message || String(err) });
      record(connection, 'draft_orders_sync', 'error', err.message || String(err));
      throw err;
    }
  }

  // Customers: marketing consent as it stands NOW (see
  // 20261124020000_shopify_customer_marketing_consent.sql for why this cannot
  // be read off the orders).
  //
  // Three ways it declines to run, and all three are a RECORDED skip rather
  // than a failure: the store has not granted read_customers, the migration
  // has not been applied yet (code merges, SQL is applied by hand), or
  // sync_jobs' job_type CHECK does not know this job type yet -- which is the
  // same migration. None of them may turn a store's nightly red, because none
  // of them is a fault of this run.
  if (stageEnabled('customers_sync')) {
    let jobId = null;
    try {
      jobId = await startJob(connection, 'customers_sync');
    } catch (err) {
      const message = err.message || String(err);
      if (/job_type_check|violates check constraint/i.test(message)) {
        record(connection, 'customers_sync', 'scope_skipped', 'sync_jobs job_type CHECK has no customers_sync yet (migration 20261124020000 not applied)');
        console.log(`[skip] ${connection.shop_domain} customers_sync: migration 20261124020000 not applied yet`);
      } else {
        throw err;
      }
    }
    if (jobId) {
      try {
        const result = await runCustomersSync(supabase, connection, { batchId: BATCH_ID });
        results.jobs.push(result);
        if (result.skipped) {
          await finishStepSkipped(jobId, connection, 'customers_sync', result);
        } else {
          // Two keys, written together: the continuation of an unfinished
          // walk, and the incremental window, which only moves when a walk
          // FINISHED. Writing one without the other is how a store would
          // either re-walk for ever or step over the rest of a walk.
          {
            const meta = {
              ...(connection.meta || {}),
              customer_walk: result.customer_walk || null,
            };
            if (result.last_customer_sync_at) meta.last_customer_sync_at = result.last_customer_sync_at;
            const { error: metaErr } = await supabase.from('shopify_connections').update({ meta }).eq('id', connection.id);
            if (metaErr) throw new Error(`meta update failed: ${metaErr.message}`);
            connection.meta = meta;
          }
          await finishJob(jobId, 'success', result);
          record(connection, 'customers_sync', 'success');
          console.log(`[ok] ${connection.shop_domain} customers_sync: ${result.customers_upserted} customers in ${result.pages_fetched} page(s)${result.more_available ? ' (page budget reached — the next run continues from this cursor)' : ''}`);
        }
      } catch (err) {
        // A warning, not an exit code. Consent is additive: a store whose
        // customer walk failed still has every order, product and payout this
        // run imported, and the next run resumes from the stored watermark.
        await finishJob(jobId, 'error', { error: err.message || String(err) });
        record(connection, 'customers_sync', 'error', err.message || String(err));
        console.log(`::warning title=Shopify customers sync failed::${connection.shop_domain}: ${err.message || err}`);
      }
    }
  }

  if (stageEnabled('inventory_snapshot')) await syncInventory(connection, results);

  if (stageEnabled('catalog_sync')) {
    const jobId = await startJob(connection, 'catalog_sync');
    try {
      const result = await runCatalogSync(supabase, connection, { batchId: BATCH_ID });
      results.jobs.push(result);
      if (result.skipped) {
        await finishStepSkipped(jobId, connection, 'catalog_sync', result);
      } else {
        await finishJob(jobId, 'success', result);
        record(connection, 'catalog_sync', 'success');
        console.log(`[ok] ${connection.shop_domain} catalog_sync: ${result.products_master_rows_upserted} SKUs`);
      }
    } catch (err) {
      await finishJob(jobId, 'error', { error: err.message || String(err) });
      record(connection, 'catalog_sync', 'error', err.message || String(err));
      throw err;
    }
  }

  return results;
}

/** Report one store's failure, and answer whether it fails the run.
 *
 * A demo workspace's does not. The app-review store's sign-in cannot renew
 * where this runs, and it turned EVERY sync red while all 24 real stores
 * synced, so a real store's failure would have looked like any other day.
 */
function storeFailureFailsRun(connection, message) {
  if (DEMO_COMPANIES.has(connection.company_entity_id)) {
    console.log(`::warning title=Demo workspace store failed::${message}`);
    return false;
  }
  console.error(`[error] ${message}`);
  return true;
}

async function purgeBetterReportsOverlap(companyEntityId) {
  const { data, error } = await supabase.rpc('purge_better_reports_overlap', {
    p_company_entity_id: companyEntityId,
  });
  if (error) throw new Error(`purge_better_reports_overlap failed: ${error.message}`);
  const deleted = data?.[0]?.deleted_rows ?? 0;
  console.log(`[purge] better_reports overlap removed ${deleted} rows for ${companyEntityId}`);
  return deleted;
}

// Copy Shopify consent onto company_customer_profiles in resumable steps,
// until the pass finishes or the time budget runs out. Before migration
// 20261125010000 is applied the step function does not exist; then it falls
// back to the one-statement refresh (fine for small companies).
async function rollupCustomerConsent(companyId, budgetMs) {
  const started = Date.now();
  const totals = { steps: 0, emails: 0, profiles_updated: 0, profiles_cleared: 0, pass_done: false };
  let limit = 2000;
  while (Date.now() - started < budgetMs) {
    const { data, error } = await supabase.rpc('refresh_company_customer_consent_step', { p_company: companyId, p_limit: limit });
    if (error) {
      if (/could not find the function|does not exist/i.test(error.message || '') && totals.steps === 0) {
        const old = await supabase.rpc('refresh_company_customer_consent', { p_company: companyId });
        return old.error ? { error: old.error.message } : { fallback: true, ...(old.data || {}) };
      }
      if (/statement timeout/i.test(error.message || '') && limit > 250) {
        limit = Math.floor(limit / 2);
        continue;
      }
      return { ...totals, error: error.message };
    }
    totals.steps += 1;
    totals.emails += data?.emails || 0;
    totals.profiles_updated += data?.profiles_updated || 0;
    totals.profiles_cleared += data?.profiles_cleared || 0;
    if (data?.pass_done) {
      totals.pass_done = true;
      break;
    }
  }
  return totals;
}

async function main() {
  console.log(`[shopify-sync] mode=${SYNC_MODE} batch=${BATCH_ID} trigger=${PLAN.manual ? 'manual' : 'scheduled'}`);
  // Print the plan up front. A reader of the log should be able to see what
  // this run intends to do before it does any of it, rather than inferring
  // it afterwards from which [ok] lines happen to be present -- which is
  // exactly what could not be done for run #354.
  console.log('[shopify-sync] plan: ' + PLAN.stages
    .map((s) => `${s.jobType}=${s.enabled ? 'run' : (s.contradiction ? 'SKIP(contradictory)' : 'skip')}`)
    .join(' '));
  const contradictions = PLAN.stages.filter((s) => s.contradiction);
  for (const s of contradictions) {
    console.warn(`[warn] contradictory inputs — ${s.skipReason}`);
  }

  const connections = await loadConnections();
  if (!connections.length) {
    console.log('[shopify-sync] no active connections with sync_enabled=true and scopes OK');
    return;
  }

  let hadError = false;
  const allResults = [];

  // A hand dispatch or a run aimed at one company or store was asked for that
  // store, so its failure is the answer. Everywhere else, demo workspaces only
  // warn. If the flag cannot be read, every store counts as real AND the run
  // ends red: the sync still happens, and nobody is excused by a guess.
  if (!PLAN.manual && !ONLY_COMPANY_ID && !ONLY_CONNECTION_ID) {
    const demo = await readDemoCompanies(supabase);
    DEMO_COMPANIES = demo.companies;
    if (demo.error) {
      hadError = true;
      console.error(`[error] demo workspaces could not be read, judging every store: ${demo.error}`);
    }
  }

  for (const listed of connections) {
    console.log(`[shopify-sync] → ${listed.shop_domain}`);
    let connection;
    try {
      connection = await currentConnection(listed);
    } catch (err) {
      if (storeFailureFailsRun(listed, `${listed.shop_domain}: ${err.message || err}`)) hadError = true;
      allResults.push({ shop_domain: listed.shop_domain, error: String(err) });
      continue;
    }
    if (!connection) {
      console.log(`[skip] ${listed.shop_domain}: no longer connected with sync on`);
      allResults.push({ shop_domain: listed.shop_domain, skipped: 'no_longer_connected' });
      continue;
    }
    // Never sync a store whose order facts another company already holds:
    // those tables are keyed without the company, so the upsert would MOVE
    // that company's orders into this one (lib/shopify-tenant-guard.mjs).
    const guard = await orderFactsHeldElsewhere(supabase, connection);
    if (guard.blocked) {
      const msg = `${connection.shop_domain} (company ${connection.company_entity_id}, connection ${connection.id}): not synced -- ${guard.reason}`;
      // A run aimed at this one connection (a first import from the
      // bootstrap queue), any hand dispatch, and a check that could not be
      // made at all (the guard fails closed, so the store did not sync) all
      // fail the run. Only a scheduled run that found a store genuinely held
      // by another company carries on with a warning: that is a standing
      // configuration, not something a red run every night would fix.
      if (ONLY_CONNECTION_ID || PLAN.manual || !guard.heldBy) {
        hadError = true;
        console.error(`[error] ${msg}`);
      } else {
        console.log(`::warning title=Shopify store held by another company::${msg}`);
      }
      allResults.push({ shop_domain: connection.shop_domain, skipped: 'held_by_another_company', reason: guard.reason });
      continue;
    }
    try {
      const result = await syncConnection(connection);
      if (result.error && storeFailureFailsRun(connection, `${connection.shop_domain}: ${result.error}`)) hadError = true;
      allResults.push(result);
    } catch (err) {
      if (storeFailureFailsRun(connection, `${connection.shop_domain}: ${err.message || err}`)) hadError = true;
      allResults.push({ shop_domain: connection.shop_domain, error: String(err) });
    }
  }

  // Affiliate Studio reads matched orders, not raw ones: an order that used an
  // affiliate code shows up only once affiliate_resolve_attributions has
  // matched it and affiliate_accrue_commissions has priced it. Those ran on a
  // nightly job alone, so a code's first sale sat invisible for up to a day
  // and a person had to press "Update commissions" to see it at all. They run
  // HERE too, for the companies this run just synced, so the orders this run
  // imported are matched in the same pass that imported them -- twelve times a
  // day on the light schedule.
  //
  // Short window (CHAINED_LOOKBACK_DAYS), and the nightly 45-day sweep STAYS:
  // refunds and cancellations land weeks after an order and only the long
  // window reverses them.
  //
  // It is a WARNING, not an error: a sales sync that imported every order
  // should not go red because commissions are an hour behind, and the nightly
  // job plus the sync_jobs row each program writes are how a real failure is
  // found. Nothing here moves money -- accrual only writes ledger lines, and
  // payouts stay with a person in Studio.
  if (stageEnabled('incremental_sales') || stageEnabled('history_import')) {
    // Only the companies whose stores actually synced in THIS run: a store
    // that errored or was skipped imported nothing, so resolving its company
    // would spend the window on orders that are not there yet.
    const synced = new Set(allResults.filter((r) => !r.error && !r.skipped).map((r) => r.shop_domain));
    const syncedCompanyIds = [...new Set(connections
      .filter((c) => synced.has(c.shop_domain))
      .map((c) => c.company_entity_id)
      .filter(Boolean))];
    try {
      const affiliate = await runCommissions({
        supabase,
        onlyCompanyIds: syncedCompanyIds,
        lookbackDays: CHAINED_LOOKBACK_DAYS,
        source: 'shopify_sync',
        log: console.log,
      });
      if (affiliate.programs) {
        console.log(`[shopify-sync] affiliate commissions: ${JSON.stringify(affiliate)}`);
      }
      if (affiliate.failed) {
        console.log(`::warning title=Affiliate commissions lagging::${affiliate.failed} affiliate program(s) did not update on this sync; the nightly run is the backstop (see sync_jobs job_type=affiliate_commissions)`);
      }
    } catch (err) {
      console.log(`::warning title=Affiliate commissions lagging::${err.message || err}`);
    }
  }

  // Carry the consent just pulled onto the past-customer lookup, so anything
  // reading company_customer_profiles (the Affiliate Studio badge, reports)
  // sees the same consent as shopify_customers rather than its own copy.
  //
  // A warning, not an error, and only for companies whose customers_sync
  // actually succeeded in this run: the function is additive, the table it
  // reads is the source of truth either way, and the next run repeats it.
  {
    const consentCompanyIds = [...new Set(OUTCOMES
      .filter((o) => o.jobType === 'customers_sync' && o.state === 'success')
      .map((o) => connections.find((c) => c.shop_domain === o.shopDomain)?.company_entity_id)
      .filter(Boolean))];
    // In batches: one statement over a large company's customers is cancelled
    // by the statement timeout. Each step moves a cursor kept in the database,
    // so a pass that runs out of budget resumes on the next run.
    const budgetMs = Number(process.env.SHOPIFY_CONSENT_ROLLUP_BUDGET_MS) || 240000;
    for (const companyId of consentCompanyIds) {
      const result = await rollupCustomerConsent(companyId, budgetMs);
      if (result.error) {
        console.log(`::warning title=Customer consent rollup lagging::${companyId}: ${result.error}`);
      } else {
        console.log(`[shopify-sync] customer consent rollup ${companyId}: ${JSON.stringify(result)}`);
      }
    }
  }

  if (!SKIP_SUMMARY_REFRESH) {
    const companyIds = [...new Set(connections.map((c) => c.company_entity_id).filter(Boolean))];
    for (const companyId of companyIds) {
      try {
        await purgeBetterReportsOverlap(companyId);
      } catch (err) {
        hadError = true;
        console.error(`[error] purge overlap ${companyId}: ${err.message || err}`);
      }
    }

    const { error } = await supabase.rpc('refresh_sales_verification_store_comp_summary');
    if (error) {
      hadError = true;
      console.error(`[error] summary refresh: ${error.message}`);
    }

    const { error: velocityError } = await supabase.rpc('refresh_sales_velocity_mv');
    if (velocityError) {
      hadError = true;
      console.error(`[error] velocity mv refresh: ${velocityError.message}`);
    }

    const { error: rollupError } = await supabase.rpc('refresh_sales_monthly_rollup_mv');
    if (rollupError) {
      hadError = true;
      console.error(`[error] monthly rollup mv refresh: ${rollupError.message}`);
    }

    // Week over Week reads its sales figures from this rollup rather than from
    // sales_by_day directly -- 137k rows against 1.14M. Without the refresh the
    // report silently reports yesterday's numbers, so a failure here is a real
    // error, not a warning.
    const { error: wowRollupError } = await supabase.rpc('refresh_wow_sales_daily_mv');
    if (wowRollupError) {
      hadError = true;
      console.error(`[error] wow sales daily mv refresh: ${wowRollupError.message}`);
    }

    // One canonical title per (company, sku) in products_master itself
    // (20261105080000). products_master is one row per SKU across every store,
    // so the upsert above leaves whichever store synced last -- which is why a
    // product could be called one thing in a report and another in the Catalog
    // tab, the PO builder or the launch-calendar picker, all of which read this
    // column. It runs HERE, after every store in this run has upserted, and
    // before the rollup refresh below so the two agree. A failure is a real
    // error: the stored titles would stay as the last store left them.
    const { data: titlesFixed, error: canonicalTitleError } = await supabase.rpc('apply_canonical_product_titles');
    if (canonicalTitleError) {
      hadError = true;
      console.error(`[error] canonical product titles: ${canonicalTitleError.message}`);
    } else if (titlesFixed) {
      console.log(`canonical product titles: ${titlesFixed} row(s) brought into line`);
    }

    // The product-title rollup. Materialized 20260907120000 because the
    // unbounded reads over it (max(day_date) inside the Top products report,
    // an open-ended date_from on the Logistics tile) had to build the whole
    // 700k-group rollup to answer -- 6.9s before a single displayed row.
    // Without this refresh those tiles report the previous sync's numbers, so
    // a failure here is a real error, not a warning.
    const { error: titleRollupError } = await supabase.rpc('refresh_sales_by_product_title_mv');
    if (titleRollupError) {
      hadError = true;
      console.error(`[error] product title mv refresh: ${titleRollupError.message}`);
    }

    // The retired Sheets sync used to refresh this after its inventory
    // import — with Shopify as the sole inventory source, it happens here.
    if (stageEnabled('inventory_snapshot')) {
      const { error: invMvError } = await supabase.rpc('refresh_inventory_current_mv');
      if (invMvError) {
        hadError = true;
        console.error(`[error] inventory mv refresh: ${invMvError.message}`);
      }
    }

    // Demand coverage is derived from the sales rollup and the inventory
    // snapshot, so it refreshes LAST -- refreshing it before those two would
    // rebuild it from yesterday's numbers and it would be a day stale until
    // the next run. It backs seven Logistics dashboard tiles.
    const { error: coverageMvError } = await supabase.rpc('refresh_demand_coverage_base_mv');
    if (coverageMvError) {
      hadError = true;
      console.error(`[error] demand coverage mv refresh: ${coverageMvError.message}`);
    }
  }

  console.log('[shopify-sync] done', JSON.stringify(allResults, null, 2));

  // The judgement, kept separate from the work.
  //
  // A manual backfill exists FOR a particular stage, so a requested stage
  // that errored, stopped short of its window, or was never run fails the
  // run -- otherwise a green tick says the backfill happened when it did not,
  // and the only remaining way to find out is to query the tables by hand.
  //
  // A scheduled run keeps the existing non-fatal policy: a nightly that
  // synced every sale should not go red because ShopifyQL rate-limited the
  // analytics stage, and a nightly that is routinely red is a nightly nobody
  // reads. sales-freshness-check.yml is the alarm for the feeds that truly
  // cannot lapse.
  const outcome = runOutcomeReport({ manual: PLAN.manual, outcomes: OUTCOMES });
  if (outcome.summary) {
    console.warn(`[shopify-sync] ${outcome.summary}`);
  }
  if (hadError || STEP_ERROR || outcome.exitCode) process.exit(1);
}

main().catch((err) => {
  console.error('[shopify-sync] fatal', err);
  process.exit(1);
});
