/* What happens to a vendor's invoice after its email, on SILO's canvas: the
 * bill a person adds from the file they choose, and where that bill stands.
 * It ends before bill pay: the receipt here is a look at what would go, and to
 * where. Nothing in this file sends, approves or pays.
 *
 * The form, its duplicate check, its submit and its files are Payment Request's
 * own (beacon-payment-workspace.js). The address and the files are read by the
 * bill-pay action's own query, so this shows what that action would use.
 *
 * Only this company's own switch turns it on: entities.meta.invoice_workflow = 'on'.
 */
import { numbersIn } from './record-links.mjs?v=5';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (v) => (v === null || v === undefined || typeof v === 'object' ? '' : String(v));
const el = (tag, cls, words) => { const n = document.createElement(tag); if (cls) n.className = cls; if (words !== undefined && words !== null) n.textContent = String(words); return n; };
const btn = (label, cls, on) => { const b = el('button', 'bcn-btn ' + cls, label); b.type = 'button'; b.addEventListener('click', on); return b; };
const day = (v) => { const d = /^\d{4}-\d{2}-\d{2}$/.test(text(v)) ? new Date(v + 'T12:00:00') : new Date(text(v) || NaN); return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };
const money = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? '' : Number(v).toLocaleString('en-US', { style: 'currency', currency: 'USD' }));

/** Whether an email reads as one about an invoice at all. */
export const aboutInvoice = (said) => /\b(?:invoices?|bills?|statements?)\b/i.test(said.words) || numbersIn(said.words).some((n) => n.led === 'bill');

const SENDS = ['forwarded_to_bill_pay', 'forwarded_to_melio'];
/** Whether a bill went to bill pay, whoever that is: its log, the older mark on
 *  the bill, or the claim its send took. A claim left at sending is neither, and
 *  finding nothing is only "no" for one who may read its log (`sees`). */
export function sentBy(bill, log, claim, sees) {
  const mine = (log || []).filter((a) => a.payment_request_id === bill.id && SENDS.includes(a.activity_type)).map((a) => text(a.created_at)).sort();
  const c = (claim || []).find((x) => x.payment_request_id === bill.id);
  if (mine.length || text(bill.melio_forwarded_at) || (c && c.state === 'sent')) return { state: 'sent', at: mine[mine.length - 1] || text(bill.melio_forwarded_at) || text(c && c.sent_at) };
  return c ? { state: 'unconfirmed', at: text(c.claimed_at) } : { state: sees === true ? 'no' : 'unseen', at: '' };
}
/** Where a bill stands, each a fact of its own: approved is not sent, and sent
 *  is not paid. `bill.sent` is what sentBy said. */
export function standing(bill) {
  const w = text(bill.workflow_status).trim().toLowerCase() || 'new', { state, at } = bill.sent, on = day(at) && ' ' + day(at);
  const pay = { key: 'bill_pay', words: state === 'sent' ? 'Sent to bill pay' + on : state === 'unconfirmed' ? 'Bill pay not confirmed' + on : state === 'unseen' ? 'Bill pay not visible to you' : 'Not sent to bill pay', done: state === 'sent' };
  const steps = [{ key: 'submitted', words: 'Submitted', done: true }];
  if (w === 'rejected' || w === 'cancelled') return [...steps, { key: w, words: w[0].toUpperCase() + w.slice(1), done: true }, ...(state === 'sent' || state === 'unconfirmed' ? [pay] : [])];
  const approved = w === 'approved' || w === 'paid';
  steps.push({ key: 'approval', words: approved ? 'Approved' : w === 'needs_info' ? 'Needs information' : 'Waiting for approval', done: approved });
  steps.push(pay);
  if (w === 'paid') steps.push({ key: 'paid', words: 'Marked paid', done: true });
  return steps;
}
/** Its receipt is only for one that is approved, and surely has not gone yet. */
export const receiptFor = (bill) => text(bill.workflow_status).trim().toLowerCase() === 'approved' && bill.completed !== true && bill.sent.state === 'no';

/** o = { db, companyId, userId } */
export function create(o) {
  /** Each bill with whether it was sent. One that cannot be read stops it: it
   *  is never taken for not sent. */
  async function withSent(bills) {
    const ids = bills.map((b) => b.id);
    if (!ids.length) return bills;
    const from = (t, cols) => o.db.from(t).select(cols).eq('company_entity_id', o.companyId).in('payment_request_id', ids);
    // The log answers with nothing, not an error, for one who may not read it:
    // that is an admin, or who raised the bill or has it.
    const [admin, whose, log, claim] = await Promise.all([o.db.rpc('is_admin_user'), o.db.from('payment_requests').select('id,created_by,assigned_to').eq('company_entity_id', o.companyId).in('id', ids),
      from('payment_request_activity', 'payment_request_id,activity_type,created_at').in('activity_type', SENDS), from('payment_request_forward_claims', 'payment_request_id,state,claimed_at,sent_at')]);
    if (admin.error || whose.error || log.error || claim.error) throw Error('Bill pay could not be read');
    const own = new Set((whose.data || []).filter((b) => b.created_by === o.userId || b.assigned_to === o.userId).map((b) => b.id));
    return bills.map((b) => ({ ...b, sent: sentBy(b, log.data, claim.data, admin.data === true || own.has(b.id)) }));
  }
  const one = async (id) => {
    const r = await o.db.from('payment_requests').select('id,invoice_number,vendor_name,amount_due,due_date,workflow_status,completed,melio_forwarded_at').eq('company_entity_id', o.companyId).eq('id', id).maybeSingle();
    if (r.error || !r.data) throw Error('This bill could not be read');
    return (await withSent([r.data]))[0];
  };
  /** The address and files the bill-pay action itself would use, only read. */
  async function facts(id) {
    const got = await o.db.from('silo_action_capabilities').select('inputs').eq('capability', 'forward_bills').maybeSingle();
    const query = !got.error && got.data && got.data.inputs && got.data.inputs['x-facts'];
    if (typeof query !== 'string' || !ID.test(id) || !ID.test(o.companyId)) throw Error('Bill pay could not be read');
    const r = await o.db.rpc('chat_run_readonly_query', { query: query.split('{{company}}').join(`'${o.companyId}'::uuid`).split('{{record}}').join(`'${id}'::uuid`), p_offset: 0 });
    if (r.error || !Array.isArray(r.data) || !r.data.length) throw Error('Bill pay could not be read');
    return r.data;
  }
  async function receipt(host, id, changed, seen) {
    host.replaceChildren(el('p', 'sb-muted', 'Reading…'));
    const mine = host._turn = (host._turn || 0) + 1;
    try {
      const [bill, to] = await Promise.all([one(id), facts(id)]);
      if (host._turn !== mine) return;
      if (!receiptFor(bill)) { host.replaceChildren(); changed(); return; }
      const card = el('section', 'rl-receipt'), head = el('header'), dl = el('dl');
      card.setAttribute('data-bill-receipt', id); card.setAttribute('aria-label', 'Bill pay receipt');
      const pill = el('span', 'bcn-pill', 'Not sent'); pill.setAttribute('data-receipt-state', '');
      head.append(el('b', null, 'Bill pay receipt'), pill);
      const rows = [...to.map((f) => [text(f.label), text(f.value)]), ['Vendor', text(bill.vendor_name)], ['Invoice', text(bill.invoice_number)], ['Amount', money(bill.amount_due)], ['Due', day(bill.due_date)]];
      for (const [k, v] of rows) dl.append(el('dt', null, k), el('dd', null, v || 'Not set'));
      card.append(head, dl);
      // Shown when the bill above it says the same.
      seen(bill, () => { if (host._turn === mine) host.replaceChildren(card); });
    } catch (e) {
      if (host._turn !== mine) return;
      const p = el('p', 'sb-error', e.message); p.setAttribute('role', 'status');
      host.replaceChildren(p, btn('Try again', 'bcn-btn--ghost', () => void receipt(host, id, changed, seen)));
    }
  }
  return {
    fits: aboutInvoice, withSent,
    /** Under a bill: where it stands. `changed` reads it again, `seen`
     *  takes it as the receipt just read it, and then shows that receipt. */
    line(bill, changed, seen) {
      const box = el('div', 'rl-stand'), ol = el('ol', 'rl-steps'), host = el('div'); box.setAttribute('data-bill-steps', bill.id);
      for (const s of standing(bill)) { const li = el('li', s.done ? 'is-done' : '', s.words); li.setAttribute('data-step', s.key); ol.append(li); }
      box.append(ol);
      if (receiptFor(bill)) { const b = btn('Bill pay receipt', 'bcn-btn--ghost', () => { if (host.childNodes.length) { host._turn = (host._turn || 0) + 1; host.replaceChildren(); } else void receipt(host, bill.id, changed, seen); }); b.setAttribute('data-bill-receipt-open', ''); box.append(b, host); }
      return box;
    },
    /** Payment Request's own form, here. `saved(id, whole)` once AP has it. */
    add(saved) {
      const host = el('div', 'rl-add'), form = el('div'); host.setAttribute('data-bill-add', ''); host.append(form);
      form.append(el('p', 'sb-muted', 'Opening…'));
      let gone = false;
      const ready = import('./beacon-payment-workspace.js?v=steps').then((m) => (gone ? null : m.openPaymentWorkspace(form, { db: o.db, companyId: o.companyId, userId: o.userId, onSubmitted: saved })))
        .catch(() => { form.replaceChildren(el('p', 'sb-error', 'The form could not be opened. Reload and try again.')); return null; });
      return { node: host, busy: async () => !!(await ready)?.busy, close() { gone = true; void ready.then((c) => c && c.dispose()); } };
    },
  };
}

if (typeof window !== 'undefined') window.SiloBillSteps = Object.freeze({ create });
