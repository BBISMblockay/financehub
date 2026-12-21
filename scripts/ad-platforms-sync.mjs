// scripts/ad-platforms-sync.mjs — nightly GHA orchestrator for marketing KPIs.
// Pulls Google Ads / Meta Ads / TikTok Ads / GA4 daily campaign metrics
// DIRECTLY from each platform's API into marketing_kpis_daily (see
// ad-platforms-sync-core). Replaces the retired Supermetrics path.
//
// Per-connection credentials (OAuth refresh tokens, Meta System User token)
// live on ad_platform_connections rows — same model as shopify_connections.
// The only GHA secrets are Supabase service-role + the shared Google OAuth
// client (GOOGLE_CLIENT_ID/SECRET, needed to redeem refresh tokens) and
// GOOGLE_ADS_DEVELOPER_TOKEN. Google connections are skipped with a notice
// when those envs are absent, so the workflow is safe to schedule before the
// dev-portal setup is finished; Meta/TikTok connections sync regardless.

import { assertMetaBootstrapComplete } from './lib/meta-bootstrap-result.mjs';
import { createClient } from '@supabase/supabase-js';
import { withAdSyncLease } from './lib/ad-sync-lease.mjs';
import { clientSideReason, makeFinishJob, runConnections } from './lib/ad-sync-client-errors.mjs';
import { runConnectionSync, runMetaAdLevelSync, runMetaOrganicSync, fetchMetaJsonOrThrow, syncOutcome, saveRefreshedToken, META_API_VERSION } from './lib/ad-platforms-sync-core.mjs';
import { archiveCreativeImages, scrubError } from './lib/creative-image-archive.mjs';
import { runSearchConsoleSync, SEARCH_CONSOLE_JOB_TYPE } from './lib/search-console-sync-core.mjs';
import { planMetaHistory, metaHistoryComplete, metaAfterHistory, metaAdLevelDaysBack } from './lib/meta-history-backfill.mjs';
import { createProgressReporter } from './lib/sync-progress.mjs';
import { STAGE_EXIT_DEFERRED, STAGE_EXIT_NOTHING_TO_DO } from './lib/stage-exit-codes.mjs';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const GOOGLE_ENV = {
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || '',
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET || '',
  GOOGLE_ADS_DEVELOPER_TOKEN: process.env.GOOGLE_ADS_DEVELOPER_TOKEN || '',
};

// Amazon's Login-with-Amazon client, which mints the hour-long access token
// every Amazon Ads request needs. Separate from Google's because the two are
// unrelated credentials; both are handed to runConnectionSync together, which
// reads only the ones its platform uses.
const AMAZON_ENV = {
  AMAZON_ADS_CLIENT_ID: process.env.AMAZON_ADS_CLIENT_ID || '',
  AMAZON_ADS_CLIENT_SECRET: process.env.AMAZON_ADS_CLIENT_SECRET || '',
};
// Snapchat's OAuth client, which mints the hour-long Marketing API access
// token from the refresh token stored on each connection. Without it a
// snapchat_ads connection is SKIPPED rather than failed, the same rule the
// Google and Amazon clients follow below.
const SNAPCHAT_ENV = {
  SNAPCHAT_CLIENT_ID: process.env.SNAPCHAT_CLIENT_ID || '',
  SNAPCHAT_CLIENT_SECRET: process.env.SNAPCHAT_CLIENT_SECRET || '',
};
const SYNC_ENV = { ...GOOGLE_ENV, ...AMAZON_ENV, ...SNAPCHAT_ENV };

const ONLY_COMPANY_ID = process.env.ADS_ONLY_COMPANY_ID || '';
const ONLY_PLATFORM = (process.env.ADS_ONLY_PLATFORM || '').toLowerCase();
const ONLY_CONNECTION_ID = process.env.ADS_ONLY_CONNECTION_ID || '';
const BOOTSTRAP_STRICT = process.env.ADS_BOOTSTRAP_STRICT === 'true';
const DAYS_BACK = process.env.ADS_DAYS_BACK ? Number(process.env.ADS_DAYS_BACK) : null;
// Instagram history is walked post-by-post, not by date window, so it needs
// its own knob -- ADS_DAYS_BACK has no effect on it. Each post costs an extra
// insights request, hence opt-in rather than a raised default.
const IG_POST_LIMIT = process.env.ADS_IG_POST_LIMIT ? Number(process.env.ADS_IG_POST_LIMIT) : null;
// Facebook Page posts are walked the same way and for the same reason: the
// Page's own published content has no date window on this edge, and Meta caps
// the per-request limit at 100. 25 is enough for the recent-posts card.
const FB_POST_LIMIT = process.env.ADS_FB_POST_LIMIT ? Number(process.env.ADS_FB_POST_LIMIT) : null;
// The hourly refresh exists to keep SPEND current. Organic is the expensive
// half -- one insights request per Instagram post, 50 by default -- and post
// engagement does not need hourly resolution, so the hourly cron skips it and
// the nightly still does it in full.
const SKIP_ORGANIC = String(process.env.ADS_SKIP_ORGANIC || '').toLowerCase() === 'true';
// Search Console data is FINAL two days back and does not move within a
// day, so the 2-hourly spend refresh skips it -- the nightly and the
// catch-up still run it in full. Same shape as SKIP_ORGANIC, its own flag
// because the two are different decisions.
const SKIP_SEARCH_CONSOLE = String(process.env.ADS_SKIP_SEARCH_CONSOLE || '').toLowerCase() === 'true';

const BATCH_ID =
  process.env.ADS_SYNC_BATCH_ID ||
  `ad-platforms-${new Date().toISOString().replace(/[:.]/g, '-')}`;

// Sentinel for "skipped on purpose", so the existing non-fatal catch around
// the organic sync can tell it apart from a real failure.
class SkipOrganic extends Error {}

const JOB_TYPES = {
  google_ads: 'google_ads_kpis',
  meta_ads: 'meta_ads_kpis',
  tiktok_ads: 'tiktok_ads_kpis',
  amazon_ads: 'amazon_ads_kpis',
  snapchat_ads: 'snapchat_ads_kpis',
  ga4: 'ga4_kpis',
  search_console: SEARCH_CONSOLE_JOB_TYPE,
};

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function googleEnvReady() {
  return GOOGLE_ENV.GOOGLE_CLIENT_ID && GOOGLE_ENV.GOOGLE_CLIENT_SECRET;
}

function amazonEnvReady() {
  return AMAZON_ENV.AMAZON_ADS_CLIENT_ID && AMAZON_ENV.AMAZON_ADS_CLIENT_SECRET;
}

function snapchatEnvReady() {
  return SNAPCHAT_ENV.SNAPCHAT_CLIENT_ID && SNAPCHAT_ENV.SNAPCHAT_CLIENT_SECRET;
}

async function startJob(connection) {
  const { data, error } = await supabase
    .from('sync_jobs')
    .insert({
      company_entity_id: connection.company_entity_id,
      job_type: JOB_TYPES[connection.platform],
      status: 'running',
      started_at: new Date().toISOString(),
    })
    .select('id')
    .single();
  if (error) throw new Error(`sync_jobs insert failed: ${error.message}`);
  return data.id;
}

// Throws when the sync_jobs write fails -- see lib/ad-sync-client-errors.mjs.
const finishJob = makeFinishJob(supabase);

// First-connect progress. A no-op in a scheduled run: without the bootstrap
// env vars createProgressReporter returns a reporter that writes nothing, so
// the nightly path is unchanged.
const progress = createProgressReporter({ db: supabase });

/** The steps this connection's sync will actually perform, in order.
 *
 * These are the real steps below -- not a guess and not a fixed number for
 * every platform: only Meta has an ad-level pass, and only Meta has an
 * organic pass, which ADS_SKIP_ORGANIC can remove. Reporting four steps for
 * a platform that performs one is the kind of invented progress this exists
 * to avoid, so the list is built from the same conditions the code branches
 * on.
 */
function plannedSteps(connection) {
  if (connection.platform === 'search_console') return ['search performance'];
  if (connection.platform !== 'meta_ads') return ['daily performance'];
  return ['campaign performance', 'ad and creative performance', ...(SKIP_ORGANIC ? [] : ['organic posts'])];
}

async function loadConnections() {
  let q = supabase
    .from('ad_platform_connections')
    .select('*')
    .eq('is_active', true)
    .eq('sync_enabled', true);
  if (ONLY_COMPANY_ID) q = q.eq('company_entity_id', ONLY_COMPANY_ID);
  if (ONLY_PLATFORM) q = q.eq('platform', ONLY_PLATFORM);
  if (ONLY_CONNECTION_ID) q = q.eq('id', ONLY_CONNECTION_ID);
  const { data, error } = await q.order('platform').order('display_name');
  if (error) throw new Error(`ad_platform_connections load failed: ${error.message}`);
  return data || [];
}

async function syncConnection(connection) {
  const label = `${connection.display_name || connection.id} (${connection.platform})`;

  if (connection.platform === 'search_console' && SKIP_SEARCH_CONSOLE) {
    console.log(`[skip] ${label}: ADS_SKIP_SEARCH_CONSOLE — final data moves daily, not hourly`);
    return { connection: label, skipped: 'ADS_SKIP_SEARCH_CONSOLE' };
  }

  const needsGoogle = connection.platform === 'google_ads' || connection.platform === 'ga4'
    || connection.platform === 'search_console';
  if (needsGoogle && !googleEnvReady()) {
    console.log(`[skip] ${label}: GOOGLE_CLIENT_ID/SECRET not set — add the repo secrets to activate`);
    return { connection: label, skipped: 'google_env_missing' };
  }

  // Same shape as the Google guard above: without the LwA client there is
  // nothing to refresh the token with, and a skip says so where a failure
  // would read as Amazon refusing the account.
  if (connection.platform === 'amazon_ads' && !amazonEnvReady()) {
    console.log(`[skip] ${label}: AMAZON_ADS_CLIENT_ID/SECRET not set — add the repo secrets to activate`);
    return { connection: label, skipped: 'amazon_env_missing' };
  }

  // Same shape again: Snap's access token lasts an hour and is minted per run,
  // so without the OAuth client there is nothing to mint it with.
  if (connection.platform === 'snapchat_ads' && !snapchatEnvReady()) {
    console.log(`[skip] ${label}: SNAPCHAT_CLIENT_ID/SECRET not set — add the repo secrets to activate`);
    return { connection: label, skipped: 'snapchat_env_missing' };
  }

  const jobId = await startJob(connection);

  // Search Console shares the OAuth client and the connection row with the
  // other Google platforms but is NOT a marketing_kpis_daily feed: its grain
  // is site/page/query per day, so it has its own tables and its own sync
  // (search-console-sync-core), branched here before runConnectionSync, which
  // knows only the campaign-grain platforms.
  if (connection.platform === 'search_console') {
    try {
      await progress.report({ done: 0, total: 1, unit: 'steps', note: 'search performance' }, { force: true });
      const result = await runSearchConsoleSync(supabase, GOOGLE_ENV, connection, {
        batchId: BATCH_ID,
        daysBackOverride: DAYS_BACK,
        onTokenRefresh: async (accessToken, expiresAt) => {
          await supabase
            .from('ad_platform_connections')
            .update({ access_token: accessToken, token_expires_at: expiresAt, updated_at: new Date().toISOString() })
            .eq('id', connection.id);
        },
      });
      // client_side_block cleared for the same reason as the campaign path
      // below: a connection that just synced is not blocked.
      const meta = {
        ...(connection.meta || {}),
        last_sync_at: result.synced_at,
        // Search Console's grain is site/page/query, not campaign, so its
        // "wrote nothing" is the sum of its row counts -- but it is the same
        // silent zero, and leaving it out would have made the stamp
        // platform-agnostic everywhere except the one path that does not
        // share runConnectionSync.
        //
        // SITE rows are counted too, and they are the ones that decide it: a
        // day with a site total and no page or query rows is a day Google
        // attributed nothing to any page or query -- a measured fact, which
        // search-console-sync-core documents -- so summing only the detail
        // cuts would stamp a permanent false "imported nothing" on a property
        // whose attribution happens to be zero.
        last_sync: syncOutcome({
          at: result.synced_at,
          ok: true,
          rowsWritten: (result.site_rows_upserted || 0)
            + (result.page_rows_upserted || 0)
            + (result.query_rows_upserted || 0),
        }),
        client_side_block: null,
      };
      await supabase
        .from('ad_platform_connections')
        .update({ meta, updated_at: new Date().toISOString() })
        .eq('id', connection.id);
      await finishJob(jobId, 'success', result);
      await progress.report({
        done: 1, total: 1, unit: 'steps',
        note: `${((result.page_rows_upserted || 0) + (result.query_rows_upserted || 0)).toLocaleString('en-US')} search rows imported`,
      }, { force: true });
      const pct = (v) => (v == null ? 'n/a' : `${(v * 100).toFixed(1)}%`);
      console.log(`[ok] ${label}: ${result.days_with_data} days (${result.window.startDate}..${result.window.endDate}) — `
        + `${result.page_rows_upserted} page rows, ${result.query_rows_upserted} query rows; `
        + `query cut attributes ${pct(result.query_attributed_click_share)} of clicks`
        + (result.stale_rows_removed
          ? `; stale rows retired: ${result.stale_rows_removed.page} page, ${result.stale_rows_removed.query} query`
            + (result.stale_rows_removed.skipped ? ` (${result.stale_rows_removed.skipped})` : '')
          : '')
        + (result.superseded_days ? `; LOST to a newer overlapping run on ${result.superseded_days} day(s) (their rows stand)` : '')
        + (result.truncated.page || result.truncated.query ? ' [TRUNCATED — window too wide for one call]' : ''));
      return { connection: label, ...result };
    } catch (err) {
      const message = err?.message || String(err);
      // Same stamp as the main path: the page must be able to say this
      // connection's last attempt failed, whichever path ran it.
      await supabase.from('ad_platform_connections').update({
        meta: {
          ...(connection.meta || {}),
          last_sync: syncOutcome({
            at: new Date().toISOString(), ok: false, error: message,
            clientBlock: clientSideReason(message),
          }),
        },
        updated_at: new Date().toISOString(),
      }).eq('id', connection.id);
      await finishJob(jobId, 'error', { error: message });
      console.error(`[error] ${label}: ${message}`);
      throw err;
    }
  }

  // A new Meta connection's first full run imports two years (meta-history-backfill.mjs).
  const history = planMetaHistory(connection, { skipOrganic: SKIP_ORGANIC, daysBack: DAYS_BACK });
  // The durable bootstrap owns its retry budget. Its explicit history stage
  // remains a history attempt even after the legacy nightly flag gave up.
  if (BOOTSTRAP_STRICT && connection.platform === 'meta_ads' && !SKIP_ORGANIC) history.backfill = true;
  const runDaysBack = history.daysBack;
  if (history.backfill) console.log(`[ok] ${label}: importing ${runDaysBack} days of history (new connection)`);

  const steps = plannedSteps(connection);
  let stepsDone = 0;
  const reportStep = (note, opts) => progress.report(
    { done: stepsDone, total: steps.length, unit: 'steps', note }, opts,
  );
  await reportStep(steps[0], { force: true });

  try {
    const result = await runConnectionSync(supabase, SYNC_ENV, connection, {
      batchId: BATCH_ID,
      daysBackOverride: runDaysBack,
      // The third argument is Snapchat's ROTATED refresh token. Snap may
      // replace it on a refresh, and the old one is then not guaranteed to
      // work -- so it is written when present and the stored one is left
      // alone when it is not. Never overwrite it with a null: that would
      // destroy the only durable credential the connection has and the next
      // run would ask the customer to reconnect for no reason.
      onTokenRefresh: (accessToken, expiresAt, rotatedRefreshToken = null) =>
        saveRefreshedToken(supabase, connection.id, { accessToken, expiresAt, rotatedRefreshToken }),
      // Snapchat only: the ad account's timezone, when the fetcher had to ask
      // Snap for it because the row carried none. Written once, so the next
      // run aligns its day boundaries without the extra lookup.
      onTimezoneResolved: async (timeZone) => {
        await supabase
          .from('ad_platform_connections')
          .update({ snapchat_timezone: timeZone, updated_at: new Date().toISOString() })
          .eq('id', connection.id);
      },
    });

    // The campaign-grain step has landed, whatever follows it.
    stepsDone = 1;
    await reportStep(
      `${(result.kpi_rows_upserted || 0).toLocaleString('en-US')} daily rows imported`,
      { force: true },
    );

    // Meta additionally gets ad-level performance + creative metadata for the
    // creative report. Failures here are logged but never fail the
    // campaign-level KPI sync above.
    if (connection.platform === 'meta_ads') {
      try {
        // The ad grain costs one Meta request PER DAY, so a first-connect
        // import takes its own (shallower) window; see
        // META_AD_LEVEL_HISTORY_DAYS. Any other run, including an explicit
        // days_back dispatch on an established connection, is untouched.
        const adResult = await runMetaAdLevelSync(supabase, connection, {
          batchId: BATCH_ID,
          daysBackOverride: metaAdLevelDaysBack({ backfill: history.backfill, daysBack: runDaysBack }),
        });
        result.ad_level = adResult;
        console.log(`[ok] ${label}: ad-level ${adResult.ad_rows_upserted} rows, ${adResult.creatives_upserted} creatives`);
        // Product grain rides inside runMetaAdLevelSync and is fail-soft
        // there, so it reports itself: silence would read as "no catalog ads"
        // when it could equally be a refusal.
        console.log(adResult.product_error
          ? `[warn] ${label}: product-level spend skipped: ${adResult.product_error}`
          : `[ok] ${label}: product-level ${adResult.product_rows_upserted} rows from ${adResult.product_rows_fetched} fetched`);
        // Keep a copy of each image: thumbnail_url expires about four days
        // after it is fetched. Its own try, so a storage failure never marks
        // the ad-level rows above as failed.
        let im;
        try {
          im = await archiveCreativeImages(supabase, connection, {
            adIds: adResult.creative_ad_ids || [],
            apiVersion: META_API_VERSION,
            graphGet: (url, lbl) => fetchMetaJsonOrThrow(url, {}, lbl),
          });
        } catch (err) {
          im = { error: scrubError(err) };
        }
        adResult.images = im;
        delete adResult.creative_ad_ids;
        console.log(im.error
          ? `[warn] ${label}: creative images not archived: ${im.error}`
          : `[ok] ${label}: creative images archived ${im.archived ?? 0}, failed ${im.failed ?? 0}, already stored ${im.already ?? 0}, backing off ${im.skipped ?? 0}`
            + (im.errors?.length ? ` -- first error: ${im.errors[0].error}` : ''));
      } catch (err) {
        result.ad_level = { error: String(err?.message || err) };
        console.error(`[warn] ${label}: ad-level sync failed: ${result.ad_level.error}`);
      }
      // Counted whether it succeeded or not: the step is over, and the
      // outcome is recorded on the job's own row rather than in a bar.
      stepsDone = 2;
      await reportStep(steps[2] || 'ad and creative performance', { force: true });

      // Organic Instagram/Facebook — no-ops cleanly until
      // instagram_business_account_id/facebook_page_id are set on the
      // connection (needs new Meta permissions marketing hasn't granted
      // yet). Same non-fatal wrapping as ad-level above.
      try {
        if (SKIP_ORGANIC) {
          result.organic = { skipped: 'ADS_SKIP_ORGANIC' };
          throw new SkipOrganic();
        }
        const organicResult = await runMetaOrganicSync(supabase, connection, {
          daysBackOverride: runDaysBack, igPostLimit: IG_POST_LIMIT, pagePostLimit: FB_POST_LIMIT,
        });
        result.organic = organicResult;
        if (organicResult.configured) {
          console.log(`[ok] ${label}: organic ${organicResult.media_upserted} posts, ${organicResult.page_days_upserted} page-days, ${organicResult.page_posts_upserted} page posts, ${organicResult.ig_account_days_upserted} ig account-days`);
          // A fetch that stops exactly on the cap means there is more history
          // behind it -- say so, rather than letting a truncated walk look complete.
          if (IG_POST_LIMIT && organicResult.media_fetched >= IG_POST_LIMIT) {
            console.log(`[note] ${label}: Instagram stopped at the ${IG_POST_LIMIT}-post cap — raise ig_post_limit for more history`);
          }
        }
      } catch (err) {
        // A deliberate skip is not a failure and must not be logged as one.
        if (!(err instanceof SkipOrganic)) {
          result.organic = { error: String(err?.message || err) };
          console.error(`[warn] ${label}: organic sync failed: ${result.organic.error}`);
        }
      }
      stepsDone = steps.length;
      await reportStep('every step finished', { force: true });
    }

    if (BOOTSTRAP_STRICT && connection.platform === 'meta_ads') {
      assertMetaBootstrapComplete(result, { skipOrganic: SKIP_ORGANIC });
    }

    const meta = {
      ...metaAfterHistory(connection.meta, {
        backfill: history.backfill, succeeded: metaHistoryComplete(result), at: result.synced_at,
      }),
      last_sync_at: result.synced_at,
      // What the page shows. last_sync_at alone cannot say a run FAILED, and
      // a failed nightly sync was otherwise invisible to the customer.
      // `warning` is how a PARTIAL import stays visible: Amazon reports an ad
      // product it could not read, Snapchat an account whose conversion
      // metrics it refuses. Both still write real spend, so the run IS a
      // success -- and without this the only record of what is missing from
      // those numbers is a log line nobody reads.
      last_sync: syncOutcome({
        at: result.synced_at, ok: true, warning: result.warning || null,
        // So a nightly that wrote nothing is on the card too, not only in the
        // manual Sync now's toast.
        rowsWritten: result.kpi_rows_upserted,
      }),
      // A connection that just synced is not blocked, whatever it was last
      // run. Cleared here rather than on reconnect so recovery needs no
      // action at all -- and so the freshness alarm can never be quietened
      // by a block stamp left behind by a failure that has since healed.
      client_side_block: null,
    };
    if (history.backfill) {
      result.history_import = { days: runDaysBack, complete: metaHistoryComplete(result) };
      console.log(`[${result.history_import.complete ? 'ok' : 'warn'}] ${label}: history import ${result.history_import.complete ? 'complete' : 'incomplete, will retry'}`);
    }
    await supabase
      .from('ad_platform_connections')
      .update({ meta, updated_at: new Date().toISOString() })
      .eq('id', connection.id);

    await finishJob(jobId, 'success', result);
    console.log(`[ok] ${label}: ${result.kpi_rows_upserted} rows (${result.window.startDate}..${result.window.endDate})`);
    return { connection: label, ...result };
  } catch (err) {
    const message = err?.message || String(err);
    // Stamp a failure the CLIENT owns (their account disabled, access
    // revoked) so the independent freshness alarm can tell this feed's lag
    // apart from a sync that never ran -- lib/freshness-quiet.mjs reads it,
    // and without it one dead client account holds a second workflow red
    // forever. The 'error' sync_jobs row below stays the audit record; this
    // is the durable CURRENT state, and it carries `at` so a connection that
    // stops being attempted at all goes back to STALE on its own.
    //
    // Every failure writes it, UNCONDITIONALLY, not only a client-side one:
    // the stamp says what the LAST attempt was, so a SILO-side failure must
    // CLEAR an earlier block. Without that, a connection blocked at 23:00
    // whose next attempt dies on a 500 keeps "blocked" as its newest durable
    // outcome, and the freshness alarm excuses a SILO outage for the rest of
    // the Pacific day (review cycle 1, #957).
    //
    // Unconditionally rather than "only when this run saw a block", because
    // `connection.meta` is the snapshot loaded at run START and the scheduled,
    // 2-hourly, heal and manual runs can overlap: two runs can both load no
    // block, one record a client block, and the other then fail on a 500 and
    // skip the write on a stale snapshot, leaving the block standing as
    // current (review cycle 2). The write costs one update per FAILING
    // connection, which is rare by construction.
    //
    // It is still last-writer-wins between overlapping runs rather than a
    // serialized read-modify-write: both writers are recording an attempt
    // that just happened, so the later write is the newer truth. Making it
    // strictly serial needs a jsonb patch server-side, which is more
    // machinery than this invariant is worth today.
    const block = clientSideReason(message);
    // A failed import still counts as an attempt, so a connection that can
    // never succeed stops re-pulling a year. Best-effort: the job error is
    // what matters, and the next run reads the flag again either way. A
    // lost block stamp leaves the freshness alarm red, which is the safe
    // direction, so it must not turn a client-side failure into a SILO one.
    const failedMeta = history.backfill
      ? metaAfterHistory(connection.meta, { backfill: true, succeeded: false, at: new Date().toISOString() })
      : { ...(connection.meta || {}) };
    failedMeta.client_side_block = block ? { reason: block, at: new Date().toISOString() } : null;
    // The customer-facing half of the same fact: client_side_block is read by
    // the freshness alarm, last_sync is what Integrations renders. Written in
    // the same update so the two can never disagree about this attempt.
    failedMeta.last_sync = syncOutcome({
      at: new Date().toISOString(), ok: false, error: message, clientBlock: block,
    });
    const { error: metaError } = await supabase
      .from('ad_platform_connections')
      .update({ meta: failedMeta, updated_at: new Date().toISOString() })
      .eq('id', connection.id);
    if (metaError) console.error(`[warn] ${label}: could not record the failure on the connection: ${metaError.message}`);
    await finishJob(jobId, 'error', { error: message });
    console.error(`[error] ${label}: ${message}`);
    throw err;
  }
}

async function main() {
  console.log(`[ad-platforms-sync] batch=${BATCH_ID}${ONLY_PLATFORM ? ` platform=${ONLY_PLATFORM}` : ''}${DAYS_BACK ? ` days_back=${DAYS_BACK}` : ''}`);

  const connections = await loadConnections();
  if (!connections.length) {
    console.log('[ad-platforms-sync] no active connections with sync_enabled=true');
    if (BOOTSTRAP_STRICT) throw new Error('Initial import connection is no longer eligible');
    return;
  }

  // A failure only the client can fix (their account disabled, access
  // revoked) is recorded and reported but does not fail the run -- see
  // lib/ad-sync-client-errors.mjs. Anything else is SILO's and does.
  const label = (c) => `${c.display_name || c.id} (${c.platform})`;
  const { hadError, clientSide, results: allResults } = await runConnections(connections, async (connection) => {
    console.log(`[ad-platforms-sync] → ${label(connection)}`);
    if (connection.platform !== 'meta_ads') return syncConnection(connection);
    const leased = await withAdSyncLease({
      db: supabase, connection, run: async () => {
        const { data: fresh, error } = await supabase.from('ad_platform_connections')
          .select('*').eq('id', connection.id).eq('company_entity_id', connection.company_entity_id).maybeSingle();
        if (error || !fresh) throw new Error('Could not reload leased ad connection');
        if (fresh.is_active !== true || fresh.sync_enabled !== true) {
          throw new Error('Leased ad connection is no longer active and sync-enabled');
        }
        return syncConnection(fresh);
      },
      // No stale runner may continue provider/database writes after losing ownership.
      onLost: (err) => { console.error(err.message); process.exit(1); },
    });
    return leased;
  }, label);

  // Contention is not a failed provider attempt. The bootstrap runner defers it.
  if (BOOTSTRAP_STRICT && allResults.some((r) => r?.skipped === 'sync_already_running')) process.exit(STAGE_EXIT_DEFERRED);

  // A TARGETED run (one connection, which is how the first-connect drainer
  // dispatches this script) that skipped that connection imported nothing,
  // and must not exit 0: the drainer would record the stage done and the
  // Integrations page would report a completed first sync over an empty
  // table. That is exactly what happened to Amazon on 2026-12-04, with
  // AMAZON_ADS_CLIENT_ID/SECRET absent from the workflow environment.
  // A nightly is untouched -- it has no ONLY_CONNECTION_ID, and a skip of one
  // connection among many is not the run's outcome.
  if (ONLY_CONNECTION_ID && allResults.length && allResults.every((r) => r?.skipped)) {
    const reasons = [...new Set(allResults.map((r) => r.skipped))].join(', ');
    console.error(`[ad-platforms-sync] nothing imported: every selected connection was skipped (${reasons})`);
    process.exit(STAGE_EXIT_NOTHING_TO_DO);
  }

  // The keyword-candidate rollup (search_console_query_rollup_mv,
  // 20260926150000) is what /v2/seo-keywords.html reads instead of the
  // 405k-row query table at click time. Refresh it once after every run that
  // touched a Search Console connection -- including a failed one, since the
  // rows that did land are what the rollup should describe. A refresh failure
  // is logged and does not fail the sync: the ingestion is the deliverable,
  // and a stale rollup names its own window.
  const touchedSearchConsole = connections.some((c) => c.platform === 'search_console') && !SKIP_SEARCH_CONSOLE;
  if (touchedSearchConsole) {
    const { error: rollupError } = await supabase.rpc('refresh_search_console_query_rollup_mv');
    if (rollupError) console.error(`[ad-platforms-sync] search_console_query_rollup_mv refresh failed: ${rollupError.message}`);
    else console.log('[ad-platforms-sync] search_console_query_rollup_mv refreshed');
    // And the top-N cache the SEO overview page reads (20261208080000). It has
    // to be warmed HERE, as the service role: `authenticated` has an 8s
    // statement_timeout, the 365-day aggregate is 12.9s at the 200 rows the
    // cache stores, and a `set statement_timeout` inside a function does not
    // raise the limit (20260915000000). Same failure policy as the rollup: the
    // ingestion is the deliverable, and an unwarmed window still answers --
    // slowly -- from the live aggregate.
    const { data: warmed, error: warmError } = await supabase.rpc('search_console_top_warm_all');
    if (warmError) console.error(`[ad-platforms-sync] search_console_top_warm_all failed: ${warmError.message}`);
    else console.log(`[ad-platforms-sync] search_console top-N cache warmed: ${warmed} keys`);
  }

  console.log('[ad-platforms-sync] done', JSON.stringify(allResults, null, 2));
  for (const { connection, reason } of clientSide) {
    const msg = `${connection.display_name || connection.id} (${connection.platform}, company ${connection.company_entity_id}, connection ${connection.id}): ${reason}`;
    console.log(`::warning title=Client-side ad connection problem::${msg}`);
    console.error(`[client-side] ${msg} -- not a SILO failure; the client must fix or disconnect it`);
  }
  // A customer-fixable error still means this initial import is unfinished.
  if (hadError || (BOOTSTRAP_STRICT && clientSide.length)) process.exit(1);
}

main().catch((err) => {
  console.error('[ad-platforms-sync] fatal', err);
  process.exit(1);
});
