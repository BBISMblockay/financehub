// affiliate-payouts-scheduled -- the Friday auto-pay run.
//
// WHAT RUNS HERE AND WHAT DOES NOT
//
// Nothing in this file decides what anybody is owed, and nothing in it talks
// to PayPal. Both of those already exist and are the reason this function is
// so thin:
//
//   * affiliate_autopay_run() does the money arithmetic, in the database,
//     under each program's money lock, with the day claimed once per program
//     so a retried workflow cannot build a second set of payouts.
//   * createPayoutsCore() (../affiliate-payouts/handler.mjs) does the sending,
//     and it is imported rather than reimplemented. A second implementation
//     of an idempotent payment call would be a second set of assumptions
//     about what a timeout means, and that is exactly where a payment rail
//     pays somebody twice.
//
// WHICH PAYOUTS IT WILL SEND
//
// Only ones this automation itself approved: status `approved`,
// `approved_automatically`, on a program whose payout_mode is still
// `auto_friday`. A payout a PERSON approved is deliberately left alone --
// they approved it to look at it, and a scheduled job quietly sending
// someone's half-finished work is not a feature. Switching the mode back to
// approve_each stops the sweep at the next call, including for payouts
// already approved by an earlier run.
//
// AUTHORITY
//
// A verified GitHub OIDC token for THIS repository's main branch and THIS
// workflow, exactly as plaid-scheduled-sync does it. The caller submits no
// company, no payout and no amount: a cursor is the only thing it may say.

import { createPayoutsCore } from '../affiliate-payouts/handler.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuid = (v) => typeof v === 'string' && UUID_RE.test(v);
const reply = (body, status = 200) => Response.json(body, { status });

// What may leave this function. A PayPal error message can carry an email
// address or an account detail, and this answer is printed into a public
// workflow log, so only SILO's own vocabulary travels: the state, the
// provider's one-word status, and a short bounded code.
const SAFE_STATES = ['unknown', 'sent', 'paid', 'unclaimed', 'returned', 'refused'];
const safeState = (s) => (SAFE_STATES.includes(s) ? s : 'unknown');
const safeCode = (c) => (typeof c === 'string' && c ? c.replace(/[^A-Za-z0-9_]/g, '').slice(0, 48) : null);

export function createScheduledPayoutsHandler({
  env, verifyIdentity, createDb, fetchImpl = fetch, now = () => new Date(),
}) {
  return async function handle(req) {
    if (req.method !== 'POST') return reply({ error_code: 'method_not_allowed' }, 405);

    const token = req.headers.get('x-silo-scheduler-token') || '';
    try {
      if (!token || token.length > 16384) throw new Error();
      await verifyIdentity(token, new URL('/functions/v1/affiliate-payouts-scheduled', env('SUPABASE_URL')).href);
    } catch { return reply({ error_code: 'scheduler_identity_rejected' }, 401); }

    // Off unless a person turned it on, like every other scheduled money
    // path here. Absent means off: a function deployed before the variable
    // exists must not start paying.
    if (env('AFFILIATE_AUTOPAY_ENABLED') !== 'true') return reply({ error_code: 'autopay_disabled' }, 403);

    const raw = await req.text();
    if (raw.length > 256) return reply({ error_code: 'invalid_request' }, 400);
    let input;
    try { input = JSON.parse(raw); } catch { return reply({ error_code: 'invalid_request' }, 400); }
    if (!input || Array.isArray(input) || typeof input !== 'object'
        || Object.keys(input).some((k) => k !== 'phase' && k !== 'after')
        || !['build', 'send', 'refresh'].includes(input.phase)
        || (input.after != null && !uuid(input.after))) {
      return reply({ error_code: 'invalid_request' }, 400);
    }

    const service = createDb();
    const core = createPayoutsCore({ service, fetchImpl, now });

    // ── build ───────────────────────────────────────────────────────────────
    // ONE PROGRAM per call, with the caller carrying the cursor. Not a
    // convenience: affiliate_lock_program_money() is a pg_advisory_XACT_lock,
    // so every lock a call takes is held until it commits. A single call
    // across all tenants would hold every auto_friday program's money lock at
    // once -- blocking the nightly commission accrual and anybody pressing
    // Approve, in every one of those workspaces, for as long as the run took.
    //
    // It is also the whole of the money decision, and it moves nothing: it
    // leaves approved payouts for the send phase below.
    if (input.phase === 'build') {
      let pq = service
        .from('affiliate_programs')
        .select('id')
        .eq('payout_mode', 'auto_friday')
        .order('id', { ascending: true })
        .limit(1);
      if (input.after) pq = pq.gt('id', input.after);
      const { data: progs, error: progErr } = await pq;
      if (progErr || !Array.isArray(progs)) return reply({ error_code: 'program_discovery_failed' }, 503);
      if (!progs.length) return reply({ done: true });
      const program = progs[0];
      // A cursor that does not advance would loop this run forever.
      if (!uuid(program.id) || (input.after && program.id <= input.after)) {
        return reply({ error_code: 'program_discovery_failed' }, 503);
      }

      const { data, error } = await service.rpc('affiliate_autopay_run', {
        p_today: null, p_program: program.id,
      });
      if (error) return reply({ error_code: 'autopay_run_failed' }, 503);
      const ran = (Array.isArray(data?.programs) ? data.programs : [])[0] || {};
      // Counts only. The per-affiliate detail stays in affiliate_autopay_runs,
      // where the workspace reads it under its own RLS; this answer is printed
      // into a public workflow log.
      return reply({
        done: false,
        program_id: program.id,
        approved: Number(ran.approved) || 0,
        over_ceiling: Number(ran.over_ceiling) || 0,
        errored: Number(ran.errored) || 0,
        ...(ran.skipped ? { skipped: safeCode(ran.skipped) } : {}),
      });
    }

    // ── send ────────────────────────────────────────────────────────────────
    // ONE payout per call, ordered by id, with the caller carrying the cursor.
    // One per call is the point: a payment call that hangs costs this run one
    // payout and the next call picks up after it, rather than a batch loop
    // timing out halfway with no record of where it got to.
    if (input.phase === 'send') {
      let q = service
        .from('affiliate_payouts')
        // The constraint is NAMED on purpose. affiliate_payouts has TWO foreign
        // keys to affiliate_programs -- `program_id` and the company-scoped twin
        // `(program_id, company_entity_id)` -- and PostgREST refuses an embed it
        // cannot choose between (PGRST201). A bare `affiliate_programs!inner`
        // here returned that error on every run, which this handler reported as
        // `payout_discovery_failed`: no Friday payout has ever been sent.
        .select('id, company_entity_id, program_id, affiliate_programs!affiliate_payouts_program_id_fkey!inner(payout_mode)')
        .eq('status', 'approved')
        // The marker the approval itself wrote. NOT `approved_by is null`:
        // that would also match anything else that ever left an approver
        // blank, and this filter is the only thing standing between a
        // person's unsent payout and an unattended send.
        .eq('approved_automatically', true)
        .eq('method', 'paypal_payouts')
        .eq('affiliate_programs.payout_mode', 'auto_friday')
        .order('id', { ascending: true })
        .limit(1);
      if (input.after) q = q.gt('id', input.after);
      const { data: found, error: findErr } = await q;
      if (findErr || !Array.isArray(found)) return reply({ error_code: 'payout_discovery_failed' }, 503);
      if (!found.length) return reply({ done: true });

      const payout = found[0];
      // A cursor that does not advance would loop this run forever.
      if (!uuid(payout.id) || (input.after && payout.id <= input.after)) {
        return reply({ error_code: 'payout_discovery_failed' }, 503);
      }

      const c = await core.connectionFor(payout.company_entity_id).catch(() => null);
      if (!c?.is_active || !c.client_id || !c.client_secret) {
        // Nothing is wrong with the payout; the workspace has not connected
        // PayPal, or has disconnected it. It stays approved and waiting.
        return reply({ done: false, payout_id: payout.id, sent: false, error_code: 'paypal_not_connected' });
      }

      let claim;
      try {
        const { data, error } = await service.rpc('affiliate_payout_send_claim', {
          p_payout: payout.id,
          // Read from the payout row the database itself selected, never from
          // the request: the caller cannot name a company here at all.
          p_company: payout.company_entity_id,
          p_environment: c.environment,
          // No actor. An unattended run has no human sender, and borrowing
          // one would put a person's name on a payment they did not make.
          p_actor: null,
          p_connection_fingerprint: c.credential_fingerprint ?? null,
        });
        if (error) throw error;
        claim = data;
      } catch (e) {
        // Refused BEFORE anything was sent: a reduction arrived, an earlier
        // attempt is still open, the affiliate has no PayPal address. Each is
        // a person's problem to see on the Money tab, not a failed run.
        return reply({
          done: false, payout_id: payout.id, sent: false,
          error_code: 'claim_refused', sqlstate: safeCode(e?.code),
        });
      }

      const send = {
        id: claim.send_id,
        request_id: claim.request_id,
        sender_batch_id: claim.sender_batch_id,
        amount_cents: claim.amount_cents,
        currency: claim.currency,
        payout_email: claim.payout_email,
        environment: c.environment,
        connection_fingerprint: c.credential_fingerprint ?? null,
        provider_batch_id: null,
        state: 'unknown',
      };

      let outcome;
      try {
        outcome = await core.reconcile(c, send, null, { post: true });
      } catch {
        // The call fell over. The attempt row stays `unknown`, which blocks
        // another attempt until it has been reconciled -- the refresh phase
        // below, or a person pressing Check status, replays the same
        // idempotency key and finds out what PayPal did.
        return reply({
          done: false, payout_id: payout.id, sent: false,
          state: 'unknown', error_code: 'paypal_unconfirmed',
        });
      }
      await core.saveTest(payout.company_entity_id, { last_send_at: now().toISOString() }).catch(() => {});

      // One immediate re-read, so a payment that already succeeded is
      // recorded as paid in this same run.
      if (outcome.state === 'sent' && outcome.batch_id) {
        try {
          const after = await core.reconcile(c, { ...send, provider_batch_id: outcome.batch_id, state: 'sent' }, null);
          outcome = { ...outcome, ...after };
        } catch { /* the state on file is correct and refreshable */ }
      }

      return reply({
        done: false, payout_id: payout.id, sent: true,
        state: safeState(outcome.state),
        ...(outcome.code ? { error_code: safeCode(outcome.code) } : {}),
      });
    }

    // ── refresh ─────────────────────────────────────────────────────────────
    // Re-read the attempts that have not settled. This is the half that makes
    // the reporting true without anybody opening the page: an UNCLAIMED
    // payment PayPal later returns, or an attempt that never answered, only
    // changes state when somebody asks PayPal again.
    //
    // It posts nothing. An attempt with no batch id is left exactly as it is,
    // because the only safe first submission of a payment is one a person or
    // the send phase above asked for.
    // Only workspaces that turned auto-pay ON. The Money tab already checks
    // open attempts when somebody opens it, and reaching out to PayPal on a
    // schedule for a workspace that never asked for a schedule is not this
    // function's business.
    const { data: optedIn, error: inErr } = await service
      .from('affiliate_programs')
      .select('company_entity_id')
      .eq('payout_mode', 'auto_friday');
    if (inErr || !Array.isArray(optedIn)) return reply({ error_code: 'refresh_failed' }, 503);
    const companies = [...new Set(optedIn.map((r) => r.company_entity_id))];
    if (!companies.length) return reply({ phase: 'refresh', done: true, open: 0, checked: 0, changed: 0, failed: 0, stuck: 0 });

    // PAGED, by id, with the caller carrying the cursor -- the same shape as
    // the two phases above. Ordering by id rather than by age is deliberate:
    // a fixed window of the OLDEST open attempts never advances, so once 50
    // unclaimed or persistently unknown attempts sit at the front, every run
    // re-reads those same rows and a newer attempt that PayPal has since
    // returned or refused is never asked about -- while the run still reports
    // green. An arbitrary but stable order that the cursor walks to the end
    // reaches every open attempt; being read oldest-first is worth nothing
    // next to being read at all.
    const PAGE = 50;
    let oq = service
      .from('affiliate_payout_sends')
      .select('id, payout_id, company_entity_id, request_id, sender_batch_id, provider_batch_id, amount_cents, currency, payout_email, state, environment, connection_fingerprint, created_at')
      .in('company_entity_id', companies)
      .in('state', ['unknown', 'sent', 'unclaimed'])
      .order('id', { ascending: true })
      .limit(PAGE);
    if (input.after) oq = oq.gt('id', input.after);
    const { data: open, error: openErr } = await oq;
    if (openErr || !Array.isArray(open)) return reply({ error_code: 'refresh_failed' }, 503);
    const last = open.length ? open[open.length - 1].id : null;
    // A cursor that does not advance would loop this run forever.
    if (open.length && (!uuid(last) || (input.after && last <= input.after))) {
      return reply({ error_code: 'refresh_failed' }, 503);
    }

    const byCompany = new Map();
    let checked = 0; let changed = 0; let failed = 0; let stuck = 0;
    for (const s of open) {
      // An attempt that never got a batch id cannot be settled by asking:
      // only a person, or the send phase, may make that first submission.
      // After a day it is money that MAY have moved with nobody looking, so
      // it is counted separately and turns the run red -- the one outcome
      // here that must not pass quietly week after week.
      if (s.state === 'unknown' && !s.provider_batch_id
          && now().getTime() - new Date(s.created_at).getTime() > 86400000) stuck += 1;
      try {
        if (!byCompany.has(s.company_entity_id)) {
          byCompany.set(s.company_entity_id, await core.connectionFor(s.company_entity_id).catch(() => null));
        }
        const c = byCompany.get(s.company_entity_id);
        if (!c?.client_id || !c?.client_secret) continue;
        const before = s.state;
        const after = await core.reconcile(c, s, null, { post: false });
        checked += 1;
        if (after.state !== before) changed += 1;
      } catch {
        // An environment or app-fingerprint mismatch, or PayPal not
        // answering. Counted, never described: the message can name an
        // account, and this goes into a public log.
        failed += 1;
      }
    }
    return reply({
      phase: 'refresh',
      // A full page may not be the last one. Only an empty or short page
      // proves there is nothing left behind the cursor.
      done: open.length < PAGE,
      ...(open.length === PAGE ? { after: last } : {}),
      open: open.length, checked, changed, failed, stuck,
    });
  };
}
