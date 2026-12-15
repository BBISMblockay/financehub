/* SILO · Schedules
 *
 * Prepaid and amortization schedules, in the order the work happens:
 *   1. payments sitting in the account with no schedule
 *   2. schedules whose months have not reached QuickBooks
 *   3. the schedules themselves
 *
 * The page loads its own data. It used to open empty behind "choose an account
 * and period" + Fetch transactions, which meant nothing was visible until
 * someone already knew what they were looking for, and a workspace with no
 * stored GeneralLedger run for the account saw an empty page for ever.
 *
 * BEHIND IS MEASURED AGAINST QUICKBOOKS, NOT AGAINST THE CALENDAR.
 * schedule_item_balances_v.recognized_to_date and .remaining_balance are both
 * pure date arithmetic -- periods whose month has ended -- so reading either as
 * "posted" reports months as done that were never entered. That is exactly how
 * seven months of one schedule stayed invisible here. Posted comes from the
 * credits this account actually holds in silo_books_ledger_v, which is
 * QuickBooks' own ledger for every month SILO has read back.
 */
(function () {
  const cfg = window.__SILO_CONFIG__ || {};
  const SUPABASE_URL = cfg.SUPABASE_URL || '';
  const SUPABASE_ANON_KEY = cfg.SUPABASE_ANON_KEY || '';
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    document.querySelector('.silo-main').innerHTML =
      '<div style="padding:48px;text-align:center;font-weight:700">Missing Supabase config</div>';
    return;
  }

  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const FUNCTIONS_URL = SUPABASE_URL.replace('/rest/v1', '') + '/functions/v1';

  let _co = null;
  let txns = [];                 // every ledger row for the chosen account
  let stampedIds = new Set();
  let excludedIds = new Set();
  let excludedInfo = new Map();  // qbo_txn_id -> { reason, note }
  let items = [];                // schedules on this account, with .owed
  let ledgerBalance = null;      // account balance per the ledger source
  let ledgerSource = null;       // 'mirror' | 'report_run' | null
  // Whether there are LINES to judge a month by. A read-back can succeed, state
  // the account's balance, and hold no line for it -- months outside what has
  // been read back, or lines with no transaction_ref. The balance is then worth
  // showing and the lines are not evidence of anything, which are two different
  // questions and were one flag.
  let ledgerEvidence = false;
  let openingBalance = 0;
  let expenseAccountOpts = '';
  let postedUnattributed = null; // credits that matched no schedule label
  let statedAsOf = null;         // the day QuickBooks' stated balance was struck
  let accountPostedAggregate = null;  // account-wide posted credits, when per-schedule is unknown
  let activeLane = 'queue';
  let lanePicked = false;
  let queueFilter = '';

  // A line whose own memo says it was an accrual is not a schedule candidate:
  // it is waiting to be reversed, and offering "set up schedule" on it is how
  // one sits in prepaid for months. These are accounting words, the same kind
  // of vocabulary as the account-type and reason-code lists below -- no
  // company's vendors, accounts or phrasing appear here, and a memo using none
  // of them is simply not flagged.
  const ACCRUAL_WORDS = ['accrue', 'accrual', 'accrued', 'reverse', 'reversal', 'reversing'];

  const el = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => (n < 0 ? '-' : '') + '$'
    + Math.abs(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money0 = (n) => (n < 0 ? '-' : '') + '$'
    + Math.round(Math.abs(Number(n) || 0)).toLocaleString('en-US');
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;

  const RAW_BANK = /^(PREAUTHORIZED|ACH |WIRE |BOB |ORIG CO |CCD |PPD )/i;
  function looksLikeRawBankLine(s) {
    const t = String(s || '').trim();
    if (!t) return true;
    if (RAW_BANK.test(t)) return true;
    if (t.length > 42 && t === t.toUpperCase() && /\d{4,}/.test(t)) return true;
    return false;
  }
  function payTitle(x) {
    const name = String(x.name || '').trim();
    const memo = String(x.memo || x.doc || '').trim();
    if (name && !looksLikeRawBankLine(name)) return name;
    const vendor = memo.match(/(?:PREAUTHORIZED ACH DEBIT|ACH DEBIT|ACH CREDIT)\s+([A-Za-z][^\d]{2,48}?)(?:\s+\d|\s+ACH|\s+X{3,}|$)/i);
    if (vendor) return vendor[1].trim();
    const short = memo.split(/\s{2,}|·/)[0].trim();
    if (short && short.length <= 56 && !looksLikeRawBankLine(short)) return short;
    if (name) return name;
    return x.type || 'Payment';
  }
  function payDetail(x) {
    const memo = String(x.memo || x.doc || '').trim();
    const title = payTitle(x);
    if (!memo || memo === title) return '';
    return memo;
  }

  function setStatus(msg, type = 'info', ms = 0) {
    const s = el('status');
    s.className = `bcn-status bcn-status--${type}`;
    s.textContent = msg; s.hidden = false;
    if (ms) setTimeout(() => { s.hidden = true; }, ms);
  }

  /* ---------------------------------------------------------------- months */

  const monthOf = (isoDate) => String(isoDate || '').slice(0, 7);

  function monthEndDate(monthStr) {
    const [y, m] = monthStr.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  }

  function monthLabel(monthStr) {
    const [y, m] = monthStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, 1))
      .toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }) + ' ' + y;
  }

  // Consecutive months collapse to a range so "Jan - Jul, Nov" reads at a
  // glance instead of eight separate pills.
  function monthRanges(months) {
    const sorted = [...months].sort();
    const out = [];
    for (const m of sorted) {
      const last = out[out.length - 1];
      if (last && nextMonth(last[1]) === m) last[1] = m;
      else out.push([m, m]);
    }
    return out.map(([a, b]) => a === b ? monthLabel(a) : `${monthLabel(a)} – ${monthLabel(b)}`);
  }

  function nextMonth(monthStr) {
    const [y, m] = monthStr.split('-').map(Number);
    return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  }

  // A period counts as owed once its month has ended, in the company's own
  // reckoning: amortising a month that has not finished books an expense
  // before it was incurred.
  // Anchored to the COMPANY's today, the way every other finance page here
  // reads it. On UTC, between late afternoon Pacific and midnight on the last
  // day of a month, the month still running was offered as owed and an entry
  // dated to its month end would have been built before it had ended.
  let businessToday = null;

  function lastEndedMonth() {
    const d = businessToday ? new Date(businessToday + 'T00:00:00Z') : new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1))
      .toISOString().slice(0, 7);  // this month's start; periods BEFORE it have ended
  }

  // The month stamped on an amortization line. Written as `<label> — YYYY-MM`,
  // but a month has reached QuickBooks written `2026-010` (a zero-padding slip
  // in whatever produced it), and a month that cannot be read would be reported
  // as never posted and then posted again. So the month is parsed loosely and
  // the day-zero padding normalised.
  function monthFromDescription(text, label) {
    const s = String(text || '');
    if (label && !s.startsWith(label)) return null;
    const m = s.match(/(\d{4})-0*(\d{1,2})\s*$/);
    if (!m) return null;
    const mm = Number(m[2]);
    if (!(mm >= 1 && mm <= 12)) return null;
    return `${m[1]}-${String(mm).padStart(2, '0')}`;
  }

  /* ----------------------------------------------------------------- loads */

  async function loadAccounts() {
    let q = sb.from('quickbooks_accounts')
      .select('qbo_account_id, name, fully_qualified_name, account_type, account_sub_type')
      .eq('is_active', true)
      .order('fully_qualified_name');
    if (_co?.id) q = q.eq('company_entity_id', _co.id);
    const { data } = await q;

    // Balance sheet accounts only: an amortization schedule against a P&L
    // account would have nothing to tie to.
    const bs = (data || []).filter((a) =>
      /Asset|Liability|Equity|Receivable|Payable|Bank|Credit Card/i.test(a.account_type || ''));

    // Which account to open on is DATA, never a name in code. The account a
    // workspace already keeps schedules on is the one it works in; only a
    // workspace with no schedules at all falls back to the first account.
    let counts = new Map();
    let cq = sb.from('schedule_items').select('qbo_account_id');
    if (_co?.id) cq = cq.eq('company_entity_id', _co.id);
    const { data: sched } = await cq;
    for (const r of (sched || [])) {
      counts.set(r.qbo_account_id, (counts.get(r.qbo_account_id) || 0) + 1);
    }

    const sel = el('account');
    sel.innerHTML = '';
    for (const a of bs) {
      const o = document.createElement('option');
      o.value = a.qbo_account_id;
      o.dataset.name = a.fully_qualified_name || a.name;
      o.dataset.accountType = a.account_type || '';
      const n = counts.get(a.qbo_account_id) || 0;
      o.textContent = (a.fully_qualified_name || a.name) + (n ? ` · ${plural(n, 'schedule')}` : '');
      sel.appendChild(o);
    }
    const busiest = [...counts.entries()]
      .filter(([id]) => bs.some((a) => a.qbo_account_id === id))
      .sort((a, b) => b[1] - a[1])[0];
    if (busiest) sel.value = busiest[0];

    // The recognition side of an amortization entry hits a P&L account, never
    // a balance sheet one -- the opposite filter from the picker above.
    const exp = (data || []).filter((a) =>
      /Expense|Cost of Goods Sold/i.test(a.account_type || ''));
    expenseAccountOpts = exp.map((a) =>
      `<option value="${esc(a.qbo_account_id)}" data-name="${esc(a.fully_qualified_name || a.name)}">`
      + `${esc(a.fully_qualified_name || a.name)}</option>`).join('');

    return bs.length;
  }

  // QuickBooks' own ledger for this account, kept current by the nightly
  // read-back. This is what lets the page load without anyone fetching a
  // report first.
  // PAGED, and the paging is load-bearing rather than tidiness. PostgREST caps
  // a response, and an account's whole life easily passes that cap -- the
  // picker offers Bank and Credit Card accounts too. A truncated read drops
  // credits, dropped credits read as months never posted, and the catch-up
  // then posts months QuickBooks already holds: the exact fault this page was
  // rebuilt to prevent. A short page means the end; anything else keeps going.
  const PAGE = 1000;

  async function loadMirrorLedger(accountId) {
    const rows = [];
    for (let from = 0; ; from += PAGE) {
      let q = sb.from('silo_books_ledger_v')
        .select('entry_date, transaction_ref, transaction_type, counterparty, memo, description, document_number, signed_amount')
        .eq('qbo_account_id', accountId)
        // entry_date alone is NOT unique, and Postgres gives no stable order
        // within a tie. Across a page boundary a tied row can come back twice
        // or not at all -- and a dropped amortization credit reads as a month
        // that never reached QuickBooks, which is the fault paging exists to
        // prevent.
        .order('entry_date')
        .order('transaction_ref')
        .range(from, from + PAGE - 1);
      if (_co?.id) q = q.eq('company_entity_id', _co.id);
      const { data, error } = await q;
      if (error) { console.warn('books ledger read failed', error); return null; }
      if (!data) return from === 0 ? null : rows;
      rows.push(...data);
      if (data.length < PAGE) break;
      // A page that is full every time would spin for ever on a view that
      // ignores range; stop at a size no real account reaches and say so.
      if (rows.length >= 50 * PAGE) {
        console.warn('books ledger read stopped at', rows.length, 'rows');
        return null;
      }
    }
    return rows
      .filter((r) => r.transaction_ref)
      .map((r) => ({
        qbo_txn_id: String(r.transaction_ref),
        date: r.entry_date,
        type: r.transaction_type || '',
        name: r.counterparty || '',
        memo: r.memo || '',
        description: r.description || r.memo || '',
        doc: r.document_number || '',
        amount: Number(r.signed_amount || 0),
      }));
  }

  // QuickBooks' own ending balance for the newest month it has been read for.
  // Returns null when there is none, which is shown as unknown.
  async function loadMirrorBalance(accountId) {
    let q = sb.from('quickbooks_ledger_mirror_balances')
      .select('ending, period_id, quickbooks_ledger_mirror_periods!inner(period_start, period_end, read_through)')
      .eq('qbo_account_id', accountId)
      .order('quickbooks_ledger_mirror_periods(period_start)', { ascending: false })
      .limit(1);
    if (_co?.id) q = q.eq('company_entity_id', _co.id);
    const { data, error } = await q;
    // A failed read and "no balance recorded" are different answers, and the
    // caller falls back to summing the lines, which understates the account.
    // Say which it was.
    if (error) { console.warn('mirror balance read failed', error); return { failed: true }; }
    if (!data?.length) return null;
    // Explicitly nullable. Coercing a NULL to 0 states "$0.00 on the balance
    // sheet" as QuickBooks' own figure and drives carried-in negative.
    if (data[0].ending == null) return null;
    const v = Number(data[0].ending);
    if (!Number.isFinite(v)) return null;
    const per = data[0].quickbooks_ledger_mirror_periods || {};
    // WHEN the balance was struck, not just what it was. Everything after that
    // day is activity the balance does not include, and subtracting it would
    // report a prepayment made since as NEGATIVE money carried in.
    return { ending: v, asOf: per.read_through || per.period_end || null };
  }

  // Fallback for a workspace with no read-back (or a user who cannot read it):
  // the newest stored GeneralLedger run, which is what this page used to be
  // built on.
  async function loadStoredLedger(accountId) {
    let q = sb.from('quickbooks_report_runs')
      .select('raw_response, fetched_at, params')
      .eq('report_name', 'GeneralLedger')
      .eq('status', 'ok')
      .order('fetched_at', { ascending: false })
      .limit(20);
    if (_co?.id) q = q.eq('company_entity_id', _co.id);
    const { data } = await q;
    return (data || []).find((r) => String(r.params?.account) === String(accountId)) || null;
  }

  // QBO nests GL rows one section deep per account. Flatten to data rows and
  // keep the transaction id, which is the only stable identity a memo cannot
  // give us.
  function parseLedger(payload) {
    const out = [];
    let balance = null;
    let opening = 0;
    const walk = (node) => {
      const rows = node?.Rows?.Row ?? node?.Row ?? null;
      if (!Array.isArray(rows)) return;
      for (const r of rows) {
        if (r.ColData) {
          const c = r.ColData;
          const label = c[0]?.value || '';
          const txnId = c[1]?.id || '';
          const amt = Number(String(c[6]?.value ?? '').replace(/[^0-9.-]/g, ''));
          const bal = Number(String(c[7]?.value ?? '').replace(/[^0-9.-]/g, ''));
          if (Number.isFinite(bal)) balance = bal;
          // "Beginning Balance" carries a balance but no transaction. It is
          // part of the ending balance with nothing to schedule against, so it
          // has to be a reconciling line of its own or the account can never tie.
          if (!txnId && /beginning balance/i.test(label) && Number.isFinite(bal)) opening = bal;
          if (txnId) {
            out.push({
              qbo_txn_id: String(txnId),
              date: label,
              type: c[1]?.value || '',
              name: c[3]?.value || '',
              memo: c[4]?.value || '',
              description: c[4]?.value || '',
              doc: c[2]?.value || '',
              amount: Number.isFinite(amt) ? amt : 0,
            });
          }
        }
        if (r.Rows) walk(r);
      }
    };
    walk(payload);
    return { rows: out, balance, opening };
  }

  // Every read on this page that can outgrow one response is paged. PostgREST
  // caps a response whatever the caller asks for, and a truncated read here is
  // silent and wrong in a specific direction: payments already on a schedule
  // come back as "Not on a schedule", and months already posted come back as
  // owed.
  async function readAllPages(build, label) {
    const rows = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await build().range(from, from + PAGE - 1);
      if (error) { console.warn(label + ' read failed', error); return null; }
      if (!data) break;
      rows.push(...data);
      if (data.length < PAGE) break;
      if (rows.length >= 50 * PAGE) {
        console.warn(label + ' read stopped at', rows.length, 'rows');
        return null;
      }
    }
    return rows;
  }

  async function loadStamped() {
    const [st, ex] = await Promise.all([
      readAllPages(() => {
        let q = sb.from('schedule_item_transactions')
          .select('qbo_txn_id, schedule_item_id').order('qbo_txn_id');
        if (_co?.id) q = q.eq('company_entity_id', _co.id);
        return q;
      }, 'scheduled transactions'),
      readAllPages(() => {
        let e = sb.from('schedule_excluded_transactions')
          .select('qbo_txn_id, amount, reason, note').order('qbo_txn_id');
        if (_co?.id) e = e.eq('company_entity_id', _co.id);
        return e;
      }, 'set-aside transactions'),
    ]);
    if (st == null || ex == null) {
      setStatus('Which payments are already on a schedule could not be read, '
        + 'so nothing is offered for scheduling.', 'neg', 10000);
    }
    stampedIds = new Set((st || []).map((r) => String(r.qbo_txn_id)));
    excludedIds = new Set((ex || []).map((r) => String(r.qbo_txn_id)));
    excludedInfo = new Map((ex || []).map((r) => [String(r.qbo_txn_id), r]));
    return st != null && ex != null;
  }

  async function loadItems(accountId) {
    let q = sb.from('schedule_item_balances_v')
      .select('schedule_item_id, label, schedule_type, total_amount, recognized_to_date, remaining_balance, service_start, service_end, months, periods_elapsed')
      .eq('qbo_account_id', accountId);
    if (_co?.id) q = q.eq('company_entity_id', _co.id);
    const { data, error } = await q;
    if (error) { setStatus('Schedule load failed: ' + error.message, 'neg', 8000); return []; }
    const rows = data || [];
    if (!rows.length) return rows;

    // qbo_expense_account_id lives only on schedule_items itself. A second lean
    // query rather than widening the view: the view is read from several places
    // and most callers have no use for the field.
    const { data: exp } = await sb.from('schedule_items')
      .select('id, qbo_expense_account_id, qbo_expense_account_name, vendor_name')
      .in('id', rows.map((i) => i.schedule_item_id));
    const expMap = new Map((exp || []).map((r) => [r.id, r]));
    for (const i of rows) {
      const e = expMap.get(i.schedule_item_id);
      i.qbo_expense_account_id = e?.qbo_expense_account_id || '';
      i.qbo_expense_account_name = e?.qbo_expense_account_name || '';
      i.vendor_name = e?.vendor_name || '';
    }
    return rows;
  }

  // Every period of every schedule on this account, so owed months can be
  // worked out without a query per schedule.
  async function loadPeriods(itemIds) {
    if (!itemIds.length) return new Map();
    const data = await readAllPages(() => {
      let q = sb.from('schedule_item_amortization_v')
        .select('schedule_item_id, period_start, period_end, period_amount, status')
        .in('schedule_item_id', itemIds)
        .order('schedule_item_id')
        .order('period_start');
      if (_co?.id) q = q.eq('company_entity_id', _co.id);
      return q;
    }, 'schedule periods');
    // A short read drops months, and a dropped month is one nothing will ever
    // offer to post. Unreadable is the honest answer.
    if (data == null) return null;
    const byItem = new Map();
    for (const r of (data || [])) {
      if (!byItem.has(r.schedule_item_id)) byItem.set(r.schedule_item_id, []);
      byItem.get(r.schedule_item_id).push(r);
    }
    return byItem;
  }

  // Aggregate fallback for when the account's ledger could not be read: net
  // credits to this account from POSTED schedules:prepaid entries. It cannot
  // say which schedule or which month, so it is only ever used to say the
  // per-schedule answer is unavailable rather than to invent one.
  async function loadPostedAggregate(accountId) {
    let q = sb.from('journal_adjustment_lines')
      .select('posting_type, amount, journal_adjustments!journal_adjustment_lines_adjustment_id_fkey!inner(status, source_context)')
      .eq('qbo_account_id', accountId)
      .eq('journal_adjustments.status', 'posted')
      .like('journal_adjustments.source_context', 'schedules:prepaid:%');
    if (_co?.id) q = q.eq('company_entity_id', _co.id);
    const { data, error } = await q;
    if (error) { console.warn('posted amortization load failed', error); return null; }
    return (data || []).reduce((n, l) =>
      n + (l.posting_type === 'Credit' ? 1 : -1) * Number(l.amount || 0), 0);
  }

  /* ------------------------------------------------------------- behindness */

  // What each schedule still owes, measured against the credits the account
  // actually holds. A credit is attributed to a schedule by the description
  // the amortization builder writes (`<label> — <month>`); its month says which
  // period it settled. Credits that match no schedule are counted separately
  // and surfaced, never silently dropped -- an unattributed credit is the
  // difference between "eight months owed" and "someone already did it".
  // The amortization builder writes `<label> — <month>`, so a line belongs to a
  // schedule when its text is that label followed by the separator or nothing
  // else at all. A longer label that merely starts the same is a different
  // schedule.
  function ownsLine(text, label) {
    const s = String(text || '').trim();
    if (!s.startsWith(label)) return false;
    const rest = s.slice(label.length).trim();
    // The builder's own format and nothing else. Accepting any remainder that
    // begins with a dash let "Guarantee A" claim "Guarantee A - Extended —
    // 2026-05", settling May for a schedule nobody had posted. A credit this
    // does not claim is not lost: it is counted and shown as matching no
    // schedule, which is a question a person can answer.
    return rest === '' || /^[—–-]\s*\d{4}-\d{1,3}$/.test(rest);
  }

  function computeOwed(periods) {
    const cutoff = lastEndedMonth();
    const credits = txns.filter((x) => inflow(x) < 0);
    const claimed = new Set();

    for (const i of items) {
      const label = String(i.label || '').trim();
      // startsWith(label) alone let "Guarantee A" claim every credit belonging
      // to "Guarantee A extension", reporting months as settled that were never
      // posted for it -- and a blank label claimed every credit in the account.
      // The builder writes `<label> — <month>`, so the label has to end where
      // the separator begins.
      const mine = label ? credits.filter((x) =>
        ownsLine(x.description, label) || ownsLine(x.memo, label)) : [];
      const settled = new Set();
      let settledAmount = 0;
      for (const c of mine) {
        claimed.add(c);
        settledAmount += -inflow(c);
        const m = monthFromDescription(c.description, label)
          || monthFromDescription(c.memo, label)
          // No readable month on the line: the month it is dated in is the
          // closest honest answer, and amortization is always dated to a
          // month end.
          || monthOf(c.date);
        if (m) settled.add(m);
      }

      const due = (periods.get(i.schedule_item_id) || [])
        .filter((p) => p.status !== 'closed')
        .filter((p) => monthOf(p.period_start) < cutoff)
        .filter((p) => Number(p.period_amount || 0) > 0.004);

      const owed = i.schedule_type === 'prepaid'
        ? due.filter((p) => !settled.has(monthOf(p.period_start)))
        : [];
      i.owed = owed.map((p) => ({ month: monthOf(p.period_start), amount: Number(p.period_amount) }));
      i.owedAmount = i.owed.reduce((n, p) => n + p.amount, 0);
      i.postedAmount = settledAmount;
      i.dueAmount = due.reduce((n, p) => n + Number(p.period_amount || 0), 0);
      // Settled months and settled dollars disagreeing means a month was part
      // paid, posted twice, or posted at an amount the schedule does not carry.
      // Say so rather than paper over it.
      // Every settled period, not only the ones already due: a month posted
      // EARLY is correct bookkeeping, and counting its credit against only the
      // due months raised "check" on a schedule nobody had mishandled.
      const expected = (periods.get(i.schedule_item_id) || [])
        .filter((p) => p.status !== 'closed')
        .filter((p) => settled.has(monthOf(p.period_start)))
        .reduce((n, p) => n + Number(p.period_amount || 0), 0);
      i.amountMismatch = Math.abs(expected - settledAmount) > 0.005
        ? settledAmount - expected : 0;
    }

    postedUnattributed = credits
      .filter((c) => !claimed.has(c))
      .reduce((n, c) => n + -inflow(c), 0);
  }

  /* ----------------------------------------------------------------- render */

  function renderKpis() {
    const unscheduled = txns.filter(isPayment)
      .filter((x) => !stampedIds.has(x.qbo_txn_id) && !excludedIds.has(x.qbo_txn_id));
    const unscheduledTotal = unscheduled.reduce((n, x) => n + Number(x.amount || 0), 0)
      + Number(openingBalance || 0);

    const owedMonths = items.reduce((n, i) => n + (i.owed?.length || 0), 0);
    const owedTotal = items.reduce((n, i) => n + (i.owedAmount || 0), 0);
    const owedSchedules = items.filter((i) => (i.owed?.length || 0) > 0).length;

    const thisMonth = lastEndedMonth();
    const latest = items.flatMap((i) => i.owed || [])
      .filter((p) => p.month === prevMonth(thisMonth));
    const latestTotal = latest.reduce((n, p) => n + p.amount, 0);

    el('kpiUnschedValue').textContent = unscheduledTotal ? money0(unscheduledTotal) : '$0';
    // The figure above includes whatever was carried in, so the line under it
    // has to account for that too -- "$367,986 · 2 payments" invites someone to
    // look for two payments adding up to a number they never will.
    const carried = Math.abs(Number(openingBalance || 0)) > 0.005;
    el('kpiUnschedSub').textContent = unscheduled.length
      ? plural(unscheduled.length, 'payment') + (carried ? ' + carried in' : '')
      : (carried ? 'carried in' : 'nothing waiting');

    el('kpiBehindValue').textContent = money0(owedTotal);
    el('kpiBehindSub').textContent = owedMonths
      ? `${plural(owedMonths, 'month')} · ${plural(owedSchedules, 'schedule')}`
      : 'up to date';

    el('kpiMonthLabel').textContent = monthLabel(prevMonth(thisMonth)) + ' to post';
    el('kpiMonthValue').textContent = money0(latestTotal);
    el('kpiMonthSub').textContent = latest.length
      ? plural(latest.length, 'schedule') : 'nothing due';
  }

  function prevMonth(monthStr) {
    const [y, m] = monthStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
  }

  // DEBITS ONLY. A credit to this account is money coming OUT of it -- an
  // amortization entry, an allocation, a reclass -- and listing one here
  // offered "set up schedule" on the very entries that settle a schedule,
  // which is both nonsense and an invitation to schedule the same money twice.
  // Credits that belong to no schedule are not dropped: they are summed into
  // postedUnattributed and reported under the table.
  // Signed by the account's NATURAL SIDE, not by assuming positive. The picker
  // admits Liability and Equity accounts and the dialog offers deferred
  // revenue, where money arriving is a CREDIT: assuming debit-natural left
  // those accounts with an always-empty "Not on a schedule" list and reported
  // every receipt as a credit matching no schedule.
  const DEBIT_NATURAL = /Asset|Receivable|Bank/i;
  let accountSign = 1;
  const isPayment = (x) => Number(x.amount) * accountSign > 0;
  const inflow = (x) => Number(x.amount) * accountSign;

  const LANES = ['queue', 'behind', 'register', 'audit'];
  const LANE_SEC = { queue: 'secUnscheduled', behind: 'secBehind', register: 'secItems', audit: 'secAll' };
  const LANE_TAB = { queue: 'tabQueue', behind: 'tabBehind', register: 'tabRegister', audit: 'tabAudit' };

  function laneCounts() {
    const open = txns.filter(isPayment)
      .filter((x) => !stampedIds.has(x.qbo_txn_id) && !excludedIds.has(x.qbo_txn_id));
    const behindN = items.filter((i) => (i.owed?.length || 0) > 0);
    return {
      openN: open.length,
      openSum: open.reduce((n, x) => n + Number(x.amount || 0), 0),
      behindMonths: behindN.reduce((n, i) => n + i.owed.length, 0),
      behindSum: behindN.reduce((n, i) => n + i.owedAmount, 0),
      behindSchedules: behindN.length,
      registerN: items.length,
    };
  }

  function defaultLane() {
    const c = laneCounts();
    if (c.openN) return 'queue';
    if (c.behindMonths) return 'behind';
    return 'register';
  }

  function setLane(lane, fromUser = false) {
    if (!LANES.includes(lane)) return;
    activeLane = lane;
    if (fromUser) lanePicked = true;
    syncLanes();
    if (lane === 'audit') renderAllTxns();
  }

  function syncLanes() {
    const c = laneCounts();
    if (!lanePicked) activeLane = defaultLane();

    const tabQueue = el('tabQueue');
    const tabBehind = el('tabBehind');
    const tabRegister = el('tabRegister');
    if (tabQueue) tabQueue.textContent = c.openN ? `To schedule · ${c.openN}` : 'To schedule';
    if (tabBehind) tabBehind.textContent = c.behindMonths ? `Behind · ${c.behindMonths}` : 'Behind';
    if (tabRegister) tabRegister.textContent = c.registerN ? `Register · ${c.registerN}` : 'Register';

    const meta = el('scTabsMeta');
    if (meta) {
      if (activeLane === 'queue' && c.openN) meta.textContent = money(c.openSum) + ' in queue';
      else if (activeLane === 'behind' && c.behindMonths) meta.textContent = `${c.behindMonths} months · ${money(c.behindSum)}`;
      else meta.textContent = '';
    }

    const bar = el('scLaneBar');
    if (bar) bar.hidden = activeLane !== 'queue';

    for (const lane of LANES) {
      const sec = el(LANE_SEC[lane]);
      const tab = el(LANE_TAB[lane]);
      if (sec) sec.hidden = activeLane !== lane;
      if (tab) tab.classList.toggle('bcn-tab--active', activeLane === lane);
    }
  }

  function queueMatchesFilter(x, q) {
    if (!q) return true;
    const hay = [payTitle(x), x.memo, x.doc, x.name, x.date, money(x.amount)].join(' ').toLowerCase();
    return hay.includes(q);
  }

  function renderUnscheduled() {
    const q = queueFilter.trim().toLowerCase();
    const rows = txns
      .filter(isPayment)
      .filter((x) => !stampedIds.has(x.qbo_txn_id) && !excludedIds.has(x.qbo_txn_id))
      .filter((x) => queueMatchesFilter(x, q))
      .sort((a, b) => inflow(b) - inflow(a));
    const t = el('tblUnscheduled');

    if (!rows.length) {
      t.innerHTML = `<tbody><tr><td colspan="5" class="sc-empty">${
        ledgerSource ? 'Every payment in this account is on a schedule.'
          : 'No ledger for this account yet.'}</td></tr></tbody>`;
      el('unschedCount').textContent = q ? 'No matches' : '';
      el('btnStamp').disabled = true;
      el('btnExclude').disabled = true;
      syncSelectionMeta();
      renderUnschedFoot([]);
      syncLanes();
      return;
    }

    t.innerHTML = `<thead><tr>
        <th class="sc-tick"></th><th class="bcn-num" style="width:108px">Paid</th><th>Who</th>
        <th class="bcn-num" style="width:124px">Amount</th><th style="width:104px"></th>
      </tr></thead><tbody>` + rows.map((x) => {
      const idx = txns.indexOf(x);
      const accrual = ACCRUAL_WORDS.length
        && ACCRUAL_WORDS.some((w) => (x.memo || '').toLowerCase().includes(w));
      const action = accrual
        ? `<button type="button" class="bcn-btn bcn-btn--sm" data-reverse="${idx}">Reverse</button>`
        : `<button type="button" class="bcn-btn bcn-btn--primary bcn-btn--sm" data-one="${idx}">Schedule</button>`;
      const title = payTitle(x);
      const detail = payDetail(x);
      const memoLine = detail
        ? `<span class="sc-memo-hint">${esc(detail)}</span>` : '';
      return `<tr>
        <td class="sc-tick"><input type="checkbox" data-txn="${idx}" aria-label="Select payment" /></td>
        <td class="bcn-num sc-dim" style="font-size:12px">${esc(x.date)}</td>
        <td class="sc-who" title="${esc(title)}${detail ? ' · ' + esc(detail) : ''}"><div class="sc-who-row"><span
          class="sc-who-text">${esc(title)}${memoLine}</span>${
          accrual ? `<span class="sc-pill sc-pill--warn">reverse?</span>` : ''}</div></td>
        <td class="bcn-num">${money(x.amount)}</td>
        <td>${action}</td>
      </tr>`;
    }).join('') + '</tbody>';

    const allOpen = txns.filter(isPayment)
      .filter((x) => !stampedIds.has(x.qbo_txn_id) && !excludedIds.has(x.qbo_txn_id));
    el('unschedCount').textContent = `${plural(allOpen.length, 'payment')} · `
      + money(allOpen.reduce((n, x) => n + Number(x.amount || 0), 0));

    t.querySelectorAll('[data-one]').forEach((b) =>
      b.addEventListener('click', () => openStamp([txns[Number(b.dataset.one)]])));
    t.querySelectorAll('[data-reverse]').forEach((b) =>
      b.addEventListener('click', () => openExcludeDialog([txns[Number(b.dataset.reverse)]], 'not_amortizable')));
    t.querySelectorAll('[data-txn]').forEach((cb) =>
      cb.addEventListener('change', syncSelectionMeta));
    syncSelectionMeta();
    renderUnschedFoot(allOpen);
    syncLanes();
  }

  function renderUnschedFoot(rows) {
    const foot = el('unschedFoot');
    const bits = [];
    if (Math.abs(openingBalance) > 0.005) {
      bits.push(`<span>Carried in before this ledger starts</span>`
        + `<span class="bcn-num">${money(openingBalance)} · no payment record in SILO</span>`);
    }
    if (postedUnattributed > 0.005) {
      bits.push('<span>Credits matching no schedule</span>'
        + `<span class="bcn-num">${money(-postedUnattributed)}</span>`);
    }
    if (excludedIds.size) {
      const n = txns.filter((x) => excludedIds.has(x.qbo_txn_id)).length;
      if (n) bits.push(`<span>Won’t schedule</span><span class="bcn-num">`
        + `${plural(n, 'payment')} <button type="button" class="sc-link" id="lnkExcluded">Audit</button></span>`);
    }
    foot.innerHTML = bits.map((b) => `<div class="sc-foot">${b}</div>`).join('');
    foot.hidden = !bits.length;
    const lnk = el('lnkExcluded');
    if (lnk) lnk.addEventListener('click', () => setLane('audit', true));
  }

  function renderBehind() {
    // Nothing this page cannot post is owed -- computeOwed returns no months
    // for a schedule type buildAmortLines does not select. A deferred schedule
    // listed here got a "Post N months" button that built no lines, emptied the
    // queue and said nothing: a button that silently does nothing, every press.
    const behind = items.filter((i) => (i.owed?.length || 0) > 0);
    const t = el('tblBehind');

    if (!behind.length) {
      t.innerHTML = '<tbody><tr><td colspan="5" class="sc-empty">'
        + (items.length === 0 ? 'No schedules on this account yet.'
          : 'Every month these schedules owe has reached QuickBooks.')
        + '</td></tr></tbody>';
      el('behindCount').textContent = '';
      el('behindFoot').hidden = true;
      syncLanes();
      return;
    }

    const totalMonths = behind.reduce((n, i) => n + i.owed.length, 0);
    const totalAmount = behind.reduce((n, i) => n + i.owedAmount, 0);

    t.innerHTML = `<thead><tr>
        <th style="width:22%">Schedule</th><th>Months owed</th>
        <th class="bcn-num" style="width:138px">Not in QuickBooks</th>
        <th class="bcn-num" style="width:110px">Left after</th>
        <th style="width:172px"></th>
      </tr></thead><tbody>` + behind.map((i) => {
      const left = Number(i.total_amount || 0) - i.postedAmount - i.owedAmount;
      const blocked = !i.qbo_expense_account_id;
      return `<tr>
        <td class="sc-who" title="${esc(i.label)}"><div class="sc-who-row"><span class="sc-who-text">${esc(i.label)}</span>${i.amountMismatch
          ? `<span class="sc-pill sc-pill--warn" title="Posted amounts do not match the schedule by ${esc(money(i.amountMismatch))}">check</span>` : ''}</div></td>
        <td>${monthRanges(i.owed.map((p) => p.month))
          .map((r) => `<span class="sc-pill sc-pill--neg">${esc(r)}</span>`).join(' ')}</td>
        <td class="bcn-num">${money(i.owedAmount)}</td>
        <td class="bcn-num">${i.postedAmount == null ? '—' : money(left)}</td>
        <td>${blocked
          ? `<button type="button" class="bcn-btn bcn-btn--sm" data-map="${esc(i.schedule_item_id)}">Pick expense account</button>`
          : `<button type="button" class="bcn-btn bcn-btn--dark bcn-btn--sm" data-post="${esc(i.schedule_item_id)}">`
            + `Post ${plural(i.owed.length, 'month')}</button>`}</td>
      </tr>`;
    }).join('') + '</tbody>';

    el('behindCount').textContent = `${plural(totalMonths, 'month')} · ${money(totalAmount)}`;

    const anyBlocked = behind.some((i) => !i.qbo_expense_account_id);
    el('behindFoot').hidden = false;
    el('behindFoot').innerHTML = `<div class="sc-foot">
        <span>One entry per month, dated to that month end${
          anyBlocked ? ' · a schedule with no expense account cannot post' : ''}</span>
        ${anyBlocked ? '' : `<button class="bcn-btn bcn-btn--dark bcn-btn--sm" id="btnPostAll">`
          + `Post all ${plural(totalMonths, 'month')} · ${money(totalAmount)}</button>`}
      </div>`;

    t.querySelectorAll('[data-post]').forEach((b) =>
      b.addEventListener('click', () => startCatchUp([b.dataset.post])));
    t.querySelectorAll('[data-map]').forEach((b) =>
      b.addEventListener('click', () => {
        setLane('register', true);
        const sel = document.querySelector(`[data-expense-for="${CSS.escape(b.dataset.map)}"]`);
        if (sel) { sel.scrollIntoView({ behavior: 'smooth', block: 'center' }); sel.focus(); }
      }));
    const all = el('btnPostAll');
    if (all) all.addEventListener('click', () => startCatchUp(behind.map((i) => i.schedule_item_id)));
    syncLanes();
  }

  function renderItems() {
    const t = el('tblItems');
    if (!items.length) {
      t.innerHTML = '<tbody><tr><td class="sc-empty">No schedules on this account yet.</td></tr></tbody>';
      el('itemCount').textContent = '';
      return;
    }
    t.innerHTML = `<thead><tr>
        <th style="width:18%">Schedule</th><th>Service</th>
        <th class="bcn-num" style="width:11%">Total</th>
        <th class="bcn-num" style="width:12%">In QuickBooks</th>
        <th class="bcn-num" style="width:11%">Remaining</th>
        <th style="width:22%">Expense account</th>
      </tr></thead><tbody>` + items.map((i) => `<tr>
        <td class="sc-who" title="${esc(i.label)}${i.vendor_name ? ' · ' + esc(i.vendor_name) : ''}"><div class="sc-who-row"><span class="sc-who-text">${esc(i.label)}${
          i.vendor_name ? ` <span class="sc-dim">${esc(i.vendor_name)}</span>` : ''}</span>${i.amountMismatch
          ? `<span class="sc-pill sc-pill--warn" title="Posted amounts do not match the schedule by ${esc(money(i.amountMismatch))}">check</span>` : ''}</div></td>
        <td class="sc-dim">${esc(monthLabel(monthOf(i.service_start)))} – ${esc(monthLabel(monthOf(i.service_end)))} · ${i.months} mo</td>
        <td class="bcn-num">${money(i.total_amount)}</td>
        <td class="bcn-num">${i.postedAmount == null ? '—' : money(i.postedAmount)}</td>
        <td class="bcn-num">${i.postedAmount == null ? '—'
          : money(Number(i.total_amount || 0) - i.postedAmount)}</td>
        <td><select class="bcn-field bcn-field--mono sc-sel"
              data-expense-for="${esc(i.schedule_item_id)}">
            <option value="">— pick, needed to post —</option>
            ${expenseAccountOpts}
          </select></td>
      </tr>`).join('') + '</tbody>';
    for (const i of items) {
      const sel = t.querySelector(`[data-expense-for="${CSS.escape(i.schedule_item_id)}"]`);
      if (sel) sel.value = i.qbo_expense_account_id || '';
    }
    el('itemCount').textContent = plural(items.length, 'schedule');
    t.querySelectorAll('[data-expense-for]').forEach((sel) =>
      sel.addEventListener('change', () => setItemExpenseAccount(sel.dataset.expenseFor, sel)));
  }

  // Every line in the account, including the ones already dealt with. Behind a
  // toggle: it is the audit view, not the work.
  function renderAllTxns() {
    if (activeLane !== 'audit') return;

    const t = el('tblAll');
    if (!txns.length) {
      t.innerHTML = '<tbody><tr><td class="sc-empty">No ledger for this account.</td></tr></tbody>';
      return;
    }
    t.innerHTML = `<thead><tr>
        <th class="bcn-num" style="width:108px">Date</th><th style="width:124px">Type</th><th>Name / memo</th>
        <th class="bcn-num" style="width:124px">Amount</th><th style="width:112px">Status</th>
      </tr></thead><tbody>` + txns.map((x) => {
      const done = stampedIds.has(x.qbo_txn_id);
      const skipped = excludedIds.has(x.qbo_txn_id);
      const info = excludedInfo.get(x.qbo_txn_id);
      // Scheduled and set-aside both mean "dealt with", but only one is
      // finished. needs_reclass is an ACTION for whoever fixes QuickBooks, so
      // it is not greyed out like a completed row.
      const needsAction = info && info.reason === 'needs_reclass';
      let status = '<span class="sc-dim">—</span>';
      if (done) status = '<span class="sc-dim">on a schedule</span>';
      else if (skipped) {
        status = `<span class="${needsAction ? 'sc-action' : 'sc-dim'}" title="${esc(info?.note || '')}">`
          + `Not a schedule · ${esc(info.reason.replace(/_/g, ' '))}</span>`
          + ` <button type="button" class="sc-link" data-include="${esc(x.qbo_txn_id)}">Put back in queue</button>`;
      }
      const main = `<tr class="${done ? 'sc-done' : ''}">
        <td class="bcn-num sc-dim">${esc(x.date)}</td>
        <td class="sc-dim">${esc(x.type)}</td>
        <td>${esc(payTitle(x))}<div class="sc-memo-hint" title="${esc(x.memo || '')}">${esc(x.memo || '')}</div></td>
        <td class="bcn-num">${money(x.amount)}</td>
        <td>${status}</td>
      </tr>`;
      if (!info?.note) return main;
      const firstLine = info.note.split('\n').find((l) => l.trim()) || '';
      return main + `<tr class="sc-note-row"><td colspan="5" class="sc-note">
          <details><summary>why — ${esc(firstLine.slice(0, 110))}${firstLine.length > 110 ? '…' : ''}</summary>
          <div class="sc-note-body">${esc(info.note)}</div></details>
        </td></tr>`;
    }).join('') + '</tbody>';

    t.querySelectorAll('[data-include]').forEach((b) =>
      b.addEventListener('click', () => includeTransaction(b.dataset.include)));
  }

  // The tie-out is one quiet line, not five tiles. It only has to answer "does
  // this account add up", and say so in one word.
  function renderTie() {
    const line = el('tieLine');
    if (ledgerBalance == null) {
      line.textContent = ledgerSource === 'mirror'
        ? 'QuickBooks has no lines for this account.'
        : 'No QuickBooks ledger stored for this account yet.';
      line.className = 'bcn-header-sub';
      return;
    }
    const scheduledGross = txns.filter((x) => stampedIds.has(x.qbo_txn_id))
      .reduce((n, x) => n + Number(x.amount || 0), 0);
    const excludedTotal = txns.filter((x) => excludedIds.has(x.qbo_txn_id))
      .reduce((n, x) => n + Number(x.amount || 0), 0);
    const open = txns.filter((x) =>
      !stampedIds.has(x.qbo_txn_id) && !excludedIds.has(x.qbo_txn_id))
      .reduce((n, x) => n + Number(x.amount || 0), 0);
    const name = el('account').selectedOptions[0]?.dataset.name || 'Account';

    // NO TIE VERDICT ON THE MIRROR PATH, deliberately. There, what was carried
    // in is DEFINED as the part of QuickBooks' own balance the lines do not
    // explain, so components minus balance is zero by construction: the page
    // would print "ties to QuickBooks" whatever the data said, which is worse
    // than printing nothing. QuickBooks' figure is stated, and dated, instead.
    // The stored-report path does have an independent balance to compare with,
    // because the report carries its own ending balance, so it keeps the check.
    if (ledgerSource === 'mirror') {
      line.textContent = `${name} · ${money(ledgerBalance)} on the balance sheet`
        + (statedAsOf ? ` · QuickBooks, read to ${statedAsOf}` : '');
      line.className = 'bcn-header-sub';
      return;
    }

    const gap = (openingBalance + scheduledGross + excludedTotal + open) - Number(ledgerBalance);
    line.textContent = `${name} · ${money(ledgerBalance)} on the balance sheet · `
      + (Math.abs(gap) < 0.005 ? 'ties to QuickBooks' : `${money(gap)} unaccounted for`);
    line.className = 'bcn-header-sub' + (Math.abs(gap) < 0.005 ? '' : ' sc-off');
  }

  function renderAll() {
    renderKpis();
    renderUnscheduled();
    renderBehind();
    renderItems();
    renderAllTxns();
    renderTie();
    syncLanes();
    if (activeLane === 'audit') renderAllTxns();
  }

  /* ------------------------------------------------------------- catch-up */

  // Posting several months is one press and then one approval per month. The
  // approval cannot be collapsed: nothing reaches QuickBooks that a person did
  // not approve, and one entry covering eight months would misstate every month
  // it covers. So the months are queued and the composer reopens on each, with
  // the count visible so nobody loses their place.
  let queue = [];
  let queueDone = 0;
  let queueItems = new Map();   // month -> the schedule ids that owe it

  function startCatchUp(itemIds) {
    const wanted = new Set(itemIds);
    const months = new Map();
    for (const i of items) {
      if (!wanted.has(i.schedule_item_id)) continue;
      if (!i.qbo_expense_account_id) {
        setStatus(`“${i.label}” has no expense account, so nothing was built. Pick one below.`, 'neg', 9000);
        return;
      }
      for (const p of (i.owed || [])) {
        if (!months.has(p.month)) months.set(p.month, []);
        months.get(p.month).push(i.schedule_item_id);
      }
    }
    queueItems = months;
    queue = [...months.keys()].sort();
    queueDone = 0;
    if (!queue.length) { setStatus('Nothing owed on those schedules.', 'info', 4000); return; }
    nextInQueue();
  }

  async function nextInQueue() {
    if (!queue.length) {
      if (queueDone) setStatus(`Posted ${plural(queueDone, 'month')}.`, 'pos', 6000);
      await refresh();
      return;
    }
    const monthStr = queue[0];
    await buildMonth(monthStr, queue.length, queueDone);
  }

  // ONLY THE SCHEDULES THAT OWE THIS MONTH, and only the ones the press was
  // about. Filtering by month alone built lines for every prepaid schedule in
  // the company, other accounts included: the composer's total then did not
  // match the button that opened it, a schedule that had already posted the
  // month was posted again, and one unmapped schedule on an account this page
  // is not even showing aborted the whole queue naming something the user
  // could not find.
  async function buildAmortLines(monthStr, itemIds) {
    const wanted = new Set(itemIds || []);
    if (!wanted.size) return { lines: [], unmapped: [] };
    let q = sb.from('schedule_item_amortization_v')
      .select('schedule_item_id, label, qbo_account_id, qbo_expense_account_id, period_amount')
      .eq('schedule_type', 'prepaid')
      .eq('period_start', `${monthStr}-01`)
      .in('schedule_item_id', [...wanted])
      .neq('status', 'closed');
    if (_co?.id) q = q.eq('company_entity_id', _co.id);
    const { data, error } = await q;
    if (error) throw new Error(error.message);

    const lines = [];
    const unmapped = [];
    for (const r of (data || [])) {
      const amt = Number(r.period_amount || 0);
      if (amt <= 0.004) continue;
      if (!r.qbo_expense_account_id) { unmapped.push(r.label); continue; }
      const desc = `${r.label} — ${monthStr}`;
      lines.push({ accountId: r.qbo_expense_account_id, postingType: 'Debit', amount: amt, description: desc });
      lines.push({ accountId: r.qbo_account_id, postingType: 'Credit', amount: amt, description: desc });
    }
    return { lines, unmapped };
  }

  async function buildMonth(monthStr, remaining, done) {
    if (!_co?.id) { setStatus('No active company resolved.', 'neg', 5000); return; }
    const base = `schedules:prepaid:${monthStr}`;

    // journal_adjustments.source_context is free text, so re-posting a month is
    // not stopped by the database the way a card batch's double-post is -- it
    // would double the recognised expense in QuickBooks. Checked here, over
    // EVERY row for the month rather than the newest one: ordering by
    // created_at and reading one row meant a month that was posted and later
    // had a draft staged returned the draft, and was posted a second time.
    const { data: existing, error: existingErr } = await sb.from('journal_adjustments')
      .select('id, status, source_context, created_at')
      .eq('company_entity_id', _co.id)
      .like('source_context', `${base}%`)
      .in('status', ['draft', 'approved', 'posted']);

    // A read that failed is not a month with no entry. Discarding the error
    // left `existing` undefined, which read as "nothing posted" and offered a
    // duplicate of an entry QuickBooks already holds. Stop the queue instead:
    // this guard is the only thing standing between a timeout and double
    // expense, because source_context is free text and no database constraint
    // catches it.
    if (existingErr) {
      console.warn('posted-month check failed', existingErr);
      queue = [];
      queueItems = new Map();
      setStatus('Whether ' + monthLabel(monthStr) + ' has already been posted could not be '
        + 'checked, so nothing was opened. Try again in a moment.', 'neg', 12000);
      return;
    }

    // `like` with a trailing % also matches a longer month string, so the rows
    // are narrowed here to this month's own context and its catch-ups.
    const forMonth = (existing || []).filter((e) =>
      e.source_context === base || String(e.source_context || '').startsWith(`${base}:`));
    const posted = forMonth.some((e) => e.status === 'posted');

    // The owed set is per schedule, read from the credits QuickBooks holds, but
    // the month's entry is one entry for the company. So a month CAN be posted
    // and still owe a schedule: a schedule created later with a backdated
    // service start owes months whose entry was made before it existed.
    // Skipping on "the month is posted" made those months unpostable for ever
    // -- Behind showed them and nothing could clear them. What is built instead
    // is a top-up carrying only the schedules that still owe, under a context
    // of its own so the first entry is never mistaken for it.
    const owing = queueItems.get(monthStr) || [];
    let context = base;
    if (posted) {
      if (!owing.length) {
        queue = queue.filter((m) => m !== monthStr);
        return nextInQueue();
      }
      context = `${base}:catch-up-${forMonth.filter((e) => e.status === 'posted').length}`;
      if (forMonth.some((e) => e.source_context === context && e.status === 'posted')) {
        setStatus(`${monthLabel(monthStr)} already has a posted catch-up — skipped.`, 'info', 7000);
        queue = queue.filter((m) => m !== monthStr);
        return nextInQueue();
      }
    }

    let lines, unmapped;
    try {
      ({ lines, unmapped } = await buildAmortLines(monthStr, owing));
    } catch (e) {
      setStatus('Could not read the schedule: ' + e.message, 'neg', 9000);
      queue = [];
      return;
    }
    if (unmapped.length) {
      setStatus(`${plural(unmapped.length, 'schedule')} with no expense account, so `
        + `${monthLabel(monthStr)} was not built: ` + unmapped.join(', '), 'neg', 15000);
      queue = [];
      return;
    }
    if (!lines.length) {
      queue = queue.filter((m) => m !== monthStr);
      return nextInQueue();
    }

    // je-composer loads the STORED draft when given an adjustmentId and ignores
    // the lines just built. Reusing a draft raised for one schedule while
    // catching up another would have the person approve an entry missing the
    // schedule they pressed, and still be counted as that month posted. So a
    // staged draft is reused only when it is this same context's own, and the
    // page says what is being reopened.
    const stagedId = forMonth.find((e) => e.status !== 'posted')?.id || null;
    if (stagedId && context === base) {
      setStatus(`${monthLabel(monthStr)} already has an entry waiting — `
        + 'opening it as it was saved.', 'info', 8000);
    }
    const total = remaining + done;
    const label = total > 1 ? ` (${done + 1} of ${total})` : '';
    openAmortComposer({
      entryDate: monthEndDate(monthStr),
      memo: `Prepaid amortization — ${monthStr}`,
      lines,
    }, context === base ? stagedId : null, context, monthStr, label);
  }

  function openAmortComposer(prefill, adjustmentId, context, monthStr, counter) {
    if (!window.SiloJE) { setStatus('Journal composer failed to load.', 'neg', 8000); return; }
    if (!_co?.id) { setStatus('No active company — sign in again.', 'neg', 8000); return; }
    if (counter) setStatus(`${monthLabel(monthStr)}${counter} — approve to continue.`, 'info');
    let advanced = false;
    window.SiloJE.open({
      db: sb,
      companyId: _co.id,
      context: context || 'schedules:prepaid',
      accountingSource: 'prepaid_amortization',
      // The PERIOD, always. uq_journal_adjustments_active_source is unique on
      // (company, accounting_source, accounting_source_ref) over live entries,
      // so it exists to stop one period being staged twice. Passing the context
      // tail made a catch-up entry claim the ref `catch-up-1`, which identifies
      // no period and collides across unrelated months: the second month of a
      // "Post all" failed to stage, naming a ref nobody can find.
      accountingSourceRef: monthStr || null,
      prefill,
      adjustmentId,
      onPosted: async () => {
        advanced = true;
        queueDone += 1;
        queue = queue.filter((m) => m !== monthStr);
        await nextInQueue();
      },
    });

    // The composer has no "closed" callback and is shared by four pages, so it
    // is not changed from here. It closes by removing its own scrim, and posts
    // in the same synchronous block, so by the time this observer runs onPosted
    // has already fired if it was going to. Anything else is someone walking
    // away, which has to stop the queue rather than leave it half done with no
    // sign of where it got to.
    const scrim = document.querySelector('.je-scrim');
    if (!scrim) return;
    const obs = new MutationObserver(() => {
      if (scrim.isConnected) return;
      obs.disconnect();
      if (advanced || !queue.length) return;
      const left = queue.length;
      queue = [];
      setStatus(queueDone
        ? `Posted ${plural(queueDone, 'month')} · ${plural(left, 'month')} still owed.`
        : 'Nothing posted.', 'info', 8000);
      refresh();
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }

  async function setItemExpenseAccount(itemId, sel) {
    const accountId = sel.value;
    const name = sel.selectedOptions[0]?.dataset.name || null;
    const { error } = await sb.from('schedule_items').update({
      qbo_expense_account_id: accountId || null,
      qbo_expense_account_name: accountId ? name : null,
    }).eq('id', itemId);
    if (error) { setStatus('Could not save expense account: ' + error.message, 'neg', 8000); return; }
    setStatus(accountId ? 'Expense account saved.' : 'Expense account cleared.', 'pos', 3000);
    await refresh();
  }

  /* -------------------------------------------------------------- stamping */

  function selectedTxns() {
    return [...document.querySelectorAll('[data-txn]:checked')]
      .map((cb) => txns[Number(cb.dataset.txn)]);
  }

  function monthsBetween(a, b) {
    if (!a || !b) return 0;
    const s = new Date(a + 'T00:00:00Z'), e = new Date(b + 'T00:00:00Z');
    if (e < s) return 0;
    return (e.getUTCFullYear() - s.getUTCFullYear()) * 12
      + (e.getUTCMonth() - s.getUTCMonth()) + 1;
  }

  let stampSel = [];

  function updateSpread() {
    const total = stampSel.reduce((s, x) => s + Number(x.amount || 0), 0);
    const m = monthsBetween(el('dlgStart').value, el('dlgEnd').value);
    el('dlgSpread').textContent = m > 0
      ? `${money(total)} over ${plural(m, 'month')} = ${money(total / m)} per month`
      : 'Enter a service period to see the monthly spread.';
  }

  // Matching a ledger transaction to a payment request on AMOUNT ALONE is
  // wrong, and demonstrably so: a $20,000 licensing payment in the ledger
  // matches a $20,000 employee reimbursement for postage. Same number,
  // unrelated transactions. So amount is the necessary condition and vendor and
  // date decide whether it is the same thing. Ranked and PROPOSED, never
  // auto-applied: a wrong link attaches the wrong invoice as support, which is
  // worse than no invoice.
  const normVendor = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\b(llc|inc|ltd|lp|l p|co|corp|company|the)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();

  function vendorScore(ledgerName, memo, vendorName) {
    const v = normVendor(vendorName);
    if (!v) return 0;
    const hay = normVendor(`${ledgerName || ''} ${memo || ''}`);
    if (!hay) return 0;
    if (hay.includes(v) || v.includes(hay)) return 1;
    const vt = new Set(v.split(' ').filter((w) => w.length > 2));
    const ht = new Set(hay.split(' ').filter((w) => w.length > 2));
    if (!vt.size) return 0;
    let hit = 0;
    for (const w of vt) if (ht.has(w)) hit++;
    return hit / vt.size;
  }

  function dayGap(a, b) {
    if (!a || !b) return 9999;
    return Math.abs((new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 86400000);
  }

  async function findRequestMatches(sel) {
    const total = sel.reduce((n, x) => n + Number(x.amount || 0), 0);
    const first = sel[0] || {};
    let q = sb.from('payment_requests')
      .select('id, vendor_name, amount_due, invoice_number, due_date, workflow_status, file_name, file_url, notes_comments')
      .gte('amount_due', total - 0.01)
      .lte('amount_due', total + 0.01)
      .limit(25);
    if (_co?.id) q = q.eq('company_entity_id', _co.id);
    const { data, error } = await q;
    if (error || !data?.length) return [];
    return data.map((r) => {
      const vs = vendorScore(first.name, first.memo, r.vendor_name);
      const gap = Math.min(dayGap(first.date, r.due_date), 9999);
      // A payment can settle well after the invoice date, so the window is
      // generous; it only has to separate "same transaction" from "same number".
      const ds = gap <= 120 ? 1 - (gap / 240) : 0;
      return { ...r, score: vs * 0.75 + ds * 0.25, vendor_match: vs, day_gap: gap };
    }).sort((a, b) => b.score - a.score);
  }

  async function fillRequestOptions(sel) {
    const box = el('dlgRequest');
    box.innerHTML = '<option value="">— none / not in Request Manager —</option>';
    const note = el('dlgRequestNote');
    const matches = await findRequestMatches(sel);
    if (!matches.length) {
      note.textContent = 'No payment request with this amount.';
      return;
    }
    for (const m of matches) {
      const o = document.createElement('option');
      o.value = m.id;
      const strength = m.vendor_match >= 0.6 ? 'likely'
        : m.vendor_match > 0 ? 'weak' : 'amount only';
      o.textContent = `${m.vendor_name || '(no vendor)'} · ${m.invoice_number || 'no invoice #'} · ${strength}`;
      o.dataset.vendor = m.vendor_name || '';
      box.appendChild(o);
    }
    const best = matches[0];
    if (best.vendor_match >= 0.6) {
      box.value = best.id;
      note.textContent = `Vendor and amount both match${best.file_name ? ` · ${best.file_name}` : ''}.`;
      // This lands AFTER the dialog opened, so only fill what is still as the
      // dialog left it; overwriting what someone typed while the match query
      // was in flight loses their work without a word.
      const vendorEl = el('dlgVendor');
      const labelEl = el('dlgLabel');
      if (best.vendor_name && vendorEl.value === vendorEl.dataset.prefill) {
        vendorEl.value = best.vendor_name;
      }
      if (best.notes_comments && labelEl.value === labelEl.dataset.prefill) {
        labelEl.value = best.notes_comments.slice(0, 80);
      }
    } else {
      note.textContent = 'Amount matches but the vendor does not — check before linking.';
    }
  }

  async function openStamp(sel) {
    stampSel = (sel && sel.length ? sel : selectedTxns()).filter(Boolean);
    if (!stampSel.length) return;
    const total = stampSel.reduce((s, x) => s + Number(x.amount || 0), 0);
    el('dlgPreview').innerHTML = stampSel.map((x) =>
      `${esc(x.date)} · ${money(x.amount)} · ${esc((x.name || x.memo || '').slice(0, 60))}`).join('<br />')
      + `<br /><b>Total ${money(total)}</b>`;
    el('dlgLabel').value = stampSel[0].name || '';
    el('dlgLabel').dataset.prefill = el('dlgLabel').value;
    el('dlgVendor').value = stampSel[0].name || '';
    el('dlgVendor').dataset.prefill = el('dlgVendor').value;
    el('dlgStart').value = stampSel[0].date || '';
    el('dlgEnd').value = '';
    el('dlgExisting').innerHTML = '<option value="">— new schedule —</option>'
      + items.map((i) => `<option value="${esc(i.schedule_item_id)}">${esc(i.label)}</option>`).join('');
    el('dlgExisting').value = '';
    toggleExistingMode();
    updateSpread();
    el('dlg').showModal();
    await fillRequestOptions(stampSel);
  }

  // Attaching a payment to a schedule that already exists is the common case
  // for a second instalment of the same agreement, and making someone retype
  // its label and dates is how two schedules for one agreement appear.
  function toggleExistingMode() {
    const attaching = !!el('dlgExisting').value;
    for (const id of ['dlgLabel', 'dlgVendor', 'dlgStart', 'dlgEnd', 'dlgType']) {
      el(id).disabled = attaching;
    }
    el('dlgNewFields').style.opacity = attaching ? '.45' : '1';
    el('dlgSave').textContent = attaching ? 'Attach to schedule' : 'Create schedule';
  }

  async function saveStamp() {
    const sel = stampSel;
    if (!sel.length || !_co?.id) { setStatus('No active company resolved.', 'neg', 5000); return; }

    const existingId = el('dlgExisting').value;
    let itemId = existingId;

    if (!existingId) {
      const label = el('dlgLabel').value.trim();
      const start = el('dlgStart').value;
      const end = el('dlgEnd').value;
      if (!label || !start || !end) { setStatus('Label and both dates are required.', 'neg', 5000); return; }
      if (new Date(end) < new Date(start)) { setStatus('End date is before start date.', 'neg', 5000); return; }

      const acctSel = el('account');
      const { data: item, error: itemErr } = await sb.from('schedule_items').insert({
        company_entity_id: _co.id,
        schedule_type: el('dlgType').value,
        label,
        vendor_name: el('dlgVendor').value.trim() || null,
        qbo_account_id: acctSel.value,
        qbo_account_name: acctSel.selectedOptions[0]?.dataset.name || null,
        service_start: start,
        service_end: end,
        payment_request_id: el('dlgRequest').value || null,
      }).select('id').single();
      if (itemErr) { setStatus('Could not create schedule: ' + itemErr.message, 'neg', 8000); return; }
      itemId = item.id;
    }

    // Attaching to a schedule that already exists used to discard the payment
    // request picked in this dialog, silently. It is only written where the
    // schedule has none, so an existing link is never overwritten.
    const picked = el('dlgRequest').value;
    if (existingId && picked) {
      const { data: cur } = await sb.from('schedule_items')
        .select('payment_request_id').eq('id', existingId).maybeSingle();
      if (cur && !cur.payment_request_id) {
        await sb.from('schedule_items')
          .update({ payment_request_id: picked }).eq('id', existingId);
      }
    }

    const { error: txnErr } = await sb.from('schedule_item_transactions').insert(
      sel.map((x) => ({
        company_entity_id: _co.id,
        schedule_item_id: itemId,
        qbo_txn_id: x.qbo_txn_id,
        qbo_txn_type: x.type,
        txn_date: x.date,
        amount: x.amount,
        memo: x.memo,
      })));

    if (txnErr) {
      // The unique index on qbo_txn_id is what stops a payment being counted
      // twice; say so plainly rather than showing a constraint name.
      const dupe = /duplicate key|unique/i.test(txnErr.message);
      setStatus(dupe
        ? 'One of those payments is already on another schedule.'
        : 'Could not attach payments: ' + txnErr.message, 'neg', 9000);
      // Only roll back a schedule this press created. Deleting one that already
      // existed would take its other payments with it.
      if (!existingId) await sb.from('schedule_items').delete().eq('id', itemId);
      return;
    }

    setStatus(`${plural(sel.length, 'payment')} attached.`, 'pos', 5000);
    await refresh();
  }

  let pendingExclude = null;

  function syncSelectionMeta() {
    const t = el('tblUnscheduled');
    const checked = t.querySelectorAll('[data-txn]:checked').length;
    const meta = el('unschedSelMeta');
    if (meta) meta.textContent = `${checked} selected`;
    el('btnStamp').disabled = checked === 0;
    el('btnExclude').disabled = checked === 0;
  }

  function openExcludeDialog(sel, suggested) {
    sel = (sel && sel.length ? sel : selectedTxns()).filter(Boolean);
    if (!sel.length) return;
    pendingExclude = sel;
    el('dlgExReason').value = suggested || 'needs_reclass';
    el('dlgExNote').value = '';
    const dlg = el('dlgExclude');
    // A prior submit leaves returnValue === 'save'; Escape does not clear it
    // (see HTMLDialogElement cancel). Reset on every open so cancel cannot commit.
    dlg.returnValue = '';
    dlg.showModal();
  }

  async function commitExclude() {
    const sel = pendingExclude;
    if (!sel?.length || !_co?.id) return false;

    const reason = el('dlgExReason').value;
    const allowed = ['needs_reclass', 'not_amortizable', 'immaterial', 'duplicate', 'other'];
    if (!allowed.includes(reason)) {
      setStatus(`"${reason}" is not one of: ${allowed.join(', ')}`, 'neg', 7000);
      return false;
    }
    const note = el('dlgExNote').value.trim() || null;

    const { error } = await sb.from('schedule_excluded_transactions').insert(
      sel.map((x) => ({
        company_entity_id: _co.id,
        qbo_txn_id: x.qbo_txn_id,
        qbo_account_id: el('account').value,
        txn_date: x.date,
        amount: x.amount,
        memo: x.memo,
        reason,
        note,
      })));
    if (error) {
      const dupe = /duplicate key|unique/i.test(error.message);
      setStatus(dupe ? 'One of those is already removed from the queue.'
        : 'Could not remove from queue: ' + error.message, 'neg', 8000);
      return false;
    }
    pendingExclude = null;
    const why = reason.replace(/_/g, ' ');
    setStatus(`${plural(sel.length, 'payment')} removed from the queue (${why}).`, 'pos', 5000);
    await refresh();
    return true;
  }

  async function includeTransaction(txnId) {
    const info = excludedInfo.get(txnId);
    const why = info?.reason ? info.reason.replace(/_/g, ' ') : 'not a schedule';
    if (!window.confirm(
      `Put this payment back in the queue?\n\n`
      + `It is marked not a schedule (${why}). Undoing clears that decision and `
      + `the note recorded with it, and the payment returns under To schedule.`)) return;
    const { error } = await sb.from('schedule_excluded_transactions')
      .delete().eq('qbo_txn_id', txnId);
    if (error) { setStatus('Could not undo: ' + error.message, 'neg', 8000); return; }
    setStatus('Payment returned to the list.', 'pos', 4000);
    await refresh();
  }

  /* --------------------------------------------------------------- refresh */

  async function refresh() {
    const acct = el('account').value;
    if (!acct) { el('tieLine').textContent = 'No balance sheet accounts in this workspace.'; return; }

    const opt = el('account').selectedOptions[0];
    accountSign = DEBIT_NATURAL.test(opt?.dataset.accountType || '') ? 1 : -1;

    const mirror = await loadMirrorLedger(acct);
    if (mirror && mirror.length) {
      txns = mirror;
      ledgerSource = 'mirror';
      ledgerEvidence = true;
      const lines = mirror.reduce((n, x) => n + Number(x.amount || 0), 0);
      const stated = await loadMirrorBalance(acct);
      // The months read back are not necessarily the account's whole life, so
      // the balance comes from QuickBooks' own statement of it where there is
      // one: summing only the mirrored lines reports an account as smaller
      // than it is, which on a prepaid account reads as nothing left to settle.
      //
      // What was carried in is the part of that balance the lines UP TO THE DAY
      // IT WAS STRUCK do not explain. Comparing it with every line, including
      // days after that, subtracts activity the balance never counted.
      if (stated?.failed) {
        ledgerBalance = lines;
        openingBalance = 0;
        statedAsOf = null;
        setStatus('QuickBooks’ stated balance for this account could not be read, '
          + 'so anything paid before the months read back is not counted here.', 'warn', 10000);
      } else if (stated == null) {
        ledgerBalance = lines;
        openingBalance = 0;
        statedAsOf = null;
      } else {
        const upTo = stated.asOf
          ? mirror.filter((x) => String(x.date) <= String(stated.asOf))
            .reduce((n, x) => n + Number(x.amount || 0), 0)
          : lines;
        const since = lines - upTo;
        openingBalance = stated.ending - upTo;
        ledgerBalance = stated.ending + since;
        statedAsOf = stated.asOf;
      }
    } else {
      const run = await loadStoredLedger(acct);
      if (run) {
        const parsed = parseLedger(run.raw_response);
        txns = parsed.rows;
        ledgerBalance = parsed.balance;
        openingBalance = parsed.opening || 0;
        ledgerSource = 'report_run';
        ledgerEvidence = true;
      } else if (mirror) {
        // The read-back succeeded and holds no line for this account. That is
        // not evidence that nothing was posted: the month may be outside what
        // has been read back, or the lines may carry no transaction_ref. So the
        // balance still comes from QuickBooks' own statement of it where there
        // is one, and where there is none the ledger counts as unreadable
        // rather than as empty -- reading it as empty offered every ended month
        // of every schedule for posting against an account holding real money.
        const stated = await loadMirrorBalance(acct);
        if (stated == null || stated.failed) {
          txns = []; ledgerBalance = null; openingBalance = 0;
          statedAsOf = null; ledgerSource = null;
        } else {
          txns = []; ledgerBalance = stated.ending; openingBalance = stated.ending;
          statedAsOf = stated.asOf; ledgerSource = 'mirror';
          // Deliberately NOT evidence: see ledgerEvidence.
        }
      } else {
        txns = []; ledgerBalance = null; openingBalance = 0;
        statedAsOf = null;
        ledgerSource = null;
      }
    }

    const stampedOk = await loadStamped();
    items = await loadItems(acct);
    const periods = await loadPeriods(items.map((i) => i.schedule_item_id));
    if (periods == null) {
      // Months could not be read, so which months are owed is unknown. The
      // ledger is treated as unreadable, which is the branch that offers
      // nothing for posting rather than offering everything.
      ledgerSource = null;
      ledgerEvidence = false;
      setStatus('The schedules’ own months could not be read, so nothing is '
        + 'offered for posting.', 'neg', 10000);
    }
    computeOwed(periods || new Map());
    if (!stampedOk) { txns = []; }

    // Without a readable ledger there is no per-schedule evidence, so posted is
    // unknown rather than zero -- reporting zero would offer every month of
    // every schedule for posting again.
    if (!ledgerEvidence) {
      const agg = await loadPostedAggregate(acct);
      for (const i of items) {
        i.owed = [];
        i.owedAmount = 0;
        // The aggregate is the WHOLE ACCOUNT's posted credits. Printing it on
        // each schedule's row would show five schedules each claiming the
        // account's total -- the invented per-schedule answer this branch
        // exists to avoid. Unknown is the honest value, and renders as a dash.
        i.postedAmount = null;
      }
      accountPostedAggregate = agg;
      // Two different situations, and the wrong message in either makes a
      // person chase the wrong thing: the ledger would not read, or it read
      // and holds no line for this account.
      setStatus(ledgerSource === 'mirror'
        ? 'QuickBooks holds no ledger line for this account in the months read back, '
          + 'so months behind cannot be shown and nothing is offered for posting.'
        : 'QuickBooks’ ledger for this account could not be read, so months behind '
          + 'cannot be shown. Nothing is offered for posting until it can.',
      'neg', 12000);
    }

    renderAll();
  }

  /* ------------------------------------------------------------------ boot */

  async function boot() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) { location.href = '/pages/login.html?next=' + encodeURIComponent(location.pathname); return; }
    _co = await window.__SILO_CONFIG__?.ensureActiveCompany?.(sb) || null;

    const { data: prof } = await sb.from('profiles')
      .select('email, role').eq('id', session.user.id).maybeSingle();
    window.SiloChrome?.mount({
      appEl: '#silo-app',
      active: 'finance/schedules',
      user: { email: prof?.email || session.user.email, role: prof?.role },
      crumbs: ['Finance', 'Schedules'],
      supabaseClient: sb,
    });

    const { data: today } = await sb.rpc('silo_business_today');
    if (typeof today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(today)) businessToday = today;

    const n = await loadAccounts();
    if (!n) { el('tieLine').textContent = 'No balance sheet accounts in this workspace.'; return; }

    el('account').addEventListener('change', () => { lanePicked = false; refresh(); });
    for (const id of ['tabQueue', 'tabBehind', 'tabRegister', 'tabAudit']) {
      el(id).addEventListener('click', () => setLane(el(id).dataset.lane, true));
    }
    el('kpiQueue')?.addEventListener('click', () => setLane('queue', true));
    el('kpiBehind')?.addEventListener('click', () => setLane('behind', true));
    el('kpiQueue')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') setLane('queue', true); });
    el('kpiBehind')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') setLane('behind', true); });
    el('queueSearch')?.addEventListener('input', (e) => {
      queueFilter = e.target.value || '';
      renderUnscheduled();
    });
    el('btnStamp').addEventListener('click', () => openStamp());
    el('btnExclude').addEventListener('click', () => openExcludeDialog());
    el('dlgExclude').addEventListener('cancel', () => {
      pendingExclude = null;
      el('dlgExclude').returnValue = '';
    });
    el('dlgExSave').addEventListener('click', (e) => {
      e.preventDefault();
      void commitExclude().then((ok) => {
        if (!ok) return;
        el('dlgExclude').returnValue = '';
        el('dlgExclude').close();
      });
    });
    el('dlgExisting').addEventListener('change', toggleExistingMode);
    for (const id of ['dlgStart', 'dlgEnd']) el(id).addEventListener('change', updateSpread);
    el('dlgSave').addEventListener('click', (e) => { e.preventDefault(); el('dlg').close(); saveStamp(); });

    await refresh();
  }

  boot().catch((e) => setStatus('Could not load: ' + e.message, 'neg', 12000));

  // Test seam: the browser suite drives the page through these rather than
  // reaching into the closure.
  window.__siloSchedules = {
    monthFromDescription, monthRanges, computeOwed, prevMonth, lastEndedMonth,
    _state: () => ({ items, txns, postedUnattributed, ledgerSource }),
    _set: (s) => { if (s.txns) txns = s.txns; if (s.items) items = s.items; },
  };
})();
