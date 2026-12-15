// ad-platform-sync-run -- "Sync now" for ONE Google Ads, GA4, Meta Ads or
// TikTok Ads connection, from /v2/integrations.html.
//
// Until this existed, Google data reached SILO only through the scheduled
// ad-platforms-sync workflow, so connecting an account and seeing its numbers
// were hours apart. This runs the SAME code the nightly runs --
// runConnectionSync from scripts/lib/ad-platforms-sync-core.mjs, copied
// verbatim into ./lib and pinned there by scripts/tests/ad-platform-sync-run.test.mjs
// -- so a manual sync writes exactly the rows the nightly would, upserted on
// the same identity hash. Overlapping with the nightly is therefore harmless.
//
// Read-only against Google: googleAds:search and GA4 runReport. Nothing is
// ever written to the user's Google account.
//
// Meta (2026-10-06): the daily CAMPAIGN totals only (marketing_kpis_daily,
// read-only Graph insights). Ad-level rows, creative images and Page posts
// stay nightly -- ad-level fetches one request per day per page and the image
// archive downloads files, neither of which fits an interactive request. The
// response says so, so "synced" is never read as "everything synced".
//
// Authorization is the page's own: the connection must be readable through
// the CALLER's RLS, and ad_platform_connections' select policy is
// `company_entity_id = active_company_id() AND is_admin_user()` -- an active
// admin of the company that owns the row. The token columns are then read
// with the service role, exactly as test-ad-platform-connection does.
//
// Search Console is deliberately not offered: its sync fills three tables
// page by page and refreshes a materialized view, which does not fit an
// interactive request. It stays nightly.
//
// Amazon Ads is not offered either, and for a harder reason than preference:
// Amazon has no synchronous campaign report. Every figure comes from an
// ASYNCHRONOUS report that is requested, built by Amazon over roughly two to
// ten minutes, then downloaded -- so a Sync now button could only ever time
// out against this function's 150s gateway limit while the report was still
// building. A new Amazon connection is not left waiting for the nightly
// because of it: choosing the profile queues the first-connect bootstrap,
// which runs in Actions with no such limit (chooseAccount in
// v2/integrations.html passes no `kick` for a platform outside
// SYNC_NOW_PLATFORMS). Offering the button and having it fail would be worse
// than not offering it.

export const SYNC_RUN_PLATFORMS = ['google_ads', 'ga4', 'meta_ads', 'tiktok_ads', 'snapchat_ads'];
export const JOB_TYPES = {
  google_ads: 'google_ads_kpis', ga4: 'ga4_kpis', meta_ads: 'meta_ads_kpis', tiktok_ads: 'tiktok_ads_kpis',
  snapchat_ads: 'snapchat_ads_kpis',
};
const ACCOUNT_FIELD = {
  google_ads: 'google_customer_id', ga4: 'ga4_property_id', meta_ads: 'meta_ad_account_id',
  tiktok_ads: 'tiktok_advertiser_id', snapchat_ads: 'snapchat_ad_account_id',
};
const ACCOUNT_NOUN = {
  google_ads: 'Google Ads account', ga4: 'GA4 property', meta_ads: 'Meta ad account',
  tiktok_ads: 'TikTok advertiser', snapchat_ads: 'Snapchat ad account',
};
const GOOGLE_PLATFORMS = ['google_ads', 'ga4'];

/** Meta's Graph API addresses an ad account as act_<id>; the sync core uses
 * the stored value verbatim, and Integrations accepts it typed either way. */
export function metaAccountId(value) {
  const v = String(value || '').trim();
  return !v || v.startsWith('act_') ? v : `act_${v}`;
}

// The request must finish inside the gateway's 150s. The nightly default is
// 30 days; a connection configured wider is clamped rather than refused, and
// the response names the window actually synced.
export const DEFAULT_DAYS_BACK = 30;
export const MAX_DAYS_BACK = 90;

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

/** Can this connection be synced now, and over how many days? Pure. */
export function planSyncRun(conn) {
  if (!conn) return { ok: false, status: 404, error: 'Connection not found' };
  if (!SYNC_RUN_PLATFORMS.includes(conn.platform)) {
    return { ok: false, status: 400, error: 'Sync now is available for Google Ads, GA4, Meta Ads, TikTok Ads and Snapchat Ads connections' };
  }
  if (conn.is_active !== true) return { ok: false, status: 409, error: 'This connection is inactive' };
  if (GOOGLE_PLATFORMS.includes(conn.platform) && !conn.refresh_token) {
    return { ok: false, status: 409, error: 'No Google authorization stored. Click Reconnect on this row.' };
  }
  // Snapchat's access token lasts an hour, so the REFRESH token is the
  // credential that matters here, exactly as it is for Google. The remedy is
  // NOT "click Reconnect": Integrations renders that button for Google and
  // Meta only, and snapchat-oauth-callback inserts a new row rather than
  // renewing one, so the instruction has to name a path that exists -- the
  // same one TikTok's refusal names.
  if (conn.platform === 'snapchat_ads' && !conn.refresh_token) {
    return { ok: false, status: 409, error: 'No Snapchat authorization stored. Remove this connection and connect Snapchat again on this card.' };
  }
  if (conn.platform === 'meta_ads' && !conn.access_token) {
    return { ok: false, status: 409, error: 'No Meta token stored. Click Replace token on this row.' };
  }
  // TikTok's grant is the only credential its reporting call takes: the
  // Marketing API issues a long-lived Access-Token and no refresh token, so
  // an empty one means the authorization was never completed or was revoked
  // in TikTok Business Center, and the only fix is to connect again.
  if (conn.platform === 'tiktok_ads' && !conn.access_token) {
    return { ok: false, status: 409, error: 'No TikTok authorization stored. Connect TikTok again on this card.' };
  }
  if (!conn[ACCOUNT_FIELD[conn.platform]]) {
    return { ok: false, status: 409, error: `Choose a ${ACCOUNT_NOUN[conn.platform]} on this row first` };
  }
  const configured = Number(conn.days_back);
  const days = Number.isInteger(configured) && configured > 0 ? configured : DEFAULT_DAYS_BACK;
  return { ok: true, daysBack: Math.min(days, MAX_DAYS_BACK) };
}

/**
 * @param deps.service        service-role Supabase client
 * @param deps.userClientFor  (authHeader) => Supabase client carrying the caller's JWT
 * @param deps.googleEnv      { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_ADS_DEVELOPER_TOKEN }
 * @param deps.snapchatEnv    { SNAPCHAT_CLIENT_ID, SNAPCHAT_CLIENT_SECRET } -- a separate
 *   object, not more keys on googleEnv, so the Google guard below keeps
 *   meaning exactly what it says and a missing Snapchat client is reported
 *   as a Snapchat problem.
 * @param deps.runConnectionSync  the shared sync core's function
 * @param deps.syncOutcome    the shared sync core's meta.last_sync builder
 * @param deps.clientSideReason  the shared allowlist of failures the CLIENT owns
 */
// Fence every PostgREST execution, including writes inside the shared sync
// core and error bookkeeping. Abort in-flight HTTP too; never use a global
// fetch override, which would affect other tenants sharing this isolate.
export function abortableSyncClient(client, signal) {
  const wrap = (target) => new Proxy(target, {
    get(object, key) {
      const member = Reflect.get(object, key);
      if (typeof member !== 'function') return member;
      return (...args) => {
        signal.throwIfAborted();
        if (key === 'then') {
          const query = typeof object.abortSignal === 'function' ? object.abortSignal(signal) : object;
          return query.then(...args);
        }
        const result = member.apply(object, args);
        return result && typeof result === 'object' ? wrap(result) : result;
      };
    },
  });
  return wrap(client);
}

export function createHandler({
  service, userClientFor, googleEnv, snapchatEnv = {}, runConnectionSync, syncOutcome, clientSideReason, withAdSyncLease, now = () => new Date(),
}) {
  return async function handle(req) {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

    const authHeader = req.headers.get('Authorization') ?? '';
    const token = authHeader.replace(/^Bearer\s+/i, '');
    if (!token) return json({ error: 'Unauthorized' }, 401);
    const { data: auth, error: authErr } = await service.auth.getUser(token);
    const user = auth?.user;
    if (authErr || !user) return json({ error: 'Unauthorized' }, 401);

    let body;
    try { body = await req.json(); } catch { body = null; }
    const connectionId = typeof body?.connection_id === 'string' ? body.connection_id : '';
    if (!connectionId) return json({ error: 'connection_id required' }, 400);

    // The authorization: visible through the caller's own RLS, or not at all.
    const { data: visible, error: visErr } = await userClientFor(authHeader)
      .from('ad_platform_connections').select('id').eq('id', connectionId).maybeSingle();
    if (visErr || !visible) return json({ error: 'Connection not found' }, 404);

    const { data: loadedConnection, error: connErr } = await service
      .from('ad_platform_connections').select('*').eq('id', connectionId).maybeSingle();
    let conn = loadedConnection;
    if (connErr || !conn) return json({ error: 'Connection not found' }, 404);

    let plan = planSyncRun(conn);
    if (!plan.ok) return json({ ok: false, error: plan.error }, plan.status);
    if (GOOGLE_PLATFORMS.includes(conn.platform) && (!googleEnv.GOOGLE_CLIENT_ID || !googleEnv.GOOGLE_CLIENT_SECRET
        || (conn.platform === 'google_ads' && !googleEnv.GOOGLE_ADS_DEVELOPER_TOKEN))) {
      return json({ ok: false, error: 'Google sync is not configured on the server' }, 503);
    }

    // Same shape as the Google guard above: without the Snap OAuth client
    // there is nothing to refresh the hour-long token with, and saying so
    // beats a raw token error that reads as Snapchat refusing the account.
    if (conn.platform === 'snapchat_ads' && (!snapchatEnv.SNAPCHAT_CLIENT_ID || !snapchatEnv.SNAPCHAT_CLIENT_SECRET)) {
      return json({ ok: false, error: 'Snapchat sign-in is not set up for this deployment yet' }, 503);
    }
    if (conn.platform === 'meta_ads' && !withAdSyncLease) return json({ ok: false, error: 'Sync locking is not configured' }, 503);
    try {
      const leaseRunner = conn.platform === 'meta_ads' ? withAdSyncLease : ({ run }) => run();
      const controller = new AbortController();
      const guardedService = abortableSyncClient(service, controller.signal);
      const response = await leaseRunner({ db: service, connection: conn,
        onLost: (error) => controller.abort(error), run: async () => {
        const service = guardedService;
        controller.signal.throwIfAborted();
        // Never stamp a pre-lock metadata snapshot over a completed import.
        const fresh = await service.from('ad_platform_connections').select('*')
          .eq('id', conn.id).eq('company_entity_id', conn.company_entity_id).maybeSingle();
        if (fresh.error || !fresh.data) throw new Error('Could not reload leased connection');
        conn = fresh.data;
        plan = planSyncRun(conn);
        if (!plan.ok) return json({ ok: false, error: plan.error }, plan.status);
    const { data: job, error: jobErr } = await service.from('sync_jobs').insert({
      company_entity_id: conn.company_entity_id,
      job_type: JOB_TYPES[conn.platform],
      status: 'running',
      started_at: now().toISOString(),
      created_by: user.id,
      params: { trigger: 'manual', ad_connection_id: conn.id, days_back: plan.daysBack },
    }).select('id').single();
    if (jobErr || !job) return json({ ok: false, error: 'Could not record the sync job' }, 500);

    // Supabase reports a failed write as a returned `error`, never a throw,
    // so every write here goes through check(): a sync whose bookkeeping did
    // not land must not answer ok, and a job must not stay 'running' silently.
    const check = (res, what) => {
      if (res?.error) throw new Error(`${what}: ${res.error.message || res.error}`);
      return res;
    };
    // Records the job as failed and answers not-ok. If even that write fails,
    // the response says so, since the stored job then still reads 'running'.
    const fail = async (message, status) => {
      const res = await service.from('sync_jobs')
        .update({ status: 'error', finished_at: now().toISOString(), error: message.slice(0, 2000) })
        .eq('id', job.id);
      const unrecorded = res?.error
        ? ` (and the failure could not be recorded, so job ${job.id} may still read as running: ${res.error.message || res.error})`
        : '';
      return json({ ok: false, error: (message + unrecorded).slice(0, 800) }, status);
    };

    // Record this attempt on the connection, whichever way it went. The page
    // renders meta.last_sync, and a failure that only reaches sync_jobs is
    // invisible there: sync_jobs carries no connection id, so with two Google
    // Ads accounts in one company nothing can say which one failed.
    //
    // Best-effort on purpose: the sync_jobs row is the audit record and the
    // caller's answer already says what happened, so a lost stamp must not
    // turn a successful sync into an error.
    const stampOutcome = async (stamp) => {
      try {
        await service.from('ad_platform_connections')
          .update({ meta: { ...(conn.meta || {}), ...stamp }, updated_at: now().toISOString() })
          .eq('id', conn.id);
      } catch (_err) { /* the answer below still tells the caller the truth */ }
    };

    let result;
    try {
      const syncConn = conn.platform === 'meta_ads'
        ? { ...conn, meta_ad_account_id: metaAccountId(conn.meta_ad_account_id) }
        : conn;
      result = await runConnectionSync(service, { ...googleEnv, ...snapchatEnv }, syncConn, {
        batchId: `manual-${job.id}`,
        signal: controller.signal,
        daysBackOverride: plan.daysBack,
        now: now(),
        // The third argument is Snapchat's ROTATED refresh token. Snap may
        // replace it on a refresh and the old one is then not guaranteed to
        // work, so it is written when present and the stored one is left
        // alone when it is not -- never overwritten with a null, which would
        // destroy the only durable credential the connection has.
        onTokenRefresh: async (accessToken, expiresAt, rotatedRefreshToken = null) => {
          check(await service.from('ad_platform_connections')
            .update({
              access_token: accessToken,
              token_expires_at: expiresAt,
              ...(rotatedRefreshToken ? { refresh_token: rotatedRefreshToken } : {}),
              updated_at: now().toISOString(),
            })
            .eq('id', conn.id), 'Could not save the refreshed token');
        },
        // Snapchat only: the ad account's timezone, when the fetcher had to
        // ask Snap for it because the row carried none. Written once, so the
        // next run aligns its day boundaries without the extra lookup.
        onTimezoneResolved: async (timeZone) => {
          check(await service.from('ad_platform_connections')
            .update({ snapchat_timezone: timeZone, updated_at: now().toISOString() })
            .eq('id', conn.id), 'Could not save the Snapchat ad account timezone');
        },
      });
    } catch (err) {
      controller.signal.throwIfAborted();
      const message = String(err?.message ?? err).slice(0, 500);
      // The SAME allowlist the nightly uses (lib/ad-sync-client-errors.mjs, a
      // verbatim copy). Without it a manual attempt stores an unclassified
      // failure, the card offers Retry for an account that was cancelled or
      // whose access was revoked -- a button that can only fail again -- and
      // a manual run can downgrade a nightly failure that WAS classified.
      const clientBlock = clientSideReason?.(message) ?? null;
      await stampOutcome({
        last_sync: syncOutcome({ at: now().toISOString(), ok: false, error: message, clientBlock }),
      });
      return fail(message, 502);
    }

    controller.signal.throwIfAborted();
    // The rows are in; only the bookkeeping remains. A failure here is SILO's,
    // not Google's, and the answer says the data did land.
    try {
      check(await service.from('ad_platform_connections')
        .update({
          meta: {
            ...(conn.meta || {}),
            last_sync_at: result.synced_at,
            // Clears a failure the page is still showing: this attempt
            // succeeded, so the card must stop saying the feed is broken.
            // Carries a PARTIAL import's warning, same as the nightly's: a run
            // that wrote real spend but could not read every metric is a
            // success whose shortfall must still be on the record.
            last_sync: syncOutcome({
              at: result.synced_at, ok: true, warning: result.warning || null,
              rowsWritten: result.kpi_rows_upserted,
            }),
          },
          updated_at: now().toISOString(),
        })
        .eq('id', conn.id), 'Could not record the sync time on the connection');
      check(await service.from('sync_jobs')
        .update({ status: 'success', finished_at: now().toISOString(), result })
        .eq('id', job.id), 'Could not record the sync job as finished');
    } catch (err) {
      return fail(`Synced ${result.kpi_rows_upserted} rows, but ${String(err?.message ?? err)}`, 500);
    }

    return json({
      ok: true,
      platform: result.platform,
      window: result.window,
      rows_fetched: result.rows_fetched,
      kpi_rows_upserted: result.kpi_rows_upserted,
      synced_at: result.synced_at,
      ...(conn.platform === 'meta_ads'
        ? { scope: 'campaign_totals', nightly_only: ['ad-level rows', 'creative images', 'Page posts'] }
        : {}),
    });
      }});
      if (response?.skipped === 'sync_already_running') return json({ ok: false, error: 'An import is already running for this connection. Its progress remains available in Integrations.' }, 409);
      return response;
    } catch (_err) {
      return json({ ok: false, error: 'Could not safely acquire or maintain the sync lock; retry after the active import finishes.' }, 503);
    }
  };
}
