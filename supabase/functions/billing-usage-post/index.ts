// Thin by design: the handler lives in handler.mjs so node can execute it
// (scripts/tests/billing-usage-post-edge.test.mjs) without a Deno runtime.
// The same split on-deck-prepare uses, and for the same reason -- an
// orchestrator no test ever runs is where this repo has shipped a dead
// reference before.
import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { createHandler } from './handler.mjs';

Deno.serve(createHandler({
  createDb: () => createClient(
    Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } }),
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
  stripeKey: Deno.env.get('STRIPE_SECRET_KEY') || '',
  // The Shopify rail's credential. An API key from the Dev Dashboard, used to
  // mint a short-lived App Events token; absent for a Stripe-only project and
  // then no Shopify-rail day is ever posted.
  shopifyAppEvents: {
    clientId: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_ID') || '',
    clientSecret: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_SECRET') || '',
  },
  // Admin-only endpoint: 200 only for a genuine, unexpired service-role token.
  verifyServiceToken: async (token: string) => {
    const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/auth/v1/admin/users?per_page=1`, {
      headers: { apikey: token, authorization: `Bearer ${token}` },
    });
    await r.body?.cancel();
    return r.ok;
  },
}));
