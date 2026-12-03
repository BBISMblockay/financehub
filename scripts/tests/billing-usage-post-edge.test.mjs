// The nightly run that puts a workspace's usage on its Stripe invoice.
//
// Executed as the real handler, with Stripe and the database doubled. What is
// checked here is the seam between them, because that is where a charge can go
// missing or happen twice:
//
//   * nothing but the service credential may invoke it -- this endpoint
//     charges customers, so an owner's own JWT is not enough;
//   * a day Stripe accepted is written down with the item id Stripe returned,
//     and a day Stripe refused is NOT written down, which is what makes the
//     next night pick it up again;
//   * the same workspace, day and line always sends Stripe the same
//     idempotency key, so a retry inside its window returns the original item
//     rather than adding a second one;
//   * and because that key is only kept 24 hours while the retry is a night
//     later, Stripe is ASKED what it already holds for that day before
//     anything is created: one match is adopted, more than one stops the run,
//     and a lookup that cannot be finished stops it too -- an unbilled day
//     costs a night, a double charge costs trust;
//   * a 'held' or 'nothing_to_post' day never reaches Stripe at all;
//   * recording that fails AFTER Stripe accepted is reported as its own thing,
//     because that is the one state where the figures are in Stripe and not in
//     SILO and a person has to look;
//   * a workspace that is not eligible is a skip, not a failure.
//
// Mutations (each must make a specific assertion fail):
//   USAGE_POST_MUTATION=no-auth            (any caller may invoke it)
//   USAGE_POST_MUTATION=no-idempotency     (Stripe gets no idempotency key)
//   USAGE_POST_MUTATION=record-on-failure  (a day Stripe refused is written down)
//   USAGE_POST_MUTATION=charge-held        (a held day is charged anyway)
//   USAGE_POST_MUTATION=carry-on-error     (a failed day does not stop the run)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const MUTATIONS = ['', 'no-auth', 'no-idempotency', 'record-on-failure', 'charge-held',
  'carry-on-error', 'no-lookup', 'pick-one-of-many', 'trust-the-item', 'window-guessed',
  'note-after-stripe',
  // The second rail (20261203050000).
  'shopify-day-timestamp', 'shopify-random-key', 'shopify-record-on-failure'];
const mutation = process.env.USAGE_POST_MUTATION || '';
assert.ok(MUTATIONS.includes(mutation), `Unknown usage post mutation: ${mutation}`);

const SRC = new URL('../../supabase/functions/billing-usage-post/handler.mjs', import.meta.url);
let source = await readFile(SRC, 'utf8');
const bend = (from, to) => {
  assert.ok(source.includes(from), `mutation ${mutation}: pattern missing`);
  source = source.split(from).join(to);
};

if (mutation === 'no-auth') {
  bend(`if (!serviceKey || (!exact && !(claimedRole(token) === 'service_role'
        && await verifyServiceToken(token).catch(() => false)))) {
      return json({ error: 'unauthorized' }, 401);
    }`, '');
}
if (mutation === 'no-idempotency') {
  bend("'idempotency-key': `silo-usage-${due.company}-${line.line}-${day}`,", '');
}
if (mutation === 'record-on-failure') {
  bend("      return { ...out, error: `stripe_invoiceitem_failed_${res.status || 0}`, detail };",
       '      invoiceItem = null;');
}
if (mutation === 'charge-held') {
  bend("if (line.status === 'posted') {", 'if (true) {');
}
if (mutation === 'no-lookup') {
  bend(`  const found = attemptedAt
    ? await existingItem(fetcher, stripeKey, due, line.line, day, attemptedAt)
    : { item: null };`, '  const found = { item: null };');
}
if (mutation === 'note-after-stripe') {
  // The attempt written down only once Stripe has accepted -- which is the
  // order that leaves an item nothing can find.
  bend(`    const { error: noteErr } = await db.rpc('billing_usage_attempt_note',
      { p_company: due.company, p_day: day, p_line: line.line, p_cents: cents });
    if (noteErr) {
      return { ...out, error: 'attempt_note_failed_nothing_charged', detail: noteErr.message };
    }`, '');
}
if (mutation === 'pick-one-of-many') {
  bend(`  if (found.ambiguous) {
    return { ...out, error: 'stripe_holds_more_than_one_item_for_this_day',
      detail: found.ambiguous.map((i) => i.id).join(', ') };
  }`, '  if (found.ambiguous) found.item = found.ambiguous[0];');
}
if (mutation === 'window-guessed') {
  // The regression this table exists to prevent: a window guessed from the
  // clock instead of taken from the attempt, which ages an orphan out.
  bend('  const since = Math.floor(Date.parse(attemptedAt) / 1000) - LOOKUP_SLACK_SECONDS;',
       '  const since = Math.floor(Date.now() / 1000) - 21 * 86400;');
}
if (mutation === 'trust-the-item') {
  bend(`    const differs = reconcile(found.item, due, line, cents);`,
       '    const differs = null;');
}
if (mutation === 'shopify-day-timestamp') {
  // The usage day as the event's timestamp -- which Shopify rejects
  // PERIOD_CLOSED for any day outside the current cycle, silently.
  bend('      timestamp: new Date(Date.now()).toISOString(),',
       '      timestamp: new Date(`${day}T12:00:00Z`).toISOString(),');
}
if (mutation === 'shopify-random-key') {
  // A key that is not derived from (company, line, day), which throws away the
  // permanent idempotency that makes a retry safe.
  bend('    key = await eventKey(due.company, line.line, day);',
       '    key = `silo-usage-${Math.random()}`;');
}
if (mutation === 'shopify-record-on-failure') {
  bend("    if (sent.error) return { ...out, error: sent.error, detail: sent.detail ?? undefined };", '');
}
if (mutation === 'carry-on-error') {
  bend(`        if (result.error) {
          return json({ ok: false, company: input.company, posted }, 502);
        }`, '');
}

// Loaded from source so a mutation applies to the real file's text.
const { createHandler } = await import(
  'data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

const SERVICE_KEY = 'service-key-for-tests';
const CO = '11111111-2222-3333-4444-555555555555';

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`PASS ${name}`); };

// ── The doubles ──────────────────────────────────────────────────────────────
// `due` is a queue: each call to billing_usage_next_due answers the next entry,
// the way the real function walks forward as days are written down.
// `attemptedAt` stands for a row in billing_usage_attempts: an ISO timestamp
// means a previous run already reached Stripe for the day being visited, which
// is the only thing that makes this function ask Stripe anything.
function makeDb({ due = [], recordFails = false, attemptedAt = null,
                  noteFails = false, rail = 'stripe' } = {}) {
  const calls = { due: 0, record: [], seen: [], notes: [] };
  const queue = [...due];
  return {
    calls,
    rpc: async (name, args) => {
      if (name === 'billing_usage_next_due') {
        calls.due += 1;
        const next = queue.shift();
        // `rail` is on the catch-up answer too: the handler asks again after each
        // day it writes down, and the rail does not change between the asks.
        return { data: next ?? { company: CO, eligible: true, rail,
                                 stripe_customer_id: 'cus_x', due: [] },
                 error: null };
      }
      if (name === 'billing_usage_attempt_seen') {
        calls.seen.push(args);
        return { data: attemptedAt, error: null };
      }
      if (name === 'billing_usage_attempt_note') {
        calls.notes.push(args);
        if (noteFails) return { data: null, error: { message: 'no database' } };
        return { data: attemptedAt ?? new Date().toISOString(), error: null };
      }
      if (name === 'billing_usage_record') {
        calls.record.push(args);
        if (recordFails) return { data: null, error: { message: 'out of order' } };
        return { data: { recorded: true, repeated: false }, error: null };
      }
      throw new Error(`unexpected rpc ${name}`);
    },
  };
}

// `calls` is the CREATES only; the reads Stripe is asked before each create are
// `lookups`, so every existing assertion about "one day, one line" still means
// one charge. `existing` is what Stripe already holds, `lookupPages` lets a test
// hand back a paginated answer, and `lookupFail` makes the read itself fail.
function makeStripe({ fail = false, status = 402, existing = [],
                      lookupFail = false, lookupPages = null } = {}) {
  const calls = [];
  const lookups = [];
  const fetcher = async (url, init) => {
    if ((init?.method || 'GET') === 'GET') {
      lookups.push(String(url));
      if (lookupFail) return { ok: false, status: 503 };
      const page = lookupPages
        ? (lookupPages[lookups.length - 1] ?? { data: [], has_more: false })
        : { data: existing, has_more: false };
      return { ok: true, status: 200, json: async () => page };
    }
    calls.push({ url, headers: init.headers, body: new URLSearchParams(init.body) });
    if (fail) {
      return { ok: false, status, text: async () => '{"error":{"message":"card_declined"}}' };
    }
    return { ok: true, status: 200, json: async () => ({ id: `ii_${calls.length}` }) };
  };
  return { calls, lookups, fetcher };
}

// An invoice item Stripe is holding for a workspace, line and day. The amount
// and currency are part of it because adopting one means saying SILO's figure
// and Stripe's agree.
const held = (id, over = {}) => ({
  id, amount: 1, currency: 'usd', customer: 'cus_x', ...over,
  metadata: { silo_company: CO, silo_line: 'ai', silo_usage_date: '2026-11-18', ...(over.metadata || {}) },
});

// A run reached Stripe for the fixture day last night and never wrote it down.
const LAST_NIGHT = '2026-11-19T09:40:00Z';

const eligible = (lines) => ({
  company: CO, eligible: true, stripe_customer_id: 'cus_x', timezone: 'UTC', due: lines,
});
const aDay = (over) => ({
  line: 'ai', usage_date: '2026-11-18', micros: 15000, carried_micros: 0,
  cents: 1, remainder_micros: 5000, status: 'posted', currency: 'usd',
  period_start: '2026-11-01T00:00:00Z', period_end: '2026-12-01T00:00:00Z', ...over,
});

const call = (handler, body, auth = `Bearer ${SERVICE_KEY}`) => handler(new Request(
  'https://silo.test/billing-usage-post',
  { method: 'POST', headers: auth ? { authorization: auth } : {}, body: JSON.stringify(body) }));

const build = (opts = {}) => {
  const db = makeDb(opts.db);
  const stripe = makeStripe(opts.stripe);
  const handler = createHandler({
    createDb: () => db, serviceKey: SERVICE_KEY, stripeKey: 'sk_test', fetcher: stripe.fetcher,
  });
  return { db, stripe, handler };
};

// ── 1. Only the service credential ───────────────────────────────────────────
await test('an owner’s own token cannot start a charge', async () => {
  const { handler, stripe } = build({ db: { due: [eligible([aDay()])] } });
  // A real, well-formed user JWT: role 'authenticated', which must not pass.
  const userJwt = ['x', Buffer.from(JSON.stringify({ role: 'authenticated', sub: 'u1' }))
    .toString('base64url'), 'y'].join('.');
  const res = await call(handler, { company: CO }, `Bearer ${userJwt}`);
  assert.equal(res.status, 401, 'a user token must not be able to bill a customer');
  assert.equal(stripe.calls.length, 0);
});

await test('a token that merely claims service_role is not believed', async () => {
  const claimed = ['x', Buffer.from(JSON.stringify({ role: 'service_role' }))
    .toString('base64url'), 'y'].join('.');
  const db = makeDb({ due: [eligible([aDay()])] });
  const stripe = makeStripe();
  // verifyServiceToken left at its default: the auth server says no.
  const handler = createHandler({
    createDb: () => db, serviceKey: SERVICE_KEY, stripeKey: 'sk_test', fetcher: stripe.fetcher,
  });
  const res = await call(handler, { company: CO }, `Bearer ${claimed}`);
  assert.equal(res.status, 401, 'the claim in a token is not evidence of anything');
  assert.equal(stripe.calls.length, 0);
});

// ── 2. A day that is billed ──────────────────────────────────────────────────
await test('a due day becomes one Stripe line and is written down with its item id', async () => {
  const { handler, db, stripe } = build({ db: { due: [eligible([aDay()])] } });
  const body = await (await call(handler, { company: CO })).json();
  assert.equal(body.ok, true);

  assert.equal(stripe.calls.length, 1, 'one day, one line');
  const sent = stripe.calls[0];
  assert.equal(sent.url, 'https://api.stripe.com/v1/invoiceitems');
  assert.equal(sent.body.get('customer'), 'cus_x');
  assert.equal(sent.body.get('amount'), '1', 'the cents the database worked out, not the micros');
  assert.equal(sent.body.get('currency'), 'usd');
  assert.match(sent.body.get('description'), /SILO AI usage — 2026-11-18/);
  assert.equal(sent.body.get('metadata[silo_usage_date]'), '2026-11-18');

  assert.equal(db.calls.record.length, 1);
  assert.equal(db.calls.record[0].p_invoice_item, 'ii_1', 'the id Stripe returned, not one we made up');
  assert.equal(db.calls.record[0].p_status, 'posted');
  assert.equal(db.calls.record[0].p_day, '2026-11-18');
});

await test('the same workspace, day and line always carries the same idempotency key', async () => {
  const { handler, stripe } = build({ db: { due: [eligible([aDay()]), eligible([aDay()])] } });
  await call(handler, { company: CO });
  const { handler: h2, stripe: s2 } = build({ db: { due: [eligible([aDay()])] } });
  await call(h2, { company: CO });
  const key = stripe.calls[0].headers['idempotency-key'];
  assert.equal(key, `silo-usage-${CO}-ai-2026-11-18`);
  assert.equal(s2.calls[0].headers['idempotency-key'], key,
    'a different key on a retry is how one day becomes two charges');
});

// ── 3. A day that is not ─────────────────────────────────────────────────────
await test('a day Stripe refuses is not written down, so tomorrow tries it again', async () => {
  const { handler, db, stripe } = build({
    db: { due: [eligible([aDay()])] }, stripe: { fail: true, status: 402 },
  });
  const res = await call(handler, { company: CO });
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.ok, false);
  assert.match(body.posted[0].error, /stripe_invoiceitem_failed_402/);
  assert.equal(db.calls.record.length, 0,
    'writing the day down would retire it, and the usage would never be billed');
  assert.equal(stripe.calls.length, 1, 'one attempt per night, not a retry loop');
});

await test('a held day and an empty day never reach Stripe', async () => {
  const { handler, db, stripe } = build({ db: { due: [eligible([
    { ...aDay(), line: 'affiliate_studio', status: 'held', cents: 0, remainder_micros: 82731031 },
    { ...aDay(), status: 'nothing_to_post', cents: 0, remainder_micros: 1400 },
  ])] } });
  const body = await (await call(handler, { company: CO })).json();
  assert.equal(body.ok, true);
  assert.equal(stripe.calls.length, 0, 'a held day is a day that waits, not a day that is charged');
  assert.equal(stripe.lookups.length, 0, 'no attempt ever reached Stripe for these days');
  assert.deepEqual(db.calls.record.map((r) => r.p_status), ['held', 'nothing_to_post']);
  assert.equal(db.calls.record[0].p_invoice_item, null);
  assert.match(db.calls.record[0].p_note, /ceiling/);
});

await test('a recording that fails after Stripe accepted is reported as exactly that', async () => {
  const { handler, stripe } = build({
    db: { due: [eligible([aDay()])], recordFails: true },
  });
  const res = await call(handler, { company: CO });
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.posted[0].error, 'record_failed_after_stripe');
  assert.equal(body.posted[0].stripe_invoice_item_id, 'ii_1',
    'the item id has to be in the answer, or nobody can find what Stripe is holding');
  assert.equal(stripe.calls.length, 1);
});

// ── 3b. The day Stripe already has ───────────────────────────────────────────
// The hole the idempotency key does not cover: Stripe created the item, the
// recording died, and the retry is a night later -- by which time Stripe has
// forgotten the key. Nothing but asking Stripe closes it.
await test('a day Stripe already holds is adopted, not charged a second time', async () => {
  const { handler, db, stripe } = build({
    db: { due: [eligible([aDay()])], attemptedAt: LAST_NIGHT },
    stripe: { existing: [held('ii_from_last_night')] },
  });
  const body = await (await call(handler, { company: CO })).json();
  assert.equal(body.ok, true);

  assert.equal(stripe.lookups.length, 1, 'it has to ASK before it creates');
  assert.match(stripe.lookups[0], /\/v1\/invoiceitems\?.*customer=cus_x/);
  assert.equal(stripe.calls.length, 0,
    'creating here is how one night of usage becomes two charges on one invoice');
  assert.equal(db.calls.record.length, 1);
  assert.equal(db.calls.record[0].p_invoice_item, 'ii_from_last_night',
    'the item Stripe is holding is the one that gets written down');
  assert.match(db.calls.record[0].p_note, /recovered/);
});

await test('another workspace’s or another day’s item is not mistaken for this one', async () => {
  const { handler, stripe, db } = build({
    db: { due: [eligible([aDay()])], attemptedAt: LAST_NIGHT },
    stripe: { existing: [
      held('ii_other_day', { metadata: { silo_usage_date: '2026-11-17' } }),
      held('ii_other_line', { metadata: { silo_line: 'affiliate_studio' } }),
      held('ii_other_co', { metadata: { silo_company: '99999999-2222-3333-4444-555555555555' } }),
      { id: 'ii_someone_elses_integration' },
    ] },
  });
  const body = await (await call(handler, { company: CO })).json();
  assert.equal(body.ok, true);
  assert.equal(stripe.calls.length, 1, 'none of those is this day, so this day still has to be billed');
  assert.equal(db.calls.record[0].p_invoice_item, 'ii_1');
});

await test('two items for one day stops the run instead of guessing', async () => {
  const { handler, db, stripe } = build({
    db: { due: [eligible([aDay()])], attemptedAt: LAST_NIGHT },
    stripe: { existing: [held('ii_a'), held('ii_b')] },
  });
  const res = await call(handler, { company: CO });
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.posted[0].error, 'stripe_holds_more_than_one_item_for_this_day');
  assert.match(body.posted[0].detail, /ii_a, ii_b/, 'both ids, or nobody can tell which to remove');
  assert.equal(stripe.calls.length, 0, 'a third item is not the answer to two');
  assert.equal(db.calls.record.length, 0, 'and writing it down would hide it');
});

await test('a lookup that cannot be finished stops rather than risk a duplicate', async () => {
  const { handler, db, stripe } = build({
    db: { due: [eligible([aDay()])], attemptedAt: LAST_NIGHT }, stripe: { lookupFail: true },
  });
  const res = await call(handler, { company: CO });
  assert.equal(res.status, 502);
  assert.match((await res.json()).posted[0].error, /stripe_invoiceitem_lookup_failed_503/);
  assert.equal(stripe.calls.length, 0);
  assert.equal(db.calls.record.length, 0, 'the day stays due, which is the recoverable end');
});

// A noisy page of somebody else's items, numbered so starting_after moves.
const noise = (n) => ({ data: [{ id: `ii_noise_${n}`, metadata: {} }], has_more: true });

await test('a scan that does not end on page five still ends, and the day is billed', async () => {
  // This is the one that would deadlock a workspace catching up months of
  // usage: if a long history made the scan inconclusive, the oldest day would
  // be refused every night and billing would never advance.
  const pages = Array.from({ length: 8 }, (_, i) => noise(i));
  pages.push({ data: [{ id: 'ii_noise_last', metadata: {} }], has_more: false });
  const { handler, stripe, db } = build({
    db: { due: [eligible([aDay()])], attemptedAt: LAST_NIGHT },
    stripe: { lookupPages: pages },
  });
  const body = await (await call(handler, { company: CO })).json();
  assert.equal(body.ok, true, 'a long history must not stop a day being billed');
  assert.equal(stripe.lookups.length, 9, 'it reads to the end of the window');
  assert.match(stripe.lookups[1], /starting_after=ii_noise_0/);
  assert.equal(stripe.calls.length, 1, 'nothing was holding this day, so it is created');
  assert.equal(db.calls.record[0].p_invoice_item, 'ii_1');
});

await test('the item on the sixth page is still found', async () => {
  const pages = Array.from({ length: 5 }, (_, i) => noise(i));
  pages.push({ data: [held('ii_page_six')], has_more: false });
  const { handler, stripe, db } = build({
    db: { due: [eligible([aDay()])], attemptedAt: LAST_NIGHT },
    stripe: { lookupPages: pages },
  });
  const body = await (await call(handler, { company: CO })).json();
  assert.equal(body.ok, true);
  assert.equal(stripe.lookups.length, 6);
  assert.equal(stripe.calls.length, 0, 'found is found, whatever page it was on');
  assert.equal(db.calls.record[0].p_invoice_item, 'ii_page_six');
});

await test('a history with no end at all stops rather than create half-informed', async () => {
  // Sixty pages that all say there is more. Nothing SILO writes makes that, so
  // the scan can no longer claim to have seen everything.
  const { handler, stripe, db } = build({
    db: { due: [eligible([aDay()])], attemptedAt: LAST_NIGHT },
    stripe: { lookupPages: Array.from({ length: 61 }, (_, i) => noise(i)) },
  });
  const res = await call(handler, { company: CO });
  assert.equal(res.status, 502);
  assert.match((await res.json()).posted[0].error, /lookup_incomplete/);
  assert.equal(stripe.lookups.length, 60, 'it does not read forever either');
  assert.equal(stripe.calls.length, 0);
  assert.equal(db.calls.record.length, 0);
});

await test('the scan starts at the attempt, not at a guess', async () => {
  // An old usage day on a workspace that switched billing on long after it, and
  // an attempt that happened in June. The window is the attempt, less a day of
  // slack -- not the usage day (which would drag in everything created since,
  // and could not finish) and not a fixed number of days back from now (which
  // would age this orphan out and create a second item).
  const JUNE = '2026-06-11T09:40:00Z';
  const { handler, stripe } = build({
    db: { due: [eligible([aDay({ usage_date: '2026-03-04' })])], attemptedAt: JUNE },
  });
  await call(handler, { company: CO, as_of: '2026-11-20T10:00:00Z' });
  const since = Number(new URL(stripe.lookups[0]).searchParams.get('created[gte]'));
  assert.equal(since, Date.parse(JUNE) / 1000 - 86400);
  assert.ok(since > Date.parse('2026-03-04T00:00:00Z') / 1000,
    'the window must not reach back to the usage day itself');
});

// An orphan that outlived any fixed window. This is the case a 21-day cutoff
// got wrong: the day is still unrecorded, so Stripe is still holding the item,
// and nothing but the attempt row can say how far back to look.
await test('an orphan from five months ago is still found, not charged again', async () => {
  const FIVE_MONTHS_AGO = '2026-06-20T09:40:00Z';
  const { handler, db, stripe } = build({
    db: { due: [eligible([aDay()])], attemptedAt: FIVE_MONTHS_AGO },
    stripe: { existing: [held('ii_the_old_orphan')] },
  });
  const body = await (await call(handler, { company: CO })).json();
  assert.equal(body.ok, true);
  assert.equal(stripe.calls.length, 0, 'the whole point: no second item, however long it took');
  assert.equal(db.calls.record[0].p_invoice_item, 'ii_the_old_orphan');
});

// The plan is recomputed on every run, so what Stripe accepted and what the
// database now says this day comes to can differ -- and then neither figure may
// simply be written down.
await test('an item for a day the ceiling now holds stops the run, not the charge', async () => {
  // Stripe took 100 cents, the recording died, and the owner then lowered the
  // monthly ceiling. Recording this day as held would leave Stripe's charge on
  // the invoice with nothing in SILO that knows about it.
  const { handler, db, stripe } = build({
    db: { due: [eligible([{ ...aDay(), status: 'held', cents: 0, remainder_micros: 82731031 }])],
          attemptedAt: LAST_NIGHT },
    stripe: { existing: [held('ii_before_the_ceiling_moved', { amount: 100 })] },
  });
  const res = await call(handler, { company: CO });
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.posted[0].error, 'stripe_item_does_not_match_this_day');
  assert.equal(body.posted[0].stripe_invoice_item_id, 'ii_before_the_ceiling_moved');
  assert.match(body.posted[0].detail, /nothing to charge \(held\)/);
  assert.equal(stripe.lookups.length, 1, 'a held day is looked up too, or this is invisible');
  assert.equal(db.calls.record.length, 0, 'writing it down as uncharged is the bug');
});

await test('a held day with nothing in Stripe is still just written down', async () => {
  const { handler, db, stripe } = build({ db: { due: [eligible([
    { ...aDay(), status: 'held', cents: 0, remainder_micros: 82731031 },
  ])] } });
  const body = await (await call(handler, { company: CO })).json();
  assert.equal(body.ok, true);
  assert.equal(stripe.calls.length, 0, 'a held day is a day that waits, not a day that is charged');
  assert.equal(db.calls.record[0].p_status, 'held');
  assert.match(db.calls.record[0].p_note, /ceiling/);
});

await test('an item for a different amount than the day now comes to stops the run', async () => {
  const { handler, db, stripe } = build({
    db: { due: [eligible([aDay({ cents: 7 })])], attemptedAt: LAST_NIGHT },
    stripe: { existing: [held('ii_four_cents', { amount: 4 })] },
  });
  const res = await call(handler, { company: CO });
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.posted[0].error, 'stripe_item_does_not_match_this_day');
  assert.match(body.posted[0].detail, /holds 4 cents.*comes to 7/);
  assert.equal(stripe.calls.length, 0, 'a second item is not how a wrong one is corrected');
  assert.equal(db.calls.record.length, 0,
    'recording 7 would declare a charge the invoice does not carry');
});

await test('a currency that is not this day’s stops the run too', async () => {
  const { handler } = build({
    db: { due: [eligible([aDay()])], attemptedAt: LAST_NIGHT },
    stripe: { existing: [held('ii_eur', { currency: 'eur' })] },
  });
  const body = await (await call(handler, { company: CO })).json();
  assert.equal(body.posted[0].error, 'stripe_item_does_not_match_this_day');
  assert.match(body.posted[0].detail, /eur/);
});

await test('an ordinary night writes the attempt down and asks Stripe nothing', async () => {
  const { handler, db, stripe } = build({ db: { due: [eligible([aDay()])] } });
  const body = await (await call(handler, { company: CO })).json();
  assert.equal(body.ok, true);
  assert.equal(stripe.lookups.length, 0,
    'with no attempt row nothing can be in Stripe, so the scan is off the normal path');
  assert.equal(db.calls.seen.length, 1, 'it still has to ASK whether there was an attempt');
  assert.deepEqual(db.calls.notes.map((n) => [n.p_day, n.p_line, n.p_cents]),
    [['2026-11-18', 'ai', 1]]);
  assert.equal(stripe.calls.length, 1);
});

await test('the attempt is written down before Stripe is called, never after', async () => {
  // The order is the whole guarantee: a create with no row behind it is an item
  // nothing can ever find again.
  const order = [];
  const db = makeDb({ due: [eligible([aDay()])] });
  const rawRpc = db.rpc;
  db.rpc = async (name, args) => { order.push(`db:${name}`); return rawRpc(name, args); };
  const stripe = makeStripe();
  const rawFetch = stripe.fetcher;
  const handler = createHandler({
    createDb: () => db, serviceKey: SERVICE_KEY, stripeKey: 'sk_test',
    fetcher: async (url, init) => {
      order.push(`stripe:${(init?.method || 'GET')}`);
      return rawFetch(url, init);
    },
  });
  await call(handler, { company: CO });
  assert.deepEqual(order, [
    'db:billing_usage_next_due',
    'db:billing_usage_attempt_seen',
    'db:billing_usage_attempt_note',
    'stripe:POST',
    'db:billing_usage_record',
    'db:billing_usage_next_due',
  ]);
});

await test('an attempt that cannot be written down charges nothing', async () => {
  const { handler, db, stripe } = build({
    db: { due: [eligible([aDay()])], noteFails: true },
  });
  const res = await call(handler, { company: CO });
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.posted[0].error, 'attempt_note_failed_nothing_charged');
  assert.equal(stripe.calls.length, 0, 'no row, no charge -- a night costs less than an orphan');
  assert.equal(db.calls.record.length, 0);
});

await test('a held day writes no attempt down, because nothing is sent', async () => {
  const { handler, db } = build({ db: { due: [eligible([
    { ...aDay(), status: 'held', cents: 0, remainder_micros: 82731031 },
  ])] } });
  await call(handler, { company: CO });
  assert.deepEqual(db.calls.notes, []);
});

// ── 4. Nothing to do ─────────────────────────────────────────────────────────
await test('a workspace that is not switched on is a skip, not a failure', async () => {
  const { handler, stripe } = build({ db: { due: [
    { company: CO, eligible: false, reason: 'not_switched_on', due: [] },
  ] } });
  const res = await call(handler, { company: CO });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.skipped, 'not_switched_on');
  assert.equal(stripe.calls.length, 0);
});

await test('a workspace with nothing due stops after one look', async () => {
  const { handler, db } = build({ db: { due: [eligible([])] } });
  const body = await (await call(handler, { company: CO })).json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.posted, []);
  assert.equal(db.calls.due, 1, 'an empty answer must not become a loop');
});

await test('it bills day after day in one call until the workspace is caught up', async () => {
  const { handler, db, stripe } = build({ db: { due: [
    eligible([aDay({ usage_date: '2026-11-16' })]),
    eligible([aDay({ usage_date: '2026-11-17' })]),
    eligible([aDay({ usage_date: '2026-11-18' })]),
    eligible([]),
  ] } });
  const body = await (await call(handler, { company: CO })).json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.posted.map((p) => p.usage_date),
    ['2026-11-16', '2026-11-17', '2026-11-18']);
  assert.deepEqual(stripe.calls.map((c) => c.body.get('metadata[silo_usage_date]')),
    ['2026-11-16', '2026-11-17', '2026-11-18'], 'oldest first, because each day carries the last');
  assert.equal(db.calls.record.length, 3);
});

// ── 5. The request itself ────────────────────────────────────────────────────
await test('it will not be told which workspace by anything but a uuid', async () => {
  const { handler } = build();
  for (const body of [{}, { company: 'all' }, { company: CO, sneak: 1 }]) {
    const res = await call(handler, body);
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal((await call(handler, { company: CO, as_of: '2026-11-20T10:00:00Z' })).status, 200,
    'as_of is allowed: it can only ever make the eligible set smaller');
});

await test('no Stripe secret is a 503, not a silent night', async () => {
  const handler = createHandler({
    createDb: () => makeDb(), serviceKey: SERVICE_KEY, stripeKey: '', fetcher: async () => {
      throw new Error('must not be called');
    },
  });
  const res = await call(handler, { company: CO });
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /stripe_secret_not_configured/);
});

// ── The Shopify rail ────────────────────────────────────────────────────────
//
// A workspace that installed SILO from the Shopify App Store is billed by
// Shopify App Pricing, so its usage goes to the App Events API instead of to a
// Stripe invoice. What these checks are about is that the two rails cannot
// differ in MONEY -- the figure on the wire is the cents the database already
// settled, and what is written down is identical -- and that the three things
// Shopify forces are actually done: the event is timestamped now (an older one
// is rejected PERIOD_CLOSED with no error in the response), the key is derived
// from the day so a retry is free, and a failed send leaves the day unwritten.
const APP_EVENTS = 'https://api.shopify.com/app/2026-10/events';
const TOKEN_URL = 'https://api.shopify.com/auth/access_token';

const shopifyDue = (lines) => ({
  company: CO, eligible: true, rail: 'shopify', shop_gid: 'gid://shopify/Shop/99',
  shop_domain: 'cool-shop.myshopify.com', timezone: 'UTC', due: lines,
});

function makeShopify({ fail = false, status = 429 } = {}) {
  const events = [];
  const fetcher = async (url, init) => {
    if (String(url) === TOKEN_URL) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'tok', token_type: 'Bearer' }) };
    }
    if (String(url) === APP_EVENTS) {
      events.push({ headers: init.headers, body: JSON.parse(init.body) });
      if (fail) return { ok: false, status, text: async () => '{"success":false}' };
      return { ok: true, status: 202, headers: { get: () => null }, json: async () => ({ success: true }) };
    }
    throw new Error(`unexpected url ${url}`);
  };
  return { events, fetcher };
}

const buildShopify = (opts = {}) => {
  const db = makeDb({ rail: 'shopify', ...opts.db });
  const sh = makeShopify(opts.shopify);
  const handler = createHandler({
    createDb: () => db, serviceKey: SERVICE_KEY,
    // No Stripe key at all: a Shopify-rail night must not need one.
    stripeKey: '', fetcher: sh.fetcher,
    shopifyAppEvents: { clientId: 'cid', clientSecret: 'secret' },
  });
  return { db, sh, handler };
};

await test('shopify rail: the event carries the cents the database settled, timestamped now', async () => {
  const { db, sh, handler } = buildShopify({ db: { due: [shopifyDue([aDay({ cents: 7 })])] } });
  const res = await call(handler, { company: CO });
  assert.equal(res.status, 200);
  assert.equal(sh.events.length, 1, 'one day, one event');
  const body = sh.events[0].body;
  assert.equal(body.shop_id, 'gid://shopify/Shop/99');
  assert.equal(body.event_handle, 'silo_ai_usage');
  assert.equal(body.attributes.value, 7, 'the figure is the cents, not a price of its own');
  assert.equal(body.attributes.usage_date, '2026-11-18', 'the day it is FOR travels in the attributes');
  // Not the usage day: an event outside the current cycle is rejected
  // PERIOD_CLOSED, and nothing in the response would say so.
  assert.ok(Date.parse(body.timestamp) > Date.parse('2026-11-18T23:59:59Z'));
  assert.ok(Math.abs(Date.parse(body.timestamp) - Date.now()) < 60_000);
  const rec = db.calls.record.at(-1);
  assert.equal(rec.p_status, 'posted');
  assert.equal(rec.p_invoice_item, body.idempotency_key,
    'what is written down is the key, which is the durable handle on this rail');
});

await test('shopify rail: the key is the same every time for the same day', async () => {
  const first = buildShopify({ db: { due: [shopifyDue([aDay({ cents: 7 })])] } });
  await call(first.handler, { company: CO });
  const second = buildShopify({ db: { due: [shopifyDue([aDay({ cents: 7 })])] } });
  await call(second.handler, { company: CO });
  assert.equal(first.sh.events[0].body.idempotency_key, second.sh.events[0].body.idempotency_key,
    'a retry must land on the event Shopify already has -- its idempotency is permanent');
  assert.ok(first.sh.events[0].body.idempotency_key.length <= 64, "Shopify's limit is 64 characters");
});

await test('shopify rail: a refused event is NOT written down', async () => {
  const { db, handler } = buildShopify({
    db: { due: [shopifyDue([aDay({ cents: 7 })])] },
    shopify: { fail: true, status: 429 },
  });
  const res = await call(handler, { company: CO });
  assert.equal(res.status, 502);
  assert.equal(db.calls.record.length, 0, 'the next night has to pick this day up again');
  assert.equal(db.calls.notes.length, 1, 'but the attempt is on record, as on the other rail');
});

await test('shopify rail: a held or empty day reaches Shopify not at all', async () => {
  const { db, sh, handler } = buildShopify({
    db: { due: [shopifyDue([aDay({ status: 'held', cents: 0, remainder_micros: 15000 })])] },
  });
  await call(handler, { company: CO });
  assert.equal(sh.events.length, 0);
  assert.equal(db.calls.record.at(-1).p_status, 'held');
  assert.equal(db.calls.record.at(-1).p_invoice_item, null, 'nothing was sent, so there is no id');
});

await test('both rails write down the same money for the same day', async () => {
  // The parity check Blake asked for: one day, one figure, two rails, and the
  // only difference allowed is which id column it lands in.
  const day = aDay({ cents: 7, micros: 75000, remainder_micros: 5000 });
  const stripeRun = build({ db: { due: [eligible([day])] } });
  await call(stripeRun.handler, { company: CO });
  const shopifyRun = buildShopify({ db: { due: [shopifyDue([day])] } });
  await call(shopifyRun.handler, { company: CO });

  const a = stripeRun.db.calls.record.at(-1);
  const b = shopifyRun.db.calls.record.at(-1);
  for (const k of ['p_company', 'p_day', 'p_line', 'p_status']) {
    assert.equal(a[k], b[k], `${k} differs between the rails`);
  }
  // The amounts are not even passed by the caller -- billing_usage_record
  // recomputes them from billing_usage_day_plan() -- which is exactly why the
  // rails cannot drift. What the caller CAN get wrong is the status and the
  // day, and those are identical above.
  assert.equal(Number(stripeRun.stripe.calls[0].body.get('amount')), 7);
  assert.equal(shopifyRun.sh.events[0].body.attributes.value, 7);
});

await test('shopify rail: no App Events credential is an error, never a silent night', async () => {
  const db = makeDb({ rail: 'shopify', due: [shopifyDue([aDay({ cents: 7 })])] });
  const handler = createHandler({
    createDb: () => db, serviceKey: SERVICE_KEY, stripeKey: '',
    fetcher: async () => { throw new Error('must not be called'); },
    shopifyAppEvents: { clientId: '', clientSecret: '' },
  });
  const res = await call(handler, { company: CO });
  assert.equal(res.status, 502);
  assert.match(res.headers ? (await res.json()).posted[0].error : '', /not_configured/);
  assert.equal(db.calls.record.length, 0);
});

console.log(`\n${passed} usage posting checks passed`);
