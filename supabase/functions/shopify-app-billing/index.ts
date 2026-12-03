// Thin by design: the handler lives in handler.mjs so node can execute it
// (scripts/tests/shopify-app-billing-edge.test.mjs) without a Deno runtime.
// The same split stripe-billing and billing-usage-post use.
import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { createHandler } from './handler.mjs';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;

Deno.serve(createHandler({
  createDb: () => createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  }),
  // The caller's own token: the owner-admin check and the profile read go
  // through RLS, before the service role is used for anything.
  createCaller: (jwt: string) => createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  }),
  env: {
    SHOPIFY_APP_HANDLE: Deno.env.get('SHOPIFY_APP_HANDLE'),
    SHOPIFY_APP_GID: Deno.env.get('SHOPIFY_APP_GID'),
    SHOPIFY_PARTNER_ORG_ID: Deno.env.get('SHOPIFY_PARTNER_ORG_ID'),
    SHOPIFY_PARTNER_API_TOKEN: Deno.env.get('SHOPIFY_PARTNER_API_TOKEN'),
  },
  fetchImpl: fetch,
  // The nightly reconcile calls this with the service credential and names the
  // workspace; a token that merely CLAIMS service_role is confirmed with the
  // auth server before it is believed, as in billing-usage-post.
  serviceKey: SERVICE_KEY,
  verifyServiceToken: async (token: string) => {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/admin/users?per_page=1`, {
      headers: { apikey: token, authorization: `Bearer ${token}` },
    });
    await r.body?.cancel();
    return r.ok;
  },
}));
