// JWT-auth: a signed-in SILO admin says which workspace a Shopify store that
// was just installed belongs to. Logic in this file so node can execute it;
// index.ts wires the real collaborators.
//
//   POST { action: 'peek',  claim }                     -> the store + the
//        workspaces this person may attach it to, with what each would do
//   POST { action: 'claim', claim, company_entity_id }  -> attach it
//   POST { action: 'found', claim, company, timezone, currency }
//        -> found a NEW workspace for this store and attach it. The path for
//           a merchant who installed from the App Store and has no SILO
//           workspace at all; before it existed, peek returned an empty list
//           and the page was a dead end.
//
// The claim token is the one the install callback put in the browser's URL
// fragment. Only its hash is ever stored or compared.
import { mayConnect } from './shopify-auth-lib.mjs';
import { isClaimToken, hashClaim, claimPlan } from './shopify-install-lib.mjs';

export function createClaimHandler({ admin, checkMfa, checkIntegration }) {
  const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

  /** The import this connect queued, so the page can start it now. Best effort:
   *  a missing id only means the worker's own schedule picks the job up. */
  async function queuedImport(company, connectionId) {
    if (!connectionId) return null;
    const { data } = await admin.from('integration_bootstrap_jobs').select('id')
      .eq('company_entity_id', company).eq('integration', 'shopify')
      .eq('connection_id', connectionId).eq('status', 'pending').maybeSingle();
    return data?.id ?? null;
  }

  return async function handle(req) {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: auth } = jwt ? await admin.auth.getUser(jwt) : { data: null };
    const user = auth?.user;
    if (!user) return json({ error: 'Sign in first' }, 401);

    // Third-party tokens (20261020030000): everything below runs with the
    // service role, which the Data API's pre-request hook never sees. This
    // check is pure, so it comes before the two-step gate's network round
    // trip. Injected the way checkMfa is, so a test can drive the handler
    // without minting a token; index.ts wires the real
    // integration-gate.mjs, and an unwired one refuses.
    // See supabase/functions/CLAUDE.md.
    const integ = checkIntegration
      ? checkIntegration(req.headers.get('Authorization') ?? '')
      : { ok: false, status: 503, code: 'integration_check_failed', message: 'Connection check is not configured.' };
    if (!integ.ok) return json({ error: integ.message, code: integ.code }, integ.status);

    // Two-step login: what follows runs with the service role, which the
    // Data API's gate (20261014000000) never sees. Refused when not wired.
    const mfa = checkMfa
      ? await checkMfa(req.headers.get('Authorization') ?? '')
      : { ok: false, status: 503, code: 'mfa_check_failed', message: 'Two-step login check is not configured.' };
    if (!mfa.ok) return json({ error: mfa.message, code: mfa.code }, mfa.status);

    let body;
    try { body = await req.json(); } catch { return json({ error: 'Bad request' }, 400); }
    const action = body?.action;
    if (!['peek', 'claim', 'found'].includes(action) || !isClaimToken(body?.claim)) return json({ error: 'Bad request' }, 400);

    const claimHash = await hashClaim(body.claim);
    const { data: pending } = await admin.from('shopify_pending_installs')
      .select('shop_domain, shop_name, shop_currency, expires_at').eq('claim_hash', claimHash).maybeSingle();
    if (!pending || new Date(pending.expires_at).getTime() <= Date.now()) {
      return json({ outcome: 'expired' }, 410);
    }

    const { data: profile, error: profileError } = await admin.from('profiles')
      .select('role, active_company_id, is_active').eq('id', user.id).maybeSingle();

    if (action === 'peek') {
      const { data: memberships, error: membershipError } = await admin.from('entity_memberships')
        .select('entity_id, role, entity:entities!inner(title, entity_type)')
        .eq('user_id', user.id).eq('entity.entity_type', 'company');
      if (profileError || membershipError) return json({ error: 'Could not read your workspaces' }, 500);
      const ids = (memberships ?? []).map((m) => m.entity_id);
      const { data: existing } = ids.length
        ? await admin.from('shopify_connections')
          .select('company_entity_id, is_active, auth_method, oauth_app')
          .eq('shop_domain', pending.shop_domain).in('company_entity_id', ids)
        : { data: [] };
      const byCompany = new Map((existing ?? []).map((c) => [c.company_entity_id, c]));
      const workspaces = (memberships ?? [])
        .filter((m) => mayConnect({ profile, profileError: null, membership: m, membershipError: null, companyId: m.entity_id }))
        .map((m) => ({
          company_entity_id: m.entity_id,
          title: m.entity?.title ?? 'Workspace',
          plan: claimPlan(byCompany.get(m.entity_id) ?? null),
        }));
      return json({
        shop_domain: pending.shop_domain,
        shop_name: pending.shop_name,
        // Shopify's own currency for the store, so founding can default to it
        // rather than asking a merchant to restate what Shopify already knows.
        shop_currency: pending.shop_currency,
        expires_at: pending.expires_at,
        workspaces,
      });
    }

    if (action === 'found') {
      // The claim is the authorization: it exists only because this browser
      // completed an OAuth install of this store. The person still has to be
      // signed in and active, which the RPC re-checks, and the gates above
      // have already run.
      if (profileError) return json({ error: 'Could not read your profile' }, 500);
      const name = typeof body?.company === 'string' ? body.company.trim() : '';
      if (!name) return json({ error: 'Name your workspace' }, 400);
      if (name.length > 120) return json({ error: 'That name is too long' }, 400);
      const { data: founded, error: foundErr } = await admin.rpc('shopify_found_company_from_install', {
        p_claim_hash: claimHash,
        p_user: user.id,
        p_company: name,
        p_timezone: typeof body?.timezone === 'string' ? body.timezone : '',
        p_currency: typeof body?.currency === 'string' ? body.currency : '',
      });
      // The RPC's refusals are written for the person who is reading them
      // (a name, a currency, a timezone SILO cannot anchor to), so they are
      // passed through rather than flattened into one message.
      if (foundErr) return json({ error: foundErr.message || 'Could not create the workspace' }, 400);
      const newCompany = founded?.entity_id;
      if (!newCompany) return json({ error: 'Could not create the workspace' }, 500);
      // Connect the store to the workspace that was just founded. A failure
      // here leaves a usable workspace and a still-valid claim: the page
      // offers the connect again rather than founding a second workspace.
      const { data: rows, error } = await admin.rpc('shopify_claim_pending_install', {
        p_claim_hash: claimHash, p_company: newCompany, p_user: user.id,
      });
      if (error) {
        return json({ outcome: 'founded_not_connected', company_entity_id: newCompany,
          error: 'Workspace created, but the store could not be connected. Try connecting again.' }, 200);
      }
      const row = Array.isArray(rows) ? rows[0] : rows;
      return json({
        outcome: row?.outcome ?? 'connected',
        company_entity_id: newCompany,
        company: founded?.company ?? name,
        shop_domain: row?.shop_domain ?? pending.shop_domain,
        import_job_id: await queuedImport(newCompany, row?.connection_id),
      });
    }

    // claim
    const company = body?.company_entity_id;
    if (typeof company !== 'string' || !/^[0-9a-f-]{36}$/i.test(company)) return json({ error: 'Choose a workspace' }, 400);
    const { data: membership, error: membershipError } = await admin.from('entity_memberships')
      .select('role').eq('entity_id', company).eq('user_id', user.id).maybeSingle();
    if (!mayConnect({ profile, profileError, membership, membershipError, companyId: company })) {
      return json({ error: 'You need to be an admin of that workspace to connect a store' }, 403);
    }
    const { data: rows, error } = await admin.rpc('shopify_claim_pending_install', {
      p_claim_hash: claimHash, p_company: company, p_user: user.id,
    });
    if (error) return json({ error: 'Could not save the connection' }, 500);
    const row = Array.isArray(rows) ? rows[0] : rows;
    const outcome = row?.outcome ?? 'expired';
    const status = outcome === 'expired' ? 410 : outcome === 'connected_other_way' ? 409 : 200;
    return json({
      outcome,
      connection_id: row?.connection_id ?? null,
      shop_domain: row?.shop_domain ?? pending.shop_domain,
      import_job_id: status === 200 ? await queuedImport(company, row?.connection_id) : null,
    }, status);
  };
}

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
