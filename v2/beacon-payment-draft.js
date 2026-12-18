// Same-device handoff to Payment Request 2. No document upload, submission,
// or AI call runs in Beacon. The native form owns duplicate review and AP submit.
import { FIELD_NAMES, documentMime, applySuggestions } from './payment-request2-core.js';
import { saveDraft } from './payment-request2-drafts.js';

export async function verifyPaymentDraftContext(db, companyId, userId) {
  if (!db || !companyId || !userId) throw Error('Sign in to your company before continuing.');
  const session = await db.auth.getUser();
  if (session.error || session.data?.user?.id !== userId) throw Error('Your sign-in changed. Reload before continuing.');
  const [profile, membership] = await Promise.all([
    db.from('profiles').select('is_active,active_company_id').eq('id', userId).single(),
    db.from('entity_memberships').select('entity_id').eq('user_id', userId).eq('entity_id', companyId).maybeSingle(),
  ]);
  if (profile.error || !profile.data?.is_active || profile.data.active_company_id !== companyId ||
      membership.error || membership.data?.entity_id !== companyId) throw Error('Your company access could not be verified. Reload before continuing.');
  return session.data.user;
}

export function paymentDraft(fields, file, localRead, email, makeId = () => crypto.randomUUID()) {
  if (!file || !documentMime(file) || !file.size || file.size > 10 * 1024 * 1024) throw Error('Choose a PDF or image up to 10 MB.');
  const primaryId = makeId();
  const values = Object.fromEntries(FIELD_NAMES.map(k => [k, String(fields[k] ?? '')]));
  values.requester_email = email || '';
  values.request_type = 'invoice_vendor_payment';
  values.currency = 'USD';
  return {
    id: makeId(), revision: 0, status: 'draft', fields: values, primaryId, poNames: [], appliedPos: [], applied: {},
    files: [{ id: primaryId, name: file.name, type: file.type, blob: file }],
    reviewed: false, suggestion: localRead?.suggestion || null, localRead: localRead || null,
  };
}

export function mountPaymentDraft(root, { db, userId, companyId }) {
  const d = root.ownerDocument;
  const node = (tag, value, cls) => {
    const el = d.createElement(tag);
    if (value) el.textContent = value;
    if (cls) el.className = cls;
    return el;
  };
  const section = node('section', '', 'tc-sheet tc-native-work');
  section.append(node('h2', 'Payment request draft', 'tc-headline'),
    node('p', 'Add a vendor invoice. Read details on this device, review them, then continue in Payment Request. Nothing is submitted to AP here.'));
  const source = node('label', 'Invoice PDF or image');
  const fileInput = node('input');
  fileInput.type = 'file';
  fileInput.accept = '.pdf,.png,.jpg,.jpeg,.webp';
  source.append(fileInput);
  const tray = node('div', '', 'tc-tracker-controls');
  const fields = {};
  for (const [key, caption, type, max] of [
    ['vendor_name', 'Payee', 'text', 300], ['invoice_number', 'Invoice number', 'text', 200],
    ['amount_due', 'Amount requested (USD)', 'text', 30], ['due_date', 'Due date', 'date', 10],
  ]) {
    const label = node('label', caption);
    const input = node('input');
    input.type = type;
    if (type === 'text') input.maxLength = max;
    if (key === 'amount_due') input.inputMode = 'decimal';
    label.append(input);
    fields[key] = input;
    tray.append(label);
  }
  const values = () => Object.fromEntries(Object.entries(fields).map(([k, input]) => [k, input.value]));
  const feedback = node('p', 'Drop a PDF/image here, or choose a file.', 'tc-muted');
  feedback.setAttribute('role', 'status');
  const controls = node('div', '', 'tc-row');
  const read = node('button', 'Read invoice on this device', 'bcn-btn bcn-btn--ghost');
  const next = node('button', 'Continue to Payment Request', 'bcn-btn bcn-btn--primary');
  read.type = next.type = 'button';
  read.disabled = next.disabled = true;
  controls.append(read, next);
  section.append(source, tray, feedback, controls);
  root.replaceChildren(section);
  let file, localRead, busy = false;
  const setBusy = value => {
    busy = value; read.disabled = next.disabled = busy || !file; fileInput.disabled = busy;
    for (const input of Object.values(fields)) input.disabled = busy;
  };
  function select(files) {
    if (busy || !files?.length) return;
    if (files.length !== 1 || !documentMime(files[0]) || !files[0].size || files[0].size > 10 * 1024 * 1024) {
      feedback.textContent = 'Choose one PDF or image up to 10 MB.'; return;
    }
    file = files[0]; localRead = null;
    for (const input of Object.values(fields)) input.value = '';
    feedback.textContent = file.name + ' · not uploaded';
    setBusy(false);
  }
  fileInput.addEventListener('change', () => select(fileInput.files));
  section.addEventListener('dragover', event => { if (Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault(); });
  section.addEventListener('drop', event => {
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    select(event.dataTransfer.files);
  });
  read.addEventListener('click', async () => {
    if (busy || !file) return;
    setBusy(true);
    feedback.textContent = 'Reading the invoice on this device…';
    try {
      const { readDocumentOnDevice } = await import('./payment-request2-reader-browser.js');
      localRead = await readDocumentOnDevice({ name: file.name, blob: file }, { progress: p => { feedback.textContent = p; } });
      const { fields: suggested } = applySuggestions(values(), localRead.suggestion);
      for (const [key, input] of Object.entries(fields)) input.value = suggested[key] ?? '';
      feedback.textContent = localRead.suggestion?.currency && localRead.suggestion.currency !== 'USD'
        ? 'This document is not in USD. Ask AP to resolve the currency before submitting.'
        : 'Check suggestions against the original. Missing details can be entered in Payment Request.';
    } catch (error) { feedback.textContent = String(error?.message || 'Could not read this invoice. You can still continue and enter details manually.'); }
    finally { setBusy(false); }
  });
  next.addEventListener('click', async () => {
    if (!file || busy) return;
    const formValues = values();
    setBusy(true);
    try {
      const user = await verifyPaymentDraftContext(db, companyId, userId);
      const draft = paymentDraft(formValues, file, localRead, user.email);
      if (!root.isConnected) return;
      await saveDraft(`${companyId}:${userId}`, draft);
      if (root.isConnected) d.defaultView.location.assign('/v2/purchase_request2.html?localDraft=' + encodeURIComponent(draft.id));
    } catch (error) { feedback.textContent = String(error?.message || 'Could not continue to Payment Request.'); }
    finally { setBusy(false); }
  });
}
