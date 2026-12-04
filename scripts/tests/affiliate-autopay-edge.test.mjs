// The Friday auto-pay run: its identity gate, what it will and will not send,
// and what it is allowed to say out loud.
//
// Everything here drives the REAL handler. The point of the refactor it tests
// is that the scheduled run reaches PayPal through affiliate-payouts' own
// send core, so these also prove the core is reachable and still idempotent
// from this caller.
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPair, SignJWT } from 'npm:jose@6.2.12';
import { verifySchedulerIdentity, WORKFLOWS } from '../../supabase/functions/affiliate-payouts-scheduled/oidc.mjs';
import { createScheduledPayoutsHandler } from '../../supabase/functions/affiliate-payouts-scheduled/handler.mjs';
import { lastFriday, nextFriday } from '../../v2/affiliates/studio-core.js';
import { runAffiliateAutopay } from '../affiliate-autopay.mjs';

const keys = await generateKeyPair('RS256');
const audience = 'https://synthetic.supabase.co/functions/v1/affiliate-payouts-scheduled';
// What GitHub actually mints for this job: it names the `sync` environment, so
// the subject is the environment form, not the ref form.
const claims = {
  sub: 'repo:BBISMblockay/financehub:environment:sync', environment: 'sync',
  repository: 'BBISMblockay/financehub', repository_id: '1110494889', repository_owner_id: '227868936',
  ref: 'refs/heads/main', ref_type: 'branch',
  workflow_ref: 'BBISMblockay/financehub/.github/workflows/affiliate-autopay.yml@refs/heads/main',
  event_name: 'schedule', runner_environment: 'github-hosted',
};
async function signed(changes = {}, key = keys.privateKey) {
  const t = Math.floor(Date.now() / 1000);
  return new SignJWT({
    ...claims, iss: 'https://token.actions.githubusercontent.com', aud: audience,
    iat: t, nbf: t - 1, exp: t + 300, jti: 'synthetic-run', ...changes,
  }).setProtectedHeader({ alg: 'RS256' }).sign(key);
}
const token = await signed();

test('only this repository, this branch and this workflow may spend a company\'s PayPal balance', async () => {
  await verifySchedulerIdentity(token, audience, keys.publicKey);
  await verifySchedulerIdentity(await signed({ event_name: 'workflow_dispatch' }), audience, keys.publicKey);
  // And still accepted if the job ever stops naming an environment.
  await verifySchedulerIdentity(
    await signed({ sub: 'repo:BBISMblockay/financehub:ref:refs/heads/main', environment: undefined }),
    audience, keys.publicKey,
  );
  assert.deepEqual(WORKFLOWS, ['BBISMblockay/financehub/.github/workflows/affiliate-autopay.yml@refs/heads/main']);
  for (const change of [
    { repository: 'fork/financehub' }, { repository_id: '111' }, { repository_owner_id: '222' },
    { sub: 'repo:BBISMblockay/financehub:pull_request' }, { ref: 'refs/heads/feature' }, { ref_type: 'tag' },
    // Another environment of this same repository is not this job.
    { sub: 'repo:BBISMblockay/financehub:environment:other', environment: 'other' },
    { sub: 'repo:fork/financehub:environment:sync' },
    // A subject that does not agree with the environment claim beside it.
    { environment: 'other' },
    { sub: 'repo:BBISMblockay/financehub:ref:refs/heads/main', environment: 'other' },
    // Any OTHER workflow on main is refused, including the ones that are
    // allowed to touch money elsewhere.
    { workflow_ref: 'BBISMblockay/financehub/.github/workflows/plaid-sync.yml@refs/heads/main' },
    { workflow_ref: 'BBISMblockay/financehub/.github/workflows/affiliate-commissions.yml@refs/heads/main' },
    { event_name: 'pull_request_target' }, { runner_environment: 'self-hosted' },
    { aud: 'other-project' }, { iss: 'https://attacker.test' }, { exp: 1 }, { nbf: 9999999999 }, { iat: 1 },
  ]) await assert.rejects(verifySchedulerIdentity(await signed(change), audience, keys.publicKey));
  const other = await generateKeyPair('RS256');
  await assert.rejects(verifySchedulerIdentity(await signed({}, other.privateKey), audience, keys.publicKey));
});

const COMPANY = '11111111-1111-1111-1111-111111111111';
const PAYOUT = '22222222-2222-2222-2222-222222222222';
const SEND = '33333333-3333-3333-3333-333333333333';

// A Supabase-client shape small enough to be honest about: it records every
// call, and answers from what a test hands it.
const PROGRAM = '44444444-4444-4444-4444-444444444444';
function fakeDb({
  payouts = [{ id: PAYOUT, company_entity_id: COMPANY, program_id: PROGRAM }],
  programs = [{ id: PROGRAM, company_entity_id: COMPANY }],
  connection, sends = [], runResult, runError, claimError,
} = {}) {
  const calls = [];
  const table = (name) => {
    const rows = name === 'affiliate_payouts' ? payouts
      : name === 'affiliate_programs' ? programs
        : name === 'affiliate_payout_sends' ? sends
          : name === 'affiliate_payout_connections' ? (connection ? [connection] : []) : [];
    // `gt` and `limit` are HONOURED, not just recorded: a cursor that the
    // function sets and the fixture ignores would let a paging bug pass.
    let after = null; let cap = null;
    const page = () => {
      let out = rows;
      if (after !== null) out = out.filter((r) => r.id > after);
      return cap === null ? out : out.slice(0, cap);
    };
    const q = {
      _rows: rows,
      select() { return q; }, eq(...a) { calls.push(['eq', name, ...a]); return q; },
      is(...a) { calls.push(['is', name, ...a]); return q; },
      in(...a) { calls.push(['in', name, ...a]); return q; },
      gt(...a) { calls.push(['gt', name, ...a]); if (a[0] === 'id') after = a[1]; return q; },
      order() { return q; }, limit(n) { cap = n; return q; },
      update(patch) { calls.push(['update', name, patch]); return q; },
      maybeSingle: async () => ({ data: page()[0] ?? null, error: null }),
      then: (res, rej) => Promise.resolve({ data: page(), error: null }).then(res, rej),
    };
    return q;
  };
  return {
    calls,
    from: (name) => { calls.push(['from', name]); return table(name); },
    rpc: async (fn, args) => {
      calls.push(['rpc', fn, args]);
      if (fn === 'affiliate_autopay_run') return { data: runResult ?? { programs: [] }, error: runError ?? null };
      if (fn === 'affiliate_payout_send_claim') {
        if (claimError) return { data: null, error: claimError };
        return {
          data: {
            send_id: SEND, request_id: 'silo-abc-1', sender_batch_id: 'silo-abc-1',
            amount_cents: 1000, currency: 'USD', payout_email: 'rep@example.test',
          },
          error: null,
        };
      }
      if (fn === 'affiliate_payout_send_record') return { data: null, error: null };
      return { data: null, error: null };
    },
  };
}
const LIVE_CONN = {
  company_entity_id: COMPANY, provider: 'paypal', environment: 'live', is_active: true,
  client_id: 'id', client_secret: 'secret', credential_fingerprint: 'fp',
};
function build(opts = {}, how = {}) {
  // `enabled` is read through the fixture exactly as the function reads it:
  // when the key is ABSENT the env lookup answers '', which must be off.
  const enabled = Object.prototype.hasOwnProperty.call(how, 'enabled') ? how.enabled : 'true';
  const { fetchImpl } = how;
  const db = fakeDb(opts);
  const handler = createScheduledPayoutsHandler({
    env: (k) => ({ SUPABASE_URL: 'https://synthetic.supabase.co', AFFILIATE_AUTOPAY_ENABLED: enabled }[k] ?? ''),
    verifyIdentity: (v, aud) => verifySchedulerIdentity(v, aud, keys.publicKey),
    createDb: () => db,
    fetchImpl: fetchImpl || (async () => new Response('{}', { status: 500 })),
  });
  return {
    db,
    call: (body, identity = token) => handler(new Request(audience, {
      method: 'POST', headers: { 'x-silo-scheduler-token': identity }, body: JSON.stringify(body),
    })),
  };
}

test('an unsigned, foreign or disabled caller reaches no database and no payment', async () => {
  for (const bad of ['', 'nonsense', await signed({ ref: 'refs/heads/feature' })]) {
    const { db, call } = build();
    const r = await call({ phase: 'build' }, bad);
    assert.equal(r.status, 401);
    assert.deepEqual(db.calls, []);
  }
  const off = build({}, { enabled: '' });
  assert.equal((await off.call({ phase: 'build' })).status, 403);
  assert.deepEqual(off.db.calls, []);
  // Absent is off, not on: a function deployed before the variable exists
  // must not start paying people.
  const absent = build({}, { enabled: undefined });
  assert.equal((await absent.call({ phase: 'build' })).status, 403);
});

test('the caller may say only a phase and a cursor', async () => {
  for (const body of [
    {}, { phase: 'other' }, { phase: 'send', company: COMPANY }, { phase: 'send', after: 'not-a-uuid' },
    { phase: 'build', amount_cents: 1 }, [], 'build',
  ]) {
    const { db, call } = build();
    const r = await call(body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.deepEqual(db.calls, []);
  }
});

test('build runs ONE program per call, so one workspace\'s money lock is held at a time', async () => {
  const { db, call } = build({
    runResult: {
      programs: [{
        program_id: PROGRAM, approved: 2, over_ceiling: 1, errored: 0, approved_cents: 5000,
        detail: [{ affiliate_id: 'a', payout_id: 'x' }],
      }],
    },
  });
  const body = await (await call({ phase: 'build' })).json();
  const rpc = db.calls.find((c) => c[0] === 'rpc' && c[1] === 'affiliate_autopay_run');
  // The lock is a pg_advisory_XACT_lock: naming the program is what keeps the
  // call from holding every tenant's money lock until it commits.
  assert.deepEqual(rpc[2], { p_today: null, p_program: PROGRAM });
  assert.deepEqual(db.calls.filter((c) => c[0] === 'eq' && c[1] === 'affiliate_programs').map((c) => [c[2], c[3]]),
    [['payout_mode', 'auto_friday']]);
  assert.deepEqual(body, { done: false, program_id: PROGRAM, approved: 2, over_ceiling: 1, errored: 0 });
  // The per-affiliate detail stays in the database, where the workspace reads
  // it under its own RLS. A workflow log is public.
  assert.ok(!JSON.stringify(body).includes('affiliate_id'));
  // And no program left means the loop ends rather than running again.
  const none = build({ programs: [] });
  assert.deepEqual(await (await none.call({ phase: 'build' })).json(), { done: true });
});

test('send only looks for payouts this automation approved, on a program still set to auto_friday', async () => {
  const { db, call } = build({ connection: LIVE_CONN });
  await call({ phase: 'send' });
  const eqs = db.calls.filter((c) => c[0] === 'eq' && c[1] === 'affiliate_payouts').map((c) => [c[2], c[3]]);
  // approved_automatically is the whole safeguard: a payout a PERSON approved
  // is theirs to send, and a scheduled job must not sweep it up.
  assert.deepEqual(eqs, [
    ['status', 'approved'],
    ['approved_automatically', true],
    ['method', 'paypal_payouts'],
    ['affiliate_programs.payout_mode', 'auto_friday'],
  ]);
});

test('a payout is left alone when the workspace has no PayPal connected', async () => {
  const { db, call } = build({ connection: null });
  const body = await (await call({ phase: 'send' })).json();
  assert.deepEqual(body, { done: false, payout_id: PAYOUT, sent: false, error_code: 'paypal_not_connected' });
  assert.ok(!db.calls.some((c) => c[0] === 'rpc' && c[1] === 'affiliate_payout_send_claim'));
});

test('nothing left to send ends the loop', async () => {
  const { call } = build({ payouts: [], connection: LIVE_CONN });
  assert.deepEqual(await (await call({ phase: 'send' })).json(), { done: true });
});

test('the company and actor sent to the claim come from the row, not the request', async () => {
  const fetched = [];
  const fetchImpl = async (url, init) => {
    fetched.push([String(url), init?.headers?.['PayPal-Request-Id'] || null]);
    if (String(url).endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'tok' });
    return new Response(JSON.stringify({ batch_header: { payout_batch_id: 'B1', batch_status: 'PENDING' } }), { status: 201 });
  };
  const { db, call } = build({ connection: LIVE_CONN }, { fetchImpl });
  const body = await (await call({ phase: 'send' })).json();
  const claim = db.calls.find((c) => c[0] === 'rpc' && c[1] === 'affiliate_payout_send_claim')[2];
  assert.equal(claim.p_company, COMPANY);
  assert.equal(claim.p_payout, PAYOUT);
  // No human sender is borrowed for an unattended payment.
  assert.equal(claim.p_actor, null);
  assert.equal(claim.p_environment, 'live');
  // It went through the shared send core: the deterministic request id from
  // the claim is what PayPal was given.
  assert.ok(fetched.some(([u, id]) => u.endsWith('/v1/payments/payouts') && id === 'silo-abc-1'));
  assert.equal(body.sent, true);
  assert.equal(body.payout_id, PAYOUT);
});

test('a claim the database refuses is reported without sending, and never as a failure of the run', async () => {
  const { db, call } = build({
    connection: LIVE_CONN,
    claimError: { code: '55006', message: 'this payout already has an attempt in state unknown' },
  });
  const body = await (await call({ phase: 'send' })).json();
  assert.deepEqual(body, { done: false, payout_id: PAYOUT, sent: false, error_code: 'claim_refused', sqlstate: '55006' });
  // The database's message can name an affiliate's PayPal address; only the
  // sqlstate travels into a public workflow log.
  assert.ok(!JSON.stringify(body).includes('unknown attempt'));
  assert.ok(!JSON.stringify(body).includes('@'));
  assert.ok(!db.calls.some((c) => c[0] === 'from' && c[1] === 'affiliate_payout_sends'));
});

test('a PayPal call that never answers leaves the attempt unknown rather than calling it failed', async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'tok' });
    throw new Error('socket hang up');
  };
  const { call } = build({ connection: LIVE_CONN }, { fetchImpl });
  const body = await (await call({ phase: 'send' })).json();
  assert.deepEqual(body, {
    done: false, payout_id: PAYOUT, sent: false, state: 'unknown', error_code: 'paypal_unconfirmed',
  });
});

test('refresh re-reads open attempts and POSTS nothing', async () => {
  const posted = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'tok' });
    if ((init?.method || 'GET') !== 'GET') posted.push(String(url));
    return Response.json({
      batch_header: { payout_batch_id: 'B1', batch_status: 'SUCCESS', sender_batch_header: { sender_batch_id: 'silo-abc-1' } },
      items: [{ payout_item: { sender_item_id: 'silo-abc-1' }, transaction_status: 'SUCCESS', payout_item_id: 'I1' }],
    });
  };
  const { db, call } = build({
    connection: LIVE_CONN,
    sends: [{
      id: SEND, payout_id: PAYOUT, company_entity_id: COMPANY, request_id: 'silo-abc-1',
      sender_batch_id: 'silo-abc-1', provider_batch_id: 'B1', amount_cents: 1000, currency: 'USD',
      payout_email: 'rep@example.test', state: 'sent', environment: 'live', connection_fingerprint: 'fp',
      created_at: new Date().toISOString(),
    }],
  }, { fetchImpl });
  const body = await (await call({ phase: 'refresh' })).json();
  assert.deepEqual(body, { phase: 'refresh', done: true, open: 1, checked: 1, changed: 1, failed: 0, stuck: 0 });
  // A status check must never be the first submission of a payment.
  assert.deepEqual(posted, []);
  assert.ok(db.calls.some((c) => c[0] === 'rpc' && c[1] === 'affiliate_payout_send_record'));
});

test('refresh will not post an attempt that never reached PayPal, and counts it rather than naming it', async () => {
  const posted = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'tok' });
    if ((init?.method || 'GET') !== 'GET') posted.push(String(url));
    return Response.json({});
  };
  const { db, call } = build({
    connection: LIVE_CONN,
    sends: [{
      id: SEND, payout_id: PAYOUT, company_entity_id: COMPANY, request_id: 'silo-abc-1',
      sender_batch_id: 'silo-abc-1', provider_batch_id: null, amount_cents: 1000, currency: 'USD',
      payout_email: 'rep@example.test', state: 'unknown', environment: 'live', connection_fingerprint: 'fp',
      created_at: new Date().toISOString(),
    }],
  }, { fetchImpl });
  const body = await (await call({ phase: 'refresh' })).json();
  assert.deepEqual(posted, []);
  assert.equal(body.open, 1);
  assert.ok(!db.calls.some((c) => c[0] === 'rpc' && c[1] === 'affiliate_payout_send_record'));
});

test('an attempt made with a different PayPal app is counted as a failure, not replayed', async () => {
  const fetchImpl = async () => { throw new Error('should not be called'); };
  const { call } = build({
    connection: LIVE_CONN,
    sends: [{
      id: SEND, payout_id: PAYOUT, company_entity_id: COMPANY, request_id: 'silo-abc-1',
      sender_batch_id: 'silo-abc-1', provider_batch_id: 'B1', amount_cents: 1000, currency: 'USD',
      payout_email: 'rep@example.test', state: 'sent', environment: 'live',
      connection_fingerprint: 'a-different-app', created_at: new Date().toISOString(),
    }],
  }, { fetchImpl });
  const body = await (await call({ phase: 'refresh' })).json();
  assert.deepEqual(body, { phase: 'refresh', done: true, open: 1, checked: 0, changed: 0, failed: 1, stuck: 0 });
});

test('refresh only reaches PayPal for workspaces that turned auto-pay on', async () => {
  const fetchImpl = async () => { throw new Error('should not be called'); };
  const { db, call } = build({
    programs: [],                                       // nobody opted in
    connection: LIVE_CONN,
    sends: [{
      id: SEND, payout_id: PAYOUT, company_entity_id: COMPANY, request_id: 'silo-abc-1',
      sender_batch_id: 'silo-abc-1', provider_batch_id: 'B1', amount_cents: 1000, currency: 'USD',
      payout_email: 'rep@example.test', state: 'sent', environment: 'live', connection_fingerprint: 'fp',
      created_at: new Date().toISOString(),
    }],
  }, { fetchImpl });
  const body = await (await call({ phase: 'refresh' })).json();
  assert.deepEqual(body, { phase: 'refresh', done: true, open: 0, checked: 0, changed: 0, failed: 0, stuck: 0 });
  // Not even a read of the attempts: a workspace that never asked for a
  // schedule gets no scheduled call to PayPal on its behalf.
  assert.ok(!db.calls.some((c) => c[0] === 'from' && c[1] === 'affiliate_payout_sends'));

  // And where someone HAS opted in, the attempts read is narrowed to those
  // companies by id -- another tenant's open attempt is not in the set this
  // run reconciles. The fake is filter-blind, so the filter itself is what
  // is asserted.
  const other = '55555555-5555-5555-5555-555555555555';
  const scoped = build({
    programs: [{ id: PROGRAM, company_entity_id: COMPANY }, { id: PROGRAM, company_entity_id: COMPANY }],
    connection: LIVE_CONN,
    sends: [],
  }, { fetchImpl });
  await scoped.call({ phase: 'refresh' });
  const narrowed = scoped.db.calls.find((c) => c[0] === 'in' && c[1] === 'affiliate_payout_sends' && c[2] === 'company_entity_id');
  assert.ok(narrowed, 'the attempts read must be narrowed by company');
  // De-duplicated: two auto_friday programs in one workspace is one company.
  assert.deepEqual(narrowed[3], [COMPANY]);
  assert.ok(!narrowed[3].includes(other));
});

test('an attempt a day old that never reached PayPal is reported stuck, not carried quietly', async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'tok' });
    return Response.json({});
  };
  const twoDaysAgo = new Date(Date.now() - 2 * 86400000).toISOString();
  const { call } = build({
    connection: LIVE_CONN,
    sends: [{
      id: SEND, payout_id: PAYOUT, company_entity_id: COMPANY, request_id: 'silo-abc-1',
      sender_batch_id: 'silo-abc-1', provider_batch_id: null, amount_cents: 1000, currency: 'USD',
      payout_email: 'rep@example.test', state: 'unknown', environment: 'live', connection_fingerprint: 'fp',
      created_at: twoDaysAgo,
    }],
  }, { fetchImpl });
  const body = await (await call({ phase: 'refresh' })).json();
  // Nothing can settle it by asking -- only a person or a Send may make that
  // first submission -- so it must turn the run red rather than ride along.
  assert.equal(body.stuck, 1);
});

test('refresh pages past the attempts it has already checked, so a newer one is never starved', async () => {
  // Fifty-one open attempts. The first fifty are the kind that sit open for
  // weeks (UNCLAIMED money waiting in PayPal); the fifty-first is newer and
  // PayPal has since RETURNED it. A fixed window of the oldest fifty would
  // re-read the first fifty every Friday and never ask about the returned
  // one, while the run reported green.
  const asked = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'tok' });
    assert.equal(init?.method || 'GET', 'GET', 'a status check must never post');
    const batch = String(url).split('/').pop();
    asked.push(batch);
    const n = batch.slice(1);
    const returned = n === '51';
    return Response.json({
      batch_header: {
        payout_batch_id: batch, batch_status: 'SUCCESS',
        sender_batch_header: { sender_batch_id: `silo-${n}-1` },
      },
      items: [{
        payout_item: { sender_item_id: `silo-${n}-1` },
        transaction_status: returned ? 'RETURNED' : 'UNCLAIMED', payout_item_id: `I${n}`,
      }],
    });
  };
  const sends = Array.from({ length: 51 }, (_, i) => {
    const n = i + 1;
    return {
      id: `55555555-0000-4000-8000-${String(n).padStart(12, '0')}`,
      payout_id: PAYOUT, company_entity_id: COMPANY,
      request_id: `silo-${n}-1`, sender_batch_id: `silo-${n}-1`, provider_batch_id: `B${n}`,
      amount_cents: 1000, currency: 'USD', payout_email: 'rep@example.test',
      state: n === 51 ? 'sent' : 'unclaimed', environment: 'live', connection_fingerprint: 'fp',
      created_at: new Date(Date.parse('2026-01-01T00:00:00Z') + n * 60000).toISOString(),
    };
  });
  const { call } = build({ connection: LIVE_CONN, sends }, { fetchImpl });

  const first = await (await call({ phase: 'refresh' })).json();
  assert.equal(first.open, 50);
  // A full page is never the last one: the cursor must be handed back.
  assert.equal(first.done, false);
  assert.equal(first.after, sends[49].id);

  const second = await (await call({ phase: 'refresh', after: first.after })).json();
  assert.equal(second.open, 1);
  assert.equal(second.done, true);
  assert.equal(second.after, undefined);
  // The newer, returned attempt was actually asked about.
  assert.ok(asked.includes('B51'), 'the attempt behind the first page must be reconciled');
  assert.equal(second.changed, 1);
});

test('the runner walks the refresh cursor to the end and adds up what every page found', async () => {
  // The driver's own loop. Without it the function could page perfectly and
  // the run would still only ever read the first page.
  const seen = [];
  const pages = [
    { phase: 'refresh', done: false, after: SEND, open: 50, checked: 50, changed: 0, failed: 0, stuck: 0 },
    { phase: 'refresh', done: true, open: 2, checked: 1, changed: 1, failed: 1, stuck: 1 },
  ];
  const result = await runAffiliateAutopay({
    url: 'https://synthetic.supabase.co',
    getToken: async () => 'token',
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      seen.push(body);
      if (body.phase !== 'refresh') return Response.json({ done: true });
      return Response.json(pages.shift());
    },
  });
  const refreshCalls = seen.filter((c) => c.phase === 'refresh');
  assert.equal(refreshCalls.length, 2);
  assert.equal(refreshCalls[0].after, undefined);
  assert.equal(refreshCalls[1].after, SEND);
  // Summed across pages, not taken from the last one.
  assert.deepEqual(result.refresh, { open: 52, checked: 51, changed: 1, failed: 1, stuck: 1 });
});

test('the page and the database agree on which Friday a run is for', () => {
  // Mirrors the SQL: v_friday := v_today - ((extract(isodow from v_today) + 2) % 7)
  assert.equal(lastFriday('2026-12-04'), '2026-12-04');   // Friday: today
  assert.equal(lastFriday('2026-12-05'), '2026-12-04');   // Saturday
  assert.equal(lastFriday('2026-12-06'), '2026-12-04');   // Sunday
  assert.equal(lastFriday('2026-12-07'), '2026-12-04');   // Monday, the last catch-up day
  assert.equal(lastFriday('2026-12-03'), '2026-11-27');   // Thursday: the week just gone
  assert.equal(nextFriday('2026-12-03'), '2026-12-04');
  assert.equal(nextFriday('2026-12-04'), '2026-12-11');   // on a Friday, the next is a week away
  // Three days is the catch-up bound the run enforces, so Friday through
  // Monday reach back and Tuesday onward do not.
  for (const [day, back] of [['2026-12-04', 0], ['2026-12-05', 1], ['2026-12-06', 2], ['2026-12-07', 3]]) {
    assert.equal(Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${lastFriday(day)}T00:00:00Z`)) / 86400000), back);
  }
  for (const day of ['2026-12-08', '2026-12-09', '2026-12-10']) {
    assert.ok(Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${lastFriday(day)}T00:00:00Z`)) / 86400000) > 3);
  }
});
