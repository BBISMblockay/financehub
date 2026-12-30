// A workflow turned on by the person it is offered to, on the live page: the
// test user sees Finance's, puts purchasing first and sees that one, is asked
// for a mailbox, turns both on, and SILO's own runner runs the orders one now.
// The test user has no mailbox, so the page is told of one that is not there
// (`BOX`): what is made is real, no mailbox is read and no email is sent, and
// the run has to say that it could not look for replies.
import { must } from '../run.mjs';
import { visible as shown } from '../week-run.mjs';

export const who = 'finance';
export const makes = ['silo_builds'];

const BOX = { id: '7e570000-0000-4000-8000-00000000b0c5', label: 'Gmail', catalog_slug: 'gmail', is_mine: true, enabled: true, needs_reauth: false, has_token: true, is_actions_only: false, tool_allowlist: ['search_threads', 'get_thread'] };
const MINE = '.tc-control-mine', FLOW = `${MINE} .tc-control-flow`, ORDERS = 'Late orders and vendor replies', BILLS = 'Vendor invoices';

/** Reads, and the one choice this play makes about what comes first. */
export function may(rpc, body) {
  return ['silo_my_items', 'silo_findings_state', 'silo_findings_list', 'silo_today_desk', 'silo_notifications_mark_read'].includes(rpc)
    || (rpc === 'silo_today_prefer' && body?.p_area === 'purchasing' && body.p_stance === 'first');
}
export async function seed() { /* it starts with nothing */ }

export async function play({ page, visit, admin, company, userId, view, check, shot, other, asks }) {
  const kept = () => must(admin.from('silo_today_watch_mutes').select('id').eq('company_entity_id', company).eq('created_by', userId), 'read the choices');
  const mine = () => must(admin.from('silo_builds').select('id, title, schedule, next_run_at, last_run_at, last_run_outcome, last_run_note, rows, spec, shared').eq('company_entity_id', company).eq('created_by', userId), 'read the trackers');
  const had = (await kept()).map((x) => x.id);
  const names = (g) => page.$$eval(`${MINE} [data-group="${g}"] .tc-control-row`, (es) => es.map((e) => e.firstChild.firstChild.textContent)).catch(() => []);
  const row = (name) => page.locator(`${MINE} .tc-control-row`, { hasText: name });
  const until = async (fn, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(250)) if (await fn()) return true; return false; };
  const open = async () => {
    if (!await page.evaluate(() => !!document.querySelector('.tc-control')?.open)) await shown(page, 'button[aria-label^="What SILO watches"]').first().click();
    await page.click('#tc-control-mine-tab');
    await page.waitForSelector(`${MINE} [data-group="Recurring"]`, { timeout: 30_000 });
  };
  const turnOn = async (name) => {
    await row(name).getByRole('button', { name: 'See steps' }).click();
    await page.locator(FLOW).getByRole('button', { name: 'Turn on' }).click();
    return until(async () => (await names('Recurring')).includes(name));
  };
  try {
    await visit();
    await page.waitForFunction(() => !!document.querySelector('.tc-control'), null, { timeout: 45_000 });
    await open();
    check('finance is offered finance\'s workflow and no other', JSON.stringify((await names('Suggested')).filter((x) => [BILLS, ORDERS].includes(x))) === JSON.stringify([BILLS]), await names('Suggested'));
    await row(BILLS).getByRole('button', { name: 'See steps' }).click();
    await page.waitForSelector(FLOW);
    const steps = await page.$$eval(`${FLOW} li`, (es) => es.map((e) => [e.firstChild.textContent, e.lastChild.textContent]));
    check('its steps say which are the person\'s press', JSON.stringify(steps.filter((s) => s[1] === 'You press').map((s) => s[0])) === '["Submit","Approve"]', steps);
    check('with no mailbox it asks for one', await page.locator(FLOW).getByRole('button', { name: 'Connect Gmail' }).count() === 1 && await page.locator(FLOW).getByRole('button', { name: 'Turn on' }).count() === 0);
    await shot('steps');
    await page.locator(FLOW).getByRole('button', { name: 'Close steps' }).click();
    check('looking made nothing', (await mine()).length === 0);

    await page.locator(`${MINE} .tc-control-add select`).selectOption('purchasing');
    check('purchasing put first brings its workflow', await until(async () => (await names('Suggested')).includes(ORDERS)), await names('Suggested'));

    await page.route('**/rest/v1/silo_mcp_connections_v**', (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([BOX]) }) : r.fallback()));
    await page.click('#tc-control-business-tab'); await open();
    check('the orders one turns on', await turnOn(ORDERS));
    check('and the invoices one', await turnOn(BILLS));
    await shot('on');
    let now = await mine();
    const orders = now.find((b) => b.title === ORDERS), bills = now.find((b) => b.title === BILLS);
    check('each is one private tracker of theirs', now.length === 2 && !!orders && !!bills && now.every((b) => !b.shared), now.map((b) => b.title));
    const hour = (v) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }).format(new Date(v));
    check('due at 7 in the morning, and not run yet', now.every((b) => hour(b.next_run_at) === '7:00 AM' && new Date(b.next_run_at) > new Date() && !b.last_run_at), now.map((b) => b.next_run_at));
    const theirs = await must(other.from('silo_builds').select('id').in('id', now.map((b) => b.id)), 'read as the colleague');
    check('a colleague sees neither', theirs.length === 0, theirs);

    // The real schedule, due now.
    await must(admin.from('silo_builds').update({ next_run_at: new Date().toISOString() }).eq('id', orders.id).eq('created_by', userId), 'make it due');
    // Claimed first (last_run_at), told how it went once it is done.
    let ran = null;
    await until(async () => { ran = (await mine()).find((b) => b.id === orders.id); return !!ran.last_run_outcome; }, 360_000);
    const real = await must(other.rpc('chat_run_readonly_query', { query: orders.spec.sources[1].sql }), 'read the orders');
    const list = (Array.isArray(real) ? real : real?.rows || []).map((r) => r.po_name).sort();
    check('SILO\'s runner read the orders that are late or due', list.length > 0 && JSON.stringify((ran.rows || []).map((r) => r._key).sort()) === JSON.stringify(list), { rows: (ran.rows || []).map((r) => r._key), list });
    check('and says it could not look for replies', ran.last_run_outcome === 'partial' && /Gmail/.test(ran.last_run_note || ''), { how: ran.last_run_outcome, note: ran.last_run_note });
    check('its next run is ahead', new Date(ran.next_run_at) > new Date(), ran.next_run_at);

    await visit();
    await page.waitForFunction(() => !!document.querySelector('.tc-control'), null, { timeout: 45_000 });
    await open();
    await until(async () => (await names('Recurring')).includes(ORDERS));
    await shot('ran');
    await row(ORDERS).getByRole('button', { name: 'Edit' }).click();
    const there = () => page.$$eval('[data-canvas-build] tr[data-row]', (es) => es.map((e) => e.dataset.row).sort()).catch(() => []);
    check('it opens on those orders', await until(async () => JSON.stringify(await there()) === JSON.stringify(list), 45_000), await there());
    await page.waitForTimeout(1500);
    check('it fits the screen', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await shot('orders');

    await open();
    await row(ORDERS).getByRole('button', { name: 'Stop' }).click();
    check('Stop takes it off the list', await until(async () => !(await names('Recurring')).includes(ORDERS)));
    now = (await mine()).find((b) => b.id === orders.id);
    check('and off the clock, with its orders kept', now.schedule === null && now.next_run_at === null && now.rows.length === list.length, { schedule: now.schedule, next: now.next_run_at, rows: now.rows.length });
    await row(BILLS).getByRole('button', { name: 'Stop' }).click();
    await until(async () => (await names('Suggested')).includes(BILLS));
    await row(BILLS).getByRole('button', { name: 'Not for me' }).click();
    check('turned down, it is kept as their choice', await until(async () => (await names('What you told SILO')).includes(BILLS) && !(await names('Suggested')).includes(BILLS)), await names('What you told SILO'));
    await shot('stopped');
    check('nothing was asked of a model', asks.length === 0, asks.length);
  } finally {
    const made = (await kept()).map((x) => x.id).filter((id) => !had.includes(id));
    if (made.length) await must(admin.from('silo_today_watch_mutes').delete().eq('company_entity_id', company).eq('created_by', userId).in('id', made), 'clear its choices');
    // The next view starts with nothing as well.
    await must(admin.from('silo_builds').delete().eq('company_entity_id', company).eq('created_by', userId).in('title', [ORDERS, BILLS]), 'clear its trackers');
  }
}
