// The canvas as a phone shows it, upright and turned, on the live page: the
// home, what SILO found, its review, an answer, the library, a tracker, one
// row of it and a board, measured as the browser suite measures them. It
// reads: nothing it opens is saved, sent or approved, and what it types into
// Ask while turning is never sent. One question is asked for each screen size.
import { createRequire } from 'node:module';
import { must } from '../run.mjs';
import { settle, visible as shown } from '../week-run.mjs';
import { filled, samples } from '../look.mjs';

const need = createRequire(import.meta.url), { measure, downThePage, problems, footPlace } = need('../../../v2/tests/lib/canvas-phone-measure.js'), { tables } = need('../../../v2/tests/lib/canvas-phone-fixtures.js');

export const who = 'finance';
const size = (width, height) => ({ viewport: { width, height }, isMobile: true, hasTouch: true });
export const views = { upright: size(390, 844), large: size(430, 932), turned: size(951, 587), 'turned-tall': size(951, 669), 'turned-small': size(844, 390) };

const TITLE = 'WEEK bills on a phone', ASK = 'Which of my open bills whose number starts with WEEK-83 are due first? Show a table with the invoice number, vendor, amount and due date.';
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const BILLS = [['WEEK-831', 'WEEK Harbor Mill', 1250.4, 3], ['WEEK-832', 'WEEK Slate Print', 86.25, 5], ['WEEK-833', 'WEEK Northline Freight', 2310.7, 1], ['WEEK-834', 'WEEK Quiet Dye House', 640.15, 12]];
export const build = () => ({ title: TITLE, spec: { kind: 'tracker',
  sources: [{ id: 'R1', kind: 'sql', sql: "select id as bill_id, vendor_name, invoice_number, amount_due, due_date from payment_requests where invoice_number like 'WEEK-83%' and completed = false order by invoice_number" }],
  blocks: [{ id: 'bills', type: 'grid', title: 'Open bills', source: 'R1', key: 'bill_id', columns: [{ name: 'Invoice', type: 'text', field: 'invoice_number' }, { name: 'Vendor', type: 'text', field: 'vendor_name' },
    { name: 'Amount', type: 'money', field: 'amount_due' }, { name: 'Due', type: 'date', field: 'due_date' }, { name: 'Status', type: 'choice', options: ['Open', 'Done'], default: 'Open' }, { name: 'Notes', type: 'text' }] }] } });

export async function seed({ admin, company, userId }) {
  const own = { company_entity_id: company, created_by: userId };
  await must(admin.from('payment_requests').insert(BILLS.map(([invoice_number, vendor_name, amount_due, n]) => ({ ...own, invoice_number, vendor_name, amount_due, due_date: day(n), assigned_to: userId, workflow_status: 'new', completed: false, request_type: 'invoice_vendor_payment' }))), 'seed bills');
  await must(admin.from('silo_builds').insert({ ...build(), ...own, rows: [], shared: false }), 'seed the tracker');
}

/** Reads the canvas makes that the week had no need of. The last also notes, in
 *  the report cache, that the figures were asked for. */
export const may = (rpc) => ['silo_my_items', 'silo_handoff_can_open', 'silo_findings_state', 'silo_today_desk', 'billing_entitlement', 'active_company_id', 'silo_report_result_get'].includes(rpc);
/** What the page is told of one made-up finding with a task to review, for a
 *  person SILO has found nothing for. Its reads, and that it was opened: any
 *  other call, or one about another finding, is not answered here (undefined). */
export function found(rpc, body = {}) {
  const t = tables({}), f = { ...t.silo_findings.find((x) => x.id === 'f-ads'), clears: true, place: 1 }, ours = body?.p_id === f.id, ids = body?.p_ids;
  if (rpc === 'silo_findings_state') return t.found_state[0];
  if (rpc === 'silo_findings_list') return [f];
  if (rpc === 'silo_findings_still' && Array.isArray(ids) && ids.every((id) => id === f.id)) return ids.map((id) => ({ id, still: true, same: true }));
  if (rpc === 'silo_finding_ready' && ours) return true;
  if (rpc === 'silo_finding_opened' && ours) return null;
  return undefined;
}
/** Answers those in this browser. The rest goes on to the live guard
 *  (live.mjs), which refuses it and writes down that it was tried. */
export const tellOf = (page) => page.route('**/rest/v1/rpc/silo_finding*', (route) => {
  const r = route.request(); if (r.method() === 'OPTIONS') return route.fallback();
  let body = {}; try { body = r.postDataJSON() || {}; } catch { /* no body */ }
  const said = found(new URL(r.url()).pathname.split('/').pop(), body);
  return said === undefined ? route.fallback() : route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(said ?? null) });
});

export async function play({ page, visit, admin, company, userId, check, shot, refused, asks, receipt }) {
  const { width, height } = page.viewportSize(), turned = width > height;
  const sample = samples(company, userId);
  // A board to look at where the person has none, written nowhere (look.mjs).
  for (const table of ['dashboards_v', 'dashboard_widgets_v']) {
    await page.route((to) => to.pathname === `/rest/v1/${table}`, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch(), got = await response.json().catch(() => null), more = response.ok() ? filled(route.request().url(), got, sample) : null;
      return route.fulfill(more ? { response, json: more } : { response });
    });
  }
  const mine = () => Promise.all([must(admin.from('payment_requests').select('id, invoice_number, vendor_name, amount_due, due_date, workflow_status, completed').eq('company_entity_id', company).eq('created_by', userId).order('invoice_number'), 'read the bills'),
    must(admin.from('silo_builds').select('id, title, spec').eq('company_entity_id', company).eq('created_by', userId), 'read the tracker')]);
  const before = JSON.stringify(await mine());
  const top = (sel) => page.evaluate((s) => { const n = [...document.querySelectorAll(s)].find((e) => e.checkVisibility()); return n ? Math.round(n.getBoundingClientRect().top) : 9999; }, sel);
  const screen = async (name, ask = true) => {
    await settle(page, { ms: 20_000 });
    await shot(name);
    const m = await page.evaluate(measure), wrong = problems(m);
    check(`${name}: nothing sideways, small or out of reach`, !wrong, wrong);
    if (!ask) return;
    const gone = await page.evaluate(downThePage);
    check(`${name}: Ask and the header all the way down`, !gone, gone);
    check(`${name}: the bar is ${turned ? 'at the side' : 'under Ask'}`, !!m.bar && !!m.ask && (turned ? m.bar.right <= 70 : m.bar.top >= m.ask.bottom), [m.bar, m.ask]);
    check(`${name}: one row of header`, !!m.head && m.head.bottom - m.head.top <= 62, m.head);
  };
  const library = async () => {
    const icon = shown(page, '.tc-workflows-open').first();
    if (await icon.count()) await icon.click();
    else { await shown(page, '[data-pal-open]').first().click(); await shown(page, 'dialog[open] button').filter({ hasText: 'Library' }).first().click(); }
    await shown(page, '.tc-workflow-nav button').filter({ hasText: /^Boards$/ }).click();
    await shown(page, '[data-build-row] .sb-open').first().waitFor({ timeout: 20_000 });
  };

  await visit();
  check('the phone layout is on', await page.evaluate(() => document.documentElement.classList.contains('silo-phone')));
  await screen('home');

  // typed, then turned and turned back
  const ask = shown(page, '.tc-cmd input').first();
  await ask.fill('Half a question');
  await page.setViewportSize({ width: height, height: width }); await page.waitForTimeout(700); await shot('home-turned');
  await page.setViewportSize({ width, height }); await page.waitForTimeout(700);
  check('what was typed is there after turning and back', await ask.inputValue() === 'Half a question');
  await ask.fill('');

  // Something found, given to this browser only: what is first, opened, and its review.
  await tellOf(page);
  await visit();
  await page.waitForSelector('.sf-first', { timeout: 30_000 });
  await screen('found');
  check('home: what needs you first is at the top', await top('.sf-first') <= (turned ? 110 : 120), await top('.sf-first'));
  await shown(page, '.sf-sec .sf-row').first().click(); await screen('item');
  await shown(page, '.sf-first .bcn-btn--primary, .sf-open .bcn-btn--primary').first().click();
  await page.waitForSelector('.tc-review-foot .bcn-btn--primary', { timeout: 30_000 });
  await screen('review');
  check('review: its press is in view', await page.evaluate(() => { const b = [...document.querySelectorAll('.tc-review-foot .bcn-btn--primary')].find((n) => n.checkVisibility()), a = document.querySelector('.tc-bottom'); return !!b && b.getBoundingClientRect().bottom <= a.getBoundingClientRect().top + 1; }));
  const place = await page.evaluate(footPlace);
  check('review: it ends its form, or stands on Ask', !place, place);
  await page.unroute('**/rest/v1/rpc/silo_finding*');

  await visit(); await library(); await screen('library', false);
  await shown(page, '[data-build-row] .sb-open').filter({ hasText: TITLE }).first().click();
  await page.waitForFunction(() => document.querySelectorAll('[data-build-grid] tbody tr[data-row]').length === 4, null, { timeout: 60_000 });
  await screen('tracker');
  const y = await top('[data-build-grid] tbody tr[data-row]');
  check('tracker: its first row is in the top half', y <= height / 2, y);
  await shown(page, '.tc-phone-open').first().click();
  await page.waitForSelector('tr.is-phone-open', { timeout: 15_000 });
  await screen('row');
  const labels = await page.$$eval('tr.is-phone-open td[data-ph-label]', (es) => es.filter((e) => e.checkVisibility()).map((e) => e.dataset.phLabel));
  check('row: every column is there', ['Vendor', 'Amount', 'Due', 'Status', 'Notes'].every((w) => labels.includes(w)), labels);
  // the bill it names, opened in the row, and one Back to the cards
  await shown(page, 'tr.is-phone-open .tc-row-open').first().click();
  await page.waitForSelector('tr.tc-row-work .bcn-btn', { timeout: 30_000 });
  await screen('bill');
  await shown(page, '.tc-phone-back').first().click(); await page.waitForTimeout(1200);
  const back = await page.evaluate(() => [document.querySelectorAll('tr.tc-row-work').length, [...document.querySelectorAll('[data-build-grid] tbody tr[data-row]')].filter((n) => n.checkVisibility()).length]);
  check('one Back shows the four cards again', back[0] === 0 && back[1] === 4, back);

  await visit(`&board=${sample.dashboards_v[0].id}`);
  await page.waitForSelector('#grid .dw-table tbody tr', { timeout: 45_000 });
  await screen('board');
  const tile = await top('#grid .grid-stack-item');
  check('board: its first figure is in the top half', tile <= height / 2, tile);

  await visit();
  const box = shown(page, '.tc-cmd input').first(); await box.fill(ASK); await box.press('Enter');
  const told = await page.waitForSelector('.tc-beacon-answer table', { timeout: 240_000 }).then(() => true, () => false);
  check('SILO answered with a table', told);
  await screen('answer');
  if (told) { const words = await page.locator('.tc-beacon-answer').first().innerText(); check('answer: the bills are in it', BILLS.every(([n]) => words.includes(n)), words.slice(0, 600)); }
  for (const a of asks) { const r = await receipt(a.request_id); check('the question was charged once and settled', r.settled, { cents: r.cents, holds: r.holds }); }

  check('nothing it opened was changed', JSON.stringify(await mine()) === before);
  check('the page tried to save no record', !refused.length, refused);
}
