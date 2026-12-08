// How SILO signs in to somebody else's MCP server, with no developer
// application anywhere.
//
// Nothing in this file knows a vendor. Everything it does is driven by what
// the server itself advertises, in this order (the order the 2026-07-28 spec
// gives, and the order Blake asked for -- least setup first):
//
//   1. CIMD   -- the authorization server says client_id_metadata_document_
//                supported, so SILO's client id is simply the URL of the JSON
//                document it publishes at get-silo.com. No registration at
//                all, and the document is portable across every server that
//                supports it.
//   2. DCR    -- deprecated in the spec but widely deployed: register once,
//                keep the client id and secret on the connection, keyed to
//                the issuer that produced them.
//   3. own_client -- the server's authorization server supports neither, so
//                the CUSTOMER registers an application in their own account
//                and gives SILO its client id. Their IT does it once.
//
// It is also where a token is refreshed, in ONE place, because three call
// sites read a connection's token and all three must behave the same when the
// vendor has stopped honouring it.

// SILO's client identity document. Its URL IS the client id: the authorization
// server fetches it, checks that the document's own client_id matches the URL
// exactly, and shows the person "SILO" on the consent screen. It lives under
// assets/, which the static site's build copies whole -- not at the repo root,
// where the build copies only the files it names one by one, and not under a
// dot-directory, which no static host is guaranteed to publish.
export const CLIENT_DOCUMENT_URL = 'https://get-silo.com/assets/mcp-client.json';

/**
 * Where a vendor returns the person, and the redirect SILO asks for.
 *
 * ON THE SAME HOST AS THE CLIENT DOCUMENT, and that is the whole point.
 * Measured 2026-12-05, after the document was finally served: of the fifteen
 * client-document vendors reachable from here, eleven accepted a redirect on
 * supabase.co and FOUR refused it outright, requiring the redirect's host to
 * match the client id's. Resend says so in as many words -- "Redirect URI host
 * must match the client_id host (get-silo.com)" -- and ShipStation, Canva and
 * Mailchimp refuse the redirect too. The spec has no same-origin rule, and
 * these four enforce one anyway; Resend is SILO's own test sender.
 *
 * So every sign-in returns to one page on get-silo.com, which forwards the
 * code to the function below. One redirect for every vendor rather than a
 * branch per vendor, which is the standing rule. The page holds no secret and
 * loads no session: the code it forwards is useless without the PKCE verifier,
 * which never leaves the database.
 *
 * The token exchange must present the SAME redirect_uri as the authorization
 * request (RFC 6749 4.1.3), which is why one constant serves the authorize
 * URL, the dynamic registration and the exchange.
 *
 * AND IT IS THE ONLY REDIRECT THE DOCUMENT LISTS. Resend validates every
 * entry in that list, not just the one a request asks for: with the function's
 * own URL still listed as a second redirect it refused the sign-in and named
 * THAT url -- a url the request did not contain -- in its error. So a second
 * entry on another host does not sit there harmlessly as a fallback; it
 * invalidates the whole document at such a vendor. Measured 2026-12-05 by
 * reading the refusal rather than assuming one.
 */
export const CALLBACK_URL = 'https://get-silo.com/oauth/mcp-callback.html';

/** Where that page forwards to: the function that actually consumes the state
 *  row and exchanges the code. Never sent to a vendor. */
export const CALLBACK_FUNCTION_URL =
  'https://mkquclffrvlzyecnabyf.supabase.co/functions/v1/mcp-oauth-callback';

/** The vendor said no, or said something SILO will not act on. The message is
 *  shown to the person, so it says what to do rather than what broke. */
export class ConnectError extends Error {
  constructor(message, { status = 400, code = 'connect_failed', oauthError = null, transient = false } = {}) {
    super(message);
    this.name = 'ConnectError';
    this.status = status;
    this.code = code;
    // The vendor's own `error` value from an OAuth error response (RFC 6749
    // 5.2), where there was one, and whether the failure was a transport or
    // server-side problem rather than a judgement about the credential.
    // `ensureFreshToken` decides whether to keep a sign-in on these two, so
    // they are carried rather than flattened into the message.
    this.oauthError = oauthError;
    this.transient = transient;
  }
}

const JSON_ACCEPT = { accept: 'application/json' };

// A discovery or token request must not be able to walk SILO into somebody
// else's network: https only, a real host, and no redirect followed.
export function assertSafeUrl(raw, what = 'server') {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new ConnectError(`That ${what} address is not a URL.`, { code: 'bad_url' });
  }
  if (url.protocol !== 'https:') {
    throw new ConnectError(`SILO can only reach an https ${what}.`, { code: 'bad_url' });
  }
  if (!url.hostname.includes('.') || url.hostname === 'localhost') {
    throw new ConnectError(`SILO is hosted, so it cannot reach a ${what} on your own machine.`, { code: 'bad_url' });
  }
  return url;
}

async function getJson(fetchImpl, url, { timeoutMs = 10000 } = {}) {
  assertSafeUrl(url, 'address');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: JSON_ACCEPT,
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** RFC 9728: the protected-resource metadata path carries the resource's own
 *  path, so a server at /mcp is described at
 *  /.well-known/oauth-protected-resource/mcp. Servers differ on whether they
 *  publish the path-suffixed form, the bare one, or both, so both are tried.
 *  Measured 2026-12-05: Klaviyo publishes only the suffixed form, Resend only
 *  the bare one. */
export function protectedResourceUrls(serverUrl) {
  const url = assertSafeUrl(serverUrl);
  const base = `${url.protocol}//${url.host}`;
  const path = url.pathname && url.pathname !== '/' ? url.pathname.replace(/\/$/, '') : '';
  const out = [];
  if (path) out.push(`${base}/.well-known/oauth-protected-resource${path}`);
  out.push(`${base}/.well-known/oauth-protected-resource`);
  return out;
}

/** RFC 8414 puts the path of an issuer BETWEEN the well-known segment and the
 *  rest; OpenID puts it after. Both are tried, because deployed servers use
 *  both. */
export function authServerMetadataUrls(issuer) {
  const url = assertSafeUrl(issuer, 'sign-in address');
  const base = `${url.protocol}//${url.host}`;
  const path = url.pathname && url.pathname !== '/' ? url.pathname.replace(/\/$/, '') : '';
  return [
    `${base}/.well-known/oauth-authorization-server${path}`,
    `${base}/.well-known/openid-configuration${path}`,
    `${base}${path}/.well-known/openid-configuration`,
  ];
}

/** Everything the sign-in needs, read from the server itself. Returns null for
 *  a server that advertises no OAuth at all -- which is not an error: it is a
 *  server whose credential is pasted. */
export async function discover({ fetchImpl, serverUrl }) {
  let resource = null;
  for (const candidate of protectedResourceUrls(serverUrl)) {
    resource = await getJson(fetchImpl, candidate);
    if (resource && Array.isArray(resource.authorization_servers)) break;
    resource = null;
  }

  // A server with no protected-resource document may still sit behind an
  // authorization server at its own origin; that is the older shape and it is
  // worth one look before giving up.
  const issuers = resource?.authorization_servers?.length
    ? resource.authorization_servers
    : [new URL(String(serverUrl)).origin];

  for (const issuer of issuers) {
    for (const candidate of authServerMetadataUrls(issuer)) {
      const meta = await getJson(fetchImpl, candidate);
      if (!meta?.authorization_endpoint || !meta?.token_endpoint) continue;
      return {
        resource: resource?.resource || null,
        scopesSupported: resource?.scopes_supported || meta.scopes_supported || [],
        issuer: meta.issuer || issuer,
        authorizationEndpoint: meta.authorization_endpoint,
        tokenEndpoint: meta.token_endpoint,
        registrationEndpoint: meta.registration_endpoint || null,
        supportsCimd: meta.client_id_metadata_document_supported === true,
        codeChallengeMethods: meta.code_challenge_methods_supported || [],
      };
    }
  }
  return null;
}

/** Which rung this server puts SILO on, and the client id that comes with it.
 *  ownClientId is what the customer supplied for a server that supports
 *  neither mechanism; without it such a server cannot be connected, and the
 *  refusal says so rather than failing later at the vendor. */
export async function resolveClient({ fetchImpl, metadata, ownClientId, ownClientSecret, label, scope }) {
  if (ownClientId) {
    if (!await authorizeAccepts({ fetchImpl, metadata, clientId: ownClientId, scope })) {
      throw new ConnectError(
        `${label} will not return anyone to SILO from that application. Add ${CALLBACK_URL} as a redirect URI on it in your ${label} account, then sign in again.`,
        { status: 409, code: 'redirect_not_registered' },
      );
    }
    return { route: 'own_client', clientId: ownClientId, clientSecret: ownClientSecret || null };
  }
  if (metadata.supportsCimd
      && await authorizeAccepts({ fetchImpl, metadata, clientId: CLIENT_DOCUMENT_URL, scope })) {
    return { route: 'cimd', clientId: CLIENT_DOCUMENT_URL, clientSecret: null };
  }
  if (metadata.registrationEndpoint) {
    const registered = await registerClient({ fetchImpl, metadata });
    // REGISTERING IS NOT PERMISSION. Measured on Canva, 2026-12-05: it accepts
    // the registration, echoes SILO's redirect back in the response, and its
    // authorization endpoint then refuses that same address -- while accepting
    // a loopback one, because its self-service sign-in is built for MCP
    // clients running on a person's own machine, not for a hosted one. So the
    // client SILO just registered is asked about too, and a refusal is said
    // here rather than in a page the person can do nothing with. The
    // registration left behind at the vendor is the cost of finding out; there
    // is no way to know without asking.
    if (!await authorizeAccepts({ fetchImpl, metadata, clientId: registered.client_id, scope })) {
      throw new ConnectError(
        `${label} signed SILO up and then refused the address it had just accepted, so its sign-in is only open to an application ${label} has approved. If you have one in your own ${label} account, paste its client id here.`,
        { status: 409, code: 'redirect_not_allowed' },
      );
    }
    return { route: 'dcr', clientId: registered.client_id, clientSecret: registered.client_secret || null };
  }
  throw new ConnectError(
    `${label} needs an application registered in your own ${label} account before SILO can sign in. Your IT can make one, then paste its client id here.`,
    { status: 409, code: 'needs_own_client' },
  );
}

/** Whether this server will actually ACCEPT a sign-in by this client, asked
 *  before the person is sent anywhere.
 *
 *  NOTHING A SERVER SAYS ABOUT ITSELF IS A PROMISE, at either rung. Measured
 *  2026-12-05: Canva advertises client_id_metadata_document_supported and then
 *  refuses the redirect for it ("Invalid redirect URI."); it also ACCEPTS a
 *  dynamic registration carrying that redirect, echoes it back, and refuses it
 *  at the authorization endpoint anyway. Either taken on faith sent the person
 *  to a refusal they could do nothing about -- and SILO never saw it, because
 *  it happens in their browser after the redirect, which is exactly the
 *  failure a person reports as "it opened and then said no". The
 *  authorization endpoint is the only thing whose answer is the real answer,
 *  so every client SILO is about to use is put to it.
 *
 *  So ask the authorization endpoint first, with a throwaway verifier and
 *  state so a leaked probe can be exchanged for nothing, and follow no
 *  redirect: the point is the status, not the login page behind it. A 4xx is
 *  the rung being closed to SILO, and resolveClient steps down to the next
 *  one.
 *
 *  THE SAME ASYMMETRY GOVERNS THIS AS A REFRESH (see refreshWasRefused): only
 *  the vendor saying no moves SILO off the advertised rung. A timeout, a
 *  reset, a 5xx or a redirect this runtime reports opaquely all keep it,
 *  because downgrading on a bad minute would register a client nobody needed
 *  and pin the connection to the deprecated rung for the life of that
 *  connection, while staying costs one failed sign-in the person can retry.
 *
 *  AND NOT EVERY 4xx IS A VERDICT. Review cycle 1 caught the first version of
 *  this reading a 429 as a refusal: rate limiting says the vendor would not
 *  answer, not that it rejected the document, and `refreshWasRefused` already
 *  counts a 429 as a bad minute. 408, 425 and 429 join it -- a timeout, a
 *  replay to retry, and too many requests are all the vendor asking to be
 *  asked again.
 */
/** 4xx answers that are the vendor declining to answer rather than judging
 *  what SILO sent: a request timeout, "retry with the same body", and rate
 *  limiting. Kept beside the refresh's own transient list on purpose. */
const REASKABLE_STATUSES = new Set([408, 425, 429]);

export async function authorizeAccepts({ fetchImpl, metadata, clientId, scope, timeoutMs = 10000 }) {
  let probe;
  try {
    probe = await authorizeUrl({
      metadata,
      clientId,
      verifier: randomToken(32),
      nonce: randomToken(16),
      scope,
    });
    assertSafeUrl(probe, 'sign-in address');
  } catch {
    return true;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(probe, {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'application/json, text/html' },
      signal: controller.signal,
    });
    if (REASKABLE_STATUSES.has(res.status)) return true;
    return !(res.status >= 400 && res.status < 500);
  } catch {
    return true;
  } finally {
    clearTimeout(timer);
  }
}

/** RFC 7591. application_type matters: omitted, an OIDC server defaults to
 *  "web", and a server that enforces OIDC redirect rules then rejects the
 *  registration. SILO is a hosted web application, so it says so. */
export async function registerClient({ fetchImpl, metadata, timeoutMs = 12000 }) {
  assertSafeUrl(metadata.registrationEndpoint, 'sign-up address');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(metadata.registrationEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...JSON_ACCEPT },
      signal: controller.signal,
      body: JSON.stringify({
        client_name: 'SILO',
        client_uri: 'https://get-silo.com',
        logo_uri: 'https://get-silo.com/assets/silo-icon.png',
        redirect_uris: [CALLBACK_URL],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        application_type: 'web',
      }),
    });
  } catch {
    throw new ConnectError('That server did not answer when SILO introduced itself.', { status: 502, code: 'register_failed' });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  if (!res.ok) {
    throw new ConnectError(`That server would not let SILO sign in (${res.status}).`, { status: 502, code: 'register_failed' });
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ConnectError('That server answered something SILO could not read.', { status: 502, code: 'register_failed' });
  }
  if (!body?.client_id) {
    throw new ConnectError('That server did not give SILO an identity to sign in with.', { status: 502, code: 'register_failed' });
  }
  return body;
}

// ---- PKCE ------------------------------------------------------------------

export function base64Url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomToken(bytes = 32) {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function challengeFor(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/** Extra authorize parameters a server needs that no standard document
 *  advertises. Live, 2026-12-08: an authorization server issues a refresh token
 *  only when the request carries `access_type=offline` (and re-issues one only
 *  with `prompt=consent`); it publishes neither fact, so the connection held an
 *  access token and nothing to renew it with, and asked for a sign-in every
 *  hour. Which server needs what is DATA (silo_mcp_catalog.authorize_params),
 *  never a host name here.
 *
 *  The parameters SILO itself sets are the security of the flow: the client,
 *  where the code is sent, the state that ties the answer to the request, PKCE,
 *  the scope and the resource. A directory row may ADD to a request and may
 *  never replace one of those, so they are refused here as well as by the
 *  table's CHECK. */
export const RESERVED_AUTHORIZE_PARAMS = Object.freeze([
  'response_type', 'client_id', 'client_secret', 'redirect_uri', 'state', 'scope', 'resource',
  'code_challenge', 'code_challenge_method', 'code', 'code_verifier', 'nonce', 'request', 'request_uri',
  'response_mode', 'login_hint', 'id_token_hint',
]);
const AUTHORIZE_PARAM_KEY = /^[a-z][a-z0-9_]{0,39}$/;
const AUTHORIZE_PARAM_VALUE = /^[A-Za-z0-9_.\- ]{1,80}$/;

export function cleanAuthorizeParams(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (Object.keys(out).length >= 8) break;
    if (!AUTHORIZE_PARAM_KEY.test(key) || RESERVED_AUTHORIZE_PARAMS.includes(key)) continue;
    if (typeof value !== 'string' || !AUTHORIZE_PARAM_VALUE.test(value)) continue;
    out[key] = value;
  }
  return out;
}

/** The URL the person is sent to. `resource` is RFC 8707 and the MCP spec asks
 *  for it: it binds the token to this one server, so a token minted for one
 *  resource cannot be replayed at another. */
export async function authorizeUrl({ metadata, clientId, verifier, nonce, scope, extraParams = null }) {
  const url = new URL(metadata.authorizationEndpoint);
  // What the directory says this server's sign-in needs beyond the standard:
  // set FIRST, so nothing below can be displaced by it.
  for (const [key, value] of Object.entries(cleanAuthorizeParams(extraParams))) {
    url.searchParams.set(key, value);
  }
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', CALLBACK_URL);
  url.searchParams.set('state', nonce);
  url.searchParams.set('code_challenge', await challengeFor(verifier));
  url.searchParams.set('code_challenge_method', 'S256');
  if (scope) url.searchParams.set('scope', scope);
  if (metadata.resource) url.searchParams.set('resource', metadata.resource);
  return url.toString();
}

// ---- Tokens ----------------------------------------------------------------

/** One token request, for both the authorization-code exchange and the
 *  refresh. A client with a secret authenticates with it; a public client
 *  (token_endpoint_auth_method "none", which is what CIMD and SILO's DCR
 *  registration use) sends only the client id, and PKCE is what proves it. */
export async function requestToken({ fetchImpl, tokenEndpoint, clientId, clientSecret, params, timeoutMs = 15000 }) {
  assertSafeUrl(tokenEndpoint, 'sign-in address');
  const body = new URLSearchParams({ ...params, client_id: clientId });
  const headers = { 'content-type': 'application/x-www-form-urlencoded', ...JSON_ACCEPT };
  if (clientSecret) {
    headers.authorization = `Basic ${btoa(`${clientId}:${clientSecret}`)}`;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(tokenEndpoint, { method: 'POST', headers, body: body.toString(), signal: controller.signal });
  } catch {
    // No answer at all: a timeout, a reset, DNS. This says NOTHING about the
    // credential we sent, so it is marked transient and a refresh keeps the
    // sign-in rather than clearing it.
    throw new ConnectError('The sign-in did not finish: that server did not answer.', {
      status: 502,
      code: 'token_failed',
      transient: true,
    });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* handled below */ }
  if (!res.ok || !json?.access_token) {
    const reason = json?.error_description || json?.error || `${res.status}`;
    const oauthError = typeof json?.error === 'string' ? json.error : null;
    // A 400 or 401 is the vendor judging what we sent; anything else (429,
    // 500, 502, 503, a 200 with no token) is the vendor's own trouble and
    // carries no verdict on the credential.
    const judged = res.status === 400 || res.status === 401;
    throw new ConnectError(`That server refused the sign-in (${String(reason).slice(0, 120)}).`, {
      status: judged ? 401 : 502,
      code: 'token_failed',
      oauthError,
      transient: !judged,
    });
  }
  return json;
}

/** When a token says it expires, as a timestamp. A server that says nothing
 *  gets null, which means "do not pre-emptively refresh" -- never "fresh
 *  forever", because the call path treats a 401 as the answer either way. */
export function expiryFrom(tokenJson, now = new Date()) {
  const seconds = Number(tokenJson?.expires_in);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(now.getTime() + seconds * 1000).toISOString();
}

// How long before expiry a token is refreshed. Two minutes covers the round
// trip plus the call it is about to make.
export const REFRESH_WINDOW_MS = 2 * 60 * 1000;

export function tokenIsStale(connection, now = new Date()) {
  if (!connection?.token_expires_at) return false;
  const expires = Date.parse(connection.token_expires_at);
  if (!Number.isFinite(expires)) return false;
  return expires - now.getTime() <= REFRESH_WINDOW_MS;
}

// OAuth error codes that are the vendor's own trouble, or OUR mistake, rather
// than a verdict on the credential we sent. A vendor may return any of these
// with a 400, which otherwise reads as a refusal.
//   server_error / temporarily_unavailable: RFC 6749 4.1.2.1, the vendor is
//     having trouble;
//   invalid_request: the request was malformed -- a bug on SILO's side, and
//     the stored credential is untouched by it;
//   slow_down: RFC 8628, back off and retry.
const TRANSIENT_OAUTH_ERRORS = new Set(['server_error', 'temporarily_unavailable', 'invalid_request', 'slow_down']);

/**
 * Did the vendor CONFIRM that this credential is no longer usable?
 *
 * Only a confirmed refusal may clear a sign-in. A timeout, a reset, a 429, a
 * 500, a 503, a malformed answer, or a 400 carrying `server_error` are all
 * the vendor being unreachable or unwell, and a refresh token is not dead
 * because the vendor had a bad minute. Clearing on those made a brief outage
 * cost every person in the workspace a reconnect -- found by Blake's read of
 * PR #1540, 2026-12-05.
 *
 * The bar is deliberately asymmetric. A false "dead" costs the person a
 * reconnect they did not need; a false "transient" costs one failed call,
 * because a credential that really is dead is caught the next time the server
 * itself answers 401 and `markNeedsReauth` records it there. So anything
 * ambiguous is treated as transient.
 */
export function refreshWasRefused(error) {
  if (error?.transient === true) return false;
  if (error?.status !== 401) return false;
  if (error?.oauthError && TRANSIENT_OAUTH_ERRORS.has(error.oauthError)) return false;
  return true;
}

/**
 * The token to call with, refreshed first if it is about to expire.
 *
 * This is the only place a refresh happens. Three outcomes, and each is
 * written down rather than guessed at:
 *   - nothing to do: the token is not near expiry, or there is no refresh
 *     token to use, so the stored one is returned as it is;
 *   - refreshed: the new token is stored with its new expiry, and
 *     needs_reauth is cleared;
 *   - refused: the vendor CONFIRMED the credential is dead, so the tokens are
 *     CLEARED and needs_reauth is set, the page offers a sign-in rather than a
 *     retry, and the caller is told plainly. Nothing is retried behind the
 *     person's back;
 *   - unreachable: the vendor timed out, reset, or answered 5xx. The sign-in
 *     is KEPT exactly as it is, only the error is recorded, and the caller is
 *     told to try again. See refreshWasRefused above for why those two are
 *     not the same thing.
 */
export async function ensureFreshToken({ admin, connection, fetchImpl, now = () => new Date() }) {
  if (!connection?.auth_token) {
    throw new ConnectError(`${connection?.label || 'That connection'} needs signing in again.`, { status: 409, code: 'needs_reauth' });
  }
  if (!tokenIsStale(connection, now()) || !connection.refresh_token || !connection.oauth_token_endpoint) {
    return connection.auth_token;
  }

  // Every write below carries `.eq('refresh_token', <the one we read>)`: a
  // compare-and-swap on the exact credential this request set out to renew.
  // Two requests can reach here at once -- a read and a send, two sends, the
  // probe and either -- and a vendor that ROTATES its refresh token leaves the
  // loser holding one the vendor has already retired. Without the predicate
  // the loser's refusal would clear a credential that had just been renewed
  // successfully, and the connection would go dead while nothing was wrong
  // with it. Found in review 2026-12-05.
  const held = connection.refresh_token;

  let tokenJson;
  try {
    tokenJson = await requestToken({
      fetchImpl,
      tokenEndpoint: connection.oauth_token_endpoint,
      clientId: connection.oauth_client_id,
      clientSecret: connection.oauth_client_secret,
      params: { grant_type: 'refresh_token', refresh_token: held },
    });
  } catch (error) {
    if (!refreshWasRefused(error)) {
      // The vendor did not answer, or answered with its own trouble. The
      // credential is very probably still good, so NOTHING about it is
      // touched: no clear, and needs_reauth is left as it stands, because
      // setting it would put a healthy connection behind a Sign in button on
      // the strength of an outage.
      //
      // Somebody else may have renewed while we were waiting, in which case
      // their token is the one to use.
      const won = await rereadToken({ admin, connection, now });
      if (won) return won;
      // Only the error is recorded, and on the same compare-and-swap, so a
      // request whose credential has since been replaced cannot stamp a stale
      // failure onto the new one. A write that misses or errors here changes
      // nothing that matters -- the refusal below is reached either way -- so
      // its result is deliberately not acted on.
      const { error: noteError } = await admin.from('silo_mcp_connections').update({
        last_error: `Could not reach ${connection.label} to renew the sign-in: ${String(error?.message || error).slice(0, 240)}`,
        last_checked_at: now().toISOString(),
        updated_at: now().toISOString(),
      }).eq('id', connection.id).eq('refresh_token', held);
      if (noteError) {
        console.error('[mcp] an unreachable renewal could not be recorded', {
          connection: connection.id,
          message: String(noteError.message || noteError),
        });
      }
      throw new ConnectError(
        `${connection.label} could not be reached to renew the sign-in, so nothing was done. Try again in a few minutes; the connection is still in place.`,
        { status: 503, code: 'refresh_unavailable' },
      );
    }

    const { data: cleared, error: clearError } = await admin.from('silo_mcp_connections').update({
      auth_token: null,
      refresh_token: null,
      token_expires_at: null,
      needs_reauth: true,
      last_error: `Sign-in expired: ${String(error?.message || error).slice(0, 300)}`,
      last_checked_at: now().toISOString(),
      updated_at: now().toISOString(),
    }).eq('id', connection.id).eq('refresh_token', held).select('id');

    // Either a miss OR an error means our clear did not land, and in both
    // cases the question is the same: does the row hold a credential that
    // works? Our refusal is about `held`, which may no longer be the stored
    // token -- that is the whole reason cycle 1 added this recovery, and
    // gating it on `clearError` took it away in exactly the race it exists
    // for (a rotating vendor, the winner storing a fresh pair, our clear
    // failing transiently): the person would be told to sign in again while a
    // healthy credential sat in the row, and nothing would have been marked.
    // Re-reading is strictly safer than not: where nobody won, the row still
    // holds the stale token we read, rereadToken answers null, and the
    // refusal below is reached anyway.
    if (clearError || !cleared || cleared.length === 0) {
      const won = await rereadToken({ admin, connection, now });
      if (won) return won;
      // Nobody else won and our clear did not land, so the row still says the
      // connection is healthy while this sign-in is dead. Nothing here can
      // fix that, but it must be diagnosable rather than silent.
      if (clearError) {
        console.error('[mcp] a refused refresh could not be recorded', {
          connection: connection.id,
          message: String(clearError.message || clearError),
        });
      }
    }
    throw new ConnectError(
      `${connection.label} needs signing in again, so nothing was done. Open Integrations and press Sign in.`,
      { status: 409, code: 'needs_reauth' },
    );
  }

  const fresh = tokenJson.access_token;
  // Did the vendor hand back a NEW refresh token? If it did, the one we hold
  // is retired the moment it answers, and the replacement exists nowhere but
  // in this variable until the write below lands.
  const rotated = Boolean(tokenJson.refresh_token) && tokenJson.refresh_token !== held;
  const { data: stored, error: storeError } = await admin.from('silo_mcp_connections').update({
    auth_token: fresh,
    // A server that rotates its refresh token sends a new one; one that does
    // not sends none, and the stored one stays valid.
    refresh_token: tokenJson.refresh_token || held,
    token_expires_at: expiryFrom(tokenJson, now()),
    needs_reauth: false,
    // A renewed connection must not keep showing the failure that preceded
    // it; the page renders last_error whenever it is set.
    last_error: null,
    updated_at: now().toISOString(),
  }).eq('id', connection.id).eq('refresh_token', held).select('id');

  // Again: an error is not a miss. Separating the two matters most here,
  // because the two have opposite meanings. A MISS means somebody else holds
  // a credential that works, so use theirs. An ERROR means nobody persisted
  // anything -- and where the vendor ROTATED, the refresh token still stored
  // has just been retired by the vendor, so the next call would present a
  // dead token and clear the connection into "sign in again". Returning the
  // access token here would hide that behind one call that happened to work.
  // Found in review 2026-12-05, cycle 2.
  if (storeError || !stored || stored.length === 0) {
    // Our conditional write did not land. Where the credential did NOT
    // rotate, nothing was lost that the next call will not redo: the stored
    // refresh token was never retired, so this access token is still usable
    // and a later refresh will renew it again.
    if (!rotated) {
      if (!storeError) {
        // A clean miss: somebody else holds a credential, and where they do
        // it is the live one.
        const won = await rereadToken({ admin, connection, now });
        if (won) return won;
      }
      return fresh;
    }

    // The vendor ROTATED, so the refresh token still in the row was retired
    // the moment it answered us. Leaving it there would guarantee the next
    // call fails -- "try again" would be advice that cannot work.
    if (!storeError) {
      const won = await rereadToken({ admin, connection, now });
      if (won) return won;
    }
    // Nothing usable is stored and the pair we were issued exists only here,
    // so try once more to persist it rather than let the connection die
    // holding a token the vendor has retired.
    //
    // Still a COMPARE-AND-SWAP, on the same token, and that matters: a write
    // error says nothing about whether somebody else landed in between, and
    // rereadToken judges the stored ACCESS token -- it is silent about the
    // stored REFRESH token, which may be newer and perfectly good. Writing by
    // id would overwrite that, and on a vendor with reuse detection the
    // replacement is already retired, so the connection dies. Where the row
    // still holds what we read, nobody wrote and this lands; where it does
    // not, somebody did, and theirs stands.
    const { data: healed, error: healError } = await admin.from('silo_mcp_connections').update({
      auth_token: fresh,
      refresh_token: tokenJson.refresh_token,
      token_expires_at: expiryFrom(tokenJson, now()),
      needs_reauth: false,
      // A connection that works must not keep rendering the failure that
      // preceded it: the page shows last_error unconditionally.
      last_error: null,
      updated_at: now().toISOString(),
    }).eq('id', connection.id).eq('refresh_token', held).select('id');
    if (!healError && healed && healed.length > 0) return fresh;

    // Somebody else holds the row. If what they left is usable, it is the
    // live credential and ours is the one to drop.
    const theirs = await rereadToken({ admin, connection, now });
    if (theirs) return theirs;

    throw new ConnectError(
      `${connection.label} was renewed but SILO could not save it, so nothing was done. Try again.`,
      { status: 503, code: 'token_not_saved' },
    );
  }
  return fresh;
}

/** What is stored for this connection right now, if it is usable. Called when
 *  a compare-and-swap did not land, to find out whether somebody else holds a
 *  credential that works.
 *
 *  It judges the stored ACCESS token and nothing else. A null answer means
 *  "there is no token here to use", NOT "whatever is here is wrong" -- the
 *  stored refresh token may be newer than ours and perfectly good. Every
 *  caller treats it that way: none of them writes by id on the strength of a
 *  null. */
async function rereadToken({ admin, connection, now }) {
  const { data: current } = await admin
    .from('silo_mcp_connections')
    .select('auth_token,token_expires_at,needs_reauth')
    .eq('id', connection.id)
    .maybeSingle();
  if (!current || !current.auth_token || current.needs_reauth === true) return null;
  if (tokenIsStale(current, now())) return null;
  return current.auth_token;
}

/** A 401 from the server itself, after a token that looked fresh. Same
 *  destination as a refused refresh: the person signs in again.
 *
 *  The same compare-and-swap, for the same reason: the 401 is about the token
 *  THIS request used, and if another request has since renewed the connection
 *  that token is no longer the stored one. Marking the connection then would
 *  put a working connection into "sign in again" on the strength of a
 *  credential nobody is using any more. Where the token is unknown (a
 *  connection read without it) the predicate is skipped, which is the old
 *  behaviour. */
export async function markNeedsReauth({ admin, connection, reason, now = () => new Date() }) {
  let update = admin.from('silo_mcp_connections').update({
    needs_reauth: true,
    last_error: String(reason || 'Sign-in rejected').slice(0, 2000),
    last_checked_at: now().toISOString(),
    updated_at: now().toISOString(),
  }).eq('id', connection.id);
  if (connection?.auth_token) update = update.eq('auth_token', connection.auth_token);
  const { error } = await update;
  // A mark that did not land leaves the page showing a connection as healthy
  // while every action through it is refused. Nothing here can fix that --
  // the caller is already in a failure path -- but it must be visible rather
  // than swallowed, and the caller is told so it can say so.
  if (error) {
    console.error('[mcp] could not mark a connection as needing a sign-in', {
      connection: connection?.id,
      message: String(error.message || error),
    });
    return false;
  }
  return true;
}
