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

// Bundles _shared/silo-build-core.mjs, silo-build-fill.mjs and silo-build-brief.mjs: a merge that changes only the shared
// file deploys nothing, so a change there touches this folder too (last:
// 2026-12-29, a date is only one the row names).
import { cleanColumn, cleanDetail, needsFill, COLUMNS_MAX, FILL_LIMIT } from '../_shared/silo-build-core.mjs';
import { fillRows, writeBrief } from '../_shared/silo-build-fill.mjs';
import { cleanDraftChanges, meansNewest } from './po-email-changes.mjs';
import { callTool as callToolInDialect, listTools, McpError, pickRecordProof } from './mcp-client.mjs';
// One place refreshes a token, and one place decides that a sign-in is over.
// All three reads of a connection's credential below go through it, because
// the alternative is three slightly different answers to "has this expired?".
import { ConnectError, ensureFreshToken, markNeedsReauth } from './mcp-oauth-lib.mjs';

import {
  checkRecipients, fillPlaceholders, hasPlaceholder, mayCall, PDF_BASE64, resolveConnection, resultAsOf,
} from './connections-lib.mjs';
import {
  buildToolArguments, capabilityFor, missingArgumentFromRefusal, missingInputs, needsAsInputs,
  newMarker, toolTakesSender, withMarker, WRITE_SHAPES,
} from './action-registry.mjs';

/** EVERY CALL STARTS IN THE DIALECT THIS SERVER LAST ASKED FOR.
 *
 *  The client reaches the stateless dialect only through a refusal, and a
 *  READ is never refused -- so a server that needs it answered every search
 *  in the old dialect, with its content withheld (live, 2026-12-08), while a
 *  send on the same connection was refused, promoted and went through. What a
 *  server asked for is therefore kept on the connection and used for the next
 *  call, read or write. A READ to a server nobody has a note on asks in the
 *  newest dialect first (`probe`); a write to one never does.
 *
 *  FAIL SOFT, both ways, and on purpose: this is its own small read and its
 *  own small write, never a column added to the selects that carry the
 *  credential. A database that does not have the column yet, or a failed
 *  update, costs exactly what it cost before this existed -- one refused
 *  round trip -- and never a call. */
/** A remembered 'legacy' is asked again after this long, so a vendor that
 *  moves to the newer dialect is picked up without anyone reconnecting. */
const DIALECT_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;

/** THE CREDENTIAL, IN THE SHAPE THIS SERVER WANTS IT.
 *
 *  Almost every server takes `Authorization: Bearer`, which is what an OAuth
 *  sign-in produces and what a plain string still means. A few want their own
 *  header instead -- measured 2026-12-09 on an apparel ERP whose
 *  `Authorization: Bearer` is a DIFFERENT validator from its `X-API-Key`, so
 *  a customer's key sent as a bearer token is refused however right it is.
 *
 *  Which header is a fact about the vendor, so it is carried as data on the
 *  connection (copied from its directory row when it was made) and applied
 *  here, at every call, rather than remembered in code. A connection with no
 *  header set is byte-for-byte what it was before this existed. */
function credentialFor(connection, token) {
  const header = connection?.auth_header;
  return header ? { value: token, header } : token;
}

async function callTool({ admin, connectionId, probe = false, now = () => new Date(), ...call }) {
  let known = null;
  try {
    const { data, error } = await admin.from('silo_mcp_connections')
      .select('protocol_dialect,protocol_dialect_at').eq('id', connectionId).maybeSingle();
    if (!error && data?.protocol_dialect === 'modern') known = 'modern';
    if (!error && data?.protocol_dialect === 'legacy') {
      const at = Date.parse(data.protocol_dialect_at || '');
      if (Number.isFinite(at) && now().getTime() - at < DIALECT_RECHECK_MS) known = 'legacy';
    }
  } catch { /* see above */ }
  const outcome = await callToolInDialect({ ...call, dialect: known, probe });
  const used = outcome?.dialect === 'modern' ? 'modern' : outcome?.dialect === 'legacy' ? 'legacy' : null;
  // Written only when something was LEARNED: a server that spoke the newest
  // dialect, a remembered one that no longer does, or a probe that settled on
  // the handshake. An ordinary call to a known server costs no write at all.
  const learned = (used === 'modern' && known !== 'modern')
    || (used === 'legacy' && (known === 'modern' || (probe === true && known === null)));
  if (learned) {
    try {
      await admin.from('silo_mcp_connections')
        .update({ protocol_dialect: used, protocol_dialect_at: now().toISOString() }).eq('id', connectionId);
    } catch { /* see above */ }
  }
  return outcome;
}

/** A server that answers 401 or 403 to a call made with a token it issued has
 *  JUDGED that credential: that is the one failure the person can fix, and it
 *  has to reach the page as "sign in again", not as a healthy row carrying a
 *  red line nobody can act on. Anything else -- a timeout, a 5xx, a 404 at the
 *  wrong address -- records the error and leaves the sign-in alone, the same
 *  asymmetry `refreshWasRefused` keeps: a false "dead" costs a reconnect
 *  nobody needed, a false "transient" costs one failed call. */
async function recordCallFailure({ admin, connection, error, message, now }) {
  const status = error?.status;
  if (status === 401 || status === 403) {
    await markNeedsReauth({ admin, connection, reason: message, now });
    return;
  }
  await admin.from('silo_mcp_connections')
    .update({
      last_error: message.slice(0, 2000),
      last_checked_at: now().toISOString(),
      updated_at: now().toISOString(),
    })
    .eq('id', connection.id);
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const JSON_HEADERS = { ...CORS, 'content-type': 'application/json' };

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

export class Refusal extends Error {
  // `choices` are the connection labels a person may pick between, where the
  // refusal IS a choice. They travel with it so the page can offer buttons;
  // asking somebody to retype a name SILO already knows is how a choice gets
  // abandoned instead of made.
  constructor(message, status = 400, choices = null) {
    super(message);
    this.status = status;
    this.choices = Array.isArray(choices) && choices.length ? choices : null;
  }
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
        if (error instanceof Refusal) return reply({ error: error.message, ...(error.choices ? { choices: error.choices } : {}) }, error.status);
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
        if (error instanceof Refusal) return reply({ error: error.message, ...(error.choices ? { choices: error.choices } : {}) }, error.status);
        console.error('[silo-action-run] read failed', { message: String(error?.message || error) });
        return reply({ error: 'That connected system could not be read.' }, 500);
      }
    }

    // THE NEW ROWS OF A PERSON'S OWN BUILD: read in full through their own
    // connection and filled in where a column asks for it. It answers with
    // values for the page to lay in; the build is not written and nothing is sent.
    if (String(body?.mode || '') === 'fill') {
      try {
        return reply({ ok: true, ...(await fillBuildRows({ body, caller, admin, env, fetchImpl, now, userId: identity.user.id })) });
      } catch (error) {
        if (error instanceof Refusal) return reply({ error: error.message }, error.status);
        console.error('[silo-action-run] fill failed', { message: String(error?.message || error) });
        return reply({ error: 'The new rows could not be filled in.' }, 500);
      }
    }

    // THE BRIEF OVER A PERSON'S OWN BUILD, from the rows their page holds. It
    // answers with sentences and the rows they stand on; nothing is written.
    if (String(body?.mode || '') === 'brief') {
      try {
        return reply({ ok: true, ...(await briefBuildRows({ body, caller, admin, env, fetchImpl, userId: identity.user.id })) });
      } catch (error) {
        if (error instanceof Refusal) return reply({ error: error.message }, error.status);
        console.error('[silo-action-run] brief failed', { message: String(error?.message || error) });
        return reply({ error: 'The brief could not be written.' }, 500);
      }
    }

    // WHICH MAILBOX AN OUTREACH EMAIL WOULD LEAVE FROM, for Affiliate Studio
    // to say on the card before anybody presses. Read-only, the caller's own
    // connections only, nothing proposed.
    if (String(body?.mode || '') === 'outreach_sender') {
      try {
        // A mailbox the vendor signed out is never offered as a way to send:
        // it is listed apart, to sign in to again (review of #1668).
        // Each mailbox is named by its CONNECTION ID, because two may share a
        // label (an owned and a shared "Gmail"), and Studio sends from the one
        // it showed (review of #1668).
        const all = await readConnections(caller);
        const fits = (c) => resolveWriteTool([c], { shape: WRITE_SHAPES.message }).ok;
        const senders = all.filter((c) => !c.needs_reauth && fits(c)).map((c) => ({ connection_id: c.id, label: c.label }));
        const lapsed = all.filter((c) => c.needs_reauth && fits(c)).map((c) => ({ connection_id: c.id, label: c.label }));
        const one = senders.length === 1 ? senders[0] : null;
        return reply({
          ok: true,
          via: one ? one.label : null,
          connection_id: one ? one.connection_id : null,
          choices: senders.length > 1 ? senders.map((c) => c.label) : null,
          senders,
          blocked: senders.length ? null : resolveWriteTool(all.filter((c) => !c.needs_reauth), { shape: WRITE_SHAPES.message }).reason || null,
          lapsed,
          ...(await outreachMailboxState({ caller, admin, hasSender: senders.length > 0, lapsed })),
        });
      } catch (error) {
        if (error instanceof Refusal) return reply({ error: error.message }, error.status);
        return reply({ error: 'SILO could not read your connected mailbox.' }, 500);
      }
    }

    // WORK WAITING IN SILO, with no model anywhere in the path. Ask SILO
    // offers it as a one-press card because SILO already knows what a person
    // queued: the queued row is the proposal's source, exactly as it is when
    // a model proposes one. Reading it is a query, and pressing it builds the
    // same card from the same row -- which is why this costs nothing.
    if (String(body?.mode || '') === 'waiting') {
      try {
        return await listWaitingWork({ caller, admin, limit: Number(body?.limit) || 5 });
      } catch (error) {
        if (error instanceof Refusal) return reply({ error: error.message, ...(error.choices ? { choices: error.choices } : {}) }, error.status);
        console.error('[silo-action-run] waiting failed', { message: String(error?.message || error) });
        return reply({ error: 'SILO could not read what is waiting to go out.' }, 500);
      }
    }

    // BUILD THE CARD, with no model. The arguments are mapped from the
    // server's own published schema onto SILO's canonical draft
    // (action-registry.mjs), and the result is checked by the same two rules
    // the runner checks again at send time: it reaches only addresses a
    // person put on the record, and it carries a placeholder rather than the
    // document's bytes.
    //
    // It SENDS NOTHING. Like every other way an action begins, it ends at a
    // 'proposed' row waiting on a person.
    const draftMode = String(body?.mode || '');
    if (draftMode === 'draft' || draftMode === 'draft_native_record') {
      try {
        const recordOnly = draftMode === 'draft_native_record';
        const expectedCompany = recordOnly && typeof body?.expected_company === 'string' ? body.expected_company : null;
        if (recordOnly && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(expectedCompany || '')) {
          throw new Refusal('The workspace for this proposal could not be verified. Reload and ask again.', 409);
        }
        if (!recordOnly && body?.capability === 'create_silo_task') return await draftNativeTask({
          caller, userId: identity.user.id, title: body.target, expectedCompany: body.expected_company,
        });
        return await draftAction({
          capability: String(body?.capability || '').trim(),
          targetRef: String(body?.target ?? body?.po ?? '').trim(),
          // SEVERAL RECORDS, where the message named several. Capped here as
          // well as in the database, so a long list is a sentence rather than
          // 200 reads before the refusal.
          targetRefs: Array.isArray(body?.targets)
            ? body.targets.slice(0, 40).map((ref) => String(ref ?? '').trim()).filter(Boolean)
            : null,
          // The word the person used for the record, where the message named
          // no capability. Which words mean which record is declared data.
          noun: String(body?.noun || '').trim().slice(0, 40),
          inputs: body?.inputs && typeof body.inputs === 'object' ? body.inputs : {},
          saveInputs: !recordOnly && body?.save_inputs === true,
          recordOnly, expectedCompany,
          note: String(body?.note || '').slice(0, 300) || null,
          caller, admin, userId: identity.user.id,
        });
      } catch (error) {
        if (error instanceof Refusal) return reply({ error: error.message, ...(error.choices ? { choices: error.choices } : {}) }, error.status);
        console.error('[silo-action-run] draft failed', { message: String(error?.message || error) });
        return reply({ error: 'SILO could not prepare that. Nothing was proposed.' }, 500);
      }
    }

    // RAISE A CARD AGAIN FROM WHAT IT ALREADY HOLDS. A card that failed, timed
    // out or was cancelled still carries its whole ask -- the tool and every
    // argument -- so "try again" is one press and nothing is retyped. Blake,
    // 2026-12-07, asked for a message id that was sitting in the row that had
    // failed ten minutes earlier: "brutal".
    //
    // It SENDS NOTHING and trusts nothing on the old row. The stored tool and
    // arguments go back through draftAction, which re-reads the allowlists,
    // the connection and the server's published schema as they are NOW, so a
    // tool switched off since, or a connection removed, is refused exactly as
    // a first ask would be. What comes out is a new `proposed` card.
    if (String(body?.mode || '') === 'redraft') {
      const redraftId = String(body?.action_id || '').trim();
      if (!/^[0-9a-f-]{36}$/i.test(redraftId)) return reply({ error: 'Say which card to raise again.' }, 400);
      try {
        return await redraftAction({ actionId: redraftId, caller, admin, userId: identity.user.id, now });
      } catch (error) {
        if (error instanceof Refusal) return reply({ error: error.message, ...(error.choices ? { choices: error.choices } : {}) }, error.status);
        console.error('[silo-action-run] redraft failed', { message: String(error?.message || error) });
        return reply({ error: 'SILO could not raise that again. Nothing was proposed.' }, 500);
      }
    }

    // LOOK FOR WHAT A LOST REPLY LEFT BEHIND. Read-only: it searches a
    // read-allowlisted tool for SILO's own marker, and the only thing it can
    // change in SILO is an action that is already 'unknown'.
    if (String(body?.mode || '') === 'recover') {
      const recoverId = String(body?.action_id || '').trim();
      if (!/^[0-9a-f-]{36}$/i.test(recoverId)) return reply({ error: 'Say which action to look for.' }, 400);
      try {
        return await recoverUnknownAction({
          actionId: recoverId, caller, admin, fetchImpl, now, userId: identity.user.id,
        });
      } catch (error) {
        if (error instanceof Refusal) return reply({ error: error.message, ...(error.choices ? { choices: error.choices } : {}) }, error.status);
        console.error('[silo-action-run] recover failed', { message: String(error?.message || error) });
        return reply({ error: 'SILO could not look for that. Nothing was changed.' }, 500);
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
      if (approveError) {
        const { data: old } = await caller.from('silo_action_requests')
          .select('capability,status,approved_by').eq('id', actionId).maybeSingle();
        if (old?.capability === 'create_silo_task' && old.status === 'done' && old.approved_by === identity.user.id) {
          const { data: task } = await caller.rpc('silo_action_apply_native_task', { p_action_id: actionId });
          if (task?.task_id) return reply({ ok: true, status: 'done', replayed: true,
            action_id: actionId, task_id: task.task_id, message: 'Private task already saved in SILO Task Manager.' });
        }
        throw new Refusal(approveError.message || 'That action could not be approved.', 409);
      }

      const { data: action, error: readError } = await caller
        .from('silo_action_requests')
        .select('id,company_entity_id,capability,title,detail,target_id,connection_id,status,approved_by,attempts')
        .eq('id', actionId)
        .maybeSingle();
      if (readError || !action) throw new Refusal('That action is not available in this workspace.', 404);
      if (action.approved_by !== identity.user.id) {
        throw new Refusal('Only the person who approved an action can run it.', 403);
      }
      if (action.capability === 'create_silo_task') {
        const { data: task, error } = await caller.rpc('silo_action_apply_native_task', { p_action_id: action.id });
        if (error || !task?.task_id) throw new Refusal('The task was not saved. Check that you can create a task in this workspace.', 409);
        return reply({ ok: true, status: 'done', action_id: action.id, task_id: task.task_id,
          message: 'Private task saved in SILO Task Manager.' });
      }
      if (action.status === 'done') {
        return reply({ ok: true, status: 'done', replayed: true, action_id: action.id });
      }
      if (!['approved', 'running'].includes(action.status)) {
        throw new Refusal(`That action is ${action.status}.`, 409);
      }
      if (action.capability === 'create_tracker_issue') {
        return await reportIfFailed(await runRecordWrite({
          action, admin, fetchImpl, now, userId: identity.user.id,
        }), { caller, actionId: action.id });
      }
      // A card for ANY tool a workspace switched on. The same run as the
      // tracker's -- one claim, one call, one settled run -- with a looser
      // proof: a comment or an update names no new record, so the proof is
      // that the server accepted the call rather than an id it never returns.
      if (action.capability === 'call_connected_tool') {
        return await reportIfFailed(await runRecordWrite({
          action, admin, fetchImpl, now, userId: identity.user.id, proofKind: 'reply',
        }), { caller, actionId: action.id });
      }
      if (action.capability === 'send_affiliate_outreach') {
        return await reportIfFailed(await sendOutreachEmail({
          action, caller, admin, fetchImpl, now, userId: identity.user.id,
        }), { caller, actionId: action.id });
      }
      if (action.capability === 'send_affiliate_message') {
        return await reportIfFailed(await sendAffiliateMessage({
          action, caller, admin, fetchImpl, now, userId: identity.user.id,
        }), { caller, actionId: action.id });
      }
      // A change to one of SILO's OWN records. No connected system, no
      // credential: the database function does the update under this person's
      // own token, against the column the capability declares, and settles the
      // action by the row count rather than by the attempt.
      // A CATALOG OPERATION runs its declared service as this person. Asked
      // before the record-write fallback, because a catalog row is not a
      // column write and must never be treated as one.
      const operation = await operationOf(caller, action.capability);
      if (operation) {
        return await reportIfFailed(await runOperation({
          action, operation, caller, admin, fetchImpl, supabaseUrl, anonKey, authorization,
        }), { caller, actionId: action.id });
      }
      if (!['send_po_email'].includes(action.capability)) {
        return await reportIfFailed(await runSiloRecordWrite({ action, caller }), { caller, actionId: action.id });
      }

      return await reportIfFailed(await sendPoEmail({
        action, caller, admin, env, fetchImpl, now, supabaseUrl,
        userId: identity.user.id,
      }), { caller, actionId: action.id });
    } catch (error) {
      // A card this press approved and then refused before any run started
      // (an expired sign-in, a switched-off app) is settled failed, so it does
      // not sit 'approved' and block the next Send of the same thing
      // (20261217013000). The database decides: it releases only a card with
      // no run at all, approved by this person, of a kind that starts with one.
      await releaseUnstarted(caller, actionId, error instanceof Refusal ? error.message : null);
      if (error instanceof Refusal) return reply({ error: error.message, ...(error.choices ? { choices: error.choices } : {}) }, error.status);
      console.error('[silo-action-run] failed', { action_id: actionId, message: String(error?.message || error) });
      return reply({ error: 'That action could not be run. Nothing was recorded as done.' }, 500);
    }
  };
}


/**
 * A RUN THAT DID NOT WORK IS A TICKET BACK TO THE SILO TEAM.
 *
 * Every way a run ends comes back through here as the Response the page will
 * read, so this is the one place that sees all of them. Where the answer is
 * not `ok`, the database is asked to file it -- and is handed only the card's
 * id. It reads the tool, the error and the outcome from the card and its run
 * itself, and files nothing unless that card is this person's own and really
 * did settle `failed` or `unknown`. So a refusal before anything ran (an
 * expired card, someone who may not approve) reports nothing, which is right:
 * those are answers, not faults.
 *
 * Best-effort, and the run's own answer is never altered: `reported: true` is
 * ADDED so the card can say "Reported to SILO", and a ticket that could not be
 * filed leaves the response exactly as the run wrote it.
 */
// Fail-soft: before 20261217013000 the function is not there, and a missed
// release leaves things exactly as they were (the sweep catches it later).
export async function releaseUnstarted(caller, actionId, why) {
  try {
    const { data, error } = await caller.rpc('silo_action_release_unstarted', { p_action_id: actionId, p_error: why ? String(why).slice(0, 500) : null });
    return !error && data === true;
  } catch (_) {
    return false;
  }
}

// What a refused proposal tells the person: never the database's own text
// (a duplicate-key message is not something to show anybody). The detail goes
// to the log.
export function proposeWhy(error) {
  if (error) console.error('[silo-action-run] proposal refused', { code: error.code, message: String(error.message || error) });
  if (error?.code === '23505') return 'one for the same thing is already waiting. Finish or close that one, or try again in a few minutes';
  return 'SILO refused the proposal';
}

async function reportIfFailed(response, { caller, actionId }) {
  try {
    const out = await response.clone().json();
    if (out?.ok === true) return response;
    const { data: filed, error } = await caller.rpc('silo_chat_file_failure', {
      p_kind: 'card_failed',
      p_action_id: actionId,
    });
    if (error || filed !== true) return response;
    return reply({ ...out, reported: true }, response.status);
  } catch {
    return response;
  }
}

// ---- the no-model routes ------------------------------------------------
// Everything below reads SILO's own rows under the CALLER's token and writes
// at most a 'proposed' action. No connected server is called, no credential
// is read, and nothing leaves SILO: that only happens when a person presses
// the card the runner above then carries out.

// The connections this person may use, with the tool schemas SILO stored the
// last time each was checked. Same reads silo-chat makes, for the same reason:
// the token lives in the table, and the views are what anybody else reads.
/**
 * What Affiliate Studio's mailbox strip needs beyond which mailbox (signed-out
 * mailboxes are listed apart by the caller, as `lapsed`): where there is none --
 * which directory vendors send email (`silo_mcp_catalog.offers`, data, never a
 * vendor named here) and whether pressing Connect can go straight to the
 * vendor. `ready` is false for an own-application vendor this workspace has
 * not saved an application for: that person goes to Ask SILO's connectors.
 * Every read is fail-soft: the strip loses a detail, the send path nothing.
 */
export async function outreachMailboxState({ admin, caller, hasSender = false, lapsed = [] }) {
  const out = { connect: [] };
  // A mailbox to send from, or one to sign in to again: nothing new to connect.
  if (hasSender || lapsed.length) return out;
  try {
    const { data: vendors } = await admin.from('silo_mcp_catalog')
      .select('slug,name,sign_in_route,icon_file,offers,active,native_provider,sort')
      .contains('offers', ['send_email'])
      .eq('active', true)
      .order('sort');
    const rows = (vendors || []).filter((v) => !v.native_provider && ['discover', 'own_client'].includes(v.sign_in_route));
    let saved = new Set();
    if (rows.some((v) => v.sign_in_route === 'own_client')) {
      const { data: apps } = await caller.from('silo_mcp_workspace_clients_v').select('catalog_slug');
      saved = new Set((apps || []).map((a) => a.catalog_slug));
    }
    out.connect = rows.map((v) => ({
      slug: v.slug,
      name: v.name,
      icon_file: v.icon_file || null,
      ready: v.sign_in_route === 'discover' || saved.has(v.slug),
    }));
  } catch { /* no offer: the strip links to Ask SILO's connectors */ }
  return out;
}

async function readConnections(caller) {
  const { data: rows, error } = await caller
    .from('silo_mcp_connections_v')
    .select('id,company_entity_id,label,catalog_slug,server_url,tool_allowlist,write_allowlist,enabled,last_error,needs_reauth')
    .eq('enabled', true)
    .order('label');
  if (error) throw new Refusal('Connections could not be read.', 502);
  const connections = rows || [];
  if (!connections.length) return [];

  // The sending address is a view of its own, not a column on the one above:
  // more than one change rebuilds that view, and `create or replace view` can
  // only append, so two files appending to it collide on merge order. Its
  // boundary is the same (security_invoker, this workspace, this person's
  // connections). A read that fails leaves the address unknown, which asks the
  // question rather than guessing an address to send from.
  const { data: senderRows } = await caller
    .from('silo_mcp_connection_senders_v')
    .select('id,sender_address');
  const senderById = new Map((senderRows || []).map(row => [row.id, row.sender_address || null]));
  // What a person already answered for a tool on this connection, for the same
  // reason and from a view of its own for the same reason as the address above.
  const { data: defaultRows } = await caller
    .from('silo_mcp_connection_defaults_v')
    .select('id,tool_defaults');
  const defaultsById = new Map((defaultRows || []).map(row => [row.id, row.tool_defaults || {}]));
  const { data: toolRows } = await caller
    .from('silo_mcp_results')
    .select('connection_id,payload,created_at')
    .eq('tool_name', 'tools/list')
    .order('created_at', { ascending: false })
    .limit(50);
  const byConnection = new Map();
  for (const row of toolRows || []) {
    if (!row?.connection_id || byConnection.has(row.connection_id)) continue;
    byConnection.set(row.connection_id, Array.isArray(row.payload?.tools) ? row.payload.tools : []);
  }
  return connections.map(row => ({
    ...row,
    sender_address: senderById.get(row.id) || null,
    tool_defaults: defaultsById.get(row.id) || {},
    tools: byConnection.get(row.id) || [],
  }));
}

// WHICH account a send goes through, decided without a model and without a
// guess. One connection with one usable sending tool is the ordinary case and
// needs no question. Two mailboxes is a real choice, so it is handed back as
// a reason rather than resolved by picking the first -- a person says which,
// and the typed route carries the answer.
// A tool whose own name or title says it saves a draft, and not that it
// sends one. Read from what the server publishes, never from a vendor list.
export function savesDraftOnly(tool) {
  const words = `${tool?.name || ''} ${tool?.annotations?.title || tool?.title || ''}`.toLowerCase();
  return /draft/.test(words) && !/send/.test(words);
}

export function resolveSendingTool(connections, options = {}) {
  return resolveWriteTool(connections, { ...options, shape: WRITE_SHAPES.send });
}

// WHICH tool a write goes through, for ANY capability. The email case is the
// same question with the email shape: a tool an admin allowed to write, whose
// published schema carries the slots this capability needs. A tool that cannot
// carry them is not a candidate -- a mail server's send and a tracker's create
// are both write-allowlisted on their own connections, and picking the wrong
// one would send a task description to a supplier.
export function resolveWriteTool(connections, { label, shape = WRITE_SHAPES.send } = {}) {
  const candidates = [];
  const rejected = [];
  for (const connection of connections) {
    if (label && !String(connection.label || '').toLowerCase().includes(String(label).toLowerCase())) continue;
    for (const name of connection.write_allowlist || []) {
      if (!(connection.tool_allowlist || []).includes(name)) continue;
      const published = (connection.tools || []).find(tool => tool?.name === name) || null;
      const schema = published?.input_schema || null;
      if (!schema) continue;
      // A tool that only SAVES a draft takes exactly the same slots as one
      // that sends, so it fits the shape -- and then "succeeds" with a draft
      // nobody receives. Live, 2026-12-14: a mailbox allowing create_draft
      // and send_message took create_draft (first in the list) for an
      // outreach send, and the send was refused as unconfirmed. A sending
      // shape never takes a tool whose own name or title says draft.
      if (shape.tool_noun === 'sending tool' && savesDraftOnly(published)) continue;
      // Does this tool publish what the shape needs? Asked with SILO's own
      // probe draft, so the answer is about the SCHEMA and not about today's
      // content: every required slot gets a non-empty stand-in.
      const fit = buildToolArguments({
        schema,
        draft: SHAPE_PROBE,
        purpose: 'probe',
        shape,
        defaults: (connection.tool_defaults || {})[name] || null,
      });
      // An argument a person has not answered yet is NOT a reason to reject
      // the tool: that is the question the draft asks. A missing slot is.
      const fits = fit.ok || Boolean(fit.needs);
      if (!fits) rejected.push(`${connection.label}/${name}`);
      candidates.push({ connection, tool: name, schema, fits, complete: fit.ok, why: fit.ok ? null : fit.reason || null });
    }
  }
  // Fit NARROWS the choice, and where NOTHING fits there is no choice to
  // offer. Live, 2026-12-07: a workspace with a tracker on two connections and
  // no mailbox was told "more than one connected system could send this
  // (Linear, monday.com). Say which one" -- neither can send anything, so the
  // question was a choice between two wrong answers, and the thing a person
  // could actually act on (no sending tool is switched on) was never said.
  const fitting = candidates.filter(entry => entry.fits);
  if (!fitting.length) {
    // One candidate gets its own precise reason, because "this tool publishes
    // no attachment shape" tells a person what to do and "nothing is switched
    // on" does not.
    const only = candidates.length === 1 ? candidates[0] : null;
    if (only?.why) {
      return { ok: false, reason: `${only.connection.label} cannot carry that: ${only.why}` };
    }
    return {
      ok: false,
      reason: shape.tool_noun === 'sending tool'
        ? `no connected mailbox in this workspace has a sending tool switched on${rejected.length ? ` (tried ${rejected.join(', ')})` : ''}`
        : `no connected system in this workspace has a tool switched on that SILO can use for that${rejected.length ? ` (tried ${rejected.join(', ')})` : ''}`,
    };
  }
  const labels = [...new Set(fitting.map(entry => entry.connection.label))];
  if (labels.length > 1) {
    // The labels travel with the refusal so the page can offer them as
    // buttons. Asking a person to retype a name SILO already knows is how the
    // choice got abandoned rather than made.
    return {
      ok: false,
      reason: `more than one connected system could do this (${labels.join(', ')}). Say which one.`,
      ambiguous: true,
      choices: labels,
    };
  }
  // One system, several tools that fit: the one SILO can fill completely
  // wins over one that still needs a question answered (a forward that wants
  // a message id is not a send), whatever order an admin ticked them in.
  const best = fitting.find(entry => entry.complete) || fitting[0];
  const { connection, tool, schema } = best;
  return { ok: true, connection, tool, schema };
}

// A draft with every slot filled, used ONLY to ask whether a schema fits a
// shape. It is never sent: nothing here reaches a connected server.
const SHAPE_PROBE = {
  to: 'probe@example.invalid',
  cc: [],
  subject: 'probe',
  body: 'probe',
  sender: 'probe@example.invalid',
};

// What a person has queued and SILO can offer to send. Read-only.
async function listWaitingWork({ caller, limit }) {
  const connections = await readConnections(caller);
  const sender = resolveSendingTool(connections);
  const { data: rows, error } = await caller
    .from('po_vendor_emails')
    .select('id,po_header_id,to_email,cc_emails,subject,queued_at,po_headers!inner(id,po_name)')
    .eq('status', 'queued')
    .order('queued_at', { ascending: true })
    .limit(Math.min(Math.max(limit, 1), 20));
  if (error) throw new Refusal('Queued emails could not be read.', 502);

  // A card is only offered for work NOTHING is already proposed for: a second
  // card for the same purchase order is how a factory gets two emails, and the
  // database refuses it anyway.
  const openIds = new Set();
  const { data: open } = await caller
    .from('silo_action_requests')
    .select('target_id,status')
    .eq('capability', 'send_po_email')
    .in('status', ['proposed', 'approved', 'running', 'unknown']);
  for (const row of open || []) if (row?.target_id) openIds.add(row.target_id);

  const waiting = (rows || [])
    .filter(row => !openIds.has(row.po_header_id))
    .map(row => ({
      capability: 'send_po_email',
      target: row.po_header_id,
      title: `Send ${row.po_headers?.po_name || 'this purchase order'} to its vendor`,
      what: row.po_headers?.po_name || null,
      to: row.to_email,
      cc: row.cc_emails || [],
      queued_at: row.queued_at,
    }));

  return reply({
    ok: true,
    waiting,
    // Why there is nothing to press, when there is something to send but
    // nowhere to send it from. The page says this once; it never guesses.
    via: sender.ok ? sender.connection.label : null,
    blocked: sender.ok ? null : sender.reason,
  });
}

// One purchase order, by id or by the name a person would say.
async function resolvePo({ caller, ref }) {
  if (!ref) throw new Refusal('Say which purchase order.', 400);
  if (/^[0-9a-f-]{36}$/i.test(ref)) {
    const { data, error } = await caller
      .from('po_headers').select('id,po_name,factory_id,company_entity_id').eq('id', ref).maybeSingle();
    if (error || !data) throw new Refusal('That purchase order is not available in this workspace.', 404);
    return data;
  }
  // "THE LATEST ONE" names a purchase order as surely as its number does, and
  // was answered with a question (live, 2026-12-08: "Draft email for latest
  // po"). The newest the CALLER can see, by when it was created.
  if (meansNewest(ref)) {
    const { data: newest, error: newestError } = await caller
      .from('po_headers')
      .select('id,po_name,factory_id,company_entity_id')
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .limit(1);
    if (newestError) throw new Refusal('That purchase order could not be looked up.', 502);
    if (!newest?.length) throw new Refusal('There is no purchase order in this workspace yet.', 404);
    return newest[0];
  }
  const { data, error } = await caller
    .from('po_headers')
    .select('id,po_name,factory_id,company_entity_id')
    .ilike('po_name', `%${ref.replace(/[%_]/g, '')}%`)
    .limit(3);
  if (error) throw new Refusal('That purchase order could not be looked up.', 502);
  if (!data?.length) throw new Refusal(`No purchase order in this workspace matches "${ref}".`, 404);
  if (data.length > 1) {
    throw new Refusal(`"${ref}" matches ${data.map(row => row.po_name).join(', ')}. Say which one.`, 409);
  }
  return data[0];
}

async function draftNativeTask({ caller, userId, title, expectedCompany }) {
  const task = typeof title === 'string' ? title.trim() : '';
  if (task.length < 2 || task.length > 150 || /[\r\n]/.test(task)) throw new Refusal('Give the task a short title.', 422);
  const { data: company, error: scopeError } = await caller.rpc('active_company_id');
  if (scopeError || !company || company !== expectedCompany) throw new Refusal('Reopen SILO in the workspace where this task belongs.', 409);
  const { data: action, error } = await caller.from('silo_action_requests').insert({
    company_entity_id: company, requested_by: userId, capability: 'create_silo_task',
    title: task, detail: { kind: 'native_task' },
  }).select('id,expires_at').maybeSingle();
  if (error || !action?.id) throw new Refusal('Could not prepare that task. Nothing was created.', 409);
  return reply({ ok: true, action: {
    id: action.id, kind: 'native_task', capability: 'create_silo_task', via: 'SILO Task Manager',
    what: task, body: 'Private · assigned to you', expires_at: action.expires_at,
  } });
}

async function draftAction(options) {
  // A DEAD CARD MUST NOT BLOCK A LIVE ASK (20261208020000). Both one-open-card
  // indexes count a card as open by STATUS alone, and nothing ever moved an
  // expired card off `proposed` -- so a card that died hours ago held the slot
  // for the identical ask, for everyone in the workspace, forever. Found live
  // 2026-12-08: both open cards in production were already past their
  // deadline, one of them blocking a Gmail forward Blake kept being told was
  // "already waiting".
  //
  // Swept HERE, once, before any of the four drafts, because every one of them
  // inserts into the same table against the same indexes. The sweep is the
  // database's (`silo_action_expire_overdue`, definer, scoped to this company
  // and to past-deadline `proposed` rows only) because the card in the way may
  // be a coworker's, which the caller's own RLS will not let them update.
  //
  // It is best-effort on purpose: if it fails, the draft below still runs and
  // either succeeds or refuses exactly as it did before, so a sweep that could
  // not run never takes away an action that would have worked.
  try {
    await options.caller.rpc('silo_action_expire_overdue', {});
  } catch (_err) {
    // Deliberately ignored -- see above.
  }
  // A capability whose behaviour is entirely DECLARED has no entry in the code
  // registry: the row says which table, which column and which values, so the
  // draft is built from the row and nothing here knows what a purchase order
  // or a task is. That is checked FIRST, because the registry below is the
  // older, hand-written half.
  // The two hand-written capabilities skip this read: they are the proven
  // paths and a round-trip on every send is a cost nobody asked for.
  const declared = CODE_CAPABILITIES.has(options.capability || (options.noun ? '' : 'send_po_email'))
    ? null
    : await declaredCapability(options.caller, options.capability, options.noun);
  if (options.recordOnly && (!options.capability || !declared?.record_write || declared.needs_connection !== false)) {
    throw new Refusal('That is not an available native record change.', 400);
  }
  if (declared?.record_write) return draftRecordWrite({ ...options, declared });
  if (declared?.capability === 'call_connected_tool') return draftConnectedTool({ ...options, declared });
  // A CATALOG OPERATION: a SILO function or edge function the catalog row
  // names (20261219010000). The row is the whole contract -- which service,
  // which arguments, which gate -- so nothing here knows what it does.
  if (declared && OPERATION_KINDS.has(declared.service_kind)) return draftOperation({ ...options, declared });

  const capability = capabilityFor(options.capability || 'send_po_email');
  if (!capability) throw new Refusal('SILO has nothing it can prepare for that yet.', 400);
  if (capability.capability === 'create_tracker_issue') return draftTrackerIssue({ ...options, capability });
  if (capability.capability === 'send_affiliate_outreach') return draftOutreachEmail({ ...options, capability });
  if (capability.capability === 'send_affiliate_message') return draftAffiliateMessage({ ...options, capability });
  if (capability.capability !== 'send_po_email') {
    throw new Refusal('SILO has nothing it can prepare for that yet.', 400);
  }
  return draftPoEmail({ ...options, capability });
}

/** The old card, read as the CALLER, turned back into the ask that made it. */
async function redraftAction({ actionId, caller, admin, userId, now }) {
  const { data: old, error } = await caller
    .from('silo_action_requests')
    .select('id,capability,detail,status,expires_at,connection_id,requested_by')
    .eq('id', actionId)
    .maybeSingle();
  if (error || !old) throw new Refusal('That card is not available in this workspace.', 404);
  // Your own card only. Raising a coworker's ask again would put a card in
  // front of you that you never asked for, under your name.
  if (old.requested_by !== userId) throw new Refusal('Only the person who raised a card can raise it again.', 403);
  const lapsed = old.status === 'proposed' && old.expires_at && new Date(old.expires_at).getTime() <= now().getTime();
  if (!['failed', 'expired', 'cancelled'].includes(old.status) && !lapsed) {
    // Done, running, waiting or UNKNOWN. Unknown above all: the call may have
    // gone out, and a second card is how something is sent twice.
    throw new Refusal(old.status === 'unknown'
      ? 'SILO cannot tell whether that went out, so it will not raise it again. Check the app first.'
      : `That card is ${old.status}, so there is nothing to raise again.`, 409);
  }
  const detail = old.detail && typeof old.detail === 'object' ? old.detail : {};
  if (old.capability !== 'call_connected_tool' || detail.kind !== 'tool_call'
      || typeof detail.tool !== 'string' || !detail.tool
      || !detail.arguments || typeof detail.arguments !== 'object') {
    throw new Refusal('That one is rebuilt from a SILO record, so ask for it again in your own words.', 409);
  }
  // The connection it went through, by the label the caller can see. A
  // connection that is gone or no longer theirs is not visible, and the draft
  // then refuses rather than picking another one for them.
  const { data: via } = old.connection_id
    ? await caller.from('silo_mcp_connections_v').select('id,label').eq('id', old.connection_id).maybeSingle()
    : { data: null };
  if (!via?.label) throw new Refusal('The app that card went through is no longer connected here.', 409);
  return draftAction({
    capability: 'call_connected_tool',
    targetRef: '',
    targetRefs: null,
    noun: '',
    inputs: { connection: via.label, tool: detail.tool, arguments: detail.arguments },
    saveInputs: false,
    note: null,
    caller, admin, userId,
  });
}

const CODE_CAPABILITIES = new Set(['send_po_email', 'create_tracker_issue', 'file_invoice_as_payment_request', 'send_affiliate_outreach', 'send_affiliate_message']);

/** The capability row, read as the CALLER so a workspace that cannot see the
 *  contract gets nothing. Null where the name is not a capability at all. */
async function declaredCapability(caller, name, noun) {
  const key = String(name || '').trim();
  const called = String(noun || '').trim().toLowerCase();
  if (!key && !called) return null;
  const columns = 'capability,noun,target_table,record_write,needs_connection,service_kind,service_ref,inputs,label';
  if (key) {
    const { data } = await caller
      .from('silo_action_capabilities')
      .select(columns)
      .eq('capability', key)
      .eq('active', true)
      .maybeSingle();
    return data || null;
  }
  // BY THE WORD A PERSON USED. Which words mean which record is the
  // capability row's to declare (`record_write.names`), so "mark PO 341 as
  // sent" finds its capability without anything here knowing what a purchase
  // order is -- and a noun nothing declares finds nothing, which is a
  // fall-through to the ordinary answer rather than a guess.
  const { data } = await caller
    .from('silo_action_capabilities')
    .select(columns)
    .eq('active', true)
    .contains('record_write', { names: [called] })
    .limit(2);
  const rows = data || [];
  if (rows.length !== 1) return null;
  return rows[0];
}

/** A change to one of SILO's OWN records: which table, which column and which
 *  values are all the capability row's, and the values this workspace may
 *  choose come from the database rather than from here -- a purchase order's
 *  steps are company data. Nothing in this function knows what it is moving. */
async function draftRecordWrite({ declared, targetRef, targetRefs, inputs, caller, userId, expectedCompany }) {
  const table = declared.target_table;
  const findBy = declared.record_write?.find_by || null;
  if (!table) throw new Refusal('That action names nothing in SILO to change.', 400);
  // ONE RECORD OR SEVERAL, the same path. "mark PO 341 as shipped" and "mark
  // PO 341, 342 and 344 as shipped" differ only in how many references came
  // in, and a card of one is a batch of one -- so there is no second draft,
  // no second run and no second thing to test.
  const refs = (Array.isArray(targetRefs) && targetRefs.length ? targetRefs : [targetRef])
    .map(ref => String(ref ?? '').trim())
    .filter(Boolean);
  if (!refs.length) throw new Refusal('Say which one.', 400);
  if (refs.length > 25) {
    throw new Refusal(`One card carries at most 25 records, and that named ${refs.length}. Ask for them in smaller groups.`, 409);
  }
  if (new Set(refs.map(ref => ref.toLowerCase())).size !== refs.length) {
    throw new Refusal('That named the same record twice.', 409);
  }

  // Every one of them, resolved before anything is proposed: a name that
  // matches nothing, or two records, is a question about the whole ask rather
  // than a card with a hole in it.
  const records = [];
  for (const ref of refs) {
    records.push(await resolveDeclaredRecord({
      caller, table, findBy, ref, valueColumn: declared.record_write.column,
    }));
  }
  const record = records[0];
  if (!record.company) throw new Refusal('Pick a workspace first.', 409);
  if (expectedCompany && record.company !== expectedCompany) {
    throw new Refusal('The workspace changed before this proposal was prepared. Nothing was proposed.', 409);
  }
  if (records.some(row => row.company !== record.company)) {
    throw new Refusal('Those records are not all in this workspace.', 409);
  }

  // What this workspace may set, asked of the database: for a purchase order
  // that is its own po_status_options, filtered by the flags the capability
  // declares, so approve and cancel are not among them.
  // A TYPED row (value_type date | text, 20261219040000) has no list: the
  // value is the person's own, checked for its type by the database -- the
  // same check apply makes again before it writes.
  const typed = declared.record_write?.value_type || null;
  const asked = String(inputs?.value ?? '').trim();
  let offered = [];
  let chosen = null;
  if (typed) {
    if (!asked) {
      return reply({
        ok: true, capability: declared.capability, target: record.id, what: record.label,
        needs_input: [{ key: 'value', kind: typed, question: `${declared.record_write.ask} ...?` }],
      });
    }
    const { data: fits, error: fitError } = await caller
      .rpc('silo_action_record_write_value_ok', { p_capability: declared.capability, p_value: asked });
    if (fitError) throw new Refusal('SILO could not check that value.', 502);
    if (fits !== true) {
      throw new Refusal(typed === 'date'
        ? `"${asked}" is not a date SILO can set. Use YYYY-MM-DD.`
        : `That text is not one SILO can set on ${declared.noun || 'this record'}.`, 409);
    }
    chosen = { value: asked, label: asked };
  } else {
  const { data: options, error: optionsError } = await caller
    .rpc('silo_action_record_write_options', { p_capability: declared.capability });
  if (optionsError) throw new Refusal('SILO could not read what that may be set to.', 502);
  offered = (options || []).filter(row => row?.value);
  if (!offered.length) {
    throw new Refusal(`This workspace has nothing SILO may set ${declared.noun} to.`, 409);
  }

  // A value the person named, matched against what is offered -- never
  // invented, and never the first one as a guess.
  chosen = asked
    ? offered.find(row => String(row.value).toLowerCase() === asked.toLowerCase())
      || offered.find(row => String(row.label || '').toLowerCase() === asked.toLowerCase())
    : null;
  if (asked && !chosen) {
    throw new Refusal(
      `"${asked}" is not one SILO may set here. This workspace offers ${offered.map(row => row.label || row.value).join(', ')}.`, 409);
  }
  if (!chosen) {
    // Nothing named: the card asks, with the workspace's own words on it.
    return reply({
      ok: true,
      capability: declared.capability,
      target: record.id,
      what: record.label,
      needs_input: [{
        key: 'value',
        kind: 'choice',
        question: `${declared.record_write.ask} ...?`,
        choices: offered.map(row => ({ value: row.value, label: row.label || row.value })),
      }],
    });
  }
  }

  const currentOf = (row) => (row.current === null || row.current === undefined ? null : String(row.current));
  const current = currentOf(record);
  // Records already where the person is asking for are not a refusal when
  // others would move -- they are simply not on the card, and the reply says
  // so. All of them already there IS the refusal.
  const moving = records.filter(row => currentOf(row) !== chosen.value);
  const settled = records.length - moving.length;
  if (!moving.length) {
    throw new Refusal(records.length === 1
      ? `${record.label || 'That'} is already ${chosen.label || chosen.value}.`
      : `All ${records.length} of those are already ${chosen.label || chosen.value}.`, 409);
  }

  // An unanswered card still counts as open, and the one-open-per-target
  // index would then block this record forever. Same sweep, same place, as
  // every other draft.
  await caller.rpc('silo_action_expire_stale');

  const title = moving.length === 1
    ? `${declared.record_write.ask} ${chosen.label || chosen.value}: ${moving[0].label || declared.noun}`
    : `${declared.record_write.ask} ${chosen.label || chosen.value}: ${moving.length} ${declared.noun || 'records'}`;
  const { data: proposed, error: proposeError } = await caller
    .from('silo_action_requests')
    .insert({
      // The company of the RECORD, explicitly: the stamping trigger would fill
      // an omitted one from active_company_id() at write time, so a workspace
      // switch landing between the read and this insert would stamp the new
      // company and pass its own policy.
      company_entity_id: record.company,
      capability: declared.capability,
      title: title.slice(0, 200),
      detail: {
        kind: 'record_write',
        record: moving.length === 1 ? moving[0].label : `${moving.length} ${declared.noun || 'records'}`,
        field: declared.record_write.column,
        now: moving.length === 1 ? currentOf(moving[0]) : null,
        becomes: chosen.value,
        becomes_label: chosen.label || chosen.value,
      },
      target_table: table,
      // A card for one record keeps its own target, so every link that reads
      // it still works; a card for several carries none and its records are
      // rows (20261207180000).
      target_id: moving.length === 1 ? moving[0].id : null,
      requested_by: userId,
    })
    .select('id,expires_at')
    .maybeSingle();
  if (proposeError || !proposed) {
    throw new Refusal(`That could not be put in front of you -- ${proposeWhy(proposeError)}.`, 409);
  }

  // One row per record, always -- including the card of one. The database
  // refuses a record already sitting on another open card, which is what stops
  // the same purchase order being moved twice by two approvals, so a refusal
  // here takes the whole card down rather than leaving a short one.
  const { error: targetsError } = await caller
    .from('silo_action_request_targets')
    .insert(moving.map(row => ({
      company_entity_id: record.company,
      action_id: proposed.id,
      capability: declared.capability,
      target_table: table,
      target_id: row.id,
      label: row.label ? String(row.label).slice(0, 200) : null,
    })));
  if (targetsError) {
    await caller.from('silo_action_requests').update({ status: 'cancelled' }).eq('id', proposed.id);
    throw new Refusal(/one_open|duplicate key/i.test(targetsError.message || '')
      ? 'One of those records is already waiting on another card. Answer that one first.'
      : `That could not be put in front of you -- ${proposeWhy(targetsError)}.`, 409);
  }

  return reply({
    ok: true,
    action: {
      id: proposed.id,
      capability: declared.capability,
      title: title.slice(0, 200),
      what: moving.length === 1 ? moving[0].label : `${moving.length} ${declared.noun || 'records'}`,
      via: 'SILO',
      kind: 'record_write',
      value: chosen.value,
      value_label: chosen.label || chosen.value,
      was: moving.length === 1 ? currentOf(moving[0]) : null,
      // Every record on the card, with what each one holds now, because a
      // count without the list behind it is not something a person can check.
      records: moving.map(row => ({ record: row.label, now: currentOf(row) })),
      already: settled || undefined,
      expires_at: proposed.expires_at ?? null,
    },
    saved: [],
    not_saved: [],
  });
}

/** One record of a declared table, by id or by the column the capability says
 *  a person names it with. Same shape as resolvePo and resolveTask, and the
 *  same reason: a person says "Incotexco-480", not a uuid, and two matches is
 *  a question rather than a guess. */
async function resolveDeclaredRecord({ caller, table, findBy, ref, valueColumn }) {
  // The shape CHECK on record_write allows nothing but [a-z_][a-z0-9_]*, and
  // this is checked again here because PostgREST would take a crafted string
  // literally.
  const column = /^[a-z_][a-z0-9_]{0,62}$/.test(String(findBy || '')) ? String(findBy) : null;
  const value = /^[a-z_][a-z0-9_]{0,62}$/.test(String(valueColumn || '')) ? String(valueColumn) : null;
  const columns = ['id', column, value, 'company_entity_id'].filter(Boolean);
  const read = async (filter) => {
    let query = caller.from(table).select([...new Set(columns)].join(','));
    query = filter(query);
    const { data, error } = await query.limit(3);
    if (error) throw new Refusal('That record could not be looked up.', 502);
    return data || [];
  };

  if (/^[0-9a-f-]{36}$/i.test(ref)) {
    const rows = await read(query => query.eq('id', ref));
    if (!rows.length) throw new Refusal('That record is not available in this workspace.', 404);
    return {
      id: rows[0].id,
      label: column ? rows[0][column] : null,
      current: value ? rows[0][value] ?? null : null,
      company: rows[0].company_entity_id || null,
    };
  }
  if (!column) throw new Refusal('Say which one, by its id.', 400);
  const rows = await read(query => query.ilike(column, `%${String(ref).replace(/[%_]/g, '')}%`));
  if (!rows.length) throw new Refusal(`Nothing in this workspace matches "${ref}".`, 404);
  if (rows.length > 1) {
    throw new Refusal(`"${ref}" matches ${rows.map(row => row[column]).join(', ')}. Say which one.`, 409);
  }
  return {
    id: rows[0].id,
    label: rows[0][column],
    current: value ? rows[0][value] ?? null : null,
    company: rows[0].company_entity_id || null,
  };
}

/** A tool's name as a person would read it: what the server published as its
 *  title, or its own name unpicked into words. */
function toolLabel(tool, fallbackName) {
  const given = typeof tool?.annotations?.title === 'string' ? tool.annotations.title.trim() : '';
  if (given) return given.slice(0, 80);
  const words = String(fallbackName || '')
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
  if (!words) return String(fallbackName || 'That tool');
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 80);
}

/** A card for ANY tool a workspace switched on. There is no SILO record here
 *  and nothing is declared about the tool: the connection's own write list
 *  decides what may be proposed, and the arguments are built from the server's
 *  own published schema exactly as every other write is. */
// How many open cards for one tool are read back when an insert collides, to
// find the one that collided. A workspace may legally hold several (the index
// keys on the arguments too); this is a bound, not a limit on the feature.
const SAME_TOOL_CARD_LIMIT = 20;

// THE SAME ASK, judged the way the index judges it: by the arguments. The
// index digests `detail->>'arguments'`, which is Postgres's own JSON text, and
// that text is not what JSON.stringify writes here (spacing, key order), so
// the comparison is made on a canonical form of both sides instead of on the
// stored text. Reaching the caller of this means the database already refused
// a duplicate, so an exactly-equal row exists; this finds it.
function canonicalArguments(value) {
  // Trimmed, because every supplied value is trimmed before it is stored.
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(canonicalArguments);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((out, key) => {
      out[key] = canonicalArguments(value[key]);
      return out;
    }, {});
  }
  return value === undefined ? null : value;
}
function sameArguments(a, b) {
  try {
    return JSON.stringify(canonicalArguments(a ?? {})) === JSON.stringify(canonicalArguments(b ?? {}));
  } catch (_err) {
    // Unserialisable either side is not a match: a card nobody can compare is
    // not a card to hand back.
    return false;
  }
}

async function draftConnectedTool({ declared, inputs, note, caller, userId }) {
  const label = String(inputs?.connection ?? '').trim();
  const toolName = String(inputs?.tool ?? '').trim();
  if (!toolName) throw new Refusal('Say which tool SILO should use.', 400);

  const connections = await readConnections(caller);
  const connection = label ? resolveConnection(connections, label) : null;
  if (label && !connection) {
    throw new Refusal(`No connected system in this workspace answers to "${label}".`, 404);
  }

  // Which connections hold this tool as a WRITE. More than one is a choice for
  // the person, not a guess here.
  const holders = (connection ? [connection] : connections).filter(row =>
    row.enabled
    && (row.write_allowlist || []).includes(toolName)
    && (row.tool_allowlist || []).includes(toolName));
  if (!holders.length) {
    throw new Refusal(
      `${toolName} is not one of the tools ${connection ? connection.label : 'any connected system here'} is allowed to change anything with. An admin switches that on in Integrations.`, 409);
  }
  if (holders.length > 1) {
    throw new Refusal(
      `more than one connected system could do this (${holders.map(row => row.label).join(', ')}). Say which one.`,
      409, holders.map(row => row.label));
  }

  const chosen = holders[0];
  const publishedTool = (chosen.tools || []).find(tool => tool?.name === toolName) || null;
  const schema = publishedTool?.input_schema || null;
  if (!schema) {
    throw new Refusal(`${chosen.label} did not publish what ${toolName} takes, so SILO cannot build the call.`, 409);
  }

  // The arguments a person supplied for THIS tool, under the server's own
  // property names. SILO invents nothing: a property the server publishes and
  // nobody answered is a question, not a guess.
  const supplied = {};
  // Two ways an argument arrives, and neither is a guess: a whole object from
  // the model's propose tool, and an answer a person typed on a card. Both are
  // filtered against the server's own published properties below.
  const offered = inputs?.arguments && typeof inputs.arguments === 'object' ? inputs.arguments : {};
  for (const [key, value] of Object.entries(offered)) {
    const text = typeof value === 'string' ? value.trim() : (value === null || value === undefined ? '' : String(value));
    if (text) supplied[key] = text;
  }
  for (const [key, value] of Object.entries(inputs || {})) {
    if (!key.startsWith('tool_default:')) continue;
    const text = String(value ?? '').trim();
    if (text) supplied[key.slice('tool_default:'.length)] = text;
  }
  const defaults = (chosen.tool_defaults || {})[toolName] || {};

  // THE ARGUMENTS, and nothing else. There is no SILO draft behind this card,
  // so SILO maps no slot of its own and fills no value nobody gave it: that is
  // what the email and tracker shapes are for, and borrowing one here would
  // put a purchase order's subject into somebody's unrelated tool. Every
  // argument is either a person's answer or a value they already saved, under
  // a name the SERVER publishes.
  const published = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  const required = (Array.isArray(schema.required) ? schema.required : []).map(String);
  const args = {};
  const unanswered = [];
  for (const name of required) {
    const value = supplied[name] ?? defaults[name];
    if (typeof value === 'string' && value.trim()) {
      args[name] = value.trim();
      continue;
    }
    unanswered.push({
      property: name,
      // The server's own words for it, where it published any.
      description: typeof published[name]?.description === 'string'
        ? published[name].description.slice(0, 300) : null,
      enum: Array.isArray(published[name]?.enum) ? published[name].enum.slice(0, 20) : null,
    });
  }
  // An argument a person gave that the server publishes but does not require.
  for (const [key, value] of Object.entries(supplied)) {
    if (key in args || !(key in published)) continue;
    args[key] = value;
  }

  if (unanswered.length) {
    // Asked, not saved: keeping an answer needs a declaration saying which row
    // it belongs to, and a tool nobody declared has none. The question is the
    // server's own words; SILO adds no field of its own.
    return reply({
      ok: true,
      capability: declared.capability,
      target: null,
      what: toolName,
      via: chosen.label,
      needs_input: unanswered.map(item => ({
        key: `tool_default:${item.property}`,
        kind: 'text',
        question: `${chosen.label} needs ${item.property}${item.description ? ` (${item.description})` : ''}`
          + `${item.enum ? `. One of: ${item.enum.join(', ')}` : ''}. What should SILO use?`,
      })),
    });
  }

  // THE CARD'S TITLE IN PLAIN WORDS. Blake, 2026-12-07, on a Gmail card that
  // read "forward on Gmail": a tool's own name is a function name, and a
  // person reading a card should not have to know it. The server's published
  // title is used where it has one, and otherwise its name is unpicked into
  // words -- `forward_message` and `forwardMessage` both become "Forward
  // message". Nothing is invented: both are the server's own word for its own
  // tool.
  const title = `${toolLabel(publishedTool, toolName)} on ${chosen.label}`;
  const { data: proposed, error: proposeError } = await caller
    .from('silo_action_requests')
    .insert({
      company_entity_id: chosen.company_entity_id,
      capability: declared.capability,
      title: title.slice(0, 200),
      detail: {
        kind: 'tool_call',
        tool: toolName,
        // The one-open-per-tool index digests `detail->>'arguments'`, which is
        // this object's own JSON text, so the same ask twice is refused by the
        // database and not only by this function.
        arguments: args,
        tool_properties: Object.keys(schema?.properties || {}).slice(0, 200),
      },
      connection_id: chosen.id,
      requested_by: userId,
    })
    .select('id,expires_at')
    .maybeSingle();
  if (proposeError || !proposed) {
    const already = /one_open_per_tool|duplicate key/i.test(proposeError?.message || '');
    if (!already) {
      throw new Refusal(
        `That could not be put in front of you -- ${proposeWhy(proposeError)}.`, 409);
    }
    // HAND BACK THE CARD THAT IS IN THE WAY, rather than a sentence about it.
    // Blake, 2026-12-08: told "a card is already waiting", with no card on
    // screen and no way to settle one, the model filled the gap by inventing
    // somewhere to look ("check your Gmail connection directly for a pending
    // card"). A refusal a person cannot act on is worse than no answer.
    //
    // THE ROW IT COLLIDED WITH, NOT MERELY THE NEWEST ONE FOR THIS TOOL.
    // Review finding, cycle 1 on #1601, and it is right: the index keys on
    // the ARGUMENTS DIGEST as well as the tool, so two live cards for one
    // tool with different arguments are legal -- and picking the newest would
    // hand back the card for message B to somebody asking about message A,
    // with a button on it. The candidates are read and then matched on the
    // arguments, so what comes back is the ask that was refused or nothing.
    // If it cannot be read back (RLS: a coworker raised it), the old refusal
    // still stands, which is what it said before this existed.
    const { data: blocking } = await caller
      .from('silo_action_requests')
      .select('id,title,detail,status,expires_at,created_at')
      .in('status', ['proposed', 'approved', 'running', 'unknown'])
      .eq('capability', declared.capability)
      .eq('connection_id', chosen.id)
      .eq('detail->>tool', toolName)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .limit(SAME_TOOL_CARD_LIMIT);
    const sameAsk = (Array.isArray(blocking) ? blocking : [])
      .filter(row => sameArguments(row?.detail?.arguments, args));
    // A card in flight is not a card to press: it was approved and its
    // outcome is the runner's to write, so saying so in words is the whole of
    // what SILO honestly has. Only a `proposed` one is handed back.
    const open = sameAsk.find(row => row.status === 'proposed') || null;
    const inFlight = !open ? sameAsk[0] : null;
    if (inFlight) {
      throw new Refusal(
        `That is already under way in ${chosen.label} -- "${String(inFlight.title || 'it')}" was approved`
        + ' and SILO is waiting on the answer. Nothing more can be done with it until that lands.', 409);
    }
    if (!open) throw new Refusal(`That is already waiting on a card in ${chosen.label}.`, 409);
    return reply({
      ok: true,
      // The caller paints this card again and says nothing new was made. It
      // is the SAME card, carrying its own id, so approving what comes back
      // settles the one that was in the way.
      already_waiting: true,
      action: {
        id: open.id,
        capability: declared.capability,
        title: String(open.title || title).slice(0, 200),
        what: toolLabel(publishedTool, toolName),
        tool: toolName,
        via: chosen.label,
        kind: 'tool_call',
        arguments: open.detail?.arguments ?? args,
        expires_at: open.expires_at ?? null,
        note,
      },
      saved: [],
      not_saved: [],
    });
  }

  return reply({
    ok: true,
    action: {
      id: proposed.id,
      capability: declared.capability,
      title: title.slice(0, 200),
      what: toolLabel(publishedTool, toolName),
      tool: toolName,
      via: chosen.label,
      kind: 'tool_call',
      arguments: args,
      expires_at: proposed.expires_at ?? null,
      note,
    },
    saved: [],
    not_saved: [],
  });
}

async function draftPoEmail({ capability, targetRef, inputs, saveInputs, note, caller, admin, userId }) {

  const po = await resolvePo({ caller, ref: targetRef });
  // The same door as the tracker's: an earlier send whose outcome nobody knows
  // answers the ask, so asking twice cannot produce a second Send card. The
  // confirmed path is untouched -- this only fires on a row already settled
  // `unknown`, which nothing in the proven flow produces.
  const unknownSend = await findUnknownAttempt({
    caller, capability: capability.capability, targetId: po.id,
  });
  if (unknownSend) return unknownAttemptReply(unknownSend, { what: po.po_name });

  const connections = await readConnections(caller);
  const sending = resolveSendingTool(connections, { label: inputs?.connection });
  if (!sending.ok) throw new Refusal(`${sending.reason}.`, 409, sending.choices);

  // SILO's own canonical draft. A queued row is what a PERSON wrote and
  // edited, so it wins over a fresh draft; without one, the database composes
  // the same copy the Factories page shows (po_vendor_email_draft), which is
  // the one place that text is written.
  const { data: queuedRows, error: queuedError } = await caller
    .from('po_vendor_emails')
    .select('id,to_email,cc_emails,subject,body,factory_id,company_entity_id')
    .eq('po_header_id', po.id)
    .eq('status', 'queued')
    .limit(2);
  if (queuedError) throw new Refusal('The queued email could not be read.', 502);
  if ((queuedRows || []).length > 1) {
    throw new Refusal(`${po.po_name} has more than one queued email. Tidy it up in SILO first.`, 409);
  }
  let queued = (queuedRows || [])[0] || null;

  // WHAT THE PERSON ASKED TO CHANGE (po-email-changes.mjs): who it goes to,
  // who is copied, the subject, the wording. On a queued email it is SAVED
  // first, as the person, under the queue's own policy -- the write the
  // Factories page makes -- and everything below then reads the saved row. So
  // the card, the arguments and the send-time check all describe one record,
  // and an edit the person may not make is refused here rather than at Send.
  const asked = cleanDraftChanges(inputs?.changes);
  if (!asked.ok) throw new Refusal(`${asked.reason}. Nothing was changed.`, 422);
  const changes = asked.changes;
  if (changes && queued) {
    const patch = {
      ...(changes.to !== undefined ? { to_email: changes.to } : {}),
      ...(changes.cc !== undefined ? { cc_emails: changes.cc } : {}),
      ...(changes.subject !== undefined ? { subject: changes.subject } : {}),
      ...(changes.body !== undefined ? { body: changes.body } : {}),
    };
    // An RLS-refused UPDATE changes zero rows and raises nothing, so the edit
    // is judged by the row that came back.
    const { data: savedRows, error: saveError } = await caller
      .from('po_vendor_emails')
      .update(patch)
      .eq('id', queued.id)
      .eq('status', 'queued')
      .select('id,to_email,cc_emails,subject,body,factory_id,company_entity_id');
    if (saveError || !(savedRows || []).length) {
      throw new Refusal(`${po.po_name}'s email could not be changed -- ${saveError?.message || 'it is no longer waiting, or it is not yours to edit'}. Nothing was changed.`, 403);
    }
    queued = savedRows[0];
  }
  // With nothing queued yet, the changes shape the email BEFORE it is queued.
  const fresh = queued ? null : changes;

  let composed = null;
  if (!queued) {
    const { data, error } = await caller.rpc('po_vendor_email_draft', { p_po_header_id: po.id });
    if (error) throw new Refusal(error.message || 'That purchase order could not be drafted.', 422);
    composed = data || {};
  }

  const factoryId = queued?.factory_id || composed?.factory_id || po.factory_id || null;
  const draft = {
    // A QUEUED row's recipient wins over anything this request supplies. The
    // runner checks the draft against that row again at send time, so a card
    // addressed to anywhere else could never be sent -- and changing who a
    // queued purchase order goes to is an edit, which belongs on the page that
    // owns it rather than in an answer to a question SILO asked.
    to: String((queued ? queued.to_email : (fresh?.to || inputs?.to || composed?.to_email)) || '').trim().toLowerCase(),
    cc: queued?.cc_emails || fresh?.cc || [],
    subject: String(queued?.subject || fresh?.subject || composed?.subject || '').trim(),
    body: String(queued?.body || fresh?.body || composed?.body || ''),
    sender: String(inputs?.sender || sending.connection.sender_address || '').trim().toLowerCase(),
    attachment_filename: composed?.attachment_filename || `${po.po_name || 'purchase-order'}.pdf`,
  };

  // What is still missing, and where each missing thing is KEPT. This is the
  // generic half: the registry says which record and column an input belongs
  // to, so the chat can ask for it once and offer to save it there -- for any
  // action, not this one.
  const context = {
    tool_takes_sender: toolTakesSender(sending.schema),
    factory_id: factoryId,
    factory_name: composed?.factory_name || null,
    connection_id: sending.connection.id,
    connection_label: sending.connection.label,
  };
  const missing = missingInputs(capability, { draft, context, values: inputs });
  if (missing.length) {
    return reply({
      ok: true,
      needs_input: missing,
      capability: capability.capability,
      target: po.id,
      what: po.po_name,
      via: sending.connection.label,
    });
  }

  if (!draft.subject || !draft.body) {
    throw new Refusal(`${po.po_name} has no drafted message yet. Compose it in SILO first.`, 422);
  }

  const built = buildToolArguments({
    schema: sending.schema,
    draft,
    // The only free text SILO writes into a connected server's arguments. It
    // says what SILO is doing and names nobody.
    purpose: 'Sending a purchase order document to a supplier, on behalf of the business that connected this account.',
  });
  if (!built.ok) throw new Refusal(`${built.reason}.`, 422);

  // The same two rules the runner checks again before anything leaves. They
  // are checked here as well because a build that cannot pass them must fail
  // now, with a reason, rather than on the person's press.
  const recipients = { to: draft.to, cc: draft.cc, body: draft.body };
  const check = checkRecipients(built.arguments, recipients);
  if (!check.ok) throw new Refusal(`${check.reason}. Nothing was proposed.`, 422);
  if (!hasPlaceholder(built.arguments)) {
    throw new Refusal('SILO could not put the purchase order into that send. Nothing was proposed.', 422);
  }

  // The queued row is what the runner sends and marks sent, so an action
  // drafted from a composed email has to be queued first. Queued with what
  // the person is about to see on the card, under their own permission -- the
  // database's own queue authority decides whether they may.
  let emailId = queued?.id || null;
  if (!emailId) {
    const { data: inserted, error: insertError } = await caller
      .from('po_vendor_emails')
      .insert({
        // The company of the purchase order, EXPLICITLY -- the stamping
        // trigger would fill an omitted one from active_company_id() at write
        // time, so a workspace switch landing between the read and this insert
        // would stamp the new company and pass its own policy. Sending the
        // starting company makes the check atomic: the trigger leaves a
        // non-null value alone and the insert policy then refuses it.
        company_entity_id: po.company_entity_id,
        po_header_id: po.id,
        factory_id: factoryId,
        to_email: draft.to,
        cc_emails: draft.cc,
        subject: draft.subject,
        body: draft.body,
        status: 'queued',
      })
      .select('id,company_entity_id')
      .maybeSingle();
    if (insertError || !inserted) {
      throw new Refusal(`${po.po_name} could not be queued for sending -- ${proposeWhy(insertError)}. Nothing was proposed.`, 403);
    }
    emailId = inserted.id;
  }

  // Keeping an input is a SEPARATE step, after the send is prepared and never
  // a condition of it. An RLS-refused update returns zero rows rather than an
  // error, so each save is judged by what came back and reported as it went.
  const saved = [];
  const notSaved = [];
  if (saveInputs) {
    for (const input of missingInputsAsked(capability, inputs)) {
      const result = await saveInput({ input, inputs, context, caller });
      (result.ok ? saved : notSaved).push({ record: input.record.table, column: input.record.column, reason: result.reason || null });
    }
  }

  // The company of the DATA, sent explicitly rather than left to the stamping
  // trigger -- the insert policy requires it to equal the active company, so a
  // workspace switch landing mid-request is refused instead of stamped. Same
  // reasoning as the note insert in silo-chat.
  const companyId = queued?.company_entity_id || po.company_entity_id || null;
  if (!companyId) throw new Refusal('Pick a workspace first.', 409);

  // An unanswered card still counts as open, so a card nobody pressed would
  // block this purchase order forever. silo-chat does the same thing in the
  // same place, for the same reason.
  await caller.rpc('silo_action_expire_stale');

  // A CHANGED EMAIL REPLACES ITS OWN WAITING CARD. The card already on screen
  // carries the arguments it was built with, so pressing it after an edit
  // would send the OLD wording. The person's own waiting card for this
  // purchase order is withdrawn before the new one is raised; somebody else's
  // is left alone and the insert below refuses, as it always has.
  if (changes) {
    await caller
      .from('silo_action_requests')
      .update({ status: 'cancelled' })
      .eq('capability', capability.capability)
      .eq('target_id', po.id)
      .eq('status', 'proposed')
      .eq('requested_by', userId);
  }

  const title = `Send ${po.po_name} to ${draft.to}`;
  const { data: proposed, error: proposeError } = await caller
    .from('silo_action_requests')
    .insert({
      company_entity_id: companyId,
      capability: capability.capability,
      title,
      detail: {
        tool_name: sending.tool,
        arguments: built.arguments,
        po_name: po.po_name,
        to: draft.to,
        cc: draft.cc,
        subject: draft.subject,
        connection_label: sending.connection.label,
        note,
        // How this card was built, for the record: no model was involved.
        built_by: 'silo',
      },
      target_table: 'po_headers',
      target_id: po.id,
      connection_id: sending.connection.id,
      requested_by: userId,
    })
    .select('id,expires_at')
    .maybeSingle();
  if (proposeError || !proposed) {
    throw new Refusal(`That could not be put in front of you -- ${proposeWhy(proposeError)}. Nothing was proposed.`, 409);
  }

  return reply({
    ok: true,
    action: {
      id: proposed.id,
      capability: capability.capability,
      title,
      po_name: po.po_name,
      to: draft.to,
      cc: draft.cc,
      subject: draft.subject,
      // The wording, so the card can show what will be sent.
      body: draft.body,
      via: sending.connection.label,
      expires_at: proposed.expires_at ?? null,
      note,
      ...(changes ? { changed: Object.keys(changes) } : {}),
    },
    saved,
    not_saved: notSaved,
  });
}

// AN AFFILIATE OUTREACH EMAIL, FROM THE PERSON'S OWN MAILBOX.
//
// The message is the one a person wrote in Affiliate Studio; SILO adds
// nothing to it but the person's own sign-up link, which is minted at SEND
// time (silo_action_outreach_claim) so a card nobody presses spends no link.
// The card carries the {signup_link} placeholder; the runner fills it.
export const SIGNUP_LINK = '{signup_link}';

/**
 * The mailbox a Studio send goes out from. The exact one Studio showed, by
 * id: a label can name two. A mailbox signed out at its vendor is never sent
 * from (review of #1668).
 */
async function pickMailbox(caller, inputs) {
  const connections = await readConnections(caller);
  const wantId = String(inputs?.connection_id || '').trim();
  let pool = connections.filter((c) => !c.needs_reauth);
  if (wantId) {
    const exact = connections.find((c) => c.id === wantId);
    if (!exact) throw new Refusal('That mailbox is no longer connected here. Reload and pick again.', 409);
    if (exact.needs_reauth) throw new Refusal(`${exact.label} needs you to sign in again before SILO can send from it.`, 409);
    pool = [exact];
  }
  const sending = resolveWriteTool(pool, { label: wantId ? undefined : inputs?.connection, shape: WRITE_SHAPES.message });
  if (!sending.ok) throw new Refusal(`${sending.reason}.`, 409, sending.choices);
  return sending;
}

/**
 * EMAIL TO AN AFFILIATE ALREADY IN THE PROGRAM (20261214230000). The row was
 * queued in Studio, as the person, to the address SILO holds for that
 * affiliate; this puts the exact send in front of them as a card.
 */
async function draftAffiliateMessage({ capability, targetRef, inputs, note, caller, userId }) {
  if (!/^[0-9a-f-]{36}$/i.test(targetRef || '')) throw new Refusal('Say which message.', 400);
  const { data: msg, error } = await caller
    .from('affiliate_messages')
    .select('id,company_entity_id,program_id,affiliate_id,state,recipient_email,subject,body')
    .eq('id', targetRef)
    .maybeSingle();
  if (error || !msg) throw new Refusal('That message is not available in this workspace.', 404);
  if (!['queued', 'failed'].includes(msg.state)) {
    throw new Refusal(msg.state === 'unknown' || msg.state === 'sending'
      ? 'SILO cannot tell whether that one went out, so it will not send it again. Check your sent mail.'
      : `That message is already ${msg.state}.`, 409);
  }
  const unknownSend = await findUnknownAttempt({ caller, capability: capability.capability, targetId: msg.id });
  if (unknownSend) return unknownAttemptReply(unknownSend, { what: msg.recipient_email });

  const sending = await pickMailbox(caller, inputs);
  const draft = {
    to: String(msg.recipient_email || '').trim().toLowerCase(),
    subject: String(msg.subject || '').trim(),
    body: String(msg.body || ''),
    sender: String(sending.connection.sender_address || '').trim().toLowerCase(),
  };
  if (!draft.to || !draft.subject || !draft.body.trim()) throw new Refusal('That message has no address, subject or wording.', 422);
  if (toolTakesSender(sending.schema) && !draft.sender) {
    throw new Refusal(`${sending.connection.label} needs a sending address. Set it in Ask SILO, then send again.`, 409);
  }
  const built = buildToolArguments({
    schema: sending.schema,
    draft,
    shape: WRITE_SHAPES.message,
    purpose: 'Writing to an affiliate of a program, on behalf of the business that connected this account.',
    defaults: (sending.connection.tool_defaults || {})[sending.tool] || null,
  });
  if (!built.ok) throw new Refusal(`${built.reason}.`, 422);
  const check = checkRecipients(built.arguments, { to: draft.to, cc: [], body: draft.body });
  if (!check.ok) throw new Refusal(`${check.reason}. Nothing was proposed.`, 422);

  await caller.rpc('silo_action_expire_stale');
  const title = `Email ${draft.to}`;
  const { data: proposed, error: proposeError } = await caller
    .from('silo_action_requests')
    .insert({
      company_entity_id: msg.company_entity_id,
      capability: capability.capability,
      title,
      detail: {
        tool_name: sending.tool,
        arguments: built.arguments,
        to: draft.to,
        subject: draft.subject,
        connection_label: sending.connection.label,
        note,
        built_by: 'silo',
      },
      target_table: 'affiliate_messages',
      target_id: msg.id,
      connection_id: sending.connection.id,
      requested_by: userId,
    })
    .select('id,expires_at')
    .maybeSingle();
  if (proposeError || !proposed) {
    throw new Refusal(`That could not be put in front of you -- ${proposeWhy(proposeError)}. Nothing was proposed.`, 409);
  }
  return reply({
    ok: true,
    action: {
      id: proposed.id,
      capability: capability.capability,
      title,
      to: draft.to,
      subject: draft.subject,
      body: draft.body,
      via: sending.connection.label,
      expires_at: proposed.expires_at ?? null,
    },
  });
}

async function draftOutreachEmail({ capability, targetRef, inputs, note, caller, userId }) {
  if (!/^[0-9a-f-]{36}$/i.test(targetRef || '')) throw new Refusal('Say which outreach message.', 400);
  const { data: msg, error } = await caller
    .from('affiliate_outreach_drafts')
    .select('id,company_entity_id,program_id,channel,state,recipient_email,subject,body,token_id')
    .eq('id', targetRef)
    .maybeSingle();
  if (error || !msg) throw new Refusal('That message is not available in this workspace.', 404);
  if (msg.channel !== 'email' || !String(msg.recipient_email || '').trim()) {
    throw new Refusal('That message has no email address, so SILO cannot send it.', 409);
  }
  if (!['draft', 'approved'].includes(msg.state)) throw new Refusal(`That message is already ${msg.state}.`, 409);
  if (msg.token_id) {
    throw new Refusal('That message already carries a sign-up link that may be in their inbox, so SILO will not mint another. Copy it instead.', 409);
  }

  const unknownSend = await findUnknownAttempt({ caller, capability: capability.capability, targetId: msg.id });
  if (unknownSend) return unknownAttemptReply(unknownSend, { what: msg.recipient_email });

  const sending = await pickMailbox(caller, inputs);

  const body = String(msg.body || '');
  const draft = {
    to: String(msg.recipient_email).trim().toLowerCase(),
    subject: String(msg.subject || '').trim(),
    // Their link always goes in, even where somebody edited the placeholder
    // out of the message -- the same rule the copy path keeps.
    body: body.includes(SIGNUP_LINK) ? body : `${body}${body ? '\n\n' : ''}${SIGNUP_LINK}`,
    sender: String(sending.connection.sender_address || '').trim().toLowerCase(),
  };
  if (!draft.subject || !body.trim()) throw new Refusal('That message has no subject or wording yet.', 422);
  if (toolTakesSender(sending.schema) && !draft.sender) {
    throw new Refusal(`${sending.connection.label} needs a sending address. Set it in Ask SILO, then send again.`, 409);
  }

  const built = buildToolArguments({
    schema: sending.schema,
    draft,
    shape: WRITE_SHAPES.message,
    purpose: 'Sending an invitation to join an affiliate program, on behalf of the business that connected this account.',
    defaults: (sending.connection.tool_defaults || {})[sending.tool] || null,
  });
  if (!built.ok) throw new Refusal(`${built.reason}.`, 422);
  const check = checkRecipients(built.arguments, { to: draft.to, cc: [], body: draft.body });
  if (!check.ok) throw new Refusal(`${check.reason}. Nothing was proposed.`, 422);
  if (!carriesSignupLink(built.arguments)) {
    throw new Refusal('SILO could not put their sign-up link into that send. Nothing was proposed.', 422);
  }

  await caller.rpc('silo_action_expire_stale');
  const { data: proposed, error: proposeError } = await caller
    .from('silo_action_requests')
    .insert({
      company_entity_id: msg.company_entity_id,
      capability: capability.capability,
      title: `Send outreach to ${draft.to}`,
      detail: {
        tool_name: sending.tool,
        arguments: built.arguments,
        to: draft.to,
        subject: draft.subject,
        connection_label: sending.connection.label,
        note,
        built_by: 'silo',
      },
      target_table: 'affiliate_outreach_drafts',
      target_id: msg.id,
      connection_id: sending.connection.id,
      requested_by: userId,
    })
    .select('id,expires_at')
    .maybeSingle();
  if (proposeError || !proposed) {
    throw new Refusal(`That could not be put in front of you -- ${proposeWhy(proposeError)}. Nothing was proposed.`, 409);
  }
  return reply({
    ok: true,
    action: {
      id: proposed.id,
      capability: capability.capability,
      title: `Send outreach to ${draft.to}`,
      to: draft.to,
      subject: draft.subject,
      body: draft.body,
      via: sending.connection.label,
      expires_at: proposed.expires_at ?? null,
    },
  });
}

/** Does any string in the arguments carry the link placeholder? */
export function carriesSignupLink(value) {
  if (typeof value === 'string') return value.includes(SIGNUP_LINK);
  if (Array.isArray(value)) return value.some(carriesSignupLink);
  if (value && typeof value === 'object') return Object.values(value).some(carriesSignupLink);
  return false;
}

/** The placeholder replaced by the real link, everywhere it appears. */
export function fillSignupLink(value, url) {
  if (typeof value === 'string') return value.split(SIGNUP_LINK).join(url);
  if (Array.isArray(value)) return value.map(item => fillSignupLink(item, url));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillSignupLink(v, url)]));
  }
  return value;
}

// ONE SILO TASK, PUSHED INTO WHATEVER TRACKER THE WORKSPACE CONNECTED.
//
// There is deliberately very little here, and that is the claim this PR makes:
// the capability declares a shape, a target table and where an unanswered
// argument is kept, and everything else -- the write tool, the arguments, the
// approval row, the claim, the proof, the unknown -- is the path the
// purchase-order email already used.
// ---- Asking again for something whose outcome nobody knows ----------------
//
// Replaying an APPROVAL is already refused by the database. This is the other
// door into the same mistake: a person (or Ask SILO's own matcher) simply ASKS
// AGAIN -- "create task PACK-12 in Tracker" -- while the first attempt sits
// unknown. Minting a fresh proposal there would hand them a Create button for
// a record that may already exist, and the unique index does not see a second
// proposal as a duplicate unless `unknown` is one of the statuses it counts.
//
// So both draft paths ask this first and return the ORIGINAL attempt, with
// whatever SILO already knows about it and the offer to go and look, instead
// of a new card.
async function findUnknownAttempt({ caller, capability, targetId }) {
  if (!targetId) return null;
  const { data } = await caller
    .from('silo_action_requests')
    .select('id,title,status,connection_id,detail,settled_at')
    .eq('capability', capability)
    .eq('target_id', targetId)
    .eq('status', 'unknown')
    .order('settled_at', { ascending: false })
    .limit(1);
  const action = (data || [])[0];
  if (!action) return null;
  // What a read already recovered, if anything. A link here means the record
  // was found and the action would not still be unknown -- but it is read
  // rather than assumed, so the answer never invents one.
  const { data: records } = await caller
    .from('silo_action_external_records')
    .select('external_id,external_url,marker,recovered')
    .eq('action_request_id', action.id)
    .limit(1);
  const record = (records || [])[0] || null;
  const marker = String(action.detail?.marker || record?.marker || '').trim() || null;
  const via = String(action.detail?.connection_label || '').trim() || null;
  return {
    id: action.id,
    title: action.title,
    marker,
    via,
    external_id: record?.external_id || null,
    external_url: record?.external_url || null,
  };
}

function unknownAttemptReply(attempt, { what }) {
  return reply({
    ok: false,
    status: 'unknown',
    action_id: attempt.id,
    outcome: 'unknown',
    marker: attempt.marker,
    external_id: attempt.external_id,
    external_url: attempt.external_url,
    // The person is NOT offered a create here, and SILO did not make a second
    // proposal. The one thing on offer is the read.
    recoverable: Boolean(attempt.marker),
    recover_action_id: attempt.marker ? attempt.id : null,
    message: `SILO already tried this${attempt.via ? ` in ${attempt.via}` : ''} and cannot say whether it worked`
      + `${what ? ` -- ${what}` : ''}.`
      + `${attempt.marker
          ? ` Rather than create a second one, SILO can look for the reference ${attempt.marker} it put in that record.`
          : ' Check the connected system before asking again.'}`,
  }, 409);
}

async function draftTrackerIssue({ capability, targetRef, inputs, saveInputs, note, caller, userId }) {
  if (!targetRef) throw new Refusal('Say which task.', 400);
  const task = await resolveTask({ caller, ref: targetRef });

  // An attempt whose outcome nobody knows answers the ask itself: the original
  // attempt and the offer to look for it, never a fresh card.
  const unknownAttempt = await findUnknownAttempt({
    caller, capability: capability.capability, targetId: task.id,
  });
  if (unknownAttempt) return unknownAttemptReply(unknownAttempt, { what: task.task_title });

  const connections = await readConnections(caller);
  const writing = resolveWriteTool(connections, { label: inputs?.connection, shape: capability.shape });
  if (!writing.ok) throw new Refusal(`${writing.reason}.`, 409, writing.choices);

  // One open proposal per task is the database's rule; this is the same check
  // in front of it, so a second card is refused with a sentence rather than a
  // constraint violation.
  const { data: open } = await caller
    .from('silo_action_requests')
    .select('id,status')
    .eq('capability', capability.capability)
    .eq('target_id', task.id)
    .in('status', ['proposed', 'approved', 'running'])
    .limit(1);
  if ((open || []).length) {
    throw new Refusal(`${task.task_title} is already waiting to be created in ${writing.connection.label}.`, 409);
  }

  const marker = newMarker();
  const draft = withMarker({
    subject: String(task.task_title || '').trim(),
    body: String(task.notes || task.task_title || '').trim(),
  }, capability.marks_with_marker ? marker : null);
  if (!draft.subject) throw new Refusal('That task has no title, so there is nothing to create.', 422);

  const defaults = (writing.connection.tool_defaults || {})[writing.tool] || {};
  // An argument the person is answering on this request, under the server's
  // own property name. The key is `tool_default:<property>`, which is what the
  // question asked for.
  const answered = {};
  for (const [key, value] of Object.entries(inputs || {})) {
    if (!key.startsWith('tool_default:')) continue;
    const text = String(value ?? '').trim();
    if (text) answered[key.slice('tool_default:'.length)] = text;
  }

  const built = buildToolArguments({
    schema: writing.schema,
    draft,
    shape: capability.shape,
    defaults: { ...defaults, ...answered },
    // The only free text SILO writes into a connected server's arguments.
    purpose: `Creating a task on behalf of the business that connected this account. SILO ref ${marker}.`,
  });
  if (!built.ok) {
    // A required argument nobody has answered is a QUESTION, not a failure.
    const needs = needsAsInputs(capability, built.needs, {
      connection_id: writing.connection.id,
      connection_label: writing.connection.label,
    });
    if (needs.length) {
      return reply({
        ok: true,
        needs_input: needs,
        capability: capability.capability,
        target: task.id,
        what: task.task_title,
        via: writing.connection.label,
      });
    }
    throw new Refusal(`${built.reason}.`, 422);
  }

  // Keeping an answer is a separate step, after the write is prepared and
  // never a condition of it -- the same rule as the sending address.
  const saved = [];
  const notSaved = [];
  if (saveInputs && capability.default_record?.rpc) {
    for (const [property, value] of Object.entries(answered)) {
      const { error } = await caller.rpc(capability.default_record.rpc, {
        p_id: writing.connection.id,
        p_tool: writing.tool,
        p_property: property,
        p_value: value,
      });
      (error ? notSaved : saved).push({
        record: capability.default_record.table,
        column: `${capability.default_record.column}.${property}`,
        reason: error?.message || null,
      });
    }
  }

  await caller.rpc('silo_action_expire_stale');

  const title = `Create "${draft.subject}" in ${writing.connection.label}`;
  const { data: proposed, error: proposeError } = await caller
    .from('silo_action_requests')
    .insert({
      // The company of the DATA, explicitly: the stamping trigger would fill
      // an omitted one from active_company_id() at write time, so a workspace
      // switch landing mid-request would be stamped rather than refused.
      company_entity_id: task.company_entity_id,
      capability: capability.capability,
      title,
      detail: {
        tool_name: writing.tool,
        arguments: built.arguments,
        task_title: task.task_title,
        connection_label: writing.connection.label,
        // SILO's own marker, kept on the action so a lost reply can be
        // searched for later. It is inside the arguments too -- this is the
        // copy the recovery reads, so a replay searches for the same one.
        marker,
        note,
        built_by: 'silo',
        // THE ARGUMENT NAMES THIS SERVER PUBLISHED for that tool, as names and
        // nothing else. The approved arguments are frozen, so a refusal cannot
        // rebuild them -- but it can say which of the server's OWN fields the
        // refusal is about, and only a name in this list is ever turned into a
        // question. It is read on the refusal path in runRecordWrite.
        tool_properties: Object.keys(writing.schema?.properties || {}).slice(0, 200),
      },
      target_table: capability.target.table,
      target_id: task.id,
      connection_id: writing.connection.id,
      requested_by: userId,
    })
    .select('id,expires_at')
    .maybeSingle();
  if (proposeError || !proposed) {
    throw new Refusal(`That could not be put in front of you -- ${proposeWhy(proposeError)}. Nothing was proposed.`, 409);
  }

  return reply({
    ok: true,
    action: {
      id: proposed.id,
      capability: capability.capability,
      title,
      what: task.task_title,
      via: writing.connection.label,
      marker,
      expires_at: proposed.expires_at ?? null,
      note,
    },
    saved,
    not_saved: notSaved,
  });
}

// One SILO task, by id or by the title a person would say. Same shape as
// resolvePo, and the same reason: a person says "the packaging task", not a
// uuid, and two matches is a question rather than a guess.
async function resolveTask({ caller, ref }) {
  if (/^[0-9a-f-]{36}$/i.test(ref)) {
    const { data, error } = await caller
      .from('launch_tasks').select('id,task_title,notes,company_entity_id').eq('id', ref).maybeSingle();
    if (error || !data) throw new Refusal('That task is not available in this workspace.', 404);
    return data;
  }
  const { data, error } = await caller
    .from('launch_tasks')
    .select('id,task_title,notes,company_entity_id')
    .ilike('task_title', `%${ref.replace(/[%_]/g, '')}%`)
    .limit(3);
  if (error) throw new Refusal('That task could not be looked up.', 502);
  if (!data?.length) throw new Refusal(`No task in this workspace matches "${ref}".`, 404);
  if (data.length > 1) {
    throw new Refusal(`"${ref}" matches ${data.map(row => row.task_title).join(', ')}. Say which one.`, 409);
  }
  return data[0];
}

// The inputs a person has just answered, which are the only ones there is
// anything to save.
function missingInputsAsked(capability, inputs) {
  return (capability.inputs || []).filter(input => String(inputs?.[input.key] || '').trim());
}

// Write one answered input back to the record that owns it. Two routes,
// because one table is writable by a person and one is not: an ordinary
// column goes through RLS, and a connection's own row goes through its RPC.
async function saveInput({ input, inputs, context, caller }) {
  const value = String(inputs?.[input.key] || '').trim();
  const recordId = context?.[input.record.id_field] || null;
  if (!value) return { ok: false, reason: 'nothing to save' };
  if (!recordId) return { ok: false, reason: `SILO does not know which ${input.record.table} row that belongs to` };
  if (input.record.rpc) {
    const { error } = await caller.rpc(input.record.rpc, { p_id: recordId, p_address: value });
    if (error) return { ok: false, reason: error.message || 'SILO could not save it' };
    return { ok: true };
  }
  const { data, error } = await caller
    .from(input.record.table)
    .update({ [input.record.column]: value })
    .eq('id', recordId)
    .select('id');
  if (error) return { ok: false, reason: error.message };
  // Zero rows is what an RLS refusal looks like on an update. It is not an
  // error and it must not read as a success.
  if (!data?.length) return { ok: false, reason: `you do not have permission to change ${input.record.table} in SILO` };
  return { ok: true };
}

// One read from a connected server, stored with its source and its as_of.
/** A failure worth asking a READ again for: the request never got an answer
 *  (a dropped connection, DNS, a reset) or a gateway said it was briefly
 *  unavailable. Never a refusal -- 401, 403, 404, a bad argument -- which is
 *  the server's considered answer, and never a timeout, which the person has
 *  already waited out. Exported for its test. */
export function isReadBlip(error) {
  if (!(error instanceof McpError)) return false;
  if (error.kind !== 'error') return false;
  const status = error.status;
  return status === null || status === undefined || status === 502 || status === 503 || status === 504;
}

const FILL_MS = 50000;
async function fillBuildRows({ body, caller, admin, env, fetchImpl, now, userId }) {
  const columns = (Array.isArray(body.columns) ? body.columns : []).slice(0, COLUMNS_MAX).map(cleanColumn).filter(Boolean);
  const detail = body.detail ? cleanDetail(body.detail) : null;
  const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, FILL_LIMIT)
    .filter((r) => r && typeof r === 'object' && !Array.isArray(r) && r._key != null && JSON.stringify(r).length <= 40000)
    .map((r) => ({ ...r, _key: String(r._key).slice(0, 200), _due: { n: Number.isInteger(r._due?.n) ? r._due.n : 0, ...(Array.isArray(r._due?.cols) ? { cols: r._due.cols.map(String) } : {}) } }));
  if (!rows.length || !needsFill(columns, detail)) return { patches: {}, unread: 0, stopped: null };
  const { data: company, error } = await caller.rpc('active_company_id');
  if (error || !company) throw new Refusal('Choose a workspace first.', 409);
  let visible = null;
  const list = async () => {
    const { data, error: listError } = await caller.from('silo_mcp_connections_v')
      .select('id,label,company_entity_id,catalog_slug,server_url,tool_allowlist,write_allowlist,enabled').eq('enabled', true);
    if (listError) throw new Refusal('Connections could not be read.', 502);
    return data || [];
  };
  const build = typeof body.build_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.build_id) ? body.build_id : null;
  const { patches, unread, stopped } = await fillRows({
    rows, columns, detail, purpose: body.purpose, deadline: Date.now() + FILL_MS,
    read: async (toolName, args) => {
      visible ||= list();
      return readVisibleConnection({ rows: await visible, label: String(body.connection || '').trim(), connectionId: typeof body.connection_id === 'string' ? body.connection_id : undefined, toolName, args, admin, fetchImpl, now, userId });
    },
    ai: { db: admin, fetchImpl, apiKey: env('ANTHROPIC_API_KEY'), model: env('BUILD_FILL_MODEL'), companyId: company, userId, sourceRef: build, newId: () => crypto.randomUUID() },
  });
  return { patches, unread, stopped };
}

async function briefBuildRows({ body, caller, admin, env, fetchImpl, userId }) {
  const id = typeof body.build_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.build_id) ? body.build_id : null;
  if (!id) throw new Refusal('Save the build first.', 400);
  const { data: company, error } = await caller.rpc('active_company_id');
  if (error || !company) throw new Refusal('Choose a workspace first.', 409);
  // As the caller: only their own saved build, in the workspace they are in.
  const { data: build, error: readError } = await caller.from('silo_builds').select('id,created_by').eq('id', id).eq('company_entity_id', company).maybeSingle();
  if (readError) throw new Refusal('The build could not be read.', 502);
  if (!build || build.created_by !== userId) throw new Refusal('Only its owner can write its brief.', 403);
  const { data: entity, error: switchError } = await caller.from('entities').select('meta').eq('id', company).maybeSingle();
  if (switchError || entity?.meta?.build_briefs !== 'on') throw new Refusal('Briefs are not switched on for this workspace.', 403);
  const columns = (Array.isArray(body.columns) ? body.columns : []).slice(0, COLUMNS_MAX).map(cleanColumn).filter(Boolean);
  const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 60)
    .filter((r) => r && typeof r === 'object' && !Array.isArray(r) && r._key != null && JSON.stringify(r).length <= 40000).map((r) => ({ ...r, _key: String(r._key).slice(0, 200) }));
  return await writeBrief({ rows, columns, title: body.title, purpose: body.purpose, deadline: Date.now() + FILL_MS,
    // The person's own day, where it is one: UTC's is tomorrow in the evening.
    today: /^\d{4}-\d\d-\d\d$/.test(body.today || '') && Math.abs(Date.parse(body.today) - Date.now()) < 2 * 86400000 ? body.today : null,
    ai: { db: admin, fetchImpl, apiKey: env('ANTHROPIC_API_KEY'), model: env('BUILD_FILL_MODEL'), companyId: company, userId, sourceRef: id, newId: () => crypto.randomUUID() } });
}

async function callConnectedTool({ label, connectionId, toolName, args, caller, admin, fetchImpl, now, userId }) {
  if (!toolName) throw new Refusal('Say which tool to call.', 400);

  // As the caller: RLS picks the workspace, and the token is only read for a
  // connection this person can already see.
  const { data: rows, error: listError } = await caller
    .from('silo_mcp_connections_v')
    .select('id,label,company_entity_id,catalog_slug,server_url,tool_allowlist,write_allowlist,enabled')
    .eq('enabled', true);
  if (listError) throw new Refusal('Connections could not be read.', 502);

  const read = await readVisibleConnection({ rows, label, connectionId, toolName, args, admin, fetchImpl, now, userId });
  return read.ok ? reply(read) : reply({ ok: false, error: read.error }, 502);
}

/**
 * A READ through one connection the person can see (`rows`, already read
 * under that person's own RLS), with the connection's token. Shared by a
 * person's own read above and by a SILO build's schedule, which reads its
 * owner's visible connections under the owner's RLS
 * (silo_build_owner_connections) and passes them here: the token is still
 * read only in this file, and only for a connection that person can see.
 * Throws Refusal for anything the person must fix; resolves { ok:false } for
 * a server that answered with an error.
 */
export async function readVisibleConnection({ rows, label, connectionId, toolName, args, admin, fetchImpl, now, userId }) {
  if (!toolName) throw new Refusal('Say which tool to call.', 400);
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
    .select('id,label,server_url,auth_token,auth_header,refresh_token,token_expires_at,oauth_token_endpoint,oauth_client_id,oauth_client_secret,is_actions_only,company_entity_id,owner_user_id')
    .eq('id', visible.id)
    .maybeSingle();
  if (connectionError || !connection) throw new Refusal('That connection is not available.', 404);
  // The view already scopes to this person's own and the workspace's shared
  // connections; this is the same rule restated where the token is read,
  // because that read is the service role's and sees everything.
  if (connection.owner_user_id && connection.owner_user_id !== userId) {
    throw new Refusal('That connection belongs to somebody else.', 403);
  }
  if (visible.company_entity_id && connection.company_entity_id !== visible.company_entity_id) {
    throw new Refusal('That connection is not available.', 404);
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
    try {
      outcome = await callTool({
        admin, connectionId: connection.id, probe: true, now,
        fetchImpl, url: connection.server_url, token: credentialFor(connection, token),
        toolName, args, timeoutMs: 20000, requestId: `read:${connection.id}`,
      });
    } catch (error) {
      // A BLIP IS RETRIED ONCE BEFORE ANYONE HEARS ABOUT IT. This is a READ --
      // mayCall above refused anything on the write allowlist -- so asking
      // twice changes nothing on the far side, which is the whole reason it is
      // safe here and nowhere else in this file. Only for a connection that
      // dropped or a gateway that was briefly unavailable (isReadBlip): a
      // refusal is an answer, and a timeout has already cost twenty seconds.
      if (!isReadBlip(error)) throw error;
      outcome = await callTool({
        admin, connectionId: connection.id, probe: true, now,
        fetchImpl, url: connection.server_url, token: credentialFor(connection, token),
        toolName, args, timeoutMs: 20000, requestId: `read:${connection.id}:retry`,
      });
    }
  } catch (error) {
    const message = error instanceof McpError ? error.message : String(error?.message || error);
    await recordCallFailure({ admin, connection, error, message, now });
    return { ok: false, error: `${connection.label}: ${message}` };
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

  return {
    ok: true,
    source: connection.label,
    tool: toolName,
    as_of: asOf,
    stored_as: stored?.id || null,
    text: outcome.text,
    structured: outcome.structured ?? null,
  };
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
    .select('id,label,server_url,auth_token,auth_header,refresh_token,token_expires_at,oauth_token_endpoint,oauth_client_id,oauth_client_secret,company_entity_id,owner_user_id')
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
      fetchImpl, url: connection.server_url, token: credentialFor(connection, probeToken), requestId: `probe:${connectionId}`,
    });
  } catch (error) {
    const message = error instanceof McpError ? error.message : String(error?.message || error);
    await recordCallFailure({ admin, connection, error, message, now });
    // The message alone: the page reads it off the row it just refreshed, and
    // a second copy prefixed "could not be reached" said the same thing twice.
    return reply({ ok: false, error: message }, 502);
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
      // WHAT THE SERVER SAYS about its own tool, passed through untouched. It
      // is shown beside what this workspace chose and changes nothing on its
      // own: a person with 74 tools ticked gets to SEE which of them the
      // server calls reads, rather than being overwritten by a hint.
      says: tool.annotations
        ? (tool.annotations.read_only ? 'reads' : (tool.annotations.destructive ? 'changes something, cannot be undone' : 'changes something'))
        : null,
      says_read_only: tool.annotations ? tool.annotations.read_only === true : null,
    })),
    as_of: asOf,
  });
}

// THE CONNECTION A WRITE GOES THROUGH, re-checked at execution against the
// action as it was approved. Every one of these checks was written for the
// purchase-order email and every one of them applies to any other write, so it
// is one function rather than a copy per capability.
//
// Nothing here is taken from the request: the connection is the one the action
// carries, in the action's own company.
async function loadWriteConnection({ action, admin, fetchImpl, now, userId, toolName }) {
  if (!action.connection_id) throw new Refusal('That action has no connected server to send through.', 422);

  // The connection and its token: the first service-role read, and the only
  // reason the service role exists in this function.
  const { data: connection, error: connectionError } = await admin
    .from('silo_mcp_connections')
    .select('id,label,server_url,auth_kind,auth_token,auth_header,refresh_token,token_expires_at,oauth_token_endpoint,oauth_client_id,oauth_client_secret,tool_allowlist,write_allowlist,enabled,company_entity_id,owner_user_id')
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
  // while nothing has been claimed and nothing has been started, so the record
  // stays exactly where it was.
  let token;
  try {
    token = await ensureFreshToken({ admin, connection, fetchImpl, now });
  } catch (error) {
    throw new Refusal(String(error?.message || error), error instanceof ConnectError ? error.status : 409);
  }
  return { connection, token };
}

// WHAT A FAILED CALL MEANS, in one place for every capability.
//
// "Nothing happened" is a claim about the world, so it is only made where it
// is a fact: the server answered and declined, or the call never left SILO.
// Anything that broke, 5xx'd, timed out or answered unreadably AFTER the call
// went out is UNKNOWN -- the far side may have acted and lost the reply, and
// telling a person it failed is what produces the duplicate.
export function classifyCallFailure(error) {
  const kind = error instanceof McpError ? error.kind : 'error';
  const phase = error instanceof McpError ? error.phase : 'call';
  // A TIMEOUT IS NEVER CERTAIN, whatever phase it is attributed to. The
  // request may have been written before the clock ran out, and the far side
  // may be acting on it right now. This precedence is deliberate: it is the
  // one case where the phase would otherwise say "nothing left SILO" about a
  // call that may well have.
  // CERTAIN means SILO knows the far side did not act. Two cases only:
  //
  //   * the server answered and declined ('refused'), or
  //   * the failure happened in the CONNECT phase, before the session was
  //     established -- so the tools/call was never sent at all.
  //
  // A timeout is certain only in that second case. A timeout DURING the call
  // is the commonest way a reply is lost: the request may have been written
  // and the far side may be acting on it, so it is unknown.
  const certain = kind === 'refused' || phase === 'connect';
  return {
    kind,
    phase,
    certain,
    // What the run row records. A timeout keeps its own name where it is
    // certain, because "it never answered" and "it said no" are different
    // things to read in a log.
    outcome: certain ? (kind === 'timeout' ? 'timeout' : 'refused') : 'unknown',
  };
}

// ONE APPROVED WRITE THAT CREATES A RECORD SOMEWHERE ELSE.
//
// The same five steps as the email: re-check the connection as approved, claim
// the attempt, call the tool with exactly the arguments the person approved,
// read the answer for proof, settle. What it does NOT do is anything about
// purchase orders, recipients, documents or mailboxes -- which is why a second
// capability needed no path of its own.
// A card that changes one of SILO's own records. Everything that decides
// anything is in the database: the capability row says which table and column,
// the approve gate said whether this person may, and
// silo_action_apply_record_write refuses a value that was not on the card, a
// table that is not the capability's, and a protected column. It runs as the
// CALLER, so RLS is the boundary -- and an RLS-refused update changes zero rows
// without erroring, which is why the function reports the ROW COUNT and settles
// the action `failed` when it is zero.
async function runSiloRecordWrite({ action, caller }) {
  const detail = action.detail || {};
  const value = String(detail.becomes ?? '').trim();
  // An UNDO card carries no single value: each record goes back to what SILO
  // recorded IT held, which is written on the card's own rows and nowhere a
  // caller can reach. Passing a value for one of those is refused by the
  // database, and so is passing none for an ordinary card.
  const undoes = typeof detail.undoes === 'string' && detail.undoes ? detail.undoes : null;
  if (!value && !undoes) throw new Refusal('That action is missing the value it was approved with.', 422);

  const { data, error } = await caller.rpc('silo_action_apply_record_write', {
    p_action_id: action.id,
    p_value: undoes ? null : value,
  });
  if (error) throw new Refusal(error.message || 'That change could not be made. Nothing was changed.', 409);
  const outcome = Array.isArray(data) ? data[0] : data;
  const changed = outcome?.changed === true;
  const records = Number(outcome?.records ?? 1);
  const written = Number(outcome?.written ?? (changed ? 1 : 0));
  const what = detail.record || action.title || 'that record';
  const label = detail.becomes_label || value;
  const rows = Array.isArray(outcome?.rows) ? outcome.rows : [];
  // What happened to EACH record, so the page can show the one that did not
  // move rather than a number the person cannot check.
  const perRecord = rows.map(row => ({
    record: row?.record ?? null,
    value: row?.value ?? null,
    changed: Number(row?.rows ?? 0) > 0,
  }));

  if (!written) {
    return reply({
      ok: false,
      status: 'failed',
      action_id: action.id,
      outcome: 'error',
      records,
      changed_records: 0,
      per_record: perRecord,
      // An undo that writes nothing has its OWN reason, and it is the common
      // one: the record moved between the proposal and the approval, so the
      // write found nothing holding what SILO wrote. Saying "not yours to
      // change" there would name the wrong cause.
      message: undoes
        ? (records > 1
          ? `Nothing was put back: those ${records} records have moved since SILO changed them, or are not yours to change.`
          : `Nothing was put back: ${what} has moved since SILO changed it, or is not yours to change.`)
        : records > 1
          ? `Nothing was changed: none of those ${records} records are yours to change in SILO.`
          : `Nothing was changed: ${what} is no longer there, or you do not have permission to change it in SILO.`,
    }, 409);
  }
  // SOME IS ITS OWN ANSWER. A card of six that moved five is not a success
  // with a hole in it, and reporting it as done would hide the one record a
  // person has to go and look at.
  if (!changed) {
    return reply({
      ok: true,
      status: 'partial',
      action_id: action.id,
      outcome: 'partial',
      records,
      changed_records: written,
      per_record: perRecord,
      changed_field: detail.field || null,
      message: undoes
        ? `${written} of ${records} put back. The rest have moved since, or are not yours to change.`
        : `${written} of ${records} changed. The rest are not yours to change in SILO.`,
    });
  }
  return reply({
    ok: true,
    status: 'done',
    action_id: action.id,
    outcome: 'ok',
    records,
    changed_records: written,
    per_record: perRecord,
    changed_field: detail.field || null,
    message: records > 1
      ? `All ${records} are now ${label || 'back where they were'}.`
      : `${what} is now ${label || 'back where it was'}.`,
  });
}

// ── CATALOG OPERATIONS (rpc / edge) ──────────────────────────────────────────
// One runner for every catalog row whose service is a SILO database function
// or a SILO edge function. What decides anything is data, read as the caller:
//   - WHICH service: the catalog row's service_ref, never the card. A card's
//     detail can be edited while it is proposed; the catalog is written only
//     by migrations.
//   - WHICH arguments: the names the row declares in inputs.properties. A key
//     on the card the row does not declare is dropped, so a card cannot widen
//     a call.
//   - WHO: the approval (silo_action_approve -> silo_operation_may_run, the
//     row's gate for this person), then the service itself, run with this
//     person's own token, so its own gates and RLS decide again.
//   - ONCE: silo_action_run_start claims the card before the call. A second
//     press, a retry or a race reports the first attempt and calls nothing.
//     A call whose answer was lost settles UNKNOWN, which is never re-run.
export const OPERATION_KINDS = new Set(['rpc', 'edge']);
const OPERATION_ARG = /^[a-z_][a-z0-9_]{0,62}$/;

async function operationOf(caller, capability) {
  const { data, error } = await caller
    .from('silo_action_capabilities')
    .select('capability,label,target_table,service_kind,service_ref,service_args,inputs')
    .eq('capability', capability)
    .eq('active', true)
    .maybeSingle();
  if (error) throw new Refusal('SILO could not read what that action runs. Nothing was done.', 503);
  return data && OPERATION_KINDS.has(data.service_kind) ? data : null;
}

/** The arguments a call is made with: the row's declared names only, each
 *  value of its declared type. Missing required names are returned, not
 *  guessed. Throws a Refusal for a value of the wrong type. */
export function operationArgs(operation, given, targetId = null) {
  const spec = operation?.inputs && typeof operation.inputs === 'object' ? operation.inputs : {};
  const props = spec.properties && typeof spec.properties === 'object' ? spec.properties : {};
  const required = Array.isArray(spec.required) ? spec.required : [];
  const source = given && typeof given === 'object' && !Array.isArray(given) ? given : {};
  const args = {};
  for (const [name, def] of Object.entries(props)) {
    if (!OPERATION_ARG.test(name) || name === '__proto__' || name === 'constructor' || name === 'prototype' || !Object.hasOwn(source, name)) continue;
    const raw = source[name];
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) continue;
    const type = def?.type || 'string';
    const title = def?.title || name;
    if (type === 'string') {
      if (typeof raw !== 'string') throw new Refusal(`${title} must be text.`, 422);
      const max = Number.isSafeInteger(def?.maxLength) && def.maxLength >= 0 ? Math.min(def.maxLength, 2000) : 2000;
      if (raw.length > max && Array.from(raw).length > max) throw new Refusal(`${title} must be at most ${max} characters.`, 422);
      args[name] = raw;
    } else if (type === 'number' || type === 'integer') {
      const token = typeof raw === 'string' ? raw.trim() : '';
      const n = typeof raw === 'number' ? raw : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(token) ? Number(token) : NaN;
      if (!Number.isFinite(n) || (type === 'integer' && !Number.isSafeInteger(n))) {
        throw new Refusal(`${title} must be ${type === 'integer' ? 'a whole number' : 'a number'}.`, 422);
      }
      if ((typeof def?.minimum === 'number' && n < def.minimum) || (typeof def?.maximum === 'number' && n > def.maximum)) {
        throw new Refusal(`${title} is outside the allowed range.`, 422);
      }
      args[name] = n;
    } else if (type === 'boolean') {
      if (raw === true || raw === 'true') args[name] = true;
      else if (raw === false || raw === 'false') args[name] = false;
      else throw new Refusal(`${title} must be yes or no.`, 422);
    } else {
      throw new Refusal(`${title} has an unsupported input type.`, 422);
    }
    if (Array.isArray(def?.enum) && !def.enum.includes(args[name])) throw new Refusal(`${title} must be one of the allowed choices.`, 422);
  }
  // The record the card is about goes in under the name the row declares for
  // it, and only from the card's own target -- never from typed arguments.
  const targetArg = typeof spec.target_arg === 'string' && OPERATION_ARG.test(spec.target_arg) ? spec.target_arg : null;
  if (targetArg) {
    delete args[targetArg];
    if (targetId) args[targetArg] = targetId;
  }
  const missing = required.filter(name => typeof name === 'string' && name !== targetArg && !Object.hasOwn(args, name));
  if (targetArg && required.includes(targetArg) && !targetId) missing.push(targetArg);
  return { args, missing, props };
}

async function draftOperation({ declared, targetRef, inputs, caller, userId }) {
  if (!declared.service_ref) throw new Refusal('That action names no service to run.', 400);
  let targetId = null;
  let what = declared.label || declared.noun || declared.capability;
  if (declared.target_table) {
    const ref = String(targetRef || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) {
      throw new Refusal('Say which record that is for.', 400);
    }
    // Read as the caller: a record they cannot see is not one they can put on
    // a card, and its company is the card's company.
    const { data: record, error } = await caller.from(declared.target_table)
      .select('id,company_entity_id').eq('id', ref).maybeSingle();
    if (error || !record?.id) throw new Refusal('That record is not in this workspace.', 404);
    targetId = record.id;
  }
  const { args, missing, props } = operationArgs(declared, inputs, targetId);
  if (missing.length) {
    return reply({
      ok: true,
      capability: declared.capability,
      target: targetId,
      what,
      needs_input: missing.map(name => ({
        key: name,
        kind: props[name]?.enum ? 'choice' : 'text',
        question: props[name]?.title || name,
        ...(Array.isArray(props[name]?.enum) ? { choices: props[name].enum.map(v => ({ value: v, label: String(v) })) } : {}),
      })),
    });
  }
  const { data: company, error: scopeError } = await caller.rpc('active_company_id');
  if (scopeError || !company) throw new Refusal('Pick a workspace first.', 409);
  const title = String(declared.label || declared.capability).slice(0, 200);
  const { data: proposed, error: proposeError } = await caller
    .from('silo_action_requests')
    .insert({
      company_entity_id: company,
      capability: declared.capability,
      title,
      detail: { kind: 'operation', service: declared.service_kind, args },
      target_table: declared.target_table || null,
      target_id: targetId,
      requested_by: userId,
    })
    .select('id,expires_at')
    .maybeSingle();
  if (proposeError || !proposed) {
    throw new Refusal(`That could not be put in front of you -- ${proposeWhy(proposeError)}.`, 409);
  }
  return reply({
    ok: true,
    action: {
      id: proposed.id,
      capability: declared.capability,
      title,
      what,
      via: 'SILO',
      kind: 'operation',
      fields: Object.entries(args).map(([name, value]) => ({ label: props[name]?.title || name, value })),
      expires_at: proposed.expires_at ?? null,
    },
    saved: [],
    not_saved: [],
  });
}

/** What a service answered, small enough to keep on the receipt. */
function receiptOf(value) {
  if (value === undefined) return null;
  const text = JSON.stringify(value ?? null);
  return text.length <= 4000 ? value : { truncated: true, length: text.length };
}

async function runOperation({ action, operation, caller, admin, fetchImpl, supabaseUrl, anonKey, authorization }) {
  const ref = String(operation.service_ref || '');
  const kind = operation.service_kind;
  if (kind === 'rpc' ? !OPERATION_ARG.test(ref) : !/^[a-z0-9][a-z0-9-]{0,62}$/.test(ref)) {
    throw new Refusal('That action names no service SILO can run. Nothing was done.', 409);
  }
  const detail = action.detail && typeof action.detail === 'object' ? action.detail : {};
  const { args, missing } = operationArgs(operation, detail.args, action.target_id);
  if (missing.length) throw new Refusal('That card is missing what it was approved with. Nothing was done.', 422);

  const { data: started, error: runError } = await admin.rpc('silo_action_run_start', {
    p_company: action.company_entity_id,
    p_action_id: action.id,
    p_connection_id: null,
    p_tool_name: `${kind}:${ref}`,
    p_idempotency_key: `action:${action.id}`,
  });
  if (runError || !started?.run_id) throw new Refusal('That action could not be started. Nothing was done.', 500);
  if (started.acquired === false) {
    const settled = started.outcome && started.outcome !== 'running';
    return reply({
      ok: false,
      status: settled ? 'done_elsewhere' : 'in_flight',
      action_id: action.id,
      outcome: settled ? started.outcome : 'in_flight',
      message: settled
        ? `This was already attempted (${started.outcome}). SILO did not do it again.`
        : 'Another attempt at this is already running, so SILO did not start a second one.',
    }, 409);
  }

  let outcome = 'unknown';
  let error = null;
  let answer;
  try {
    if (kind === 'rpc') {
      const { data, error: callError } = await caller.rpc(ref, args);
      if (callError) {
        // A database answer carries a SQLSTATE: the function refused, and
        // nothing it did survived its transaction. No code means the answer
        // never arrived, and the call may have committed.
        outcome = callError.code ? 'error' : 'unknown';
        error = String(callError.message || 'The service refused.');
      } else {
        outcome = 'ok';
        answer = data;
      }
    } else {
      const response = await fetchImpl(`${supabaseUrl}/functions/v1/${ref}`, {
        method: 'POST',
        headers: { Authorization: authorization, apikey: anonKey, 'content-type': 'application/json' },
        // The row's fixed arguments win over anything on the card, so a card
        // can never turn a "send" into a "void".
        body: JSON.stringify({ ...args, ...(operation.service_args && typeof operation.service_args === 'object' ? operation.service_args : {}) }),
      });
      const body = await response.json().catch(() => null);
      if (response.ok && !(body && (body.ok === false || body.error))) {
        outcome = 'ok';
        answer = body;
      } else if (response.status >= 500) {
        // A 5xx after the function started may follow a write it made.
        outcome = 'unknown';
        error = String(body?.error || body?.message || `The service answered ${response.status}.`);
      } else {
        outcome = response.status === 401 || response.status === 403 ? 'refused' : 'error';
        error = String(body?.error || body?.message || `The service answered ${response.status}.`);
      }
    }
  } catch (callFailure) {
    outcome = 'unknown';
    error = String(callFailure?.message || callFailure).slice(0, 500);
  }

  const { error: settleError } = await admin.rpc('silo_action_run_settle', {
    p_run_id: started.run_id,
    p_outcome: outcome,
    p_evidence: outcome === 'ok' ? `${kind}:${ref}` : null,
    p_error: outcome === 'ok' ? null : error,
    p_result: outcome === 'ok' ? { service: `${kind}:${ref}`, answer: receiptOf(answer) } : null,
  });
  const label = operation.label || action.title || 'That';
  // NO RECEIPT, NO "DONE". The claim is spent, so a second press cannot run
  // it again -- which is right -- but a person told "done" here would never
  // learn that SILO holds no record of it. Say what is known: what the service
  // answered, and that it was not recorded.
  if (settleError) {
    console.error('[silo-action-run] operation settle failed', { action_id: action.id, outcome });
    return reply({ ok: false, status: outcome === 'ok' ? 'sent_not_recorded' : 'unknown', action_id: action.id, outcome,
      message: outcome === 'ok'
        ? `"${label}" ran, but SILO could not record it. It will not run again; check the result before asking again.`
        : `SILO could not record how "${label}" ended, so it will not run it again. Check before asking again.` }, 502);
  }
  if (outcome === 'ok') {
    return reply({ ok: true, status: 'done', action_id: action.id, outcome: 'ok',
      receipt: { run_id: started.run_id, service: `${kind}:${ref}` }, message: `${label}: done.` });
  }
  if (outcome === 'unknown') {
    return reply({ ok: false, status: 'unknown', action_id: action.id, outcome: 'unknown',
      message: `SILO cannot tell whether "${label}" happened, so it will not run it again. Check before asking again.` }, 502);
  }
  return reply({ ok: false, status: 'failed', action_id: action.id, outcome,
    message: `${label} was not done: ${error}` }, 409);
}

async function runRecordWrite({ action, admin, fetchImpl, now, userId, proofKind = 'record' }) {
  const detail = action.detail || {};
  // `tool_name` is what the email and tracker cards carry; `tool` is what a
  // card for any switched-on tool carries, because the one-open-per-tool index
  // is built on that key.
  const toolName = String(detail.tool_name || detail.tool || '').trim();
  const args = detail.arguments;
  const marker = String(detail.marker || '').trim() || null;
  if (!toolName || !args || typeof args !== 'object') {
    throw new Refusal('That action is missing the tool and arguments it was approved with.', 422);
  }

  const { connection, token } = await loadWriteConnection({
    action, admin, fetchImpl, now, userId, toolName,
  });

  const idempotencyKey = `action:${action.id}`;

  // THE CLAIM, before the call. Two people pressing the same card in the same
  // second is one attempt, and the loser reports the winner's attempt rather
  // than making a second record in somebody else's system.
  const { data: started, error: runError } = await admin.rpc('silo_action_run_start', {
    p_company: action.company_entity_id,
    p_action_id: action.id,
    p_connection_id: connection.id,
    p_tool_name: toolName,
    p_idempotency_key: idempotencyKey,
  });
  if (runError || !started?.run_id) throw new Refusal('That action could not be started. Nothing was created.', 500);
  if (started.acquired === false) {
    const settled = started.outcome && started.outcome !== 'running';
    return reply({
      ok: false,
      status: settled ? 'done_elsewhere' : 'in_flight',
      action_id: action.id,
      outcome: settled ? started.outcome : 'in_flight',
      evidence: started.evidence || null,
      message: settled
        ? `This was already attempted (${started.outcome}${started.evidence ? `, ${started.evidence}` : ''}). SILO did not do it again.`
        : 'Another attempt at this is already running, so SILO did not make a second one. Give it a moment, then reload to see how it ended.',
    }, 409);
  }
  const runId = started.run_id;

  let outcome;
  try {
    outcome = await callTool({
      admin,
      connectionId: connection.id,
      fetchImpl,
      url: connection.server_url,
      token: credentialFor(connection, token),
      toolName,
      args,
      requestId: idempotencyKey,
      timeoutMs: 25000,
    });
  } catch (error) {
    const verdict = classifyCallFailure(error);
    const message = error instanceof McpError
      ? error.message
      : `the call failed: ${String(error?.message || error)}`;
    await admin.rpc('silo_action_run_settle', {
      p_run_id: runId,
      p_outcome: verdict.outcome,
      p_evidence: null,
      p_error: verdict.certain ? message : `not confirmed either way: ${message}`,
      p_result: { via: connection.label, tool: toolName, marker },
      p_as_of: now().toISOString(),
    });
    // A REFUSAL THAT NAMES ONE OF THE SERVER'S OWN ARGUMENTS is a question,
    // not a dead end: Linear publishes `team` as optional and then refuses the
    // create without it, and nothing in SILO can fix that for the person. The
    // action stays failed -- nothing was created, so asking again is safe --
    // and the answer is kept on the connection, so the next draft carries it.
    const missing = verdict.certain && verdict.kind === 'refused'
      ? missingArgumentFromRefusal({
        message,
        properties: Array.isArray(detail.tool_properties) ? detail.tool_properties : [],
        args,
      })
      : null;
    const capability = capabilityFor(action.capability);
    const asks = missing && capability
      ? needsAsInputs(capability, [{ property: missing, description: null, enum: null }], {
        connection_id: connection.id,
        connection_label: connection.label,
      })
      : [];
    return reply({
      ok: false,
      status: verdict.certain ? 'failed' : 'unknown',
      action_id: action.id,
      outcome: verdict.outcome,
      marker,
      ...(asks.length ? {
        needs_input: asks,
        capability: action.capability,
        target: action.target_id,
        what: detail.task_title || null,
        via: connection.label,
      } : {}),
      // The sentence a person acts on. An unknown names the marker, because
      // that is how they -- or SILO's own recovery -- find the record if the
      // far side did make one.
      message: verdict.certain
        ? `${proofKind === 'reply' ? 'Nothing was done' : 'Nothing was created'}: ${message}.`
        : `${connection.label} broke off after SILO asked it to create this (${message}), so SILO cannot say whether it was created.`
          + `${marker ? ` If it was, it carries the reference ${marker} -- SILO can look for that rather than creating a second one.` : ''}`,
      recoverable: !verdict.certain && Boolean(marker),
    }, 502);
  }

  // Proof: the id or the link of a record that now exists, carrying SILO's own
  // marker. A denial is a failure; anything else unreadable is an UNKNOWN,
  // because the record may exist and a second attempt would duplicate it.
  let proof = pickRecordProof(outcome, { marker });
  // A write that creates nothing -- a comment, a status change, a field edit
  // -- returns no id, and demanding one would settle every such call UNKNOWN
  // and leave a person with a card they can never clear. The server not
  // refusing IS the proof here; a stated refusal is still a failure, because
  // that is the server's own word.
  if (!proof.ok && proofKind === 'reply' && !proof.certain) {
    proof = {
      ok: true,
      certain: true,
      externalId: null,
      externalUrl: null,
      evidence: outcome.evidence || (outcome.text || '').slice(0, 200) || 'the server accepted the call',
    };
  }
  if (!proof.ok) {
    await admin.rpc('silo_action_run_settle', {
      p_run_id: runId,
      p_outcome: proof.certain ? 'error' : 'unknown',
      p_evidence: null,
      p_error: `not confirmed as created: ${proof.reason}`,
      p_result: { via: connection.label, tool: toolName, marker, summary: outcome.text?.slice(0, 500) || null },
      p_as_of: now().toISOString(),
    });
    return reply({
      ok: false,
      status: proof.certain ? 'failed' : 'unknown',
      action_id: action.id,
      outcome: proof.certain ? 'error' : 'unknown',
      marker,
      message: proof.certain
        ? `Nothing was created: ${proof.reason}.`
        : `${connection.label} answered, but ${proof.reason}, so SILO cannot say whether it was created.`
          + `${marker ? ` SILO can look for the reference ${marker} rather than creating a second one.` : ''}`,
      recoverable: !proof.certain && Boolean(marker),
    }, 502);
  }

  // The link, on the action, before the run is settled -- so an interrupted
  // request leaves the record findable rather than orphaning it.
  let recorded = true;
  if (marker) {
    const { error: recordError } = await admin.rpc('silo_action_record_external', {
      p_action_id: action.id,
      p_marker: marker,
      p_external_id: proof.externalId,
      p_external_url: proof.externalUrl,
      p_recovered: false,
    });
    // The create HAPPENED -- the server confirmed it against SILO's own
    // marker -- so the run settles ok either way and the action can never be
    // approved again. What SILO must not do is call it fully recorded when its
    // own copy of the link did not land: the person is told to keep the link,
    // because nothing in SILO will be holding it.
    if (recordError) recorded = false;
  }

  await admin.rpc('silo_action_run_settle', {
    p_run_id: runId,
    p_outcome: 'ok',
    p_evidence: proof.evidence,
    p_error: null,
    p_result: {
      via: connection.label,
      tool: toolName,
      marker,
      external_id: proof.externalId,
      external_url: proof.externalUrl,
      summary: outcome.text?.slice(0, 500) || null,
    },
    p_as_of: resultAsOf(outcome.structured) || now().toISOString(),
  });

  return reply({
    ok: true,
    status: 'done',
    action_id: action.id,
    outcome: 'ok',
    marker,
    external_id: proof.externalId,
    external_url: proof.externalUrl,
    evidence: proof.evidence,
    recorded,
    message: proofKind === 'reply'
      ? `${connection.label} did it${proof.evidence ? `: ${proof.evidence}` : ''}.`
      : recorded
        ? `Created in ${connection.label}${proof.externalUrl ? `: ${proof.externalUrl}` : ''}.`
        : `Created in ${connection.label}${proof.externalUrl ? `: ${proof.externalUrl}` : ''}`
          + ' -- but SILO could not save that link against this task, so keep it. SILO will not create it again.',
  });
}

// ---- Finding what a lost reply left behind -------------------------------
//
// A read, and only a read. It calls a tool the workspace has allowed for
// READING, searching for the marker SILO itself wrote into the record, and
// hands what it finds to the one function that can resolve an unknown.
//
// It cannot create anything: no write-allowlisted tool is considered, and the
// only database function it calls refuses an action that is not unknown.
const SEARCH_VERBS = ['search', 'find', 'query', 'list', 'get'];

export function resolveSearchTool(connection) {
  const allowed = (connection.tool_allowlist || []).filter(name => mayCall(connection, name).ok);
  const scored = [];
  for (const name of allowed) {
    const normalized = String(name).toLowerCase();
    const verb = SEARCH_VERBS.findIndex(v => normalized.includes(v));
    if (verb === -1) continue;
    const schema = (connection.tools || []).find(tool => tool?.name === name)?.input_schema || null;
    const properties = schema?.properties && typeof schema.properties === 'object' ? schema.properties : {};
    // A property that takes free text is where the marker goes. Without one
    // there is nothing to search BY, so the tool is no use here.
    const queryKey = Object.keys(properties).find(key => {
      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      return ['query', 'q', 'search', 'searchquery', 'term', 'text', 'filter', 'keyword', 'keywords'].includes(normalizedKey)
        && properties[key]?.type === 'string';
    });
    if (!queryKey) continue;
    // Anything else the tool requires makes it unusable for a blind search.
    // A recovery must not start a conversation: it either finds the record by
    // the marker or leaves the outcome unknown.
    const required = (Array.isArray(schema.required) ? schema.required : []).map(String);
    if (required.some(other => other !== queryKey)) continue;
    scored.push({ tool: name, queryKey, verb });
  }
  if (!scored.length) return { ok: false, reason: 'no tool this workspace allows for reading can be searched by a reference' };
  // "search" beats "list" beats "get": the earlier verb is the more specific.
  scored.sort((a, b) => a.verb - b.verb);
  return { ok: true, ...scored[0] };
}

async function recoverUnknownAction({ actionId, caller, admin, fetchImpl, now, userId }) {
  const { data: action, error: readError } = await caller
    .from('silo_action_requests')
    .select('id,company_entity_id,capability,status,detail,connection_id,approved_by')
    .eq('id', actionId)
    .maybeSingle();
  if (readError || !action) throw new Refusal('That action is not available in this workspace.', 404);
  if (action.status !== 'unknown') {
    throw new Refusal(`That action is ${action.status}, so there is nothing to recover.`, 409);
  }
  if (action.approved_by !== userId) {
    throw new Refusal('Only the person who approved an action can look for what it left behind.', 403);
  }
  const marker = String(action.detail?.marker || '').trim();
  if (!marker) throw new Refusal('That action carries no SILO reference, so there is nothing to search for.', 422);

  const connections = await readConnections(caller);
  const connection = connections.find(row => row.id === action.connection_id) || null;
  if (!connection) throw new Refusal('The connection that action went through is no longer available.', 409);

  const search = resolveSearchTool(connection);
  if (!search.ok) throw new Refusal(`${search.reason}.`, 409);

  // The credential, for a READ. The same guards as any other read of this
  // connection, including whose account it is.
  const { data: full, error: fullError } = await admin
    .from('silo_mcp_connections')
    .select('id,label,server_url,auth_token,auth_header,refresh_token,token_expires_at,oauth_token_endpoint,oauth_client_id,oauth_client_secret,company_entity_id,owner_user_id')
    .eq('id', connection.id)
    .eq('company_entity_id', action.company_entity_id)
    .maybeSingle();
  if (fullError || !full) throw new Refusal('That connection is no longer available.', 409);
  if (full.owner_user_id && full.owner_user_id !== userId) {
    throw new Refusal('That connection belongs to somebody else.', 403);
  }
  if (!full.auth_token) throw new Refusal(`${full.label} needs signing in again before SILO can read it.`, 409);

  let token;
  try {
    token = await ensureFreshToken({ admin, connection: full, fetchImpl, now });
  } catch (error) {
    throw new Refusal(String(error?.message || error), error instanceof ConnectError ? error.status : 409);
  }

  let outcome;
  try {
    outcome = await callTool({
      admin,
      connectionId: full.id,
      probe: true,
      now,
      fetchImpl,
      url: full.server_url,
      token: credentialFor(full, token),
      toolName: search.tool,
      args: { [search.queryKey]: marker },
      requestId: `recover:${action.id}`,
      timeoutMs: 20000,
    });
  } catch (error) {
    const message = error instanceof McpError ? error.message : String(error?.message || error);
    return reply({
      ok: false,
      status: 'unknown',
      action_id: action.id,
      marker,
      message: `${full.label} could not be searched (${message}), so the outcome is still unknown. Nothing was changed.`,
    }, 502);
  }

  const proof = pickRecordProof(outcome, { marker });
  if (!proof.ok) {
    return reply({
      ok: false,
      status: 'unknown',
      action_id: action.id,
      marker,
      // NOT a verdict that it never happened. A search that finds nothing is
      // still a search, and the record may be somewhere this tool does not
      // look.
      message: `${full.label} returned nothing carrying ${marker}, so the outcome is still unknown. Nothing was changed, and nothing was created.`,
      searched_with: search.tool,
    }, 404);
  }

  const { error: recoverError } = await admin.rpc('silo_action_recover_unknown', {
    p_action_id: action.id,
    p_marker: marker,
    p_evidence: proof.evidence,
    p_external_id: proof.externalId,
    p_external_url: proof.externalUrl,
  });
  if (recoverError) {
    throw new Refusal(`That could not be recorded as recovered -- ${recoverError.message}.`, 409);
  }

  return reply({
    ok: true,
    status: 'done',
    action_id: action.id,
    outcome: 'ok',
    recovered: true,
    marker,
    external_id: proof.externalId,
    external_url: proof.externalUrl,
    evidence: proof.evidence,
    searched_with: search.tool,
    message: `Found it in ${full.label}${proof.externalUrl ? `: ${proof.externalUrl}` : ''}. The action is recorded as done, and nothing was created.`,
  });
}

/**
 * Proof of a send, read with what the VENDOR promises. Some send tools answer
 * with a message id and nothing else -- Gmail's send_message returns
 * { id, threadId } and no label -- and SILO's generic rule refuses an id that
 * never said "sent", because a saved draft has one too. A vendor whose send
 * tool returns an id ONLY once the message has gone says so as DATA:
 * silo_mcp_catalog.sent_on_id names those tools. For them that id is the
 * proof. A denial (draft, queued...) still wins: only the "id but no word"
 * refusal is ever lifted, and only for a tool the catalog names.
 */
export async function vendorSendProof(admin, connection, toolName, proof) {
  if (proof?.ok || !proof?.unaffirmedId || !connection?.id) return proof;
  try {
    const { data: conn } = await admin.from('silo_mcp_connections').select('catalog_slug').eq('id', connection.id).maybeSingle();
    if (!conn?.catalog_slug) return proof;
    const { data: vendor } = await admin.from('silo_mcp_catalog').select('sent_on_id').eq('slug', conn.catalog_slug).maybeSingle();
    if (!(vendor?.sent_on_id || []).includes(toolName)) return proof;
    return { ok: true, messageId: proof.unaffirmedId, affirmed: `${toolName} returns an id only once the message is sent` };
  } catch (e) {
    // Unreadable is "not promised": the send stays unconfirmed, never assumed.
    console.error('[silo-action-run] vendor send proof', e?.message);
    return proof;
  }
}

async function sendPoEmail({ action, admin, env, fetchImpl, now, supabaseUrl, userId }) {
  const detail = action.detail || {};
  const toolName = String(detail.tool_name || '').trim();
  const args = detail.arguments;
  if (!toolName || !args || typeof args !== 'object') {
    throw new Refusal('That action is missing the tool and arguments it was approved with.', 422);
  }
  const { connection, token: sendToken } = await loadWriteConnection({
    action, admin, fetchImpl, now, userId, toolName,
  });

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
  // The stored message too: its addresses are in the email a person approved
  // (the purchasing contact signs every one of them), so they are allowed --
  // and it is SILO's copy that is read, not anything the arguments claim.
  const recipients = { to: claim.to, cc: Array.isArray(claim.cc) ? claim.cc : [], body: claim.body };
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
      admin,
      connectionId: connection.id,
      fetchImpl,
      url: connection.server_url,
      token: credentialFor(connection, sendToken),
      toolName,
      args: filled,
      requestId: idempotencyKey,
      timeoutMs: 25000,
    });
  } catch (error) {
    const verdict = classifyCallFailure(error);
    const { kind, phase } = verdict;
    let message = error instanceof McpError
      ? error.message
      : `the send failed: ${String(error?.message || error)}`;
    // See classifyCallFailure: "nothing was sent" is only said where it is a
    // fact. Everything else is recorded as unknown, which is a state of its
    // own now rather than a failure with a careful sentence beside it.
    const definitelyNotSent = verdict.certain;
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
      p_outcome: verdict.outcome,
      p_evidence: null,
      p_error: definitelyNotSent ? message : `not confirmed either way: ${message}`,
      p_result: null,
      p_as_of: now().toISOString(),
    });
    return reply({
      ok: false,
      status: definitelyNotSent ? 'failed' : 'unknown',
      action_id: action.id,
      outcome: verdict.outcome,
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
  const proof = await vendorSendProof(admin, connection, toolName, outcome.proof || { ok: false, reason: 'the server returned nothing SILO could read as proof' });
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


// SEND ONE AFFILIATE OUTREACH EMAIL, from the approver's own mailbox.
//
// The order is the point. The run is acquired FIRST, so a second press finds
// the run taken and mints nothing; then the link is minted (once); then the
// mailbox is called; then, only on its own message id, the message is marked
// sent. A send that certainly did not happen hands the link back. One whose
// outcome is unknown keeps it: the email may be in their inbox with that link.
/**
 * Sends one queued email to an affiliate from the approver's own mailbox.
 * The row is claimed as the PERSON (address re-checked, held as 'sending'),
 * the approved arguments are checked against the row, and the row is settled
 * sent only with the mailbox's proof; a certain failure leaves it to try
 * again, an unconfirmed one never.
 */
async function sendAffiliateMessage({ action, caller, admin, fetchImpl, now, userId }) {
  const detail = action.detail || {};
  const toolName = String(detail.tool_name || '').trim();
  const args = detail.arguments;
  if (!toolName || !args || typeof args !== 'object') {
    throw new Refusal('That action is missing the tool and arguments it was approved with.', 422);
  }
  const { connection, token: sendToken } = await loadWriteConnection({
    action, admin, fetchImpl, now, userId, toolName,
  });
  const idempotencyKey = `action:${action.id}`;
  const { data: started, error: runError } = await admin.rpc('silo_action_run_start', {
    p_company: action.company_entity_id,
    p_action_id: action.id,
    p_connection_id: connection.id,
    p_tool_name: toolName,
    p_idempotency_key: idempotencyKey,
  });
  if (runError || !started?.run_id) throw new Refusal('That action could not be started. Nothing was sent.', 500);
  if (started.acquired === false) {
    const settled = started.outcome && started.outcome !== 'running';
    return reply({
      ok: false,
      status: settled ? 'done_elsewhere' : 'in_flight',
      action_id: action.id,
      outcome: settled ? started.outcome : 'in_flight',
      message: settled
        ? 'This email was already attempted. SILO did not send it again.'
        : 'This email is already being sent, so SILO did not send a second one.',
    }, 409);
  }
  const runId = started.run_id;
  const settleRun = (outcome, extra = {}) => admin.rpc('silo_action_run_settle', {
    p_run_id: runId, p_outcome: outcome, p_evidence: extra.evidence ?? null, p_error: extra.error ?? null,
    p_result: extra.result ?? null, p_as_of: now().toISOString(),
  });
  const settleRow = async (outcome, { evidence = null, error = null } = {}) => {
    const { error: rowError } = await caller.rpc('silo_action_affiliate_message_settle', {
      p_action_id: action.id, p_outcome: outcome, p_evidence: evidence, p_sent_via: connection.label, p_error: error,
    });
    return !rowError;
  };

  const { data: claim, error: claimError } = await caller.rpc('silo_action_affiliate_message_claim', { p_action_id: action.id });
  if (claimError || !claim?.to) {
    const why = String(claimError?.message || 'the message is no longer waiting').replace(/^[a-z_]+: /, '');
    await settleRun('error', { error: why });
    return reply({ ok: false, status: 'failed', action_id: action.id, outcome: 'error', message: `Nothing was sent: ${why}.` }, 422);
  }
  // What was approved must still be what the row says, to the row's address.
  const check = checkRecipients(args, { to: claim.to, cc: [], body: String(claim.body || '') });
  if (!check.ok) {
    await settleRow('failed', { error: check.reason });
    await settleRun('error', { error: check.reason });
    return reply({ ok: false, status: 'failed', action_id: action.id, outcome: 'error', message: `Nothing was sent: ${check.reason}.` }, 422);
  }

  let outcome;
  try {
    outcome = await callTool({
      admin, connectionId: connection.id, fetchImpl,
      url: connection.server_url, token: credentialFor(connection, sendToken),
      toolName, args, requestId: idempotencyKey, timeoutMs: 25000,
    });
  } catch (error) {
    const verdict = classifyCallFailure(error);
    const message = error instanceof McpError ? error.message : `the send failed: ${String(error?.message || error)}`;
    if (verdict.phase === 'connect' && (error?.status === 401 || error?.status === 403)) {
      await markNeedsReauth({ admin, connection, reason: message, now });
    }
    await settleRow(verdict.certain ? 'failed' : 'unknown', { error: message });
    await settleRun(verdict.outcome, { error: verdict.certain ? message : `not confirmed either way: ${message}` });
    return reply({
      ok: false,
      status: verdict.certain ? 'failed' : 'unknown',
      action_id: action.id,
      outcome: verdict.outcome,
      message: verdict.certain
        ? `Nothing was sent: ${message}.`
        : `${connection.label} did not confirm, so SILO cannot say whether it went out. Check your sent mail before trying again.`,
    }, 502);
  }

  const proof = await vendorSendProof(admin, connection, toolName, outcome.proof || { ok: false, reason: 'the server returned nothing SILO could read as proof' });
  if (!proof.ok) {
    await settleRow('unknown', { error: `not confirmed as sent: ${proof.reason}` });
    await settleRun('error', { error: `not confirmed as sent: ${proof.reason}`, result: { via: connection.label, tool: toolName } });
    return reply({
      ok: false, status: 'failed', action_id: action.id, outcome: 'unconfirmed',
      message: `${connection.label} did not confirm a send. Check your sent mail before trying again.`,
    }, 502);
  }
  if (!(await settleRow('sent', { evidence: proof.messageId }))) {
    await settleRun('error', { evidence: proof.messageId, error: 'sent, but SILO could not record it' });
    return reply({
      ok: false, status: 'failed', action_id: action.id, outcome: 'sent_not_recorded', evidence: proof.messageId,
      message: `The email was sent (${proof.messageId}) but SILO could not record it. Do not send it again.`,
    }, 502);
  }
  await settleRun('ok', { evidence: proof.messageId, result: { via: connection.label, tool: toolName } });
  return reply({ ok: true, status: 'done', action_id: action.id, evidence: proof.messageId, via: connection.label });
}

async function sendOutreachEmail({ action, caller, admin, fetchImpl, now, userId }) {
  const detail = action.detail || {};
  const toolName = String(detail.tool_name || '').trim();
  const args = detail.arguments;
  if (!toolName || !args || typeof args !== 'object') {
    throw new Refusal('That action is missing the tool and arguments it was approved with.', 422);
  }
  const { connection, token: sendToken } = await loadWriteConnection({
    action, admin, fetchImpl, now, userId, toolName,
  });
  const idempotencyKey = `action:${action.id}`;

  const { data: started, error: runError } = await admin.rpc('silo_action_run_start', {
    p_company: action.company_entity_id,
    p_action_id: action.id,
    p_connection_id: connection.id,
    p_tool_name: toolName,
    p_idempotency_key: idempotencyKey,
  });
  if (runError || !started?.run_id) throw new Refusal('That action could not be started. Nothing was sent.', 500);
  if (started.acquired === false) {
    const settled = started.outcome && started.outcome !== 'running';
    return reply({
      ok: false,
      status: settled ? 'done_elsewhere' : 'in_flight',
      action_id: action.id,
      outcome: settled ? started.outcome : 'in_flight',
      message: settled
        ? 'This email was already attempted. SILO did not send it again.'
        : 'This email is already being sent, so SILO did not send a second one.',
    }, 409);
  }
  const runId = started.run_id;
  const settle = (outcome, extra = {}) => admin.rpc('silo_action_run_settle', {
    p_run_id: runId, p_outcome: outcome, p_evidence: extra.evidence ?? null, p_error: extra.error ?? null,
    p_result: extra.result ?? null, p_as_of: now().toISOString(),
  });
  // Handing an unsent link back. A release the database refused (or that
  // changed nothing) leaves the message holding a link nobody received, which
  // SILO will not send over -- so that is SAID, with the way out (Copy a new
  // link in Studio replaces it), rather than reported as a clean retry.
  const releaseLink = async (tokenId) => {
    if (!tokenId) return true;
    try {
      const { data, error } = await caller.rpc('silo_action_outreach_release', { p_action_id: action.id, p_token_id: tokenId });
      return !error && Number(data) > 0;
    } catch {
      return false;
    }
  };
  const KEPT = ' SILO could not take back the sign-up link it made for this message, so Send stays off for it: use Copy a new link in Affiliate Studio.';
  const notSent = async (message, tokenId) => {
    const released = await releaseLink(tokenId);
    await settle('error', { error: message });
    return reply({
      ok: false, status: 'failed', action_id: action.id, outcome: 'error', link_kept: !released,
      message: `Nothing was sent: ${message}.${released ? '' : KEPT}`,
    }, 422);
  };

  // The claim is made as the PERSON: the database judges their own session.
  const { data: claim, error: claimError } = await caller.rpc('silo_action_outreach_claim', { p_action_id: action.id });
  if (claimError || !claim?.signup_url) {
    return notSent(String(claimError?.message || 'the message is no longer waiting').replace(/^[a-z_]+: /, ''));
  }
  // What a person approved is checked against SILO's own record, not the card.
  const check = checkRecipients(args, { to: claim.to, cc: [], body: String(claim.body || '') + SIGNUP_LINK });
  if (!check.ok) return notSent(check.reason, claim.token_id);
  if (!carriesSignupLink(args)) return notSent('the approved message has nowhere to put their sign-up link', claim.token_id);
  const filled = fillSignupLink(args, claim.signup_url);

  let outcome;
  try {
    outcome = await callTool({
      admin, connectionId: connection.id, fetchImpl,
      url: connection.server_url, token: credentialFor(connection, sendToken),
      toolName, args: filled, requestId: idempotencyKey, timeoutMs: 25000,
    });
  } catch (error) {
    const verdict = classifyCallFailure(error);
    const message = error instanceof McpError ? error.message : `the send failed: ${String(error?.message || error)}`;
    if (verdict.phase === 'connect' && (error?.status === 401 || error?.status === 403)) {
      await markNeedsReauth({ admin, connection, reason: message, now });
    }
    const released = verdict.certain ? await releaseLink(claim.token_id) : false;
    await settle(verdict.outcome, { error: verdict.certain ? message : `not confirmed either way: ${message}` });
    return reply({
      ok: false,
      status: verdict.certain ? 'failed' : 'unknown',
      action_id: action.id,
      outcome: verdict.outcome,
      link_kept: !released,
      message: verdict.certain
        ? `Nothing was sent: ${message}.${released ? '' : KEPT}`
        : `${connection.label} did not confirm, so SILO cannot say whether it went out. Check your sent mail before trying again.`,
    }, 502);
  }

  const proof = await vendorSendProof(admin, connection, toolName, outcome.proof || { ok: false, reason: 'the server returned nothing SILO could read as proof' });
  if (!proof.ok) {
    await settle('error', { error: `not confirmed as sent: ${proof.reason}`, result: { via: connection.label, tool: toolName } });
    return reply({
      ok: false, status: 'failed', action_id: action.id, outcome: 'unconfirmed',
      message: `${connection.label} did not confirm a send. Check your sent mail before trying again.`,
    }, 502);
  }

  const { data: marked, error: markError } = await caller.rpc('silo_action_outreach_mark_sent', {
    p_action_id: action.id, p_evidence: proof.messageId, p_sent_via: connection.label,
  });
  if (markError) {
    await settle('error', { evidence: proof.messageId, error: `sent, but SILO could not record it: ${markError.message}` });
    return reply({
      ok: false, status: 'failed', action_id: action.id, outcome: 'sent_not_recorded', evidence: proof.messageId,
      message: `The email was sent (${proof.messageId}) but SILO could not mark it. Do not send it again; mark it sent by hand.`,
    }, 502);
  }
  await settle('ok', { evidence: proof.messageId, result: { via: connection.label, tool: toolName, marked } });
  return reply({ ok: true, status: 'done', action_id: action.id, evidence: proof.messageId, via: connection.label });
}
