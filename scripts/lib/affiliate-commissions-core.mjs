// Affiliate Studio nightly commissions (20261110180000). For every active
// program: match recent orders to affiliates, then accrue commissions on
// them -- the same two database steps the Studio "Update commissions"
// option runs, called with the service role. Both are idempotent, so a
// re-run or an overlap with a person pressing the button changes nothing.
// Then product seeding is swept, and the "your code is live" notices the
// instant kick missed.
//
// Writes nothing itself except one sync_jobs row per program.

import { logJson } from './public-log.mjs';

export const LOOKBACK_DAYS = 45;

// YYYY-MM-DD, `days` before `at` (UTC). The window is deliberately wider than
// any company's day boundary, so the timezone does not matter here; the
// database steps judge each order on the company's own day.
export function dayOffset(at, days) {
  return new Date(at.getTime() - days * 86400000).toISOString().slice(0, 10);
}

// How far back a run chained to a data sync looks. It is SHORT on purpose:
// that call runs on every sync (up to twelve times a day), its only job is to
// pick up orders placed since the last one, and it shares the same 8s API
// statement timeout as every other caller. The reversals that land weeks after
// an order -- refunds, cancellations -- are the nightly LOOKBACK_DAYS sweep's
// job, which is why the chained call never replaces it.
export const CHAINED_LOOKBACK_DAYS = 3;

// Which programs the run visits, and which of them earn.
//
// A program's status is about whether the brand is still RECRUITING and
// PAYING, not about whether its codes work: a closed program's discounts are
// still live in the store until somebody switches them off, and a leaked code
// is used most after the program it belongs to is forgotten. So the run
// records orders for every program that was ever live, and only an active one
// accrues a commission on them.
// Every status there is, deliberately. The first draft of this read
// active/paused/closed, which left one way back into the same defect: a
// manager tidying up can set a program to Draft, and its codes would go
// invisible again. Nothing judges a program by being swept -- the database
// decides what earns -- so there is no reason to leave any of them out.
export const SWEPT_PROGRAM_STATUSES = ['draft', 'active', 'paused', 'closed'];
export const EARNING_PROGRAM_STATUSES = ['active'];

// How long one nightly run may spend summarising ONE company's order sources,
// and how many days it may ask for at most. A first backfill is 90 days; at
// a few seconds a day it finishes in one night on a small store and over two
// or three nights on a large one, which is the point of making it resumable.
export const SOURCE_SUMMARY_BUDGET_MS = 4 * 60 * 1000;
export const SOURCE_SUMMARY_MAX_DAYS = 90;

const rpcMissing = (error, name) => error.code === 'PGRST202'
  || (new RegExp(name).test(error.message || '') && /not find|does not exist/i.test(error.message || ''));

export async function summariseOrderSources(supabase, companyId, { log = () => {}, now = () => new Date(),
  budgetMs = SOURCE_SUMMARY_BUDGET_MS, maxDays = SOURCE_SUMMARY_MAX_DAYS } = {}) {
  const pending = await supabase.rpc('affiliate_source_days_pending',
    { p_company: companyId, p_days: maxDays, p_recheck: 3 });
  if (pending.error) {
    if (rpcMissing(pending.error, 'affiliate_source_days_pending')) return null;
    log(`[affiliate-commissions] ${companyId} source summary failed (commissions unaffected): ${pending.error.message}`);
    return { error: pending.error.message };
  }
  // Newest first, as the function returns them: a run that cannot finish the
  // whole backfill should still have today's and yesterday's numbers right.
  const days = (pending.data || []).map((r) => (typeof r === 'string' ? r : r.day)).filter(Boolean);
  const started = now().getTime();
  let written = 0; let done = 0; let failedDay = null;
  for (const day of days) {
    if (now().getTime() - started > budgetMs) break;
    const one = await supabase.rpc('affiliate_summarise_order_sources', { p_company: companyId, p_day: day });
    if (one.error) {
      if (rpcMissing(one.error, 'affiliate_summarise_order_sources')) return null;
      // One day's failure leaves every committed day standing, and that day is
      // pending again tomorrow. The first failure stops the run rather than
      // spending the whole budget on the same fault.
      failedDay = { day, error: one.error.message };
      log(`[affiliate-commissions] ${companyId} source summary failed on ${day} (commissions unaffected): ${one.error.message}`);
      break;
    }
    done += 1;
    written += Number(one.data?.rows_written || 0);
  }
  const out = { days_pending: days.length, days_summarised: done, rows_written: written };
  if (failedDay) { out.error = failedDay.error; out.failed_day = failedDay.day; }
  if (done < days.length && !failedDay) out.days_remaining = days.length - done;
  return out;
}

export async function runCommissions({ supabase, now = () => new Date(), deliverNotices = null, log = () => {}, onlyProgramId = '', onlyCompanyIds = null, lookbackDays = LOOKBACK_DAYS, source = 'nightly' }) {
  const summary = { programs: 0, failed: 0, entries_accrued: 0, entries_reduced: 0, notices: null };
  // An EMPTY company list means "no company in this run has an affiliate
  // program to update", which is not the same as "every company": filtering
  // on nothing would quietly resolve the whole platform on a single store's
  // sync.
  if (Array.isArray(onlyCompanyIds) && onlyCompanyIds.length === 0) return summary;
  // EVERY program, not just the active ones. Closing or
  // pausing a program switches nothing off in the store: its discount codes
  // and its trackable links stay usable at checkout, so the orders keep
  // arriving. Sweeping active programs only meant SILO stopped RECORDING
  // those orders on the day the program closed -- the code's usage became
  // invisible in Studio, in the attribution view and in every report, which
  // is exactly when a leaked code needs to be visible.
  //
  // Recording is not paying. `EARNING_PROGRAM_STATUSES` below is what gates
  // the money steps, and it is still 'active' alone, so a closed or paused
  // program accrues nothing from this change.
  let q = supabase.from('affiliate_programs').select('id, company_entity_id, name, status').in('status', SWEPT_PROGRAM_STATUSES);
  if (onlyProgramId) q = q.eq('id', onlyProgramId);
  if (Array.isArray(onlyCompanyIds)) q = q.in('company_entity_id', onlyCompanyIds);
  const { data: programs, error } = await q;
  if (error) throw new Error(`affiliate_programs: ${error.message}`);

  // EARNING PROGRAMS FIRST, and the chained run visits only those.
  //
  // Two reasons, both found reviewing this change:
  //  * An order belongs to the program that records it FIRST -- the resolver's
  //    upsert keeps the row it finds and only counts the loser as a
  //    cross-program conflict -- and nothing stops a closed program and a
  //    live one sharing a code's text (closing a program retires nothing). A
  //    live rep's commission must not be lost to a program that cannot pay,
  //    so the program that can pay goes first.
  //  * The chained run fires on every sync, up to twelve times a day, and a
  //    closed program's orders are not urgent: it stays on the money
  //    programs, and the nightly sweep is what records the rest.
  const swept = (programs || [])
    .filter((p) => source === 'nightly' || EARNING_PROGRAM_STATUSES.includes(p.status))
    .sort((a, b) => Number(EARNING_PROGRAM_STATUSES.includes(b.status)) - Number(EARNING_PROGRAM_STATUSES.includes(a.status)));

  const lookupDone = new Set();               // companies whose customer lookup this run refreshed
  const summarised = new Set();               // companies whose order sources this run summarised
  const to = dayOffset(now(), -1);            // tomorrow (UTC) covers every zone's today
  const from = dayOffset(now(), lookbackDays);
  for (const p of swept) {
    summary.programs += 1;
    const started = now().toISOString();
    // A program that is not active is RECORDED only: its orders are matched
    // to its codes and links, and no commission is accrued on them. The
    // stored record says which of the two this run was, so "no entries" on a
    // closed program reads as the rule rather than as a run that did nothing.
    const earns = EARNING_PROGRAM_STATUSES.includes(p.status);
    // `source` is in the stored record so a short chained run cannot be read
    // as the nightly sweep having covered 45 days.
    let status = 'success', result = { program_id: p.id, from, to, source, program_status: p.status ?? null, recorded_only: !earns };
    try {
      const r1 = await supabase.rpc('affiliate_resolve_attributions', { p_program: p.id, p_from: from, p_to: to });
      if (r1.error) throw new Error(`resolve: ${r1.error.message}`);
      // Accrual runs for every program this run records, active or not. It
      // is the DATABASE that refuses a new commission on a program that is
      // not active (20261210190000, the same rule a paused rep has had since
      // 20261204090000), because the reversal and the accrual are the same
      // step: skipping the call on a closed program would leave an in-window
      // refund permanently payable -- the resolver above has already written
      // the reduced base onto the attribution, so the any-age re-read below
      // finds nothing to disagree with and never takes the money back.
      // Payout blocks (20261213060000), BETWEEN resolve and accrual and never
      // beside them: resolve has just written each order's earning basis, this
      // turns the matched ones into a known ZERO, and the accrual below is what
      // appends the reversal. Running it after accrual would leave the money
      // payable for a night; running it before resolve would be overwritten by
      // it. Before the migration is applied the function does not exist, which
      // is not a failure -- and a program with no active rules is one cheap
      // query that writes nothing.
      const rb = await supabase.rpc('affiliate_apply_payout_blocks', { p_program: p.id, p_from: from, p_to: to });
      if (rb.error) {
        const missing = rb.error.code === 'PGRST202'
          || (/affiliate_apply_payout_blocks/.test(rb.error.message || '') && /not find|does not exist/i.test(rb.error.message || ''));
        if (!missing) throw new Error(`payout blocks: ${rb.error.message}`);
      } else if (rb.data) {
        result.payout_blocks = rb.data;
      }
      const r2 = await supabase.rpc('affiliate_accrue_commissions', { p_program: p.id, p_from: from, p_to: to });
      if (r2.error) throw new Error(`accrue: ${r2.error.message}`);
      result = { ...result, orders_recorded: r1.data?.rows_written ?? null, entries_accrued: r2.data?.entries_accrued ?? 0,
        entries_reduced: r2.data?.entries_reduced ?? 0, net_amount_cents: r2.data?.net_amount_cents ?? 0 };
      // Refunds and cancellations on credited orders of ANY age, and on
      // orders whose code was since retired (20261119040000): the window above
      // only re-reads recent orders, by order date, through active codes. The
      // nightly sweep only -- chained runs stay short. Before the migration is
      // applied the function does not exist, which is not a failure.
      if (source === 'nightly') {
        const rr = await supabase.rpc('affiliate_refresh_credited_orders', { p_program: p.id });
        if (rr.error) {
          const missing = rr.error.code === 'PGRST202' || /affiliate_refresh_credited_orders/.test(rr.error.message || '') && /not find|does not exist/i.test(rr.error.message || '');
          if (!missing) throw new Error(`refresh credited: ${rr.error.message}`);
        } else if (rr.data) {
          result.credited_refresh = rr.data;
          summary.entries_reduced += Number(rr.data.entries_reduced) || 0;
        }
      }
      // The order-source summary the payout block SUGGESTIONS read
      // (20261214080000). Once per company per run, nightly only: it reads the
      // whole store's journeys, which is far too heavy for the chained run
      // that fires on every sync, and it feeds a panel rather than a payout.
      //
      // ONE RPC PER DAY, under a wall-clock budget. A loop inside the function
      // would share ONE statement timeout, so a first 90-day backfill that ran
      // out of time would roll back every day it had already written; one day
      // per call commits as it goes and the days already written are the
      // cursor, so the next night resumes where this one stopped. A day that
      // fails is simply still pending tomorrow.
      //
      // Its failure is recorded and changes nothing else on the run -- a
      // missing suggestion must never cost a commission. Before the migration
      // is applied the functions do not exist, which is not a failure.
      if (source === 'nightly' && !summarised.has(p.company_entity_id)) {
        summarised.add(p.company_entity_id);
        const summary = await summariseOrderSources(supabase, p.company_entity_id, { log, now });
        if (summary) result.source_summary = summary;
      }
      // Product seeding (20261113093000): seed purchases, progress, the
      // payback (written once, to the ledger) and expiry. After accrual, so
      // it reads the orders this run just credited. Its own failure is
      // recorded on the run and does not undo the commissions above; before
      // the migration is applied the function does not exist, which is not
      // a failure.
      // Seeding pays a rep back, so it follows the money rule: active only.
      const r3 = earns ? await supabase.rpc('affiliate_seed_sweep', { p_program: p.id }) : { data: null };
      if (r3.error) {
        const missing = r3.error.code === 'PGRST202' || /affiliate_seed_sweep/.test(r3.error.message || '') && /not find|does not exist/i.test(r3.error.message || '');
        if (!missing) { status = 'error'; summary.failed += 1; result.seeding_error = r3.error.message; }
      } else if (r3.data) {
        result.seeding = r3.data;
      }
      // The past-customer badge on this program's prospects. Nightly only:
      // it is a recruiting aid, not a money step, and a chained sync run has
      // nothing new for it. Its failure is recorded and changes nothing else
      // on the run -- a missing badge must never cost a commission. A program
      // that is not recruiting has no prospects to badge, so it is skipped
      // with the other non-recording steps.
      if (source === 'nightly' && earns) {
        try {
          result.customer_match = await refreshAndMatchCustomers({
            supabase, program: p, now,
            // Two programs in one company share one customer lookup, so it is
            // refreshed once per run and then only the prospects differ.
            refreshLookup: !lookupDone.has(p.company_entity_id),
          });
          lookupDone.add(p.company_entity_id);
        } catch (err) {
          result.customer_match = { error: String(err?.message || err) };
          log(`[affiliate-commissions] ${p.id} customer match failed (commissions unaffected): ${result.customer_match.error}`);
        }
      }
      summary.entries_accrued += Number(result.entries_accrued) || 0;
      summary.entries_reduced += Number(result.entries_reduced) || 0;
      log(`[affiliate-commissions] ${p.id}: ${logJson(result)}`);
    } catch (err) {
      status = 'error';
      summary.failed += 1;
      result = { ...result, error: String(err?.message || err) };
      log(`[affiliate-commissions] ${p.id} failed: ${result.error}`);
    }
    const { error: jErr } = await supabase.from('sync_jobs').insert({
      company_entity_id: p.company_entity_id, job_type: 'affiliate_commissions', status,
      started_at: started, finished_at: now().toISOString(), result,
    });
    if (jErr) log(`[affiliate-commissions] sync_jobs record failed: ${jErr.message}`);
  }

  if (deliverNotices) {
    try { summary.notices = await deliverNotices(); }
    catch (err) { summary.failed += 1; summary.notices = { error: String(err?.message || err) }; }
  }
  return summary;
}

// ── Past-customer badge (20261123210000) ────────────────────────────────────
//
// Keeps the company's customer lookup current and then badges the program's
// prospects. Two rules shape this:
//
//   * Every call shares the 8s API statement timeout, so the lookup is built
//     in WINDOWS of order dates. A nightly run refreshes the last few days and
//     walks a few older windows, so a company with ten years of orders fills
//     in over a few nights instead of timing out on the first.
//   * None of it can touch the money steps above. Its failure is recorded on
//     the run and nothing else.
// Windows are short because the cost of one is set by how many customers
// ordered inside it, and every caller shares the 8s API statement timeout.
// Measured on production 2026-11-23: a week of Baseballism's orders touches
// ~11,900 customers, so a week is not a small window for a big store.
export const CUSTOMER_WINDOW_DAYS = 3;          // the nightly top-up
export const CUSTOMER_BACKFILL_DAYS = 30;       // one backfill window
export const CUSTOMER_BACKFILL_WINDOWS = 4;     // per run
export const CUSTOMER_WINDOW_SPLITS = 5;        // halvings before a window gives up

export async function refreshAndMatchCustomers({ supabase, program, now = () => new Date(), windows = CUSTOMER_BACKFILL_WINDOWS, refreshLookup = true }) {
  const out = { windows: 0, customers_total: null, matched: null };
  const iso = (d) => new Date(d).toISOString();
  if (!refreshLookup) return matchOnly({ supabase, program, out });

  // A window that fails -- a statement timeout on a busy store's week is the
  // realistic way -- is halved and tried again, rather than losing the whole
  // run. Each half is an independent, idempotent call.
  const refreshWindow = async (sinceMs, untilMs, depth = 0) => {
    const args = { p_company: program.company_entity_id, p_since: iso(sinceMs) };
    if (untilMs != null) args.p_until = iso(untilMs);
    const r = await supabase.rpc('refresh_company_customer_profiles', args);
    if (!r.error) {
      out.windows += 1;
      if (r.data?.customers_total != null) out.customers_total = r.data.customers_total;
      return r;
    }
    if (missingFunction(r.error, 'refresh_company_customer_profiles')) return { notInstalled: true };
    const span = (untilMs ?? now().getTime()) - sinceMs;
    if (depth >= CUSTOMER_WINDOW_SPLITS || span <= 86400000) throw new Error(`customer lookup: ${r.error.message}`);
    out.splits = (out.splits || 0) + 1;
    const mid = sinceMs + Math.floor(span / 2);
    // NEWEST half first. `covered_from` is moved back by every successful
    // call, so a half that fails must never sit NEWER than coverage already
    // claimed: oldest-first meant a succeeding old half followed by a failing
    // new half recorded the whole window as covered, and the skipped middle
    // was never rebuilt -- a customer whose only orders fall in it carries no
    // past-customer badge for good. Newest-first makes every claim contiguous
    // with the frontier it started from, so a failure just stops the walk.
    const upper = untilMs ?? now().getTime();
    await refreshWindow(mid, upper, depth + 1);
    return refreshWindow(sinceMs, mid, depth + 1);
  };

  // 1. The recent window, every run. Before the migration is applied the
  // function does not exist, which is not a failure: the prospects simply
  // carry no badge yet.
  const top = await refreshWindow(now().getTime() - CUSTOMER_WINDOW_DAYS * 86400000, null);
  if (top?.notInstalled) return { skipped: 'not_installed' };

  // 2. A few older windows, until the lookup reaches the company's first
  //    order. `covered_from` is stored state, not a derived minimum: a
  //    customer touched by a recent window can have a first order years
  //    earlier, which would read as coverage the build never did.
  const { data: state } = await supabase.from('company_customer_profile_state')
    .select('covered_from').eq('company_entity_id', program.company_entity_id).maybeSingle();
  const { data: oldest } = await supabase.from('shopify_orders')
    .select('shopify_created_at').eq('company_entity_id', program.company_entity_id)
    .not('shopify_created_at', 'is', null)
    .order('shopify_created_at', { ascending: true }).limit(1).maybeSingle();
  const floor = oldest?.shopify_created_at ? new Date(oldest.shopify_created_at).getTime() : null;
  let frontier = state?.covered_from ? new Date(state.covered_from).getTime() : now().getTime();
  // A backfill window that cannot be made to fit stops the WALK, not the run:
  // the recent window above is what this program's new prospects are matched
  // against, and the next run tries the older window again.
  try {
    for (let i = 0; i < windows && floor != null && frontier > floor; i += 1) {
      const since = Math.max(floor, frontier - CUSTOMER_BACKFILL_DAYS * 86400000);
      await refreshWindow(since, frontier);
      if (since <= floor) { out.history_complete = true; break; }
      frontier = since;
    }
  } catch (err) {
    out.backfill_error = String(err?.message || err);
  }

  // 3. The prospects of this program only. The customer base is never scanned
  //    looking for creators; that is both the wrong direction and the
  //    expensive one.
  return matchOnly({ supabase, program, out });
}

async function matchOnly({ supabase, program, out }) {
  const m = await supabase.rpc('affiliate_match_prospect_customers', { p_program: program.id });
  if (m.error) {
    if (missingFunction(m.error, 'affiliate_match_prospect_customers')) return { ...out, skipped: 'matcher_not_installed' };
    throw new Error(`prospect match: ${m.error.message}`);
  }
  out.matched = m.data ?? null;
  return out;
}

function missingFunction(error, name) {
  return error.code === 'PGRST202'
    || (new RegExp(name).test(error.message || '') && /not find|does not exist/i.test(error.message || ''));
}
