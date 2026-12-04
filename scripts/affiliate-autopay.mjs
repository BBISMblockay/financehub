// The Friday affiliate auto-pay run, driven from GitHub Actions.
//
// No database key is loaded by this process and no money decision is made
// here. It holds a GitHub OIDC identity and a cursor, and that is all: the
// edge function builds (in the database), sends (through the same PayPal
// path the Money tab uses) and re-reads what has not settled.
//
// Three phases in order, because each depends on the one before:
//   build    one program per call -- approve what the rule allows
//   send     one approved payout per call, until there are none left
//   refresh  re-ask PayPal about every attempt still open, a page at a time
//
// One program and one payout PER CALL, with the cursor here rather than in
// the function: the money lock is an advisory transaction lock, so a single
// call across every tenant would hold them all at once, and a payment call
// that hangs must cost this run one payout rather than the whole loop.
//
// A failure in `send` for ONE payout does not stop the loop. One workspace
// with a disconnected PayPal, or one affiliate with no address, must not
// leave everybody else unpaid for a week.
import { pathToFileURL } from 'node:url';

const uuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);

// The function's own vocabulary. Anything else is reported as a generic
// failure rather than printed: a provider message can name an affiliate's
// email address, and a workflow log on a public repository is public.
const SAFE_CODES = new Set([
  'method_not_allowed', 'scheduler_identity_rejected', 'autopay_disabled', 'invalid_request',
  'autopay_run_failed', 'program_discovery_failed', 'payout_discovery_failed',
  'paypal_not_connected', 'claim_refused', 'paypal_unconfirmed', 'refresh_failed',
]);
const code = (c) => (SAFE_CODES.has(c) ? c : 'request_failed');

export async function githubIdentityToken(audience, { env = process.env, fetchImpl = fetch } = {}) {
  const endpoint = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const credential = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!endpoint || !credential) throw new Error('GitHub OIDC unavailable: workflow needs id-token: write');
  const request = new URL(endpoint);
  if (request.protocol !== 'https:' || request.username || request.password) throw new Error('Invalid GitHub OIDC endpoint');
  request.searchParams.set('audience', audience);
  try {
    const response = await fetchImpl(request, {
      headers: { Authorization: `Bearer ${credential}` },
      signal: AbortSignal.timeout(30_000), redirect: 'error',
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || typeof body?.value !== 'string' || !body.value) throw new Error();
    return body.value;
  } catch { throw new Error('GitHub OIDC token request failed'); }
}

export async function runAffiliateAutopay({ url, getToken = githubIdentityToken, fetchImpl = fetch }) {
  const base = new URL(url);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('Invalid Supabase URL');
  }
  const endpoint = new URL('/functions/v1/affiliate-payouts-scheduled', base);

  // Renewed for every call: a long run must not reuse an expired identity.
  const call = async (payload) => {
    const token = await getToken(endpoint.href);
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'x-silo-scheduler-token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(145_000), redirect: 'error',
      });
    } catch {
      // A payment call that did not answer is NOT a failed payment. The
      // attempt row is already `unknown`, which blocks another attempt until
      // somebody or the refresh phase asks PayPal what happened.
      throw new Error('Auto-pay response unconfirmed; the attempt is recorded and will be reconciled');
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`Auto-pay rejected (${response.status}): ${code(body?.error_code)}`);
    if (!body || typeof body !== 'object') throw new Error('Invalid auto-pay response');
    return body;
  };

  // Build, one program at a time.
  const built = [];
  let since = null;
  for (let i = 0; i < 500; i += 1) {
    const body = await call({ phase: 'build', ...(since ? { after: since } : {}) });
    if (body.done === true) break;
    if (body.done !== false || !uuid(body.program_id) || (since && body.program_id <= since)) {
      throw new Error('Invalid auto-pay response');
    }
    built.push(body);
    since = body.program_id;
  }
  const build = {
    programs: built.length,
    approved: built.reduce((n, b) => n + (Number(b.approved) || 0), 0),
    over_ceiling: built.reduce((n, b) => n + (Number(b.over_ceiling) || 0), 0),
    errored: built.reduce((n, b) => n + (Number(b.errored) || 0), 0),
  };

  const sent = [];
  let after = null;
  // Bounded so a cursor bug cannot loop forever against a payment API.
  for (let i = 0; i < 500; i += 1) {
    const body = await call({ phase: 'send', ...(after ? { after } : {}) });
    if (body.done === true) break;
    if (body.done !== false || !uuid(body.payout_id) || (after && body.payout_id <= after)) {
      throw new Error('Invalid auto-pay response');
    }
    sent.push({
      payout_id: body.payout_id,
      sent: body.sent === true,
      ...(typeof body.state === 'string' ? { state: body.state } : {}),
      ...(body.error_code ? { error_code: code(body.error_code) } : {}),
    });
    after = body.payout_id;
  }

  // Refresh, paged to the end. A fixed window of the oldest open attempts
  // would re-read the same rows every week and never reach a newer one that
  // PayPal has since returned, so the cursor is walked until the function
  // says there is nothing behind it.
  const refresh = { open: 0, checked: 0, changed: 0, failed: 0, stuck: 0 };
  let openAfter = null;
  for (let i = 0; i < 500; i += 1) {
    const body = await call({ phase: 'refresh', ...(openAfter ? { after: openAfter } : {}) });
    refresh.open += Number(body.open) || 0;
    refresh.checked += Number(body.checked) || 0;
    refresh.changed += Number(body.changed) || 0;
    refresh.failed += Number(body.failed) || 0;
    refresh.stuck += Number(body.stuck) || 0;
    if (body.done !== false) break;
    if (!uuid(body.after) || (openAfter && body.after <= openAfter)) {
      throw new Error('Invalid auto-pay response');
    }
    openAfter = body.after;
  }

  // Paid means PayPal said SUCCESS. `unclaimed` is NOT paid -- it is money
  // sitting in PayPal that comes back after thirty days -- so it is counted
  // on its own rather than folded into a number somebody will read as done.
  const paid = sent.filter((s) => s.sent && s.state === 'paid').length;
  const unclaimed = sent.filter((s) => s.sent && s.state === 'unclaimed').length;
  const unconfirmed = sent.filter((s) => s.sent && s.state === 'unknown').length;
  const notSent = sent.filter((s) => !s.sent);
  return {
    programs: build.programs,
    approved: build.approved,
    over_ceiling: build.over_ceiling,
    build_errors: build.errored,
    attempted: sent.length,
    paid,
    unclaimed,
    unconfirmed,
    not_sent: notSent.length,
    refresh,
    results: sent,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runAffiliateAutopay({ url: process.env.SUPABASE_URL });
    console.log(JSON.stringify(result));
    // An attempt that never answered turns the run red: somebody has to look
    // at it, because the money may have gone. `stuck` is the same thing from
    // a PREVIOUS run, a day old and still unsettled -- without it a payment
    // nobody can account for would ride along in a green run every week. A
    // payout that could not be SENT (no PayPal connected, no address from the
    // affiliate) is a workspace's own configuration and is reported without
    // failing the run, exactly as a dead client account is in the ad syncs.
    if (result.unconfirmed || result.refresh.failed || result.refresh.stuck) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Affiliate auto-pay failed');
    process.exitCode = 1;
  }
}
