// Narrow native edit: change ONLY an existing PO's expected arrival date.
// Keep the before/after review and refuse to overwrite an intervening change.
export function arrivalDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

export async function saveReviewedArrival({ db, companyId, userId, po, next, reviewed }) {
  if (!reviewed || !po?.id || po.company_entity_id !== companyId || !arrivalDay(next) ||
      po.expected_arrival_date === next) throw Error('Review a different valid arrival date for the selected PO.');
  const session = await db.auth.getUser();
  if (session.error || session.data?.user?.id !== userId) throw Error('Your sign-in changed. Reload before saving.');
  const [profile, mayEdit, switchedOn] = await Promise.all([
    db.from('profiles').select('active_company_id,is_active').eq('id', userId).single(),
    db.rpc('po_builder_can_write'),
    // The workspace may have switched this action off for this person since review.
    db.rpc('silo_operation_on_for_me', { p_capability: 'set_po_arrival' })
  ]);
  if (switchedOn.error || switchedOn.data !== true) throw Error('Changing a PO arrival date is turned off for you in this workspace.');
  if (profile.error || !profile.data?.is_active || profile.data.active_company_id !== companyId ||
      mayEdit.error || mayEdit.data !== true) throw Error('Purchasing access could not be verified in this company.');
  let change = db.from('po_headers').update({ expected_arrival_date: next })
    .eq('id', po.id).eq('company_entity_id', companyId);
  change = po.expected_arrival_date == null ? change.is('expected_arrival_date', null) : change.eq('expected_arrival_date', po.expected_arrival_date);
  const { data, error } = await change.select('id,po_name,expected_arrival_date').maybeSingle();
  if (error) throw Error('Could not confirm the update. Find the PO again to see its current date.');
  if (data?.id !== po.id || data.expected_arrival_date !== next) throw Error('The PO was changed or is no longer editable. Find it again before saving.');
  return data;
}

export function mountPoArrival(root, context, intent) {
  const doc = root.ownerDocument;
  const node = (tag, content, cls) => {
    const el = doc.createElement(tag);
    if (content) el.textContent = content;
    if (cls) el.className = cls;
    return el;
  };
  const panel = node('section', '', 'tc-sheet tc-native-work'); panel.setAttribute('aria-label', 'Change PO arrival date');
  const title = node('h2', 'Change a PO arrival date', 'tc-headline');
  const form = node('form', '', 'tc-canvas-build');
  const row = node('div', '', 'tc-tracker-controls');
  const field = (caption, control) => { const l = node('label', caption); l.append(control); row.append(l); return control; };
  const poName = field('Exact PO number', node('input')); poName.maxLength = 100; poName.value = intent?.poName || ''; poName.required = true;
  const next = field('New expected arrival date', node('input')); next.type = 'date'; next.value = arrivalDay(intent?.next) || ''; next.required = true;
  const before = node('p', 'Find the existing PO to see its current arrival date.');
  const find = node('button', 'Find PO', 'bcn-btn bcn-btn--ghost'); find.type = 'button';
  const save = node('button', 'Update arrival date', 'bcn-btn bcn-btn--primary'); save.type = 'submit'; save.disabled = true;
  const status = node('p', 'Nothing changed yet.', 'tc-muted'); status.setAttribute('role', 'status');
  const actions = node('div', '', 'tc-row'); actions.append(find, save);
  form.append(row, before, actions); panel.append(title, form, status); root.replaceChildren(panel);
  let found = null, busy = false;
  function redraw() {
    const date = arrivalDay(next.value);
    before.textContent = found
      ? found.po_name + ': ' + (found.expected_arrival_date || 'No arrival date') + (date ? ' → ' + date : '')
      : 'Find the existing PO to see its current arrival date.';
    save.disabled = busy || !found || !date || found.expected_arrival_date === date;
  }
  poName.addEventListener('input', () => { found = null; redraw(); });
  next.addEventListener('input', redraw);
  async function lookup() {
    const name = poName.value.trim();
    if (!name || busy || !context.companyId || !context.db) return;
    busy = true; find.disabled = true; found = null; redraw();
    try {
      const result = await context.db.from('po_headers').select('id,company_entity_id,po_name,expected_arrival_date')
        .eq('company_entity_id', context.companyId).eq('po_name', name).limit(2);
      if (poName.value.trim() !== name) return;
      if (result.error) throw Error('Could not look up that PO.');
      if (result.data?.length !== 1) throw Error('No single visible PO matches that number. Check the exact PO number.');
      found = result.data[0]; status.textContent = 'Review the current and proposed dates before updating.';
    } catch (e) { status.textContent = e.message; }
    finally { busy = false; find.disabled = false; redraw(); }
  }
  find.addEventListener('click', lookup);
  if (poName.value) void lookup();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || save.disabled || !form.reportValidity()) return;
    const chosen = found, day = next.value;
    busy = true; find.disabled = true; redraw();
    try {
      const receipt = await saveReviewedArrival({ ...context, po: chosen, next: day, reviewed: true });
      form.remove(); title.textContent = 'Arrival date updated';
      status.textContent = receipt.po_name + ' now shows ' + receipt.expected_arrival_date + '.';
    } catch (e) { status.textContent = e.message; found = null; }
    finally { busy = false; find.disabled = false; redraw(); }
  });
}
