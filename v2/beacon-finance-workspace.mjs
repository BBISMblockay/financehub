import { readMonthEndReview, readCardPaymentCandidates } from './beacon-finance-reads.mjs';

export async function mountFinanceRead(root, draft, options, dependencies = {}) {
  const { db, companyId, userId } = options;
  const config = dependencies.config ?? globalThis.__SILO_CONFIG__;
  const owner = root.ownerDocument;
  const add = (host, tag, content) => {
    const node = owner.createElement(tag);
    node.textContent = content;
    host.appendChild(node);
    return node;
  };
  const close = draft.id === 'finance_month_end';
  const exactScope = async (client) => {
    const { data, error } = await client.auth.getSession();
    if (error || !userId || !companyId || data?.session?.user?.id !== userId) throw new Error('Stale session');
    const scope = await config.ensureActiveCompany(client);
    if (scope?.id !== companyId || scope._staleReconcile) throw new Error('Stale workspace');
    return scope;
  };
  root.setAttribute('aria-live', 'polite');
  root.textContent = close ? 'Reading month-end readiness…' : 'Finding card payment candidates…';
  const value = v => v ?? 'Not verified';
  try {
    await exactScope(db);
    let read;
    if (close) {
      const loadOverview = dependencies.loadOverview ?? await (async () => {
        await import('./accounting-overview.js');
        return globalThis.SiloAccountingOverview.load;
      })();
      read = await readMonthEndReview({ db, config: { ...config, ensureActiveCompany: exactScope }, loadOverview, period: draft.values.period || undefined });
    } else {
      read = await readCardPaymentCandidates({ db, resolveCompany: exactScope,
        transactionId: draft.values.transactionId, days: draft.values.days });
    }
    await exactScope(db);
    if (root.isConnected === false) return;
    root.replaceChildren();
    const section = add(root, 'section', '');
    section.className = 'tc-sheet tc-native-work';
    if (close) {
      add(section, 'h2', 'Month-end readiness · ' + read.period);
      const list = add(section, 'dl', '');
      for (const [label, n] of [
        ['Recorded bank periods', read.recordedBankPeriods], ['Bank periods needing review', read.bankPeriodsNeedingReview],
        ['Draft journals', read.draftJournals], ['Approved journals', read.approvedJournals], ['Posted journals', read.postedJournals],
      ]) {
        add(list, 'dt', label);
        add(list, 'dd', String(value(n)));
      }
      const checks = add(section, 'ul', '');
      for (const c of read.checks) add(checks, 'li', c.title + ': ' + c.note);
      add(section, 'p', read.note);
    } else {
      add(section, 'h2', 'Card payment candidates');
      add(section, 'p', value(read.date) + ' · Amount ' + value(read.amount) + ' · ' + read.days + '-day window');
      if (!read.candidates.length) add(section, 'p', 'No candidates matched this window. The payment was not changed.');
      const list = add(section, 'ul', '');
      for (const r of read.candidates) add(list, 'li', [r.date, r.source, r.description,
        Number.isFinite(r.amount) ? 'Amount ' + r.amount : null, r.state, r.daysApart == null ? null : r.daysApart + ' days apart', r.note].filter(Boolean).join(' · '));
      if (read.resultLimitReached) add(section, 'p', 'Showing up to 25 candidates.');
      add(section, 'p', 'Candidates are suggestions, not confirmed matches. Nothing was changed.');
    }
  } catch {
    root.textContent = 'Could not verify this review in your active workspace. Check access and try again. Nothing was changed.';
  }
}
