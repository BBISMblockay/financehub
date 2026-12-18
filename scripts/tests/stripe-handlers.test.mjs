// The four Stripe Edge Function handlers, EXECUTED.
//
// Until this file, `deno check` was the only thing that had ever looked at
// them: about a thousand lines of orchestration, holding every gate, every
// idempotency claim and every ordering guarantee this feature has, and not one
// line of it run. The database suite proves the SQL these handlers call; this
// proves the calling. CLAUDE.md records why that distinction is not academic
// here -- a dead-zone reference shipped inside an orchestrator whose core had
// 91 passing assertions and whose five calling lines had none.
//
// Only Stripe and Supabase are synthetic. The code under test is the code that
// deploys, loaded from handler.ts and type-stripped.
//
// Mutations (each must make a specific assertion fail):
//   STRIPE_HANDLER_MUTATION=webhook-trusts-payload  (sync the event body, not a re-fetch)
//   STRIPE_HANDLER_MUTATION=webhook-swallows-failure (a handler failure answers 200)
//   STRIPE_HANDLER_MUTATION=connect-body-company    (company taken from the request body)
//   STRIPE_HANDLER_MUTATION=connect-note-after-sync (account id recorded after the mirror write)
//   STRIPE_HANDLER_MUTATION=connect-release-on-error (the claim is released when sync fails)
//   STRIPE_HANDLER_MUTATION=invoice-lines-after-create (lines validated after the draft exists)
//   STRIPE_HANDLER_MUTATION=invoice-failure-always-clean (a lost answer reads as "nothing created")
//   STRIPE_HANDLER_MUTATION=billing-seats-count-every-member (disabled accounts billed as seats)
//   STRIPE_HANDLER_MUTATION=billing-checkout-unserialized (checkout creation is check-then-act again)
//   STRIPE_HANDLER_MUTATION=invoice-customer-always-clean (a lost customer answer reads as "nothing created")
//   STRIPE_HANDLER_MUTATION=billing-resume-ignores-plan (an open session is resumed for any plan)
//   STRIPE_HANDLER_MUTATION=billing-note-unchecked      (a failed session record is ignored)
//   STRIPE_HANDLER_MUTATION=billing-replay-unread       (a replayed session is handed back as new)
//   STRIPE_HANDLER_MUTATION=billing-lookup-fails-open   (a failed session lookup reads as "gone")
//   STRIPE_HANDLER_MUTATION=invoice-trusts-stripe-id (a Stripe id from the body is acted on)
//   STRIPE_HANDLER_MUTATION=billing-body-price      (the price comes from the request)
// Added after the cycle-3 review:
//   STRIPE_HANDLER_MUTATION=webhook-lease-is-200    (a leased delivery is acknowledged)
//   STRIPE_HANDLER_MUTATION=webhook-ignores-finish  (a failed status write is not noticed)
//   STRIPE_HANDLER_MUTATION=connect-no-idempotency  (the create carries no key)
//   STRIPE_HANDLER_MUTATION=billing-trusts-mirror   (Stripe is not consulted)
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e.message); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e && e.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { fakeSupabase, fakeStripe, loadHandler } from './lib/stripe-handler-harness.mjs';
import * as routing from '../../supabase/functions/stripe-webhook/event-routing.mjs';
import * as lines from '../../supabase/functions/stripe-invoice/invoice-lines.mjs';
import * as subState from '../../supabase/functions/stripe-billing/subscription-state.mjs';

const mutation = process.env.STRIPE_HANDLER_MUTATION || '';
const MUTATIONS = {
  // The tempting shorthand for a seven-day trial, which restarts the clock at
  // checkout and hands a free week to anyone who waits out the first one.
  'billing-fresh-trial-days': (s) => s.replace(
    '      ...(trialEnd ? { trial_end: trialEnd } : {}),',
    '      trial_period_days: 7,'),
  // A trial end sent whatever Stripe will accept: inside 48 hours Stripe
  // refuses the session, so the person trying to pay cannot.
  'billing-trial-unbounded': (s) => s.replace(
    '  return at - Math.floor(Date.now() / 1000) >= MIN_TRIAL_SECONDS ? at : null;',
    '  return at;'),
  'webhook-trusts-payload': (s) => s.replace(
    'const invoice = await stripe.invoices.retrieve(route.objectId, opts);',
    'const invoice = event.data.object;'),
  'webhook-swallows-failure': (s) => s.replace(
    "    return reply({ error: message }, 500);", "    return reply({ error: message }, 200);"),
  'connect-body-company': (s) => s.replace(
    '  const company = profile.active_company_id;',
    '  const company = (await req.clone().json().catch(() => ({}))).company_entity_id ?? profile.active_company_id;'),
  'connect-note-after-sync': (s) => s.replace(
    `        await db.rpc('stripe_note_connect_setup_account', {
          p_company: company, p_account: account.id,
        });`, ''),
  'connect-release-on-error': (s) => s.replace(
    `      } else if (claim?.outcome === 'claimed') {`,
    `      } else if (claim?.outcome === 'claimed') {
        try {`).replace(
    `        await db.rpc('stripe_release_connect_setup', { p_company: company });
      } else {`,
    `        await db.rpc('stripe_release_connect_setup', { p_company: company });
        } catch (e) { await db.rpc('stripe_release_connect_setup', { p_company: company }); throw e; }
      } else {`),
  'invoice-lines-after-create': (s) => s.replace(
    '  const { lines } = normalizeInvoiceLines(body?.lines, currency);', '')
    .replace('  let invoice: Stripe.Invoice | null = null;',
      '  const { lines } = normalizeInvoiceLines(body?.lines, currency);\n  let invoice: Stripe.Invoice | null = null;'),
  'invoice-trusts-stripe-id': (s) => s.replace(
    "  const rowId = String(body?.invoice_id ?? '').trim();",
    "  if (body?.stripe_invoice_id) return String(body.stripe_invoice_id);\n  const rowId = String(body?.invoice_id ?? '').trim();"),
  'webhook-lease-is-200': (s) => s.replace(
    "    return reply({ received: false, leased: true }, 409);",
    "    return reply({ received: true, duplicate: true }, 200);"),
  'webhook-ignores-finish': (s) => s.replace(
    /    if \(finishErr\) \{\n      console\.error\('finish failed'[\s\S]*?\n    \}\n/,
    ''),
  'connect-no-idempotency': (s) => s.replace(
    /\}, \{\n          \/\/ The claim covers a crash AFTER Stripe answered[\s\S]*?idempotencyKey: `silo-connect-account-\$\{company\}`,\n        \}\);/,
    '});'),
  'billing-trusts-mirror': (s) => s.replace(
    /  if \(current\?\.stripe_customer_id\) \{\n    const remote = await stripe\.subscriptions\.list\([\s\S]*?\n  \}\n\n  const customer = await customerFor/,
    '  const customer = await customerFor'),
  'invoice-failure-always-clean': (s) => s.replace(
    "      invoice?.id ? 'failed' : createOutcome(e),", "      'failed',"),
  'billing-seats-count-every-member': (s) => s.replace(
    "      .eq('profiles.is_active', true);", "      ;"),
  'billing-checkout-unserialized': (s) => s.replace(
    '  const claim = await claimCheckout(company, userId);',
    "  const claim = { outcome: 'claimed', attempt_id: 'unserialized', stripe_session_id: '' } as any;"),
  'invoice-customer-always-clean': (s) => s.replace(
    "      customer?.id ? 'failed' : createOutcome(e),", "      'failed',"),
  'billing-resume-ignores-plan': (s) => s.replace(
    '      if (claim.plan_fingerprint === fingerprint) {', '      if (true) {'),
  'billing-note-unchecked': (s) => s.replace(
    '  if (noteErr || noted === false) {', '  if (false) {'),
  'billing-replay-unread': (s) => s.replace(
    "  if (session.status && session.status !== 'open') {", '  if (false) {'),
  'billing-lookup-fails-open': (s) => s.replace(
    /    const status = Number\(\(e as any\)\?\.statusCode[\s\S]*?Try again in a moment\.'\);\n/,
    '    return null;\n'),
  'billing-topups-first-page-only': (s) => s.replace(
    '    if (!list?.has_more) return { complete: true, scanned, paid };',
    '    return { complete: true, scanned, paid };'),
  'billing-body-price': (s) => s.replace(
    '    line_items: [{ price: plan.stripe_price_id, quantity }],',
    '    line_items: [{ price: body?.price_id ?? plan.stripe_price_id, quantity }],'),
};
assert.ok(mutation === '' || mutation in MUTATIONS, `Unknown handler mutation: ${mutation}`);
const mutate = mutation ? MUTATIONS[mutation] : undefined;
const only = (fn) => (mutation && !mutation.startsWith(fn.replace('stripe-', '')) ? undefined : mutate);

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

const USER = { id: '00000000-0000-0000-0000-0000000000aa', email: 'finance@baseballism.com' };
const COMPANY = '00000000-0000-0000-0000-0000000000c1';
const OTHER_COMPANY = '00000000-0000-0000-0000-0000000000c2';
const ACCOUNT = 'acct_connected_1';
const profileRow = { id: USER.id, active_company_id: COMPANY, is_active: true, email: USER.email, name: 'Fin' };

// ── stripe-webhook ──────────────────────────────────────────────────────────

const EVENT = {
  id: 'evt_1', type: 'invoice.paid', created: 1758278400, account: ACCOUNT,
  data: { object: { id: 'in_1', customer: 'cus_1', status: 'open', amount_paid: 0 } },
};

async function webhookFixture(over = {}) {
  const db = fakeSupabase({
    rpcs: {
      // `in`, not `??`: the case under test IS null, which `??` would replace
      // with the company and quietly assert nothing.
      stripe_resolve_event_company: 'resolve' in over ? over.resolve : COMPANY,
      stripe_record_webhook_event: 'record' in over ? over.record : 'claimed',
      stripe_finish_webhook_event: null,
      stripe_sync_invoice: 'row-1',
      stripe_sync_subscription: null,
      stripe_sync_billing_invoice: null,
      stripe_sync_connect_account: null,
      stripe_mark_connect_disconnected: null,
      stripe_sync_invoice_customer: 'cust-1',
      ...over.rpcs,
    },
  });
  const stripe = fakeStripe({
    // The signature check is the authentication, so the double honours the
    // secret: an event verifies against ONE of them, exactly as in production.
    'webhooks.constructEventAsync': ([, , secret]) => {
      const valid = over.validSecret ?? 'whsec_connect';
      if (secret !== valid) throw new Error('No signatures found matching the expected signature');
      return over.event ?? EVENT;
    },
    'invoices.retrieve': { ...(over.event ?? EVENT).data.object, status: 'paid', amount_paid: 125000 },
    'subscriptions.retrieve': { id: 'sub_1', status: 'active', customer: 'cus_1', items: { data: [] } },
    'accounts.retrieve': { id: ACCOUNT, charges_enabled: true, details_submitted: true },
    'customers.retrieve': { id: 'cus_1', name: 'Acme' },
    'checkout.sessions.retrieve': { id: 'cs_1', subscription: 'sub_1' },
    ...over.stripe,
  });
  const request = await loadHandler('stripe-webhook', {
    db, stripe, modules: routing, mutate: only('stripe-webhook'),
    config: { STRIPE_WEBHOOK_SECRET: 'whsec_platform', STRIPE_CONNECT_WEBHOOK_SECRET: 'whsec_connect' },
  });
  return { db, stripe, request };
}

await test('a forged signature is rejected before anything is read or recorded', async () => {
  const f = await webhookFixture({ validSecret: 'whsec_nobody-has-this' });
  const out = await f.request({ headers: { 'stripe-signature': 'forged' }, jwt: null });
  assert.equal(out.status, 400);
  assert.equal(f.db.calls.length, 0, 'a forged delivery must not even be logged');
});

await test('the endpoint is decided by which secret verifies, not by the payload', async () => {
  const connect = await webhookFixture({ validSecret: 'whsec_connect' });
  await connect.request({ headers: { 'stripe-signature': 't=1,v1=x' }, jwt: null });
  const connectRecord = connect.db.calls.find((c) => c.rpc === 'stripe_record_webhook_event');
  assert.equal(connectRecord.args.p_endpoint, 'connect');

  // The SAME event type, verified by the platform secret, is refused rather
  // than filed as SILO revenue -- it carries an account id.
  const platform = await webhookFixture({ validSecret: 'whsec_platform' });
  const out = await platform.request({ headers: { 'stripe-signature': 't=1,v1=x' }, jwt: null });
  const record = platform.db.calls.find((c) => c.rpc === 'stripe_record_webhook_event');
  assert.equal(record.args.p_endpoint, 'platform');
  const finish = platform.db.calls.find((c) => c.rpc === 'stripe_finish_webhook_event');
  assert.equal(finish.args.p_status, 'error');
  assert.match(finish.args.p_error, /connected account/);
  assert.equal(out.status, 200, 'a mis-routed event is not worth retrying');
});

await test('the mirror is written from a RE-FETCH, never from the event body', async () => {
  // Stripe does not order deliveries, so the event body can be older than the
  // current state. This is the assertion that the ordering guarantee is real.
  const f = await webhookFixture();
  await f.request({ headers: { 'stripe-signature': 't=1,v1=x' }, jwt: null });
  assert.ok(f.stripe.pathsCalled().includes('invoices.retrieve'), 'the object is re-fetched');
  const sync = f.db.calls.find((c) => c.rpc === 'stripe_sync_invoice');
  assert.equal(sync.args.p_payload.status, 'paid', 'the FETCHED state is stored');
  assert.equal(sync.args.p_payload.amount_paid, 125000);
  assert.equal(sync.args.p_account, ACCOUNT);
});

await test('the connected account is passed to Stripe, so the fetch is scoped to the tenant', async () => {
  const f = await webhookFixture();
  await f.request({ headers: { 'stripe-signature': 't=1,v1=x' }, jwt: null });
  const call = f.stripe.calls.find((c) => c.path === 'invoices.retrieve');
  // Field by field, not deepEqual: objects built inside the vm carry that
  // realm's Object.prototype, and assert/strict compares prototypes.
  assert.equal(call.args[1]?.stripeAccount, ACCOUNT,
    'without Stripe-Account this reads SILO\'s own account, not the tenant\'s');
});

await test('a duplicate delivery is answered 200 and syncs nothing', async () => {
  const f = await webhookFixture({ record: 'terminal' });
  const out = await f.request({ headers: { 'stripe-signature': 't=1,v1=x' }, jwt: null });
  assert.equal(out.status, 200);
  assert.equal(out.body.duplicate, true);
  assert.equal(f.stripe.pathsCalled().filter((p) => p !== 'webhooks.constructEventAsync').length, 0);
  assert.equal(f.db.calls.some((c) => c.rpc === 'stripe_sync_invoice'), false);
});

await test('a handler failure answers 500, so Stripe delivers it again', async () => {
  const f = await webhookFixture({ stripe: { 'invoices.retrieve': new Error('Stripe is down') } });
  const out = await f.request({ headers: { 'stripe-signature': 't=1,v1=x' }, jwt: null });
  assert.equal(out.status, 500, 'a 200 here is the bug that loses an invoice.paid for good');
  const finish = f.db.calls.find((c) => c.rpc === 'stripe_finish_webhook_event');
  assert.equal(finish.args.p_status, 'error', 'and the row is left reclaimable');
});

await test('a LEASED delivery gets a non-2xx, so Stripe comes back', async () => {
  // The case that loses an event: a handler failed AND its status write failed
  // in the same outage, leaving the row `received`. Stripe's prompt retry
  // arrives inside the ten-minute lease. Answering 200 ends the retries on an
  // event nothing has processed.
  const f = await webhookFixture({ record: 'leased' });
  const out = await f.request({ headers: { 'stripe-signature': 't=1,v1=x' }, jwt: null });
  assert.ok(out.status >= 400, `a lease must not be acknowledged (got ${out.status})`);
  assert.equal(f.db.calls.some((c) => c.rpc === 'stripe_sync_invoice'), false);
});

await test('a failed STATUS WRITE answers 500 even when the handler succeeded', async () => {
  // Without this the row stays `received` with no recorded outcome, Stripe is
  // told 200, and nothing can reclaim it for ten minutes.
  const f = await webhookFixture({
    rpcs: { stripe_finish_webhook_event: { data: null, error: { message: 'db unreachable' } } },
  });
  const out = await f.request({ headers: { 'stripe-signature': 't=1,v1=x' }, jwt: null });
  assert.equal(out.status, 500);
  assert.match(out.body.error, /status write failed/);
});

await test('an event nobody owns is recorded unresolved, not guessed at', async () => {
  const f = await webhookFixture({ resolve: null });
  const out = await f.request({ headers: { 'stripe-signature': 't=1,v1=x' }, jwt: null });
  assert.equal(out.status, 200);
  const finish = f.db.calls.find((c) => c.rpc === 'stripe_finish_webhook_event');
  assert.equal(finish.args.p_status, 'unresolved');
  assert.equal(f.db.calls.some((c) => c.rpc === 'stripe_sync_invoice'), false);
});

await test('a deauthorization clears capabilities without a synthetic sync', async () => {
  const f = await webhookFixture({
    event: { ...EVENT, type: 'account.application.deauthorized', data: { object: { id: ACCOUNT } } },
  });
  await f.request({ headers: { 'stripe-signature': 't=1,v1=x' }, jwt: null });
  assert.ok(f.db.calls.some((c) => c.rpc === 'stripe_mark_connect_disconnected'));
  assert.equal(f.db.calls.some((c) => c.rpc === 'stripe_sync_connect_account'), false,
    'syncing a stub would erase the real country, currency and business name');
});

// ── stripe-connect ──────────────────────────────────────────────────────────

async function connectFixture(over = {}) {
  const db = fakeSupabase({
    user: over.user === undefined ? USER : over.user,
    tables: {
      profiles: [{ ...profileRow, ...(over.profile ?? {}) }],
      entities: [{ id: COMPANY, title: 'Baseballism' }, { id: OTHER_COMPANY, title: 'Rival' }],
      stripe_connect_accounts: over.connected
        ? [{ company_entity_id: COMPANY, stripe_account_id: ACCOUNT, account_type: 'standard' }] : [],
    },
    gates: { is_owner_admin_of_active_company: over.ownerAdmin ?? true },
    rpcs: {
      stripe_claim_connect_setup: over.claim ?? [{ outcome: 'claimed', stripe_account_id: null }],
      stripe_note_connect_setup_account: null,
      stripe_release_connect_setup: null,
      stripe_sync_connect_account: null,
      ...over.rpcs,
    },
  });
  const stripe = fakeStripe({
    'accounts.create': { id: 'acct_new_1', type: 'standard', charges_enabled: false },
    'accounts.retrieve': { id: ACCOUNT, charges_enabled: true, payouts_enabled: true, details_submitted: true, requirements: {} },
    'accountLinks.create': { url: 'https://connect.stripe.test/setup/xyz' },
    ...over.stripe,
  });
  const request = await loadHandler('stripe-connect', { db, stripe, mutate: only('stripe-connect') });
  return { db, stripe, request };
}

await test('connect: no session is 401, and a non-owner-admin is 403 before Stripe', async () => {
  const anon = await connectFixture({ user: null });
  assert.equal((await anon.request({ body: { action: 'start' } })).status, 401);

  const admin = await connectFixture({ ownerAdmin: false });
  const out = await admin.request({ body: { action: 'start' } });
  assert.equal(out.status, 403);
  assert.equal(admin.stripe.calls.length, 0, 'a refused caller must not reach Stripe');
});

await test('connect: the gate is the database\'s answer about THIS user', async () => {
  const f = await connectFixture();
  await f.request({ body: { action: 'start' } });
  const gate = f.db.calls.find((c) => c.gate === 'is_owner_admin_of_active_company');
  assert.ok(gate, 'the gate must be asked, not assumed');
  assert.equal(gate.key, 'anon-key', 'asked with the anon key...');
  assert.equal(gate.authorization, 'Bearer good-jwt', '...carrying the caller\'s own token');
});

await test('connect: the company comes from the profile, never from the body', async () => {
  const f = await connectFixture();
  await f.request({ body: { action: 'start', company_entity_id: OTHER_COMPANY } });
  const claim = f.db.calls.find((c) => c.rpc === 'stripe_claim_connect_setup');
  assert.equal(claim.args.p_company, COMPANY,
    'a body-supplied company would attach a Stripe account to somebody else\'s tenant');
});

await test('connect: the account id is recorded BEFORE the mirror write', async () => {
  // This is what makes a crash in the next few milliseconds recoverable rather
  // than a second merchant account ten minutes later.
  const f = await connectFixture();
  const out = await f.request({ body: { action: 'start' } });
  assert.equal(out.status, 200);
  const order = f.db.calls.filter((c) => c.rpc).map((c) => c.rpc);
  const note = order.indexOf('stripe_note_connect_setup_account');
  const sync = order.indexOf('stripe_sync_connect_account');
  assert.ok(note >= 0 && sync >= 0, 'both must happen');
  assert.ok(note < sync, 'recording the account id after the mirror write closes nothing');
  assert.ok(order.indexOf('stripe_release_connect_setup') > sync, 'released only once mirrored');
});

await test('connect: the create carries a company-scoped idempotency key', async () => {
  // The claim covers a crash after Stripe answered. This covers the answer
  // never arriving: without the key, the stale claim is legitimately retaken
  // ten minutes later and opens a SECOND merchant identity in the client's
  // Stripe. Keyed on the company, not the attempt, so every attempt collapses
  // onto one account.
  const f = await connectFixture();
  await f.request({ body: { action: 'start' } });
  const create = f.stripe.calls.find((c) => c.path === 'accounts.create');
  assert.equal(create.args[1]?.idempotencyKey, `silo-connect-account-${COMPANY}`);
});

await test('connect: a second tab is refused, and creates nothing', async () => {
  const f = await connectFixture({ claim: [{ outcome: 'in_flight', stripe_account_id: null }] });
  const out = await f.request({ body: { action: 'start' } });
  assert.equal(out.status, 409);
  assert.match(out.body.error, /already in progress/);
  assert.equal(f.stripe.pathsCalled().includes('accounts.create'), false,
    'the whole point is that a second merchant account is never opened');
});

await test('connect: a crashed attempt is ADOPTED, not duplicated', async () => {
  const f = await connectFixture({
    claim: [{ outcome: 'adopt', stripe_account_id: 'acct_orphan_1' }],
    stripe: { 'accounts.retrieve': { id: 'acct_orphan_1', charges_enabled: false, requirements: {} } },
  });
  const out = await f.request({ body: { action: 'start' } });
  assert.equal(out.status, 200);
  assert.equal(f.stripe.pathsCalled().includes('accounts.create'), false);
  const sync = f.db.calls.find((c) => c.rpc === 'stripe_sync_connect_account');
  assert.equal(sync.args.p_payload.id, 'acct_orphan_1');
});

await test('connect: when the mirror write fails, the claim is KEPT', async () => {
  const f = await connectFixture({ rpcs: { stripe_sync_connect_account: { data: null, error: { message: 'db down' } } } });
  const out = await f.request({ body: { action: 'start' } });
  assert.equal(out.status, 502);
  assert.equal(f.db.calls.some((c) => c.rpc === 'stripe_release_connect_setup'), false,
    'releasing here lets the next attempt open a second Stripe account');
});

await test('connect: refresh reports what Stripe says, not what the mirror holds', async () => {
  const f = await connectFixture({ connected: true });
  const out = await f.request({ body: { action: 'refresh' } });
  assert.equal(out.body.charges_enabled, true);
  assert.ok(f.stripe.pathsCalled().includes('accounts.retrieve'));
});

// ── stripe-invoice ──────────────────────────────────────────────────────────

const GOOD_LINES = [{ description: 'Spring order', quantity: 10, unit_amount: '19.99' }];
const REQ_ID = '11111111-2222-4333-8444-555555555555';

async function invoiceFixture(over = {}) {
  const db = fakeSupabase({
    user: over.user === undefined ? USER : over.user,
    tables: {
      profiles: [{ ...profileRow, ...(over.profile ?? {}) }],
      stripe_connect_accounts: over.connected === false ? []
        : [{ company_entity_id: COMPANY, stripe_account_id: ACCOUNT, charges_enabled: true, details_submitted: true }],
      stripe_invoice_requests: over.invoiceRequests ?? [],
      stripe_invoices: over.invoices ?? [
        { id: 'row-1', company_entity_id: COMPANY, stripe_invoice_id: 'in_existing', request_id: null },
        { id: 'row-2', company_entity_id: OTHER_COMPANY, stripe_invoice_id: 'in_other', request_id: null },
      ],
    },
    gates: { stripe_invoice_authorized_company: over.canInvoice === false ? null : (over.authorizedCompany ?? COMPANY) },
    rpcs: {
      stripe_begin_invoice_request: over.claim ?? [{ already: false, status: 'pending', stripe_object_id: null }],
      stripe_complete_invoice_request: null,
      stripe_sync_invoice: 'row-9',
      stripe_sync_invoice_customer: 'cust-9',
      ...over.rpcs,
    },
  });
  const stripe = fakeStripe({
    'invoices.create': { id: 'in_new', status: 'draft', total: 199900 },
    'invoiceItems.create': { id: 'ii_1' },
    'invoices.retrieve': { id: 'in_new', status: 'draft', total: 199900, lines: { data: [] } },
    'invoices.sendInvoice': { id: 'in_existing', status: 'open', hosted_invoice_url: 'https://pay.test/x' },
    'invoices.voidInvoice': { id: 'in_existing', status: 'void' },
    'customers.create': { id: 'cus_new', name: 'Acme' },
    ...over.stripe,
  });
  const request = await loadHandler('stripe-invoice', { db, stripe, modules: lines, mutate: only('stripe-invoice') });
  return { db, stripe, request };
}

await test('invoice: a user without the gate is refused before Stripe', async () => {
  const f = await invoiceFixture({ canInvoice: false });
  const out = await f.request({ body: { action: 'create_invoice', request_id: REQ_ID, customer_id: 'cus_1', lines: GOOD_LINES } });
  assert.equal(out.status, 403);
  assert.equal(f.stripe.calls.length, 0);
});

await test('invoice: a company with no connected account gets 409, not a confusing Stripe error', async () => {
  const f = await invoiceFixture({ connected: false });
  const out = await f.request({ body: { action: 'create_invoice', request_id: REQ_ID, customer_id: 'cus_1', lines: GOOD_LINES } });
  assert.equal(out.status, 409);
  assert.equal(f.stripe.calls.length, 0);
});

await test('invoice: every line is validated BEFORE anything exists in Stripe', async () => {
  const f = await invoiceFixture();
  const out = await f.request({ body: {
    action: 'create_invoice', request_id: REQ_ID, customer_id: 'cus_1',
    lines: [...GOOD_LINES, { description: '', unit_amount: '5.00' }],
  } });
  assert.equal(out.status, 400);
  assert.match(out.body.error, /Line 2/);
  assert.equal(f.stripe.calls.length, 0,
    'a failure partway through leaves a half-built draft in the client\'s real Stripe');
});

await test('invoice: a missing request id is refused -- the ledger is not optional', async () => {
  const f = await invoiceFixture();
  const out = await f.request({ body: { action: 'create_invoice', customer_id: 'cus_1', lines: GOOD_LINES } });
  assert.equal(out.status, 400);
  assert.match(out.body.error, /request_id/);
  assert.equal(f.stripe.calls.length, 0);
});

await test('invoice: a create claims the ledger, then builds draft-then-items', async () => {
  const f = await invoiceFixture();
  const out = await f.request({ body: { action: 'create_invoice', request_id: REQ_ID, customer_id: 'cus_1', lines: GOOD_LINES } });
  assert.equal(out.status, 200);
  // The rail check (20261203050000) runs before any of this and is not part of
  // the ledger ordering, so it is excluded: what matters is that the key is
  // claimed before anything that writes.
  const order = f.db.calls.filter((c) => c.rpc && !['billing_source_for_company', 'stripe_invoice_authorized_company'].includes(c.rpc))
    .map((c) => c.rpc);
  assert.ok(order.indexOf('stripe_begin_invoice_request') === 0, 'the key is claimed before Stripe');
  const paths = f.stripe.pathsCalled();
  assert.ok(paths.indexOf('invoices.create') < paths.indexOf('invoiceItems.create'),
    'pending invoice items attach themselves to whatever invoice is created next');
  const item = f.stripe.calls.find((c) => c.path === 'invoiceItems.create');
  assert.equal(item.args[0].unit_amount, 1999, 'the amount is minor units, computed server-side');
  assert.equal(item.args[1].idempotencyKey, `silo-invoice-${REQ_ID}-line-0`);
  const complete = f.db.calls.find((c) => c.rpc === 'stripe_complete_invoice_request');
  assert.equal(complete.args.p_status, 'succeeded');
});

await test('invoice: a replayed request returns the FIRST invoice and creates nothing', async () => {
  const f = await invoiceFixture({
    claim: [{ already: true, status: 'succeeded', stripe_object_id: 'in_first' }],
    stripe: { 'invoices.retrieve': { id: 'in_first', status: 'open', lines: { data: [] } } },
  });
  const out = await f.request({ body: { action: 'create_invoice', request_id: REQ_ID, customer_id: 'cus_1', lines: GOOD_LINES } });
  assert.equal(out.status, 200);
  assert.equal(out.body.repeated, true);
  assert.equal(f.stripe.pathsCalled().includes('invoices.create'), false,
    'the lost-response retry must not bill the customer twice');
});

await test('invoice: expected workspace mismatch stops before any connected-account read or Stripe request', async () => {
  const f = await invoiceFixture({ profile: { active_company_id: OTHER_COMPANY }, authorizedCompany: COMPANY });
  const r = await f.request({ body: { action: 'beacon_draft_contract', expected_company_id: OTHER_COMPANY } });
  assert.equal(r.status, 409);
  assert.equal(f.stripe.calls.length, 0);
  assert.equal(f.db.calls.some(c => c.query === 'profiles' || c.query === 'stripe_connect_accounts'), false);
  const legacy = await f.request({ body: { action: 'beacon_draft_contract' } });
  assert.equal(legacy.body.company_entity_id, COMPANY);
});

await test('invoice: partial replay and receipt use actual Stripe totals and do not create another invoice', async () => {
  const f = await invoiceFixture({
    claim: [{ already: true, status: 'failed', stripe_object_id: 'in_partial' }],
    invoiceRequests: [{ request_id: REQ_ID, company_entity_id: COMPANY, stripe_account_id: ACCOUNT,
      action: 'create_invoice', created_by: USER.id, status: 'failed', stripe_object_id: 'in_partial' }],
    stripe: { 'invoices.retrieve': { id: 'in_partial', currency: 'usd', status: 'draft', total: 2599, lines: { data: [] } } },
  });
  for (const action of ['create_invoice', 'beacon_draft_receipt']) {
    const r = await f.request({ body: { action, request_id: REQ_ID, expected_company_id: COMPANY, customer_id: 'cus_1', lines: GOOD_LINES } });
    assert.equal(r.status, 200);
    assert.equal(r.body.partial, true);
    assert.equal(r.body.status, 'draft');
    assert.equal(r.body.total_cents, 2599);
    assert.equal(r.body.minor_per_major, 100);
    assert.equal(r.body.stripe_invoice_id, 'in_partial');
  }
  assert.equal(f.stripe.pathsCalled().includes('invoices.create'), false);
});

await test('invoice: an attempt still in flight is refused rather than duplicated', async () => {
  const f = await invoiceFixture({ claim: [{ already: true, status: 'pending', stripe_object_id: null }] });
  const out = await f.request({ body: { action: 'create_invoice', request_id: REQ_ID, customer_id: 'cus_1', lines: GOOD_LINES } });
  assert.equal(out.status, 400);
  assert.match(out.body.error, /already being created/);
  assert.equal(f.stripe.pathsCalled().includes('invoices.create'), false);
});

await test('invoice: a half-built draft is still mirrored, never left invisible', async () => {
  const f = await invoiceFixture({ stripe: { 'invoiceItems.create': new Error('card_error') } });
  const out = await f.request({ body: { action: 'create_invoice', request_id: REQ_ID, customer_id: 'cus_1', lines: GOOD_LINES } });
  assert.equal(out.status, 502);
  const complete = f.db.calls.find((c) => c.rpc === 'stripe_complete_invoice_request');
  assert.equal(complete.args.p_status, 'failed');
  assert.equal(complete.args.p_object_id, 'in_new');
  assert.ok(f.db.calls.some((c) => c.rpc === 'stripe_sync_invoice'),
    'it exists in the client\'s Stripe either way -- an orphan nobody can see is one nobody can void');
});

await test('invoice: a lost CUSTOMER answer keeps its key too', async () => {
  // The sibling of the invoice case, and it was missed when that one was
  // fixed. `customers.create` can commit and lose its answer; recorded as a
  // plain failure, the next submission mints a new request id, hence a new
  // `silo-customer-<id>` key, hence a second customer for the same person --
  // splitting their invoice history between two records.
  const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  const f = await invoiceFixture({ stripe: { 'customers.create': lost } });
  const out = await f.request({ body: { action: 'create_customer', request_id: REQ_ID, name: 'Acme' } });
  assert.equal(out.status, 502);
  const complete = f.db.calls.find((c) => c.rpc === 'stripe_complete_invoice_request');
  assert.equal(complete.args.p_status, 'ambiguous');

  // And a definite refusal stays reclaimable, or the person is stranded behind
  // a key that can never succeed.
  const g = await invoiceFixture({
    stripe: { 'customers.create': Object.assign(new Error('bad email'), { statusCode: 400 }) },
  });
  await g.request({ body: { action: 'create_customer', request_id: REQ_ID, name: 'Acme' } });
  assert.equal(
    g.db.calls.find((c) => c.rpc === 'stripe_complete_invoice_request').args.p_status, 'failed');
});

await test('invoice: a lost answer keeps its key so Stripe can collapse the retry', async () => {
  // `invoices.create` failing does not mean nothing was created. A timeout, a
  // reset or a 5xx can all land after Stripe committed, and recording that as
  // a plain `failed` told the browser nothing existed -- so it minted a fresh
  // request id, hence a fresh Stripe idempotency key, hence A SECOND REAL
  // DRAFT for the client's customer. This is the exact retry the ledger exists
  // for: the person reloads because the screen went blank.
  const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  const f = await invoiceFixture({ stripe: { 'invoices.create': lost } });
  const out = await f.request({ body: { action: 'create_invoice', request_id: REQ_ID, customer_id: 'cus_1', lines: GOOD_LINES } });
  assert.equal(out.status, 502);
  const complete = f.db.calls.find((c) => c.rpc === 'stripe_complete_invoice_request');
  assert.equal(complete.args.p_status, 'ambiguous');
  assert.equal(complete.args.p_object_id, null);
  // (What the browser then DOES with 'ambiguous' is pinned in
  // stripe-edge-logic.test.mjs, which loads v2/invoice-request.js.)
});

await test('invoice: a rejected request is re-claimable, since nothing was created', async () => {
  // The other half of the same decision. A 4xx reached Stripe and was refused,
  // so a clean restart is correct -- treating every failure as ambiguous would
  // strand people behind a key that can never succeed.
  const rejected = Object.assign(new Error('No such customer'), { statusCode: 400 });
  const f = await invoiceFixture({ stripe: { 'invoices.create': rejected } });
  await f.request({ body: { action: 'create_invoice', request_id: REQ_ID, customer_id: 'cus_1', lines: GOOD_LINES } });
  const complete = f.db.calls.find((c) => c.rpc === 'stripe_complete_invoice_request');
  assert.equal(complete.args.p_status, 'failed');
});

await test('invoice: an action names a SILO row, never a Stripe id from the body', async () => {
  const f = await invoiceFixture();
  // The body carries BOTH a legitimate row id and a Stripe id for somebody
  // else's invoice. Only the row is consulted -- `in_xxx` ids appear in
  // customers' emails, so accepting one would make voiding an invoice a matter
  // of knowing its id.
  const out = await f.request({ body: {
    action: 'send', invoice_id: 'row-1', stripe_invoice_id: 'in_someone_elses',
  } });
  assert.equal(out.status, 200);
  assert.equal(f.stripe.calls.find((c) => c.path === 'invoices.sendInvoice').args[0], 'in_existing',
    'the Stripe id is read from the row, never taken from the request');

  // Another company's row is not this caller's to send, and `in_xxx` ids appear
  // in customers' emails.
  const other = await invoiceFixture();
  const denied = await other.request({ body: { action: 'send', invoice_id: 'row-2' } });
  assert.equal(denied.status, 400);
  assert.match(denied.body.error, /No such invoice/);
  assert.equal(other.stripe.calls.length, 0);
});

// ── stripe-billing ──────────────────────────────────────────────────────────

// The three claim RPCs, backed by one shared object so two fixtures can model
// two concurrent requests hitting the same row -- which is the only way to
// test a race at this level.
function checkoutClaims(opts = {}) {
  const rows = new Map();
  let n = 0;
  const api = {
    stripe_claim_checkout: ({ p_company }) => {
      const cur = rows.get(p_company);
      if (!cur) {
        const attempt_id = `att-${++n}`;
        rows.set(p_company, { attempt_id, session: null, fingerprint: null, at: Date.now() });
        return [{ outcome: 'claimed', attempt_id, stripe_session_id: null, plan_fingerprint: null }];
      }
      if (cur.session) {
        return [{
          outcome: 'existing', attempt_id: cur.attempt_id,
          stripe_session_id: cur.session, plan_fingerprint: cur.fingerprint,
        }];
      }
      if (cur.stale) {
        // A takeover KEEPS the attempt id: the dead attempt may have made a
        // session Stripe will replay under that same key.
        cur.stale = false;
        return [{
          outcome: 'takeover', attempt_id: cur.attempt_id,
          stripe_session_id: null, plan_fingerprint: null,
        }];
      }
      return [{ outcome: 'in_flight', attempt_id: null, stripe_session_id: null, plan_fingerprint: null }];
    },
    stripe_note_checkout_session: ({ p_company, p_attempt, p_session, p_fingerprint }) => {
      if (opts.noteFails) return false;
      const cur = rows.get(p_company);
      if (!cur || cur.attempt_id !== p_attempt) return false;
      cur.session = p_session;
      cur.fingerprint = p_fingerprint;
      return true;
    },
    stripe_rotate_checkout_attempt: ({ p_company, p_attempt }) => {
      const cur = rows.get(p_company);
      if (!cur || cur.attempt_id !== p_attempt) return null;
      cur.attempt_id = `att-${++n}`;
      cur.session = null;
      cur.fingerprint = null;
      return cur.attempt_id;
    },
    stripe_release_checkout: ({ p_company, p_session }) => {
      const cur = rows.get(p_company);
      if (cur && cur.session === p_session) rows.delete(p_company);
      return null;
    },
  };
  api._rows = rows;
  return api;
}

// The three RPCs only -- `_rows` is test scaffolding, not a stub.
const claimRpcs = (c) => ({
  stripe_claim_checkout: c.stripe_claim_checkout,
  stripe_note_checkout_session: c.stripe_note_checkout_session,
  stripe_rotate_checkout_attempt: c.stripe_rotate_checkout_attempt,
  stripe_release_checkout: c.stripe_release_checkout,
});

async function billingFixture(over = {}) {
  const db = fakeSupabase({
    user: over.user === undefined ? USER : over.user,
    tables: {
      profiles: [{ ...profileRow, ...(over.profile ?? {}) }],
      entities: [{ id: COMPANY, title: 'Baseballism' }],
      billing_plans: over.plans ?? [{ plan_key: 'growth', stripe_price_id: 'price_growth', seat_based: over.seatBased ?? false, is_active: true }],
      billing_subscriptions: over.subscription ? [{ company_entity_id: COMPANY, ...over.subscription }] : [],
      // `profiles.is_active` as a key models PostgREST's embedded filter
      // (`profiles!inner(is_active)` + eq on `profiles.is_active`), which is
      // how the seat count excludes members who cannot sign in.
      entity_memberships: [
        ...Array.from({ length: over.members ?? 3 }, (_, i) => (
          { entity_id: COMPANY, user_id: `u${i}`, 'profiles.is_active': true })),
        ...Array.from({ length: over.inactiveMembers ?? 0 }, (_, i) => (
          { entity_id: COMPANY, user_id: `x${i}`, 'profiles.is_active': false })),
      ],
    },
    gates: { is_owner_admin_of_active_company: over.ownerAdmin ?? true },
    rpcs: {
      stripe_begin_checkout: null, stripe_sync_subscription: null, stripe_sync_billing_invoice: null,
      // The pay gate's trial end. Null = exempt, or the window has passed.
      billing_trial_end_for_checkout: over.trialEnd ?? null,
      ...claimRpcs(over.claims ?? checkoutClaims()),
      ...over.rpcs,
    },
  });
  const stripe = fakeStripe({
    'customers.create': { id: 'cus_platform_1' },
    'checkout.sessions.create': { id: 'cs_1', url: 'https://checkout.stripe.test/c/pay/cs_1' },
    'billingPortal.sessions.create': { url: 'https://billing.stripe.test/p/session/x' },
    ...over.stripe,
  });
  const request = await loadHandler('stripe-billing', { db, stripe, modules: subState, mutate: only('stripe-billing') });
  return { db, stripe, request };
}

await test('billing: only an owner-admin may change the subscription', async () => {
  const f = await billingFixture({ ownerAdmin: false });
  const out = await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 403);
  assert.equal(f.stripe.calls.length, 0);
});

await test('billing: checkout hands Stripe the company\'s own trial end, not a fresh seven days', async () => {
  // Day 3 of 7: the subscription must still bill on day 7.
  const ends = new Date(Date.now() + 4 * 86400_000).toISOString();
  const f = await billingFixture({ trialEnd: ends });
  await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  const create = f.stripe.calls.find((c) => c.path === 'checkout.sessions.create');
  assert.equal(create.args[0].subscription_data.trial_end,
    Math.floor(new Date(ends).getTime() / 1000),
    'the absolute trial end was not passed through');
  assert.equal(create.args[0].subscription_data.trial_period_days, undefined,
    'a fresh seven-day trial would restart the clock');
});

await test('billing: the last two days of a trial check out with no trial at all', async () => {
  // Stripe refuses a trial_end under 48 hours away; a refused checkout at the
  // moment someone is paying is the worse failure.
  const f = await billingFixture({ trialEnd: new Date(Date.now() + 3600_000).toISOString() });
  await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  const create = f.stripe.calls.find((c) => c.path === 'checkout.sessions.create');
  assert.equal('trial_end' in create.args[0].subscription_data, false,
    'a trial Stripe would refuse was sent anyway');
});

await test('billing: an exempt company is charged immediately', async () => {
  const f = await billingFixture({ trialEnd: null });
  await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  const create = f.stripe.calls.find((c) => c.path === 'checkout.sessions.create');
  assert.equal('trial_end' in create.args[0].subscription_data, false);
});

await test('billing: seats count ACTIVE members, not membership rows', async () => {
  // Deactivation does not remove memberships -- that is deliberate, and it is
  // why counting membership rows bills the tenant for people who cannot sign
  // in. Three active and four disabled must be three seats.
  const f = await billingFixture({ seatBased: true, members: 3, inactiveMembers: 4 });
  const out = await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 200);
  const seats = f.stripe.calls.find((c) => c.path === 'checkout.sessions.create').args[0]
    .line_items[0].quantity;
  assert.equal(seats, 3, 'a disabled account is not a seat');
  const seatQuery = f.db.calls.find((c) => c.query === 'entity_memberships');
  assert.ok(seatQuery.filters.some(([, col, val]) => col === 'profiles.is_active' && val === true),
    'the count must be scoped in the QUERY -- filtering after the fact would still bill the row');
});

await test('billing: two concurrent requests create exactly one Checkout session', async () => {
  // A genuine interleave, not two sequential calls: request A is held INSIDE
  // checkout.sessions.create -- it has claimed but not yet recorded a session,
  // which is exactly the window the old check-then-act code left open -- and
  // request B runs while it is there. Both got past the subscription
  // preflight; that is the premise, not the bug. Two completed sessions would
  // be two live subscriptions and two charges against one tenant.
  const claims = checkoutClaims();
  let release;
  const held = new Promise((r) => { release = r; });

  const a = await billingFixture({
    claims,
    stripe: {
      'checkout.sessions.create': async () => {
        await held;
        return { id: 'cs_1', url: 'https://checkout.stripe.test/c/pay/cs_1' };
      },
    },
  });
  const b = await billingFixture({ claims });

  const inFlight = a.request({ body: { action: 'checkout', plan_key: 'growth' } });
  const second = await b.request({ body: { action: 'checkout', plan_key: 'growth' } });

  assert.equal(second.status, 502);
  assert.match(second.body.error, /already being started/);
  assert.equal(b.stripe.pathsCalled().includes('checkout.sessions.create'), false,
    'the loser of the race must not reach Stripe at all');

  release();
  const first = await inFlight;
  assert.equal(first.status, 200, 'the request that holds the claim still completes');
  assert.equal(a.stripe.pathsCalled().filter((p) => p === 'checkout.sessions.create').length, 1);
});

await test('billing: the Stripe key is scoped to the attempt, never to the company', async () => {
  const f = await billingFixture();
  await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  const create = f.stripe.calls.find((c) => c.path === 'checkout.sessions.create');
  const key = create.args[1]?.idempotencyKey;
  assert.match(key, /^silo-checkout-att-/,
    'a company-scoped key would replay the first, long-expired session forever');
  const noted = f.db.calls.find((c) => c.rpc === 'stripe_note_checkout_session');
  assert.ok(noted, 'the session id is recorded before the URL is handed back');
});

await test('billing: an attempt still open hands back the SAME session', async () => {
  const claims = checkoutClaims();
  const a = await billingFixture({ claims });
  const first = await a.request({ body: { action: 'checkout', plan_key: 'growth' } });

  const b = await billingFixture({
    claims,
    stripe: { 'checkout.sessions.retrieve': { id: 'cs_1', status: 'open', url: first.body.url } },
  });
  const again = await b.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(again.status, 200);
  assert.equal(again.body.url, first.body.url);
  assert.equal(again.body.resumed, true);
  assert.equal(b.stripe.pathsCalled().includes('checkout.sessions.create'), false,
    'resuming an open session is not creating a second one');
});

await test('billing: a takeover replays the dead attempt\'s key, never a new one', async () => {
  // The crash this exists for: Stripe created a session and the answer was
  // lost before it could be recorded. Ten minutes later the claim is taken
  // over -- and it MUST reuse the dead attempt's id, because the Stripe
  // idempotency key is derived from it. A fresh id is a fresh key, and a fresh
  // key opens a second payable session.
  const claims = checkoutClaims();
  const a = await billingFixture({ claims });
  claims.stripe_claim_checkout({ p_company: COMPANY });          // the dead attempt
  const dead = claims._rows.get(COMPANY).attempt_id;
  claims._rows.get(COMPANY).stale = true;                        // ten minutes pass

  const out = await a.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 200);
  const create = a.stripe.calls.find((c) => c.path === 'checkout.sessions.create');
  assert.equal(create.args[1].idempotencyKey, `silo-checkout-${dead}`,
    'the takeover must replay the dead attempt\'s key so Stripe returns ITS session');
});

await test('billing: a replayed session that is dead rotates; one that is paid refuses', async () => {
  // What comes back under a replayed key has to be READ. A freshly created
  // session is always open, so anything else is Stripe handing back an earlier
  // response -- expired means that attempt really is dead and a new one is now
  // safe; complete means the customer already paid and a second session would
  // charge them twice.
  const claims = checkoutClaims();
  const expired = await billingFixture({
    claims,
    stripe: {
      'checkout.sessions.create': (args, calls) =>
        calls.filter((c) => c.path === 'checkout.sessions.create').length === 1
          ? { id: 'cs_old', status: 'expired', url: 'https://dead' }
          : { id: 'cs_fresh', status: 'open', url: 'https://live' },
    },
  });
  claims.stripe_claim_checkout({ p_company: COMPANY });
  claims._rows.get(COMPANY).stale = true;
  const out = await expired.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 200);
  assert.equal(out.body.url, 'https://live', 'a dead replay must not be handed to the customer');
  assert.ok(expired.db.calls.some((c) => c.rpc === 'stripe_rotate_checkout_attempt'));

  const paid = checkoutClaims();
  const f = await billingFixture({
    claims: paid,
    stripe: { 'checkout.sessions.create': { id: 'cs_paid', status: 'complete' } },
  });
  paid.stripe_claim_checkout({ p_company: COMPANY });
  paid._rows.get(COMPANY).stale = true;
  const refused = await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(refused.status, 502);
  assert.match(refused.body.error, /already completed/);
});

await test('billing: a session that cannot be recorded is not handed out', async () => {
  // Returning the URL anyway leaves a payable session nothing here knows
  // about, which is how a lost write becomes a subscription SILO cannot see.
  const f = await billingFixture({ claims: checkoutClaims({ noteFails: true }) });
  const out = await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 502);
  assert.match(out.body.error, /could not record it/);
  assert.equal(out.body.url, undefined);
});

await test('billing: a different plan is never resumed on the old plan\'s session', async () => {
  // Start Growth, back out, choose Scale. Handing back the Growth URL while
  // this response says Scale charges for a plan nobody picked.
  const claims = checkoutClaims();
  const a = await billingFixture({ claims });
  await a.request({ body: { action: 'checkout', plan_key: 'growth' } });

  const b = await billingFixture({
    claims,
    plans: [
      { plan_key: 'growth', stripe_price_id: 'price_growth', seat_based: false, is_active: true },
      { plan_key: 'scale', stripe_price_id: 'price_scale', seat_based: false, is_active: true },
    ],
    stripe: {
      'checkout.sessions.retrieve': { id: 'cs_1', status: 'open', url: 'https://growth-url' },
      'checkout.sessions.expire': { id: 'cs_1', status: 'expired' },
      'checkout.sessions.create': { id: 'cs_2', url: 'https://scale-url' },
    },
  });
  const out = await b.request({ body: { action: 'checkout', plan_key: 'scale' } });
  assert.equal(out.status, 200);
  assert.equal(out.body.plan_key, 'scale');
  assert.equal(out.body.url, 'https://scale-url', 'the URL must match the plan the answer names');
  assert.equal(out.body.resumed, undefined);
  assert.ok(b.stripe.pathsCalled().includes('checkout.sessions.expire'),
    'the abandoned Growth session must be cancelled -- an open URL is still payable');
  const create = b.stripe.calls.find((c) => c.path === 'checkout.sessions.create');
  assert.match(create.args[1].idempotencyKey, /^silo-checkout-att-2$/,
    'a different plan is a different attempt, so it needs its own key');
});

await test('billing: if the old session cannot be cancelled, the new one is refused', async () => {
  // Two payable URLs in one person's hands is the same double subscription by
  // another route, so this fails closed rather than creating the second.
  const claims = checkoutClaims();
  const a = await billingFixture({ claims });
  await a.request({ body: { action: 'checkout', plan_key: 'growth' } });

  const b = await billingFixture({
    claims,
    plans: [
      { plan_key: 'growth', stripe_price_id: 'price_growth', seat_based: false, is_active: true },
      { plan_key: 'scale', stripe_price_id: 'price_scale', seat_based: false, is_active: true },
    ],
    stripe: {
      'checkout.sessions.retrieve': { id: 'cs_1', status: 'open', url: 'https://growth-url' },
      'checkout.sessions.expire': new Error('stripe unavailable'),
    },
  });
  const out = await b.request({ body: { action: 'checkout', plan_key: 'scale' } });
  assert.equal(out.status, 502);
  assert.match(out.body.error, /could not be cancelled/);
  assert.equal(b.stripe.pathsCalled().includes('checkout.sessions.create'), false);
});

await test('billing: a failed session lookup refuses -- it never reads as "gone"', async () => {
  // The fail-open this replaced: every error returned null, the caller read
  // null as expired, released the claim and created a second session. A blip,
  // a 429 or a Stripe 5xx would therefore hand out a second payable URL beside
  // one that is still open and still payable.
  for (const err of [
    Object.assign(new Error('gateway'), { statusCode: 503 }),
    Object.assign(new Error('rate limited'), { statusCode: 429 }),
    Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
  ]) {
    const claims = checkoutClaims();
    const a = await billingFixture({ claims });
    await a.request({ body: { action: 'checkout', plan_key: 'growth' } });

    const b = await billingFixture({
      claims, stripe: { 'checkout.sessions.retrieve': err },
    });
    const out = await b.request({ body: { action: 'checkout', plan_key: 'growth' } });
    assert.equal(out.status, 502, `${err.statusCode ?? err.code} must refuse`);
    assert.match(out.body.error, /could not check the checkout/);
    assert.equal(b.stripe.pathsCalled().includes('checkout.sessions.create'), false,
      'a lookup that failed is not evidence the old session is dead');
    assert.equal(b.db.calls.some((c) => c.rpc === 'stripe_release_checkout'), false,
      'and the claim must survive, or the next caller races the same way');
  }
});

await test('billing: a session Stripe definitively does not have IS gone', async () => {
  // The other half. A 404 is an answer, not a failure -- refusing on it would
  // block the company behind a session that cannot exist.
  const claims = checkoutClaims();
  const a = await billingFixture({ claims });
  await a.request({ body: { action: 'checkout', plan_key: 'growth' } });

  const b = await billingFixture({
    claims,
    stripe: {
      'checkout.sessions.retrieve': Object.assign(new Error('No such checkout.session'),
        { statusCode: 404, code: 'resource_missing' }),
      'checkout.sessions.create': { id: 'cs_2', url: 'https://fresh' },
    },
  });
  const out = await b.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 200);
  assert.equal(out.body.url, 'https://fresh');
});

await test('billing: a completed attempt is refused, not repeated', async () => {
  const claims = checkoutClaims();
  const a = await billingFixture({ claims });
  await a.request({ body: { action: 'checkout', plan_key: 'growth' } });

  const b = await billingFixture({
    claims, stripe: { 'checkout.sessions.retrieve': { id: 'cs_1', status: 'complete' } },
  });
  const out = await b.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 502);
  assert.match(out.body.error, /already been completed/);
  assert.equal(b.stripe.pathsCalled().includes('checkout.sessions.create'), false);
});

await test('billing: an expired attempt releases and starts a genuinely new one', async () => {
  const claims = checkoutClaims();
  const a = await billingFixture({ claims });
  await a.request({ body: { action: 'checkout', plan_key: 'growth' } });

  const b = await billingFixture({
    claims, stripe: { 'checkout.sessions.retrieve': { id: 'cs_1', status: 'expired' } },
  });
  const out = await b.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 200);
  assert.ok(b.db.calls.some((c) => c.rpc === 'stripe_release_checkout'),
    'the dead attempt is released, or the company is blocked forever');
  const create = b.stripe.calls.find((c) => c.path === 'checkout.sessions.create');
  assert.equal(create.args[1].idempotencyKey, 'silo-checkout-att-2',
    'a new attempt takes a new key -- replaying the expired one returns a dead URL');
});

await test('billing: a claim that cannot be recorded fails closed', async () => {
  // Failing open here restores the exact race the claim exists to close.
  const f = await billingFixture({
    rpcs: { stripe_claim_checkout: { data: null, error: { message: 'connection lost' } } },
  });
  const out = await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 502);
  assert.equal(f.stripe.pathsCalled().includes('checkout.sessions.create'), false);
});

await test('billing: a live subscriber cannot open a second Checkout', async () => {
  for (const status of ['active', 'trialing', 'past_due', 'unpaid']) {
    const f = await billingFixture({ subscription: { status, plan_key: 'growth', stripe_customer_id: 'cus_1' } });
    const out = await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
    assert.equal(out.status, 502, `${status} must be refused`);
    assert.match(out.body.error, /billing portal/i);
    assert.equal(f.stripe.pathsCalled().includes('checkout.sessions.create'), false,
      `${status}: a second subscription would bill the tenant twice`);
  }
});

await test('billing: a stale mirror does not permit a second subscription', async () => {
  // The first Checkout completed at Stripe, its webhook has not landed, the
  // redirect was lost, and the local row is still the `incomplete` placeholder.
  // Trusting the mirror here offers Subscribe again and bills twice.
  const f = await billingFixture({
    subscription: { status: 'incomplete', stripe_customer_id: 'cus_1' },
    stripe: { 'subscriptions.list': { data: [{ id: 'sub_live', status: 'active' }] } },
  });
  const out = await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 502);
  assert.match(out.body.error, /already has a live subscription at Stripe/);
  assert.equal(f.stripe.pathsCalled().includes('checkout.sessions.create'), false,
    'Stripe is the record; the mirror is a cache, and this is the read where believing it costs money');
  assert.ok(f.db.calls.some((c) => c.rpc === 'stripe_sync_subscription'),
    'and the mirror is reconciled while we are here, so the page stops offering it too');
});

await test('billing: with the customer known and Stripe clear, Checkout proceeds', async () => {
  const f = await billingFixture({
    subscription: { status: 'canceled', stripe_customer_id: 'cus_1' },
    stripe: { 'subscriptions.list': { data: [{ id: 'sub_old', status: 'canceled' }] } },
  });
  const out = await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 200);
  assert.ok(f.stripe.pathsCalled().includes('subscriptions.list'), 'Stripe was asked');
});

await test('billing: a cancelled subscriber may subscribe again', async () => {
  const f = await billingFixture({
    subscription: { status: 'canceled', plan_key: 'growth', stripe_customer_id: 'cus_1' },
    stripe: { 'subscriptions.list': { data: [] } },
  });
  const out = await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 200);
  assert.ok(out.body.url.startsWith('https://checkout.stripe.test/'));
  assert.equal(f.stripe.pathsCalled().includes('customers.create'), false,
    'the existing Stripe customer is reused, not duplicated');
});

await test('billing: the price comes from billing_plans, never from the request', async () => {
  const f = await billingFixture();
  await f.request({ body: { action: 'checkout', plan_key: 'growth', price_id: 'price_one_cent' } });
  const session = f.stripe.calls.find((c) => c.path === 'checkout.sessions.create');
  assert.equal(session.args[0].line_items[0].price, 'price_growth',
    'a client-supplied price is a client-chosen price');
});

await test('billing: seats are MEASURED from memberships, not asked for', async () => {
  const f = await billingFixture({ seatBased: true, members: 7 });
  await f.request({ body: { action: 'checkout', plan_key: 'growth', quantity: 1 } });
  const session = f.stripe.calls.find((c) => c.path === 'checkout.sessions.create');
  assert.equal(session.args[0].line_items[0].quantity, 7,
    'otherwise a company buys one seat and invites thirty');
});

await test('billing: the customer is recorded before the browser leaves for Stripe', async () => {
  const f = await billingFixture();
  await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  const order = [
    ...f.db.calls.filter((c) => c.rpc === 'stripe_begin_checkout').map(() => 'record'),
    ...f.stripe.calls.filter((c) => c.path === 'checkout.sessions.create').map(() => 'session'),
  ];
  assert.deepEqual(order, ['record', 'session'],
    'the subscription webhook is attributed by that customer id and can arrive first');
});

await test('billing: an unknown or inactive plan is refused', async () => {
  const f = await billingFixture();
  const out = await f.request({ body: { action: 'checkout', plan_key: 'enterprise-unlimited' } });
  assert.equal(out.status, 502);
  assert.match(out.body.error, /not available/);
  assert.equal(f.stripe.calls.length, 0);
});


// ── AI credit grants and top-ups ────────────────────────────────────────────
const PLATFORM_INVOICE_EVENT = {
  id: 'evt_inv', type: 'invoice.paid', created: 1758278400,
  data: { object: { id: 'in_plat', customer: 'cus_platform_1', status: 'open' } },
};
const TOPUP_EVENT = {
  id: 'evt_topup', type: 'checkout.session.completed', created: 1758278400,
  data: { object: { id: 'cs_topup', customer: 'cus_platform_1' } },
};
const paidTopup = {
  id: 'cs_topup', mode: 'payment', payment_status: 'paid', customer: 'cus_platform_1', payment_intent: 'pi_1',
  metadata: { silo_purpose: 'ai_credit_topup', silo_company_entity_id: COMPANY, silo_credit_pack: 'p50' },
};
const platformHook = (event, over = {}) => webhookFixture({
  validSecret: 'whsec_platform', event,
  rpcs: { ai_credit_grant_purchase: { granted: true }, ai_credit_grant_included: { granted: true }, ...over.rpcs },
  stripe: over.stripe,
});
const sig = { headers: { 'stripe-signature': 't=1,v1=x' }, jwt: null };

await test('credit: a paid top-up is granted from the RE-FETCHED session, for the resolved company', async () => {
  const f = await platformHook(TOPUP_EVENT, { stripe: { 'checkout.sessions.retrieve': paidTopup } });
  const out = await f.request(sig);
  assert.equal(out.status, 200);
  const grant = f.db.calls.find((c) => c.rpc === 'ai_credit_grant_purchase');
  assert.equal(grant.args.p_company, COMPANY);
  assert.equal(grant.args.p_session.payment_intent, 'pi_1');
  assert.equal(f.db.calls.some((c) => c.rpc === 'stripe_release_checkout'), false, 'a top-up is not a subscription checkout');
  assert.equal(f.stripe.pathsCalled().includes('subscriptions.retrieve'), false);
});

await test('credit: an unpaid top-up (delayed payment) grants nothing yet', async () => {
  const f = await platformHook(TOPUP_EVENT, { stripe: { 'checkout.sessions.retrieve': { ...paidTopup, payment_status: 'unpaid' } } });
  await f.request(sig);
  assert.equal(f.db.calls.some((c) => c.rpc === 'ai_credit_grant_purchase'), false);
});

await test('credit: async_payment_succeeded is routed to the same grant', async () => {
  const f = await platformHook({ ...TOPUP_EVENT, id: 'evt_async', type: 'checkout.session.async_payment_succeeded' },
    { stripe: { 'checkout.sessions.retrieve': paidTopup } });
  await f.request(sig);
  assert.ok(f.db.calls.some((c) => c.rpc === 'ai_credit_grant_purchase'));
});

await test('credit: a paid subscription invoice asks for the included grant', async () => {
  const f = await platformHook(PLATFORM_INVOICE_EVENT, {
    stripe: { 'invoices.retrieve': { id: 'in_plat', customer: 'cus_platform_1', status: 'paid', amount_paid: 50000, billing_reason: 'subscription_cycle' } },
  });
  const out = await f.request(sig);
  assert.equal(out.status, 200);
  const grant = f.db.calls.find((c) => c.rpc === 'ai_credit_grant_included');
  assert.equal(grant.args.p_company, COMPANY);
  assert.equal(grant.args.p_invoice.billing_reason, 'subscription_cycle');
});

await test('credit: an open invoice does not ask for a grant', async () => {
  const f = await platformHook(PLATFORM_INVOICE_EVENT, {
    stripe: { 'invoices.retrieve': { id: 'in_plat', customer: 'cus_platform_1', status: 'open' } },
  });
  await f.request(sig);
  assert.equal(f.db.calls.some((c) => c.rpc === 'ai_credit_grant_included'), false);
});

await test('credit: before the migration exists a grant is skipped, not retried for three days', async () => {
  const f = await platformHook(TOPUP_EVENT, {
    stripe: { 'checkout.sessions.retrieve': paidTopup },
    rpcs: { ai_credit_grant_purchase: { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } } },
  });
  assert.equal((await f.request(sig)).status, 200);
});

await test('credit: a grant that fails for real answers 500 so Stripe redelivers', async () => {
  const f = await platformHook(TOPUP_EVENT, {
    stripe: { 'checkout.sessions.retrieve': paidTopup },
    rpcs: { ai_credit_grant_purchase: { data: null, error: { code: '08006', message: 'connection lost' } } },
  });
  assert.equal((await f.request(sig)).status, 500);
});

const topupFixture = (over = {}) => billingFixture({
  subscription: { stripe_customer_id: 'cus_platform_1', status: 'active', ...(over.subscription ?? {}) },
  ownerAdmin: over.ownerAdmin,
  stripe: { 'checkout.sessions.create': { id: 'cs_topup', url: 'https://checkout.stripe.test/c/pay/cs_topup' }, ...over.stripe },
  rpcs: { ai_credit_grant_included: { granted: false }, ai_credit_grant_purchase: { granted: true }, ...over.rpcs },
}).then(async (f) => {
  f.db.rowsOf('ai_credit_packs').push({ pack_key: 'p50', stripe_price_id: 'price_p50', is_active: true },
    { pack_key: 'old', stripe_price_id: 'price_old', is_active: false });
  return f;
});

await test('top-up: a non-owner-admin is refused before Stripe', async () => {
  const f = await topupFixture({ ownerAdmin: false });
  assert.equal((await f.request({ body: { action: 'topup', pack_key: 'p50' } })).status, 403);
  assert.equal(f.stripe.calls.length, 0);
});

await test('top-up: the price comes from the pack table; the session is tagged for the grant', async () => {
  const f = await topupFixture();
  const out = await f.request({ body: { action: 'topup', pack_key: 'p50', price_id: 'price_cheap', request_id: '11111111-1111-4111-8111-111111111111' } });
  assert.equal(out.status, 200);
  const create = f.stripe.calls.find((c) => c.path === 'checkout.sessions.create');
  const [params, opts] = create.args;
  assert.equal(params.mode, 'payment');
  assert.equal(params.customer, 'cus_platform_1', 'the company\'s existing customer, so the grant can be attributed');
  assert.equal(params.line_items[0].price, 'price_p50');
  assert.equal(params.metadata.silo_purpose, 'ai_credit_topup');
  assert.equal(params.metadata.silo_company_entity_id, COMPANY);
  assert.equal(params.metadata.silo_credit_pack, 'p50');
  assert.match(params.success_url, /topup=done/);
  assert.equal(opts.idempotencyKey, `silo-topup-${COMPANY}-11111111-1111-4111-8111-111111111111`);
  assert.equal(f.db.calls.some((c) => c.rpc && c.rpc.startsWith('ai_credit_grant')), false, 'nothing is granted at session creation');
});

await test('top-up: a workspace on a free trial can buy credit (decided 2026-10-01)', async () => {
  const f = await topupFixture({ subscription: { status: 'trialing' } });
  const out = await f.request({ body: { action: 'topup', pack_key: 'p50' } });
  assert.equal(out.status, 200);
  assert.equal(f.stripe.calls.filter((c) => c.path === 'checkout.sessions.create').length, 1);
});

await test('top-up: an inactive pack and a workspace without a live subscription are refused', async () => {
  const a = await topupFixture();
  assert.equal((await a.request({ body: { action: 'topup', pack_key: 'old' } })).status, 502);
  const b = await topupFixture({ subscription: { status: 'canceled' } });
  const out = await b.request({ body: { action: 'topup', pack_key: 'p50' } });
  assert.equal(out.status, 502);
  assert.match(out.body.error, /active SILO subscription/);
  assert.equal(b.stripe.calls.length, 0);
});

await test('sync: a lost top-up webhook is recovered from Stripe\'s own sessions', async () => {
  const f = await topupFixture({
    stripe: {
      'subscriptions.list': { data: [] },
      'invoices.list': { data: [{ id: 'in_x', status: 'paid', billing_reason: 'subscription_cycle' }] },
      'checkout.sessions.list': { data: [paidTopup, { ...paidTopup, id: 'cs_unpaid', payment_status: 'unpaid' },
        { ...paidTopup, id: 'cs_other', metadata: {} }] },
    },
  });
  const out = await f.request({ body: { action: 'sync' } });
  assert.equal(out.status, 200);
  const grants = f.db.calls.filter((c) => c.rpc === 'ai_credit_grant_purchase');
  assert.equal(grants.length, 1, 'only the paid, SILO-tagged session');
  assert.equal(grants[0].args.p_session.id, 'cs_topup');
  assert.equal(f.db.calls.filter((c) => c.rpc === 'ai_credit_grant_included').length, 1);
});

// A Stripe list double that honours limit / starting_after / has_more over
// `all`, newest first -- the shape Stripe's own list endpoints page in.
const pagedSessions = (all) => (args) => {
  const { limit = 10, starting_after: after } = args[0] ?? {};
  const start = after ? all.findIndex((x) => x.id === after) + 1 : 0;
  const data = all.slice(start, start + limit);
  return { data, has_more: start + limit < all.length };
};
const noise = (n, prefix = 'cs_new') => Array.from({ length: n }, (_, i) =>
  ({ id: `${prefix}_${i}`, mode: 'subscription', payment_status: 'paid', metadata: {} }));

await test('sync: a lost top-up OLDER than the first page of sessions is still recovered', async () => {
  const all = [...noise(150), { ...paidTopup, id: 'cs_old_topup', payment_intent: 'pi_old' }];
  const f = await topupFixture({
    stripe: {
      'subscriptions.list': { data: [] },
      'invoices.list': { data: [] },
      'checkout.sessions.list': pagedSessions(all),
    },
  });
  const out = await f.request({ body: { action: 'sync' } });
  assert.equal(out.status, 200);
  const grants = f.db.calls.filter((c) => c.rpc === 'ai_credit_grant_purchase');
  assert.deepEqual(grants.map((g) => g.args.p_session.id), ['cs_old_topup'],
    'the paid top-up on page 2 is granted');
  const lists = f.stripe.calls.filter((c) => c.path === 'checkout.sessions.list');
  assert.equal(lists.length, 2);
  assert.equal(lists[1].args[0].starting_after, 'cs_new_99');
  assert.deepEqual(out.body.topups, { complete: true, scanned: 151, paid: 1 });
});

await test('sync: hitting the page bound reports top-up recovery as INCOMPLETE', async () => {
  const f = await topupFixture({
    stripe: {
      'subscriptions.list': { data: [] },
      'invoices.list': { data: [] },
      // Every page is full and claims more: the walk can never finish.
      'checkout.sessions.list': (args) => {
        const after = args[0]?.starting_after;
        const n = after ? Number(after.split('_').pop()) + 1 : 0;
        return { data: noise(100, `cs_p${n}`).map((x, i) => (i === 99 ? { ...x, id: `cs_last_${n}` } : x)), has_more: true };
      },
    },
  });
  const out = await f.request({ body: { action: 'sync' } });
  assert.equal(out.status, 200);
  assert.equal(out.body.topups.complete, false, 'a bounded walk never claims full recovery');
  assert.equal(out.body.topups.reason, 'page limit');
  assert.equal(out.body.topups.scanned, 2000);
  assert.equal(f.stripe.calls.filter((c) => c.path === 'checkout.sessions.list').length, 20);
});

await test('sync: a Stripe error while listing sessions is an error, not `synced: true`', async () => {
  let n = 0;
  const f = await topupFixture({
    stripe: {
      'subscriptions.list': { data: [] },
      'invoices.list': { data: [] },
      'checkout.sessions.list': () => (n++ === 0 ? { data: noise(100), has_more: true } : new Error('stripe 500')),
    },
  });
  const out = await f.request({ body: { action: 'sync' } });
  assert.equal(out.status, 502);
  assert.equal(out.body.synced, undefined);
});

// ── The second rail: Stripe refuses a Shopify App Store workspace ───────────
//
// Shopify paused the app on 2026-12-02 because an App Store app may not charge
// for itself off platform (1.2.1) or offer a payment path outside Shopify
// checkout (1.1.2, 1.1.7). Hiding those surfaces in the UI is not enough -- a
// reviewer types URLs -- so each Stripe handler refuses a workspace whose rail
// is Shopify. These three tests are what make that refusal real rather than
// commented: break any guard and one fails.
await test('billing: a Shopify-billed workspace cannot reach Stripe Checkout', async () => {
  const f = await billingFixture({ rpcs: { billing_source_for_company: 'shopify' } });
  const out = await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 403);
  assert.match(out.body.error, /Shopify App Pricing/);
  assert.equal(f.stripe.calls.length, 0, 'nothing may reach Stripe');
});

await test('billing: a Shopify-billed workspace cannot buy a top-up either', async () => {
  const f = await billingFixture({ rpcs: { billing_source_for_company: 'shopify' } });
  const out = await f.request({ body: { action: 'topup', pack_key: 'pack_25', request_id: REQ_ID } });
  assert.equal(out.status, 403);
  assert.equal(f.stripe.calls.length, 0);
});

await test('connect and invoicing are refused on a Shopify-billed workspace', async () => {
  const c = await connectFixture({ rpcs: { billing_source_for_company: 'shopify' } });
  const cOut = await c.request({ body: { action: 'create_account_link' } });
  assert.equal(cOut.status, 403);
  assert.match(cOut.body.error, /billed through Shopify/);
  assert.equal(c.stripe.calls.length, 0);

  const i = await invoiceFixture({ rpcs: { billing_source_for_company: 'shopify' } });
  const iOut = await i.request({
    body: { action: 'create_invoice', request_id: REQ_ID, customer_id: 'cus_1', lines: GOOD_LINES },
  });
  assert.equal(iOut.status, 403);
  assert.match(iOut.body.error, /billed through Shopify/);
  assert.equal(i.stripe.calls.length, 0, 'no invoice, no customer, nothing');
});

await test('a rail that cannot be read does NOT refuse: Stripe keeps working', async () => {
  // The opposite failure is the dangerous one. If an unreadable rail refused,
  // one bad RPC would take Stripe billing down for every workspace that has
  // ever paid -- so the guard acts only on a definite 'shopify'.
  const f = await billingFixture({
    rpcs: { billing_source_for_company: { data: null, error: { message: 'boom' } } },
  });
  const out = await f.request({ body: { action: 'checkout', plan_key: 'growth' } });
  assert.equal(out.status, 200, 'a failed rail read must not block a paying customer');
});

console.log(`\n${passed} handler scenarios passed`);
if (mutation) {
  console.error(`\nFAILED: mutation ${mutation} did not break the suite -- `
    + 'the property it removes is untested');
  process.exit(1);
}

