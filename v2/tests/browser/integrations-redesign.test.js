/* The Integrations page's redesign, and the dialog it now asks through.
 *
 * Why this suite exists: the page used to ask twelve destructive questions
 * through the browser's own confirm(), which the design rules forbid and
 * which cannot be styled, read by a screen reader as part of the page, or
 * made to carry a plain title. It now asks through Beacon's dialog
 * (finance-dialog.js). Two things about that swap can silently regress:
 * confirm() is SYNCHRONOUS while the dialog is AWAITED, so a second press
 * arriving before the first is answered would open a second dialog over the
 * first and leave one promise hanging forever; and a single call site left
 * on confirm() shows a browser box on a page where everything else is
 * Beacon. Both are asserted here against the real page, not a helper.
 *
 * The rest is the redesign itself: Beacon's 4px radius, no page that
 * explains itself (the app-wide UI rule -- no explainer paragraph in a card
 * header), and a summary band that paints Beacon's dark band in both themes.
 *
 * Mutations (each must fail at least one assertion):
 *   INT_REDESIGN_MUTATION=no-guard      the re-entry guard goes, so a second press opens a second dialog
 *   INT_REDESIGN_MUTATION=browser-ask   one call site goes back to the browser's confirm()
 *   INT_REDESIGN_MUTATION=fat-radius    the cards go back to a non-Beacon radius
 *   INT_REDESIGN_MUTATION=no-band       the summary band loses Beacon's band colour
 *   INT_REDESIGN_MUTATION=explainer     a card header explains itself again
 */
'use strict';
const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');
const assert = require('node:assert/strict');
const R = createReporter('integrations-redesign');

const MUTATIONS = {
  'no-guard': [['      if (_askOpen) return false;\n', '']],
  'browser-ask': [["      if (!window.SiloFinanceDialog) return false;\n", "      return confirm(title + '\\n\\n' + message);\n"]],
  'fat-radius': [['    .int-card {\n', '    .int-card {\n      border-radius: 12px !important;\n']],
  'no-band': [['      background: var(--bcn-band);\n      border-radius: 4px;\n      padding: 14px 16px;', '      background: transparent;\n      border-radius: 4px;\n      padding: 14px 16px;']],
  'explainer': [['<header class="int-card-header">', '<header class="int-card-header"><p>SILO pulls orders, products and customers from each store you connect.</p>']],
};
const MUT = process.env.INT_REDESIGN_MUTATION || '';
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);
const transform = (rel, source) => {
  if (!MUT || !rel.endsWith('/integrations.html')) return source;
  for (const [from, to] of MUTATIONS[MUT]) {
    assert.ok(source.includes(from), `mutation ${MUT}: pattern missing`);
    source = source.split(from).join(to);
  }
  return source;
};

const co = 'test-company';
const tables = {
  klaviyo_connections: [{
    id: 'kc1', company_entity_id: co, display_name: 'Klaviyo', auth_mode: 'oauth', is_active: true, sync_enabled: true,
    klaviyo_account_id: 'ACC1', klaviyo_account_name: 'Test account', account_timezone: 'America/Los_Angeles',
    conversion_metric_id: 'MET1', conversion_metric_name: 'Placed Order', last_tested_at: new Date().toISOString(),
    last_test_success: true, last_synced_at: new Date().toISOString(),
  }],
};
const ready = () => !!document.querySelector('#klaviyo-connections-list button');

(async () => {
  const suite = await startSuite({ transform });
  try {
    // ── The ask itself. No dialogAction, so nothing answers a browser box:
    // a page still on confirm() would hang here, and Playwright's own
    // auto-dismiss would leave the removal undone -- which is what the
    // 'browser-ask' mutation shows.
    const page = await suite.open('/v2/integrations.html', tables, { ready, rpc: { is_admin_user: true } });
    const remove = page.locator('#klaviyo-connections-list button', { hasText: 'Remove' });
    await remove.click();
    await page.waitForFunction(() => !!document.querySelector('dialog.bcn-card[open]'), null, { timeout: 5000 }).catch(() => {});
    const asks = () => document.querySelectorAll('dialog.bcn-card[open]').length;
    R.eq(await page.evaluate(asks), 1, 'a destructive action asks through Beacon’s dialog, not the browser’s');
    R.eq(page.__dialogs.length, 0, 'no browser confirm() box was raised');
    const text = await page.evaluate(() => document.querySelector('dialog.bcn-card[open]')?.textContent || '');
    R.has(text, 'Remove the Klaviyo connection?', 'the dialog carries the question as its own title');

    // A second press while the first ask stands. The dialog is modal, so a
    // real click cannot reach the button -- but a double press, a keyboard
    // repeat or a script can still call the handler, and before the guard
    // that opened a second dialog and abandoned the first promise.
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('#klaviyo-connections-list button')].find((b) => /Remove/.test(b.textContent));
      btn.click();
    });
    await page.waitForTimeout(200);
    R.eq(await page.evaluate(asks), 1, 'a second press while one ask stands opens no second dialog');

    // Cancel is not consent: nothing is deleted.
    await page.evaluate(() => document.querySelector('dialog.bcn-card[open] form button[type="button"]').click());
    await page.waitForTimeout(200);
    R.eq(await page.evaluate(asks), 0, 'Cancel closes the ask');
    R.eq(
      await page.evaluate(() => (window.__QUERIES__ || []).some((q) => q._op === 'delete' && q.table === 'klaviyo_connections')),
      false,
      'cancelling deletes nothing',
    );

    // ── The redesign. Beacon's radius, and no card that explains itself.
    const design = await page.evaluate(() => {
      const card = document.querySelector('.int-card');
      const band = document.querySelector('.int-summary-band');
      return {
        radius: card ? getComputedStyle(card).borderRadius : null,
        headerRadii: [...document.querySelectorAll('.int-card-header')]
          .map((h) => getComputedStyle(h).borderBottomWidth),
        explainers: [...document.querySelectorAll('.int-card-header p')].length
          + [...document.querySelectorAll('.int-card-header [data-explainer]')].length
          + (document.querySelector('.int-card-header[data-explainer]') ? 1 : 0),
        bandBg: band ? getComputedStyle(band).backgroundColor : null,
        bandRadius: band ? getComputedStyle(band).borderRadius : null,
      };
    });
    R.eq(design.radius, '4px', 'a card uses Beacon’s 4px radius');
    R.eq(design.bandRadius, '4px', 'so does the summary band');
    R.eq(design.explainers, 0, 'a card header does not explain the page to itself');
    R.truthy(design.headerRadii.every((w) => w !== '0px'),
      'each card header is separated from its body by a rule, not by a gap');

    // The band is Beacon's own dark band, in both themes -- not transparent,
    // and not a colour of this page's own.
    const bandIn = async (theme) => {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.waitForTimeout(80);
      return page.evaluate(() => {
        const el = document.querySelector('.int-summary-band');
        const cs = getComputedStyle(el);
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;background:var(--bcn-band)';
        document.body.append(probe);
        const want = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return { got: cs.backgroundColor, want, ink: getComputedStyle(el.querySelector('.int-summary-value')).color };
      });
    };
    for (const theme of ['light', 'dark']) {
      const b = await bandIn(theme);
      R.eq(b.got, b.want, `the summary band paints Beacon’s band colour in ${theme}`);
      R.truthy(b.got !== 'rgba(0, 0, 0, 0)', `the band is painted in ${theme}`);
      R.truthy(b.ink !== b.got, `the band’s numbers are readable against it in ${theme}`);
    }
    await page.close();
  } finally {
    await suite.close();
    if (R.summary().fail) process.exitCode = 1;
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
