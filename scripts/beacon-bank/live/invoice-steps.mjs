// A vendor's invoice from its email to the bill-pay receipt, on the live page:
// added from the invoice a person chooses, submitted to AP, approved by a
// second person, its requester told, and stopped there. The emails and the
// invoice are made up, and nothing goes to bill pay: the receipt says so. The
// one email submitting would send, its confirmation, is not let through.
import { must } from '../run.mjs';
import { visible as shown } from '../week-run.mjs';

// The marketing test user keeps a trial bill of its own, so finance raises this one.
export const who = 'finance';
export const makes = ['silo_builds', 'payment_requests'];
export const raises = true;

// The page's own reads, which the runner does not let through either.
const READS = ['billing_entitlement', 'silo_my_items', 'silo_findings_state', 'silo_today_desk'];
const TITLE = 'WEEK vendor invoices';
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
export const INVOICE = { desktop: { number: 'WEEK-831', vendor: 'WEEK Harbor Mill', amount: 640.15, due: day(12) }, phone: { number: 'WEEK-832', vendor: 'WEEK Quiet Dye House', amount: 1875.6, due: day(15) } };
const bill = (amount_due) => ({ invoice_number: 'WEEK-833', vendor_name: 'WEEK Beam Packaging', amount_due, due_date: day(6), workflow_status: 'new', completed: false, request_type: 'invoice_vendor_payment' });
const usd = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
/** The invoice itself, as its vendor would lay it out. */
export const paper = (i) => ['INVOICE', `From: ${i.vendor}`, `Invoice number: ${i.number}`, `Due date: ${i.due}`, `Amount due: ${usd(i.amount)} USD`];
export const mail = () => [
  ...Object.entries(INVOICE).map(([view, i]) => ({ _key: `week-new-${view}`, _source: 'C1', Subject: `Invoice ${i.number}`, From: `${i.vendor} <ap@week-vendor.example>`, _full: `Hi, invoice ${i.number} for ${usd(i.amount)} is attached.` })),
  { _key: 'week-twins', _source: 'C1', Subject: 'Second notice: invoice WEEK-833', From: 'WEEK Beam Packaging <billing@week-beam.example>', _full: 'This is a second notice for invoice WEEK-833.' },
  { _key: 'week-lunch', _source: 'C1', Subject: 'Lunch Tuesday?', From: 'Dana <dana@week-lunch.example>', _full: 'Tacos at noon?' },
];
export const build = () => ({ title: TITLE, spec: { kind: 'tracker', sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'subject:WEEK' } }],
  blocks: [{ id: 'mail', type: 'grid', title: 'Vendor emails', source: 'C1', key: 'id', detail: { tool: 'get_thread', argument: 'threadId', text: 'text' }, columns: [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'From', type: 'text', field: 'from' }] }] } });

export async function seed({ admin, company, userId }) {
  const own = { company_entity_id: company, created_by: userId };
  await must(admin.from('payment_requests').insert([bill(2310.7), bill(1180.25)].map((b) => ({ ...b, ...own, assigned_to: userId }))), 'seed two bills with one number');
  await must(admin.from('silo_builds').insert({ ...build(), rows: mail(), ...own, shared: false }), 'seed the tracker');
}

export async function play({ page, visit, admin, company, userId, view, check, shot, other, asks, refused }) {
  const inv = INVOICE[view], key = `week-new-${view}`;
  const mine = (t, cols) => admin.from(t).select(cols).eq('company_entity_id', company).eq('created_by', userId);
  const bills = () => must(mine('payment_requests', 'id, invoice_number, vendor_name, amount_due, due_date, workflow_status, completed, melio_forwarded_at').eq('invoice_number', inv.number), 'read the bill');
  const [saved] = await must(mine('silo_builds', 'id').eq('title', TITLE), 'read the tracker');
  const say = () => page.$eval('[data-row-links]', (e) => e.innerText.replace(/\s+/g, ' ')).catch(() => '');
  const until = (fn, arg, timeout = 30_000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
  const count = (s) => page.locator(s).count();
  const steps = () => page.$$eval('[data-step]', (es) => es.map((e) => e.textContent.trim()).join(', '));
  const open = async (k) => {
    await shown(page, `tr[data-row="${k}"] [data-row-open]`).first().click();
    await until(() => { const e = document.querySelector('[data-row-links]'); return !!e && e.childNodes.length > 0 && !/Looking/.test(e.innerText); });
  };
  const close = async () => { const x = shown(page, '[data-side-close]'); if (await x.count()) await x.first().click(); await page.waitForTimeout(400); };
  const start = async () => { await visit(`&build=${saved.id}`); await page.waitForSelector(`tr[data-row="${key}"]`, { state: 'attached', timeout: 45_000 }); };

  // 1. two it could be: it stops there. One about no invoice offers nothing.
  await start(); await open('week-twins');
  check('two possible bills stop it', (await say()).includes('2 possible bills, none chosen') && await count('[data-bill-add-open]') === 0 && await count('[data-bill-none]') === 1, await say());
  await shot('two-possible'); await close(); await open('week-lunch');
  check('an email about no invoice offers no bill', await count('[data-bill-add-open], [data-bill-none]') === 0);
  await close();

  // 2. a draft, from the invoice a person chooses
  await open(key);
  check('nothing in SILO matches the new one', (await say()).includes('No bill or PO matches') && await count('[data-bill-add-open]') === 1, await say());
  await shown(page, '[data-bill-add-open]').first().click();
  const f = page.locator('[data-bill-add]'), field = (n) => f.locator(`[name="${n}"]`).inputValue();
  await f.locator('[id$="dropzone"]').waitFor({ state: 'visible', timeout: 45_000 });
  const sheet = await page.context().newPage();
  await sheet.setContent(paper(inv).map((l) => `<p>${l}</p>`).join(''));
  const buffer = await sheet.pdf(); await sheet.close();
  const file = `week-invoice-${view}.pdf`;
  await f.locator('input[type="file"]').setInputFiles({ name: file, mimeType: 'application/pdf', buffer });
  await f.locator('button[id$="readDocument"]').click();
  await f.locator('button[id$="applySuggestions"]').click({ timeout: 45_000 });
  const read = [await field('vendor_name'), await field('invoice_number'), Number(await field('amount_due')), await field('due_date'), await field('currency')];
  check('the form is filled from the file itself', JSON.stringify(read) === JSON.stringify([inv.vendor, inv.number, inv.amount, inv.due, 'USD']), read);
  await f.locator('select[name="request_type"]').selectOption('invoice_vendor_payment');
  check('nothing is raised until a person submits it', (await bills()).length === 0);
  await shot('draft');
  await f.locator('input[id$="reviewed"]').check();
  await f.getByRole('button', { name: 'Submit to AP' }).click();
  check('once submitted, the email is linked to it', await until(() => /Chosen by you/.test(document.querySelector('[data-row-links]')?.innerText || ''), null, 60_000), await say());
  const made = await bills(), one = made[0];
  check('one bill, waiting for approval, with the values of the file', made.length === 1 && one.vendor_name === inv.vendor && Number(one.amount_due) === inv.amount && one.due_date === inv.due && one.workflow_status === 'new', made);
  if (!one) return;
  try {
    const files = await must(admin.from('payment_request_files').select('file_name, file_path').eq('payment_request_id', one.id), 'read its files');
    const kept = files.length === 1 ? await admin.storage.from('payment-request-files').download(files[0].file_path) : {};
    check('its invoice is with it, byte for byte', files.length === 1 && files[0].file_name === file && !!kept.data && Buffer.from(await kept.data.arrayBuffer()).equals(buffer), files);
    check('it stands at waiting for approval, with no receipt', await steps() === 'Submitted, Waiting for approval, Not sent to bill pay' && await count('[data-bill-receipt-open]') === 0, await steps());
    await shot('submitted');

    // 3. the existing approval, by the second person as themselves
    const bell = () => must(admin.from('silo_notifications').select('id, target_user_id, department, title').eq('company_entity_id', company).eq('kind', 'payment_request.approved').eq('source_id', one.id), 'read the bell');
    const approve = (amount) => other.rpc('beacon_approve_payment_request', { p_id: one.id, p_vendor: inv.vendor, p_amount: amount, p_due: inv.due, p_status: 'new' });
    const stale = await approve(inv.amount + 1);
    check('an approval of another amount is refused', /changed since you reviewed it/.test(stale.error?.message || '') && (await bills())[0].workflow_status === 'new', stale.error?.message);
    const yes = await approve(inv.amount);
    check('the second person approves it', !yes.error && (await bills())[0].workflow_status === 'approved', yes.error?.message);
    const told = await bell();
    check('its requester is told once, and nobody else', told.length === 1 && told[0].target_user_id === userId, told);
    const twice = await approve(inv.amount);
    check('a second approval is refused, and tells nobody again', !!twice.error && (await bell()).length === 1, twice.error?.message);

    // 4. it ends at a receipt that says it was not sent
    await start(); await open(key);
    check('the row still has its bill, now approved and not sent', await steps() === 'Submitted, Approved, Not sent to bill pay', await steps());
    await shown(page, '[data-bill-receipt-open]').first().click();
    await until(() => !!document.querySelector('[data-bill-receipt]'));
    const slip = (await page.$eval('[data-bill-receipt]', (e) => e.innerText).catch(() => '')).replace(/\s+/g, ' ');
    check('the receipt has the file and the bill, and says it was not sent', slip.startsWith('Bill pay receipt Not sent To ') && [file, inv.vendor, inv.number, usd(inv.amount)].every((w) => slip.includes(w)), slip);
    check('it fits the screen', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await shot('receipt');
    // Its amount changes after the row was read: the bill above says what the receipt says.
    await shown(page, '[data-bill-receipt-open]').first().click();
    await must(admin.from('payment_requests').update({ amount_due: inv.amount + 1 }).eq('id', one.id).eq('company_entity_id', company), 'change the test bill');
    await shown(page, '[data-bill-receipt-open]').first().click();
    await until(() => !!document.querySelector('[data-bill-receipt]'));
    const both = await page.evaluate(() => ['[data-row-links] .rl-facts', '[data-bill-receipt]'].map((q) => document.querySelector(q)?.innerText || ''));
    check('the bill above follows an amount changed since', both.every((w) => w.includes(usd(inv.amount + 1))), both);
    const claims = await must(admin.from('payment_request_forward_claims').select('payment_request_id').eq('payment_request_id', one.id), 'read what was sent');
    const [end] = await bills();
    check('nothing went to bill pay, and it is not paid', !claims.length && !end.melio_forwarded_at && end.workflow_status === 'approved' && !end.completed, { claims, end });
    check('the page tried to send nothing but the confirmation, which was stopped', JSON.stringify(refused.filter((r) => !READS.includes(r.split('/').pop()))) === '["/functions/v1/payment-request-submitted-notify"]', refused);
    check('nothing was asked of a model', asks.length === 0, asks.length);
    await close();
  } finally {
    await must(admin.from('silo_notifications').delete().eq('company_entity_id', company).eq('source_id', one.id), 'clear its notices');
  }
}
