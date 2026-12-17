'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');
const root = resolve(__dirname, '../../..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
const reportBuilder = read('v3/js/report-builder.js');
const reportPreview = read('v3/js/report-preview.js');
const chat = read('v2/silo-chat-workspace.js');
const dashboard = read('v3/js/dashboard-builder.js');
const between = (s, start, end) => s.slice(s.indexOf(start), s.indexOf(end, s.indexOf(start)));

(async () => {
  const window = { location: {} };
  const rows = [
    'select * from information_schema.columns',
    'select unrecognised_column from orders',
    'select sum(net_sales) as net_sales from sales',
    'select day_date, spend from ads',
    'select day_date, spend from ads',
  ];
  const elements = {
    saveDialogName: { value: 'Sales and ads' },
    saveDialogRelative: { checked: true },
    btnConfirmSave: { disabled: false },
    saveDialogDashboard: { value: 'D1' },
  };
  let stored;
  const selected = [];
  let saves = 0;
  const pickedWidgets = [];
  const sandbox = vm.createContext({
    window, encodeURIComponent, setStatus() {}, esc: String, closeSaveDialog() {}, updateSaveParts() {},
    el: (id) => elements[id],
    root: { querySelector: () => ({ value: 'company' }) },
    sb: { from(table) {
      if (table === 'silo_chat_saved_reports') {
        return { insert(payload) {
          stored = { id: 'R1', ...payload };
          return { select: () => ({ single: async () => ({ data: { id: 'R1' } }) }) };
        } };
      }
      assert.equal(table, 'silo_chat_saved_reports_v');
      return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: stored }) }) }) };
    } },
    REPORT_FIELDS: '*',
    addWidgetFromReport: async (r, i, options) => pickedWidgets.push([i, r.queries_run[i], options?.title]),
    save: async () => { ++saves; return true; },
    saveInFlight: false,
  });
  vm.runInContext(reportBuilder, sandbox);
  vm.runInContext(reportPreview, sandbox);
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const getParts = window.SiloReportBuilder.reportPartOptions;
  assert.deepEqual(plain(getParts(rows, [0, 2, 3, 4])).map((p) => p.index), [2, 3]);
  assert.deepEqual(plain(getParts(rows, [])), []);
  selected.push(...getParts(rows, [0, 2, 3, 4]));
  sandbox.pendingSave = {
    ctx: { question: 'Sales and ads?', answer: 'An account of the original rows.', queries: rows },
    btn: {}, parts: selected, relative: null,
  };
  vm.runInContext(between(chat, '  async function confirmSave()', "  el('saveDialogDashboard').addEventListener"), sandbox);
  await vm.runInContext('confirmSave()', sandbox);
  assert.deepEqual(plain(stored.queries_run), [rows[2], rows[3]]);
  assert.deepEqual(plain(stored.columns_metadata._queries).map((p) => p.index), [0, 1]);
  assert.equal(stored.answer, 'An account of the original rows.');
  assert.match(window.location.href, /id=D1.*add_report=R1/);

  vm.runInContext(between(dashboard, '    async function addReportById(', '    bind();'), sandbox);
  assert.equal(await vm.runInContext("addReportById('R1')", sandbox), true);
  assert.deepEqual(pickedWidgets.map((w) => w.slice(0, 2)), [[0, rows[2]], [1, rows[3]]]);
  assert.equal(saves, 1, 'publish all parts with one board save');
  assert.deepEqual(plain(window.SiloReportPreview.declaredQueries(stored)).map((p) => p.index), [0, 1]);

  pickedWidgets.length = 0;
  stored.columns_metadata = null;
  await vm.runInContext("addReportById('R1')", sandbox);
  assert.deepEqual(pickedWidgets.map((w) => w.slice(0, 2)), [[1, rows[3]]], 'legacy trace keeps its one-query handoff');
  console.log('Ask SILO save and dashboard handoff: all checks passed');
})().catch((err) => { console.error(err); process.exitCode = 1; });
