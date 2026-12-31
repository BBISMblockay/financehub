// Shopify's mandatory privacy (GDPR) webhooks. PUBLIC (verify_jwt off):
// Shopify has no SILO login, so the HMAC signature is the whole authorization,
// checked before anything is read or written. Logic in handler.mjs.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { createHandler } from './handler.mjs';

Deno.serve(createHandler({
  createDb: () => createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!),
  env: {
    SHOPIFY_PUBLIC_CLIENT_ID: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_ID'),
    SHOPIFY_PUBLIC_CLIENT_SECRET: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_SECRET'),
    SHOPIFY_CLIENT_ID: Deno.env.get('SHOPIFY_CLIENT_ID'),
    SHOPIFY_CLIENT_SECRET: Deno.env.get('SHOPIFY_CLIENT_SECRET'),
  },
  // deno-lint-ignore no-explicit-any
  waitUntil: (p: Promise<unknown>) => (globalThis as any).EdgeRuntime?.waitUntil?.(p),
}));
