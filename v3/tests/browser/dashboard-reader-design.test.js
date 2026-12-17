'use strict';
const assert = require('assert/strict');
const { startSuite, PERSIST_FAKE_DB } = require('../lib/harness');

(async () => {
  const suite = await startSuite({ viewport: { width: 1366, height: 900 } });
  try {
    const { page, errors } = await suite.newPage();
    await page.addInitScript(PERSIST_FAKE_DB);
    await page.goto(`${suite.BASE}/v3/dashboard.html?id=D1`);
    await page.waitForFunction(() => window.__siloDashboard);
    await page.evaluate(() => {
      const db = window.__FAKE_DB__;
      const rows = [
        { id: 'KR', report_id: 'R1', title: 'Refunds completed', visual_type: 'kpi',
          visual_config: { y_field: 'net_sales' }, layout: { x: 0, y: 0, w: 3, h: 2 } },
        { id: 'CR', report_id: 'R1', title: 'Completed returns weekly', visual_type: 'line',
          visual_config: { x_field: 'product_title', measures: ['net_sales', 'units'], legend: 'on' },
          layout: { x: 0, y: 2, w: 7, h: 4 } },
        { id: 'TP', report_id: 'R1', title: 'Portal CSV', visual_type: 'table',
          visual_config: { columns: ['product_title', 'net_sales', 'units'] },
          layout: { x: 0, y: 6, w: 12, h: 4 } },
      ];
      db.dashboard_widgets = rows.map((w, index) => ({ dashboard_id: 'D1', query_index: 0, sort_order: index, ...w }));
      sessionStorage.setItem('__FAKE_DB_STATE__', JSON.stringify({
        dashboards: db.dashboards, dashboard_widgets: db.dashboard_widgets,
        silo_chat_saved_reports: db.silo_chat_saved_reports, dashboard_filter_views: db.dashboard_filter_views,
      }));
    });
    await page.reload();
    await page.waitForSelector('[gs-id="TP"] .dw-table');
    await page.waitForSelector('[gs-id="CR"] canvas');
    await page.waitForSelector('[gs-id="KR"] .dw-kpi-value');
    const observe = () => page.evaluate(() => ({
      layout: JSON.stringify([...window.__siloDashboard.runtime.layout()]),
      csv: window.__siloDashboard.runtime.tableCsvFor('TP'),
      queries: window.__FAKE_DB__.rpcCalls.length,
      kpi: document.querySelector('[gs-id="KR"] .dw-kpi-value').textContent,
      grid: getComputedStyle(document.querySelector('#grid')).display,
    }));
    const enhanced = await observe();
    if (process.env.V3_READER_DESKTOP_SCREENSHOT) await page.screenshot({ path: process.env.V3_READER_DESKTOP_SCREENSHOT, animations: 'disabled' });
    assert.equal(enhanced.grid, 'grid');
    assert.ok(await page.locator('#canvas').evaluate(el =>
      el.clientWidth >= el.parentElement.clientWidth - 2), 'hidden scheduler takes no canvas width');
    assert.ok(enhanced.csv && enhanced.kpi);
    await page.evaluate(() => document.body.classList.remove('v3-board-reader'));
    const originalCss = await observe();
    assert.notEqual(originalCss.grid, 'grid');
    assert.deepEqual({ ...enhanced, grid: originalCss.grid }, originalCss,
      'dashboard presentation alone must not alter geometry, CSV, KPI or reads');
    await page.evaluate(() => document.body.classList.add('v3-board-reader'));

    const line = await page.locator('[gs-id="CR"] .dw-chart').evaluate(host => {
      const o = window.echarts.getInstanceByDom(host).getOption();
      return { ids: o.series.map(s => s.name), label: o.legend[0].formatter('net_sales') };
    });
    assert.deepEqual(line.ids, ['net_sales', 'units']);
    assert.equal(line.label, 'Net Sales');
    await page.click('#btnEdit');
    await page.waitForSelector('body.is-editing-dashboard');
    assert.equal((await observe()).grid, originalCss.grid, 'Edit still uses GridStack layout');
    await page.click('#btnEdit');
    await page.click('#btnReportView');
    await page.waitForSelector('body.is-report-view');
    assert.equal(await page.locator('#btnPrintReport').isVisible(), true);
    const report = await observe();
    assert.equal(report.layout, enhanced.layout);
    assert.deepEqual(report.csv, enhanced.csv);
    await page.click('#btnReportView');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.waitForSelector('[gs-id="TP"] .dw-table');
    await page.waitForFunction(() => window.__siloDashboard.runtime.grid.getColumn() === 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), 'page does not scroll sideways');
    assert.ok(await page.locator('[gs-id="KR"] .dw-body').evaluate(x => x.scrollWidth <= x.clientWidth + 2),
      'KPI does not need its own horizontal scrollbar');
    if (process.env.V3_READER_SCREENSHOT) await page.screenshot({ path: process.env.V3_READER_SCREENSHOT, animations: 'disabled' });
    assert.deepEqual(errors, []);
    console.log('Reader design: exact export, values, layout, chart identity, Edit/Print and phone pass');
  } finally { await suite.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
