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

export const DEFAULT_APP_URL = 'https://bbismblockay.github.io/financehub';

/** The two pages the module is mounted on. The state row carries a KEY, which
 *  this maps; nothing from the query string reaches a URL. An unknown or
 *  missing key lands on Ask SILO, which is where the directory lives. */
export const RETURN_PAGES = {
  'silo-chat': '/v2/silo-chat.html',
  integrations: '/v2/integrations.html',
};

export function redirectTo(appUrl, params, page) {
  const query = new URLSearchParams(params).toString();
  return `${appUrl}${RETURN_PAGES[page] || RETURN_PAGES['silo-chat']}?${query}`;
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
      // A second sign-in to a vendor already connected under the same label
      // collides on the per-owner unique index. Say so plainly rather than
      // leaving the person at a blank error.
      const duplicate = String(insertError?.message || '').includes('silo_mcp_connections_owner_label_unique');
      return fail(duplicate ? 'already_connected' : 'save_failed');
    }
    connectionId = inserted.id;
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
