#!/usr/bin/env node
/**
 * Swap SILO's remaining NON-EXPIRING Shopify offline tokens for expiring ones,
 * server to server, with no merchant reinstall.
 *
 * Shopify's own migration path ("Migrate all installations at once"):
 * shopify.dev/docs/apps/build/authentication-authorization/migrate-to-expiring-offline-access-tokens
 *
 * WHY THIS IS A SCRIPT YOU RUN AND NOT A JOB THAT RUNS ITSELF
 *
 * The exchange is PERMANENT -- Shopify invalidates the old token for Admin API
 * requests the moment the new pair is issued -- and what replaces it lives one
 * hour. So a store is only safe to migrate once EVERY consumer of its
 * connection can renew the hour-long token, which means the ISSUING app's
 * client id and secret have to be configured in each of them:
 *
 *   - GitHub Actions: shopify-sync.yml, shopify-orders-backfill.yml,
 *     shopify-attribution.yml, shopify-attribution-coverage.yml,
 *     sales-freshness-check.yml
 *   - Supabase edge functions: shopify-sync-run, test-shopify-connection,
 *     affiliate-invite
 *
 * Migrate a store whose nightly sync cannot refresh and the sync dies an hour
 * later with no way back but a reinstall. This script therefore refuses to
 * write anything unless --confirm is given, and refuses per connection unless
 * that connection's app has credentials in THIS process's environment. It
 * cannot see the other consumers, so the check it can make is the one it makes
 * and the rest is on whoever runs it -- which is why the default is a report.
 *
 * Usage:
 *   node scripts/shopify-migrate-offline-tokens.mjs                 # report only
 *   node scripts/shopify-migrate-offline-tokens.mjs --confirm       # migrate
 *   node scripts/shopify-migrate-offline-tokens.mjs --confirm --shop x.myshopify.com
 *
 * Environment: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and the credentials of
 * whichever app issued the tokens (SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET
 * for the legacy app, SHOPIFY_PUBLIC_CLIENT_ID / SHOPIFY_PUBLIC_CLIENT_SECRET
 * for the public one).
 */
import { appCredentials, exchangeNonExpiringOfflineToken, ShopifyTokenError } from './lib/shopify-auth-lib.mjs';
// The Supabase client is loaded inside main(), so the decisions above can be
// imported and tested without the dependency or a live project.

const CONSUMERS = [
  'GitHub Actions: shopify-sync.yml, shopify-orders-backfill.yml, shopify-attribution.yml,',
  '                shopify-attribution-coverage.yml, sales-freshness-check.yml',
  'Edge functions: shopify-sync-run, test-shopify-connection, affiliate-invite',
];

export function appOf(connection) {
  // A connection with no oauth_app predates the column, and every flow from
  // before it was the legacy app.
  return connection?.oauth_app === 'public' ? 'public' : 'legacy';
}

/** The connections this script is for: an OAuth token with no refresh token
 *  beside it is, by construction, a non-expiring one. */
export function needsMigration(connection) {
  return connection?.auth_method === 'oauth'
    && Boolean(connection?.access_token)
    && !connection?.refresh_token;
}

/** One store. Separated from the loop so a test can drive it directly. */
export async function migrateConnection(admin, connection, { env, fetchImpl = fetch, now = Date.now() } = {}) {
  const which = appOf(connection);
  const creds = appCredentials(env, which);
  if (!creds) {
    return { shop: connection.shop_domain, app: which, outcome: 'skipped',
      reason: `the ${which} app's credentials are not in this environment` };
  }
  const minted = await exchangeNonExpiringOfflineToken({
    shop: connection.shop_domain,
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
    token: connection.access_token,
    fetchImpl,
    now,
  });

  // An expiring token with no refresh token is worse than the token we started
  // from: it dies in an hour, `tokenNeedsRefresh` reads the absent refresh
  // token as "nothing to refresh", and the old token is already invalidated.
  // Shopify documents the pair, so a response carrying only half of it is a
  // response to refuse -- the seven-day repeat window is the way back.
  if (!minted.refreshToken || !minted.refreshTokenExpiresAt) {
    throw new ShopifyTokenError(
      `${connection.shop_domain}: Shopify returned an expiring token with no refresh token, which would `
      + 'leave this store dead in an hour. Nothing was stored. Re-run within seven days with the SAME '
      + 'old token to repeat the exchange.');
  }

  // Store BEFORE anything else can use the connection, and match on the old
  // token so a concurrent migration of the same store cannot write twice.
  // Shopify keeps the old token usable as the subject of a repeat of this same
  // exchange for seven days, which is the recovery path if this write is lost.
  const { data: swapped, error } = await admin
    .from('shopify_connections')
    .update({
      access_token: minted.accessToken,
      token_expires_at: minted.expiresAt,
      refresh_token: minted.refreshToken,
      refresh_token_expires_at: minted.refreshTokenExpiresAt,
    })
    .eq('id', connection.id)
    .eq('access_token', connection.access_token)
    .select('id');
  if (error) {
    throw new ShopifyTokenError(
      `${connection.shop_domain}: Shopify issued the new token but it could not be stored (${error.message}). `
      + 'Re-run within seven days with the SAME old token to repeat the exchange.');
  }
  if (!Array.isArray(swapped) || swapped.length === 0) {
    return { shop: connection.shop_domain, app: which, outcome: 'raced',
      reason: 'another run migrated this store first; its pair is the live one' };
  }
  return { shop: connection.shop_domain, app: which, outcome: 'migrated',
    expiresAt: minted.expiresAt, refreshTokenExpiresAt: minted.refreshTokenExpiresAt };
}

async function main() {
  const args = process.argv.slice(2);
  const confirm = args.includes('--confirm');
  const shopArg = (() => {
    const i = args.indexOf('--shop');
    return i >= 0 ? args[i + 1] : null;
  })();

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.');
    process.exit(1);
  }
  const { createClient } = await import('@supabase/supabase-js');
  const admin = createClient(url, key, { auth: { persistSession: false } });

  let query = admin.from('shopify_connections')
    .select('id, shop_domain, company_entity_id, auth_method, oauth_app, access_token, refresh_token, is_active, sync_enabled')
    .eq('auth_method', 'oauth');
  if (shopArg) query = query.eq('shop_domain', shopArg);
  const { data, error } = await query;
  if (error) { console.error('Could not read the connections:', error.message); process.exit(1); }

  const pending = (data || []).filter(needsMigration);
  if (!pending.length) {
    console.log('Nothing to migrate: every OAuth connection already holds an expiring token.');
    return;
  }

  console.log(`${pending.length} connection(s) still hold a non-expiring offline token:`);
  for (const c of pending) {
    console.log(`  ${c.shop_domain}  app=${appOf(c)}  active=${c.is_active}  sync=${c.sync_enabled}`);
  }

  if (!confirm) {
    console.log('\nReport only. The exchange is PERMANENT and what replaces it lasts one hour,');
    console.log('so before --confirm, the issuing app\'s client id and secret must be set in every');
    console.log('consumer of these connections:');
    for (const line of CONSUMERS) console.log(`  ${line}`);
    console.log('\nRe-run with --confirm once that is true.');
    return;
  }

  let failed = 0;
  for (const c of pending) {
    try {
      const r = await migrateConnection(admin, c, { env: process.env });
      console.log(`${r.outcome.toUpperCase()}  ${r.shop}${r.reason ? ` -- ${r.reason}` : ''}`);
      if (r.outcome === 'skipped') failed++;
    } catch (e) {
      failed++;
      console.error(`FAILED  ${c.shop_domain} -- ${e?.message || e}`);
    }
  }
  if (failed) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e?.message || e); process.exit(1); });
}
