// Shopify's three privacy webhooks. Pure apart from what is passed in, so node
// can run it (scripts/tests/shopify-privacy-webhook.test.mjs). What each one
// erases, and the rules for a customer two stores share, are in the database:
// 20261230220000_shopify_privacy_redaction.sql.
//
//   customers/data_request -> recorded; a person answers the merchant. Nothing
//                             is sent automatically.
//   customers/redact       -> every copy of that customer from that store,
//                             found by id, by email alone, or by the orders
//                             Shopify lists.
//   shop/redact            -> the connections that uninstall ended are closed
//                             and the store's customers erased, for each
//                             company with no live connection of its own.
//                             Order, payout and product records are KEPT; that
//                             is an open retention question, not a finding
//                             that they are out of scope.
//
// shop/redact names a shop, never an installation, and arrives 48 hours after
// the uninstall. Shopify does not document that a reinstall cancels it, so a
// store that came back is recognised here (shopify_close_uninstalled).
import { normalizeShopDomain, webhookSigningApp } from './shopify-auth-lib.mjs';

export const REDACT_DELAY_MS = 48 * 60 * 60 * 1000;
// Shopify stops listening after five seconds and sends it again.
const ANSWER_WITHIN_MS = 3500;
// What is left after that goes on in the background, inside the worker's life.
const BACKGROUND_MS = 300_000;

const id = (v) => { const s = String(v ?? '').trim(); return /^\d+$/.test(s) ? s : null; };
const ids = (v) => (Array.isArray(v) ? v : []).map(id).filter(Boolean);

/** What a privacy webhook asks for, from its topic and payload. */
export function planPrivacyRequest(topic, payload) {
  const shop = normalizeShopDomain(payload?.shop_domain);
  if (!['customers/data_request', 'customers/redact', 'shop/redact'].includes(topic)) {
    return { action: 'ignore', note: `unknown topic ${topic}` };
  }
  if (!shop) return { action: 'ignore', note: 'payload has no myshopify.com shop_domain' };
  if (topic === 'shop/redact') return { action: 'redact_shop', shop };
  const customerId = id(payload?.customer?.id);
  const mail = String(payload?.customer?.email ?? '').trim().toLowerCase();
  const email = mail.includes('@') ? mail : null;
  if (topic === 'customers/data_request') {
    const orders = ids(payload?.orders_requested).length;
    return { action: 'record_only', shop,
      note: 'A person must send the merchant what SILO holds for this customer from this store: orders and draft orders '
        + `(name, email, Shopify id, draft notes, order details${orders ? `; ${orders} order(s) are listed` : ''}), the customer record `
        + '(name, email, phone, city, state, country, tags, marketing consent, totals), and any affiliate finds, prospects and '
        + `outreach built from it. Returns imported from Redo are held separately (name, email, comments).${customerId ? '' : ' There is no customer id: match by email and by the listed orders.'}` };
  }
  const orderIds = ids(payload?.orders_to_redact);
  if (!customerId && !email && !orderIds.length) {
    return { action: 'record_only', shop, note: 'No customer id, email or order to match. A person must find and erase this customer.' };
  }
  return { action: 'redact_customer', shop, customerId, email, orderIds };
}

/** What is kept of the request. An erasure that worked must not leave the
 *  person's email and phone in its own log. */
export function loggedPayload(plan, payload) {
  if (plan.action !== 'redact_customer') return payload;
  return { shop_id: payload?.shop_id ?? null, shop_domain: payload?.shop_domain ?? null,
    customer: { id: plan.customerId }, orders_to_redact: plan.orderIds, matched_by_email: !!plan.email };
}

/** When Shopify first raised the event; now, when it does not say. */
function raisedAt(triggeredAt, now) {
  const t = Date.parse(triggeredAt ?? '');
  return Number.isFinite(t) ? Math.min(t, now) : now;
}

/** The latest moment the uninstall behind a shop/redact can have happened.
 *  A retry carries the original time. The header is not signed: absent,
 *  unreadable or in the future reads as now, and one in the past only makes
 *  more connections count as reinstalled. */
export function uninstalledBy(triggeredAt, now) {
  return new Date(raisedAt(triggeredAt, now) - REDACT_DELAY_MS).toISOString();
}

/** Whether Shopify said when. A guess closes connections, as before, but is
 *  not logged as the time of the uninstall. */
export function timeGiven(triggeredAt, now) {
  return Date.parse(triggeredAt ?? '') <= now;
}

export function createHandler({ createDb, env, now = () => Date.now(), waitUntil = null, answerWithinMs = ANSWER_WITHIN_MS, backgroundMs = BACKGROUND_MS }) {
  return async (req) => {
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    const raw = new Uint8Array(await req.arrayBuffer());
    const app = await webhookSigningApp(raw, req.headers.get('X-Shopify-Hmac-Sha256'), env);
    if (!app) return new Response('Unauthorized', { status: 401 });
    const started = now();

    const topic = String(req.headers.get('X-Shopify-Topic') ?? '').trim();
    let payload = {};
    try { payload = JSON.parse(new TextDecoder().decode(raw)) ?? {}; } catch { /* ignored below */ }
    const plan = planPrivacyRequest(topic, payload);
    const db = createDb();
    const call = async (fn, args) => {
      const { data, error } = await db.rpc(fn, args);
      if (error) throw new Error(`${fn}: ${error.message}`);
      return data ?? {};
    };

    let companyId = null;
    const leftBy = plan.action === 'redact_shop' ? uninstalledBy(req.headers.get('X-Shopify-Triggered-At'), now()) : null;
    const leftGiven = timeGiven(req.headers.get('X-Shopify-Triggered-At'), now());
    const log = async (status, rows, note) => {
      const { error } = await db.from('shopify_compliance_requests').insert({
        topic: topic || '(none)', shop_domain: plan.shop ?? null, company_entity_id: companyId, action: plan.action,
        status, rows_redacted: rows, uninstalled_by: leftGiven ? leftBy : null, payload: loggedPayload(plan, payload), note: note || null,
        handled_at: ['needs_response', 'in_progress', 'error'].includes(status) ? null : new Date(now()).toISOString(),
      });
      if (error) throw new Error(`shopify_compliance_requests: ${error.message}`);
    };

    let rows = 0;
    let unfinished = false;
    try {
      let status = 'ignored';
      let note = plan.note ?? null;
      if (plan.shop) {
        const { data, error } = await db.from('shopify_connections').select('company_entity_id').eq('shop_domain', plan.shop).order('is_active', { ascending: false }).limit(1);
        if (error) throw new Error(`shopify_connections: ${error.message}`);
        companyId = data?.[0]?.company_entity_id ?? null;
      }
      if (plan.action === 'record_only') {
        status = 'needs_response';
      } else if (plan.action === 'redact_customer') {
        rows = (await call('shopify_redact_customer', {
          p_shop: plan.shop, p_customer_id: plan.customerId, p_email: plan.email, p_order_ids: plan.orderIds,
          p_requested_at: new Date(raisedAt(req.headers.get('X-Shopify-Triggered-At'), now())).toISOString(),
        })).rows ?? 0;
        status = 'redacted';
      } else if (plan.action === 'redact_shop') {
        const shut = await call('shopify_close_uninstalled', {
          p_shop: plan.shop, p_app: app, p_uninstalled_by: leftBy,
        });
        let kept = 0;
        const run = async (until) => {
          for (;;) {
            const step = await call('shopify_redact_shop_step', { p_shop: plan.shop, p_limit: 500 });
            rows += step.rows ?? 0;
            kept = step.kept_companies ?? 0;
            if (step.done === true) return true;
            if (now() >= until) return false;
          }
        };
        const outcome = () => [kept && !rows ? 'kept' : 'redacted',
          kept ? `${kept} workspace(s) hold a live connection to this store and kept its data${shut.reinstalled ? '; the app was installed again after this uninstall' : ''}.` : null];
        if (await run(started + answerWithinMs)) {
          [status, note] = outcome();
        } else {
          // Not a 200 until it is all gone: Shopify's retry is what resumes
          // this if the background run dies.
          unfinished = true;
          status = 'in_progress';
          note = 'More rows are left; a retry carries on from here.';
          waitUntil?.((async () => {
            try { if (await run(started + backgroundMs)) await log(outcome()[0], rows, outcome()[1]); }
            catch (e) { await log('error', rows, String(e?.message ?? e)).catch(() => {}); }
          })());
        }
      }
      // The log row is the only record that a data request needs a person's
      // answer, so a failed insert is a failure and Shopify sends it again.
      await log(status, rows, note);
    } catch (e) {
      await log('error', rows, String(e?.message ?? e)).catch(() => {});
      return new Response('Error', { status: 500 });
    }
    return unfinished ? new Response('In progress', { status: 503 }) : new Response('OK');
  };
}
