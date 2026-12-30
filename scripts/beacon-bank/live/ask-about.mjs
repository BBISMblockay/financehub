// "Ask about this" on a build, with the real model: a point on its chart, two
// of its rows, and the whole of it. Every figure an answer must hold is worked
// out from the test user's own bills in the database, as they are at that
// moment. One bill changes between ticking its row and asking.
import { must } from '../run.mjs';
import { visible as shown } from '../week-run.mjs';
import { library } from '../look.mjs';

export const who = 'finance';

const TITLE = 'WEEK bills to ask about';
// In every row and nowhere else, so any copy of a row's content can be found.
const MARK = 'WEEK-KEEPOUT-5821';
const BILLS = [
  ['WEEK-801', 'WEEK Harbor Mill', 1250.4, 3], ['WEEK-802', 'WEEK Harbor Mill', 640.15, 12],
  ['WEEK-803', 'WEEK Slate Print', 86.25, 5], ['WEEK-804', 'WEEK Northline Freight', 2310.7, 1],
];
const mine = "from payment_requests where invoice_number like 'WEEK-80%' and completed = false";
export const build = () => ({
  title: TITLE,
  spec: { kind: 'workspace',
    sources: [{ id: 'R1', kind: 'sql', sql: `select vendor_name, sum(amount_due) as amount_due, count(*) as bills ${mine} group by 1 order by 1` },
      { id: 'R2', kind: 'sql', sql: `select id as bill_id, vendor_name, invoice_number, amount_due, due_date, notes_comments ${mine} order by invoice_number` }],
    blocks: [{ id: 'by-vendor', type: 'bars', title: 'Open bills by vendor', source: 'R1', label: 'vendor_name', value: 'amount_due' },
      { id: 'bills', type: 'grid', title: 'Open bills', source: 'R2', key: 'bill_id', columns: [{ name: 'Invoice', type: 'text', field: 'invoice_number' }, { name: 'Vendor', type: 'text', field: 'vendor_name' },
        { name: 'Amount', type: 'money', field: 'amount_due' }, { name: 'Due', type: 'date', field: 'due_date' }, { name: 'Notes', type: 'text', field: 'notes_comments' }] }] },
  rows: [] });

export async function seed({ admin, company, userId }) {
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  await must(admin.from('payment_requests').insert(BILLS.map(([invoice_number, vendor_name, amount_due, n]) => ({ invoice_number, vendor_name, amount_due, due_date: day(n), workflow_status: 'new',
    completed: false, request_type: 'invoice_vendor_payment', notes_comments: MARK, company_entity_id: company, created_by: userId, assigned_to: userId }))), 'seed bills');
  await must(admin.from('silo_builds').insert({ ...build(), company_entity_id: company, created_by: userId, shared: false }), 'seed the build');
}

/** Does the answer hold this amount, with or without its cents when they round? */
export function says(answer, amount) {
  const plain = String(answer).replace(/(\d),(?=\d{3})/g, '$1');
  return new RegExp(`(^|[^\\d.])${amount.toFixed(2).replace('.', '\\.').replace(/\\\.00$/, '(\\.00)?')}(?!\\d)`).test(plain);
}
/** The answer as the person reads it, in the page: not the question above it,
 *  what it was about or what has changed since, which can hold the same figures. */
export const answerShown = () => [...document.querySelectorAll('[data-beside]:not([hidden]) [data-ask="done"] > *')]
  .filter((e) => !e.matches('.tc-ctx, .tc-beside-x, [data-about-of], [data-about-moved]')).map((e) => e.innerText).join('\n').trim();
/** Each thing an answer must say, said both in what was kept and on the screen. */
export const bothSay = (answers, kept, shown) => { const there = answers(shown); return answers(kept).map(([words, right], i) => [words, right && there[i][1]]); };
const sum = (rows) => Math.round(rows.reduce((n, r) => n + Number(r.amount_due), 0) * 100) / 100;

export async function play({ page, visit, admin, company, userId, view, check, shot, other, asks, receipt }) {
  // An older chat of the same person is no part of this.
  const began = new Date().toISOString();
  const bills = () => must(admin.from('payment_requests').select('id, invoice_number, vendor_name, amount_due').eq('company_entity_id', company).eq('created_by', userId).order('invoice_number'), 'read the bills');
  const [saved] = await must(admin.from('silo_builds').select('id').eq('company_entity_id', company).eq('created_by', userId).eq('title', TITLE), 'read the build');
  await visit();
  await library(page);
  await shown(page, `[data-build-row="${saved.id}"] .sb-open`).first().click();
  await page.waitForFunction(() => !!document.querySelector('[data-silo-build] input[data-ask-row]') && !!document.querySelector('[data-build-figures] canvas'), null, { timeout: 45_000 });
  await page.waitForTimeout(1500);
  const opened = await bills();
  const drawn = await page.locator('[data-silo-build]').first().innerText();
  check('the build shows every bill as the database has it', opened.every((b) => drawn.includes(b.invoice_number)) && opened.length === BILLS.length);
  await shot('opened');

  const chip = () => page.$eval('[data-about-chip]', (e) => (e.hidden ? '' : e.innerText));
  const ask = async (what, question, answers) => {
    const n = asks.length, at = Date.now();
    await page.fill('.tc-cmd input[name="q"]', question);
    await page.press('.tc-cmd input[name="q"]', 'Enter');
    // The answer that belongs to THIS question: the one before it can still be on the page.
    for (let i = 0; asks.length === n && i < 120; i += 1) await page.waitForTimeout(250);
    const sent = asks[n];
    check(`${what}: the question was sent with what it is about`, sent?.canvas_about, sent?.canvas_about && { what: sent.canvas_about.what, version: sent.canvas_about.version });
    if (!sent) { await shot(what.replace(/\W+/g, '-')); return null; }
    const done = await page.waitForFunction((q) => { const a = document.querySelector('[data-beside]:not([hidden])'); return !!a && !!a.querySelector('[data-ask="done"]') && a.innerText.includes(q); }, question, { timeout: 180_000 }).then(() => true, () => false);
    const seconds = Math.round((Date.now() - at) / 100) / 10;
    const [kept] = await must(admin.from('silo_chat_responses').select('created_by, http_status, response').eq('request_id', sent.request_id), 'read the answer');
    const said = String(kept?.response?.answer || '');
    check(`${what}: answered`, kept?.http_status === 200 && said, { question, answer: said, seconds });
    const shownAnswer = done ? await page.evaluate(answerShown) : '';
    check(`${what}: the answer is on the screen`, done && /\S/.test(shownAnswer), shownAnswer);
    for (const [words, right] of bothSay(answers, said, shownAnswer)) check(`${what}: ${words}`, right, { kept: said, shown: shownAnswer });
    check(`${what}: the build stays open`, await page.locator('[data-silo-build]').first().isVisible().catch(() => false) || view === 'phone');
    check(`${what}: the answer fits the screen`, await page.evaluate(() => { const a = document.querySelector('[data-beside]:not([hidden])'), r = a && a.getBoundingClientRect(); return !!r && r.width > 200 && r.left >= -1 && r.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; }));
    await shot(what.replace(/\W+/g, '-'));

    // What was kept of it, and what it cost.
    const r = await receipt(sent.request_id), log = JSON.stringify(r.audit || {});
    const about = r.audit?.diagnostics?.context?.about || {};
    check(`${what}: the log names the build and nothing in it`, r.audit && about.id === saved.id && r.audit.answer === null && !r.audit.history_snapshot && !(r.audit.queries_run || []).length
      && ![MARK, ...opened.flatMap((b) => [b.vendor_name, b.invoice_number])].some((w) => log.includes(w)), { about, diagnostics: Object.keys(r.audit?.diagnostics || {}) });
    check(`${what}: charged once and settled`, r.settled && r.holds.every((h) => h.user_id === userId) && new Set(r.holds.map((h) => h.model)).size === r.holds.length,
      { cents: r.cents, holds: r.holds.map((h) => ({ model: h.model, status: h.status, outcome: h.outcome, charged_micros: h.charged_micros, provider_cost_micros: h.provider_cost_micros })) });
    // A colleague in the same workspace, reading as themselves.
    const reads = await Promise.all([['silo_chat_responses', 'request_id', sent.request_id], ['silo_chat_audit_log', 'request_id', sent.request_id], ['silo_builds', 'id', saved.id], ['beacon_chats', 'created_by', userId]]
      .map(async ([t, k, v]) => { const { data, error } = await other.from(t).select('*').eq(k, v); return [t, error ? 'failed' : data.length]; }));
    check(`${what}: a colleague can read none of it`, reads.every(([, n2]) => n2 === 0), reads);
    return sent;
  };
  // What stands beside the answer: the chart's total, and the row that changed.
  const besideIt = async (what, bill) => {
    const all = await bills(), whole = (n) => Math.floor(n).toLocaleString('en-US');
    const got = await page.evaluate((id) => {
      const row = document.querySelector(`input[data-ask-row="${id}"]`)?.closest('tr');
      return { figures: document.querySelector('[data-build-figures]')?.innerText || '', row: row ? row.innerText + ' ' + [...row.querySelectorAll('input')].map((i) => i.value).join(' ') : '' };
    }, bill.id);
    check(`${what}: the chart beside it has the total as it is now`, got.figures.includes('$' + Math.round(sum(all)).toLocaleString('en-US')), got.figures);
    check(`${what}: so has the row that changed`, got.row.includes(whole(Number(all.find((b) => b.id === bill.id).amount_due))), got.row);
  };
  const closeBeside = async () => { const x = shown(page, '[data-beside] .tc-beside-x'); if (await x.count()) await x.first().click(); await page.waitForTimeout(500); };
  const drop = async () => { const x = shown(page, '[aria-label="Ask without this"]'); if (await x.count()) await x.first().click(); };

  // A colleague really is signed in, or reading nothing would prove nothing.
  const { data: own } = await other.from('profiles').select('id').limit(1);
  check('the colleague is signed in', (own || []).length === 1);

  // 1. a point on the chart: press the bar of the vendor with two bills
  const spot = await page.evaluate((vendor) => {
    const c = document.querySelector('[data-build-figures] canvas'); c.scrollIntoView({ block: 'center' });
    const node = c.closest('[_echarts_instance_]'), chart = window.echarts.getInstanceByDom(node), o = chart.getOption();
    const flat = o.yAxis[0].type === 'category', names = (flat ? o.yAxis[0] : o.xAxis[0]).data.map((d) => String(d && typeof d === 'object' ? d.value : d));
    const at = names.indexOf(vendor); if (at < 0) return null;
    const p = chart.convertToPixel('grid', flat ? [100, at] : [at, 100]), r = node.getBoundingClientRect();
    return { x: r.x + p[0], y: r.y + p[1] };
  }, 'WEEK Harbor Mill');
  check('the chart has the vendor to press', spot);
  if (spot) {
    await (view === 'phone' ? page.touchscreen.tap(spot.x, spot.y) : page.mouse.click(spot.x, spot.y));
    await page.waitForTimeout(800);
    const harbor = (await bills()).filter((b) => b.vendor_name === 'WEEK Harbor Mill');
    check('chart point: the chip names it', (await chip()).includes('WEEK Harbor Mill'), await chip());
    const sent = await ask('chart point', 'How much is this in total, and how many bills is it?', (a) => [['the amount is right', says(a, sum(harbor))], ['the count is right', /\b(2|two)\b/i.test(a)]]);
    const about = sent?.canvas_about;
    check('chart point: it is the point pressed', about?.what === 'point' && about.value === 'WEEK Harbor Mill' && about.rows.length === 1 && Math.abs(Number(about.rows[0].amount_due) - sum(harbor)) < 0.001, about);
    await closeBeside(); await drop();
  }

  // 2. two rows, one of which changes before the question
  const pickTwo = opened.filter((b) => ['WEEK-803', 'WEEK-804'].includes(b.invoice_number));
  for (const b of pickTwo) await page.locator(`input[data-ask-row="${b.id}"]`).first().check({ force: true });
  await page.waitForTimeout(400);
  check('two rows: the chip counts them', /^2 selected/.test(await chip()), await chip());
  const changed = pickTwo[1], now = Math.round((Number(changed.amount_due) + 104.3) * 100) / 100;
  await must(admin.from('payment_requests').update({ amount_due: now }).eq('id', changed.id).eq('company_entity_id', company).eq('created_by', userId), 'change a bill');
  const two = (await bills()).filter((b) => pickTwo.some((p) => p.id === b.id));
  const rows = await ask('two rows', 'What do these add up to?', (a) => [['the sum is right, with the changed bill as it is now', says(a, sum(two))]]);
  check('two rows: exactly those two were sent, as they are now', rows?.canvas_about.what === 'rows' && rows.canvas_about.rows.length === 2 && Math.abs(rows.canvas_about.rows.reduce((n, r) => n + Number(r.Amount), 0) - sum(two)) < 0.001, rows?.canvas_about);
  const moved = await page.locator('[data-beside]:not([hidden]) [data-about-moved]').first().innerText().catch(() => '');
  check('two rows: the page says what changed', says(moved, now), moved);
  const line = await page.locator('[data-beside]:not([hidden]) [data-about-of]').first().innerText().catch(() => '');
  check('two rows: the line over the answer has the total as it is now', !!line && (await chip()).startsWith(line), [line, await chip()]);
  await besideIt('two rows', changed);
  await closeBeside(); await drop();

  // 3. nothing picked: the whole build. The bill changes once more first, so
  // only this question can bring what is beside it up to date.
  await must(admin.from('payment_requests').update({ amount_due: Math.round((now + 50.25) * 100) / 100 }).eq('id', changed.id).eq('company_entity_id', company).eq('created_by', userId), 'change a bill');
  const all = await bills(), most = [...all].sort((a, b) => b.amount_due - a.amount_due)[0];
  const whole = await ask('whole build', 'What is the total of all the bills here, and which single bill is the largest?', (a) => [['the total is right', says(a, sum(all))], ['the largest is right', says(a, Number(most.amount_due)) && a.includes(most.vendor_name.replace(/^WEEK /, ''))]]);
  check('whole build: all of it was sent and nothing else', whole?.canvas_about.what === 'whole' && whole.canvas_about.blocks.length === 2 && whole.canvas_about.blocks[1].rows.length === all.length && !/Today page/.test(JSON.stringify(whole)), whole?.canvas_about);

  await besideIt('whole build', changed);

  // After a refresh the build is as it was: asking changed nothing.
  const [after] = await must(admin.from('silo_builds').select('spec').eq('id', saved.id), 'read the build again');
  check('asking left the build as it was', after.spec.blocks.length === 2 && after.spec.sources.length === 2);
  const chats = await must(admin.from('beacon_chats').select('turns').eq('company_entity_id', company).eq('created_by', userId).gte('created_at', began), 'read the chats');
  check('the chats kept are marked private and hold no row', chats.length > 0 && chats.every((c) => c.turns.every((t) => t.private === true)) && !JSON.stringify(chats).includes(MARK), chats);
  await visit();
  check('the page opens again after a refresh', await page.locator('.tc-cmd input').first().isVisible());
}
