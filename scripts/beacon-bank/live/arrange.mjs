// A tracker's blocks placed by hand: moved, sized and saved on a desktop, one
// more block asked of the real model without moving the rest, then opened on a
// phone. The rows are the ten invented emails of tracker-views.mjs, already
// filled in, so only that one question costs anything.
import { must } from '../run.mjs';
import { visible as shown } from '../week-run.mjs';
import { library } from '../look.mjs';
import { build as tracker, emails, nothingRead } from './tracker-views.mjs';

export const who = 'brand';
export const makes = ['silo_builds'];

const TITLE = 'WEEK Placed watch';
export const ASK = 'Add one more block: a bar chart of the open rows by Status. Change nothing else.';
export const build = (now = new Date()) => {
  const b = tracker(now), grid = b.spec.blocks[0], said = Object.fromEntries(emails(now).map((e) => [e.k, e]));
  grid.id = 'b1'; delete grid.detail;
  for (const c of grid.columns) delete c.fill;
  grid.columns.push({ name: 'Due', type: 'date' }, { name: 'Amount', type: 'money' }, { name: 'Kind', type: 'choice', options: ['Bill', 'Notice'] });
  const open = { of: 'count', open: true };
  return { ...b, title: TITLE,
    spec: { ...b.spec, blocks: [{ id: 'b2', type: 'kpi', title: 'Open', view: open }, { id: 'b3', type: 'kpi', title: 'Amount stated', view: { of: 'sum', column: 'Amount', open: true, once: ['From', 'Amount'] } },
      { id: 'b4', type: 'bars', title: 'By kind', view: { ...open, by: 'Kind' } }, { id: 'b5', type: 'cards', title: 'Open now', view: { open: true }, show: ['From', 'Due'] }, grid] },
    rows: b.rows.map(({ _full, _ai, ...r }) => ({ ...r, Due: said[r._key].due || '', Amount: said[r._key].amount ?? '', Kind: said[r._key].amount === null ? 'Notice' : 'Bill' })) };
};
export async function seed({ admin, company, userId }) {
  await must(admin.from('silo_builds').insert({ ...build(), company_entity_id: company, created_by: userId, shared: false }), 'seed the tracker');
}

/** Two sets of places are one: { b2: { x, y, w, h } }, whatever the order of either. */
export const samePlaces = (a, b) => {
  const flat = (p) => JSON.stringify(Object.entries(p).map(([k, v]) => [k, v && [v.x, v.y, v.w, v.h]]).sort((m, n) => (m[0] < n[0] ? -1 : 1)));
  return Object.keys(a).length > 0 && Object.values(a).every(Boolean) && flat(a) === flat(b);
};
const placesOf = (b) => Object.fromEntries(b.spec.blocks.map((x) => [x.id, x.at || null]));

export async function play({ page, visit, admin, company, userId, view, check, shot, other, asks, receipt }) {
  const phone = view === 'phone';
  const saved = async () => (await must(admin.from('silo_builds').select('id, title, version, spec, rows').eq('company_entity_id', company).eq('created_by', userId), 'read the tracker'));
  const [first, ...more] = await saved();
  check('there is one tracker', first && !more.length);
  const open = async () => {
    await visit(); await library(page);
    await shown(page, `[data-build-row="${first.id}"] .sb-open`).first().click();
    await page.waitForFunction(() => document.querySelectorAll('[data-silo-build] [data-build-grid] tbody tr[data-row]').length > 0 && !!document.querySelector('[data-build-figures] canvas'), null, { timeout: 60_000 });
    await page.waitForTimeout(2500);
  };
  const drawn = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-build-figures] .grid-stack-item')].map((e) => { const n = e.gridstackNode; return [e.getAttribute('gs-id'), { x: n.x, y: n.y, w: n.w, h: n.h }]; })));
  const kpi = async (id) => (await page.locator(`.dw[data-widget-id="${id}"] .dw-kpi-value`).first().innerText().catch(() => '')).trim();
  const savedAfter = async (version) => { let b = null; for (let i = 0; i < 20; i += 1) { b = (await saved())[0]; if (b.version > version) break; await page.waitForTimeout(1000); } return b; };
  const tool = (id, what) => page.locator(`.dw[data-widget-id="${id}"] [data-tile-do="${what}"]`);
  await open();

  if (!phone) {
    const rows = JSON.stringify(first.rows), figures = [await kpi('b2'), await kpi('b3')];
    check('the figures are drawn', figures.every(Boolean), figures);
    await page.locator('[data-build-arrange]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-tile-do="move"]').length === 5, null, { timeout: 30_000 }); await page.waitForTimeout(800);
    await shot('arranging');
    // by its title, by its corner, and by keyboard
    const was = await drawn(), title = await page.locator('.dw[data-widget-id="b2"] .dw-title').boundingBox(), far = await page.locator('.dw[data-widget-id="b3"]').boundingBox();
    await page.mouse.move(title.x + 8, title.y + 6); await page.mouse.down(); await page.mouse.move(far.x + 40, title.y + 14, { steps: 12 }); await page.mouse.move(far.x + far.width / 2, title.y + 8, { steps: 10 }); await page.waitForTimeout(300); await page.mouse.up(); await page.waitForTimeout(600);
    let at = await drawn(); check('a figure is dragged by its title', at.b2.x > was.b2.x, { was: was.b2, now: at.b2 });
    await tool('b4', 'narrow').click(); await tool('b4', 'narrow').click(); await page.waitForTimeout(400);
    check('a chart is made narrower', (await drawn()).b4.w === at.b4.w - 2, (await drawn()).b4);
    await tool('b1', 'move').focus(); await page.keyboard.press('ArrowUp'); await page.waitForTimeout(400);
    at = await drawn(); check('the tracker goes over the cards by keyboard', at.b1.y < at.b5.y, at);
    await tool('b5', 'move').focus(); await page.keyboard.press('Shift+ArrowUp'); await page.waitForTimeout(400); at = await drawn();
    await shot('moved');
    await page.locator('[data-arrange-done]').click();
    const b = await savedAfter(first.version);
    check('Done saves it, once', b.version === first.version + 1 && (await saved()).length === 1, { was: first.version, now: b.version });
    check('what is saved is what was placed', samePlaces(placesOf(b), at), { saved: placesOf(b), placed: at });
    check('no row or cell changed', JSON.stringify(b.rows) === rows);
    await open(); check('opened again, every block is where it was placed', samePlaces(await drawn(), at), await drawn());
    check('and the figures are the same', JSON.stringify([await kpi('b2'), await kpi('b3')]) === JSON.stringify(figures));
    await shot('opened-again');

    // a cell typed in a placed tracker saves, and moves nothing
    const note = page.locator('[data-build-grid] tr[data-row="m5"] [aria-label="Notes"]').first();
    await note.scrollIntoViewIfNeeded(); await note.fill('Ask Dana'); await note.press('Tab');
    const typed = await savedAfter(b.version);
    check('a note typed in it saves, and moves nothing', typed.rows.find((r) => r._key === 'm5').Notes === 'Ask Dana' && samePlaces(placesOf(typed), at));

    // one more block, asked of SILO
    const box = shown(page, '[data-build-revise] input').first(); await box.fill(ASK); await box.press('Enter');
    const got = await page.waitForFunction(() => document.querySelectorAll('[data-build-figures] .grid-stack-item').length === 6, null, { timeout: 240_000 }).then(() => true, () => false);
    check('SILO added a block', got); if (!got) return;
    await page.waitForTimeout(1500);
    const now = await drawn(), news = Object.keys(now).filter((k) => !at[k]);
    check('every other block is where it was', samePlaces(Object.fromEntries(Object.entries(now).filter(([k]) => at[k])), at), now);
    check('the new one is below them', news.length === 1 && now[news[0]].y >= Math.max(...Object.values(at).map((p) => p.y + p.h)), now);
    await shot('one-more');
    await shown(page, '[data-build-save]').first().click();
    const six = await savedAfter(typed.version);
    check('and saves with the rest', six.spec.blocks.length === 6 && samePlaces(Object.fromEntries(Object.entries(placesOf(six)).filter(([k]) => at[k])), at) && six.rows.length === 10, placesOf(six));
  } else {
    const b = first, order = Object.entries(await drawn()).sort((m, n) => m[1].y - n[1].y).map(([k]) => k), placed = placesOf(b);
    const want = Object.entries(placed).filter(([, p]) => p).sort((m, n) => m[1].y - n[1].y || m[1].x - n[1].x).map(([k]) => k);
    check('one after another, in the order they were placed', want.length >= 5 && JSON.stringify(order.filter((k) => placed[k])) === JSON.stringify(want), { order, want });
    const fits = await page.evaluate(() => { const l = [...document.querySelectorAll('[data-build-figures] .grid-stack-item')].map((e) => e.getBoundingClientRect()).sort((m, n) => m.top - n.top); return { over: l.some((r, i) => i && r.top < l[i - 1].bottom - 1), wide: document.documentElement.scrollWidth, screen: innerWidth }; });
    check('none over another, nothing off the side', !fits.over && fits.wide <= fits.screen + 1, fits);
    check('Arrange is for a wide screen', !await shown(page, '[data-build-arrange]').count());
    await shot('phone');
    await page.locator('[data-build-grid]').scrollIntoViewIfNeeded(); await shot('phone-tracker');
    check('opening it on a phone saved nothing', JSON.stringify((await saved())[0]) === JSON.stringify(b));
  }
  const own = await other.from('profiles').select('id').limit(1), theirs = await other.from('silo_builds').select('id').eq('id', first.id);
  check('a colleague, signed in, cannot read it', nothingRead(own, theirs), { own: own.error || own.data?.length, theirs: theirs.error || theirs.data?.length });
  if (!phone) for (const a of asks) { const r = await receipt(a.request_id); check('the question was charged once and settled', r.settled, { cents: r.cents, holds: r.holds }); }
}
