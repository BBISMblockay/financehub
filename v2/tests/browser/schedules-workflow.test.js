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
 *   newestonly     the double-post guard reads only the newest row for a month
 *   postedskips    a month that is posted but still owed is skipped for ever
 *   otherschedules the month builds every prepaid schedule, not the owed ones
 *   nopaging       the ledger read is not paged, so credits are truncated away
 *   hollowtie      a tie verdict is printed where it is true by construction
 *   labelprefix    one label claims a longer label's credits
 *   aggregateperitem  an account-wide figure is printed as each schedule's own
 *   deferredbehind a non-prepaid schedule is offered a post button
 *   lateractivity  the carried-in figure subtracts activity after the balance
 *   emptyisnotposted  an empty read-back is read as proof nothing was posted
 *   catchupref     a catch-up entry is staged under a ref naming no period
 *   looselabel     a label claims a longer label's credit by its dash alone
 *   blindposted    a failed posted-month check is read as "nothing posted"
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
    '    const posted = forMonth.some((e) => e.status === \'posted\');',
    '    const posted = false;'],
  newestonly: [JS,
    '    const posted = forMonth.some((e) => e.status === \'posted\');',
    "    const posted = forMonth.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0]?.status === 'posted';"],
  postedskips: [JS,
    '      if (!owing.length) {',
    '      if (true) {'],
  otherschedules: [JS,
    "      .in('schedule_item_id', [...wanted])",
    "      .neq('schedule_item_id', '')"],
  nopaging: [JS,
    '        .range(from, from + PAGE - 1);',
    '        .range(0, 1);'],
  hollowtie: [JS,
    "    if (ledgerSource === 'mirror') {",
    '    if (false) {'],
  labelprefix: [JS,
    "    return rest === '' || /^[—–-]\\s*\\d{4}-\\d{1,3}$/.test(rest);",
    '    return true;'],
  looselabel: [JS,
    "    return rest === '' || /^[—–-]\\s*\\d{4}-\\d{1,3}$/.test(rest);",
    "    return rest === '' || /^[—–-]/.test(rest);"],
  blindposted: [JS,
    '    if (existingErr) {',
    '    if (false && existingErr) {'],
  aggregateperitem: [JS,
    '        i.postedAmount = null;',
    '        i.postedAmount = agg == null ? 0 : agg;'],
  deferredbehind: [JS,
    "      const owed = i.schedule_type === 'prepaid'\n        ? due.filter((p) => !settled.has(monthOf(p.period_start)))\n        : [];",
    '      const owed = due.filter((p) => !settled.has(monthOf(p.period_start)));'],
  owedwithoutledger: [JS,
    '        i.owed = [];\n        i.owedAmount = 0;',
    '        i.owedAmount = i.owed.reduce((n, p) => n + p.amount, 0);'],
  creditsaspayments: [JS,
    '      .filter(isPayment)\n      .filter((x) => !stampedIds.has(x.qbo_txn_id)',
    '      .filter((x) => !stampedIds.has(x.qbo_txn_id)'],
  sumasbalance: [JS,
    '        ledgerBalance = stated.ending + since;',
    '        ledgerBalance = lines;'],
  lateractivity: [JS,
    '        const upTo = stated.asOf',
    '        const upTo = false && stated.asOf'],
  silentcarry: [JS,
    "      ? plural(unscheduled.length, 'payment') + (carried ? ' + carried in' : '')",
    "      ? plural(unscheduled.length, 'payment')"],
  emptyisnotposted: [JS,
    '      } else if (mirror) {',
    '      } else if (false) {'],
  catchupref: [JS,
    '      accountingSourceRef: monthStr || null,',
    "      accountingSourceRef: context?.split(':').at(-1) || null,"],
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

const LABELS = {
  'item-behind': 'Guarantee A',
  'item-clean': 'Guarantee B',
  'item-unmapped': 'Guarantee C',
  'item-late': 'Guarantee D',
  'item-nomonth': 'Guarantee E',
};

const periods = (itemId, months, amount) => months.map((m, idx) => ({
  schedule_item_id: itemId,
  company_entity_id: 'test-company',
  label: LABELS[itemId] || itemId,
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
  quickbooks_ledger_mirror_balances: [{ id: 1, company_entity_id: 'test-company', period_id: 'per-1', qbo_account_id: PREPAID, account_name: 'Prepaid', ending: 385949.85, activity: 0, quickbooks_ledger_mirror_periods: { period_start: '2026-11-01', period_end: '2026-11-30', read_through: '2026-11-30' } }],
  journal_adjustments: [],
  journal_adjustment_lines: [],
  quickbooks_report_runs: [],
  payment_requests: [],
  company_settings: [{ company_entity_id: 'test-company', business_timezone: 'America/Los_Angeles' }],
});

const text = (page, sel) => page.$eval(sel, (n) => n.textContent.trim());

/** Catch-up lives on the Behind lane; the default tab is To schedule when that queue has rows. */
async function showBehindTab(page) {
  await page.click('#tabBehind');
  await page.waitForFunction(() => {
    const sec = document.getElementById('secBehind');
    return sec && !sec.hidden;
  });
}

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
        await showBehindTab(page);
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
        // 385,949.85 was struck at 2026-11-30; the December credit that
        // followed is activity the balance does not include.
        if (!/\$384,949\.85/.test(line)) throw new Error('the balance is not carried forward: ' + line);
        const foot = await page.$eval('#unschedFoot', (n) => n.textContent);
        if (!/Carried in/.test(foot)) throw new Error('carried-in balance missing: ' + foot);
        // Struck at the period's end, so the December credit that followed it
        // is activity the balance never counted and must not be subtracted.
        const st = await page.evaluate(() => {
          const el = document.getElementById('unschedFoot');
          const m = el.textContent.match(/Carried in[^$]*\$([\d,]+\.\d\d)/);
          return m ? Number(m[1].replace(/,/g, '')) : null;
        });
        r.eq(st, 99000);
      });

      await check('no tie verdict is printed where it would be true by construction', async () => {
        // Carried-in is DEFINED as the part of the stated balance the lines do
        // not explain, so "components vs balance" is zero whatever the data
        // says. A verdict here would always read "ties to QuickBooks".
        const line = await text(page, '#tieLine');
        if (/ties to QuickBooks|unaccounted for/.test(line)) {
          throw new Error('a verdict that cannot fail was printed: ' + line);
        }
        if (!/read to 2026-11-30/.test(line)) throw new Error('the balance is not dated: ' + line);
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
        await showBehindTab(page);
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
        await showBehindTab(page);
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

      await check('a month posted before a schedule existed is caught up, not abandoned', async () => {
        // The owed set is per schedule; the month's entry is one entry for the
        // company. A schedule added later with a backdated start owes months
        // whose entry was made before it existed. Skipping on "the month is
        // posted" left those months on the Behind list with no way to clear
        // them, for ever.
        await page.evaluate(() => {
          window.__JE_OPENS__ = [];
          window.__FIXTURE_TABLES__.journal_adjustments = [
            { id: 'ja-1', company_entity_id: 'test-company', source_context: 'schedules:prepaid:2026-01', status: 'posted', created_at: '2026-02-01T00:00:00Z' },
          ];
        });
        await showBehindTab(page);
        await page.click('#tblBehind [data-post="' + BEHIND_ITEM + '"]');
        await page.waitForFunction(() => (window.__JE_OPENS__ || []).length > 0);
        const first = await page.evaluate(() => window.__JE_OPENS__[0]);
        if (first.context === 'schedules:prepaid:2026-01') {
          throw new Error('the catch-up reused the posted entry\u2019s own context');
        }
        r.eq(first.context, 'schedules:prepaid:2026-01:catch-up-1');
        r.eq(first.adjustmentId, null);
        // uq_journal_adjustments_active_source is unique per
        // (company, source, ref) over live entries. A ref of `catch-up-1`
        // names no period and collides with the next month's catch-up, so the
        // second month of a "Post all" could not be staged at all.
        r.eq(first.accountingSourceRef, '2026-01');
        r.eq(first.accountingSource, 'prepaid_amortization');
        // Only the schedule that still owes the month, not every prepaid
        // schedule in the company.
        const labels = [...new Set(first.prefill.lines.map((l) => l.description.split('\u2014')[0].trim()))];
        r.eq(labels, ['Guarantee A']);
        // One month of one schedule: not every period of it, and not every
        // prepaid schedule in the company.
        r.eq(first.prefill.lines.length, 2);
        r.eq(first.prefill.lines.reduce((n, l) => n + l.amount, 0), 5000);
      });

      await check('a staged draft does not hide a month that is already posted', async () => {
        // Ordering by created_at and reading one row returned the LATER draft,
        // so the posted branch was skipped and the month posted a second time.
        await page.evaluate(() => {
          window.__JE_OPENS__ = [];
          window.__FIXTURE_TABLES__.journal_adjustments = [
            { id: 'ja-1', company_entity_id: 'test-company', source_context: 'schedules:prepaid:2026-01', status: 'posted', created_at: '2026-02-01T00:00:00Z' },
            { id: 'ja-2', company_entity_id: 'test-company', source_context: 'schedules:prepaid:2026-01', status: 'draft', created_at: '2026-12-01T00:00:00Z' },
          ];
        });
        await showBehindTab(page);
        await page.click('#tblBehind [data-post="' + BEHIND_ITEM + '"]');
        await page.waitForFunction(() => (window.__JE_OPENS__ || []).length > 0);
        const first = await page.evaluate(() => window.__JE_OPENS__[0]);
        if (first.context === 'schedules:prepaid:2026-01') {
          throw new Error('a posted month was built again under its own context');
        }
        if (first.adjustmentId) throw new Error('the catch-up reopened the staged draft');
      });

      await check('a posted month nothing still owes is skipped', async () => {
        await page.evaluate(() => {
          window.__JE_OPENS__ = [];
          window.__FIXTURE_TABLES__.journal_adjustments = [];
        });
        // Guarantee C owes Oct and Nov but has no expense account, so pressing
        // Guarantee A must never build a month only C owes.
        await showBehindTab(page);
        await page.click('#tblBehind [data-post="' + BEHIND_ITEM + '"]');
        await page.waitForFunction(() => (window.__JE_OPENS__ || []).length > 0);
        const ctx = await page.evaluate(() => window.__JE_OPENS__.map((o) => o.context));
        if (ctx.includes('schedules:prepaid:2026-10')) {
          throw new Error('a month only another schedule owes was built');
        }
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
        if (!/\$384,949\.85/.test(line)) throw new Error('no balance: ' + line);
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
      await p2.click('#tabBehind');
      r.eq(await p2.$$eval('#tblBehind [data-post]', (ns) => ns.length), 0);
      r.eq(await p2.$eval('#kpiBehindValue', (n) => n.textContent.trim()), '$0');
      await p2.close();
    });

    // --- the posted-month check cannot be made ------------------------------
    await check('a failed posted-month check opens nothing', async () => {
      // source_context is free text, so no database constraint stops a month
      // being posted twice. This read is the only guard, and a discarded error
      // read as "nothing posted" -- the one failure mode that doubles an
      // expense in QuickBooks.
      const p8 = await suite.open('/v2/schedules.html', FIXTURES(), {
        ready: () => !!document.querySelector('#tblBehind tbody tr'),
        rpc: { can_manage_journal_entries: () => true },
        broken: ['journal_adjustments'],
      });
      await p8.evaluate(() => {
        window.__JE_OPENS__ = [];
        window.SiloJE = window.SiloJE || {};
        window.SiloJE.open = (o) => { window.__JE_OPENS__.push(o); };
      });
      await showBehindTab(p8);
      await p8.click('#tblBehind [data-post="' + BEHIND_ITEM + '"]');
      await p8.waitForFunction(() => !document.getElementById('status').hidden);
      r.eq(await p8.evaluate(() => (window.__JE_OPENS__ || []).length), 0);
      const st = await p8.$eval('#status', (n) => n.textContent);
      if (!/already been posted could not be checked/i.test(st)) {
        throw new Error('the page did not say the check failed: ' + st);
      }
      await p8.close();
    });

    // --- the read-back holds no line for this account -----------------------
    await check('an empty read-back offers nothing, and states QuickBooks\u2019 balance', async () => {
      // A read-back that covers other months, or lines with no transaction_ref,
      // leaves this account with no readable line. That is not evidence the
      // months were never posted: reading it that way offered every ended month
      // of every schedule against an account holding real money.
      const f = FIXTURES();
      f.silo_books_ledger_v = [];
      const p7 = await suite.open('/v2/schedules.html', f, {
        ready: () => !!document.querySelector('#tblItems tbody'),
        rpc: { can_manage_journal_entries: () => true },
      });
      const owed = await p7.evaluate(() => window.__siloSchedules._state()
        .items.reduce((n, i) => n + (i.owed ? i.owed.length : 0), 0));
      r.eq(owed, 0);
      r.eq(await p7.$$eval('#tblBehind [data-post]', (ns) => ns.length), 0);
      const line = await p7.$eval('#tieLine', (n) => n.textContent);
      if (!/\$385,949\.85/.test(line)) throw new Error('QuickBooks\u2019 balance is not stated: ' + line);
      await p7.close();
    });

    // --- two schedules sharing a month --------------------------------------
    await check('the month built is the pressed schedule\u2019s, not everyone\u2019s', async () => {
      // Another schedule with a period in the same month, already posted.
      // Without the schedule filter its line rides along in the entry and the
      // month is amortized twice.
      const f = FIXTURES();
      f.schedule_items.push({ id: 'item-shares', company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_expense_account_id: EXPENSE, qbo_expense_account_name: 'Licensing expense', vendor_name: null, label: 'Guarantee F' });
      f.schedule_item_balances_v.push({ schedule_item_id: 'item-shares', company_entity_id: 'test-company', qbo_account_id: PREPAID, label: 'Guarantee F', schedule_type: 'prepaid', total_amount: 3000, recognized_to_date: 3000, remaining_balance: 0, service_start: '2026-01-01', service_end: '2026-01-31', months: 1, periods_elapsed: 1 });
      f.schedule_item_amortization_v.push(...periods('item-shares', ['2026-01'], 3000));
      f.silo_books_ledger_v.push(credit('2026-01-31', 'Guarantee F', '2026-01', 3000));
      const p6 = await suite.open('/v2/schedules.html', f, {
        ready: () => !!document.querySelector('#tblBehind tbody tr'),
        rpc: { can_manage_journal_entries: () => true },
      });
      await p6.evaluate(() => {
        window.__JE_OPENS__ = [];
        window.SiloJE = window.SiloJE || {};
        window.SiloJE.open = (o) => { window.__JE_OPENS__.push(o); };
      });
      await showBehindTab(p6);
      await p6.click('#tblBehind [data-post="item-behind"]');
      await p6.waitForFunction(() => (window.__JE_OPENS__ || []).length > 0);
      const lines = await p6.evaluate(() => window.__JE_OPENS__[0].prefill.lines);
      const labels = [...new Set(lines.map((l) => l.description.split('\u2014')[0].trim()))];
      r.eq(labels, ['Guarantee A']);
      r.eq(lines.length, 2);
      await p6.close();
    });

    // --- a schedule whose label is a prefix of another's --------------------
    await check('a schedule does not claim another schedule\u2019s entries by prefix', async () => {
      // "Guarantee A" starts "Guarantee AB". Matching on startsWith alone made
      // every AB amortization settle A's month too, so A read as caught up and
      // its months were never posted.
      const f = FIXTURES();
      f.silo_books_ledger_v.push(
        credit('2026-05-31', 'Guarantee AB', '2026-05', 4000),
        // Not a prefix of the label but of the whole line: the separator is
        // there, so a dash test alone accepts it.
        credit('2026-06-30', 'Guarantee A - Extended', '2026-06', 4000),
      );
      const p4 = await suite.open('/v2/schedules.html', f, {
        ready: () => !!document.querySelector('#tblBehind tbody tr'),
        rpc: { can_manage_journal_entries: () => true },
      });
      const owed = await p4.evaluate(() => window.__siloSchedules._state()
        .items.find((i) => i.schedule_item_id === 'item-behind').owed.map((o) => o.month));
      for (const m of ['2026-05', '2026-06']) {
        if (!owed.includes(m)) throw new Error(m + ' was claimed by another schedule: ' + owed.join(', '));
      }
      await p4.close();
    });

    // --- a schedule this page cannot post -----------------------------------
    await check('a schedule this page cannot post is not offered for posting', async () => {
      // buildAmortLines selects schedule_type 'prepaid'. A deferred-revenue
      // schedule listed as behind got a "Post N months" button that built no
      // lines, emptied the queue and said nothing -- a button that silently
      // does nothing, every press.
      const f = FIXTURES();
      f.schedule_items.push({ id: 'item-deferred', company_entity_id: 'test-company', qbo_account_id: PREPAID, qbo_expense_account_id: EXPENSE, qbo_expense_account_name: 'Licensing expense', vendor_name: null, label: 'Deferred revenue A' });
      f.schedule_item_balances_v.push({ schedule_item_id: 'item-deferred', company_entity_id: 'test-company', qbo_account_id: PREPAID, label: 'Deferred revenue A', schedule_type: 'deferred_revenue', total_amount: 9000, recognized_to_date: 3000, remaining_balance: 6000, service_start: '2026-09-01', service_end: '2027-02-28', months: 6, periods_elapsed: 3 });
      f.schedule_item_amortization_v.push(...periods('item-deferred', ['2026-09', '2026-10', '2026-11'], 1500)
        .map((x) => ({ ...x, schedule_type: 'deferred_revenue' })));
      const p5 = await suite.open('/v2/schedules.html', f, {
        ready: () => !!document.querySelector('#tblBehind tbody tr'),
        rpc: { can_manage_journal_entries: () => true },
      });
      await showBehindTab(p5);
      const rows = await p5.$$eval('#tblBehind tbody tr', (ns) => ns.map((n) => n.textContent));
      if (rows.some((t) => /Deferred revenue A/.test(t))) {
        throw new Error('a schedule this page cannot post was offered for posting');
      }
      // and it is still visible as a schedule, just not as work
      const all = await p5.$eval('#tblItems', (n) => n.textContent);
      if (!/Deferred revenue A/.test(all)) throw new Error('the schedule vanished entirely');
      await p5.close();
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
      // Without the ledger the only posted figure available is the WHOLE
      // ACCOUNT's credits. Printed per row it reads as each schedule's own
      // history -- five schedules each claiming the account's total. Unknown
      // is the honest value and renders as a dash.
      const posted = await p3.$$eval('#tblItems tbody tr', (rows) => rows
        .map((tr) => tr.cells[tr.cells.length - 2].textContent.trim()));
      if (!posted.length) throw new Error('no schedule rows rendered');
      const invented = posted.filter((t) => t !== '\u2014');
      if (invented.length) {
        throw new Error('an account-wide figure was printed per schedule: ' + invented.join(', '));
      }
      await p3.close();
    });
  } finally {
    await suite.close();
  }
  const out = r.summary();
  process.exit(out.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
