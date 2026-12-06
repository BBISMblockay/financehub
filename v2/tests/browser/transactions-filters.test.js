/* The transaction register, in a real browser, against fixture rows.
 *
 * The unit suite pins the PREDICATE. This one pins the wiring around it,
 * which is where the equivalent bugs actually shipped elsewhere in SILO: a
 * control that reads one piece of state while the table reads another, a bar
 * that rebuilds its own innerHTML and discards what was being typed into it,
 * a count that describes a different set from the rows beneath it.
 *
 * Everything outside the page is stubbed (see lib/harness.js). The page, its
 * modules and its stylesheets are served unmodified from the checkout.
 */
'use strict';

const fs = require('node:fs');
const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const r = createReporter('transactions-filters');

// Dates inside the page's default period (this month), so the register's own
// date presets load them without the suite driving the date form.
const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const day = (n) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(Math.min(n, 28))}`;

const CONNECTION = 'conn-1';
const SOURCE = 'src-1';
const BATCH = 'batch-1';

const accounts = [
  { qbo_account_id: 'acc_rent', name: 'Lease & Rent', fully_qualified_name: 'Lease & Rent', account_type: 'Expense', account_sub_type: 'Rent', is_active: true, connection_id: CONNECTION },
  { qbo_account_id: 'acc_int', name: 'Interest Expense', fully_qualified_name: 'Interest Expense', account_type: 'Expense', account_sub_type: 'Interest', is_active: true, connection_id: CONNECTION },
  { qbo_account_id: 'acc_loan', name: 'Biz2Credit Loan', fully_qualified_name: 'Biz2Credit Loan', account_type: 'Other Current Liability', account_sub_type: 'Loan', is_active: true, connection_id: CONNECTION },
];

const txn = (over) => Object.assign({
  company_entity_id: 'test-company', batch_id: BATCH, row_no: 1,
  txn_date: day(5), description: 'A CHARGE', clean_merchant: null, amount: 10,
  status: 'uncoded', coding_source: null, confidence: null, coding_conflict: null,
  accounting_treatment: 'purchase', origin: 'csv', provider_status: null,
  qbo_account_id: null, qbo_account_name: null, qbo_location_id: null,
  qbo_location_name: null, entity_qbo_id: null, entity_name: null, entity_type: null,
  card_name: 'Ops', cardholder: null, cardholder_email: null, memo: null,
  vendor_name: null, exclude_reason: null, currency: 'USD', last4: null,
  external_transaction_id: null, rule_id: null, ai_reasoning: null, raw: {},
}, over);

const transactions = [
  txn({ id: 't-amazon', row_no: 1, txn_date: day(4), description: 'AMZN Mktp US*2A4XY9',
    clean_merchant: 'Amazon', amount: 120.5, status: 'coded', coding_source: 'manual',
    qbo_account_id: 'acc_rent', qbo_account_name: 'Lease & Rent' }),
  txn({ id: 't-loan', row_no: 2, txn_date: day(6), description: 'BIZ2CREDIT PAYMENT',
    clean_merchant: null, amount: 25187.68, status: 'coded', coding_source: 'manual' }),
  txn({ id: 't-refund', row_no: 3, txn_date: day(8), description: 'RETURN CREDIT 8841',
    clean_merchant: 'Amazon', amount: -45.25, accounting_treatment: 'refund',
    status: 'coded', coding_source: 'manual', qbo_account_id: 'acc_rent', qbo_account_name: 'Lease & Rent' }),
  txn({ id: 't-bare', row_no: 4, txn_date: day(10), description: 'CHECKCARD 0412 SQ *TST',
    clean_merchant: null, amount: 62 }),
  txn({ id: 't-comcast', row_no: 5, txn_date: day(12), description: 'COMCAST BUSINESS',
    clean_merchant: 'Comcast', amount: 310 }),
  // The same merchant under a second casing, which production really carries:
  // Portland General Electric, Wave Pro and TikTok Ads each appear both ways.
  txn({ id: 't-comcast-caps', row_no: 6, txn_date: day(14), description: 'COMCAST BUSINESS',
    clean_merchant: 'COMCAST', amount: 320 }),
];

const splitLines = [
  { id: 's1', company_entity_id: 'test-company', transaction_id: 't-loan', line_no: 1, amount: 22000,
    qbo_account_id: 'acc_loan', qbo_account_name: 'Biz2Credit Loan', qbo_location_id: null,
    qbo_location_name: null, entity_qbo_id: null, entity_type: null, memo: 'principal' },
  { id: 's2', company_entity_id: 'test-company', transaction_id: 't-loan', line_no: 2, amount: 3187.68,
    qbo_account_id: 'acc_int', qbo_account_name: 'Interest Expense', qbo_location_id: null,
    qbo_location_name: null, entity_qbo_id: null, entity_type: null, memo: 'interest' },
];

// 60 rules, so 25-per-page paging has three pages and 10-per-page has six.
const codingRules = Array.from({ length: 60 }, (_, i) => ({
  id: 'rule-' + i, company_entity_id: 'test-company', source_id: SOURCE,
  match_field: i % 3 === 0 ? 'card_name' : 'merchant',
  match_type: i % 2 === 0 ? 'normalized' : 'contains',
  pattern: (i === 7 ? 'sugar hill' : 'vendor ' + i),
  qbo_account_id: i % 2 ? 'acc_rent' : 'acc_int',
  qbo_account_name: i % 2 ? 'Lease & Rent' : 'Interest Expense',
  entity_qbo_id: null, entity_name: null, qbo_location_id: null, qbo_location_name: null,
  direction: 'outflow', accounting_treatment: 'purchase', is_active: true,
  priority: 100, hit_count: i,
}));

const TABLES = {
  card_sources: [{
    id: SOURCE, company_entity_id: 'test-company', display_name: 'Amex Platinum',
    source_key: 'amex', source_type: 'card', is_active: true, ingest_mode: 'csv',
    qbo_connection_id: CONNECTION, posting_enabled: false, column_map: {},
    credit_account_name: 'Amex', credit_account_type: 'Credit Card',
    default_qbo_location_id: null, authoritative_from: null,
  }],
  quickbooks_accounts: accounts,
  quickbooks_locations: [{ qbo_location_id: 'loc_hq', name: 'HQ', fully_qualified_name: 'HQ', is_active: true, connection_id: CONNECTION }],
  quickbooks_customers: [],
  quickbooks_vendors: [],
  card_import_batches_v: [{
    id: BATCH, company_entity_id: 'test-company', source_id: SOURCE, source_name: 'Amex Platinum',
    source_key: 'amex', label: 'September', file_name: 'amex.csv', status: 'draft',
    created_at: day(1) + 'T00:00:00Z', entry_date: day(28), period_start: day(1), period_end: day(28),
    total_amount: 0, txn_count: transactions.length, uncoded_count: 2, excluded_count: 0,
    coded_amount: 0, qbo_journal_entry_id: null, qbo_doc_number: null, posting_status: null,
    posting_id: null, qbo_connection_id: CONNECTION, origin: 'csv', feed_sequence: null,
    approved_at: null, approved_by: null, approval_version: null, approval_hash: null,
    source_posting_enabled: false,
  }],
  card_transactions: transactions,
  card_transaction_splits: splitLines,
  card_coding_rules: codingRules,
  card_split_rules: [{
    id: 'split-rule-1', company_entity_id: 'test-company', source_id: SOURCE,
    match_field: 'merchant', pattern: 'biz2credit', priority: 100, hit_count: 4,
  }],
  card_split_rule_lines: [
    { rule_id: 'split-rule-1', line_no: 1, qbo_account_id: 'acc_loan', qbo_account_name: 'Biz2Credit Loan' },
    { rule_id: 'split-rule-1', line_no: 2, qbo_account_id: 'acc_int', qbo_account_name: 'Interest Expense' },
  ],
  profiles: [{ id: 'test-user', name: 'Test', email: 'test@baseballism.com', role: 'owner', department: 'finance' }],
};

(async () => {
  const suite = await startSuite();
  let page;
  try {
    page = await suite.open('/v2/transactions.html', TABLES, {
      ready: () => document.querySelectorAll('#tblCoding tbody tr.txn-row').length > 0,
    });

    const visibleIds = async () => (await page.$$eval('#tblCoding tbody tr.txn-row',
      (trs) => trs.map((tr) => tr.dataset.txn))).sort();
    const chipLabels = () => page.$$eval('#filterChips .txn-chip',
      (bs) => bs.map((b) => b.textContent.replace(/\u00d7$/, '').trim()));
    const countText = () => page.$eval('#filterCount', (n) => n.textContent.trim());
    const ruleRows = () => page.$$eval('#tblRules tbody tr', (trs) => trs.length);
    const text = (sel) => page.$eval(sel, (n) => n.textContent);
    // The filter bar debounces a typed value; a select applies at once.
    const settle = () => page.waitForTimeout(320);

    /* Clear filters lives in the active-filter bar, which is hidden when
       nothing is active -- so clicking it unconditionally waits 30s on an
       invisible button. */
    async function clearAll() {
      if (!(await page.$eval('#codeActiveFilters', (n) => n.hidden))) {
        await page.click('#btnClearFilters');
        await settle();
      }
      await showAll();
    }

    /* Clear filters returns to the default "Needs categorizing" queue (#900);
       these checks read the whole set, so step back onto All. */
    async function showAll() {
      await page.click('#codeFilterSegments [data-code-filter="all"]');
      await settle();
    }

    // Since #900 a row's details open in ONE shared drawer, not a panel per row.
    const drawerShows = (id) => page.$eval('#txnDetailDrawer', (d, id) =>
      !d.hidden && !!d.querySelector(`[data-txn="${id}"]`), id);

    /* r.eq() THROWS, so an assertion outside r.test() would abort the suite
       instead of recording a failure -- and an async body cannot be passed to
       r.test(). This is the async equivalent. */
    async function check(name, fn) {
      try { await fn(); r.ok(name, true); }
      catch (err) { r.ok(name, false, err && err.message ? err.message : String(err)); }
    }

    // ---------------------------------------------------------- the table

    /* Since #900 the register opens on the "Needs categorizing" queue. These
       checks are about filters over the WHOLE loaded set, so they start on All. */
    await showAll();

    console.log('\n\u2500\u2500 the register renders \u2500\u2500');
    const ALL = await visibleIds();
    await check('every fixture row is on screen', async () => r.eq(ALL.length, 6));

    console.log('\n\u2500\u2500 the Merchant column \u2500\u2500');
    await check('Merchant is its own column, beside Transaction', async () => {
      const header = await page.$$eval('#tblCoding thead th', (ths) => ths.map((t) => t.textContent.trim()));
      r.truthy(header.includes('Merchant'), 'header: ' + header.join(' | '));
      r.eq(header.indexOf('Merchant'), header.indexOf('Transaction') + 1, 'header: ' + header.join(' | '));
    });

    const merchants = await page.$$eval('#tblCoding tbody tr.txn-row', (trs) => trs.map((tr) => ({
      id: tr.dataset.txn,
      // Only what a sighted reader sees: the sr-only note is excluded.
      shown: (tr.querySelector('.txn-merchant .txn-merchant-button') || {}).textContent || '',
      description: (tr.querySelector('.txn-description-button') || {}).textContent || '',
    })));
    const row = (id) => merchants.find((m) => m.id === id);

    await check('a supplied merchant is shown', async () => {
      r.eq(row('t-amazon').shown, 'Amazon');
      r.eq(row('t-comcast').shown, 'Comcast');
    });

    await check('an unsupplied merchant is BLANK, not the description', async () => {
      r.eq(row('t-bare').shown, '');
      r.eq(row('t-loan').shown, '');
      r.eq(row('t-bare').description, 'CHECKCARD 0412 SQ *TST', 'the description is still there');
    });

    await check('the original description stays on every row', async () => {
      r.truthy(merchants.every((m) => m.description.length > 0),
        JSON.stringify(merchants.map((m) => m.description)));
    });

    await check('a blank merchant cell explains itself to a screen reader only', async () => {
      const cell = await page.$eval('#tblCoding tr[data-txn="t-bare"] .txn-merchant', (td) => {
        const note = td.querySelector('.txn-sr-only');
        const box = note ? note.getBoundingClientRect() : null;
        return { html: td.innerHTML, w: box && box.width, h: box && box.height };
      });
      r.has(cell.html, 'No merchant supplied by the source');
      // Clipped to a 1px box: present for a screen reader, invisible on screen.
      r.truthy(cell.w <= 1 && cell.h <= 1, 'sr-only note measured ' + cell.w + 'x' + cell.h);
    });

    // -------------------------------------------------------- the filters

    console.log('\n\u2500\u2500 filters narrow the whole loaded set \u2500\u2500');
    if (await page.$eval('#codeFilterPanel', (n) => n.hidden)) await page.click('#btnFilterToggle');

    await check('money in selects the refund alone, and says so', async () => {
      await page.selectOption('#fltDirection', 'in');
      await settle();
      r.eq(await visibleIds(), ['t-refund']);
      r.eq(await countText(), 'Showing 1 of 6 in dates');
    });

    await check('clearing direction restores the whole set', async () => {
      await page.selectOption('#fltDirection', 'any');
      await settle();
      r.eq(await visibleIds(), ALL);
    });

    await check('the merchant picker selects that merchant', async () => {
      await page.selectOption('#fltMerchant', 'amazon');
      await settle();
      r.eq(await visibleIds(), ['t-amazon', 't-refund']);
    });

    await check('"no merchant from the source" is its own choice', async () => {
      await page.selectOption('#fltMerchant', '__none__');
      await settle();
      r.eq(await visibleIds(), ['t-bare', 't-loan']);
      await page.selectOption('#fltMerchant', '');
      await settle();
    });

    console.log('\n\u2500\u2500 a split matches its lines, once \u2500\u2500');
    await check('the split parent appears exactly once under a line account', async () => {
      await page.selectOption('#fltAccount', 'acc_int');
      await settle();
      r.eq(await visibleIds(), ['t-loan']);
      r.eq(await countText(), 'Showing 1 of 6 in dates');
    });

    await check('a split is not counted as uncategorized', async () => {
      await page.selectOption('#fltAccount', '__none__');
      await settle();
      r.eq(await visibleIds(), ['t-bare', 't-comcast', 't-comcast-caps']);
      await page.selectOption('#fltAccount', '');
      await settle();
    });

    console.log('\n\u2500\u2500 amounts are magnitudes \u2500\u2500');
    await check('an exact amount matches the negative row by magnitude', async () => {
      await page.selectOption('#fltAmountMode', 'exact');
      await settle();
      await page.fill('#fltAmountExact', '45.25');
      await settle();
      r.eq(await visibleIds(), ['t-refund']);
    });

    await check('a range is inclusive at both ends', async () => {
      await page.selectOption('#fltAmountMode', 'range');
      await settle();
      await page.fill('#fltAmountMin', '100');
      await page.fill('#fltAmountMax', '400');
      await settle();
      r.eq(await visibleIds(), ['t-amazon', 't-comcast', 't-comcast-caps']);
    });

    console.log('\n\u2500\u2500 typing is not discarded by a re-render \u2500\u2500');
    await check('a typed value survives the table redrawing under it', async () => {
      await page.fill('#fltText', 'comcast');
      await settle();
      r.eq(await page.inputValue('#fltText'), 'comcast');
      r.eq(await page.inputValue('#fltAmountMin'), '100', 'and so do the sibling fields');
      r.eq(await visibleIds(), ['t-comcast', 't-comcast-caps'], 'combined with the amount range');
    });

    console.log('\n\u2500\u2500 chips, counts and Clear filters \u2500\u2500');
    await check('one chip per active filter, each naming what it did', async () => {
      const chips = await chipLabels();
      r.eq(chips.length, 2, chips.join(' | '));
      r.truthy(chips.some((c) => c.indexOf('comcast') !== -1), chips.join(' | '));
      r.truthy(chips.some((c) => c.indexOf('$100.00') !== -1 && c.indexOf('$400.00') !== -1), chips.join(' | '));
      r.eq(await countText(), 'Showing 2 of 6 in dates', 'both Comcast casings are in range');
    });

    await check('removing one chip leaves the other applied', async () => {
      await page.click('#filterChips .txn-chip:last-child');
      await settle();
      r.eq((await chipLabels()).length, 1);
      r.eq(await page.inputValue('#fltAmountMin'), '', 'the amount inputs cleared with the chip');
      r.eq(await page.inputValue('#fltText'), 'comcast', 'the text filter survived');
    });

    await check('Clear filters resets everything and hides the bar', async () => {
      await page.click('#btnClearFilters');
      await settle();
      r.eq(await page.$eval('#codeFilterSegments [aria-pressed="true"]', (b) => b.dataset.codeFilter),
        'uncoded', 'it returns to the default queue');
      await showAll();
      r.eq(await visibleIds(), ALL);
      r.eq(await page.$eval('#codeActiveFilters', (n) => n.hidden), true);
      r.eq(await page.inputValue('#fltText'), '');
      r.eq(await page.inputValue('#fltAmountMode'), 'any');
    });

    console.log('\n\u2500\u2500 filters survive opening and closing a transaction \u2500\u2500');
    await check('a filter is still set and still applied around a review panel', async () => {
      await page.selectOption('#fltMerchant', 'amazon');
      await settle();
      await page.click('#tblCoding tr[data-txn="t-amazon"] .txn-review-button');
      await page.waitForTimeout(150);
      r.eq(await drawerShows('t-amazon'), true, 'the detail drawer opened on it');
      r.eq(await page.inputValue('#fltMerchant'), 'amazon');
      r.eq(await visibleIds(), ['t-amazon', 't-refund']);
      await page.click('#btnTxnDetailClose');
      await page.waitForTimeout(150);
      r.eq(await page.$eval('#txnDetailDrawer', (d) => d.hidden), true, 'the drawer closed');
      r.eq(await visibleIds(), ['t-amazon', 't-refund'], 'still applied after closing it');
    });

    console.log('\n\u2500\u2500 the Merchant cell drives the merchant filter \u2500\u2500');
    await check('clicking a merchant filters to it, and clicking again clears it', async () => {
      await clearAll();
      // The cell shows the source's own casing; clicking it must select the
      // canonical key the picker offers, and take both casings with it.
      r.eq(await page.$eval('#tblCoding tr[data-txn="t-comcast-caps"] .txn-merchant-button',
        (b) => b.textContent), 'COMCAST', 'the cell shows the casing as supplied');
      await page.click('#tblCoding tr[data-txn="t-comcast-caps"] .txn-merchant-button');
      await settle();
      r.eq(await visibleIds(), ['t-comcast', 't-comcast-caps']);
      r.eq(await page.inputValue('#fltMerchant'), 'comcast', 'the picker agrees with the table');
      await page.click('#tblCoding tr[data-txn="t-comcast-caps"] .txn-merchant-button');
      await settle();
      r.eq(await visibleIds(), ALL);
    });

    await check('the picker offers ONE choice per merchant, counted across casings', async () => {
      const options = await page.$$eval('#fltMerchant option',
        (os) => os.map((o) => ({ value: o.value, label: o.textContent })));
      const comcast = options.filter((o) => /comcast/i.test(o.label));
      r.eq(comcast.length, 1, 'got: ' + JSON.stringify(comcast));
      r.has(comcast[0].label, '(2)', 'both casings counted under one choice');
      r.eq(comcast[0].value, 'comcast', 'the option value is the canonical key');
      // The count the picker prints must equal the rows the choice selects.
      await page.selectOption('#fltMerchant', comcast[0].value);
      await settle();
      r.eq((await visibleIds()).length, 2);
      r.eq(await countText(), 'Showing 2 of 6 in dates');
      await clearAll();
    });

    console.log('\n\u2500\u2500 filters survive reloading the data \u2500\u2500');
    await check('a filter survives a date-range reload, and says when its value is gone', async () => {
      await clearAll();
      await page.selectOption('#fltMerchant', 'comcast');
      await settle();
      r.eq(await visibleIds(), ['t-comcast', 't-comcast-caps']);

      // Reload the account over a window that excludes both Comcast rows. The
      // set on screen changes; the filter position must not.
      const start = await page.inputValue('#dateStart');
      const narrow = start.slice(0, 8) + '01';
      const before = start.slice(0, 8) + '11';
      await page.fill('#dateStart', narrow);
      await page.fill('#dateEnd', before);
      await page.click('#dateForm button[type="submit"]');
      await page.waitForTimeout(600);

      r.eq(await page.inputValue('#fltMerchant'), 'comcast', 'the filter was not reset by the reload');
      r.eq((await chipLabels()).length, 1, 'and its chip is still shown');
      r.eq(await visibleIds(), [], 'no row in the new window matches it');
      const absent = await page.$eval('#fltMerchant',
        (f) => !!f.querySelector('option[data-absent]'));
      r.truthy(absent, 'the picker says the value is not in these transactions');

      // Put the window back and confirm the filter starts matching again.
      await page.fill('#dateEnd', start.slice(0, 8) + '28');
      await page.click('#dateForm button[type="submit"]');
      await page.waitForTimeout(600);
      r.eq(await visibleIds(), ['t-comcast', 't-comcast-caps']);
      r.eq(await page.$eval('#fltMerchant', (f) => !!f.querySelector('option[data-absent]')), false,
        'and the placeholder is cleared once the value is back');
      await page.click('#btnClearFilters');
      await settle();
    });

    // ---------------------------------------------------------- the rules

    console.log('\n\u2500\u2500 the rules page \u2500\u2500');
    await page.click('#ccTabs .bcn-tab[data-pane="rules"]');
    await page.waitForTimeout(250);

    await check('25 rules per page by default, over all 61 rules', async () => {
      r.eq(await page.inputValue('#rulePageSize'), '25');
      r.eq(await ruleRows(), 25);
      r.has(await text('#rulesCount'), '61 rules');
      r.has(await text('#rulesPageLabel'), '1\u201325 of 61');
    });

    await check('10 per page is offered and pages through', async () => {
      await page.selectOption('#rulePageSize', '10');
      await page.waitForTimeout(200);
      r.eq(await ruleRows(), 10);
      r.has(await text('#rulesPageLabel'), '1\u201310 of 61');
      await page.click('#btnRulesNext');
      await page.waitForTimeout(200);
      r.eq(await ruleRows(), 10);
      r.has(await text('#rulesPageLabel'), '11\u201320 of 61');
    });

    await check('search filters BEFORE paging and reports the match total', async () => {
      await page.selectOption('#rulePageSize', '25');
      await page.fill('#ruleSearch', 'sugar hill');
      await page.waitForTimeout(250);
      r.eq(await ruleRows(), 1);
      r.has(await text('#rulesCount'), '1 of 61 rules');
      r.eq(await page.$eval('#rulesPager', (n) => n.hidden), true, 'one page needs no pager');
    });

    await check('a filter that shortens the list does not strand the reader on a dead page', async () => {
      await page.fill('#ruleSearch', '');
      await page.waitForTimeout(200);
      await page.click('#btnRulesNext');
      await page.waitForTimeout(200);
      await page.fill('#ruleSearch', 'sugar hill');
      await page.waitForTimeout(250);
      r.eq(await ruleRows(), 1, 'the single match is shown, not an empty page 2');
    });

    await check('the account filter reaches a saved split\'s own lines', async () => {
      await page.fill('#ruleSearch', '');
      await page.selectOption('#ruleFilterAccount', 'acc_int');
      await page.waitForTimeout(250);
      // 30 coding rules code to Interest Expense, plus the saved split, whose
      // account is only on its second LINE -- 31 is the proof it was reached.
      r.has(await text('#rulesCount'), '31 of 61 rules');
      await page.selectOption('#ruleFilterAccount', 'acc_loan');
      await page.waitForTimeout(250);
      r.has(await text('#rulesCount'), '1 of 61 rules', 'only the split touches the loan account');
      r.eq(await page.$$eval('#tblRules tbody tr[data-split-rule]', (t) => t.length), 1);
    });

    await check('rule type narrows to saved splits, which say they store no amounts', async () => {
      await page.selectOption('#ruleFilterAccount', '');
      await page.selectOption('#ruleFilterKind', 'split');
      await page.waitForTimeout(250);
      r.eq(await ruleRows(), 1);
      const splitText = await page.$eval('#tblRules tbody tr[data-split-rule]', (tr) => tr.innerText);
      r.has(splitText, 'Biz2Credit Loan');
      r.has(splitText, 'Interest Expense');
      r.has(splitText.toLowerCase(), 'amounts are typed against the statement every time');
      r.not(splitText, 'Delete', 'no Delete button it has no write path for');
    });

    await check('Clear restores the full first page', async () => {
      await page.click('#btnClearRuleFilters');
      await page.waitForTimeout(250);
      r.eq(await ruleRows(), 25);
    });

    // -------------------------------------------------------- the dialogs

    console.log('\n\u2500\u2500 dialogs are opaque \u2500\u2500');
    await page.click('#ccTabs .bcn-tab[data-pane="coding"]');
    await page.waitForTimeout(200);

    /* Beacon's light tokens are hex (serialized rgb) and its dark tokens are
       oklch(), which getComputedStyle returns verbatim -- an rgb-only check
       reads every dark-theme colour as see-through. */
    const opaque = (value) => {
      if (!value || value === 'transparent') return false;
      if (value.indexOf('rgba(') === 0) return Number(value.split(',')[3]) > 0.9;
      if (value.indexOf('oklch(') === 0) return value.indexOf('/') === -1;
      return value.indexOf('rgb(') === 0;
    };
    // 0 (black) to 1 (white), from either notation.
    const lightness = (value) => {
      if (value.indexOf('oklch(') === 0) return Number(value.slice(6).trim().split(/[\s)]/)[0]);
      const parts = value.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
      return (parts[0] + parts[1] + parts[2]) / (3 * 255);
    };

    await check('the row-detail drawer has a solid background', async () => {
      await page.click('#tblCoding tr[data-txn="t-bare"] .txn-review-button');
      await page.waitForTimeout(150);
      await page.click('#txnDetailBody [data-raw]');
      await page.waitForTimeout(200);
      r.eq(await page.$eval('#rawDrawer', (n) => n.hidden), false, 'the drawer opened');
      const bg = await page.$eval('#rawDrawer', (n) => getComputedStyle(n).backgroundColor);
      r.truthy(opaque(bg), 'background-color was ' + bg);
    });

    await check('the split editor panel has a solid background', async () => {
      const bg = await page.$eval('.txn-split-panel', (n) => getComputedStyle(n).backgroundColor);
      r.truthy(opaque(bg), 'background-color was ' + bg);
    });

    await check('the sticky page header is opaque, so rows do not scroll through it', async () => {
      const bg = await page.$eval('.accounting-workspace > .bcn-header',
        (n) => getComputedStyle(n).backgroundColor);
      r.truthy(opaque(bg), 'background-color was ' + bg);
    });

    /* The QuickBooks state line sits on --bcn-band, the near-black chrome band
       in BOTH themes, so its text has to come from the band's own ink. It was
       painted with the page's --bcn-ink, which happens to read in dark theme
       and was black on black in light (Blake, 2026-10-15: "can't read the
       container accounting details in light mode, only dark mode"). Both
       themes are checked, because passing one of them is exactly the bug. */
    await check('the QuickBooks state line is readable in BOTH themes', async () => {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
        await page.waitForTimeout(120);
        const seen = await page.evaluate(() => {
          const p = document.querySelector('#txnDetailBody .txn-qbo-state');
          if (!p) return null;
          const s = getComputedStyle(p);
          const b = getComputedStyle(p.querySelector('b'));
          return { bg: s.backgroundColor, fg: s.color, label: b.color };
        });
        r.not(seen, null, `the state line is on screen in ${theme} theme`);
        r.truthy(opaque(seen.bg), `${theme}: background was ${seen.bg}`);
        const band = lightness(seen.bg);
        for (const [what, colour] of [['body text', seen.fg], ['the QUICKBOOKS label', seen.label]]) {
          r.truthy(Math.abs(lightness(colour) - band) > 0.3,
            `${theme}: ${what} was ${colour} on ${seen.bg}`);
        }
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    });

    await check('the accounting suite nav bar is opaque', async () => {
      const bg = await page.$eval('[data-accounting-suite]', (n) => getComputedStyle(n).backgroundColor);
      r.truthy(opaque(bg), 'background-color was ' + bg);
    });

    await check('the In your books inset band is not shown', async () => {
      r.eq(await page.$('[data-accounting-close]'), null);
    });

    await check('a native dialog has a solid background', async () => {
      const bg = await page.evaluate(() => {
        const d = document.getElementById('accountInfo');
        d.showModal();
        const value = getComputedStyle(d).backgroundColor;
        d.close();
        return value;
      });
      r.truthy(opaque(bg), 'background-color was ' + bg);
    });

    console.log('\n\u2500\u2500 dark theme \u2500\u2500');
    await check('a dialog in dark theme is dark, not a white card', async () => {
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
      await page.waitForTimeout(120);
      const seen = await page.evaluate(() => {
        const d = document.getElementById('accountInfo');
        d.showModal();
        const s = getComputedStyle(d);
        const out = { bg: s.backgroundColor, fg: s.color };
        d.close();
        return out;
      });
      r.truthy(opaque(seen.bg), 'background-color was ' + seen.bg);
      r.truthy(lightness(seen.bg) < 0.45, 'dark theme dialog background was ' + seen.bg);
      r.truthy(lightness(seen.fg) > 0.65, 'dark theme dialog text was ' + seen.fg);
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    });

    // ------------------------------------------------------ the suite nav

    console.log('\n\u2500\u2500 the accounting suite nav \u2500\u2500');
    // The row drawer is fixed to the right of the window and covers the nav;
    // Escape must close it, innermost first.
    await check('Escape closes the row drawer', async () => {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      r.eq(await page.$eval('#rawDrawer', (n) => n.hidden), true);
      r.eq(await page.$eval('#txnDetailDrawer', (n) => n.hidden), false, 'one thing at a time');
    });
    await check('a second Escape closes the transaction detail drawer', async () => {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      r.eq(await page.$eval('#txnDetailDrawer', (n) => n.hidden), true);
    });
    await check('every destination has an icon and an accessible name', async () => {
      const nav = await page.$$eval('[data-accounting-suite] a', (links) => links.map((a) => ({
        name: a.textContent.trim(), label: a.dataset.label,
        icon: !!a.querySelector('svg'), current: a.getAttribute('aria-current'),
      })));
      r.truthy(nav.length >= 7, 'got ' + nav.length + ' links');
      r.truthy(nav.every((n) => n.icon), 'every link draws an icon');
      r.truthy(nav.every((n) => n.name && n.name === n.label), 'name and tooltip label agree');
      r.eq(nav.filter((n) => n.current === 'page').map((n) => n.name), ['Bank activity'],
        'the active destination is marked');
    });

    await check('the close tabs are visible and the rest open from More', async () => {
      // The close tabs on the row, the periodic and reference pages one click
      // away inside the disclosure (Blake, 2026-11-16), Books & setup at the
      // far right. Every destination is still a real link to a real page.
      // Margin joined the row on 2026-12-06.
      r.eq(await page.$$eval('.accounting-suite-links a', links=>links.map(a=>a.textContent.trim())),
        ['Overview','Bank activity','Invoices','Financial reports','Month-end','Margin']);
      r.eq(await page.$$eval('.accounting-suite-menu a', links=>links.map(a=>a.textContent.trim())),
        ['Shopify journal','QuickBooks sync','Schedules','Fixed assets','Cash forecast']);
      r.eq(await page.$eval('.accounting-suite-more summary', n=>n.textContent.trim()), 'More');
      r.eq(await page.locator('[data-accounting-suite] a[href="/v2/schedules.html"]').isVisible(), false,
        'a closed disclosure hides its links');
      await page.click('.accounting-suite-more summary');
      await page.waitForTimeout(150);
      r.truthy(await page.locator('[data-accounting-suite] a[href="/v2/schedules.html"]').isVisible(),
        'opening More reveals Schedules');
      // The menu hangs BELOW the strip, so no ancestor may clip it. A clipped
      // menu still reports full geometry, so this hit-tests the last item:
      // whatever is painted at Cash forecast's own centre must be that link.
      const reached = await page.$eval('.accounting-suite-menu a:last-child', (last) => {
        const box = last.getBoundingClientRect();
        const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
        return { label: last.dataset.label, hit: !!hit && last.contains(hit) };
      });
      r.eq(reached.label, 'Cash forecast');
      r.truthy(reached.hit, 'the last item in the menu is painted where it says it is');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      r.eq(await page.$eval('.accounting-suite-more', n=>n.open), false, 'Escape closes it');
    });

    await check('on a phone primary navigation retains readable labels', async () => {
      await page.setViewportSize({ width:390, height:780 });
      await page.waitForTimeout(200);
      r.truthy(await page.$eval('.accounting-suite-text', n=>n.getBoundingClientRect().width)>1);
      r.truthy(await page.locator('.accounting-suite-setup').isVisible());
    });

    await check('filter controls stay inside a 390px screen with touch-sized targets', async () => {
      const seen = await page.evaluate(() => {
        document.getElementById('codeFilterPanel').hidden = false;
        const rect = document.getElementById('fltMerchant').getBoundingClientRect();
        return { height: rect.height, right: rect.right, inner: window.innerWidth,
          scroll: document.documentElement.scrollWidth };
      });
      r.truthy(seen.height >= 32, 'control height was ' + seen.height);
      r.truthy(seen.right <= seen.inner + 1,
        'right edge ' + seen.right + ' vs viewport ' + seen.inner);
      r.truthy(seen.scroll <= seen.inner + 1, 'page scrolls sideways: ' + seen.scroll);
    });

    // Review finding (PR #767 cycle 1): the fixed selection toolbar sized for
    // a 1300px window overflowed the main column at 1024-1100px with the
    // sidebar expanded. Every control must stay on screen and clear of it.
    console.log('\n\u2500\u2500 selection toolbar \u2500\u2500');
    for (const width of [1024, 1100, 1300, 390]) {
      await check(`the selection toolbar stays inside the main column at ${width}px`, async () => {
        await page.setViewportSize({ width, height: 800 });
        await page.waitForTimeout(150);
        await page.evaluate(() => {
          if (document.querySelector('#tblCoding [data-pick]:checked')) return;
          document.querySelector('#tblCoding [data-pick]:not(:disabled)').click();
        });
        await page.waitForTimeout(150);
        const seen = await page.evaluate(() => {
          const bar = document.getElementById('codeActionBar');
          const side = document.querySelector('.silo-sidebar');
          const sideRect = side && getComputedStyle(side).display !== 'none' ? side.getBoundingClientRect() : null;
          const floor = sideRect && sideRect.width > 0 && sideRect.right > 0 && innerWidth > 900 ? sideRect.right : 0;
          const controls = [...bar.querySelectorAll('select, button, .cc-bulk-count')]
            .filter((n) => n.offsetParent !== null)
            .map((n) => ({ id: n.id || n.className, ...n.getBoundingClientRect().toJSON() }));
          return { hidden: bar.hidden, floor, inner: innerWidth, controls };
        });
        r.eq(seen.hidden, false, 'toolbar showed for a selected row');
        r.truthy(seen.controls.length >= 6, 'controls rendered: ' + seen.controls.length);
        for (const c of seen.controls) {
          r.truthy(c.left >= seen.floor - 1 && c.right <= seen.inner + 1,
            `${c.id} spans ${Math.round(c.left)}-${Math.round(c.right)} outside ${Math.round(seen.floor)}-${seen.inner}`);
        }
        // No control may sit under another: a squeezed group spilled its
        // last select beneath the button beside it.
        for (const [i, a] of seen.controls.entries()) for (const b of seen.controls.slice(i + 1)) {
          const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
            && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
          r.truthy(!overlap, `${a.id} overlaps ${b.id}`);
        }
      });
    }
    await page.evaluate(() => document.getElementById('btnBulkClear')?.click());
    await check('local transaction views stay above the feed and remain reachable at every size', async () => {
      for(const width of [390,768,1000,1440]) {
        await page.setViewportSize({width,height:1000}); await page.keyboard.press('Escape');
        if(width<=900) await page.waitForFunction(() => document.querySelector('.silo-sidebar').getBoundingClientRect().right<=1);
        if(await page.locator('#codeFilterPanel').isVisible()) await page.click('#btnFilterToggle');
        const geometry=await page.evaluate(()=>({tabs:document.getElementById('ccTabs').getBoundingClientRect().toJSON(),content:document.querySelector('.cc-content').getBoundingClientRect().toJSON()}));
        r.truthy(geometry.tabs.bottom<=geometry.content.top+1,`${width}px local views precede feed`);
        for(const pane of ['entry','rules','cards','coding']) {
          const tab=page.locator(`#ccTabs [data-pane="${pane}"]`);
          await tab.click();
          r.eq(await tab.getAttribute('aria-selected'),'true',`${width}px ${pane} is selected`);
          r.truthy(await page.locator(`.cc-content > .cc-pane[data-pane="${pane}"]`).isVisible(),`${pane} content available`);
        }
      }
    });
    await check('stacked transaction cells do not overlap and category/location remain editable', async () => {
      await page.keyboard.press('Escape');
      for (const width of [390,768,1000]) {
        await page.setViewportSize({width,height:1000});
        if(width<=900) await page.waitForFunction(() => document.querySelector('.silo-sidebar').getBoundingClientRect().right<=1);
        const cells=await page.locator('#tblCoding tbody tr.txn-row').first().evaluate(row =>
          [...row.querySelectorAll('.txn-merchant,.txn-treatment,.txn-category,.txn-location,.txn-entity')]
            .map(n=>({name:n.className,...n.getBoundingClientRect().toJSON()})));
        r.eq(cells.length,5,'all coding fields are still rendered');
        for(const [i,a] of cells.entries()) for(const b of cells.slice(i+1)) {
          const overlap=Math.min(a.right,b.right)-Math.max(a.left,b.left)>1
            && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1;
          r.truthy(!overlap,`${width}px: ${a.name} overlaps ${b.name}`);
        }
      }
      await page.setViewportSize({width:390,height:1000});
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.querySelector('.silo-sidebar').getBoundingClientRect().right<=1);
      const row=page.locator('#tblCoding tbody tr.txn-row').first();
      const writes=()=>page.evaluate(()=>window.__QUERIES__.filter(q=>['insert','update','upsert','delete'].includes(q._op)).length);
      const before=await writes();
      for(const [field,option] of [['account','Lease & Rent'],['location','HQ']]) {
        const button=row.locator(`[data-edit="${field}"]`),label=await button.innerText();
        await button.click();
        const editor=row.locator(`select[data-field="${field}"]`);
        await editor.waitFor({state:'visible'});
        r.truthy((await editor.locator('option').allTextContents()).includes(option),`${field} choices available`);
        await page.locator('#codeTitle').click();
        r.eq(await row.locator(`[data-edit="${field}"]`).innerText(),label,'opening and leaving preserves the existing value');
      }
      r.eq(await writes(),before,'inspecting fields makes no financial write');
    });
    await check('desktop and phone captures show unobscured working transactions', async () => {
      fs.mkdirSync('/tmp/accounting-qa', {recursive:true});
      if (await page.locator('#codeFilterPanel').isVisible()) await page.click('#btnFilterToggle');
      for (const theme of ['light','dark']) for (const width of [1440,390]) {
        await page.evaluate(t => document.documentElement.dataset.theme=t,theme);
        await page.setViewportSize({width,height:1000});
        await page.keyboard.press('Escape');
        if(width <= 900) await page.waitForFunction(() => document.querySelector('.silo-sidebar').getBoundingClientRect().right <= 1);
        await page.locator('#codeFilterSegments').scrollIntoViewIfNeeded();
        await page.waitForFunction(() => {
          const n=document.querySelector('#codeFilterSegments button[aria-pressed="true"]')||document.querySelector('#codeFilterSegments button');
          if(!n) return false;
          const r=n.getBoundingClientRect();
          const x=r.left+r.width/2,y=r.top+r.height/2;
          return x>0&&x<innerWidth&&y>0&&y<innerHeight&&n.contains(document.elementFromPoint(x,y));
        });
        r.truthy(await page.locator('#tblCoding tbody tr').count()>0,'transaction rows remain available');
        await page.screenshot({path:`/tmp/accounting-qa/transactions-${theme}-${width}.png`,fullPage:true});
        // Scroll the real app pane to a working row, rather than capture only navigation.
        await page.locator('#tblCoding tbody tr').first().scrollIntoViewIfNeeded();
        await page.waitForFunction(() => {
          const n=document.querySelector('#tblCoding tbody tr'),r=n.getBoundingClientRect();
          const x=Math.min(innerWidth-16,Math.max(16,r.left+32)),y=r.top+r.height/2;
          return y>0&&y<innerHeight&&n.contains(document.elementFromPoint(x,y));
        });
        await page.screenshot({path:`/tmp/accounting-qa/transactions-${theme}-${width}-rows.png`,fullPage:true});
      }
    });

  } catch (err) {
    r.test('suite ran to completion', () => { throw err; });
  } finally {
    if (page) await page.close();
    await suite.close();
  }

  process.exit(r.summary().fail ? 1 : 0);
})();
