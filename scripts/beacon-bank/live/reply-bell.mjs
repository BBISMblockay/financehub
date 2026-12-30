// The bell for a vendor's new answer, on the live page: a tracker of the test
// user's own holds two made-up orders, and runs are stored for it as SILO's
// runner stores them. Its owner is told once per email, also where a run could
// not search for every row, and the notice opens on the row that was answered.
// The two orders are written into the tracker's own query, so opening it reads
// them again like real ones; a status only that read can bring shows it did.
// No mailbox is read and no email is sent: the answers are handed to the run.
import { must } from '../run.mjs';
import { visible as shown } from '../week-run.mjs';

export const who = 'finance';
export const makes = ['silo_builds'];

const title = (view) => `WEEK vendor replies ${view}`;
export const build = (view) => ({ title: title(view), spec: { kind: 'tracker', sources: [{ id: 'R1', kind: 'sql', sql: "select po_name, status from (values ('WEEK-PO-1', 'Placed'), ('WEEK-PO-2', 'Placed')) as o(po_name, status) order by po_name" }],
  blocks: [{ id: 'orders', type: 'grid', title: 'Orders', source: 'R1', key: 'po_name', columns: [{ name: 'PO', type: 'text', field: 'po_name' }, { name: 'Status', type: 'text', field: 'status' }, { name: 'Vendor said', type: 'text' }],
    replies: { connection: 'Gmail', name: 'PO', words: 'Vendor said' } }] } });
/** A row as a run leaves it: what SILO wrote, the message it came in, and a
 *  status its order has since left. */
export const row = (po, says = '', id = null) => ({ _key: po, _source: 'R1', PO: po, Status: 'Draft', 'Vendor said': says, ...(says ? { _ai: { 'Vendor said': says }, _look: { id } } : {}) });

export function may(rpc) { return ['silo_my_items', 'silo_notifications_mark_read', 'silo_findings_state', 'silo_today_desk'].includes(rpc); }
export async function seed({ admin, company, userId }) {
  for (const view of ['desktop', 'phone']) await must(admin.from('silo_builds').insert({ ...build(view), rows: [row('WEEK-PO-1', 'Shipping Friday.', `${view}-m1`), row('WEEK-PO-2')], company_entity_id: company, created_by: userId, shared: false }), 'seed the tracker');
}

export async function play({ page, visit, admin, company, userId, view, check, shot, other, asks }) {
  const read = async () => (await must(admin.from('silo_builds').select('id, version, rows, last_run_outcome').eq('company_entity_id', company).eq('created_by', userId).eq('title', title(view)), 'read the tracker'))[0];
  const saved = await read(), id = (n) => `${view}-m${n}`;
  const run = async (rows, outcome = 'ok') => {
    // Each stored run is a new version, and one for an older version is refused.
    const { version } = await read();
    const stored = await must(admin.rpc('silo_build_store_run_v2', { p_build: saved.id, p_version: version, p_rows: rows, p_outcome: outcome, p_note: null, p_added: 0 }), 'store a run');
    if (stored !== true) throw new Error('the run was not stored');
    return must(admin.from('silo_notifications').select('id, title, detail, target_user_id').eq('company_entity_id', company).eq('kind', 'tracker.found').eq('source_id', saved.id).order('created_at'), 'read the bell');
  };
  try {
    const one = row('WEEK-PO-1', 'Shipping Friday.', id(1));
    check('an answer it already had is not news', (await run([one, row('WEEK-PO-2')])).length === 0);
    const two = row('WEEK-PO-2', 'Now arriving January 8.', id(2)), first = await run([one, two]);
    check('a vendor\'s answer on a row already there rings once, for its owner', first.length === 1 && first[0].target_user_id === userId && /: 1 new reply$/.test(first[0].title) && first[0].detail === 'Now arriving January 8.', first);
    check('the same email read again is silent', (await run([one, two])).length === 1);
    const later = [row('WEEK-PO-1', 'Shipping Friday.', id(3)), two], second = await run(later, 'partial'), kept = await read();
    check('a new email with the same words rings, from a run that searched part of the mailbox', second.length === 2 && second[1].detail === 'Shipping Friday.', second);
    check('and that run\'s rows are kept', kept.last_run_outcome === 'partial' && JSON.stringify(kept.rows.map((r) => r._look?.id)) === JSON.stringify([id(3), id(2)]), kept.rows);
    if (!first.length) return;

    await visit();
    const line = `[data-canvas-items] [data-item="${first[0].id}"] button`;
    await page.waitForSelector(line, { timeout: 30_000 });
    await shot('home');
    await shown(page, line).first().click();
    await page.waitForFunction(() => !!document.querySelector('[data-canvas-build] tr[data-row] .ci-new'), null, { timeout: 30_000 }).catch(() => {});
    const marked = await page.$$eval('[data-canvas-build] tr[data-row]', (es) => es.filter((e) => e.querySelector('.ci-new')).map((e) => e.dataset.row));
    check('the notice opens on the row that was answered', JSON.stringify(marked) === '["WEEK-PO-2"]', marked);
    // Cells a person can type in hold their words as a value, which innerText leaves out.
    const cells = () => page.$$eval('[data-canvas-build] tr[data-row]', (es) => es.map((e) => [e.dataset.row, ...[...e.querySelectorAll('td')].flatMap((c) => [c.innerText.trim(), ...[...c.querySelectorAll('input, textarea')].map((n) => n.value)])]));
    const says = (rows) => rows.some((r) => r[0] === 'WEEK-PO-2' && r.includes('Now arriving January 8.'));
    let now = await cells();
    check('with what the vendor said', says(now), now);
    const reread = (rows) => rows.length === 2 && rows.every((r) => r.includes('Placed') && !r.includes('Draft'));
    for (let i = 0; i < 60 && !reread(now); i += 1) { await page.waitForTimeout(500); now = await cells(); }
    check('its orders are read again', reread(now), now);
    check('and the answer is still on its row', says(now), now);
    await page.waitForTimeout(1000);   // the tracker fades in over the home page
    check('it fits the screen', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await shot('answered');
    const theirs = await must(other.from('silo_notifications_v').select('id').eq('source_id', saved.id), 'read the colleague\'s bell');
    check('a colleague is told nothing', theirs.length === 0, theirs);
    check('nothing was asked of a model', asks.length === 0, asks.length);
  } finally {
    await must(admin.from('silo_notifications').delete().eq('company_entity_id', company).eq('target_user_id', userId).eq('source_id', saved.id), 'clear its notices');
  }
}
