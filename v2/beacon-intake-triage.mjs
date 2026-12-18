// Source-neutral reconciliation for a proposed canvas batch. Callers pass
// only evidence and records they can read in the active company.
const norm = v => String(v || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const sha = v => typeof v === 'string' && /^[a-f0-9]{64}$/i.test(v) ? v.toLowerCase() : null;
function exactRecords(document, records) {
  if (document.kind === 'vendor_invoice') {
    const ref = norm(document.invoiceNumber), vendor = norm(document.vendor);
    return ref && vendor ? records.filter(r => r.kind === 'payment_request' && norm(r.invoiceNumber) === ref && norm(r.vendor) === vendor) : [];
  }
  if (document.kind === 'po_update') {
    const ref = norm(document.poNumber);
    return ref ? records.filter(r => r.kind === 'purchase_order' && norm(r.poNumber) === ref) : [];
  }
  return [];
}
function isoDay(input) {
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return null;
  const value = new Date(input + 'T00:00:00Z');
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === input ? input : null;
}

export function triageIntake(companyId, documents, rows) {
  if (!companyId) return [];
  const records = rows.filter(row => row.companyId === companyId && row.id);
  const seen = new Set();
  const seenHash = new Set();
  const proposedInvoices = new Set();
  const output = [];
  for (const doc of documents) {
    if (doc.companyId !== companyId || !doc.source?.id || !doc.source?.connector) continue;
    const origin = JSON.stringify([doc.source.connector, doc.source.id, doc.source.part || '']);
    if (seen.has(origin)) continue;
    seen.add(origin);
    const matched = exactRecords(doc, records);
    const hash = sha(doc.fileHash);
    if (hash && doc.kind === 'vendor_invoice' && seenHash.has(hash)) continue;
    if (hash && doc.kind === 'vendor_invoice') seenHash.add(hash);
    if (matched.length > 1) {
      output.push({ source: doc.source, intent: 'disambiguate', recordIds: matched.map(r => r.id) }); continue;
    }
    const record = matched[0];
    if (record) {
      const alreadyAttached = hash && (record.attachmentHashes || []).some(v => sha(v) === hash);
      const date = isoDay(doc.expectedArrival);
      const change = doc.kind === 'po_update' && date && date !== record.expectedArrival
        ? { field: 'expected_arrival_date', from: record.expectedArrival || null, to: date } : null;
      if (change || (hash && !alreadyAttached)) output.push({ source: doc.source, intent: 'review_existing', recordId: record.id, change, newDocument: Boolean(hash && !alreadyAttached) });
      else if (!alreadyAttached && doc.kind !== 'po_update') output.push({ source: doc.source, intent: 'check_existing', recordId: record.id });
      continue;
    }
    const hasInvoiceIdentity = doc.kind === 'vendor_invoice' && norm(doc.invoiceNumber) && norm(doc.vendor);
    if (hasInvoiceIdentity) {
      const key = JSON.stringify([norm(doc.vendor), norm(doc.invoiceNumber)]);
      if (proposedInvoices.has(key)) {
        output.push({ source: doc.source, intent: 'check_other_document' }); continue;
      }
      proposedInvoices.add(key);
    }
    output.push({ source: doc.source, intent: hasInvoiceIdentity ? 'prepare_payment_request' : 'needs_review' });
  }
  return output;
}
