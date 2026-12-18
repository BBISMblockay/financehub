// mcp-oauth-start -- begin a sign-in to an MCP server the person picked from
// the directory (or typed the URL of).
//
// It does four things and nothing else: check the caller, take the server's
// address from the CATALOG rather than from the request, read what that server
// advertises, and store one single-use state row carrying the PKCE verifier.
// The browser receives an authorize URL. It never receives the verifier, and
// it never decides which host SILO talks to.
//
// The connection the callback writes belongs to the person who started the
// sign-in -- recorded here, in the state row, because the person who finishes
// a redirect is not necessarily the person who started it.
//
// Secrets: none. That is the point of the design: SILO identifies itself with
// the client document it publishes, or registers itself on the spot.

import {
  CALLBACK_URL,
  ConnectError,
  assertSafeUrl,
  authorizeUrl,
  cleanAuthorizeParams,
  discover,
  randomToken,
  resolveClient,
} from './mcp-oauth-lib.mjs';

export class Refusal extends Error {
  constructor(message, status = 400, code = 'refused') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const json = (body, status, corsHeaders) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

/** A scope string to ask for. A server that publishes the scopes it supports
 *  gets all of them -- the person is consenting at the vendor, where the list
 *  is shown, and asking for less than the tools need produces a connection
 *  that fails at the first call. A server that publishes none gets no scope
 *  parameter, which is what the spec says to do. */
export function scopeFor(metadata) {
  const scopes = metadata?.scopesSupported || [];
  if (!Array.isArray(scopes) || !scopes.length) return null;
  return scopes.join(' ');
}

export async function handleStart({ req, env, fetchImpl, createClient, checkMfa, checkIntegration, corsHeaders, now = () => new Date() }) {
  const authorization = req.headers.get('Authorization') ?? '';

  const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const { data: { user } = {}, error: authError } = await admin.auth.getUser(
    authorization.replace('Bearer ', ''),
  );
  if (authError || !user) return json({ error: 'Unauthorized' }, 401, corsHeaders);

  // Third-party tokens (20261020030000): what follows uses the service role,
  // which the Data API's pre-request hook never sees. Pure check, so it comes
  // before the network round trip the MFA gate makes. Injected the way checkMfa
  // is, so a test can drive the handler without minting a token; index.ts wires
  // the real integration-gate.mjs, and an unwired one refuses.
  // See supabase/functions/CLAUDE.md.
  const integ = checkIntegration
    ? checkIntegration(authorization)
    : { ok: false, status: 503, code: 'integration_check_failed', message: 'Connection check is not configured.' };
  if (!integ.ok) return json({ error: integ.message, code: integ.code }, integ.status, corsHeaders);

  // Two-step login (20261014000000): asks as the caller, because the service
  // role would not be refused. Refused when not wired.
  const mfa = checkMfa
    ? await checkMfa(authorization)
    : { ok: false, status: 503, code: 'mfa_check_failed', message: 'Two-step login check is not configured.' };
  if (!mfa.ok) return json({ error: mfa.message, code: mfa.code }, mfa.status, corsHeaders);

  // Everything company-scoped below is asked AS THE CALLER, so RLS and the
  // pilot gate answer rather than this function's own judgement. The company
  // is the caller's active one; it is never taken from the body.
  const caller = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authorization } },
  });

  const { data: enabled } = await caller.rpc('silo_actions_enabled', {});
  if (enabled !== true) {
    return json({ error: 'Ask SILO actions are not enabled for this workspace.', code: 'actions_disabled' }, 403, corsHeaders);
  }

  let body;
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const slug = typeof body?.slug === 'string' ? body.slug.trim() : '';
  const rawUrl = typeof body?.server_url === 'string' ? body.server_url.trim() : '';
  const reconnectId = typeof body?.connection_id === 'string' ? body.connection_id.trim() : '';
  const ownClientId = typeof body?.client_id === 'string' ? body.client_id.trim() : '';
  const ownClientSecret = typeof body?.client_secret === 'string' ? body.client_secret.trim() : '';
  const wantShared = body?.shared === true;
  // "Let everyone here sign in with this application": the person pasting a
  // client id is offering it to the workspace, not just using it once.
  const shareClient = body?.share_client === true;

  try {
    const plan = await planSignIn({
      caller, admin, fetchImpl, slug, rawUrl, reconnectId, ownClientId, ownClientSecret, wantShared, shareClient, userId: user.id,
    });

    const nonce = crypto.randomUUID();
    const verifier = randomToken(32);

    const { error: stateError } = await admin.from('silo_mcp_oauth_states').insert({
      nonce,
      company_entity_id: plan.companyId,
      user_id: user.id,
      catalog_slug: plan.catalogSlug,
      label: plan.label,
      server_url: plan.serverUrl,
      issuer: plan.metadata.issuer,
      token_endpoint: plan.metadata.tokenEndpoint,
      client_id: plan.client.clientId,
      client_secret: plan.client.clientSecret,
      scope: plan.scope,
      code_verifier: verifier,
      registration_route: plan.client.route,
      return_page: returnPage(body?.from),
      connection_id: plan.connectionId,
      is_shared: plan.isShared,
      is_actions_only: plan.isActionsOnly,
      share_client: plan.offerToWorkspace === true,
      expires_at: new Date(now().getTime() + 10 * 60 * 1000).toISOString(),
    });
    if (stateError) return json({ error: 'The sign-in could not be started.', code: 'state_failed' }, 500, corsHeaders);

    const url = await authorizeUrl({
      metadata: plan.metadata,
      clientId: plan.client.clientId,
      verifier,
      nonce,
      scope: plan.scope,
      extraParams: plan.authorizeParams,
    });
    return json({ url, route: plan.client.route, label: plan.label }, 200, corsHeaders);
  } catch (error) {
    if (error instanceof ConnectError || error instanceof Refusal) {
      return json({ error: error.message, code: error.code }, error.status, corsHeaders);
    }
    console.error('[mcp-oauth-start] failed', { message: String(error?.message || error) });
    return json({ error: 'The sign-in could not be started.', code: 'start_failed' }, 500, corsHeaders);
  }
}

/** Which SILO page to put the person back on when the vendor redirects.
 *  The module lives in the Tools overlay on Ask SILO, but Integrations
 *  borrows it for the one "Add actions" button on a natively-synced vendor's
 *  row -- and landing on the wrong one of the two means the person's new
 *  connection is nowhere they can see. A KEY is stored, never a path from the
 *  request, so a redirect can only ever be one of these pages. */
export function returnPage(from) {
  // Affiliate Studio connects the mailbox outreach is sent from (20261213010000).
  if (from === 'affiliates' || from === 'beacon') return from;
  return from === 'integrations' ? 'integrations' : 'silo-chat';
}

/** Only an admin may connect a server FOR THE WHOLE WORKSPACE, or sign in
 *  again to one that already is. Asked of the database under the caller's own
 *  session, so it is the same is_admin_user() the save RPC asks and there is
 *  no second definition of "admin" to drift. An unreadable answer refuses:
 *  a shared credential is not the thing to fail open on. */
export async function assertMayShare(caller, label) {
  const { data, error } = await caller.rpc('is_admin_user', {});
  if (error) {
    throw new Refusal('SILO could not check whether you may share a connection.', 503, 'admin_check_failed');
  }
  if (data !== true) {
    throw new Refusal(
      `Only an admin can connect ${label || 'a server'} for the whole workspace.`,
      403, 'not_permitted',
    );
  }
}

/** Where SILO is about to send this person, and under whose name. Split out so
 *  it can be tested without a request. */
export async function planSignIn({ caller, admin, fetchImpl, slug, rawUrl, reconnectId, ownClientId, ownClientSecret, wantShared, shareClient, userId }) {
  let label = '';
  let serverUrl = '';
  let catalogSlug = null;
  let isActionsOnly = false;
  let isShared = wantShared === true;
  let connectionId = null;
  let companyId = null;
  let storedClientId = ownClientId;
  let storedClientSecret = ownClientSecret;
  // What the directory says this server's authorize request needs beyond the
  // standard. Only ever from the catalog row, never from the caller.
  let authorizeParams = {};

  if (reconnectId) {
    // Signing in again to a connection that already exists. Everything about
    // it comes from the stored row, so a stale page cannot redirect a
    // connection at a different server. The view only returns the caller's own
    // and the workspace's shared ones, so a colleague's is simply not found.
    const { data: existing } = await caller
      .from('silo_mcp_connections_v')
      .select('id,label,server_url,catalog_slug,is_actions_only,is_shared,owner_user_id,company_entity_id')
      .eq('id', reconnectId)
      .maybeSingle();
    if (!existing) throw new Refusal('That connection is not yours to sign in to.', 404, 'unknown_connection');
    if (existing.owner_user_id && existing.owner_user_id !== userId) {
      throw new Refusal('That connection belongs to somebody else.', 403, 'not_yours');
    }
    // A SHARED connection has no owner, so the check above lets every member
    // of the workspace through -- and signing in again REPLACES the
    // credential the whole workspace acts through. silo_mcp_connection_save()
    // has always required an admin to touch one (`v_owner is null and
    // is_admin_user()`); without this, the sign-in path was the way around
    // that rule. Found in review 2026-12-05.
    if (existing.owner_user_id === null) await assertMayShare(caller, existing.label);
    label = existing.label;
    serverUrl = existing.server_url;
    catalogSlug = existing.catalog_slug;
    isActionsOnly = existing.is_actions_only === true;
    isShared = existing.is_shared === true;
    connectionId = existing.id;
    companyId = existing.company_entity_id;
    if (catalogSlug) {
      const entry = await catalogEntry(caller, catalogSlug);
      // THE SAME REFUSAL ON THE WAY BACK IN. A key expires -- ApparelMagic's
      // can be given one when it is made -- and an expired credential is a
      // 401, which marks the connection needing a sign-in. Without this, the
      // only button the row then offers would send the person to the vendor's
      // authorize endpoint, which is the 400 page this route exists to avoid,
      // and there is no other way back: a new key would mean removing the
      // connection and losing the tools chosen on it. Found in review.
      if (entry?.sign_in_route === 'paste_key') {
        throw new Refusal(
          `${entry.name} does not let SILO sign you in. Make a new key in your own ${entry.name} account and paste it here instead.`,
          409,
          'needs_key',
        );
      }
      // The catalog is where a server's address lives, so a vendor that moves
      // theirs is followed on the next sign-in rather than stranding everyone.
      if (entry?.server_url) serverUrl = entry.server_url;
      authorizeParams = cleanAuthorizeParams(entry?.authorize_params);
    }
  } else if (slug) {
    const entry = await catalogEntry(caller, slug);
    if (!entry) throw new Refusal('SILO does not list that server.', 404, 'unknown_slug');
    // A row LISTED without a server to sign in to. The directory shows these
    // so a brand can see its own stack is known, and the tile cannot be
    // pressed -- but the page is not the boundary, and a slug arrives in a
    // request body, so the refusal lives here too. Its server_url is null by
    // a database CHECK, which is what would otherwise reach discovery.
    if (entry.sign_in_route === 'not_available' || !entry.server_url) {
      throw new Refusal(
        `${entry.name} has no server to sign in to yet. SILO lists it so you can see it is known, and it will connect the day they publish one.`,
        409,
        'not_available',
      );
    }
    // A vendor whose sign-in is NOT OPEN TO SILO. Its server is real and its
    // address is here, but its authorization endpoint refuses any client it
    // has not approved itself, so the only way in is a key the person makes
    // in their own account. Pressing the tile opens the key form; this is the
    // same refusal for a slug that arrives in a request body, and it says
    // what to do rather than letting discovery fail with its own wording.
    if (entry.sign_in_route === 'paste_key') {
      throw new Refusal(
        `${entry.name} does not let SILO sign you in. Make a key in your own ${entry.name} account and paste it here instead.`,
        409,
        'needs_key',
      );
    }
    label = entry.name;
    serverUrl = entry.server_url;
    catalogSlug = entry.slug;
    // A vendor SILO already syncs natively is connected for ACTIONS alone: its
    // data keeps coming from the native integration, which stays the one
    // source of truth. The flag is the catalog's, never the caller's.
    isActionsOnly = Boolean(entry.native_provider);
    authorizeParams = cleanAuthorizeParams(entry.authorize_params);
  } else if (rawUrl) {
    // A server SILO does not list: the customer's own. The URL is theirs, so
    // it is checked rather than trusted.
    const url = assertSafeUrl(rawUrl);
    serverUrl = url.toString();
    label = typeof rawUrl === 'string' && url.hostname ? url.hostname : 'Server';
    // ...except that it MAY be one SILO lists, typed out by hand: the key
    // form starts a sign-in when the token box is left empty, so without this
    // "Add a server by URL" was the way round the refusal the tile press and
    // the reconnect both make, and it ends at the same page the vendor shows
    // nobody can act on. Matched on the address, the way the save RPC adopts
    // one. Found in review cycle 2.
    const listed = await catalogAtAddress(caller, serverUrl);
    if (listed?.sign_in_route === 'paste_key') {
      throw new Refusal(
        `${listed.name} does not let SILO sign you in. Make a key in your own ${listed.name} account and paste it here instead.`,
        409,
        'needs_key',
      );
    }
  } else {
    throw new Refusal('Say which server to connect.', 400, 'no_server');
  }

  // Making a NEW connection the workspace's rather than your own is the same
  // authority as taking over an existing one, and the same rule applies.
  if (isShared && !reconnectId) await assertMayShare(caller, label);

  if (!companyId) {
    // The caller's own active workspace, read as the caller. Never the body:
    // this function goes on to write with the service role, so a company id
    // from a request would be a company id nobody checked.
    const { data: profile } = await caller
      .from('profiles')
      .select('active_company_id')
      .eq('id', userId)
      .maybeSingle();
    companyId = profile?.active_company_id || null;
    if (!companyId) throw new Refusal('Pick a workspace first.', 400, 'no_active_company');
  }

  const metadata = await discover({ fetchImpl, serverUrl });
  if (!metadata) {
    throw new ConnectError(
      `${label} does not offer a sign-in, so it needs a token instead. Use "Add a server by URL".`,
      { status: 409, code: 'no_oauth' },
    );
  }

  // Signing in again to a connection whose client id SILO registered: reuse
  // it, but only while BOTH the issuer and the redirect are the ones that
  // produced it.
  //
  // The issuer, because a vendor that moves its authorization server gets a
  // fresh registration, per the spec's authorization-server binding rule.
  //
  // The redirect, because a dynamically registered client is registered WITH
  // one, and SILO's moved: #1542 put it on get-silo.com, since four vendors
  // refuse a redirect that is not on the client id's host. Reusing a client
  // registered against the old redirect presents one the authorization server
  // never accepted, and it rejects the request before the person reaches a
  // login -- so the connection could not be signed in to again at all. A null
  // oauth_redirect_uri is a registration from before that column existed, and
  // is therefore NOT the current redirect. Found in review of #1543.
  if (!storedClientId && connectionId) {
    const { data: stored } = await admin
      .from('silo_mcp_connections')
      .select('oauth_issuer,oauth_client_id,oauth_client_secret,registration_route,oauth_redirect_uri')
      .eq('id', connectionId)
      .maybeSingle();
    if (stored?.oauth_client_id && stored.oauth_issuer === metadata.issuer
        && stored.oauth_redirect_uri === CALLBACK_URL
        && (stored.registration_route === 'dcr' || stored.registration_route === 'own_client')) {
      storedClientId = stored.oauth_client_id;
      storedClientSecret = stored.oauth_client_secret;
    }
  }

  // The scope is settled before the client, because resolving the client asks
  // the vendor whether it will accept SILO's document and must ask with the
  // same scope the person's own sign-in will carry: a server may accept the
  // request bare and refuse it scoped.
  const scope = scopeFor(metadata);

  // A NEW connection to a vendor this workspace has ALREADY registered an
  // application for. Without this, the second person to connect that vendor
  // had to be handed its client id and secret by hand -- the block above only
  // reads a stored client back when signing in AGAIN to one connection. An
  // OAuth client identifies the application, not an account: each person still
  // consents for themselves and gets their own token, so sharing the
  // application shares no access to anybody's mailbox.
  //
  // Bound exactly as a reconnect is: the issuer, because a client id belongs
  // to the authorization server it was registered against, and the redirect,
  // because a vendor refuses one it never accepted. A stored client that fails
  // either test is ignored rather than presented, so the person is asked for a
  // current one instead of being sent to a page that can only say no.
  //
  // Asked on a RECONNECT too, but only when the connection's own stored client
  // did not survive the checks above: a connection signed in with an
  // application that has since been rotated or revoked at the vendor would
  // otherwise present the dead one for ever, with Remove as the only way out.
  let usedWorkspaceClient = false;
  if (!storedClientId && catalogSlug) {
    // Anything that goes wrong here means "the workspace has none", never a
    // failed sign-in: this table arrives with a migration, and a deployed
    // function that queried a table not yet applied would break every
    // sign-in, including the ones that never needed it.
    let saved = null;
    try {
      ({ data: saved } = await admin
        .from('silo_mcp_workspace_clients')
        .select('client_id,client_secret,issuer,redirect_uri')
        .eq('company_entity_id', companyId)
        .eq('catalog_slug', catalogSlug)
        .maybeSingle());
    } catch { saved = null; }
    if (saved?.client_id
        && saved.issuer === metadata.issuer
        && saved.redirect_uri === CALLBACK_URL) {
      storedClientId = saved.client_id;
      storedClientSecret = saved.client_secret || null;
      usedWorkspaceClient = true;
    }
  }

  const client = await resolveClient({
    fetchImpl,
    metadata,
    ownClientId: storedClientId,
    ownClientSecret: storedClientSecret,
    label,
    scope,
  });

  // The person pasted an application AND offered it to the workspace. NOTHING
  // IS STORED HERE. resolveClient asked the vendor's authorize endpoint about
  // the client id; the SECRET is first used at the token endpoint, so a
  // mistyped one passes that probe. Saving now would make a dead application
  // the workspace default, fail the admin's own sign-in, and hand every
  // colleague the same bad pair. The offer rides on the single-use state row
  // and the callback stores it once the exchange has proved it. Found in
  // review, cycle 1.
  //
  // The authority is still asked HERE, where there is a session, because a
  // member must be told before they are sent to the vendor rather than after.
  // The callback asks again, as it does for a shared connection, since minutes
  // pass and the redirect carries no session.
  let offerToWorkspace = false;
  if (shareClient && ownClientId && catalogSlug && client.route === 'own_client') {
    await assertMayShare(caller, label);
    offerToWorkspace = true;
  }

  return {
    companyId,
    label,
    serverUrl,
    catalogSlug,
    isActionsOnly,
    isShared,
    connectionId,
    metadata,
    client,
    scope,
    authorizeParams,
    usedWorkspaceClient,
    offerToWorkspace,
  };
}

/** The directory row at this ADDRESS, if SILO lists one. The view is the
 *  caller's own read and carries only active rows, which is the same thing
 *  the save RPC matches on. A trailing slash is the one difference that is
 *  not a difference. */
async function catalogAtAddress(caller, serverUrl) {
  const address = String(serverUrl || '').replace(/\/+$/, '');
  if (!address) return null;
  const { data } = await caller
    .from('silo_mcp_catalog_v')
    .select('slug,name,sign_in_route,server_url')
    .eq('server_url', address)
    .maybeSingle();
  return data && data.sign_in_route ? data : null;
}

async function catalogEntry(caller, slug) {
  const { data } = await caller.rpc('silo_mcp_catalog_entry', { p_slug: slug });
  if (!data) return null;
  return Array.isArray(data) ? data[0] || null : data;
}
