// PUBLIC (verify_jwt off): Shopify opens this URL. Logic in handler.mjs so
// node can execute it (scripts/tests/shopify-order-webhooks.test.mjs).
import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { createOrderWebhookHandler } from './handler.mjs';

const db = createClient(
  Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

Deno.serve(createOrderWebhookHandler({
  db,
  // Both app secrets: a webhook is signed by the app that sent it, and a
  // store's own custom app must be told apart from SILO's two.
  env: {
    SHOPIFY_PUBLIC_CLIENT_ID: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_ID'),
    SHOPIFY_PUBLIC_CLIENT_SECRET: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_SECRET'),
    SHOPIFY_CLIENT_ID: Deno.env.get('SHOPIFY_CLIENT_ID'),
    SHOPIFY_CLIENT_SECRET: Deno.env.get('SHOPIFY_CLIENT_SECRET'),
    SUPABASE_URL: Deno.env.get('SUPABASE_URL'),
    SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  },
}));
