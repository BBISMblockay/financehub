// Figures, a chart and cards made from a tracker's own rows, with the real
// model: SILO is asked for them on a tracker of ten invented emails, reads the
// amount, the date and the kind out of each, and what it draws is held against
// what those emails say. Then a bar, a figure and a card are pressed, a status
// is changed, and the build is saved and opened again, on a desktop and then
// on a phone.
import { must } from '../run.mjs';
import { settle, visible as shown } from '../week-run.mjs';
import { library } from '../look.mjs';
import { figureOf, numberOf } from '../../../supabase/functions/_shared/silo-build-views.mjs';

export const who = 'brand';
export const makes = ['silo_builds'];

const TITLE = 'WEEK Inbox watch';
export const ASK = 'Add a Due date, an Amount and a Kind for each row, read from the email. Then show the total amount, what\'s due this week, a chart by Kind, and the open ones as cards.';
const DONE = new Set(['Done', 'Not an issue']);
const over = (r) => DONE.has(r.Status);

/** The day `n` days from today, as the page's own clock (Los Angeles) has it. */
export const day = (n, now = new Date()) => {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(now).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

/** Ten emails, and what each says: `amount` and `due` are null where it does
 *  not say. m1 and m2 are about one balance. */
export const emails = (now = new Date()) => {
  const d = (n) => day(n, now);
  return [
    { k: 'm1', from: 'billing@harbor.example', subject: 'Your balance is past due', status: 'New', amount: 12400.5, due: d(3),
      body: `Hello,\n\nYour balance of $12,400.50 is 9 days past due. Please pay it by ${d(3)} to avoid an interruption.\n\nCall 855-555-0111 with questions.` },
    { k: 'm2', from: 'billing@harbor.example', subject: 'We could not collect your payment', status: 'New', amount: 12400.5, due: d(3), repeats: 'm1',
      body: `Hello,\n\nYour payment of $12,400.50 failed because the bank turned it down. The same balance is still due by ${d(3)}.` },
    { k: 'm3', from: 'accounts@slate.example', subject: 'Reminder: invoice 2041', status: 'In progress', amount: 640.15, due: d(5),
      body: `Hi,\n\nA reminder that invoice 2041 for $640.15 is due on ${d(5)}.` },
    { k: 'm4', from: 'collections@northline.example', subject: 'Final notice', status: 'New', amount: 2310.7, due: d(20),
      body: `Your account has invoices more than 60 days past due.\n\nPast due balance: $2,310.70. Please pay by ${d(20)}.` },
    { k: 'm5', from: 'licenses@state.example', subject: 'Your license expires soon', status: 'New', amount: null, due: d(2),
      body: `Your license expires soon. Submit your renewal application by ${d(2)}. You can do it in the portal.` },
    { k: 'm6', from: 'notices@payroll.example', subject: 'Tax request action needed', status: 'New', amount: null, due: null,
      body: 'There are 31 tax request actions needed. Log in and open the action center to view them.' },
    { k: 'm7', from: 'support@hosting.example', subject: 'Invalid payment info', status: 'In progress', amount: null, due: null,
      body: 'You have an unpaid balance and we were unable to charge your card. Please update your card. You can view the invoice in your account. Questions: 800-555-0199.' },
    { k: 'm8', from: 'accounts@slate.example', subject: 'Overdue: invoice 1990', status: 'Done', amount: 300, due: d(-30),
      body: `Invoice 1990 for $300.00 was due on ${d(-30)}.` },
    { k: 'm9', from: 'mailer@studio.example', subject: 'Overdue: invoice 4114', status: 'Not an issue', amount: 3362.75, due: d(-8),
      body: `This is a reminder that invoice 4114 for $3,362.75 was due on ${d(-8)}.` },
    { k: 'm10', from: 'desk@storage.example', subject: 'Storage unit payment', status: 'New', amount: 86.25, due: d(-4),
      body: `Your storage payment of $86.25 was due on ${d(-4)}. Please pay it as soon as you can.` },
  ];
};
const money = (n) => Math.round(n * 100) / 100;
/** What the open emails come to, each balance once. */
export const openTotal = (list) => money(list.filter((e) => !DONE.has(e.status) && !e.repeats && e.amount !== null).reduce((n, e) => n + e.amount, 0));

const COLUMNS = [
  { name: 'Issue', type: 'text', fill: 'One line: what the email is about.' },
  { name: 'Status', type: 'choice', start: 'New', options: ['New', 'In progress', 'Waiting', 'Done', 'Not an issue'] },
  { name: 'Subject', type: 'text', field: 'subject' }, { name: 'From', type: 'text', field: 'sender' }, { name: 'Received', type: 'date', field: 'date' },
  { name: 'Notes', type: 'text' },
];
export const build = (now = new Date()) => ({ title: TITLE,
  spec: { kind: 'tracker', sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', tool: 'search_threads', arguments: { query: 'newer_than:7d' } }],
    blocks: [{ type: 'grid', title: 'Needs action', source: 'C1', key: 'id', rows_path: 'threads', columns: COLUMNS,
      detail: { tool: 'get_thread', argument: 'threadId', text: 'messages.last.plaintextBody' } }] },
  rows: emails(now).map((e, i) => ({ _key: e.k, _source: 'C1', _full: e.body, _ai: { Issue: e.subject }, Issue: e.subject, Status: e.status, Subject: e.subject, From: e.from, Received: `${day(-1, now)}T1${i % 10}:00:00Z`, Notes: e.k === 'm3' ? 'Ana is on it' : '' })) });

export async function seed({ admin, company, userId }) {
  await must(admin.from('silo_builds').insert({ ...build(), company_entity_id: company, created_by: userId, shared: false }), 'seed the tracker');
}

/** A figure as the tile writes it ("$15.4K", "$15,437.60") against its value. */
export function reads(words, value) {
  const m = /(-?)\$?([\d,]+(?:\.\d+)?)\s*([KMB])?/i.exec(String(words).replace(/\s+/g, ' '));
  if (value === null) return !m;
  if (!m) return false;
  const size = { K: 1e3, M: 1e6, B: 1e9 }[(m[3] || '').toUpperCase()] || 1, places = (m[2].split('.')[1] || '').length;
  return Math.abs(Number(m[1] + m[2].replace(/,/g, '')) * size - value) <= (size / 10 ** places) / 2 + 1e-6;
}

/** Read as a colleague: they are really signed in, and the read came back empty.
 *  A read that failed proves nothing. */
export const nothingRead = (own, theirs) => !own.error && own.data?.length === 1 && !theirs.error && Array.isArray(theirs.data) && theirs.data.length === 0;

export async function play({ page, visit, admin, company, userId, view, check, shot, other, asks, receipt }) {
  const phone = view === 'phone';
  const saved = async () => (await must(admin.from('silo_builds').select('id, title, version, spec, rows').eq('company_entity_id', company).eq('created_by', userId), 'read the tracker'));
  const [first, ...more] = await saved();
  check('there is one tracker', first && !more.length);
  const gold = emails(), today = day(0);
  const open = async () => {
    await visit(); await library(page);
    await shown(page, `[data-build-row="${first.id}"] .sb-open`).first().click();
    await page.waitForFunction(() => document.querySelectorAll('[data-silo-build] [data-build-grid] tbody tr[data-row]').length > 0, null, { timeout: 45_000 });
    await page.waitForTimeout(2500);
  };
  const press = async (loc) => { await loc.scrollIntoViewIfNeeded(); await (phone ? loc.tap() : loc.click()); await page.waitForTimeout(500); };
  const rowsShown = () => page.$$eval('[data-build-grid] tbody tr[data-row]', (l) => l.map((t) => t.dataset.row).sort());
  const cardsShown = () => page.$$eval('[data-card-row]', (l) => l.map((t) => t.dataset.cardRow).sort());
  const tile = (id) => page.locator(`.dw[data-widget-id="${id}"]`);
  const kpi = async (id) => (await tile(id).locator('.dw-kpi-value').first().innerText().catch(() => '')).trim();
  const unfilter = async () => { const x = shown(page, '[data-build-filter]'); if (await x.count()) await press(x.first()); };
  const drawn = () => page.waitForFunction(() => !!document.querySelector('[data-build-figures] .dw-kpi-value') && !!document.querySelector('[data-build-figures] canvas'), null, { timeout: 45_000 }).then(() => true, () => false);
  const parts = (b) => {
    const grid = b.spec.blocks.find((x) => x.type === 'grid'), cols = grid.columns, views = b.spec.blocks.filter((x) => x.view);
    const made = (type, was) => cols.find((c) => c.type === type && !c.field && !was.includes(c.name));
    return { cols, views, amount: made('money', []) || made('number', []), due: made('date', []), kind: made('choice', ['Status']),
      of: (x) => { const f = figureOf(x, b.rows, cols, { over, today }); return { ...f, value: x.view.by || x.type === 'cards' ? null : f.rows[0]?.[f.value] ?? null }; } };
  };

  await open();
  if (!phone) {
    // 1. asked in the person's own words
    check('it opens with its ten rows and no figure', (await rowsShown()).length === 10 && !await page.locator('[data-build-figures] .dw').count());
    await shot('before');
    const box = shown(page, '[data-build-revise] input').first();
    await box.fill(ASK); await box.press('Enter');
    const t0 = Date.now();
    const got = await page.waitForFunction(() => !!document.querySelector('[data-build-figures] .dw'), null, { timeout: 240_000 }).then(() => true, () => false);
    check('SILO made figures from the rows', got, { seconds: Math.round((Date.now() - t0) / 1000) });
    await shot('answered');
    if (!got) { check('what it said instead', false, (await page.locator('.silo-main').first().innerText()).slice(-3000)); return; }
    const offer = page.locator('[data-build-fill]').filter({ hasText: 'already here' });
    if (await offer.count()) await press(offer.first());
    await page.waitForTimeout(1500);
    await page.waitForFunction(() => !document.querySelector('[data-build-filling]'), null, { timeout: 120_000 }).catch(() => {});
    await settle(page, { ms: 30_000 });
    check('it says what it filled', await page.locator('[data-build-filled]').count(), await page.locator('[data-build-change]').first().innerText().catch(() => ''));
    await shot('filled');

    // 2. saved: the same build, every row still there with what was typed
    await press(shown(page, '[data-build-save]').first());
    await page.waitForFunction(() => /saved/i.test((document.querySelector('[data-build-save]') || {}).innerText || ''), null, { timeout: 30_000 }).catch(() => {});
    const list = await saved(), b = list.find((x) => x.id === first.id);
    check('saved as the same build, and no other was made', list.length === 1 && b?.version > first.version, { version: b?.version, builds: list.length });
    check('every row and everything typed is as it was', b.rows.length === first.rows.length && first.rows.every((r) => { const now = b.rows.find((x) => x._key === r._key); return now && ['Issue', 'Status', 'Subject', 'From', 'Received', 'Notes', '_full'].every((c) => now[c] === r[c]); }));
    const was = first.spec.blocks[0], grid = b.spec.blocks.find((x) => x.type === 'grid');
    check('every column it had is still there', was.columns.every((c) => grid.columns.some((x) => x.name === c.name && x.type === c.type)));

    // 3. each cell against its email
    const p = parts(b);
    check('it added an amount, a date and a kind', p.amount && p.due && p.kind, p.cols.map((c) => [c.name, c.type, c.fill || null]));
    if (!p.amount || !p.due || !p.kind) return;
    for (const e of gold) {
      const r = b.rows.find((x) => x._key === e.k), a = numberOf(r[p.amount.name]), d = String(r[p.due.name] || '') || null;
      check(`${e.k}: the amount is what the email states${e.amount === null ? ', nothing' : ''}`, a === e.amount, { got: a, says: e.amount });
      check(`${e.k}: the date is what the email states${e.due === null ? ', nothing' : ''}`, d === e.due, { got: d, says: e.due });
    }
    check('every row has a kind', b.rows.every((r) => p.kind.options.includes(r[p.kind.name])), b.rows.map((r) => [r._key, r[p.kind.name]]));
    check('the blocks asked for are there', ['bars', 'cards'].every((t) => p.views.some((x) => x.type === t)) && p.views.filter((x) => x.type === 'kpi').length >= 2, p.views.map((x) => ({ type: x.type, title: x.title, view: x.view, show: x.show })));
  }

  // 4. what is drawn is the rows' own arithmetic, and that is the emails'
  const b = (await saved()).find((x) => x.id === first.id), p = parts(b);
  if (!p.amount || !p.due || !p.kind) { check('there is a finished tracker to open', false); return; }
  check('the figures are drawn', await drawn());
  const kpis = p.views.filter((x) => x.type === 'kpi'), total = kpis.find((x) => x.view.of === 'sum' && x.view.column === p.amount.name && !(x.view.where || []).some((w) => w.due !== undefined));
  const soon = kpis.find((x) => (x.view.where || []).some((w) => w.column === p.due.name && Number.isInteger(w.due)));
  const bars = p.views.find((x) => x.type === 'bars' && x.view.by === p.kind.name), cards = p.views.find((x) => x.type === 'cards');
  for (const k of kpis) { const f = p.of(k), said = await kpi(k.id); check(`${k.title}: the figure on screen is its rows' own`, reads(said, f.value), { said, value: f.value, note: f.note }); }
  if (!phone) {
    const want = openTotal(gold), f = total && p.of(total);
    check('the total is the open emails, each balance once', f && money(f.value) === want, { got: f?.value, want, view: total?.view });
    check('and says how many rows gave it an amount', /^From \d+ of \d+ rows/.test(await tile(total?.id).locator('.sv-note').first().innerText().catch(() => '')), await tile(total?.id).locator('.sv-note').first().innerText().catch(() => ''));
    const due = gold.filter((e) => !DONE.has(e.status) && e.due && e.due >= today && e.due <= day(soon ? (soon.view.where.find((w) => w.due !== undefined).due) : 7));
    const s = soon && p.of(soon), once = due.filter((e) => !e.repeats);
    check('due this week is the emails due in it', s && (soon.view.of === 'sum' ? [due, once].some((l) => money(l.reduce((n, e) => n + (e.amount || 0), 0)) === money(s.value || 0)) : [due.length, once.length].includes(s.value)), { got: s?.value, emails: due.map((e) => e.k), view: soon?.view });
    check('the cards are the open emails', cards && JSON.stringify([...p.of(cards).keys].sort()) === JSON.stringify(gold.filter((e) => !DONE.has(e.status)).map((e) => e.k).sort()), { got: cards && p.of(cards).keys, view: cards?.view });
  }
  check('the cards on screen are the rows it names', cards && JSON.stringify(await cardsShown()) === JSON.stringify([...p.of(cards).keys].sort()), await cardsShown());
  check('it fits the screen', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]));
  await shot('figures');

  // 5. pressing narrows the table to the rows behind it
  const all = await rowsShown();
  if (soon) {
    await press(tile(soon.id).locator('.dw-kpi').first());
    check('pressing a figure shows its rows', JSON.stringify(await rowsShown()) === JSON.stringify([...p.of(soon).keys].sort()), await rowsShown());
    await shot('figure-pressed');
    await unfilter();
    check('and lets them all go again', (await rowsShown()).length === all.length);
  }
  if (bars) {
    const groups = p.of(bars).groups, at = await tile(bars.id).evaluate((n) => {
      n.scrollIntoView({ block: 'center' });
      const node = n.querySelector('canvas').closest('[_echarts_instance_]'), chart = window.echarts.getInstanceByDom(node), o = chart.getOption(), flat = o.yAxis[0].type === 'category';
      const names = (flat ? o.yAxis[0] : o.xAxis[0]).data.map((d) => String(d && typeof d === 'object' ? d.value : d)), q = chart.convertToPixel('grid', flat ? [0.5, 0] : [0, 0.5]);
      return { name: names[0], x: q[0], y: q[1] };
    });
    await page.waitForTimeout(400);
    const r = await tile(bars.id).locator('canvas').first().boundingBox();
    await (phone ? page.touchscreen.tap(r.x + at.x, r.y + at.y) : page.mouse.click(r.x + at.x, r.y + at.y));
    await page.waitForTimeout(800);
    const want = [...(groups.get(at.name) || [])].map(String).sort();
    check('pressing a bar shows its rows', want.length && JSON.stringify(await rowsShown()) === JSON.stringify(want), { bar: at.name, want, got: await rowsShown() });
    await shot('bar-pressed');
    await unfilter();
  }
  const card = page.locator('[data-card-row]').first(), key = await card.getAttribute('data-card-row');
  await press(card);
  check('pressing a card opens its email', (await page.locator('[data-row-side]').innerText().catch(() => '')).includes(gold.find((e) => e.k === key).body.split('\n')[0].slice(0, 30)));
  await shot('card-open');
  const x = shown(page, '[data-side-close]'); if (await x.count()) await press(x.first());

  // 6. a status changed moves the total; the desktop finishes m3, the phone reopens it
  const status = page.locator('[data-row="m3"] [aria-label="Status"]').first();
  await status.scrollIntoViewIfNeeded(); await status.selectOption(phone ? 'In progress' : 'Done');
  await page.evaluate(() => document.activeElement.blur());
  let now = null;
  for (let i = 0; i < 20; i += 1) { now = (await saved())[0]; if (now.rows.find((r) => r._key === 'm3').Status === (phone ? 'In progress' : 'Done')) break; await page.waitForTimeout(1000); }
  check('a changed status saves itself', now.rows.find((r) => r._key === 'm3').Status === (phone ? 'In progress' : 'Done') && now.rows.length === 10);
  const after = parts(now);
  if (total) {
    const said = await kpi(total.id), moved = money(after.of(total).value - p.of(total).value);
    check('and the total moves by that amount', reads(said, after.of(total).value) && moved === (phone ? 640.15 : -640.15), { said, moved });
  }

  // 7. opened again, it is the same build
  await open(); await drawn();
  const again = (await saved())[0];
  check('opened again it is the same, and opening changed nothing', again.version === now.version && JSON.stringify(again.spec) === JSON.stringify(now.spec) && JSON.stringify(again.rows) === JSON.stringify(now.rows), { was: now.version, now: again.version });
  for (const k of kpis) check(`${k.title}: the same after opening again`, reads(await kpi(k.id), after.of(k).value), await kpi(k.id));
  await shot('opened-again');

  // 8. what it cost, and who can see it
  const own = await other.from('profiles').select('id').limit(1), theirs = await other.from('silo_builds').select('id').eq('id', first.id);
  check('a colleague, signed in, cannot read it', nothingRead(own, theirs), { own: own.error || own.data?.length, theirs: theirs.error || theirs.data?.length });
  if (!phone) for (const a of asks) { const r = await receipt(a.request_id); check('the question was charged once and settled', r.settled, { cents: r.cents, holds: r.holds }); }
  const fills = await must(admin.from('ai_credit_reservations').select('model, status, outcome, provider_cost_micros, held_micros, usage').eq('source_ref', first.id).eq('user_id', userId), 'read the fills');
  check('every read of the emails is settled', fills.length > 0 && fills.every((h) => h.status === 'settled' && Number(h.held_micros) === 0), fills);
}
