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
// item" and "we wrote that down" the function can die. The day is then charged
// in Stripe and unknown to SILO, so the next night asks for it again -- and
// NEITHER key saves it. The database's key needs a row, and there is none.
// Stripe's idempotency key is kept 24 hours, and the next night is at least
// that far away, so by then it has expired and a second create makes a second
// item. Both of the obvious guards miss exactly this case.
//
// So the attempt is WRITTEN DOWN before Stripe is called
// (`billing_usage_attempts`), and the recorder deletes that row in the same
// transaction as the posting. A row left behind is durable evidence that Stripe
// may be holding an item nobody recorded, and `first_attempt_at` says exactly
// how far back to look for it. In an ordinary night there is no such row, and
// Stripe is not asked anything.
//
// Guessing the window instead does not work in either direction, and both were
// tried here: reaching back to the usage day cannot finish for a workspace
// catching up months of usage, so its oldest day is refused every night and
// billing never advances; reaching back a fixed number of days ages the orphan
// out, and a database fault or an outage that outlasts the window produces a
// SECOND item.
//
// When there IS such a row, Stripe is asked what it holds for that workspace,
// line and day -- the three are stamped on every item's metadata. An item that
// matches the day as it stands now is adopted and written down; nothing new is
// charged. Anything else stops the run:
//
//   * more than one item for one day -- guessing which to keep is how a
//     customer gets charged twice, and both ids go in the answer so a person
//     can see what to remove;
//   * an item whose amount, currency or customer is not what this day now
//     comes to -- the ceiling can be lowered or the metered total corrected
//     between the create and the recording, and writing the new figure down
//     would declare a charge Stripe is not holding;
//   * an item at all on a day the database now calls `held` or empty -- for
//     the same reason, and it is why the lookup is NOT skipped for those days:
//     recording them as uncharged is exactly what would strand Stripe's item
//     on the invoice.
//
// The idempotency key still goes on the create, because it is free and it
// covers a retry inside the same night.
//
// A pending invoice item is not yet a charge -- it sits on the draft invoice
// until the subscription renews -- so a duplicate found before then is
// removable rather than a refund. That is why the lookup does not filter on
// `pending`: an item already swept onto a finalised invoice is the one case
// where a duplicate WOULD be a refund, so it is the one that most needs finding.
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

// ── The Shopify rail ────────────────────────────────────────────────────────
//
// A shopify-rail workspace's usage goes to Shopify App Pricing as a billing
// event, not to Stripe. The amounts are identical, because they come from the
// same billing_usage_day_plan(): the only difference is the call at the end.
//
// THREE THINGS SHOPIFY'S RAIL DOES DIFFERENTLY, and each is forced:
//
//   * THE TIMESTAMP IS NOW, not the usage day. A billing event outside the
//     merchant's current billing cycle is rejected PERIOD_CLOSED, and there is
//     no synchronous billing error to notice it by -- so a catch-up day sent
//     with its own date would vanish. The day it is FOR stays in our record and
//     in the event's attributes.
//   * NO LOOKUP, EVER. Shopify enforces billing-event idempotency PERMANENTLY
//     on the key we choose, and the key is derived from (company, line, day).
//     So the orphan case the Stripe rail has to hunt for -- an event created and
//     never written down -- is recovered by simply sending the same event again:
//     Shopify returns the original. The attempt row is still written first,
//     because it is what tells a person a run reached Shopify at all.
//   * THE VALUE IS CENTS. The meter is configured at $0.01 per unit, so one
//     unit is one cent and the figure on the wire is the integer the database
//     already settled. No money is converted here, which is exactly why the
//     two rails cannot drift.
const APP_EVENTS_VERSION = '2026-10';
const APP_EVENTS_URL = `https://api.shopify.com/app/${APP_EVENTS_VERSION}/events`;
const APP_EVENTS_TOKEN_URL = 'https://api.shopify.com/auth/access_token';

// The meter handle must match the one configured in the Dev Dashboard exactly,
// case included, or the event is received and never billed.
const METER_HANDLES = {
  ai: 'silo_ai_usage',
  affiliate_studio: 'silo_affiliate_studio',
};

/** The permanent idempotency key for one workspace-line-day. Shopify allows 64
 *  characters, and a uuid plus a line name plus a date does not fit, so the
 *  three are hashed -- deterministically, because the key IS the recovery. */
export async function eventKey(company, line, day) {
  const bytes = new TextEncoder().encode(`${company}|${line}|${day}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
  return `silo-usage-${hex.slice(0, 40)}`;
}

export function createHandler({
  createDb, serviceKey, stripeKey, fetcher = fetch, verifyServiceToken = async () => false,
  shopifyAppEvents = null,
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
    // The rail this workspace is on decides which credential is needed, and
    // that is not known until the database says so -- so the check moved down
    // to the dispatch rather than gating a Shopify-only run on a Stripe key.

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

    // One App Events token per call, minted on first use. It lasts an hour and
    // a call is seconds, so there is nothing to refresh; a Stripe-rail run
    // never asks for one.
    let appEventsToken = null;
    const sendEvent = async (event) => {
      if (!shopifyAppEvents?.clientId || !shopifyAppEvents?.clientSecret) {
        return { error: 'shopify_app_events_not_configured' };
      }
      if (!appEventsToken) {
        const res = await fetcher(APP_EVENTS_TOKEN_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'user-agent': 'SILO' },
          body: JSON.stringify({
            client_id: shopifyAppEvents.clientId,
            client_secret: shopifyAppEvents.clientSecret,
            grant_type: 'client_credentials',
          }),
        }).catch((e) => ({ ok: false, status: 0, _thrown: e?.message || String(e) }));
        if (!res.ok) return { error: `shopify_app_events_token_failed_${res.status || 0}` };
        const tok = await res.json().catch(() => null);
        appEventsToken = tok?.access_token ?? null;
        if (!appEventsToken) return { error: 'shopify_app_events_token_missing' };
      }
      const res = await fetcher(APP_EVENTS_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${appEventsToken}`,
          // Without a User-Agent this endpoint answers 403 with a message
          // about not having permission to access the website.
          'user-agent': 'SILO',
        },
        body: JSON.stringify(event),
      }).catch((e) => ({ ok: false, status: 0, _thrown: e?.message || String(e) }));
      if (!res.ok) {
        let detail = res._thrown ?? '';
        if (!detail && typeof res.text === 'function') detail = (await res.text().catch(() => '')).slice(0, 300);
        // 409 means the same key is still being processed: the event is landing
        // and this run must not write it down yet. Both come back as errors, so
        // the day stays unwritten and tomorrow sends the same key again.
        return { error: `shopify_app_event_failed_${res.status || 0}`, detail };
      }
      // 202 means Shopify received it. Billing validation happens afterwards
      // and is not in this response -- it is in the Dev Dashboard logs, which
      // is why the nightly reconcile compares totals rather than trusting this.
      return { ok: true, replay: String(res.headers?.get?.('idempotent-replay') ?? '') === 'true' };
    };

    while (attempts < MAX_DAYS_PER_CALL) {
      const { data: due, error: dueErr } = await db.rpc('billing_usage_next_due',
        asOf ? { p_company: input.company, p_as_of: asOf } : { p_company: input.company });
      if (dueErr) return json({ error: 'due_read_failed', detail: dueErr.message }, 503);
      // The credential this workspace's rail needs. This check used to sit at
      // the top of the function, before the rail was known; it is the same
      // check with the same answer, moved to the first moment the database has
      // said which rail this is -- so a Shopify-rail night no longer needs a
      // Stripe key, and a Stripe-rail one answers exactly as it always did.
      if (due?.rail !== 'shopify' && !stripeKey) {
        return json({ error: 'stripe_secret_not_configured_in_supabase' }, 503);
      }
      if (!due?.eligible) {
        return json({ ok: true, company: input.company, skipped: due?.reason ?? 'unknown', posted });
      }
      const lines = Array.isArray(due.due) ? due.due : [];
      if (!lines.length) break;

      for (const line of lines) {
        attempts += 1;
        const result = due.rail === 'shopify'
          ? await postShopifyDay(db, sendEvent, due, line, asOf)
          : await postOneDay(db, fetcher, stripeKey, due, line, asOf);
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

// What Stripe already holds for this workspace, line and day. Called only when
// an attempt row says a run already reached Stripe for it, and the window starts
// a day before that attempt -- the one bound that is evidence rather than a
// guess, so it can neither age an orphan out nor fail to finish. It pages to the
// END of that window; the page cap is a runaway stop for a customer something
// else is also writing invoice items to, not part of the design.
const LOOKUP_SLACK_SECONDS = 86400;
const LOOKUP_PAGES = 60;

async function existingItem(fetcher, stripeKey, due, line, day, attemptedAt) {
  const since = Math.floor(Date.parse(attemptedAt) / 1000) - LOOKUP_SLACK_SECONDS;
  const matches = [];
  let after = null;

  for (let page = 0; page < LOOKUP_PAGES; page += 1) {
    const q = new URLSearchParams({
      customer: String(due.stripe_customer_id),
      limit: '100',
      'created[gte]': String(since),
    });
    if (after) q.set('starting_after', after);

    const res = await fetcher(`https://api.stripe.com/v1/invoiceitems?${q}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${stripeKey}` },
    }).catch((e) => ({ ok: false, status: 0, _thrown: e?.message || String(e) }));
    if (!res.ok) return { error: `stripe_invoiceitem_lookup_failed_${res.status || 0}` };

    const body = await res.json().catch(() => null);
    const rows = Array.isArray(body?.data) ? body.data : [];
    for (const row of rows) {
      const m = row?.metadata || {};
      if (m.silo_company === String(due.company) && m.silo_line === String(line)
          && m.silo_usage_date === day) matches.push(row);
    }
    if (!body?.has_more || !rows.length) {
      return matches.length > 1 ? { ambiguous: matches } : { item: matches[0] ?? null };
    }
    after = rows[rows.length - 1].id;
  }

  // Six thousand invoice items since the attempt. Nothing SILO does makes that,
  // so something else is writing to this customer and the scan
  // can no longer be trusted to have seen everything. Stop: an unbilled day
  // costs a night, a double charge costs trust.
  return matches.length ? (matches.length > 1 ? { ambiguous: matches } : { item: matches[0] })
                        : { error: 'stripe_invoiceitem_lookup_incomplete' };
}

// Is the item Stripe is holding still this day? Returns null when it is, and
// otherwise what differs, in words a person can act on. The amount is the whole
// point: the database recomputes the day on every run, so the plan it hands
// over now can be a different figure from the one Stripe accepted -- and a day
// recomputed as `held` or empty comes to no charge at all, while Stripe's item
// is still on the invoice.
function reconcile(item, due, line, cents) {
  const bits = [];
  if (item.customer && String(item.customer) !== String(due.stripe_customer_id)) {
    bits.push(`Stripe's item belongs to customer ${item.customer}, not ${due.stripe_customer_id}`);
  }
  if (line.status !== 'posted') {
    bits.push(`Stripe holds ${item.amount} ${item.currency || ''} for this day, `
      + `but the day now comes to nothing to charge (${line.status})`);
  } else {
    if (Number(item.amount) !== cents) {
      bits.push(`Stripe holds ${item.amount} cents for this day, the day now comes to ${cents}`);
    }
    if (String(item.currency || 'usd') !== String(line.currency || 'usd')) {
      bits.push(`Stripe holds ${item.currency}, this day is ${line.currency || 'usd'}`);
    }
  }
  return bits.length ? bits.join('; ') : null;
}

async function postOneDay(db, fetcher, stripeKey, due, line, asOf) {
  const day = String(line.usage_date);
  const cents = Number(line.cents || 0);
  const out = { line: line.line, usage_date: day, cents, status: line.status };

  if (line.status === 'posted' && !(cents > 0)) {
    return { ...out, error: 'nothing_to_charge_on_a_posted_day' };
  }

  // Did a run already reach Stripe for this day? Asked for EVERY day, charged
  // or not: a day the database now calls held or empty may still be a day an
  // earlier run got as far as Stripe with.
  const { data: attemptedAt, error: seenErr } = await db.rpc('billing_usage_attempt_seen',
    { p_company: due.company, p_day: day, p_line: line.line });
  if (seenErr) return { ...out, error: 'attempt_read_failed', detail: seenErr.message };

  const found = attemptedAt
    ? await existingItem(fetcher, stripeKey, due, line.line, day, attemptedAt)
    : { item: null };
  if (found.error) return { ...out, error: found.error };
  if (found.ambiguous) {
    return { ...out, error: 'stripe_holds_more_than_one_item_for_this_day',
      detail: found.ambiguous.map((i) => i.id).join(', ') };
  }
  if (found.item) {
    const differs = reconcile(found.item, due, line, cents);
    if (differs) {
      // Stripe's figure and SILO's no longer agree. Writing either one down
      // would make the books say something the invoice does not.
      return { ...out, stripe_invoice_item_id: found.item.id,
        error: 'stripe_item_does_not_match_this_day', detail: differs };
    }
    // A create that landed in Stripe but was never written down. Write it down
    // now; nothing new is charged.
    return record(db, due, line, day, out, found.item.id, asOf,
      'recovered an item Stripe already held');
  }

  let invoiceItem = null;
  if (line.status === 'posted') {
    // Written down BEFORE the create, or the item it makes is one nothing can
    // find again. A failure here costs a night; skipping it costs a charge.
    const { error: noteErr } = await db.rpc('billing_usage_attempt_note',
      { p_company: due.company, p_day: day, p_line: line.line, p_cents: cents });
    if (noteErr) {
      return { ...out, error: 'attempt_note_failed_nothing_charged', detail: noteErr.message };
    }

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

  return record(db, due, line, day, out, invoiceItem, asOf);
}

// One closed day, on the Shopify rail. The shape mirrors postOneDay -- attempt
// row first, then the call, then the record -- but there is no lookup: the
// permanent idempotency key means re-sending IS the recovery.
async function postShopifyDay(db, sendEvent, due, line, asOf) {
  const day = String(line.usage_date);
  const cents = Number(line.cents || 0);
  const out = { line: line.line, usage_date: day, cents, status: line.status, rail: 'shopify' };

  if (line.status === 'posted' && !(cents > 0)) {
    return { ...out, error: 'nothing_to_charge_on_a_posted_day' };
  }

  const handle = METER_HANDLES[line.line];
  if (line.status === 'posted' && !handle) {
    return { ...out, error: `no_shopify_meter_for_line_${line.line}` };
  }

  let key = null;
  if (line.status === 'posted') {
    key = await eventKey(due.company, line.line, day);

    // Written down before the call, as on the Stripe rail. Here it is not
    // needed to FIND anything -- the key does that -- but it is still the only
    // durable evidence that a run reached Shopify, and the reconcile reads it.
    const { error: noteErr } = await db.rpc('billing_usage_attempt_note',
      { p_company: due.company, p_day: day, p_line: line.line, p_cents: cents });
    if (noteErr) {
      return { ...out, error: 'attempt_note_failed_nothing_charged', detail: noteErr.message };
    }

    const sent = await sendEvent({
      shop_id: String(due.shop_gid),
      event_handle: handle,
      // NOW, not the usage day: an event outside the current billing cycle is
      // rejected PERIOD_CLOSED and there is no error in the response to see it
      // by. The day it is for travels in the attributes instead.
      timestamp: new Date(Date.now()).toISOString(),
      idempotency_key: key,
      attributes: {
        // One unit is one cent, because the meter is priced at $0.01.
        value: cents,
        usage_date: day,
        line: line.line,
      },
    });
    if (sent.error) return { ...out, error: sent.error, detail: sent.detail ?? undefined };
    out.replayed = sent.replay === true;
  }

  return record(db, due, line, day, out, key, asOf);
}

async function record(db, due, line, day, out, invoiceItem, asOf, note = null) {
  const args = {
    p_company: due.company, p_day: day, p_line: line.line, p_status: line.status,
    p_invoice_item: invoiceItem,
    p_note: note ?? (line.status === 'held' ? 'over the monthly ceiling' : null),
  };
  if (asOf) args.p_as_of = asOf;
  const { data: recorded, error: recErr } = await db.rpc('billing_usage_record', args);
  if (recErr) {
    // Stripe may already hold the item. Say so loudly, with the id: the figures
    // are in Stripe and not in SILO, which is the one state a person must look
    // at -- and the next night's lookup is what puts it right on its own.
    return { ...out, stripe_invoice_item_id: invoiceItem,
      error: 'record_failed_after_stripe', detail: recErr.message };
  }
  return { ...out, stripe_invoice_item_id: invoiceItem, recorded: recorded?.recorded ?? null,
    repeated: recorded?.repeated ?? null, note: note ?? undefined };
}
