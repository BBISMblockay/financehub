// affiliate-invite -- JWT-auth staff actions for Affiliate Studio: mint signup
// and portal links, and send affiliates transactional mail. Never emails a
// prospect. See handler.mjs.
//
// Secrets: SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY, RESEND_API_KEY
// (optional: without it every mail is recorded as skipped), SILO_APP_URL.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { createInviteHandler } from './handler.mjs';

const url = Deno.env.get('SUPABASE_URL')!;
const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(createInviteHandler({
  service,
  userClientFor: (authHeader: string) => createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  }),
  siteUrl: Deno.env.get('SILO_APP_URL') ?? Deno.env.get('SILO_SITE_URL') ?? 'https://get-silo.com',
  resendKey: Deno.env.get('RESEND_API_KEY') ?? '',
  // BOTH apps' credentials, for refreshing an expiring offline token before
  // SILO creates a discount code in the store. A refresh is signed by the app
  // that ISSUED the token, so the legacy pair is not optional here.
  env: {
    SHOPIFY_PUBLIC_CLIENT_ID: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_ID') ?? '',
    SHOPIFY_PUBLIC_CLIENT_SECRET: Deno.env.get('SHOPIFY_PUBLIC_CLIENT_SECRET') ?? '',
    SHOPIFY_CLIENT_ID: Deno.env.get('SHOPIFY_CLIENT_ID') ?? '',
    SHOPIFY_CLIENT_SECRET: Deno.env.get('SHOPIFY_CLIENT_SECRET') ?? '',
  },
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  // Whether a key may act as the service role, answered by Auth rather than by
  // comparing strings: the admin API admits only a service key, whichever one.
  // Read-only and asked only for the nightly sweep (see handler.mjs).
  isServiceToken: async (token: string) => {
    const probe = createClient(url, token, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await probe.auth.admin.listUsers({ page: 1, perPage: 1 });
    return !error;
  },
}));
