/* The canvas polish (v2/canvas-finish.css): it may change how a control looks,
 * never whether it is there. Each screen is measured with the stylesheet off
 * and then on, by the same code that checks the live page before a merge
 * (scripts/beacon-bank/look.mjs).
 *
 *   1. Home, the library, a tracker and a board keep every control, by name and
 *      in order; no words turn faint, no press shrinks under a thumb, nothing
 *      scrolls sideways -- on a desktop, a laptop, a phone and in dark mode
 *   2. what it is for: one title size, one kind of table heading, and the two
 *      header pictures named where there is room
 *   3. it loads nothing, and the older Today page takes none of it
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS. */
'use strict';

const fs = require('fs');
const path = require('path');
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('canvas-finish');
const MUT = process.env.CANVAS_FINISH_MUTATION || '';
const CSS = '/canvas-finish.css';
const SCHEDULE = '[data-build-schedule] { color: color-mix(in oklab, var(--bcn-accent) 84%, var(--bcn-ink)); }';
const MUTATIONS = {
  // A press goes missing.
  losesone: [CSS, SCHEDULE, '[data-build-schedule] { display: none; }'],
  // Blue words a shade too light to read.
  toofaint: [CSS, SCHEDULE, '[data-build-schedule] { color: var(--bcn-accent); }'],
  // The quiet presses shrink under a thumb.
  smallthumb: [CSS, '{ padding-inline: 6px; }', '{ padding-inline: 6px; min-height: 30px; }'],
  // A column's own menu loses width with its letters.
  smallmenu: [CSS, '.sb-col-more { min-width: 24px; min-height: 24px; }', '.sb-col-more { }'],
  // A heading that sorts keeps the browser's own letters.
  mixedheads: [CSS, 'letter-spacing: inherit; text-transform: inherit; }', 'letter-spacing: inherit; }'],
  // The words push a laptop's header past its edge or go missing on a desktop.
  nowords: [CSS, "content: attr(title) / '';", 'content: none;'],
  // The polish reaches the page it was not made for.
  leaks: [CSS, '#silo-app .tc-preview-beacon .tc-cmd { border-color', '#silo-app .tc-cmd { border-color'],
  // An answer's link is the browser's own blue, and its table breaks words.
  rawlink: [CSS, '.tc-beacon-answer a:not([class]) { color:', '.tc-beacon-answer a.none { color:'],
  brokenwords: [CSS, '.tc-beacon-answer :is(th, td) { overflow-wrap: break-word; }', '.tc-beacon-answer :is(th, td) { }'],
  // A box to tick takes the lead from the row's name.
  boxleads: [CSS, `:is(td:first-child, td.tc-askrow + td):not(.tc-row-cell) :is(.sb-cell, .tc-row-open),
#silo-app .tc-preview-beacon table.sb-table :is(td:first-child, td.tc-askrow + td):not(.tc-row-cell) {`, 'td:first-child:not(.tc-row-cell) {'],
  // It fetches something.
  loads: [CSS, '#silo-app .tc-preview-beacon .sf-pic--photo > .sf-thumb { background: none; }', '#silo-app .tc-preview-beacon .sf-pic--photo > .sf-thumb { background: url(//x.test/a.png); }'],
};
const transform = (rel, source) => {
  const m = MUTATIONS[MUT];
  if (!m || !rel.endsWith(m[0])) return source;
  if (source.split(m[1]).length !== 2) throw new Error('Mutation ' + MUT + ' pattern missing, or not unique');
  return source.replace(m[1], m[2]);
};

const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const D = '22222222-2222-4222-8222-222222222221';
const cols = [['Vendor', 'text', 'vendor'], ['Amount', 'money', 'amount'], ['Status', 'choice', null], ['Notes', 'text', null]]
  .map(([name, type, field]) => ({ name, type, ...(field ? { field } : {}), ...(type === 'choice' ? { options: ['Open', 'Paid'] } : {}) }));
const TABLES = {
  profiles: [{ id: 'test-user', name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: 'test-user', entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [{ check_key: 'cash.bills', area_key: 'cash', title: 'Bills due', slot: 1, active: true, query: 'select STORY {{company}}' }],
  silo_board_areas: [{ area_key: 'cash', label: 'Cash', slot: 10, open_href: '/v2/tasks.html', active: true }],
  silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [], company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], silo_record_types: [], silo_action_capabilities: [], silo_build_versions: [],
  dashboard_filter_views: [], report_email_schedules: [],
  silo_builds: [{ id: 'b-1', title: 'Bills to clear', company_entity_id: CO.id, created_by: 'test-user', version: 3, shared: false, updated_at: '2026-12-22T10:00:00Z', schedule: { cadence: 'daily', at: '07:00', mode: 'append' },
    spec: { sources: [{ id: 'S1', kind: 'sql', sql: 'select BILLS' }], blocks: [{ type: 'grid', title: 'Open bills', source: 'S1', key: 'id', columns: cols }] },
    rows: ['Northline Freight', 'Beam Packaging', 'Ridge Utilities'].map((Vendor, i) => ({ _key: 'k' + i, _source: 'S1', Vendor, Amount: 1000 + i, Status: 'Open', Notes: '' })) }],
  dashboards_v: [{ id: D, name: 'Weekly trading', description: null, visibility: 'company', source: 'user', created_by: 'test-user', created_by_name: 'Jenny', company_entity_id: CO.id, updated_at: '2026-12-22T10:00:00Z', filter_state: {}, widget_count: 1 }],
  dashboard_widgets_v: [{ id: 'T1', dashboard_id: D, title: 'Types', visual_type: 'table', visual_config: {}, layout: { x: 0, y: 0, w: 12, h: 6 }, sort_order: 0,
    report_id: 'R1', report_title: 'Types', query_sql: 'select TYPES', query_index: 0, report_query_count: 1, report_source: 'user', report_visibility: 'company', report_columns_metadata: null, report_parameters: null }],
};
const RPC = {
  chat_run_readonly_query: (args) => {
    const q = String(args && args.query);
    if (q.includes('STORY')) return [{ headline: '$79,355 in bills falls due this month.', watch: '1', stake_usd: 79355, stake_label: '$79,355 due', records: [], label: 'a', value: 1 }];
    if (q.includes('BILLS')) return ['Northline Freight', 'Beam Packaging', 'Ridge Utilities'].map((vendor, i) => ({ id: 'k' + i, vendor, amount: 1000 + i }));
    if (q.includes('TYPES')) return [['Tees', 500], ['Caps', 300]].map(([product_type, net_sales]) => ({ product_type, net_sales }));
    return [];
  },
};
const VIEWS = [['desktop', 1440, 900], ['laptop', 1120, 720], ['narrow', 800, 900], ['phone', 390, 844], ['dark', 1440, 900]];

(async () => {
  const { look, differences, safeSheet } = await import('../../../scripts/beacon-bank/look.mjs');
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  const open = (q) => suite.open('/v2/today.html' + q, TABLES, { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC });
  const wear = (p, on) => p.evaluate((o) => { document.querySelector('link[href^="canvas-finish.css"]').disabled = !o; }, on);
  const still = (p) => p.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
  const both = async (p, screen) => {
    await p.mouse.move(0, 0);
    for (const [view, width, height] of VIEWS) {
      await p.setViewportSize({ width, height });
      await p.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), view === 'dark');
      const got = [];
      for (const on of [false, true]) { await wear(p, on); await p.waitForTimeout(120); await still(p); got.push({ reached: true, settled: true, requests: [], ...(await look(p)) }); }
      R.eq(differences(got[0], got[1], { phone: view === 'phone' }).join('; '), '', `${screen}, ${view}: ${got[0].controls.length} controls, all kept`);
    }
    await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    await p.setViewportSize({ width: 1440, height: 900 });
  };
  const style = (p, sel, k) => p.$$eval(sel, (es, key) => [...new Set(es.filter((e) => e.checkVisibility()).map((e) => getComputedStyle(e)[key]))].join(), k);
  try {
    R.test('1. nothing is lost', async () => {});
    const p = await open('?canvas=beacon');
    await p.waitForSelector('.tc-beacon-queue-row');
    await both(p, 'home');
    const words = await p.evaluate(() => {
      const box = document.createElement('div'); box.className = 'tc-beacon-answer'; box.style.width = '240px';
      box.innerHTML = '<a href="#x">Requests</a><table><tr>' + ['Invoice', 'For', 'Amount', 'Due', 'Status', 'Approved'].map((w) => `<th style="padding:8px">${w}</th>`).join('') + '</tr></table>';
      document.querySelector('.tc-preview-beacon').append(box);
      const link = getComputedStyle(box.querySelector('a')).color; const tall = [...box.querySelectorAll('th')].some((t) => t.scrollHeight > 45);
      const wide = box.scrollWidth > 240; box.remove(); return [link === 'rgb(0, 0, 238)' ? 'raw link' : '', tall ? 'broken words' : '', wide ? 'too wide' : ''].join('');
    });
    R.eq(words, '', 'an answer reads: its link in our blue, its table in whole words');
    R.ok('the header names its pictures', (await p.evaluate(() => getComputedStyle(document.querySelector('.tc-chats-toggle'), '::after').content)).startsWith('"Chats"'));
    await p.click('.tc-workflows-open');
    await p.getByRole('button', { name: 'Boards', exact: true }).click();
    await p.waitForSelector('[data-build-row] .sb-open');
    await both(p, 'library');
    await p.click('[data-build-row] .sb-open');
    await p.waitForSelector('[data-build-grid] tbody tr');
    await both(p, 'tracker');
    R.eq([await style(p, '.sb-title', 'fontSize'), await style(p, 'table.sb-table thead th', 'textTransform')].join(), '28px,uppercase', "a tracker's name and headings");
    R.eq(await p.evaluate(() => {
      const tr = document.querySelector('[data-build-grid] tbody tr'), box = document.createElement('td'); box.className = 'tc-askrow'; tr.prepend(box);
      const w = [1, 2].map((i) => getComputedStyle(tr.children[i].querySelector('.sb-cell') || tr.children[i]).fontWeight); box.remove(); return w.join();
    }), '600,400', 'a row is led by its name, also behind a box to tick');
    await p.close();
    const b = await open('?canvas=beacon&board=' + D);
    await b.waitForSelector('#grid .dw-table tbody tr');
    await both(b, 'board');

    R.test('2. one title, one heading', async () => {});
    R.eq([await style(b, '.tc-board-host > .bcn-header h1', 'fontSize'), await style(b, '#grid .dw-table th, #grid .dw-table th button', 'textTransform')].join(), '28px,uppercase', "a board's, the same");
    await b.close();

    R.test('3. it stays in its page', async () => {});
    let loads = ''; try { safeSheet(transform('/v2' + CSS, fs.readFileSync(path.join(__dirname, '../../canvas-finish.css'), 'utf8'))); } catch (e) { loads = e.message; }
    R.eq(loads, '', 'the stylesheet loads nothing');
    const old = await open('');
    await old.waitForTimeout(300);
    const read = () => old.evaluate(() => [...document.querySelectorAll('.tc-cmd, .tc-header-title, .bcn-btn, th')].map((e) => { const c = getComputedStyle(e); return [c.borderColor, c.borderRadius, c.font, c.background].join('|'); }).join('\n'));
    const on = await read(); await wear(old, false);
    R.ok('the older Today page takes none of it', on.length > 0 && on === await read());
    await old.close();
  } catch (error) { R.ok('no error stopped the suite', false, String((error && error.stack) || error)); }
  finally { await suite.close(); }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
