// Put one workspace's metered usage on its Stripe invoice.
//
// Called once per workspace by scripts/billing-usage-post.mjs on a nightly
// schedule. Everything about what is owed is decided by the database
// (20261130043000): this asks for the next closed day, creates the Stripe
// invoice item for the cents it is given, and writes down what Stripe said.
// It computes no money of its own, and the recorder it calls works every
// figure out again rather than believing what it is told.
//
// WHY A FUNCTION AND NOT A SCRIPT. The Stripe secret lives in Supabase, where
// the other Stripe functions read it. A nightly script would need the same
// secret in GitHub Actions -- a second copy of the key that can charge
// customers, in a second place, for no gain.
//
// THE ONE HAZARD WORTH THE CODE IT COSTS. Between "Stripe created the invoice
// item" and "we wrote that down" the function can die: the next night would
// then ask for the same day again and add a SECOND item. Two things stop it.
// Stripe is sent an idempotency key built from the workspace, the day and the
// line, so the retried create returns the ORIGINAL item instead of making one
// (Stripe keeps those keys 24 hours, and the next attempt is a night later --
// so the database's own key is the one that has to hold, and does: the day is
// already written down, and billing_usage_record answers "already done"
// without touching Stripe). A pending invoice item is also not a charge: it
// sits on the draft invoice until the subscription renews, so a duplicate
// caught the same night is removable, not a refund.
//
// A day is attempted ONCE per call. Nothing is retried inside the loop: a day
// that failed stays unwritten, which is exactly what makes the next night pick
// it up again.
import { timingSafeEqual } from 'node:crypto';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const uuid = (v) => typeof v === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

// The role a bearer JWT CLAIMS. Unverified on its own -- only ever used to
// decide whether to ask the auth server to verify the token.
function claimedRole(token) {
  try {
    const part = token.split('.')[1]; if (!part) return null;
    return JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')
      .padEnd(Math.ceil(part.length / 4) * 4, '='))).role ?? null;
  } catch { return null; }
}

const LINE_TITLES = {
  ai: 'SILO AI usage',
  affiliate_studio: 'Affiliate Studio',
};

// Days are billed oldest first, and a workspace switched on after months of
// usage has months to catch up. Bounded so one workspace cannot hold the
// night: what is left is picked up tomorrow, in the same order.
const MAX_DAYS_PER_CALL = 60;

export function createHandler({
  createDb, serviceKey, stripeKey, fetcher = fetch, verifyServiceToken = async () => false,
}) {
  return async (request) => {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

    // Only the existing service credential may invoke this. A user JWT, even
    // an owner's, is not enough: this endpoint charges customers.
    const provided = request.headers.get('authorization') || '';
    const expected = `Bearer ${serviceKey || ''}`;
    const encoder = new TextEncoder();
    const left = encoder.encode(provided), right = encoder.encode(expected);
    // The key the platform injects is not always byte-identical to the one the
    // GitHub worker holds (both valid), which 401'd every scheduled run of
    // on-deck-prepare for weeks. So a token that CLAIMS service_role is
    // accepted only once the auth server confirms it, never on the claim.
    const exact = !!serviceKey && left.length === right.length && timingSafeEqual(left, right);
    const token = provided.startsWith('Bearer ') ? provided.slice(7) : '';
    if (!serviceKey || (!exact && !(claimedRole(token) === 'service_role'
        && await verifyServiceToken(token).catch(() => false)))) {
      return json({ error: 'unauthorized' }, 401);
    }
    if (!stripeKey) return json({ error: 'stripe_secret_not_configured_in_supabase' }, 503);

    let input;
    try { input = await request.json(); } catch { return json({ error: 'invalid_request' }, 400); }
    if (!input || !uuid(input.company)
        || Object.keys(input).some((k) => !['company', 'as_of'].includes(k))) {
      return json({ error: 'invalid_request' }, 400);
    }
    // `as_of` exists so a test can hold the clock still. It can only ever make
    // the eligible set SMALLER or the same, because the database still refuses
    // any day that is not over.
    const asOf = typeof input.as_of === 'string' ? input.as_of : null;

    const db = createDb();
    const posted = [];
    let attempts = 0;

    while (attempts < MAX_DAYS_PER_CALL) {
      const { data: due, error: dueErr } = await db.rpc('billing_usage_next_due',
        asOf ? { p_company: input.company, p_as_of: asOf } : { p_company: input.company });
      if (dueErr) return json({ error: 'due_read_failed', detail: dueErr.message }, 503);
      if (!due?.eligible) {
        return json({ ok: true, company: input.company, skipped: due?.reason ?? 'unknown', posted });
      }
      const lines = Array.isArray(due.due) ? due.due : [];
      if (!lines.length) break;

      for (const line of lines) {
        attempts += 1;
        const result = await postOneDay(db, fetcher, stripeKey, due, line, asOf);
        posted.push(result);
        // A day that could not be written down is left unwritten on purpose:
        // stopping here keeps the order, and tomorrow starts where this did.
        if (result.error) {
          return json({ ok: false, company: input.company, posted }, 502);
        }
      }
    }

    return json({ ok: true, company: input.company, posted });
  };
}

async function postOneDay(db, fetcher, stripeKey, due, line, asOf) {
  const day = String(line.usage_date);
  const cents = Number(line.cents || 0);
  const out = { line: line.line, usage_date: day, cents, status: line.status };

  let invoiceItem = null;
  if (line.status === 'posted') {
    if (!(cents > 0)) return { ...out, error: 'nothing_to_charge_on_a_posted_day' };
    // Pending invoice item: it waits on the workspace's draft invoice and is
    // swept into the next renewal, which is what makes this one monthly charge
    // rather than a separate hit per night.
    const body = new URLSearchParams({
      customer: String(due.stripe_customer_id),
      currency: String(line.currency || 'usd'),
      amount: String(cents),
      description: `${LINE_TITLES[line.line] ?? line.line} — ${day}`,
      'metadata[silo_company]': String(due.company),
      'metadata[silo_line]': String(line.line),
      'metadata[silo_usage_date]': day,
    });
    // The service period Stripe shows on the line is the day the usage
    // happened, so an invoice reads as the days it is made of.
    body.set('period[start]', String(Math.floor(Date.parse(day + 'T00:00:00Z') / 1000)));
    body.set('period[end]', String(Math.floor(Date.parse(day + 'T23:59:59Z') / 1000)));

    const res = await fetcher('https://api.stripe.com/v1/invoiceitems', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${stripeKey}`,
        'content-type': 'application/x-www-form-urlencoded',
        // Same workspace, day and line always means the same item: a retry
        // inside Stripe's window returns the original rather than adding one.
        'idempotency-key': `silo-usage-${due.company}-${line.line}-${day}`,
      },
      body: body.toString(),
    }).catch((e) => ({ ok: false, status: 0, _thrown: e?.message || String(e) }));

    if (!res.ok) {
      let detail = res._thrown ?? '';
      if (!detail && typeof res.text === 'function') detail = (await res.text().catch(() => '')).slice(0, 300);
      return { ...out, error: `stripe_invoiceitem_failed_${res.status || 0}`, detail };
    }
    const created = await res.json().catch(() => null);
    invoiceItem = created?.id ?? null;
    if (!invoiceItem) return { ...out, error: 'stripe_returned_no_invoice_item' };
  }

  const args = {
    p_company: due.company, p_day: day, p_line: line.line, p_status: line.status,
    p_invoice_item: invoiceItem, p_note: line.status === 'held' ? 'over the monthly ceiling' : null,
  };
  if (asOf) args.p_as_of = asOf;
  const { data: recorded, error: recErr } = await db.rpc('billing_usage_record', args);
  if (recErr) {
    // Stripe may already hold the item. Say so loudly: the figures are in
    // Stripe and not in SILO, which is the one state a person must look at.
    return { ...out, stripe_invoice_item_id: invoiceItem,
      error: 'record_failed_after_stripe', detail: recErr.message };
  }
  return { ...out, stripe_invoice_item_id: invoiceItem, recorded: recorded?.recorded ?? null,
    repeated: recorded?.repeated ?? null };
}
