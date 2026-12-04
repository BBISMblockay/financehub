// Re-read every Shopify App Pricing workspace's live subscription, nightly
// (20261203050000).
//
// WHY THIS EXISTS. The pay gate for a shopify-rail workspace reads the mirror
// in shopify_app_subscriptions, and Shopify's own guidance is to gate on the
// LIVE subscription rather than on APP_SUBSCRIPTIONS_UPDATE -- a webhook can be
// missed, and it can describe a plan the merchant has not paid for. So the
// webhook only brings a change forward, and this is what makes the mirror true:
// once a night, every such workspace is read from the Partner API.
//
// It also matters in the other direction, which is the reason it runs BEFORE
// the usage posting in the same workflow: billing_usage_next_due() refuses a
// shopify-rail workspace whose subscription is not ACTIVE, or which is still in
// its free trial, so a stale mirror would silently stop usage being billed, or
// bill during a trial where Shopify rejects the event (PERIOD_CLOSED) with no
// error in the response to notice.
//
// This script decides nothing. The shopify-app-billing function holds the
// Partner API credentials and the database decides what the state means; this
// reads the list and calls it once per workspace, so one workspace's failure
// neither stops nor reorders another's.
//
// Exit 1 when a workspace could not be read, because a mirror nobody could
// refresh for 26 hours makes billing_entitlement() report `unknown` -- which
// deliberately locks nobody, and therefore has to be visible as a red run
// rather than as a workspace quietly using SILO for free.
import { pathToFileURL } from 'node:url';

export async function reconcileShopifyBilling({ db, log = console.log, warn = console.error } = {}) {
  const { data: rows, error } = await db.rpc('shopify_billing_companies');
  if (error) throw new Error(`Could not read the Shopify-billed workspaces: ${error.message}`);

  const companies = (rows || [])
    .map((r) => (typeof r === 'string' ? r : r?.company_entity_id))
    .filter(Boolean);
  if (!companies.length) {
    log('No workspace is billed through Shopify App Pricing.');
    return { read: 0, failed: 0 };
  }

  let read = 0, failed = 0;
  for (const company of companies) {
    const { data, error: callErr } = await db.functions.invoke('shopify-app-billing', {
      // force: the five-minute cache is there to protect the Partner API's
      // four-requests-a-second budget from a page reload, not from the one
      // read a night that the gate depends on.
      body: { action: 'status', company, force: true },
    });
    // The function answers 200 with `stale: true` when Shopify could not be
    // reached and it therefore wrote nothing -- which is a failure for this
    // run's purpose even though the request itself succeeded.
    if (callErr || data?.ok === false || data?.stale === true) {
      failed += 1;
      warn(`${company}: ${callErr?.message || data?.error || 'could not be read from Shopify'}`);
      continue;
    }
    read += 1;
    log(`${company}: ${data?.status ?? 'unknown'}${data?.trial_ends_at ? ` (trial ends ${data.trial_ends_at})` : ''}`);
  }

  log(`Shopify billing: ${read} read, ${failed} failed.`);
  return { read, failed };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { createClient } = await import('@supabase/supabase-js');
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.');
    process.exit(1);
  }
  const db = createClient(url, key, { auth: { persistSession: false } });
  const { failed } = await reconcileShopifyBilling({ db });
  process.exit(failed ? 1 : 0);
}
