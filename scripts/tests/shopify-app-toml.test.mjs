/**
 * shopify.app.toml is the PUBLIC Shopify app's configuration, and
 * `shopify app deploy` publishes it verbatim. Two things must hold, and
 * neither fails visibly in production if it stops holding:
 *
 *   - The scopes in the file must equal PUBLIC_SCOPES. If they drift, the app
 *     asks merchants to approve one set while the sync expects another, and
 *     the symptom is a scope-denied error on some nightly run days later.
 *   - The URLs must point at the functions that actually serve them, and the
 *     redirect list must include BOTH: shopify-app-install (installs that
 *     start from Shopify) and shopify-oauth-callback (the in-app Connect
 *     button). Missing the second fails as a redirect_uri mismatch at the
 *     worst moment.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PUBLIC_SCOPES } from '../lib/shopify-auth-lib.mjs';

const toml = readFileSync(new URL('../../shopify.app.toml', import.meta.url), 'utf8');

/** The value of a top-level `key = "..."` line, ignoring comments. */
function str(key) {
  const m = toml.match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm'));
  return m ? m[1] : null;
}

const FUNCTIONS = 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1';

test('the app config asks for exactly the scopes the code expects', () => {
  const scopes = str('scopes');
  assert.ok(scopes, 'shopify.app.toml has no scopes line');
  assert.deepEqual(scopes.split(','), PUBLIC_SCOPES,
    'shopify.app.toml scopes and PUBLIC_SCOPES must match, in the same order');
});

test('install uses the legacy OAuth flow, not Shopify managed installation', () => {
  // SILO is not embedded, so managed installation (token exchange via App
  // Bridge session tokens) cannot work: shopify-app-install does the classic
  // /admin/oauth/authorize redirect and code exchange.
  assert.match(toml, /use_legacy_install_flow\s*=\s*true/);
  assert.match(toml, /^embedded\s*=\s*false/m);
});

test('both redirect URLs are registered', () => {
  for (const fn of ['shopify-app-install', 'shopify-oauth-callback']) {
    assert.ok(toml.includes(`${FUNCTIONS}/${fn}`), `redirect_urls is missing ${fn}`);
  }
  assert.equal(str('application_url'), `${FUNCTIONS}/shopify-app-install`);
});

test('all three compliance webhooks go to the compliance function', () => {
  for (const topic of ['customers/data_request', 'customers/redact', 'shop/redact']) {
    assert.ok(toml.includes(`"${topic}"`), `compliance_topics is missing ${topic}`);
  }
  assert.ok(toml.includes(`uri = "${FUNCTIONS}/shopify-compliance-webhook"`),
    'the compliance subscription must point at shopify-compliance-webhook');
});

test('the app declares a handle, which is what builds the plan selection URL', () => {
  // SHOPIFY_APP_HANDLE (a Supabase secret read by
  // supabase/functions/shopify-app-billing) builds
  // admin.shopify.com/store/{shop}/charges/{handle}/pricing_plans -- the page
  // a merchant on the Shopify rail picks and approves their plan on. Shopify
  // takes the handle from THIS file, so leaving it out means nobody can know
  // the value and the plan link is a guess. A handle is also unique across
  // every Shopify app: a deploy that collides fails loudly, which is the
  // point -- the alternative is a 404 the first merchant finds.
  const handle = str('handle');
  assert.ok(handle, 'shopify.app.toml declares no handle');
  assert.match(handle, /^[a-z0-9][a-z0-9-]*$/,
    'a Shopify app handle is lowercase letters, digits and hyphens');
});
