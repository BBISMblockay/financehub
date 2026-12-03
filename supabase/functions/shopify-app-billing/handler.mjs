// shopify-app-billing -- what a workspace that INSTALLED FROM THE SHOPIFY APP
// STORE pays SILO, read from Shopify.
//
// This is the Shopify twin of stripe-billing, and the two never both apply to
// one workspace: billing_source_for_company() decides, and this function
// refuses any workspace that is not on the shopify rail. Nothing here touches
// Stripe, and nothing in stripe-billing touches this.
//
// Shopify paused the app on 2026-12-02 (reference 156519) because an App Store
// app may not charge for itself off platform. The answer is Shopify App
// Pricing: the plan, its price and the free trial are configured in the Dev
// Dashboard, Shopify hosts the plan selection page, and Shopify runs accept,
// decline, trials, proration and reinstall. So this function CREATES NO CHARGE
// and holds no price. It does exactly two things:
//
//   plan_url -- where to send the merchant to choose or change a plan. That URL
//               is Shopify's own page; approving a charge happens there and
//               never here, which is the whole point of requirement 1.2.1.
//   status   -- ask Shopify what the live subscription is and write the mirror
//               (shopify_app_subscriptions) the pay gate reads.
//
// WHY `status` AND NOT JUST THE WEBHOOK. Shopify's guidance is explicit: gate
// access on the live subscription, not on APP_SUBSCRIPTIONS_UPDATE, because a
// webhook can describe a plan the merchant has not paid for. The webhook is an
// accelerator -- it brings a lock forward -- and this is the reading that
// decides. A mirror younger than five minutes is reused rather than re-read,
// because the Partner API allows four requests a second per client and a
// Billing page reload must not spend that budget.
//
// A FAILED READ NEVER LOCKS ANYBODY. It returns the mirror as it stands with
// `stale: true`; billing_entitlement() then reports `unknown` rather than
// locked for a mirror nobody could refresh in 26 hours. The pay gate has always
// failed open and this keeps that true for the second rail.
//
// Gate: is_owner_admin_of_active_company(), as stripe-billing. The first
// PostgREST call this function makes is that check with the CALLER's token and
// its error aborts, which is what the two-step-login and third-party-token
// rules require of a function that then uses the service role.
//
// Secrets: SHOPIFY_APP_HANDLE (the app's handle in the App Store URL),
// SHOPIFY_APP_GID (gid://shopify/App/<id>), SHOPIFY_PARTNER_ORG_ID,
// SHOPIFY_PARTNER_API_TOKEN. Any of them missing is a 503 that says which --
// never a silent pass, and never a lock.

const PARTNER_API_VERSION = '2026-07';
const ADMIN_API_VERSION = '2026-07';

// A mirror this young is reused. Shopify's own guidance for caching a
// confirmed subscription is about five minutes.
export const FRESH_MS = 5 * 60 * 1000;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  },
});

/** The store handle Shopify uses in admin URLs: `cool-shop` from
 *  `cool-shop.myshopify.com`. */
export function storeHandle(shopDomain) {
  const m = /^([a-z0-9][a-z0-9-]*)\.myshopify\.com$/i.exec(String(shopDomain || '').trim());
  return m ? m[1].toLowerCase() : null;
}

/** Shopify's hosted plan selection page. The only place a charge is approved. */
export function planSelectionUrl(shopDomain, appHandle) {
  const handle = storeHandle(shopDomain);
  if (!handle || !appHandle) return null;
  return `https://admin.shopify.com/store/${handle}/charges/${appHandle}/pricing_plans`;
}

// activeSubscription carries no status of its own: it is an object or null. So
// the mirror records ACTIVE for an object and 'none' for null, and a webhook is
// what writes Shopify's other words (FROZEN, CANCELLED).
const ACTIVE_SUBSCRIPTION_QUERY = `query ActiveSubscription($appId: ID!, $shopId: ID!) {
  activeSubscription(appId: $appId, shopId: $shopId) {
    billingPeriod
    cancelAtEndOfCycle
    trialEndsAt
    currentBillingCycle { startTime endTime }
    items {
      handle
      description
      price {
        __typename
        currency
        ... on FlatRatePrice { amount }
      }
    }
  }
}`;

/** The first item that looks like the recurring plan, with its flat price. */
function planFacts(sub) {
  const items = Array.isArray(sub?.items) ? sub.items : [];
  const flat = items.find((i) => i?.price?.__typename === 'FlatRatePrice') ?? items[0] ?? null;
  const amount = flat?.price?.amount;
  return {
    plan_handle: flat?.handle ?? null,
    plan_name: flat?.description ?? null,
    price_amount: amount === null || amount === undefined ? null : Number(amount),
    price_currency: flat?.price?.currency ?? null,
  };
}

/** The role a bearer JWT CLAIMS. Unverified on its own -- only ever used to
 *  decide whether to ask the auth server to verify the token. */
function claimedRole(token) {
  try {
    const part = token.split('.')[1]; if (!part) return null;
    return JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')
      .padEnd(Math.ceil(part.length / 4) * 4, '='))).role ?? null;
  } catch { return null; }
}

const isUuid = (v) => typeof v === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export function createHandler({
  createDb, createCaller, env = {}, fetchImpl = fetch,
  serviceKey = '', verifyServiceToken = async () => false,
}) {
  const need = (name) => {
    const v = env[name];
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };

  async function partnerQuery(query, variables) {
    const org = need('SHOPIFY_PARTNER_ORG_ID');
    const token = need('SHOPIFY_PARTNER_API_TOKEN');
    if (!org || !token) {
      return { error: 'shopify_partner_api_not_configured' };
    }
    const res = await fetchImpl(
      `https://partners.shopify.com/${org}/api/${PARTNER_API_VERSION}/graphql.json`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-shopify-access-token': token },
        body: JSON.stringify({ query, variables }),
      },
    ).catch((e) => ({ ok: false, status: 0, _thrown: e?.message || String(e) }));
    if (!res.ok) return { error: `shopify_partner_api_failed_${res.status || 0}` };
    const body = await res.json().catch(() => null);
    // A GraphQL error is a failed read, not an absent subscription. Saying
    // "no subscription" here is how a paying merchant gets locked out.
    if (Array.isArray(body?.errors) && body.errors.length) {
      return { error: 'shopify_partner_api_errors', detail: body.errors.map((e) => e?.message).join('; ') };
    }
    return { data: body?.data ?? null };
  }

  /** The shop's own id, which the App Events API and the Partner API address
   *  the merchant by. Learned once from the Admin API and kept on the mirror. */
  async function shopGid(connection) {
    const res = await fetchImpl(
      `https://${connection.shop_domain}/admin/api/${ADMIN_API_VERSION}/graphql.json`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-shopify-access-token': connection.access_token,
        },
        body: JSON.stringify({ query: '{ shop { id } }' }),
      },
    ).catch((e) => ({ ok: false, status: 0, _thrown: e?.message || String(e) }));
    if (!res.ok) return { error: `shopify_admin_shop_id_failed_${res.status || 0}` };
    const body = await res.json().catch(() => null);
    const gid = body?.data?.shop?.id ?? null;
    return gid ? { gid } : { error: 'shopify_admin_returned_no_shop_id' };
  }

  return async (request) => {
    if (request.method === 'OPTIONS') return json({ ok: true });
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

    const jwt = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!jwt) return json({ error: 'unauthorized' }, 401);

    let body = {};
    try { body = await request.json(); } catch { body = {}; }

    // ── The nightly reconcile ─────────────────────────────────────────────
    // Shopify's guidance is to gate on the live subscription, and a webhook can
    // be missed, so something has to re-read every shopify-rail workspace once
    // a night (scripts/shopify-billing-reconcile.mjs). That caller has no user
    // and no active company, so it is the ONE case where the company comes
    // from the request -- and only for a token the auth server confirms is the
    // service role, which is the same test billing-usage-post applies before it
    // charges anybody.
    let company = null;
    const serviceClaim = claimedRole(jwt) === 'service_role';
    if (serviceClaim && isUuid(body?.company)) {
      const ok = (!!serviceKey && jwt === serviceKey)
        || await verifyServiceToken(jwt).catch(() => false);
      if (!ok) return json({ error: 'unauthorized' }, 401);
      company = body.company;
    } else {
      const caller = createCaller(jwt);

      const { data: { user } = {}, error: authErr } = await caller.auth.getUser();
      if (authErr || !user) return json({ error: 'unauthorized' }, 401);

      // FIRST PostgREST call, with the caller's own token, and its error
      // aborts: that is what the MFA and integration-token rules require of a
      // function that goes on to use the service role.
      const { data: isOwnerAdmin, error: gateErr } = await caller.rpc('is_owner_admin_of_active_company');
      if (gateErr) return json({ error: 'unauthorized', detail: gateErr.message }, 401);
      if (!isOwnerAdmin) {
        return json({ error: 'Only an owner-admin can change the company subscription' }, 403);
      }

      const { data: profile, error: profErr } = await caller
        .from('profiles').select('active_company_id').eq('id', user.id).maybeSingle();
      if (profErr) return json({ error: 'unauthorized', detail: profErr.message }, 401);
      company = profile?.active_company_id ?? null;
      if (!company) return json({ error: 'no_active_company' }, 400);
    }
    const action = String(body?.action ?? '');
    if (!['status', 'plan_url'].includes(action)) {
      return json({ error: `unknown_action_${action || 'missing'}` }, 400);
    }

    const db = createDb();

    const { data: rail, error: railErr } = await db.rpc('billing_source_for_company', { p_company: company });
    if (railErr) return json({ error: 'billing_source_read_failed', detail: railErr.message }, 503);
    if (rail !== 'shopify') {
      // Not an error the merchant caused, and not something to paper over: a
      // Stripe workspace must never be sent to a Shopify plan page.
      return json({ error: 'not_a_shopify_billed_workspace', rail }, 400);
    }

    const { data: connection, error: connErr } = await db
      .from('shopify_connections')
      .select('id, shop_domain, access_token, oauth_app, is_active')
      .eq('company_entity_id', company)
      .eq('is_active', true)
      .eq('oauth_app', 'public')
      .limit(1)
      .maybeSingle();
    if (connErr) return json({ error: 'connection_read_failed', detail: connErr.message }, 503);
    if (!connection?.shop_domain) return json({ error: 'no_public_app_connection' }, 409);

    const appHandle = need('SHOPIFY_APP_HANDLE');
    const planUrl = planSelectionUrl(connection.shop_domain, appHandle);

    if (action === 'plan_url') {
      if (!planUrl) return json({ error: 'shopify_app_handle_not_configured' }, 503);
      return json({ ok: true, plan_url: planUrl, shop_domain: connection.shop_domain });
    }

    // ── status ────────────────────────────────────────────────────────────
    const { data: mirror, error: mirrorErr } = await db
      .from('shopify_app_subscriptions')
      .select('*')
      .eq('company_entity_id', company)
      .maybeSingle();
    if (mirrorErr) return json({ error: 'mirror_read_failed', detail: mirrorErr.message }, 503);

    const fresh = mirror?.synced_at
      && Date.now() - Date.parse(mirror.synced_at) < FRESH_MS;
    if (fresh && !body?.force) {
      return json({ ok: true, cached: true, plan_url: planUrl, ...summary(mirror) });
    }

    let gid = mirror?.shop_gid ?? null;
    if (!gid) {
      const got = await shopGid(connection);
      if (got.error) {
        return json({ ok: false, error: got.error, stale: true, plan_url: planUrl,
          ...summary(mirror) }, 200);
      }
      gid = got.gid;
    }

    const appGid = need('SHOPIFY_APP_GID');
    if (!appGid) {
      return json({ ok: false, error: 'shopify_app_gid_not_configured', stale: true,
        plan_url: planUrl, ...summary(mirror) }, 200);
    }

    const answer = await partnerQuery(ACTIVE_SUBSCRIPTION_QUERY, { appId: appGid, shopId: gid });
    if (answer.error) {
      // The read failed. The mirror stands and the caller is told it is stale;
      // nothing is written, because writing 'none' on a failed read would lock
      // a paying merchant out of their own workspace.
      return json({ ok: false, error: answer.error, detail: answer.detail ?? undefined,
        stale: true, plan_url: planUrl, ...summary(mirror) }, 200);
    }

    // Review finding on #1482 (cycle 1, P1): a 200 whose body is not the shape
    // we asked for is a FAILED read, not an answer of "no subscription". Only
    // the field being present and explicitly null means that -- which is how
    // the Partner API reports a merchant with no active charge. Anything else
    // (no `data`, no `activeSubscription` key, a non-object where the
    // subscription should be) leaves the mirror alone, exactly like a network
    // failure, because writing 'none' is what locks a paying merchant out.
    const answered = answer.data;
    const shaped = answered && typeof answered === 'object'
      && Object.prototype.hasOwnProperty.call(answered, 'activeSubscription')
      && (answered.activeSubscription === null
          || typeof answered.activeSubscription === 'object');
    if (!shaped) {
      return json({ ok: false, error: 'partner_api_unexpected_shape', stale: true,
        plan_url: planUrl, ...summary(mirror) }, 200);
    }

    const sub = answered.activeSubscription ?? null;
    const facts = planFacts(sub);
    const { data: applied, error: upErr } = await db.rpc('shopify_app_subscription_upsert', {
      p_shop_domain: connection.shop_domain,
      p_status: sub ? 'ACTIVE' : 'none',
      p_subscription_gid: null,
      p_plan_handle: facts.plan_handle,
      p_plan_name: facts.plan_name,
      p_trial_ends_at: sub?.trialEndsAt ?? null,
      p_cycle_start_at: sub?.currentBillingCycle?.startTime ?? null,
      p_cycle_end_at: sub?.currentBillingCycle?.endTime ?? null,
      p_price_amount: facts.price_amount,
      p_price_currency: facts.price_currency,
      p_is_test: false,
      p_shop_gid: gid,
      p_raw: sub ? { activeSubscription: sub } : { activeSubscription: null },
    });
    if (upErr) return json({ error: 'mirror_write_failed', detail: upErr.message }, 503);
    if (applied && applied.applied === false) {
      return json({ error: 'mirror_not_applied', reason: applied.reason }, 409);
    }

    const { data: after } = await db
      .from('shopify_app_subscriptions').select('*')
      .eq('company_entity_id', company).maybeSingle();

    return json({ ok: true, cached: false, plan_url: planUrl,
      cancel_at_end_of_cycle: sub?.cancelAtEndOfCycle ?? null, ...summary(after ?? mirror) });
  };
}

/** What the Billing page needs, and no money SILO did not already hold. */
function summary(row) {
  if (!row) {
    return { source: 'shopify', status: 'none', plan_handle: null, trial_ends_at: null,
      cycle_start_at: null, cycle_end_at: null, price_amount: null, price_currency: null,
      shop_domain: null, synced_at: null };
  }
  return {
    source: 'shopify',
    status: row.status ?? 'none',
    plan_handle: row.plan_handle ?? null,
    plan_name: row.plan_name ?? null,
    trial_ends_at: row.trial_ends_at ?? null,
    cycle_start_at: row.cycle_start_at ?? null,
    cycle_end_at: row.cycle_end_at ?? null,
    price_amount: row.price_amount ?? null,
    price_currency: row.price_currency ?? null,
    shop_domain: row.shop_domain ?? null,
    synced_at: row.synced_at ?? null,
  };
}
