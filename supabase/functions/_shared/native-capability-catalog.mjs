// Shared navigation metadata, never a grant or an execution registry.
// A row describes one already implemented native operation. The destination
// continues to enforce its own workspace and actor permissions.
const rows = [
  ['po_save_draft', 'Purchasing', 'Create or edit a purchase-order draft', '/v2/po-builder.html',
    'Save from PO Builder; SKU, factory, quantity and unit cost belong on the reviewed draft. This is not the approval card for emailing an existing PO.',
    /\b(?:draft|prepare|build|create|save|edit)\b.{0,55}\b(?:purchase orders?|p\.?o\.?s?)\b|\b(?:purchase order|po)\s+draft\b/i],
  ['po_send_existing', 'Purchasing', 'Email an existing purchase order', '/v2/po-builder.html',
    'An eligible existing PO can use the separate Ask SILO approval card; the draft and email are different operations. Never say it was queued or sent without a real card or receipt.',
    /\b(?:send|email|resend)\b.{0,45}\b(?:purchase orders?|pos?)\b/i],
  ['receiving_confirm', 'Purchasing', 'Review and confirm a receiving draft', '/v2/shipments.html',
    'Open Shipments to review the receiving draft and confirm there. Do not claim Beacon confirmed a receipt.',
    /\b(?:confirm|review|post)\b.{0,35}\b(?:receiving draft|goods receipt|shipment receipt)\b/i],
  ['ap_forward_bill_pay', 'Finance AP', 'Forward an existing payment request to bill pay', '/v2/request_manager.html',
    'Use the existing Request Manager control after verifying the request. Forwarding is external delivery, not payment, and must not be claimed from chat.',
    /\b(?:forward|send)\b.{0,55}\b(?:melio|bill pay)\b/i],
  ['ar_create_invoice', 'Finance AR', 'Create a customer invoice', '/v2/invoicing.html',
    'Use Invoicing for a customer invoice. Ask only for missing customer or line details; never substitute the vendor invoice/payment-request workflow.',
    /\b(?:create|draft|prepare|build)\b.{0,55}\b(?:(?:customer|sales|stripe) invoices?|invoices? (?:to|for) (?:a |the )?customer)\b/i],
  ['ar_send_invoice', 'Finance AR', 'Send an existing customer invoice', '/v2/invoicing.html',
    'Use Invoicing to review the existing invoice, recipient and sending readiness first. Preparing a draft is not sending it.',
    /\b(?:send|email|deliver)\b.{0,55}\b(?:(?:customer|sales|stripe) invoices?|invoices? (?:to|for) (?:a |the )?customer)\b/i],
  ['report_schedule_email', 'Reporting', 'Configure a saved report email schedule', '/v3/dashboard.html',
    'Open the saved dashboard/report’s email schedule control. Verify report, recipients and cadence. This is distinct from a private build’s recurring review.',
    /\b(?:schedul\w*|recurr\w*|weekly|daily)\b.{0,55}\b(?:report|dashboard)\b|\b(?:report|dashboard)\b.{0,35}\b(?:schedule|weekly email|daily email)\b/i],
  ['affiliate_pause_code', 'Affiliates', 'Pause one affiliate discount code', '/v2/affiliates/studio-next.html',
    'Review the exact code in Affiliate Studio. Pausing one code is not retiring it, changing the pinned link, pausing the affiliate or voiding commission history.',
    /\b(?:pause|resume)\b.{0,55}\baffiliate (?:discount )?code\b|\b(?:pause|resume)\b.{0,35}\b(?:discount )?code\b.{0,25}\baffiliate\b/i],
];

const ORIGIN = 'https://get-silo.com';
const catalog = rows.map(([id, suite, operation, route, note, match]) =>
  Object.freeze({ id, suite, operation, href: ORIGIN + route, note, match }));

export function listNativeCapabilityGuidance() {
  // Don't expose regex implementation or mutate a shared object in the guide.
  return catalog.map(({ match: _match, ...row }) => ({ ...row }));
}

export function buildNativeCapabilitySection(question) {
  // Only the bounded user utterance, never the appended Today context.
  const text = String(question ?? '').split(/\n\n(?:What the person sees on SILO's Today page|About:)/, 1)[0].slice(0, 900);
  const relevant = catalog.filter(row => row.match.test(text)).slice(0, 3);
  if (!relevant.length) return '';
  return [
    '## Relevant native SILO paths (navigation, not authority)',
    'These pages exist. If no authorized in-chat action succeeded, give the exact page link and what remains; do not say the product cannot do it, or claim an operation was prepared, saved, sent or scheduled. Page permissions still apply.',
    ...relevant.map(row => '- ' + row.operation + ': ' + row.href + ' — ' + row.note),
  ].join('\n');
}
