// mcp-oauth-callback -- finish a sign-in to an MCP server.
//
// The vendor redirects the person's BROWSER here, so this call carries no
// Supabase JWT: the function is listed in NO_JWT_FUNCTIONS, or it rejects the
// vendor's redirect before the handler runs.
//
// Everything it trusts comes from the single-use state row it consumes --
// which company, which person, which server, which authorization server, and
// the PKCE verifier. From the query string it takes only the code and the
// nonce. That is the whole security model, and it is the same one
// klaviyo-oauth-callback uses.
//
// The state is consumed in ONE statement. A read-then-delete lets two
// callbacks race on one nonce, and a replayed authorization code is exactly
// the thing a nonce exists to stop.

import { ConnectError, CALLBACK_URL, expiryFrom, requestToken } from './mcp-oauth-lib.mjs';
import { listTools } from './mcp-client.mjs';

export const DEFAULT_APP_URL = 'https://get-silo.com';

/** The two pages the module is mounted on. The state row carries a KEY, which
 *  this maps; nothing from the query string reaches a URL. An unknown or
 *  missing key lands on Ask SILO, which is where the directory lives. */
export const RETURN_PAGES = {
  'silo-chat': '/v2/silo-chat.html',
  integrations: '/v2/integrations.html',
  affiliates: '/v2/affiliates/index.html',
  beacon: '/v2/today.html',
};

export function redirectTo(appUrl, params, page) {
  const query = new URLSearchParams(params);
  if (page === 'beacon') query.set('canvas', 'beacon');
  const path = Object.hasOwn(RETURN_PAGES, page) ? RETURN_PAGES[page] : RETURN_PAGES['silo-chat'];
  return `${appUrl}${path}?${query.toString()}`;
}

/** A vendor connected BY HAND, now signed in to properly.
 *
 *  Measured on the first live press: Resend had been connected by pasting its
 *  address and an API key, the directory sign-in to the same vendor then
 *  worked at Resend's end, and SILO threw the credential away -- the row it
 *  would have written collides with the hand-made one on (workspace, owner,
 *  label). Telling somebody "already connected" when they have just finished
 *  signing in is the wrong answer: a sign-in is an UPGRADE of a pasted key,
 *  which is the entire point of the directory.
 *
 *  THE COLLISION IS THE MATCH. There is no second matching rule to get wrong
 *  and nothing to race: the row the unique index objected to is the row this
 *  person means. It is then adopted on exactly the terms of any other
 *  sign-in again -- the credential is replaced, and the allowlist, the
 *  enabled flag, the owner and the sharing stay the person's own choices.
 *
 *  TWO GUARDS.
 *
 *  The row must point at the same ADDRESS, path included. Review cycle 1
 *  found the host-only version of this guard too loose: one vendor can host
 *  an endpoint per account, so a hand-added
 *  `https://mcp.example.com/account-a/mcp` and a catalog sign-in at
 *  `https://mcp.example.com/account-b/mcp` share a host, and adopting across
 *  them would have moved already-enabled calls to the other account with
 *  nobody choosing it. A label is a person's own word, so the names matching
 *  is no evidence at all. Any other address, and the plain refusal stands --
 *  which is simply what happened before adoption existed, so nothing a person
 *  has today gets worse.
 *
 *  And actions-only never relaxes. A connection is actions-only because SILO
 *  holds that vendor's data natively, and adopting must not be a way for a
 *  read tool to arrive on it: the flag can be set here, never cleared.
 */
export async function adoptByLabel({ admin, state, row }) {
  const wanted = String(state.label || '').trim().toLowerCase();
  if (!wanted) return null;
  let query = admin
    .from('silo_mcp_connections')
    .select('id,label,server_url,is_actions_only')
    .eq('company_entity_id', state.company_entity_id);
  // The unique index keys on the OWNER, so the candidate must be read the
  // same way round: a shared connection has no owner, a personal one is the
  // signer's own. Reading past that would adopt a colleague's connection.
  query = state.is_shared === true
    ? query.is('owner_user_id', null)
    : query.eq('owner_user_id', state.user_id);
  const { data, error } = await query;
  if (error || !Array.isArray(data)) return null;
  const existing = data.find((r) => String(r.label || '').trim().toLowerCase() === wanted);
  if (!existing) return null;
  if (!sameEndpoint(existing.server_url, row.server_url)) return null;
  const { error: updateError } = await admin
    .from('silo_mcp_connections')
    .update({ ...row, is_actions_only: existing.is_actions_only === true || row.is_actions_only === true })
    .eq('id', existing.id)
    .eq('company_entity_id', state.company_entity_id);
  if (updateError) return null;
  return existing.id;
}

/** Whether two addresses are the same endpoint.
 *
 *  Host AND path, because a vendor may host one endpoint per account and a
 *  shared host says nothing about which account is behind it. The only
 *  difference forgiven is the host's case, which a URL genuinely cannot carry
 *  meaning in. The PATH is compared exactly: review cycle 1 on #1545 caught
 *  the first version collapsing a trailing slash, and `/account` and
 *  `/account/` are distinct in HTTP -- a gateway may route them to different
 *  resources, so forgiving that is the very cross-endpoint move this guard
 *  exists to stop. A query and a fragment are not forgiven either, since some
 *  servers carry a tenant there, and a scheme that is not https never matches,
 *  because `assertSafeUrl` would not have let one through in the first place.
 *
 *  No equivalence between paths is built in. Reading /sse and /mcp as the same
 *  server is a guess about a vendor's routing, and guessing wrong here moves a
 *  credential; a person whose hand-made row used the other path gets the plain
 *  refusal and can sign in under a new name. */
export function sameEndpoint(a, b) {
  const canonical = (raw) => {
    const url = new URL(String(raw));
    if (url.protocol !== 'https:') throw new Error('not https');
    return `${url.host.toLowerCase()}${url.pathname}${url.search}${url.hash}`;
  };
  try {
    return canonical(a) === canonical(b);
  } catch {
    return false;
  }
}

export async function handleCallback({ req, env, fetchImpl, createClient, now = () => new Date() }) {
  const appUrl = env.SILO_APP_URL || DEFAULT_APP_URL;
  const params = new URL(req.url).searchParams;
  const code = params.get('code');
  const nonce = params.get('state');

  // Until the state row is read there is nowhere better to send a failure
  // than the page the directory lives on; once it is read, back where they
  // pressed Sign in.
  let returnPage = 'silo-chat';
  const fail = (reason) =>
    Response.redirect(redirectTo(appUrl, { mcp_error: reason }, returnPage), 302);

  // The person declined at the vendor, or the vendor rejected the request.
  const denied = params.get('error');
  if (denied) return fail(String(denied).slice(0, 60));
  if (!code || !nonce) return fail('missing_params');

  const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

  const { data: consumed, error: stateError } = await admin
    .from('silo_mcp_oauth_states')
    .delete()
    .eq('nonce', nonce)
    .gt('expires_at', now().toISOString())
    .select('*');
  if (stateError || !Array.isArray(consumed) || consumed.length !== 1) {
    return fail('expired');
  }
  const state = consumed[0];
  // From here on, failures go back to the page the person started from.
  if (state.return_page) returnPage = state.return_page;

  let tokenJson;
  try {
    tokenJson = await requestToken({
      fetchImpl,
      tokenEndpoint: state.token_endpoint,
      clientId: state.client_id,
      clientSecret: state.client_secret,
      params: {
        grant_type: 'authorization_code',
        code,
        code_verifier: state.code_verifier,
        redirect_uri: CALLBACK_URL,
      },
    });
  } catch (error) {
    const reason = error instanceof ConnectError ? error.code : 'token_failed';
    console.error('[mcp-oauth-callback] token exchange failed', {
      connection: state.connection_id || null,
      message: String(error?.message || error).slice(0, 200),
    });
    return fail(reason);
  }

  const accessToken = tokenJson.access_token;
  const stamp = now().toISOString();
  const row = {
    company_entity_id: state.company_entity_id,
    label: state.label,
    server_url: state.server_url,
    catalog_slug: state.catalog_slug,
    auth_kind: 'bearer',
    // ...and an OAuth token travels the standard way. A row that had been
    // connected with a key would otherwise keep that vendor's header and send
    // the new bearer token in it, on a connection the page shows as healthy.
    // Found in review.
    auth_header: null,
    auth_token: accessToken,
    refresh_token: tokenJson.refresh_token || null,
    token_expires_at: expiryFrom(tokenJson, now()),
    oauth_issuer: state.issuer,
    oauth_token_endpoint: state.token_endpoint,
    oauth_client_id: state.client_id,
    oauth_client_secret: state.client_secret,
    // WHICH redirect that client was registered with. A dynamically
    // registered client is bound to its redirect, so a later sign-in may
    // reuse this client id only while SILO still asks for the same one.
    oauth_redirect_uri: CALLBACK_URL,
    oauth_scope: tokenJson.scope || state.scope || null,
    registration_route: state.registration_route,
    needs_reauth: false,
    is_actions_only: state.is_actions_only === true,
    last_error: null,
    updated_at: stamp,
  };

  // The authority behind a SHARED connection is re-asked HERE, not trusted
  // from the state row. Minutes passed since the start function checked it,
  // the redirect carries no SILO session, and the write below is the service
  // role's -- so a person whose admin was removed in between, or a state row
  // reached any other way, must not land a credential the whole workspace
  // acts through. Found in review 2026-12-05.
  if (state.is_shared === true) {
    const { data: mayShare, error: shareError } = await admin
      .rpc('silo_mcp_user_may_share', { p_user: state.user_id, p_company: state.company_entity_id });
    if (shareError || mayShare !== true) return fail('not_permitted');
  }

  // The application this sign-in was started with, offered to the whole
  // workspace. Stored HERE and not by the start function, because only the
  // exchange above proves the secret: the authorize probe sees the client id
  // alone, so a mistyped secret would otherwise have become the workspace
  // default and failed for everybody afterwards (found in review, cycle 1).
  //
  // The authority is re-asked for the same reason a shared connection's is:
  // minutes have passed, the redirect carries no session, and the write is the
  // service role's. A refusal here does not throw the credential away -- the
  // person's own connection is still saved below; only the offer is dropped.
  if (state.share_client === true && state.catalog_slug && state.registration_route === 'own_client') {
    const { data: mayShare } = await admin
      .rpc('silo_mcp_user_may_share', { p_user: state.user_id, p_company: state.company_entity_id });
    if (mayShare === true) {
      const { error: putError } = await admin.rpc('silo_mcp_workspace_client_put', {
        p_company: state.company_entity_id,
        p_user: state.user_id,
        p_slug: state.catalog_slug,
        p_client_id: state.client_id,
        p_client_secret: state.client_secret,
        p_issuer: state.issuer,
        p_redirect_uri: CALLBACK_URL,
      });
      // Not a dead end: the person signed in, and that is what they came back
      // for. The offer is what failed, and it is recorded rather than shown,
      // because there is no page here to show it on.
      if (putError) {
        console.error('[mcp-oauth-callback] the workspace application was not saved', {
          company: state.company_entity_id,
          slug: state.catalog_slug,
          message: String(putError.message || putError).slice(0, 200),
        });
      }
    } else {
      console.error('[mcp-oauth-callback] the offer was dropped: not an admin at the callback', {
        company: state.company_entity_id, slug: state.catalog_slug,
      });
    }
  }

  let connectionId = state.connection_id || null;
  if (connectionId) {
    // Signing in again. The allowlist, the enabled flag and the owner are the
    // person's existing choices and are deliberately left alone: this replaces
    // a credential, it does not reconfigure a connection.
    const { error: updateError } = await admin
      .from('silo_mcp_connections')
      .update(row)
      .eq('id', connectionId)
      .eq('company_entity_id', state.company_entity_id);
    if (updateError) return fail('save_failed');
  } else {
    const { data: inserted, error: insertError } = await admin
      .from('silo_mcp_connections')
      .insert({
        ...row,
        // Whose account this is. A connection belongs to the person who signed
        // in; a shared one is deliberate and was asked for before the redirect.
        owner_user_id: state.is_shared ? null : state.user_id,
        created_by: state.user_id,
        // Off until its tools have been chosen. A connection that could act
        // the moment it is made is a connection nobody consented to the scope
        // of.
        enabled: false,
        tool_allowlist: [],
        write_allowlist: [],
      })
      .select('id')
      .maybeSingle();
    if (insertError || !inserted) {
      // A sign-in to a vendor already connected under the same label collides
      // on the per-owner unique index. That is not a dead end: it is almost
      // always the SAME vendor, connected by hand, now being signed in to
      // properly -- so adopt the row rather than refuse the credential the
      // person just went and fetched.
      const duplicate = String(insertError?.message || '').includes('silo_mcp_connections_owner_label_unique');
      if (!duplicate) return fail('save_failed');
      const adopted = await adoptByLabel({ admin, state, row });
      if (!adopted) return fail('already_connected');
      connectionId = adopted;
    } else {
      connectionId = inserted.id;
    }
  }

  // What the server offers, read once with the credential that was just
  // issued, so the person chooses from a real list rather than an empty one.
  // A server that will not answer is still CONNECTED -- the sign-in worked --
  // so the failure is recorded on the row and not turned into a dead end.
  try {
    const tools = await listTools({
      fetchImpl,
      url: state.server_url,
      token: accessToken,
      requestId: `connect:${connectionId}`,
    });
    await admin.from('silo_mcp_connections').update({
      last_ok_at: stamp,
      last_checked_at: stamp,
      last_error: null,
    }).eq('id', connectionId);
    await admin.from('silo_mcp_results').insert({
      company_entity_id: state.company_entity_id,
      connection_id: connectionId,
      source: state.label,
      tool_name: 'tools/list',
      payload: { tools },
      as_of: stamp,
      created_by: state.user_id,
    });
  } catch (error) {
    await admin.from('silo_mcp_connections').update({
      last_checked_at: stamp,
      last_error: String(error?.message || error).slice(0, 2000),
    }).eq('id', connectionId);
  }

  return Response.redirect(redirectTo(appUrl, { mcp_connected: connectionId }, returnPage), 302);
}
