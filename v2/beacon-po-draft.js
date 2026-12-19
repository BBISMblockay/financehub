const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const COST = /^\d{1,7}(?:\.\d{1,4})?$/;

/* A PO with its lines, checked the way beacon_save_po_draft_lines checks it
 * (20261219041000), so a bad line is refused here before a request id is
 * spent. A line may have no cost yet, as in PO Builder. */
export function poLinesArgs({ companyId, requestId, factoryId, lines, notes }) {
  if (![companyId, requestId, factoryId].every(v => typeof v === 'string' && ID.test(v)) ||
      !Array.isArray(lines) || lines.length < 1 || lines.length > 50) {
    throw Error('Choose a factory and at least one catalog line.');
  }
  const seen = new Set();
  const out = lines.map(l => {
    const cost = String(l?.unitCost ?? '').trim();
    if (!ID.test(l?.productId || '') || !Number.isInteger(l.qty) || l.qty < 1 || l.qty > 100000 ||
        (cost && (!COST.test(cost) || Number(cost) > 1000000))) {
      throw Error('Each line needs a catalog item, a positive quantity and, if known, a valid unit cost.');
    }
    if (seen.has(l.productId)) throw Error('Each catalog item appears once. Change its quantity instead.');
    seen.add(l.productId);
    return cost ? { product_id: l.productId, quantity: l.qty, unit_cost: Number(cost) } : { product_id: l.productId, quantity: l.qty };
  });
  return { p_company_id: companyId, p_request_id: requestId, p_factory_id: factoryId, p_lines: out,
    p_notes: String(notes || '').trim().slice(0, 1000) };
}

export async function saveReviewedPo({ db, userId, reviewed, ...form }) {
  if (reviewed !== true) throw Error('Review the purchase order draft before saving.');
  const args = poLinesArgs(form);
  const auth = await db.auth.getUser();
  if (auth.error || auth.data?.user?.id !== userId) throw Error('Your sign-in changed. Reload before saving.');
  const result = await db.rpc('beacon_save_po_draft_lines', args);
  if (result.error || result.data?.po_header_id !== form.requestId) {
    throw Error(result.error?.message || 'The draft was not confirmed. Retry with the same details.');
  }
  return result.data;
}

/* seed: what the person named, handed over by the model as a PREFILL
 * ({ factory, sku, quantity }). Nothing is trusted from it: the factory must
 * be one of this workspace's, the SKU is looked up, and the person presses. */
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
  const status = node('p', 'Checking purchasing access…', 'tc-muted'); status.setAttribute('role', 'status');
  sheet.append(title, status); root.replaceChildren(sheet);
  try {
    if (!ID.test(companyId || '') || !userId) throw Error('Sign in to a company before drafting an order.');
    const [allowed, factories] = await Promise.all([
      db.rpc('po_builder_can_write'),
      db.from('factories').select('id,factory_name').eq('company_entity_id', companyId).eq('is_active', true).order('factory_name').limit(500),
    ]);
    if (allowed.error || allowed.data !== true || factories.error) throw Error('Purchasing access could not be verified for this workspace.');
    const form = node('form', '', 'tc-canvas-build');
    const head = node('div', '', 'tc-tracker-controls');
    const field = (host, label, control) => { const l = node('label', label); l.append(control); host.append(l); return control; };
    const option = (label, value) => { const o = node('option', label); o.value = value; return o; };
    const factory = field(head, 'Factory', node('select')); factory.required = true; factory.append(option('Choose factory', ''));
    for (const row of factories.data || []) factory.append(option(row.factory_name, row.id));
    const named = String(seed?.factory || '').trim().toLowerCase();
    const match = named ? (factories.data || []).filter(r => String(r.factory_name || '').trim().toLowerCase() === named) : [];
    if (match.length === 1) factory.value = match[0].id;
    const linesHost = node('div', '', 'tc-po-lines');
    const lines = [];
    const addLine = (prefill = {}) => {
      const row = node('div', '', 'tc-tracker-controls tc-po-line');
      row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Line ' + (lines.length + 1));
      const sku = field(row, 'Exact SKU', node('input')); sku.maxLength = 100; sku.value = prefill.sku || '';
      const product = field(row, 'Catalog item', node('select')); product.required = true; product.append(option('Look up a catalog item first', ''));
      const quantity = field(row, 'Order quantity', node('input')); quantity.type = 'number'; quantity.min = 1; quantity.max = 100000; quantity.required = true;
      if (Number.isInteger(prefill.quantity)) quantity.value = String(prefill.quantity);
      const cost = field(row, 'Unit cost (optional)', node('input')); cost.type = 'text'; cost.inputMode = 'decimal'; cost.maxLength = 14;
      const lookup = node('button', 'Find SKU', 'bcn-btn bcn-btn--ghost'); lookup.type = 'button';
      const remove = node('button', 'Remove line', 'bcn-btn bcn-btn--ghost'); remove.type = 'button';
      row.append(lookup, remove);
      const line = { row, sku, product, quantity, cost, lookup, results: [] };
      sku.addEventListener('input', () => { product.replaceChildren(option('Find an exact SKU', '')); line.results = []; });
      lookup.addEventListener('click', () => find(line));
      remove.addEventListener('click', () => {
        if (lines.length < 2) return;
        lines.splice(lines.indexOf(line), 1); row.remove(); confirm.checked = false;
      });
      product.addEventListener('change', () => {
        const selected = line.results.find(r => r.id === product.value);
        if (selected && cost.value === '' && selected.unit_cost != null) cost.value = String(selected.unit_cost);
      });
      lines.push(line); linesHost.append(row);
      return line;
    };
    const find = async (line) => {
      const current = line.sku.value.trim();
      if (!current || line.lookup.disabled) return;
      line.lookup.disabled = true;
      try {
        const found = await db.from('products_master').select('id,sku,product_title,variant_title,unit_cost')
          .eq('company_entity_id', companyId).eq('sku', current).limit(20);
        if (line.sku.value.trim() !== current) return;
        if (found.error) throw Error('Could not read this SKU.');
        line.results = found.data || [];
        line.product.replaceChildren(option('Choose exact variant', ''), ...line.results.map(r => option(
          [r.sku, r.product_title, r.variant_title].filter(Boolean).join(' · '), r.id)));
        if (line.results.length === 1) { line.product.value = line.results[0].id; line.product.dispatchEvent(new d.defaultView.Event('change')); }
        confirm.checked = false;
        status.textContent = line.results.length ? 'Check each line, then save.' : `No ${current} in this company.`;
      } catch (e) { status.textContent = e.message; }
      finally { line.lookup.disabled = false; }
    };
    const more = node('button', 'Add line', 'bcn-btn bcn-btn--ghost'); more.type = 'button';
    const notes = field(head, 'Notes (optional)', node('input')); notes.maxLength = 1000;
    const confirm = node('input'); confirm.type = 'checkbox'; confirm.required = true;
    const checkLabel = node('label', 'I reviewed the factory and every line. '); checkLabel.append(confirm);
    const save = node('button', 'Save SILO draft', 'bcn-btn bcn-btn--primary'); save.type = 'submit';
    const actions = node('div', '', 'tc-row'); actions.append(more, save);
    form.append(head, linesHost, checkLabel, actions); sheet.insertBefore(form, status);
    const first = addLine({ sku: seed?.sku, quantity: seed?.quantity });
    more.addEventListener('click', () => { addLine(); confirm.checked = false; });
    status.textContent = named && match.length !== 1 ? `No single factory called ${seed.factory}. Choose one.` : 'Nothing has been saved.';
    if (first.sku.value.trim()) void find(first);
    let busy = false;
    // A pending browser key survives reloads. Retry the exact same values
    // rather than mint a second header after an ambiguous response.
    const storeKey = 'silo:beacon:catalog-po:' + companyId + ':' + userId;
    form.addEventListener('input', e => { if (e.target !== confirm) confirm.checked = false; });
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      if (busy || lines.some(l => l.lookup.disabled) || !form.reportValidity()) return;
      const formValues = { companyId, factoryId: factory.value, notes: notes.value,
        lines: lines.map(l => ({ productId: l.product.value, qty: Number(l.quantity.value), unitCost: l.cost.value.trim() })) };
      const reviewed = confirm.checked;
      busy = true; save.disabled = more.disabled = true;
      try {
        const storage = d.defaultView.sessionStorage;
        const signature = JSON.stringify(formValues);
        const pending = JSON.parse(storage.getItem(storeKey) || 'null');
        if (pending && pending.signature !== signature) throw Error('A previous draft is not confirmed. Restore its details to retry without creating a duplicate.');
        const requestId = pending?.requestId || d.defaultView.crypto.randomUUID();
        poLinesArgs({ ...formValues, requestId });
        storage.setItem(storeKey, JSON.stringify({ requestId, signature }));
        const receipt = await saveReviewedPo({ db, userId, reviewed, ...formValues, requestId });
        storage.removeItem(storeKey);
        form.remove(); title.textContent = receipt.repeated ? 'Existing PO found' : 'Purchase order draft saved';
        status.textContent = (receipt.po_name || receipt.po_header_id) + ' · ' + receipt.status + ' · '
          + (receipt.lines || formValues.lines.length) + ' lines · Nothing was sent.';
        // PO Builder edits it from here: the same PO, not a second form.
        const open = node('a', 'Open in PO Builder', 'bcn-btn bcn-btn--ghost');
        open.href = '/v2/po-builder.html?po_id=' + encodeURIComponent(receipt.po_header_id);
        sheet.append(open);
      } catch (e) { status.textContent = e.message || 'Could not confirm a saved purchase order.'; }
      finally { busy = false; save.disabled = more.disabled = false; }
    });
  } catch (e) { status.textContent = e.message || 'Cannot open purchasing in this workspace.'; }
}
