// Read-only inline Beacon preview of an existing native Shipments draft.
// This uses the same native RPC as Shipments, under the user's active workspace.
// It never creates a receipt, acknowledges it, or applies a stock change.
const UUID_RE = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const PO_RE = /^PO[- ]?([0-9]{1,12})$/i;

export function matchBeaconReceivingPreview(question) {
  if (typeof question !== 'string' || question.length > 180) return null;
  const m = question.trim().match(/^(?:please )?(?:open|show|preview|review)(?: me)? (?:the )?(?:(?:pending |draft )?(?:receiving|receipt) draft|pending receipt|receiving preview)(?: for)? (.+?)[.!?]?$/i);
  if (!m) return null;
  const ref = m[1].trim();
  const po = ref.match(PO_RE);
  if (po) return { po: po[1] };
  if (UUID_RE.test(ref)) return { draftId: ref.toLowerCase() };
  return null;
}

export async function readBeaconReceivingPreview(caller, request) {
  if (!request || !(/^\d{1,12}$/.test(request.po ?? '') || UUID_RE.test(request.draftId ?? ''))) return null;
  const byId = UUID_RE.test(request.draftId ?? '');
  try {
    const { data, error } = await caller.rpc('silo_receiving_pending_drafts');
    if (error || !Array.isArray(data)) return null;
    const drafts = new Map();
    for (const row of data) {
      if (row?.state !== 'pending' || typeof row.draft_id !== 'string' || !UUID_RE.test(row.draft_id)) continue;
      const id = row.draft_id.toLowerCase();
      const po = typeof row.po_name === 'string' ? row.po_name.trim().match(PO_RE)?.[1] : null;
      if (byId ? id === request.draftId.toLowerCase() : po === request.po) {
        drafts.set(id, { label: po ? 'PO-' + po : 'Pending receipt', row });
      }
    }
    if (!drafts.size) return { status: 'not_found', answer: 'No matching pending receipt draft is visible in this workspace. Nothing was changed.' };
    if (drafts.size !== 1) return { status: 'ambiguous', answer: 'More than one draft matches this PO. Open Shipments to choose the receipt, or give me the draft ID. Nothing was changed.' };
    const [draftId, {label, row}] = drafts.entries().next().value;
    // Do not return source text/URLs, notes, vendor contact, actor, or other RPC fields.
    // Labels are plain text, not source-controlled links or markdown.
    const safeLabel = (x) => typeof x === 'string' ? x.replace(/[^\p{L}\p{N} .,#/+:-]/gu, ' ').trim().slice(0, 100) : '';
    const qty = (x) => typeof x === 'number' && Number.isFinite(x) ? x : null;
    if (!Array.isArray(row.lines)) return null;
    const lines = row.lines.slice(0, 12).map((line) => ({
      sku: safeLabel(line?.sku), title: safeLabel(line?.title), variant: safeLabel(line?.variant),
      receiving: qty(line?.qty), ordered: qty(line?.ordered),
    }));
    const totals = { lines: row.lines.length, receiving: qty(row.totals?.units_receiving) };
    const displayQty = (value) => value == null ? 'unknown' : String(value);
    const list = lines.map((line) => '- ' + ([line.sku, line.title, line.variant].filter(Boolean).join(' / ') || 'Unnamed line')
      + ': ' + displayQty(line.receiving) + ' receiving, ' + displayQty(line.ordered) + ' ordered');
    const remainder = totals.lines > lines.length ? '\n\nShowing the first ' + lines.length + ' lines.' : '';
    return {
      status: 'preview', draftId, label, lines, totals,
      answer: '**Pending receipt for ' + label + '**\n\n' + displayQty(totals.receiving) + ' units across ' + totals.lines + ' lines.\n\n'
        + list.join('\n') + remainder + '\n\nPreview only. Confirm or reject in Shipments. Nothing was changed.',
    };
  } catch {
    return null;
  }
}
