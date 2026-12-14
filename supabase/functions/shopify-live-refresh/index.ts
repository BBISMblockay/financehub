// PUBLIC (verify_jwt off, in NO_JWT_FUNCTIONS) -- not because anybody may call
// it, but because the database's own clock (silo_cron_call) sends
// x-silo-cron-key and no Authorization header at all, so the gateway would
// refuse the clock before the handler ran. The handler takes that key or the
// service-role key, and nothing else. Logic in handler.mjs so node can execute
// it (scripts/tests/shopify-order-webhooks.test.mjs).
import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { createLiveRefreshHandler } from './handler.mjs';

Deno.serve(createLiveRefreshHandler({
  createDb: () => createClient(
    Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  ),
  env: {
    SUPABASE_URL: Deno.env.get('SUPABASE_URL'),
    SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
    SILO_CRON_KEY: Deno.env.get('SILO_CRON_KEY') || '',
    // A refresh is signed by the app that ISSUED the token, so both pairs are
    // handed over: a legacy-app connection cannot be refreshed with the public
    // app's secret.
    SHOPIFY_PUBLIC_CLIENT_ID: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_ID') ?? '',
    SHOPIFY_PUBLIC_CLIENT_SECRET: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_SECRET') ?? '',
    SHOPIFY_CLIENT_ID: Deno.env.get('SHOPIFY_CLIENT_ID') ?? '',
    SHOPIFY_CLIENT_SECRET: Deno.env.get('SHOPIFY_CLIENT_SECRET') ?? '',
  },
  verifyServiceToken: async (token: string) => {
    const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/admin/users?per_page=1`, {
      headers: { apikey: token, authorization: `Bearer ${token}` },
    });
    await r.body?.cancel();
    return r.ok;
  },
}));
