// An exact invoice id outranks broad vendor search. All reads use the
// authenticated caller; no signed URLs, storage paths, or source changes.
export function invoiceLookupIntent(question) {
  const text = String(question || '').trim().split(/\n\n(?:What the person sees on SILO's Today page|About:)/, 1)[0].trim();
  if (text.length > 260 || /[;\r\n]/.test(text) ||
      /\b(?:create|draft|send|pay|upload|edit|delete|cancel|compare|approve|reissue|update|duplicate)\b/i.test(text)) return null;
  if (!/^(?:please\s+)?(?:pull|show|find|look up|open|check|get|what|where|can you|could you|do we have|invoice|vendor invoice)\b/i.test(text)) return null;
  const candidate = [...text.matchAll(/\binvoice\s*(?:number\s*|no\.?\s*)?#?\s*([a-z0-9][a-z0-9-]{2,39})\b/gi)]
    .map(m => m[1]).filter(s => /\d/.test(s));
  if (candidate.length !== 1 || /\b(?:and|or)\s+#?\d{3,}/i.test(text)) return null;
  const forVendor = text.match(/\bfor\s+([^,;\r\n]{2,80}),\s*(?:the\s+)?invoice\b/i);
  const fromVendor = text.match(/\binvoice\b[^,;\r\n]{0,65}\s+(?:from|for)\s+([^?!,;\r\n]{2,80})[?!]?$/i);
  return { reference: candidate[0], vendor: String(forVendor?.[1] || fromVendor?.[1] || '').trim() };
}
const md = value => String(value ?? '').replace(/[\\`*_[\]<>#|]/g, '\\$&').replace(/\s+/g, ' ').trim().slice(0, 250);
const vendorKey = value => String(value || '').toLowerCase().replace(/\b(?:llc|inc|ltd|corp)\b/g, '').replace(/[^a-z0-9]/g, '');
const requestLink = id => '/v2/request_manager.html?request=' + encodeURIComponent(String(id));

export async function lookupInvoice(caller, company, intent) {
  if (!company || !intent?.reference) return null;
  const ref = intent.reference;
  // Variants remain exact comparisons, never a substring or recent vendor
  // list. The active-company predicate is a second scoping check beside RLS.
  const variants = [...new Set([ref, ref.toUpperCase(), ref.toLowerCase()].flatMap(n => [n, '#' + n]))];
  const { data: found, error } = await caller.from('payment_requests')
    .select('id,invoice_number,vendor_name,vendor_name_manual,amount_due,due_date,workflow_status,file_name,file_path,file_url')
    .eq('company_entity_id', company).in('invoice_number', variants).limit(6);
  if (error || !found?.length) return null;
  const named = vendorKey(intent.vendor);
  const nameOf = row => row.vendor_name_manual || row.vendor_name || 'Vendor not shown';
  const vendors = named ? found.filter(row => vendorKey(nameOf(row)) === named) : found;
  const options = rows => rows.slice(0, 5).map(row =>
    '- [' + md(nameOf(row)) + ' · #' + md(String(row.invoice_number).replace(/^#/, '')) + '](' + requestLink(row.id) + ')'
      + (row.due_date ? ' · due ' + md(row.due_date) : '')).join('\n');
  if (found.length >= 6 || vendors.length !== 1) {
    const explanation = !vendors.length ? 'I found this invoice number under a different vendor in SILO. Check the vendor before taking action.'
      : 'More than one SILO request uses this invoice number. Pick the matching request before taking action.';
    return { answer: explanation + '\n\n' + options(vendors.length ? vendors : found) };
  }

  const row = vendors[0];
  const { data: files, error: filesError } = await caller.from('payment_request_files')
    .select('file_name').eq('company_entity_id', company).eq('payment_request_id', row.id).limit(8);
  const docs = [...new Set([row.file_name, ...(files || []).map(f => f.file_name)].filter(Boolean))];
  const humanAmount = row.amount_due != null && Number.isFinite(Number(row.amount_due))
    ? new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(row.amount_due)) + ' amount due' : null;
  const heading = '[' + md(nameOf(row)) + ' invoice #' + md(String(row.invoice_number).replace(/^#/, '')) + '](' + requestLink(row.id) + ')';
  const facts = [humanAmount, row.due_date ? 'due ' + md(row.due_date) : '', row.workflow_status ? 'SILO status: ' + md(row.workflow_status) : ''].filter(Boolean);
  const detail = docs.length ? '\n\nAttachments in Request Manager:\n' + docs.map(name => '- ' + md(name)).join('\n')
    : row.file_path || row.file_url ? '\n\nOpen Request Manager to see the linked attachment.'
    : filesError ? '\n\nI couldn’t verify the attachment list. Open Request Manager to check.'
    : '\n\nNo attachment is visible on this request with your current access.';
  return { answer: heading + (facts.length ? ' · ' + facts.join(' · ') : '') + detail };
}
