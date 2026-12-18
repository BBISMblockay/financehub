const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function poDraftArgs({ companyId, requestId, factoryId, productId, qty, unitCost, notes }) {
  if (![companyId, requestId, factoryId, productId].every(v => typeof v === 'string' && ID.test(v)) ||
      !Number.isInteger(qty) || qty < 1 || qty > 100000 ||
      !/^\d{1,7}(?:\.\d{1,4})?$/.test(unitCost) || Number(unitCost) > 1000000) {
    throw Error('Choose a factory and catalog SKU, then review the positive quantity and valid unit cost.');
  }
  return { p_company_id: companyId, p_request_id: requestId, p_factory_id: factoryId, p_product_id: productId,
    p_quantity: qty, p_unit_cost: unitCost, p_notes: String(notes || '').trim().slice(0, 1000) };
}

export async function saveReviewedPo({ db, userId, reviewed, ...form }) {
  if (reviewed !== true) throw Error('Review the purchase order draft before saving.');
  const args = poDraftArgs(form);
  const auth = await db.auth.getUser();
  if (auth.error || auth.data?.user?.id !== userId) throw Error('Your sign-in changed. Reload before saving.');
  const result = await db.rpc('beacon_save_catalog_po_draft', args);
  if (result.error || result.data?.po_header_id !== form.requestId) {
    throw Error(result.error?.message || 'The draft was not confirmed. Retry with the same details.');
  }
  return result.data;
}

export async function mountPoDraft(root, seed, { db, companyId, userId }) {
  const d = root.ownerDocument;
  const node = (tag, value, cls) => {
    const n = d.createElement(tag);
    if (value) n.textContent = value;
    if (cls) n.className = cls;
    return n;
  };
  const sheet = node('section', '', 'tc-sheet tc-native-work');
  sheet.setAttribute('aria-label', 'Purchase order draft');
  const title = node('h2', 'Draft a purchase order', 'tc-headline');
  const intro = node('p', 'Choose the exact factory and catalog item. Saving creates a SILO draft, not a shipment or a factory email.');
  const status = node('p', 'Checking purchasing access…', 'tc-muted'); status.setAttribute('role', 'status');
  sheet.append(title, intro, status); root.replaceChildren(sheet);
  try {
    if (!ID.test(companyId || '') || !userId) throw Error('Sign in to a company before drafting an order.');
    // Mirrors the source page's purchasing role and company-scoped factory list.
    const [allowed, factories] = await Promise.all([
      db.rpc('po_builder_can_write'),
      db.from('factories').select('id,factory_name').eq('company_entity_id', companyId).eq('is_active', true).order('factory_name').limit(500),
    ]);
    if (allowed.error || allowed.data !== true || factories.error) throw Error('Purchasing access could not be verified for this workspace.');
    const form = node('form', '', 'tc-canvas-build');
    const fields = node('div', '', 'tc-tracker-controls');
    const field = (label, control) => { const l = node('label', label); l.append(control); fields.append(l); return control; };
    const option = (label, value) => { const o = node('option', label); o.value = value; return o; };
    const factory = field('Factory', node('select')); factory.required = true; factory.append(option('Choose factory', ''));
    for (const row of factories.data || []) factory.append(option(row.factory_name, row.id));
    const sku = field('Exact SKU', node('input')); sku.maxLength = 100; sku.value = seed?.sku || '';
    const product = field('Catalog item', node('select')); product.required = true; product.append(option('Look up a catalog item first', ''));
    const quantity = field('Order quantity', node('input')); quantity.type = 'number'; quantity.min = 1; quantity.max = 100000; quantity.required = true;
    const cost = field('Unit cost (PO currency)', node('input')); cost.type = 'text'; cost.inputMode = 'decimal'; cost.required = true; cost.maxLength = 14;
    const notes = field('Notes (optional)', node('input')); notes.maxLength = 1000;
    const lookup = node('button', 'Find SKU', 'bcn-btn bcn-btn--ghost'); lookup.type = 'button';
    const confirm = node('input'); confirm.type = 'checkbox'; confirm.required = true;
    const checkLabel = node('label', 'I reviewed the factory, SKU, quantity, and cost. '); checkLabel.append(confirm);
    const save = node('button', 'Save SILO draft', 'bcn-btn bcn-btn--primary'); save.type = 'submit';
    const actions = node('div', '', 'tc-row'); actions.append(lookup, save);
    form.append(fields, checkLabel, actions); sheet.insertBefore(form, status);
    status.textContent = 'Nothing has been saved.';
    let busy = false, results = [];
    // A pending browser key survives reloads. Retry the exact same values
    // rather than mint a second header after an ambiguous response.
    const storeKey = 'silo:beacon:catalog-po:' + companyId + ':' + userId;
    sku.addEventListener('input', () => { product.replaceChildren(option('Find an exact SKU', '')); results = []; });
    form.addEventListener('input', e => { if (e.target !== confirm) confirm.checked = false; });
    lookup.addEventListener('click', async () => {
      const current = sku.value.trim();
      if (!current || busy) return;
      lookup.disabled = true;
      try {
        const found = await db.from('products_master').select('id,sku,product_title,variant_title,unit_cost')
          .eq('company_entity_id', companyId).eq('sku', current).limit(20);
        if (sku.value.trim() !== current) return;
        if (found.error) throw Error('Could not read this SKU.');
        results = found.data || [];
        product.replaceChildren(option('Choose exact variant', ''), ...results.map(r => option(
          [r.sku, r.product_title, r.variant_title].filter(Boolean).join(' · '), r.id)));
        confirm.checked = false;
        status.textContent = results.length ? 'Select the matching catalog item.' : 'No matching SKU in this company.';
      } catch (e) { status.textContent = e.message; }
      finally { lookup.disabled = false; }
    });
    product.addEventListener('change', () => {
      const selected = results.find(r => r.id === product.value);
      if (selected && cost.value === '' && selected.unit_cost != null) cost.value = String(selected.unit_cost);
    });
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      if (busy || lookup.disabled || !form.reportValidity()) return;
      const formValues = { companyId, factoryId: factory.value, productId: product.value, qty: Number(quantity.value), unitCost: cost.value.trim(), notes: notes.value };
      const reviewed = confirm.checked;
      busy = true; save.disabled = lookup.disabled = true;
      try {
        const storage = d.defaultView.sessionStorage;
        const signature = JSON.stringify(formValues);
        const pending = JSON.parse(storage.getItem(storeKey) || 'null');
        if (pending && pending.signature !== signature) throw Error('A previous draft is not confirmed. Restore its details to retry without creating a duplicate.');
        const requestId = pending?.requestId || d.defaultView.crypto.randomUUID();
        poDraftArgs({ ...formValues, requestId });
        storage.setItem(storeKey, JSON.stringify({ requestId, signature }));
        const receipt = await saveReviewedPo({ db, userId, reviewed, ...formValues, requestId });
        storage.removeItem(storeKey);
        form.remove(); title.textContent = receipt.repeated ? 'Existing PO found' : 'Purchase order draft saved';
        status.textContent = (receipt.po_name || receipt.po_header_id) + ' · ' + receipt.status + ' · Nothing was sent by this action.';
      } catch (e) { status.textContent = e.message || 'Could not confirm a saved purchase order.'; }
      finally { busy = false; save.disabled = lookup.disabled = false; }
    });
  } catch (e) { status.textContent = e.message || 'Cannot open purchasing in this workspace.'; }
}
