// PUBLIC (verify_jwt off): Shopify opens this URL. Logic in handler.mjs so node
// can execute it (scripts/tests/shopify-billing-webhook-edge.test.mjs).
import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { createHandler } from './handler.mjs';

Deno.serve(createHandler({
  createDb: () => createClient(
    Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } }),
  // Both app secrets: a webhook is signed by the app that sent it, and the
  // store's own custom app must be told apart from SILO's public one.
  env: {
    SHOPIFY_PUBLIC_CLIENT_ID: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_ID'),
    SHOPIFY_PUBLIC_CLIENT_SECRET: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_SECRET'),
    SHOPIFY_CLIENT_ID: Deno.env.get('SHOPIFY_CLIENT_ID'),
    SHOPIFY_CLIENT_SECRET: Deno.env.get('SHOPIFY_CLIENT_SECRET'),
  },
}));
