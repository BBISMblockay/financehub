// Customer AR, not vendor AP. Access and final validation remain with the
// existing Stripe edge function; this browser surface only creates a draft.
import './invoice-request.js';

export async function invoiceContext(db, companyId, userId) {
  if (!db || !companyId || !userId) throw Error('Sign in to the company before drafting an invoice.');
  const { data: session, error: authError } = await db.auth.getUser();
  if (authError || session?.user?.id !== userId) throw Error('Your sign-in changed. Reload before continuing.');
  const [profile, permission, rail, connection] = await Promise.all([
    db.from('profiles').select('active_company_id,is_active').eq('id', userId).single(),
    db.rpc('can_manage_client_invoices'),
    db.rpc('billing_source_for_company', { p_company: companyId }),
    db.from('stripe_connect_status_v').select('company_entity_id,charges_enabled,default_currency')
      .eq('company_entity_id', companyId).maybeSingle(),
  ]);
  if (profile.error || !profile.data?.is_active || profile.data.active_company_id !== companyId) throw Error('Your active company changed. Reload before continuing.');
  if (permission.error || permission.data !== true) throw Error('This account cannot create customer invoices in this company.');
  if (rail.error || rail.data === 'shopify' || connection.error || !connection.data?.charges_enabled) throw Error('Stripe invoicing is not available for this company.');
  return connection.data;
}

export function invoiceDraftBody(form, companyId, requestId) {
  if (!/^cus_[A-Za-z0-9_]+$/.test(form.customer) || !/^[a-z]{3}$/.test(form.currency) ||
      !Number.isInteger(form.dueDays) || form.dueDays < 0 || form.dueDays > 365 ||
      !Array.isArray(form.lines) || !form.lines.length || form.lines.length > 30 ||
      form.lines.some(l => !l.description.trim() || !l.unit_amount.trim() || !Number.isSafeInteger(l.quantity) || l.quantity < 1)) {
    throw Error('Review the customer, currency, payment terms, and every line.');
  }
  return {
    action: 'create_invoice', expected_company_id: companyId, request_id: requestId,
    customer_id: form.customer, currency: form.currency, due_days: form.dueDays, memo: form.memo,
    lines: form.lines.map(l => ({ description: l.description, quantity: l.quantity, unit_amount: l.unit_amount })),
  };
}

export async function createReviewedInvoice({ db, companyId, userId, form, reviewed, ledger = globalThis.SiloInvoiceRequest }) {
  if (reviewed !== true) throw Error('Review the invoice details before creating a draft.');
  invoiceDraftBody(form, companyId, null);
  if (!ledger?.storageAvailable()) throw Error('Enable this tab’s site storage so a lost response cannot create a duplicate.');
  await invoiceContext(db, companyId, userId);
  // Must still be selectable in this workspace; never trust a model-provided
  // Stripe ID, even with an explicit create click.
  const customer = await db.from('stripe_invoice_customers').select('stripe_customer_id')
    .eq('company_entity_id', companyId).eq('stripe_customer_id', form.customer).maybeSingle();
  if (customer.error || customer.data?.stripe_customer_id !== form.customer) throw Error('That customer is no longer available. Reopen this draft.');
  // An old Edge deployment would otherwise ignore the expected-company
  // field. Fail closed until the matching native contract is deployed.
  const contract = await db.functions.invoke('stripe-invoice', {
    body: { action: 'beacon_draft_contract', expected_company_id: companyId },
  });
  if (contract.error || contract.data?.draft_contract !== 2 || contract.data?.company_entity_id !== companyId) {
    throw Error('The current invoicing service could not confirm this workspace. No draft was created.');
  }
  const key = 'silo:stripe:invoice-request:' + companyId; // same as native Invoicing
  const signature = ledger.formSignature(form);
  const marker = ledger.pending(key);
  if (marker) {
    const prior = await db.from('stripe_invoice_requests').select('status,stripe_object_id')
      .eq('request_id', marker.request_id).maybeSingle();
    // A missing or unreadable record is not enough to mint a new id after
    // losing contact. An unchanged retry keeps the original provider key.
    const decision = ledger.decide(marker, signature, prior.error || !prior.data ? 'ambiguous' : prior.data.status, prior.data?.stripe_object_id);
    if (decision.action === 'completed') {
      if (!decision.object_id) throw Error('The earlier request completed but its invoice reference is unavailable.');
      const receipt = await db.functions.invoke('stripe-invoice', {
        body: { action: 'beacon_draft_receipt', expected_company_id: companyId, request_id: decision.request_id },
      });
      if (receipt.error || !receipt.data?.invoice_id || receipt.data.stripe_invoice_id !== decision.object_id) {
        throw Error('The earlier draft still exists, but its receipt could not be confirmed. No new draft was created.');
      }
      ledger.clear(key);
      return receipt.data;
    }
    if (decision.action === 'blocked') throw Error('An earlier invoice is unresolved. Restore its exact details before trying again.');
    if (decision.action === 'fresh') ledger.clear(key);
  }
  const { request_id, durable } = ledger.begin(key, signature);
  if (!durable) throw Error('Could not safely store the invoice request. Nothing was sent.');
  const response = await db.functions.invoke('stripe-invoice', { body: invoiceDraftBody(form, companyId, request_id) });
  if (response.error || response.data?.error || !response.data?.invoice_id || !response.data?.stripe_invoice_id) {
    throw Error('The invoice draft was not confirmed. Retry with these same details; Beacon will keep the same request reference.');
  }
  ledger.clear(key);
  return response.data;
}

export async function mountCustomerInvoice(root, ctx) {
  const d = root.ownerDocument;
  const node = (tag, text, cls) => {
    const item = d.createElement(tag);
    if (text) item.textContent = text;
    if (cls) item.className = cls;
    return item;
  };
  const sheet = node('section', '', 'tc-sheet tc-native-work');
  sheet.setAttribute('aria-label', 'Customer invoice draft');
  const title = node('h2', 'Draft a customer invoice', 'tc-headline');
  const note = node('p', 'Review the customer and line items. Creating a draft never finalizes or emails it.');
  const status = node('p', 'Checking invoicing access…', 'tc-muted');
  status.setAttribute('role', 'status');
  sheet.append(title, note, status);
  root.replaceChildren(sheet);
  const { db, companyId, userId } = ctx;
  try {
    const connection = await invoiceContext(db, companyId, userId);
    const list = await db.from('stripe_invoice_customers').select('stripe_customer_id,name,email')
      .eq('company_entity_id', companyId).order('name').limit(500);
    if (list.error) throw Error('Customers could not be loaded. Reopen the workspace to retry.');
    if (!list.data?.length) throw Error('This company has no available invoice customers yet.');
    const form = node('form', '', 'tc-canvas-build');
    const fields = node('div', '', 'tc-tracker-controls');
    const field = (host, title, input) => {
      const label = node('label', title); label.append(input); host.append(label); return input;
    };
    const customer = field(fields, 'Customer', node('select'));
    const placeholder = node('option', 'Choose a customer'); placeholder.value = ''; customer.append(placeholder);
    customer.required = true;
    for (const row of list.data) {
      if (!/^cus_[A-Za-z0-9_]+$/.test(row.stripe_customer_id)) continue;
      const o = node('option', [row.name, row.email].filter(Boolean).join(' · ') || row.stripe_customer_id);
      o.value = row.stripe_customer_id; customer.append(o);
    }
    const currency = field(fields, 'Currency', node('input')); currency.maxLength = 3; currency.required = true;
    currency.value = String(connection.default_currency || 'usd').toUpperCase(); currency.pattern = '[A-Za-z]{3}';
    const dueDays = field(fields, 'Payment terms (days)', node('input')); dueDays.type = 'number'; dueDays.min = 0; dueDays.max = 365; dueDays.value = 30; dueDays.required = true;
    const memo = field(fields, 'Memo (optional)', node('input')); memo.maxLength = 500;
    form.append(fields, node('h3', 'Line items'));
    const lineHost = node('div'); form.append(lineHost);
    const footer = node('div', '', 'tc-row');
    const add = node('button', 'Add line', 'bcn-btn bcn-btn--ghost'); add.type = 'button';
    const submit = node('button', 'Create Stripe draft', 'bcn-btn bcn-btn--primary'); submit.type = 'submit';
    const reviewed = node('input'); reviewed.type = 'checkbox'; reviewed.required = true;
    let rows = [], busy = false;
    const addLine = () => {
      if (busy || rows.length >= 30) return;
      reviewed.checked = false;
      const wrapper = node('div', '', 'tc-tracker-controls');
      const description = field(wrapper, 'Description', node('input')); description.required = true; description.maxLength = 500;
      const quantity = field(wrapper, 'Quantity', node('input')); quantity.type = 'number'; quantity.min = 1; quantity.value = 1; quantity.required = true;
      const unitAmount = field(wrapper, 'Unit price in invoice currency', node('input')); unitAmount.inputMode = 'decimal'; unitAmount.required = true; unitAmount.maxLength = 24;
      const remove = node('button', 'Remove line', 'bcn-btn bcn-btn--ghost'); remove.type = 'button';
      const row = { description, quantity, unitAmount, remove };
      remove.addEventListener('click', () => {
        if (busy || rows.length === 1) return;
        rows = rows.filter(x => x !== row); wrapper.remove(); reviewed.checked = false;
        add.disabled = false; rows.forEach(x => { x.remove.disabled = rows.length === 1; });
      });
      wrapper.append(remove); lineHost.append(wrapper); rows.push(row);
      add.disabled = rows.length >= 30; rows.forEach(x => { x.remove.disabled = rows.length === 1; });
    };
    addLine();
    add.addEventListener('click', addLine);
    form.addEventListener('input', ev => { if (ev.target !== reviewed) reviewed.checked = false; });
    const confirmation = node('label', 'I reviewed the customer and invoice details. '); confirmation.append(reviewed);
    footer.append(add, submit); form.append(confirmation, footer);
    sheet.insertBefore(form, status);
    status.textContent = 'Nothing has been created.';
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      if (busy || !form.reportValidity()) return;
      const values = { customer: customer.value, currency: currency.value.toLowerCase(), dueDays: Number(dueDays.value), memo: memo.value,
        lines: rows.map(r => ({ description: r.description.value.trim(), quantity: Number(r.quantity.value), unit_amount: r.unitAmount.value.trim() })) };
      busy = true; submit.disabled = add.disabled = true;
      status.textContent = 'Creating the reviewed draft…';
      try {
        const receipt = await createReviewedInvoice({ ...ctx, form: values, reviewed: reviewed.checked });
        form.remove();
        title.textContent = receipt.partial ? 'An earlier Stripe draft needs review' : 'Customer invoice draft created';
        const result = receipt.partial
          ? 'Stripe created an invoice, but the attempt did not finish. Review it before taking any action.'
          : 'No invoice was finalized or sent by this action.';
        const total = Number.isSafeInteger(receipt.total_cents) && receipt.currency
          ? (receipt.minor_per_major
              ? (receipt.total_cents / receipt.minor_per_major).toFixed(receipt.minor_per_major === 1 ? 0 : 2) +
                ' ' + receipt.currency.toUpperCase()
              : receipt.total_cents + ' minor units (' + receipt.currency.toUpperCase() + ')')
          : 'Not confirmed';
        status.textContent = result + ' Stripe status: ' + (receipt.status || 'Not confirmed') +
          ' · Stripe total: ' + total + ' · Reference: ' + (receipt.invoice_id || receipt.stripe_invoice_id);
      } catch (e) { status.textContent = e.message || 'Could not confirm the invoice draft.'; }
      finally { busy = false; submit.disabled = false; add.disabled = rows.length >= 30; }
    });
  } catch (e) { status.textContent = e.message || 'Cannot open invoicing in this company.'; }
}
