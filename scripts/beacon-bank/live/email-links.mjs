// The bill or purchase order an email in a tracker is about, on the live page:
// a tracker of made-up emails about the test user's own bills, and one PO this
// workspace already has, which is only read. No model and no mailbox: opening
// a row reads the records alone. Nothing but the test's own tracker is saved.
import { must } from '../run.mjs';
import { visible as shown } from '../week-run.mjs';

export const who = 'finance';

const TITLE = 'WEEK emails about bills', MARK = 'WEEK-KEEPOUT-8264';
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const bill = (n, vendor_name, amount_due) => ({ invoice_number: `WEEK-${n}`, vendor_name, amount_due, due_date: day(6), workflow_status: 'new', completed: false, request_type: 'invoice_vendor_payment' });
export const ONE = bill(821, 'WEEK Harbor Mill', 1250.4);
export const TWINS = [bill(822, 'WEEK Beam Packaging', 2310.7), bill(822, 'WEEK Beam Packaging', 1180.25)];
/** Its rows, as a fill leaves them: each message is there already. */
export const mail = (po) => [
  { _key: 'week-mail-1', _source: 'C1', Subject: 'Invoice WEEK-821', From: 'WEEK Harbor Mill <ap@week-harbor-mill.example>', _full: `Hi, invoice WEEK-821 for $1,250.40 is attached.${po ? ` It is for purchase order ${po.po_name}, made by ${po.factories.factory_name}.` : ''} ${MARK}` },
  { _key: 'week-mail-2', _source: 'C1', Subject: 'Second notice: invoice WEEK-822', From: 'WEEK Beam Packaging <billing@week-beam.example>', _full: `This is a second notice for invoice WEEK-822. Please reply. ${MARK}` },
  { _key: 'week-mail-3', _source: 'C1', Subject: 'Lunch Tuesday?', From: 'Dana <dana@week-lunch.example>', _full: `Tacos at noon? ${MARK}` },
];
export const build = () => ({ title: TITLE, spec: { kind: 'tracker', sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'subject:WEEK' } }],
  blocks: [{ id: 'mail', type: 'grid', title: 'Vendor emails', source: 'C1', key: 'id', detail: { tool: 'get_thread', argument: 'threadId', text: 'text' }, columns: [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'From', type: 'text', field: 'from' }] }] } });

const owner = (company, userId) => ({ company_entity_id: company, created_by: userId });
/** A PO with a supplier, named by a number nothing else here has. */
async function order(admin, company) {
  const all = await must(admin.from('po_headers').select('id, po_name, status, factories(factory_name)').eq('company_entity_id', company).order('po_name').limit(100), 'read the POs');
  return all.find((p) => /^[A-Z0-9][A-Z0-9-]*\d{3}$/i.test(p.po_name || '') && String(p.factories?.factory_name || '').length > 3) || null;
}

export async function seed({ admin, company, userId }) {
  await must(admin.from('payment_requests').insert({ ...ONE, ...owner(company, userId), assigned_to: userId }), 'seed a bill');
  await must(admin.from('silo_builds').insert({ ...build(), rows: mail(await order(admin, company)), ...owner(company, userId), shared: false }), 'seed the tracker');
}

export async function play({ page, visit, admin, company, userId, view, check, shot, other, asks }) {
  const mine = (t, cols) => admin.from(t).select(cols).eq('company_entity_id', company).eq('created_by', userId);
  const bills = () => must(mine('payment_requests', 'id, invoice_number, vendor_name, amount_due, workflow_status, completed, updated_at').like('invoice_number', 'WEEK-82%'), 'read the bills');
  const [saved] = await must(mine('silo_builds', 'id').eq('title', TITLE), 'read the tracker');
  const po = await order(admin, company), was = po && JSON.stringify(await must(admin.from('po_headers').select('*').eq('id', po.id), 'read the PO'));
  const twins = await must(admin.from('payment_requests').insert(TWINS.map((b) => ({ ...b, ...owner(company, userId), assigned_to: userId }))).select('id, amount_due'), 'two bills with one number');
  const before = await bills(), one = before.find((b) => b.invoice_number === ONE.invoice_number);
  const say = () => page.$eval('[data-row-links]', (e) => e.innerText.replace(/\s+/g, ' ')).catch(() => '');
  const until = (fn, arg, timeout = 30_000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
  const about = () => page.$$eval('[data-row-about]', (es) => es.map((e) => e.textContent.trim()));
  const open = async (key) => {
    await shown(page, `tr[data-row="${key}"] [data-row-open]`).first().click();
    await until(() => { const e = document.querySelector('[data-row-links]'); return !!e && e.childNodes.length > 0 && !/Looking/.test(e.innerText); });
  };
  const close = async () => { const x = shown(page, '[data-side-close]'); if (await x.count()) await x.first().click(); await page.waitForTimeout(400); };
  const start = async () => { await visit(`&build=${saved.id}`); await until(() => document.querySelectorAll('[data-row-about]').length === 3 && [...document.querySelectorAll('[data-row-about]')].some((e) => e.textContent.trim())); };
  check('this workspace has a PO to look for', !!po);

  // 1. each row says what it is about
  await start();
  const said = await about();
  check('one says its bill and its PO, one that two are possible, one nothing', said[0] === [ONE.invoice_number, po?.po_name].filter(Boolean).join(', ') && said[1] === '2 possible' && said[2] === '', said);
  await shot('table');

  // 2. the bill it is sure of, and the PO, each opened where they stand
  await open('week-mail-1');
  const first = await say(), ids = await page.$$eval('[data-link-record]', (es) => es.map((e) => e.dataset.linkRecord));
  check('its bill is linked by number, vendor and amount', first.includes('Number, vendor and amount verified') && ids[0] === `bill|${one.id}`, { first, ids });
  check('its PO by number and supplier, and nothing else is', first.includes('PO number and supplier verified') && ids.length === 2 && ids[1] === `po|${po?.id}`, ids);
  await shown(page, '[data-link-open]').first().click();
  check('the invoice panel opens with the amount as it is', await until(() => /1,250\.40/.test(document.querySelector('.rl-open .tc-bill')?.innerText || '')));
  await shot('bill-open');
  await shown(page, '[data-link-open]').nth(1).click();
  check('then the PO, and only that', await until((n) => { const e = [...document.querySelectorAll('.rl-open')].filter((x) => x.innerText.trim()); return e.length === 1 && !e[0].querySelector('.tc-bill') && e[0].innerText.includes(n); }, po?.po_name));
  await shot('po-open');
  await close();

  // 3. two that could be it: none is chosen until a person does
  await open('week-mail-2');
  check('both are shown and neither chosen', (await say()).includes('2 possible bills, none chosen') && !(await page.locator('[data-link-open]').count()), await say());
  await shot('two-possible');
  await shown(page, `[data-link-pick="${twins[1].id}"]`).first().click();
  check('the one pressed is the one', await until(() => /Chosen by you/.test(document.querySelector('[data-row-links]')?.innerText || '')) && (await page.$$eval('[data-link-record]', (es) => es.map((e) => e.dataset.linkRecord))).join() === `bill|${twins[1].id}`, await say());
  let kept = null;
  for (let i = 0; i < 20; i += 1) {
    [kept] = await must(mine('silo_builds', 'rows, spec').eq('id', saved.id), 'read the tracker again');
    if ((kept.rows.find((r) => r._key === 'week-mail-2') || {})._pick) break;
    await page.waitForTimeout(1000);
  }
  const picks = kept.rows.map((r) => r._pick || null);
  check('the choice is saved by id, and nothing SILO found is', JSON.stringify(picks) === JSON.stringify([null, { bill: twins[1].id }, null]) && !JSON.stringify(kept).includes(one.id) && !(po && JSON.stringify(kept).includes(po.id)), picks);
  await start();
  check('it is there after a reload', (await about())[1] === 'WEEK-822', await about());
  await open('week-mail-2');
  await shown(page, '[data-link-unpick]').first().click();
  check('and can be taken back', await until(() => /none chosen/.test(document.querySelector('[data-row-links]')?.innerText || '')), await say());
  for (let i = 0; i < 20; i += 1) {
    [kept] = await must(mine('silo_builds', 'rows').eq('id', saved.id), 'read the tracker again');
    if (!Object.keys(kept.rows.find((r) => r._key === 'week-mail-2')._pick || {}).length) break;
    await page.waitForTimeout(1000);
  }
  check('which is saved too', !Object.keys(kept.rows.find((r) => r._key === 'week-mail-2')._pick || {}).length);
  await close();

  // 4. read as it is now: one of the two is gone
  await must(admin.from('payment_requests').delete().eq('id', twins[1].id).eq('company_entity_id', company).eq('created_by', userId), 'take one bill away');
  await open('week-mail-2');
  check('one of them gone, the other is the one', (await say()).includes('Number and vendor verified') && (await page.$$eval('[data-link-record]', (es) => es.map((e) => e.dataset.linkRecord))).join() === `bill|${twins[0].id}`, await say());
  await close();
  await open('week-mail-3');
  check('an email about neither says so', (await say()).includes('No bill or PO matches'), await say());
  check('it fits the screen', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await shot('no-match');

  // 5. nothing else moved
  const facts = (list) => JSON.stringify(list.filter((b) => b.id !== twins[1].id).sort((a, b) => (a.id < b.id ? -1 : 1)));
  check('no bill was changed', facts(await bills()) === facts(before));
  check('nor the PO', !po || JSON.stringify(await must(admin.from('po_headers').select('*').eq('id', po.id), 'read the PO again')) === was);
  check('nothing was asked of a model', asks.length === 0, asks.length);
  const theirs = await must(other.from('silo_builds').select('id').eq('id', saved.id), 'read it as the colleague');
  check('a colleague cannot read the tracker', theirs.length === 0);
  await must(admin.from('payment_requests').delete().eq('id', twins[0].id).eq('company_entity_id', company).eq('created_by', userId), `clear the ${view} bills`);
}
