// Drains the queue of Shopify days that order webhooks marked dirty.
//
// Called twice over: by the database's own minute job (silo_cron_define
// 'shopify_live_refresh', which is the GUARANTEE) and by shopify-order-webhook
// off its response path (which is what makes the usual case seconds). Both are
// the service role; both go through the same claim, so two callers at the same
// moment take different days rather than the same day twice.
//
// WHAT A REBUILD IS. runLiveDayRefresh -> rebuildSalesDays: exactly the code
// the nightly sync runs, re-fetching those days from Shopify in full and
// replacing this shop's rows for them. Nothing here computes a total.
//
// WHAT IT COSTS. A claimed day is one orders fetch plus the upserts. The
// store's catalogue (loadSkuMeta) is the expensive read, so it is cached on
// the connection and reused until it is a day old -- without that, a minute
// job would walk every product of every store every minute.
import { timingSafeEqual } from 'node:crypto';
import {
  runLiveDayRefresh, deserializeSkuMetaCache, cacheLiveSkuMeta,
} from './lib/shopify-sync-core.mjs';
import { ensureShopifyAccessToken } from './lib/shopify-auth-lib.mjs';
import { orderFactsHeldElsewhere } from './lib/shopify-tenant-guard.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

/** The role a bearer JWT CLAIMS. Unverified on its own -- only ever used to
 *  decide whether to ask the auth server to verify the token. */
function claimedRole(token) {
  try {
    const part = token.split('.')[1]; if (!part) return null;
    return JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))).role ?? null;
  } catch { return null; }
}

/** How long a cached catalogue is reused before it is read again. */
export const SKU_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** How many days one invocation may rebuild, and how long it may spend. A
 *  function has a wall clock; the queue has the minute job behind it, so
 *  stopping early costs latency and never work. */
// ONE day per run since 2026-12-14: three days of a busy store in one worker
// is how a run reaches WORKER_RESOURCE_LIMIT, and a killed run settles nothing.
// Throughput does not depend on this number -- every delivery kicks a run of its
// own, and the minute job is behind that -- so one day per worker costs
// latency only when a store has a real backlog.
export const MAX_DAYS_PER_RUN = 1;
// Comfortably inside the 60s this job's caller waits
// (silo_cron_jobs.timeout_ms, 20261214180000; 25s for every other job): a run
// that outlives the caller is recorded as an error by silo_cron_call_once even
// though it succeeded, and the watchdog then tells every platform admin that a
// working job has stopped. Latency costs a minute; a false alarm costs trust.
//
// It bounds CLAIMING, not a rebuild: the budget is tested before each day, so
// the worst case is this plus one day. One day is seconds once the store's
// catalogue is cached -- which the nightly sync now writes
// (cacheLiveSkuMeta), so the cold walk that could outrun the caller happens at
// most once per store, before its first nightly run after this ships. Bounding a
// rebuild itself would mean abandoning one half-written, which this design
// refuses: a day settles whole or stays dirty.
export const BUDGET_MS = 12_000;
// A LEASE IS "THIS RUN IS STILL ALIVE", so it has to outlive the longest run a
// worker can have, not the longest rebuild anyone expects.
//
// At 180s it did not, and production showed exactly what that costs
// (2026-12-14): a Black Friday day on Baseballism is 2,500+ SKU rows, its
// rebuild outran the lease, another sweep re-claimed the day while the first
// run was still working, and the first run's settle then found a different
// owner and cleared nothing -- which is the guard working as designed, since a
// run whose lease was taken must not mark a day clean. The day's `attempts`
// climbed with NO last_error (nothing failed), and after eight of those it
// parked at the cap. Measured: 3 expired leases and 2 days at the cap at one
// moment. No number was ever wrong -- the rows are written whole and the
// nightly reconciles -- but those days stopped refreshing live.
//
// 420s is past the 400s wall clock a Supabase worker gets, so a lease can now
// expire only when the run holding it is genuinely dead. The cost of the longer
// lease is bounded by that same fact: a day whose run died waits at most seven
// minutes for the minute job, instead of three.
export const LEASE_SECONDS = 420;

export function createLiveRefreshHandler({
  env = {}, createDb, fetchImpl = fetch, verifyServiceToken = async () => false,
  now = () => Date.now(), owner = () => crypto.randomUUID(),
} = {}) {
  return async function handle(req) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204 });
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

    // TWO callers, two credentials, and nothing else gets in.
    //
    //   the database's minute job -- x-silo-cron-key, because silo_cron_call()
    //     sends that header and NO Authorization at all (which is also why
    //     this function is in NO_JWT_FUNCTIONS: the gateway would refuse the
    //     clock before the handler ever ran)
    //   the webhook's kick -- the service-role key, judged the way every other
    //     scheduled function judges it: the exact key, or a token that CLAIMS
    //     service_role and that the auth server then confirms
    //
    // A member's own JWT passes the gateway and must not pass this.
    const cronKey = env.SILO_CRON_KEY || '';
    const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
    const sameSecret = (a, b) => {
      const x = String(a ?? '');
      const y = String(b ?? '');
      if (!x || !y) return false;
      const enc = new TextEncoder();
      const left = enc.encode(x);
      const right = enc.encode(y);
      return left.length === right.length && timingSafeEqual(left, right);
    };
    const provided = req.headers.get('authorization') || '';
    const token = provided.startsWith('Bearer ') ? provided.slice(7) : '';
    const byCron = !!cronKey && sameSecret(req.headers.get('x-silo-cron-key'), cronKey);
    const byService = !!serviceKey && (sameSecret(provided, `Bearer ${serviceKey}`)
      || (claimedRole(token) === 'service_role' && await verifyServiceToken(token).catch(() => false)));
    if (!byCron && !byService) return json({ error: 'unauthorized' }, 401);

    const db = createDb();
    const startedAt = now();
    const me = owner();
    const done = [];
    let claimed = 0;

    while (now() - startedAt < BUDGET_MS && claimed < MAX_DAYS_PER_RUN) {
      const { data, error } = await db.rpc('shopify_claim_live_refresh', {
        p_owner: me, p_lease_seconds: LEASE_SECONDS, p_limit: 1,
      });
      if (error) return json({ error: 'claim_failed', detail: String(error.message || error).slice(0, 200) }, 503);
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) break;
      claimed += 1;
      done.push(await refreshOneDay({ db, env, fetchImpl, row, owner: me, now }));
    }

    // Housekeeping, once an hour rather than once a minute: the delivery log
    // is a receipt book, not a record anybody reads.
    if (new Date(startedAt).getUTCMinutes() === 7) {
      try { await db.rpc('shopify_webhook_prune', { p_days: 3 }); } catch { /* housekeeping never fails a run */ }
    }

    // `stopped_at_cap`, not `pending_more`: with one day per run the old field
    // was true after every single claim, empty queue or not, which is noise in
    // exactly the field someone reads while watching a backlog drain.
    return json({ ok: true, claimed, days: done, stopped_at_cap: claimed >= MAX_DAYS_PER_RUN });
  };
}

/** One claimed day. Every exit settles the claim: a day left claimed would sit
 *  out its whole lease before anything looked at it again. */
export async function refreshOneDay({ db, env, fetchImpl, row, owner, now = () => Date.now() }) {
  const day = String(row.day_date).slice(0, 10);
  // The RPC answers FALSE when this run no longer holds the lease, which is not
  // an error: another sweep took the day and will settle it. But it is the one
  // thing that leaves no trace anywhere -- attempts climb, last_error stays
  // null, the run answers ok -- and that silence is why a lease too short for a
  // heavy day went unnoticed in production for hours. So it is reported.
  let leaseLost = false;
  const settle = async (ok, error) => {
    const { data, error: settleError } = await db.rpc('shopify_finish_live_refresh', {
      p_connection: row.connection_id, p_day: day, p_owner: owner, p_ok: ok, p_error: error || null,
    });
    if (!settleError && data === false) leaseLost = true;
    return settleError ? String(settleError.message || settleError).slice(0, 200) : null;
  };

  let connection;
  try {
    const { data, error } = await db
      .from('shopify_connections')
      .select('*')
      .eq('id', row.connection_id)
      .maybeSingle();
    if (error) throw new Error(`connection read failed: ${error.message}`);
    if (!data) throw new Error('connection is gone');
    connection = data;

    // A token that has to be minted is minted here, exactly as every other
    // sync entry point does it: a connection whose credentials have expired
    // must fail the day, not sync it unauthenticated.
    // Mutates `connection` in place with the fresh token, exactly as every
    // other sync entry point calls it.
    await ensureShopifyAccessToken(db, connection, { env, fetchImpl });

    // ONE STORE, TWO COMPANIES. Every other order-fact writer asks this first
    // (scripts/shopify-sync.mjs, shopify-sync-run) because shopify_orders and
    // shopify_order_lines were once unique WITHOUT company_entity_id, so an
    // upsert MOVES another tenant's rows rather than adding to them. The live
    // path has more reason to ask, not less: one delivery is deliberately
    // fanned out to every live connection to that shop. Fails closed.
    const held = await orderFactsHeldElsewhere(db, connection);
    if (held?.blocked) throw new Error(`order facts for this store are held by another workspace: ${held.reason || 'blocked'}`);

    const { data: state } = await db
      .from('shopify_live_state')
      .select('sku_meta, sku_meta_at')
      .eq('connection_id', connection.id)
      .maybeSingle();
    const cachedAt = Date.parse(state?.sku_meta_at || '');
    const fresh = Number.isFinite(cachedAt) && now() - cachedAt < SKU_CACHE_TTL_MS && !!state?.sku_meta;

    const result = await runLiveDayRefresh(db, connection, {
      batchId: `live-${day}-${Date.now()}`,
      days: [day],
      skuMetaCache: fresh ? deserializeSkuMetaCache(state.sku_meta) : null,
      now: now(),
    });

    if (result.skipped) {
      // Nothing to do and nothing wrong: settle it clean rather than leave a
      // day that will be claimed again every minute for ever.
      await settle(true, null);
      return {
        day, connection_id: row.connection_id, skipped: result.skipped,
        reason: result.reason || result.missing, ...(leaseLost ? { lease_lost: true } : {}),
      };
    }

    // Its own row, not shopify_connections.meta -- the catalogue is large, the
    // Integrations page downloads meta in full, and the stamps rewrite it on
    // every delivery (20261214140000). The nightly sync writes this same cache,
    // so a cold walk here is the exception.
    if (!fresh && result.caches?.skuMeta) {
      await cacheLiveSkuMeta(db, connection, result.caches.skuMeta, { now: now() });
    }

    const settleError = await settle(true, null);
    return {
      day,
      connection_id: row.connection_id,
      sales_rows_upserted: result.sales_rows_upserted,
      orders_upserted: result.orders_upserted,
      ...(settleError ? { settle_error: settleError } : {}),
      ...(leaseLost ? { lease_lost: true } : {}),
    };
  } catch (err) {
    const message = String(err?.message ?? err).slice(0, 300);
    await settle(false, message);
    return { day, connection_id: row.connection_id, error: message, ...(leaseLost ? { lease_lost: true } : {}) };
  }
}
