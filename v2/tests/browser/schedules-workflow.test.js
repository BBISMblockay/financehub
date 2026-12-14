/* The Schedules page — the prepaid workflow.
 *
 * ONE BUG IS THE REASON THIS SUITE EXISTS, and it is the same shape as the
 * inventory one this directory was built for: a value that was a DATE
 * CALCULATION got read as a FACT, and was then presented with confidence.
 *
 * schedule_item_balances_v.recognized_to_date counts periods whose month has
 * ended. It says nothing about whether an entry was ever made. The page showed
 * it in a column headed "Due to date" next to a "Remaining" computed the same
 * way, so a schedule that had never posted a single month read as 92%
 * recognised. Measured on production 2026-12-14: one schedule showed $27,500
 * recognised against $7,500 actually in QuickBooks, and seven missing months
 * had been invisible since the schedule was created in August.
 *
 * So the load-bearing assertion here is that "behind" is measured against the
 * credits QuickBooks actually holds, and that a month SILO cannot prove was
 * posted is never silently treated as done — nor, in the other direction, is a
 * month whose evidence is awkward to read treated as missing and posted twice.
 */
/* Mutations — each one re-introduces a fault this page was built to remove.
 * Run with SCHEDULES_MUTATION=<name>; the suite must FAIL for each.
 *
 *   datedriven     behind is read from the view's date figure again
 *   strictmonth    the month parser stops tolerating `2026-010`
 *   nodatefallback a credit with no month in its text settles nothing
 *   onebigentry    the catch-up posts one entry instead of one per month
 *   postunmapped   a schedule with no expense account offers a post button
 *   repostposted   an already-posted month is built again
 *   owedwithoutledger  months are offered although the ledger is unreadable
 *   dropunmatched  credits matching no schedule are silently dropped
 *   creditsaspayments  amortization credits are offered as payments to schedule
 *   sumasbalance   the balance is the lines read back, ignoring what came before
 *   silentcarry    the headline counts carried-in money its own caption denies
 */
'use strict';

const { createReporter } = require('../lib/assert');
const { startSuite } = require('../lib/harness');

const JS = '/schedules.js';
const MUTATIONS = {
  datedriven: [JS,
    '      i.owedAmount = i.owed.reduce((n, p) => n + p.amount, 0);',
    '      i.owedAmount = Number(i.recognized_to_date || 0);'],
  strictmonth: [JS,
    "    const m = s.match(/(\\d{4})-0*(\\d{1,2})\\s*$/);",
    "    const m = s.match(/(\\d{4})-(\\d{2})$/);"],
  nodatefallback: [JS,
    '          || monthOf(c.date);',
    '          || null;'],
  onebigentry: [JS,
    "      .eq('period_start', `${monthStr}-01`)",
    "      .neq('period_start', '1900-01-01')"],
  postunmapped: [JS,
    '      const blocked = !i.qbo_expense_account_id;',
    '      const blocked = false;'],
  repostposted: [JS,
    "    if (existing?.length && existing[0].status === 'posted') {",
    '    if (false) {'],
  owedwithoutledger: [JS,
    '        i.owed = [];\n        i.owedAmount = 0;',
    '        i.owedAmount = i.owed.reduce((n, p) => n + p.amount, 0);'],
  creditsaspayments: [JS,
    '      .filter(isPayment)\n      .filter((x) => !stampedIds.has(x.qbo_txn_id)',
    '      .filter((x) => !stampedIds.has(x.qbo_txn_id)'],
  sumasbalance: [JS,
    '      ledgerBalance = stated == null ? lines : stated;\n      openingBalance = stated == null ? 0 : stated - lines;',
    '      ledgerBalance = lines;\n      openingBalance = 0;'],
  silentcarry: [JS,
    "      ? plural(unscheduled.length, 'payment') + (carried ? ' + carried in' : '')",
    "      ? plural(unscheduled.length, 'payment')"],
  dropunmatched: [JS,
    '    postedUnattributed = credits',
    '    postedUnattributed = 0 * 0 + [] .length; const _unused = credits'],
};
const MUT = process.env.SCHEDULES_MUTATION || '';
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

const r = createReporter('schedules-workflow');

const PREPAID = '290';
const EXPENSE = '163';

// Eleven months of service have ended; three of them reached QuickBooks.
// A date-driven page calls this 92% done. It is 27% done.
const BEHIND_ITEM = 'item-behind';
const CLEAN_ITEM = 'item-clean';
const UNMAPPED_ITEM = 'item-unmapped';

const periods = (itemId, months, amount) => months.map((m, idx) => ({
  schedule_item_id: itemId,
  company_entity_id: 'test-company',
  schedule_type: 'prepaid',
  period_start: `${m}-01`,
  period_end: `${m}-28`,
  period_no: idx + 1,
  period_amount: amount,
  status: 'active',
  qbo_account_id: PREPAID,
  qbo_expense_account_id: itemId === UNMAPPED_ITEM ? null : EXPENSE,
}));

const credit = (date, label, monthText, amount) => ({
  company_entity_id: 'test-company',
  qbo_account_id: PREPAID,
  qbo_account_name: 'Prepaid',
  entry_date: date,
  transaction_ref: `c-${date}-${label.slice(0, 4)}`,
  transaction_type: 'Journal Entry',
  counterparty: null,
  memo: `${label} — ${monthText}`,
  description: `${label} — ${monthText}`,
  document_number: 'SILO-AMORT',
  signed_amount: -amount,
});

const FIXTURES = () => ({
  profiles: [{ id: 'u-1', email: 'brett@example.com', role: 'admin' }],
  quickbooks_accounts: [
    { qbo_account_id: PREPAID, name: 'Prepaid', fully_qualified_name: 'Prepaid', account_type: 'Other Current Asset', is_active: true },
    { qbo_account_id: '999', name: 'Other asset', fully_qualified_name: 'Other asset', account_type: 'Other Asset', is_active: true },
    { qbo_account_id: EXPENSE, name: 'Licensing expense', fully_qualified_name: 'Licensing expense', account_type: 'Expense', is_active: true },
  ],
  schedule_items: [
    { id: BEHIND_ITEM, company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_expense_account_id: EXPENSE, qbo_expense_account_name: 'Licensing expense', vendor_name: 'Licensor A', label: 'Guarantee A' },
    { id: CLEAN_ITEM, company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_expense_account_id: EXPENSE, qbo_expense_account_name: 'Licensing expense', vendor_name: 'Licensor B', label: 'Guarantee B' },
    { id: UNMAPPED_ITEM, company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_expense_account_id: null, qbo_expense_account_name: null, vendor_name: null, label: 'Guarantee C' },
    { id: 'item-late', company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_expense_account_id: EXPENSE, qbo_expense_account_name: 'Licensing expense', vendor_name: null, label: 'Guarantee D' },
    { id: 'item-nomonth', company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_expense_account_id: EXPENSE, qbo_expense_account_name: 'Licensing expense', vendor_name: null, label: 'Guarantee E' },
  ],
  schedule_item_balances_v: [
    // recognized_to_date / remaining_balance are the DATE figures. The page
    // must not present either as posted.
    { schedule_item_id: BEHIND_ITEM, company_entity_id: 'test-company', qbo_account_id: PREPAID, label: 'Guarantee A', schedule_type: 'prepaid', total_amount: 30000, recognized_to_date: 27500, remaining_balance: 2500, service_start: '2026-01-01', service_end: '2026-12-31', months: 12, periods_elapsed: 11 },
    { schedule_item_id: CLEAN_ITEM, company_entity_id: 'test-company', qbo_account_id: PREPAID, label: 'Guarantee B', schedule_type: 'prepaid', total_amount: 6000, recognized_to_date: 4000, remaining_balance: 2000, service_start: '2026-09-01', service_end: '2027-02-28', months: 6, periods_elapsed: 2 },
    { schedule_item_id: UNMAPPED_ITEM, company_entity_id: 'test-company', qbo_account_id: PREPAID, label: 'Guarantee C', schedule_type: 'prepaid', total_amount: 12000, recognized_to_date: 2000, remaining_balance: 10000, service_start: '2026-10-01', service_end: '2027-09-30', months: 12, periods_elapsed: 2 },
    { schedule_item_id: 'item-late', company_entity_id: 'test-company', qbo_account_id: PREPAID, label: 'Guarantee D', schedule_type: 'prepaid', total_amount: 4000, recognized_to_date: 500, remaining_balance: 3500, service_start: '2026-11-01', service_end: '2027-02-28', months: 4, periods_elapsed: 1 },
    { schedule_item_id: 'item-nomonth', company_entity_id: 'test-company', qbo_account_id: PREPAID, label: 'Guarantee E', schedule_type: 'prepaid', total_amount: 4000, recognized_to_date: 500, remaining_balance: 3500, service_start: '2026-11-01', service_end: '2027-02-28', months: 4, periods_elapsed: 1 },
  ],
  schedule_item_amortization_v: [
    ...periods(BEHIND_ITEM, ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'], 2500),
    ...periods(CLEAN_ITEM, ['2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02'], 1000),
    ...periods(UNMAPPED_ITEM, ['2026-10', '2026-11'], 1000),
    ...periods('item-late', ['2026-11', '2026-12', '2027-01', '2027-02'], 1000),
    ...periods('item-nomonth', ['2026-11', '2026-12', '2027-01', '2027-02'], 1000),
  ],
  schedule_item_transactions: [
    { company_entity_id: 'test-company', schedule_item_id: BEHIND_ITEM, qbo_txn_id: 'pay-a' },
    { company_entity_id: 'test-company', schedule_item_id: CLEAN_ITEM, qbo_txn_id: 'pay-b' },
  ],
  schedule_excluded_transactions: [],
  silo_books_ledger_v: [
    // The payments themselves.
    { company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_account_name: 'Prepaid', entry_date: '2026-01-13', transaction_ref: 'pay-a', transaction_type: 'Expense', counterparty: 'Licensor A', memo: 'wire', description: 'wire', document_number: null, signed_amount: 30000 },
    { company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_account_name: 'Prepaid', entry_date: '2026-09-02', transaction_ref: 'pay-b', transaction_type: 'Expense', counterparty: 'Licensor B', memo: 'wire', description: 'wire', document_number: null, signed_amount: 6000 },
    // Never scheduled.
    { company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_account_name: 'Prepaid', entry_date: '2026-03-31', transaction_ref: 'pay-unsched', transaction_type: 'Journal Entry', counterparty: null, memo: 'BILL.COM* BIG LICENSOR', description: 'BILL.COM* BIG LICENSOR', document_number: 'journal', signed_amount: 196440.06 },
    // Its own memo says it is an accrual waiting to be reversed.
    { company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_account_name: 'Prepaid', entry_date: '2026-08-31', transaction_ref: 'pay-accrual', transaction_type: 'Journal Entry', counterparty: null, memo: 'prepay, accrue into September', description: 'prepay, accrue into September', document_number: 'SILO-X', signed_amount: 71546 },
    // Guarantee A: three months posted, of eleven ended. The October one is
    // written `2026-010` -- a real zero-padding slip seen in production. If the
    // month cannot be read it reads as never posted and gets posted twice.
    credit('2026-08-31', 'Guarantee A', '2026-08', 2500),
    credit('2026-09-30', 'Guarantee A', '2026-09', 2500),
    credit('2026-10-31', 'Guarantee A', '2026-010', 2500),
    // Guarantee B: both ended months posted, so it is not behind.
    credit('2026-09-30', 'Guarantee B', '2026-09', 1000),
    credit('2026-10-31', 'Guarantee B', '2026-10', 1000),
    credit('2026-11-30', 'Guarantee B', '2026-11', 1000),
    // Guarantee D: November was caught up LATE, so the entry is dated in
    // December while its text says November -- and the text is written
    // `2026-011`. The date is the wrong answer here; only the text is right.
    credit('2026-12-03', 'Guarantee D', '2026-011', 1000),
    // Guarantee E: the line carries no month at all, so the month it is dated
    // in is the only evidence there is. Amortization is always dated to a
    // month end, which is what makes that a safe fallback -- and reading it as
    // "no month, so never posted" would post November twice.
    { company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_account_name: 'Prepaid', entry_date: '2026-11-30', transaction_ref: 'c-nomonth', transaction_type: 'Journal Entry', counterparty: null, memo: 'Guarantee E', description: 'Guarantee E', document_number: 'SILO-AMORT', signed_amount: -1000 },
    // A credit belonging to no schedule on this account.
    { company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_account_name: 'Prepaid', entry_date: '2026-03-31', transaction_ref: 'c-alloc', transaction_type: 'Journal Entry', counterparty: null, memo: 'Allocate BillPay charge', description: 'Allocate BillPay charge', document_number: 'BPALLOC', signed_amount: -5536.21 },
  ],
  // QuickBooks' own statement of where the account stands. It is LARGER than
  // the lines read back, because the account existed before the months SILO
  // mirrors -- which is the case the page has to get right.
  quickbooks_ledger_mirror_periods: [{ id: 'per-1', company_entity_id: 'test-company', period_start: '2026-11-01', period_end: '2026-11-30' }],
  quickbooks_ledger_mirror_balances: [{ id: 1, company_entity_id: 'test-company', period_id: 'per-1', qbo_account_id: PREPAID, account_name: 'Prepaid', ending: 385949.85, activity: 0, quickbooks_ledger_mirror_periods: { period_start: '2026-11-01' } }],
  journal_adjustments: [],
  journal_adjustment_lines: [],
  quickbooks_report_runs: [],
  payment_requests: [],
  company_settings: [{ company_entity_id: 'test-company', business_timezone: 'America/Los_Angeles' }],
});

const text = (page, sel) => page.$eval(sel, (n) => n.textContent.trim());

(async () => {
  const suite = await startSuite({ transform });
  async function check(name, fn) {
    try { await fn(); r.ok(name, true); }
    catch (err) { r.ok(name, false, err && err.message ? err.message : String(err)); }
  }
  try {
    let page;
    try {
      page = await suite.open('/v2/schedules.html', FIXTURES(), {
        ready: () => !!document.querySelector('#tblUnscheduled thead'),
        rpc: { can_manage_journal_entries: () => true, silo_business_today: () => '2026-12-14' },
      });
      r.ok('Schedules opens with no account or date to choose', true);
    } catch (err) {
      r.ok('Schedules opens with no account or date to choose', false, err.message.split('\n')[0]);
    }

    if (page) {
      // --- the load-bearing one -------------------------------------------
      await check('behind counts months QuickBooks holds, not months that ended', async () => {
        const state = await page.evaluate(() => {
          const s = window.__siloSchedules._state();
          const i = s.items.find((x) => x.label === 'Guarantee A');
          return { owed: i.owed.map((p) => p.month), owedAmount: i.owedAmount, posted: i.postedAmount, dateFigure: i.recognized_to_date };
        });
        // The view says 27,500 recognised. Three months are in QuickBooks.
        r.eq(state.dateFigure, 27500);
        r.eq(state.posted, 7500);
        r.eq(state.owedAmount, 20000);
        r.eq(state.owed.join(','), '2026-01,2026-02,2026-03,2026-04,2026-05,2026-06,2026-07,2026-11');
      });

      await check('a month whose evidence is written 2026-010 counts as posted', async () => {
        const owed = await page.evaluate(() => window.__siloSchedules._state()
          .items.find((x) => x.label === 'Guarantee A').owed.map((p) => p.month));
        if (owed.includes('2026-10')) {
          throw new Error('October was offered for posting although QuickBooks holds it');
        }
      });

      await check('a schedule whose ended months are all posted is not behind', async () => {
        const i = await page.evaluate(() => window.__siloSchedules._state()
          .items.find((x) => x.label === 'Guarantee B'));
        r.eq(i.owed.length, 0);
        r.eq(i.postedAmount, 3000);
      });

      await check('the behind table names the owed months as ranges', async () => {
        const row = await text(page, '#tblBehind tbody tr');
        if (!/Jan 2026 – Jul 2026/.test(row)) throw new Error('consecutive months not collapsed: ' + row);
        if (!/Nov 2026/.test(row)) throw new Error('November missing from owed months: ' + row);
      });

      await check('months behind is a count of months and of money', async () => {
        // Guarantee A owes 8 months at 2,500; Guarantee C owes 2 at 1,000.
        r.eq(await text(page, '#kpiBehindValue'), '$22,000');
        const sub = await text(page, '#kpiBehindSub');
        if (!/10 months/.test(sub)) throw new Error('month count wrong: ' + sub);
        if (!/2 schedules/.test(sub)) throw new Error('schedule count wrong: ' + sub);
      });

      // --- unscheduled payments --------------------------------------------
      await check('payments with no schedule are the top of the page', async () => {
        const rows = await page.$$eval('#tblUnscheduled tbody tr', (ns) => ns.map((n) => n.textContent));
        if (!rows.some((t) => /BIG LICENSOR/.test(t))) throw new Error('unscheduled payment missing');
        if (rows.some((t) => /Licensor A/.test(t) && /30,000/.test(t))) {
          throw new Error('a payment already on a schedule was listed as unscheduled');
        }
      });

      await check('a credit that settles a schedule is not offered as a payment', async () => {
        const rows = await page.$$eval('#tblUnscheduled tbody tr', (ns) => ns.map((n) => n.textContent));
        const credits = rows.filter((t) => /Guarantee [A-E] — 2026/.test(t));
        if (credits.length) {
          throw new Error(credits.length + ' amortization credits were listed as payments to schedule');
        }
        if (rows.some((t) => /-\$/.test(t))) throw new Error('a credit is listed as a payment');
      });

      await check('what the mirrored months do not explain is carried in, not lost', async () => {
        const line = await text(page, '#tieLine');
        // QuickBooks says 385,949.85; the lines read back explain 285,949.85.
        if (!/\$385,949\.85/.test(line)) throw new Error('the stated balance is not shown: ' + line);
        if (!/ties to QuickBooks/.test(line)) throw new Error('the account did not tie: ' + line);
        const foot = await page.$eval('#unschedFoot', (n) => n.textContent);
        if (!/\$100,000\.00/.test(foot)) throw new Error('carried-in balance missing: ' + foot);
      });

      await check('the unscheduled headline and its caption describe the same money', async () => {
        const sub = await text(page, '#kpiUnschedSub');
        // 267,986.06 of payments + 100,000 carried in. A caption of "2
        // payments" under 367,986 sends someone hunting for a third.
        if (!/2 payments/.test(sub)) throw new Error('payment count missing: ' + sub);
        if (!/carried in/.test(sub)) throw new Error('carried-in money is in the figure but not the caption: ' + sub);
      });

      await check('a memo that says accrual offers a reversal, not a schedule', async () => {
        const row = await page.$$eval('#tblUnscheduled tbody tr', (ns) =>
          ns.map((n) => n.outerHTML).find((h) => /accrue into September/.test(h)));
        if (!/data-reverse=/.test(row)) throw new Error('no reversal offered on an accrual line');
        if (/data-one=/.test(row)) throw new Error('an accrual line offered "set up schedule"');
      });

      await check('a month caught up late is read from its text, not its date', async () => {
        const i = await page.evaluate(() => window.__siloSchedules._state()
          .items.find((x) => x.label === 'Guarantee D'));
        if (i.owed.some((p) => p.month === '2026-11')) {
          throw new Error('November was offered although a December-dated entry settled it');
        }
        r.eq(i.owed.length, 0);
      });

      await check('a credit with no month in its text settles the month it is dated in', async () => {
        const i = await page.evaluate(() => window.__siloSchedules._state()
          .items.find((x) => x.label === 'Guarantee E'));
        r.eq(i.owed.length, 0);
        r.eq(i.postedAmount, 1000);
      });

      await check('a credit matching no schedule is counted, not dropped', async () => {
        const un = await page.evaluate(() => window.__siloSchedules._state().postedUnattributed);
        r.eq(Number(un.toFixed(2)), 5536.21);
      });

      // --- posting ----------------------------------------------------------
      await check('a schedule with no expense account cannot be posted', async () => {
        const html = await page.$eval('#tblBehind', (n) => n.innerHTML);
        const rows = html.split('<tr').filter((h) => /Guarantee C/.test(h));
        if (!rows.length) throw new Error('the unmapped schedule is not shown as behind');
        if (!/data-map=/.test(rows[0])) throw new Error('no "pick expense account" offered');
        if (/data-post=/.test(rows[0])) throw new Error('a schedule with no expense account offered a post button');
      });

      await check('post-all is withheld while any behind schedule cannot post', async () => {
        const has = await page.evaluate(() => !!document.getElementById('btnPostAll'));
        if (has) throw new Error('post-all offered although a schedule has no expense account');
      });

      await check('posting a catch-up opens one entry per month, dated to its month end', async () => {
        await page.evaluate(() => {
          window.__JE_OPENS__ = [];
          const real = window.SiloJE.open;
          window.SiloJE.open = (o) => { window.__JE_OPENS__.push(o); };
          window.SiloJE.__real = real;
        });
        await page.click('#tblBehind [data-post="' + BEHIND_ITEM + '"]');
        await page.waitForFunction(() => (window.__JE_OPENS__ || []).length > 0);
        const first = await page.evaluate(() => window.__JE_OPENS__[0]);
        r.eq(first.prefill.entryDate, '2026-01-31');
        r.eq(first.context, 'schedules:prepaid:2026-01');
        // One month at a time, so each month's own expense lands in that month.
        const months = new Set(first.prefill.lines.map((l) => l.description.split('—').pop().trim()));
        r.eq(months.size, 1);
      });

      await check('the composer says which month of how many', async () => {
        const s = await text(page, '#status');
        if (!/Jan 2026/.test(s)) throw new Error('month not named: ' + s);
        if (!/1 of 8/.test(s)) throw new Error('position in the queue not shown: ' + s);
      });

      await check('a month already posted is skipped, not built again', async () => {
        await page.evaluate(() => { window.__JE_OPENS__ = []; });
        await page.evaluate(() => {
          window.__FIXTURE_TABLES__.journal_adjustments = [
            { id: 'ja-1', company_entity_id: 'test-company', source_context: 'schedules:prepaid:2026-01', status: 'posted' },
          ];
        });
        await page.click('#tblBehind [data-post="' + BEHIND_ITEM + '"]');
        await page.waitForFunction(() => (window.__JE_OPENS__ || []).length > 0);
        const ctx = await page.evaluate(() => window.__JE_OPENS__.map((o) => o.context));
        if (ctx.includes('schedules:prepaid:2026-01')) {
          throw new Error('a month already posted was built again');
        }
        r.eq(ctx[0], 'schedules:prepaid:2026-02');
      });

      // --- the page no longer explains itself ------------------------------
      await check('no how-it-works copy and no fetch step', async () => {
        const body = await page.$eval('body', (n) => n.innerHTML);
        if (/How this entry works/i.test(body)) throw new Error('explanatory copy still on the page');
        if (/Fetch transactions/i.test(body)) throw new Error('the fetch step is still there');
        if (/Choose an account and period/i.test(body)) throw new Error('the query step is still there');
      });

      await check('the tie-out is one line, not five tiles', async () => {
        const line = await text(page, '#tieLine');
        if (!/Prepaid/.test(line)) throw new Error('account not named: ' + line);
        if (!/ties to QuickBooks|unaccounted/.test(line)) throw new Error('no verdict: ' + line);
        const tiles = await page.$$eval('.bcn-kpi', (ns) => ns.length);
        r.eq(tiles, 3);
      });
    }

    // --- a workspace with nothing set up ------------------------------------
    await check('a workspace with no schedules shows no Behind section', async () => {
      const f = FIXTURES();
      f.schedule_items = [];
      f.schedule_item_balances_v = [];
      f.schedule_item_amortization_v = [];
      f.schedule_item_transactions = [];
      const p2 = await suite.open('/v2/schedules.html', f, {
        ready: () => !!document.querySelector('#tblUnscheduled thead'),
        rpc: { can_manage_journal_entries: () => true },
      });
      r.eq(await p2.$eval('#secBehind', (n) => n.hidden), true);
      r.eq(await p2.$eval('#kpiBehindValue', (n) => n.textContent.trim()), '$0');
      await p2.close();
    });

    // --- the ledger cannot be read ------------------------------------------
    await check('an unreadable ledger offers nothing for posting', async () => {
      const p3 = await suite.open('/v2/schedules.html', FIXTURES(), {
        ready: () => !!document.querySelector('#status:not([hidden])'),
        broken: ['silo_books_ledger_v'],
        rpc: { can_manage_journal_entries: () => true },
      });
      const owed = await p3.evaluate(() => window.__siloSchedules._state()
        .items.reduce((n, i) => n + (i.owed ? i.owed.length : 0), 0));
      r.eq(owed, 0);
      const s = await p3.$eval('#status', (n) => n.textContent);
      if (!/could not be read/i.test(s)) throw new Error('the page did not say the ledger was unreadable: ' + s);
      await p3.close();
    });
  } finally {
    await suite.close();
  }
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
