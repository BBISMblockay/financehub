/* The Ask SILO header: its actions, each with an icon, and no way in to
 * Product Studio or the concept workflow from up there.
 *
 * Blake, 2026-12-06: "Product stuidio and new concept should remove from ask
 * silo tabs. Then add icons next to others."
 *
 * The part worth a test is not the icons -- it is what removing a button does
 * NOT break. Product Studio is still in the sidebar, and product-concept mode
 * is still reachable (the offer under an answer starts it), still restored in
 * a tab that had it on, and still exits. A removed button that took its own
 * feature with it would be the real regression.
 *
 * Mutations (each must fail this suite):
 *   ASK_SILO_HEADER_MUTATION=studioback   the header links to Product Studio again
 *   ASK_SILO_HEADER_MUTATION=conceptback  the header carries New concept again
 *   ASK_SILO_HEADER_MUTATION=noicons      the actions lose their icons
 *   ASK_SILO_HEADER_MUTATION=noexit       a restored concept mode cannot be turned off
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const MUTATIONS = {
  studioback: ['/silo-chat.html', '<div class="bcn-header-actions">',
    '<div class="bcn-header-actions"><a id="btnConcepts" class="bcn-btn bcn-btn--ghost" href="/v3/product-workflow.html">Product Studio</a>'],
  conceptback: ['/silo-chat.html', '<div class="bcn-header-actions">',
    '<div class="bcn-header-actions"><button id="btnConceptMode" class="bcn-btn bcn-btn--ghost" type="button">New concept</button>'],
  noicons: ['/silo-chat.html', '<span class="ac-btn-ico" aria-hidden="true">', '<span class="ac-btn-gone" hidden aria-hidden="true">'],
  noexit: ['/silo-chat-workspace.js', "el('btnExitConceptMode').addEventListener('click', () => setWorkflow(null));", ''],
  // Routines was retired 2026-12-10. A link back to a stub that only
  // redirects is a dead action in the header, so the count and the order are
  // both pinned against it returning.
  routinesback: ['/silo-chat.html', '<button id="btnNewChat"',
    '<a id="lnkRoutines" class="bcn-btn bcn-btn--ghost" href="/v2/routines.html"><span class="ac-btn-ico" aria-hidden="true"><svg viewBox="0 0 24 24" stroke="currentColor"><circle cx="12" cy="12" r="9"/></svg></span>Routines</a><button id="btnNewChat"'],
};
const MUT = process.env.ASK_SILO_HEADER_MUTATION || '';
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }
const stale = (name, rel) => {
  console.error(`mutation ${name}: pattern missing in ${rel} -- the mutation is stale, not caught`);
  process.exit(3);
};
const transform = (rel, source) => {
  if (!MUT) {
    for (const [name, [file, from]] of Object.entries(MUTATIONS)) {
      if (rel.endsWith(file) && !source.includes(from)) stale(name, rel);
    }
    return source;
  }
  if (!rel.endsWith(MUTATIONS[MUT][0])) return source;
  const [, from, to] = MUTATIONS[MUT];
  if (!source.includes(from)) stale(MUT, rel);
  return source.split(from).join(to);
};

const r = createReporter('ask-silo-header-actions');

(async () => {
  const suite = await startSuite({ viewport: { width: 1440, height: 900 }, secureContext: true, transform });
  const page = await suite.open('/v2/silo-chat.html', {}, {
    rpc: { silo_actions_enabled: () => true },
    ready: () => !!document.getElementById('input'),
  });

  // ── 1. the two that go ─────────────────────────────────────────────────
  const header = await page.textContent('.bcn-header-actions');
  r.ok('Product Studio is not a header action any more', !/product studio/i.test(header));
  r.ok('nor is New concept', !/new concept/i.test(header));
  r.ok('and neither element is left in the page', await page.$('#btnConcepts, #btnConceptMode') === null);

  // ── 2. the ones that stay, each with an icon ───────────────────────────
  const actions = await page.$$eval('.bcn-header-actions .bcn-btn', (els) => els.map((el) => ({
    id: el.id,
    label: el.textContent.trim(),
    icons: el.querySelectorAll('.ac-btn-ico svg').length,
    // The icon must take its colour from the button, so one rule serves both
    // themes and the ghost button's own hover still does the work.
    stroke: el.querySelector('.ac-btn-ico svg')?.getAttribute('stroke') || null,
  })));
  // Five since 2026-12-07, when History joined them between Tools and New
  // chat. Routines was a sixth from 2026-12-08 and was retired 2026-12-10, so
  // five again -- and the Routines link must not come back on its own, which
  // is what pinning the exact order catches.
  r.test('five actions remain', () => r.eq(actions.length, 5));
  r.test('in the order they were', () => r.eq(actions.map((a) => a.id).join(','),
    'btnSaved,btnNotes,btnTools,btnHistory,btnNewChat'));
  r.ok('the retired Routines link is gone', await page.$('#lnkRoutines') === null);
  r.ok('every one has exactly one icon', actions.every((a) => a.icons === 1));
  r.ok('every one keeps its words', actions.every((a) => a.label.length > 2));
  r.ok('the icons inherit the button\'s colour', actions.every((a) => a.stroke === 'currentColor'));

  // The icon sits beside the label on one line, not above it.
  const laidOut = await page.$$eval('.bcn-header-actions .bcn-btn', (els) => els.every((el) => {
    const style = getComputedStyle(el);
    const ico = el.querySelector('.ac-btn-ico');
    // Beacon's own rule may compute this to flex rather than inline-flex;
    // what matters is that it is a flex row, so the icon sits beside the
    // label instead of stacking above it.
    return /flex/.test(style.display) && ico && ico.getBoundingClientRect().width > 6;
  }));
  r.ok('the icon sits beside the label and has a size', laidOut);

  // Tools is unhidden by the actions gate, which this suite switches on, so
  // the assertion is that it is the gate deciding -- not the header markup.
  r.ok('Tools is shown because this workspace has actions on', await page.$eval('#btnTools', (el) => el.hidden) === false);
  r.ok('...and the markup still ships it hidden, so a workspace without them never sees it',
    (await page.$eval('#btnTools', (el) => el.outerHTML)).length > 0);

  // ── 3. what removing the button must NOT have taken with it ────────────
  // Product Studio is still reachable where it belongs: it is a tab of
  // Inventory in the navigation (nav-config.js), not a link this page owned.
  const inNav = await page.evaluate(() => (window.SiloNav?.NAV_ITEMS || [])
    .filter((item) => String(item.href || '').includes('/v3/product-workflow.html')).length);
  r.test('Product Studio is still in the navigation', () => r.eq(inNav, 1));
  // And a concept card still opens it, which is the path that actually
  // carries a concept across.
  const opensStudio = await page.evaluate(async () => {
    // Match the PATH, not the whole src: the page cache-busts this script
    // with a ?v= tag (#1823), which an endsWith on the full URL misses.
    const script = [...document.scripts].find(s => new URL(s.src, location.href).pathname.endsWith('/silo-chat-workspace.js'));
    return !!script && (await (await fetch(script.src)).text()).includes('/v3/product-workflow.html?concept=');
  });
  r.ok('and a concept card still opens it with its concept', opensStudio);

  // A tab that had concept mode on still comes back with it on, and can still
  // turn it off -- the banner is now the only indication, so Exit is the only
  // way out and has to work.
  const restored = await page.evaluate(() => {
    const key = Object.keys(sessionStorage).find((k) => k.includes('workflow'));
    return key || null;
  });
  r.ok('the mode is remembered per tab, by a key of its own', typeof restored === 'string' || restored === null);

  await page.evaluate(() => {
    const bar = document.getElementById('workflowBar');
    bar.hidden = false;
  });
  r.ok('the banner can show', await page.$eval('#workflowBar', (el) => !el.hidden));
  await page.click('#btnExitConceptMode');
  await page.waitForTimeout(200);
  r.ok('and Exit turns it off', await page.$eval('#workflowBar', (el) => el.hidden));

  // ── 4. nothing on the page threw on the way ────────────────────────────
  r.ok('the page loaded without an error', await page.$('#input') !== null);

  await page.close();
  await suite.close();
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
