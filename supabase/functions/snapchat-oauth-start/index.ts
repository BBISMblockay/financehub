// snapchat-oauth-start -- mint the CSRF nonce and the Snapchat authorize URL
// for a new Snapchat Ads connection, from /v2/integrations.html.
//
// Shape, gates and ordering are amazon-oauth-start's, deliberately: the CSRF
// state table, the mayConnect admin check (this runs with the service role, so
// RLS is not doing it, and the callback trusts the state's company), the
// integration-token gate, the two-step-login gate, and the GET availability
// probe that keeps a Connect button off a deployment with no OAuth app
// registered -- a button that could only fail with a raw "Failed to fetch".
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { mayConnect } from './google-oauth-lib.mjs';
import { checkMfaSession } from './mfa-gate.mjs';
import { checkIntegrationToken } from './integration-gate.mjs';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const CLIENT_ID = Deno.env.get('SNAPCHAT_CLIENT_ID') ?? '';
const CALLBACK_URL = 'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/snapchat-oauth-callback';

// Snap publishes exactly ONE scope for the Marketing API and it is read/write:
// there is no reporting-only scope to ask for instead. SILO's Snapchat code
// only ever GETs -- stats, ad accounts, campaigns -- and nothing in this repo
// POSTs, PUTs or DELETEs against adsapi.snapchat.com. The write capability
// comes with the grant; using it is a decision nothing here takes.
const SCOPE = 'snapchat-marketing-api';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST' && req.method !== 'GET') {
    return new Response('Method not allowed', { status: 405 });
  }

  const authHeader = req.headers.get('Authorization') ?? '';
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );

  const { data: { user }, error: authErr } = await supabase.auth.getUser(
    authHeader.replace('Bearer ', ''),
  );
  if (authErr || !user) return json({ error: 'Unauthorized' }, 401);

  if (!CLIENT_ID && req.method !== 'GET') {
    return json({ error: 'SNAPCHAT_CLIENT_ID not configured' }, 500);
  }

  // Third-party tokens (20261020030000): everything below runs with the
  // service role, which the Data API's pre-request hook never sees. This
  // check is pure, so it comes before the network round trip the two-step
  // gate makes. See supabase/functions/CLAUDE.md.
  const integ = checkIntegrationToken(req.headers.get('Authorization'));
  if (!integ.ok) return json({ error: integ.message, code: integ.code }, integ.status);

  // The availability probe: one boolean about this DEPLOYMENT's own
  // configuration. It creates no state, issues no authorize URL and names no
  // company, so it stops short of the MFA gate rather than spending a step to
  // learn nothing.
  if (req.method === 'GET') return json({ configured: Boolean(CLIENT_ID) });

  // Two-step login: what follows runs with the service role, which the Data
  // API's gate (20261014000000) never sees. mfa-gate.mjs asks as the caller.
  const mfa = await checkMfaSession({
    supabaseUrl: Deno.env.get('SUPABASE_URL'),
    anonKey: Deno.env.get('SUPABASE_ANON_KEY'),
    authorization: req.headers.get('Authorization'),
  });
  if (!mfa.ok) return json({ error: mfa.message, code: mfa.code }, mfa.status);

  const { company_entity_id } = await req.json();
  if (!company_entity_id) return json({ error: 'company_entity_id required' }, 400);

  // Verify the caller administers the company they named rather than trusting
  // the id the browser sent: this function runs with the service-role key, so
  // RLS is not doing it. Same rule as the Google, Meta, TikTok, Amazon,
  // Shopify and QuickBooks start functions. The callback trusts the state's
  // company, so this is the only gate.
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role, active_company_id, is_active')
    .eq('id', user.id)
    .maybeSingle();
  const { data: membership, error: membershipError } = await supabase
    .from('entity_memberships')
    .select('role')
    .eq('entity_id', company_entity_id)
    .eq('user_id', user.id)
    .maybeSingle();
  if (!mayConnect({ profile, profileError, membership, membershipError, companyId: company_entity_id })) {
    return json({ error: 'Admin access required for this company' }, 403);
  }

  const nonce = crypto.randomUUID();

  const { error: stateErr } = await supabase.from('ad_platform_oauth_states').insert({
    nonce,
    company_entity_id,
    user_id: user.id,
    platform: 'snapchat_ads',
  });
  if (stateErr) return json({ error: stateErr.message }, 500);

  const authorizeUrl = 'https://accounts.snapchat.com/login/oauth2/authorize?' + new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: CALLBACK_URL,
    response_type: 'code',
    scope: SCOPE,
    state: nonce,
  }).toString();

  return json({ url: authorizeUrl });
});
