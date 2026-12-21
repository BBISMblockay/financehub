// Canvas review: approve one payment request (20261221010000). The person
// finds the bill by its invoice number, sees vendor, amount and due date, and
// presses Approve; beacon_approve_payment_request approves it only while it
// still has exactly those three and the status they saw.

const OPEN = ['new', 'in_review', 'needs_info'];

export function approvable(bill) {
  return Boolean(bill?.id) && OPEN.includes(bill.workflow_status || 'new') && bill.completed !== true;
}

export function approveArgs(bill) {
  return { p_id: bill.id, p_vendor: bill.vendor_name ?? null,
    p_amount: bill.amount_due == null ? null : Number(bill.amount_due), p_due: bill.due_date ?? null,
    p_status: bill.workflow_status || 'new' };
}

export function mountPaymentApprove(root, ctx, intent = {}) {
  const d = root.ownerDocument;
  const node = (tag, text = '', cls = '') => { const n = d.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; return n; };
  const panel = node('section', '', 'tc-sheet tc-native-work');
  panel.setAttribute('data-native-work', 'payment_approve');
  const title = node('h2', 'Approve a payment request', 'tc-headline');
  const row = node('div', '', 'tc-tracker-controls');
  const label = node('label', 'Invoice number');
  const name = node('input'); name.maxLength = 150; name.value = intent.name || ''; label.append(name); row.append(label);
  const find = node('button', 'Find', 'bcn-btn bcn-btn--ghost'); find.type = 'button';
  const pick = node('select'); pick.setAttribute('aria-label', 'Payment request');
  const facts = node('p', '', 'bcn-mono');
  const approve = node('button', 'Approve', 'bcn-btn bcn-btn--primary'); approve.type = 'button'; approve.disabled = true;
  const open = node('a', 'Open Request Manager', 'bcn-btn bcn-btn--ghost');
  open.href = '/v2/request_manager.html'; open.target = '_blank'; open.rel = 'noopener noreferrer';
  const actions = node('div', '', 'tc-row'); actions.append(find, pick, approve, open);
  const status = node('p', 'Nothing changed yet.', 'tc-muted'); status.setAttribute('role', 'status');
  panel.append(title, row, actions, facts, status);
  root.replaceChildren(panel);

  let rows = [], bill = null, busy = false, seq = 0;
  const clear = (text) => { pick.replaceChildren(Object.assign(node('option', text), { value: '' })); bill = null; show(); };
  function show() {
    facts.textContent = bill ? [bill.vendor_name || 'No vendor', bill.amount_due == null ? 'No amount' : String(bill.amount_due),
      bill.due_date ? 'due ' + bill.due_date : 'no due date', bill.workflow_status || 'new'].join(' · ') : '';
    approve.disabled = busy || !approvable(bill);
    if (bill && !approvable(bill)) status.textContent = 'This request is not waiting for approval.';
  }
  async function lookup() {
    const term = name.value.trim();
    if (!term || !ctx.db || !ctx.companyId) return;
    const mine = ++seq;
    clear('Looking up…');
    const r = await ctx.db.from('payment_requests').select('id,invoice_number,vendor_name,amount_due,due_date,workflow_status,completed')
      .eq('company_entity_id', ctx.companyId).ilike('invoice_number', '%' + term.replace(/[\\%_]/g, (c) => '\\' + c) + '%')
      .order('created_at', { ascending: false }).limit(25);
    if (mine !== seq) return;
    if (r.error) { clear('Could not look these up'); return; }
    rows = r.data || [];
    clear(rows.length ? 'Choose' : 'No match');
    for (const x of rows) pick.append(Object.assign(node('option', [x.invoice_number, x.vendor_name, x.amount_due].filter((v) => v != null).join(' · ')), { value: x.id }));
  }
  name.addEventListener('input', () => { seq += 1; clear('Find a request'); });
  find.addEventListener('click', lookup);
  pick.addEventListener('change', () => { bill = rows.find((x) => x.id === pick.value) || null; status.textContent = bill ? 'Check vendor, amount and due date before approving.' : ''; show(); });
  approve.addEventListener('click', async () => {
    if (busy || !approvable(bill)) return;
    busy = true; show();
    try {
      const r = await ctx.db.rpc('beacon_approve_payment_request', approveArgs(bill));
      if (r.error) throw Error(/turned off/i.test(r.error.message || '') ? 'Approving is turned off for you in this workspace.'
        : 'Not approved: the request changed since you looked, or it is not yours to approve. Find it again.');
      row.remove(); find.remove(); pick.remove(); approve.remove();
      title.textContent = 'Approved';
      status.textContent = (r.data?.invoice_number || 'The request') + ' is approved for payment.';
    } catch (e) { status.textContent = e.message; bill = null; }
    finally { busy = false; show(); }
  });
  clear('Find a request');
  if (name.value) void lookup();
}
