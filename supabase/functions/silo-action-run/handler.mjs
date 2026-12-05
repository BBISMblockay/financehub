// silo-action-run -- carries out ONE action a person approved in Ask SILO,
// as that workspace, through its own connected MCP server.
//
// The order here is the whole safety argument, so it is worth stating once:
//
//   1. The caller's own JWT identifies them (auth.getUser).
//   2. The third-party token gate, then the MFA gate, before ANY service-role
//      call (supabase/functions/CLAUDE.md).
//   3. The approval is recorded BY THE CALLER'S TOKEN (silo_action_approve),
//      so the approver is a person, the authority checked is theirs, and RLS
//      decides whether they may see that action at all.
//   4. Only then does the service role appear, and only to read the
//      connection's token, open the attempt row, and settle it.
//
// What the model decided is never trusted at this point. The action row holds
// what the person approved; this function sends exactly that. The arguments
// are the server's own shape (SILO knows no vendor's field names), but two
// things are enforced on them regardless of what they say:
//
//   * every email address in them must be one a PERSON put on that purchase
//     order in SILO -- the "to" plus its cc list, and nobody else;
//   * the document's bytes are never stored in the proposal. The proposal
//     carries placeholders, and this function fills them from the single-use
//     link SILO just minted.
//
// Settle-on-confirmation: the PO is recorded as sent only when the server
// hands back something a person can look up. A timeout settles as FAILED with
// that said plainly, because the far side may or may not have sent it -- and
// the email stays claimed in SILO, where a person can put it back.

import { callTool, listTools, McpError } from './mcp-client.mjs';
// One place refreshes a token, and one place decides that a sign-in is over.
// All three reads of a connection's credential below go through it, because
// the alternative is three slightly different answers to "has this expired?".
import { ConnectError, ensureFreshToken, markNeedsReauth } from './mcp-oauth-lib.mjs';
import {
  checkRecipients, fillPlaceholders, hasPlaceholder, mayCall, PDF_BASE64, resolveConnection, resultAsOf,
} from './connections-lib.mjs';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const JSON_HEADERS = { ...CORS, 'content-type': 'application/json' };

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

class Refusal extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// The gates are INJECTED the way meta-oauth-start injects them, so a test can
// drive this handler without minting a token. index.ts wires the real modules;
// an unwired gate refuses (503) rather than passing.
export function createHandler({ makeClient, env, fetchImpl = fetch, now = () => new Date(), checkIntegration, checkMfa }) {
  return async function handler(req) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (req.method !== 'POST') return reply({ error: 'Use POST.' }, 405);

    const supabaseUrl = env('SUPABASE_URL');
    const anonKey = env('SUPABASE_ANON_KEY');
    const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !anonKey || !serviceKey) {
      return reply({ error: 'SILO is not configured to run actions yet.' }, 503);
    }

    const authorization = req.headers.get('Authorization') || '';
    if (!/^Bearer\s+\S+$/i.test(authorization)) return reply({ error: 'Sign in to run this.' }, 401);

    const caller = makeClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: identity, error: authError } = await caller.auth.getUser();
    if (authError || !identity?.user) return reply({ error: 'Sign in to run this.' }, 401);

    const integ = checkIntegration
      ? await checkIntegration(authorization)
      : { ok: false, status: 503, code: 'integration_check_failed', message: 'Connection check is not configured.' };
    if (!integ.ok) return reply({ error: integ.message, code: integ.code }, integ.status);

    const mfa = checkMfa
      ? await checkMfa(authorization)
      : { ok: false, status: 503, code: 'mfa_check_failed', message: 'Two-step login check is not configured.' };
    if (!mfa.ok) return reply({ error: mfa.message, code: mfa.code }, mfa.status);

    // The pilot gate, before this function does ANY work -- probe, read or
    // send. It is asked under the caller's own session, so it is the active
    // workspace's own flag that answers, and a workspace that is not switched
    // on is refused here even though it reached the endpoint directly. The
    // database refuses it again inside the setup, approval and claim
    // functions; this is the door, not the only lock.
    const { data: actionsEnabled, error: gateError } = await caller.rpc('silo_actions_enabled', {});
    if (gateError) {
      console.error('[silo-action-run] gate check failed', { message: String(gateError?.message || gateError) });
      return reply({ error: 'SILO could not check whether actions are enabled here.', code: 'actions_gate_failed' }, 503);
    }
    if (actionsEnabled !== true) {
      return reply({ error: 'Ask SILO actions are not enabled for this workspace.', code: 'actions_disabled' }, 403);
    }

    let body;
    try { body = await req.json(); } catch { return reply({ error: 'Send the action to run.' }, 400); }

    const admin = makeClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

    // Checking a connection is the other half of the same credential: an
    // admin saves a server, SILO asks it what it can do, and stores the
    // answer. Ask SILO then reads the schemas from SILO rather than waiting
    // on a third party mid-question -- and a tool list that changed under us
    // still cannot widen anything, because the allowlist is the gate.
    if (String(body?.mode || '') === 'probe') {
      try {
        return await probeConnection({
          connectionId: String(body?.connection_id || '').trim(),
          caller, admin, fetchImpl, now, userId: identity.user.id,
        });
      } catch (error) {
        if (error instanceof Refusal) return reply({ error: error.message }, error.status);
        console.error('[silo-action-run] probe failed', { message: String(error?.message || error) });
        return reply({ error: 'That connection could not be checked.' }, 500);
      }
    }

    // A READ from a connected server, for Ask SILO to answer with. It lives
    // here rather than in silo-chat for one reason: this is the only function
    // that reads a connection's token, so there is one place to audit and one
    // place a credential can leak from. silo-chat forwards the caller's own
    // JWT, exactly as it does for page-inspect, so RLS still decides which
    // workspace's connection is in play.
    //
    // Read-only by construction: a tool an admin marked as changing something
    // is refused here whatever asks for it. Writes go through an approved
    // action, below.
    if (String(body?.mode || '') === 'call') {
      try {
        return await callConnectedTool({
          label: String(body?.connection || '').trim(),
          connectionId: String(body?.connection_id || '').trim(),
          toolName: String(body?.tool || '').trim(),
          args: body?.arguments && typeof body.arguments === 'object' ? body.arguments : {},
          caller, admin, fetchImpl, now, userId: identity.user.id,
        });
      } catch (error) {
        if (error instanceof Refusal) return reply({ error: error.message }, error.status);
        console.error('[silo-action-run] read failed', { message: String(error?.message || error) });
        return reply({ error: 'That connected system could not be read.' }, 500);
      }
    }

    const actionId = String(body?.action_id || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(actionId)) return reply({ error: 'Send the action to run.' }, 400);

    try {
      // 3. The approval, as the caller. This is what checks that this person
      // may act on this thing, records who approved it, and keeps any edit
      // they made on the card. A replay (they pressed twice) is not a second
      // approval and not a second send -- the run's idempotency key is what
      // makes the difference below.
      const { error: approveError } = await caller.rpc('silo_action_approve', {
        p_id: actionId,
        p_detail: body?.detail ?? null,
      });
      if (approveError) throw new Refusal(approveError.message || 'That action could not be approved.', 409);

      const { data: action, error: readError } = await caller
        .from('silo_action_requests')
        .select('id,company_entity_id,capability,title,detail,target_id,connection_id,status,approved_by,attempts')
        .eq('id', actionId)
        .maybeSingle();
      if (readError || !action) throw new Refusal('That action is not available in this workspace.', 404);
      if (action.approved_by !== identity.user.id) {
        throw new Refusal('Only the person who approved an action can run it.', 403);
      }
      if (action.status === 'done') {
        return reply({ ok: true, status: 'done', replayed: true, action_id: action.id });
      }
      if (!['approved', 'running'].includes(action.status)) {
        throw new Refusal(`That action is ${action.status}.`, 409);
      }
      if (action.capability !== 'send_po_email') {
        throw new Refusal('That action is carried out in SILO itself, not by this runner.', 400);
      }

      return await sendPoEmail({
        action, caller, admin, env, fetchImpl, now, supabaseUrl,
        userId: identity.user.id,
      });
    } catch (error) {
      if (error instanceof Refusal) return reply({ error: error.message }, error.status);
      console.error('[silo-action-run] failed', { action_id: actionId, message: String(error?.message || error) });
      return reply({ error: 'That action could not be run. Nothing was recorded as done.' }, 500);
    }
  };
}

// One read from a connected server, stored with its source and its as_of.
async function callConnectedTool({ label, connectionId, toolName, args, caller, admin, fetchImpl, now, userId }) {
  if (!toolName) throw new Refusal('Say which tool to call.', 400);

  // As the caller: RLS picks the workspace, and the token is only read for a
  // connection this person can already see.
  const { data: rows, error: listError } = await caller
    .from('silo_mcp_connections_v')
    .select('id,label,company_entity_id,tool_allowlist,write_allowlist,enabled')
    .eq('enabled', true);
  if (listError) throw new Refusal('Connections could not be read.', 502);

  const visible = connectionId
    ? (rows || []).find(row => row.id === connectionId) || null
    : resolveConnection(rows || [], label);
  if (!visible) {
    throw new Refusal(label || connectionId
      ? `No connected system called "${label || connectionId}" is switched on in this workspace.`
      : 'Say which connection to read from.', 404);
  }

  const allowed = mayCall(visible, toolName);
  if (!allowed.ok) throw new Refusal(allowed.reason, 403);

  const { data: connection, error: connectionError } = await admin
    .from('silo_mcp_connections')
    .select('id,label,server_url,auth_token,refresh_token,token_expires_at,oauth_token_endpoint,oauth_client_id,oauth_client_secret,is_actions_only,company_entity_id,owner_user_id')
    .eq('id', visible.id)
    .maybeSingle();
  if (connectionError || !connection) throw new Refusal('That connection is not available.', 404);
  // The view already scopes to this person's own and the workspace's shared
  // connections; this is the same rule restated where the token is read,
  // because that read is the service role's and sees everything.
  if (connection.owner_user_id && connection.owner_user_id !== userId) {
    throw new Refusal('That connection belongs to somebody else.', 403);
  }
  if (!connection.auth_token) throw new Refusal(`${connection.label} needs signing in again before SILO can read it.`, 409);
  // A connection made on top of a native integration exists for the actions
  // that integration does not cover. SILO's own reconciled data answers the
  // questions, so this is never a thing to read from.
  if (connection.is_actions_only) {
    throw new Refusal(`${connection.label} is connected for actions only; SILO's own ${connection.label} data answers that.`, 403);
  }

  let token;
  try {
    token = await ensureFreshToken({ admin, connection, fetchImpl, now });
  } catch (error) {
    throw new Refusal(String(error?.message || error), error instanceof ConnectError ? error.status : 409);
  }

  let outcome;
  try {
    outcome = await callTool({
      fetchImpl, url: connection.server_url, token,
      toolName, args, timeoutMs: 20000, requestId: `read:${connection.id}`,
    });
  } catch (error) {
    const message = error instanceof McpError ? error.message : String(error?.message || error);
    await admin.from('silo_mcp_connections')
      .update({ last_error: message.slice(0, 2000), last_checked_at: now().toISOString() })
      .eq('id', connection.id);
    return reply({ ok: false, error: `${connection.label}: ${message}` }, 502);
  }

  // Kept, with WHEN it was true. The server's own as_of wins; absent, it
  // stays null -- "the server did not say" is not "true now".
  const asOf = resultAsOf(outcome.structured);
  const { data: stored } = await admin.from('silo_mcp_results').insert({
    company_entity_id: connection.company_entity_id,
    connection_id: connection.id,
    source: connection.label,
    tool_name: toolName,
    args_digest: JSON.stringify(args).slice(0, 500),
    payload: { text: outcome.text, structured: outcome.structured ?? null },
    as_of: asOf,
    created_by: userId,
  }).select('id').maybeSingle();

  await admin.from('silo_mcp_connections')
    .update({ last_ok_at: now().toISOString(), last_error: null, last_checked_at: now().toISOString() })
    .eq('id', connection.id);

  return reply({
    ok: true,
    source: connection.label,
    tool: toolName,
    as_of: asOf,
    stored_as: stored?.id || null,
    text: outcome.text,
    structured: outcome.structured ?? null,
  });
}

// Ask the server what it can do, and keep the answer. Admin only, because it
// is the connection's own credential being exercised; the person's authority
// is checked by the view's RLS before the token is ever read.
async function probeConnection({ connectionId, caller, admin, fetchImpl, now, userId }) {
  if (!/^[0-9a-f-]{36}$/i.test(connectionId)) throw new Refusal('Say which connection to check.', 400);

  // As the caller first: if RLS will not show them this connection, SILO does
  // not read its token at all.
  const { data: visible, error: visibleError } = await caller
    .from('silo_mcp_connections_v')
    .select('id,label,company_entity_id,tool_allowlist,write_allowlist')
    .eq('id', connectionId)
    .maybeSingle();
  if (visibleError || !visible) throw new Refusal('That connection is not available in this workspace.', 404);

  const { data: connection, error: connectionError } = await admin
    .from('silo_mcp_connections')
    .select('id,label,server_url,auth_token,refresh_token,token_expires_at,oauth_token_endpoint,oauth_client_id,oauth_client_secret,company_entity_id,owner_user_id')
    .eq('id', connectionId)
    .maybeSingle();
  if (connectionError || !connection) throw new Refusal('That connection is not available.', 404);
  if (connection.owner_user_id && connection.owner_user_id !== userId) {
    throw new Refusal('That connection belongs to somebody else.', 403);
  }
  if (!connection.auth_token) throw new Refusal(`${connection.label} has no sign-in yet, so there is nothing to check.`, 409);

  let probeToken;
  try {
    probeToken = await ensureFreshToken({ admin, connection, fetchImpl, now });
  } catch (error) {
    throw new Refusal(String(error?.message || error), error instanceof ConnectError ? error.status : 409);
  }

  let tools;
  try {
    tools = await listTools({
      fetchImpl, url: connection.server_url, token: probeToken, requestId: `probe:${connectionId}`,
    });
  } catch (error) {
    const message = error instanceof McpError ? error.message : String(error?.message || error);
    await admin.from('silo_mcp_connections')
      .update({ last_error: message.slice(0, 2000), last_checked_at: now().toISOString(), updated_at: now().toISOString() })
      .eq('id', connectionId);
    return reply({ ok: false, error: `${connection.label} could not be reached: ${message}` }, 502);
  }

  const asOf = now().toISOString();
  await admin.from('silo_mcp_results').insert({
    company_entity_id: connection.company_entity_id,
    connection_id: connection.id,
    source: connection.label,
    tool_name: 'tools/list',
    payload: { tools },
    as_of: asOf,
    created_by: userId,
  });
  await admin.from('silo_mcp_connections')
    .update({ last_ok_at: asOf, last_error: null, last_checked_at: asOf, updated_at: asOf })
    .eq('id', connectionId);

  // What the server offers, and what this workspace has allowed, side by side
  // -- so the form can show an admin exactly which of them SILO will call.
  return reply({
    ok: true,
    label: connection.label,
    tools: tools.map(tool => ({
      name: tool.name,
      description: tool.description,
      allowed: (visible.tool_allowlist || []).includes(tool.name),
      may_write: (visible.write_allowlist || []).includes(tool.name),
    })),
    as_of: asOf,
  });
}

async function sendPoEmail({ action, admin, env, fetchImpl, now, supabaseUrl, userId }) {
  const detail = action.detail || {};
  const toolName = String(detail.tool_name || '').trim();
  const args = detail.arguments;
  if (!toolName || !args || typeof args !== 'object') {
    throw new Refusal('That action is missing the tool and arguments it was approved with.', 422);
  }
  if (!action.connection_id) throw new Refusal('That action has no connected server to send through.', 422);

  // The connection and its token: the first service-role read, and the only
  // reason the service role exists in this function.
  const { data: connection, error: connectionError } = await admin
    .from('silo_mcp_connections')
    .select('id,label,server_url,auth_kind,auth_token,refresh_token,token_expires_at,oauth_token_endpoint,oauth_client_id,oauth_client_secret,tool_allowlist,write_allowlist,enabled,company_entity_id,owner_user_id')
    .eq('id', action.connection_id)
    .eq('company_entity_id', action.company_entity_id)
    .maybeSingle();
  if (connectionError || !connection) throw new Refusal('That connection is no longer available.', 409);
  // Whose account this is. A connection belongs to the person who connected
  // it, and only they send through it; owner_user_id null is a shared one an
  // admin configured for the workspace on purpose. This is the service role's
  // read, so the check cannot come from RLS -- it is made here, by hand,
  // because the alternative is one person's mail going out of another's
  // mailbox.
  if (connection.owner_user_id && connection.owner_user_id !== userId) {
    throw new Refusal(`${connection.label} belongs to somebody else, so nothing was sent. Connect your own account in Integrations.`, 403);
  }
  if (!connection.enabled) throw new Refusal(`${connection.label} is switched off, so nothing was sent.`, 409);
  if (!connection.auth_token) throw new Refusal(`${connection.label} needs signing in again before SILO can send through it.`, 409);
  if (!(connection.write_allowlist || []).includes(toolName)) {
    // Not an accident to allow through: a tool that changes something outside
    // SILO has to have been named as such by an admin, in advance.
    throw new Refusal(`${toolName} is not one of the tools ${connection.label} is allowed to be asked to send with.`, 403);
  }

  // The token to send with, refreshed first if it is about to expire. This
  // happens BEFORE the claim: a sign-in that has run out must stop the attempt
  // while nothing has been claimed and nothing has been started, so the
  // purchase order stays exactly where it was.
  let sendToken;
  try {
    sendToken = await ensureFreshToken({ admin, connection, fetchImpl, now });
  } catch (error) {
    throw new Refusal(String(error?.message || error), error instanceof ConnectError ? error.status : 409);
  }

  const idempotencyKey = `action:${action.id}`;

  // The claim: SILO takes the queued email, under the same key the send will
  // carry. Replaying returns the same draft rather than a second one.
  const { data: claim, error: claimError } = await admin.rpc('silo_action_po_email_claim', {
    p_user: userId,
    p_company: action.company_entity_id,
    p_po_header_id: action.target_id,
    p_idempotency_key: idempotencyKey,
  });
  if (claimError || !claim?.draft_id) {
    throw new Refusal(claimError?.message || 'That purchase-order email is no longer waiting to be sent.', 409);
  }

  // What a person actually chose, read back from SILO rather than from the
  // proposal: the proposal is what the model drafted, this is the record.
  const recipients = { to: claim.to, cc: Array.isArray(claim.cc) ? claim.cc : [] };
  const check = checkRecipients(args, recipients);
  if (!check.ok) throw new Refusal(`Nothing was sent: ${check.reason}.`, 422);
  if (!hasPlaceholder(args)) {
    throw new Refusal(`Nothing was sent: the draft has nowhere to attach the purchase order. It must carry "${PDF_BASE64}" where the attachment's bytes go.`, 422);
  }

  const attachment = claim.attachment || {};
  const documentUrl = `${supabaseUrl.replace(/\/$/, '')}${attachment.url_path || ''}`;
  let base64;
  try {
    const document = await fetchImpl(documentUrl, { headers: { apikey: env('SUPABASE_ANON_KEY') } });
    if (!document.ok) throw new Error(`status ${document.status}`);
    const bytes = new Uint8Array(await document.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    base64 = btoa(binary);
  } catch (error) {
    throw new Refusal(`Nothing was sent: the purchase-order PDF could not be read (${String(error?.message || error)}).`, 502);
  }

  const filled = fillPlaceholders(args, { base64, filename: attachment.filename || 'purchase-order.pdf' });

  // The attempt row opens BEFORE the call, so a call that never comes back is
  // visible as a run that never settled rather than as nothing at all.
  const { data: started, error: runError } = await admin.rpc('silo_action_run_start', {
    p_company: action.company_entity_id,
    p_action_id: action.id,
    p_connection_id: connection.id,
    p_tool_name: toolName,
    p_idempotency_key: idempotencyKey,
  });
  if (runError || !started?.run_id) throw new Refusal('That action could not be started. Nothing was sent.', 500);

  // Two people can press Send on the same card in the same second. The row is
  // the claim: whoever inserted it calls the mailbox, and whoever did not must
  // NOT, because one attempt is one email. The loser reports what the winner's
  // attempt is doing rather than repeating it.
  if (started.acquired === false) {
    const settled = started.outcome && started.outcome !== 'running';
    return reply({
      ok: false,
      status: settled ? 'done_elsewhere' : 'in_flight',
      action_id: action.id,
      outcome: settled ? started.outcome : 'in_flight',
      evidence: started.evidence || null,
      message: settled
        ? `This purchase order's email was already attempted (${started.outcome}${started.evidence ? `, ${started.evidence}` : ''}). SILO did not send it again.`
        : 'Another attempt at this email is already running, so SILO did not send a second one. Give it a moment, then reload to see how it ended.',
    }, 409);
  }
  const runId = started.run_id;

  let outcome;
  try {
    outcome = await callTool({
      fetchImpl,
      url: connection.server_url,
      token: sendToken,
      toolName,
      args: filled,
      requestId: idempotencyKey,
      timeoutMs: 25000,
    });
  } catch (error) {
    const kind = error instanceof McpError ? error.kind : 'error';
    const phase = error instanceof McpError ? error.phase : 'call';
    let message = error instanceof McpError
      ? error.message
      : `the send failed: ${String(error?.message || error)}`;
    // "Nothing was sent" is a claim about the world, so it is only said where
    // it is a fact: the server answered and declined, or the call never left
    // SILO. A connection that broke, 5xx'd or answered unreadably AFTER the
    // call went out is UNKNOWN -- a mailbox can accept a message and lose the
    // response, and telling a person it failed invites a duplicate email.
    const definitelyNotSent = kind === 'refused' || phase === 'connect';
    // A credential the server itself rejected is a credential to replace, not
    // one to retry. Only where the call never left SILO: a 401 AFTER the send
    // went out says nothing certain about the token, and clearing it there
    // would turn an unknown into a locked-out connection.
    if (phase === 'connect' && (error?.status === 401 || error?.status === 403)) {
      const marked = await markNeedsReauth({ admin, connection, reason: message, now });
      // A mark that did not land leaves the page showing this connection as
      // healthy while every action through it is refused, and nothing else
      // will correct it. The person is already being told the action failed;
      // this is the sentence that tells them what to do about it.
      if (!marked) {
        message = `${message} SILO could not record that the sign-in needs renewing -- open Ask SILO, press Tools, and sign in to ${connection.label} again.`;
      }
    }
    await admin.rpc('silo_action_run_settle', {
      p_run_id: runId,
      p_outcome: kind === 'timeout' ? 'timeout' : definitelyNotSent ? 'refused' : 'error',
      p_evidence: null,
      p_error: definitelyNotSent ? message : `not confirmed either way: ${message}`,
      p_result: null,
      p_as_of: now().toISOString(),
    });
    return reply({
      ok: false,
      status: 'failed',
      action_id: action.id,
      outcome: kind === 'timeout' ? 'timeout' : definitelyNotSent ? 'refused' : 'unknown',
      // A timeout is reported as a timeout. Saying "failed" where the far side
      // may have sent would be the one lie this whole design exists to avoid.
      message: kind === 'timeout'
        ? `${connection.label} did not answer in time, so SILO cannot say whether the email went out. The purchase order is still waiting in SILO -- check the mailbox before trying again.`
        : definitelyNotSent
          ? `Nothing was sent: ${message}.`
          : `${connection.label} broke off after SILO asked it to send (${message}), so SILO cannot say whether the email went out. The purchase order is still waiting -- check the sent folder before trying again.`,
    }, 502);
  }

  // Proof, not an answer. An id, a url or a cheerful sentence is also what a
  // server returns for a DRAFT it saved or a message it queued, so only a
  // provider message id under a result that does not deny the send counts.
  // Anything else leaves the attempt unconfirmed: the purchase order stays
  // where it was and a person is asked to check the mailbox.
  const proof = outcome.proof || { ok: false, reason: 'the server returned nothing SILO could read as proof' };
  if (!proof.ok) {
    await admin.rpc('silo_action_run_settle', {
      p_run_id: runId,
      p_outcome: 'error',
      p_evidence: null,
      p_error: `not confirmed as sent: ${proof.reason}`,
      p_result: { via: connection.label, tool: toolName, summary: outcome.text?.slice(0, 500) || null },
      p_as_of: now().toISOString(),
    });
    return reply({
      ok: false, status: 'failed', action_id: action.id, outcome: 'unconfirmed',
      message: `${connection.label} did not confirm a send -- ${proof.reason}. SILO left the purchase order where it was. Check the mailbox before trying again.`,
    }, 502);
  }
  const sendProof = proof.messageId;

  // Confirmed. Now, and only now, SILO records the email as sent and moves
  // the purchase order on.
  const { data: marked, error: markError } = await admin.rpc('silo_action_po_email_mark_sent', {
    p_user: userId,
    p_company: action.company_entity_id,
    p_draft_id: claim.draft_id,
    p_evidence: sendProof,
    p_sent_via: connection.label,
  });
  if (markError) {
    // The email DID go out. Recording it is what failed, and that must not be
    // reported as a failed send -- it is a record to repair.
    await admin.rpc('silo_action_run_settle', {
      p_run_id: runId,
      p_outcome: 'error',
      p_evidence: sendProof,
      p_error: `sent, but SILO could not record it: ${markError.message}`,
      p_as_of: now().toISOString(),
    });
    return reply({
      ok: false, status: 'failed', action_id: action.id, outcome: 'sent_not_recorded', evidence: sendProof,
      message: `The email was sent (${sendProof}) but SILO could not record it against the purchase order. Do not send it again; mark the PO by hand.`,
    }, 502);
  }

  await admin.rpc('silo_action_run_settle', {
    p_run_id: runId,
    p_outcome: 'ok',
    p_evidence: sendProof,
    p_result: { via: connection.label, tool: toolName, marked, summary: outcome.text?.slice(0, 500) || null },
    p_as_of: now().toISOString(),
  });

  return reply({
    ok: true,
    status: 'done',
    action_id: action.id,
    evidence: sendProof,
    via: connection.label,
    po_moved_to: marked?.po_moved_to || null,
    note: marked?.note || null,
  });
}
