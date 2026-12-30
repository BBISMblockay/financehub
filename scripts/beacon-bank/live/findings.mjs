// What a scheduled tracker found, and a record handed to a teammate, on the
// live page: a tracker of the test user's own bills is due now, SILO's own
// runner runs it, its owner is told once, opens the new row, and hands the
// bill to a colleague, who has it, finishes it as themselves, and the sender
// hears. No model, no email, and no bill is changed.
import { must } from '../run.mjs';
import { visible as shown } from '../week-run.mjs';

export const who = 'finance';

const TITLE = 'WEEK bills to watch', ASK = 'WEEK is this total right?';
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const bill = (n, vendor_name, amount_due) => ({ invoice_number: `WEEK-${n}`, vendor_name, amount_due, due_date: day(6), workflow_status: 'new', completed: false, request_type: 'invoice_vendor_payment' });
const FIRST = [bill(811, 'WEEK Harbor Mill', 1250.4), bill(812, 'WEEK Slate Print', 86.25)];
export const ARRIVES = { desktop: bill(813, 'WEEK Northline Freight', 2310.7), phone: bill(814, 'WEEK Quiet Dye House', 640.15) };
export const build = () => ({ title: TITLE, notify: { when: 'any' }, schedule: { cadence: 'daily', at: '07:00', mode: 'refresh' },
  spec: { kind: 'tracker', sources: [{ id: 'R1', kind: 'sql', sql: "select id as bill_id, vendor_name, invoice_number, amount_due, due_date from payment_requests where invoice_number like 'WEEK-81%' and completed = false order by invoice_number" }],
    blocks: [{ id: 'bills', type: 'grid', title: 'Open bills', source: 'R1', key: 'bill_id', columns: [{ name: 'Invoice', type: 'text', field: 'invoice_number' }, { name: 'Vendor', type: 'text', field: 'vendor_name' },
      { name: 'Amount', type: 'money', field: 'amount_due' }, { name: 'Due', type: 'date', field: 'due_date' }, { name: 'Bill', type: 'record', field: 'bill_id' }] }] } });

/** The page's own calls for this play: reads, and handing over or finishing
 *  what is between the two test users and about the test's own records. */
export function may(rpc, body, { users, ours }) {
  if (['silo_my_items', 'silo_handoff_can_open', 'silo_notifications_mark_read', 'silo_findings_state', 'silo_today_desk'].includes(rpc)) return true;
  if (rpc === 'silo_handoff_send') return users.includes(body?.p_to) && body.p_type === 'bill' && ours.includes(body.p_key);
  return false;
}

const owner = (company, userId) => ({ company_entity_id: company, created_by: userId });
export async function seed({ admin, company, userId }) {
  const made = await must(admin.from('payment_requests').insert(FIRST.map((b) => ({ ...b, ...owner(company, userId), assigned_to: userId }))).select('id, invoice_number, vendor_name, amount_due, due_date'), 'seed bills');
  const rows = made.map((b) => ({ _key: b.id, _source: 'R1', Invoice: b.invoice_number, Vendor: b.vendor_name, Amount: b.amount_due, Due: b.due_date, Bill: b.id }));
  await must(admin.from('silo_builds').insert({ ...build(), rows, ...owner(company, userId), shared: false }), 'seed the tracker');
}

export async function play({ page, visit, admin, company, userId, view, check, shot, other, otherId }) {
  const [saved] = await must(admin.from('silo_builds').select('id').eq('company_entity_id', company).eq('created_by', userId).eq('title', TITLE), 'read the tracker');
  const colleague = { id: otherId };
  const [me] = await must(admin.from('profiles').select('name, email').eq('id', userId), 'read the name');
  const [mate] = await must(admin.from('profiles').select('name, email').eq('id', colleague.id), 'read the colleague\'s name');
  // Someone with no name yet is their address where they are picked, and never in a notice.
  const inBell = (p) => String(p.name || '').trim() || 'A teammate';
  const notices = (user, kind) => must(admin.from('silo_notifications').select('id, title, detail, url, source_id, target_user_id, resolved_at').eq('company_entity_id', company).eq('target_user_id', user).eq('kind', kind).order('created_at', { ascending: false }).limit(20), `read ${kind}`);

  // 1. the real schedule, due now
  const [arrived] = await must(admin.from('payment_requests').insert({ ...ARRIVES[view], ...owner(company, userId), assigned_to: userId }).select('id, invoice_number'), 'a bill arrives');
  const from = new Date().toISOString();
  await must(admin.from('silo_builds').update({ next_run_at: from }).eq('id', saved.id).eq('created_by', userId), 'make it due');
  let ran = null;
  for (let i = 0; i < 90; i += 1) {
    [ran] = await must(admin.from('silo_builds').select('last_run_at, last_run_outcome, last_run_added, last_run_note, next_run_at, rows').eq('id', saved.id), 'read the run');
    if (ran.last_run_outcome && ran.last_run_at && new Date(ran.last_run_at) >= new Date(from) && (ran.rows || []).some((r) => r._key === arrived.id)) break;
    await new Promise((r) => setTimeout(r, 5000));
  }
  const { rows, ...how } = ran;
  check('the schedule ran it and it finished', how.last_run_outcome === 'ok' && new Date(how.last_run_at) >= new Date(from), how);
  check('it added the one new bill', how.last_run_added === 1 && rows.some((r) => r._key === arrived.id), { added: how.last_run_added, rows: rows.length });
  check('its next run is ahead', new Date(how.next_run_at) > new Date(), how.next_run_at);
  const told = (await notices(userId, 'tracker.found')).filter((n) => n.source_id === saved.id && !n.resolved_at);
  const mineNow = told.filter((n) => `${n.title} ${n.detail}`.includes('1 new') && String(n.detail).includes(arrived.invoice_number));
  check('its owner is told once', mineNow.length === 1 && told.length === (view === 'desktop' ? 1 : 2), told);
  check('and nobody else is', !(await notices(colleague.id, 'tracker.found')).some((n) => n.source_id === saved.id));
  if (!mineNow.length) return;

  // 2. the notice opens the tracker on that row
  await visit();
  const line = `[data-canvas-items] [data-item="${mineNow[0].id}"] button`;
  await page.waitForSelector(line, { timeout: 30_000 });
  await shot('home');
  await shown(page, line).first().click();
  await page.waitForFunction((k) => !!document.querySelector(`[data-canvas-build] tr[data-row="${k}"] .ci-new`), arrived.id, { timeout: 30_000 }).catch(() => {});
  const marked = await page.$$eval('[data-canvas-build] tr[data-row]', (es) => es.filter((e) => e.querySelector('.ci-new')).map((e) => e.dataset.row));
  check('the notice opens on the new row, and only that', marked.length === 1 && marked[0] === arrived.id, marked);
  await shot('new-row');
  const readBy = await must(admin.from('silo_notification_reads').select('user_id').eq('notification_id', mineNow[0].id), 'read who read it');
  check('and is read, by its owner', readBy.length === 1 && readBy[0].user_id === userId, readBy);

  // 3. the bill, handed to the colleague
  // The vendor's name opens the vendor, so the bill is opened by its own cell.
  await shown(page, `[data-canvas-build] tr[data-row="${arrived.id}"] .tc-row-open:has-text("${arrived.id}")`).first().click();
  const hand = page.locator('.tc-row-detail button', { hasText: 'Hand to a teammate…' }).first();
  await hand.waitFor({ state: 'attached', timeout: 30_000 });
  if (!(await hand.isVisible())) await shown(page, '.tc-row-detail [data-more]').first().click();
  await hand.click();
  await page.waitForSelector('.tc-row-review select', { timeout: 15_000 });
  await page.fill('.tc-row-review input:not([type="date"])', ASK);
  await page.selectOption('.tc-row-review select', colleague.id);
  const send = page.locator('.tc-row-review button', { hasText: /^\s*Send\s*$/ }).first();
  await page.waitForFunction(() => [...document.querySelectorAll('.tc-row-review button')].some((b) => b.textContent.trim() === 'Send' && !b.disabled), null, { timeout: 15_000 }).catch(() => {});
  await shot('hand-over');
  await send.click();
  await page.waitForFunction(() => /Sent to /.test(document.querySelector('.tc-row-detail')?.innerText || ''), null, { timeout: 20_000 }).catch(() => {});
  check('the page says who it was sent to', (await page.locator('.tc-row-detail').first().innerText()).includes(`Sent to ${mate.name || mate.email}`));
  await shot('sent');
  const tasks = await must(admin.from('launch_tasks').select('id, task_title, status, assigned_to_user_id, created_by, record_type, record_key, is_private, handoff_rev').eq('company_entity_id', company).eq('created_by', userId).eq('record_key', arrived.id), 'read the task');
  const task = tasks[0];
  check('one task, private, about that bill', tasks.length === 1 && task.is_private && task.record_type === 'bill' && task.assigned_to_user_id === colleague.id && task.task_title === ASK, tasks);
  if (!task) return;

  // 4. the colleague, as themselves
  const theirs = await must(other.rpc('silo_my_items'), 'read their items'), got = theirs.find((x) => x.id === task.id);
  check('the colleague has it, with who sent it and the bill', got?.side === 'mine' && got.who_id === userId && got.record_key === arrived.id, got);
  const bell = (await must(other.from('silo_notifications_v').select('kind, title, url, source_id').eq('source_id', task.id), 'read their bell'));
  check('their bell names the sender, once', bell.length === 1 && bell[0].title.includes(inBell(me)) && bell[0].url.includes(`item=${task.id}`), bell);
  const old = await other.rpc('silo_handoff_change', { p_id: task.id, p_action: 'done', p_rev: task.handoff_rev + 1, p_to: null });
  check('finishing it from an old view is refused, at once', /changed since you opened it/.test(old.error?.message || ''), old.error?.message);
  const done = await other.rpc('silo_handoff_change', { p_id: task.id, p_action: 'done', p_rev: got?.rev, p_to: null });
  check('they finish it', !done.error, done.error?.message);
  const again = await other.rpc('silo_handoff_change', { p_id: task.id, p_action: 'done', p_rev: got?.rev, p_to: null });
  check('and only once', /changed since you opened it/.test(again.error?.message || ''), again.error?.message);

  // 5. the sender hears, and the bill is as it was
  const heard = (await notices(userId, 'task.done')).filter((n) => n.source_id === task.id);
  check('the sender is told it is done, once', heard.length === 1 && heard[0].title.includes(inBell(mate)), heard);
  await visit(`&item=${task.id}`);
  await page.waitForFunction((id) => /^Done/.test(document.querySelector(`[data-my-items] [data-item="${id}"] .bcn-pill`)?.textContent || ''), task.id, { timeout: 30_000 }).catch(() => {});
  check('My items says who finished it', /^Done/.test(await page.locator(`[data-my-items] [data-item="${task.id}"] .bcn-pill`).first().innerText().catch(() => '')));
  check('it fits the screen', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await shot('done');
  const [same] = await must(admin.from('payment_requests').select('amount_due, workflow_status, completed, assigned_to').eq('id', arrived.id), 'read the bill again');
  check('the bill itself was not changed', Number(same.amount_due) === ARRIVES[view].amount_due && same.workflow_status === 'new' && !same.completed && same.assigned_to === userId, same);

  // The notices of the test go with it.
  for (const u of [userId, colleague.id]) await must(admin.from('silo_notifications').delete().eq('company_entity_id', company).eq('target_user_id', u).in('source_id', [task.id, ...(view === 'phone' ? [saved.id] : [])]), 'clear the notices');
}
