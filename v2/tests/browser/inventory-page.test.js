/* End-to-end coverage of the three reported bugs, driving the REAL
 * v2/inventory.html in Chromium against the REAL fixture rows from
 * inventory_workboard_v.
 *
 * The unit suites prove the rules. This one proves the page is wired to them:
 * that the search box survives Clear lenses in the actual DOM, that the pin
 * really does drop out of the ≤7 day lens on screen, and that the two Sonic
 * sizes read "Out of stock" rather than "OK".
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');
const F = require('../fixtures/sonic-rows');

/* The fake client serves raw view rows, exactly as PostgREST would. */
function viewRows() {
  const raw = F.raw;
  return [raw.PIN, raw.TEE_YM, raw.TEE_YS, raw.TEE_YL, raw.SWEATS_M,
          raw.STOLEN_YS, raw.DEAD_STOCK, raw.STALE_STOCK].map((v, i) =>
    Object.assign({ id: i + 1, retail_price: 12, shop_domain: 'x.myshopify.com' }, v));
}

const r = createReporter('inventory-page');

(async () => {
  const suite = await startSuite();
  let page;
  try {
    page = await suite.open(viewRows(), []);

    /* ---------------------------------------------------- load + wiring --- */
    console.log('\n── the page loads and renders ──');
    const rowCount = await page.locator('#tbody tr').count();
    r.ok('the table renders rows', rowCount > 0, `got ${rowCount} rows`);
    r.ok('the default view level is Product',
      await page.locator('#btnModeProduct').getAttribute('class') === 'active',
      await page.locator('#modeLine').textContent());

    const queries = await page.evaluate(() => window.__QUERIES__.map((q) => ({ t: q.table, c: q.columns, o: q.order, range: q.range })));
    const inv = queries.find((q) => q.t === 'inventory_workboard_v');
    r.ok('the inventory fetch names its columns', inv && inv.c && inv.c !== '*', JSON.stringify(inv && inv.c));
    r.ok('it requests velocity_matched', !!(inv && inv.c.includes('velocity_matched')));
    r.ok('it requests days_oos', !!(inv && inv.c.includes('days_oos')));
    r.ok('it never asks for row_hash', !(inv && inv.c.includes('row_hash')));
    // NOT ordered, on purpose: ordering this view forces a full sort before
    // the first row and blows the 8s statement timeout on a cold cache.
    r.ok('the inventory fetch is not ordered', !(inv && inv.o), JSON.stringify(inv && inv.o));
    r.ok('it pages rather than asking for everything at once',
      !!(inv && inv.range && (inv.range[1] - inv.range[0] + 1) === 10000),
      JSON.stringify(inv && inv.range));

    /* --------------------------------------------------------- BUG 3 ------ */
    console.log('\n── bug 3: zero stock with sales must not read as OK ──');
    await page.locator('#btnModeSku').click();
    await page.waitForTimeout(150);

    const ymRow = await page.evaluate(() => {
      const tr = [...document.querySelectorAll('#tbody tr')]
        .find((row) => row.querySelector('[data-col="sku"]')?.textContent.includes('SC-YM-SonicSquad-Y'));
      if (!tr) return null;
      return {
        signal: tr.querySelector('[data-col="inventory_signal"]')?.textContent.trim(),
        cover: tr.querySelector('[data-col="days_oos"]')?.textContent.trim(),
        onHand: tr.querySelector('[data-col="avail_qty"]')?.textContent.trim(),
        sold30: tr.querySelector('[data-col="sold_30"]')?.textContent.trim(),
      };
    });
    r.ok('the YM row is on screen', !!ymRow, JSON.stringify(ymRow));
    r.ok('its inventory signal is Out of stock, not OK', ymRow && ymRow.signal === 'Out of stock', JSON.stringify(ymRow));
    r.ok('its days cover is 0, not blank', ymRow && ymRow.cover === '0', JSON.stringify(ymRow));
    r.ok('its recent sales are still shown', ymRow && ymRow.sold30 === '450', JSON.stringify(ymRow));
    r.ok('no row anywhere in the table reads OK while out of stock',
      await page.evaluate(() => [...document.querySelectorAll('#tbody tr')].every((tr) => {
        const oh = tr.querySelector('[data-col="avail_qty"]')?.textContent.trim();
        const sig = tr.querySelector('[data-col="inventory_signal"]')?.textContent.trim();
        return !(oh === '0' && sig === 'OK');
      })));

    console.log('\n── bug 3: the detail view separates status from transfer ──');
    await page.locator('#btnModeProduct').click();
    await page.waitForTimeout(150);
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('#tbody button[data-details]')]
        .find((b) => b.textContent.includes('Team Sonic Youth T-Shirt'));
      if (btn) btn.click();
    });
    await page.waitForSelector('#modal:not(.hidden)', { timeout: 5000 });

    const modal = await page.evaluate(() => ({
      title: document.getElementById('modalTitle').textContent.trim(),
      headers: [...document.querySelectorAll('#modalBody .dl-table thead th')].map((th) => th.textContent.trim()),
      body: document.getElementById('modalBody').textContent,
    }));
    r.ok('the modal is titled "Product Inventory"', modal.title === 'Product Inventory', modal.title);
    r.ok('there is an Inventory column', modal.headers.includes('Inventory'), JSON.stringify(modal.headers));
    r.ok('there is a separate Transfer column', modal.headers.includes('Transfer'), JSON.stringify(modal.headers));
    r.ok('the transfer column explains what a dash means',
      modal.body.includes('not a statement that stock is healthy'));

    const cells = await page.evaluate(() => {
      // The Locations table is the one with a Transfer column.
      const tables = [...document.querySelectorAll('#modalBody .dl-table')];
      const t = tables.find((x) => [...x.querySelectorAll('thead th')].some((th) => th.textContent.trim() === 'Transfer'));
      if (!t) return null;
      const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
      const iSku = heads.indexOf('SKU');
      const iInv = heads.indexOf('Inventory');
      const iXfr = heads.indexOf('Transfer');
      const iCov = heads.indexOf('Days Cover');
      return [...t.querySelectorAll('tbody tr')].map((tr) => {
        const td = tr.querySelectorAll('td');
        return {
          sku: td[iSku]?.textContent.trim(),
          inv: td[iInv]?.textContent.trim(),
          xfr: td[iXfr]?.textContent.trim(),
          cover: td[iCov]?.textContent.trim(),
        };
      });
    });
    r.ok('the locations table rendered', Array.isArray(cells) && cells.length > 0);
    const ym = cells && cells.find((c) => c.sku === 'SC-YM-SonicSquad-Y');
    const ys = cells && cells.find((c) => c.sku === 'SC-YS-SonicSquad-Y');
    [['YM', ym], ['YS', ys]].forEach(([n, c]) => {
      r.ok(`${n}: inventory column says Out of stock`, c && c.inv === 'Out of stock', JSON.stringify(c));
      r.ok(`${n}: transfer column says nothing, not OK`, c && c.xfr === '—', JSON.stringify(c));
      r.ok(`${n}: days cover is 0, not blank`, c && c.cover === '0', JSON.stringify(c));
    });
    r.ok('no transfer cell anywhere says OK',
      cells && cells.every((c) => !/^ok$/i.test(c.xfr || '')), JSON.stringify(cells));

    await page.locator('#btnCloseModal').click();

    /* --------------------------------------------------- BUG 1 + BUG 2 ---- */
    console.log('\n── bugs 1 and 2: the reported sequence, end to end ──');
    await page.locator('#btnModeSku').click();
    await page.waitForTimeout(120);

    // 1. Search "Sonic".
    await page.fill('#txtSearch', 'Sonic');
    await page.press('#txtSearch', 'Enter');
    await page.waitForTimeout(200);
    const afterSearch = await page.locator('#tbody tr').count();
    r.ok('the search narrows the table', afterSearch > 0 && afterSearch < 8, `${afterSearch} rows`);

    // 2. Apply the ≤ 7 days lens (it lives in the More filters drawer).
    await page.locator('#btnMoreFilters').click();
    await page.waitForTimeout(150);
    await page.locator('button[data-lens="cover7"]').click();
    await page.waitForTimeout(200);

    const lensRows = await page.evaluate(() => [...document.querySelectorAll('#tbody tr')].map((tr) => ({
      sku: tr.querySelector('[data-col="sku"]')?.textContent.trim(),
      onHand: tr.querySelector('[data-col="avail_qty"]')?.textContent.trim(),
      cover: tr.querySelector('[data-col="days_oos"]')?.textContent.trim(),
    })));
    r.ok('BUG 2: the 1,002-unit pin is NOT in the ≤7 day lens',
      !lensRows.some((x) => x.sku === 'SC-OESonic(Sept26)-Pin'), JSON.stringify(lensRows));
    r.ok('BUG 2: no row in the lens has an unmeasurable cover',
      lensRows.every((x) => /^-?\d+$/.test(x.cover || '')), JSON.stringify(lensRows));
    r.ok('the lens still finds the genuinely urgent rows',
      lensRows.some((x) => x.sku === 'SC-YM-SonicSquad-Y'), JSON.stringify(lensRows));

    // 3. Clear lenses.
    await page.locator('#btnClearLenses').click();
    await page.waitForTimeout(200);

    const afterClear = await page.evaluate(() => ({
      search: document.getElementById('txtSearch').value,
      maxDays: document.getElementById('numMaxDays').value,
      rows: document.querySelectorAll('#tbody tr').length,
      pressed: [...document.querySelectorAll('button[data-lens]')].filter((b) => b.getAttribute('aria-pressed') === 'true').length,
    }));
    r.ok('BUG 1: the search term is still "Sonic"', afterClear.search === 'Sonic', JSON.stringify(afterClear));
    r.ok('BUG 1: the full product list did NOT come back',
      afterClear.rows === afterSearch, `${afterClear.rows} rows, expected ${afterSearch}`);
    r.ok('the lens condition WAS cleared', afterClear.maxDays === '', JSON.stringify(afterClear));
    r.ok('no lens button is left pressed', afterClear.pressed === 0, JSON.stringify(afterClear));

    // 4. Reset all is a separate control that does clear everything.
    await page.locator('#btnResetAll').click();
    await page.waitForTimeout(200);
    const afterReset = await page.evaluate(() => ({
      search: document.getElementById('txtSearch').value,
      rows: document.querySelectorAll('#tbody tr').length,
    }));
    r.ok('Reset all clears the search', afterReset.search === '', JSON.stringify(afterReset));
    r.ok('Reset all brings the full list back', afterReset.rows > afterSearch, JSON.stringify(afterReset));

    /* ------------------------------------------------------ chips + count -- */
    console.log('\n── active filter chips ──');
    await page.fill('#txtSearch', 'Sonic');
    await page.press('#txtSearch', 'Enter');
    await page.waitForTimeout(200);
    const chips = await page.evaluate(() => ({
      hidden: document.getElementById('chipBar').hidden,
      labels: [...document.querySelectorAll('#chipBar .filter-chip .chip-text')].map((x) => x.textContent.trim()),
      count: document.querySelector('#chipBar .chip-count')?.textContent.trim(),
    }));
    r.ok('the chip bar is visible', chips.hidden === false);
    r.ok('the search shows as a removable chip',
      chips.labels.some((l) => l.includes('Sonic')), JSON.stringify(chips.labels));
    r.ok('a filtered result count is shown', /\d+ of \d+ rows/.test(chips.count || ''), chips.count);

    await page.evaluate(() => document.querySelector('#chipBar button[data-chip-clear="q"]').click());
    await page.waitForTimeout(200);
    r.ok('removing the chip clears that filter',
      await page.evaluate(() => document.getElementById('txtSearch').value) === '');

    /* --------------------------------------------- preserved functionality - */
    console.log('\n── everything that had to keep working ──');
    for (const [id, label] of [['btnModeProduct', 'Product'], ['btnModeSku', 'SKU'],
                               ['btnModeType', 'Type'], ['btnModeLocation', 'Location']]) {
      await page.locator('#' + id).click();
      await page.waitForTimeout(150);
      const n = await page.locator('#tbody tr').count();
      r.ok(`the ${label} view level renders rows`, n > 0, `${n} rows`);
    }

    await page.locator('#btnModeProduct').click();
    await page.waitForTimeout(150);
    await page.evaluate(() => document.querySelector('#tbody input[data-rowchk]').click());
    await page.waitForTimeout(100);
    r.ok('selecting a row updates the SELECTED KPI',
      await page.locator('#kSelected').textContent() === '1');

    const dl = page.waitForEvent('download', { timeout: 10000 });
    await page.locator('#btnExportSelected').click();
    const file = await dl;
    r.ok('exporting the selection produces a CSV', /\.csv$/.test(file.suggestedFilename()), file.suggestedFilename());

    await page.locator('#btnClearSelection').click();
    await page.waitForTimeout(100);
    r.ok('clearing the selection resets the KPI',
      await page.locator('#kSelected').textContent() === '0');

    console.log('\n── the columns picker ──');
    await page.locator('#btnColumns').click();
    await page.waitForSelector('#modal:not(.hidden)');
    const picker = await page.evaluate(() => ({
      entries: [...document.querySelectorAll('[data-col-toggle]')].map((i) => ({
        key: i.getAttribute('data-col-toggle'),
        label: i.parentElement.querySelector('span').textContent.trim(),
      })),
      // The sort indicator is a span of its own, so the label compared here
      // is the header's own text -- not its text plus an arrow.
      headers: [...document.querySelectorAll('#theadRow th')].map((th) => {
        const copy = th.cloneNode(true);
        copy.querySelectorAll('.th-arrow').forEach((n) => n.remove());
        return { key: th.getAttribute('data-col'), text: copy.textContent.trim() };
      }),
    }));
    r.ok('_select is not offered in the picker',
      !picker.entries.some((e) => e.key === '_select'), JSON.stringify(picker.entries.slice(0, 3)));
    r.ok('_details is not offered either',
      !picker.entries.some((e) => e.key === '_details'));
    r.ok('no picker entry has a blank label',
      picker.entries.every((e) => e.label.length > 0), JSON.stringify(picker.entries.filter((e) => !e.label.length)));
    const mismatches = picker.entries
      .map((e) => ({ e, h: picker.headers.find((h) => h.key === e.key) }))
      .filter((x) => x.h && x.h.text !== x.e.label);
    r.ok('every visible column\'s picker label matches its header',
      mismatches.length === 0, JSON.stringify(mismatches));
    await page.locator('#btnCloseModal').click();

    console.log('\n── KPIs read the whole filtered set, not the page ──');
    await page.locator('#btnModeLocation').click();
    await page.waitForTimeout(150);
    const kpis = await page.evaluate(() => ({
      rows: document.getElementById('kRows').textContent,
      units: document.getElementById('kUnits').textContent,
      unknown: document.getElementById('kUnknown').textContent,
      avg: document.getElementById('kAvgDays').textContent,
    }));
    r.ok('rows counts all eight fixtures', kpis.rows === '8', JSON.stringify(kpis));
    // 1002 + 0 + 0 + 69 + 49 + (-1) + 240 + 240 = 1,599
    r.ok('units sums every row, including the 1,002-unit pin',
      kpis.units === '1,599', JSON.stringify(kpis));
    r.ok('the unknown-demand KPI counts the pin', kpis.unknown === '1', JSON.stringify(kpis));
    // Measured rows only: 0 + 0 + 7.5 + 98 + (-0.1) = 105.4 over 5 = 21.1.
    // Folding the three unmeasurable rows in as zero would give 13.2 — which
    // is the understatement this KPI used to publish.
    r.ok('average cover is measured over measurable rows only',
      kpis.avg === '21.1', kpis.avg);

    /* -------------------------------------- deep links from the Overview --
     * A tile on /v2/inventory-overview.html links here carrying the lens,
     * type, location or search it was counting. If the link half-applies, the
     * rows shown are not the rows the tile claimed -- so assert the whole
     * journey, not just the helper. */
    console.log('\n── a deep link from the Overview lands on its rows ──');
    const deep = await suite.open('/v2/inventory.html?lens=oos&q=Sonic',
      { inventory_workboard_v: viewRows(), product_tags: [] },
      { ready: () => { const n = document.getElementById('statusLine');
        return n && /location rows|failed/.test(n.textContent); } });
    const applied = await deep.evaluate(() => ({
      search: document.getElementById('txtSearch').value,
      signal: document.getElementById('selSignalFilter').value,
      lensPressed: document.querySelector('button[data-lens="oos"]').getAttribute('aria-pressed'),
    }));
    r.ok('the lens is on, with its chip pressed', applied.lensPressed === 'true'
      && applied.signal === 'out_of_stock', JSON.stringify(applied));
    r.ok('and the search it carried is in the box', applied.search === 'Sonic', JSON.stringify(applied));
    const unknown = await suite.open('/v2/inventory.html?lens=not-a-lens',
      { inventory_workboard_v: viewRows(), product_tags: [] },
      { ready: () => { const n = document.getElementById('statusLine');
        return n && /location rows|failed/.test(n.textContent); } });
    r.ok('an unknown lens is ignored rather than half-applied',
      await unknown.evaluate(() => document.getElementById('selSignalFilter').value) === '__ALL__');
    await deep.close();
    await unknown.close();

    /* ----------------------------------------- sorting from the headers --- */
    console.log('\n── every column header sorts, both ways ──');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('#btnModeSku').click();
    await page.waitForTimeout(150);

    const colValues = (key) => page.evaluate((k) => [...document.querySelectorAll('#tbody tr')]
      .map((tr) => tr.querySelector(`[data-col="${k}"]`)?.textContent.trim()), key);

    await page.locator('#theadRow th[data-sortcol="avail_qty"]').click();
    await page.waitForTimeout(150);
    // The cells are formatted with thousands separators, so read them back
    // the way a person does, not with a bare Number().
    const toNum = (t) => Number(String(t == null ? '' : t).replace(/,/g, ''));
    const qtyDescRaw = await colValues('avail_qty');
    const qtyDesc = qtyDescRaw.map(toNum);
    r.ok('a click on On Hand sorts it, biggest first',
      qtyDesc.length > 1 && qtyDesc.every((v, i) => i === 0 || qtyDesc[i - 1] >= v),
      JSON.stringify(qtyDescRaw));
    r.ok('and the header says so',
      await page.locator('#theadRow th[data-sortcol="avail_qty"]').getAttribute('aria-sort') === 'descending');

    await page.locator('#theadRow th[data-sortcol="avail_qty"]').click();
    await page.waitForTimeout(150);
    const qtyAsc = (await colValues('avail_qty')).map(toNum);
    r.ok('a second click reverses it',
      qtyAsc.length > 1 && qtyAsc.every((v, i) => i === 0 || qtyAsc[i - 1] <= v),
      JSON.stringify(qtyAsc));
    r.ok('and only one header claims the sort',
      await page.evaluate(() => document.querySelectorAll('#theadRow th[aria-sort]:not([aria-sort="none"])').length) === 1);

    // A row whose cover cannot be measured is not the lowest cover and not the
    // highest. It belongs at the END of the sort, whichever way it points.
    await page.locator('#theadRow th[data-sortcol="days_oos"]').click();
    await page.waitForTimeout(150);
    const isUnknown = (t) => /unknown|no sale/i.test(t || '');
    const coverAsc = await colValues('days_oos');
    // Guard against passing because there was nothing to place: this fixture
    // deliberately carries rows whose demand never matched.
    r.ok('the fixture has rows with no measurable cover to place',
      coverAsc.some(isUnknown), JSON.stringify(coverAsc));
    const firstUnknownAsc = coverAsc.findIndex(isUnknown);
    r.ok('unknown cover sorts last ascending',
      firstUnknownAsc !== -1 && coverAsc.slice(firstUnknownAsc).every(isUnknown),
      JSON.stringify(coverAsc));
    await page.locator('#theadRow th[data-sortcol="days_oos"]').click();
    await page.waitForTimeout(150);
    const coverDesc = await colValues('days_oos');
    const firstUnknownDesc = coverDesc.findIndex(isUnknown);
    r.ok('and last descending too, not flipped to the front',
      firstUnknownDesc !== -1 && coverDesc.slice(firstUnknownDesc).every(isUnknown),
      JSON.stringify(coverDesc));

    /* Days cover has its own comparator (it is the one sort where "unknown"
     * is a meaning, not a gap). A plain text column with real blanks exercises
     * the generic one, so turn Last Sold on and sort by it. */
    await page.locator('#btnColumns').click();
    await page.waitForSelector('#modal:not(.hidden)');
    await page.locator('[data-col-toggle="last_sold_date"]').check();
    await page.locator('#btnCloseModal').click();
    await page.waitForTimeout(200);
    const soldAsc = await colValues('last_sold_date');
    const blank = (t) => !t || t === '\u2014' || t === '-' || /never|no sale/i.test(t);
    r.ok('the fixture has rows that have never sold', soldAsc.some(blank), JSON.stringify(soldAsc));
    await page.locator('#theadRow th[data-sortcol="last_sold_date"]').click();
    await page.waitForTimeout(150);
    const lastAsc = await colValues('last_sold_date');
    const firstBlankAsc = lastAsc.findIndex(blank);
    r.ok('a row that never sold sorts last, not first, ascending',
      firstBlankAsc !== -1 && lastAsc.slice(firstBlankAsc).every(blank), JSON.stringify(lastAsc));
    await page.locator('#theadRow th[data-sortcol="last_sold_date"]').click();
    await page.waitForTimeout(150);
    const lastDesc = await colValues('last_sold_date');
    const firstBlankDesc = lastDesc.findIndex(blank);
    r.ok('and last descending too \u2014 a blank is not the biggest value either',
      firstBlankDesc !== -1 && lastDesc.slice(firstBlankDesc).every(blank), JSON.stringify(lastDesc));

    r.ok('a structural column offers no sort',
      await page.evaluate(() => !document.querySelector('#theadRow th[data-col="_select"]')?.hasAttribute('data-sortcol')));

    /* ------------------------------------------- the filters popover ------ */
    console.log('\n── filters are a popover, not a rail ──');
    r.ok('there is no filter rail left',
      await page.evaluate(() => !document.getElementById('filterRail')));
    r.ok('the popover starts closed',
      await page.evaluate(() => document.getElementById('filterPanel').hidden));
    await page.locator('#btnMoreFilters').click();
    await page.waitForTimeout(150);
    r.ok('FILTERS opens it',
      await page.evaluate(() => !document.getElementById('filterPanel').hidden));
    const tableWidth = await page.evaluate(() => {
      const el = document.querySelector('.inv-table-card');
      return el ? Math.round(el.getBoundingClientRect().width) : 0;
    });
    await page.locator('#btnMoreFilters').click();
    await page.waitForTimeout(150);
    r.ok('FILTERS closes it again rather than reopening it',
      await page.evaluate(() => document.getElementById('filterPanel').hidden));
    const closedWidth = await page.evaluate(() => {
      const el = document.querySelector('.inv-table-card');
      return el ? Math.round(el.getBoundingClientRect().width) : 0;
    });
    // The whole point: the filters float over the table instead of squeezing
    // it, so the table is the same width open or closed.
    r.ok('the table keeps its width while the filters are open',
      Math.abs(tableWidth - closedWidth) <= 1, `open ${tableWidth} vs closed ${closedWidth}`);

    await page.locator('#btnMoreFilters').click();
    await page.waitForTimeout(100);
    await page.locator('#btnModeProduct').click();
    await page.waitForTimeout(200);
    r.ok('a click outside closes it AND reaches what was clicked',
      await page.evaluate(() => document.getElementById('filterPanel').hidden
        && document.getElementById('btnModeProduct').className === 'active'));

    /* ------------------------------------------- the selection bar -------- */
    console.log('\n── the selection bar earns its row ──');
    r.ok('it is hidden with nothing selected',
      await page.evaluate(() => document.getElementById('selBar').hidden));
    await page.locator('#tbody tr input[type=checkbox]').first().check();
    await page.waitForTimeout(150);
    r.ok('selecting a row shows it',
      await page.evaluate(() => !document.getElementById('selBar').hidden));
    r.ok('and it says how many',
      /1 row selected/.test(await page.evaluate(() => document.getElementById('selBarCount').textContent)));
    await page.locator('#btnClearSelection').click();
    await page.waitForTimeout(150);
    r.ok('clearing the selection hides it again',
      await page.evaluate(() => document.getElementById('selBar').hidden));

    console.log('\n── narrow screen ──');
    await page.setViewportSize({ width: 480, height: 900 });
    await page.waitForTimeout(200);
    const narrow = await page.evaluate(() => ({
      bodyScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
      toolbar: !!document.querySelector('.inv-toolbar'),
      search: document.getElementById('txtSearch').getBoundingClientRect().width > 0,
    }));
    r.ok('the toolbar is still present at 480px', narrow.toolbar && narrow.search, JSON.stringify(narrow));
    r.ok('the page body does not scroll horizontally', !narrow.bodyScroll, JSON.stringify(narrow));


    /* ------------------------------- the loader, against the real RPC ----- */
    /* chat_run_readonly_query wraps the caller's query as `from (<query>) t`
     * and serialises each row with row_to_json(t). The fixture below
     * reproduces that faithfully -- INCLUDING the fact that an output column
     * named "t" shadows the row and comes back as a bare value instead of an
     * object. That is not hypothetical: it is how this page shipped its first
     * cut, and it made the fingerprint unreadable, so every load fell back to
     * the slow serial walk with nothing on screen to say so. Keeping the
     * engine's behaviour in the fixture is what makes the alias a test. */
    const ENGINE_FIXTURE = function (args) {
      var q = String((args && args.query) || '');
      var rows = (window.__FIXTURE_TABLES__ || {}).inventory_workboard_v || [];
      window.__ENGINE_CALLS__ = (window.__ENGINE_CALLS__ || 0) + 1;
      // Positional: whatever the three selected expressions are called.
      var vals = [rows.length, '2026-12-02T13:23:52.566+00:00',
        window.__FIXTURE_CO__ || 'co-fixture-1'];
      var out = {};
      var re = /\bas\s+([a-z_][a-z0-9_]*)/gi;
      var m, i = 0;
      while ((m = re.exec(q)) !== null) { out[m[1]] = vals[i]; i++; }
      if ('t' in out) return [out.t];
      return [out];
    };

    console.log('\n── the fast load path actually engages ──');
    const invPath = '/v2/inventory.html';
    /* Every row carries its tenant, as the view does, so the loader can
     * prove a page belongs to the workspace it sized the fetch for. */
    const CO_A = 'co-fixture-1';
    const CO_B = 'co-fixture-2';
    const rowsFor = (co, prefix) => viewRows().map((row) => Object.assign({}, row, {
      company_entity_id: co,
      product_title: (prefix || '') + row.product_title,
    }));
    const invTables = { inventory_workboard_v: rowsFor(CO_A), product_tags: [] };
    const fast = await suite.open(invPath, invTables, { rpc: { chat_run_readonly_query: ENGINE_FIXTURE } });
    const fastQ = await fast.evaluate(() => ({
      rpc: window.__QUERIES__.filter((q) => q.table === 'rpc:chat_run_readonly_query').map((q) => q.args && q.args.query),
      ranges: window.__QUERIES__.filter((q) => q.table === 'inventory_workboard_v').map((q) => q.range),
      rendered: document.querySelectorAll('#tbody tr').length,
    }));
    r.ok('the fingerprint is read and understood',
      fastQ.rpc.length >= 1 && /count\(\*\)/.test(fastQ.rpc[0] || ''), JSON.stringify(fastQ.rpc));
    r.ok('no output column of the fingerprint is named "t"',
      !/\bas\s+t\b/i.test(fastQ.rpc[0] || ''), String(fastQ.rpc[0]));
    // Two calls: once to size the fetch, once afterwards to prove nothing
    // moved under it. One call means the first was unusable and the page
    // fell back to the serial walk.
    r.ok('the fingerprint is re-read after the pages',
      fastQ.rpc.length === 2, `${fastQ.rpc.length} engine calls`);
    r.ok('and the rows are on screen', fastQ.rendered > 0, `${fastQ.rendered} rows`);

    console.log('\n── a settled load is cached ──');
    await fast.reload({ waitUntil: 'domcontentloaded' });
    await fast.waitForFunction(() => {
      const n = document.getElementById('statusLine');
      return n && /location rows|failed/.test(n.textContent);
    }, { timeout: 20000 });
    const cachedQ = await fast.evaluate(() => ({
      ranges: window.__QUERIES__.filter((q) => q.table === 'inventory_workboard_v').length,
      rendered: document.querySelectorAll('#tbody tr').length,
    }));
    r.ok('a second visit asks for no rows at all',
      cachedQ.ranges === 0, `${cachedQ.ranges} range requests`);
    r.ok('and still renders them', cachedQ.rendered > 0, `${cachedQ.rendered} rows`);
    await fast.close();

    console.log('\n── a switch away and back again is caught by the rows ──');
    /* The hard case: another tab switches A -> B while the ranges are in
     * flight and back to A before the second fingerprint, so BOTH
     * fingerprints say A and the counts are equal. Only the rows themselves
     * can tell, which is why company_entity_id is fetched. */
    const flip = await suite.open(invPath, invTables, {
      rpc: {
        chat_run_readonly_query: function (args) {
          var q = String((args && args.query) || '');
          var tabs = (window.__FIXTURE_TABLES__ || {});
          window.__FP_CALLS__ = (window.__FP_CALLS__ || 0) + 1;
          // Call 1 sizes the fetch, then the active company "switches" to B.
          // Call 2 is the re-check, by which point it is back on A -- and the
          // rows the ranges returned in between are B's.
          if (window.__FP_CALLS__ === 1) {
            window.__A_ROWS__ = tabs.inventory_workboard_v.slice();
            tabs.inventory_workboard_v = window.__A_ROWS__.map(function (row) {
              var copy = Object.assign({}, row);
              copy.company_entity_id = 'co-fixture-2';
              copy.product_title = 'OTHER ' + copy.product_title;
              return copy;
            });
          } else {
            tabs.inventory_workboard_v = window.__A_ROWS__;
          }
          var rows = window.__A_ROWS__ || tabs.inventory_workboard_v || [];
          // A snapshot of its own, so the entry cached above cannot answer
          // this load and the ranges really do run.
          var vals = [rows.length, '2026-12-02T18:00:00.000+00:00', 'co-fixture-1'];
          var out = {};
          var re = /\bas\s+([a-z_][a-z0-9_]*)/gi;
          var m, i = 0;
          while ((m = re.exec(q)) !== null) { out[m[1]] = vals[i]; i++; }
          if ('t' in out) return [out.t];
          return [out];
        },
      },
    });
    const flipQ = await flip.evaluate(() => ({
      rpc: window.__QUERIES__.filter((q) => q.table === 'rpc:chat_run_readonly_query').length,
      foreign: [...document.querySelectorAll('#tbody tr')]
        .filter((tr) => /OTHER /.test(tr.textContent)).length,
      rendered: document.querySelectorAll('#tbody tr').length,
    }));
    const flipKey = await flip.evaluate(() => new Promise((resolve) => {
      const req = indexedDB.open('silo_inventory_cache', 1);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('rows')) { db.close(); return resolve(''); }
        const g = db.transaction('rows', 'readonly').objectStore('rows').get('current');
        g.onsuccess = () => { const rec = g.result; db.close(); resolve(JSON.stringify({
          key: (rec && rec.key) || '',
          cos: rec && rec.rows ? [...new Set(rec.rows.map((x) => x.company_entity_id))] : [],
        })); };
        g.onerror = () => { db.close(); resolve(''); };
      };
      req.onerror = () => resolve('');
    }));
    r.ok('matching fingerprints are not enough on their own',
      flipQ.rpc > 2, `${flipQ.rpc} engine calls`);
    r.ok('the other workspace never reaches the screen',
      flipQ.foreign === 0 && flipQ.rendered > 0,
      `${flipQ.foreign} foreign of ${flipQ.rendered} rows`);
    r.ok('and it is never written into the cache',
      !/co-fixture-2/.test(flipKey), flipKey || '(no entry)');
    await flip.close();

    console.log('\n── a short result is never shown as the whole table ──');
    /* The fingerprint promises a count; the pages come back short. That is a
     * sync landing mid-load, and a table missing rows it does not know about
     * is worse than a slow one -- so it must not settle on it. */
    const short = await suite.open(invPath, invTables, {
      rpc: {
        chat_run_readonly_query: function (args) {
          var q = String((args && args.query) || '');
          var rows = (window.__FIXTURE_TABLES__ || {}).inventory_workboard_v || [];
          var vals = [rows.length + 5, '2026-12-02T19:00:00.000+00:00', 'co-fixture-1'];
          var out = {};
          var re = /\bas\s+([a-z_][a-z0-9_]*)/gi;
          var m, i = 0;
          while ((m = re.exec(q)) !== null) { out[m[1]] = vals[i]; i++; }
          if ('t' in out) return [out.t];
          return [out];
        },
      },
    });
    const shortQ = await short.evaluate(() => ({
      rpc: window.__QUERIES__.filter((q) => q.table === 'rpc:chat_run_readonly_query').length,
      ranges: window.__QUERIES__.filter((q) => q.table === 'inventory_workboard_v').length,
      rendered: document.querySelectorAll('#tbody tr').length,
    }));
    const shortKey = await short.evaluate(() => new Promise((resolve) => {
      const req = indexedDB.open('silo_inventory_cache', 1);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('rows')) { db.close(); return resolve(''); }
        const g = db.transaction('rows', 'readonly').objectStore('rows').get('current');
        g.onsuccess = () => { const rec = g.result; db.close(); resolve((rec && rec.key) || ''); };
        g.onerror = () => { db.close(); resolve(''); };
      };
      req.onerror = () => resolve('');
    }));
    r.ok('a count mismatch is retried, not accepted',
      shortQ.rpc > 2, `${shortQ.rpc} engine calls`);
    r.ok('and it ends on the walk that stops itself',
      shortQ.ranges > 2, `${shortQ.ranges} range requests`);
    r.ok('the rows it did get are still shown', shortQ.rendered > 0, `${shortQ.rendered} rows`);
    r.ok('a short result is never written to the cache',
      !/19:00:00/.test(shortKey), shortKey || '(no entry)');
    await short.close();

    console.log('\n── a company switch mid-load is not shown or cached ──');
    /* Every engine call answers with a DIFFERENT active company, which is
     * exactly what another tab calling set_active_company() looks like from
     * here: the fingerprint and the ranges are separate requests, each scoped
     * server-side at the moment it runs. The load must not settle. */
    const moving = await suite.open(invPath, invTables, {
      rpc: {
        chat_run_readonly_query: function (args) {
          var q = String((args && args.query) || '');
          var rows = (window.__FIXTURE_TABLES__ || {}).inventory_workboard_v || [];
          window.__SWITCHES__ = (window.__SWITCHES__ || 0) + 1;
          var vals = [rows.length, '2026-12-02T13:23:52.566+00:00',
            'co-switch-' + window.__SWITCHES__];
          var out = {};
          var re = /\bas\s+([a-z_][a-z0-9_]*)/gi;
          var m, i = 0;
          while ((m = re.exec(q)) !== null) { out[m[1]] = vals[i]; i++; }
          if ('t' in out) return [out.t];
          return [out];
        },
      },
    });
    const movedQ = await moving.evaluate(() => ({
      rpc: window.__QUERIES__.filter((q) => q.table === 'rpc:chat_run_readonly_query').length,
      ranges: window.__QUERIES__.filter((q) => q.table === 'inventory_workboard_v').length,
      rendered: document.querySelectorAll('#tbody tr').length,
      status: (document.getElementById('statusLine') || {}).textContent || '',
    }));
    const movedKey = await moving.evaluate(() => new Promise((resolve) => {
      const req = indexedDB.open('silo_inventory_cache', 1);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('rows')) { db.close(); return resolve(''); }
        const g = db.transaction('rows', 'readonly').objectStore('rows').get('current');
        g.onsuccess = () => { const rec = g.result; db.close(); resolve((rec && rec.key) || ''); };
        g.onerror = () => { db.close(); resolve(''); };
      };
      req.onerror = () => resolve('');
    }));
    r.ok('it retries rather than accepting the first answer',
      movedQ.rpc > 2, `${movedQ.rpc} engine calls`);
    r.ok('it does not stop at the pages it already had',
      movedQ.ranges > 2, `${movedQ.ranges} range requests`);
    // Nothing here can be shown truthfully: every row belongs to a workspace
    // that is no longer the active one. Saying so beats drawing a table.
    r.ok('it says the load failed rather than drawing foreign rows',
      movedQ.rendered === 0 && /fail/i.test(movedQ.status),
      `${movedQ.rendered} rows, status ${JSON.stringify(movedQ.status)}`);
    // The cache must still hold the settled tenant's rows, under its own key.
    r.ok('one tenant is never cached under another tenant key',
      !!movedKey && !/co-switch-/.test(movedKey), movedKey || '(no entry)');
    await moving.close();

  } catch (err) {
    r.ok('suite ran without throwing', false, err && err.stack ? err.stack : String(err));
  } finally {
    await suite.close();
  }

  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})();
