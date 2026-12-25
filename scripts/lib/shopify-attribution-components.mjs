// Shopify's own gross sales, discounts and returns, per order and day, kept beside the
// published net ledger so the parts can be compared as well as the total.
//
// COMPARISON ONLY. Nothing here is read by a sales figure, and it runs after the day's
// ledger has published: a failure here records "unavailable" and never costs the ledger.
import { cents, DEFAULT_MAX_DAY_ROWS } from './shopify-attribution-evidence.mjs';

const METRICS = ['gross_sales', 'discounts', 'returns', 'net_sales'];
const absent = value => value === undefined || value === null || value === '';

/** A reason that can be stored and logged: never an amount, never a provider's own text. */
export class ComponentsUnavailable extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}

/**
 * Turns the day's rows into whole cents on SILO's signs: discounts and returns are
 * POSITIVE when they reduce sales, so net = gross - discounts - returns.
 *
 * Shopify's sign is proved from the day's own net rather than assumed. A metric it did
 * not return is null for the day, never 0. When the parts do not prove a sign, discounts
 * and returns are both null and gross, which needs none, is still kept.
 */
export function alignComponents(day, rows, control, ledger) {
  if (rows.raw?.table_data_was_null || control.raw?.table_data_was_null || control.length !== 1) throw new ComponentsUnavailable('incomplete_report');
  const seen = new Set();
  for (const r of rows) {
    const id = String(r.order_id || '');
    if (!/^\d+$/.test(id) || seen.has(id) || r.day !== day) throw new ComponentsUnavailable('invalid_order_identity');
    seen.add(id);
  }
  const all = [...rows, control[0]];
  const has = Object.fromEntries(METRICS.map(m => [m, all.every(r => !absent(r[m]))]));
  if (!has.net_sales) throw new ComponentsUnavailable('net_missing');
  const read = r => Object.fromEntries(METRICS.map(m => [m, has[m] ? cents(r[m]) : null]));
  const orders = rows.map(r => ({ order_id: String(r.order_id), ...read(r) }));
  const total = read(control[0]);
  for (const m of METRICS) {
    if (has[m] && orders.reduce((s, r) => s + r[m], 0) !== total[m]) throw new ComponentsUnavailable('orders_do_not_total_the_day');
  }
  // The parts must describe the same sales the published ledger does, order by order.
  const published = new Map(ledger.map(r => [r.order_id, r.net_cents]));
  if (published.size !== orders.length || orders.some(r => published.get(r.order_id) !== r.net_sales)) throw new ComponentsUnavailable('net_differs_from_ledger');

  let sign = 0, reason = 'metric_missing';
  if (has.gross_sales && has.discounts && has.returns) {
    const fits = s => [...orders, total].every(r => r.gross_sales + s * (r.discounts + r.returns) === r.net_sales);
    const [negative, positive] = [fits(1), fits(-1)];
    // Both fit when discounts and returns cancel on every row. That proves nothing unless
    // they are all zero, where the sign does not matter.
    const nothing = [...orders, total].every(r => r.discounts === 0 && r.returns === 0);
    sign = negative && (!positive || nothing) ? -1 : positive && !negative ? 1 : 0;
    reason = sign ? null : negative ? 'sign_not_proved' : 'parts_do_not_make_net';
  }
  const align = r => ({
    gross_cents: r.gross_sales,
    // `|| 0` turns -0 into 0; it never reaches a null, which the sign test has excluded.
    discounts_cents: sign ? sign * r.discounts || 0 : null,
    returns_cents: sign ? sign * r.returns || 0 : null,
    net_cents: r.net_sales,
  });
  return { ...align(total), orders: orders.map(r => ({ order_id: r.order_id, ...align(r) })), reason };
}

export async function fetchComponents(connection, day, ql, ledger, { maxRows = DEFAULT_MAX_DAY_ROWS } = {}) {
  const show = `FROM sales SHOW ${METRICS.join(', ')}`;
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    if (offset >= maxRows) throw new ComponentsUnavailable('too_many_orders');
    const page = await ql(connection, `${show} GROUP BY order_id, day SINCE ${day} UNTIL ${day} ORDER BY order_id ASC LIMIT 500 OFFSET ${offset}`);
    if (page.raw?.table_data_was_null || page.length > 500) throw new ComponentsUnavailable('incomplete_report');
    rows.push(...page);
    if (page.length < 500) break;
  }
  const control = await ql(connection, `${show} SINCE ${day} UNTIL ${day}`);
  return alignComponents(day, rows, control, ledger);
}

/**
 * Collects and saves one day, tied to the publish it was read with (`extracted`). Never
 * throws: the outcome is in the saved row and in the returned status. A failed attempt is
 * saved with no parts, which leaves the earlier ones alone.
 */
export async function recordComponents({ connection, day, ledger, extracted, ql, save, maxRows }) {
  let parts = null, reason, status;
  try {
    ({ reason, ...parts } = await fetchComponents(connection, day, ql, ledger, { maxRows }));
    status = reason ? 'partial' : 'collected';
  } catch (error) {
    status = 'unavailable';
    reason = error instanceof ComponentsUnavailable ? error.reason
      : error?.scope_missing ? 'permission_missing' : error?.throttled ? 'shopify_busy' : 'read_failed';
  }
  try {
    const saved = await save({ p_connection: connection.id, p_day: day, p_extracted: extracted, p_parts: parts, p_reason: reason });
    if (saved === false) return { status: 'superseded', reason };
  } catch { return { status: 'not_saved', reason }; }
  return { status, reason };
}
