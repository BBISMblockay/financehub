// Browser-side adapter for SILO's signed-in caller. Do not use service clients.
// Keep behind the workspace UI gate; never pass model-supplied scope or credentials.
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const count = (n) => Number.isInteger(n) && n >= 0 ? n : null;
const LABELS = { draft: 'Not approved yet', categorized: 'Not approved yet',
  approved: 'Approved', posted: 'In QuickBooks' };

async function scoped(db, resolveCompany) {
  const { data, error } = await db.auth.getSession();
  if (error || !data?.session?.user?.id) throw new Error('Sign in to continue');
  const company = await resolveCompany(db);
  if (!company?.id || company._staleReconcile) throw new Error('Current workspace could not be verified');
  return { actor: data.session.user.id, company: company.id };
}

async function verify(db, resolveCompany, before) {
  const after = await scoped(db, resolveCompany);
  if (before.actor !== after.actor || before.company !== after.company) {
    throw new Error('Workspace or session changed. Refresh to retry.');
  }
}

// Pass window.SiloAccountingOverview.load and the same scoped config as Month-end.
// load performs the native finance/exec gate, tenant reads, and mixed-snapshot guard.
export async function readMonthEndReview({ db, config, loadOverview, period }) {
  const resolve = client => config.ensureActiveCompany(client);
  const before = await scoped(db, resolve);
  const model = await loadOverview({ db, config, period });
  await verify(db, resolve, before);
  if (model.company?.id !== before.company) throw new Error('Workspace changed. Refresh to retry.');
  return {
    period: model.period,
    recordedBankPeriods: count(model.queues?.count),
    bankPeriodsNeedingReview: count(model.queues?.needsReview),
    draftJournals: count(model.journals?.draft),
    approvedJournals: count(model.journals?.approved),
    postedJournals: count(model.journals?.posted),
    checks: [
      { title: 'Review bank activity', href: '/v2/transactions.html', note: 'The count covers recorded imports, not every bank transaction.' },
      { title: 'Check journal delivery', href: '/v2/accounting-books.html#register', note: 'Approved in SILO is not the same as posted to QuickBooks.' },
      { title: 'Compare your books', href: '/v2/accounting-books.html#ledger', note: 'Compare opening balances, SILO activity and QuickBooks closing balances, and resolve differences first.' },
      { title: 'Review recurring and sales entries', href: '/v2/accounting-export.html', note: 'Sales journals, scheduled entries and depreciation stay in their own workspaces, separate from bank categorization.' }
    ],
    note: 'A review hub: it does not close or lock the month, or replace bank reconciliation.'
  };
}

// Native card-side manual search: exact selected row, 7 or 30 days. The database
// SECURITY INVOKER RPC keeps its original RLS and ranks same-amount candidates.
export async function readCardPaymentCandidates({ db, resolveCompany, transactionId, days = 7 }) {
  if (typeof transactionId !== 'string' || !UUID.test(transactionId)) throw new Error('Select a card payment first');
  if (days !== 7 && days !== 30) throw new Error('Choose a 7- or 30-day search');
  const before = await scoped(db, resolveCompany);
  const target = await db.from('card_transactions').select('id,amount,txn_date,status')
    .eq('company_entity_id', before.company).eq('id', transactionId).maybeSingle();
  if (target.error || !target.data || !(Number(target.data.amount) < 0)
    || !target.data.txn_date || target.data.status === 'excluded') {
    throw new Error('That card payment is not available in this workspace');
  }
  const response = await db.rpc('card_payment_match_options', { p_transaction_id: transactionId, p_days: days });
  await verify(db, resolveCompany, before);
  if (response.error || !Array.isArray(response.data)) throw new Error('Could not look for a match');
  return {
    date: target.data.txn_date, amount: Math.abs(Number(target.data.amount)), days,
    candidates: response.data.map(r => ({
      date: r.txn_date, source: r.source_name, description: r.description,
      amount: Math.abs(Number(r.amount)), state: Object.hasOwn(LABELS, r.batch_status) ? LABELS[r.batch_status] : r.batch_status || '',
      daysApart: count(r.day_gap), note: r.name_signal === 'other_source' ? 'Names a different account' : null
    })),
    // Native RPC returns no more than 25. A full result is not a total.
    resultLimitReached: response.data.length === 25,
    href: '/v2/transactions.html?view=cards'
  };
}
