/* Equal-length prior window and same-calendar YoY for Marketing suite KPI
   compare. Pure helpers: no DOM, no Supabase. Campaigns drill already does the
   equal-length prior in marketing-explorer-panel.js; Overview and Attribution
   share this copy so the three surfaces agree on what "prior" means. */

export function isIsoDay(v) {
  try {
    return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
      && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
  } catch { return false; }
}

export function addDays(isoStr, n) {
  if (!isIsoDay(isoStr) || !Number.isFinite(n)) throw Error('Invalid day shift');
  const d = new Date(isoStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function spanDays(start, end) {
  if (!isIsoDay(start) || !isIsoDay(end)) throw Error('Invalid day range');
  return Math.round((Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86400000) + 1;
}

/** Immediate prior window of the same inclusive length. */
export function equalLengthPrior(start, end) {
  const n = spanDays(start, end);
  return { start: addDays(start, -n), end: addDays(start, -1) };
}

/** Same calendar start/end shifted back one year (handles leap-day by clamping). */
export function priorYear(start, end) {
  const shift = (day) => {
    const [y, m, d] = day.split('-').map(Number);
    const prev = new Date(Date.UTC(y - 1, m - 1, d));
    // Feb 29 → Feb 28 in a non-leap year rather than rolling into March.
    if (prev.getUTCMonth() !== m - 1) prev.setUTCDate(0);
    return prev.toISOString().slice(0, 10);
  };
  if (!isIsoDay(start) || !isIsoDay(end)) throw Error('Invalid day range');
  return { start: shift(start), end: shift(end) };
}

export function resolveCompareRange(mode, start, end) {
  if (!mode || mode === 'off') return null;
  if (mode === 'prior') return equalLengthPrior(start, end);
  if (mode === 'yoy') return priorYear(start, end);
  throw Error('Unsupported compare mode');
}

/** Signed percent change. null when either side is missing or prior is 0. */
export function deltaPct(current, prior) {
  if (current == null || prior == null || !Number.isFinite(current) || !Number.isFinite(prior)) return null;
  if (prior === 0) return current === 0 ? 0 : null;
  return (current - prior) / Math.abs(prior);
}

/**
 * Compact ▲/▼ label for KPI footnotes and table cells.
 * lowerIsBetter flips which direction is "good" for styling callers; the
 * glyph still follows the signed change.
 */
export function formatDelta(current, prior, { digits = 1, empty = 'no prior' } = {}) {
  const pct = deltaPct(current, prior);
  if (pct == null) return empty;
  const arrow = pct >= 0 ? '▲' : '▼';
  return `${arrow} ${(Math.abs(pct) * 100).toFixed(digits)}%`;
}

export const COMPARE_MODES = [
  { value: 'off', label: 'No compare' },
  { value: 'prior', label: 'Prior period' },
  { value: 'yoy', label: 'Same period last year' },
];
