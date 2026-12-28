/* The canvas finish (v2/canvas-design.css): what a restyle must not lose.
 *
 *   1. one primary: Send and the main press inside a view wear the accent, and
 *      are readable on it, light and dark
 *   2. a phone keeps 44px targets in the header, the command bar and the
 *      attention list, with every accessible name, and nothing overflows
 *   3. keyboard focus on the command bar is visible
 *   4. the older Today page, which shares the canvas stylesheet, takes none of it
 *
 * Mutations (CI runs each and requires the suite to FAIL): see MUTATIONS. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('canvas-design');
const MUT = process.env.CANVAS_DESIGN_MUTATION || '';
const CSS = '/canvas-design.css';
const MUTATIONS = {
  // The home stays a narrow column on a wide screen.
  narrow: [CSS, '--tc-home-width: 88rem; }', '--tc-home-width: 60rem; }'],
  // The main press is one more white button.
  noprimary: [CSS, 'color: var(--bcn-surface); background: var(--bcn-accent); border-color: var(--bcn-accent); font-weight: 600;', ''],
  // The bar's presses shrink under a thumb.
  smallthumb: [CSS, 'width: 44px; min-width: 44px; min-height: 44px; padding: 0; font-size: 0;', 'width: 30px; min-width: 30px; min-height: 30px; padding: 0; font-size: 0;'],
  // Nothing says the bar has the keyboard.
  nofocus: [CSS, 'border-color: var(--bcn-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--bcn-accent) 16%, transparent);\n}\n#silo-app .tc-preview-beacon .tc-cmd input', '}\n#silo-app .tc-preview-beacon .tc-cmd input'],
  // The finish reaches the page it was not made for.
  leaks: [CSS, '#silo-app .tc-preview-beacon .tc-cmd {\n', '#silo-app .tc-cmd {\n'],
};
const transform = (rel, source) => {
  const m = MUTATIONS[MUT];
  if (!m || !rel.endsWith(m[0])) return source;
  if (source.split(m[1]).length !== 2) throw new Error('Mutation ' + MUT + ' pattern missing, or not unique');
  return source.replace(m[1], m[2]);
};

const CO = { id: '11111111-1111-1111-1111-111111111111', title: 'Acme', entity_key: 'acme' };
const TABLES = {
  profiles: [{ id: 'test-user', name: 'Jenny Okafor', email: 'test@example.com', role: 'admin', is_active: true, active_company_id: CO.id }],
  entity_memberships: [{ user_id: 'test-user', entity_id: CO.id, role: 'admin' }],
  silo_today_checks: [{ check_key: 'cash.bills', area_key: 'cash', title: 'Bills due', slot: 1, active: true, query: 'select STORY {{company}}' }],
  silo_board_areas: [{ area_key: 'cash', label: 'Cash', slot: 10, open_href: '/v2/tasks.html', active: true }],
  silo_today_record_sources: [], silo_today_watch_offers: [], silo_today_watch_mutes: [], company_settings: [{ company_entity_id: CO.id, logo_url: null }],
  silo_today_kept: [], silo_chat_saved_reports: [], silo_chat_responses: [], silo_builds: [], dashboards_v: [], silo_record_types: [], silo_action_capabilities: [],
};
const RPC = {
  chat_run_readonly_query: (args) => (String(args && args.query).includes('STORY')
    ? [{ headline: '$79,355 in bills falls due this month.', watch: '1', stake_usd: 79355, stake_label: '$79,355 due', records: [], label: 'a', value: 1 }] : []),
};

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, transform, secureContext: true });
  const open = (q, edge) => suite.open('/v2/today.html' + q, TABLES, { cachedCompany: CO, ready: () => !!document.querySelector('.tc-cmd input'), rpc: RPC, edge });
  // Colours are read off a canvas pixel: Beacon's are oklch, and the page's own words for them are not numbers to compare.
  const look = (p, sel) => p.evaluate((s) => {
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const px = (v) => { c.clearRect(0, 0, 1, 1); c.fillStyle = v; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const lum = (r) => r.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
    const st = getComputedStyle(document.querySelector(s)), bg = px(st.backgroundColor), a = lum(bg), b = lum(px(st.color));
    return { accent: String(bg) === String(px(getComputedStyle(document.documentElement).getPropertyValue('--bcn-accent'))), contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
  }, sel);
  try {
    R.test('1. one primary', async () => {});
    const p = await open('?canvas=beacon', { 'silo-chat': { status: 500, body: { error: 'Try again.' } } });
    await p.waitForSelector('.tc-beacon-queue-row');
    await p.fill('.tc-cmd input', 'how is the week?');
    await p.press('.tc-cmd input', 'Enter');
    await p.waitForSelector('[data-ask="failed"] .tc-pri');
    await p.mouse.move(0, 0);
    for (const dark of [false, true]) {
      await p.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark);
      await p.waitForTimeout(200);
      for (const sel of ['.tc-canvas-submit', '[data-ask="failed"] .tc-pri']) {
        const l = await look(p, sel);
        R.ok(sel + (dark ? ' dark' : ' light') + ' is the accent, and readable', l.accent && l.contrast >= 4.5, JSON.stringify(l));
      }
    }

    R.test('3. focus shows', async () => {});
    await p.evaluate(() => document.activeElement.blur());
    const ring = () => p.evaluate(() => getComputedStyle(document.querySelector('.tc-cmd')).boxShadow);
    const before = await ring();
    await p.focus('.tc-cmd input');
    R.ok('the bar changes when it has the keyboard', before === 'none' && (await ring()) !== 'none', before);
    await p.close();

    R.test('2. a phone', async () => {});
    const ph = await open('?canvas=beacon');
    await ph.setViewportSize({ width: 390, height: 844 });
    await ph.waitForSelector('.tc-beacon-queue-row');
    const small = await ph.evaluate(() => [...document.querySelectorAll('.tc-bar-r > button, .tc-cmd button, .tc-beacon-queue-row')]
      .filter((b) => b.checkVisibility()).map((b) => { const r = b.getBoundingClientRect(); return [b.className, Math.round(r.width), Math.round(r.height)]; })
      .filter(([c, w, h]) => h < 44 || w < (c.includes('tc-cmd-k') ? 40 : 44)));
    R.eq(JSON.stringify(small), '[]', 'every press is a thumb tall');
    R.eq(await ph.getByRole('button', { name: 'Send to Ask SILO', exact: true }).count(), 1, 'the arrow is still named Send');
    R.eq(await ph.getByRole('button', { name: 'Do anything here', exact: true }).count(), 1, 'the dots are still named');
    R.ok('nothing overflows', await ph.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await ph.close();

    R.test('5. a wide screen, and a laptop', async () => {});
    const wd = await open('?canvas=beacon');
    for (const [w, least] of [[2350, 1400], [1280, 0]]) {
      await wd.setViewportSize({ width: w, height: 900 });
      const m = await wd.evaluate(() => { const a = document.querySelector('.tc-beacon-landing').getBoundingClientRect(), b = document.querySelector('.tc-cmd').getBoundingClientRect(), f = document.querySelector('.tc-focus').getBoundingClientRect(); return { w: a.width, room: f.width, level: Math.abs(a.left - b.left) < 2 && Math.abs(a.right - b.right) < 2, over: document.documentElement.scrollWidth > innerWidth + 1 }; });
      R.ok(w + ': the home uses the room, level with the bar', m.w >= Math.min(least || m.room, m.room) - 1 && m.level && !m.over, JSON.stringify(m));
    }
    await wd.close();

    R.test('4. the older Today page', async () => {});
    const old = await open('');
    await old.waitForTimeout(300);
    const kept = await old.evaluate(() => {
      const bar = document.querySelector('.tc-cmd'), link = document.querySelector('link[href^="canvas-design.css"]');
      const read = () => ['border-radius', 'padding', 'border-color', 'gap'].map((k) => getComputedStyle(bar).getPropertyValue(k)).join('|');
      const on = read(); link.disabled = true; return { on, off: read() };
    });
    R.eq(kept.on, kept.off, 'its command bar is untouched');
    await old.close();
  } catch (error) { R.ok('no error stopped the suite', false, String((error && error.stack) || error)); }
  finally { await suite.close(); }
  const { fail } = R.summary();
  process.exit(fail ? 1 : 0);
})();
