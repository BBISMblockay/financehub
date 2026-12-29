// Affiliate Studio staff page. Every read is the caller's own session under
// RLS; every write is either a plain row write the policies allow, or one of
// the gated SECURITY DEFINER functions, which re-check the caller. Nothing in
// this file is a permission: hiding a button is convenience, the database
// decides. Pure logic (money, CSV, validation, labels) is in studio-core.js.
import {
  formatMoney, minorUnits, parseMajorToMinor, describeCommission, basisLabel, validateProgram, slugify,
  toCsv, IMPORT_TEMPLATE, fillTemplate, outreachTemplate, templateRow, prospectEditRow, asWebUrl, liveCodeCount, affiliatePhotoUrl, OUTREACH_HEADER, outreachRows, sha256Hex, PAYOUT_HEADER, payoutRows,
  linkUrl, affiliateLink, storeLinkFor, applyUrl, stageLabels, safeHref, SEARCH_COUNTRIES, SEARCH_LANGUAGES, countryName, languageName, friendlySearchError,
  parseCsv, parseRepImport, REP_IMPORT_TEMPLATE, chunk, runKindLabel, followersFrom, creatorStats, prospectPhotoUrl, sourceLabel, pastCustomerBadge,
  dayShift, dayDiff, lastFriday, nextFriday, ovWindow, ovOtherCurrencyOrders, ovLedgerTotal, ovWeekly, ovUnpaid,
  pagedCollect, OV_PAGE_SIZE,
  ovWeeklySellers, ovPerAffiliate, ovReachOut, ovMessage, OV_REASONS, OV_EARNING_BASES, displayImage, suggestCode, seedView,
  customerQuerySpec, customerConsentView, CUSTOMER_CONSENTS, CUSTOMER_PAGE_SIZE, CUSTOMER_SORTS,
  identityKeys, groupPeople, dropClosedRows, assignedProspectRow,
  customerOutreachTemplate, customerSuppressed, customerProspectRow, customerContactPath, customerNoPathReason, customerDisplayName, customerOrdersLine, customerTemplateRow,
  customerSocialView, customerScanLine, huntLine, huntProgress, LIKELY_SCORE, liveScan, scanTermsFromRead, huntCounts,
  researchPhase, discoveryRunLine, fmtElapsed, RESEARCH_STALE_MS, prospectIsNew, newFoundCount,
  postPlatform, postEmbed, tiktokEmbed, postStats, compactCount, clockDuration, POST_SORTS, sortPosts, offerOpen, postNeedsStats, parseSiloPeople, askSources,
  attributionVerdict, BLOCK_KINDS, BLOCK_KIND_LABEL, BLOCK_MATCH_MODES, blockWhere,
  suggestionWhy, suggestionRule,
  PEOPLE_STAGES, PEOPLE_STAGE_LABEL, peopleLine, stageCounts, nextStep,
  sortRowsBy, affiliateReportingScope,
  isLiveCode, linkCodeRow,
} from './studio-core.js';

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (s) => (s ? String(s).slice(0, 10) : '—');
const fmtTime = (s) => (s ? new Date(s).toLocaleString() : '—');
// A link to a stored URL, or the text alone when the URL is not http(s).
const ext = (u, label) => { const h = safeHref(u); return h ? `<a class="af-link" href="${esc(h)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : esc(label); };
const num = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US'));
// "1 payout", "2 payouts": the Money tab reads as words, not "payout(s)".
const plural = (n, one, many = `${one}s`) => `${num(n)} ${Number(n) === 1 ? one : many}`;

function setStatus(msg, type = 'info', ms = 0) {
  const el = $('status');
  // It floats over the page now, so a press dismisses it.
  if (!el.dataset.dismiss) { el.dataset.dismiss = '1'; el.addEventListener('click', () => { el.hidden = true; }); }
  el.className = `bcn-status bcn-status--${type}`;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(setStatus.t);
  if (ms) setStatus.t = setTimeout(() => { el.hidden = true; }, ms);
}

const cfg = window.__SILO_CONFIG__ || {};
if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
  setStatus('Missing Supabase config — check pages/config.js', 'neg');
  throw new Error('missing config');
}
const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
const { data: { session } } = await db.auth.getSession();
if (!session) {
  location.href = '/pages/login.html?next=' + encodeURIComponent('/v2/affiliates/index.html');
  throw new Error('no session');
}
const me = session.user;
const co = (await cfg.ensureActiveCompany?.(db)) || null;

const { data: myProfile } = await db.from('profiles').select('role').eq('id', me.id).maybeSingle();
window.SiloChrome?.mount({
  appEl: '#silo-app', active: 'marketing/affiliates',
  user: { email: me.email || '', role: myProfile?.role ? String(myProfile.role) : 'user' },
  crumbs: ['Marketing', 'Affiliate Studio'], supabaseClient: db,
});

if (!co?.id) {
  setStatus('Pick a company first: Affiliate Studio works on one company at a time.', 'neg');
  throw new Error('no company');
}
const CO = co.id;

const [{ data: canManage }, { data: canApprove }] = await Promise.all([
  db.rpc('can_manage_affiliate_programs'), db.rpc('can_approve_affiliate_commissions'),
]);
const MANAGE = canManage === true;
const MONEY = canApprove === true;
// Earnings, payouts and PayPal addresses are read only by Studio managers and
// finance (20261119070000). Anyone else sees the program, not the money.
const SEES_MONEY = MANAGE || MONEY;
if (!MANAGE) setStatus('You can view Affiliate Studio. Changing it needs Affiliate Studio access (an owner or executive can grant it on the Program tab).', 'info');

// ── Errors and writes ────────────────────────────────────────────────────
function friendly(err) {
  const m = String(err?.message || err || 'Something went wrong');
  if (err?.code === '42501' || /not permitted|permission denied|row-level security/i.test(m)) return 'You do not have permission for that. ' + m.replace(/^[a-z_]+: /, '');
  if (err?.code === '23505' || /duplicate key|unique/i.test(m)) return 'That already exists. ' + (err?.details || '');
  // The ledger speaks in cents; say it in money.
  const min = /(\d+) is below the program minimum of (\d+)/.exec(m);
  if (min) return `${money(+min[1])} owed is under the ${money(+min[2])} payout minimum. Lower it in Setup to pay now.`;
  return m.replace(/^[a-z_]+: /, '');
}
const must = ({ data, error }) => { if (error) throw error; return data; };
// An RLS-refused UPDATE succeeds with zero rows; that is a refusal, by name.
async function updateRows(table, patch, match) {
  let q = db.from(table).update(patch);
  for (const [k, v] of Object.entries(match)) q = Array.isArray(v) ? q.in(k, v) : q.eq(k, v);
  const rows = must(await q.eq('company_entity_id', CO).select('id'));
  if (!rows?.length) throw new Error('Nothing was changed: the row was not found, or you do not have permission to change it.');
  return rows;
}
// Move a set of outreach drafts from one state to the next, and say which
// ones the database would not move. One statement for the common case; a
// refusal (the recipient went onto the do-not-contact list after the draft
// was written, and the drafts guard refuses to contact them) raises and so
// fails the whole statement, which is why the retry is row by row. Each row
// is independent, and a row that does not move is left exactly as it was.
async function moveDrafts(rows, patch, fromState) {
  const moved = []; const refused = [];
  if (!rows.length) return { moved, refused };
  try {
    // Only the rows this update really changed: one another person deleted or
    // sent meanwhile simply does not match, and is left out without an error
    // (review on #1334).
    const done = (await updateRows('affiliate_outreach_drafts', patch, { id: rows.map((x) => x.id), state: fromState })).map((r) => r.id);
    return { moved: rows.filter((x) => done.includes(x.id)), refused };
  } catch { /* a refusal fails the whole statement; find out which ones */ }
  for (const x of rows) {
    try { await updateRows('affiliate_outreach_drafts', patch, { id: x.id, state: fromState }); moved.push(x); }
    catch (e) { refused.push({ x, why: friendly(e) }); }
  }
  return { moved, refused };
}
// The deliverable half of an export: a personal sign-up link for each row,
// the file, and the batch stamped with what the file contains. A batch with
// no fingerprint was claimed and never delivered, which is what 'batch-finish'
// looks for. Returns how many rows carry no link.
async function deliverBatch(batchId, drafts, stamp, pg) {
  const links = {};
  for (const x of drafts) {
    if (!x.recipient_email) { links[x.id] = { error: 'No email address, so no personal link. Send the open-application link, or add their email first.' }; continue; }
    try { const out = await invoke('affiliate-invite', { action: 'signup_link', prospect_id: x.prospect_id }); links[x.id] = { url: out.signup_url, expires_at: out.expires_at }; }
    catch (e) { links[x.id] = { error: friendly(e) }; }
  }
  const csv = toCsv(OUTREACH_HEADER, outreachRows(drafts, links));
  await db.from('affiliate_outreach_batches').update({ row_count: drafts.length, fingerprint: await sha256Hex(csv) }).eq('id', batchId).eq('company_entity_id', CO);
  download(`outreach-${S.programs.find((x) => x.id === pg)?.slug || 'program'}-${String(stamp).slice(0, 10)}.csv`, csv);
  return Object.values(links).filter((l) => l.error).length;
}
// AI research runs in the background; the page watches its run row.
// RESEARCH_STALE_MS (studio-core.js) is how long a 'running' row is believed.
function researchSummary(r) {
  if (r.status !== 'ok') return `Research did not finish. ${friendlySearchError(r.error)}`;
  if (!r.prospects_new && !r.prospects_updated) return 'Research finished. No creators could be confirmed this time. Try a different focus.';
  return `Research finished: ${num(r.prospects_new || 0)} new creator(s)${r.prospects_updated ? `, ${num(r.prospects_updated)} refreshed` : ''}.`;
}
function watchResearch(runId) {
  S.watching = runId;
  const until = Date.now() + RESEARCH_STALE_MS;
  researchClock();
  const tick = async () => {
    if (S.watching !== runId) return;
    const { data } = await db.from('affiliate_discovery_runs').select('status, prospects_new, prospects_updated, error')
      .eq('id', runId).eq('company_entity_id', CO).maybeSingle();
    if (data && data.status !== 'running') {
      S.watching = null;
      autoRefreshMark(S.programId, true);
      await reload();
      setStatus(researchSummary(data), data.status === 'ok' ? 'pos' : 'neg', 10000);
      return;
    }
    if (Date.now() > until) {
      // The run row still says running with nothing behind it: the page says
      // so where the search was started, not only in a message that fades.
      S.watching = null;
      await reload().catch(() => {});
      setStatus('That search stopped before it finished. Nothing was added. Press Find creators to try again.', 'neg', 12000);
      return;
    }
    // Every few seconds, not every fifteen: a search that has just finished
    // should show its result while the person is still looking at it.
    setTimeout(tick, RESEARCH_POLL_MS);
  };
  setTimeout(tick, RESEARCH_POLL_MS);
}
// What was on the Discovery list when this person last looked at it, kept
// per person and per browser. Convenience only, so a browser that cannot
// store it simply never marks anything new, and a first visit starts clean
// instead of calling every creator new.
const seenKey = () => `silo.affiliates.discoveryseen.${CO}.${me.id}`;
function discoverySeen() {
  try { return Number(localStorage.getItem(seenKey())) || null; } catch (_) { return null; }
}
function markDiscoverySeen() {
  try { localStorage.setItem(seenKey(), String(Date.now())); } catch (_) { /* per-browser convenience only */ }
}
// The seconds on the running module, ticking once a second so the page is
// visibly alive between reads. It stops by itself when the module goes.
const RESEARCH_POLL_MS = 5000;
let researchTimer = null;
function researchClock() {
  clearInterval(researchTimer);
  researchTimer = setInterval(() => {
    const el = $('dFindElapsed');
    const at = Number(el?.dataset.started) || 0;
    if (!el || !at) { clearInterval(researchTimer); researchTimer = null; return; }
    el.textContent = fmtElapsed(Date.now() - at);
  }, 1000);
}


// Creator photos and YouTube stats cost nothing to refresh, so nobody
// presses a button for them: a manager's visit runs both in the background,
// at most once per program every 12 hours in this browser (a finished
// research run clears that, so its creators are filled in straight away).
const AUTO_REFRESH_MS = 12 * 3600 * 1000;
const autoKey = (id) => `silo.affiliates.autorefresh.${id}`;
function autoRefreshDue(id) {
  try { return Date.now() - Number(localStorage.getItem(autoKey(id)) || 0) > AUTO_REFRESH_MS; } catch (_) { return true; }
}
function autoRefreshMark(id, clear = false) {
  try { if (clear) localStorage.removeItem(autoKey(id)); else localStorage.setItem(autoKey(id), String(Date.now())); } catch (_) { /* per-browser convenience only */ }
}
let autoRefreshing = null;
// Something typed and not yet saved, or a field in use, on the page.
function formDirty() {
  const a = document.activeElement;
  if (a && a.matches?.('input, textarea, select')) return true;
  // The open dialog counts too: its form is outside the panels (Blake
  // 2026-11-20), and a background refresh must still hold off while someone
  // is half way through it.
  return [...document.querySelectorAll('.af-panel input, .af-panel textarea, dialog[open] input, dialog[open] textarea')].some((el) =>
    (el.type === 'checkbox' || el.type === 'radio') ? el.checked !== el.defaultChecked : (el.type !== 'file' ? el.value !== el.defaultValue : !!el.files?.length));
}
async function autoRefreshCreators(id) {
  if (!MANAGE || !id || autoRefreshing === id || !autoRefreshDue(id)) return;
  // On People the page holds every program's creators; this program's only.
  const company = !!S.d?.company;
  const pros = (S.d?.prospects || []).filter((x) => !company || x.program_id === id);
  const wantPhotos = pros.some((x) => !prospectPhotoUrl(x.evidence));
  const wantStats = pros.some((x) => x.platform === 'youtube');
  if (!wantPhotos && !wantStats) return;
  autoRefreshing = id; autoRefreshMark(id);
  try {
    const [ph, st] = await Promise.all([
      wantPhotos ? invoke('affiliate-research', { action: 'refresh_photos', program_id: id }).catch(() => null) : null,
      wantStats ? invoke('affiliate-research', { action: 'refresh_stats', program_id: id }).catch(() => null) : null,
    ]);
    // Redraw only when something changed and the person is still on this program.
    // Never under someone's typing: a half-filled form (a payment reference,
    // a prospect by hand) would be redrawn empty. The new photos then show on
    // the next redraw instead.
    const quiet = () => (company ? companyScope() : S.programId === id) && !S.creating && S.tab !== 'program' && !formDirty();
    if (((ph?.stored || 0) + (st?.updated || 0)) > 0 && quiet()) {
      await loadPrograms(); await loadProgramData();
      // Checked again AFTER the reads: someone may have started typing while
      // they ran. The fresh data then shows on the next redraw instead.
      if (quiet()) render();
    }
  } finally { autoRefreshing = null; }
}

// The affiliate hears about a payment without anyone pressing a button.
// Fail-soft: the payment is recorded either way; the reply says if no email went.
const told = new Set();   // payouts this page already asked to announce
async function tellPayout(id) {
  const aff = (S.d?.payouts || []).find((x) => x.id === id)?.affiliate_id;
  if (!aff || told.has(id)) return '';
  told.add(id);
  try {
    const out = await invoke('affiliate-invite', { action: 'notify', affiliate_id: aff, kind: 'payout_status', payout_id: id });
    if (out.email === 'already_sent') return ' The affiliate was already emailed.';
    return out.email === 'sent' ? ' The affiliate was emailed.' : ` Not emailed: ${out.reason || out.email}.`;
  } catch (e) { return ` Not emailed: ${e.message}.`; }
}
// Every way a payout becomes paid (Record as paid, Send, Send all, a pending
// PayPal payment that settles later) ends in a reload, and this catches up:
// a payout paid in the last 14 days whose email is not done (and not in
// flight in the last 15 minutes) is announced. affiliate-invite claims the
// email in the database before sending, so two tabs cannot double it.
// Before 20261117040000 the fields are absent and nothing is sent.
const PAID_NOTICE_DAYS = 14;
async function announcePaidPayouts() {
  if (!MANAGE) return;
  const since = Date.now() - PAID_NOTICE_DAYS * 86400000;
  const due = (S.d?.payouts || []).filter((x) => x.status === 'marked_paid' && !told.has(x.id)
    && Object.prototype.hasOwnProperty.call(x, 'paid_notice_done_at') && x.paid_notice_done_at == null
    && (x.paid_notice_claimed_at == null || Date.now() - new Date(x.paid_notice_claimed_at).getTime() > 15 * 60000)
    && x.marked_paid_at && new Date(x.marked_paid_at).getTime() >= since);
  for (const x of due) await tellPayout(x.id);
}
// Same for a code a person added that is live now.
async function tellCodes(aff) {
  try {
    const out = await invoke('affiliate-invite', { action: 'notify', affiliate_id: aff, kind: 'codes_and_links' });
    return out.email === 'sent' ? ' The affiliate was emailed their code.' : ` Not emailed: ${out.reason || out.email}.`;
  } catch (e) { return ` Not emailed: ${e.message}.`; }
}

// SILO makes waiting codes in the brand's Shopify (affiliate-invite). Each
// code it cannot make stays waiting -- for a reconnect, a store pick, or the
// brand's own AI -- and the message says which.
// Ending a code in SILO also turns it off in Shopify (audit 2026-11-18), so
// it stops working at checkout. A failure is said, never hidden: the code row
// then offers "Turn off in Shopify" again.
async function endInShopify(ids) {
  ids = (ids || []).filter(Boolean);
  if (!ids.length) return '';
  // In batches of 25 (the function's limit), and every id must come back
  // with an outcome: one missing is reported as still on, never as done.
  let results = [];
  try {
    for (const part of chunk(ids, 25)) results = results.concat((await invoke('affiliate-invite', { action: 'end_shopify_codes', code_ids: part }))?.results || []);
  } catch (e) { return `Could not turn ${results.length ? 'all of them' : 'it'} off in Shopify yet (${e.message}). Press Turn off in Shopify on the code.`; }
  const answered = new Set(results.map((r) => r.code_id));
  for (const id of ids) if (!answered.has(id)) results.push({ code_id: id, status: 'unanswered', reason: 'no answer from Shopify for one code; press Turn off in Shopify on it' });
  const n = (k) => results.filter((r) => r.status === k).length;
  const parts = [];
  if (n('ended')) parts.push(`${num(n('ended'))} turned off in Shopify.`);
  if (n('manual')) parts.push(`${num(n('manual'))} made by hand: turn it off in Shopify yourself.`);
  const bad = results.find((r) => !['ended', 'manual'].includes(r.status));
  if (bad) parts.push(`Still on in Shopify: ${bad.reason || bad.status}.`);
  return parts.join(' ');
}
async function makeInShopify(ids) {
  ids = (ids || []).filter(Boolean);
  if (!ids.length) return 'Nothing is waiting.';
  const out = await invoke('affiliate-invite', { action: 'create_shopify_codes', code_ids: ids });
  return shopifyCodesMessage(out?.results || []);
}
// A schedule is written into SHOPIFY the moment it is saved, moved or
// cancelled (Blake 2026-12-03: "what if the code wasn't working when
// scheduled for that day"). A discount is live or not by its dates, so SILO
// sets the dates and the store turns the code off, or back on, at midnight on
// the day by itself -- exactly, with no run to be late.
//
// Best effort on purpose: the days are already saved in SILO and the
// two-hourly run still applies them, so a store that will not answer costs
// sharpness, never the schedule. That is said plainly rather than hidden.
async function armSchedules(ids) {
  ids = (ids || []).filter(Boolean);
  if (!ids.length) return { why: '', failed: [] };
  let results = [];
  try {
    for (const part of chunk(ids, 25)) results = results.concat((await invoke('affiliate-invite', { action: 'arm_shopify_code_schedules', affiliate_ids: part }))?.results || []);
  } catch (e) { return { why: e.message, failed: ids }; }
  // 'manual' is a code the brand made itself: theirs to date, nothing owed.
  // 'ended', 'not_yours' and 'not_found' are affiliates with nothing to arm.
  const failed = [];
  let why = '';
  const add = (id, reason) => { if (!failed.includes(id)) failed.push(id); why = why || reason; };
  for (const r of results) {
    if (r.status === 'codes_unread') { add(r.affiliate_id, r.reason || r.status); continue; }
    for (const c of (r.codes || [])) if (!['armed', 'paused', 'manual'].includes(c.status)) add(r.affiliate_id, c.reason || c.status);
  }
  // An affiliate the function never answered for is not assumed done.
  const answered = new Set(results.map((r) => r.affiliate_id));
  for (const id of ids) if (!answered.has(id)) add(id, 'no answer from Shopify for one of them');
  return { why, failed };
}

/**
 * The days are saved, then written into Shopify. When that write fails, what
 * happens next depends on what the store was already holding (review cycle 1
 * of #1483):
 *
 * - Nothing armed before, new days saved: the store holds nothing wrong and
 *   the two-hourly run applies the days on the day. Keep the save.
 * - Something armed before, and this cancels or MOVES it: the store still
 *   holds the old cutoff, and the run only ever visits affiliates with a date
 *   set -- so a cancellation it could not write is a code that still dies on
 *   a day nobody can see any more. The days go back exactly as they were, so
 *   SILO and the store agree again, and this is reported as NOT done.
 */
async function saveSchedule(ids, patch, prev) {
  await updateRows('affiliates', { ...patch, changed_by: me.id }, { id: ids });
  const { why, failed } = await armSchedules(ids);
  if (!failed.length) return '';
  const back = prev.filter((x) => failed.includes(x.id) && (x.pause_on || x.resume_on));
  if (!back.length) return `Shopify was not told the dates (${why}), so the two-hourly run applies the day instead.`;
  const groups = new Map();
  for (const x of back) {
    const k = `${x.pause_on}|${x.resume_on}`;
    if (!groups.has(k)) groups.set(k, { pause_on: x.pause_on, resume_on: x.resume_on, ids: [] });
    groups.get(k).ids.push(x.id);
  }
  try {
    for (const g of groups.values()) await updateRows('affiliates', { pause_on: g.pause_on, resume_on: g.resume_on, changed_by: me.id }, { id: g.ids });
  } catch (e) {
    return `Shopify would not take the change (${why}), and SILO could not put the old schedule back either (${e.message}). Check the schedule.`;
  }
  // The days are back; now the STORE has to agree with them again. Arming a
  // selection is one call per affiliate and one write per code, so part of it
  // can have succeeded before another part was refused -- a code whose cutoff
  // really was removed must not be left disagreeing with the day SILO has just
  // gone back to (review cycle 2 of #1483).
  const again = await armSchedules(back.map((x) => x.id));
  if (again.failed.length) {
    return `Shopify would not take the change (${why}), and the old days could not be written back to the store either (${again.why}). SILO still holds them, so the two-hourly run applies the day. Try again.`;
  }
  return `Shopify would not take the change (${why}), so ${back.length === 1 ? 'that schedule is' : `${num(back.length)} schedules are`} still exactly as before. Try again.`;
}
// Pausing an affiliate switches their code off at checkout too, and resuming
// puts it back with the window SILO holds (Blake 2026-12-02: "would need bulk
// pausing for affiliate codes"). Reported, never hidden: a code the store
// would not change says so, and the affiliate's own status is already saved,
// so pressing Pause again only retries Shopify.
async function setCodesActive(ids, on) {
  ids = (ids || []).filter(Boolean);
  if (!ids.length) return '';
  const want = on ? 'resumed' : 'paused';
  let results = [];
  try {
    for (const part of chunk(ids, 25)) results = results.concat((await invoke('affiliate-invite', { action: 'set_shopify_codes_active', code_ids: part, active: on }))?.results || []);
  } catch (e) { return `Shopify was not told (${e.message}); the code is still ${on ? 'off' : 'on'} there. Press ${on ? 'Resume' : 'Pause'} again.`; }
  // Every id gets an outcome: one missing is reported, never assumed done.
  const answered = new Set(results.map((r) => r.code_id));
  for (const id of ids) if (!answered.has(id)) results.push({ code_id: id, status: 'unanswered', reason: 'no answer from Shopify for one code' });
  const n = (k) => results.filter((r) => r.status === k).length;
  const parts = [];
  if (n(want)) parts.push(`${num(n(want))} code(s) ${on ? 'back on' : 'off'} in Shopify.`);
  if (n('manual')) parts.push(`${num(n('manual'))} made by hand: turn ${on ? 'it back on' : 'it off'} in Shopify yourself.`);
  // 'ended' and 'not_live' are codes that are no longer live at all; the
  // reload shows that, and nothing is owed on them.
  const bad = results.find((r) => !['manual', 'ended', 'not_live', want].includes(r.status));
  if (bad) parts.push(`${on ? 'Still off' : 'Still on'} in Shopify: ${bad.reason || bad.status}.`);
  return parts.join(' ');
}
// What a pause or a resume owes Shopify, for one affiliate or for a bulk
// selection. The affiliates' own rows are already saved when this runs, so a
// store that cannot be reached leaves SILO right and Shopify owed, and the
// same press puts it right. Paused: every live code off. Active: every paused
// code back on, and any code still waiting made (turning an affiliate on
// queues their first code with affiliate_queue_first_code -- made now, not
// overnight).
async function affiliateCodesFollow(ids, s) {
  if (s === 'terminated') return '';
  const who = ids.length === 1 ? 'Affiliate' : `${num(ids.length)} affiliates`;
  if (s !== 'active' && s !== 'paused') return `${who} ${s}.`;
  const codes = must(await db.from('affiliate_codes').select('id, status, paused_at').eq('company_entity_id', CO).in('affiliate_id', ids).in('status', ['active', 'pending'])) || [];
  const live = codes.filter((c) => c.status === 'active').map((c) => c.id);
  if (s === 'paused') return `${who} paused. ${await setCodesActive(live, false)}`.trim();
  const waiting = codes.filter((c) => c.status === 'pending').map((c) => c.id);
  // A code somebody paused ON ITS OWN stays off: resuming the person is not
  // an instruction about that code, and switching it back on silently is how
  // a retired-in-spirit code goes live again (20261217223500).
  const held = codes.filter((c) => c.status === 'active' && c.paused_at).length;
  const back = `${await setCodesActive(codes.filter((c) => c.status === 'active' && !c.paused_at).map((c) => c.id), true)}${held ? ` ${num(held)} code(s) stay paused on their own.` : ''}`.trim();
  return `${who} active. ${back} ${waiting.length ? await makeInShopify(waiting) : ''}`.replace(/\s+/g, ' ').trim();
}
function shopifyCodesMessage(results) {
  // A 'filled' result is one STORE of an already live code catching up -- a
  // store that refused before, or one the brand ticked since. Counted on its
  // own line, so "live in Shopify" stays a count of codes.
  const fills = (results || []).filter((r) => r.filled);
  results = (results || []).filter((r) => !r.filled);
  const n = (k) => results.filter((r) => k.includes(r.status)).length;
  const made = n(['created', 'adopted']);
  const parts = [];
  if (made) parts.push(`${num(made)} code(s) live in Shopify.`);
  // Live, but not in every store the program sells through. Said plainly:
  // the rest are retried, and the code's row names the store.
  const partial = results.find((r) => r.status === 'partial');
  if (partial) parts.push(`${num(n(['partial']))} live in some of this program's stores: ${partial.reason}.`);
  const scope = results.find((r) => r.status === 'needs_scope');
  if (scope) parts.push(`${num(n(['needs_scope']))} waiting: ${scope.reason || 'reconnect Shopify in Integrations so SILO can make codes'}.`);
  const nostore = results.find((r) => r.status === 'no_store');
  if (nostore) parts.push(`${num(n(['no_store']))} waiting: ${nostore.reason || 'pick this program\'s Shopify store in Setup'}.`);
  const taken = results.find((r) => r.status === 'taken');
  if (taken) parts.push(`${num(n(['taken']))} waiting: ${taken.reason}.`);
  const noprod = results.find((r) => r.status === 'no_product');
  if (noprod) parts.push(`${num(n(['no_product']))} waiting: ${noprod.reason}.`);
  const failed = results.filter((r) => r.status === 'failed');
  if (failed.length) parts.push(`${num(failed.length)} not made: ${failed[0].reason || 'Shopify said no'}.`);
  const fillOk = fills.filter((f) => ['created', 'adopted'].includes(f.status)).length;
  if (fillOk) parts.push(`${num(fillOk)} code(s) added to another store.`);
  const linked = fills.filter((f) => f.status === 'connected').length;
  if (linked) parts.push(`${num(linked)} already live as your own Shopify discount, connected.`);
  const fillBad = fills.find((f) => !['created', 'adopted', 'connected'].includes(f.status));
  if (fillBad) parts.push(`${esc(fillBad.code || 'One code')} is still not in ${esc(storeName(fillBad.shop || ''))}: ${fillBad.reason || fillBad.status}.`);
  return parts.join(' ') || 'Nothing was waiting.';
}

// ── A code across the program's stores (20261204010000) ───────────────────
// A program can sell through several Shopify stores -- a brand's online store
// and its retail stores, each its own Shopify with its own POS -- and a
// discount belongs to ONE store. So an affiliate's code is a discount in each
// of them, and "live" means live in all of them.

/** The stores a program sells through: its ticked list, else its one store. */
function programStores(programId) {
  const p = (S.programs || []).find((x) => x.id === programId) || prog();
  const picked = Array.isArray(p?.shop_domains) ? p.shop_domains.filter(Boolean) : [];
  if (picked.length) return [...new Set(picked.map((d) => String(d).toLowerCase()))];
  const st = Array.isArray(S.d?.stores) ? S.d.stores : [];
  return st.length === 1 ? [String(st[0]).toLowerCase()] : [];
}

/**
 * Where one code stands store by store. A code made before the per-store
 * records existed has its id on the code itself, and back then SILO only made
 * a code when the program had exactly ONE store -- so that is read as being
 * in that store, not as missing from it.
 */
function codeStores(c) {
  const want = programStores(c.program_id);
  // Not read at all (the all-programs view, or before the migration): nothing
  // is claimed about the stores, rather than "missing from every one of them".
  if (!Array.isArray(S.d?.codeShops)) return { want: [], byShop: {}, of: 0, missing: [], n: 0, paused: [] };
  const rows = S.d.codeShops.filter((x) => x.code_id === c.id);
  const byShop = Object.fromEntries(rows.map((r) => [String(r.shop_domain || '').toLowerCase(), r]));
  const legacy = want.length <= 1 && !rows.length && Boolean(c.shopify_discount_id);
  // The brand's own discount in a store (an imported code another app made)
  // is the code being there: it works at that checkout.
  const missing = legacy ? [] : want.filter((d) => !byShop[d]?.shopify_discount_id && !byShop[d]?.brand_discount_id);
  return { want, byShop, of: want.length, missing, n: want.length - missing.length,
    paused: want.filter((d) => byShop[d]?.shopify_paused_at) };
}

/** "in 3 stores", or which store is still owed the code, with the retry. */
function codeStoreLine(c) {
  const s = codeStores(c);
  if (s.of < 2 || c.status !== 'active') return '';
  if (!s.missing.length) return `<span class="af-sub">in ${num(s.of)} stores</span>`;
  const why = s.missing.map((d) => { const r = s.byShop[d]; return `${storeName(d)}${r?.shopify_create_error ? `: ${r.shopify_create_error}` : ''}`; }).join('; ');
  return `${pill(`in ${num(s.n)} of ${num(s.of)} stores`, 'warn')}<span class="af-muted">${esc(why)}</span>${MANAGE ? btn('Add to the rest', 'code-make', { id: c.id }, 'surface') : ''}`;
}

/** A short "· 1 of 2 stores" for a code pill, or nothing to say. */
function codeStoreTag(c) {
  const s = codeStores(c);
  return s.of > 1 && s.missing.length ? ` · ${s.n} of ${s.of} stores` : '';
}

// A preview link: 32 random bytes, URL-safe, the shape the portal accepts.
function previewToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function invoke(fn, body) {
  const { data: { session: s } } = await db.auth.getSession();
  const res = await fetch(`${cfg.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/${fn}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: `Bearer ${s?.access_token || ''}` },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || out.message || `The ${fn} service answered ${res.status}. It may not be deployed yet.`);
  return out;
}
// SILO can send from a mailbox now: one is connected and signed in, or there
// are several to pick from on the card.
const canMail = (snd) => !!(snd?.via || snd?.choices);
// Start a sign-in from Studio, returning here. A vendor whose application the
// workspace has not saved, or any other refusal SILO's own page can answer,
// goes to Ask SILO's connectors, where that form lives.
async function startMailSignIn(body) {
  // The sign-in comes back to the place it was started from.
  try { sessionStorage.setItem('silo.affiliates.mailReturn', S.tab); } catch { /* fine without */ }
  const { data: { session: s } } = await db.auth.getSession();
  let out = {};
  try {
    const res = await fetch(`${cfg.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/mcp-oauth-start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: `Bearer ${s?.access_token || ''}` },
      body: JSON.stringify({ ...body, from: 'affiliates' }),
    });
    out = await res.json().catch(() => ({}));
  } catch {
    throw new Error('SILO could not reach the sign-in service. Try again.');
  }
  if (out.url) {
    location.assign(out.url); return;
  }
  if (['needs_own_client', 'no_oauth', 'needs_key'].includes(out.code)) { location.assign('../silo-chat.html?tools=1'); return; }
  throw new Error(out.error || 'That sign-in could not be started.');
}
// The mailbox SILO would send outreach from: the caller's OWN connection, read
// by the action runner. Asked once a page load. `off` is a workspace whose
// actions are switched off, where offering Connect Gmail would be a door to
// nowhere; any other failure falls back to copying, which always works.
async function probeSender() {
  try {
    const { data: { session: s } } = await db.auth.getSession();
    const res = await fetch(`${cfg.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/silo-action-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: `Bearer ${s?.access_token || ''}` },
      body: JSON.stringify({ mode: 'outreach_sender' }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return { via: null, choices: null, off: out.code === 'actions_disabled' || res.status === 403 };
    return {
      via: out.via || null,
      choices: Array.isArray(out.choices) && out.choices.length ? out.choices : null,
      off: false,
      connectionId: out.connection_id || null,
      // Every mailbox SILO can send from, by connection id: two may share a
      // label, and the press must send from the one it showed.
      senders: Array.isArray(out.senders) ? out.senders
        : (out.via ? [{ connection_id: out.connection_id || null, label: out.via }] : []),
      // Signed out at the vendor: never a way to send, always a Sign in.
      lapsed: Array.isArray(out.lapsed) ? out.lapsed : [],
      connect: Array.isArray(out.connect) ? out.connect : [],
    };
  } catch {
    return { via: null, choices: null, off: false };
  }
}
// Prospects SILO emails an onboarding invite (affiliate-invite INVITE_SOURCES):
// added by hand, or applied. A creator a search found is sent a link by a person.
const INVITE_SOURCES = new Set(['manual', 'applied', 'imported']);
// Email the signup invite. When it did not go out, the link is shown to send by hand.
// `where` is the element beside the button that asked, so the link shows on the visible tab.
const notEmailedCard = (rows) => card('Invite not emailed: send this link', rows.map((x) => `<p>${x.name ? `<strong>${esc(x.name)}</strong>: ` : ''}${esc(x.out.reason || x.out.email || 'not sent')}. Valid until ${fmtTime(x.out.expires_at)}.</p><div class="bcn-field af-mono af-copy">${esc(x.out.signup_url || '')}</div>`).join(''));
async function sendInvite(id, to = null, where = 'signupOut') {
  const out = await invoke('affiliate-invite', { action: 'signup_link', prospect_id: id, email: true });
  if (out.emailed) return `Invite emailed to ${to || S.d.prospectById[id]?.contact_email || 'them'}.`;
  S.flash = { el: where, html: notEmailedCard([{ out }]) };
  return 'Invite not emailed. The link is below.';
}
// One action on many prospects. Each moves only from a state it may leave,
// exactly as its single button does; the rest are counted, not forced.
async function bulkProspects(ids, s) {
  const by = S.d.prospectById;
  const FROM = { approved: ['new', 'qualified', 'rejected'], rejected: ['new', 'qualified', 'approved'], suppressed: ['new', 'qualified', 'approved', 'invited'] };
  const ok = ids.filter((id) => by[id] && FROM[s]?.includes(by[id].status));
  const skipped = ids.length - ok.length;
  let done = 0; let invited = 0; let drafted = 0; let failed = 0; const unsent = [];
  if (s === 'suppressed') {
    for (const id of ok) { try { await A['prospect-suppress']({ id }); done += 1; } catch { failed += 1; } }
  } else if (ok.length) {
    const now = new Date().toISOString();
    for (const part of chunk(ok, 100)) {
      const rows = await updateRows('affiliate_prospects', { status: s, reviewed_by: me.id, reviewed_at: now, changed_by: me.id }, { id: part });
      done += rows.length;
    }
    if (s === 'approved') {
      // Same follow-up as approving one: an invite for someone added by hand
      // or who applied, a drafted message for a creator a search found.
      const live = new Set(S.d.drafts.filter((x) => ['draft', 'approved', 'exported'].includes(x.state)).map((x) => x.prospect_id));
      for (const id of ok) {
        const x = by[id];
        try {
          if (INVITE_SOURCES.has(x.source) && x.contact_email) { const out = await invoke('affiliate-invite', { action: 'signup_link', prospect_id: id, email: true }); if (out.emailed) invited += 1; else unsent.push({ name: x.display_name || x.handle || x.contact_email, out }); }
          else if (!live.has(id)) { await A['draft-create']({ id }); drafted += 1; }
        } catch { failed += 1; }
      }
    }
  }
  S.sel.clear();
  if (unsent.length) S.flash = { el: 'signupOut', html: notEmailedCard(unsent) };
  const word = { approved: 'Approved', rejected: 'Rejected', suppressed: 'Added to do-not-contact:' }[s];
  return `${word} ${num(done)}.${invited ? ` ${num(invited)} invite(s) emailed.` : ''}${unsent.length ? ` ${num(unsent.length)} invite(s) not emailed: links below.` : ''}${drafted ? ` ${num(drafted)} message(s) queued to send.` : ''}${skipped ? ` ${num(skipped)} skipped (already ${s === 'approved' ? 'approved or further' : 'past that step'}).` : ''}${failed ? ` ${num(failed)} could not be finished.` : ''}`;
}
// Adds a person to another program: their own row there, with who they are
// and the evidence but none of the first program's decisions. Returns that
// row's id. If they are already there (another tab, or a row the page had not
// loaded), that row is used rather than a second one.
async function assignToProgram(id, programId, status = 'approved') {
  const x = S.d?.prospectById?.[id];
  const p = S.programs.find((y) => y.id === programId);
  if (!x || !p) throw new Error('Pick a program first.');
  const keys = new Set(identityKeys(x));
  const same = (r) => identityKeys(r).some((k) => keys.has(k));
  const there = (S.d.prospects || []).find((r) => r.program_id === p.id && same(r));
  if (there) return there.id;
  const row = assignedProspectRow(x, p.id, status);
  try {
    return must(await db.from('affiliate_prospects').insert({
      ...row, company_entity_id: CO,
      ...(status === 'new' ? {} : { reviewed_by: me.id, reviewed_at: new Date().toISOString() }),
      created_by: me.id, changed_by: me.id,
    }).select('id').single()).id;
  } catch (e) {
    if (e?.code !== '23505') throw e;
    // Already in that program: find that row by the same identity.
    const { data } = await db.from('affiliate_prospects').select('*').eq('company_entity_id', CO).eq('program_id', p.id).limit(2000);
    const made = (data || []).find(same);
    if (!made) throw e;
    return made.id;
  }
}
// The program an import is for: the dialog's picker when there is more than
// one, otherwise the program in view.
function impProgram() {
  const picked = $('impProg')?.value;
  const id = picked || S.imp?.program || S.programId;
  if (!id) throw new Error('Pick a program first.');
  return id;
}
// The import grid lives in the DOM while it is being typed into, so that a
// keystroke never re-renders the dialog under the person's cursor. Every
// action that DOES re-render reads it back into state first.
const IMP_BLANK = () => ({ code: '', name: '', email: '', pct: '' });
function impReadGrid() {
  if (!S.imp) return [];
  const rows = (S.imp.grid || []).map((row, i) => ({
    code: ($(`impCode${i}`)?.value ?? row.code ?? '').trim().toUpperCase(),
    name: ($(`impName${i}`)?.value ?? row.name ?? '').trim(),
    email: ($(`impEmail${i}`)?.value ?? row.email ?? '').trim(),
    pct: ($(`impPct${i}`)?.value ?? row.pct ?? '').trim(),
    found: row.found || null,
  }));
  S.imp = { ...S.imp, grid: rows, program: $('impProg')?.value || S.imp.program };
  return rows;
}
const impFilled = (r) => !!(r && (r.code || r.name || r.email || r.pct));
// The rows a commit sends: the ones the person just approved, as THEY were
// read, so the server re-decides from the same list rather than trusting a
// plan the browser could have edited.
const impRowsFor = (rows) => rows.map((r) => ({
  name: r.name, email: r.email, code: r.code, commission_percent: r.commission_percent,
  platform: r.platform, handle: r.handle, profile_url: r.profile_url, note: r.note,
}));
// One import, in batches the server will take. Earlier batches have already
// happened, so a batch that fails keeps every row above it and says where it
// stopped -- never a list that reports nothing about the half that landed.
async function impSend(mode, program, rows) {
  const out = { rows: [], store: null, startsOn: null, error: null };
  const batches = chunk(rows, IMP_BATCH);
  for (const batch of batches) {
    if (batches.length > 1) {
      setStatus(`${mode === 'commit' ? 'Importing' : 'Checking'} ${num(out.rows.length + 1)}-${num(out.rows.length + batch.length)} of ${num(rows.length)}...`, 'info');
    }
    let res;
    try {
      res = await invoke('affiliate-invite', { action: 'import_reps', mode, program_id: program, rows: batch });
    } catch (e) {
      if (!out.rows.length) throw e;
      const at = out.rows.length + 1;
      out.error = `${friendly(e)} Stopped at rep ${num(at)} of ${num(rows.length)}; everything above it is ${mode === 'commit' ? 'imported' : 'checked'}.`;
      for (const r of rows.slice(out.rows.length)) {
        out.rows.push({ ...r, plan: 'skip', wrote: 'nothing', reason: 'not reached: the import stopped above this row' });
      }
      break;
    }
    out.rows.push(...(res.rows || []));
    out.store = out.store || res.store || null;
    out.startsOn = out.startsOn || res.starts_on || null;
  }
  return out;
}
// What each code in the preview has already taken in this store. Read-only
// history (20261203030000): it is shown so a brand can see what it is not
// paying for, and a failure to read it leaves the column empty.
async function impHistory() {
  const codes = [...new Set((S.imp?.rows || []).map((r) => r.code).filter(Boolean))];
  if (!codes.length) return;
  try {
    const { data, error } = await db.rpc('affiliate_code_order_history', { p_codes: codes });
    if (error) throw error;
    const hist = {};
    for (const row of data || []) hist[row.code] = { orders: Number(row.orders) || 0, last: row.last_order_at, first: row.first_order_at };
    if (S.imp) { S.imp = { ...S.imp, hist }; render(); }
  } catch (e) {
    console.warn('[studio] code history', e?.message || e);
  }
}
function download(name, text, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ── State ────────────────────────────────────────────────────────────────
const PROSPECT_LIST_CAP = 20;
// Declared before S, because S.view calls readView() as it is built: a const
// read before its own initializer throws, and the choice silently reverted.
const VIEW_KEY = 'silo.affiliates.view';
// The header's Program switcher (Blake 2026-12-15): which program the page
// SHOWS. '*' is every program. It is not S.programId, which is the program an
// action works in and follows the row a button sits on.
const ALL_LENS = '*';
const S = { lens: ALL_LENS, person: null, stage: 'all', moneyMore: false, ppConnect: false, programs: [], programId: null, tab: 'home', peopleSub: 'discovery', cust: null, commsTab: 'lane', sendFilter: 'all', justSent: {}, laneAt: null, laneSkip: new Set(), commsMore: false, commsSecondary: [], profiles: [], brand: '', ovDays: 30, ovFrom: '', ovTo: '', ovRank: 'sales', ovFilter: 'all', affFilter: 'current', affSel: new Set(), affSched: null, imp: null, prospectFilter: 'new', prospectShowAll: false, prospectQuery: '', find: '', sel: new Set(), view: readView() };
const prog = () => S.programs.find((p) => p.id === S.programId) || null;
// "All programs" (Blake 2026-11-18: a company manages a group of people, not
// program by program). People and Home read across every program; the other
// tabs are per program and ask which one.
const ALL = '*';
const isAll = () => S.programId === ALL && S.programs.length > 1;
const otherPrograms = () => S.programs.filter((x) => x.id !== S.programId && x.status === 'active');
// People sit above programs (Blake 2026-11-24: "people is above programs"),
// and so do Money, Records and the Program numbers (Blake 2026-11-25: "money
// - should not be tabbed at program level...all entity level. same with
// records"). So do Share and the Message queue (Blake 2026-12-28: "managers
// want to see all shared, not have to toggle by program and possibly miss").
// Those tabs read every program the person may see; only Settings works one
// program at a time. A button on a company tab works in the program of the
// row it sits on (see ctxProgram).
const COMPANY_TABS = new Set(['home', 'people', 'payouts', 'records', 'overview', 'share', 'comms']);
const companyScope = () => COMPANY_TABS.has(S.tab) && S.programs.length > 0;
// A company tab holding more than one program: no single program describes
// the page, so its money, rail and currency come from each row's own program.
const companyMulti = () => !!S.d?.company && S.programs.length > 1;
// The currency most programs use, for company-wide totals (summed per
// currency, never across).
const mainCurrency = () => {
  const n = {};
  for (const x of S.programs) { const c = (x.currency || 'USD').toUpperCase(); n[c] = (n[c] || 0) + 1; }
  return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] || 'USD';
};
const progOf = (x) => S.programs.find((p) => p.id === x?.program_id) || null;
// Programs a person can be added to or searched for: anything not closed.
const openPrograms = () => S.programs.filter((x) => x.status !== 'closed');
// Whether the header's switcher shows this row. Bulk buttons act on what is
// shown, never on a program narrowed away.
const inLens = (x) => !companyScope() || S.lens === ALL_LENS || x?.program_id === S.lens;
// The programs Share works with: every open one. A closed program is only
// there when the switcher names it.
const shareProgs = () => {
  const l = S.lens !== ALL_LENS && S.programs.find((x) => x.id === S.lens);
  return l && l.status === 'closed' ? [l] : openPrograms();
};
// Where a new share goes unless somebody unticks: every open program, or the
// one the switcher is narrowed to.
const shareDefault = () => shareProgs().filter((x) => S.lens === ALL_LENS || x.id === S.lens).map((x) => x.id);
// Where Find creators and Add creators save what they find. There is no
// picker (Blake 2026-11-24: "SHOW ONE LIST"): everybody found shows on the
// one company list whichever program holds the row, and "Add to <program>"
// puts them in any other.
const findProgram = () => openPrograms().find((x) => x.id === S.programId) || openPrograms()[0] || null;

async function loadPrograms() {
  S.programs = must(await db.from('affiliate_programs').select('*').eq('company_entity_id', CO).order('created_at'));
  const qp = new URLSearchParams(location.search).get('program');
  if (qp && !S.lensSet && S.programs.some((p) => p.id === qp)) S.lens = qp;
  S.lensSet = true;
  // An open program is the default; a closed one is only ever picked on purpose.
  if (!isAll() && !S.programs.some((p) => p.id === S.programId)) S.programId = (S.programs.find((p) => p.id === qp) || openPrograms()[0] || S.programs[0])?.id || null;
  const closed = S.programs.filter((p) => p.status === 'closed');
  if (S.lens !== ALL_LENS && !S.programs.some((p) => p.id === S.lens)) S.lens = ALL_LENS;
  const lopt = (p) => `<option value="${p.id}"${p.id === S.lens ? ' selected' : ''}>${esc(p.name)}</option>`;
  $('programSel').innerHTML = S.programs.length
    ? `<option value="${ALL_LENS}"${S.lens === ALL_LENS ? ' selected' : ''}>All programs</option>`
      + openPrograms().map(lopt).join('')
      + (closed.length ? `<optgroup label="Closed">${closed.map(lopt).join('')}</optgroup>` : '')
    : '<option value="">No programs yet</option>';
  $('programSel').closest('.af-progsel')?.toggleAttribute('hidden', S.programs.length < 2);
  $('btnNewProgram').hidden = !MANAGE;
}

// Every read is numbered, and only the newest may become what the page shows:
// two tab changes in a row (People, then Outreach) start two reads of
// different scope, and the slower one must not land last and put every
// program's drafts on a one-program tab.
let loadGen = 0;
async function loadProgramData() {
  const gen = ++loadGen;
  // People first: it is company-wide in every mode, "All programs" included.
  const company = companyScope();
  if (!company && isAll()) return loadAllData(gen);
  const p = company ? null : prog();
  if (!p && !company) { S.d = null; return; }
  // Company scope reads every program at once (RLS still decides which ones).
  const by = (t, cols = '*') => (p ? db.from(t).select(cols).eq('company_entity_id', CO).eq('program_id', p.id) : db.from(t).select(cols).eq('company_entity_id', CO));
  const cap = p ? 500 : 2000;
  // One program: its newest `n`. Company scope: every row, paged, because a
  // busy program would otherwise push another's waiting rows off the end.
  const whole = (t, order, n, narrow = (y) => y) => (p ? narrow(by(t)).order(order, { ascending: false }).limit(n) : loadEvery(t, order, narrow));
  const q = {
    health: p ? db.from('affiliate_program_health_v').select('*').eq('company_entity_id', CO).eq('program_id', p.id).maybeSingle()
      : db.from('affiliate_program_health_v').select('*').eq('company_entity_id', CO),
    runs: by('affiliate_discovery_runs').order('started_at', { ascending: false }).limit(25),
    // Company scope reads every prospect, paged (loadCompanyProspects).
    ...(p ? { prospects: by('affiliate_prospects').order('collected_at', { ascending: false }).limit(cap) } : {}),
    drafts: whole('affiliate_outreach_drafts', 'created_at', cap),
    batches: whole('affiliate_outreach_batches', 'created_at', 50),
    codes: by('affiliate_codes').order('starts_on', { ascending: false }),
    // Each code's Shopify store rows (20261204010000): a program can sell
    // through several stores, and a discount belongs to one store. Company-wide
    // even on one program: the rows name a code, never a program, so by()
    // would filter on a column that is not there and every read would be a 400.
    // codeStores() picks each code's own rows.
    codeShops: loadCodeShops(),
    links: by('affiliate_links').order('starts_on', { ascending: false }),
    attributions: by('affiliate_attributions').order('order_day', { ascending: false }).limit(300),
    performance: by('affiliate_performance_v'),
    periods: by('affiliate_commission_periods').order('period_start', { ascending: false }),
    ledger: by('affiliate_commission_ledger').order('created_at', { ascending: false }).limit(300),
    ledgerCount: p ? db.from('affiliate_commission_ledger').select('id', { count: 'exact', head: true }).eq('company_entity_id', CO).eq('program_id', p.id)
      : db.from('affiliate_commission_ledger').select('id', { count: 'exact', head: true }).eq('company_entity_id', CO),
    balances: by('affiliate_balances_v'),
    periodTotals: by('affiliate_period_totals_v'),
    payouts: by('affiliate_payouts').order('created_at', { ascending: false }).limit(200),
    notifications: by('affiliate_notifications').order('created_at', { ascending: false }).limit(50),
    feed: whole('affiliate_feed_items', 'shared_at', 200),
    // Product seeding (20261113093000). Read fail-soft below: before the
    // migration there is no table, and the page simply has no seeding.
    seeds: whole('affiliate_seed_claims', 'requested_at', 300),
    // Affiliate content (20261117050000), fail-soft like seeding.
    content: whole('affiliate_content_submissions', 'submitted_at', 200, (y) => y.neq('state', 'uploading')),
    // The payout rail (20261113040000). The status VIEW, never the connection
    // table: the credentials are not readable by a browser session at all.
    payConn: db.from('affiliate_payout_connection_status_v').select('*').eq('provider', 'paypal').maybeSingle(),
    payAccounts: db.from('affiliate_payout_accounts').select('affiliate_id, payout_email, provider')
      .eq('company_entity_id', CO).eq('provider', 'paypal'),
    // Payout blocks (20261213060000) and the sources a rule could still
    // cover. Both fail-soft: before the migration there is no table, and
    // Setup simply has no Payout blocks card. The rules are read COMPANY-wide
    // even on one program, because a rule with no program is every program's.
    blocks: db.from('affiliate_payout_blocks').select('*').eq('company_entity_id', CO).order('created_at', { ascending: true }),
    blockCandidates: by('affiliate_payout_block_candidates_v'),
    blockEffect: db.from('affiliate_payout_block_effect_v').select('*').eq('company_entity_id', CO),
    // What SILO would suggest a rule for (20261214080000), and what a person
    // already judged. Read with the window on screen, so "Last 90 days" is a
    // different question rather than a wider filter over the same answer.
    blockSuggest: db.rpc('affiliate_payout_block_suggestions', { p_days: S.blockDays || 30, p_min_orders: 20 }),
    blockDismissals: db.from('affiliate_payout_block_dismissals').select('*').eq('company_entity_id', CO)
      .order('created_at', { ascending: false }),
    // The Friday auto-pay log (20261203080000). Fail-soft: before the
    // migration there is no table, and Money simply has no auto-pay card.
    autopayRuns: by('affiliate_autopay_runs').order('ran_for_date', { ascending: false }).limit(60),
    // Emails to current affiliates (20261214230000). Fail-soft: before the
    // migration there is no table, and Outreach has no Affiliates list.
    affMessages: whole('affiliate_messages', 'created_at', 2000),
    affTemplates: by('affiliate_message_templates').order('updated_at', { ascending: false }),
    // The company's own words for SILO's emails (20261215210000), every
    // program's and the company-wide ones. Fail-soft: before the migration
    // there is no table and Settings has no Emails card.
    emailCopy: db.from('affiliate_email_templates').select('*').eq('company_entity_id', CO),
    sends: db.from('affiliate_payout_sends')
      // fee_cents, sent_at and settled_at are what let Money say a payment
      // LANDED and what it cost, rather than only that it was sent, and
      // sent_at is how an unclaimed payment approaching PayPal's 30-day
      // return is spotted before it comes back.
      .select('id, payout_id, attempt, state, provider_status, provider_batch_id, provider_item_id, error_code, error_message, environment, fee_cents, sent_at, settled_at, created_at')
      .eq('company_entity_id', CO)
      // Newest first, and `attempt` breaks a tie: two attempts stamped in the
      // same instant must not leave the row describing the older one.
      .order('created_at', { ascending: false }).order('attempt', { ascending: false }).limit(200),
  };
  const keys = Object.keys(q);
  // The creator list is read paged and NOT in that batch: a program with more
  // creators than one PostgREST page returns would otherwise show only its
  // first 1,000, and the share audience dialog saves over what it shows
  // (review cycle 2 of #1350).
  const [res, affRead] = await Promise.all([Promise.all(Object.values(q)), loadAffiliates(p)]);
  const prosRead = p ? null : await loadCompanyProspects();
  // The whole do-not-contact list, paged: a person must never look
  // contactable because their entry fell off the end of one capped read.
  const supRead = await loadSuppressions();
  const d = {}; const failed = [];
  res.forEach((r, i) => {
    d[keys[i]] = r.data ?? (keys[i] === 'health' ? null : []);
    if (r.error && keys[i] === 'seeds') { d.seeds = null; return; }
    if (r.error && keys[i] === 'content') { d.content = null; return; }
    // Not read is not "in no store": an empty list would say every code is
    // missing from every store and offer to add it. Null claims nothing.
    if (r.error && keys[i] === 'codeShops') { d.codeShops = null; return; }
    // Before 20261203080000 there is no auto-pay log. An empty list is the
    // right answer then, and Money leaves the card out.
    if (r.error && keys[i] === 'autopayRuns') { d.autopayRuns = []; return; }
    if (r.error && keys[i] === 'affMessages') { d.affMessages = null; return; }
    if (r.error && keys[i] === 'affTemplates') { d.affTemplates = []; return; }
    if (r.error && keys[i] === 'emailCopy') { d.emailCopy = null; return; }
    // Before 20261213060000 there are no payout block rules, and no card.
    if (r.error && keys[i] === 'blocks') { d.blocks = null; return; }
    if (r.error && keys[i] === 'blockCandidates') { d.blockCandidates = []; return; }
    if (r.error && keys[i] === 'blockEffect') { d.blockEffect = []; return; }
    // Before 20261214080000 there is nothing to suggest from, and the panel
    // simply has no Suggested section.
    if (r.error && keys[i] === 'blockSuggest') { d.blockSuggest = []; return; }
    if (r.error && keys[i] === 'blockDismissals') { d.blockDismissals = []; return; }
    if (r.error) failed.push(`${keys[i]}: ${r.error.message}`);
  });
  // Could not read the whole list: nobody is offered to another program
  // (supUnknown), and the page says so.
  d.suppressions = supRead || [];
  d.supUnknown = !supRead;
  if (!supRead) failed.push('do-not-contact list: could not be read in full');
  // Company scope: one health row per program, added up for the tab badges.
  if (!p) { d.healthByProgram = d.health; d.health = sumHealth(d.health); }
  // Company scope: every person, or -- if a page would not read -- the newest
  // 2,000 and a plain warning, never a short list presented as everybody.
  if (!p) {
    if (prosRead) d.prospects = prosRead;
    else {
      const r = await db.from('affiliate_prospects').select('*').eq('company_entity_id', CO).order('collected_at', { ascending: false }).limit(cap);
      d.prospects = r.data || [];
      failed.push(r.error ? `prospects: ${r.error.message}` : `prospects: only the newest ${num(cap)} loaded`);
    }
  }
  d.company = !p;
  // affFull says whether that list is the whole program. Null means a page
  // errored or the list ran past the page cap; the page still works off one
  // plain read, and affFull being false is what stops a save from treating
  // the names it showed as the entire audience.
  if (affRead) { d.affiliates = affRead; d.affFull = true; }
  else {
    const r = await (p ? db.from('affiliates').select('*').eq('company_entity_id', CO).eq('program_id', p.id) : db.from('affiliates').select('*').eq('company_entity_id', CO)).order('created_at');
    d.affiliates = r.data || [];
    d.affFull = false;
    if (r.error) failed.push(`affiliates: ${r.error.message}`);
  }
  d.ledgerCount = res[keys.indexOf('ledgerCount')].count ?? 0;
  const ids = d.payouts.map((x) => x.id);
  if (ids.length) {
    const items = (await db.from('affiliate_payout_items').select('payout_id').eq('company_entity_id', CO).in('payout_id', ids)).data || [];
    const n = {}; items.forEach((i) => { n[i.payout_id] = (n[i.payout_id] || 0) + 1; });
    d.payouts.forEach((x) => { x.item_count = n[x.id] || 0; });
  }
  // Who each share is for (20261121210000), read for exactly the shares on
  // screen and paged, because one company-wide page would silently stop at
  // its limit and a share whose rows fell off the end would read as being for
  // everyone. NULL means could-not-read, which is NOT the same as nobody
  // named: the page then shows what every share meant before the migration
  // and does not offer to change it, rather than saving a guess over it.
  d.audience = await loadAudience((d.feed || []).map((x) => x.id));
  d.affById = Object.fromEntries(d.affiliates.map((a) => [a.id, a]));
  // Files are private: a signed URL for each one on screen, for an hour.
  d.contentUrl = {};
  d.contentAsked = new Set();
  // Waiting posts first: they are what the tab opens on. The rest are signed
  // as they come on screen (ensureContentUrls).
  await signContent(d, [...(d.content || [])].sort((a, b) => (b.state === 'submitted') - (a.state === 'submitted')).filter((x) => signable(x)).slice(0, 60));
  // maybeSingle() answers one row, not a list.
  d.payConn = Array.isArray(d.payConn) ? (d.payConn[0] || null) : (d.payConn || null);
  d.payEmailByAff = Object.fromEntries((d.payAccounts || []).filter((x) => x.payout_email).map((x) => [x.affiliate_id, x.payout_email]));
  // The newest attempt per payout is the one that says where it stands.
  d.sendByPayout = {};
  for (const x of d.sends || []) if (!d.sendByPayout[x.payout_id]) d.sendByPayout[x.payout_id] = x;
  d.prospectById = Object.fromEntries(d.prospects.map((x) => [x.id, x]));
  // The Overview tab's windows. Both are read paged, because a program with
  // real volume has more rows in 180 days than one PostgREST page returns.
  // Null means "could not read": the tab then leaves those cards out rather
  // than showing a zero it cannot stand behind.
  [d.ovAttributions, d.ovLedger] = await Promise.all([loadOvAttributions(p), loadOvLedger(p)]);
  // What those two actually cover, so a later range can tell "already loaded"
  // from "needs reading further back" without guessing.
  S.ovLoadedFrom = ovFloor();
  d.aiApps = await loadAiApps();
  d.stores = await loadStores();
  if (gen !== loadGen) return;
  S.d = d;
  // A research run started earlier (another tab, a reload) is still watched.
  const live = d.runs?.find((r) => r.provider === 'anthropic' && r.status === 'running' && Date.now() - new Date(r.started_at).getTime() < RESEARCH_STALE_MS);
  if (live && S.watching !== live.id) watchResearch(live.id);
  if (p) autoRefreshCreators(p.id);
  else (async () => { for (const x of openPrograms()) await autoRefreshCreators(x.id); })();
  announcePaidPayouts();
  if (failed.length) setStatus(`Some data did not load (has the Affiliate Studio migration been applied?): ${failed.slice(0, 3).join('; ')}`, 'neg');
}

// A post's file, still kept, that no link has been asked for yet.
const signable = (x, d = null) => x.kind === 'file' && !!x.storage_path && ['submitted', 'approved', 'used'].includes(x.state) && !d?.contentAsked?.has(x.storage_path);
async function signContent(d, rows) {
  rows.forEach((x) => d.contentAsked.add(x.storage_path));
  let got = 0;
  for (const part of chunk(rows.map((x) => x.storage_path), 100)) {
    try {
      const { data: urls } = await db.storage.from('affiliate-content').createSignedUrls(part, 3600);
      for (const u of urls || []) if (u?.signedUrl && u.path) { d.contentUrl[u.path] = u.signedUrl; got += 1; }
    } catch { /* no preview: the row still shows */ }
  }
  return got;
}
async function ensureContentUrls(d, rows) {
  const want = rows.filter((x) => signable(x, d));
  if (want.length && await signContent(d, want) && S.tab === 'share' && S.shareTab === 'content') render();
}

// One program's share of a company read: every list narrowed to rows whose
// program_id is that program. Lookups (affById, prospectById...) are kept
// whole, so a row that names somebody in another program still resolves.
function lensData(d, programId) {
  const out = { ...d };
  for (const [k, v] of Object.entries(d)) {
    if (Array.isArray(v) && v.length && v.some((x) => x && typeof x === 'object' && 'program_id' in x)) {
      out[k] = v.filter((x) => !x || typeof x !== 'object' || !('program_id' in x) || x.program_id === programId || x.program_id == null);
    }
  }
  return out;
}

// The company's health: every program's row added up. Null when unread.
function sumHealth(rows) {
  if (!Array.isArray(rows)) return rows || null;
  const out = {};
  for (const r of rows) for (const [k, v] of Object.entries(r || {})) if (typeof v === 'number') out[k] = (out[k] || 0) + v;
  return out;
}

// Every program at once: who is in what, and the company's totals. Read only
// what the two all-program views draw; null means "could not read".
async function loadAllData(gen = ++loadGen) {
  const by = (t, cols = '*') => db.from(t).select(cols).eq('company_entity_id', CO);
  const keys = ['affiliates', 'codes', 'performance', 'balances'];
  const res = await Promise.all([
    by('affiliates').order('created_at'),
    by('affiliate_codes', 'id, affiliate_id, program_id, code, status, starts_on, ends_on, discount_percent, shopify_paused_at, shopify_pause_error, paused_at, is_link_code, created_at').order('starts_on', { ascending: false }),
    by('affiliate_performance_v'),
    by('affiliate_balances_v'),
  ]);
  const d = { all: true };
  const failed = [];
  res.forEach((r, i) => { d[keys[i]] = r.error ? null : (r.data || []); if (r.error) failed.push(`${keys[i]}: ${r.error.message}`); });
  if (gen !== loadGen) return;
  S.d = d;
  if (failed.length) setStatus(`Some data did not load: ${failed.slice(0, 3).join('; ')}`, 'neg');
}

// Your own AI connections to THIS company, for the Messages tab. A connection
// covers only the company it was approved in, so this is what tells you
// whether "send my approved affiliate messages" will find anything. Read
// fail-soft: null means "could not tell", never "none".
async function loadAiApps() {
  try {
    const { data, error } = await db.from('silo_api_grants')
      .select('id, client_id, scopes, expires_at, revoked_at')
      .eq('user_id', me.id).eq('company_entity_id', CO);
    if (error || !Array.isArray(data)) return null;
    const live = data.filter((g) => !g.revoked_at && (!g.expires_at || new Date(g.expires_at) > new Date()));
    const names = {};
    if (live.length) {
      try {
        const r = await db.rpc('silo_api_connection_labels', { p_grant_ids: live.map((g) => g.id) });
        (Array.isArray(r.data) ? r.data : []).forEach((x) => { if (x.client_name) names[x.grant_id] = x.client_name; });
      } catch (_) { /* a missing name is cosmetic */ }
    }
    return live.map((g) => ({ name: names[g.id] || 'AI app', canSend: (g.scopes || []).includes('outreach:send'),
      canCode: (g.scopes || []).includes('codes:create') }));
  } catch (_) { return null; }
}

// The company's active Shopify stores, to say where links open when the
// program has no store address. Fail-soft: unreadable means "unknown".
async function loadStores() {
  try {
    const { data, error } = await db.from('shopify_connections').select('shop_domain, is_active').eq('company_entity_id', CO);
    if (error || !Array.isArray(data)) return null;
    return data.filter((x) => x.is_active !== false && /^[A-Za-z0-9.-]+$/.test(x.shop_domain || '')).map((x) => x.shop_domain.toLowerCase());
  } catch (_) { return null; }
}

// Everyone in one program, in pages. `created_at` alone is not a stable page
// boundary, so `id` breaks the tie. Null means a page errored or the list runs
// past the page cap -- see affFull in loadProgramData.
async function loadAffiliates(p) {
  return pagedCollect(async (i) => {
    try {
      const base = db.from('affiliates').select('*').eq('company_entity_id', CO);
      const { data, error } = await (p ? base.eq('program_id', p.id) : base)
        .order('created_at', { ascending: true }).order('id', { ascending: true })
        .range(i * OV_PAGE_SIZE, i * OV_PAGE_SIZE + OV_PAGE_SIZE - 1);
      if (error) return null;
      return data || [];
    } catch (_) { return null; }
  });
}

// Every row the company has in a table, newest first, in pages with id
// breaking ties. An error is handed back, never a short list as the whole.
async function loadEvery(t, order, narrow = (y) => y) {
  let error = null;
  const data = await pagedCollect(async (i) => {
    try {
      const r = await narrow(db.from(t).select('*').eq('company_entity_id', CO))
        .order(order, { ascending: false }).order('id', { ascending: true })
        .range(i * OV_PAGE_SIZE, i * OV_PAGE_SIZE + OV_PAGE_SIZE - 1);
      if (r.error) { error = r.error; return null; }
      return r.data || [];
    } catch (e) { error = e; return null; }
  });
  return data ? { data, error: null } : { data: null, error: error || { message: 'too many rows to read' } };
}

// The company's do-not-contact list, in pages. Null when it is not whole.
async function loadSuppressions() {
  return pagedCollect(async (i) => {
    try {
      const { data, error } = await db.from('affiliate_suppressions').select('*').eq('company_entity_id', CO)
        .order('created_at', { ascending: false }).order('id', { ascending: true })
        .range(i * OV_PAGE_SIZE, i * OV_PAGE_SIZE + OV_PAGE_SIZE - 1);
      return error ? null : (data || []);
    } catch (_) { return null; }
  });
}

// Paged, because a list cut off at one page reads as codes missing from a store.
async function loadCodeShops() {
  const data = await pagedCollect(async (i) => {
    try {
      const { data: rows, error } = await db.from('affiliate_code_shops').select('*').eq('company_entity_id', CO)
        .order('id', { ascending: true })
        .range(i * OV_PAGE_SIZE, i * OV_PAGE_SIZE + OV_PAGE_SIZE - 1);
      return error ? null : (rows || []);
    } catch (_) { return null; }
  });
  return data ? { data, error: null } : { data: null, error: { message: 'affiliate_code_shops could not be read' } };
}

// Every prospect the company has, newest first, in pages with id breaking
// ties. Null means a page errored or it ran past the page cap.
async function loadCompanyProspects() {
  return pagedCollect(async (i) => {
    try {
      const { data, error } = await db.from('affiliate_prospects').select('*').eq('company_entity_id', CO)
        .order('collected_at', { ascending: false }).order('id', { ascending: true })
        .range(i * OV_PAGE_SIZE, i * OV_PAGE_SIZE + OV_PAGE_SIZE - 1);
      return error ? null : (data || []);
    } catch (_) { return null; }
  });
}

// Who each share is for. Read for exactly the shares on screen, in pages, so
// a company with more audience rows than one page holds cannot leave a
// narrowed share looking like it is for everyone. pagedCollect returns null
// for a read that errored or stopped short, and null is carried all the way
// to the dialog: could-not-read must never be saved over as "nobody named"
// (review of #1350).
async function loadAudience(feedIds) {
  const ids = (feedIds || []).filter(Boolean);
  if (!ids.length) return [];
  // A hundred shares at a time, so the address of the read stays a sane size.
  const parts = await Promise.all(chunk(ids, 100).map((some) => pagedCollect(async (i) => {
    try {
      const { data, error } = await db.from('affiliate_feed_audience')
        .select('feed_item_id, affiliate_id')
        .eq('company_entity_id', CO).in('feed_item_id', some)
        .order('feed_item_id', { ascending: true }).order('affiliate_id', { ascending: true })
        .range(i * OV_PAGE_SIZE, i * OV_PAGE_SIZE + OV_PAGE_SIZE - 1);
      // Before 20261121210000 there is no table at all. That is not a failure
      // to report: no share was narrowed, because none could be.
      if (error) return error.code === '42P01' ? [] : null;
      return data || [];
    } catch (_) { return null; }
  })));
  return parts.some((x) => !x) ? null : parts.flat();
}

// ── Overview windows ─────────────────────────────────────────────────────
// 180 days covers every window the Overview offers (30 or 90 days) plus the
// same length again to compare it against, and the 12-week chart.
const OV_DAYS_BACK = 180;
// A deterministic order, so no row is seen twice or skipped across page
// boundaries. A page that errors abandons the whole read (pagedCollect turns
// a null page into a null read): a short read would understate every number
// on the tab.
function loadPaged(table, cols, since, programId) {
  return pagedCollect(async (i) => {
    try {
      // No program: the company's rows (a company tab), RLS still deciding
      // which programs this person may read.
      let q = db.from(table).select(cols).eq('company_entity_id', CO);
      if (programId) q = q.eq('program_id', programId);
      const { data, error } = await q
        .gte('order_day', since)
        .order('order_day', { ascending: false }).order('id', { ascending: true })
        .range(i * OV_PAGE_SIZE, i * OV_PAGE_SIZE + OV_PAGE_SIZE - 1);
      return error ? null : (data || []);
    } catch (_) { return null; }
  });
}
// How far back the two windowed reads go: 180 days, or further when a custom
// range asks for older days. Without this a range picked from the calendar
// would quietly read as zero rather than as "we did not load that far back".
function ovFloor() {
  const base = dayShift(today(), OV_DAYS_BACK);
  // The window BEFORE the chosen one, because every figure on Home and Money
  // is shown against it: loading only the chosen days would compare a real
  // January against a December that was never read, which reads as zero.
  const w = ovWindows();
  const from = w.custom ? String(w.prevFrom || '') : '';
  return ISO_DAY.test(from) && from < base ? from : base;
}
const loadOvAttributions = (p) => loadPaged('affiliate_attributions',
  'id, program_id, affiliate_id, order_id, order_day, basis, gross_subtotal_cents, commissionable_cents, order_currency',
  ovFloor(), p?.id || null);
const loadOvLedger = (p) => loadPaged('affiliate_commission_ledger',
  'id, program_id, affiliate_id, order_day, amount_cents, currency', ovFloor(), p?.id || null);
// A custom range that reaches past what is loaded re-reads those two, and
// only those two.
async function reloadOvWindow() {
  const p = S.d?.company ? null : prog();
  if ((!p && !S.d?.company) || !S.d) return;
  const [a, l] = await Promise.all([loadOvAttributions(p), loadOvLedger(p)]);
  S.d.ovAttributions = a; S.d.ovLedger = l; S.ovLoadedFrom = ovFloor();
}

// Where this program's affiliate links open: the same rule as the database's
// affiliate_program_store_url -- the store address, else the only Shopify store.
function storeOf(p) {
  if (p?.store_url) return p.store_url;
  if (Array.isArray(p?.shop_domains) && p.shop_domains.length === 1) return `https://${p.shop_domains[0]}`;
  const st = S.d?.stores;
  return Array.isArray(st) && st.length === 1 ? `https://${st[0]}` : null;
}
const needsStore = (p) => !storeOf(p);
// The stores a program covers (20261117030000): NULL = every store.
const hasStorePick = () => S.programs.some((x) => Object.prototype.hasOwnProperty.call(x, 'shop_domains'));
const storeName = (d) => String(d).replace(/\.myshopify\.com$/, '');
// The code an affiliate's links apply today. One rule, in studio-core.js,
// shared with the portal feed and the mail the edge function sends: the code
// the brand named, else the most recently added live one (20261217223500).
function liveCodeRowOf(affId) {
  return linkCodeRow(S.d.codes.filter((c) => c.affiliate_id === affId), today());
}
function liveCodeOf(affId) {
  return liveCodeRowOf(affId)?.code || null;
}

async function reload() {
  await loadPrograms();
  await loadProgramData();
  render();
}
// Moving onto or off People changes what the page reads (every program, or
// the one picked), so crossing that line reads again.
async function goTab(t) {
  const was = companyScope();
  if (S.tab !== t) { S.pressed = null; S.kept = new Set(); S.dKept = new Set(); if (S.cust) S.cust.kept = new Map(); }
  S.tab = t;
  if (was !== companyScope()) { S.sel.clear(); paintSkeleton(t); await loadProgramData(); }
}
// Grey rows where a tab's content will be, while its read is out.
function paintSkeleton(t) {
  for (const s of document.querySelectorAll('[data-panel]')) s.hidden = s.dataset.panel !== (PANEL_OF[t] || t);
  const el = $(FIRST_BODY[PANEL_OF[t] || t] || '');
  if (el) el.innerHTML = skeletonRows();
}
const skeletonRows = (n = 5) => `<div class="af-skel-wrap" aria-busy="true" aria-label="Loading">${'<div class="af-skel"></div>'.repeat(n)}</div>`;
// The program a People button acts in: the one it names, else the one of the
// row its id belongs to. Ids are unique across tables.
function ctxProgram(ds) {
  if (ds.pg && S.programs.some((x) => x.id === ds.pg)) return ds.pg;
  const id = ds.id; const d = S.d;
  if (!id || !d) return null;
  const hit = d.prospectById?.[id] || d.affById?.[id]
    || [d.codes, d.links, d.drafts, d.seeds, d.payouts, d.content, d.feed].map((list) => (list || []).find((x) => x.id === id)).find(Boolean);
  return hit?.program_id || null;
}

// ── Rendering helpers ────────────────────────────────────────────────────
// A box with nothing in it is not drawn (Blake, 2026-11-17: "a lot of shit
// to look at"). A tab left with nothing says so once (see render()).
const EMPTY_ONLY = /^\s*<div class="bcn-empty">[^<]*<\/div>\s*$/;
// `icon` is trusted markup (a source's logo, e.g. shopifyMark()) drawn before the title.
const card = (title, body, meta = '', extraClass = '', icon = '') => (EMPTY_ONLY.test(body) ? '' : `<div class="bcn-card${extraClass ? ` ${extraClass}` : ''}"><div class="bcn-card-header"><h2>${icon}${esc(title)}</h2>${meta ? `<span class="bcn-card-meta">${meta}</span>` : ''}</div><div class="bcn-card-body">${body}</div></div>`);
// An empty box can carry the one button that fills it (audit finding 12,
// 2026-11-25). `go` is that button; a box with one is never dropped as empty,
// which is the point of it.
const empty = (t, go = '') => `<div class="bcn-empty">${esc(t)}${go ? `<div class="af-empty-go">${go}</div>` : ''}</div>`;
// ── Search ───────────────────────────────────────────────────────────────
// One box at the top of every tab (Blake 2026-11-24: "ALL tabs should and
// need to be searchable"; he chose filter-in-place plus jump links). Every
// list the page draws goes through table / itemList / queue / shareList, and
// each keeps only the rows whose visible text holds every word typed.
// Button and menu labels are not part of a row's text, so "reach" never
// matches a Reach out button.
const findWords = () => String(S.find || '').toLowerCase().split(/\s+/).filter(Boolean);
const plainText = (html) => String(html || '')
  .replace(/<(button|select)\b[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .toLowerCase();
const textHits = (text, words = findWords()) => words.every((w) => text.includes(w));
// `emptyText` is the line, or { text, go } when there is a button that fills it.
const findEmpty = (e) => (findWords().length
  ? empty(`No matches for "${S.find.trim()}" here.`)
  : empty(typeof e === 'string' ? e : (e?.text || ''), typeof e === 'string' ? '' : (e?.go || '')));
// A column with `sort` gets a header button; `sort` on the table says which
// action it fires and which key and direction are on now.
function table(cols, rows, emptyText = 'Nothing here yet.', sort = null) {
  if (findWords().length) rows = rows.filter((r) => textHits(plainText(cols.map((c) => c.f(r)).join(' '))));
  if (!rows.length) return findEmpty(emptyText);
  const head = (c) => {
    // A column may draw its own heading (the select-all box); everything else
    // is text, escaped.
    if (c.hHtml) return c.hHtml;
    if (!sort || !c.sort) return esc(c.h);
    const on = sort.k === c.sort;
    const arrow = on ? (sort.dir > 0 ? '↑' : '↓') : '↕';
    return `<button type="button" class="af-th-sort${on ? ' is-on' : ''}" data-act="${sort.act}" data-k="${c.sort}" aria-label="Sort by ${esc(c.h)}">${esc(c.h)}<span aria-hidden="true">${arrow}</span></button>`;
  };
  return `<div class="af-scroll"><table class="bcn-table"><thead><tr>${cols.map((c) => `<th${c.num ? ' class="af-num"' : c.left ? ' class="bcn-th-left"' : ''}${sort && c.sort === sort.k ? ` aria-sort="${sort.dir > 0 ? 'ascending' : 'descending'}"` : ''}>${head(c)}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r) => `<tr>${cols.map((c) => `<td${c.num ? ' class="af-num"' : ''}>${c.f(r)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function itemList(rows, renderRow, emptyText = 'Nothing here yet.', layout = 'stack') {
  let html = rows.map(renderRow);
  if (findWords().length) html = html.filter((h) => textHits(plainText(h)));
  if (!html.length) return findEmpty(emptyText);
  const cls = layout === 'grid' ? 'af-items af-items--grid' : 'af-items';
  return `<div class="${cls}" role="list">${html.join('')}</div>`;
}
// ── Queues ───────────────────────────────────────────────────────────────
// Blake, 2026-11-17: "selection boxes or approved queues". Tick rows, then
// act on the ticked ones; nothing moves until a person presses. Each queue
// keeps its own ticks, and a tick on a row that left the queue is dropped.
const QSEL = {}; const QROWS = {};
const qsel = (k) => (QSEL[k] ||= new Set());
const subtabs = (label, items, act, current) => `<nav class="bcn-tabs af-subtabs" role="tablist" aria-label="${esc(label)}">${items.map(([k, title, n]) => `<button type="button" class="bcn-tab${k === current ? ' bcn-tab--active' : ''}" role="tab" aria-selected="${k === current}" data-act="${act}" data-k="${esc(k)}">${esc(title)}${n ? ` <span class="af-tab-count">${num(n)}</span>` : ''}</button>`).join('')}</nav>`;
function queue(k, rows, renderRow, actions, emptyText, opts = {}) {
  // A search narrows what Select all can tick, too.
  if (findWords().length) rows = rows.filter((r) => textHits(plainText(renderRow(r))));
  const sel = qsel(k);
  const ids = rows.map((r) => r.id); QROWS[k] = ids;
  for (const id of [...sel]) if (!ids.includes(id)) sel.delete(id);
  if (!rows.length) return findEmpty(emptyText);
  const can = actions.length > 0;
  const all = ids.every((id) => sel.has(id));
  const bar = can ? `<div class="af-row af-bulk af-q-bar"><label class="af-q-all"><input type="checkbox" class="af-pick" data-act="q-all" data-q="${k}"${all ? ' checked' : ''} /> Select all ${num(rows.length)}</label>${sel.size ? `<span class="af-mono">${num(sel.size)} selected</span>${actions.map(([label, act, kind = 'surface', opts = {}]) => btn(label, act, { q: k }, kind, opts)).join('')}` : ''}</div>` : '';
  const pick = (r) => (can ? `<input type="checkbox" class="af-pick af-q-pick" data-act="q-pick" data-q="${k}" data-id="${esc(r.id)}" aria-label="Select"${sel.has(r.id) ? ' checked' : ''} />` : '');
  return `${bar}<div class="af-q${opts.grid ? ' af-q--grid' : ''}" role="list">${rows.map((r) => `<div class="af-q-row${sel.has(r.id) ? ' is-selected' : ''}" role="listitem">${pick(r)}<div class="af-q-body">${renderRow(r)}</div></div>`).join('')}</div>`;
}
// The same queue as a dense table: one row per line, the ticks in the first
// column and Select all in its header (audit finding 7, 2026-11-25). The
// selection bookkeeping is `queue`'s, so the bulk actions are unchanged.
// `canPick` is for a list where only some rows can be acted on together: a
// row it refuses is shown without a tick and is not in the selection at all,
// so Select all and the bulk button can never reach it.
function queueTable(k, rows, cols, actions, emptyText, canPick = null) {
  const sel = qsel(k);
  const txt = (r) => plainText(cols.map((c) => c.f(r)).join(' '));
  if (findWords().length) rows = rows.filter((r) => textHits(txt(r)));
  const ids = rows.filter((r) => !canPick || canPick(r)).map((r) => r.id); QROWS[k] = ids;
  for (const id of [...sel]) if (!ids.includes(id)) sel.delete(id);
  if (!rows.length) return findEmpty(emptyText);
  const can = actions.length > 0;
  const all = ids.length > 0 && ids.every((id) => sel.has(id));
  const bar = can && sel.size
    ? `<div class="af-row af-bulk af-q-bar"><span class="af-mono">${num(sel.size)} selected</span>${
      actions.map(([label, act, kind = 'surface', o = {}]) => btn(label, act, { q: k }, kind, o)).join('')}</div>`
    : '';
  const pickCol = can ? [{
    hHtml: `<input type="checkbox" class="af-pick" data-act="q-all" data-q="${k}"${all ? ' checked' : ''} aria-label="Select all ${num(rows.length)}" />`,
    f: (r) => (canPick && !canPick(r) ? '' : `<input type="checkbox" class="af-pick af-q-pick" data-act="q-pick" data-q="${k}" data-id="${esc(r.id)}" aria-label="Select"${sel.has(r.id) ? ' checked' : ''} />`),
  }] : [];
  return `${bar}${table([...pickCol, ...cols], rows, emptyText)}`;
}
const picked = (k) => [...qsel(k)];

function personAvatar(person, size = 'lg') {
  const g = globalThis.SiloAvatar;
  if (g?.html) return g.html(person, size, 'af-item-avatar');
  const n = String(person?.name || person?.display_name || '').trim();
  const e = String(person?.email || person?.contact_email || '').trim();
  const ch = (n ? n[0] : e ? e[0] : '?').toUpperCase();
  return `<span class="af-avatar" aria-hidden="true">${esc(ch)}</span>`;
}
// Initials, with the creator's photo laid over them when research found one.
// A photo that no longer loads (platform photo links expire) is removed, so
// the initials show again.
function photoAvatar(person, photo) {
  return personAvatar(person, 'lg') + (photo ? `<img class="af-avatar-photo" src="${esc(photo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '');
}
// A post is whatever the affiliate's phone produced. Chrome cannot decode most
// .mov files, and a <video> that never loads keeps its 300x150 default, so the
// tile used to hold an empty box of the wrong shape. Say what the file is
// instead; the file itself still opens in a new tab (Blake 2026-11-21).
document.addEventListener('error', (ev) => {
  const t = ev.target;
  if (t?.classList?.contains('af-avatar-photo')) { ev.target.remove(); return; }
  if (!t?.classList?.contains('af-content-media')) return;
  const box = t.closest('.af-ctile-media');
  if (!box) return;
  box.classList.add('af-ctile-media--none');
  box.textContent = t.tagName === 'VIDEO' ? 'Video' : 'Photo';
}, true);
// An uploaded video's length comes from the file itself once the browser has
// read its header; until then (or if it cannot) the badge stays hidden.
document.addEventListener('loadedmetadata', (ev) => {
  const t = ev.target;
  if (t?.tagName !== 'VIDEO' || !t.classList?.contains('af-content-media')) return;
  const badge = t.closest('.af-ctile-media')?.querySelector('.af-ctile-dur');
  if (!badge || !Number.isFinite(t.duration) || t.duration <= 0) return;
  badge.textContent = clockDuration(t.duration); badge.hidden = false;
}, true);
// Tiles or a list (table with the same photos). Remembered per viewer.
// Lists by default: tiles take three times the height for the same rows
// (Blake 2026-11-20, "tiles are way large"). The choice is still remembered.
function readView() { try { return localStorage.getItem(VIEW_KEY) === 'tiles' ? 'tiles' : 'list'; } catch { return 'list'; } }
function viewToggle() {
  return `<div class="af-view-toggle" role="group" aria-label="View">${[['tiles', 'Tiles'], ['list', 'List']].map(([v, label]) => `<button type="button" class="bcn-btn${S.view === v ? ' bcn-btn--primary' : ' bcn-btn--ghost'}" data-act="view-set" data-v="${v}" aria-pressed="${S.view === v}">${label}</button>`).join('')}</div>`;
}
const listThumb = (person, photo) => `<span class="af-list-thumb">${photoAvatar(person, photo)}</span>`;
function evidenceSummary(x, max = 160) {
  const e = x?.evidence || {};
  const t = String(e.snippet || e.note || e.pitch || e.title || '').trim().replace(/\s+/g, ' ');
  if (!t) return 'No fit notes yet.';
  return t.length > max ? `${t.slice(0, max)}…` : t;
}
function catalogStatBar(pct) {
  const w = Math.max(8, Math.min(100, Number(pct) || 0));
  return `<span class="af-catalog-bar" aria-hidden="true"><span class="af-catalog-bar-fill" style="width:${w}%"></span></span>`;
}
const btn = (label, act, data = {}, kind = 'surface', opts = {}) => {
  const mod = kind === 'surface' ? '' : ` bcn-btn--${kind}`;
  // `title` is for a button whose label is a glyph: the sentence a screen
  // reader and a hover both get.
  const extra = `${opts.cls ? ` ${opts.cls}` : ''}`;
  return `<button class="bcn-btn${mod}${extra}" data-act="${act}" ${Object.entries(data).map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ')}${opts.confirm ? ' data-confirm="1"' : ''}${opts.confirmText ? ` data-confirmtext="${esc(opts.confirmText)}"` : ''}${opts.disabled ? ' disabled' : ''}${opts.title ? ` title="${esc(opts.title)}" aria-label="${esc(opts.title)}"` : ''}${opts.tip ? ` title="${esc(opts.tip)}"` : ''}${opts.busy ? ` data-busy="${esc(opts.busy)}"` : ''}>${esc(label)}</button>`;
};
const field = (label, inner) => `<div class="bcn-field-group"><label class="bcn-label">${esc(label)}</label>${inner}</div>`;
// The same, with the sentence that used to sit under the field on hover
// instead. `label` is still text: only the hint is markup.
const fieldTip = (label, tip, inner) => `<div class="bcn-field-group"><label class="bcn-label">${esc(label)}${info(tip)}</label>${inner}</div>`;
// No field on this page is a sign-in field, so nothing here should ever be
// autofilled with the signed-in user's own name or email. NOFILL turns off the
// browser's autofill and tells the password managers (1Password, LastPass,
// Bitwarden, Dashlane) to skip the field, which otherwise re-fill it the moment
// it is cleared or focused (Blake 2026-11-30).
const NOFILL = 'autocomplete="off" autocorrect="off" autocapitalize="off" data-1p-ignore data-lpignore="true" data-bwignore="true" data-form-type="other"';
const input = (id, attrs = '') => `<input class="bcn-field" ${NOFILL} id="${id}" ${attrs} />`;
const pill = (t, kind = '') => `<span class="bcn-pill${kind ? ` bcn-pill--${kind}` : ''}">${esc(t)}</span>`;
// The explanation a line used to carry, on hover instead (Blake 2026-11-20:
// shorter instructions, info hovers as needed). Never the only place
// something important is said -- it is detail, not the instruction.
const info = (text) => `<span class="af-info" tabindex="0" role="note" title="${esc(text)}" aria-label="${esc(text)}">i</span>`;
const STATUS_TONE = { applied: 'accent', active: 'pos', approved: 'pos', signed_up: 'pos', marked_paid: 'pos', sent: 'accent', exported: 'accent', invited: 'accent', qualified: 'accent', under_review: 'accent', rejected: 'neg', suppressed: 'neg', terminated: 'neg', void: 'neg', bounced: 'neg', declined: 'neg' };
const statusPill = (s) => pill(s, STATUS_TONE[s] || '');
// Three words a person has to hold: found, reaching out, joined (Blake
// 2026-12-02). The stored status is unchanged and the full ladder is still on
// Records; this is only what each one is called on screen.
const PROSPECT_LABEL = { new: 'found', qualified: 'found', approved: 'reaching out', rejected: 'not a fit', invited: 'reaching out', signed_up: 'joined', suppressed: 'do not contact' };
const prospectPill = (s) => pill(PROSPECT_LABEL[s] || s, STATUS_TONE[s] || '');
// Already bought from this company. The badge is the whole feature: no queue,
// no hold on an outreach draft (Blake 2026-11-23).
const customerPill = (x) => {
  const b = pastCustomerBadge(x, (progOf(x) || prog())?.currency);
  return b ? `<span class="bcn-pill${b.tone ? ` bcn-pill--${b.tone}` : ''}" title="${esc(b.title)}">${esc(b.label)}</span>` : '';
};
// Secondary tools stay one click away, closed by default, so each tab shows
// only what most people need.
// Nothing is folded away (Blake, 2026-11-13: "i don't want hiding optional
// confusion"). Detail and admin views are not drawn on the screen they came
// from: each is collected here and shown, open, on the Records tab.
const RECORDS = new Map();
const more = (label, parts) => { RECORDS.set(label, parts.filter(Boolean)); return ''; };
// A plain, always-open section with a heading.
const section = (label, parts) => { const p = parts.filter(Boolean); return p.length ? `<section class="af-section"><h3 class="af-settings-title">${esc(label)}</h3><div class="af-stack">${p.join('')}</div></section>` : ''; };
// Records is one list at a time, picked from a row of chips (Blake
// 2026-11-17: it read as "a big spreadsheet of slop"). Each list shows its
// first RECORD_ROWS rows; "Show all" opens the rest in place.
const RECORD_GROUPS = [
  ['codes', 'Codes', ['Codes and links']],
  ['products', 'Products', ['Products']],
  ['orders', 'Orders', ['Every order']],
  ['money', 'Ledger', ['Balances', 'Periods and ledger']],
  ['messages', 'Messages', ['Message history']],
  ['recruiting', 'Recruiting', ['Recruiting tools']],
  ['team', 'Team', ['Team and status']],
];
const RECORD_ROWS = 12;
function renderRecords() {
  RECORDS.clear();
  // The screens these come from draw into their own (hidden) panels, which
  // fills RECORDS; the records themselves are drawn only here.
  renderAffiliates(); renderProspects(); renderOutreach(); renderPayoutsTab({ quiet: true });
  // Who runs Studio is the company's; a program's status belongs to one
  // program, so it shows only when one program is on the page.
  if (MANAGE && prog()) more('Team and status', ['<div id="managersCard"></div>', S.d && !companyMulti() ? stageCard() : '']);
  const groups = RECORD_GROUPS.map(([key, title, keys]) => ({ key, title, parts: keys.flatMap((k) => RECORDS.get(k) || []) })).filter((g) => g.parts.length);
  if (!groups.some((g) => g.key === S.recTab)) S.recTab = groups[0]?.key || null;
  const g = groups.find((x) => x.key === S.recTab);
  const chips = subtabs('Records', groups.map((x) => [x.key, x.title, 0]), 'rec-tab', S.recTab);
  $('recordsBody').innerHTML = g ? `${chips}<div class="af-rec-list${S.recAll ? '' : ' af-rec-capped'}" id="recList">${g.parts.join('')}</div>` : empty('Nothing recorded yet.');
  // "Show all" only where a list is longer than the first rows.
  const list = $('recList');
  if (list && !S.recAll && [...list.querySelectorAll('[role="list"]')].some((l) => l.children.length > RECORD_ROWS)) {
    list.insertAdjacentHTML('beforeend', `<div class="af-row">${btn('Show all', 'rec-all', {}, 'surface')}</div>`);
  }
  renderManagers();
}
// Records tables sort in place: the header says which column and which way,
// and the rows are ordered here (table() only draws the header).
const recSortSpec = () => ({ act: 'rec-sort', k: S.recSort?.k || '', dir: S.recSort?.dir || -1 });
const recSortRows = (rows, getters) => {
  const sp = S.recSort;
  if (!sp?.k || !getters[sp.k]) return rows;
  const g = getters[sp.k];
  return [...rows].sort((a, b) => {
    const x = g(a); const y = g(b);
    if (x === y) return 0;
    if (x === null || x === undefined || x === '') return 1;
    if (y === null || y === undefined || y === '') return -1;
    return (x > y ? 1 : -1) * sp.dir;
  });
};
// `actions` are buttons that belong to the whole list and stay in its header,
// so a control like Export never hides at the bottom of a card (audit
// finding 5).
const surface = (title, body, meta = '', id = '', actions = '', icon = '') => {
  if (EMPTY_ONLY.test(body) && !actions) return '';
  const idAttr = id ? ` id="${esc(id)}"` : '';
  return `<section class="af-surface"${idAttr}><header class="af-surface-head"><h2>${icon}${esc(title)}</h2>${meta ? `<span class="af-muted">${esc(meta)}</span>` : ''}${actions ? `<div class="af-surface-acts">${actions}</div>` : ''}</header><div class="af-surface-body">${body}</div></section>`;
};
const val = (id) => ($(id)?.value ?? '').trim();
const today = () => new Date().toISOString().slice(0, 10);
const money = (c, currency = null) => formatMoney(c, currency || ovCur());

function scrollWorkflowTo(id) {
  requestAnimationFrame(() => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
}
// Which People sub-tab a place name lands on.
function peopleSubFor(t) {
  if (t === 'prospects') { S.peopleSub = 'discovery'; S.peopleClassic = true; } else if (t === 'affiliates') { S.peopleSub = 'affiliates'; S.peopleClassic = true; } else if (t === 'people') { S.peopleSub = 'affiliates'; S.peopleClassic = false; }
}
function workflowFocusTab(t) {
  if (t === 'people') { scrollWorkflowTo('affiliatesBody'); return; }
  if (t === 'program') { scrollWorkflowTo('programBody'); return; }
  if (t === 'prospects') {
    S.prospectFilter = 'new';
    S.prospectShowAll = false;
    scrollWorkflowTo('afCreatorsList');
    return;
  }
  if (t === 'payouts') scrollWorkflowTo('payoutsBody');
  else scrollWorkflowTo(`${t}Body`);
}
function renderWorkflowTabCounts() {
  const d = S.d; const h = d?.health;
  // Company scope (People) has no one program; its counts are every program's.
  const p = d?.company ? null : prog();
  if ((!p && !d?.company) || !h) return;
  // One list now, so one badge: everything still waiting on a send. A batch
  // an AI claimed is not waiting on anybody, but health counts it as exported
  // either way -- it is the same number the list shows.
  const msgN = Number(h.outreach_approved || 0) + Number(h.outreach_exported || 0) + d.drafts.filter((x) => x.state === 'draft').length;
  const payN = (d.balances || []).filter((b) => (!p || b.currency === p.currency) && Number(b.unclaimed_cents) > 0).length;
  const onboardN = Number(h.codes_never_seen || 0) + d.codes.filter((c) => c.status === 'pending').length;
  const contentN = (d.content || []).filter((x) => x.state === 'submitted').length;
  const appliedN = d.prospects.filter((x) => x.source === 'applied' && ['new', 'qualified'].includes(x.status)).length;
  const toReview = Math.max(0, Number(h.prospects_new || 0) - appliedN);
  const counts = { people: toReview + onboardN, comms: msgN + appliedN, share: contentN, payouts: payN };
  // The People sub-tabs carry the same badges, so the split does not hide
  // what is waiting behind the sub-tab you are not on.
  const subCounts = { affiliates: onboardN, discovery: toReview };
  for (const b of document.querySelectorAll('#peopleSubtabs [data-k]')) {
    const n = subCounts[b.dataset.k];
    let badge = b.querySelector('.af-tab-count');
    if (n > 0) {
      if (!badge) { badge = document.createElement('span'); badge.className = 'af-tab-count'; b.appendChild(badge); }
      badge.textContent = num(n);
    } else if (badge) badge.remove();
  }
  for (const b of document.querySelectorAll('#tabs [data-tab]')) {
    const n = counts[b.dataset.tab];
    let badge = b.querySelector('.af-tab-count');
    if (n > 0) {
      if (!badge) { badge = document.createElement('span'); badge.className = 'af-tab-count'; b.appendChild(badge); }
      badge.textContent = num(n);
    } else if (badge) badge.remove();
  }
}
// Four panels, not six: Home, People, Money, Setup. The old tab names are
// still how the rest of this file refers to a place -- they are now the
// SECTION inside a panel, and PANEL_OF says which panel holds each one.
const PANEL_OF = {
  home: 'home', overview: 'overview', people: 'people', payouts: 'payouts', program: 'program', records: 'records',
  prospects: 'people', outreach: 'comms', comms: 'comms', affiliates: 'people', share: 'share',
};
// Where a panel's "no program yet" message goes, since People and Setup each
// hold more than one body.
const FIRST_BODY = { home: 'homeBody', overview: 'overviewBody', people: 'peopleBody', comms: 'outreachBody', share: 'shareBody', payouts: 'payoutsBody', program: 'programBody', records: 'recordsBody' };
const PLACE_HOME = { records: 'people', overview: 'home' };
const PANEL_RENDERERS = {
  home: [renderHome],
  overview: [renderOverview],
  people: [renderPeople],
  comms: [renderOutreach],
  // What reps see in their portal has its own tab (Blake 2026-11-18: "bring
  // back the share tab").
  share: [renderShare],
  payouts: [renderPayoutsTab],
  program: [renderProgram],
  records: [renderRecords],
};

// What the search matches beyond this tab, read from what the page holds,
// so a person is never left thinking a name is nowhere. Only who somebody is
// counts here -- name, handle, email, code -- never a message body or a link.
const whoText = (...xs) => xs.filter((v) => v !== null && v !== undefined && v !== '').join(' ').toLowerCase();
// How many rows the open tab shows after the search.
const HIT_ROWS = '.af-q-row, .af-items > *, table.bcn-table tbody tr, .af-slist > .af-srow';
function renderFindHits() {
  const el = $('studioHits'); if (!el) return;
  const words = findWords(); const d = S.d;
  const x = $('studioQx'); if (x) x.hidden = !words.length;
  if (!words.length) { el.hidden = true; el.innerHTML = ''; return; }
  const codesOf = {};
  for (const c of d?.codes || []) (codesOf[c.affiliate_id] ||= []).push(c.code);
  const affWho = (a) => (a ? whoText(a.display_name, a.contact_email, a.handle, ...(codesOf[a.id] || [])) : '');
  const prosWho = (y) => (y ? whoText(y.display_name, y.handle, y.contact_email) : '');
  const n = {
    people: (d?.affiliates || []).filter((a) => textHits(affWho(a), words)).length + (d?.prospects || []).filter((y) => textHits(prosWho(y), words)).length,
    comms: (d?.drafts || []).filter((y) => textHits(whoText(y.recipient_email, y.recipient_handle, prosWho(d.prospectById?.[y.prospect_id])), words)).length,
    payouts: (d?.payouts || []).filter((y) => textHits(affWho(d.affById?.[y.affiliate_id]), words)).length,
  };
  const label = { people: 'People', comms: 'Outreach', payouts: 'Money' };
  const here = PANEL_OF[S.tab] || S.tab;
  const panel = document.querySelector(`[data-panel="${here}"]`);
  const hereN = panel ? panel.querySelectorAll(HIT_ROWS).length : 0;
  const chip = (txt, act, data, on = false) => `<button type="button" class="af-seg-btn${on ? ' is-on' : ''}"${act ? ` data-act="${act}"${Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('')}` : ' disabled'}>${esc(txt)}</button>`;
  const chips = [chip(`This tab · ${num(hereN)}`, null, {}, true),
    ...Object.keys(n).filter((k) => n[k] > 0 && k !== here).map((k) => chip(`${label[k]} · ${num(n[k])}`, 'go-tab', { t: k })),
    ...S.programs.filter((y) => textHits(whoText(y.name, y.slug), words)).map((y) => chip(`Program: ${y.name}`, 'pick-program', { id: y.id, t: 'program' }))];
  el.hidden = false;
  el.innerHTML = `<span class="af-find-q">“${esc(S.find.trim())}”</span><div class="af-seg" role="group" aria-label="Search results">${chips.join('')}</div>`;
}

function renderProgramPick(company) {
  const el = $('progPick'); if (!el) return;
  // A closed program is not a place to work, so it is not offered here. The
  // <select> on the header has always put closed ones under their own
  // optgroup; this picker showed every program flat, so a workspace whose
  // first program by created_at was closed saw it sitting at the front of
  // the row -- and a workspace with one live program and one retired one got
  // a chooser it had no use for. The one exception is a closed program
  // somebody opened ON PURPOSE (the header, or ?program=): it stays listed
  // while it is the current one, or the row would not say where they are.
  const open = openPrograms();
  const current = S.programs.find((y) => y.id === S.programId) || null;
  const list = current && current.status === 'closed' ? open.concat([current]) : open;
  el.hidden = company || list.length < 2 || S.creating;
  if (el.hidden) { el.innerHTML = ''; return; }
  const opts = list;
  const on = (id) => (id === ALL ? isAll() : S.programId === id);
  el.innerHTML = `<span class="af-muted">Program</span><div class="af-seg" role="radiogroup" aria-label="Program">${opts.map((y) => `<button type="button" class="af-seg-btn${on(y.id) ? ' is-on' : ''}" role="radio" aria-checked="${on(y.id)}" data-act="pick-prog" data-id="${esc(y.id)}">${esc(y.name)}</button>`).join('')}</div>`;
}

// Everything the page read, before the switcher narrows it for a draw.
let WHOLE = null;
function render() {
  const p = prog();
  const company = companyScope();
  const main = document.querySelector('.silo-main.af-studio');
  main?.classList.toggle('af-studio--ready', !!p || isAll() || company);
  main?.classList.toggle('af-studio--workflow', (!!p || company) && !['overview', 'program', 'records'].includes(S.tab));
  // No program filter at the top of the page (Blake 2026-11-24: "remove
  // that"). People is one company list. A tab that is about one program's
  // settings, numbers or money picks it inside the tab, with buttons. The
  // old dropdown stays in index.html, hidden there, so it never shows even
  // while the page is still loading.
  renderProgramPick(company);
  for (const s of document.querySelectorAll('[data-panel]')) s.hidden = s.dataset.panel !== S.tab;
  renderPeopleSubtabs();
  renderDialog();
  // The Message queue, Records and the program report open from People and
  // Overview; their tab stays lit, and one press goes back.
  // Back goes where the person came from (Money's "Orders and ledger" goes
  // back to Money), else to the tab the place belongs to.
  const from = PLACE_HOME[S.tab] ? (S.placeFrom && !PLACE_HOME[S.placeFrom] ? S.placeFrom : PLACE_HOME[S.tab]) : null;
  const home = from || S.tab;
  const back = $('placeBack');
  if (back) {
    back.hidden = !from;
    const NAMES = { home: 'Overview', people: 'People', payouts: 'Money', share: 'Share', program: 'Settings' };
    back.innerHTML = from ? btn(`‹ ${NAMES[from] || 'Back'}`, 'go-tab', { t: from }, 'ghost') : '';
  }
  for (const b of document.querySelectorAll('#tabs [data-tab]')) {
    const on = PANEL_OF[b.dataset.tab] === home;
    b.classList.toggle('bcn-tab--active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  }
  renderKpis();
  if (!company && isAll()) { renderAll(); return; }
  if (!p && !company && S.tab !== 'program') {
    const body = $(FIRST_BODY[S.tab] || 'overviewBody');
    if (body) body.innerHTML = card('Start here', `<p>No affiliate program exists for this company yet.</p>${MANAGE ? btn('Create a program', 'new-program', {}, 'primary') : '<p class="af-muted">Ask someone with Affiliate Studio access to create one.</p>'}`);
    return;
  }
  // Nothing read yet: a tab pressed while the first read is still out, or
  // a first read that a later one replaced, draws nothing here -- the read
  // still out draws the page when it lands.
  if (S.d === undefined) return;
  // The switcher narrows what a company tab shows to one program, without a
  // second read: every list is filtered by its program_id for this draw.
  const full = S.d; WHOLE = full;
  if (company && S.lens !== ALL_LENS && full) S.d = lensData(full, S.lens);
  try {
    for (const r of (PANEL_RENDERERS[S.tab] || PANEL_RENDERERS.overview)) r();
  } finally { S.d = full; }
  const panel = document.querySelector(`[data-panel="${PANEL_OF[S.tab] || 'overview'}"]`);
  const first = $(FIRST_BODY[PANEL_OF[S.tab]] || '');
  if (panel && first && ![...panel.querySelectorAll('.af-stack, .af-ov')].some((el) => el.innerHTML.trim())) first.innerHTML = findEmpty('Nothing waiting here.');
  renderFindHits();
  renderWorkflowTabCounts();
}

// ── One People list, one Overview (Blake 2026-12-15, "Steps 1 and 2") ─────
// People is one table of everybody, at the stage they are in, with the ONE
// press that moves them along. A press never moves the page: the row stays
// where it was for this visit, showing its new stage, and the line above the
// table says what happened and where they are now. Only the stage chips and
// the Program switcher change what is shown.
const PL_TONE = { found: '', reaching: 'warn', waiting: 'accent', replied: 'accent', joined: 'accent', earning: 'pos', closed: '' };
const PL_PAGE = 100;
// The program a row is in, as a tag. Pressing it sets the switcher, which is
// the only other thing (besides the chips) that changes the view.
const progTag = (id) => (S.programs.length > 1 && id
  ? `<button type="button" class="bcn-pill bcn-pill--accent af-progtag" data-act="lens-set" data-v="${esc(id)}" title="Show only ${esc(progName(id))}">${esc(progName(id))}</button>` : '');
const dayShort = (v) => {
  if (!v) return '';
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? '' : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};
const firstName = (r) => String(r?.name || '').split(/[\s@]/)[0] || 'them';
// The last 30 days per affiliate, in the page's main currency: what the
// Sales and Earned columns and Top earners show.
// The currency the page's money is in: the program the switcher shows, else
// the company's main one.
const plCur = () => (S.lens !== ALL_LENS ? (S.programs.find((x) => x.id === S.lens)?.currency || ovCur()) : ovCur()).toUpperCase();
function per30(d) {
  if (!d?.ovAttributions) return new Map();
  const to = today(); const from = ovDay(29);
  const list = ovPerAffiliate({
    rows: d.ovAttributions, ledger: d.ovLedger || [], performance: d.performance, affiliates: d.affiliates,
    currency: plCur(), from, to, prevFrom: ovDay(59), prevTo: ovDay(30),
  });
  // Commission is unknown, not zero, when the ledger did not load.
  return new Map(list.map((x) => [x.id, d.ovLedger ? x : { ...x, comm: null }]));
}
function plRows(d = S.d) {
  if (!d) return [];
  const per = per30(d);
  return peopleLine(d).map((r) => {
    const w = r.affiliate ? per.get(r.affiliate.id) : null;
    // A row in another currency than the page's is not counted in it: a dash.
    const other = r.currency && String(r.currency).toUpperCase() !== plCur();
    const known = !!d.ovAttributions && r.affiliate && !other;
    return { ...r, s30: known ? (w ? w.sales : 0) : null, e30: known && d.ovLedger ? (w ? w.comm : 0) : null, o30: w ? w.orders : 0, cur30: plCur() };
  });
}
// The rows the open chip shows, after the page search. A row pressed on this
// visit stays in its chip until the chip or the switcher changes.
function plVisible(rows) {
  const words = findWords();
  const k = S.stage || 'all';
  const plat = S.plPlatform || '';
  return plSorted(rows.filter((r) => (k === 'all' ? r.stage !== 'closed' : r.stage === k || S.kept?.has(r.key))
    && (!words.length || textHits(whoText(r.name, r.email, r.handle, r.code), words))
    && (!plat || plPlatform(r) === plat) && (!S.plEmail || !!r.email)));
}
// People's sortable columns (Blake's vet 2026-12-15). Unsorted is the line's
// own order; a tie keeps it. A dash (unknown money) sorts last either way.
const PL_STAGE_RANK = Object.fromEntries(['found', 'reaching', 'waiting', 'replied', 'joined', 'earning', 'closed'].map((k, i) => [k, i]));
const PL_SORT = {
  name: (r) => String(r.name || '').toLowerCase(),
  stage: (r) => PL_STAGE_RANK[r.stage] ?? 99,
  last: (r) => (r.last?.at ? String(r.last.at) : null),
  s30: (r) => r.s30, e30: (r) => r.e30,
};
function plSorted(rows) {
  const s = S.plSort; const f = s && PL_SORT[s.k];
  return f ? sortRowsBy(rows, f, s.dir) : rows;
}
// Their photo where research or their portal has one; initials otherwise.
const plPhoto = (r) => (r.affiliate ? affiliatePhotoUrl(r.affiliate, r.prospect?.evidence) : prospectPhotoUrl(r.prospect?.evidence));
const plThumb = (r) => listThumb({ name: r.name, email: r.email }, plPhoto(r));
// Their platform and handle, linking out to the profile (a new tab).
const plProfile = (r) => {
  const label = [plPlatform(r), r.handle && r.handle !== r.name ? r.handle : ''].filter(Boolean).join(' · ');
  if (!label) return '';
  const url = plDmUrl(r);
  return `${url ? ext(url, `${label} ↗`) : esc(label)} · `;
};
const plDmUrl = (r) => r.prospect?.profile_url || r.prospect?.evidence?.social?.profile_url || r.affiliate?.profile_url || '';
const plPlatform = (r) => {
  const pr = r.prospect || {};
  const plat = pr.profile_url ? pr.platform : (pr.evidence?.social?.platform || pr.platform);
  return PLATFORM_NAMES[plat] || plat || '';
};
// The one button on a row: what moves this person along, by stage and
// channel. Flat, not filled (Blake 2026-12-04). ↗ marks the only press that
// leaves SILO: a DM, which the person sends themselves.
function plButton(r) {
  if (!MANAGE) return '';
  const id = r.draft?.id;
  const st = nextStep(r, { mailbox: canMail(S.sender), dmCopied: !!(id && S.dmCopied?.has(id)), aiSends: (S.d?.aiApps || []).some((a) => a.canSend) });
  if (!st) return r.stage === 'waiting' ? '<span class="af-sub">Waiting on them</span>' : r.stage === 'reaching' ? '<span class="af-sub">In the Message queue</span>' : '';
  const keep = r.key;
  switch (st.act) {
    case 'reach': return btn('Reach out', 'pl-reach', { id: r.prospect.id, keep }, 'surface', { busy: 'Writing…' });
    case 'send': {
      // The mailbox it goes from is named and pinned, like the queue's card.
      const m = S.sender?.senders?.[0] || { connection_id: '', label: S.sender?.via || S.sender?.choices?.[0] || '' };
      return btn(m.label ? `Send from ${m.label}` : 'Send', 'pl-send', { id, keep, via: m.label, conn: m.connection_id || '' }, 'surface', { busy: 'Sending…', tip: `SILO sends it from ${m.label || 'your mailbox'} and marks it sent.` });
    }
    case 'copy-send': return btn('Copy and mark sent', 'pl-copy-send', { id, keep }, 'surface', { busy: 'Copying…', tip: 'Copies the email with their private link. You send it from your own mail.' });
    case 'dm-open': return btn(`Copy and open ${plPlatform(r) || 'their account'} ↗`, 'pl-dm-open', { id, keep }, 'surface', { tip: 'Copies the message and opens their account. Send it there, then press I sent it.' });
    case 'dm-sent': return `<span class="af-rowacts">${btn('Not sent', 'pl-dm-unsent', { id, keep }, 'ghost')}${btn('I sent it', 'pl-dm-sent', { id, keep }, 'surface', { busy: 'Saving…' })}</span>`;
    case 'invite': return btn('Send invite', 'pl-invite', { id: r.prospect.id, keep }, 'surface', { busy: 'Sending…', tip: `Emails ${firstName(r)} their private invite link. They join straight in, no approval.` });
    default: return '';
  }
}
const plMoney = (c, r, cur = null) => (c === null || c === undefined ? '—' : (SEES_MONEY ? money(c, cur || r?.currency || null) : '—'));
// What the last press did, under the controls: green with where the person
// is now, red with the reason and Try again. A DM marked sent can be put back
// for a minute.
function pressedLine() {
  const p = S.pressed;
  if (!p || !['home', 'people'].includes(S.tab)) return '';
  const undo = p.undo && S.justSent?.[p.undo]?.was && Date.now() - S.justSent[p.undo].at < JUST_SENT_MS ? btn('Undo', 'draft-sent-undo', { id: p.undo }, 'ghost') : '';
  return p.ok
    ? `<div class="af-pressed af-pressed--ok" role="status" id="pressedLine">${pill('Saved', 'pos')}<span>${esc(p.msg)}</span>${undo}</div>`
    : `<div class="af-pressed af-pressed--bad" role="alert" id="pressedLine">${pill('Didn’t go', 'neg')}<span>${esc(p.msg)}</span>${p.act ? btn('Try again', 'pressed-retry', {}, 'surface', { busy: 'Trying…' }) : ''}</div>`;
}
function ensureSender() {
  if (MANAGE && S.sender === undefined) {
    S.sender = null;
    probeSender().then((r) => { S.sender = r; if (['home', 'people'].includes(S.tab)) render(); });
  }
}
function renderPeople() {
  const el = $('peopleBody'); if (!el) return;
  if (S.peopleClassic) {
    el.innerHTML = `<div class="af-row af-backrow">${btn('‹ People', 'people-line', {}, 'ghost')}</div>`;
    renderAffiliates(); renderProspects(); renderCustomers();
    return;
  }
  ensureSender();
  const rows = plRows();
  // Your customers is a chip beside Everyone (Blake 2026-12-15): its list
  // opens in the same spot, under the same chips, not on a screen of its own.
  if (custChipOn()) { el.innerHTML = peopleList(rows, true); renderCustomers(); return; }
  const open = S.person ? rows.find((r) => r.key === S.person) : null;
  el.innerHTML = open ? personPage(rows, open) : peopleList(rows);
}
const custChipOn = () => S.tab === 'people' && !S.peopleClassic && !S.person && S.stage === 'customers';
function peopleList(rows, custOnly = false) {
  const n = stageCounts(rows);
  const all = rows.filter((r) => r.stage !== 'closed').length;
  const k = S.stage || 'all';
  const chip = (key, label, count) => `<button type="button" class="af-stage${k === key ? ' is-on' : ''}" data-act="people-stage" data-k="${key}" aria-pressed="${k === key}"><b class="af-mono">${count == null ? '—' : num(count)}</b><span>${esc(label)}</span></button>`;
  // The customer count is known once the list has been read (it stays lazy).
  const custN = S.cust?.kpi?.customers;
  const chips = `<div class="af-stages" role="group" aria-label="Stage">${chip('all', 'Everyone', all)}${chip('customers', 'Your customers', custN ?? null)}<span class="af-stages-sep" aria-hidden="true"></span>${PEOPLE_STAGES.map(([key, label]) => chip(key, label, n[key])).join('')}</div>`;
  // Three buttons, the rest behind ··· (Blake 2026-12-15: "8>3 is good").
  const tools = `<div class="af-row af-pl-tools">${btn('Find creators', 'people-classic', { k: 'discovery' })}${MANAGE ? btn('Add people', 'people-add') : ''}${btn('···', 'people-more', {}, 'ghost', { title: 'More' })}</div>`;
  const more = S.peopleMore ? `<div class="af-row af-pl-more" id="peopleMore">${MANAGE ? btn('Import reps', 'people-import', {}, 'ghost') : ''}${btn('Affiliates and codes', 'people-classic', { k: 'affiliates' }, 'ghost')}${btn('Records', 'go-tab', { t: 'records' }, 'ghost')}${btn('Program report', 'go-tab', { t: 'overview' }, 'ghost')}</div>` : '';
  if (custOnly) return `${pressedLine()}<div id="peopleFlash" class="af-flash"></div>${tools}${more}${chips}`;
  const shown = plVisible(rows);
  const cap = S.plShow || PL_PAGE;
  const progCol = S.programs.length > 1;
  const pick = MANAGE;
  const sel = S.plSel || new Set();
  const body = shown.slice(0, cap).map((r) => `<tr data-key="${esc(r.key)}">
    ${pick ? `<td class="af-pick-cell"><input type="checkbox" class="af-pick" data-act="pl-pick" data-k="${esc(r.key)}" aria-label="Select ${esc(r.name)}"${sel.has(r.key) ? ' checked' : ''} /></td>` : ''}
    <td><div class="af-list-who">${plThumb(r)}<div><button type="button" class="af-namebtn" data-act="person-open" data-k="${esc(r.key)}">${esc(r.name)}</button><div class="af-sub">${plProfile(r)}${esc([r.email ? 'email' : 'no email'].join(''))}</div></div></div></td>
    <td>${pill(PEOPLE_STAGE_LABEL[r.stage] || r.stage, PL_TONE[r.stage])}</td>
    ${progCol ? `<td>${progTag(r.programId)}</td>` : ''}
    <td class="af-mono">${esc(r.code || '—')}</td>
    <td class="af-sub">${esc(r.last ? `${r.last.what} ${dayShort(r.last.at)}` : '—')}</td>
    <td class="bcn-num">${plMoney(r.s30, r, r.cur30)}</td>
    <td class="bcn-num">${plMoney(r.e30, r, r.cur30)}</td>
    <td class="af-pl-act">${plButton(r)}</td></tr>`).join('');
  const sh = (key, label, cls = '') => {
    const on = S.plSort?.k === key;
    const arrow = on ? (S.plSort.dir > 0 ? '↑' : '↓') : '↕';
    return `<th${cls ? ` class="${cls}"` : ''}${on ? ` aria-sort="${S.plSort.dir > 0 ? 'ascending' : 'descending'}"` : ''}><button type="button" class="af-th-sort${on ? ' is-on' : ''}" data-act="pl-sort" data-k="${key}" aria-label="Sort by ${esc(label)}">${esc(label)}<span aria-hidden="true">${arrow}</span></button></th>`;
  };
  const allOn = shown.length > 0 && shown.every((r) => sel.has(r.key));
  const head = `<tr>${pick ? `<th class="af-pick-cell"><input type="checkbox" class="af-pick" data-act="pl-pick-all" aria-label="Select all ${num(shown.length)}"${allOn ? ' checked' : ''} /></th>` : ''}${sh('name', 'Person')}${sh('stage', 'Stage')}${progCol ? '<th>Program</th>' : ''}<th>Code</th>${sh('last', 'Last touch')}${sh('s30', 'Sales 30d', 'bcn-num')}${sh('e30', 'Earned 30d', 'bcn-num')}<th></th></tr>`;
  const cols = (progCol ? 8 : 7) + (pick ? 1 : 0);
  const bulk = pick ? plBulkBar(shown) : '';
  const table = `<div class="af-pl-wrap"><table class="bcn-table af-pl" id="peopleTable"><thead>${head}</thead><tbody>${body || `<tr><td colspan="${cols}" class="af-sub">Nobody here right now.</td></tr>`}</tbody></table></div>`;
  const moreRows = shown.length > cap ? `<div class="af-row">${btn(`Show ${num(Math.min(PL_PAGE, shown.length - cap))} more`, 'people-show-more', {}, 'ghost')}<span class="af-muted">${num(shown.length)} in all</span></div>` : '';
  // Platform and has-email filters, beside the chips. Platforms are the ones
  // these people are on, never a fixed list.
  const plats = [...new Set(rows.map(plPlatform).filter(Boolean))].sort();
  const seg = (on, act, data, label) => `<button type="button" class="af-seg-btn${on ? ' is-on' : ''}" data-act="${act}"${Object.entries(data).map(([a, v]) => ` data-${a}="${esc(v)}"`).join('')} aria-pressed="${on}">${esc(label)}</button>`;
  const filters = `<div class="af-row af-pl-filters" id="peopleFilters">${plats.length > 1 ? `<div class="af-seg" role="group" aria-label="Platform">${seg(!S.plPlatform, 'pl-platform', { k: '' }, 'All platforms')}${plats.map((x) => seg(S.plPlatform === x, 'pl-platform', { k: x }, x)).join('')}</div>` : ''}<div class="af-seg" role="group" aria-label="Email">${seg(!!S.plEmail, 'pl-email', {}, 'Has email')}</div></div>`;
  return `${mailStripHtml()}${pressedLine()}<div id="peopleFlash" class="af-flash"></div>${tools}${more}${chips}${filters}${bulk}${table}${moreRows}`;
}
// One person, as a page: everything about them in one place, and Prev / Next
// through the chip they were opened from (Blake 2026-12-15).
// Ticked rows on the one People table, and the bulk bar over them (Blake
// 2026-12-15: "ensure bulk edits from current in place"). Only rows still
// shown count, so a chip or filter change never acts on people out of sight.
function plPicked(shown) {
  const sel = S.plSel || new Set();
  return shown.filter((r) => sel.has(r.key));
}
function plBulkBar(shown) {
  const picked = plPicked(shown);
  if (!picked.length) return '';
  const pros = picked.filter((r) => r.prospect && !r.affiliate).length;
  const affs = picked.filter((r) => r.affiliate).length;
  const acts = [
    pros ? btn(`Reach out ${num(pros)}`, 'pl-bulk-pros', { s: 'approved' }, 'primary', { busy: 'Working…' }) : '',
    pros ? btn('Not a fit', 'pl-bulk-pros', { s: 'rejected' }) : '',
    pros ? btn('Do not contact', 'pl-bulk-pros', { s: 'suppressed' }, 'surface', { confirm: true }) : '',
    affs ? btn(`Pause ${num(affs)}`, 'pl-bulk-aff', { s: 'paused' }) : '',
    affs ? btn('Resume', 'pl-bulk-aff', { s: 'active' }) : '',
    affs ? btn(`Email ${num(affs)}`, 'pl-bulk-email') : '',
  ].join('');
  return `<div class="af-row af-bulk" id="peopleBulk"><span class="af-mono">${num(picked.length)} selected</span>${acts}${btn('Clear', 'pl-pick-none')}</div>`;
}
// Edit a person where you are working on them (Blake 2026-12-15: "if only
// have dm, but find email, obviously want to update their account and comms
// paths"). Someone who joined is edited on their affiliate record; anyone
// else on the profile discovery found, whose save also moves their messages.
function personEditBtn(r) {
  if (!MANAGE) return '';
  if (r.affiliate) return btn('Edit', 'aff-edit', { id: r.affiliate.id }, 'ghost');
  if (r.prospect) return btn('Edit', 'prospect-edit', { id: r.prospect.id }, 'ghost');
  return '';
}
// An affiliate's email is how they sign in to their portal and get paid, so
// it is only edited while their invite is still out (the Fix email rule).
const affEmailEditable = (a) => a.status === 'invited' && !a.terms_accepted_at;
function affEditBody(a) {
  return `<div class="af-grid">
    ${field('Name', input('eaName', `value="${esc(a.display_name || '')}" maxlength="200"`))}
    ${field('Platform', platSelect('eaPlat', a.platform))}
    ${field('Handle', input('eaHandle', `value="${esc(a.handle || '')}" placeholder="@name"`))}
    ${field('Profile URL', input('eaUrl', `value="${esc(a.profile_url || '')}" placeholder="https://"`))}
    ${affEmailEditable(a) ? field('Email', input('eaEmail', `type="email" value="${esc(a.contact_email || '')}"`)) : ''}
  </div>${dlgFoot(btn('Save', 'aff-save', { id: a.id }, 'primary'), btn('Cancel', 'dialog-close'))}`;
}
function personPage(rows, r) {
  const d = S.d;
  const list = plVisible(rows);
  const i = list.findIndex((x) => x.key === r.key);
  const chipLabel = (S.stage || 'all') === 'all' ? 'Everyone' : PEOPLE_STAGE_LABEL[S.stage];
  const nav = `<div class="af-row af-backrow">${btn('‹ People', 'person-close', {}, 'ghost')}<span class="af-grow"></span>${i >= 0 ? `<span class="af-muted">${num(i + 1)} of ${num(list.length)} in ${esc(chipLabel)}</span>${btn('‹ Prev', 'person-open', { k: list[i - 1]?.key || '' }, 'ghost', { disabled: i <= 0 })}${btn('Next ›', 'person-open', { k: list[i + 1]?.key || '' }, 'ghost', { disabled: i >= list.length - 1 })}` : ''}</div>`;
  const a = r.affiliate; const pr = r.prospect;
  const joined = ['joined', 'earning'].includes(r.stage);
  const sub = `${plProfile(r)}${esc(r.email || 'no email')}`;
  const who = `<div class="af-person-head"><span class="af-list-thumb af-person-av">${photoAvatar({ name: r.name, email: r.email }, plPhoto(r))}</span><h2 class="af-person-name">${esc(r.name)}</h2>${pill(PEOPLE_STAGE_LABEL[r.stage] || r.stage, PL_TONE[r.stage])}${progTag(r.programId)}<span class="af-sub">${sub}</span><span class="af-grow"></span>${personEditBtn(r)}${plButton(r)}</div>`;
  const bal = r.bal || {};
  const owed = a ? Number(bal.earned_cents || 0) - Number(bal.paid_cents || 0) : null;
  // The same metric cards as Overview and the program report.
  const kpis = `<div class="af-ov-metrics af-home-kpis af-person-kpis">${[
    ovMetricCard('Sales 30d', plMoney(r.s30, r, r.cur30), '', ''), ovMetricCard('Orders 30d', a ? num(r.o30) : '—', '', ''),
    ovMetricCard('Earned 30d', plMoney(r.e30, r, r.cur30), '', ''), ovMetricCard('Owed now', plMoney(owed, r), '', ''),
    ovMetricCard('Paid to date', plMoney(a ? Number(bal.paid_cents || 0) : null, r), '', '')].join('')}</div>`;
  const p = S.programs.find((x) => x.id === r.programId) || null;
  const apply = p?.intake_mode === 'open' && p.slug ? applyUrl(location.origin, CO, p.slug) : '';
  // The three links, by name: Invite (only this person), Apply (anyone, the
  // program's form), Sales (earns them commission).
  const linkRow = (name, whoFor, url, state, act) => `<div class="af-link-row"><div><strong>${esc(name)}</strong><div class="af-sub">${esc(whoFor)}</div></div><div>${url ? `<code class="af-mono">${esc(url)}</code>` : ''}<div class="af-sub">${esc(state)}</div></div><div>${act}</div></div>`;
  const links = [];
  if (a && ['invited', 'pending_terms'].includes(a.status)) {
    links.push(linkRow('Invite link', `Only ${firstName(r)} · joins ${progName(r.programId) || 'the program'}`, '', `Sent ${dayShort(a.created_at)} · not finished yet`, MANAGE && pr && r.email ? btn('Send a new one', 'pl-invite', { id: pr.id, keep: r.key }, 'surface', { busy: 'Sending…' }) : ''));
  }
  if (apply && !joined) links.push(linkRow('Apply link', `Anyone · ${progName(r.programId) || 'program'} application`, apply, 'They fill in the form', btn('Copy', 'copy-text', { t: apply })));
  for (const l of (a ? (d.links || []).filter((x) => x.affiliate_id === a.id) : [])) {
    const u = linkUrl(l);
    links.push(linkRow('Sales link', `Earns ${firstName(r)} commission`, u, l.status || '', u ? btn('Copy', 'copy-text', { t: u }) : ''));
  }
  const inviteOut = a && ['invited', 'pending_terms'].includes(a.status);
  // An invite goes to somebody added by hand, who applied or was imported --
  // or anybody already approved with no message still on its way to them.
  const openDraft = r.draft && ['draft', 'approved', 'exported'].includes(r.draft.state);
  const canInvite = pr && r.email && (INVITE_SOURCES.has(pr.source) || (['approved', 'invited'].includes(pr.status) && !openDraft));
  const linkAct = !MANAGE || joined || inviteOut || r.stage === 'closed' ? '' : (canInvite
    ? btn('Send invite', 'pl-invite', { id: pr.id, keep: r.key }, 'surface', { busy: 'Sending…', tip: `Emails ${firstName(r)} their private invite link. They join straight in, no approval.` })
    : apply ? btn('Copy apply link', 'copy-text', { t: apply }, 'surface', { tip: 'No email on file: copies the program’s apply link for your DM. They fill in the form and you approve.' }) : '');
  const block = (title, inner, acts = '') => `<section class="af-block"><div class="af-person-bh"><h3>${esc(title)}</h3>${acts}</div>${inner}</section>`;
  const kv = (l, v) => `<div class="af-kv"><span>${l}</span><span>${v}</span></div>`;
  const codes = a ? (d.codes || []).filter((c) => c.affiliate_id === a.id) : [];
  const codeBlock = codes.length ? codes.map((c) => kv(`<strong class="af-mono">${esc(c.code)}</strong>`, `${pill(c.status, c.status === 'active' ? 'pos' : '')} <span class="af-sub">from ${esc(fmtDate(c.starts_on))}${c.ends_on ? ` to ${esc(fmtDate(c.ends_on))}` : ''}</span>`)).join('')
    : '<span class="af-sub">Made when they join</span>';
  const drafts = pr ? (d.drafts || []).filter((x) => x.prospect_id === pr.id) : [];
  const msgs = a ? (d.affMessages || []).filter((x) => x.affiliate_id === a.id) : [];
  const msgRows = [
    ...drafts.map((x) => [x.sent_marked_at || x.updated_at || x.created_at, x.subject || (isDm(x) ? 'DM' : 'Email'), x.state === 'sent' ? `sent ${dayShort(x.sent_marked_at)}` : x.state]),
    ...msgs.map((x) => [x.sent_at || x.created_at, x.subject || 'Email', `${x.status} ${dayShort(x.sent_at || x.created_at)}`]),
  ].sort((m, n) => String(n[0] || '').localeCompare(String(m[0] || ''))).slice(0, 8);
  const msgBlock = msgRows.length ? msgRows.map(([, s, st]) => kv(esc(s), `<span class="af-sub">${esc(st)}</span>`)).join('') : '<span class="af-sub">None yet</span>';
  // A DM went with no email on file: the address they reply with turns them
  // into an email, the same field the Outreach card had.
  const dmWait = MANAGE && r.draft && isDm(r.draft) && r.draft.state === 'sent' && !r.email
    ? `<div class="af-lane-email"><input class="bcn-field" type="email" id="personEmail" placeholder="Their email" autocomplete="off" aria-label="Their email" />${btn('Use email', 'lane-add-email', { id: r.draft.id, keep: r.key, input: 'personEmail' })}</div>` : '';
  const acct = a ? (d.payAccounts || []).find((x) => x.affiliate_id === a.id) : null;
  const unclaimed = Number(bal.unclaimed_cents || 0);
  const moneyBlock = !a || (!owed && !Number(bal.paid_cents || 0))
    ? '<span class="af-sub">Starts with their first sale</span>'
    : `${kv(paypalMark(), esc(acct?.payout_email || 'not set'))}${kv('Owed', plMoney(owed, r))}${kv('Paid to date', plMoney(Number(bal.paid_cents || 0), r))}${
      MANAGE && SEES_MONEY && unclaimed > 0 ? `<div class="af-row">${btn(`Build payout · ${money(unclaimed, r.currency)}`, 'payout-build', { aff: a.id, keep: r.key }, 'surface', { busy: 'Building…' })}</div>` : ''}`;
  const posts = a ? (d.content || []).filter((x) => x.affiliate_id === a.id).slice(0, 5) : [];
  const postBlock = posts.length ? posts.map((x) => kv(esc(x.title || x.caption || x.kind || 'Post'), `<span class="af-sub">${esc(x.state)} ${dayShort(x.submitted_at)}</span>`)).join('') : '<span class="af-sub">None yet</span>';
  const trail = [];
  if (pr?.collected_at) trail.push([pr.collected_at, pr.source === 'applied' ? 'Applied' : `Found · ${sourceLabel(pr.source) || 'added'}`]);
  for (const x of drafts) {
    trail.push([x.created_at, `${isDm(x) ? 'DM' : 'Email'} written`]);
    if (x.sent_marked_at) trail.push([x.sent_marked_at, x.sent_evidence || 'Sent']);
  }
  if (a?.created_at) trail.push([a.created_at, a.status === 'invited' ? 'Invite sent' : `Added to ${progName(a.program_id) || 'the program'}`]);
  if (a?.terms_accepted_at) trail.push([a.terms_accepted_at, 'Joined']);
  for (const c of codes) trail.push([c.created_at || c.starts_on, `Code ${c.code} made`]);
  for (const x of msgs) trail.push([x.sent_at || x.created_at, `Emailed: ${x.subject || 'message'}`]);
  for (const x of (a && SEES_MONEY ? (d.payouts || []).filter((y) => y.affiliate_id === a.id && y.status === 'marked_paid') : [])) trail.push([x.paid_at || x.updated_at || x.created_at, `Paid ${money(x.amount_cents, x.currency)}`]);
  if (r.perf?.last_order_day) trail.push([`${r.perf.last_order_day}T12:00:00Z`, 'Last sale']);
  trail.sort((m, n) => String(n[0] || '').localeCompare(String(m[0] || '')));
  const trailBlock = trail.length ? `<ul class="af-trail">${trail.slice(0, 20).map(([at, t]) => `<li><span class="af-sub">${esc(dayShort(at))}</span><span>${esc(t)}</span></li>`).join('')}</ul>` : '<span class="af-sub">Nothing yet</span>';
  return `${nav}${pressedLine()}<div id="peopleFlash" class="af-flash"></div><article class="af-person" id="personPage" data-key="${esc(r.key)}">${who}${kpis}
    <div class="af-person-cols"><div>${block('Links', links.join('') || '<span class="af-sub">None yet</span>', linkAct)}${block('Codes', codeBlock, codes.length ? `<span class="af-sub af-row">${shopifyMark()} in your store</span>` : '')}${block('Messages', msgBlock + dmWait)}</div>
    <div>${block('Money', moneyBlock)}${block('Posts shared', postBlock)}${block('History', trailBlock)}</div></div></article>`;
}

// The Overview tab: five numbers, what needs a person, the line from found to
// earning, and who is selling. Every button works in place.
function reportScope() {
  const scope = affiliateReportingScope(S.programs, S.d, S.includeTestReporting);
  if (scope.data !== S.d && scope.data?.company) scope.data.health = sumHealth(scope.data.healthByProgram);
  return scope;
}
function testReportingToggle() {
  if (!S.programs.some((p) => p.status === 'closed' && p.reporting_test_only === true)) return '';
  return `<div class="af-row">${btn(S.includeTestReporting ? 'Hide test history' : 'Include test history', 'report-test-history', {}, 'surface')}${S.includeTestReporting ? '<span class="af-muted">Totals include test activity</span>' : ''}</div>`;
}
function renderHome() {
  const el = $('homeBody'); const { data: d } = reportScope(); if (!el || !d) return;
  ensureSender();
  const rows = plRows(d);
  const n = stageCounts(rows);
  const cur = plCur();
  const from = ovDay(29); const to = today();
  const loaded = !!d.ovAttributions;
  const w = loaded ? ovWindow(d.ovAttributions, { from, to, currency: cur }) : null;
  const comm = d.ovLedger ? ovLedgerTotal(d.ovLedger, { from, to, currency: cur }) : null;
  const owed = ovUnpaid(d.balances, cur);
  const inNow = n.joined + n.earning;
  const joined30 = (d.affiliates || []).filter((a) => ['active', 'paused'].includes(a.status) && (a.terms_accepted_at || a.created_at) >= `${from}T00:00:00`).length;
  // The Program tab's own metric cards: value, change on the 30 days before,
  // and the 12-week trend (Blake 2026-12-15: use the current design).
  const pw = loaded ? ovWindow(d.ovAttributions, { from: ovDay(59), to: ovDay(30), currency: cur }) : null;
  const commPrev = d.ovLedger ? ovLedgerTotal(d.ovLedger, { from: ovDay(59), to: ovDay(30), currency: cur }) : null;
  const opt = { today: to, weeks: OV_WEEKS, currency: cur };
  const vs = '<span>vs previous 30 days</span>';
  const kpis = `<div class="af-ov-metrics af-home-kpis" id="homeKpis">${[
    ovMetricCard('Sales from affiliates 30d', w && SEES_MONEY ? moneyRound(w.sales, cur) : '—', w && SEES_MONEY ? `${ovDelta(w.sales, pw.sales)}${vs}` : '',
      loaded ? ovSpark(ovWeekly(d.ovAttributions, { ...opt, pick: (r) => (OV_EARNING_BASES.includes(r.basis) ? Number(r.gross_subtotal_cents || 0) : 0) }), 'accent') : ''),
    ovMetricCard('Commission earned 30d', comm !== null && SEES_MONEY ? moneyRound(comm, cur) : '—', comm !== null && SEES_MONEY ? `${ovDelta(comm, commPrev)}${vs}` : '',
      d.ovLedger ? ovSpark(ovWeekly(d.ovLedger, { ...opt, pick: (r) => Number(r.amount_cents || 0) }), 'pos') : ''),
    ovMetricCard('Owed now', SEES_MONEY ? money(owed, cur) : '—', '<span>earned, not yet paid</span>', ''),
    ovMetricCard('Joined who are earning', `${num(n.earning)} of ${num(inNow)}`, '<span>sold in their lifetime</span>', ''),
    ovMetricCard('Joined 30d', num(joined30), `<span>${esc(`${num(n.reaching + n.waiting)} on the way`)}</span>`, ''),
  ].join('')}</div>`;
  // Needs you: each line carries the press that finishes it, right here.
  const need = [];
  const byProg = (list) => (S.programs.length > 1
    ? `<div class="af-sub">${esc(S.programs.map((x) => [x.name, list.filter((y) => y.program_id === x.id).length]).filter(([, k]) => k).map(([a, k]) => `${a} ${num(k)}`).join(', '))}</div>` : '');
  const posts = (d.content || []).filter((x) => x.state === 'submitted');
  if (posts.length) need.push([`<span id="needPosts">${esc(plural(posts.length, 'post'))} from affiliates${byProg(posts)}</span>`, btn('Open', 'share-open', { k: 'content' }, 'surface')]);
  const asks = (d.seeds || []).filter((x) => x.state === 'requested');
  if (asks.length) need.push([`<span id="needAsks">${esc(plural(asks.length, 'product request'))}${byProg(asks)}</span>`, btn('Open', 'go-tab', { t: 'records', k: 'products' }, 'surface')]);
  const make = (d.seeds || []).filter((x) => x.state === 'approved');
  if (make.length) need.push([`<span id="needCodes">${esc(plural(make.length, 'product code'))} to make${byProg(make)}</span>`, MANAGE ? btn('Make in Shopify', 'seed-make', {}, 'surface', { busy: 'Making…' }) : '']);
  const who = (r) => `<span class="af-list-who">${plThumb(r)}<button type="button" class="af-namebtn" data-act="person-open" data-k="${esc(r.key)}" data-go="1">${esc(r.name)}</button></span>`;
  const applied = rows.filter((r) => r.stage === 'found' && r.prospect?.source === 'applied');
  for (const r of applied.slice(0, 5)) need.push([`${who(r)} · applied`, plButton(r)]);
  const reaching = rows.filter((r) => r.stage === 'reaching' && plButton(r).includes('data-act'));
  for (const r of reaching.slice(0, 5)) need.push([`${who(r)} · ${esc(r.draft && isDm(r.draft) ? 'DM to send' : 'email to send')}`, plButton(r)]);
  if (reaching.length > 5) need.push([`${num(reaching.length - 5)} more to send`, btn('Open', 'people-stage', { k: 'reaching', go: '1' }, 'ghost')]);
  const queued = (d.drafts || []).filter((x) => x.state === 'draft').slice(0, 3);
  for (const x of queued) need.push([`${esc(d.prospectById?.[x.prospect_id]?.display_name || x.recipient_email || x.recipient_handle || 'A message')} · not queued yet`, MANAGE ? btn('Queue to send', 'draft-approve', { id: x.id }, 'surface', { busy: 'Saving…' }) : '']);
  if (SEES_MONEY) {
    for (const x of (d.payouts || []).filter((y) => y.status === 'draft').slice(0, 3)) {
      need.push([`Payout to approve · ${esc(d.affById?.[x.affiliate_id]?.display_name || '—')} · ${money(x.amount_cents, x.currency)}`, MANAGE ? btn('Approve', 'payout-approve', { id: x.id }, 'surface', { busy: 'Approving…' }) : '']);
    }
  }
  const needs = need.length ? need.map(([t, a]) => `<div class="af-kv"><span>${t}</span><span>${a}</span></div>`).join('') : '<span class="af-sub">Nothing needs you.</span>';
  const max = Math.max(1, ...PEOPLE_STAGES.map(([k]) => n[k]));
  const bars = PEOPLE_STAGES.map(([k, label]) => `<div class="af-bar"><button type="button" class="af-bar-l" data-act="people-stage" data-k="${k}" data-go="1">${esc(label)}</button><span class="af-bar-t"><i style="width:${Math.round((n[k] / max) * 100)}%"></i></span><span class="af-mono">${num(n[k])}</span></div>`).join('');
  const per = [...per30(d).values()].sort((x, y) => y.sales - x.sales).filter((x) => x.sales > 0).slice(0, 5);
  const byAff = Object.fromEntries(rows.filter((r) => r.affiliate).map((r) => [r.affiliate.id, r]));
  const top = per.length ? per.map((x) => {
    const r = byAff[x.id];
    const name = r ? `<span class="af-list-who">${plThumb(r)}<span><button type="button" class="af-namebtn" data-act="person-open" data-k="${esc(r.key)}" data-go="1">${esc(r.name)}</button>${r.code ? `<div class="af-sub af-mono">${esc(r.code)}</div>` : ''}</span></span>` : esc(x.aff?.display_name || '—');
    return `<div class="af-kv"><span>${name}</span><span>${SEES_MONEY ? moneyRound(x.sales, cur) : '—'} · ${num(x.orders)} order${x.orders === 1 ? '' : 's'}</span></div>`;
  }).join('') : '<span class="af-sub">No sales in the last 30 days.</span>';
  el.innerHTML = `${pressedLine()}<div id="homeFlash" class="af-flash"></div>${testReportingToggle()}${kpis}<div class="af-home-cols"><section class="af-block" id="needsYou"><h3>Needs you</h3>${needs}</section>
    <section class="af-block"><h3>From found to earning</h3>${bars}<h3 class="af-home-h">Top earners 30d</h3>${top}</section></div>`;
}

// People holds two jobs: the affiliates in the programme, and discovery --
// the creators who are not in it yet. One sub-tab each (Blake 2026-11-20), so
// neither list has to be scrolled past to reach the other.
function renderPeopleSubtabs() {
  const bar = $('peopleSubtabs');
  if (!bar) return;
  const sub = ['discovery', 'customers'].includes(S.peopleSub) ? S.peopleSub : 'affiliates';
  // The three old lists open from People's own buttons (Find creators, ···);
  // the one table is People otherwise.
  const classic = !!S.peopleClassic;
  bar.hidden = !classic;
  for (const b of bar.querySelectorAll('[data-k]')) {
    const on = b.dataset.k === sub;
    b.classList.toggle('bcn-tab--active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  }
  const aff = $('affiliatesBody'); const pros = $('prospectsBody'); const cust = $('customersBody');
  if (aff) aff.hidden = !classic || sub !== 'affiliates';
  if (pros) pros.hidden = !classic || sub !== 'discovery';
  if (cust) cust.hidden = !(classic ? sub === 'customers' : custChipOn());
}


// ── Your Customers ────────────────────────────────────────────────────────
// Blake, 2026-11-24: the repeat buyers to recruit from, as the third People
// sub-tab rather than a report of its own ("if the data is there, literally
// what are we waiting for ha?").
//
// LAZY, and that is the point: the read only happens once somebody opens the
// sub-tab, so People stays exactly as fast as it was for everybody who never
// looks at it. `S.cust` is null until then.
//
// FAIL SOFT. A company whose stores have no `read_customers` scope, or whose
// customer sync has not run, still has order history -- so the list and the
// counts work and only the consent column is blank. If the read itself fails
// (an older database without the consent columns, say) the tab says so and
// nothing else on People is affected.
const CUST_DEFAULTS = () => ({
  from: dayShift(today(), 365), to: today(), minOrders: 3, consent: 'any',
  sort: 'orders', page: 0,
  rows: [], total: null, kpi: null, loading: false, error: '', loaded: false,
  // Ticks are kept by customer_key, and a tick on a row that left the view is
  // dropped when the view reloads -- the same stance as the prospect list.
  sel: new Set(),
  // "Find their social accounts": the COMPANY's result row per customer on
  // the page (the same in every program -- Blake 2026-11-24, people come
  // before program), and the company's latest scan. scanReady is false until the tables exist
  // (a database before the migration), which hides the scan bar.
  social: {}, scan: null, scanReady: false, scanCount: 25, scanTerms: null, socialOnly: false,
  // Which view: 'hunt' (the scan and the finds it brought back, the landing
  // view) or 'all' (every customer, tagged). huntTier picks which finds.
  view: 'hunt', huntTier: 'top', hunt: null,
});
// Which of the Your Customers filters are not the ones the page opens with:
// the count on the Filter button, so an untouched view says "Filter" rather
// than "Filter · 3" for its own defaults.
const custFiltersOn = (c, spec) => {
  const dflt = { from: dayShift(today(), 365), to: today(), minOrders: 3, consent: 'any' };
  return [
    spec.from && spec.from !== dflt.from ? 'from' : '',
    spec.to && spec.to !== dflt.to ? 'to' : '',
    spec.minOrders !== dflt.minOrders ? 'minOrders' : '',
    spec.consent !== dflt.consent ? 'consent' : '',
    c.socialOnly ? 'social' : '',
  ].filter(Boolean);
};
const custState = () => (S.cust ||= CUST_DEFAULTS());
const SOCIAL_COLS = 'id, customer_key, status, match_basis, match_score, platform, handle, profile_url, followers, followers_approx, followers_quote, source_url, checked_at';
// The decision on each find (review: shortlisted / not_fit / suppressed,
// 20261125210000). Probed once: before that migration the column is not
// there, and the page keeps working exactly as before, with no Shortlisted
// or Archive tab.
let custReview = null;
async function reviewReady() {
  if (custReview === null) {
    try {
      const r = await db.from('affiliate_customer_social').select('review').eq('company_entity_id', CO).limit(1);
      custReview = !r.error;
    } catch (_) { custReview = false; }
  }
  return custReview;
}
const socialCols = () => (custReview ? `${SOCIAL_COLS}, review` : SOCIAL_COLS);
const SCAN_COLS = 'id, status, requested, checked, found, below, no_count, ambiguous, not_found, failed, min_followers, filters, error_message, started_at, heartbeat_at, finished_at';
// The scan row and the page's result rows, read together. Fail-soft: either
// read failing leaves the list as it was and hides only the scan bar.
let scanTimer = null;
async function loadSocial(c, keys) {
  await reviewReady();
  const [scan, soc] = await Promise.all([
    db.from('affiliate_customer_scans').select(SCAN_COLS).eq('company_entity_id', CO)
      .order('started_at', { ascending: false }).limit(1),
    keys.length
      ? db.from('affiliate_customer_social').select(socialCols()).eq('company_entity_id', CO).in('customer_key', keys)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (scan.error || soc.error) { c.scanReady = false; c.scan = null; c.social = {}; return; }
  c.scanReady = true;
  c.scan = liveScan(scan.data?.[0]);
  c.social = Object.fromEntries((soc.data || []).map((r) => [r.customer_key, r]));
}
// Hunt: the scan and the people it brought back, not the whole customer list
// with tags (Blake 2026-11-24: "show more of a module ... visual loading and
// hunting the queue ... then bring back the found opportunity rather than
// show all customers and tag possible"). Every find of the company's, best
// first: over the bar, or under it / no count stated. Everyone found is
// listed whatever their consent (Blake 2026-11-24); the consent tag decides
// how they are reached (customerContactPath). Only an erased customer drops
// out, as they would from a scan.
// Over the bar splits by the match score: Likely (LIKELY_SCORE and up, or an
// unscored older row with a second signal) or Check (everything else over the
// bar). Only Likely counts toward the finds asked for.
// Shortlisted and Archive (Blake 2026-11-25: "an archive style tab - so
// lists don't just grow on working queues") hold the finds already decided:
// added to a program, or Not a fit / Not them / Do not contact. The three
// working tabs hold only the undecided.
const HUNT_TIERS = { top: ['found'], check: ['found'], more: ['below', 'no_count'], shortlisted: [], archive: [], all: [] };
const HUNT_DONE = ['shortlisted', 'archive', 'all'];
// Where one find stands, for the Stage column: the same rules the tabs use.
function huntStage(r) {
  if (!r) return '';
  if (r.status === 'rejected' || ['not_fit', 'suppressed'].includes(r.review)) return 'Archive';
  if (r.review === 'shortlisted') return 'Reaching out';
  if (r.status === 'found') return Number(r.match_score) >= LIKELY_SCORE ? 'Likely' : 'Check';
  return 'Under the bar';
}
function huntTier(q, tier) {
  const t = HUNT_TIERS[tier] && (custReview || !HUNT_DONE.includes(tier)) ? tier : 'top';
  if (t === 'shortlisted') return q.eq('review', 'shortlisted').neq('status', 'rejected');
  if (t === 'archive') return q.or('status.eq.rejected,review.eq.not_fit,review.eq.suppressed');
  // Every find, whatever stage, with its stage in a column.
  if (t === 'all') return q.in('status', ['found', 'below', 'no_count', 'rejected']);
  q = q.in('status', HUNT_TIERS[t]);
  if (custReview) q = q.is('review', null);
  if (t === 'top') return q.gte('match_score', LIKELY_SCORE);
  // Unscored (older) rows are Check too, as the scan counts them.
  if (t === 'check') return q.or(`match_score.is.null,match_score.lt.${LIKELY_SCORE}`);
  return q;
}
const HUNT_LIMIT = 200;
const HUNT_NEVER = ['redacted'];
const HUNT_SEEN = ['found', 'below', 'no_count', 'ambiguous', 'none', 'error'];
// The over-the-bar answers whose customer the list hides (erased since
// their search). Every page of them, as the tab counts count every row.
async function huntHidden() {
  // Keyset pages (id after the last one seen), so an answer a running scan
  // writes between two reads never repeats one; de-duplicated all the same.
  const byId = new Map();
  for (let after = null; ;) {
    let q = db.from('affiliate_customer_social').select(custReview ? 'id, customer_key, status, match_score, review' : 'id, customer_key, status, match_score')
      .eq('company_entity_id', CO).in('status', ['found', 'below', 'no_count']);
    if (after !== null) q = q.gt('id', after);
    const { data: page, error } = await q.order('id', { ascending: true }).limit(1000);
    if (error) throw error;
    for (const r of page || []) byId.set(r.id, r);
    if (!page || page.length < 1000) break;
    after = page[page.length - 1].id;
  }
  const rows = [...byId.values()];
  const out = [];
  for (let i = 0; i < rows.length; i += 150) {
    const part = rows.slice(i, i + 150);
    const { data: p, error: pErr } = await db.from('company_customer_profiles').select('customer_key')
      .eq('company_entity_id', CO).in('customer_key', part.map((r) => r.customer_key)).in('email_consent_state', HUNT_NEVER);
    if (pErr) throw pErr;
    const gone = new Set((p || []).map((r) => r.customer_key));
    for (const r of part) if (gone.has(r.customer_key)) out.push(r);
  }
  return out;
}
// Reads only; returns null when the scan tables are not there yet (a
// database before the migration), so the caller falls back to the full list.
async function readHunt(tier, keptKeys = []) {
  await reviewReady();
  const finds = (t) => huntTier(db.from('affiliate_customer_social').select('customer_key', { count: 'exact', head: true })
    .eq('company_entity_id', CO), t);
  const none = Promise.resolve({ count: null, error: null });
  const [scan, top, check, more, listed, archived, hits] = await Promise.all([
    db.from('affiliate_customer_scans').select(SCAN_COLS).eq('company_entity_id', CO)
      .order('started_at', { ascending: false }).limit(1),
    finds('top'),
    finds('check'),
    finds('more'),
    custReview ? finds('shortlisted') : none,
    custReview ? finds('archive') : none,
    // Likely finds most-sure first; the rest biggest first.
    huntTier(db.from('affiliate_customer_social').select(socialCols()).eq('company_entity_id', CO), tier)
      .order(tier === 'top' ? 'match_score' : 'followers', { ascending: false, nullsFirst: false })
      .order('followers', { ascending: false, nullsFirst: false }).order('checked_at', { ascending: false }).limit(HUNT_LIMIT),
  ]);
  if (scan.error || hits.error) return null;
  const sc = liveScan(scan.data?.[0]);
  // The last few people checked, so a running hunt visibly moves.
  let recent = [];
  if (sc?.status === 'running') {
    const r = await db.from('affiliate_customer_social').select('display_name, status, checked_at')
      .eq('company_entity_id', CO).eq('scan_id', sc.id).in('status', HUNT_SEEN)
      .order('checked_at', { ascending: false }).limit(5);
    recent = r.error ? [] : (r.data || []);
  }
  const keys = (hits.data || []).map((r) => r.customer_key);
  // Finds pressed this visit that left this tier: re-read like any other
  // row, so the list shows them as stored now, and a customer erased since
  // never comes back from a copy the page kept.
  const listed0 = new Set(keys);
  const extra = keptKeys.filter((k) => !listed0.has(k));
  let keptSocial = [];
  if (extra.length) {
    const r = await db.from('affiliate_customer_social').select(socialCols()).eq('company_entity_id', CO).in('customer_key', extra);
    keptSocial = r.error ? [] : (r.data || []);
  }
  let rows = [];
  if (keys.length) {
    const p = await db.from('company_customer_profiles').select(CUST_COLS).eq('company_entity_id', CO)
      .in('customer_key', keys)
      .or(`email_consent_state.is.null,email_consent_state.not.in.(${HUNT_NEVER.join(',')})`);
    if (p.error) throw p.error;
    const at = new Map(keys.map((k, i) => [k, i]));
    rows = (p.data || []).sort((a, b) => at.get(a.customer_key) - at.get(b.customer_key));
  }
  let keptRows = [];
  if (keptSocial.length) {
    const p = await db.from('company_customer_profiles').select(CUST_COLS).eq('company_entity_id', CO)
      .in('customer_key', keptSocial.map((r) => r.customer_key))
      .or(`email_consent_state.is.null,email_consent_state.not.in.(${HUNT_NEVER.join(',')})`);
    keptRows = p.error ? [] : (p.data || []);
  }
  // The list never shows a customer erased since their search, so
  // neither do the tab counts. A failed read leaves the stored counts.
  let hidden = [];
  try { hidden = await huntHidden(); } catch (_) { hidden = []; }
  return {
    scan: sc, rows, recent, keptRows,
    social: Object.fromEntries([...keptSocial, ...(hits.data || [])].map((r) => [r.customer_key, r])),
    // NULL means the count did not come back, never zero.
    counts: huntCounts({ top: top.count ?? null, check: check.count ?? null, more: more.count ?? null, shortlisted: listed.count ?? null, archive: archived.count ?? null }, hidden),
  };
}
// Remember pressed finds so the list keeps them in place, labelled with
// what happened. `undo` only where it is honest: Not a fit comes back with
// one more press; Not them, Do not contact and Reach out left other records.
function custKeep(c, keys, label, tone, undo, holds) {
  c.kept ||= new Map();
  for (const k of keys) {
    const at = c.rows.findIndex((x) => x.customer_key === k);
    if (at < 0) continue;
    c.kept.set(k, { at, label, tone, undo, holds });
  }
}
// One decision on many finds (affiliate_customer_social_review), in parts
// the function accepts. Returns how many rows changed.
async function markCustomers(keys, review) {
  let n = 0;
  for (const part of chunk(keys, 500)) n += Number(must(await db.rpc('affiliate_customer_social_review', { p_keys: part, p_review: review })) || 0);
  return n;
}
function applyHunt(c, h) {
  c.scanReady = true; c.scan = h.scan; c.social = h.social; c.rows = h.rows; c.total = h.rows.length; c.hunt = h;
  // A find pressed this visit stays where it was, with what the press did,
  // until the tab or the list changes (Blake 2026-12-16).
  // Only the fresh read of each one: a find whose customer did not come
  // back (erased since, or its find gone) is dropped, never shown from the
  // copy taken at the press.
  const here = new Set(c.rows.map((x) => x.customer_key));
  const fresh = new Map((h.keptRows || []).map((x) => [x.customer_key, x]));
  for (const [k, e] of [...(c.kept || new Map())].sort((a, b) => a[1].at - b[1].at)) {
    // The label stands only while the stored find agrees with it: a press
    // the database did not apply to this row (already Do not contact in
    // another tab, a swallowed failure) never reads as done.
    if (!c.social[k] || (e.holds && !e.holds(c.social[k]))) { c.kept.delete(k); continue; }
    if (here.has(k)) continue;
    const row = fresh.get(k);
    if (!row) { c.kept.delete(k); continue; }
    c.rows = [...c.rows.slice(0, e.at), row, ...c.rows.slice(e.at)];
  }
  const inView = new Set(c.rows.map((x) => x.customer_key));
  for (const k of [...c.sel]) if (!inView.has(k)) c.sel.delete(k);
}

// While a scan runs, its progress and the rows it answers refresh every few
// seconds, so nobody presses again wondering whether it is working.
function pollScan() {
  clearTimeout(scanTimer);
  const c = custState();
  if (c.scan?.status !== 'running' || (S.peopleSub !== 'customers' && !custChipOn())) return;
  scanTimer = setTimeout(async () => {
    const cc = custState();
    try {
      if (cc.view === 'hunt') {
        // A filter or tier change while this read was out owns the view.
        const seq = custSeq;
        const h = await readHunt(cc.huntTier, [...(cc.kept?.keys() || [])]);
        if (h && seq === custSeq && cc.view === 'hunt') applyHunt(cc, h);
      } else await loadSocial(cc, cc.rows.map((x) => x.customer_key));
    } catch (_) { /* next tick tries again */ }
    renderCustomers();
    pollScan();
  }, 4000);
}
const CUST_COLS = 'customer_key, name_lc, email_lc, order_count, first_order_at, last_order_at, lifetime_spend, email_consent_state, sms_consent_state, consent_checked_at';
const custMoney = (v) => (v === null || v === undefined
  ? '—'
  : Number(v).toLocaleString('en-US', { style: 'currency', currency: prog()?.currency || 'USD', maximumFractionDigits: 0 }));

// The headline counts. Separate head-only counts rather than one aggregate,
// because PostgREST cannot aggregate and a count is an index-free scan either
// way; they run together, so the tab waits for one round trip, not four.
async function custCounts(spec) {
  const base = () => {
    let q = db.from('company_customer_profiles').select('customer_key', { count: 'exact', head: true })
      .eq('company_entity_id', CO);
    if (spec.from) q = q.gte('last_order_at', spec.from);
    if (spec.toExclusive) q = q.lt('last_order_at', spec.toExclusive);
    return q;
  };
  const [all, two, three, subbed] = await Promise.all([
    base().gte('order_count', 1),
    base().gte('order_count', 2),
    base().gte('order_count', 3),
    base().gte('order_count', 1).eq('email_consent_state', 'subscribed'),
  ]);
  return {
    customers: all.count ?? null,
    repeat: two.count ?? null,
    loyal: three.count ?? null,
    // NULL means the count did not come back, never zero subscribers.
    subscribed: subbed.count ?? null,
  };
}

// Which read owns the view. A filter change while a read is in flight must
// NOT be dropped: dropping it leaves the old rows on screen under the new
// filter, so customers outside the chosen segment stay tickable. And an older
// read must not land on top of a newer one. So every read takes a ticket, a
// newer read supersedes it, and a superseded read discards its own results
// and leaves the view to the read that now owns it.
let custSeq = 0;
async function loadCustomers(force = false) {
  const c = custState();
  if (c.loaded && !force) return;
  // The lazy first read never stacks; a filter or page change always counts.
  if (c.loading && !force) return;
  const seq = ++custSeq;
  const mine = () => seq === custSeq;
  c.loading = true; c.error = ''; renderCustomers();
  const spec = customerQuerySpec(c);
  try {
    if (c.view === 'hunt') {
      // The company's own niche words, once, for the box beside Find.
      if (c.scanTerms === null && MANAGE) {
        // A failed read stays null: the press then sends no words at all.
        let got = null;
        try { got = scanTermsFromRead(await db.from('entities').select('meta').eq('id', CO).maybeSingle()); } catch (_) { got = null; }
        if (c.scanTerms === null) c.scanTerms = got;
      }
      const h = await readHunt(c.huntTier, [...(c.kept?.keys() || [])]);
      if (!mine()) return;
      if (h) { applyHunt(c, h); c.loaded = true; return; }
      // No scan tables yet: the plain list, with no Hunt to offer.
      c.view = 'all';
    }
    let q = db.from('company_customer_profiles').select(CUST_COLS, { count: 'exact' })
      .eq('company_entity_id', CO)
      .gte('order_count', spec.minOrders);
    if (spec.from) q = q.gte('last_order_at', spec.from);
    if (spec.toExclusive) q = q.lt('last_order_at', spec.toExclusive);
    if (spec.consentIsNull) q = q.is('email_consent_state', null);
    else if (spec.consentState) q = q.eq('email_consent_state', spec.consentState);
    // "Found accounts only": every customer a scan matched to an account --
    // over the bar, under it, or with no count stated -- the same people the
    // list marks with one (Blake, 2026-11-24: the filter showed fewer than the
    // list did). A pilot finds tens, so one bounded list of keys is enough.
    if (c.socialOnly) {
      const { data: hit, error: hErr } = await db.from('affiliate_customer_social').select('customer_key')
        .eq('company_entity_id', CO).in('status', ['found', 'below', 'no_count'])
        .order('followers', { ascending: false }).limit(500);
      if (hErr) throw hErr;
      q = q.in('customer_key', (hit || []).map((r) => r.customer_key).concat(['~none~']));
    }
    for (const o of spec.order) q = q.order(o.column, { ascending: o.ascending, nullsFirst: false });
    const { data, error, count } = await q.range(spec.range[0], spec.range[1]);
    if (error) throw error;
    if (!mine()) return;
    c.rows = data || [];
    c.total = count ?? null;
    {
      const inView = new Set(c.rows.map((x) => x.customer_key));
      for (const k of [...c.sel]) if (!inView.has(k)) c.sel.delete(k);
    }
    // The counts describe the date window, not the current filters, so the
    // "2+ orders" tile does not change when you filter TO 2+ orders.
    const kpi = await custCounts(spec).catch(() => null);
    if (!mine()) return;
    c.kpi = kpi;
    await loadSocial(c, c.rows.map((x) => x.customer_key)).catch(() => { c.scanReady = false; });
    if (!mine()) return;
    c.loaded = true;
  } catch (e) {
    if (!mine()) return;
    c.rows = []; c.total = null; c.kpi = null; c.loaded = true;
    c.error = friendly(e);
  } finally {
    if (mine()) {
      c.loading = false;
      renderCustomers();
      pollScan();
    }
  }
}

// Customers are the company's. Which programs one is already in, by their
// address, and one Add button per program to push the ticked ones into.
// The address map is built once per load of the prospects, not per row.
let progsByEmail = { rows: null, map: new Map() };
function customerProgramsPill(x) {
  const e = String(x?.email_lc || '').toLowerCase();
  const rows = S.d?.prospects;
  if (!e || !rows) return '';
  if (progsByEmail.rows !== rows) {
    const map = new Map();
    for (const y of rows) {
      const k = String(y.contact_email || '').toLowerCase();
      if (!k) continue;
      if (!map.has(k)) map.set(k, []);
      if (!map.get(k).includes(y.program_id)) map.get(k).push(y.program_id);
    }
    progsByEmail = { rows, map };
  }
  const all = progsByEmail.map.get(e) || [];
  const open = all.filter((id) => S.programs.find((y) => y.id === id)?.status !== 'closed');
  const ids = open.length ? open : all;
  return ids.length ? ` ${pill(`In ${ids.map(progName).join(', ')}`, '')}` : '';
}
// One bulk bar for every customer list (Blake 2026-11-25: "shouldn't all
// customers bulk actions be same as find creators, or discovery"): Shortlist,
// Add to program, Not a fit, Not them, Do not contact. Archive offers Restore.
function custBulkBar(c, tier) {
  const n = c.sel.size;
  if (!MANAGE || !n) return '';
  const acts = tier === 'archive'
    ? `${btn('Restore', 'cust-review', { s: '' }, 'primary', { title: 'Back to the working lists. Only Not a fit can be restored here; Do not contact is undone on the do-not-contact list.' })}`
    : `${tier === 'shortlisted' ? custAddButtons('add') : custAddButtons()}${custReview ? btn('Not a fit', 'cust-review', { s: 'not_fit' }) : ''}${btn('Not them', 'cust-bulk-notthem', {}, 'surface', { title: 'The account found is somebody else. They are not searched again.' })}${btn('Do not contact', 'cust-dnc', {}, 'surface', { confirm: true })}`;
  return `<div class="af-row af-bulk"><span class="af-mono">${num(n)} selected</span>${acts}${btn('Clear', 'cust-select-none')}</div>`;
}
// Reach out puts the ticked finds into a program's outreach (a prospect row
// and a message, written and queued to send), the same as Reach out does on
// Discovery. With several open programs it is Reach out into the first and
// Add to each of the others. `mode` 'add' offers only the Add to buttons.
function custAddButtons(mode = '') {
  const list = openPrograms();
  if (!list.length) return '';
  const first = mode === 'add' ? [] : [btn('Reach out', 'cust-add', { pg: list[0].id }, 'primary', { title: `Adds them to ${list[0].name}, writes their message and queues it to send` })];
  const rest = (mode === 'add' ? list : list.slice(1)).map((y) => btn(`Add to ${y.name}`, 'cust-add', { pg: y.id }));
  return [...first, ...(list.length > 1 || mode === 'add' ? rest : [])].join('');
}
// The Hunt view: the slice to hunt, a live module while it runs, then only
// the people it brought back.
function huntBody({ c, spec, filters, running, socialCell, consentCell, pickable, noPath }) {
  const s = c.scan;
  const n0 = (v) => Number(v || 0);
  const { want, pct } = huntProgress(s);
  const chk = n0(s?.checked);
  const toCheck = n0(s?.filters?.to_check);
  const matched = n0(s?.found) + toCheck + n0(s?.below) + n0(s?.no_count);
  const bar = num(s?.min_followers || 750);
  const tile = (label, v) => `<div class="bcn-kpi"><div class="bcn-kpi-label">${esc(label)}</div><div class="bcn-kpi-value bcn-num">${v}</div></div>`;
  const press = MANAGE
    ? `<div class="af-row af-cust-scan">
        ${field(`Finds wanted (${bar}+ followers)`, input('custScanCount', `type="number" min="1" max="500" value="${esc(String(c.scanCount))}" style="max-width:6rem"`))}
        ${field('Niche words', input('custScanTerms', `type="text" maxlength="500" placeholder="baseball, softball" value="${esc(c.scanTerms || '')}" style="max-width:16rem"`))}
        ${btn(running ? 'Finding…' : 'Find', 'cust-scan', {}, 'primary', { disabled: running })}
        <span class="af-mono" id="custScanLine">${esc(running ? '' : huntLine(s))}</span>
      </div>`
    : `<div class="af-row af-cust-scan"><span class="af-mono" id="custScanLine">${esc(running ? '' : huntLine(s))}</span></div>`;
  // While it runs: a bar that fills, counts that tick, the last names checked.
  const live = running
    ? `<div class="af-hunt-live" id="custHuntLive" role="status" aria-live="polite">
        <div class="af-hunt-head"><strong>Searching your customers</strong><span class="af-mono">${s?.requested || chk ? huntLine(s) : 'Lining up customers…'}</span></div>
        <div class="af-pay-meter af-hunt-meter"><i style="width:${pct}%"></i></div>
        <div class="af-hunt-tiles">${tile(want ? `Found of ${num(want)}` : `${bar}+ followers`, num(s?.found))}${tile('Checked', num(chk))}${tile('Accounts matched', num(matched))}${tile('To check', num(toCheck))}</div>
        ${c.hunt?.recent?.length ? `<div class="af-muted af-hunt-recent">Just checked: ${c.hunt.recent.map((r) => esc(r.display_name || 'a customer')).join(' · ')}</div>` : ''}
      </div>`
    : '';
  const counts = c.hunt?.counts || {};
  const tierList = [['top', `Likely · ${bar}+`, counts.top], ['check', `Check · ${bar}+`, counts.check], ['more', 'Under the bar', counts.more]];
  if (custReview) {
    const parts = ['top', 'check', 'more', 'shortlisted', 'archive'].map((k) => counts[k]);
    tierList.push(['shortlisted', 'Reaching out', counts.shortlisted], ['archive', 'Archive', counts.archive],
      ['all', 'All', parts.some((n) => n == null) ? null : parts.reduce((a, n) => a + n, 0)]);
  }
  const tiers = subtabs('Finds', tierList, 'cust-hunt-tier', c.huntTier);
  // Sort by a column header, as on Discovery: numbers biggest first, words A to Z.
  const SORT = {
    customer: (x) => (customerDisplayName(x) || x.email_lc || '').toLowerCase(),
    match: (x) => { const r = c.social[x.customer_key]; return r?.match_score ?? -1; },
    followers: (x) => Number(c.social[x.customer_key]?.followers ?? -1),
    orders: (x) => Number(x.order_count || 0),
    spend: (x) => Number(x.lifetime_spend || 0),
    last: (x) => String(x.last_order_at || ''),
  };
  const hs = c.hSort;
  const shown = hs && SORT[hs.k]
    ? [...c.rows].sort((a, b) => { const x = SORT[hs.k](a); const y = SORT[hs.k](b); return (x < y ? -1 : x > y ? 1 : 0) * hs.dir; })
    : c.rows;
  const allPicked = MANAGE && !!shown.length && shown.every((x) => c.sel.has(x.customer_key));
  const list = table([
    // Every find can be ticked: Not a fit, Not them and Do not contact need
    // no way to reach them. Adding to a program still skips anyone it cannot
    // reach, and says how many.
    ...(MANAGE ? [{ hHtml: allPicked
      ? '<input type="checkbox" class="af-pick" data-act="cust-select-none" aria-label="Clear selection" checked />'
      : `<input type="checkbox" class="af-pick" data-act="cust-select-all" data-all="1" aria-label="Select all ${num(shown.length)}" />`,
    h: '', f: (x) => `<input type="checkbox" class="af-pick" data-act="cust-pick" data-k="${esc(x.customer_key)}" aria-label="Select ${esc(customerDisplayName(x) || x.email_lc)}"${c.sel.has(x.customer_key) ? ' checked' : ''} />` }] : []),
    { left: true, h: 'Customer', sort: 'customer', f: (x) => `${esc(customerDisplayName(x) || '—')}${customerProgramsPill(x)}<div class="af-muted">${esc([x.email_lc, noPath(x)].filter(Boolean).join(' · ') || '—')}</div>` },
    { left: true, h: 'Account', sort: 'match', f: socialCell },
    // Everyone found is listed; this tag decides email or DM.
    { left: true, h: 'Status', f: consentCell },
    ...(custReview ? [{ left: true, h: 'Stage', f: (x) => {
      const kept = c.kept?.get(x.customer_key);
      if (kept) return `<span class="af-kept">${pill(kept.label, kept.tone)}${MANAGE && kept.undo ? btn('Undo', 'cust-undo', { k: x.customer_key }, 'ghost') : ''}</span>`;
      const st = huntStage(c.social[x.customer_key]);
      return st ? pill(st, st === 'Archive' ? 'neg' : st === 'Reaching out' ? 'warn' : 'accent') : '';
    } }] : []),
    { num: true, h: 'Orders', sort: 'orders', f: (x) => num(x.order_count) },
    { num: true, h: 'Lifetime spend', sort: 'spend', f: (x) => custMoney(x.lifetime_spend) },
    { h: 'Last order', sort: 'last', f: (x) => fmtDate(x.last_order_at) },
  ], shown, c.loading ? 'Loading…' : (c.huntTier === 'top'
    ? (running ? 'Nobody over the bar yet. Finds appear here as they come back.' : 'Nobody over the bar yet. Press Find to check more customers.')
    : c.huntTier === 'archive' ? 'Nothing archived. Not a fit, Not them and Do not contact land here.'
      : c.huntTier === 'shortlisted' ? 'Nobody yet. Tick finds and press Reach out.' : 'Nobody here yet.'), { act: 'cust-hsort', k: hs?.k || '', dir: hs?.dir || -1 });
  const bulk = custBulkBar(c, c.huntTier);
  const more = c.total != null && (counts[c.huntTier] ?? counts.top) > c.total
    ? `<p class="af-muted">Showing the top ${num(c.total)}.</p>` : '';
  return `${c.error ? `<div class="bcn-status bcn-status--neg">${esc(c.error)}</div>` : ''}
    <p class="af-muted">Checks your repeat buyers for social accounts, best customers first, and brings back the ones worth a look.</p>
    ${filters}
    ${press}
    ${live}
    ${tiers}
    ${bulk}
    ${list}
    ${more}`;
}

function renderCustomers() {
  const body = $('customersBody');
  if (!body) return;
  const c = custState();
  // Opening the sub-tab is what triggers the first read -- from here rather
  // than from the sub-tab button, so arriving by any route loads it once.
  if ((S.peopleSub === 'customers' || custChipOn()) && !c.loaded && !c.loading) queueMicrotask(() => loadCustomers());
  // The chip above was drawn before the count was read: keep it in step.
  const chipN = document.querySelector('#peopleBody .af-stage[data-k="customers"] b');
  if (chipN) chipN.textContent = c.kpi?.customers == null ? '—' : num(c.kpi.customers);
  const spec = customerQuerySpec(c);
  const sorts = [['orders', 'Most orders'], ['spend', 'Highest spend'], ['recent', 'Ordered most recently'], ['oldest', 'Longest-standing'], ['name', 'Name']];
  const consentLabel = { any: 'Any', subscribed: 'Subscribed', not_subscribed: 'Not subscribed', unsubscribed: 'Unsubscribed', pending: 'Pending', unmeasured: 'Not checked yet' };
  const k = c.kpi;
  const kpis = [
    ['Customers', num(k?.customers)],
    ['2+ orders', num(k?.repeat)],
    ['3+ orders', num(k?.loyal)],
    ['Email subscribed', num(k?.subscribed)],
  ];
  const filters = `<div class="af-cust-filters">
    <p class="af-muted">The dates pick customers by their most recent order; lifetime spend is their whole history, not just the window.</p>
    ${field('Last order from', input('custFrom', `type="date" value="${esc(c.from)}"`))}
    ${field('Through', input('custTo', `type="date" value="${esc(c.to)}"`))}
    ${field('Minimum orders', input('custMin', `type="number" min="1" max="50" value="${esc(String(spec.minOrders))}" style="max-width:5.5rem"`))}
    ${field('Email consent', `<select class="bcn-field" id="custConsent">${CUSTOMER_CONSENTS.map((x) => `<option value="${x}"${x === spec.consent ? ' selected' : ''}>${esc(consentLabel[x] || x)}</option>`).join('')}</select>`)}
    ${c.scanReady && c.view !== 'hunt' ? field('Social', `<select class="bcn-field" id="custSocial"><option value="any"${c.socialOnly ? '' : ' selected'}>Anyone</option><option value="found"${c.socialOnly ? ' selected' : ''}>Found accounts only</option></select>`) : ''}
  </div>`;
  // Find their social accounts: one search per customer, top of this view
  // first. Progress is live counts, never a cost.
  const running = c.scan?.status === 'running';
  const scanBar = c.scanReady && (MANAGE || c.scan)
    ? `<div class="af-row af-cust-scan">
        <span class="af-mono" id="custScanLine">${esc(running ? customerScanLine(c.scan) : huntLine(c.scan))}</span>
      </div>`
    : '';
  const socialCell = (row) => {
    const v = customerSocialView(c.social[row.customer_key]);
    const text = v.url
      ? `<a href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">${esc(v.label)}</a>`
      : `<span class="af-muted">${esc(v.label)}</span>`;
    const r = c.social[row.customer_key];
    // The tier and why, on every find a profile was chosen for: "Likely" only
    // with a second signal, otherwise "Name match" to check by eye.
    const tierPill = v.trust ? `<span class="bcn-pill bcn-pill--${v.trust === 'likely' ? 'pos' : 'warn'} af-score-pill" title="${esc(v.tip || v.why || '')}">${esc(v.pill)}</span> ` : '';
    const title = [v.why, v.quote].filter(Boolean).join(' · ');
    // A red x on the match (Blake 2026-11-25); the hover says what it does.
    const notThem = MANAGE && v.rejectable && r?.id ? ` ${btn('✕', 'cust-social-reject', { id: r.id }, 'ghost', { title: 'Not them: remove this match. They are not searched again.', cls: 'af-x-btn' })}` : '';
    return `${tierPill}<span class="af-mono"${title ? ` title="${esc(title)}"` : ''}>${text}</span>${v.note ? ` <span class="af-muted">${esc(v.note)}</span>` : ''}${notThem}`;
  };
  const consentCell = (row) => {
    const v = customerConsentView(row.email_consent_state);
    const s = customerConsentView(row.sms_consent_state);
    // The tag decides the contact path: an unsubscribed customer is reached
    // by DM only, never email.
    const dmOnly = row.email_consent_state === 'unsubscribed' ? ' <span class="af-muted">DM only</span>' : '';
    return `${pill(v.label, v.tone)}${dmOnly}${s.measured ? ` <span class="af-muted">SMS ${esc(s.label)}</span>` : ''}`;
  };
  // A customer with no way to reach them (no email, unsubscribed with no
  // account found, do-not-contact) has nothing to tick: the row still shows
  // (they are a real customer and count towards the totals) and says why
  // instead of offering an action that would fail.
  const pickable = (x) => MANAGE && !!customerContactPath(x, c.social[x.customer_key], S.d?.suppressions || []);
  const noPath = (x) => customerNoPathReason(x, c.social[x.customer_key], S.d?.suppressions || []);
  // As on Find creators: Select all is the header box and the bar is the
  // same. Here somebody SILO cannot reach (no email and no account found, or
  // on the do-not-contact list) still has no tick box, and the row says why.
  const onPage = c.rows.filter((x) => pickable(x));
  const allTicked = MANAGE && !!onPage.length && onPage.every((x) => c.sel.has(x.customer_key));
  const rows = table([
    ...(MANAGE ? [{ hHtml: !onPage.length ? '' : allTicked
      ? '<input type="checkbox" class="af-pick" data-act="cust-select-none" aria-label="Clear selection" checked />'
      : `<input type="checkbox" class="af-pick" data-act="cust-select-all" aria-label="Select all ${num(onPage.length)} on this page" />`,
    h: '', f: (x) => (pickable(x)
      ? `<input type="checkbox" class="af-pick" data-act="cust-pick" data-k="${esc(x.customer_key)}" aria-label="Select ${esc(customerDisplayName(x) || x.email_lc)}"${c.sel.has(x.customer_key) ? ' checked' : ''} />`
      : '') }] : []),
    { left: true, h: 'Customer', f: (x) => `${esc(customerDisplayName(x) || '—')}${customerProgramsPill(x)}<div class="af-muted">${esc([x.email_lc, noPath(x)].filter(Boolean).join(' · ') || '—')}</div>` },
    { num: true, h: 'Orders', f: (x) => num(x.order_count) },
    { num: true, h: 'Lifetime spend', f: (x) => custMoney(x.lifetime_spend) },
    { h: 'First order', f: (x) => fmtDate(x.first_order_at) },
    { h: 'Last order', f: (x) => fmtDate(x.last_order_at) },
    { left: true, h: 'Email consent', f: consentCell },
    ...(c.scanReady ? [{ left: true, h: 'Social', f: socialCell }] : []),
  ], c.rows, c.loading ? 'Loading…' : 'Nobody matches these filters.');
  // Add to outreach: one press writes a prospect and a draft for each ticked
  // customer, and the drafts wait on Outreach exactly like a creator's would
  // (Blake 2026-11-24: "no matter where they lead from discovery or customer
  // routes").
  const bulk = custBulkBar(c, 'all');
  const pages = c.total === null ? null : Math.max(1, Math.ceil(c.total / CUSTOMER_PAGE_SIZE));
  const foot = pages && pages > 1
    ? `<div class="af-list-foot af-cust-pager">
        ${btn('Previous', 'cust-page', { p: String(spec.page - 1) }, 'surface', { disabled: spec.page <= 0 })}
        <span class="af-mono">Page ${num(spec.page + 1)} of ${num(pages)}</span>
        ${btn('Next', 'cust-page', { p: String(spec.page + 1) }, 'surface', { disabled: spec.page + 1 >= pages })}
      </div>`
    : '';
  // Consent arrives from the Shopify customer sync and lands per store, so a
  // company part-way through its first pull sees real counts and blank
  // consent. Saying so beats a column of blanks that reads as opted out.
  const notChecked = c.rows.length && c.rows.every((x) => x.email_consent_state === null)
    ? `<p class="af-muted">Email consent has not been checked for anyone in this view yet. It fills in from the Shopify customer sync, and a blank never means unsubscribed.</p>`
    : '';
  // One control row (audit finding 1): how the list is ranked stays in sight,
  // the rest of the filters open under a Filter button that carries how many
  // are on, so nothing narrows this list invisibly.
  const custFiltCount = custFiltersOn(c, spec).length;
  const custFiltOpen = S.custFiltOpen === undefined ? custFiltCount > 0 : !!S.custFiltOpen;
  const custCtlRow = `<div class="af-ctl">
    ${field('Rank by', `<select class="bcn-field" id="custSort">${sorts.map(([v, label]) => `<option value="${v}"${v === spec.sort ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>`)}
    <span class="af-ctl-gap"></span>
    ${btn(custFiltCount ? `Filter · ${custFiltCount}` : 'Filter', 'cust-filter-open', {}, custFiltOpen ? 'primary' : 'surface')}
  </div>${custFiltOpen ? `<div class="af-panelette">${filters}</div>` : ''}`;
  // Re-rendering replaces the filter row, which would drop the caret out of
  // whichever box was just used. The focus (and the caret inside a text box)
  // is put back on the same control afterwards.
  const act = document.activeElement;
  const keepId = act && body.contains(act) ? act.id : '';
  const keepAt = keepId && typeof act.selectionStart === 'number' ? act.selectionStart : null;
  // Hunt or every customer. Only once the scan tables exist; before that the
  // list is all there is.
  const views = c.scanReady
    ? subtabs('Your customers view', [['hunt', 'Find creators'], ['all', 'All customers']], 'cust-view', c.view)
    : '';
  const hunting = c.view === 'hunt' && c.scanReady;
  if (hunting) body.innerHTML = surface('Your customers', `${views}${huntBody({ c, spec, filters, running, socialCell, consentCell, pickable, noPath })}`,
    c.hunt?.counts?.top == null ? '' : `${num(c.hunt.counts.top)} over the bar`, 'afCustomers', '', shopifyMark('af-head-mark'));
  else body.innerHTML = surface('Your customers',
    `${views}
     ${c.error ? `<div class="bcn-status bcn-status--neg">${esc(c.error)}</div>` : ''}
     ${custCtlRow}
     ${scanBar}
     <div class="af-kv-line af-cust-kpis">${kpis.map(([label, v]) => `<span><span class="bcn-num">${v}</span> ${esc(label)}</span>`).join(' · ')}</div>
     ${notChecked}
     ${bulk}
     ${rows}
     ${foot}`,
    c.total === null ? '' : `${num(c.total)} match these filters`, 'afCustomers', '', shopifyMark('af-head-mark'));
  if (keepId) {
    const back = $(keepId);
    if (back) {
      back.focus();
      // A date or number box refuses a caret position; its value is already
      // restored by the render, so there is nothing else to put back.
      if (keepAt !== null) { try { back.setSelectionRange(keepAt, keepAt); } catch { /* not a text box */ } }
    }
  }
}

// ── Dialogs ──────────────────────────────────────────────────────────────
// Adding or editing someone happens in the middle of the screen (Blake
// 2026-11-20: "center pop up not hidden top of page edit"). The forms keep
// the field ids they had inline, so every save action is unchanged; only
// where they are drawn moved.
const PLATS = ['instagram', 'tiktok', 'youtube', 'twitch', 'x', 'pinterest', 'blog', 'web', 'other'];
const platSelect = (id, sel = '') => `<select class="bcn-field" id="${id}">${PLATS.map((x) => `<option value="${x}"${x === sel ? ' selected' : ''}>${esc(PLATFORM_NAMES[x] || x)}</option>`).join('')}</select>`;
const dlgFoot = (...buttons) => `<div class="af-dialog-foot">${buttons.filter(Boolean).join('')}</div>`;

function prospectEditBody(ed) {
  return `<div class="af-grid">
    ${field('Name', input('epName', `value="${esc(ed.display_name || '')}" maxlength="200"`))}
    ${field('Platform', platSelect('epPlat', ed.platform))}
    ${field('Handle', input('epHandle', `value="${esc(ed.handle || '')}" placeholder="@name"`))}
    ${field('Profile URL', input('epUrl', `value="${esc(ed.profile_url || '')}" placeholder="https://"`))}
    ${field('Email', input('epEmail', `type="email" value="${esc(ed.contact_email || '')}"`))}
  </div>${dlgFoot(btn('Save', 'prospect-save', { id: ed.id }, 'primary'), btn('Cancel', 'dialog-close'))}`;
}
function addCreatorsBody() {
  return `<div class="af-grid">
    ${field('Name', input('mpName'))}${field('Platform', platSelect('mpPlat'))}
    ${field('Handle', input('mpHandle', 'placeholder="@name"'))}${field('Profile URL', input('mpUrl', 'placeholder="https://"'))}
    ${field('Email', input('mpEmail', 'type="email"'))}${field('Where you found them', input('mpSource', 'placeholder="A link, or how you met"'))}
  </div>${field('Note', input('mpNote', 'placeholder="e.g. met at a tournament"'))}
  ${dlgFoot(btn('Add', 'prospect-add', {}, 'primary'), btn('Cancel', 'dialog-close'))}<div id="mpOut"></div>
  <div class="af-row" style="margin-top:14px;">${fieldTip('Or import a CSV', 'One creator per row, with a profile link. Download the template for the columns SILO reads.', '<input class="bcn-field" type="file" id="impFile" accept=".csv,text/csv" />')}${btn('Import', 'import-run', {}, 'primary')}${btn('Download template', 'import-template', {}, 'ghost')}</div>`;
}
function affToolBody(a, k) {
  const d = S.d; const p = prog();
  if (k === 'program') {
    // Which programs this person is ALREADY in. Read on demand, as far as this
    // account may see: a manager given one program sees the one membership
    // they were given, which is the isolation, not an omission
    // (20261121230000). Null means it could not be read, and then the picker
    // offers every program as it did before -- adding them to one they are in
    // is answered with "Already in ..." rather than a second membership.
    const inAlready = S.personProg && S.personProg.id === a.id ? S.personProg.rows : null;
    const inIds = new Set((inAlready || []).map((x) => x.program_id));
    const canAdd = otherPrograms().filter((x) => !inIds.has(x.id));
    const alsoIn = (inAlready || []).filter((x) => x.program_id !== S.programId)
      .map((x) => x.program_name).filter(Boolean);
    if (inAlready && !canAdd.length) {
      return `<p class="af-muted">${esc(a.display_name || 'They')} is already in every active program.</p>`;
    }
    return `<input type="hidden" id="apAff" value="${esc(a.id)}" /><div class="af-grid--settings">
      ${alsoIn.length ? `<p class="af-muted af-span-full">Also in ${esc(alsoIn.join(', '))}. One person, one payout address: their PayPal is the same in every program.</p>` : ''}
      ${field('Program', `<select class="bcn-field" id="apProg">${canAdd.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select>`)}
      ${field('Their rate', seg('apKind', [['', "Program's rate"], ['percent_of_net', '% of order'], ['fixed_per_order', 'Fixed per order']], '', ''))}
      ${field('%', input('apPct', 'type="number" min="0" max="100" step="0.5" placeholder="10"'))}
      ${field('Per order', input('apFixed', 'type="number" min="0" step="0.01" placeholder="5.00"'))}
      <div class="af-span-full">${dlgFoot(btn('Add to program', 'aff-add-program', {}, 'primary'), btn('Cancel', 'dialog-close'))}</div></div>`;
  }
  if (k === 'link') {
    return `<input type="hidden" id="lAff" value="${esc(a.id)}" /><div class="af-grid--settings">
      ${field('Name', input('lSlug', 'placeholder="pat-spring"'))}
      ${field('Page (https)', input('lDest', 'placeholder="https://yourstore.com/collections/new"'))}
      ${fieldTip('utm_campaign', 'Tags the visits this link sends, so your analytics can tell them apart.', input('lCamp', `value="${esc(p.slug)}"`))}
      <div class="af-span-full">${dlgFoot(btn('Add link', 'link-add', {}, 'primary'), btn('Cancel', 'dialog-close'))}</div></div>`;
  }
  return `<input type="hidden" id="cAff" value="${esc(a.id)}" /><div class="af-grid--settings">
    ${field('Code', input('cCode', 'class="bcn-field bcn-field--mono"'))}
    ${field('% off', input('cPct', 'type="number" min="1" max="100" step="1" value="10"'))}
    ${fieldTip('In Shopify', 'SILO makes the code in your store itself. Pick "I made it" only for a code that already exists there.', `<select class="bcn-field" id="cHow"><option value="ai" selected>SILO makes it</option><option value="exists">I made it</option></select>`)}
    ${field('Starts', input('cStart', `type="date" value="${esc(p.default_code_starts_on || today())}"`))}${field('Ends', input('cEnd', `type="date" value="${esc(p.default_code_ends_on || '')}"`))}
    <div class="af-span-full">${dlgFoot(btn('Add code', 'code-add', {}, 'primary'), btn('Cancel', 'dialog-close'))}</div></div>
    ${aiCodesBlock(d.aiApps)}`;
}
// What is open, if anything. `key` is what tells a re-render that the SAME
// form is still open, so typing is not wiped by a background refresh.
// The programs they are not in yet, to push them into: one menu. Never
// somebody on the do-not-contact list (company-wide, so no step towards
// contacting them is offered at all). It lives in More now, not on the row.
const addToSelect = (g) => {
  const d = S.d;
  if (!MANAGE || !g || g.suppressed || d?.supUnknown) return '';
  const missing = openPrograms().filter((y) => !g.programIds.includes(y.id));
  return missing.length
    ? `<select class="bcn-field af-addto" data-id="${esc(g.x.id)}" aria-label="Add to another program"><option value="">Add to program…</option>${missing.map((y) => `<option value="${esc(y.id)}">${esc(y.name)}</option>`).join('')}</select>`
    : '';
};
function dialogSpec() {
  const d = S.d;
  if (!MANAGE || !d) return null;
  const ed = S.editProspect ? d.prospectById[S.editProspect] : null;
  if (ed) return { key: `prospect:${ed.id}`, title: `Edit ${ed.display_name || ed.handle || 'creator'}`, body: prospectEditBody(ed) };
  const ea = S.editAffiliate ? d.affById[S.editAffiliate] : null;
  if (ea) return { key: `affedit:${ea.id}`, title: `Edit ${ea.display_name || ea.contact_email || 'affiliate'}`, body: affEditBody(ea) };
  const cd = S.copyEdit && Array.isArray(S.copyDefs) ? S.copyDefs.find((x) => x.kind === S.copyEdit) : null;
  if (cd && prog()) return { key: `copy:${cd.kind}:${S.copyScope || 'program'}:${S.copyGen || 0}`, title: cd.name, body: copyEditBody(cd, prog()), wide: true };
  if (S.addCreators) return { key: 'add-creators', title: 'Add creators', body: addCreatorsBody() };
  const mp = S.moreProspect ? d.prospectById[S.moreProspect] : null;
  // Keyed by the buttons themselves. Status is not enough: Mark contacted and
  // Draft message change a draft, not the creator, and a key that did not move
  // left the pressed button sitting there to be pressed again.
  if (mp) {
    // Every program this person is in, each with its own status and buttons
    // (one row per person on the list, so the programs live here).
    const group = Object.values(S.viewPeople || {}).find((g) => g.rows.some((r) => r.id === mp.id));
    const rows = group?.rows || [mp];
    const add = addToSelect(group);
    const blocks = rows.map((r) => {
      const acts = prospectActions(r).join('');
      return { acts, html: `${rows.length > 1 ? `<div class="af-allprog-row"><div class="af-allprog-name">${esc(progName(r.program_id))}</div>${prospectPill(r.status)}</div>` : ''}<div class="af-actions" style="flex-direction:column;align-items:stretch;">${acts}</div>` };
    });
    return { key: `more:${mp.id}:${blocks.map((x) => x.acts).join('|')}:${add ? 'add' : ''}`, title: mp.display_name || mp.handle || 'Creator', body: `${blocks.map((x) => x.html).join('')}${add ? `<div class="af-row" style="margin-top:10px;">${add}</div>` : ''}` };
  }
  // Every button an affiliate row used to carry, in one menu (audit findings
  // 2 and 8). The row keeps the one that moves them along.
  const ma = S.moreAffiliate ? d.affById[S.moreAffiliate] : null;
  if (ma) {
    const rows = (d.affiliates || []).filter((x) => sameAffiliatePerson(x, ma));
    // "Add to program" once per person, on their first live membership, the
    // same rule the card used.
    const addOn = rows.find((r) => ['active', 'paused'].includes(r.status))?.id;
    const blocks = rows.map((r) => `${rows.length > 1 ? `<div class="af-allprog-row"><div class="af-allprog-name">${esc(progName(r.program_id))}</div>${statusPill(r.status)}</div>` : ''}${affMoreBody(r, r.id === addOn)}`);
    return { key: `affmore:${ma.id}:${blocks.join('').length}`, title: ma.display_name || ma.contact_email || 'Affiliate', body: `${blocks.join('')}` };
  }
  // Who a share is for. Nobody ticked means the whole program, which is what
  // every share has meant until now, so the dialog opens on that honestly
  // rather than pre-ticking everyone and calling it the same thing.
  if (S.feedWho) {
    const f = (d.feed || []).find((x) => x.id === S.feedWho);
    if (f) {
      // Saving replaces the whole audience, so it may only be offered over one
      // we actually read. Null means we did not.
      if (!Array.isArray(d.audience)) {
        return { key: `whono:${f.id}`, title: `Who sees ${f.title}`,
          body: `<p class="af-muted">Who this share is for could not be read, so it cannot be changed here. Everyone in the program sees it, which is what every share meant before this. Reload and try again.</p>
            ` };
      }
      // The same item in every program shown, each with its own people.
      const progs = shareProgs();
      const same = d.feed.filter((x) => x.kind === f.kind && x.source_id === f.source_id && inLens(x) && progs.some((y) => y.id === x.program_id));
      const items = same.length ? same : [f];
      const names = (it) => new Set(d.audience.filter((x) => x.feed_item_id === it.id).map((x) => x.affiliate_id));
      const part = (it) => {
        const on = names(it);
        const live = (d.affiliates || []).filter((x) => x.program_id === it.program_id && x.status !== 'ended');
        const line = (x) => `<label class="af-item af-item--compact" style="display:flex;gap:10px;align-items:center;"><input type="checkbox" class="af-who" data-item="${esc(it.id)}" value="${esc(x.id)}"${on.has(x.id) ? ' checked' : ''} /><span>${esc(x.display_name || x.contact_email || 'Creator')}</span></label>`;
        return `${items.length > 1 ? `<h3 class="af-settings-title">${esc(progName(it.program_id))}</h3>` : ''}${live.length ? live.map(line).join('') : empty('No creators in this program yet.')}`;
      };
      return { key: `who:${items.map((it) => `${it.id}:${[...names(it)].sort().join(',')}`).join('|')}`, title: `Who sees ${f.title}`,
        body: `<p class="af-muted">Tick nobody and it stays with everyone in ${items.length > 1 ? 'that' : 'this'} program.</p>
          ${d.affFull === false ? '<p class="af-muted">Not every creator could be listed, so saving changes only the ones shown here.</p>' : ''}
          ${items.map(part).join('')}
          ${dlgFoot(`${btn('Save', 'feed-who-save', { id: f.id }, 'primary')}${btn('Cancel', 'dialog-close')}`)}` };
    }
  }
  // One post, opened from the wall. Keyed by its state as well as its id, so
  // a decision taken here redraws the buttons instead of offering the same
  // one again.
  if (S.contentOpen) {
    const x = (d.content || []).find((y) => y.id === S.contentOpen);
    if (x) return { key: `post:${x.id}:${x.state}:${x.offer_state || ''}:${x.offer_cents || ''}:${x.stats_at || ''}`, title: 'Post', body: contentOpenBody(x) };
  }
  // Importing reps a brand already runs, with the codes they already use.
  // Keyed by the step and by the SHAPE of the grid (gridSeq counts a row
  // added, dropped or filled from a paste), so typing in a cell never redraws
  // the grid from under the person, and adding a row always does.
  if (S.imp) {
    const title = S.imp.step === 'preview' ? 'Check the import' : S.imp.step === 'done' ? 'Imported' : 'Import reps';
    const key = `imp:${S.imp.step}:${S.imp.seq || 0}:${S.imp.gridSeq || 0}:${(S.imp.grid || []).length}:${Object.keys(S.imp.hist || {}).length}`;
    return { key, title, body: repImportBody(), wide: true };
  }
  // Scheduling a pause and a resume, for one person or for everyone ticked.
  if (S.affSched?.ids?.length) {
    const rows = S.affSched.ids.map((id) => d.affById[id]).filter(Boolean);
    const title = rows.length === 1 ? `Schedule for ${rows[0].display_name}` : `Schedule for ${num(rows.length)} affiliates`;
    return { key: `sched:${S.affSched.ids.join(',')}`, title, body: affSchedBody(S.affSched.ids) };
  }
  // Money's payout account: the form that connects it, and the handful of
  // controls that go with it. Neither belongs on the page itself -- one is
  // typed once in a company's life, the others are asked for by name.
  if (S.ppConnect) {
    return { key: 'ppconnect', title: 'Connect PayPal', body: payAcctConnectBody() };
  }
  // Why an order did not count. The key carries the answer's shape, so the
  // dialog redraws when the lookup comes back and holds still while it is
  // being typed into.
  if (S.orderLookup) {
    const L = S.lookup;
    return { key: `olq:${L?.q || ''}:${L?.loading ? 'l' : ''}:${L?.error ? 'e' : ''}:${L?.attr ? 'a' : ''}:${L?.order ? 'o' : ''}:${L?.lines?.length || 0}`,
      title: 'Look up an order', body: orderLookupHtml() };
  }
  if (S.moneyMore) {
    const items = payAcctMenu();
    return { key: `moneymore:${items.length}`, title: 'Payout account',
      body: `<div class="af-actions" style="flex-direction:column;align-items:stretch;">${items.join('')}</div>${dlgFoot(btn('Close', 'dialog-close'))}` };
  }
  // Outreach's ··· : the two views nobody opens weekly, and the CSV.
  if (S.commsMore) {
    const items = (S.commsSecondary || []).map(([k, label]) => btn(label, 'comms-tab', { k })).join('');
    return { key: `commsmore:${(S.commsSecondary || []).map(([k]) => k).join(',')}`, title: 'Outreach',
      body: `<div class="af-actions" style="flex-direction:column;align-items:stretch;">${items}${
        btn('Export everything waiting as CSV', 'outreach-export', {}, 'surface', { confirm: true })}</div>${dlgFoot(btn('Close', 'dialog-close'))}` };
  }
  const a = S.affTool ? d.affById[S.affTool.id] : null;
  if (a) {
    const k = S.affTool.k;
    const title = k === 'program' ? `Add ${a.display_name} to another program`
      : k === 'link' ? `Link for ${a.display_name}` : `Code for ${a.display_name}`;
    // The key moves when their other memberships arrive, or the dialog would
    // keep the body it drew before the read came back.
    const loaded = k === 'program' ? (S.personProg && S.personProg.id === a.id && S.personProg.rows ? `p${S.personProg.rows.length}` : 'p?') : '';
    return { key: `tool:${a.id}:${k}:${loaded}`, title, body: affToolBody(a, k) };
  }
  return null;
}
function closeDialogState() { S.moneyMore = false; S.ppConnect = false; S.orderLookup = false; S.commsMore = false; S.imp = null; S.affSched = null; S.contentOpen = null; S.editProspect = null; S.editAffiliate = null; S.addCreators = false; S.affTool = null; S.moreProspect = null; S.moreAffiliate = null; S.feedWho = null; S.personProg = null; S.copyEdit = null; S.copyScope = null; }
function renderDialog() {
  const dlg = $('afDialog');
  if (!dlg) return;
  const spec = dialogSpec();
  if (!spec) {
    S.dlgKey = null;
    if (dlg.open) dlg.close();
    // Emptied, not just hidden: a closed form leaves no half-typed fields in
    // the page for anything else to read.
    $('afDialogBody').innerHTML = '';
    $('afDialogTitle').textContent = '';
    return;
  }
  // A grid (the rep import) needs the page's width to be read; a form does not.
  dlg.classList.toggle('af-dialog--wide', !!spec.wide);
  if (S.dlgKey !== spec.key) {
    $('afDialogTitle').textContent = spec.title;
    $('afDialogBody').innerHTML = spec.body;
    S.dlgKey = spec.key;
  }
  if (!dlg.open) dlg.showModal();
}

// ── All programs ─────────────────────────────────────────────────────────
// One card per PERSON: a program membership is an affiliates row, and the
// same person in two programs is two rows with the same address
// (20261118010000). Grouped by that address.
const progName = (id) => S.programs.find((x) => x.id === id)?.name || 'Program';
const effRate = (a) => {
  const pr = S.programs.find((x) => x.id === a.program_id) || {};
  return rateShort(a.commission_kind ? { ...pr, commission_kind: a.commission_kind, commission_percent: a.commission_percent, commission_fixed_cents: a.commission_fixed_cents } : pr);
};
function allPeople(d) {
  const by = new Map();
  for (const a of d.affiliates || []) {
    const k = String(a.contact_email || a.id).trim().toLowerCase();
    if (!by.has(k)) by.set(k, { key: k, name: a.display_name, email: a.contact_email, a, rows: [] });
    by.get(k).rows.push(a);
  }
  return [...by.values()];
}
function renderAll() {
  for (const id of ['prospectsBody']) { const el = $(id); if (el) el.innerHTML = ''; }
  const tab = PANEL_OF[S.tab] || 'overview';
  if (tab === 'overview') return renderAllHome();
  const body = $(FIRST_BODY[tab]);
  if (body) body.innerHTML = card('Pick a program', `<p>This tab works one program at a time.</p><div class="af-row">${
    S.programs.map((x) => btn(x.name, 'pick-program', { id: x.id }, 'surface')).join('')}</div>`);
}
function renderAllHome() {
  const { data: d, programs } = reportScope(); const el = $('overviewBody');
  if (!el) return;
  const people = d?.affiliates ? allPeople(d) : [];
  const activePeople = people.filter((x) => x.rows.some((a) => a.status === 'active')).length;
  // Money is summed per currency, never across currencies.
  const sumBy = (rows, cur, f) => (rows || []).filter((r) => cur(r)).reduce((n, r) => n + Number(f(r) || 0), 0);
  const curs = [...new Set(programs.map((x) => x.currency).filter(Boolean))];
  const perProg = programs.map((x) => {
    const perf = (d?.performance || []).filter((r) => r.program_id === x.id);
    const bal = (d?.balances || []).filter((r) => r.program_id === x.id && r.currency === x.currency);
    return {
      p: x,
      people: (d?.affiliates || []).filter((a) => a.program_id === x.id && a.status === 'active').length,
      orders: perf.reduce((n, r) => n + Number(r.attributed_orders || 0), 0),
      sales: sumBy(perf, (r) => !r.order_currency || r.order_currency === x.currency, (r) => Number(r.gross_subtotal_cents || 0) - Number(r.refunded_subtotal_cents || 0)),
      earned: sumBy(bal, () => true, (r) => r.earned_cents),
      owed: sumBy(bal, (r) => Number(r.unclaimed_cents) > 0, (r) => r.unclaimed_cents),
    };
  });
  // A closed program drops off the table once it owes nothing; the totals
  // above still count everything it earned.
  const progRows = perProg.filter((r) => r.p.status !== 'closed' || r.owed > 0);
  const tot = (k, cur) => perProg.filter((r) => r.p.currency === cur).reduce((n, r) => n + r[k], 0);
  const moneyLine = (k) => curs.map((c) => formatMoney(tot(k, c), c)).join(' · ') || formatMoney(0, 'USD');
  const k = (label, v) => `<div class="bcn-kpi"><div class="bcn-kpi-label">${esc(label)}</div><div class="bcn-kpi-value">${v}</div></div>`;
  el.innerHTML = [
    `<div class="bcn-kpi-band af-allprog-kpis">${k('Active people', num(activePeople))}${k('Programs', num(programs.filter((x) => x.status === 'active').length))}${k('Orders from codes', num(perProg.reduce((n, r) => n + r.orders, 0)))}${k('Sales from codes', esc(moneyLine('sales')))}${k('Commission earned', esc(moneyLine('earned')))}${k('Owed now', esc(moneyLine('owed')))}</div>`,
    testReportingToggle(),
    card('By program', table([
      { left: true, h: 'Program', f: (r) => `${esc(r.p.name)}<div class="af-muted">${esc(rateShort(r.p))}</div>` },
      { left: true, h: 'Status', f: (r) => statusPill(r.p.status) },
      { h: 'People', num: true, f: (r) => num(r.people) },
      { h: 'Orders', num: true, f: (r) => num(r.orders) },
      { h: 'Sales', num: true, f: (r) => esc(formatMoney(r.sales, r.p.currency)) },
      { h: 'Earned', num: true, f: (r) => esc(formatMoney(r.earned, r.p.currency)) },
      { h: 'Owed', num: true, f: (r) => esc(formatMoney(r.owed, r.p.currency)) },
      { h: '', f: (r) => btn('Open', 'pick-program', { id: r.p.id, t: 'overview' }, 'surface') },
    ], progRows, 'No programs yet.'), 'All time'),
  ].join('');
}
// The same table on the company view of Program, where it is the program
// COLUMN rather than a page of its own (audit finding 9, 2026-11-25): more
// programs shows more, not less.
function byProgramCard(d, programs) {
  const rows = programs.map((x) => {
    const perf = (d.performance || []).filter((r) => r.program_id === x.id);
    const bal = (d.balances || []).filter((r) => r.program_id === x.id && r.currency === x.currency);
    return {
      p: x,
      people: (d.affiliates || []).filter((a) => a.program_id === x.id && a.status === 'active').length,
      orders: perf.reduce((n, r) => n + Number(r.attributed_orders || 0), 0),
      sales: perf.reduce((n, r) => n + ((!r.order_currency || r.order_currency === x.currency)
        ? Number(r.gross_subtotal_cents || 0) - Number(r.refunded_subtotal_cents || 0) : 0), 0),
      owed: bal.reduce((n, r) => n + (Number(r.unclaimed_cents) > 0 ? Number(r.unclaimed_cents) : 0), 0),
    };
  });
  // A closed program stays only while it still owes money; the total line
  // still counts everything every program did.
  const allRows = rows.splice(0, rows.length);
  rows.push(...allRows.filter((r) => r.p.status !== 'closed' || r.owed > 0));
  // A total line, only where every program is in the same currency: money is
  // summed per currency, never across.
  const curs = [...new Set(programs.map((x) => (x.currency || 'USD').toUpperCase()))];
  const sum = (k) => allRows.reduce((n, r) => n + Number(r[k] || 0), 0);
  const all = curs.length === 1 && allRows.length > 1
    ? [{ total: true, p: { name: 'All programs', currency: curs[0] }, people: sum('people'), orders: sum('orders'), sales: sum('sales'), owed: sum('owed') }]
    : [];
  return card('By program', table([
    { left: true, h: 'Program', f: (r) => (r.total ? `<strong>${esc(r.p.name)}</strong>` : `${esc(r.p.name)}<div class="af-sub">${esc(rateShort(r.p))}</div>`) },
    { left: true, h: 'Status', f: (r) => (r.total ? '' : statusPill(r.p.status)) },
    { h: 'People', num: true, f: (r) => num(r.people) },
    { h: 'Orders', num: true, f: (r) => num(r.orders) },
    { h: 'Sales', num: true, f: (r) => esc(formatMoney(r.sales, r.p.currency)) },
    { h: 'Owed', num: true, f: (r) => (SEES_MONEY ? esc(formatMoney(r.owed, r.p.currency)) : '—') },
    { h: '', f: (r) => (r.total ? '' : btn('Open', 'pick-program', { id: r.p.id, t: 'overview' }, 'surface')) },
  ], [...rows, ...all], 'No programs yet.'), 'All time');
}

function renderKpis() {
  const el = $('kpis');
  const h = S.d?.health;
  const p = prog();
  // The workflow rail carries counts when a program is loaded; skip the extra
  // KPI band. People is company-wide and has its own counts.
  if ((h && p) || companyScope()) {
    el.innerHTML = '';
    el.classList.add('af-kpis-off');
    return;
  }
  el.classList.remove('af-kpis-off');
  const k = (label, v) => `<div class="bcn-kpi"><div class="bcn-kpi-label">${esc(label)}</div><div class="bcn-kpi-value">${v}</div></div>`;
  el.innerHTML = k('Programs', num(S.programs.length));
}

// ── To do ────────────────────────────────────────────────────────────────
// Everything waiting on a person, in one list.
function todoItems() {
  const d = S.d; const p = prog(); if (!d || !p) return [];
  const h = d.health || {};
  const items = [];
  // `extra` is the button that finishes the job from here. Blake, 2026-11-13:
  // "I shouldn't have to press so many buttons to move along the flow" -- so a
  // row that can be done in one press carries that press, and Open is the way
  // to look rather than the way to act.
  const items_ = [];
  // `tip` is the sentence that used to sit in the row itself: on hover now,
  // so the list reads as a list of jobs (Blake 2026-11-20).
  const add = (n, text, tab, extra = '', rec = '', tip = '') => { if (n) items_.push({ text, tab, extra, rec, tip }); };
  add(p.status !== 'active', `The program is ${p.status}. Set it to active in Setup to start recruiting.`, 'program');
  add(!p.terms_markdown, 'Write your program terms in Setup. Affiliates accept them to join.', 'program');
  const appliedWaiting = d.prospects.filter((x) => x.source === 'applied' && ['new', 'qualified'].includes(x.status)).length;
  const toReview = Math.max(0, Number(h.prospects_new || 0) - appliedWaiting);
  add(appliedWaiting, `${esc(plural(appliedWaiting, 'application'))} waiting.`, 'outreach');
  add(toReview, `${esc(plural(toReview, 'creator'))} to look at.`, 'prospects');
  // Messages waiting on a send, in one row rather than four. Approving is no
  // longer a step of its own, so a draft that is still a draft is one the
  // database refused to queue -- it is named separately, because that one
  // does need a person.
  const stuck = d.drafts.filter((x) => x.state === 'draft').length;
  const dmReady = d.drafts.filter((x) => x.state === 'approved' && isDm(x)).length;
  const emailReady = Math.max(0, Number(h.outreach_approved || 0) - dmReady);
  const exported = Number(h.outreach_exported || 0);
  add(emailReady, `${esc(plural(emailReady, 'message'))} to send by email.`, 'outreach', MANAGE ? btn('Copy prompt', 'copy-send-prompt', {}, 'surface') : '');
  add(dmReady, `${esc(plural(dmReady, 'creator'))} with no email, to message on social.`, 'outreach');
  add(exported, `${esc(plural(exported, 'exported message'))} not marked sent.`, 'outreach');
  add(stuck, `${esc(plural(stuck, 'message'))} written but not queued to send.`, 'outreach');
  const pending = d.codes.filter((c) => c.status === 'pending').length;
  add(pending, `${esc(plural(pending, 'code'))} waiting to be made in Shopify.`, 'affiliates', MANAGE ? btn('Make in Shopify', 'code-make', {}, 'primary') : '');
  const coded = new Set(d.codes.filter((c) => c.status !== 'retired').map((c) => c.affiliate_id));
  const codeless = d.affiliates.filter((a) => a.status === 'active' && !coded.has(a.id)).length;
  add(codeless, `${esc(plural(codeless, 'affiliate'))} without a code.`, 'affiliates', MANAGE ? btn(`Make ${esc(plural(codeless, 'code'))}`, 'q-codes', {}, 'primary') : '');
  add(Number(h.codes_never_seen || 0), `${esc(plural(Number(h.codes_never_seen || 0), 'code'))} never seen on an order.`, 'affiliates', '', '', 'The code may not exist in Shopify, or may be spelled differently there.');
  const unattributed = (h.attributions_ambiguous || 0) + (h.attributions_multi_code_refused || 0) + (h.attributions_outside_window || 0) + (h.attributions_currency_mismatch || 0) + (h.attributions_refunds_unmeasured || 0);
  add(unattributed, `${esc(plural(unattributed, 'order'))} with a code, not credited.`, 'payouts', '', '', 'Usually two codes on one order, an order outside the attribution window, or refunds not measured yet.');
  const seedAsks = (d.seeds || []).filter((x) => x.state === 'requested').length;
  add(seedAsks, `${esc(plural(seedAsks, 'product request'))} from affiliates.`, 'records', MANAGE ? btn(`Approve all ${num(seedAsks)}`, 'q-seeds', {}, 'primary') : '', 'products');
  const seedCodes = (d.seeds || []).filter((x) => x.state === 'approved').length;
  add(seedCodes, `${esc(plural(seedCodes, 'product code'))} waiting to be made in Shopify.`, 'records', MANAGE ? btn('Make in Shopify', 'seed-make', {}, 'primary') : '', 'products');
  const contentAsks = (d.content || []).filter((x) => x.state === 'submitted').length;
  add(contentAsks, `${esc(plural(contentAsks, 'post'))} from affiliates to look at.`, 'share');
  const owed = (d.balances || []).filter((x) => x.currency === p.currency && Number(x.unclaimed_cents) > 0).length;
  add(MANAGE && owed, `${esc(plural(owed, 'affiliate'))} with earnings to pay.`, 'payouts', btn(`Build ${esc(plural(owed, 'payout'))}`, 'q-payouts', {}, 'primary'));
  const toApprove = d.payouts.filter((x) => x.status === 'draft').length;
  add(MONEY && toApprove, `${esc(plural(toApprove, 'payout'))} to approve.`, 'payouts');
  if (!items_.length && !d.prospects.length) items_.push({ text: 'Find your first creators: describe who you want and press Find creators.', tab: 'prospects', extra: '' });
  return items_;
}
function aiEnabledRow(label, apps, enabled, waiting) {
  const state = apps === null ? pill('Unknown', '') : enabled ? pill('Allowed', 'pos') : pill('Not allowed', '');
  const wait = waiting ? `<span class="af-wait">${num(waiting)} waiting</span>` : '';
  return `<div class="af-ai-status-row"><span>${esc(label)}</span>${state}${wait}</div>`;
}
function aiHubIntro(canSend, canCode) {
  if (canSend && canCode) {
    return 'Approve in Studio, then run agent prompts in whatever MCP client you use. SILO can hand off work your connection allows.';
  }
  return 'Connect SILO MCP for this company and allow send outreach and Shopify codes on that connection.';
}
const AI_HUB_SCOPE_NOTE = 'Allowed = you ticked it on your SILO connection. SILO does not see Shopify, Gmail, or other MCPs in your agent.';
function aiHubOverviewSection() {
  if (!MANAGE || !prog() || !S.d) return '';
  const apps = S.d.aiApps;
  const canSend = (apps || []).some((a) => a.canSend);
  const canCode = (apps || []).some((a) => a.canCode);
  const approvedMsgs = S.d.drafts.filter((x) => x.state === 'approved').length;
  const pendingCodes = S.d.codes.filter((c) => c.status === 'pending').length;
  const connectPrimary = apps !== null && !canSend && !canCode;
  const workSend = canSend && approvedMsgs > 0;
  const workCodes = canCode && pendingCodes > 0;
  const copyBtns = [
    workSend ? btn('Copy send prompt', 'copy-send-prompt', {}, workSend && !workCodes ? 'primary' : 'surface') : '',
    workCodes ? btn('Copy codes prompt', 'copy-codes-prompt', {}, workCodes && !workSend ? 'primary' : 'surface') : '',
  ].filter(Boolean).join('');
  // The prompts are buttons, never a fold-out to find them in.
  const hints = !workSend && !workCodes && (canSend || canCode)
    ? `<div class="af-ai-actions af-ai-actions--tight">${btn('Copy send prompt', 'copy-send-prompt', {}, 'surface')}${btn('Copy codes prompt', 'copy-codes-prompt', {}, 'surface')}</div>`
    : '';
  const manageKind = connectPrimary ? 'primary' : '';
  return card('Your AI', `
    <p class="af-muted" style="margin:0;">${esc(aiHubIntro(canSend, canCode))}</p>
    <div class="af-ai-status">
      ${aiEnabledRow('Send outreach', apps, canSend, approvedMsgs)}
      ${aiEnabledRow('Create Shopify codes', apps, canCode, pendingCodes)}
    </div>
    <p class="af-muted af-ai-note">${esc(AI_HUB_SCOPE_NOTE)}</p>
    <div class="af-ai-foot">
      <div class="af-ai-actions">
        ${copyBtns}
        <a class="bcn-btn${manageKind ? ` bcn-btn--${manageKind}` : ''}" href="../settings-connect-ai.html">${connectPrimary ? 'Connect your AI' : 'Manage connections'}</a>
        ${hints}
      </div>
    </div>`, 'SILO MCP');
}
function stageCard() {
  const d = S.d;
  const labels = stageLabels({ discoveryRuns: d.runs, notifications: d.notifications, codesSeen: d.codes.filter((c) => c.verified_at).length, codesTotal: liveCodeCount(d.codes), ledgerEntries: d.ledgerCount, sources: 0 });
  const row = (r) => `<article class="af-item af-item--compact" role="listitem"><div class="af-item-body"><div class="af-item-head">${esc(r.stage)} <span class="af-stage af-label-${esc(r.label.replace(' ', '-'))}">${esc(r.label)}</span></div><div class="af-muted">${esc(r.detail)}</div></div></article>`;
  return card('How each part works for this company', itemList(labels, row, 'Nothing to report yet.'));
}

// ── Program ──────────────────────────────────────────────────────────────
async function ensureProfiles() {
  if (S.profiles.length) return;
  const { data: mem } = await db.from('entity_memberships').select('user_id').eq('entity_id', CO);
  const ids = (mem || []).map((m) => m.user_id).filter(Boolean);
  if (ids.length) S.profiles = (await db.from('profiles').select('id, name, email').in('id', ids).order('name')).data || [];
  // Memberships may be visible only to admins; fall back to the profiles this
  // user can already see, which RLS limits to their own companies.
  if (!S.profiles.length) S.profiles = (await db.from('profiles').select('id, name, email').eq('is_active', true).order('name')).data || [];
}

// The automatic first code exists once 20261110180000 is applied (the
// program rows then carry the column).
const hasAutoCode = () => S.programs.some((x) => Object.prototype.hasOwnProperty.call(x, 'default_discount_percent'));
// The program's own outreach message exists once 20261111020000 is applied.
// Product seeding exists once 20261113093000 is applied.
const hasSeeding = () => S.programs.some((x) => Object.prototype.hasOwnProperty.call(x, 'seeding_enabled'));
// Content bonus exists once 20261117050000 is applied.
// The agreement PDF exists once 20261119010000 is applied.
const hasTermsFile = () => S.programs.some((x) => Object.prototype.hasOwnProperty.call(x, 'terms_file_path'));
const hasContentBonus = () => S.programs.some((x) => Object.prototype.hasOwnProperty.call(x, 'content_bonus_cents'));
// Pay on links exists once 20261204040000 is applied.
const hasLinkCredit = () => S.programs.some((x) => Object.prototype.hasOwnProperty.call(x, 'credit_link_visits'));
// Twenty store chips printed in full to set one answer was most of Setup's
// weight (audit finding 11, 2026-11-25). The chosen stores are always on the
// page; the rest come in on "+N more", so nothing is hidden from a choice --
// only from the first glance.
const STORE_CHIPS_SHOWN = 4;
const storesCard = (p, dis) => {
  const st = Array.isArray(S.d?.stores) ? S.d.stores : [];
  if (!hasStorePick() || st.length < 2) return '';
  const picked = Array.isArray(p.shop_domains) ? p.shop_domains : null;
  const isOn = (x) => !picked || picked.includes(x);
  const chip = (x) => `<button type="button" class="af-chip-tog pStore${isOn(x) ? ' is-on' : ''}" data-store="${esc(x)}" aria-pressed="${isOn(x)}" ${dis}>${esc(storeName(x))}</button>`;
  // Every chosen store, then enough of the rest to make the choice readable.
  const lead = st.filter(isOn);
  const rest = st.filter((x) => !isOn(x));
  const shown = S.storesAll || st.length <= STORE_CHIPS_SHOWN + 1
    ? st
    : [...lead, ...rest].slice(0, Math.max(STORE_CHIPS_SHOWN, lead.length));
  const hidden = st.filter((x) => !shown.includes(x));
  // The hidden chips stay in the form, off-screen, so saving reads the same
  // answer whether or not the list was opened.
  // Every ticked store counts the affiliate's orders AND gets their discount
  // code: a discount belongs to one store, so SILO makes one in each
  // (20261204010000).
  return card('Stores', setRow('Counts orders and makes codes in', `<div class="af-chips-tog">${shown.map(chip).join('')}${
    hidden.length ? `<button type="button" class="af-chip-tog af-chip-more" data-act="stores-all">+${num(hidden.length)} more</button>` : ''}</div>${
    hidden.length ? `<div class="af-chips-off">${hidden.map(chip).join('')}</div>` : ''}`), '', '', shopifyMark('af-head-mark'));
};
// Which store a program's affiliate links open on: one of its connected
// Shopify stores, or a typed address with none connected (Blake 2026-11-17).
const linksCard = (p, dis) => {
  if (!p?.id) return '';
  const st = (Array.isArray(S.d?.stores) ? S.d.stores : []).filter((x) => !Array.isArray(p.shop_domains) || !p.shop_domains.length || p.shop_domains.includes(x));
  const host = (() => { try { return new URL(storeOf(p) || '').hostname; } catch { return ''; } })();
  const warn = (t) => (needsStore(p) ? `<span class="bcn-status bcn-status--warn" id="storeNeeded">${t}</span>` : '');
  return card('Affiliate links', st.length
    ? setRow('Open on', `<div class="af-share-store"><div class="af-chips-tog">${st.map((x) => { const on = host === x; return `<button type="button" class="af-chip-tog${on ? ' is-on' : ''}" data-act="store-pick" data-shop="${esc(x)}" aria-pressed="${on}" ${dis}>${esc(storeName(x))}</button>`; }).join('')}</div>${
      host && !st.includes(host) ? `<span class="af-muted">Now: ${esc(host)}</span>` : ''}${warn('Pick one to turn on affiliate links.')}</div>`)
    : setRow('Open on', `<div class="af-share-store">${setInput('storeUrl', `${dis} ${needsStore(p) ? 'placeholder="https://www.yourstore.com"' : `value="${esc(p.store_url || storeOf(p) || '')}"`}`)}${dis ? '' : btn('Save', 'store-save', {}, 'primary')}${warn('Add it once to turn on affiliate links.')}</div>`));
};
const hasOutreachMessage = () => S.programs.some((x) => Object.prototype.hasOwnProperty.call(x, 'outreach_body'));
// A program that approves its own applications exists once 20261207200000 is
// applied; until then there is no row for it rather than a dead switch.
const hasAutoApprove = () => S.programs.some((x) => Object.prototype.hasOwnProperty.call(x, 'auto_approve_applications'));
// What a link sets in motion, in the one vocabulary the whole page uses:
// 'auto' is SILO's own step, 'you' waits on a person, plain is the other side.
// Chips, not a paragraph (Blake 2026-12-07: the UI says what does what).
const chain = (steps) => `<div class="af-chain">${steps.filter(Boolean)
  .map(([kind, text]) => `<i class="${kind === 'auto' ? 'is-auto' : kind === 'you' ? 'is-you' : ''}">${esc(text)}</i>`)
  .join('<s>\u2192</s>')}</div>`;
// Setup is a settings page, not a form (Blake, 2026-11-13: "looks like 98
// windows forms, need modernized"; "i don't want hiding"). Every setting is
// in plain sight, in a card per subject, one row each: the name on the left,
// the control on the right. Choices are chips and switches, not dropdowns.
// An existing program saves as you go; a new one has one Create button.
const applyLinkCtl = (p) => (p.intake_mode === 'open'
  ? `<div class="af-row">${btn('Copy link', 'copy-text', { t: applyUrl(location.origin, CO, p.slug) }, 'primary')}<a class="bcn-btn" href="${esc(safeHref(applyUrl(location.origin, CO, p.slug)) || '#')}" target="_blank" rel="noopener">Open</a></div>${
    chain([['', 'Anyone with the link'],
      p.auto_approve_applications ? ['auto', 'Approved for you'] : ['you', 'You approve'],
      ['auto', 'Invite emailed'], ['you', 'They sign']])}`
  : '<div class="af-row" id="applyClosed"><span class="af-muted">Choose Open applications above to get a link people can apply with.</span></div>');
// A quiet heading inside a settings card: the rows under it are set once and
// rarely revisited. It hides nothing (Blake 2026-11-13: "i don't want hiding").
const setSub = (label) => `<div class="af-set-sub">${esc(label)}</div>`;
const setRow = (label, control, id = '') => `<div class="af-set-row"${id ? ` id="${id}"` : ''}><div class="af-set-label">${esc(label)}</div><div class="af-set-ctl">${control}</div></div>`;
// A row of chips standing in for a select: the hidden input keeps the id the
// form reads, and a press sets it and announces the change.
const seg = (id, options, cur, dis) => `<div class="af-seg" role="radiogroup" data-seg-for="${id}">${options.map(([v, label]) => `<button type="button" class="af-seg-btn${String(cur ?? '') === String(v) ? ' is-on' : ''}" role="radio" aria-checked="${String(cur ?? '') === String(v)}" data-seg="${id}" data-v="${esc(v)}" ${dis}>${esc(label)}</button>`).join('')}</div><input type="hidden" id="${id}" value="${esc(cur ?? '')}" />`;
const PLATFORM_NAMES = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', twitch: 'Twitch', x: 'X', pinterest: 'Pinterest', blog: 'Blog', web: 'Web' };
const setInput = (id, attrs = '') => `<input class="bcn-field af-set-input" ${NOFILL} id="${id}" ${attrs} />`;
function syncCommissionFields() {
  const kind = $('pKind')?.value;
  const pct = $('rowPct'); const fix = $('rowFixed');
  if (pct) pct.hidden = kind === 'fixed_per_order';
  if (fix) fix.hidden = kind === 'percent_of_net';
  const seedOn = $('pSeedOn')?.value !== '0';
  for (const r of document.querySelectorAll('.af-seed-dep')) r.hidden = !seedOn;
}
function renderProgram(isNew = S.creating) {
  const p = isNew ? {} : (prog() || {});
  const dis = MANAGE ? '' : 'disabled';
  const plats = ['instagram', 'tiktok', 'youtube', 'twitch', 'x', 'pinterest', 'blog', 'web'];
  const units = minorUnits(p.currency || 'USD');
  const major = (c) => (c === null || c === undefined ? '' : (Number(c) / units).toString());
  const cur = esc(p.currency || 'USD');
  const program = card('Program', [
    setRow('Name', setInput('pName', `${dis} value="${esc(p.name || '')}" placeholder="Creator program"`)),
    setRow('Status', seg('pStatus', [['draft', 'Draft'], ['active', 'Active'], ['paused', 'Paused'], ['closed', 'Closed']], p.status ?? 'draft', dis)),
    !isNew && p.status === 'closed' && typeof p.reporting_test_only === 'boolean' ? setRow('Test history', `<div><span class="af-muted">${p.reporting_test_only ? 'Excluded from default reporting.' : 'Included in default reporting.'} Payouts and records are unchanged.</span>${MANAGE ? btn(p.reporting_test_only ? 'Restore to reporting' : 'Mark as test history', 'set-test-reporting', { id: p.id, v: p.reporting_test_only ? 'no' : 'yes' }, 'surface', { confirm: true }) : ''}</div>`) : '',
    setRow('Joining', seg('pIntake', [['invite_only', 'Invite only'], ['open', 'Open applications']], p.intake_mode ?? 'invite_only', dis)),
    // Always shown (Blake 2026-11-19: "apply link ... is not in setup"): with
    // Invite only it says how to open it instead of disappearing.
    !isNew && p.id ? setRow('Application link', applyLinkCtl(p), 'rowApply') : '',
    // The one switch in the whole joining flow (Blake 2026-12-07: "without
    // adding a bunch of user needed steps"). Only on a program taking
    // applications -- on an invite-only one there is nothing to approve.
    // Hidden rather than absent while the program is invite only, so turning
    // Joining on reveals it without a redraw under the person's cursor --
    // the same way the application link follows Joining.
    !isNew && p.id && hasAutoApprove()
      ? `<div${(p.intake_mode ?? 'invite_only') === 'open' ? '' : ' hidden'} id="rowAutoApproveWrap">${
        setRow('Approve applications', seg('pAutoApprove', [['no', 'I decide'], ['yes', 'Automatically']], p.auto_approve_applications ? 'yes' : 'no', dis))}</div>`
      : '',
    setRow('Link name', setInput('pSlug', `${dis} value="${esc(p.slug || '')}" placeholder="creator-program"`)),
    setRow('Owner', `<select class="bcn-field af-set-input" id="pOwner" ${dis}><option value="">—</option>${S.profiles.map((u) => `<option value="${u.id}"${u.id === p.owner_user_id ? ' selected' : ''}>${esc(u.name || u.email)}</option>`).join('')}</select>`),
  ].join(''));
  const pay = card('Pay', [
    setRow('Commission', seg('pKind', [['percent_of_net', '% of order'], ['fixed_per_order', 'Fixed per order']], p.commission_kind ?? 'percent_of_net', dis)),
    setRow('Percent', `<div class="af-set-unit">${setInput('pPct', `${dis} type="number" step="0.001" min="0" max="100" value="${esc(p.commission_percent ?? '')}"`)}<span>%</span></div>`, 'rowPct'),
    setRow('Per order', `<div class="af-set-unit">${setInput('pFixed', `${dis} inputmode="decimal" value="${esc(major(p.commission_fixed_cents))}"`)}<span>${cur}</span></div>`, 'rowFixed'),
    hasAutoCode() ? setRow('Their code takes off', `<div class="af-set-unit">${setInput('pAutoPct', `${dis} type="number" step="1" min="1" max="100" placeholder="—" value="${esc(isNew ? 10 : (p.default_discount_percent ?? ''))}"`)}<span>%</span></div>`) : '',
    setRow('Currency', setInput('pCur', `${dis} maxlength="3" value="${esc(p.currency || 'USD')}" style="max-width:6rem"`)),
    setRow('Pay affiliates', seg('pPayMethod', [['manual', 'By hand'], ['paypal_payouts', 'PayPal']], p.payout_method ?? 'manual', dis)),
    setRow('Payout minimum', `<div class="af-set-unit">${setInput('pMin', `${dis} inputmode="decimal" placeholder="0" value="${esc(major(p.payout_minimum_cents))}"`)}<span>${cur}</span></div>`),
    // Friday auto-pay. Its columns may not exist yet, and then there is no
    // row at all; on a program that pays by hand the switch is shown but
    // cannot be moved, because the run only pays over the PayPal rail.
    autoPayRow(p, dis),
    // Set once and rarely touched again: same page, same type size, quieter
    // heading (audit finding 11 -- weight differs, nothing hides).
    setSub('Advanced'),
    setRow('Payable after', `<div class="af-set-unit">${setInput('pHold', `${dis} type="number" min="0" max="365" value="${esc(p.refund_hold_days ?? 30)}"`)}<span>days</span></div>`),
    hasContentBonus() ? setRow('Content bonus', `<div class="af-set-unit">${setInput('pBonus', `${dis} inputmode="decimal" placeholder="—" value="${esc(major(p.content_bonus_cents))}"`)}<span>${cur} per piece you use</span></div>`) : '',
  ].join(''));
  const seeding = hasSeeding() ? card('Product seeding', [
    setRow('Offer products', seg('pSeedOn', [['1', 'On'], ['0', 'Off']], p.seeding_enabled === false ? '0' : '1', dis)),
    `<div class="af-seed-dep">${setRow('Product % off', `<div class="af-set-unit">${setInput('pSeedPct', `${dis} type="number" step="1" min="1" max="100" value="${esc(p.seed_discount_percent ?? 50)}"`)}<span>%</span></div>`)}</div>`,
    `<div class="af-seed-dep">${setRow('Paid back after', `<div class="af-set-unit">${setInput('pSeedMult', `${dis} type="number" step="0.5" min="1" max="20" value="${esc(p.seed_multiple ?? 3)}"`)}<span>× what they paid in sales</span></div>`)}</div>`,
  ].join('')) : '';
  // What a joining sets off, as state rather than switches: every row here
  // already happens, and the program's own settings decide the detail (Blake
  // 2026-12-07: more automatic, not more to set). A value, never a sentence.
  const joins = isNew ? '' : card('When someone joins', [
    setRow('Their discount code', `<span class="af-muted">${p.default_discount_percent ? `${Number(p.default_discount_percent)}% off, made in ${esc(shopLabel())}` : `Made in ${esc(shopLabel())}`}</span>`),
    setRow('Welcome email', '<span class="af-muted">Their portal link</span>'),
    setRow('Code and links', '<span class="af-muted">Emailed the moment the code is live</span>'),
    p.seeding_enabled && Number(p.seed_discount_percent) > 0
      ? setRow('Products to post with', `<span class="af-muted">Offered at ${Number(p.seed_discount_percent)}% off</span>`) : '',
    (p.payout_method ?? 'manual') === 'paypal_payouts'
      ? setRow('Payout details', '<span class="af-muted">Asked for once, 3 days later, if missing</span>') : '',
    setRow('Program owner', '<span class="af-muted">Gets a bell</span>'),
  ].join(''));
  const recruit = card('Who you recruit', [
    setRow('Niche', setInput('pNiche', `${dis} value="${esc(p.niche || '')}" placeholder="youth baseball training"`)),
    setRow('Audience', setInput('pAudience', `${dis} value="${esc(p.audience_notes || '')}" placeholder="Who the ideal creator speaks to"`)),
    setRow('Countries', setInput('pGeo', `${dis} value="${esc((p.geographies || []).join(', '))}" placeholder="US, CA"`)),
    setRow('Platforms', `<div class="af-chips-tog">${plats.map((x) => `<button type="button" class="af-chip-tog pPlat${(p.platforms || []).includes(x) ? ' is-on' : ''}" data-plat="${x}" aria-pressed="${(p.platforms || []).includes(x)}" ${dis}>${esc(PLATFORM_NAMES[x] || x)}</button>`).join('')}</div>`),
  ].join(''));
  // Automatic searches are set per company on Billing, not per program
  // (Blake 2026-11-25: "in setup -- instruct/ link to billing ... for auto
  // discovery search etc."). Setup says where, rather than repeating them.
  const auto = isNew ? '' : card('Automatic searches', `<p class="af-muted">Nightly Find on your customers, nightly Discovery of new creators and the monthly spending limit are set once for the whole company, in Workspace Settings under Billing. Everything Affiliate Studio does is one line on your bill there.</p>
    <div class="af-row"><a class="bcn-btn bcn-btn--primary" href="../billing.html#studioCard">Open Billing settings</a></div>`);
  // The message to creators is prepped on Comms now (Blake, 2026-11-17).
  const message = '';
  // The agreement: written terms, a PDF the brand uploads (20261119010000),
  // or both. Affiliates sign whichever is here; changing either is a new version.
  const fileRow = !hasTermsFile() || isNew ? '' : p.terms_file_path
    ? `<div class="af-terms-file"><span class="af-terms-file-icon">PDF</span><span class="af-terms-file-name">${esc(p.terms_file_name || 'Agreement')}</span>${btn('Open', 'terms-file-open')}${dis ? '' : btn('Remove', 'terms-file-remove', {}, 'surface', { confirm: true })}</div>`
    : (dis ? '' : `<div class="af-terms-file af-terms-file--empty"><input class="bcn-field" type="file" id="pTermsFile" accept="application/pdf,.pdf" aria-label="Agreement PDF" />${btn('Upload agreement', 'terms-file-upload', {}, 'primary')}</div><p class="af-muted">Optional. A PDF of your partnership agreement, up to 10 MB. Affiliates open it and sign before they join.</p>`);
  const terms = card(`Terms${p.terms_version ? ` · v${p.terms_version}` : ''}`,
    `${fileRow}<textarea class="bcn-field af-set-input" id="pTerms" rows="8" ${dis} placeholder="${p.terms_file_path ? 'Anything to add to the agreement (optional)' : 'Commission, crediting, refunds, payouts, rules'}">${esc(p.terms_markdown || '')}</textarea>`);
  const codes = card('Codes', [
    setRow('Codes start', setInput('pStart', `${dis} type="date" value="${esc(p.default_code_starts_on || '')}"`)),
    setRow('Codes end', setInput('pEnd', `${dis} type="date" value="${esc(p.default_code_ends_on || '')}"`)),
    setSub('Advanced'),
    setRow('Grace after a code ends', `<div class="af-set-unit">${setInput('pGrace', `${dis} type="number" min="0" max="365" value="${esc(p.attribution_window_days ?? 0)}"`)}<span>days</span></div>`),
    setRow('Two codes on one order', seg('pPrec', [['first_affiliate_code', 'Credit one'], ['single_code_only', 'Credit none']], p.code_precedence ?? 'first_affiliate_code', dis)),
    // Pay on links (Blake 2026-12-04: "we feel we may have not gotten the
    // order without the affiliate link"). Off until a brand turns it on, and
    // the window and the two-rep rule only matter once it is on.
    hasLinkCredit() ? setSub('Pay on links') : '',
    hasLinkCredit() ? `<p class="af-muted">Credit a rep when their link brought the customer and no code was used. SILO reads the order's own journey and only credits a visit that names one of this program's codes or links. Turning this off later stops new credit; orders already credited keep it, and so does a commission already paid out when you change these rules.</p>` : '',
    hasLinkCredit() ? setRow('Pay on links', seg('pLinkCredit', [['no', 'Off'], ['yes', 'On']], p.credit_link_visits ? 'yes' : 'no', dis)) : '',
    hasLinkCredit() ? setRow('Credit a link visit within', `<div class="af-set-unit">${setInput('pLinkWindow', `${dis} type="number" min="1" max="365" value="${esc(p.link_credit_window_days ?? 30)}"`)}<span>days</span></div>`) : '',
    hasLinkCredit() ? setRow('Two reps on one order', seg('pLinkTie', [['last_touch', 'Latest link'], ['first_touch', 'First link'], ['refuse', 'Credit none']], p.link_credit_tie ?? 'last_touch', dis)) : '',
  ].join(''));
  // Who can run Studio and how each part works are on Records (Blake,
  // 2026-11-17: "so many boxes"); Setup is the program's own settings.
  const access = '';
  const create = isNew && MANAGE ? `<div class="af-settings-save">${btn('Create program', 'save-program', {}, 'primary')}${S.programs.length ? btn('Cancel', 'cancel-new', {}, 'surface') : ''}</div>` : '';
  const saved = !isNew && MANAGE ? '<span class="af-set-saved" id="setSaved" aria-live="polite"></span>' : '';
  $('programBody').innerHTML = `<div class="af-settings">${saved}
    <div class="af-settings-col">${program}${storesCard(p, dis)}${linksCard(p, dis)}${pay}${seeding}${codes}${blocksCard(p)}${create}</div>
    <div class="af-settings-col">${joins}${emailsCard(p)}${recruit}${auto}${message}${terms}${access}</div></div>`;
  syncCommissionFields();
}

// ── Emails ─────────────────────────────────────────────────────────────────
// Every email SILO sends affiliates, in the company's own words where it wrote
// some (20261215210000). SILO's words come from affiliate-invite, which also
// renders the preview, so the page never holds a second copy of them.
const copyRow = (kind, programId) => (S.d?.emailCopy || []).find((r) => r.kind === kind && (r.program_id || null) === (programId || null)) || null;
const copyOn = (kind, programId) => ((programId && copyRow(kind, programId)) || copyRow(kind, null))?.enabled !== false;
async function ensureCopyDefs() {
  if (S.copyDefs !== undefined) return;
  S.copyDefs = 'loading';
  try { S.copyDefs = (await invoke('affiliate-invite', { action: 'copy_defaults' })).kinds || []; }
  catch (e) { S.copyDefs = { error: e.message || String(e) }; }
  // Only the Emails card waits on this reply, so only it is redrawn: a whole
  // Settings redraw replaced the field being typed in, and its edit then never
  // fired the change that saves it.
  const box = $('afEmails');
  if (box && S.tab === 'program' && !S.creating) box.outerHTML = emailsCard(prog() || {});
}
function emailsCard(p) {
  if (!Array.isArray(S.d?.emailCopy) || !p?.id) return '';
  const defs = S.copyDefs;
  if (!Array.isArray(defs)) {
    if (defs === undefined) setTimeout(ensureCopyDefs, 0);
    return `<div id="afEmails">${card('Emails', `<p class="af-muted">${defs?.error ? esc(defs.error) : 'Loading…'}</p>`)}</div>`;
  }
  const edited = defs.filter((d) => copyRow(d.kind, p.id) || copyRow(d.kind, null)).length;
  return `<div id="afEmails">` + card('Emails', `<div id="emailsList">${table([
    { left: true, h: 'Email', f: (d) => esc(d.name) },
    { left: true, h: 'Words', f: (d) => (copyRow(d.kind, p.id) ? pill('This program', 'accent') : copyRow(d.kind, null) ? pill('All programs', 'accent') : '<span class="af-muted">SILO</span>') },
    { left: true, h: 'Sends', f: (d) => (d.required ? '<span class="af-muted">Always</span>' : copyOn(d.kind, p.id) ? pill('On', 'pos') : pill('Off')) },
    { h: '', f: (d) => (MANAGE ? `<div class="af-rowacts">${btn('Edit', 'copy-edit', { k: d.kind }, 'ghost')}</div>` : '') },
  ], defs, '')}</div>`, edited ? `${num(edited)} edited` : '') + '</div>';
}
function copyEditBody(d, p) {
  const scope = S.copyScope === 'all' ? 'all' : 'program';
  const pid = scope === 'program' ? p.id : null;
  const mine = copyRow(d.kind, pid);
  const co = copyRow(d.kind, null);
  const v = (f, def) => mine?.[f] ?? (pid ? co?.[f] : null) ?? def ?? '';
  const on = mine ? mine.enabled !== false : copyOn(d.kind, pid);
  return `<div class="af-copy">
    <div class="af-copy-form">
      ${field('Applies to', seg('cpScope', [['program', p.name || 'This program'], ['all', 'All programs']], scope, ''))}
      ${field('Subject', input('cpSubject', `maxlength="300" value="${esc(v('subject', d.subject))}"`))}
      ${field('Heading', input('cpHeading', `maxlength="300" value="${esc(v('heading', d.heading))}"`))}
      ${field('Message', `<textarea class="bcn-field" id="cpBody" rows="7" maxlength="5000">${esc(v('body', d.body))}</textarea>`)}
      <div class="af-set-tags">${d.tags.map((t) => `<button type="button" class="af-chip-tog" data-act="copy-tag" data-t="{${esc(t)}}">{${esc(t)}}</button>`).join('')}</div>
      ${d.cta ? field('Button', input('cpCta', `maxlength="60" value="${esc(v('cta_label', d.cta))}"`)) : ''}
      ${d.required ? '' : field('Send this email', seg('cpOn', [['1', 'On'], ['0', 'Off']], on ? '1' : '0', ''))}
      <div class="af-row" style="margin-top:10px;">${btn('Save', 'copy-save', {}, 'primary', { busy: 'Saving…' })}${btn('Send me a test', 'copy-test', {}, 'surface', { busy: 'Sending…' })}${mine ? btn("Use SILO's words", 'copy-reset', {}, 'ghost', { confirm: true }) : ''}</div>
    </div>
    <iframe id="cpPreview" class="af-copy-preview" sandbox="" title="Preview"></iframe>
  </div>`;
}
// What is on screen, as the row would store it: a field left as SILO's words
// is stored empty, so a later change to SILO's words still reaches it.
function copyDraft(d) {
  const keep = (id, def) => { const x = ($(id)?.value ?? '').trim(); return x && x !== String(def ?? '').trim() ? x : null; };
  return { subject: keep('cpSubject', d.subject), heading: keep('cpHeading', d.heading), body: keep('cpBody', d.body), cta_label: d.cta ? keep('cpCta', d.cta) : null };
}
let copyPreviewTimer = null; let copyPreviewGen = 0;
async function copyPreview() {
  const d = (Array.isArray(S.copyDefs) ? S.copyDefs : []).find((x) => x.kind === S.copyEdit);
  const frame = $('cpPreview');
  if (!d || !frame) return;
  const gen = ++copyPreviewGen;
  try {
    const out = await invoke('affiliate-invite', { action: 'copy_preview', kind: d.kind, program_id: S.programId, draft: copyDraft(d) });
    if (gen !== copyPreviewGen || !$('cpPreview')) return;
    $('cpPreview').srcdoc = `<p style="font:600 13px system-ui;margin:10px 12px;color:#4a545e">${esc(out.subject || '')}</p>${out.html || ''}`;
  } catch (e) {
    if (gen === copyPreviewGen && $('cpPreview')) $('cpPreview').srcdoc = `<p style="font:13px system-ui;margin:12px;color:#b42318">${esc(e.message || e)}</p>`;
  }
}

// ── Payout blocks ──────────────────────────────────────────────────────────
// Sources whose orders never pay a rep and never count as what that rep
// generated. Data, per workspace: a rule names a channel, a referring site, a
// journey source, a utm source or a marker in the landing page. Title, rows,
// actions -- what each rule has held back is the measured number from
// affiliate_payout_block_effect_v, never a count of whatever is loaded here.
const hasPayoutBlocks = () => Array.isArray(S.d?.blocks);
function blocksCard(p) {
  if (!hasPayoutBlocks() || !p?.id) return '';
  const rules = S.d.blocks || [];
  const effect = Object.fromEntries((S.d.blockEffect || []).map((x) => [x.rule_id, x]));
  const progName = (id) => (id ? (S.programs.find((x) => x.id === id)?.name || 'One program') : 'All');
  const cur = p.currency || 'USD';
  const on = rules.filter((r) => r.active);
  const held = on.reduce((n, r) => n + Number(effect[r.id]?.orders_held || 0), 0);
  const notCredited = on.reduce((n, r) => n + Number(effect[r.id]?.revenue_not_credited_cents || 0), 0);
  const reversed = on.reduce((n, r) => n + Number(effect[r.id]?.commission_reversed_cents || 0), 0);
  const suggestions = (S.d.blockSuggest || []);
  const kpis = `<div class="af-blk-kpis">${[
    ['Rules on', num(on.length)],
    ['Suggested', num(suggestions.length)],
    ['Orders held', num(held)],
    ['Commission not paid', formatMoney(reversed, cur)],
    ['Revenue not credited', formatMoney(notCredited, cur)],
  ].map(([k, v]) => `<div class="af-blk-kpi"><span>${esc(k)}</span><b class="bcn-mono">${esc(v)}</b></div>`).join('')}</div>`;
  const ruleRows = table([
    { left: true, h: 'Block', f: (r) => `<span class="af-mono">${esc(r.label || r.pattern)}</span>${r.label && r.label !== r.pattern ? `<div class="af-sub af-mono">${esc(r.pattern)}</div>` : ''}` },
    { left: true, h: 'Where', f: (r) => `${esc(BLOCK_KIND_LABEL[r.kind] || r.kind)}<div class="af-sub">${esc(blockWhere(r))}</div>` },
    { left: true, h: 'Program', f: (r) => esc(progName(r.program_id)) },
    { num: true, h: 'Held', f: (r) => `${num(effect[r.id]?.orders_held || 0)}<div class="af-sub">${esc(formatMoney(effect[r.id]?.commission_reversed_cents || 0, cur))}</div>` },
    { num: true, h: 'Approved before', f: (r) => num(effect[r.id]?.orders_paid_before_rule || 0) },
    { left: true, h: 'From', f: (r) => (r.effective_from ? fmtDate(r.effective_from) : 'Any order') },
    { h: '', f: (r) => `<div class="af-rowacts">${pill(r.active ? 'On' : 'Off', r.active ? 'pos' : '')}${MANAGE ? btn(r.active ? 'Turn off' : 'Turn on', 'block-toggle', { id: r.id }, r.active ? 'surface' : 'primary') : ''}${MANAGE ? btn('Remove', 'block-remove', { id: r.id }, 'surface', { confirm: true }) : ''}</div>` },
  ], rules, 'No rules yet.');
  // What the journeys and channels of this program's own attributed orders
  // actually show, so nobody has to know a domain to ban it. Only sources no
  // rule covers, worth most first.
  const seen = (S.d.blockCandidates || [])
    .filter((c) => !c.blocked && c.kind !== 'landing_param')
    .sort((a, b) => Number(b.base_cents || 0) - Number(a.base_cents || 0))
    .slice(0, S.blocksAll ? 50 : 8);
  const seenRows = seen.length ? table([
    { left: true, h: 'Source', f: (c) => `<span class="af-mono">${esc(c.value)}</span>` },
    { left: true, h: 'Where', f: (c) => esc(BLOCK_KIND_LABEL[c.kind] || c.kind) },
    { num: true, h: 'Orders', f: (c) => num(c.orders) },
    { num: true, h: 'Base', f: (c) => esc(formatMoney(c.base_cents, cur)) },
    { left: true, h: 'Last', f: (c) => fmtDate(c.last_order_day) },
    { h: '', f: (c) => `<div class="af-rowacts">${MANAGE ? btn('Block', 'block-add-seen', { kind: c.kind, v: c.value }, 'surface') : ''}</div>` },
  ], seen, '') : '';
  const add = MANAGE ? `<div class="af-blk-add">
    <select class="bcn-field" id="blkKind" aria-label="What to read">${BLOCK_KINDS.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select>
    ${input('blkPattern', 'placeholder="capitaloneshopping.com" aria-label="Source"')}
    <select class="bcn-field" id="blkMode" aria-label="How to match">${BLOCK_MATCH_MODES.map(([v, l]) => `<option value="${v}"${v === 'suffix' ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
    <select class="bcn-field" id="blkTouch" aria-label="Which visit"><option value="last">Last click</option><option value="any">Any touch</option></select>
    <select class="bcn-field" id="blkScope" aria-label="Which programs"><option value="">All programs</option><option value="${esc(p.id)}">${esc(p.name || 'This program')}</option></select>
    ${input('blkFrom', 'type="date" aria-label="From"')}
    ${btn('Add', 'block-add', {}, 'primary')}
  </div>` : '';
  // What SILO thinks is leaking, from the whole store's traffic rather than
  // from the orders a rule already pays on. Each row carries the measured
  // reason it is here, because a press adds a rule and a rule is money.
  const days = S.blockDays || 30;
  const sugRows = suggestions.length ? `<div class="af-blk-head"><h4>Suggested</h4><span class="af-sub">Last ${days} days</span>${MANAGE ? btn(days === 30 ? 'Last 90 days' : 'Last 30 days', 'blocks-window', { d: days === 30 ? 90 : 30 }, 'surface') : ''}</div>${table([
    { left: true, h: 'Source', f: (c) => `<span class="af-mono">${esc(c.value)}</span>${suggestionWhy(c).map((w) => `<div class="af-sub">${esc(w)}</div>`).join('')}` },
    { left: true, h: 'Where', f: (c) => esc(BLOCK_KIND_LABEL[c.kind] || c.kind) },
    { left: true, h: 'Reads like', f: (c) => pill(c.confidence === 'likely' ? 'Likely' : 'Possible', c.confidence === 'likely' ? 'neg' : 'accent') },
    { num: true, h: 'Orders', f: (c) => num(c.orders) },
    { num: true, h: 'On a code', f: (c) => num(c.orders_with_affiliate_code) },
    { h: '', f: (c) => `<div class="af-rowacts">${MANAGE ? `${btn('Add rule (off)', 'block-add-suggest', { kind: c.kind, v: c.value }, 'surface')}${btn('Not a leak', 'block-dismiss', { kind: c.kind, v: c.value }, 'surface')}` : ''}</div>` },
  ], suggestions.slice(0, S.blocksAll ? 100 : 10), '')}${suggestions.length > 10 && !S.blocksAll ? `<div class="af-row">${btn('Show all', 'blocks-all')}</div>` : ''}` : '';
  // A dismissal is never invisible: the list says what was judged and takes
  // the judgement back in one press.
  const dis2 = S.d.blockDismissals || [];
  const disRows = dis2.length ? `<div class="af-blk-head"><h4>Not a leak</h4><span class="af-sub">${num(dis2.length)}</span></div>${table([
    { left: true, h: 'Source', f: (x) => `<span class="af-mono">${esc(x.pattern)}</span>` },
    { left: true, h: 'Where', f: (x) => esc(BLOCK_KIND_LABEL[x.kind] || x.kind) },
    { left: true, h: 'Judged', f: (x) => fmtDate(x.created_at) },
    { h: '', f: (x) => `<div class="af-rowacts">${MANAGE ? btn('Suggest again', 'block-undismiss', { id: x.id }, 'surface') : ''}</div>` },
  ], dis2.slice(0, S.blocksAll ? 100 : 5), '')}` : '';
  const acts = MANAGE ? `<div class="af-row">${btn('Use SILO\u2019s coupon list', 'block-seed')}${btn('Apply now', 'block-apply', {}, 'primary')}${seen.length >= 8 && !S.blocksAll ? btn('More sources', 'blocks-all') : ''}</div>` : '';
  return card('Payout blocks', `${kpis}${ruleRows}${sugRows}${add}${seenRows}${disRows}${acts}`, '', '', '');
}

// Applying the rules is the same function the nightly run calls, over the same
// 45-day window, followed by the same accrual -- a rule that is true on screen
// and not in the ledger until tonight is the one thing this must not be. The
// numbers it reports are the function's own, never a guess.
const BLOCK_WINDOW_DAYS = 45;
async function applyBlocks(said) {
  const to = dayShift(today(), -1);              // tomorrow, as the sweep reads it
  const from = dayShift(to, BLOCK_WINDOW_DAYS);
  // Every program this person can see, so a workspace-wide rule is applied
  // everywhere rather than only where they happen to be standing.
  const ids = (companyScope() ? S.programs : [prog()]).filter(Boolean)
    .filter((x) => x.status !== 'draft').map((x) => x.id);
  let held = 0; let released = 0; let failed = 0;
  for (const id of ids) {
    const r = await db.rpc('affiliate_apply_payout_blocks', { p_program: id, p_from: from, p_to: to });
    if (r.error) { failed += 1; continue; }
    held += Number(r.data?.orders_blocked || 0);
    released += Number(r.data?.orders_released || 0);
    // The money only moves on accrual: blocking writes a known zero, accrual
    // appends the reversing delta. A failure here leaves the verdict standing
    // and is said out loud rather than swallowed.
    const a = await db.rpc('affiliate_accrue_commissions', { p_program: id, p_from: from, p_to: to });
    if (a.error) failed += 1;
  }
  await loadAllData(); render();
  const parts = [];
  if (held) parts.push(`${held} order${held === 1 ? '' : 's'} held`);
  if (released) parts.push(`${released} back to earning`);
  // A pass that did not finish is a failure, never a saved line: what it
  // would have released or held is still owed (review of #1730).
  if (failed) throw new Error(`${failed} program${failed === 1 ? '' : 's'} could not be applied${parts.length ? ` (${parts.join(', ')} so far)` : ''}. Press Apply now again.`);
  return `${said}${parts.length ? ` ${parts.join(', ')}.` : ''}`;
}

// Chips and switches on Setup, and saving as you go.
document.addEventListener('click', (ev) => {
  const s = ev.target.closest('[data-seg]');
  if (s && !s.disabled) {
    const box = s.closest('.af-seg');
    for (const b of box.querySelectorAll('[data-seg]')) { const on = b === s; b.classList.toggle('is-on', on); b.setAttribute('aria-checked', String(on)); }
    const inp = $(s.dataset.seg); if (inp) { inp.value = s.dataset.v; inp.dispatchEvent(new Event('change', { bubbles: true })); }
    syncCommissionFields();
    return;
  }
  const c = ev.target.closest('[data-plat], [data-store]');
  if (c && !c.disabled) {
    c.classList.toggle('is-on'); c.setAttribute('aria-pressed', String(c.classList.contains('is-on')));
    c.dispatchEvent(new Event('change', { bubbles: true }));
  }
});
// Autosave. Each edit is captured WHEN it happens -- the form's values and
// the program they belong to -- so a save that runs later can never read
// another program's form or land on another program. Switching programs
// saves what is pending first.
let saveTimer = null; let saving = Promise.resolve(); let pendingSave = null;
// The Your Customers filters. Every one of them is a new read, so the change
// is debounced: typing in a date field fires on each keystroke in some
// browsers, and four reads per keystroke would be four scans of the table.
let custTimer = null;
document.addEventListener('change', (ev) => {
  const id = ev.target?.id;
  if (id === 'custScanCount') { custState().scanCount = Math.max(1, Math.min(500, Math.floor(Number(ev.target.value)) || 25)); return; }
  if (id === 'custScanTerms') { custState().scanTerms = String(ev.target.value || ''); return; }
  if (!['custFrom', 'custTo', 'custMin', 'custConsent', 'custSort', 'custSocial'].includes(id)) return;
  const c = custState();
  if (id === 'custSocial') c.socialOnly = ev.target.value === 'found';
  if (id === 'custFrom') c.from = ev.target.value;
  else if (id === 'custTo') c.to = ev.target.value;
  else if (id === 'custMin') c.minOrders = ev.target.value;
  else if (id === 'custConsent') c.consent = ev.target.value;
  else if (id === 'custSort') c.sort = ev.target.value;
  c.page = 0;
  clearTimeout(custTimer);
  custTimer = setTimeout(() => loadCustomers(true), 250);
});
// Posts from affiliates: sort by newest, views or engagement.
document.addEventListener('change', (ev) => {
  if (ev.target.id !== 'contentSort') return;
  S.contentSort = ev.target.value; render();
});
// "From search" picks out one search's results on the prospect list.
document.addEventListener('change', (ev) => {
  if (ev.target.id !== 'pQuery') return;
  S.prospectQuery = ev.target.value; S.sel.clear(); S.prospectShowAll = false; render();
});
document.addEventListener('change', (ev) => {
  if (S.creating || !MANAGE || ev.target.id === 'storeUrl' || !ev.target.closest('#programBody')) return;
  clearTimeout(saveTimer);
  try { pendingSave = { id: S.programId, row: programRowFromForm() }; } catch (e) { pendingSave = null; setStatus(friendly(e), 'neg'); return; }
  saveTimer = setTimeout(flushProgramSave, 350);
});
function flushProgramSave() {
  clearTimeout(saveTimer);
  const p = pendingSave; pendingSave = null;
  if (p) saving = saving.then(() => autosaveProgram(p));
  return saving;
}
async function autosaveProgram({ id, row }) {
  const el = () => (S.programId === id ? $('setSaved') : null);
  try {
    if (el()) el().textContent = 'Saving…';
    await updateRows('affiliate_programs', { ...row, changed_by: me.id }, { id });
    // The row as the database now has it (a terms edit bumps its version),
    // without redrawing the page under the person's cursor.
    const fresh = must(await db.from('affiliate_programs').select('*').eq('company_entity_id', CO).eq('id', id).maybeSingle());
    if (fresh) S.programs = S.programs.map((x) => (x.id === fresh.id ? fresh : x));
    // The application link follows Joining and the link name at once.
    const ctl = fresh && S.programId === id ? document.querySelector('#rowApply .af-set-ctl') : null;
    if (ctl) ctl.innerHTML = applyLinkCtl({ ...fresh, ...row });
    // ...and so does the one switch that only means anything on a program
    // taking applications.
    const aa = fresh && S.programId === id ? $('rowAutoApproveWrap') : null;
    if (aa) aa.hidden = (({ ...fresh, ...row }).intake_mode ?? 'invite_only') !== 'open';
    if (el()) el().textContent = 'Saved';
  } catch (e) {
    if (el()) el().textContent = '';
    setStatus(friendly(e), 'neg');
  }
}

async function renderManagers() {
  const el = $('managersCard'); if (!el) return;
  // program_id arrives with 20261121210000; until it is applied the column is
  // not there, so a failed read falls back to the grant list without it and
  // every grant reads as "All programs", which is what it is.
  let rows = [];
  let scoped = true;
  const full = await db.from('affiliate_program_managers').select('id, user_id, created_at, program_id').eq('company_entity_id', CO);
  if (full.error) {
    scoped = false;
    rows = (await db.from('affiliate_program_managers').select('id, user_id, created_at').eq('company_entity_id', CO)).data || [];
  } else { rows = full.data || []; }
  const name = (id) => { const u = S.profiles.find((x) => x.id === id); return esc(u?.name || u?.email || id); };
  const progLabel = (id) => esc(S.programs.find((x) => x.id === id)?.name || 'one program');
  // A grant that names no program is every program, which is what every grant
  // made before 2026-11-21 is.
  const covers = (r) => (r.program_id ? `${progLabel(r.program_id)} only` : 'All programs');
  const mgrRow = (r) => `<article class="af-item af-item--compact" role="listitem"><div class="af-item-body"><div class="af-item-head">${name(r.user_id)} ${pill(covers(r), r.program_id ? '' : 'accent')}</div><div class="af-muted">Since ${fmtDate(r.created_at)}</div></div><div class="af-item-foot">${btn('Remove', 'remove-manager', { id: r.id }, 'surface', { confirm: true })}</div></article>`;
  el.innerHTML = card('Who can run Affiliate Studio', `${itemList(rows, mgrRow, 'Only owners and executives so far.')}
    <div class="af-row" style="margin-top:8px;">${field('Grant access to', `<select class="bcn-field" id="mgrUser"><option value="">—</option>${S.profiles.map((u) => `<option value="${u.id}">${esc(u.name || u.email)}</option>`).join('')}</select>`)}${
      scoped ? field('For', `<select class="bcn-field" id="mgrProgram"><option value="">All programs</option>${S.programs.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>`) : ''
    }${btn('Grant', 'add-manager', {}, 'primary')}</div>
    <p class="af-muted">Someone granted one program sees and changes only that program. Granted all, they work across every one, which is how every grant before today was made.</p>`);
}

// The link name is made URL-safe as typed ("Testing-2" -> "testing-2"), so
// a capital letter or a space never blocks the save (Blake 2026-11-18).
function tidySlug() {
  const el = $('pSlug'); const typed = el?.value.trim() || '';
  const slug = slugify(typed || val('pName'));
  if (el && typed && slug && typed !== slug) el.value = slug;
  return slug;
}
function readProgramForm() {
  return validateProgram({
    name: val('pName'), slug: tidySlug(), status: val('pStatus'), owner_user_id: val('pOwner'),
    niche: val('pNiche'), audience_notes: val('pAudience'), geographies: val('pGeo'),
    platforms: [...document.querySelectorAll('.pPlat.is-on')].map((x) => x.dataset.plat),
    intake_mode: val('pIntake'), commission_kind: val('pKind'), commission_percent: val('pPct'), commission_fixed: val('pFixed'),
    currency: val('pCur'), default_code_starts_on: val('pStart'), default_code_ends_on: val('pEnd'),
    attribution_window_days: val('pGrace'), code_precedence: val('pPrec'), refund_hold_days: val('pHold'),
    ...($('pPayMethod') ? { payout_method: val('pPayMethod') } : {}),
    ...($('pLinkCredit') ? { credit_link_visits: val('pLinkCredit'), link_credit_window_days: val('pLinkWindow'), link_credit_tie: val('pLinkTie') } : {}),
    ...(hasAutoCode() ? { default_discount_percent: val('pAutoPct') } : {}),
    ...($('pAutoApprove') ? { auto_approve_applications: val('pAutoApprove') } : {}),
    ...($('programBody')?.querySelector('.pStore') ? { shop_domains: [...document.querySelectorAll('.pStore')].map((x) => ({ d: x.dataset.store, on: x.classList.contains('is-on') })) } : {}),
    ...($('pBonus') ? { content_bonus: val('pBonus') } : {}),
    payout_minimum: val('pMin'), discovery_max_cost_usd: S.creating ? '' : (prog()?.discovery_max_cost_usd ?? ''), terms_markdown: $('pTerms').value,
    has_terms_file: !S.creating && !!prog()?.terms_file_path,
  });
}

// ── Prospects ────────────────────────────────────────────────────────────
// The Discovery filters. Applications wait on Outreach > Inbound (Blake,
// 2026-11-17), not under To review.
// Archive holds Not a fit and Do not contact (Blake 2026-11-25), so the
// working filters only grow with open work. Somebody who signed up is an
// affiliate now and lives on Affiliates, not anywhere in Discovery.
const PROSPECT_GROUPS = { new: ['new', 'qualified'], approved: ['approved', 'invited'], archive: ['rejected', 'suppressed'], all: ['new', 'qualified', 'approved', 'invited', 'rejected', 'suppressed'] };
const PROSPECT_OPEN = ['new', 'qualified', 'approved', 'invited'];
const prospectInGroup = (x, g) => (!PROSPECT_GROUPS[g] || PROSPECT_GROUPS[g].includes(x.status)) && !(g === 'new' && x.source === 'applied');
// "Recently found" is not a status: it is everybody who arrived since this
// person last had the list open, whatever state they are in now.
const PROSPECT_RECENT = 'recent';
// A bulk press on people becomes their program rows: each row in the filter
// on screen, or every row for Do not contact (which is company-wide anyway).
function pickedProspectRows(s) {
  const ids = [];
  for (const id of S.sel) {
    const g = S.viewPeople?.[id];
    if (!g) { ids.push(id); continue; }
    for (const x of g.rows) if (s === 'suppressed' || prospectInGroup(x, S.prospectFilter || 'new')) ids.push(x.id);
  }
  return [...new Set(ids)];
}
// Every action a creator row offers, in the order they are used. The row
// shows the first; More shows them all.
function prospectActions(x, opts = {}) {
  const d = S.d;
  if (!MANAGE || !d) return [];
  // On a table row the first action is drawn flat: twelve filled buttons down
  // one column shout louder than the data (Blake 2026-12-04). In a dialog, where
  // there is one person and one decision, it stays the primary.
  const lead = opts.flat ? 'surface' : 'primary';
  const live = new Set(d.drafts.filter((y) => ['draft', 'approved', 'exported'].includes(y.state)).map((y) => y.prospect_id));
  const contacted = new Set(d.drafts.filter((y) => y.state === 'sent').map((y) => y.prospect_id));
  const b = [];
  // The step that moves this person along comes first, because the row shows
  // the first button and More holds the rest: for somebody already
  // shortlisted that is the message or the invite, never "Not a fit".
  if (['new', 'qualified', 'rejected'].includes(x.status)) b.push(btn('Reach out', 'prospect-status', { id: x.id, s: 'approved' }, lead));
  if (x.status === 'approved' && !live.has(x.id)) b.push(btn('Write their message', 'draft-create', { id: x.id }));
  if (['approved', 'invited'].includes(x.status) && x.contact_email) b.push(INVITE_SOURCES.has(x.source) ? btn(x.status === 'invited' ? 'Resend invite' : 'Send invite', 'invite-send', { id: x.id }) : btn('Signup link', 'signup-link', { id: x.id }));
  if (['new', 'qualified', 'approved'].includes(x.status) && !live.has(x.id) && !contacted.has(x.id)) b.push(btn('Mark contacted', 'prospect-contacted', { id: x.id }));
  if (['new', 'qualified', 'approved'].includes(x.status)) b.push(btn('Not a fit', 'prospect-status', { id: x.id, s: 'rejected' }));
  if (x.status === 'rejected') b.push(prospectPill('rejected'));
  if (!['suppressed', 'signed_up', 'rejected'].includes(x.status)) b.push(btn('Do not contact', 'prospect-suppress', { id: x.id }, 'surface', { confirm: true }));
  if (x.status !== 'suppressed') b.push(btn('Edit', 'prospect-edit', { id: x.id }, 'ghost'));
  return b;
}
function renderProspects() {
  const d = S.d;
  // Where Find creators and Add creators save (see findProgram).
  const fp = findProgram();
  // Creators that arrived since this person last had Discovery open. The
  // stamp is read once per page load and re-marked while they look, so the
  // badge survives the visit and is gone on the next one.
  if (S.discoSince === undefined) S.discoSince = discoverySeen();
  // Only a real look counts: Records draws this list into a hidden panel.
  if (S.tab === 'people' && S.peopleSub === 'discovery') markDiscoverySeen();
  const since = S.discoSince;
  const isNewRow = (x) => prospectIsNew(x, since);
  let filter = S.prospectFilter || 'new';
  // Everybody found, in any program, once each (Blake 2026-11-24: "Discovery
  // should show all discovered no matter the program"). A card is in a
  // filter when any of their programs has them there.
  // One filter row (Blake 2026-11-25: "better filtering and sorting"):
  // platform, program, has an email, follower floor. The status chips below
  // count what these leave.
  const F = (S.dFilt ||= { plat: '', prog: '', email: false, minF: 0 });
  const allPeople = dropClosedRows(groupPeople(d.prospects, d.suppressions), S.programs.filter((y) => y.status === 'closed').map((y) => y.id));
  // Found while nobody was looking: its own chip, first, and only while
  // there is something behind it. Nothing new leaves no chip, so the view
  // falls back rather than showing an empty list with no way out.
  const newCount = newFoundCount(allPeople, since);
  if (filter === PROSPECT_RECENT && !newCount) filter = 'new';
  const followersOf = (g) => Math.max(0, ...g.rows.map((x) => Number(followersFrom(x.evidence)?.count) || 0));
  const engagementOf = (g) => { const r = g.rows.map((x) => creatorStats(x.evidence)?.rate).filter((v) => v != null); return r.length ? Math.max(...r) : null; };
  const emailOf = (g) => g.rows.map((x) => x.contact_email).find(Boolean) || '';
  const plats = [...new Set(allPeople.flatMap((g) => g.rows.map((x) => x.platform)).filter(Boolean))].sort();
  if (F.plat && !plats.includes(F.plat)) F.plat = '';
  if (F.prog && !openPrograms().some((y) => y.id === F.prog)) F.prog = '';
  const people = allPeople.filter((g) => (!F.plat || g.rows.some((x) => x.platform === F.plat))
    && (!F.prog || g.programIds.includes(F.prog))
    && (!F.email || !!emailOf(g))
    && (!F.minF || followersOf(g) >= F.minF));
  // A person is archived only when none of their programs still has them in
  // open work; Do not contact archives the whole person, company-wide.
  const inGroup = (g, f) => {
    // Recently found cuts across the statuses: it is when they arrived.
    if (f === PROSPECT_RECENT) return g.rows.some(isNewRow);
    if (g.suppressed) return f === 'archive' || f === 'all';
    if (f === 'archive') return g.rows.some((x) => prospectInGroup(x, f)) && !g.rows.some((x) => PROSPECT_OPEN.includes(x.status));
    return g.rows.some((x) => prospectInGroup(x, f));
  };
  // The search a prospect came from, so one search's results can be picked out.
  const fromQuery = (x) => String(x.evidence?.last_seen_query || x.evidence?.query || '').trim();
  const queries = [...new Set(people.filter((g) => inGroup(g, filter)).flatMap((g) => g.rows.map(fromQuery)).filter(Boolean))].slice(0, 30);
  if (S.prospectQuery && !queries.includes(S.prospectQuery)) S.prospectQuery = '';
  // A person pressed this visit stays where they were, showing their new
  // status, until the filter or the tab changes (Blake 2026-12-16: no hopping
  // from queue to queue to see what a press did).
  const keptHere = (g) => g.rows.some((x) => S.dKept?.has(x.id));
  const list = people.filter((g) => (inGroup(g, filter) || keptHere(g)) && (!S.prospectQuery || g.rows.some((x) => fromQuery(x) === S.prospectQuery)));
  // Sort by a column header; numbers start biggest first, words A to Z.
  const SORT = {
    creator: (g) => String(g.x.display_name || g.x.handle || '').toLowerCase(),
    followers: followersOf,
    engagement: (g) => engagementOf(g) ?? -1,
    email: (g) => emailOf(g).toLowerCase() || '\uffff',
    status: (g) => String(g.suppressed ? 'suppressed' : g.x.status || ''),
    program: (g) => g.rows.map((x) => progName(x.program_id)).join(', ').toLowerCase(),
  };
  const ds = S.dSort;
  if (ds && SORT[ds.k]) {
    const key = SORT[ds.k];
    list.sort((a, b) => { const x = key(a); const y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * ds.dir; });
  }
  // Bulk selection is by person, held as the id of the row on their card.
  const inView = new Set(list.map((g) => g.x.id));
  for (const id of [...S.sel]) if (!inView.has(id)) S.sel.delete(id);
  S.viewIds = list.map((g) => g.x.id);
  S.viewPeople = Object.fromEntries(list.map((g) => [g.x.id, g]));
  // One row per person (Blake 2026-11-24, his sheet: Creator, Followers,
  // Email, Status, Program, More): the programs they are in are a column, not
  // a line each, and adding them to another program is one menu on the row.
  // Two buttons on the row, the rest behind More (Blake 2026-11-20: "there is
  // a lot there"). More opens the same buttons in the centre pop-up, so
  // nothing is lost and nothing folds out over the list.
  // Somebody in several programs has a row in each, with its own status. The
  // row shown is the one that puts them in this filter (Shortlisted shows
  // their shortlisted program), and More lists every program's own buttons.
  const shownRow = (g) => g.rows.find((x) => prospectInGroup(x, filter)) || g.x;
  // One button on the row -- the next thing to do with this person -- and a
  // menu holding every other one (Blake 2026-11-25: "all the functions, not
  // all the noise"). Nothing is dropped: More opens the same buttons, plus
  // the other programs they can be added to.
  const rowActions = (x, g) => {
    if (!MANAGE) return '';
    const b = prospectActions(x, { flat: true });
    const many = (g?.rows.length || 1) > 1;
    if (!b.length && !many) return '';
    const shown = b.slice(0, 1);
    if (b.length > 1 || many || addTo(g)) shown.push(btn('···', 'prospect-more', { id: x.id }, 'ghost', { title: `More for ${x.display_name || x.handle || 'this creator'}`, cls: 'af-more-btn' }));
    return `<div class="af-rowacts">${shown.join('')}</div>`;
  };
  const addTo = addToSelect;
  // "Add to program…" moved off the row and into More (Blake 2026-11-25): it
  // is still one menu per person, just not one open on every row.
  const actions = (g) => (g.suppressed ? '' : rowActions(shownRow(g), g));
  // An application not yet decided reads "applied", the ladder's second step.
const headPill = (g) => { const r = shownRow(g); return prospectPill(g.suppressed ? 'suppressed' : r.source === 'applied' && ['new', 'qualified'].includes(r.status) ? 'applied' : r.status); };
  const programsOf = (g) => [...new Set(g.rows.map((x) => progName(x.program_id)))].filter(Boolean).join(', ');
  const who = (x) => {
    const link = x.profile_url ? ext(x.profile_url, x.display_name || x.handle || x.profile_url) : esc(x.display_name || x.handle);
    return `${link}<div class="af-muted">${esc(x.platform)}${x.handle ? ` · ${esc(x.handle)}` : ''}</div>${x.contact_email ? `<div class="af-muted">${esc(x.contact_email)}</div>` : ''}`;
  };
  const sourceLine = (x) => { const e = x.evidence || {}; return `${esc(sourceLabel(x.source))}${e.query ? ` · “${esc(e.query)}”` : ''}${e.found_via ? ` · found via ${esc(String(e.found_via).slice(0, 120))}` : ''} · ${fmtDate(x.collected_at)}${x.source_url ? ` · ${ext(x.source_url, 'source')}` : ''}`; };
  const provenance = (x) => {
    const e = x.evidence || {};
    return `<div class="af-evidence">${e.title ? `<strong>${esc(e.title)}</strong><br>` : ''}${esc(e.snippet || e.note || e.pitch || '')}</div>
      <div class="af-muted">${sourceLine(x)}</div>`;
  };
  const contact = (x) => (x.contact_email
    ? `${esc(x.contact_email)}${x.contact_source_url ? `<div class="af-muted">${ext(x.contact_source_url, 'where it was stated')}</div>` : '<div class="af-muted">entered by a person</div>'}`
    : '<span class="af-muted">not found</span>');
  const followers = (x) => {
    const f = followersFrom(x.evidence);
    if (!f) return '<span class="af-muted">—</span>';
    const where = f.source_url ? `${ext(f.source_url, f.kind === 'youtube' ? 'YouTube' : f.kind === 'profile' ? 'on their profile' : f.kind === 'other_page' ? 'from another page' : 'where it was stated')}${f.as_of ? ` · ${fmtDate(f.as_of)}` : ''}` : (x.source === 'csv_import' ? 'from your list' : '');
    return `${num(f.count)}${where ? `<div class="af-muted">${where}</div>` : ''}`;
  };
  // The search this tab speaks for: the run being watched, else the most
  // recent AI search of the program Find saves into. A finished run keeps
  // its line on the page, so the answer does not vanish with a message.
  // Any run that looked for creators -- an AI search, a nightly one, an
  // older provider search -- but never a CSV import, which found nothing.
  const aiRuns = d.runs.filter((r) => r.provider !== 'import' && (!fp || r.program_id === fp.id));
  const liveRun = (S.watching ? d.runs.find((r) => r.id === S.watching) : null) || aiRuns[0] || null;
  const phase = researchPhase(liveRun);
  // A run just started is watched before its row has been read back, and
  // that is still a search in progress.
  const researching = phase?.state === 'running' || (!!S.watching && !d.runs.some((r) => r.id === S.watching));
  // "Approved" read as a decision about the person; at this point it only
  // means they are lined up for outreach (Blake 2026-11-20).
  const filters = [...(newCount ? [[PROSPECT_RECENT, 'Recently found']] : []), ['new', 'Found'], ['approved', 'Reaching out'], ['archive', 'Archive'], ['all', 'All']];
  const runs = d.runs.slice(0, 10);
  const prospectCard = (g) => {
    const x = g.x;
    const f = followersFrom(x.evidence);
    const followersVal = f ? num(f.count) : '—';
    const st = creatorStats(x.evidence);
    const pct = st?.rate != null ? `${(st.rate * 100).toFixed(1)}%` : '—';
    const facts = st ? [
      st.avgViews != null ? `${num(st.avgViews)} avg views` : '',
      st.topics.length ? esc(st.topics.join(', ')) : '',
      st.brands.length ? `Links: ${esc(st.brands.join(', '))}` : '',
      st.sponsored ? `${num(st.sponsored)} of ${num(st.sample)} recent videos sponsored` : '',
      st.others.length ? st.others.map((o) => ext(o.profile_url, o.platform)).join(' · ') : '',
    ].filter(Boolean) : [];
    const title = x.profile_url ? ext(x.profile_url, x.display_name || x.handle || 'Creator') : esc(x.display_name || x.handle || 'Creator');
    const sub = `${x.platform || 'creator'}${x.handle ? ` · ${x.handle}` : ''}`;
    const meta = x.contact_email ? esc(x.contact_email) : 'No public email yet';
    return `<article class="af-item af-item--tile af-item--catalog${S.sel.has(x.id) ? ' is-selected' : ''}" role="listitem">
      <header class="af-catalog-head">
        ${MANAGE ? `<input type="checkbox" class="af-pick" data-act="prospect-pick" data-id="${esc(x.id)}" aria-label="Select ${esc(x.display_name || x.handle || 'creator')}"${S.sel.has(x.id) ? ' checked' : ''} />` : ''}
        <div class="af-catalog-thumb">${photoAvatar({ name: x.display_name, email: x.contact_email }, prospectPhotoUrl(x.evidence))}</div>
        <div class="af-catalog-title">
          <div class="af-catalog-name">${title}</div>
          <div class="af-catalog-sub">${esc(sub)}</div>
          <div class="af-catalog-meta">${meta}</div>
        </div>
        ${g.rows.some(isNewRow) ? pill('New', 'accent') : ''}${headPill(g)}${customerPill(x)}
      </header>
      <p class="af-catalog-summary-p">${esc(evidenceSummary(x, 120))}</p>
      <div class="af-kv-line"><span class="bcn-num">${followersVal}</span> followers · <span class="bcn-num">${pct}</span> engagement</div>
      ${facts.length ? `<div class="af-muted af-catalog-facts">${facts.join(' · ')}</div>` : ''}
      <div class="af-muted">${sourceLine(x)}</div>
      ${openPrograms().length > 1 ? `<div class="af-kv-line"><span class="af-muted">Program</span> ${esc(programsOf(g))}</div>` : ''}
      <footer class="af-item-foot af-catalog-foot">${actions(g)}</footer>
    </article>`;
  };
  const capped = S.prospectShowAll ? list : list.slice(0, PROSPECT_LIST_CAP);
  const seg = (label, key, opts) => `<div class="af-dfilter"><span class="af-muted">${esc(label)}</span><div class="af-seg" role="radiogroup" aria-label="${esc(label)}">${opts.map(([v, txt]) => `<button type="button" class="af-seg-btn${String(F[key]) === String(v) ? ' is-on' : ''}" role="radio" aria-checked="${String(F[key]) === String(v)}" data-act="d-filter" data-key="${key}" data-v="${esc(String(v))}">${esc(txt)}</button>`).join('')}</div></div>`;
  const anyFilter = F.plat || F.prog || F.email || F.minF;
  const dFilterRow = `<div class="af-dfilters">${[
    plats.length > 1 ? seg('Platform', 'plat', [['', 'All'], ...plats.map((x) => [x, PLATFORM_NAMES[x] || x])]) : '',
    openPrograms().length > 1 ? seg('Program', 'prog', [['', 'All'], ...openPrograms().map((y) => [y.id, y.name])]) : '',
    seg('Email', 'email', [[false, 'Any'], [true, 'Has email']]),
    seg('Followers', 'minF', [[0, 'Any'], [1000, '1k+'], [10000, '10k+'], [100000, '100k+']]),
    anyFilter ? btn('Clear filters', 'd-filter-clear', {}, 'ghost') : '',
  ].join('')}</div>`;
  const dSortSpec = { act: 'd-sort', k: S.dSort?.k || '', dir: S.dSort?.dir || -1 };
  const listFoot = list.length > PROSPECT_LIST_CAP
    ? (S.prospectShowAll
      ? `<div class="af-list-foot">${btn(`Show first ${PROSPECT_LIST_CAP}`, 'prospect-show-fewer')}</div>`
      : `<div class="af-list-foot">${btn(`Show all ${list.length}`, 'prospect-show-all')}</div>`)
    : '';
  // Find is a button on the control row; its two fields open under it. They
  // open by themselves while a search is running and when there is nobody on
  // the list yet, so the empty page still shows what to do.
  // While a search runs: a module that cannot be mistaken for a dead page --
  // a heading, a bar that moves, seconds that tick, and what it is doing.
  // The bar is deliberately indeterminate: the run writes its counts only at
  // the end, so a percentage here would be invented.
  const findStarted = phase?.startedMs || Date.now();
  const findLive = researching
    ? `<div class="af-hunt-live af-find-live" id="dFindLive" role="status" aria-live="polite">
        <div class="af-hunt-head"><strong>Finding creators…</strong><span class="af-mono"><span id="dFindElapsed" data-started="${esc(String(findStarted))}">${esc(fmtElapsed(Date.now() - findStarted))}</span> so far · usually 2–4 minutes</span></div>
        <div class="af-pay-meter af-wait-meter"><i></i></div>
        <div class="af-muted af-hunt-recent">Searching the web${liveRun?.query ? ` for ${esc(liveRun.query)}` : ''}.</div>
      </div>`
    : '';
  // Not running: the last search still says how it ended, good or bad.
  const findDone = !researching && liveRun
    ? `<div class="af-row af-find-last"><span class="af-mono${phase.state === 'error' || phase.state === 'stopped' ? ' af-find-bad' : ''}">${esc(discoveryRunLine(liveRun))}</span></div>`
    : '';
  const canFind = !!(MANAGE && fp);
  const findOpen = canFind && (researching || !people.length || (S.dFindOpen === undefined ? false : !!S.dFindOpen));
  const findRow = findOpen
    ? `<div class="af-panelette af-find-inline">${field('Find more like…', input('rsFocus', `maxlength="500" value="${esc(S.findFocus || '')}" placeholder="${esc(fp.niche ? `e.g. ${fp.niche} creators on TikTok` : 'e.g. youth baseball coaches with drill videos')}"`))}${field('How many', input('rsCount', `type="number" min="5" max="50" value="${esc(String(S.findCount || 25))}" style="max-width:5.5rem"`))}${btn(researching ? 'Finding…' : 'Find', 'research-run', { pg: fp.id }, 'primary', { disabled: researching })}</div>`
    : '';
  // One control row (Blake 2026-11-25): what you are looking at on the left,
  // Filter and the view on the right. The four filter rows that used to sit
  // above the table are the same controls, in a panel that opens under it --
  // and it opens by itself whenever a filter is on, so nothing filters the
  // list invisibly.
  // Editing a creator, adding creators and the code/link forms all open in
  // the middle of the screen now (Blake 2026-11-20); see dialogSpec().
  const allPicked = !!list.length && list.every((g) => S.sel.has(g.x.id));
  const filtCount = [F.plat, F.prog, F.email, F.minF].filter(Boolean).length;
  // Open by itself the first time a filter is on, so nothing narrows the list
  // invisibly; after that the button decides, and the count on it says how
  // many filters are set even when it is shut.
  const filtOpen = S.dFiltOpen === undefined ? !!anyFilter : !!S.dFiltOpen;
  const statusSeg = `<div class="af-seg" role="radiogroup" aria-label="Which creators">${filters.map(([f, label]) => `<button type="button" class="af-seg-btn${f === filter ? ' is-on' : ''}" role="radio" aria-checked="${f === filter}" data-act="prospect-filter" data-f="${f}">${esc(label)} <span class="af-mono">${people.filter((g) => inGroup(g, f)).length}</span></button>`).join('')}</div>`;
  // Tiles have no header row to hold the select-all box, so it rides in the
  // control row there.
  const tileSelectAll = MANAGE && S.view !== 'list' && list.length
    ? btn(allPicked ? 'Clear selection' : `Select all ${list.length}`, allPicked ? 'prospect-select-none' : 'prospect-select-all')
    : '';
  const ctlRow = `<div class="af-ctl">${statusSeg}<span class="af-ctl-gap"></span>${tileSelectAll}${
    btn(filtCount ? `Filter · ${filtCount}` : 'Filter', 'd-filter-open', {}, filtOpen ? 'primary' : 'surface')}${viewToggle()}${
    canFind ? `${btn('Add creators', 'add-creators', { pg: fp.id })}${btn(researching ? 'Finding…' : 'Find creators', 'd-find-open', {}, 'primary')}` : ''}</div>${
    findRow}${filtOpen ? `<div class="af-panelette">${dFilterRow}</div>` : ''}`;
  // The program a row is in is worth a column only when the rows differ; one
  // program repeated down every row says nothing.
  const showProgramCol = openPrograms().length > 1 && new Set(list.map((g) => programsOf(g))).size > 1;
  // Everything this row tells you about the person, in one cell: their state
  // when it is not already the filter you are in, whether they have bought
  // from you, how engaged their audience is, and their email if we have one.
  const signalCell = (g) => {
    const x = g.x;
    const st = creatorStats(x.evidence);
    const bits = [
      g.rows.some(isNewRow) ? pill('New', 'accent') : '',
      g.suppressed || shownRow(g).status !== PROSPECT_GROUPS[filter]?.[0] ? headPill(g) : '',
      customerPill(x),
      st?.rate != null ? pill(`${(st.rate * 100).toFixed(1)}% eng`) : '',
      x.contact_email ? `<span class="bcn-pill" title="${esc(x.contact_email)}">email<span class="af-offscreen"> ${esc(x.contact_email)}</span></span>` : '',
    ].filter(Boolean);
    return bits.length ? `<div class="af-signal">${bits.join('')}</div>` : '<span class="af-muted">—</span>';
  };

  $('prospectsBody').innerHTML = [
    surface('Creators', `${ctlRow}
      ${findLive}${findDone}
      ${MANAGE && S.sel.size ? `<div class="af-row af-bulk">
        <span class="af-mono">${num(S.sel.size)} selected</span>${btn('Reach out', 'prospect-bulk', { s: 'approved' }, 'primary')}${btn('Not a fit', 'prospect-bulk', { s: 'rejected' })}${openPrograms().length > 1 && !d.supUnknown ? openPrograms().map((y) => btn(`Add to ${y.name}`, 'prospect-bulk-assign', { to: y.id })).join('') : ''}${btn('Do not contact', 'prospect-bulk', { s: 'suppressed' }, 'surface', { confirm: true })}${btn('Clear', 'prospect-select-none')}
      </div>` : ''}
      ${S.view === 'list'
        ? table([
          ...(MANAGE ? [{ hHtml: allPicked
            ? `<input type="checkbox" class="af-pick" data-act="prospect-select-none" aria-label="Clear selection" checked />`
            : `<input type="checkbox" class="af-pick" data-act="prospect-select-all" aria-label="Select all ${num(list.length)}" />`,
          h: '', f: ({ x }) => `<input type="checkbox" class="af-pick" data-act="prospect-pick" data-id="${esc(x.id)}" aria-label="Select ${esc(x.display_name || x.handle || 'creator')}"${S.sel.has(x.id) ? ' checked' : ''} />` }] : []),
          { left: true, h: 'Creator', sort: 'creator', f: ({ x }) => `<div class="af-list-who">${listThumb({ name: x.display_name, email: x.contact_email }, prospectPhotoUrl(x.evidence))}<div>${x.profile_url ? ext(x.profile_url, x.display_name || x.handle || 'Creator') : esc(x.display_name || x.handle || 'Creator')}<div class="af-muted">${esc(x.platform || 'creator')}${x.handle ? ` · ${esc(x.handle)}` : ''}</div></div></div>` },
          { h: 'Followers', num: true, sort: 'followers', f: ({ x }) => { const f = followersFrom(x.evidence); return f ? num(f.count) : '—'; } },
          // Engagement, the email and the status were a column each, two of
          // them empty on most rows (Blake 2026-11-25). One cell now: what
          // this row tells you, and nothing where there is nothing.
          { left: true, h: 'Signal', sort: 'engagement', f: (g) => signalCell(g) },
          ...(showProgramCol ? [{ left: true, h: 'Program', sort: 'program', f: (g) => esc(programsOf(g)) }] : []),
          { h: '', f: (g) => actions(g) },
        ], capped, anyFilter ? 'Nobody matches these filters.' : filter === 'new' ? 'Nobody to review. Press Find creators.' : filter === PROSPECT_RECENT ? 'Nothing new since you last looked.' : 'Nobody here yet.', dSortSpec)
        : itemList(capped, prospectCard, filter === 'new' ? 'Nobody to review. Press Find creators.' : filter === PROSPECT_RECENT ? 'Nothing new since you last looked.' : 'Nobody here yet.', 'grid')}
      ${listFoot}
      <div id="signupOut"></div>`, `${list.length} in this view · ${people.length} people`, 'afCreatorsList'),
    more('Recruiting tools', [
    card('Recent runs', itemList(runs, (r) => `<article class="af-item af-item--compact" role="listitem"><div class="af-item-body"><div class="af-item-head">${openPrograms().length > 1 ? `${esc(progName(r.program_id))} · ` : ''}${esc(r.query || '—')} ${r.dry_run ? pill('dry run') : pill(runKindLabel(r), 'accent')}</div><div class="af-muted">${fmtTime(r.started_at)} · ${statusPill(r.status)}</div><div class="af-kv-line">${num(r.prospects_new)} new · ${num(r.results_returned)} results · ${num(r.emails_found)} emails${r.error ? ` · ${esc(friendlySearchError(r.error))}` : ''}</div></div></article>`, 'Discovery has not run yet.')),
    card('Do-not-contact list', `
      ${itemList(d.suppressions, (s) => `<article class="af-item af-item--compact" role="listitem"><div class="af-item-body"><div class="af-item-head"><span class="af-mono">${esc(s.value_normalized)}</span> ${pill(s.kind)}</div><div class="af-muted">${esc(s.reason)} · ${fmtDate(s.created_at)}</div></div><div class="af-item-foot">${MANAGE ? btn('Remove', 'suppression-remove', { id: s.id }, 'surface', { confirm: true }) : ''}</div></article>`, 'Nobody is on the list.')}
      <div class="af-row" style="margin-top:8px;">${field('Type', '<select class="bcn-field" id="supKind"><option>email</option><option>domain</option><option>handle</option><option value="profile_url">profile URL</option></select>')}${field('Value', input('supVal'))}${field('Reason', '<select class="bcn-field" id="supReason"><option value="opted_out">asked not to be contacted</option><option value="bounced">bounced</option><option value="complained">complained</option><option value="competitor">competitor</option><option value="do_not_contact">do not contact</option><option value="manual">other</option></select>')}${btn('Add', 'suppression-add')}</div>`),
    ]),
  ].join('');
  // The seconds tick while the module is on screen, whichever route got
  // here (a press, a reload, or arriving from another tab mid-run).
  if (researching) researchClock();
}

// ── Outreach ─────────────────────────────────────────────────────────────
const JUST_SENT_MS = 60000;
// ── Email current affiliates (20261214230000) ─────────────────────────────
// Where an affiliate is written to: their contact email, else the PayPal
// email they gave at onboarding (Blake 2026-12-14: one who joined by DM is
// emailed there, never DMed). The database's affiliate_message_address() is
// the same rule, and refuses a row queued to anything else.
const AM_CAP = 1500;
// A v4 id; crypto.randomUUID exists only in a secure context.
const amUuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
const AM_FIELDS = [['{first_name}', 'first name'], ['{code}', 'code'], ['{link}', 'link']];
function amAddress(a) {
  const own = String(a?.contact_email || '').trim().toLowerCase();
  if (own) return { email: own, paypal: false };
  const pay = String(S.d?.payEmailByAff?.[a?.id] || '').trim().toLowerCase();
  return pay ? { email: pay, paypal: true } : { email: '', paypal: false };
}
// Their fields, and which ones a message uses that this person lacks.
function amFill(text, a) {
  const first = String(a.contact_name || a.display_name || '').trim().split(/\s+/)[0] || '';
  const code = liveCodeOf(a.id);
  const store = storeOf(progOf(a));
  const link = store && code ? affiliateLink(store, code, '/') : null;
  const vals = { '{first_name}': first || null, '{code}': code, '{link}': link };
  const missing = [];
  const out = String(text || '').replace(/\{first_name\}|\{code\}|\{link\}/g, (k) => {
    if (vals[k] == null) { if (!missing.includes(k)) missing.push(k); return ''; }
    return vals[k];
  });
  return { out, missing };
}
// Affiliates on screen who can be written to at all.
const amPeople = () => (S.d?.affiliates || []).filter((a) => a.status !== 'terminated' && inLens(a)
  // A closed program's people only when the switcher names it, or when they
  // were ticked on People.
  && (S.lens !== ALL_LENS || progOf(a)?.status !== 'closed' || S.amSel?.has(a.id)));
// Who a send goes to, who is left out, and why.
function amPlan(ids, subject, body) {
  const byId = Object.fromEntries((S.d?.affiliates || []).map((a) => [a.id, a]));
  const go = []; const out = [];
  for (const id of ids) {
    const a = byId[id];
    if (!a || a.status === 'terminated') continue;
    const addr = amAddress(a);
    if (!addr.email) { out.push([a, 'no email']); continue; }
    const sub = amFill(subject, a); const bod = amFill(body, a);
    const missing = [...new Set([...sub.missing, ...bod.missing])];
    if (missing.length) { out.push([a, `no ${missing.map((k) => AM_FIELDS.find(([f]) => f === k)?.[1] || k).join(' or ')}`]); continue; }
    go.push({ a, to: addr.email, subject: sub.out.trim(), body: bod.out });
  }
  return { go, out };
}
// One silo-action-run call that keeps the status: a refused or unconfirmed
// send answers 4xx/5xx with a body that still says which.
async function amCall(body) {
  const { data: { session: s } } = await db.auth.getSession();
  const res = await fetch(`${cfg.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/silo-action-run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: `Bearer ${s?.access_token || ''}` },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  return { ok: res.ok, out };
}
// Send queued rows one at a time, from one mailbox. Stops when asked, or when
// SILO refuses to raise a card at all (the next would be refused the same way);
// whatever is left stays queued for Send the rest.
async function amRunQueue(ids, conn) {
  S.amRun = { total: ids.length, sent: 0, failed: 0, unknown: 0, stop: false, why: '' };
  render();
  for (const id of ids) {
    if (S.amRun.stop) break;
    const card = await amCall({ mode: 'draft', capability: 'send_affiliate_message', target: id, inputs: conn ? { connection_id: conn } : {} });
    if (!card.ok || !card.out?.action?.id) {
      if (card.out?.status === 'unknown') { S.amRun.unknown += 1; render(); continue; }
      S.amRun.why = card.out?.error || card.out?.message || 'SILO could not prepare that send.';
      break;
    }
    const run = await amCall({ action_id: card.out.action.id });
    if (run.out?.status === 'done') S.amRun.sent += 1;
    else if (run.out?.status === 'unknown' || run.out?.outcome === 'unconfirmed') S.amRun.unknown += 1;
    else S.amRun.failed += 1;
    render();
  }
  const r = S.amRun; S.amRun = null;
  const left = r.total - r.sent - r.failed - r.unknown;
  return [`Sent ${num(r.sent)} of ${num(r.total)}.`,
    r.failed ? `${num(r.failed)} did not send; they can be sent again.` : '',
    r.unknown ? `${num(r.unknown)} not confirmed: check your sent mail.` : '',
    left ? `${num(left)} not sent yet${r.why ? ` (${r.why.replace(/\.$/, '')})` : ''}: Send the rest is on Outreach ▸ Affiliates.` : ''].filter(Boolean).join(' ');
}
const amFrom = () => {
  const snd = S.sender;
  const picked = val('amFrom');
  return picked || snd?.senders?.[0]?.connection_id || snd?.connectionId || '';
};

// The one composer: who, from which mailbox, the message once, and a
// preview of the first person's copy.
function amComposer(sendable) {
  const d = S.d; const snd = S.sender;
  const dr = S.amDraft || { subject: '', body: '' };
  const ids = [...(S.amSel || [])];
  const plan = amPlan(ids, dr.subject, dr.body);
  const names = plan.go.slice(0, 8).map(({ a }) => `<span class="af-code-pill">${esc(a.display_name || a.contact_email || '—')}</span>`).join('');
  const from = (snd?.senders || []).length > 1
    ? `<select class="bcn-field" id="amFrom">${snd.senders.map((m) => `<option value="${esc(m.connection_id || '')}">${esc(m.label)}</option>`).join('')}</select>`
    : `<span>${esc(snd?.via || snd?.senders?.[0]?.label || 'No mailbox connected')}</span>`;
  // Saved once per program it was written for, so shown once.
  const tpls = (d.affTemplates || []).filter((t, i, l) => l.findIndex((y) => y.subject === t.subject && y.body === t.body) === i);
  const first = plan.go[0];
  const preview = first && (dr.subject || dr.body) ? `<div class="af-am-preview"><div class="af-muted">Preview for ${esc(first.a.display_name || first.to)}</div><strong>${esc(first.subject)}</strong><div class="af-am-text">${esc(first.body)}</div></div>` : '';
  const left = plan.out.length ? `<div class="af-muted" id="amLeftOut">${num(plan.out.length)} left out: ${plan.out.slice(0, 5).map(([a, why]) => `${esc(a.display_name || '—')} (${esc(why)})`).join(', ')}${plan.out.length > 5 ? ', …' : ''}</div>` : '';
  const over = plan.go.length > AM_CAP ? `<div class="af-muted">One send reaches at most ${num(AM_CAP)} people.</div>` : '';
  return `<div class="bcn-card af-am" id="amCompose"><div class="bcn-card-header"><h2>Email ${num(plan.go.length)} affiliate${plan.go.length === 1 ? '' : 's'}</h2><span class="bcn-card-meta">one email each, from your mailbox</span></div><div class="bcn-card-body">
    ${field('To', `<div class="af-row">${names}${plan.go.length > 8 ? `<span class="af-muted">+${num(plan.go.length - 8)} more</span>` : ''}</div>`)}
    ${field('From', from)}
    ${tpls.length ? field('Saved messages', `<select class="bcn-field" id="amTpl"><option value="">Start from a saved message…</option>${tpls.map((t) => `<option value="${esc(t.id)}">${esc(t.subject)}</option>`).join('')}</select>`) : ''}
    ${field('Subject', input('amSubject', `maxlength="300" value="${esc(dr.subject)}"`))}
    ${field('Message', `<textarea class="bcn-field" id="amBody" rows="8">${esc(dr.body)}</textarea>`)}
    <div class="af-row">${AM_FIELDS.map(([k, label]) => btn(`+ ${label}`, 'am-field', { k })).join('')}</div>
    ${preview}${left}${over}
    <div class="af-row af-am-foot">${btn('Cancel', 'am-cancel')}${dr.subject && dr.body ? btn('Save message', 'am-tpl-save') : ''}${sendable && plan.go.length && plan.go.length <= AM_CAP && dr.subject.trim() && dr.body.trim() ? btn(`Send ${num(plan.go.length)} ›`, 'am-send', {}, 'primary') : ''}</div>
  </div></div>`;
}

// Whose mailbox SILO sends from, the person's own only: connected, signed out
// at the vendor, or none yet with Connect in place. Outreach and People both show it.
function mailStripHtml() {
  const snd = S.sender;
  if (!MANAGE || !snd || snd.off) return '';
  const row = (who, state, kind, acts) => `<div class="af-mailbox-row"><span>${who}</span>${pill(state, kind)}<span class="af-mailbox-acts">${acts}</span></div>`;
  const tools = (label, primary) => `<a class="bcn-btn${primary ? ' bcn-btn--primary' : ''}" href="../silo-chat.html?tools=1">${esc(label)}</a>`;
  const rows = [];
  if (snd.via) rows.push(row(`Sending from <strong>${esc(snd.via)}</strong>`, 'Connected', 'pos', tools('Change')));
  else if (snd.choices) rows.push(row(`Sending from <strong>${esc(snd.choices.join(' or '))}</strong>`, 'Connected', 'pos', tools('Change')));
  (snd.lapsed || []).forEach((c) => rows.push(row(esc(c.label), 'Sign in again', 'warn', btn('Sign in', 'mail-connect', { conn: c.connection_id }, 'primary'))));
  if (!rows.length) {
    const offers = (snd.connect || []).map((v, i) => (v.ready
      ? btn(`Connect ${v.name}`, 'mail-connect', { slug: v.slug }, i === 0 ? 'primary' : 'surface')
      : tools(`Connect ${v.name}`, i === 0)));
    rows.push(row('Send from your own email', 'Not connected', 'warn', offers.join('') || tools('Connect a mailbox', true)));
  }
  return `<div class="af-mailbox" id="mailStrip">${rows.join('')}</div>`;
}

function renderOutreach() {
  const d = S.d; const p = prog();
  // Undo is offered for a minute. After that the row belongs to Records, like
  // every other sent message.
  for (const [id, v] of Object.entries(S.justSent || {})) if (Date.now() - v.at > JUST_SENT_MS) delete S.justSent[id];
  if (MANAGE && S.sender === undefined) {
    S.sender = null;
    probeSender().then((r) => { S.sender = r; render(); });
  }
  const byState = (st) => d.drafts.filter((x) => (Array.isArray(st) ? st.includes(x.state) : x.state === st));
  // The person first, their address under it: a raw channel id as the headline
  // reads as noise, and every draft starts from one template, so the whole
  // body on every row is the same text over and over (Blake 2026-11-20).
  const named = (x) => d.prospectById[x.prospect_id]?.display_name || x.recipient_email || x.recipient_handle || '—';
  // Which link this message carries, said on the row -- the question Blake
  // asked on 2026-12-07 ("how come when copied from outreach its the generic
  // outreach program link"). A DM row exists only when SILO has no email, and
  // a personal link cannot be minted without one, so the program's public
  // page is what its {signup_link} becomes; an email row gets a personal
  // 14-day link when it is sent or exported.
  const linkChain = (x) => {
    if (!isDm(x)) {
      return chain([['auto', 'Personal invite link'], ['you', 'They sign'], ['auto', 'Code and portal']]);
    }
    const pg = progOf(x) || p;
    return pg?.intake_mode === 'open' && pg?.slug
      ? chain([['', 'Application link'], ['you', 'They apply'], pg?.auto_approve_applications ? ['auto', 'Approved for you'] : ['you', 'You approve']])
      : chain([['you', 'No link — ask for their email']]);
  };
  const who = (x) => `${esc(named(x))}<div class="af-sub">${esc([x.recipient_email || x.recipient_handle, x.channel].filter(Boolean).join(' · ') || '—')}</div>${linkChain(x)}`;
  const editing = S.editDraft ? d.drafts.find((x) => x.id === S.editDraft) : null;
  // "Via <app>": a batch an AI connection claimed (outreach:send) to send from
  // the approver's own mailbox. Null for a person's own CSV export, and that
  // difference is the whole reason 'exported' used to read as a chore -- an
  // agent's batch owes nobody anything, a downloaded file owes a mark.
  const batchById = Object.fromEntries((d.batches || []).map((b) => [b.id, b]));
  const viaApp = (x) => batchById[x.batch_id]?.created_by_app || '';
  const canSend = (d.aiApps || []).some((a) => a.canSend);
  const dmInfo = (x) => {
    const pr = d.prospectById[x.prospect_id] || {};
    // A customer's account lives in their evidence (never the prospect's own
    // profile_url, which feeds the identity index), so read it from there.
    const soc = pr.evidence?.social || null;
    const url = pr.profile_url || soc?.profile_url || '';
    const plat = pr.profile_url ? pr.platform : (soc?.platform || pr.platform);
    return { pr, plat, url, name: PLATFORM_NAMES[plat] || plat || 'social' };
  };
  // ONE list, whatever state a message is in (Blake 2026-12-02: shortlist vs
  // approval queue vs outreach vs approved were four touchpoints for two
  // decisions). Reaching out approves as it drafts, so a row here is waiting
  // on a send, not on a second yes. A row still in 'draft' is one whose
  // approval the database refused -- it stays visible here rather than
  // vanishing with the tab that used to hold it.
  const waiting = byState(['draft', 'approved', 'exported']);
  // A row marked sent in the last minute stays on screen with its Undo, so a
  // one-tap DM is recoverable from the list it was sent from.
  const justSent = byState('sent').filter((x) => S.justSent?.[x.id]);
  const all = [...waiting, ...justSent];
  const chan = (x) => (isDm(x) ? 'dm' : 'email');
  const toSend = S.sendFilter && S.sendFilter !== 'all' ? all.filter((x) => chan(x) === S.sendFilter) : all;
  // What each row is waiting on, said in the person's terms rather than as a
  // state name. `k` decides the one button the row carries.
  const stage = (x) => {
    if (S.justSent?.[x.id]) return { k: 'done', line: 'Sent just now' };
    if (x.state === 'draft') return { k: 'hand', line: 'Not queued to send yet' };
    const app = viaApp(x);
    if (x.state === 'exported' && app) return { k: 'ai', line: `${app} is sending this` };
    if (x.state === 'exported') return { k: 'hand', line: `Exported ${fmtDate(x.exported_at)}, not marked sent` };
    if (isDm(x)) return { k: 'dm', line: `Message them on ${dmInfo(x).name}` };
    // A mailbox SILO can send from wins over an AI app for a message no app
    // has claimed yet: the person is right here with one press to send it.
    if (canSend && !canMail(S.sender)) return { k: 'ai', line: 'Your AI will send this' };
    return { k: 'hand', line: 'Ready to send from your own email' };
  };
  // One primary button per row (Blake's Studio rule), and none at all on a
  // row an agent is already handling -- nothing is owed there.
  const rowActs = (x) => {
    if (!MANAGE) return '';
    const st = stage(x);
    if (st.k === 'ai') return '';
    // An email SILO sent has left the building: nothing to undo.
    if (st.k === 'done') return S.justSent[x.id]?.via ? '' : `<div class="af-rowacts">${btn('Undo', 'draft-sent-undo', { id: x.id }, 'ghost')}</div>`;
    if (st.k === 'dm') {
      const { url, name } = dmInfo(x);
      return `<div class="af-rowacts">${btn('Copy & open', 'dm-send-open', { id: x.id }, 'primary', { title: `Copies the message, opens ${name}, and marks it sent` })}${btn('Edit', 'draft-edit', { id: x.id })}</div>`;
    }
    // An email you send yourself: copy it with the real personal link in it,
    // the same one press the DM row has. Only while no link has been minted
    // for this draft -- minting cancels the one before it, so a row whose
    // link is already out there is never quietly replaced here (only its
    // hash is stored, so the sent link cannot be copied again).
    if (!isDm(x) && x.recipient_email && !x.token_id) {
      return `<div class="af-rowacts">${btn('Copy & mark sent', 'draft-copy-send', { id: x.id }, 'primary', { title: 'Copies the message with their personal sign-up link in it, and marks it sent' })}${btn('Edit', 'draft-edit', { id: x.id })}</div>`;
    }
    // A link was minted for this row but the row is still unsent, so either
    // the clipboard refused or the mark did. The raw link is gone (only its
    // hash is kept), so without this the row would be stranded: no way to
    // reach the message's own link again. A replacement is a deliberate press
    // that says what it costs, and marking it sent stays the primary one, for
    // the case where the copy worked and only the mark failed.
    if (!isDm(x) && x.recipient_email) {
      // Asked twice, because the link minted before this one may already be
      // in somebody's inbox -- an exported row's link left in the CSV, or a
      // copy whose only failure was the marking. The arming press says what
      // it costs, where a hover title would not reach a touch screen.
      return `<div class="af-rowacts">${btn('Mark sent', 'draft-sent-now', { id: x.id }, 'primary')}${btn('Copy a new link', 'draft-copy-send', { id: x.id }, 'ghost', { confirm: true, confirmText: 'Click again: their old link stops working', title: 'Copies the message with a replacement sign-up link, and marks it sent. The link minted before this stops working, including one already sent from the CSV.' })}${btn('Edit', 'draft-edit', { id: x.id })}</div>`;
    }
    return `<div class="af-rowacts">${btn('Mark sent', 'draft-sent-now', { id: x.id }, 'primary')}${btn('Edit', 'draft-edit', { id: x.id })}</div>`;
  };
  const multi = S.programs.length > 1;
  const progCol = multi ? [{ left: true, h: 'Program', f: (x) => progTag(x.program_id) }] : [];
  const sendCols = [
    { left: true, h: 'Person', f: who },
    ...progCol,
    // A DM has no subject worth showing, and its text is the thing being
    // sent, so the row shows the message itself with the link already in it.
    { left: true, h: 'Message', f: (x) => `<div class="af-sub">${esc((isDm(x) ? dmText(x).slice(0, 120) : x.subject) || '—')}</div>` },
    { left: true, h: 'Waiting on', f: (x) => `<span class="af-sub">${esc(stage(x).line)}</span>` },
    { h: '', f: rowActs },
  ];
  // What the program has saved, unless something is typed and unsaved: the
  // template form only exists on its own view, so switching away would
  // otherwise rebuild it from the saved row and lose the edit.
  // Each program has its own template, picked on that view and pinned, so a
  // press on somebody's row never moves the form to another program.
  const lensP = S.lens !== ALL_LENS ? S.programs.find((x) => x.id === S.lens) : null;
  const tplP = lensP || openPrograms().find((x) => x.id === S.tplProg) || openPrograms().find((x) => x.id === S.programId) || openPrograms()[0] || p;
  if (!lensP) S.tplProg = tplP?.id || null;
  const tpl = { ...outreachTemplate(tplP), ...(S.tplDraft || {}) };
  // The customer template, same buffer stance. Two templates rather than one
  // (Blake 2026-11-24): a creator is a stranger being pitched, a customer
  // already buys from you, and one message cannot be both.
  const custTpl = { ...customerOutreachTemplate(tplP), ...(S.custTplDraft || {}) };
  const TAGS = ['{name}', '{brand}', '{platform}', '{source}', '{commission}', '{sender}', '{signup_link}'];
  const CUST_TAGS = ['{name}', '{brand}', '{orders_line}', '{commission}', '{sender}', '{signup_link}'];
  // The emails SILO sent affiliates on its own (invites, codes, payouts).
  const NOTE_KIND = { signup_invite: 'Invite', signup_confirmation: 'Welcome', portal_link: 'Portal link', link_renewal: 'New portal link', codes_and_links: 'Codes and links', payout_status: 'Payout' };
  const noteCols = [
    { left: true, h: 'Email', f: (n) => esc(NOTE_KIND[n.kind] || String(n.kind || '').replaceAll('_', ' ')) },
    { left: true, h: 'Person', f: (n) => esc(d.affById[n.affiliate_id]?.display_name || n.to_email || '—') },
    { left: true, h: 'Status', f: (n) => `${statusPill(n.status)}${n.status !== 'sent' && n.reason ? `<div class="af-sub af-sub--bad">${esc(n.reason)}</div>` : ''}` },
    { left: true, h: 'Sent', f: (n) => `<span class="af-sub">${fmtTime(n.created_at)}</span>` },
  ];
  // Applied: people who found the brand and applied (Blake, 2026-11-17). The
  // button says what it does -- it emails their invite -- rather than
  // "Approve", which is the word the send queue used to use for something
  // else entirely.
  const applied = d.prospects.filter((x) => x.source === 'applied' && ['new', 'qualified'].includes(x.status));
  const appCols = [
    { left: true, h: 'Applicant', f: (x) => `${x.profile_url ? ext(x.profile_url, x.display_name || x.handle || 'Applicant') : esc(x.display_name || x.handle || 'Applicant')}<div class="af-sub">${esc([PLATFORM_NAMES[x.platform] || x.platform || '', x.handle, x.contact_email].filter(Boolean).join(' · ') || '—')}</div>` },
    ...progCol,
    { left: true, h: 'What they said', f: (x) => (x.evidence?.note || x.evidence?.pitch ? `<div class="af-evidence">${esc(String(x.evidence.note || x.evidence.pitch).slice(0, 220))}</div>` : '<span class="af-sub">—</span>') },
    { left: true, h: 'Applied', f: (x) => `<span class="af-sub">${fmtTime(x.collected_at || x.created_at)}</span>` },
    { h: '', f: (x) => (MANAGE ? `<div class="af-rowacts">${btn(x.contact_email ? 'Send invite' : 'Reach out', 'prospect-status', { id: x.id, s: 'approved' }, 'primary')}${btn('Not a fit', 'prospect-status', { id: x.id, s: 'rejected' })}</div>` : '') },
  ];
  // ── One lane, one person ────────────────────────────────────────────────
  // Blake 2026-12-11: admins "getting confused at the outreach flow", wanting
  // "a linear progression rather than hopping between queues", DMs harder
  // than emails, and "marking something as sent not clear"; then "just make
  // it smooth for user". So Outreach is a line, not a queue: the person in
  // front of you, the message that will go to them, WHO FIRES IT, and one
  // button that acts and brings up the next person. Nothing is lost -- every
  // list and bulk action that was here is on the Queue view, unchanged.
  //
  // An applicant waits on a person rather than on a send, so they are at the
  // front; messages go oldest first, so nobody rots at the bottom of a list;
  // anybody skipped this session goes to the back of the line rather than out
  // of it.
  const laneSkip = (S.laneSkip ||= new Set());
  const byOld = (a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''));
  const ASK_DAYS_MS = 14 * 86400000;
  const reached = new Set(all.map((x) => x.prospect_id));
  const awaitingEmail = byState('sent')
    // Only where the DM asked for it: an open program's DM carries the
    // application link instead.
    .filter((x) => isDm(x) && !S.justSent?.[x.id] && !reached.has(x.prospect_id)
      && S.programs.find((pg) => pg.id === x.program_id)?.intake_mode !== 'open'
      && Date.now() - new Date(x.sent_marked_at || x.created_at || 0).getTime() < ASK_DAYS_MS
      && !d.prospectById[x.prospect_id]?.contact_email
      && !d.drafts.some((y) => y.prospect_id === x.prospect_id && y.channel === 'email' && y.recipient_email))
    .sort((a, b) => String(a.sent_marked_at || '').localeCompare(String(b.sent_marked_at || '')));
  // Their newest message comes up first after an address turned it into one.
  if (S.laneFocusProspect) {
    const hit = all.find((x) => x.prospect_id === S.laneFocusProspect && !S.justSent?.[x.id]);
    if (hit) S.laneAt = hit.id;
    S.laneFocusProspect = null;
  }
  const laneAll = [
    ...applied.map((a) => ({ k: `app:${a.id}`, pr: a })),
    // From every waiting message, not toSend: the channel filter belongs to
    // the Queue, and the line has no control to undo it.
    ...all.filter((x) => !S.justSent?.[x.id]).sort(byOld).map((x) => ({ k: x.id, x })),
    // A DM that asked for their email waits for the answer at the back of the
    // line for two weeks: their reply comes after the DM was marked sent, so
    // this is where the address they gave goes (review of #1667).
    ...awaitingEmail.map((x) => ({ k: `ask:${x.id}`, ask: x })),
  ];
  const lane = [...laneAll.filter((i) => !laneSkip.has(i.k)), ...laneAll.filter((i) => laneSkip.has(i.k))];
  // Who is on screen survives a re-render, a send and a refresh of the data;
  // when that person leaves the line the next one steps up, which is what
  // makes a send advance on its own.
  if (!lane.some((i) => i.k === S.laneAt)) S.laneAt = lane[0]?.k || null;
  const laneIdx = Math.max(0, lane.findIndex((i) => i.k === S.laneAt));
  const laneCur = lane[laneIdx] || null;
  const laneFacts = (pr) => {
    const f = followersFrom(pr?.evidence);
    const st = creatorStats(pr?.evidence);
    return [
      f ? `${num(f.count)} followers` : '',
      st?.rate != null ? `${(st.rate * 100).toFixed(1)}% engagement` : '',
    ].filter(Boolean).join(' · ');
  };
  // The message as it will go out, with the link where the link will be. An
  // email's personal link is minted by the send itself (it expires, and
  // minting a second one cancels the first), so the card names it rather
  // than showing a link that does not exist yet.
  const laneBody = (x) => {
    const mark = '\u0000link\u0000';
    const body = isDm(x) ? dmText(x) : String(x.body || '').split('{signup_link}').join(mark);
    return esc(body).split(mark).join('<span class="af-mono af-lane-link">their own sign-up link</span>');
  };
  // Who fires it and who marks it off, as the page's own chips: green is
  // SILO's own step, amber waits on a person. This is the question Blake
  // asked ("its not clear what silo does vs what a user does and markoffs").
  const laneWork = (x) => {
    const st = stage(x);
    if (st.k === 'ai') {
      const app = viaApp(x) || 'Your AI';
      return { steps: [['auto', `${app} sends it from your mailbox`], ['auto', `${app} marks it sent here`]], acts: '' };
    }
    if (isDm(x)) {
      const { name } = dmInfo(x);
      return {
        steps: [['auto', `SILO copies it and opens ${name}`], ['you', `You paste and send it in ${name}`], ['auto', 'SILO marks it sent · Undo 60s']],
        acts: btn(`Copy, open ${name} ›`, 'dm-send-open', { id: x.id }, 'primary', { title: `Copies the message, opens ${name}, and marks it sent` }),
      };
    }
    // SILO sends it itself, from the person's own connected mailbox, and the
    // send is what marks it: there is no step left for anybody.
    const snd = S.sender;
    if (x.recipient_email && !x.token_id && canMail(snd)) {
      const from = snd.senders?.length ? snd.senders : (snd.choices || [snd.via]).map((label) => ({ connection_id: null, label }));
      return {
        steps: [['auto', `SILO sends it from ${from.length === 1 ? from[0].label : 'your mailbox'}`], ['auto', 'SILO marks it sent']],
        acts: from.map((m, i) => btn(from.length === 1 ? 'Send and next ›' : `Send from ${m.label} ›`, 'lane-send', { id: x.id, via: m.label, conn: m.connection_id || '' }, i === 0 ? 'primary' : 'surface', { title: `Sends it from ${m.label} with their own sign-up link, and brings up the next person` })).join(''),
      };
    }
    if (x.recipient_email && !x.token_id) {
      return {
        steps: [['auto', 'SILO writes it and mints their own sign-up link'], ['you', 'You send it from your mailbox'], ['auto', 'SILO marks it sent · Undo 60s']],
        acts: btn('Copy and next ›', 'draft-copy-send', { id: x.id }, 'primary', { title: 'Copies subject and message with their personal sign-up link in it, marks it sent, and brings up the next person' }),
      };
    }
    // A link was minted and the row is still unsent, so either the clipboard
    // or the mark failed. The link itself is gone (only its hash is kept), so
    // the way back is the same deliberate pair of presses the list had.
    if (x.recipient_email) {
      return {
        steps: [['you', 'You already have their link'], ['auto', 'SILO marks it sent']],
        acts: btn('Marked sent ›', 'draft-sent-now', { id: x.id }, 'primary')
          + btn('Copy a new link', 'draft-copy-send', { id: x.id }, 'ghost', { confirm: true, confirmText: 'Click again: their old link stops working', title: 'Copies the message with a replacement sign-up link, and marks it sent. The link minted before this stops working, including one already sent from the CSV.' }),
      };
    }
    return { steps: [['you', 'You send it'], ['auto', 'SILO marks it sent']], acts: btn('Marked sent ›', 'draft-sent-now', { id: x.id }, 'primary') };
  };
  const laneTag = (x) => progTag(x.program_id);
  const laneCount = `<span class="af-lane-pos af-mono">${num(laneIdx + 1)} of ${num(lane.length)}</span>`;
  const laneDraftCard = (x) => {
    const pr = d.prospectById[x.prospect_id] || {};
    const w = laneWork(x);
    const facts = laneFacts(pr);
    const sub = [pr.handle, PLATFORM_NAMES[pr.platform] || pr.platform, x.recipient_email || x.recipient_handle].filter(Boolean).join(' · ');
    return `<article class="af-lane">
      <header class="af-lane-head">
        <div class="af-lane-who">${photoAvatar({ name: pr.display_name || named(x), email: x.recipient_email }, prospectPhotoUrl(pr.evidence))}
          <div><div class="af-lane-name">${esc(pr.display_name || named(x))}</div>
          <div class="af-sub">${esc(sub || '—')}</div>
          ${facts ? `<div class="af-kv-line">${esc(facts)}</div>` : ''}</div></div>
        <div class="af-lane-right">${laneTag(x)}${laneCount}${MANAGE ? btn('Not a fit', 'lane-not-fit', { id: x.id }, 'ghost', { confirm: true, confirmText: 'Click again: they leave the line' }) : ''}</div>
      </header>
      <div class="af-lane-msg">${isDm(x) ? '' : `<div class="af-lane-subject">${esc(x.subject || '—')}</div>`}
        ${['exported', 'draft'].includes(x.state) ? `<div class="af-sub">${esc(stage(x).line)}</div>` : ''}
        <div class="af-lane-text">${laneBody(x)}</div></div>
      ${MANAGE && isDm(x) && ['draft', 'approved'].includes(x.state) ? `<div class="af-lane-email"><input class="bcn-field" type="email" id="laneEmail" data-k="${esc(x.id)}" value="${esc(S.laneEmailDraft?.k === x.id ? S.laneEmailDraft.v : '')}" placeholder="Their email" autocomplete="off" aria-label="Their email" />${btn('Use email', 'lane-add-email', { id: x.id })}</div>` : ''}
      <footer class="af-lane-foot">${chain(w.steps)}<div class="af-lane-acts">${
      MANAGE && w.acts ? `${btn('Skip', 'lane-skip', { k: x.id })}${btn('Edit', 'draft-edit', { id: x.id })}${w.acts}` : MANAGE ? btn('Skip', 'lane-skip', { k: x.id }) : ''}</div></footer>
    </article>`;
  };
  // An applicant came to you, so the line asks the one question that is open
  // about them. Approving emails their invite (the button has said so since
  // 2026-11-17); it is the same press the Applied chip carried.
  const laneApplicantCard = (a) => {
    const facts = laneFacts(a);
    const said = a.evidence?.note || a.evidence?.pitch || '';
    const steps = a.contact_email
      ? [['auto', 'SILO emails their invite'], ['you', 'They sign'], ['auto', 'Code and portal']]
      : [['auto', 'SILO drafts their message'], ['you', 'You send it'], ['auto', 'SILO marks it sent']];
    return `<article class="af-lane">
      <header class="af-lane-head">
        <div class="af-lane-who">${photoAvatar({ name: a.display_name || a.handle, email: a.contact_email }, prospectPhotoUrl(a.evidence))}
          <div><div class="af-lane-name">${a.profile_url ? ext(a.profile_url, a.display_name || a.handle || 'Applicant') : esc(a.display_name || a.handle || 'Applicant')}</div>
          <div class="af-sub">${esc([a.handle, a.contact_email].filter(Boolean).join(' · ') || '—')}</div>
          ${facts ? `<div class="af-kv-line">${esc(facts)}</div>` : ''}</div></div>
        <div class="af-lane-right">${laneTag(a)}${pill('Applied', 'accent')}${laneCount}${MANAGE ? btn('Not a fit', 'prospect-status', { id: a.id, s: 'rejected', stay: '1' }, 'ghost') : ''}</div>
      </header>
      <div class="af-lane-msg"><div class="af-sub">Applied ${esc(fmtTime(a.collected_at || a.created_at))}</div>
        <div class="af-lane-text">${said ? esc(String(said).slice(0, 600)) : 'They left no note.'}</div></div>
      <footer class="af-lane-foot">${chain(steps)}<div class="af-lane-acts">${
      MANAGE ? `${btn('Skip', 'lane-skip', { k: `app:${a.id}` })}${btn(a.contact_email ? 'Send invite ›' : 'Reach out ›', 'prospect-status', { id: a.id, s: 'approved', stay: '1' }, 'primary')}` : ''}</div></footer>
    </article>`;
  };
  // A send stays on screen for a minute as one line with its Undo, rather
  // than holding the card the next person needs.
  const laneSent = all.filter((x) => S.justSent?.[x.id]);
  const laneSentStrip = laneSent.length ? `<div class="af-lane-sent">${laneSent.map((x) => `<div class="af-lane-sent-row"><span>${esc(named(x))} — sent${S.justSent[x.id].via ? ` from ${esc(S.justSent[x.id].via)}` : ''} just now</span>${MANAGE && !S.justSent[x.id].via ? btn('Undo', 'draft-sent-undo', { id: x.id }, 'ghost') : ''}</div>`).join('')}</div>` : '';
  // A DM already went; the one thing left is the address they reply with.
  const laneAskCard = (x) => {
    const pr = d.prospectById[x.prospect_id] || {};
    const plat = dmInfo(x).name;
    return `<article class="af-lane">
      <header class="af-lane-head">
        <div class="af-lane-who">${photoAvatar({ name: pr.display_name || named(x) }, prospectPhotoUrl(pr.evidence))}
          <div><div class="af-lane-name">${esc(pr.display_name || named(x))}</div>
          <div class="af-sub">${esc([pr.handle || x.recipient_handle, plat].filter(Boolean).join(' · ') || '—')}</div></div></div>
        <div class="af-lane-right">${laneTag(x)}${pill('Waiting on their email', 'warn')}${laneCount}</div>
      </header>
      <div class="af-lane-msg"><div class="af-sub">DM sent ${esc(fmtTime(x.sent_marked_at))}</div></div>
      ${MANAGE ? `<div class="af-lane-email"><input class="bcn-field" type="email" id="laneEmail" data-k="${esc(x.id)}" value="${esc(S.laneEmailDraft?.k === x.id ? S.laneEmailDraft.v : '')}" placeholder="Their email" autocomplete="off" aria-label="Their email" />${btn('Use email', 'lane-add-email', { id: x.id }, 'primary')}</div>` : ''}
      <footer class="af-lane-foot">${chain([['you', 'They reply with their email'], ['auto', 'SILO writes the email with their own link']])}<div class="af-lane-acts">${
      MANAGE ? btn('Skip', 'lane-skip', { k: `ask:${x.id}` }) : ''}</div></footer>
    </article>`;
  };
  // Whose mailbox SILO sends from, on every card, the person's own only:
  // connected, signed out at the vendor, or none yet with Connect in place.
  const mailStrip = mailStripHtml;
  const laneView = () => surface('Outreach', `${mailStrip()}${laneSentStrip}${
    laneCur ? (laneCur.pr ? laneApplicantCard(laneCur.pr) : laneCur.ask ? laneAskCard(laneCur.ask) : laneDraftCard(laneCur.x))
      : empty('Nobody is waiting on a message. Reaching out to somebody puts them in this line.', btn('Find creators', 'go-tab', { t: 'prospects' }, 'primary'))}`,
  lane.length ? `${num(lane.length)} to contact` : '');

  // One control row: the filter chips, how these get sent, and the ways out.
  const chip = (k, label, n) => `<button type="button" class="bcn-btn af-filter-chip${(S.sendFilter || 'all') === k ? ' af-filter-chip--on bcn-btn--primary' : ''}" data-act="send-filter" data-k="${k}">${esc(label)} <span class="af-mono">${num(n)}</span></button>`;
  const emailN = all.filter((x) => chan(x) === 'email').length;
  const dmN = all.filter((x) => chan(x) === 'dm').length;
  const filters = emailN && dmN ? `<div class="af-row af-filter-chips">${chip('all', 'All', all.length)}${chip('email', 'Email', emailN)}${chip('dm', 'DM', dmN)}</div>` : '';
  const sendHead = `<div class="af-queue-head">${aiSendBlock(d.aiApps)}${
    canSend ? '<a class="bcn-btn" href="../settings-connect-ai.html">Manage AI connections</a>' : '<a class="bcn-btn bcn-btn--primary" href="../settings-connect-ai.html">Connect your AI</a>'}</div>${filters}`;
  // Queue to send is offered only when something on the list is still a
  // draft, which now only happens when the database refused to queue it as
  // part of Reach out. Nobody should see an approval button otherwise.
  const bulk = MANAGE ? [
    ...(waiting.some((x) => x.state === 'draft') ? [['Queue to send', 'q-msg-ok', 'surface']] : []),
    ['Mark as sent', 'q-msg-sent', 'primary', { confirm: true }],
    ['Export as CSV', 'q-msg-export', 'surface', { confirm: true }],
    ['Delete selected', 'q-msg-del', 'ghost', { confirm: true }]] : [];
  // Your current affiliates: pick, write once, SILO sends each their own.
  const amRows = d.affMessages || [];
  const amLast = {};
  for (const m of amRows) if (m.state === 'sent' && !amLast[m.affiliate_id]) amLast[m.affiliate_id] = m.sent_at;
  const amList = amPeople();
  if (!S.amSel) S.amSel = new Set();
  for (const id of [...S.amSel]) if (!amList.some((a) => a.id === id)) S.amSel.delete(id);
  const amPending = amRows.filter((m) => m.state === 'queued' && m.created_by === me.id && inLens(m));
  const amView = () => {
    const snd = S.sender;
    const sendable = canMail(snd);
    const progress = S.amRun ? `<div class="af-mailbox" id="amProgress"><div class="af-mailbox-row"><span>Sending <strong>${num(S.amRun.sent + S.amRun.failed + S.amRun.unknown)} of ${num(S.amRun.total)}</strong>${S.amRun.failed ? ` · ${num(S.amRun.failed)} did not send` : ''}${S.amRun.unknown ? ` · ${num(S.amRun.unknown)} not confirmed` : ''}</span>${pill('Sending', 'warn')}<span class="af-mailbox-acts">${btn('Stop', 'am-stop')}</span></div></div>` : '';
    // Which mailbox the rest go from is asked again, never assumed: the
    // first press's choice was not kept, and with two mailboxes a silent
    // default would send from one nobody picked.
    // One mailbox: the button names it, so a resume never sends from a
    // mailbox the person did not see (the first one may have been removed).
    const amSoleLabel = () => esc(snd?.senders?.[0]?.label || snd?.via || 'your mailbox');
    const restFrom = (snd?.senders || []).length > 1
      ? `<select class="bcn-field" id="amRestFrom" aria-label="Send from"><option value="">Send from…</option>${snd.senders.map((m) => `<option value="${esc(m.connection_id || '')}">${esc(m.label)}</option>`).join('')}</select>`
      : '';
    const rest = !S.amRun && amPending.length ? `<div class="af-mailbox" id="amRest"><div class="af-mailbox-row"><span><strong>${num(amPending.length)}</strong> not sent yet from an earlier send</span>${pill('Waiting', 'warn')}<span class="af-mailbox-acts">${sendable ? restFrom : ''}${btn('Discard', 'am-discard', {}, 'ghost', { confirm: true, confirmText: 'Click again: they will not be sent' })}${sendable ? btn(`Send the rest ${num(amPending.length)}${restFrom ? '' : ` from ${amSoleLabel()}`}`, 'am-rest', {}, 'primary') : ''}</span></div></div>` : '';
    const compose = S.amCompose && !S.amRun ? amComposer(sendable) : '';
    const active = amList.filter((a) => a.status === 'active');
    const head = MANAGE ? `<div class="af-ctl">${S.amSel.size ? `<span class="af-mono">${num(S.amSel.size)} selected</span>` : ''}${active.length ? btn(`All ${num(active.length)} active`, 'am-pick-active') : ''}${S.amSel.size ? btn('Clear', 'am-pick-none') : ''}<span class="af-ctl-gap"></span>${S.amSel.size ? btn(`Email ${num(S.amSel.size)} ›`, 'am-compose', {}, 'primary') : ''}</div>` : '';
    const rows = table([
      ...(MANAGE ? [{ h: '', f: (a) => `<input type="checkbox" class="af-pick" data-act="am-pick" data-id="${esc(a.id)}" aria-label="Select ${esc(a.display_name || 'affiliate')}"${S.amSel.has(a.id) ? ' checked' : ''} />` }] : []),
      { left: true, h: 'Affiliate', f: (a) => { const ad = amAddress(a); return `${esc(a.display_name || '—')}<div class="af-muted">${ad.email ? `${esc(ad.email)}${ad.paypal ? ' · PayPal email' : ''}` : 'No email'}</div>`; } },
      ...progCol,
      { left: true, h: 'Code', f: (a) => esc(liveCodeOf(a.id) || '—') },
      { left: true, h: 'Status', f: (a) => statusPill(a.status) },
      { h: 'Last email', f: (a) => (amLast[a.id] ? esc(fmtDate(amLast[a.id])) : '—') },
    ], amList, 'No affiliates yet.');
    return surface('Affiliates', `${mailStrip()}${progress}${rest}${compose}${head}${rows}`, multi && !lensP ? `${num(amList.length)} in all programs` : `${num(amList.length)} in this program`);
  };
  const tplWaiting = waiting.filter((x) => x.program_id === tplP?.id);
  // One list at a time, picked from chips. Secondary views (the templates and
  // SILO's own emails) have no chip of their own: they open from the ··· menu
  // and show a chip only while they are the one on screen.
  const views = [
    // The line is the tab. Applicants are cards in it, so the Applied chip is
    // gone (Blake 2026-12-11: fewer places to hop between).
    ['lane', 'Outreach', lane.length, laneView],
    // Before 20261214230000 there is no table, so no list (affMessages null).
    ['affiliates', 'Affiliates', amList.length, amView, d.affMessages === null || !MANAGE],
    // Every list and bulk action Outreach had, exactly as it was: the channel
    // chips, the AI hand-off, Queue to send, Mark as sent, the CSV export and
    // Delete. It opens from the ··· menu, which is where the mockup put it.
    ['queue', 'Queue', toSend.length, () => surface('Queue', `${sendHead}${queueTable('msgs', toSend, sendCols, bulk,
      { text: 'Nobody is waiting on a message. Reaching out to somebody drafts theirs here.', go: btn('Find creators', 'go-tab', { t: 'prospects' }, 'primary') })}${
      applied.length ? `<div class="af-section">${table(appCols, applied, 'No applications waiting.')}</div>` : ''}`,
    `${num(toSend.length)} waiting`), false, true],
    ['template', 'Message template', 0, () => (multi && !lensP ? subtabs('Program', openPrograms().map((x) => [x.id, x.name, 0]), 'tpl-prog', tplP?.id) : '') + card('Message template', `${field('Subject', input('tplSubject', `${MANAGE ? '' : 'disabled'} maxlength="200" value="${esc(tpl.subject)}"`))}
      ${field('Message', `<textarea class="bcn-field" id="tplBody" rows="8" ${MANAGE ? '' : 'disabled'}>${esc(tpl.body)}</textarea>`)}
      <div class="af-set-tags">${TAGS.map((t) => `<span class="af-mono">${t}</span>`).join('')}</div>
      ${MANAGE ? `<div class="af-row" style="margin-top:8px;">${btn('Save template', 'tpl-save', { pg: tplP.id }, 'primary')}${tplWaiting.length ? btn(`Redraft ${num(tplWaiting.filter((x) => x.state === 'draft').length)} waiting`, 'tpl-redraft', { pg: tplP.id }, 'surface', { confirm: true }) : ''}</div>` : ''}`, 'New drafts start from this')
      + card('Message to your own customers', `<p class="af-muted">Used when you add somebody from People &gt; Your Customers. They already buy from you, so this one does not pitch them like a stranger.</p>
      ${field('Subject', input('custTplSubject', `${MANAGE ? '' : 'disabled'} maxlength="200" value="${esc(custTpl.subject)}"`))}
      ${field('Message', `<textarea class="bcn-field" id="custTplBody" rows="8" ${MANAGE ? '' : 'disabled'}>${esc(custTpl.body)}</textarea>`)}
      <div class="af-set-tags">${CUST_TAGS.map((t) => `<span class="af-mono">${t}</span>`).join('')}</div>
      ${MANAGE ? `<div class="af-row" style="margin-top:8px;">${btn('Save customer template', 'cust-tpl-save', { pg: tplP.id }, 'primary')}</div>` : ''}`, 'Your Customers drafts start from this'), !hasOutreachMessage(), true],
    ['notices', 'Emails SILO sent', (d.notifications || []).length, () => card('Emails to affiliates', table(noteCols, (d.notifications || []).slice(0, 15), 'Nothing sent yet.'), 'Sent by SILO'), !(d.notifications || []).length, true],
  ].filter(([, , , , hide]) => !hide);
  // Open on what is waiting, so the first thing seen is the first thing to do.
  if (!views.some(([k]) => k === S.commsTab)) S.commsTab = (views.find(([, , n, , , second]) => n && !second) || views[0] || [])[0] || 'lane';
  const chosenComms = views.find(([k]) => k === S.commsTab);
  const chipViews = views.filter(([k, , , , , second]) => !second || k === S.commsTab);
  // What the ··· menu offers: the views with no chip of their own. A program
  // with no message of its own has no template view, and the menu must not
  // offer a button that leads nowhere.
  S.commsSecondary = views.filter(([k, , , , , second]) => second && k !== S.commsTab).map(([k, label]) => [k, label]);
  const commsChips = `<div class="af-row af-subtab-row">${subtabs('Outreach', chipViews.map(([k, label, n]) => [k, label, n]), 'comms-tab', S.commsTab)}${
    MANAGE ? btn('···', 'comms-more', {}, 'ghost', { title: 'Template, SILO’s own emails and the CSV export', cls: 'af-more-btn' }) : ''}</div>`;
  // Sent, outcomes and export batches live on Records, not here: this
  // registers that Records group and renders nothing on Outreach.
  more('Message history', [
    d.affMessages && d.affMessages.length ? card('Emails to affiliates', table([
      { left: true, h: 'Affiliate', f: (m) => `${esc((d.affiliates || []).find((a) => a.id === m.affiliate_id)?.display_name || m.recipient_email)}<div class="af-muted">${esc(m.recipient_email)}</div>` },
      { left: true, h: 'Subject', f: (m) => esc(m.subject) },
      { left: true, h: 'State', f: (m) => pill(m.state === 'unknown' ? 'not confirmed' : m.state, m.state === 'sent' ? 'pos' : m.state === 'queued' || m.state === 'sending' ? '' : 'warn') },
      { h: 'When', f: (m) => esc(fmtTime(m.sent_at || m.created_at)) },
    ], d.affMessages.slice(0, 50), 'Nothing sent yet.'), `${num(d.affMessages.filter((m) => m.state === 'sent').length)} sent`) : '',
    card('Sent and outcomes', itemList(byState(['sent', 'replied', 'declined', 'bounced', 'signed_up']), (x) => `<article class="af-item af-item--compact" role="listitem"><div class="af-item-body"><div class="af-item-head">${who(x)} ${statusPill(x.state)}</div><div class="af-muted">Marked ${fmtTime(x.sent_marked_at)}${x.sent_via_app ? ` · via ${esc(x.sent_via_app)}` : ''}</div>${x.sent_evidence ? `<div class="af-kv-line">${esc(x.sent_evidence)}</div>` : ''}</div>${MANAGE && x.state === 'sent' ? `<div class="af-item-foot"><div class="af-actions">${btn('Asked to stop', 'draft-optout', { id: x.id }, 'danger', { confirm: true })}</div></div>` : ''}</article>`, 'Nothing sent yet.')),
    card('Export batches', itemList(d.batches, (b) => {
      // No fingerprint means the file was never built: the messages are
      // claimed and nobody has them. Say so, and offer the download.
      const stuck = !b.fingerprint && d.drafts.some((x) => x.batch_id === b.id && x.state === 'exported');
      return `<article class="af-item af-item--compact" role="listitem"><div class="af-item-body"><div class="af-item-head">${fmtTime(b.exported_at)} · ${num(b.row_count)} row(s)</div>${b.created_by_app ? `<div class="af-muted">Via ${esc(b.created_by_app)}</div>` : ''}${stuck ? '<div class="af-muted">Not downloaded. The messages are waiting in this batch.</div>' : ''}<div class="af-mono af-copy" style="font-size:11px;margin-top:4px;">${esc(b.fingerprint || '—')}</div></div>${stuck && MANAGE ? `<div class="af-item-foot"><div class="af-actions">${btn('Download it', 'batch-finish', { id: b.id }, 'primary')}</div></div>` : ''}</article>`;
    }, 'No exports yet.')),
  ]);
  $('outreachBody').innerHTML = [
    editing ? card('Edit message', `${field('Subject', input('edSubject', `value="${esc(editing.subject || '')}"`))}${field('Message ({signup_link} is replaced at export)', `<textarea class="bcn-field" id="edBody" rows="10">${esc(editing.body || '')}</textarea>`)}<div class="af-row" style="margin-top:8px;">${btn('Save', 'draft-save', { id: editing.id }, 'primary')}${btn('Close', 'draft-edit-close')}</div>`) : '',
    commsChips,
    // The chip is the heading, so the list under it has to show its empty
    // line rather than vanish the way a stacked card does.
    chosenComms?.[3]() || `<section class="af-surface"><header class="af-surface-head"><h2>${esc(chosenComms?.[1] || 'Outreach')}</h2></header><div class="af-surface-body">${empty('Nothing waiting here.')}</div></section>`,
  ].join('');
}

async function publishAdImage(path) {
  if (!IMG_PATH_RE.test(path) || !path.startsWith(`${CO}/`)) return null;
  const { data: blob, error } = await db.storage.from('ad-creative-images').download(path);
  if (error || !blob) throw new Error('Could not read that ad\'s picture. Try again, or share it without one later.');
  const up = await db.storage.from('affiliate-feed-images').upload(path, blob, { contentType: blob.type || undefined, upsert: false });
  // Content-addressed: the same file shared before is already there.
  if (up.error && !/exist|duplicate/i.test(up.error.message || '')) throw new Error(`Could not publish the picture: ${up.error.message}`);
  return db.storage.from('affiliate-feed-images').getPublicUrl(path).data.publicUrl;
}

// What the person pastes into their own AI (or sets as a daily task there).
const SEND_PROMPT = 'Using SILO, send my approved affiliate outreach by email from my own mailbox, then mark each one sent with where I sent it from. Creators with no email stay in SILO for me to message on social.';
// How a prospect may be reached. A creator: email if they have one, else a
// DM. A customer: by their CURRENT email consent (re-read, not the snapshot
// taken when they were added), so somebody who has since unsubscribed is
// never given an email draft (customerContactPath). Null: no way to reach.
// A creator who now has an email is reached by email: their waiting message
// moves from DM to email (sent ones keep their history) -- unless they are a
// customer who unsubscribed, who stays on DM. Answers how many moved.
async function moveWaitingToEmail(x) {
  if (!x?.contact_email || (await prospectContact(x))?.channel !== 'email') return 0;
  const r = must(await db.from('affiliate_outreach_drafts').update({ channel: 'email', recipient_email: x.contact_email })
    .eq('company_entity_id', CO).eq('prospect_id', x.id).in('state', ['draft', 'approved']).select('id'));
  return r?.length || 0;
}
async function prospectContact(x) {
  if (!x) return null;
  if (x.source !== 'customer') {
    return x.contact_email ? { channel: 'email', email: x.contact_email, handle: null } : { channel: 'dm', email: null, handle: x.handle || x.profile_url };
  }
  let consent = x.evidence?.email_consent_state ?? null;
  const key = x.evidence?.customer_key;
  if (key) {
    const r = await db.from('company_customer_profiles').select('email_consent_state')
      .eq('company_entity_id', CO).eq('customer_key', key).maybeSingle();
    if (r.error) throw r.error;
    if (r.data) consent = r.data.email_consent_state;
  }
  return customerContactPath({ email_lc: x.contact_email, email_consent_state: consent }, x.evidence?.social || null, S.d?.suppressions || []);
}
// A creator with no public email is reached by a DM the person sends by hand
// (Blake, 2026-11-17: "use social or email to connect"). SILO sends nothing.
const isDm = (x) => x.channel !== 'email' || !x.recipient_email;
function dmText(x) {
  const p = progOf(x) || prog();
  const join = p?.intake_mode === 'open' && p.slug ? applyUrl(location.origin, CO, p.slug) : "reply with your email and I'll send your invite link";
  return String(x.body || '').split('{signup_link}').join(join);
}
// Move freshly written drafts to 'approved' with the same stamp the Approve
// button used to make. Returns how many moved; a refusal is not an error,
// because the message exists either way and the list shows what happened.
// Matched on the prospect rather than on the id the insert handed back:
// draft-create only writes when that person has no live draft, so their one
// draft is this one, and nothing depends on what the insert returned.
async function approveDrafts(prospectId) {
  try {
    const rows = await updateRows('affiliate_outreach_drafts',
      { state: 'approved', approved_by: me.id, approved_at: new Date().toISOString() },
      { prospect_id: prospectId, state: 'draft' });
    return rows.length;
  } catch { return 0; }
}
// Mark messages as sent by hand, from 'draft', 'approved' or 'exported'. A draft that was
// never approved is approved by the same press: somebody sending a message
// themselves has made that decision, and the two facts are stamped with the
// same person and time rather than left half-recorded (Blake 2026-11-24).
async function markSentByHand(ids) {
  const stamp = new Date().toISOString();
  let n = 0;
  const failed = [];
  for (const id of ids) {
    const x = S.d.drafts.find((r) => r.id === id);
    if (!x || !['draft', 'approved', 'exported'].includes(x.state)) continue;
    const plat = PLATFORM_NAMES[S.d.prospectById[x.prospect_id]?.platform] || 'social';
    // The evidence line is written for them. Typing where you sent it was the
    // chore that kept exported rows open for weeks; a note is still possible
    // from the row's Edit, it is just no longer the price of marking it sent.
    const how = isDm(x) ? `Sent by DM on ${plat}`
      : x.state === 'exported' ? `Sent by email after the CSV export of ${fmtDate(x.exported_at)}`
        : 'Sent by email by hand';
    try {
      const rows = await updateRows('affiliate_outreach_drafts', {
        state: 'sent',
        approved_by: x.approved_by || me.id,
        approved_at: x.approved_at || stamp,
        sent_marked_by: me.id,
        sent_marked_at: stamp,
        sent_evidence: how,
      }, { id, state: x.state });
      // Remembered so the row stays on To send with an Undo for a minute.
      // Keyed by the id this pass asked for, not by what the update returned.
      if (rows.length) S.justSent[id] = { at: Date.now(), was: x.state };
      n += rows.length;
    } catch (e) {
      failed.push(friendly(e));
    }
  }
  if (!n && failed.length) throw new Error(failed[0]);
  return n;
}
const CODES_PROMPT = 'Using SILO, create every affiliate code and product code waiting for Shopify in my Shopify store, exactly as SILO describes each one, then mark each one created in SILO.';
function aiCodesBlock(apps) {
  const can = (apps || []).filter((a) => a.canCode);
  if (can.length) return `<div class="af-ai-tab-hint" id="aiCodesHow"><span class="af-muted">A connected MCP client with codes allowed may create Shopify codes when it can reach Shopify—SILO only sees what you allowed on the connection.</span>${btn('Copy agent prompt', 'copy-codes-prompt', {}, 'surface')}</div>`;
  return '<p class="af-muted" id="aiCodesHow">Want codes made for you? <a href="../settings-connect-ai.html">Connect your AI</a> and allow “create affiliate codes”.</p>';
}

function aiSendBlock(apps) {
  const send = (apps || []).filter((a) => a.canSend);
  // Plain words (Blake 2026-12-02: the handoff is powerful for email but was
  // not landing). What it does, from the person's side, in one line.
  if (send.length) return `<div class="af-ai-tab-hint" id="aiSendHow"><span class="af-muted">Your AI sends these from your own mailbox and ticks them off here.</span>${btn('Copy prompt', 'copy-send-prompt', {}, 'surface')}</div>`;
  return '<p class="af-muted" id="aiSendHow">Let your AI send these from your email. It sends from your own mailbox and ticks them off here.</p>';
}

// ── Product seeding ──────────────────────────────────────────────────────
// An affiliate asks for a product at the seeding price; approving makes a
// one-use code for that product, which SILO makes in Shopify and emails to
// that person only. Selling the multiple pays the purchase back through the ledger.
async function seedDecide(ids, approve) {
  const { data, error } = await db.rpc('affiliate_seed_decide', { p_claims: ids, p_approve: approve });
  if (error) throw new Error(error.message.replace(/^affiliate_seed_\w+:\s*/, ''));
  const n = Number(data?.decided || 0); const skipped = Number(data?.skipped || 0);
  const tail = skipped ? `, ${num(skipped)} skipped (no email on file, or already answered)` : '';
  if (!approve) return `${num(n)} declined${tail}.`;
  // SILO makes each approved product code in Shopify and emails it to that
  // affiliate. One it cannot make waits on the To do list.
  let made = '';
  try { made = ' ' + shopifyCodesMessage((await invoke('affiliate-invite', { action: 'create_shopify_codes', seed_ids: ids }))?.results || []); }
  catch (e) { made = ` Codes not made yet: ${e.message}`; }
  return `${num(n)} approved${tail}.${made}`;
}
function seedsCard() {
  // On People the rows are every program's; the program-level switches then
  // read as "any program has it on".
  const d = S.d; const p = companyMulti() ? null : prog();
  const on = p ? !!p.seeding_enabled : S.programs.some((x) => x.seeding_enabled);
  if (!d.seeds || (!d.seeds.length && !on)) return '';
  const order = { requested: 0, approved: 1, code_ready: 2, purchased: 3, earned: 4 };
  const rows = [...d.seeds].sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9));
  const row = (c) => {
    const v = seedView(c); const a = d.affById[c.affiliate_id];
    const m = (x) => formatMoney(x, c.currency || (progOf(c) || p)?.currency);
    const bar = v.pct === null ? '' : `<div class="af-seed-prog"><span class="af-seed-bar"><i style="width:${Math.max(2, v.pct)}%"></i></span><span class="af-mono">${m(c.progress_cents ?? 0)} / ${m(c.goal_cents)}</span></div>`;
    const acts = !MANAGE ? '' : c.state === 'requested'
      ? btn('Approve', 'seed-decide', { id: c.id, ok: '1' }, 'primary') + btn('Decline', 'seed-decide', { id: c.id, ok: '0' }, 'surface')
      : ['approved', 'code_ready', 'purchased'].includes(c.state) ? btn('Cancel', 'seed-cancel', { id: c.id }, 'surface', { confirm: true }) : '';
    const sub = [c.code ? `<span class="af-mono">${esc(c.code)}</span>` : '', c.note ? esc(c.note) : '', c.seed_order_number ? `Order ${esc(c.seed_order_number)}` : ''].filter(Boolean).join(' · ');
    return `<article class="af-item af-item--compact" role="listitem"><div class="af-item-body">
      <div class="af-item-head">${esc(c.product_title)} · ${esc(a?.display_name || '—')} ${pill(v.label, v.tone)}</div>
      ${sub ? `<div class="af-kv-line">${sub}</div>` : ''}${bar}</div>${acts ? `<div class="af-item-foot">${acts}</div>` : ''}</article>`;
  };
  const asks = rows.filter((x) => x.state === 'requested');
  const live = rows.filter((x) => ['approved', 'code_ready', 'purchased'].includes(x.state));
  const done = rows.filter((x) => !['requested', 'approved', 'code_ready', 'purchased'].includes(x.state));
  const meta = !p ? '' : p.seeding_enabled ? `${esc(Number(p.seed_discount_percent))}% off · sell ${esc(Number(p.seed_multiple))}×` : 'Off';
  // A product the company shared is approved as it is asked for
  // (20261120030000), so "To decide" only ever holds products an affiliate
  // named themselves.
  const sharedNote = on
    ? `<p class="af-muted">A product you shared on Share is sent as soon as it is asked for.${info('Sharing the product is the decision. Only a product an affiliate names themselves waits for you here.')}</p>`
    : '';
  const acts = MANAGE ? [['Approve selected', 'q-seed-ok', 'primary'], ['Decline selected', 'q-seed-no']] : [];
  return surface('Products', [
    sharedNote,
    asks.length ? `<h3 class="af-settings-title">They asked for · ${num(asks.length)}</h3>${queue('seeds', asks, row, acts, '')}` : '',
    live.length ? `<h3 class="af-settings-title">In progress · ${num(live.length)}</h3>${itemList(live, row)}` : '',
    done.length ? `<h3 class="af-settings-title">Finished · ${num(done.length)}</h3>${itemList(done, row)}` : '',
    rows.length ? '' : empty('Nothing yet. Affiliates ask from their portal.'),
  ].join(''), meta);
}

// ── Content ──────────────────────────────────────────────────────────────
// What affiliates made for the brand (20261117050000). Use = the brand picked
// it, and pays the program's content bonus once through the normal payout
// approval. Nothing is decided without a press.
async function contentDecide(ids, decision) {
  if (!ids.length) return 'Tick at least one.';
  const { data, error } = await db.rpc('affiliate_content_decide', { p_ids: ids, p_decision: decision });
  if (error) throw new Error(error.message.replace(/^affiliate_content_\w+:\s*/, ''));
  qsel('content').clear();
  const n = Number(data?.decided || 0); const skipped = Number(data?.skipped || 0); const paid = Number(data?.bonus_cents || 0);
  // The bonuses are each program's own money; two currencies are never added.
  const curs = [...new Set((S.d.content || []).filter((x) => ids.includes(x.id)).map((x) => progOf(x)?.currency || 'USD'))];
  const word = { approve: 'kept', use: 'bought', decline: 'marked not used' }[decision];
  return `${num(n)} ${word}.${paid ? ` ${curs.length === 1 ? `${money(paid, curs[0])} in bonuses` : 'Bonuses'} added; it pays with the next payout.` : ''}${skipped ? ` ${num(skipped)} skipped (already decided).` : ''}`;
}
// "Submitted / approved / used" read as three decisions about the same post
// (Blake 2026-11-20: "approved pending picked is a bit odd"). The states are
// unchanged in the database; on screen they say what has happened to it.
// A used post is one the brand bought (Blake 2026-11-25 mockup: "Purchased").
const CONTENT_PILL = { submitted: ['New', 'accent'], approved: ['Kept', 'accent'], used: ['Purchased', 'pos'], declined: ['Not used', ''] };
const CONTENT_FILTERS = [['new', 'New', ['submitted']], ['kept', 'Kept', ['approved']], ['paid', 'Purchased', ['used']], ['no', 'Not used', ['declined']], ['all', 'All', null]];
const CONTENT_VIEW_KEY = 'silo_af_content_view';
function readContentView() { try { return localStorage.getItem(CONTENT_VIEW_KEY) === 'list' ? 'list' : 'tiles'; } catch { return 'tiles'; } }
// An Instagram or TikTok link is drawn with the platform's own public embed
// (2026-12-28): neither gives out a picture to store. A TikTok short link
// carries no post id, so it waits in S.embedIds until TikTok has named it.
function linkEmbed(x) {
  const e = postEmbed(x.link_url);
  return e?.resolve ? tiktokEmbed(S.embedIds?.get(x.link_url)) : e;
}
// Sandboxed so an embed can never take this page somewhere else.
const embedFrame = (x, src, title, extra) => `<iframe data-embed="${esc(x.id)}" src="${esc(src)}" title="${esc(title)}" loading="lazy" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox" ${extra}></iframe>`;
// Drawing a list again would load every embed again: one tick would blank the
// wall. The frames already on screen are carried over where the browser can
// move a live frame (moveBefore); elsewhere they simply load again.
function keepEmbeds(host, draw) {
  const old = [...host.querySelectorAll('iframe[data-embed]')];
  if (!old.length || typeof host.moveBefore !== 'function') { draw(); return; }
  const park = document.createElement('div');
  park.hidden = true;
  document.body.appendChild(park);
  const have = new Map();
  for (const f of old) { park.moveBefore(f, null); have.set(`${f.dataset.embed} ${f.getAttribute('src')}`, f); }
  try {
    draw();
    for (const f of host.querySelectorAll('iframe[data-embed]')) {
      const was = have.get(`${f.dataset.embed} ${f.getAttribute('src')}`);
      if (was) { f.parentNode.moveBefore(was, f); f.remove(); }
    }
  } finally { park.remove(); }
}
// TikTok's own public lookup, once per link per page load. Fail-soft: the
// tile keeps saying TikTok and the link still opens.
async function ensurePostEmbeds() {
  S.embedIds ||= new Map();
  const want = [...new Set((S.d?.content || []).filter((x) => x.kind === 'link' && postEmbed(x.link_url)?.resolve).map((x) => x.link_url))].filter((l) => !S.embedIds.has(l));
  if (!want.length) return;
  want.forEach((l) => S.embedIds.set(l, null));
  // Each post is drawn as its own answer lands: one that stalls holds up no
  // other. Answers that land together share a redraw.
  let due = 0;
  const show = () => {
    due = 0;
    if (S.tab === 'share' && S.shareTab === 'content') render();
    showOpenEmbed();
  };
  await Promise.all(want.map(async (l) => {
    try {
      const r = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(l)}`, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10000) });
      const id = r.ok ? (await r.json())?.embed_product_id : null;
      if (tiktokEmbed(id)) { S.embedIds.set(l, String(id)); due ||= setTimeout(show, 50); }
    } catch { /* no picture: the row still shows */ }
  }));
}
const openEmbed = (x, em) => `<div class="af-copen-media af-copen-media--${em.platform.toLowerCase()}">${embedFrame(x, em.open, `${em.platform} post`, 'allow="fullscreen; encrypted-media" allowfullscreen')}</div>`;
// A post opened before its id was known gets its player added above what is
// already there: redrawing the dialog would lose a price being typed.
function showOpenEmbed() {
  const body = $('afDialogBody');
  const x = S.contentOpen && S.dlgKey?.startsWith(`post:${S.contentOpen}:`) ? (S.d?.content || []).find((y) => y.id === S.contentOpen) : null;
  const em = x?.kind === 'link' && !x.thumbnail_url ? linkEmbed(x) : null;
  if (em?.open && !body.querySelector('.af-copen-media')) body.insertAdjacentHTML('afterbegin', openEmbed(x, em));
}
// What one post is, for the tile: the file, the platform's own thumbnail for
// a YouTube link, the platform's embed, else the platform's name.
function postMedia(x, big = false) {
  const d = S.d;
  const open = big ? '' : `data-act="content-open" data-id="${esc(x.id)}"`;
  const tag = big ? 'div' : 'button';
  const attrs = big ? '' : `type="button" ${open}`;
  const st = postStats(x);
  const dur = `<span class="af-ctile-dur af-mono"${st.seconds === null ? ' hidden' : ''}>${esc(clockDuration(st.seconds))}</span>`;
  if (x.kind === 'link') {
    const plat = postPlatform(x.link_url) || 'Link';
    if (x.thumbnail_url) return `<${tag} class="af-ctile-media" ${attrs} aria-label="Open this post"><img class="af-content-media" src="${esc(x.thumbnail_url)}" alt="" loading="lazy" referrerpolicy="no-referrer" /><span class="af-ctile-play" aria-hidden="true">▶</span>${dur}</${tag}>`;
    const em = linkEmbed(x);
    // The frame is only a picture here: the button over it takes the press.
    if (em?.tile && !big) return `<div class="af-ctile-media af-ctile-media--embed af-ctile-media--${em.platform.toLowerCase()}">${embedFrame(x, em.tile, `${plat} post`, 'tabindex="-1" aria-hidden="true" scrolling="no"')}<button type="button" class="af-ctile-open" ${open} aria-label="Open this post"></button></div>`;
    return `<${tag} class="af-ctile-media af-ctile-media--none" ${attrs} aria-label="Open this post">${esc(em?.story ? `${plat} story` : plat)}</${tag}>`;
  }
  const u = d.contentUrl?.[x.storage_path];
  const video = /^video\//.test(x.file_type || '');
  if (!u) return `<${tag} class="af-ctile-media af-ctile-media--none" ${attrs} aria-label="Open this post">${video ? 'Video' : 'Photo'}</${tag}>`;
  return `<${tag} class="af-ctile-media" ${attrs} aria-label="Open this ${video ? 'video' : 'photo'}">${video
    ? `<video class="af-content-media" src="${esc(u)}#t=0.1" muted playsinline preload="metadata"></video><span class="af-ctile-play" aria-hidden="true">▶</span>${dur}`
    : `<img class="af-content-media" src="${esc(u)}" alt="" loading="lazy" />`}</${tag}>`;
}
// Views and engagement only where SILO measured them; blank otherwise.
function postNumbers(x) {
  const st = postStats(x);
  const parts = [st.views !== null ? `${compactCount(st.views)} views` : '', st.eng !== null ? `${(st.eng * 100).toFixed(1)}% eng.` : ''].filter(Boolean);
  return parts.join(' · ');
}
const postWho = (x) => S.d.affById[x.affiliate_id];
const postHandle = (a) => (a?.handle ? `@${String(a.handle).replace(/^@/, '')}` : '');
// What the post can still have done to it, by the server's own rules.
function postMoney(x) {
  const p = progOf(x) || prog(); const bonus = Number(p.content_bonus_cents || 0); const cur = p.currency || 'USD';
  const live = ['submitted', 'approved'].includes(x.state);
  return { bonus, cur, live, canBuy: MANAGE && live && (!bonus || MONEY), canOffer: MANAGE && MONEY && live, open: offerOpen(x) };
}
function postStatePill(x) {
  if (x.state === 'used' && x.bonus_cents) return pill(`✓ Purchased ${formatMoney(x.bonus_cents, x.currency)}`, 'pos');
  if (offerOpen(x)) return pill(`Offered ${formatMoney(x.offer_cents, x.offer_currency)}`, 'warn');
  const [label, tone] = CONTENT_PILL[x.state] || [x.state, ''];
  return pill(label, tone);
}
function postButtons(x) {
  const m = postMoney(x);
  return [
    m.canBuy && m.bonus ? btn(`Buy ${money(m.bonus, m.cur)}`, 'content-decide', { id: x.id, k: 'use' }, 'primary', { confirm: true }) : '',
    m.canOffer ? btn(m.open ? 'Change offer' : 'Offer', 'content-offer-open', { id: x.id }, 'ghost') : '',
  ].join('');
}
// Numbers for the YouTube posts on screen, once per page load: the video's
// own public counts, read by SILO with the official API. Fail-soft: no key,
// no quota, no numbers.
// Each post is asked about once per page load, by its own id, in batches of
// 50 (the API's limit), so every unmeasured post the page holds gets a turn,
// however many a program has, and no program can use up another's.
const STATS_BATCH = 50;
async function ensureContentStats() {
  S.contentStatsAsked ||= new Set();
  const want = (S.d?.content || []).filter((x) => postNeedsStats(x) && !S.contentStatsAsked.has(x.id)).map((x) => x.id);
  if (!want.length) return;
  want.forEach((id) => S.contentStatsAsked.add(id));
  let updated = 0;
  try {
    for (let i = 0; i < want.length; i += STATS_BATCH) {
      const out = await invoke('affiliate-research', { action: 'content_stats', ids: want.slice(i, i + STATS_BATCH) });
      if (out?.unavailable) break;
      updated += Number(out?.updated) || 0;
    }
  } catch { /* numbers are extra; the posts are the point */ }
  if (!updated) return;
  try {
    const { data } = await db.from('affiliate_content_submissions').select('id, view_count, like_count, comment_count, duration_seconds, thumbnail_url, stats_at')
      .eq('company_entity_id', CO).in('id', want);
    const byId = new Map((data || []).map((r) => [r.id, r]));
    S.d.content = S.d.content.map((x) => ({ ...x, ...(byId.get(x.id) || {}) }));
    if (S.tab === 'share' && S.shareTab === 'content') render();
  } catch { /* numbers are extra; the posts are the point */ }
}
function contentCard() {
  const d = S.d;
  if (!d.content) return '';
  // One tile: the post, who sent it, its numbers, where it stands. The
  // caption and the link are in the opened view (Blake 2026-11-23); the tile
  // OPENS the post rather than leaving for a new tab.
  const row = (x) => {
    const a = postWho(x);
    const nums = postNumbers(x);
    return `<article class="af-ctile" role="listitem">${postMedia(x)}
      <div class="af-ctile-txt"><div class="af-ctile-who">${listThumb({ name: a?.display_name, email: a?.contact_email }, affiliatePhotoUrl(a || {}))}<span class="af-ctile-name">${esc(postHandle(a) || a?.display_name || '—')}</span></div>
      ${anyNums ? `<div class="af-ctile-nums af-mono">${nums ? esc(nums) : '&nbsp;'}</div>` : ''}
      <div class="af-ctile-foot">${postStatePill(x)}<span class="af-muted">${fmtDate(x.submitted_at)}</span></div>${progTag(x.program_id) ? `<div class="af-ctile-prog">${progTag(x.program_id)}</div>` : ''}
      ${(() => { const b = postButtons(x); return b ? `<div class="af-ctile-acts">${b}</div>` : ''; })()}</div></article>`;
  };
  const counts = Object.fromEntries(CONTENT_FILTERS.map(([k, , states]) => [k, states ? d.content.filter((x) => states.includes(x.state)).length : d.content.length]));
  // Open on whichever list has something waiting, so the first thing on
  // screen is the thing to do.
  const want = S.contentFilter || (counts.new ? 'new' : 'all');
  const states = (CONTENT_FILTERS.find(([k]) => k === want) || [])[2];
  const sortK = S.contentSort || 'new';
  const list = sortPosts(states ? d.content.filter((x) => states.includes(x.state)) : d.content, sortK);
  // The numbers are drawn only when a post on screen has some.
  const anyNums = shareCap(list).some((x) => postNumbers(x));
  const chips = CONTENT_FILTERS.filter(([k]) => k === 'all' || counts[k])
    .map(([k, label]) => `<button type="button" class="bcn-btn af-filter-chip${k === want ? ' af-filter-chip--on bcn-btn--primary' : ''}" data-act="content-filter" data-f="${k}">${esc(label)} <span class="af-mono">${num(counts[k])}</span></button>`).join('');
  const sortSel = `<select class="bcn-field af-content-sort" id="contentSort" aria-label="Sort posts">${POST_SORTS.map(([k, l]) => `<option value="${k}"${k === sortK ? ' selected' : ''}>Sort: ${esc(l)}</option>`).join('')}</select>`;
  const view = S.contentView || readContentView();
  const viewTog = `<div class="af-view-toggle" role="group" aria-label="View">${[['tiles', 'Tiles'], ['list', 'List']].map(([v, label]) => `<button type="button" class="bcn-btn${view === v ? ' bcn-btn--primary' : ' bcn-btn--ghost'}" data-act="content-view" data-v="${v}" aria-pressed="${view === v}">${label}</button>`).join('')}</div>`;
  // Paying the bonus is a money decision: only payout approvers. Each post
  // pays its own program's bonus, so ticks across programs that pay
  // differently show what they add up to.
  const ticked = list.filter((x) => qsel('content').has(x.id));
  const buys = (ticked.length ? ticked : list).filter((x) => postMoney(x).live).map(postMoney);
  const bonus = buys.reduce((n, m) => n + m.bonus, 0);
  const canUse = MANAGE && (!bonus || MONEY);
  const byCur = {}; for (const m of buys) if (m.bonus) byCur[m.cur] = (byCur[m.cur] || 0) + m.bonus;
  const payLabel = !bonus ? 'Mark as used'
    : new Set(buys.map((m) => `${m.bonus} ${m.cur}`)).size === 1 ? `Buy ${money(buys[0].bonus, buys[0].cur)} each`
      : `Buy ${num(buys.length)} for ${Object.entries(byCur).map(([c, n]) => money(n, c)).join(' + ')}`;
  // The same rule as one post's own buttons: on a list of declined posts the
  // only thing the server will do is keep them, and a bought post is final.
  const acts = !MANAGE ? [] : [
    ...(canUse && !['paid', 'no'].includes(want) ? [[payLabel, 'q-content-use', 'primary', { confirm: bonus > 0 }]] : []),
    ...(['new', 'all', 'no'].includes(want) ? [[want === 'no' ? 'Keep after all' : 'Keep', 'q-content-ok']] : []),
    ...(!['paid', 'no'].includes(want) ? [['Not used', 'q-content-no']] : []),
  ];
  const emptyText = want === 'new' ? 'Nothing new. Affiliates post from their portal.' : 'Nothing here.';
  const cols = [
    { h: 'Post', f: (x) => `<span class="af-ctile af-ctile--row">${postMedia(x)}</span>` },
    { h: 'Creator', left: true, f: (x) => { const a = postWho(x); return `<span class="af-ctile-who">${listThumb({ name: a?.display_name, email: a?.contact_email }, affiliatePhotoUrl(a || {}))}<span>${esc(a?.display_name || '—')}${postHandle(a) ? ` <span class="af-muted">${esc(postHandle(a))}</span>` : ''}</span></span>`; } },
    ...(S.programs.length > 1 ? [{ h: 'Program', left: true, f: (x) => progTag(x.program_id) }] : []),
    ...(anyNums ? [
    { h: 'Views', num: true, f: (x) => { const v = postStats(x).views; return v === null ? '' : esc(compactCount(v)); } },
    { h: 'Eng.', num: true, f: (x) => { const e = postStats(x).eng; return e === null ? '' : `${(e * 100).toFixed(1)}%`; } },
    ] : []),
    ...(shareCap(list).some((x) => postStats(x).seconds !== null) ? [{ h: 'Length', num: true, f: (x) => esc(clockDuration(postStats(x).seconds)) }] : []),
    { h: 'Sent', f: (x) => `<span class="af-cdate">${fmtDate(x.submitted_at)}</span>` },
    { h: 'Status', f: (x) => postStatePill(x) },
    { h: '', f: (x) => `<span class="af-row-acts">${postButtons(x)}${btn('Open', 'content-open', { id: x.id }, 'ghost')}</span>` },
  ];
  const body = view === 'list'
    ? queueTable('content', shareCap(list), cols, acts, emptyText)
    : queue('content', shareCap(list), row, acts, emptyText, { grid: true });
  const inView = S.lens === ALL_LENS ? openPrograms() : S.programs.filter((x) => x.id === S.lens);
  const price = (x) => (Number(x.content_bonus_cents) ? money(x.content_bonus_cents, x.currency || 'USD') : 'no set price');
  const prices = [...new Set(inView.map(price))];
  const meta = prices.length > 1 ? inView.map((x) => `${x.name} ${price(x)}`).join(', ')
    : !prices.length || prices[0] === 'no set price' ? 'No set price for posts' : `A post you buy earns ${prices[0]}`;
  queueMicrotask(() => { ensureContentStats(); ensurePostEmbeds(); ensureContentUrls(d, shareCap(list)); });
  return surface('Posts from affiliates', [
    `<div class="af-filter-bar">${chips}<span class="af-filter-gap"></span>${sortSel}${viewTog}${info('Affiliates share posts from their own portal. Buy one at the program price, or offer a price for one post: they accept in their portal and it pays with their next payout. Views come from YouTube for YouTube links; other posts have no numbers SILO can read, so they stay blank.')}</div>`,
    body,
    shareMore(list.length),
  ].join(''), meta);
}
// A post on its own, big enough to actually look at, with the decisions for
// that one post. The wall is for picking which one to open; this is where a
// post is judged (Blake 2026-11-23).
function contentOpenBody(x) {
  const d = S.d;
  const a = postWho(x);
  const m = postMoney(x);
  const u = x.kind === 'link' ? null : d.contentUrl?.[x.storage_path];
  const video = /^video\//.test(x.file_type || '');
  const em = x.kind === 'link' ? linkEmbed(x) : null;
  const big = x.kind === 'link'
    ? `${x.thumbnail_url ? `<div class="af-copen-media">${postMedia(x, true)}</div>`
      : em?.open ? openEmbed(x, em)
        : em?.story ? '<p class="af-muted">Instagram removes a story after a day, so there may be nothing left to see. Ask them to upload the photo or video.</p>' : ''}<p>${ext(x.link_url, x.link_url)}</p>`
    : u
      ? `<div class="af-copen-media">${video
          ? `<video src="${esc(u)}" controls playsinline preload="metadata"></video>`
          : `<img src="${esc(u)}" alt="" />`}</div>`
      : `<p class="af-muted">The ${video ? 'video' : 'photo'} could not be loaded. It is still on file.</p>`;
  const act = (lbl, k, kind, opts) => btn(lbl, 'content-decide', { id: x.id, k }, kind, opts);
  // Only what the server will actually do to a post in THIS state
  // (affiliate_content_decide, 20261117050000): a declined post can only be
  // kept, a bought one is final, and one still uploading is nobody's
  // decision yet. Offering the rest made the button do nothing.
  const acts = !MANAGE ? '' : [
    ...(m.canBuy ? [act(m.bonus ? `Buy ${money(m.bonus, m.cur)}` : 'Mark as used', 'use', 'primary', { confirm: m.bonus > 0 })] : []),
    ...(['submitted', 'declined'].includes(x.state) ? [act(x.state === 'declined' ? 'Keep after all' : 'Keep', 'approve')] : []),
    ...(m.live ? [act('Not used', 'decline')] : []),
  ].join('');
  const cur = m.cur;
  // An offer is a payment once accepted, so only payout approvers make one.
  const offerBox = !m.canOffer ? '' : `<div class="af-offer-box" id="offerBox">
      <div class="af-row">${field(m.open ? `Offer sent: ${formatMoney(x.offer_cents, x.offer_currency)}. Change it` : 'Offer a price for this post', `<div class="af-set-unit">${input('offerAmt', `inputmode="decimal" placeholder="350" value="${m.open ? esc(String(Number(x.offer_cents) / minorUnits(x.offer_currency))) : ''}"`)}<span>${esc(cur)}</span></div>`)}
      ${btn(m.open ? 'Update offer' : 'Send offer', 'content-offer', { id: x.id }, 'primary')}${m.open ? btn('Withdraw', 'content-offer-withdraw', { id: x.id }, 'ghost') : ''}</div>
      <p class="af-muted">${esc(a?.display_name || 'They')} accept${a?.display_name ? 's' : ''} or decline${a?.display_name ? 's' : ''} it in their portal. Nothing is owed until they accept; then it pays with their next payout. Keep, Not used or Buy on this post withdraws an open offer.</p></div>`;
  const offerNote = x.offer_state === 'declined' ? `<p class="af-muted">They declined the ${esc(formatMoney(x.offer_cents, x.offer_currency))} offer.</p>`
    : x.offer_state === 'accepted' ? `<p class="af-muted">They accepted the ${esc(formatMoney(x.offer_cents, x.offer_currency))} offer.</p>` : '';
  const nums = postNumbers(x);
  const st = postStats(x);
  return `${big}
    <div class="af-ctile-who" style="margin-top:10px;">${listThumb({ name: a?.display_name, email: a?.contact_email }, affiliatePhotoUrl(a || {}))}<strong>${esc(a?.display_name || '—')}</strong>${postHandle(a) ? `<span class="af-muted">${esc(postHandle(a))}</span>` : ''}${S.programs.length > 1 ? pill(progName(x.program_id)) : ''}${postStatePill(x)}</div>
    <div class="af-muted">${fmtDate(x.submitted_at)}${nums ? ` · <span class="af-mono">${esc(nums)}</span>` : ''}${st.seconds !== null ? ` · ${esc(clockDuration(st.seconds))}` : ''}${x.stats_source === 'youtube_api' && x.stats_at ? ` · from YouTube, ${fmtDate(x.stats_at)}` : ''}</div>
    ${x.caption ? `<p>${esc(x.caption)}</p>` : ''}
    ${offerNote}${offerBox}
    ${u ? `<p class="af-muted">${ext(u, video ? 'Open the video on its own' : 'Open the photo on its own')}</p>` : ''}
    ${dlgFoot(`${acts}${btn('Close', 'dialog-close')}`)}`;
}
async function contentOffer(id, cents) {
  const { data, error } = await db.rpc('affiliate_content_offer', { p_id: id, p_cents: cents });
  if (error) throw new Error(error.message.replace(/^affiliate_content_\w+:\s*/, ''));
  return data;
}

// ── Ask SILO, from Affiliate Studio (20261125230000) ──────────────────────
// The same Ask SILO, asked with workflow 'affiliate_studio': it knows it is on
// affiliates, reads this company's data under the asker's own RLS, and its
// usage is billed on the Affiliate Studio line. The answer names people in a
// silo-people block; each is looked up in what THIS page holds and shown as a
// row with the page's own buttons. An id the page does not hold is dropped.
// SILO suggests; every Shortlist / Not a fit / Do not contact is a press.
const ASK = { history: [], busy: false, answer: null, people: [], sources: [], error: null, customers: {} };
const ASK_WAIT_MS = 240000;
async function askSilo(question) {
  const { data: fresh } = await db.auth.getSession();
  const token = fresh?.session?.access_token;
  if (!token) throw new Error('Your sign-in has expired. Reload the page and sign in again.');
  const requestId = crypto.randomUUID ? crypto.randomUUID() : null;
  const history = [...ASK.history, { role: 'user', content: question }].slice(-8);
  const started = Date.now();
  const res = await fetch(`${cfg.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/silo-chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ history, workflow: 'affiliate_studio', company_entity_id: CO, ...(requestId ? { request_id: requestId, async: true } : {}) }),
  });
  let body = await res.json().catch(() => ({}));
  let status = Number(body?.http_status) || res.status;
  // A long answer is committed to silo_chat_responses and collected by id
  // (the asker's own row under RLS), as Ask SILO itself does.
  if (res.status === 202 && body?.pending && requestId) {
    let polls = 0; let got = null;
    while (Date.now() - started < ASK_WAIT_MS) {
      await new Promise((r) => setTimeout(r, polls < 10 ? 2000 : 4000));
      polls += 1;
      const { data, error } = await db.from('silo_chat_responses').select('http_status, response').eq('request_id', requestId).maybeSingle();
      if (error) break;
      if (data?.response) { got = data; break; }
    }
    if (!got) throw new Error('This is taking longer than expected. It may still finish; ask again in a minute.');
    body = got.response; status = Number(got.http_status) || 200;
  }
  if (status < 200 || status >= 300 || body?.error) throw new Error(body?.error || `Ask SILO could not answer (${status}).`);
  if (!body?.answer) throw new Error('No answer came back. Try again.');
  return { history, body };
}
async function askRun() {
  const q = val('askQ');
  if (!q || ASK.busy) return;
  ASK.busy = true; ASK.error = null; renderAsk();
  try {
    const { history, body } = await askSilo(q);
    const parsed = parseSiloPeople(body.answer);
    ASK.history = [...history, { role: 'assistant', content: body.answer }];
    ASK.question = q; ASK.answer = parsed.text; ASK.people = parsed.people;
    ASK.sources = askSources(body.queries_run);
    // Customer finds are not all on the page: read just the ones named, as
    // the asker, in the active company.
    const keys = parsed.people.filter((x) => x.kind === 'customer').map((x) => x.id);
    ASK.customers = {};
    if (keys.length) {
      const { data } = await db.from('affiliate_customer_social').select('customer_key, display_name, city, platform, handle, profile_url, followers, match_score, status, review')
        .eq('company_entity_id', CO).in('customer_key', keys);
      for (const r of data || []) ASK.customers[r.customer_key] = r;
    }
    const q2 = $('askQ'); if (q2) q2.value = '';
  } catch (e) { ASK.error = friendly(e); }
  finally { ASK.busy = false; renderAsk(); }
}
// One named person, from the page's own data, or null when it holds none.
function askPerson(x) {
  const d = S.d || {};
  if (x.kind === 'affiliate') {
    const a = d.affById?.[x.id]; if (!a) return null;
    return { name: a.display_name || a.contact_email || 'Affiliate', sub: [postHandle(a), progName(a.program_id)].filter(Boolean).join(' · '), photo: affiliatePhotoUrl(a), email: a.contact_email,
      tag: pill(a.status === 'active' ? 'Affiliate' : a.status, a.status === 'active' ? 'pos' : ''), acts: btn('···', 'aff-more', { id: a.id }, 'ghost', { title: 'More' }) };
  }
  if (x.kind === 'prospect') {
    const p = d.prospectById?.[x.id]; if (!p) return null;
    const open = ['new', 'qualified'].includes(p.status);
    const off = p.status === 'suppressed';
    return { name: p.display_name || p.handle || p.contact_email || 'Creator', sub: [p.handle, p.platform, p.followers ? `${compactCount(p.followers)} followers` : ''].filter(Boolean).join(' · '),
      photo: prospectPhotoUrl(p.evidence), email: p.contact_email,
      tag: pill(off ? 'Do not contact' : p.status === 'approved' || p.status === 'invited' ? 'Reaching out' : open ? 'Found' : p.status, off ? 'neg' : open ? 'accent' : ''),
      acts: !MANAGE || off ? '' : `${open ? `${btn('Reach out', 'prospect-status', { id: p.id, s: 'approved', pg: p.program_id }, 'primary')}${btn('Not a fit', 'prospect-status', { id: p.id, s: 'rejected', pg: p.program_id }, 'ghost')}` : ''}${btn('···', 'prospect-more', { id: p.id }, 'ghost', { title: 'More' })}` };
  }
  const c = ASK.customers[x.id]; if (!c || c.status === 'rejected') return null;
  const off = c.review === 'suppressed';
  return { name: c.display_name || c.handle || 'Customer', sub: [c.handle, c.platform, c.followers ? `${compactCount(c.followers)} followers` : '', c.city].filter(Boolean).join(' · '), photo: null, email: null,
    tag: pill(off ? 'Do not contact' : c.review === 'shortlisted' ? 'Reaching out' : c.review === 'not_fit' ? 'Not a fit' : 'Customer', off ? 'neg' : 'accent'),
    acts: !MANAGE || off ? '' : `${!c.review ? btn('Not a fit', 'ask-cust-notfit', { k: c.customer_key }, 'ghost') : ''}${btn('Open', 'ask-cust-open', { q: c.display_name || c.handle || '' }, 'ghost')}` };
}
// Light formatting for the answer: paragraphs, bullets and **bold**, all
// escaped first. The answer is text from the model, never markup.
function askText(t) {
  const lines = esc(t).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').split('\n');
  let html = ''; let inList = false;
  for (const l of lines) {
    const li = /^\s*[-*•]\s+(.*)$/.exec(l);
    if (li) { if (!inList) { html += '<ul>'; inList = true; } html += `<li>${li[1]}</li>`; continue; }
    if (inList) { html += '</ul>'; inList = false; }
    if (l.trim()) html += `<p>${l}</p>`;
  }
  return inList ? `${html}</ul>` : html;
}
function renderAsk() {
  const el = $('askBody'); if (!el) return;
  const rows = ASK.people.map((x) => ({ x, v: askPerson(x) })).filter((r) => r.v);
  const dropped = ASK.people.length - rows.length;
  const list = rows.length ? `<div class="af-ask-rows" role="list">${rows.map(({ x, v }) => `<div class="af-ask-row" role="listitem">
      ${listThumb({ name: v.name, email: v.email }, v.photo)}
      <div class="af-ask-who"><strong>${esc(v.name)}</strong>${v.sub ? `<span class="af-muted">${esc(v.sub)}</span>` : ''}${x.why ? `<span class="af-ask-why">${esc(x.why)}</span>` : ''}</div>
      ${v.tag}<span class="af-row-acts">${v.acts}</span></div>`).join('')}</div>` : '';
  el.innerHTML = [
    ASK.busy ? '<p class="af-muted af-ask-busy">SILO is reading your data…</p>' : '',
    ASK.error ? `<p class="bcn-status bcn-status--neg">${esc(ASK.error)}</p>` : '',
    !ASK.busy && ASK.answer ? `<div class="af-ask-answer">${ASK.question ? `<p class="af-muted">${esc(ASK.question)}</p>` : ''}${askText(ASK.answer)}</div>${list}${
      dropped ? `<p class="af-muted">${num(dropped)} named ${dropped === 1 ? 'person is' : 'people are'} not on this page, so ${dropped === 1 ? 'is' : 'are'} not shown.</p>` : ''}${
      ASK.sources.length ? `<div class="af-ask-src"><span class="af-muted">Read</span>${ASK.sources.map((x) => pill(x)).join('')}</div>` : ''}
      <div class="af-ask-foot"><span class="af-muted">SILO suggests; nothing is changed until you press a button.</span>${btn('Clear', 'ask-clear', {}, 'ghost')}</div>` : '',
  ].join('');
  el.hidden = !(ASK.busy || ASK.error || ASK.answer);
  const go = $('askGo'); if (go) { go.disabled = ASK.busy; go.textContent = ASK.busy ? 'Asking…' : 'Ask'; }
}
$('askForm')?.addEventListener('submit', (ev) => { ev.preventDefault(); askRun(); });

// The one store this program sells through: its own pick, else the company's
// only store. Null means the company has several and the program has not said
// which, and then nothing is filtered -- a guess would hide real products.
function programShop(p = prog()) {
  const picked = Array.isArray(p?.shop_domains) ? p.shop_domains.filter(Boolean) : [];
  if (picked.length === 1) return picked[0];
  const st = Array.isArray(S.d?.stores) ? S.d.stores : [];
  return picked.length ? null : (st.length === 1 ? st[0] : null);
}
// The program store's name for a message, or a plain word when there is none.
const shopLabel = (p) => { const sh = programShop(p); return sh ? storeName(sh) : 'this program\u2019s store'; };
// Search the PROGRAM STORE'S OWN product list, not the company-wide one.
// The same product carries a different handle in different stores -- the main
// store calls 6432 Men's `6432-t-shirt` while the retail stores call it
// `6432` -- and a product code can only be made against the handle its own
// store uses. `products_master` is one row per company and keeps whichever
// handle it saw, so searching it offers handles the program's store cannot
// make a code for, and filtering it by this store hides products the store
// really does sell (Blake 2026-11-20). Drafts and archived products are left
// out: their pages are not public, so a share of one is a dead link.
// Returns null when the store's list cannot be used, and the caller then
// searches the company-wide one as before.
async function storeProducts(shop, like) {
  const { data, error } = await db.from('shopify_product_skus')
    .select('product_title, product_handle')
    .eq('company_entity_id', CO).eq('shop_domain', shop)
    .or('shopify_status.eq.active,shopify_status.is.null')
    .ilike('product_title', like).limit(400);
  // A failed read is not an empty store.
  if (error) return null;
  if (!data || !data.length) {
    // Nothing matched here. Either this store sells none of them or SILO has
    // not read its catalog yet, and only the second earns the fallback, so
    // ask whether the shop has any product row at all.
    const seen = await db.from('shopify_product_skus').select('product_handle')
      .eq('company_entity_id', CO).eq('shop_domain', shop).limit(1);
    return (seen.error || !seen.data || !seen.data.length) ? null : [];
  }
  const seen = new Set();
  return data
    .filter((x) => /^[A-Za-z0-9_.-]+$/.test(x.product_handle || '') && !seen.has(x.product_handle) && seen.add(x.product_handle))
    .map((x) => ({ product_title: x.product_title || x.product_handle, shopify_handle: x.product_handle }));
}
// The store's list carries no picture, so borrow one from the company-wide
// list where the handles agree. No picture is not a reason to hide a product.
async function withProductImages(rows) {
  if (!rows.length) return rows;
  const { data, error } = await db.from('products_master').select('shopify_handle, image_url, product_type')
    .eq('company_entity_id', CO).in('shopify_handle', rows.map((x) => x.shopify_handle));
  if (error || !data) return rows;
  const by = new Map();
  for (const x of data) if (!by.has(x.shopify_handle) || (!by.get(x.shopify_handle).image_url && x.image_url)) by.set(x.shopify_handle, x);
  const out = rows.map((x) => ({ ...x, image_url: by.get(x.shopify_handle)?.image_url || null, product_type: by.get(x.shopify_handle)?.product_type || '' }));
  // The handle is the very thing that differs between stores, so matching on
  // it alone leaves the store's own version of a product with no picture.
  // Fall back to its title, which the two lists do agree on, for the ones
  // still bare -- a thumbnail, never anything a code is made from.
  const bare = out.filter((x) => !x.image_url && x.product_title);
  if (!bare.length) return out;
  const t = await db.from('products_master').select('product_title, image_url, product_type')
    .eq('company_entity_id', CO).in('product_title', [...new Set(bare.map((x) => x.product_title))]).not('image_url', 'is', null);
  if (t.error || !t.data?.length) return out;
  const byTitle = new Map();
  for (const x of t.data) if (!byTitle.has(x.product_title)) byTitle.set(x.product_title, x);
  for (const x of out) {
    const hit = x.image_url ? null : byTitle.get(x.product_title);
    if (hit) { x.image_url = hit.image_url; x.product_type = x.product_type || hit.product_type || ''; }
  }
  return out;
}
// ── Affiliates ───────────────────────────────────────────────────────────
// Every button an affiliate's row and menu can offer. Module scope so the
// More dialog can draw the same set (audit finding 2).
  // Finding 8 of the simplicity audit: the status cell was a status pill, a
  // signup line, a code line and a code state stacked four deep. One chip and
  // one mono sub-line now carry the same facts; the buttons that were mixed in
  // there live on the row and in its menu.
function affStuckBase(a) {
  const d = S.d;
  const codesOf = (x) => d.codes.filter((c) => c.affiliate_id === x.id);
  const from = d.prospectById[a.from_prospect_id];
    const invite = (d.notifications || []).find((n) => n.affiliate_id === a.id && n.kind === 'signup_invite');
    const canInvite = MANAGE && from?.contact_email && ['approved', 'invited'].includes(from.status) && INVITE_SOURCES.has(from.source);
    const waiting = codesOf(a).filter((c) => c.status === 'pending');
    const code = liveCodeOf(a.id);
    if (a.status === 'terminated') return { sub: a.terms_accepted_at ? 'ended' : 'ended before signing up' };
    // A pause or resume SILO made but Shopify would not take. SILO is already
    // right; the store is owed, so the row says which code and offers the
    // same press again (nothing else is changed by repeating it).
    const owed = codesOf(a).find((c) => c.status === 'active' && c.shopify_pause_error);
    if (owed && (a.status === 'paused' || a.status === 'active')) {
      const off = a.status === 'paused';
      return { sub: `${off ? 'paused' : 'active'} · ${owed.code} still ${off ? 'on' : 'off'} in Shopify: ${owed.shopify_pause_error}`, bad: true,
        act: MANAGE ? btn(off ? 'Retry pause' : 'Retry resume', 'affiliate-status', { id: a.id, s: a.status }, 'primary') : '' };
    }
    if (a.status === 'paused' && codesOf(a).some((c) => c.shopify_paused_at)) return { sub: 'paused · code off in Shopify' };
    if (!a.terms_accepted_at) {
      if (invite && invite.status !== 'sent') return { sub: `invite not delivered · ${invite.reason || invite.to_email || ''}`, bad: true, from, act: canInvite ? btn('Resend', 'invite-send', { id: from.id }, 'primary') : '' };
      // The link went out: the next step is the rep's, not ours, so the row
      // says so and offers no button. Resend stays in the ··· menu (Blake
      // 2026-11-25: "no action on silo user, on rep at this invited step").
      if (invite) return { sub: `${affPath(a)} · waiting on ${repName(a)} · sent ${fmtDate(invite.created_at)}`, from };
      return { sub: 'no invite email on record', from, act: canInvite ? btn(a.status === 'invited' ? 'Resend' : 'Send invite', 'invite-send', { id: from.id }, 'primary') : '' };
    }
    const signed = `joined ${fmtDate(a.terms_accepted_at)}`;
    if (waiting.length) return { sub: `${signed} · code ${waiting[0].code} not in Shopify yet`, bad: true, act: MANAGE ? btn('Retry code', 'code-make', { id: waiting[0].id }, 'primary') : '' };
    if (!code) return { sub: `${signed} · no code`, act: MANAGE ? btn('Add code', 'aff-tool', { id: a.id, k: 'code' }, 'primary') : '' };
    const used = codesOf(a).find((c) => c.code === code)?.verified_at;
    return { sub: `${signed} · ${code} live · ${used ? 'used on an order' : 'no orders yet'}` };
}
// Who the next step belongs to, in words: a person's first name, or the
// whole name when it is not a plain two- or three-word person's name.
function repName(a) {
  const n = String(a.contact_name || a.display_name || '').trim();
  const w = n.split(/\s+/);
  return w.length >= 2 && w.length <= 3 && w.every((x) => /^[A-Z][A-Za-z.'-]*$/.test(x)) ? w[0] : (n || 'them');
}
// One ladder for both ways in (Blake 2026-11-25): invited (we reached out)
// -> applied (in Inbound, ours to decide) -> approved (link sent, theirs to
// sign up) -> active. The pill is one word; how they came in is the subline.
const affApplied = (a) => S.d.prospectById[a.from_prospect_id]?.source === 'applied';
const affPath = (a) => (affApplied(a) ? 'via Sign-up' : 'via Outreach');
function affPill(a) {
  if (a.status !== 'invited' || a.terms_accepted_at) return statusPill(a.status);
  return pill(affApplied(a) ? 'approved' : 'invited', 'accent');
}
function affSignal(a) {
  const st = affStuck(a);
  return `<div class="af-signal">${affPill(a)}</div><div class="af-sub${st.bad ? ' af-sub--bad' : ''}">${esc(st.sub)}</div>`;
}
// One button -- the thing that moves this person along -- and a menu with
// everything else, the same shape Discovery uses.
function affRowActions(a) {
  if (!MANAGE) return '';
  const st = affStuck(a);
  const rest = affActions(a);
  const first = st.act || (['active', 'paused'].includes(a.status) ? btn('Portal link', 'portal-link', { id: a.id }) : '');
  const menu = btn('···', 'aff-more', { id: a.id }, 'ghost', { title: `More for ${a.display_name || 'this affiliate'}`, cls: 'af-more-btn' });
  if (!first && !rest) return '';
  return `<div class="af-rowacts">${first}${menu}</div>`;
}
// A pause or resume the brand scheduled for a later day (20261203000000.
// Blake 2026-12-02: "will need scheduled, can't be 'day of' type shit"). The
// dates are already in Shopify, which switches the code at midnight on the
// day; the two-hourly run is what catches SILO's own status up. Until then the
// row says it is coming, because a date nobody can see is a date nobody
// trusts.
// The days each of these affiliates has set right now, as the page last read
// them -- which is what Shopify was armed from.
const schedNow = (ids) => ids.map((id) => {
  const a = S.d.affById?.[id] || {};
  return { id, pause_on: a.pause_on || null, resume_on: a.resume_on || null };
});
function affSchedLine(a) {
  // Ended is the end: a date left on an ended row is inert, and reading
  // "ended \u00b7 pauses Dec 20" would say otherwise.
  if (a.status === 'terminated') return '';
  const parts = [];
  if (a.pause_on) parts.push(`pauses ${fmtDate(a.pause_on)}`);
  if (a.resume_on) parts.push(`resumes ${fmtDate(a.resume_on)}`);
  return parts.join(', ');
}
// ── Importing reps a brand already runs ──────────────────────────────────
// A brand arriving on SILO has reps whose discount codes are LIVE and earning
// today (Blake 2026-12-02). The whole job is to take those people and those
// codes over without touching the codes: SILO stores Shopify's discount id
// and drives the code by that, so pausing, scheduling and ending all work and
// nothing is recreated, renamed or re-rated. Commission starts on the import
// day -- the orders a code took before that are SHOWN and never paid, which
// is Blake's rule ("all prior commissions to be paid out prior to migration").
//
// One dialog, three steps: the list, the preview SILO computed, the outcome.
// The preview is the server's own plan, not a guess drawn here, so what is
// approved is exactly what runs.
// How many reps one import can hold, and how many go in one request. Blake
// 2026-12-03: "limiting to 50 feels small". The server still takes 50 at a
// time (IMPORT_MAX, which bounds its Shopify lookups and its own run time),
// so a bigger list is sent as batches of that size, in order, and each
// batch's own per-row outcomes are kept.
const IMP_MAX = 500;
const IMP_BATCH = 50;
const IMP_PLAN_PILL = { add: ['Add', 'pos'], link: ['Add code', 'accent'], skip: ['Skip', ''], failed: ['Failed', 'neg'] };
function repImportBody() {
  const imp = S.imp || {};
  if (imp.step === 'preview' || imp.step === 'done') return repImportRows(imp);
  const multiProg = S.programs.length > 1;
  const grid = imp.grid?.length ? imp.grid : [IMP_BLANK()];
  return `<p class="af-muted">One row per rep. Type in the code column to search the codes your store already has, or leave it blank and SILO makes one. A live code is taken over exactly as it is -- never recreated, renamed or re-rated. Commission starts today; orders a code took before that are shown and never paid.</p>
    ${multiProg ? field('Program', `<select class="bcn-field" id="impProg">${S.programs.filter((x) => x.status !== 'closed').map((x) => `<option value="${esc(x.id)}"${x.id === (imp.program || S.programId) ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`) : ''}
    <div class="af-scroll af-impgrid"><table class="bcn-table"><thead><tr>
      <th>Discount code</th><th>Rep name</th><th>Email</th><th class="af-num">Commission %</th><th>In your store</th><th></th>
    </tr></thead><tbody id="impGrid">${grid.map((r, i) => impRowHtml(i, r)).join('')}</tbody></table></div>
    <div class="af-row af-imptools">
      ${btn('Add a row', 'rep-import-addrow', {}, 'ghost')}
      <input class="bcn-field" type="file" id="impRepFile" accept=".csv,text/csv,.txt" />
      ${btn('Download template', 'rep-import-template', {}, 'ghost')}
    </div>
    <p class="af-muted af-impnote">Paste a block from a spreadsheet into any cell to fill the rows. Up to ${IMP_MAX} reps at a time; SILO sends them in batches of ${IMP_BATCH}.</p>
    ${dlgFoot(btn('Preview', 'rep-import-preview', {}, 'primary'), btn('Close', 'dialog-close'))}`;
}
// One grid row. Rendered from state and then left alone: the search, the new
// blank row and the "in your store" cell are all written straight into these
// nodes, so typing never costs a render.
function impRowHtml(i, r = {}) {
  const found = r.found || null;
  return `<tr class="af-improw" data-i="${i}">
    <td class="af-impcell"><input class="bcn-field af-mono af-impsearch" id="impCode${i}" data-i="${i}" value="${esc(r.code || '')}" placeholder="Search or leave blank" autocomplete="off" spellcheck="false" /><div class="af-impsug" id="impSug${i}" hidden></div></td>
    <td><input class="bcn-field" id="impName${i}" value="${esc(r.name || '')}" placeholder="Name" autocomplete="off" /></td>
    <td><input class="bcn-field" id="impEmail${i}" type="email" value="${esc(r.email || '')}" placeholder="Email" autocomplete="off" /></td>
    <td class="af-num"><input class="bcn-field af-num af-imppct" id="impPct${i}" value="${esc(r.pct || '')}" placeholder="—" inputmode="decimal" title="Their own commission rate. Blank uses the program's." /></td>
    <td class="af-impstate" id="impState${i}">${impStateHtml(found, r.code)}</td>
    <td>${btn('✕', 'rep-import-droprow', { i }, 'ghost', { title: 'Remove this row' })}</td>
  </tr>`;
}
// What the store says about the code in that row: filled when a code is
// picked out of the search, and the honest "not checked" until then.
function impStateHtml(found, code) {
  if (!code) return '<span class="af-muted">SILO makes a code</span>';
  if (!found) return '<span class="af-muted">checked when you preview</span>';
  if (found.taken_by) return `${pill('already taken', 'neg')} <span class="af-muted">${esc(found.taken_by)}'s in SILO</span>`;
  const kind = impKindOf(found);
  return `${pill(found.basic && !found.many_codes ? 'taken over as is' : 'tracked only', found.basic && !found.many_codes ? 'pos' : 'warn')} <span class="af-muted">${esc(kind)}</span>`;
}
function impKindOf(c) {
  if (c.basic) return c.discount_percent ? `${c.discount_percent}% off` : 'discount code';
  return ({ DiscountCodeBxgy: 'buy X get Y', DiscountCodeFreeShipping: 'free shipping', DiscountCodeApp: 'from another app' })[c.kind] || 'discount';
}
function repImportRows(imp) {
  const rows = imp.rows || [];
  const done = imp.step === 'done';
  const adds = rows.filter((r) => r.plan === 'add').length;
  const links = rows.filter((r) => r.plan === 'link').length;
  const skips = rows.filter((r) => r.plan === 'skip').length;
  const failed = rows.filter((r) => r.plan === 'failed').length;
  const makes = rows.filter((r) => r.code_plan === 'create').length;
  const toInvite = done ? rows.filter((r) => r.prospect_id && r.wrote && r.wrote !== 'nothing') : [];
  const hist = imp.hist || {};
  // Where this program's affiliate links open, so a rep's code comes with the
  // link to use it -- the same rule as everywhere else in Studio.
  const store = storeOf(S.programs.find((x) => x.id === (imp.program || S.programId)) || prog());
  const codeCell = (r) => {
    if (!r.code) return '<span class="af-muted">none</span>';
    const tag = r.code_plan === 'adopt' ? pill('taken over', 'pos')
      : r.code_plan === 'tracked' ? pill('tracked only', 'warn')
        : r.code_plan === 'create' ? pill(done ? (r.code_live === 'live' ? 'live in Shopify' : r.code_live === 'queued' ? 'being made' : 'not made yet') : 'SILO makes it', r.code_live && r.code_live !== 'live' ? 'warn' : 'pos')
          : '';
    // The link is shown for a code that WORKS at checkout right now: one
    // adopted or tracked from the store, or one SILO just made. Never for a
    // code the store does not have.
    const works = r.code_plan === 'adopt' || r.code_plan === 'tracked' || r.code_live === 'live';
    const link = done && works && store ? affiliateLink(store, r.code, '/') : null;
    return `<span class="af-mono">${esc(r.code)}</span> ${tag}${link ? `<div class="af-muted"><a href="${safeHref(link)}" target="_blank" rel="noopener">${esc(link)}</a></div>` : ''}`;
  };
  const line = (r) => {
    const [label, tone] = IMP_PLAN_PILL[r.plan] || ['Skip', ''];
    const h = r.code ? hist[r.code] : null;
    return `<tr><td>${esc(r.name || '')}<div class="af-muted">${esc(r.email || '')}</div></td>
      <td>${codeCell(r)}</td>
      <td>${done ? esc(r.wrote === 'nothing' ? 'nothing' : r.wrote) : pill(label, tone)}</td>
      <td class="af-muted">${esc(r.reason || (done ? '' : label === 'Add' ? 'new rep' : ''))}</td>
      <td class="af-num">${h && h.orders ? `${num(h.orders)}${h.last ? `<div class="af-muted">to ${fmtDate(h.last)}</div>` : ''}` : '<span class="af-muted">—</span>'}</td></tr>`;
  };
  const warn = [];
  if (!done && imp.store?.status && imp.store.status !== 'ok') warn.push(`Shopify could not be read, so no code was taken over: ${imp.store.reason || imp.store.status}.`);
  if (!done && imp.store?.status === 'ok' && !imp.store.can_pause && rows.some((r) => r.code_plan === 'adopt')) {
    warn.push('SILO can see these codes but cannot switch them off yet. Reconnect Shopify in Integrations to pause and end codes from SILO.');
  }
  return `<p class="af-muted">${done
    ? `${num(rows.filter((r) => r.wrote && r.wrote !== 'nothing').length)} imported${rows.some((r) => r.code_live === 'live') ? `, ${num(rows.filter((r) => r.code_live === 'live').length)} with a new code live in Shopify` : ''}. No invites sent yet.`
    : `${num(adds)} to add, ${num(links)} to get a code, ${num(skips)} skipped.${makes ? ` ${num(makes)} code${makes === 1 ? '' : 's'} SILO will make in your store.` : ''} Commission starts ${fmtDate(imp.startsOn)} -- earlier orders are shown below and never paid.`}</p>
    ${warn.map((w) => `<div class="bcn-status bcn-status--warn">${esc(w)}</div>`).join('')}
    ${failed ? `<div class="bcn-status bcn-status--neg">${num(failed)} could not be written. Fix the reason and import those again.</div>` : ''}
    <div class="af-scroll"><table class="bcn-table"><thead><tr><th>Rep</th><th>Code</th><th>${done ? 'Written' : 'What happens'}</th><th>Why</th><th class="af-num">Past orders</th></tr></thead>
      <tbody>${rows.map(line).join('')}</tbody></table></div>
    ${dlgFoot(
      done ? (toInvite.length ? btn(`Send invites to ${num(toInvite.length)}`, 'rep-import-invite', {}, 'primary') : '') : btn(`Import ${num(adds + links)}`, 'rep-import-commit', {}, 'primary', { disabled: !(adds + links) }),
      done ? '' : btn('Back', 'rep-import-back'),
      btn('Close', 'dialog-close'))}`;
}

// Two days, in the company's own calendar. Set here once and written straight
// into Shopify, so nobody has to be at a keyboard on the day and the day
// itself is exact (armSchedules). The same dialog
// serves one row and a whole selection -- one control, as everywhere else in
// Studio -- and an empty box means "nothing scheduled on that side", which is
// also how a schedule is cancelled.
function affSchedBody(ids) {
  const rows = ids.map((id) => S.d.affById[id]).filter(Boolean);
  const one = rows.length === 1 ? rows[0] : null;
  const anySet = rows.some((a) => a.pause_on || a.resume_on);
  const paused = rows.filter((a) => a.status === 'paused').length;
  return `<div class="af-row">${field('Pause on', input('schedPause', `type="date" min="${esc(today())}" value="${esc(one?.pause_on || '')}"`))}${field('Resume on', input('schedResume', `type="date" min="${esc(today())}" value="${esc(one?.resume_on || '')}"`))}</div>
    <div class="af-muted">Their codes go off at midnight on the pause day and back on at midnight on the resume day, in your timezone. SILO sets those dates in Shopify when you save, so the day is exact. An empty box means nothing scheduled on that side.${paused ? ` ${num(paused)} of these ${paused === 1 ? 'is' : 'are'} already paused: a pause day does nothing for ${paused === 1 ? 'them' : 'those'}.` : ''}</div>
    ${dlgFoot(`${btn('Save', 'aff-schedule-save', {}, 'primary')}${anySet ? btn('Cancel schedule', 'aff-schedule-clear', {}, 'surface') : ''}${btn('Close', 'dialog-close')}`)}`;
}
// Where this person is, plus anything scheduled. One wrapper, so every view
// that draws the line gets the schedule without repeating the test.
function affStuck(a) {
  const st = affStuckBase(a);
  const sched = affSchedLine(a);
  return sched ? { ...st, sub: `${st.sub} \u00b7 ${sched}` } : st;
}
// The one line under the chip: where this person is, in words.
const affStuckLine = (a) => affStuck(a).sub;

// Two affiliates rows are the same PERSON when they share an address; a row
// per program is how a membership is stored (see allPeople).
const sameAffiliatePerson = (x, y) => String(x.contact_email || x.id).trim().toLowerCase() === String(y.contact_email || y.id).trim().toLowerCase();
// What the More menu shows for one membership: where they are stuck, then
// every button, stacked so each is easy to hit.
const affMoreBody = (a, addProgram = true) => `${affSteps(a, true)}<div class="af-actions" style="flex-direction:column;align-items:stretch;">${affActions(a, addProgram).replace('<div class="af-actions">', '').replace(/<\/div>$/, '')}</div>`;
function affActions(a, addProgram = true) {
  const d = S.d;
  const codesOf = (x) => d.codes.filter((c) => c.affiliate_id === x.id);
    if (!MANAGE) return '';
    const b = [];
    if (['active', 'paused'].includes(a.status)) b.push(btn('Portal link', 'portal-link', { id: a.id }));
    if (['active', 'paused'].includes(a.status) && a.terms_accepted_at) b.push(btn('View as rep', 'view-as-rep', { id: a.id }));
    // Someone invited who never signed up (or was ended before signing up)
    // can be invited again from their own card (Blake 2026-11-18: "there is
    // no resend button"). The server re-opens an ended, never-signed-up
    // affiliate when it mints the new link.
    // Resend and Send invite now sit on the affiliate's status line (stepsOf).
    // Invite again, for one ended before signing up, stays here.
    const from = d.prospectById[a.from_prospect_id];
    if (!a.terms_accepted_at && a.status === 'terminated' && from?.contact_email && ['approved', 'invited'].includes(from.status) && INVITE_SOURCES.has(from.source)) {
      b.push(btn('Invite again', 'invite-send', { id: from.id }, 'primary'));
    }
    if (a.status !== 'terminated') b.push(btn('Add code', 'aff-tool', { id: a.id, k: 'code' }), btn('Add link', 'aff-tool', { id: a.id, k: 'link' }));
    // One affiliate per company, in any program (Blake 2026-11-17).
    if (addProgram && ['active', 'paused'].includes(a.status) && S.programs.some((x) => x.id !== a.program_id && x.status === 'active')) b.push(btn('Add to program', 'aff-tool', { id: a.id, k: 'program' }));
    if (a.status === 'active') b.push(btn('Pause', 'affiliate-status', { id: a.id, s: 'paused' }));
    if (a.status === 'paused') b.push(btn('Resume', 'affiliate-status', { id: a.id, s: 'active' }));
    if (['active', 'paused'].includes(a.status)) b.push(btn(a.pause_on || a.resume_on ? 'Change schedule' : 'Schedule pause', 'aff-schedule', { id: a.id }));
    if (a.status !== 'terminated') b.push(btn('End', 'affiliate-status', { id: a.id, s: 'terminated' }, 'danger', { confirm: true }));
    return `<div class="af-actions">${b.join('')}</div>`;
  }

function affSteps(a, inMenu = false) {
  const d = S.d;
  const codesOf = (x) => d.codes.filter((c) => c.affiliate_id === x.id);
    // Where this person is stuck, and the one thing that unsticks them
    // (Blake 2026-11-18: "one place to see invite sent, accepted, code
    // active, or code failed", with the next action right there).
    const from = d.prospectById[a.from_prospect_id];
    const invite = (d.notifications || []).find((n) => n.affiliate_id === a.id && n.kind === 'signup_invite');
    const canInvite = MANAGE && from?.contact_email && ['approved', 'invited'].includes(from.status) && INVITE_SOURCES.has(from.source);
    const fixEmail = MANAGE && from ? btn('Fix email', 'prospect-edit', { id: from.id }, 'ghost') : '';
    const step1 = a.terms_accepted_at ? `${pill('Signed up', 'pos')} <span class="af-muted">${fmtDate(a.terms_accepted_at)}</span>`
      : a.status === 'terminated' ? pill('Ended before signing up')
      : invite && invite.status !== 'sent' ? `${pill('Invite not delivered', 'neg')} <span class="af-muted">${esc(invite.reason || invite.to_email || '')}</span>${fixEmail}${canInvite ? btn('Resend', 'invite-send', { id: from.id }) : ''}`
      : invite ? `${pill(from?.source === 'applied' ? 'Approved, link sent' : 'Invite sent', 'accent')} <span class="af-muted">${fmtDate(invite.created_at)} to ${esc(invite.to_email || a.contact_email)} · waiting on ${esc(repName(a))} to sign up</span>${inMenu ? `${fixEmail}${canInvite ? btn('Resend', 'invite-send', { id: from.id }) : ''}` : ''}`
      : `${pill(a.status === 'invited' ? 'Invited' : 'Not signed up', 'accent')} <span class="af-muted">no invite email on record</span>${fixEmail}${canInvite ? btn(a.status === 'invited' ? 'Resend' : 'Send invite', 'invite-send', { id: from.id }) : ''}`;
    const code = liveCodeOf(a.id);
    const all = codesOf(a);
    const waiting = all.filter((c) => c.status === 'pending');
    const offNow = code ? all.find((c) => c.code === code && c.shopify_paused_at) : null;
    const step2 = a.status === 'terminated' ? ''
      : offNow ? `${pill(`Code ${code} paused`, 'warn')} <span class="af-muted">off in Shopify while this affiliate is paused</span>`
      : code ? `${pill(`Code ${code} live`, 'pos')} <span class="af-muted">${all.find((c) => c.code === code)?.verified_at ? 'used on an order' : 'not used on an order yet'}</span>`
      : waiting.length ? `${pill(`Code ${waiting[0].code} not in Shopify yet`, 'neg')}${MANAGE ? btn('Retry code', 'code-make', { id: waiting[0].id }) : ''}`
      : a.terms_accepted_at ? `${pill('No code', 'accent')}${MANAGE ? btn('Add code', 'aff-tool', { id: a.id, k: 'code' }) : ''}` : '';
    return `<div class="af-steps">${[step1, step2].filter(Boolean).map((x) => `<div class="af-row af-step">${x}</div>`).join('')}</div>`;
  }

function renderAffiliates() {
  const d = S.d;
  const multiProg = S.programs.length > 1;
  const codesOf = (a) => d.codes.filter((c) => c.affiliate_id === a.id);
  const linksOf = (a) => d.links.filter((l) => l.affiliate_id === a.id);
  const actions = affActions;
  const stepsOf = affSteps;
  const canCode = (d.aiApps || []).some((a) => a.canCode);
  // Codes, links and programme membership are asked for in the middle of
  // the screen now (Blake 2026-11-20); see affToolBody().
  // Each membership is judged by its OWN program: its store for links, its
  // terms version. The page holds every program at once here.
  const linksBlockOf = (a) => {
    const code = liveCodeOf(a.id);
    const store = storeOf(progOf(a));
    const linkRows = [store && code ? affiliateLink(store, code, '/') : null, ...linksOf(a).map((l) => (store && code ? storeLinkFor(store, code, l.destination_url) : null) || linkUrl(l) || l.destination_url)].filter(Boolean);
    return linkRows.length ? `<div class="af-row">${btn('Copy link', 'copy-text', { t: linkRows[0] }, 'surface')}${linkRows.length > 1 ? `<span class="af-muted">+${num(linkRows.length - 1)} more in their portal</span>` : ''}</div>` : '';
  };
  const codesHtmlOf = (a) => codesOf(a).map((c) => `<span class="af-code-pill" title="${esc(fmtDate(c.starts_on))} → ${c.ends_on ? esc(fmtDate(c.ends_on)) : 'open'}">${esc(c.code)}${c.status === 'pending' ? ' · waiting' : c.paused_at || c.shopify_paused_at ? ' · paused' : c.verified_at ? '' : ' · new'}</span>`).join('') || '<span class="af-muted">No codes</span>';
  const termsOf = (a) => (a.terms_version_accepted ? `Terms v${a.terms_version_accepted}${a.terms_version_accepted < (progOf(a)?.terms_version ?? 0) ? ' · update pending' : ''}` : 'Terms not accepted');
  const affiliateRow = (a) => {
    const terms = termsOf(a);
    const steps = stepsOf(a);
    const codesHtml = codesHtmlOf(a);
    const linksBlock = linksBlockOf(a);
    return `<article class="af-item af-item--tile af-item--catalog${S.affSel.has(a.id) ? ' is-selected' : ''}" role="listitem">
      <header class="af-catalog-head">
        ${affPick(a)}
        <div class="af-catalog-thumb">${photoAvatar({ name: a.display_name, email: a.contact_email }, affiliatePhotoUrl(a, d.prospectById[a.from_prospect_id]?.evidence))}</div>
        <div class="af-catalog-title">
          <div class="af-catalog-name">${esc(a.display_name)}</div>
          <div class="af-catalog-sub">${esc(a.contact_email)}</div>
          <div class="af-catalog-meta">${esc(terms)}</div>
        </div>
        ${affPill(a)}
      </header>
      ${steps}
      <div class="af-codes">${codesHtml}</div>
      ${linksBlock ? `<div class="af-catalog-links">${linksBlock}</div>` : ''}
      <footer class="af-item-foot af-catalog-foot">${affRowActions(a)}</footer>
    </article>`;
  };
  // Ended affiliates are archived out of the main list (Blake 2026-11-18:
  // "archive terminated or ended"). Nothing is deleted; Ended shows them.
  //
  // One card per PERSON (a membership is an affiliates row per program, the
  // same address in each): a block per program they are in. A person has
  // ended when every membership has.
  const persons = allPeople(d);
  const endedP = persons.filter((x) => x.rows.every((a) => a.status === 'terminated'));
  const currentP = persons.filter((x) => !endedP.includes(x));
  const showEnded = S.affFilter === 'ended' && endedP.length > 0;
  const shownP = (showEnded ? endedP : currentP).map((x) => ({ ...x, all: x.rows, rows: showEnded ? x.rows : x.rows.filter((a) => a.status !== 'terminated') }));
  const ended = d.affiliates.filter((a) => a.status === 'terminated');
  const affShown = shownP.flatMap((x) => x.rows);
  const membership = (a, addProgram) => `<div class="af-allprog${S.affSel.has(a.id) ? ' is-selected' : ''}"><div class="af-allprog-row">${affPick(a)}<div class="af-allprog-name">${esc(progName(a.program_id))}<div class="af-muted">${esc(effRate(a))} · ${esc(termsOf(a))}</div></div>${affPill(a)}</div>
      <div class="af-sub">${esc(affStuckLine(a))}</div><div class="af-codes">${codesHtmlOf(a)}</div>${linksBlockOf(a) ? `<div class="af-catalog-links">${linksBlockOf(a)}</div>` : ''}${affRowActions(a)}</div>`;
  const personCard = (x) => {
    const a = x.rows[0];
    // "Add to program" once per person, on their first live membership, and
    // only while there is an active program they are not in.
    const missing = S.programs.some((y) => y.status === 'active' && !x.all.some((r) => r.program_id === y.id));
    const addOn = missing ? x.rows.find((r) => ['active', 'paused'].includes(r.status))?.id : null;
    return `<article class="af-item af-item--tile af-item--catalog" role="listitem">
      <header class="af-catalog-head">
        <div class="af-catalog-thumb">${photoAvatar({ name: a.display_name, email: a.contact_email }, affiliatePhotoUrl(a, d.prospectById[a.from_prospect_id]?.evidence))}</div>
        <div class="af-catalog-title">
          <div class="af-catalog-name">${esc(a.display_name)}</div>
          <div class="af-catalog-sub">${esc(a.contact_email)}</div>
          <div class="af-catalog-meta">${num(x.rows.length)} program${x.rows.length === 1 ? '' : 's'}</div>
        </div>
      </header>
      ${x.rows.map((r) => membership(r, r.id === addOn)).join('')}
    </article>`;
  };
  // Ticking people to pause or resume several at once (Blake 2026-12-02:
  // "would need bulk pausing"). One list, one bulk bar, the Studio's existing
  // pattern. A tick is on a MEMBERSHIP row, because status is per program.
  // Ticks on rows that left the view are dropped, so a filter or a search
  // never acts on someone off screen.
  // Only what the search left on screen can be ticked, and a tick on a row
  // the search removed is dropped -- the bulk bar must never act on somebody
  // nobody can see. These are the same words both views draw the row from, so
  // a row counted here is a row drawn.
  const affText = (a) => `${a.display_name || ''} ${a.contact_email || ''} ${codesOf(a).map((c) => c.code).join(' ')}`;
  const affVisible = findWords().length ? affShown.filter((a) => textHits(plainText(affText(a)))) : affShown;
  const shownIds = new Set(affVisible.map((a) => a.id));
  S.affViewIds = affVisible.map((a) => a.id);
  for (const id of [...S.affSel]) if (!shownIds.has(id)) S.affSel.delete(id);
  const picked = affVisible.filter((a) => S.affSel.has(a.id));
  const canPause = picked.filter((a) => a.status === 'active').length;
  const canResume = picked.filter((a) => a.status === 'paused').length;
  const affPick = (a) => (MANAGE ? `<input type="checkbox" class="af-pick" data-act="aff-pick" data-id="${esc(a.id)}" aria-label="Select ${esc(a.display_name || 'affiliate')}"${S.affSel.has(a.id) ? ' checked' : ''} />` : '');
  const allPicked = !!affVisible.length && affVisible.every((a) => S.affSel.has(a.id));
  const affBulk = MANAGE && S.affSel.size
    ? `<span class="af-mono">${num(S.affSel.size)} selected</span>${canPause ? btn(`Pause ${num(canPause)}`, 'aff-bulk-status', { s: 'paused' }, 'primary') : ''}${canResume ? btn(`Resume ${num(canResume)}`, 'aff-bulk-status', { s: 'active' }, canPause ? 'surface' : 'primary') : ''}${canPause || canResume ? btn('Schedule\u2026', 'aff-schedule') : ''}${d.affMessages !== null ? btn(`Email ${num(S.affSel.size)}`, 'aff-email') : ''}${btn('Clear', 'aff-select-none')}`
    : '';
  // Live codes still missing from a store the program sells through.
  const shortCodes = d.codes.filter((c) => c.status === 'active' && codeStoreTag(c));
  const affChips = endedP.length ? [['current', 'Current', currentP.length], ['ended', 'Ended', endedP.length]].map(([f, label, n]) => `<button type="button" class="bcn-btn af-filter-chip${f === (S.affFilter === 'ended' ? 'ended' : 'current') ? ' af-filter-chip--on bcn-btn--primary' : ''}" data-act="aff-filter" data-f="${f}">${label} <span class="af-mono">${num(n)}</span></button>`).join('') : '';
  const affEmpty = S.affFilter === 'ended' ? 'No ended affiliates.' : endedP.length ? 'No current affiliates. Ended ones are under Ended.' : 'No affiliates yet. They appear here when someone you invite opens their signup link.';
  // The control row shows even with nobody in the program yet, because an
  // empty program is exactly when a brand needs to bring its reps in.
  $('affiliatesBody').innerHTML = [
    surface('Affiliates', `${d.affiliates.length || MANAGE ? `<div class="af-ctl">${affChips}${MANAGE && affVisible.length ? `<label class="af-q-all"><input type="checkbox" class="af-pick" data-act="aff-select-all"${allPicked ? ' checked' : ''} /> Select all ${num(affVisible.length)}</label>` : ''}${affBulk}<span class="af-ctl-gap"></span>${MANAGE && shortCodes.length ? btn(`Add to all stores (${num(shortCodes.length)})`, 'code-fill-all', {}, 'primary') : ''}${MANAGE ? btn('Import reps\u2026', 'rep-import-open', {}, 'surface', { title: 'Bring reps you already work with into SILO, with the discount codes they already use' }) : ''}${viewToggle()}</div>` : ''}${S.view === 'list'
      ? table([
        ...(MANAGE ? [{ h: '', f: affPick }] : []),
        { left: true, h: 'Affiliate', f: (a) => `<div class="af-list-who">${listThumb({ name: a.display_name, email: a.contact_email }, affiliatePhotoUrl(a, d.prospectById[a.from_prospect_id]?.evidence))}<div>${esc(a.display_name)}<div class="af-muted">${esc(a.contact_email)}</div></div></div>` },
        ...(multiProg ? [{ left: true, h: 'Program', f: (a) => esc(progName(a.program_id)) }] : []),
        { left: true, h: 'Status', f: (a) => affSignal(a) },
        { left: true, h: 'Codes', f: (a) => codesOf(a).filter((c) => c.status !== 'retired').map((c) => (MANAGE && c.status === 'active' && codeStoreTag(c)
          // Short of a store: the chip IS the press that adds it to the rest.
          ? `<button type="button" class="af-code-pill af-code-pill--short" data-act="code-make" data-id="${esc(c.id)}" title="Add to the rest">${esc(c.code)}${c.paused_at || c.shopify_paused_at ? ' · paused' : ''}${esc(codeStoreTag(c))}</button>`
          : `<span class="af-code-pill">${esc(c.code)}${c.paused_at || c.shopify_paused_at ? ' · paused' : ''}${esc(codeStoreTag(c))}</span>`)).join('') || '<span class="af-muted">None</span>' },
        { h: 'Links', num: true, f: (a) => num(linksOf(a).length) },
        { h: '', f: (a) => affRowActions(a) },
      ], affShown, affEmpty)
      : (multiProg ? itemList(shownP, personCard, affEmpty, 'grid') : itemList(affShown, affiliateRow, affEmpty, 'grid'))}<div id="affOut"></div>`, multiProg ? `${num(currentP.length)} ${currentP.length === 1 ? 'person' : 'people'} across ${num(S.programs.length)} programs` : `${num(d.affiliates.length - ended.length)} in this program`),
    MANAGE && S.programs.some((x) => x.status !== 'closed' && needsStore(x)) ? `<div class="bcn-status bcn-status--warn" id="storeNeeded">Add your store in Settings to turn on affiliate links.</div>` : '',
    // Product requests live in Records → Products, not People (Blake
    // 2026-11-18: "shouldn't go in people and shouldn't just become giant list").
    more('Products', [seedsCard()]),
    more('Codes and links', [
      // A hundred codes as stacked cards is a scroll with nothing lined up
      // (audit finding 7). Same facts, as a table you can scan and sort.
      MANAGE ? card('All codes', table([
        { left: true, h: 'Code', sort: 'code', f: (c) => `<span class="af-mono">${esc(c.code)}</span>` },
        { left: true, h: 'Person', sort: 'who', f: (c) => `${esc(d.affById[c.affiliate_id]?.display_name || '—')}${multiProg ? `<div class="af-muted">${esc(progName(c.program_id))}</div>` : ''}` },
        { left: true, h: 'Made by', f: (c) => (c.status === 'pending' ? `${pill('waiting for Shopify', 'warn')} <span class="af-sub">${esc(Number(c.discount_percent))}% off</span>` : c.shopify_created_via_app ? `Shopify via ${esc(c.shopify_created_via_app)}` : 'You made it') },
        { left: true, h: 'Window', f: (c) => `<span class="af-sub">${fmtDate(c.starts_on)} → ${c.ends_on ? fmtDate(c.ends_on) : 'open'}</span>` },
        { left: true, h: 'Seen', f: (c) => (c.verified_at ? `<span class="af-sub">${fmtDate(c.verified_at)}</span>` : '<span class="af-muted">never</span>') },
        // Liveness FIRST: a named code that is paused or retired is not the
        // one links use, and two rows reading "links use this" would leave
        // the person guessing which code a rep is handing out.
        { left: true, h: 'Links', f: (c) => (!isLiveCode(c, today()) ? '<span class="af-muted">—</span>'
          : linkCodeRow(d.codes.filter((x) => x.affiliate_id === c.affiliate_id), today())?.id === c.id ? pill('links use this', 'accent')
          : btn('Use for links', 'code-link', { id: c.id }, 'surface')) },
        { h: '', f: (c) => `<div class="af-rowacts">${codeStoreLine(c)}${c.status === 'active' && c.paused_at ? pill('paused', 'warn') : ''}${c.status === 'active' && !c.paused_at && c.shopify_paused_at ? pill('paused in Shopify', 'warn') : ''}${c.status === 'active' && c.shopify_pause_error ? `<span class="af-muted">${esc(c.shopify_pause_error)}</span>` : ''}${c.status === 'active' ? `${c.paused_at ? btn('Resume', 'code-resume', { id: c.id }, 'surface') : btn('Pause', 'code-pause', { id: c.id }, 'surface')}${btn('Retire', 'code-retire', { id: c.id }, 'surface', { confirm: true })}`
          : c.status === 'pending' ? `${btn('Make in Shopify', 'code-make', { id: c.id }, 'primary')}${btn('Cancel', 'code-retire', { id: c.id }, 'surface', { confirm: true })}`
          : c.shopify_ended_at ? pill('off in Shopify')
          : c.shopify_discount_id && MANAGE ? `${pill('retired')}${btn('Turn off in Shopify', 'code-end', { id: c.id }, 'surface')}${c.shopify_end_error ? `<span class="af-muted">${esc(c.shopify_end_error)}</span>` : ''}`
          : pill('retired')}</div>` },
      ], recSortRows(d.codes, { code: (c) => String(c.code || '').toLowerCase(), who: (c) => String(d.affById[c.affiliate_id]?.display_name || '').toLowerCase() }), 'No codes yet.', recSortSpec())) : '',
    ]),
  ].join('');
}

// ── Share: what affiliates see in their portal ───────────────────────────
// The brand picks each item (Blake, 2026-11-10). Sharing stores a snapshot of
// only what an affiliate may see; the portal gives each affiliate their own
// link to it, which applies their code at checkout.
const pathOf = (u) => { try { const x = new URL(u); return x.protocol === 'https:' ? (x.pathname || '/') : null; } catch { return null; } };
const httpsOr = (u) => (/^https:\/\/[^\s"'<>]+$/.test(String(u || '')) ? u : null);
// What an affiliate's card shows: the same address, asked of the CDN at the
// size the card uses, so a thumbnail is not scaled up into a soft picture.
const cardImage = (u) => displayImage(httpsOr(u));
// An Ad Studio archive object: <company>/<sha256>.<ext>, the same path in the
// public feed bucket once shared.
const IMG_PATH_RE = /^[A-Za-z0-9-]{1,64}\/[0-9a-f]{16,64}\.(jpg|jpeg|png|webp|gif)$/;
const safePath = (p) => (/^\/[A-Za-z0-9/_.~%-]*$/.test(String(p || '')) && !String(p).startsWith('//') ? p : null);

async function loadShareSources() {
  const t = today();
  const [l, a] = await Promise.all([
    db.from('launch_calendar').select('id, title, launch_date, launch_image_url, landing_page_url, status')
      .eq('company_entity_id', CO).gte('launch_date', t).order('launch_date').limit(50),
    // The company's recent ads, with the picture each one ran with (Ad
    // Studio's archive). The images are private; Studio shows them through
    // short-lived signed links, and sharing one copies it to the public feed
    // bucket so affiliates can see it.
    db.rpc('ad_studio_ads', { p_days: 60 }),
  ]);
  // What each upcoming launch asks affiliates to push: the products attached
  // to it. Shared WITH the launch, never on their own, so the portal can show
  // them under the drop the affiliate claimed.
  let launchProducts = [];
  const launchIds = (l.data || []).map((x) => x.id);
  if (launchIds.length) {
    const r = await db.from('launch_product_readiness').select('launch_id, product_title')
      .eq('company_entity_id', CO).in('launch_id', launchIds).limit(300);
    launchProducts = r.data || [];
  }
  const ads = (Array.isArray(a.data) ? a.data : [])
    .filter((x) => IMG_PATH_RE.test(x.image_path || '') && Number(x.image_shared_by || 0) < 2)
    .sort((x, y) => Number(y.recent_spend || 0) - Number(x.recent_spend || 0) || String(y.last_day).localeCompare(String(x.last_day)))
    .slice(0, 24);
  const signed = {};
  if (ads.length) {
    try {
      const r = await db.storage.from('ad-creative-images').createSignedUrls(ads.map((x) => x.image_path), 3600);
      (r.data || []).forEach((x) => { if (x.signedUrl && !x.error) signed[x.path] = x.signedUrl; });
    } catch (_) { /* no preview is cosmetic; sharing still copies the image */ }
  }
  S.share = { launches: l.data || [], launchProducts, ads, signed, products: S.share?.products || [], q: S.share?.q || '',
    failed: [l.error && 'launches', a.error && 'ads'].filter(Boolean) };
}

const shareKey = (kind, src) => `${kind}:${src}`;
// Every program's row for one shared thing, whatever the switcher shows.
const sharedRowsOf = (kind, src) => ((WHOLE || S.d).feed || []).filter((f) => f.kind === kind && f.source_id === String(src) && !f.parent_source_id);
// `allowed` names the programs whose store sells it, when that is known.
function shareItem(kind, srcId, title, sub, img, payload, allowed = null) {
  const progs = shareProgs();
  const has = sharedRowsOf(kind, srcId).filter((f) => progs.some((p) => p.id === f.program_id));
  // One button, so only for the programs the header shows.
  const mine = has.filter(inLens);
  const stop = () => (mine.length ? btn('Stop sharing', 'feed-remove', { id: mine.map((f) => f.id).join(',') }) : '');
  if (progs.length < 2) {
    const action = !MANAGE ? (has.length ? pill('shared', 'pos') : '')
      : has.length ? stop()
      : btn('Share', 'feed-add', { kind, src: srcId, to: progs[0]?.id || '', p: JSON.stringify(payload) }, 'primary');
    return shareRow(img, title, sub, action);
  }
  const key = shareKey(kind, srcId);
  const free = progs.filter((p) => !has.some((f) => f.program_id === p.id) && (!allowed || allowed.includes(p.id)));
  const want = S.shareTicks?.[key] || new Set(shareDefault());
  const chips = progs.map((p) => {
    if (has.some((f) => f.program_id === p.id)) return `<span class="af-chip-tog is-on af-chip-has">${esc(p.name)} · shared</span>`;
    if (!MANAGE || !free.includes(p)) return '';
    const on = want.has(p.id);
    return `<button type="button" class="af-chip-tog${on ? ' is-on' : ''}" aria-pressed="${on}" data-act="share-tick" data-k="${esc(key)}" data-to="${esc(p.id)}">${on ? '✓ ' : ''}${esc(p.name)}</button>`;
  }).join('');
  const action = !MANAGE ? '' : free.length
    ? btn('Share', 'feed-add', { kind, src: srcId, to: free.filter((p) => want.has(p.id)).map((p) => p.id).join(','), p: JSON.stringify(payload) }, 'primary', { busy: 'Sharing…' })
    : has.length ? stop() : '';
  return shareRow(img, title, sub, `<div class="af-chips-tog">${chips}</div>${action}`);
}
// Share is one compact list at a time (Blake 2026-11-18: "a lot of massive
// things everywhere"): a small square picture, the title, one button.
function shareRow(img, title, sub, action, extra = '') {
  return `<div class="af-srow" role="listitem">${img ? `<img class="af-srow-img" src="${esc(img)}" alt="" loading="lazy">` : '<span class="af-srow-img af-srow-noimg"></span>'}<div class="af-srow-txt"><strong>${esc(title)}</strong>${sub ? `<div class="af-muted">${esc(sub)}</div>` : ''}${extra}</div>${action ? `<div class="af-srow-act">${action}</div>` : ''}</div>`;
}
const shareList = (rows, emptyText) => {
  if (findWords().length) rows = rows.filter((h) => textHits(plainText(h)));
  return rows.length ? `<div class="af-slist" role="list">${rows.join('')}</div>` : findEmpty(emptyText);
};
// Share shows the 10 most recent of each list (Blake 2026-11-18: "max
// pagination at 10 most recent as default"); Show all opens the rest in place.
const SHARE_CAP = 10;
const shareCap = (rows) => (S.shareAll ? rows : rows.slice(0, SHARE_CAP));
const shareMore = (total) => (!S.shareAll && total > SHARE_CAP ? `<div class="af-list-foot">${btn(`Show all ${num(total)}`, 'share-all')}</div>` : '');

// The products attached to a launch, snapshotted under it. Each is its own
// feed row carrying parent_source_id, so unsharing the launch takes them with
// it and nothing live is joined into an affiliate's read. A title the
// affiliate already sees on the launch is not repeated.
async function shareLaunchProducts(launchId, pgs) {
  const rows = (S.share?.launchProducts || []).filter((x) => String(x.launch_id) === String(launchId));
  if (!rows.length) return;
  const seen = new Set();
  const payload = [];
  for (const x of rows) {
    const title = String(x.product_title || '').trim().slice(0, 200);
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    for (const pg of pgs) payload.push({ company_entity_id: CO, program_id: pg, kind: 'product',
      source_id: `launch:${launchId}:${title}`.slice(0, 100), parent_source_id: String(launchId), title });
  }
  if (!payload.length) return;
  try { await db.from('affiliate_feed_items').upsert(payload, { onConflict: 'program_id,kind,source_id', ignoreDuplicates: true }); }
  catch (_) { /* the launch is shared; its product list is not worth failing on */ }
}

// Already there (an auto-shared launch, another tab) is what was asked for,
// so one duplicate never fails the other programs. One statement: all or none.
const addToFeed = async (rows) => must(await db.from('affiliate_feed_items').upsert(rows, { onConflict: 'program_id,kind,source_id', ignoreDuplicates: true }));
async function stopSharing(ids) {
  const { data, error } = await db.from('affiliate_feed_items').delete().in('id', ids).eq('company_entity_id', CO).select();
  if (error) throw error;
  if (!data?.length) throw new Error('Not removed: your account may no longer manage this program.');
  // The products shared under a launch go with it; left behind they would
  // be invisible rows nobody can reach.
  for (const gone of data) {
    if (gone?.kind !== 'launch' || !gone.source_id) continue;
    await db.from('affiliate_feed_items').delete()
      .eq('company_entity_id', CO).eq('program_id', gone.program_id).eq('parent_source_id', String(gone.source_id));
  }
}
// Whether a program can be given what another already shares: a product page
// belongs to a store, so two programs on different stores do not swap them.
function canCopyShare(f, p) {
  if (f.kind !== 'product') return true;
  const a = programShop(progOf(f)); const b = programShop(p);
  return !a || !b || a === b;
}

async function renderShare() {
  // "Loading" only when something is being read: writing it on every draw
  // would throw away the posts keepEmbeds carries over.
  if (!S.share) {
    $('shareBody').innerHTML = card('Share with affiliates', '<p class="af-muted">Loading…</p>');
    await (S.shareLoading ||= loadShareSources().finally(() => { S.shareLoading = null; }));
    // Drawn again from the top: the switcher's narrowing ended with the draw
    // that started this read.
    if (S.tab === 'share') render();
    return;
  }
  const sh = S.share; const d = S.d;
  const launches = sh.launches.map((x) => shareItem('launch', x.id, x.title || 'Launch', fmtDate(x.launch_date), cardImage(x.launch_image_url),
    { title: x.title || 'Launch', event_on: x.launch_date, image_url: cardImage(x.launch_image_url), product_path: x.landing_page_url ? pathOf(x.landing_page_url) : null }));
  const products = sh.products.map((x) => shareItem('product', x.shopify_handle, x.product_title, x.product_type || '', cardImage(x.image_url),
    { title: x.product_title, image_url: cardImage(x.image_url), product_path: `/products/${x.shopify_handle}` }, x.pgs || null));
  const ads = sh.ads.map((x) => shareItem('ad', x.ad_id, x.title || x.ad_name || 'Ad',
    [x.effective_status === 'ACTIVE' ? 'Running now' : x.last_day ? `Ran until ${fmtDate(x.last_day)}` : '', x.body ? String(x.body).slice(0, 90) : ''].filter(Boolean).join(' · '),
    sh.signed[x.image_path] || null,
    { title: String(x.title || x.ad_name || 'Ad').slice(0, 200), note: x.body ? String(x.body).slice(0, 1000) : null,
      product_path: safePath(x.link_path) || (x.link_url ? pathOf(x.link_url) : null), image_path: x.image_path }));
  // A product shared under a launch belongs to that launch's card, not to a
  // card of its own.
  const childCount = (f) => d.feed.filter((g) => g.program_id === f.program_id && g.parent_source_id && String(g.parent_source_id) === String(f.source_id)).length;
  // One row per shared thing, however many programs have it (Blake
  // 2026-12-28), newest first; the switcher keeps the ones its program has.
  const progs = shareProgs();
  const groups = new Map();
  for (const f of d.feed) {
    if (f.parent_source_id || !progs.some((p) => p.id === f.program_id)) continue;
    const k = shareKey(f.kind, f.source_id);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(f);
  }
  const sharedAll = [...groups.values()];
  const KIND = { launch: 'Launch', product: 'Product', ad: 'Ad' };
  // A share with nobody named is for the whole program, which is every share
  // made before 2026-11-21. Naming anyone narrows it to those people.
  // A null audience is could-not-read, not nobody-named: say what every share
  // meant before this existed, and do not offer to change what we never read,
  // because saving replaces the whole audience (review of #1350).
  const audKnown = Array.isArray(d.audience);
  const audOf = (id) => (audKnown ? d.audience.filter((x) => x.feed_item_id === id) : []);
  const inProgram = (f) => (d.affiliates || []).filter((a) => a.program_id === f.program_id && a.status !== 'ended').length;
  const who = (rows) => rows.map((f) => [f, audOf(f.id).length]).filter(([, n]) => n)
    .map(([f, n]) => `${progs.length > 1 ? `${progName(f.program_id)}: ` : ''}${num(n)} of ${num(inProgram(f))}`).join(', ') || 'Everyone';
  // A program's chip adds the thing there or stops it. A product goes only
  // where the store is the same: another store may not have that page.
  const shareChips = (f) => {
    const all = sharedRowsOf(f.kind, f.source_id);
    return progs.map((p) => {
      const row = all.find((x) => x.program_id === p.id);
      if (!MANAGE) return row ? pill(p.name) : '';
      if (!row && !canCopyShare(f, p)) return '';
      const n = row ? audOf(row.id).length : 0;
      return `<button type="button" class="af-chip-tog${row ? ' is-on' : ''}" aria-pressed="${!!row}" data-act="feed-toggle" data-from="${esc(f.id)}" data-to="${esc(p.id)}"${n ? ` data-confirm="1" data-confirmtext="Click again: ${num(n)} named"` : ''}>${row ? '✓' : '+'} ${esc(p.name)}</button>`;
    }).join('');
  };
  // A launch's attached products are counted, NOT called products to push
  // (2026-12-11): the rep portal draws no product list under a launch card, so
  // telling a manager that three products were pushed would say reps saw
  // something they never did. They are the launch's own products, which is
  // what the count means; what a rep can post or ask for is a shared product.
  const sharedRows = sharedAll.map((rows) => {
    const f = rows[0];
    return shareRow(f.image_url, f.title,
      `${KIND[f.kind] || ''}${f.event_on ? ` · ${fmtDate(f.event_on)}` : ''}${f.kind === 'launch' && childCount(f) ? ` · ${childCount(f)} product(s) in it` : ''} · ${who(rows)}`,
      `${progs.length > 1 ? `<div class="af-chips-tog">${shareChips(f)}</div>` : ''}${
        MANAGE ? `${audKnown ? btn('Who sees it', 'feed-who', { id: f.id }, 'surface') : ''}${progs.length > 1 ? '' : btn('Stop sharing', 'feed-remove', { id: f.id })}` : ''}`);
  });
  const off = MANAGE ? shareProgs().filter((p) => shareDefault().includes(p.id) && needsStore(p)) : [];
  const storeLine = off.length ? `<div class="af-share-store"><span class="bcn-status bcn-status--warn" id="storeNeeded">Affiliate links are off${S.programs.length > 1 ? ` in ${esc(off.map((p) => p.name).join(', '))}` : ''}: no store picked.</span>${btn('Settings', 'pick-program', { id: off[0].id, t: 'program' }, 'surface')}</div>` : '';
  const waiting = (d.content || []).filter((x) => x.state === 'submitted').length;
  const tabs = [
    ['shared', 'Shared', sharedAll.length],
    ['content', 'From affiliates', waiting || null],
    ['launches', 'Launches', launches.length],
    ['ads', 'Ads', ads.length],
    ['products', 'Products', null],
  ];
  if (!tabs.some(([k]) => k === S.shareTab)) S.shareTab = waiting ? 'content' : 'shared';
  const chips = subtabs('Share', tabs.map(([k, label, n]) => [k, label, n]), 'share-tab', S.shareTab);
  const capped = (rows, emptyText) => `${shareList(shareCap(rows), emptyText)}${shareMore(rows.length)}`;
  const views = {
    shared: () => card('What your affiliates see', capped(sharedRows, 'Nothing shared yet. Pick from Launches, Ads or Products.'), `${num(sharedAll.length)} shared`),
    // What affiliates send in comes back through Share too (Blake 2026-11-18).
    content: () => contentCard() || card('From affiliates', empty('Content did not load. Reload the page.')),
    launches: () => card('Upcoming launches', capped(launches, 'No upcoming launches.')),
    ads: () => card('Recent ads', capped(ads, 'No recent ads with a picture.')),
    products: () => card('Products', `<div class="af-row">${field('Find a product', input('prodQ', `placeholder="Name" value="${esc(sh.q)}"`))}${btn('Search', 'prod-search', {}, 'surface')}</div>${
      products.length ? capped(products, '') : (sh.q ? empty(sh.otherStore ? `Nothing by that name in ${sh.shops}.` : 'No products match.') : '<p class="af-muted">Search to pick products.</p>')}${
      sh.otherStore ? `<p class="af-muted">${num(sh.otherStore)} match in your other stores. Codes are made in ${esc(sh.shops || '')}, so only what is sold there can be shared here \u2014 and one product can be named differently from store to store.</p>` : ''}`, '', '', shopifyMark('af-head-mark')),
  };
  const html = [
    storeLine,
    chips,
    views[S.shareTab](),
    sh.failed.length ? `<p class="af-muted">Could not load: ${esc(sh.failed.join(', '))}.</p>` : '',
  ].join('');
  const host = $('shareBody');
  keepEmbeds(host, () => { host.innerHTML = html; });
}

// ── Commissions ──────────────────────────────────────────────────────────
// "Why didn't this order count?" / "why did my balance drop?" answered on the
// page (Blake 2026-11-18): one order, the code, the eligible amount, every
// commission line and where each one went.
// "Why didn't this order count?" is answered on Money and stays there (Blake
// 2026-11-18), but as a dialog opened from the foot of the payout list rather
// than a full-width form under the payments (Blake 2026-12-03).
function orderLookupHtml() {
  const L = S.lookup;
  const wrap = (body) => `<div class="af-olq">${body}</div>`;
  const form = `<div class="af-row">${field('Order number', input('olq', `placeholder="1001" value="${esc(L?.q || '')}" inputmode="numeric"`))}${btn('Look up', 'order-lookup', {}, 'surface')}${L ? btn('Clear', 'order-lookup-clear', {}, 'ghost') : ''}</div>`;
  if (!L) return wrap(form);
  if (L.loading) return wrap(`${form}<p class="af-muted">Looking…</p>`);
  if (L.error) return wrap(`${form}<p class="af-muted">${esc(L.error)}</p>`);
  const p = prog();
  if (!L.attr) {
    const o = L.order;
    const why = !o ? `SILO has no order ${esc(L.q)} yet. Orders arrive a few times a day; a very new one may not be here yet.`
      : !(o.discount_codes || []).length ? `Order ${esc(o.order_number || L.q)} used no discount code, so no affiliate is credited.`
      : `Order ${esc(o.order_number || L.q)} used ${(o.discount_codes || []).map((c) => `<span class="af-mono">${esc(c)}</span>`).join(', ')}, which is not a code in ${esc(p?.name || 'this program')}.`;
    return wrap(`${form}<p>${why}</p>`);
  }
  const a = L.attr;
  const cur = a.order_currency || p?.currency;
  const KIND = { accrual: 'Earned', refund_adjustment: 'Taken back (refund or cancellation)', manual_adjustment: 'Adjusted by hand', seed_payback: 'Product payback' };
  const PAY = { draft: 'in a draft payout', approved: 'in an approved payout', exported: 'in an exported payout', marked_paid: 'paid', paid: 'paid' };
  const kv = (k, v) => `<div class="af-kv-line"><span class="af-muted">${esc(k)}</span> ${v}</div>`;
  const lines = L.lines.length ? `<div class="af-slist" role="list">${L.lines.map((l) => `<div class="af-srow" role="listitem"><div class="af-srow-txt"><strong>${esc(KIND[l.kind] || l.kind)}</strong><div class="af-muted">${fmtDate(l.created_at)}${l.memo ? ` · ${esc(l.memo)}` : ''}</div></div><div class="af-srow-act"><span class="af-mono">${esc(formatMoney(l.amount_cents, l.currency))}</span><div class="af-muted">${esc(L.payoutOf[l.id] ? PAY[L.payoutOf[l.id]] || L.payoutOf[l.id] : 'not in a payout yet')}</div></div></div>`).join('')}</div>`
    : `<p class="af-muted">${attributionVerdict(a).earns ? 'No commission yet. Commissions update every night.' : 'No commission: this order is not credited.'}</p>`;
  const total = L.lines.reduce((n, l) => n + Number(l.amount_cents || 0), 0);
  return wrap(`${form}
    <div class="af-item-head">Order <span class="af-mono">${esc(a.order_number || a.order_id)}</span> · ${fmtDate(a.order_day)} ${attributionVerdict(a).earns ? pill('counted', 'pos') : pill('not counted')}</div>
    ${kv('Why', esc(attributionVerdict(a).label))}
    ${kv('Affiliate', esc(S.d.affById[a.affiliate_id]?.display_name || '—'))}
    ${kv('Code', a.matched_code ? `<span class="af-mono">${esc(a.matched_code)}</span>` : '—')}${a.codes_on_order > 1 ? kv('Codes on the order', num(a.codes_on_order)) : ''}
    ${a.credit_source === 'link_visit' ? kv('Link visit', `<span class="af-mono">${esc(a.matched_utm_campaign || '')}</span>${a.link_visit_at ? ` · ${fmtDate(a.link_visit_at)}` : ''}`) : ''}
    ${kv('Order subtotal', esc(formatMoney(a.gross_subtotal_cents, cur)))}
    ${kv('Refunded', esc(formatMoney(a.refunded_subtotal_cents, cur)))}
    ${kv('Eligible for commission', esc(formatMoney(a.commissionable_cents, cur)))}
    <h3 class="af-settings-title" style="margin:12px 0 4px;">Commission</h3>${lines}
    ${L.lines.length ? kv('Net', `<span class="af-mono">${esc(formatMoney(total, p?.currency))}</span>`) : ''}`);
}
async function orderLookup(q) {
  const p = prog();
  q = String(q || '').trim().replace(/^#/, '');
  if (!q) return 'Type an order number.';
  S.lookup = { q, loading: true }; renderDialog();
  const variants = [q, `#${q}`];
  try {
    let aq = db.from('affiliate_attributions').select('*').eq('company_entity_id', CO);
    if (!companyMulti()) aq = aq.eq('program_id', p.id);
    const { data: at, error } = await aq.in('order_number', variants).limit(1);
    if (error) throw error;
    const attr = (at || [])[0] || null;
    if (!attr) {
      const { data: o } = await db.from('shopify_orders').select('order_number, discount_codes').eq('company_entity_id', CO).in('order_number', variants).limit(1);
      S.lookup = { q, attr: null, order: (o || [])[0] || null };
    } else {
      const { data: lines, error: lErr } = await db.from('affiliate_commission_ledger').select('id, kind, amount_cents, currency, memo, created_at')
        .eq('company_entity_id', CO).eq('attribution_id', attr.id).order('created_at');
      if (lErr) throw lErr;
      const payoutOf = {};
      const ids = (lines || []).map((l) => l.id);
      if (ids.length) {
        const { data: items } = await db.from('affiliate_payout_items').select('ledger_entry_id, payout_id').eq('company_entity_id', CO).in('ledger_entry_id', ids);
        const pids = [...new Set((items || []).map((i) => i.payout_id))];
        const { data: pays } = pids.length ? await db.from('affiliate_payouts').select('id, status').eq('company_entity_id', CO).in('id', pids).neq('status', 'void') : { data: [] };
        const st = Object.fromEntries((pays || []).map((x) => [x.id, x.status]));
        for (const i of items || []) if (st[i.payout_id]) payoutOf[i.ledger_entry_id] = st[i.payout_id];
      }
      S.lookup = { q, attr, lines: lines || [], payoutOf };
    }
  } catch (e) { S.lookup = { q, error: `Could not look that up: ${e.message}` }; }
  renderDialog();
  return null;
}

// What stands in for the code on an order no code was used on: the campaign
// the rep's link carried (20261204040000).
const linkCell = (r) => esc(r.matched_code
  || (r.credit_source === 'link_visit' ? `link · ${r.matched_utm_campaign || ''}` : '—'));

function commissionsBodyHtml() {
  const d = S.d; const p = prog();
  const attrRow = (r) => {
    const v = attributionVerdict(r);
    const base = formatMoney(r.commissionable_cents, r.order_currency);
    return `<article class="af-item af-item--compact" role="listitem"><div class="af-item-body"><div class="af-item-head">${esc(d.affById[r.affiliate_id]?.display_name || '—')} ${v.earns ? pill(v.label, 'pos') : pill(v.label, 'neg')}</div><div class="af-muted">${fmtDate(r.order_day)} · <span class="af-mono">${esc(r.order_number || r.order_id)}</span> · <span class="af-mono">${linkCell(r)}</span></div><div class="af-kv-line">Base ${base}${r.codes_on_order > 1 ? ` · ${r.codes_on_order} codes on order` : ''}</div></div>${r.order_number ? `<div class="af-item-foot"><div class="af-actions">${btn('Explain', 'order-explain', { q: r.order_number })}</div></div>` : ''}</article>`;
  };
  const periodRow = (x) => {
    const t = d.periodTotals.filter((r) => r.period_id === x.id);
    const total = t.length ? t.map((r) => formatMoney(r.amount_cents, r.currency)).join(', ') : formatMoney(0, p.currency);
    return `<article class="af-item af-item--compact" role="listitem"><div class="af-item-body"><div class="af-item-head">${fmtDate(x.period_start)} → ${fmtDate(x.period_end)} ${statusPill(x.status)}</div><div class="af-kv-line">Total ${total}${x.approved_at ? ` · approved ${fmtTime(x.approved_at)}` : ''}</div></div><div class="af-item-foot"><div class="af-actions">${MANAGE && x.status === 'open' ? btn('Submit', 'period-submit', { id: x.id }, 'surface') : ''}${MONEY && x.status === 'under_review' ? btn('Approve', 'period-approve', { id: x.id }, 'primary', { confirm: true }) : ''}</div></div></article>`;
  };
  const ledgerRow = (l) => `<article class="af-item af-item--compact" role="listitem"><div class="af-item-body"><div class="af-item-head">${esc(d.affById[l.affiliate_id]?.display_name || '—')} · ${formatMoney(l.amount_cents, l.currency)}</div><div class="af-muted">${fmtTime(l.created_at)} · ${esc(l.kind.replaceAll('_', ' '))}${l.order_id ? ` · <span class="af-mono">${esc(l.order_id)}</span>` : ''}</div>${l.memo ? `<div class="af-kv-line">${esc(l.memo)}</div>` : ''}</div></article>`;
  return [
    // Top affiliates is not here: it is the same leaderboard People already
    // draws, and Money is for money (Blake 2026-12-03).
    // The same window as Home and Money, by two calendar dates (Blake
    // 2026-11-20). These two lists are the latest 300 rows the page holds,
    // not the whole history, so the dates narrow what is here and both the
    // subtitle and the empty line keep saying so -- an older date is "not in
    // the latest 300", which is not the same as "nothing happened".
    // A table, not stacked cards (audit finding 7): same rows, lined up and
    // sortable, four to a screen instead of two.
    more('Every order', [card('Orders', `<div class="af-ctl">${rangePicker('ovo')}</div>${table([
      { left: true, h: 'Order', sort: 'order', f: (r) => `<span class="af-mono">${esc(r.order_number || r.order_id)}</span><div class="af-sub">${fmtDate(r.order_day)}</div>` },
      { left: true, h: 'Person', sort: 'who', f: (r) => esc(d.affById[r.affiliate_id]?.display_name || '—') },
      { left: true, h: 'Code', f: (r) => `<span class="af-mono">${linkCell(r)}</span>` },
      { left: true, h: 'Basis', f: (r) => { const v = attributionVerdict(r); return v.earns ? pill(v.label, 'pos') : pill(v.label, 'neg'); } },
      { num: true, h: 'Base', sort: 'base', f: (r) => `${formatMoney(r.commissionable_cents, r.order_currency)}${r.codes_on_order > 1 ? `<div class="af-sub">${r.codes_on_order} codes on order</div>` : ''}` },
      { h: '', f: (r) => `<div class="af-rowacts">${r.order_number ? btn('Explain', 'order-explain', { q: r.order_number }) : ''}</div>` },
    ], recSortRows(recWindow(d.attributions, (x) => x.order_day), {
      order: (r) => String(r.order_number || r.order_id || ''),
      who: (r) => String(d.affById[r.affiliate_id]?.display_name || '').toLowerCase(),
      base: (r) => Number(r.commissionable_cents || 0),
    }), recWin().custom ? 'No orders on those dates, within the latest 300.' : 'No orders matched yet.', recSortSpec())}`, recWin().custom ? `${fmtDate(recWin().from)} – ${fmtDate(recWin().to)} · of the latest 300` : 'latest 300', '', shopifyMark('af-head-mark'))]),
    more('Periods and ledger', [
      card('Review periods', `${itemList(d.periods, periodRow, 'No periods yet.')}
      ${MANAGE ? `<div class="af-row" style="margin-top:8px;">${field('Start', input('perStart', 'type="date"'))}${field('End', input('perEnd', 'type="date"'))}${btn('Open period', 'period-add', {}, 'primary')}</div>` : ''}`),
      card('Commission ledger', `${table([
        { left: true, h: 'Person', sort: 'who', f: (l) => esc(d.affById[l.affiliate_id]?.display_name || '—') },
        { left: true, h: 'Kind', f: (l) => `${esc(l.kind.replaceAll('_', ' '))}${l.order_id ? `<div class="af-sub">${esc(l.order_id)}</div>` : ''}` },
        { left: true, h: 'When', sort: 'when', f: (l) => `<span class="af-sub">${fmtTime(l.created_at)}</span>` },
        { left: true, h: 'Why', f: (l) => (l.memo ? esc(l.memo) : '<span class="af-muted">—</span>') },
        { num: true, h: 'Amount', sort: 'amount', f: (l) => formatMoney(l.amount_cents, l.currency) },
      ], recSortRows(recWindow(d.ledger, (x) => x.order_day || x.created_at), {
        who: (l) => String(d.affById[l.affiliate_id]?.display_name || '').toLowerCase(),
        when: (l) => String(l.created_at || ''),
        amount: (l) => Number(l.amount_cents || 0),
      }), recWin().custom ? 'No commission lines on those dates, within the latest 300.' : 'No commission lines yet.', recSortSpec())}
      ${MONEY ? `<div class="af-row" style="margin-top:8px;">${field('Adjust affiliate', `<select class="bcn-field" id="adjAff">${d.affiliates.map((a) => `<option value="${a.id}">${esc(a.display_name)}</option>`).join('')}</select>`)}${field(`Amount in ${esc(p.currency)}`, input('adjAmt', 'inputmode="decimal"'))}${field('Why', input('adjMemo'))}${btn('Add adjustment', 'adjust', {}, 'primary', { confirm: true })}</div>` : '<p class="af-muted">Manual adjustments need journal-entry approval.</p>'}`),
    ]),
  ].join('');
}

// ── Payouts ──────────────────────────────────────────────────────────────
function renderPayoutsTab({ quiet = false } = {}) {
  if (!SEES_MONEY) { $('payoutsBody').innerHTML = card('Money', '<p class="af-muted" id="moneyHidden">Earnings and payouts are shown to Affiliate Studio managers and finance.</p>'); return; }
  $('payoutsBody').innerHTML = `${payoutPayHtml()}<section id="commissionsBody" class="af-stack" aria-label="Commissions">${commissionsBodyHtml()}</section>`;
  // After the rows are on the page, so a settled attempt redraws over them.
  if (!quiet && payProgs().some(paysByPaypal)) checkOpenAttemptsOnce();
}
// The status view exposes `credentials_set` and `is_active` -- never the
// credential itself and no `connected` flag. Read those two, or the Send
// button never appears on a rail that is in fact connected.
// Actions that can change stored state and then fail. The page re-reads after
// one, so the buttons describe the database and not what was true before.
// The People presses that may have changed something before they failed (a
// link minted, a person approved) read again too, so the row stops offering
// the press over stale data.
const RELOAD_AFTER_FAILURE = new Set(['pp-send', 'pp-send-all', 'pp-refresh', 'lane-send', 'pl-send', 'pl-copy-send', 'pl-invite', 'pl-reach', 'am-send', 'am-rest']);
// Never offered as Try again from the saved line: a send may already have gone.
const NO_RETRY = new Set(['pp-send', 'pp-send-all', 'pp-refresh', 'lane-send', 'pl-send', 'am-send', 'am-rest', 'pl-copy-send', 'pl-invite', 'pl-dm-sent']);

function payConnLive(conn) {
  return Boolean(conn && conn.is_active !== false && conn.credentials_set);
}

// Whether this payout can be sent right now, by the SAME rule the database
// uses -- `affiliate_payout_send_claim` refuses a payout whose newest attempt
// in this environment is unknown, sent, unclaimed or PAID, and a live attempt
// blocks every environment while a sandbox test blocks only another test.
// One helper, because the row's buttons and "Send all approved" disagreeing
// means offering a person a button the database will refuse (found in the
// first sandbox run: Test send was still offered on an attempt already paid).
const BLOCKS_A_SEND = ['unknown', 'sent', 'unclaimed', 'paid'];
function sendState(x) {
  const sn = S.d.sendByPayout[x.id];
  const connEnv = S.d.payConn?.environment === 'live' ? 'live' : 'sandbox';
  const attemptEnv = sn?.environment === 'live' ? 'live' : 'sandbox';
  const open = Boolean(sn && BLOCKS_A_SEND.includes(sn.state));
  const blocked = open && (attemptEnv === 'live' || attemptEnv === connEnv);
  return {
    attempt: sn || null,
    attemptEnv,
    test: connEnv !== 'live',
    blocked,
    crossAccount: blocked && attemptEnv !== connEnv,
    email: S.d.payEmailByAff[x.affiliate_id] || null,
    sendable: !blocked && payConnLive(S.d.payConn) && Boolean(S.d.payEmailByAff[x.affiliate_id]),
  };
}

// Every payout with an attempt still open on the CONNECTED account, the ones
// that block a send first. Two boundaries matter here, and both were missed:
// - The endpoint's untargeted refresh reads only the oldest 50 open attempts
//   across the company, so each payout is checked by its OWN id (review
//   cycle 1).
// - The page's history list is the newest 200 attempts of ANY state, so an
//   older open attempt behind 200 paid ones is not in it. The worklist is
//   therefore its own query, open states only, paged to the end (cycle 2).
// An open attempt is always its payout's newest in its environment: the claim
// refuses a new attempt while one is open. Attempts on the other account are
// left alone, because reconciling across accounts is refused by design.
const OPEN_RANK = { unknown: 0, sent: 1, unclaimed: 2 };
const OPEN_PAGE = 1000;
async function openAttemptPayoutIds() {
  const connEnv = S.d.payConn?.environment === 'live' ? 'live' : 'sandbox';
  // Paged by a keyset on `id`, never by offset: this set shrinks while it is
  // read (another tab's check, or the reconcile straight after a send, can
  // settle a row), and an offset then skips whatever slid into the gap. `id`
  // is unique and never changes, so "everything below the last id seen" is
  // the same question however the set moved (review of #1274).
  const rows = [];
  for (let after = null; ;) {
    let q = db.from('affiliate_payout_sends')
      .select('id, payout_id, state, environment')
      .eq('company_entity_id', CO)
      .in('state', Object.keys(OPEN_RANK));
    if (after) q = q.lt('id', after);
    const page = must(await q.order('id', { ascending: false }).limit(OPEN_PAGE)) || [];
    rows.push(...page);
    if (page.length < OPEN_PAGE) break;
    after = page[page.length - 1].id;
  }
  const seen = new Set();
  return rows
    .filter((sn) => (sn.environment === 'live' ? 'live' : 'sandbox') === connEnv)
    .sort((x, y) => OPEN_RANK[x.state] - OPEN_RANK[y.state])
    .map((sn) => sn.payout_id)
    .filter((id) => !seen.has(id) && seen.add(id));
}
async function checkOpenAttempts() {
  const results = [];
  for (const id of await openAttemptPayoutIds()) {
    try {
      const r = await invoke('affiliate-payouts', { action: 'refresh', payout_id: id });
      results.push(...(r.results || []));
    } catch (e) {
      results.push({ payout_id: id, error: e.message });
    }
  }
  return results;
}
const SETTLED = ['paid', 'returned', 'refused', 'unclaimed'];

// Open attempts are checked once per page load, rather than behind a button a
// person has to know to press. The flag is what stops a re-render from
// calling PayPal again.
let ppAutoChecked = false;
async function checkOpenAttemptsOnce() {
  if (ppAutoChecked) return;
  if (!payConnLive(S.d.payConn)) return;
  ppAutoChecked = true;
  try {
    const results = await checkOpenAttempts();
    if (results.some((x) => SETTLED.includes(x.state))) await reload();
  } catch { /* the rows still say what the database knows; the card has a manual check */ }
}

// The payouts "Send all approved" would actually send, in the order shown.
// The programs Money is about: every one on a company tab, else the one picked.
const payProgs = () => (companyMulti() ? S.programs : [prog()].filter(Boolean));
const paysByPaypal = (x) => x?.payout_method === 'paypal_payouts';
function sendablePayouts() {
  return (S.d.payouts || [])
    .filter((x) => x.method === 'paypal_payouts' && ['approved', 'exported'].includes(x.status))
    .filter((x) => sendState(x).sendable);
}

// An attempt's state as a PILL -- two or three words. The sentence version
// (SEND_WORDS, inside payoutPayHtml) is for a payout's own line, where there
// is room to say what to do about it.
const SEND_STATE_WORDS = {
  unknown: 'No answer', sent: 'With PayPal', unclaimed: 'Unclaimed',
  paid: 'Paid', returned: 'Came back', refused: 'Refused',
};

// ── Auto-pay, as Money reports it ────────────────────────────────────────
// Two cards, and they exist for the same reason: an automation that moves
// money is only trustworthy if a person can see what it did, INCLUDING the
// weeks it decided to do nothing. A silent Friday and a broken schedule look
// identical otherwise.

// What the Friday run did, per program. Shown whenever a program is set to
// auto_friday OR has ever run, so turning the switch off does not erase the
// record of what was paid while it was on.
function moneyAutopayCard() {
  const d = S.d; if (!d) return '';
  const runs = Array.isArray(d.autopayRuns) ? d.autopayRuns : [];
  const progs = payProgs().filter((x) => x.payout_mode === 'auto_friday' || runs.some((r) => r.program_id === x.id));
  if (!progs.length) return '';
  const multi = companyMulti();
  const friday = lastFriday(today());
  const row = (x) => {
    const mine = runs.filter((r) => r.program_id === x.id);
    const last = mine[0] || null;
    const on = x.payout_mode === 'auto_friday';
    // Did THIS program's most recent Friday run at all? A program switched on
    // mid-week has no run yet and is waiting, which is not the same as a run
    // that was due and did not happen.
    const ranLast = mine.some((r) => r.ran_for_date === friday);
    const state = !on ? pill('Off', '')
      : ranLast ? pill('Ran', 'pos')
        : last ? pill('Not run yet this week', 'warn')
          : pill('Waiting for Friday', 'accent');
    const what = last
      ? [
        last.approved > 0
          ? `${esc(formatMoney(last.approved_cents, last.currency || x.currency))} to ${esc(plural(last.approved, 'affiliate'))}`
          : 'nobody was owed anything past the refund hold',
        last.over_ceiling > 0 ? `${num(last.over_ceiling)} over the limit, waiting for you` : '',
        last.errored > 0 ? `${num(last.errored)} could not be built` : '',
      ].filter(Boolean).join(' · ')
      : 'No Friday has run yet.';
    const ceiling = Number(x.auto_pay_ceiling_cents);
    return `<div class="af-auto-row"><span>${multi ? `${esc(x.name)} · ` : ''}`
      + `${last ? `Friday ${esc(fmtDate(last.ran_for_date))}` : `Next Friday ${esc(fmtDate(nextFriday(today())))}`}`
      + `<div class="af-muted">${esc(what)}</div></span>${state}</div>`
      + (on && Number.isFinite(ceiling) && ceiling > 0
        ? `<div class="af-muted af-pay-meter-cap">Up to ${esc(formatMoney(ceiling, x.currency))} goes out without you; anything more is built as a draft for you to approve.</div>`
        : '');
  };
  return surface('Paying on its own', `<div class="af-auto">${progs.map(row).join('')}</div>`
    + '<p class="af-muted">Every Friday, in your own timezone: what each affiliate is owed once it is past your refund hold, sent from your PayPal. Anything over the limit waits as a draft for you. A Friday the run misses is caught up over the weekend.</p>',
  `${num(progs.filter((x) => x.payout_mode === 'auto_friday').length)} on`);
}

// Attempts that will not sort themselves out. Everything here is a payment
// whose money is somewhere a person has to look: never answered, came back,
// or sitting unclaimed long enough that PayPal is about to return it.
const UNCLAIMED_WARN_DAYS = 25;
function sendsNeedingAttention() {
  const d = S.d; if (!d || !Array.isArray(d.sends)) return [];
  const byPayout = Object.fromEntries((d.payouts || []).map((x) => [x.id, x]));
  const days = (iso) => (iso ? dayDiff(today(), String(iso).slice(0, 10)) : 0);
  return (d.sends || []).filter((sn) => {
    // Only the newest attempt per payout speaks for it: an earlier `unknown`
    // that was later reconciled into a `paid` attempt is history, not a
    // problem, and listing it would send somebody hunting a payment that
    // already landed.
    if (d.sendByPayout[sn.payout_id]?.id !== sn.id) return false;
    if (sn.state === 'unknown' || sn.state === 'returned') return true;
    return sn.state === 'unclaimed' && days(sn.sent_at || sn.created_at) >= UNCLAIMED_WARN_DAYS;
  }).map((sn) => ({ sn, x: byPayout[sn.payout_id] || null }))
    .sort((a, b) => (a.sn.state === 'unknown' ? -1 : 0) - (b.sn.state === 'unknown' ? -1 : 0));
}
function moneyAttentionCard() {
  const d = S.d; const rows = sendsNeedingAttention();
  if (!rows.length) return '';
  const multi = companyMulti();
  const WHY = {
    unknown: 'PayPal never answered. The money may have gone — check it before sending again.',
    returned: 'The money came back. Nothing is paid, and the balance is owed again.',
    unclaimed: 'Sent, but never claimed. PayPal returns an unclaimed payment after 30 days.',
  };
  const line = ({ sn, x }) => {
    const a = x ? d.affById[x.affiliate_id] : null;
    const retry = MONEY && sn.state === 'unknown' && !sn.provider_batch_id && x
      ? btn('Retry send', 'pp-retry', { id: x.id }, 'surface', { confirm: true }) : '';
    return `<article class="af-item af-item--compact" role="listitem"><div class="af-item-body">`
      + `<div class="af-item-head af-list-who"><span>${esc(a?.display_name || '—')}</span>`
      + `${pill(SEND_STATE_WORDS[sn.state] || sn.state, sn.state === 'unknown' ? 'warn' : 'neg')}</div>`
      + `<div class="af-item-stats">${x ? formatMoney(x.amount_cents, x.currency) : ''}</div>`
      + `<div class="af-muted">${esc(WHY[sn.state] || '')}${sn.sent_at ? ` Sent ${esc(fmtDate(sn.sent_at))}.` : ''}`
      + `${multi && x ? ` ${esc(progName(x.program_id))}.` : ''}</div>`
      // The provider's own words, when it gave any. Not paraphrased: the one
      // thing a person chasing a payment needs is what PayPal actually said.
      + (sn.error_message || sn.error_code ? `<div class="af-muted">${esc(sn.error_message || sn.error_code)}</div>` : '')
      + `</div><div class="af-item-foot"><div class="af-actions">${retry}</div></div></article>`;
  };
  return surface('Payments to look at', `<div role="list">${rows.map(line).join('')}</div>`
    + `<div class="af-row" style="margin-top:8px;">${btn('Check payment status', 'pp-refresh')}</div>`,
  num(rows.length));
}
// The payout account's own controls, as a list rather than a row: the bar
// shows one primary and the ··· holds the rest, and the same list is what
// the dialog draws. Derived from the database every time it is asked, so a
// disconnect while the menu is open cannot leave a stale button behind.
function payAcctMenu() {
  const conn = S.d?.payConn;
  const live = payConnLive(conn);
  const rail = payProgs().some(paysByPaypal);
  const byHand = payProgs().filter((x) => !paysByPaypal(x));
  const multi = companyMulti();
  const out = [];
  if (rail && live) {
    // Asking PayPal what happened to the payments already sent is a money
    // action, so it is the first thing in the menu.
    out.push(btn('Check payment status', 'pp-refresh'));
    out.push(btn('Check connection', 'pp-test'));
    if (MONEY) out.push(btn('Disconnect', 'pp-disconnect', {}, 'surface', { confirm: true }));
  }
  if (rail && !live && MONEY) out.push(btn('Connect PayPal', 'pp-connect-open', {}, 'primary'));
  // Switching a program onto the rail. On the bar the single-program case is
  // already the primary, so it is only here when there is more than one.
  if (MANAGE && byHand.length) {
    out.push(...byHand.map((x) => btn(multi || byHand.length > 1 ? `Pay ${x.name} with PayPal` : 'Pay with PayPal instead', 'pp-use-rail', { pg: x.id }, 'surface', { confirm: true })));
  }
  return out;
}
// Credentials are typed once, in a dialog. Live only (Blake 2026-11-18): the
// sandbox choice is gone from setup. A company still on a sandbox app keeps
// working until it reconnects.
function payAcctConnectBody() {
  const ext = (href, label) => `<a class="af-ppc-link" href="${href}" target="_blank" rel="noopener">${label}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg></a>`;
  return `<section class="af-ppc" aria-label="Connect PayPal">
      <div class="af-ppc-intro">${paypalMark('af-ppc-logo')}
        <p class="af-ppc-sub">Pay affiliates straight from your own PayPal balance.</p>
        <div class="af-ppc-links">${ext('https://www.paypal.com/payoutsweb/landing', 'Get Payouts access')}${ext('https://developer.paypal.com/dashboard/applications', 'Create a Live app')}</div></div>
      <div class="af-ppc-form">
        <label class="af-ppc-field"><span>Client ID</span><input class="bcn-field" id="ppId" autocomplete="off" spellcheck="false" placeholder="From your Live app" /></label>
        <label class="af-ppc-field"><span>Secret</span><input class="bcn-field" id="ppSecret" type="password" autocomplete="off" placeholder="\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022" /></label>
        ${btn('Connect PayPal', 'pp-connect', {}, 'primary')}</div>
    </section>`;
}
function payoutPayHtml() {
  const d = S.d; const multi = companyMulti(); const p = multi ? null : prog();
  // Each row's own program decides its currency and how it is paid.
  const progFor = (r) => progOf(r) || p;
  const curOf = (r) => progFor(r)?.currency;
  const progTag = (r) => (multi ? ` · ${esc(progName(r.program_id))}` : '');
  const bal = d.balances.map((b) => ({ ...b, a: d.affById[b.affiliate_id] }));
  const act = (x) => {
    const b = [];
    if (MONEY && x.status === 'draft') b.push(btn('Approve', 'payout-approve', { id: x.id }, 'primary', { confirm: true }));
    if (MONEY && x.status === 'exported') b.push(`<input class="bcn-field" id="ref-${x.id}" placeholder="Payment reference" aria-label="Payment reference" /><input class="bcn-field" id="pev-${x.id}" placeholder="Where it shows as paid" aria-label="Where it shows as paid" />`, btn('Record as paid', 'payout-paid', { id: x.id }, 'primary', { confirm: true }));
    // The PayPal rail. A payout with an attempt in flight has no Send button:
    // the database refuses it anyway, and offering it would invite a person to
    // keep clicking at a payment that may already have gone.
    if (x.method === 'paypal_payouts' && ['approved', 'exported'].includes(x.status)) {
      const st = sendState(x);
      // A live attempt while the sandbox app is connected blocks the send and
      // cannot be checked either, so say which account to reconnect.
      if (st.blocked && st.crossAccount) b.push(`<span class="af-muted">Reconnect the ${st.attemptEnv} PayPal account to check that payment</span>`);
      // PayPal never confirmed the attempt. Checking it is read-only, so the
      // one way to ask PayPal again is this button, with the same key.
      else if (st.blocked && MONEY && st.attempt?.state === 'unknown' && !st.attempt.provider_batch_id) b.push(btn('Retry send', 'pp-retry', { id: x.id }, 'surface', { confirm: true }));
      else if (st.blocked) { /* nothing to do here: the attempt is the answer */ }
      else if (!payConnLive(S.d.payConn)) b.push('<span class="af-muted">Connect PayPal first</span>');
      else if (!st.email) b.push('<span class="af-muted">No PayPal address from them yet</span>');
      else if (MONEY) {
        b.push(btn(st.test ? 'Test send (sandbox)' : 'Send with PayPal', 'pp-send', { id: x.id }, 'primary', { confirm: true }));
      }
    }
    if (MANAGE && x.status === 'exported' && x.export_batch_id) b.push(btn('Download again', 'payout-redownload', { batch: x.export_batch_id, pg: x.program_id }));
    // Void is one quiet button; the reason box opens only once it is pressed
    // (Blake 2026-11-18: no always-on input boxes on Money).
    if (MONEY && ['draft', 'approved', 'exported'].includes(x.status)) {
      // Opening and closing only toggles these nodes, never redraws the tab,
      // so text typed into any other box on Money survives.
      b.push(btn('Void', 'payout-void-open', { id: x.id }, 'ghost'),
        `<span class="af-void" id="vw-${x.id}" hidden><input class="bcn-field" id="vr-${x.id}" placeholder="Why void it?" aria-label="Reason to void" />${btn('Void payout', 'payout-void', { id: x.id }, 'danger', { confirm: true })}${btn('Cancel', 'payout-void-close', { id: x.id }, 'ghost')}</span>`);
    }
    return `<div class="af-actions">${b.join('')}</div>`;
  };
  const approved = d.payouts.filter((x) => x.status === 'approved');
  const paypalRail = payProgs().some(paysByPaypal);
  const byHand = payProgs().filter((x) => !paysByPaypal(x));
  const railBtns = (kind) => byHand.map((x) => btn(multi ? `Pay ${x.name} with PayPal` : 'Pay with PayPal instead', 'pp-use-rail', { pg: x.id }, kind, { confirm: true })).join('');
  const sendable = paypalRail ? sendablePayouts() : [];
  const sendTest = S.d.payConn?.environment !== 'live';
  const conn = d.payConn;
  const live = payConnLive(conn);

  // What an attempt is doing, in the words a person needs. `unknown` is the
  // one that matters: the money may have gone, so the next step is to check
  // rather than to send again.
  const SEND_WORDS = {
    unknown: 'sent, no answer yet — check before sending again',
    sent: 'sent, waiting on PayPal',
    unclaimed: 'waiting for them to claim it',
    paid: 'paid',
    returned: 'came back',
    refused: 'refused',
  };
  const sendLine = (x) => {
    const sn = d.sendByPayout[x.id];
    if (!sn) return '';
    const why = sn.error_message || sn.error_code;
    const where = sn.environment && sn.environment !== 'live' ? ' (sandbox test)' : '';
    return `<div class="af-muted">PayPal${where}: ${esc(SEND_WORDS[sn.state] || sn.state)}${sn.attempt > 1 ? ` · try ${num(sn.attempt)}` : ''}${why ? ` · ${esc(why)}` : ''}</div>`;
  };

  // The account the money leaves from, as a chip in the one control row at
  // the top of Money (Blake 2026-12-03: "rethink whole page ui here"). It is
  // state, not a form: connecting is typed once in a dialog, and the handful
  // of controls that go with it live behind the row's one ···, so setup can
  // never park itself between two lists of payments again.
  const payAcctChip = () => {
    let state; let note = '';
    if (!paypalRail) {
      if (!MANAGE) return '';
      state = pill('Paid by hand', '');
      note = multi ? 'no PayPal rail' : 'not using PayPal';
    } else if (!live) {
      state = pill('Not connected', 'warn');
      // The control row's primary already says Connect PayPal, so the chip
      // does not repeat it; someone who cannot connect is told who does.
      note = MONEY ? '' : 'someone who approves payouts connects it';
    } else {
      state = conn.payouts_enabled === false ? pill('Payouts not enabled', 'warn')
        : conn.environment === 'live' ? pill('Live', 'pos') : pill('Sandbox', 'warn');
      note = conn.payouts_enabled === false ? 'PayPal has not enabled Payouts yet'
        : conn.environment !== 'live' ? 'test payments only. Nobody is paid'
          : (conn.last_test_success === false && conn.last_test_error) || '';
    }
    // The account it pays FROM is named whenever there is one, sandbox
    // included: which PayPal the money leaves is the thing a person checks.
    const mail = live && conn.account_email ? `<span class="af-acct-note af-mono af-muted">${esc(conn.account_email)}</span>` : '';
    return `<span class="af-acct" id="payAcct">${paypalRail ? paypalMark('af-acct-logo') : ''}${state}${mail}${
      note ? `<span class="af-acct-note af-muted">${esc(note)}</span>` : ''}</span>`;
  };
  const ppChip = (affId) => {
    const em = d.payEmailByAff[affId];
    const a = d.affById[affId];
    if (!paysByPaypal(a ? progFor(a) : p)) return '';
    return em ? `<span class="af-pp-chip" title="Paid to this PayPal">${paypalMark('af-pp-chip-logo')}<span class="af-mono">${esc(em)}</span></span>`
      : '<span class="af-pp-chip af-pp-chip--none">No PayPal email yet</span>';
  };
  const face = (a) => (a ? listThumb({ name: a.display_name, email: a.contact_email }, affiliatePhotoUrl(a, d.prospectById[a.from_prospect_id]?.evidence)) : '');
  // Export is a control of the whole list, so it is always on the page:
  // greyed with the reason when there is nothing approved (audit finding 5 --
  // Blake could not find the payout CSV because it only existed once a payout
  // was approved, at the foot of a card).
  const exportBtn = MANAGE
    // Quiet in the foot: the one primary on Money is the next thing to DO
    // with the money, never the download.
    ? btn(approved.length ? `Export CSV · ${num(approved.length)}` : 'Export CSV', 'payout-export', {}, 'surface',
      { confirm: !!approved.length, disabled: !approved.length, title: approved.length ? `Download ${plural(approved.length, 'approved payout')} as a CSV` : 'Nothing approved to export yet. Build a payout, approve it, and this downloads it as a CSV.' })
    : '';
  // ── One payout workflow (Blake 2026-12-03: "rethink whole page ui here").
  // Money is one control row, the money band, and ONE list a person walks
  // down: owed -> built -> sent -> paid. Ready to pay and Payouts used to be
  // two stacked sections, so what you were about to do and the record of what
  // you already did never lined up, and an empty one of them spent a screen
  // saying nothing.
  const owedRows = bal.filter((r) => Number(r.unclaimed_cents) > 0).map((r) => ({ kind: 'owed', id: `bal:${r.affiliate_id}:${r.currency}`, b: r }));
  const asRow = (x) => ({ kind: 'pay', id: x.id, x });
  const flightRows = d.payouts.filter((x) => ['draft', 'approved', 'exported'].includes(x.status)).map(asRow);
  const paidRows = d.payouts.filter((x) => x.status === 'marked_paid').map(asRow);
  const goneRows = d.payouts.filter((x) => !['draft', 'approved', 'exported', 'marked_paid'].includes(x.status)).map(asRow);
  const allRows = [...owedRows, ...flightRows, ...paidRows, ...goneRows];
  const VIEWS = { owed: owedRows, inflight: flightRows, paid: paidRows, all: allRows };
  // All, not Owed: the list opens on everything there is, so nothing a person
  // can see today hides behind a filter they did not choose.
  const view = Object.prototype.hasOwnProperty.call(VIEWS, S.moneyView) ? S.moneyView : 'all';
  const rows = VIEWS[view];
  const chips = subtabs('Payouts', [
    ['owed', 'Owed', owedRows.length], ['inflight', 'In flight', flightRows.length],
    ['paid', 'Paid', paidRows.length], ['all', 'All', allRows.length],
  ], 'money-view', view);
  const whoOf = (r) => (r.kind === 'owed' ? r.b.a : d.affById[r.x.affiliate_id]);
  const progIdOf = (r) => (r.kind === 'owed' ? r.b.program_id : r.x.program_id);
  const moneyCols = [
    { left: true, h: 'Person', f: (r) => `<div class="af-list-who">${face(whoOf(r))}<div>${esc(whoOf(r)?.display_name || '\u2014')}${multi ? `<div class="af-muted">${esc(progName(progIdOf(r)))}</div>` : ''}${r.kind === 'owed' ? ppChip(r.b.affiliate_id) : ''}</div></div>` },
    { num: true, h: 'Amount', f: (r) => (r.kind === 'owed'
      ? `<span class="af-pay-owed-num">${formatMoney(r.b.unclaimed_cents, r.b.currency)}</span>`
      : `${formatMoney(r.x.amount_cents, r.x.currency)}${r.x.method === 'paypal_payouts' ? paypalMark('af-pp-inline') : ''}`) },
    { left: true, h: 'Paid of earned', f: (r) => {
      if (r.kind !== 'owed') return `<span class="af-sub af-muted">${esc(plural(r.x.item_count, 'line'))}${r.x.external_reference ? ` \u00b7 ref ${esc(r.x.external_reference)}` : ''}</span>`;
      const earned = Number(r.b.earned_cents) || 0; const paidC = Number(r.b.paid_cents) || 0;
      const pct = earned > 0 ? Math.min(100, Math.round(paidC / earned * 100)) : 0;
      return `<div class="af-pay-meter" role="img" aria-label="${pct}% of earnings paid"><i style="width:${pct}%"></i></div><div class="af-sub">${formatMoney(paidC, r.b.currency)} of ${formatMoney(earned, r.b.currency)}</div>`;
    } },
    { left: true, h: 'Status', f: (r) => (r.kind === 'owed'
      ? `${pill('Owed', 'warn')}<div class="af-sub af-muted">not in a payout yet</div>`
      : `${statusPill(r.x.status)}${sendLine(r.x)}${r.x.void_reason ? `<div class="af-sub">${esc(r.x.void_reason)}</div>` : ''}${r.x.note ? `<div class="af-sub">${esc(r.x.note)}</div>` : ''}`) },
    { left: true, h: 'When', f: (r) => (r.kind === 'owed' ? '<span class="af-sub af-muted">\u2014</span>' : `<span class="af-sub">${fmtDate(r.x.created_at)}</span>`) },
    { h: '', f: (r) => `<div class="af-rowacts">${r.kind === 'owed'
      ? (MANAGE && r.b.currency === curOf(r.b) && Number(r.b.unclaimed_cents) > 0 ? btn('Build payout', 'payout-build', { aff: r.b.affiliate_id }, 'primary') : '')
      : act(r.x)}</div>` },
  ];
  const EMPTY = {
    owed: { text: 'Nobody is waiting on money.', go: btn('See every payout', 'money-view', { k: 'all' }) },
    inflight: 'No payout is on its way.',
    paid: 'Nothing has been paid yet.',
    all: { text: 'Nothing owed and no payouts yet.', go: btn('See credited orders', 'go-tab', { t: 'records', k: 'orders' }) },
  }[view];
  // Ticks only where every row is a payout: Select all over a mixed list
  // would hand Approve a balance that is not a payout at all.
  const moneyTable = (view === 'inflight' && MONEY && flightRows.some((r) => r.x.status === 'draft'))
    ? queueTable('payouts', rows, moneyCols, [['Approve selected', 'q-payout-ok', 'primary', { confirm: true }]], EMPTY, (r) => r.x.status === 'draft')
    : table(moneyCols, rows, EMPTY);
  const onAuto = payProgs().filter((x) => x.payout_mode === 'auto_friday');
  const metaLine = onAuto.length
    ? `Auto-pay on \u00b7 next Friday ${fmtDate(nextFriday(today()))}`
    : `${plural(owedRows.length, 'person')} waiting${flightRows.length ? ` \u00b7 ${num(flightRows.length)} in flight` : ''}`;
  // The questions asked now and then, at the foot. The CSV stays visible
  // (audit finding 5) and the order lookup is a link to a dialog instead of a
  // full-width form parked under the payments (Blake 2026-12-03).
  const moneyFoot = `<div class="af-money-foot">${btn('Look up an order', 'order-lookup-open', {}, 'ghost')}${exportBtn}${btn('Orders and ledger', 'go-tab', { t: 'records', k: 'orders' }, 'ghost')}</div>`;
  const ctlPrimary = MANAGE && MONEY && sendable.length
    // Pay day is one button, not one per affiliate. Each payout is still its
    // own attempt, its own idempotency key and its own row -- the loop is in
    // the page, not in the payment -- so nothing about sending twice changes.
    ? btn(`${sendTest ? 'Test send' : 'Send'} ${plural(sendable.length, 'approved payout')}`, 'pp-send-all', {}, 'primary', { confirm: true })
    : (paypalRail && !live && MONEY ? btn('Connect PayPal', 'pp-connect-open', {}, 'primary') : '');
  return [
  // One control row: the window these numbers cover, the account the money
  // leaves from, one primary, and one \u00b7\u00b7\u00b7 .
  `<div class="af-row af-money-ctl">${rangePicker('ovm')}${payAcctChip()}<span class="af-money-ctl-gap"></span>${ctlPrimary}${
    payAcctMenu().length ? btn('\u00b7\u00b7\u00b7', 'money-more', {}, 'ghost', { title: 'Payout account', cls: 'af-more-btn' }) : ''}</div>`,
  moneyTop(),
  // A payment that needs chasing outranks everything under it.
  moneyAttentionCard(),
  surface('Payouts', `${moneyTable}${moneyFoot}`, metaLine, 'moneyPayouts', chips),
  moneyAutopayCard(),
  // Build payout lives on the list above; this is the record, so it reads
  // rather than repeating the button.
  more('Balances', [card('All balances', table([
    { left: true, h: 'Affiliate', f: (r) => `${esc(r.a?.display_name || '—')}${multi ? `<div class="af-muted">${esc(progName(r.program_id))}</div>` : ''}` },
    { left: true, h: 'Currency', f: (r) => `<span class="af-sub">${esc(r.currency)}</span>` },
    { num: true, h: 'Earned', f: (r) => formatMoney(r.earned_cents, r.currency) },
    { num: true, h: 'Unpaid', f: (r) => formatMoney(r.unclaimed_cents, r.currency) },
    { num: true, h: 'Paid', f: (r) => formatMoney(r.paid_cents, r.currency) },
  ], bal, 'Nothing earned yet.'), 'Build a payout on Money')]),
  ].join('');
}

// ── Actions ──────────────────────────────────────────────────────────────
// A customer prospect's own variables. The creator set would fill {source}
// with "a search", which is a lie to somebody who has been buying from the
// brand for years, and has no {orders_line} at all. The order facts come off
// the prospect's evidence, which is where cust-add put them.
const customerVars = (x, p = progOf(x) || prog()) => {
  const owner = S.profiles.find((u) => u.id === p.owner_user_id);
  return {
    name: x.display_name || 'there', brand: S.brand || p.name, program: p.name,
    orders_line: customerOrdersLine({ order_count: x.evidence?.order_count ?? null }),
    commission: describeCommission({ kind: p.commission_kind, percent: p.commission_percent, fixed_cents: p.commission_fixed_cents, currency: p.currency }),
    sender: owner?.name || '',
  };
};
// Which template and which variables a prospect's draft is written from.
// Source decides it, everywhere a draft is written or rewritten, so no caller
// can pitch a customer as a stranger.
// The prospect's OWN program writes it: on People the page holds every
// program at once, and a message must never carry another program's terms.
const draftFor = (x) => {
  const p = progOf(x) || prog();
  return x?.source === 'customer'
    ? { tpl: customerOutreachTemplate(p), vars: customerVars(x, p) }
    : { tpl: outreachTemplate(p), vars: outreachVars(x, p) };
};
const outreachVars = (x, p = progOf(x) || prog()) => {
  const owner = S.profiles.find((u) => u.id === p.owner_user_id);
  return {
    name: x.display_name || x.handle || 'there', brand: S.brand || p.name, program: p.name,
    platform: x.platform === 'web' || x.platform === 'blog' ? 'site' : `${x.platform} channel`,
    source: x.evidence?.domain ? `a search on ${x.evidence.domain}` : 'a search',
    commission: describeCommission({ kind: p.commission_kind, percent: p.commission_percent, fixed_cents: p.commission_fixed_cents, currency: p.currency }),
    sender: owner?.name || '',
  };
};

// ── Overview ─────────────────────────────────────────────────────────────
// The tab an admin lands on: how the program is doing, who is carrying it,
// and who needs a message. The maths is in studio-core.js (ovWindow,
// ovPerAffiliate, ovReachOut and friends); this half only draws it, and only
// from rows the page has already read under RLS.
const OV_WEEKS = 12;
const ovCur = () => (companyMulti() ? mainCurrency() : (prog()?.currency || 'USD').toUpperCase());
// Every currency the company's programs are in, the most common first. Money
// is shown per currency and never summed across them, so a program in another
// currency is not silently left out of a company figure (review cycle 1).
function ovCurrencies(programs = S.programs) {
  const n = {};
  for (const x of programs) { const c = (x.currency || 'USD').toUpperCase(); n[c] = (n[c] || 0) + 1; }
  const list = Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b));
  return list.length ? list : [ovCur()];
}
const ovDay = (back) => dayShift(today(), back);
// 30 / 90 / any two dates. The same control heads Home, Money and Records, so
// one choice follows you between them.
// `ns` keeps each copy's fields apart: a hidden tab keeps its markup, so two
// pickers with the same id would leave the handler reading the one that is
// not on screen.
function rangePicker(ns) {
  const w = ovWindows();
  const seg = [30, 90].map((n) => btn(`${n} days`, 'ov-window', { n }, !w.custom && n === w.days ? 'dark' : 'surface')).join('');
  const from = S.ovFrom || ''; const to = S.ovTo || '';
  return `<div class="af-range">${seg}
    <input type="date" id="${ns}From" value="${esc(from)}" max="${esc(today())}" aria-label="From" />
    <span class="af-range-sep">to</span>
    <input type="date" id="${ns}To" value="${esc(to)}" max="${esc(today())}" aria-label="To" />
    ${btn('Apply', 'ov-range', { ns }, 'surface')}${w.custom ? btn('Clear', 'ov-range-clear', {}, 'ghost') : ''}</div>`;
}
// Records keeps the window Home and Money are on: a list is filtered only
// once two dates are picked, never by the 30/90 chips, because those lists
// are "the latest 300" rather than a measure of a period.
const recWin = () => ovWindows();
function recWindow(rows, dayOf) {
  const w = recWin();
  if (!w.custom) return rows || [];
  return (rows || []).filter((x) => { const d = String(dayOf(x) || '').slice(0, 10); return d && d >= w.from && d <= w.to; });
}
// The two windows the tab compares: the chosen one, and the one before it.
function ovWindows() {
  // Two calendar dates win over the 30/90 chips (Blake 2026-11-20). The
  // window before it is the same length, ending the day before `from`, so the
  // "vs previous" comparisons mean the same thing either way.
  const { from, to } = ovRange();
  if (from && to) {
    const days = Math.max(1, dayDiff(to, from) + 1);
    const prevTo = dayShift(from, 1);
    return { days, from, to, prevFrom: dayShift(prevTo, days - 1), prevTo, custom: true };
  }
  const days = S.ovDays;
  return { days, from: ovDay(days - 1), to: today(), prevFrom: ovDay(days * 2 - 1), prevTo: ovDay(days) };
}
// The custom range, only once BOTH ends are set and in order: a half-typed
// date must not silently empty every figure on the page.
function ovRange() {
  const from = String(S.ovFrom || ''); const to = String(S.ovTo || '');
  if (!ISO_DAY.test(from) || !ISO_DAY.test(to) || from > to) return { from: '', to: '' };
  return { from, to };
}
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
// What the window is called, wherever a sentence names it.
const ovWindowLabel = () => {
  const w = ovWindows();
  return w.custom ? `${fmtDate(w.from)} – ${fmtDate(w.to)}` : `last ${num(w.days)} days`;
};
// Whole currency units, for the big figures. Exact amounts stay on Pay.
function moneyRound(cents, currency = null) {
  const cur = (currency || ovCur() || 'USD').toUpperCase();
  if (cents === null || cents === undefined || !Number.isFinite(Number(cents))) return '—';
  const v = Number(cents) / minorUnits(cur);
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(v);
  } catch { return `${Math.round(v)} ${cur}`; }
}
// The program's rate in a few characters. The full sentence stays in Settings.
function rateShort(p) {
  if (p.commission_kind === 'percent_of_net' && p.commission_percent !== null && p.commission_percent !== undefined) return `${Number(p.commission_percent)}% of net`;
  if (p.commission_kind === 'fixed_per_order' && p.commission_fixed_cents !== null && p.commission_fixed_cents !== undefined) return `${formatMoney(p.commission_fixed_cents, p.currency)} per order`;
  return 'rate set per affiliate';
}
function ovSpark(series, tone) {
  const w = 260; const h = 46; const pad = 4;
  const vals = (series || []).map((v) => Number(v) || 0);
  if (vals.length < 2 || vals.every((v) => v === 0)) return '';
  const lo = Math.min(...vals); const hi = Math.max(...vals); const span = (hi - lo) || 1;
  const x = (i) => (i / (vals.length - 1)) * w;
  const y = (v) => pad + (1 - (v - lo) / span) * (h - pad * 2);
  const line = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return `<svg class="af-ov-spark af-ov-spark--${tone}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">`
    + `<path class="af-ov-ar" d="${line} L${w},${h} L0,${h} Z"></path>`
    + `<path class="af-ov-ln" d="${line}" vector-effect="non-scaling-stroke"></path>`
    + `<circle cx="${x(vals.length - 1).toFixed(1)}" cy="${y(vals[vals.length - 1]).toFixed(1)}" r="2.6"></circle></svg>`;
}
function ovDelta(cur, prev) {
  if (!prev && !cur) return '<span class="af-ov-delta af-ov-delta--flat">—</span>';
  if (!prev) return '<span class="af-ov-delta af-ov-delta--up">new</span>';
  const pct = Math.round(((cur - prev) / Math.abs(prev)) * 100);
  const kind = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
  const sign = pct > 0 ? '▲ +' : pct < 0 ? '▼ −' : '';
  return `<span class="af-ov-delta af-ov-delta--${kind}">${sign}${Math.abs(pct)}%</span>`;
}
const ovPlural = (n, word) => `${num(n)} ${word}${Number(n) === 1 ? '' : 's'}`;
const ovMetricCard = (lab, value, foot, spark) => `<article class="af-ov-metric"><div class="af-ov-lab">${esc(lab)}</div>`
  + `<div class="af-ov-val">${esc(value)}</div><div class="af-ov-foot">${foot}</div>${spark || ''}</article>`;
// Every per-affiliate number on the tab, computed once per render.
function ovList(d = S.d) {
  const w = ovWindows();
  return ovPerAffiliate({
    rows: d.ovAttributions, ledger: d.ovLedger, performance: d.performance,
    affiliates: d.affiliates, currency: ovCur(), from: w.from, to: w.to, prevFrom: w.prevFrom, prevTo: w.prevTo,
  });
}
function ovReachList(d = S.d) {
  return ovReachOut({
    affiliates: d.affiliates, codes: d.codes, performance: d.performance,
    perWindow: ovList(d), today: today(), days: S.ovDays,
  });
}
function ovWhy(x) {
  if (x.kind === 'stuck') return `Invited <b>${num(x.days)}</b> days ago, still has not accepted the terms.`;
  if (x.kind === 'never') return `Code <b>${esc(x.code)}</b> has been live ${num(x.days)} days with no order.`;
  if (x.kind === 'quiet') return `No order in <b>${num(x.days)}</b> days.`;
  if (x.kind === 'drop') return `<b>${esc(moneyRound(x.sales))}</b> in ${num(S.ovDays)} days, down from ${esc(moneyRound(x.prevSales))}.`;
  if (x.firstSale) return 'First sale came in this week.';
  return `Up <b>${Math.round((x.growth || 0) * 100)}%</b> to ${esc(moneyRound(x.sales))}.`;
}
function ovTodoCard() {
  const items = todoItems();
  const rows = items.map((x) => `<div class="af-ov-ro-row"><div class="af-ov-ro-b"><div class="af-ov-why">${esc(x.text)}${x.tip ? info(x.tip) : ''}</div></div>`
    + `<div class="af-todo-acts">${x.extra || ''}${btn('Open', 'go-tab', x.rec ? { t: x.tab, k: x.rec } : { t: x.tab })}</div></div>`).join('');
  return card('Needs you', rows ? `<div class="af-ov-ro">${rows}</div>` : '<p class="af-muted">Nothing waiting on you.</p>',
    items.length ? pill(`${items.length} waiting`, 'accent') : pill('clear', 'pos'));
}
// Friday auto-pay, on the Pay card in Setup. Turning it on is a money
// decision, so only someone who may approve payouts gets a live switch, and
// the run only pays over the PayPal rail -- a program paying by hand shows the
// switch it cannot move, with the reason, rather than hiding it (Blake
// 2026-12-03).
function autoPayRow(p, dis) {
  if (!Object.prototype.hasOwnProperty.call(p, 'payout_mode')) return '';
  const on = p.payout_mode === 'auto_friday';
  const rail = p.payout_method === 'paypal_payouts';
  const ceiling = Number(p.auto_pay_ceiling_cents);
  // The ceiling is said whatever the switch is doing: it is what the switch
  // means, not a detail of it being on.
  const cap = formatMoney(Number.isFinite(ceiling) && ceiling > 0 ? ceiling : 100000, p.currency);
  const why = !rail ? 'set Pay affiliates to PayPal first'
    : !MONEY ? 'only someone who approves payouts can change this'
      : `up to ${cap} each; more waits for you`;
  const live = MANAGE && MONEY && rail && !dis;
  const ctl = `<button type="button" class="af-toggle${on ? ' af-toggle--on' : ''}" role="switch" aria-checked="${on}" aria-label="Pay every Friday" data-act="auto-pay" data-on="${on ? '0' : '1'}"${live ? '' : ` disabled title="${esc(why)}"`}><i></i></button>`;
  return setRow('Pay every Friday', `<div class="af-set-unit">${ctl}<span>${esc(why)}</span></div>`, 'rowAutoPay');
}
// What the program does without a press. Only steps that really run are
// listed: a switch here is never a promise. Turning one off puts that step
// back in Needs you.
const hasAutoShare = () => S.programs.some((x) => Object.prototype.hasOwnProperty.call(x, 'auto_share_launches'));
function ovAutoCard() {
  const p = prog(); if (!p) return '';
  const row = (label, on, ctl) => `<div class="af-auto-row"><span>${esc(label)}</span>${ctl || pill(on ? 'On' : 'Off', on ? 'pos' : '')}</div>`;
  const shareOn = p.auto_share_launches !== false;
  const shareCtl = hasAutoShare() && MANAGE
    ? `<button type="button" class="af-toggle${shareOn ? ' af-toggle--on' : ''}" role="switch" aria-checked="${shareOn}" aria-label="Share every launch" data-act="auto-share" data-on="${shareOn ? '0' : '1'}"><i></i></button>`
    : '';
  const codesOn = p.default_discount_percent != null && p.default_discount_percent !== '';
  // Friday auto-pay belongs to the payouts work; its columns may not exist
  // yet, and then no switch is shown. Turning it on is a money decision, so
  // only someone who may approve payouts gets a live switch.
  const hasAutoPay = Object.prototype.hasOwnProperty.call(p, 'payout_mode');
  const payOn = p.payout_mode === 'auto_friday';
  const ceiling = Number(p.auto_pay_ceiling_cents);
  const payLabel = `Pay every Friday${Number.isFinite(ceiling) && ceiling > 0 ? ` · up to ${formatMoney(ceiling, p.currency)}` : ''}`;
  // One switch, and it is on Setup's Pay card with the rest of how this
  // program pays (Blake 2026-12-03). Here it only reads.
  const payCtl = '';
  return card('Running on its own', '<div class="af-auto">'
    + (hasAutoShare() ? row('Share every launch', shareOn, shareCtl) : '')
    + (hasAutoCode() ? row(codesOn ? `Code for each new affiliate · ${Number(p.default_discount_percent)}% off` : 'Code for each new affiliate', codesOn) : '')
    + (hasAutoPay ? row(payLabel, payOn, payCtl) : '')
    + row('Commissions update nightly', true)
    + '</div>');
}
function ovLeaderboard(list) {
  const rank = S.ovRank;
  const sorted = [...list].sort((a, b) => (rank === 'orders' ? b.orders - a.orders
    : rank === 'growth' ? b.growth - a.growth : b.sales - a.sales));
  const top = Math.max(1, ...sorted.map((x) => x.sales));
  const rows = sorted.slice(0, 8).map((x, i) => {
    const a = x.aff;
    const photo = affiliatePhotoUrl(a, S.d.prospectById?.[a.from_prospect_id]?.evidence);
    const code = liveCodeOf(a.id);
    const sub = [a.handle ? `@${String(a.handle).replace(/^@/, '')}` : a.platform, code].filter(Boolean).join(' · ');
    const last = x.perf?.last_order_day ? `${num(dayDiff(today(), x.perf.last_order_day))}d` : '—';
    return `<div class="af-ov-lb-row"><div class="af-ov-rk">${i + 1}</div>`
      + `<div class="af-ov-avatar">${photoAvatar(a, photo)}</div>`
      + `<div class="af-ov-who"><div class="af-ov-nm">${esc(a.display_name)}</div>`
      + `<div class="af-ov-hd">${esc(sub || '—')}</div>`
      + `<div class="af-ov-bar"><i style="width:${Math.round((x.sales / top) * 100)}%"></i></div></div>`
      // Money in a list carries its cents; only the KPI tiles round (audit
      // finding 12 -- the same screen showed $44.09, $44 and $4).
      + `<div class="af-ov-money">${esc(formatMoney(x.sales, ovCur()))}<span>${esc(ovPlural(x.orders, 'order'))}</span></div>`
      + `<div class="af-ov-money af-ov-money--comm">${esc(formatMoney(x.comm, ovCur()))}<span>commission</span></div>`
      + `<div class="af-ov-when">${esc(last)}</div></div>`;
  }).join('');
  const seg = [['sales', 'Sales'], ['orders', 'Orders'], ['growth', 'Growth']]
    .map(([k, l]) => btn(l, 'ov-rank', { r: k }, k === rank ? 'dark' : 'surface')).join('');
  return card('Top affiliates', sorted.length
    ? `<div class="af-ov-lb">${rows}</div>`
    : empty(`No affiliate sold anything in the last ${num(S.ovDays)} days.`), seg);
}
function ovReachOutCard(items) {
  const counts = { all: items.length };
  for (const k of Object.keys(OV_REASONS)) counts[k] = items.filter((x) => x.kind === k).length;
  const chips = ['all', ...Object.keys(OV_REASONS)].filter((k) => k === 'all' || counts[k])
    .map((k) => btn(`${k === 'all' ? 'All' : OV_REASONS[k]} ${counts[k]}`, 'ov-filter', { f: k }, k === S.ovFilter ? 'dark' : 'surface')).join('');
  const shown = items.filter((x) => S.ovFilter === 'all' || x.kind === S.ovFilter);
  const rows = shown.slice(0, 12).map((x) => '<div class="af-ov-ro-row">'
    + `<span class="af-ov-dot af-ov-dot--${x.kind}"></span>`
    + `<div class="af-ov-ro-b"><div class="af-ov-ro-top"><span class="af-ov-nm">${esc(x.aff.display_name)}</span>`
    + `${pill(OV_REASONS[x.kind], x.kind === 'rise' ? 'pos' : x.kind === 'drop' ? 'neg' : 'accent')}</div>`
    + `<div class="af-ov-why">${ovWhy(x)}</div></div>`
    + `<div>${btn('Copy', 'ov-copy', { id: x.aff.id, k: x.kind })}</div></div>`).join('');
  return card('Reach out', `<div class="af-ov-chips">${chips}</div>`
    + (shown.length ? `<div class="af-ov-ro">${rows}</div>` : empty('Nobody needs a nudge right now.')),
  items.length ? pill(String(items.length), 'accent') : '');
}
function ovChartCard(d = S.d) {
  const opt = { today: today(), weeks: OV_WEEKS, currency: ovCur() };
  const weekly = ovWeekly(d.ovAttributions, { ...opt, pick: (r) => (OV_EARNING_BASES.includes(r.basis) ? Number(r.gross_subtotal_cents || 0) : 0) });
  return weekBarsCard('Sales from affiliate codes', weekly, 'Weekly sales from affiliate codes over the last 12 weeks', 'No order has carried an affiliate code in the last 12 weeks.');
}
// The Money tab's header. Blake 2026-11-17: the tiles and chart "don't help,
// want better visuals, PayPal logos, Shopify logos". So: where the money is,
// as one flow from the store to PayPal, each stage with its own mark.
const PAYPAL_MARK = 'https://www.paypalobjects.com/paypal-ui/logos/svg/paypal-color.svg';
const shopifyMark = (cls = '') => `<svg class="af-flow-shopify ${cls}" viewBox="0 0 24 24" aria-hidden="true"><use href="../../assets/landing/integration-icons.svg#icon-shopify"></use></svg>`;
const paypalMark = (cls = '') => `<img class="af-flow-paypal ${cls}" src="${PAYPAL_MARK}" alt="PayPal" width="74" height="20" loading="lazy" />`;
function moneyTop() {
  const d = S.d; const multi = companyMulti(); const p = multi ? null : prog();
  if (!d || (!p && !multi) || !Array.isArray(d.ovLedger)) return '';
  const cur = ovCur();
  const w = ovWindows();
  const sales = Array.isArray(d.ovAttributions) ? ovWindow(d.ovAttributions, { from: w.from, to: w.to, currency: ovCur() }) : null;
  const comm = ovLedgerTotal(d.ovLedger, { from: w.from, to: w.to, currency: ovCur() });
  const owed = ovUnpaid(d.balances, cur);
  const toPay = (d.balances || []).filter((b) => b.currency === cur && Number(b.unclaimed_cents) > 0).length;
  // Paid is counted over the SAME window as sales and commission, custom
  // range included -- not over a rolling N days of its own.
  const paidRows = (d.payouts || []).filter((x) => x.status === 'marked_paid' && x.currency === cur
    && x.marked_paid_at && String(x.marked_paid_at).slice(0, 10) >= w.from && String(x.marked_paid_at).slice(0, 10) <= w.to);
  const paid = paidRows.reduce((t, x) => t + Number(x.amount_cents || 0), 0);
  const inFlight = (d.payouts || []).filter((x) => ['draft', 'approved', 'exported'].includes(x.status) && x.currency === cur);
  const flightCents = inFlight.reduce((t, x) => t + Number(x.amount_cents || 0), 0);
  const viaPaypal = multi ? S.programs.every(paysByPaypal) : paysByPaypal(p);
  // Orders a payout block rule held in the same window, so a payout run is
  // never a surprise. Counted from the rows the page holds, which is why it is
  // a COUNT beside the earned figure and not a second money total.
  const blockedHeld = (d.attributions || []).filter((r) => r.basis === 'blocked_source'
    && r.order_day >= w.from && r.order_day <= w.to).length;
  const stage = (mark, label, value, sub, tone = '') => `<div class="af-flow-step${tone ? ` af-flow-step--${tone}` : ''}"><div class="af-flow-mark">${mark}</div><div class="af-flow-lab">${esc(label)}</div><div class="af-flow-val">${value}</div><div class="af-flow-sub">${sub}</div></div>`;
  // The arrows went with the pastel tiles (audit finding 6): a KPI band
  // reads as one row without them.
  const arrow = '';
  const icon = (path) => `<svg class="af-flow-ico" viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  return `<section class="af-flow" aria-label="Where the money is, last ${num(w.days)} days">
    ${stage(shopifyMark(), 'Sales from codes', sales ? esc(moneyRound(sales.sales)) : '—', sales ? `${esc(ovPlural(sales.orders, 'order'))} in Shopify` : 'Shopify')}
    ${arrow}
    ${stage(icon('<path d="M12 3v18M17 7.5c0-1.9-2.2-3.5-5-3.5s-5 1.6-5 3.5S9.2 11 12 11.5s5 1.6 5 3.5-2.2 3.5-5 3.5-5-1.6-5-3.5"/>'), 'Commission earned', esc(moneyRound(comm)), `${esc(multi ? `${num(S.programs.length)} programs` : rateShort(p))}${blockedHeld ? ` · ${esc(ovPlural(blockedHeld, 'order'))} not paid` : ''}`, 'pos')}
    ${arrow}
    ${stage(icon('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'), 'Owed now', esc(money(owed + 0)), `${esc(ovPlural(toPay, 'affiliate'))}${inFlight.length ? ` · ${esc(money(flightCents))} in ${esc(plural(inFlight.length, 'payout'))}` : ''}${info('Sales, commission and paid cover the dates picked. Owed is the whole unpaid balance, whenever it was earned.')}`, owed > 0 ? 'warn' : '')}
    ${arrow}
    ${stage(viaPaypal ? paypalMark() : icon('<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 10h18"/>'), viaPaypal ? 'Paid with PayPal' : 'Paid by hand', esc(money(paid)), `${esc(ovPlural(paidRows.length, 'payout'))} · ${esc(w.custom ? `${fmtDate(w.from)} to ${fmtDate(w.to)}` : `last ${num(w.days)} days`)}`, 'accent')}
  </section>`;
}
function weekBarsCard(title, weekly, aria, emptyText) {
  const units = minorUnits(ovCur());
  const peak = Math.max(...weekly.map((v) => v / units), 0);
  if (!peak) return emptyText ? card(title, empty(emptyText)) : '';
  const step = Math.pow(10, Math.floor(Math.log10(peak)));
  const max = Math.ceil(peak / step) * step;
  const W = 760; const H = 220; const L = 54; const R = 8; const T = 10; const B = 26;
  const iw = W - L - R; const ih = H - T - B;
  const y = (v) => T + (1 - v / max) * ih;
  const bw = Math.min(30, (iw / OV_WEEKS) * 0.56);
  const cx = (i) => L + (i + 0.5) * (iw / OV_WEEKS);
  const grid = [0, 0.5, 1].map((f) => {
    const v = max * f;
    return `<line class="af-ov-grid" x1="${L}" y1="${y(v).toFixed(1)}" x2="${W - R}" y2="${y(v).toFixed(1)}"></line>`
      + `<text class="af-ov-tick" x="${L - 9}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${esc(moneyRound(v * units))}</text>`;
  }).join('');
  const bars = weekly.map((cents, i) => {
    const v = cents / units;
    const top = y(v); const base = y(0);
    return `<rect class="af-ov-bc" x="${(cx(i) - bw / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, base - top).toFixed(1)}" rx="2"></rect>`;
  }).join('');
  const labels = weekly.map((_, i) => (i % 2 === 0
    ? `<text class="af-ov-tick" x="${cx(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(ovDay((OV_WEEKS - 1 - i) * 7).slice(5))}</text>` : '')).join('');
  return card(title, '<div class="af-ov-chart">'
    + `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">`
    + `${grid}${bars}${labels}<line class="af-ov-axis" x1="${L}" y1="${y(0).toFixed(1)}" x2="${W - R}" y2="${y(0).toFixed(1)}"></line></svg></div>`,
  '<span class="af-ov-legend">Weekly, last 12 weeks</span>');
}
// Setup to the first invite, as one short checklist on Home (Blake
// 2026-11-18: "Get to the first invite ... checklist inside Studio"). Each
// step is read from data the page already has and carries the one press that
// does it. It goes away once someone has been invited.
function firstInviteSteps(d, p) {
  const terms = Boolean(p.terms_markdown || p.terms_file_path);
  return [
    { done: Array.isArray(d.stores) && d.stores.length > 0, text: 'Connect your Shopify store', go: '<a class="bcn-btn" href="../integrations.html">Integrations</a>' },
    { done: !needsStore(p), text: 'Add your website so affiliate links open your store', go: btn('Setup', 'go-tab', { t: 'program' }) },
    { done: terms, text: 'Add your program terms', go: btn('Setup', 'go-tab', { t: 'program' }) },
    { done: p.status === 'active', text: 'Set the program to active', go: btn('Setup', 'go-tab', { t: 'program' }) },
    { done: d.prospects.length > 0 || d.affiliates.length > 0, text: 'Add your first creator', go: btn('People', 'go-tab', { t: 'prospects' }) },
    { done: d.affiliates.length > 0, text: 'Send their invite', go: btn('People', 'go-tab', { t: 'prospects' }) },
  ];
}
function firstInviteCard(d, p) {
  if (!MANAGE || d.affiliates.length) return '';
  const steps = firstInviteSteps(d, p);
  const next = steps.findIndex((x) => !x.done);
  const row = (x, i) => `<div class="af-row af-step" data-setup-step="${i}">${x.done ? pill('Done', 'pos') : pill(`${i + 1}`, i === next ? 'accent' : '')}<span${x.done ? ' class="af-muted"' : ''}>${esc(x.text)}</span>${!x.done && i === next ? x.go : ''}</div>`;
  return `<div id="firstInvite">${card('Get to your first invite', `<div class="af-steps">${steps.map(row).join('')}</div>`, `${num(steps.filter((x) => x.done).length)} of ${num(steps.length)} done`)}</div>`;
}
function renderOverview() {
  const el = $('overviewBody'); const { data: d, programs } = reportScope();
  // One layout at any number of programs (audit finding 9, 2026-11-25). The
  // company view reads every program already, so the numbers, the chart and
  // the leaderboard are the same ones summed; `p` is null and anything that
  // describes a single program leaves itself out.
  const multi = companyMulti();
  const p = multi ? null : prog();
  if (!el || !d || (!p && !multi)) return;
  if (d.all) { renderAllHome(); return; }
  if (d.ovAttributions === null || d.ovLedger === null) {
    el.innerHTML = card('Overview', `<p>The order and commission history did not load, so none of these numbers are shown. Reload, or open Affiliates and Pay for the same data.</p>${btn('Reload', 'ov-reload')}`);
    return;
  }
  const w = ovWindows();
  // One currency for a program; every currency the company's programs use for
  // the company view. Money is listed per currency, counts are the company's.
  const curs = multi ? ovCurrencies(programs) : [ovCur()];
  const mixed = curs.length > 1;
  const win = (c, back = false) => ovWindow(d.ovAttributions, { from: back ? w.prevFrom : w.from, to: back ? w.prevTo : w.to, currency: c });
  const cur = curs.map((c) => win(c));
  const prev = curs.map((c) => win(c, true));
  const comm = curs.map((c) => ovLedgerTotal(d.ovLedger, { from: w.from, to: w.to, currency: c }));
  const commPrev = curs.map((c) => ovLedgerTotal(d.ovLedger, { from: w.prevFrom, to: w.prevTo, currency: c }));
  const sumOf = (list, k) => list.reduce((n, x) => n + Number(x[k] || 0), 0);
  const orders = sumOf(cur, 'orders'); const ordersPrev = sumOf(prev, 'orders');
  const sellers = new Set(cur.flatMap((x) => x.sellers)).size;
  const sellersPrev = new Set(prev.flatMap((x) => x.sellers)).size;
  // One figure per currency, joined -- never one number standing for two.
  const perCur = (vals) => curs.map((c, i) => moneyRound(vals[i], c)).join(' · ');
  const active = d.affiliates.filter((a) => a.status === 'active').length;
  const opt = { today: today(), weeks: OV_WEEKS, currency: ovCur() };
  // A trend line can only be drawn in one currency; it says which.
  const sparkNote = mixed ? `<span>${esc(`trend in ${ovCur()}`)}</span>` : '';
  const avgOrder = orders && !mixed ? moneyRound(cur[0].sales / cur[0].orders, curs[0]) : '';
  const metrics = [
    ovMetricCard('Sales from codes', perCur(cur.map((x) => x.sales)),
      `${mixed ? '' : ovDelta(cur[0].sales, prev[0].sales)}<span>vs previous ${num(w.days)} days</span>${sparkNote}`,
      ovSpark(ovWeekly(d.ovAttributions, { ...opt, pick: (r) => (OV_EARNING_BASES.includes(r.basis) ? Number(r.gross_subtotal_cents || 0) : 0) }), 'accent')),
    ovMetricCard('Commission earned', SEES_MONEY ? perCur(comm) : '—',
      `${mixed ? '' : ovDelta(comm[0], commPrev[0])}<span>${esc(p ? rateShort(p) : ovPlural(programs.length, 'program'))}</span>`,
      ovSpark(ovWeekly(d.ovLedger, { ...opt, pick: (r) => Number(r.amount_cents || 0) }), 'pos')),
    ovMetricCard('Orders', num(orders),
      `${ovDelta(orders, ordersPrev)}<span>${esc(avgOrder ? `${avgOrder} average order` : `${num(curs.length)} currencies`)}</span>`,
      ovSpark(ovWeekly(d.ovAttributions, { ...opt, pick: (r) => (OV_EARNING_BASES.includes(r.basis) ? 1 : 0) }), 'accent')),
    ovMetricCard('Selling affiliates', num(sellers),
      `${ovDelta(sellers, sellersPrev)}<span>of ${num(active)} active</span>`,
      ovSpark(ovWeeklySellers(d.ovAttributions, opt), 'warn')),
  ].join('');
  const owedLine = curs.map((c) => money(ovUnpaid(d.balances, c), c)).join(' · ');
  const liveCodes = d.codes.filter((c) => c.status === 'active').length;
  // Orders in a currency NO program of this company is in: still not counted
  // above, so the band says how many there are.
  const inScope = new Set(curs);
  const otherCur = mixed
    ? new Set((d.ovAttributions || []).filter((r) => r?.order_day && r.order_day >= w.from && r.order_day <= w.to
      && !inScope.has(String(r.order_currency || curs[0]).toUpperCase())).map((r) => r.order_id)).size
    : ovOtherCurrencyOrders(d.ovAttributions, { from: w.from, to: w.to, currency: curs[0] });
  const lastLedger = (d.ledger || [])[0]?.created_at;
  const bandItem = (lab, v) => `<div class="af-ov-bi"><div class="af-ov-bl">${esc(lab)}</div><div class="af-ov-bv">${v}</div></div>`;
  const band = '<div class="af-ov-band">'
    + bandItem('Commission unpaid', SEES_MONEY ? esc(owedLine) : '—')
    + bandItem('Codes live', `${num(liveCodes)}${d.health?.codes_never_seen ? ` · ${num(d.health.codes_never_seen)} never used` : ''}`)
    + (otherCur ? bandItem('Other currency', esc(ovPlural(otherCur, 'order'))) : '')
    + '<div class="af-ov-bsep"></div>'
    + bandItem('Commissions updated', esc(lastLedger ? fmtTime(lastLedger) : 'not yet'))
    + '</div>';
  el.innerHTML = testReportingToggle() + (p && programs.some((x) => x.id === p.id) ? firstInviteCard(d, p) : '')
    + `<div class="af-row"><span class="af-muted" style="flex:1;">${esc(w.custom ? `${fmtDate(w.from)} to ${fmtDate(w.to)}` : `Last ${num(w.days)} days, through today`)}</span>${rangePicker('ovh')}</div>`
    + `<div class="af-ov-metrics">${metrics}</div>`
    + band
    + `<div class="af-ov-cols"><div>${ovLeaderboard(ovList(d))}${ovChartCard(d)}</div>`
    + `<div>${p ? (programs.some((x) => x.id === p.id) ? `${ovTodoCard()}${ovAutoCard()}` : '') : byProgramCard(d, programs)}${ovReachOutCard(ovReachList(d))}${aiHubOverviewSection()}</div></div>`;
}

// The program row the Setup form describes, validated. Throws the reasons.
function programRowFromForm() {
  const { row, errors } = readProgramForm();
  if (errors.length) throw new Error(errors.join(' '));
  if (row.status !== 'closed' && prog()?.reporting_test_only === true) row.reporting_test_only = false;
  if ($('pSeedOn')) {
    const pct = Number(val('pSeedPct')); const mult = Number(val('pSeedMult'));
    if (!(pct >= 1 && pct <= 100 && Number.isInteger(pct))) throw new Error('Product % off is a whole number from 1 to 100.');
    if (!(mult >= 1 && mult <= 20)) throw new Error('Sell back is from 1 to 20 times.');
    Object.assign(row, { seeding_enabled: val('pSeedOn') === '1', seed_discount_percent: pct, seed_multiple: mult });
  }
  return row;
}

const A = {
  'report-test-history': () => { S.includeTestReporting = !S.includeTestReporting; render(); return null; },
  'set-test-reporting': async ({ id, v }) => {
    const p = S.programs.find((x) => x.id === id);
    if (!MANAGE || p?.status !== 'closed' || typeof p.reporting_test_only !== 'boolean') throw new Error('Only a closed program can be marked as test history.');
    await flushProgramSave();
    await updateRows('affiliate_programs', { reporting_test_only: v === 'yes', changed_by: me.id }, { id, status: 'closed' });
    await reload();
    return v === 'yes' ? 'Excluded from default reporting. Records and payouts are unchanged.' : 'Restored to default reporting.';
  },
  // ── People and Overview ──────────────────────────────────────────────
  'people-stage': async ({ k, go }) => {
    S.stage = k || 'all'; S.kept = new Set(); S.person = null; S.plShow = 0;
    if (S.stage === 'customers') S.peopleSub = 'customers'; else if (S.peopleSub === 'customers') S.peopleSub = 'affiliates';
    if (go) { S.peopleClassic = false; await goTab('people'); }
    render(); return null;
  },
  'pl-sort': ({ k }) => {
    // First press sorts the way a person reads that column (names A-Z, most
    // sales first); a second press flips it.
    const first = k === 'name' || k === 'stage' ? 1 : -1;
    S.plSort = S.plSort?.k === k ? { k, dir: -S.plSort.dir } : { k, dir: first };
    S.plShow = 0; render(); return null;
  },
  'pl-pick': ({ k }) => { const sel = (S.plSel ||= new Set()); if (sel.has(k)) sel.delete(k); else sel.add(k); render(); return null; },
  'pl-pick-all': () => {
    const shown = plVisible(plRows()); const sel = (S.plSel ||= new Set());
    if (shown.length && shown.every((r) => sel.has(r.key))) sel.clear(); else shown.forEach((r) => sel.add(r.key));
    render(); return null;
  },
  'pl-pick-none': () => { S.plSel = new Set(); render(); return null; },
  // The same bulk steps as Find creators, one program at a time: a message is
  // written from the program the person is in.
  'pl-bulk-pros': async ({ s }) => {
    const rows = plPicked(plVisible(plRows())).filter((r) => r.prospect && !r.affiliate);
    if (!rows.length) return 'Tick the people to act on first.';
    const byProg = new Map();
    for (const r of rows) byProg.set(r.prospect.program_id, [...(byProg.get(r.prospect.program_id) || []), r.prospect.id]);
    const said = [];
    for (const [pg, ids] of byProg) {
      if (pg) S.programId = pg;
      said.push(`${byProg.size > 1 ? `${progName(pg)}: ` : ''}${await bulkProspects(ids, s)}`);
    }
    S.plSel = new Set();
    return said.join(' ');
  },
  'pl-bulk-aff': async ({ s }) => {
    const ids = plPicked(plVisible(plRows())).filter((r) => r.affiliate).map((r) => r.affiliate.id);
    if (!ids.length) return 'Tick the affiliates to act on first.';
    S.affSel = new Set(ids);
    const out = await A['aff-bulk-status']({ s });
    S.plSel = new Set();
    return out;
  },
  'pl-bulk-email': async () => {
    const ids = plPicked(plVisible(plRows())).filter((r) => r.affiliate).map((r) => r.affiliate.id);
    S.affSel = new Set(ids);
    // aff-email refuses a mix of programs; the ticks stay until it opens.
    const out = await A['aff-email']();
    S.plSel = new Set();
    return out;
  },
  'pl-platform': ({ k }) => { S.plPlatform = k || ''; S.plShow = 0; render(); return null; },
  'pl-email': () => { S.plEmail = !S.plEmail; S.plShow = 0; render(); return null; },
  'people-more': () => { S.peopleMore = !S.peopleMore; render(); return null; },
  'people-show-more': () => { S.plShow = (S.plShow || PL_PAGE) + PL_PAGE; render(); return null; },
  'people-classic': async ({ k }) => { S.peopleSub = ['discovery', 'customers'].includes(k) ? k : 'affiliates'; S.peopleClassic = true; S.peopleMore = false; await goTab('people'); render(); return null; },
  'people-line': () => { S.peopleClassic = false; S.addCreators = false; render(); return null; },
  'people-add': async () => { S.peopleSub = 'discovery'; S.peopleClassic = true; S.addCreators = true; await goTab('people'); render(); return null; },
  'people-import': async () => { S.peopleSub = 'affiliates'; S.peopleClassic = true; await goTab('people'); return A['rep-import-open'](); },
  'person-open': async ({ k, go }) => {
    if (!k) return null;
    S.person = k; S.peopleClassic = false;
    if (go || S.tab !== 'people') await goTab('people');
    render(); window.scrollTo({ top: 0 }); return null;
  },
  'person-close': () => { S.person = null; render(); return null; },
  'lens-set': async ({ v }) => { $('programSel').value = v; await setLens(v); return null; },
  'ask-toggle': () => {
    const bar = $('askBar'); if (!bar) return null;
    bar.hidden = !bar.hidden;
    $('btnAskToggle')?.setAttribute('aria-expanded', String(!bar.hidden));
    if (!bar.hidden) $('askQ')?.focus();
    return null;
  },
  // The row presses. Each says where the person is now.
  'pl-reach': async ({ id }) => {
    const x = S.d.prospectById[id];
    const invited = x && INVITE_SOURCES.has(x.source) && x.contact_email;
    let msg;
    // An invite may have gone before a failure: that one is never offered again.
    try { msg = await A['prospect-status']({ id, s: 'approved', stay: '1' }); } catch (e) { if (invited) e.noRetry = true; throw e; }
    return `${x?.display_name || x?.handle || 'They'}: ${invited ? 'invite sent' : 'message written'}. Now in ${invited ? 'Waiting' : 'Reaching out'}.${/not emailed/.test(msg) ? ' The invite did not email; the link is below.' : ''}`;
  },
  'pl-send': async (ds) => `${await A['lane-send'](ds)} Now in Waiting.`,
  'pl-copy-send': async (ds) => {
    const msg = await A['draft-copy-send'](ds);
    if (msg === null) return null;
    if (/could not be marked sent/.test(msg)) throw new Error('Copied with their link, but it could not be marked sent. Mark it from the Message queue.');
    S.pressedUndo = ds.id;
    return `${msg.replace(/ Undo is on the row\.$/, '')} Now in Waiting.`;
  },
  // A DM is the one step a person does outside SILO, so it is two presses:
  // copy and open their account, then say it went. Nothing is marked on the
  // first; a clipboard that refuses shows the text instead.
  'pl-dm-open': async ({ id }) => {
    const x = S.d.drafts.find((r) => r.id === id);
    if (!x) throw new Error('That message is no longer waiting.');
    const t = dmText(x);
    let copied = true;
    try { await navigator.clipboard.writeText(t); } catch { copied = false; setStatus(t, 'info'); }
    const pr = S.d.prospectById[x.prospect_id] || {};
    const url = safeHref(pr.profile_url || pr.evidence?.social?.profile_url || '') || '';
    if (url) window.open(url, '_blank', 'noopener');
    (S.dmCopied ||= new Set()).add(id);
    S.pressed = { ok: true, msg: `${copied ? 'Copied' : 'Copy the message above'}${url ? ' and their account is open' : ''}. Send it there, then press I sent it.` };
    render(); return null;
  },
  'pl-dm-unsent': ({ id }) => { S.dmCopied?.delete(id); S.pressed = null; render(); return null; },
  'pl-dm-sent': async ({ id }) => {
    const n = await markSentByHand([id]);
    if (!n) throw new Error('It could not be marked sent.');
    S.dmCopied?.delete(id);
    S.pressedUndo = id;
    return 'Marked sent. Now in Waiting.';
  },
  // Somebody who applied is approved first: an invite is only ever minted
  // for an approved person, and approving one who applied emails it.
  'pl-invite': async ({ id }) => {
    const x = S.d.prospectById[id];
    if (x && !['approved', 'invited'].includes(x.status)) {
      const ok = await updateRows('affiliate_prospects', { status: 'approved', reviewed_by: me.id, reviewed_at: new Date().toISOString(), changed_by: me.id }, { id });
      if (!ok.length) throw new Error('They could not be approved, so no invite was sent.');
    }
    const msg = await sendInvite(id, null, 'peopleFlash');
    if (/not emailed/.test(msg)) throw Object.assign(new Error('The invite did not email. Their link is below to send yourself.'), { noRetry: true });
    return `${msg} Now in Waiting.`;
  },
  // Only a press that changed nothing when it failed is offered again: a
  // send may have gone (see RELOAD_AFTER_FAILURE), so it never is.
  'pressed-retry': async () => {
    const p = S.pressed;
    if (!p?.act || !A[p.act] || NO_RETRY.has(p.act)) return null;
    const pg = ctxProgram(p.data);
    if (pg) S.programId = pg;
    return A[p.act]({ ...p.data });
  },
  'new-program': async () => { S.creating = true; await goTab('program'); render(); },
  'cancel-new': () => { S.creating = false; render(); },
  'save-program': async () => {
    const row = programRowFromForm();
    if (S.creating) {
      const created = must(await db.from('affiliate_programs').insert({ ...row, company_entity_id: CO, created_by: me.id }).select('id').single());
      S.creating = false; S.programId = created.id;
      return 'Program created.';
    }
    // Which stores this program sells through decides where every code of
    // its lives, so a change to the ticks is carried into Shopify now rather
    // than at the nightly sweep: a store ticked gets the codes, a store
    // unticked has its discounts switched off (Blake's review of #1504).
    const before = Array.isArray(prog()?.shop_domains) ? [...prog().shop_domains].sort().join(',') : null;
    await updateRows('affiliate_programs', { ...row, changed_by: me.id }, { id: S.programId });
    const after = Array.isArray(row.shop_domains) ? [...row.shop_domains].sort().join(',') : null;
    if (after !== null && after !== before) {
      await loadAllData();
      // Bounded: a big program's codes would make this press a long request,
      // and the sweep settles whatever this run does not reach.
      const all = (S.d?.codes || []).filter((c) => c.program_id === S.programId && c.status === 'active' && !c.shopify_ended_at).map((c) => c.id);
      const ids = all.slice(0, 50);
      if (ids.length) {
        // Best effort: the ticks are saved either way, and the sweep settles
        // whatever Shopify would not do now.
        try {
          const said = await makeInShopify(ids);
          const rest = all.length > ids.length ? ` The other ${all.length - ids.length} codes follow on the nightly run.` : '';
          return `Saved. ${said}${rest}`.trim();
        }
        catch (e) { return `Saved. The stores in Shopify were not all settled: ${e?.message || 'Shopify did not answer'}. The nightly run will try again.`; }
      }
    }
    return 'Saved.';
  },
  'add-manager': async () => {
    if (!val('mgrUser')) throw new Error('Pick a person.');
    // No program picked means every program, which is the only thing a grant
    // could mean before 20261121210000. The field is absent until it is
    // applied, and an absent field is the same answer.
    const forProgram = $('mgrProgram') ? (val('mgrProgram') || null) : null;
    const row = { company_entity_id: CO, user_id: val('mgrUser'), granted_by: me.id };
    if (forProgram) row.program_id = forProgram;
    const r = await db.from('affiliate_program_managers').insert(row);
    // A grant they already hold is not a failure worth a Postgres message.
    if (r.error && r.error.code === '23505') throw new Error('They already have that access.');
    must(r);
    return forProgram ? 'Access granted for that program.' : 'Access granted.';
  },
  'remove-manager': async ({ id }) => { const r = must(await db.from('affiliate_program_managers').delete().eq('id', id).eq('company_entity_id', CO).select('id')); if (!r.length) throw new Error('Only an owner or executive can remove access.'); return 'Access removed.'; },
  // A chip swap must not throw away what someone has typed: the editor and
  // the template live in this body and are rebuilt from the saved row.
  'comms-tab': ({ k }) => {
    // Reached from the ··· menu as well as from a chip, so the menu closes
    // whichever view was picked -- including the one already on screen.
    const fromMenu = S.commsMore; S.commsMore = false;
    if (k === S.commsTab) { if (fromMenu) render(); return null; }
    if ($('tplBody')) S.tplDraft = { subject: val('tplSubject'), body: $('tplBody').value };
    if ($('custTplBody')) S.custTplDraft = { subject: val('custTplSubject'), body: $('custTplBody').value };
    S.commsTab = k;
    if (fromMenu) render(); else keepFields('outreachBody', render);
    return null;
  },
  'rec-tab': ({ k }) => { S.recTab = k; S.recAll = false; renderRecords(); return null; },
  'blocks-all': () => { S.blocksAll = true; keepFields('programBody', () => renderProgram()); return null; },
  // A rule is switched on or off, never half-applied: the pass is re-derived
  // from the rules every time it runs, so flipping one and applying is the
  // whole gesture. Applying here is the same function the nightly run calls,
  // and the accrual after it is what moves the money -- without it the rule
  // would be true on screen and not in the ledger until tonight.
  'block-toggle': async ({ id }) => {
    const r = (S.d?.blocks || []).find((x) => x.id === id);
    if (!r) return 'That rule is no longer here.';
    await updateRows('affiliate_payout_blocks', { active: !r.active, changed_by: me.id, updated_at: new Date().toISOString() }, { id });
    return applyBlocks(r.active ? 'Rule switched off.' : 'Rule switched on.');
  },
  'block-remove': async ({ id }) => {
    must(await db.from('affiliate_payout_blocks').delete().eq('company_entity_id', CO).eq('id', id).select('id'));
    return applyBlocks('Rule removed.');
  },
  'block-add': async () => {
    const pattern = (val('blkPattern') || '').trim();
    if (!pattern) return 'Type the channel, site or source to block.';
    const row = {
      company_entity_id: CO, kind: val('blkKind') || 'referrer_host', pattern,
      match_mode: val('blkMode') || 'suffix', touch: val('blkTouch') || 'last',
      program_id: val('blkScope') || null, effective_from: val('blkFrom') || null,
      label: pattern, active: true, created_by: me.id,
    };
    must(await db.from('affiliate_payout_blocks').insert(row).select('id').single());
    return applyBlocks('Rule added and on.');
  },
  // One press from a source the journeys actually show. A host is matched with
  // its subdomains; anything else exactly, because a channel name or a utm
  // value is the whole value.
  'block-add-seen': async ({ kind, v }) => {
    must(await db.from('affiliate_payout_blocks').insert({
      company_entity_id: CO, kind, pattern: v, label: v,
      match_mode: kind === 'referrer_host' ? 'suffix' : 'exact',
      touch: 'last', active: true, created_by: me.id,
    }).select('id').single());
    return applyBlocks(`${v} is blocked.`);
  },
  // SILO's starter list, copied in SWITCHED OFF: a person decides which of
  // them matter (Blake 2026-12-13). A rule already here is left alone.
  'block-seed': async () => {
    const cat = must(await db.from('silo_coupon_source_catalog').select('kind, pattern, match_mode, label, note').eq('active', true));
    const have = new Set((S.d?.blocks || []).filter((r) => !r.program_id).map((r) => `${r.kind}:${String(r.pattern).trim().toLowerCase()}`));
    const rows = (cat || []).filter((c) => !have.has(`${c.kind}:${String(c.pattern).trim().toLowerCase()}`))
      .map((c) => ({ company_entity_id: CO, kind: c.kind, pattern: c.pattern, match_mode: c.match_mode, label: c.label, note: c.note, touch: 'last', active: false, created_by: me.id }));
    if (!rows.length) return 'Every source on SILO\u2019s list is already here.';
    must(await db.from('affiliate_payout_blocks').insert(rows).select('id'));
    await loadAllData(); render();
    return `${rows.length} sources added, all off. Switch on the ones that matter.`;
  },
  // A suggestion becomes a rule SWITCHED OFF, whatever the evidence: SILO
  // never stops paying a rep because of something it worked out by itself.
  'block-add-suggest': async ({ kind, v }) => {
    const r = suggestionRule({ kind, value: v });
    if (!r.pattern) return 'That suggestion has nothing to match on.';
    must(await db.from('affiliate_payout_blocks').insert({
      company_entity_id: CO, ...r, label: r.pattern, created_by: me.id,
    }).select('id').single());
    await loadAllData(); render();
    return `${v} added as a rule, off. Switch it on to hold its orders.`;
  },
  // "Not a leak". It suppresses the suggestion and nothing else.
  'block-dismiss': async ({ kind, v }) => {
    must(await db.from('affiliate_payout_block_dismissals').insert({
      company_entity_id: CO, kind, pattern: v, created_by: me.id,
    }).select('id').single());
    await loadAllData(); render();
    return `${v} will not be suggested again.`;
  },
  'block-undismiss': async ({ id }) => {
    must(await db.from('affiliate_payout_block_dismissals').delete().eq('id', id));
    await loadAllData(); render();
    return 'Back in the suggestions.';
  },
  'blocks-window': async ({ d }) => {
    S.blockDays = Number(d) === 90 ? 90 : 30;
    await loadAllData(); render();
    return null;
  },
  // A rule's state is a pill and its press says what it does (Turn on), so
  // a person never reads the button as the state. Apply with nothing on says
  // so rather than "applied" (Blake 2026-12-15 pressed Apply on 37 off rules)
  // -- but still runs the pass, which is also what releases orders an earlier
  // rule held, and the only retry after a switch-off whose pass failed.
  'block-apply': async () => ((S.d?.blocks || []).some((x) => x.active)
    ? applyBlocks('Rules applied.')
    : applyBlocks('No rule is on, so nothing is held. Press Turn on beside each rule you want, then Apply.')),
  'share-all': () => { S.shareAll = true; render(); return null; },
  // The rest of the stores, on the page beside the ones already chosen.
  'stores-all': () => { S.storesAll = true; keepFields('programBody', () => renderProgram()); return null; },
  'share-tab': ({ k }) => { S.shareTab = k; S.shareAll = false; render(); return null; },
  'rec-all': () => { S.recAll = true; renderRecords(); return null; },
  'view-set': ({ v }) => { S.view = v === 'list' ? 'list' : 'tiles'; try { localStorage.setItem(VIEW_KEY, S.view); } catch { /* per-viewer convenience only */ } render(); return null; },
  'terms-file-upload': async () => {
    const p = prog(); const file = $('pTermsFile')?.files?.[0];
    if (!file) return 'Pick a PDF first.';
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) return 'The agreement must be a PDF.';
    if (file.size > 10 * 1024 * 1024) return 'The agreement must be 10 MB or smaller.';
    const buf = await file.arrayBuffer();
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const path = `${p.id}/${sha}.pdf`;
    // The same file again lands on the same path: already there is fine.
    const { error: upErr } = await db.storage.from('affiliate-terms').upload(path, buf, { contentType: 'application/pdf', upsert: false });
    if (upErr && !/exists|duplicate/i.test(upErr.message || '')) throw new Error(`Upload failed: ${upErr.message}`);
    const name = String(file.name || 'Agreement.pdf').slice(0, 200);
    const { data, error } = await db.from('affiliate_programs').update({ terms_file_path: path, terms_file_name: name, terms_file_sha256: sha })
      .eq('id', p.id).eq('company_entity_id', CO).select('id, terms_version');
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error('The agreement was not saved: you may not have permission to change this program.');
    return `Agreement uploaded. It is now version ${data[0].terms_version}; new affiliates sign it.`;
  },
  'terms-file-remove': async () => {
    const p = prog();
    if (p.status === 'active' && !String(p.terms_markdown || '').trim()) return 'Write the terms below first: an active program needs something for affiliates to sign.';
    const { data, error } = await db.from('affiliate_programs').update({ terms_file_path: null, terms_file_name: null, terms_file_sha256: null })
      .eq('id', p.id).eq('company_entity_id', CO).select('id');
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error('Not removed: you may not have permission to change this program.');
    return 'Agreement removed. The written terms are what new affiliates sign.';
  },
  'terms-file-open': async () => {
    const p = prog();
    const { data, error } = await db.storage.from('affiliate-terms').createSignedUrl(p.terms_file_path, 600);
    if (error || !data?.signedUrl) throw new Error(`Could not open the agreement: ${error?.message || 'no link'}`);
    window.open(data.signedUrl, '_blank', 'noopener');
    return null;
  },
  'aff-filter': ({ f }) => { S.affFilter = f === 'ended' ? 'ended' : 'current'; keepFields('affiliatesBody', render); return null; },
  'prospect-filter': ({ f }) => { S.prospectFilter = f; S.prospectShowAll = false; S.sel.clear(); S.dKept = new Set(); render(); scrollWorkflowTo('afCreatorsList'); return null; },
  'prospect-pick': ({ id }) => { if (S.sel.has(id)) S.sel.delete(id); else S.sel.add(id); render(); return null; },
  // Every prospect in the view, not only the cards on screen.
  'prospect-select-all': () => { for (const id of S.viewIds || []) S.sel.add(id); render(); return null; },
  'prospect-select-none': () => { S.sel.clear(); render(); return null; },
  'prospect-bulk': async ({ s }) => { const ids = pickedProspectRows(s); for (const id of ids) (S.dKept ||= new Set()).add(id); return bulkProspects(ids, s); },
  // Push the people ticked into another program, shortlisted there.
  'prospect-bulk-assign': async ({ to }) => {
    const p = S.programs.find((x) => x.id === to);
    if (!p) throw new Error('Pick a program first.');
    if (S.d?.supUnknown) throw new Error('The do-not-contact list could not be read, so nobody was added. Reload and try again.');
    let added = 0; let already = 0; let blocked = 0; let failed = 0;
    for (const id of S.sel) {
      const g = S.viewPeople?.[id];
      if (!g) continue;
      if (g.suppressed) { blocked += 1; continue; }
      if (g.programIds.includes(to)) { already += 1; continue; }
      try { await assignToProgram(g.x.id, to, 'approved'); added += 1; } catch { failed += 1; }
    }
    S.sel.clear();
    return `Added ${num(added)} to ${p.name}, shortlisted.${already ? ` ${num(already)} already there.` : ''}${blocked ? ` ${num(blocked)} on do not contact.` : ''}${failed ? ` ${num(failed)} could not be added.` : ''}`;
  },
  // Queues: tick one, tick all, then act on the ticked rows.
  'q-pick': ({ q, id }) => { const sel = qsel(q); if (sel.has(id)) sel.delete(id); else sel.add(id); render(); return null; },
  'q-all': ({ q }) => { const sel = qsel(q); const ids = QROWS[q] || []; if (ids.length && ids.every((id) => sel.has(id))) sel.clear(); else ids.forEach((id) => sel.add(id)); render(); return null; },
  // Still reachable from a message the database refused to queue: those rows
  // sit on To send as drafts, and this puts the ticked ones through again.
  'q-msg-ok': async () => {
    const ids = picked('msgs'); if (!ids.length) return 'Tick at least one.';
    const rows = ids.map((id) => S.d.drafts.find((r) => r.id === id)).filter(Boolean);
    // One recipient the database will not let you contact must not fail the
    // whole press: the rest are queued and that one is named.
    const { moved, refused } = await moveDrafts(rows, { state: 'approved', approved_by: me.id, approved_at: new Date().toISOString() }, 'draft');
    qsel('msgs').clear();
    const stale = ids.length - moved.length - refused.length;
    return `${num(moved.length)} message(s) queued to send.${stale > 0 ? ` ${num(stale)} were no longer drafts.` : ''}${refused.length ? ` ${num(refused.length)} could not be queued: ${refused[0].why}` : ''}`;
  },
  'q-msg-del': async () => {
    const ids = picked('msgs'); if (!ids.length) return 'Tick at least one.';
    const r = must(await db.from('affiliate_outreach_drafts').delete().in('id', ids).eq('state', 'draft').eq('company_entity_id', CO).select('id'));
    qsel('msgs').clear();
    return `${num(r.length)} draft(s) deleted.`;
  },
  'q-seed-ok': async () => { const ids = picked('seeds'); if (!ids.length) return 'Tick at least one.'; const m = await seedDecide(ids, true); qsel('seeds').clear(); return m; },
  'q-seed-no': async () => { const ids = picked('seeds'); if (!ids.length) return 'Tick at least one.'; const m = await seedDecide(ids, false); qsel('seeds').clear(); return m; },
  'content-filter': ({ f }) => { S.contentFilter = f; qsel('content').clear(); render(); return null; },
  'content-open': ({ id }) => { S.contentOpen = id; render(); return null; },
  'ask-clear': () => { ASK.history = []; ASK.answer = null; ASK.people = []; ASK.sources = []; ASK.error = null; renderAsk(); return null; },
  'ask-cust-notfit': async ({ k }) => { await markCustomers([k], 'not_fit'); if (ASK.customers[k]) ASK.customers[k].review = 'not_fit'; renderAsk(); return 'Marked not a fit. It is in Archive on Your customers.'; },
  'ask-cust-open': async ({ q }) => {
    S.peopleSub = 'customers'; S.stage = 'customers'; S.peopleClassic = false; S.person = null; await goTab('people');
    const box = $('studioQ'); if (box) box.value = q || ''; S.find = q || ''; render(); return null;
  },
  'content-view': ({ v }) => { S.contentView = v === 'list' ? 'list' : 'tiles'; try { localStorage.setItem(CONTENT_VIEW_KEY, S.contentView); } catch { /* per viewer only */ } render(); return null; },
  'content-offer-open': ({ id }) => { S.contentOpen = id; render(); setTimeout(() => $('offerAmt')?.focus(), 0); return null; },
  'content-offer': async ({ id }) => {
    const x = (S.d.content || []).find((y) => y.id === id);
    const cur = (progOf(x) || prog()).currency || 'USD';
    const cents = parseMajorToMinor(val('offerAmt'), cur);
    if (!Number.isFinite(cents) || cents === null || cents < 1) throw new Error('Enter the amount to offer.');
    await contentOffer(id, cents);
    return `Offer of ${formatMoney(cents, cur)} sent. ${postWho(x || {})?.display_name || 'They'} can accept it in their portal.`;
  },
  'content-offer-withdraw': async ({ id }) => { await contentOffer(id, null); return 'Offer withdrawn.'; },
  // One post's own decision. Clearing what is open first means the reload the
  // dispatcher runs draws the wall, not a dialog over a post that just moved.
  'content-decide': async ({ id, k }) => { const m = await contentDecide([id], k); S.contentOpen = null; return m; },
  'q-content-use': async ({ q }) => { const ids = picked(q); const m = await contentDecide(ids, 'use'); qsel(q).clear(); return m; },
  'q-content-ok': async ({ q }) => { const ids = picked(q); const m = await contentDecide(ids, 'approve'); qsel(q).clear(); return m; },
  'q-content-no': async ({ q }) => { const ids = picked(q); const m = await contentDecide(ids, 'decline'); qsel(q).clear(); return m; },
  'q-payout-ok': async () => {
    const ids = picked('payouts'); if (!ids.length) return 'Tick at least one.';
    let ok = 0; let failed = 0;
    for (const id of ids) { const { error } = await db.rpc('affiliate_approve_payout', { p_payout: id }); if (error) failed += 1; else ok += 1; }
    qsel('payouts').clear();
    if (!ok && failed) throw new Error('No payout was approved. Approve them one at a time to see why.');
    return `${num(ok)} payout(s) approved${failed ? `, ${num(failed)} not approved` : ''}.`;
  },
  'tpl-prog': ({ k }) => { S.tplProg = k; S.tplDraft = null; S.custTplDraft = null; render(); return null; },
  'tpl-save': async ({ pg }) => {
    const { row, errors } = templateRow(val('tplSubject'), $('tplBody').value);
    if (errors.length) throw new Error(errors.join(' '));
    await updateRows('affiliate_programs', { ...row, changed_by: me.id }, { id: pg });
    // Saved is saved: the unsaved buffer would otherwise outlive it and win
    // over what the program now holds.
    S.tplDraft = null;
    return 'Template saved. New drafts start from it.';
  },
  'cust-tpl-save': async ({ pg }) => {
    const { row, errors } = customerTemplateRow(val('custTplSubject'), $('custTplBody').value);
    if (errors.length) throw new Error(errors.join(' '));
    await updateRows('affiliate_programs', { ...row, changed_by: me.id }, { id: pg });
    S.custTplDraft = null;
    return 'Customer template saved. Drafts from Your Customers start from it.';
  },
  // Waiting drafts re-filled from the saved template; approved ones are left alone.
  'tpl-redraft': async ({ pg }) => {
    const drafts = S.d.drafts.filter((x) => x.program_id === pg && x.state === 'draft' && S.d.prospectById[x.prospect_id]);
    let n = 0;
    for (const x of drafts) {
      // By SOURCE, not by which Redraft button was pressed: a mixed queue
      // rewrites each draft from its own template, so redrafting after a
      // creator-template edit cannot replace a customer's message with the
      // creator pitch.
      const { tpl, vars } = draftFor(S.d.prospectById[x.prospect_id]);
      try {
        const rows = await updateRows('affiliate_outreach_drafts', { subject: fillTemplate(tpl.subject, vars), body: fillTemplate(tpl.body, vars), changed_by: me.id, updated_at: new Date().toISOString() }, { id: x.id, state: 'draft' });
        n += rows.length;
      } catch { /* approved meanwhile: left as approved */ }
    }
    return `${num(n)} draft(s) redrafted from the template.`;
  },
  'ov-window': ({ n }) => { S.ovDays = Number(n) === 90 ? 90 : 30; S.ovFrom = ''; S.ovTo = ''; render(); },
  'ov-range': async ({ ns }) => {
    const from = val(`${ns}From`); const to = val(`${ns}To`);
    if (!ISO_DAY.test(from) || !ISO_DAY.test(to)) throw new Error('Pick both dates.');
    if (from > to) throw new Error('The first date comes first.');
    // Decide on the NEW range, and against what is loaded rather than what
    // the old range would have needed: a range whose own start is inside the
    // loaded history can still be compared against a period that is not
    // (June-November needs the previous December), and widening only the end
    // date does the same.
    const was = { from: S.ovFrom, to: S.ovTo };
    S.ovFrom = from; S.ovTo = to;
    const need = ovFloor();
    if (!S.ovLoadedFrom || need < S.ovLoadedFrom) {
      try { await reloadOvWindow(); } catch (e) { S.ovFrom = was.from; S.ovTo = was.to; throw e; }
    }
    render();
    return null;
  },
  'ov-range-clear': () => { S.ovFrom = ''; S.ovTo = ''; render(); return null; },
  'ov-rank': ({ r }) => { S.ovRank = ['sales', 'orders', 'growth'].includes(r) ? r : 'sales'; render(); },
  'ov-filter': ({ f }) => { S.ovFilter = f; render(); },
  'copy-text': async ({ t }) => {
    try { await navigator.clipboard.writeText(t); } catch { setStatus(t, 'info'); return null; }
    return 'Copied.';
  },
  'ov-copy': async ({ id, k }) => {
    const item = ovReachList().find((x) => x.aff.id === id && x.kind === k);
    if (!item) throw new Error('That affiliate is no longer on the list. Reload to see the current one.');
    const text = ovMessage(item, { brand: S.brand || prog()?.name || 'us', code: liveCodeOf(id) });
    try { await navigator.clipboard.writeText(text); } catch { setStatus(text, 'info'); return null; }
    return 'Copied. Send it from your own mailbox.';
  },
  'ov-reload': async () => { await reload(); return null; },
  // One press for the whole queue row. Each works over the rows on screen
  // and reports what it did; a partial failure says how many did not go.
  'q-codes': async () => {
    const p = prog();
    const pct = Number(p.default_discount_percent) > 0 ? Number(p.default_discount_percent) : 10;
    const coded = new Set(S.d.codes.filter((c) => c.status !== 'retired').map((c) => c.affiliate_id));
    const todo = S.d.affiliates.filter((a) => a.status === 'active' && !coded.has(a.id));
    if (!todo.length) return 'Every active affiliate has a code.';
    const taken = S.d.codes.map((c) => c.code);
    const rows = todo.map((a) => {
      const code = suggestCode(a.handle || a.display_name, pct, taken); taken.push(code);
      return { company_entity_id: CO, program_id: S.programId, affiliate_id: a.id, code, starts_on: today(), created_by: me.id, status: 'pending', discount_percent: pct };
    });
    const made = must(await db.from('affiliate_codes').insert(rows).select('id'));
    return makeInShopify((made || []).map((r) => r.id));
  },
  'q-payouts': async () => {
    const p = prog();
    const owed = (S.d.balances || []).filter((x) => x.currency === p.currency && Number(x.unclaimed_cents) > 0);
    let built = 0; let failed = 0;
    for (const b of owed) {
      const { error } = await db.rpc('affiliate_build_payout', { p_affiliate: b.affiliate_id, p_through: null });
      if (error) failed += 1; else built += 1;
    }
    if (!built && failed) throw new Error('No payout was built. Open Money and build them one at a time to see why.');
    return `${num(built)} draft payout(s) built${failed ? `, ${num(failed)} not built` : ''}. They need approval.`;
  },
  'q-seeds': async () => {
    const ids = (S.d.seeds || []).filter((x) => x.state === 'requested' && inLens(x)).map((x) => x.id);
    if (!ids.length) return 'Nothing to approve.';
    return seedDecide(ids, true);
  },
  'seed-decide': async ({ id, ok }) => seedDecide([id], ok === '1'),
  'seed-make': async () => {
    const ids = (S.d.seeds || []).filter((x) => x.state === 'approved' && inLens(x)).map((x) => x.id).slice(0, 25);
    if (!ids.length) return 'Nothing is waiting.';
    return shopifyCodesMessage((await invoke('affiliate-invite', { action: 'create_shopify_codes', seed_ids: ids }))?.results || []);
  },
  'seed-cancel': async ({ id }) => {
    const { error } = await db.rpc('affiliate_seed_cancel', { p_claim: id });
    if (error) throw new Error(error.message.replace(/^affiliate_seed_\w+:\s*/, ''));
    return 'Cancelled.';
  },
  'auto-share': async ({ on }) => {
    await updateRows('affiliate_programs', { auto_share_launches: on === '1', changed_by: me.id }, { id: S.programId });
    return on === '1' ? 'Launches will share themselves.' : 'Launches are shared by hand again.';
  },
  'auto-pay': async ({ on }) => {
    await updateRows('affiliate_programs', { payout_mode: on === '1' ? 'auto_friday' : 'approve_each', changed_by: me.id }, { id: S.programId });
    return on === '1' ? 'Payouts go out every Friday.' : 'Each payout waits for approval again.';
  },
  // From the all-programs view into one program, on the tab asked for.
  // Settings' own picker. With the header on All programs it stays there:
  // editing one program's settings must not hide the others on every other
  // tab (Blake 2026-12-28). A header already on one program follows.
  'pick-prog': async ({ id }) => { if (S.lens !== ALL_LENS) syncLens(id); await setProgram(id); return null; },
  // Discovery's filter row and sortable headers. The first press on a number
  // sorts biggest first, on a word A to Z; pressing it again flips it.
  'd-filter': ({ key, v }) => {
    const F = (S.dFilt ||= { plat: '', prog: '', email: false, minF: 0 });
    F[key] = key === 'email' ? v === 'true' : key === 'minF' ? Number(v) || 0 : v;
    S.sel.clear(); S.prospectShowAll = false; render(); return null;
  },
  'd-filter-clear': () => { S.dFilt = { plat: '', prog: '', email: false, minF: 0 }; S.sel.clear(); render(); return null; },
  // The filter panel is a panel, not a fold-out menu: it stays open until it
  // is closed, and it opens itself whenever a filter is on.
  // Find creators opens its two fields; it never runs a search on its own.
  'd-find-open': () => { S.dFindOpen = !(S.dFindOpen === undefined ? false : S.dFindOpen); keepFields('prospectsBody', render); return null; },
  'd-filter-open': () => {
    const F = S.dFilt || {};
    const open = S.dFiltOpen === undefined ? !!(F.plat || F.prog || F.email || F.minF) : !!S.dFiltOpen;
    S.dFiltOpen = !open;
    keepFields('prospectsBody', render);
    return null;
  },
  'rec-sort': ({ k }) => { S.recSort = S.recSort?.k === k ? { k, dir: -S.recSort.dir } : { k, dir: 1 }; render(); return null; },
  'd-sort': ({ k }) => {
    const first = ['followers', 'engagement'].includes(k) ? -1 : 1;
    S.dSort = S.dSort?.k === k ? { k, dir: -S.dSort.dir } : { k, dir: first };
    render(); return null;
  },
  'pick-program': async ({ id, t }) => {
    await flushProgramSave(); if (t !== 'program' || S.lens !== ALL_LENS) syncLens(id); S.programId = id; S.creating = false; S.shareAll = false; S.affTool = null; S.lookup = null; S.tplDraft = null; S.custTplDraft = null; if (t) S.tab = PANEL_OF[t] || t;
    await loadProgramData(); render(); return null;
  },
  'go-tab': async ({ t, k }) => { if (PLACE_HOME[PANEL_OF[t] || t] && !PLACE_HOME[S.tab]) S.placeFrom = S.tab; if (k) { S.recTab = k; S.recAll = false; } peopleSubFor(t); await goTab(PANEL_OF[t] || t); S.creating = false; render(); workflowFocusTab(t); },
  'prospect-more': ({ id }) => { S.moreProspect = id; render(); return null; },
  'aff-more': ({ id }) => { S.moreAffiliate = id; S.affTool = null; render(); return null; },
  'people-sub': async ({ k }) => { S.peopleSub = ['discovery', 'customers'].includes(k) ? k : 'affiliates'; S.peopleClassic = true; await goTab('people'); render(); return null; },
  // Re-ranking and paging are reads, so they return null: no status line, no
  // reload() of the whole program.
  'cust-sort': ({ k }) => { const c = custState(); c.sort = k; c.page = 0; loadCustomers(true); return null; },
  'cust-pick': ({ k }) => { const c = custState(); if (c.sel.has(k)) c.sel.delete(k); else c.sel.add(k); renderCustomers(); return null; },
  // On Find creators every find can be ticked (data-all); on All customers
  // only those SILO can reach, as before.
  'cust-select-all': ({ all } = {}) => { const c = custState(); for (const x of c.rows) if (all || customerContactPath(x, c.social[x.customer_key], S.d?.suppressions || [])) c.sel.add(x.customer_key); renderCustomers(); return null; },
  'cust-hsort': ({ k }) => {
    const c = custState();
    const first = ['customer'].includes(k) ? 1 : -1;
    c.hSort = c.hSort?.k === k ? { k, dir: -c.hSort.dir } : { k, dir: first };
    renderCustomers(); return null;
  },
  // Not a fit, or Restore ('' -- only Not a fit comes back).
  'cust-review': async ({ s: to }) => {
    const c = custState();
    const keys = [...c.sel];
    if (!keys.length) return 'Tick at least one customer.';
    // Which ticked finds the press can change, by the RPC's own rule: Not a
    // fit never touches Do not contact or one already Not a fit; Restore only
    // moves a Not a fit. Only those are labelled with what the press did, so
    // a no-op row keeps its real stage.
    const changes = keys.filter((k) => { const r = c.social[k]; if (!r) return false; return to ? !['not_fit', 'suppressed'].includes(r.review) : r.review === 'not_fit'; });
    const n = await markCustomers(keys, to || null);
    if (n) custKeep(c, changes, to ? 'Not a fit · Archive' : 'Restored', to ? 'neg' : 'pos', Boolean(to), to ? ((r) => r.review === 'not_fit') : ((r) => r.review == null));
    c.sel.clear();
    loadCustomers(true);
    if (!to) return `${num(n)} restored to the working lists.${n < keys.length ? ` ${num(keys.length - n)} were not Not a fit, so they stay.` : ''}`;
    // On All customers a ticked customer may never have been searched: there
    // is no find to mark, and the message says so rather than counting them.
    return `${num(n)} marked Not a fit and moved to Archive.${n < keys.length ? ` ${num(keys.length - n)} had no find to mark (not searched yet, or already decided).` : ''}`;
  },
  // "Not them" on every ticked find that has an account matched.
  'cust-bulk-notthem': async () => {
    const c = custState();
    const ids = [...c.sel].map((k) => c.social[k]).filter((r) => r?.id && ['found', 'below', 'no_count', 'ambiguous'].includes(r.status)).map((r) => r.id);
    if (!ids.length) return 'None of the ticked finds has an account to reject.';
    let done = 0; let failed = 0;
    const ok = [];
    for (const id of ids) { try { must(await db.rpc('affiliate_customer_social_reject', { p_id: id })); done += 1; ok.push(id); } catch (_) { failed += 1; } }
    custKeep(c, [...c.sel].filter((k) => ok.includes(c.social[k]?.id)), 'Not them · Archive', 'neg', false, (r) => r.status === 'rejected');
    c.sel.clear();
    loadCustomers(true);
    return `${num(done)} marked Not them and moved to Archive. They will not be searched again.${failed ? ` ${num(failed)} could not be changed.` : ''}`;
  },
  // Do not contact: their email (and the account found) on the company's
  // do-not-contact list, the same list Discovery uses, then Archive.
  'cust-dnc': async () => {
    const c = custState();
    const keys = [...c.sel];
    if (!keys.length) return 'Tick at least one customer.';
    const byKey = new Map(c.rows.map((x) => [x.customer_key, x]));
    // Only a find whose do-not-contact entries all landed (or were already
    // there) is archived: one with nothing to list, or a refused insert,
    // stays on the working list, so the list and the archive never disagree.
    const listed = []; let failed = 0;
    for (const k of keys) {
      const x = byKey.get(k); const r = c.social[k];
      const rows = [];
      if (x?.email_lc) rows.push({ kind: 'email', value_normalized: x.email_lc });
      if (r?.profile_url) rows.push({ kind: 'profile_url', value_normalized: r.profile_url });
      if (!rows.length) { failed += 1; continue; }
      try {
        for (const row of rows) {
          const { error } = await db.from('affiliate_suppressions').insert({ ...row, company_entity_id: CO, reason: 'do_not_contact', source: 'affiliate_studio', created_by: me.id });
          if (error && error.code !== '23505') throw error;
        }
        listed.push(k);
      } catch (_) { failed += 1; }
    }
    const done = listed.length;
    if (custReview && listed.length) await markCustomers(listed, 'suppressed').catch(() => {});
    custKeep(c, listed, 'Do not contact · Archive', 'neg', false, (r) => r.review === 'suppressed');
    c.sel.clear();
    loadCustomers(true);
    return `${num(done)} added to the do-not-contact list and moved to Archive.${failed ? ` ${num(failed)} could not be added.` : ''}`;
  },
  'cust-select-none': () => { custState().sel.clear(); renderCustomers(); return null; },
  // Picked customers enter the SAME outreach flow a creator does: a prospect
  // row and a draft, and nothing else differs after this point. The draft is
  // written straight away (Blake 2026-11-24: "draft right away"), from the
  // program's customer template.
  //
  // Each customer is its own insert pair rather than one bulk insert, so one
  // row the database refuses -- a suppressed address, a constraint -- does not
  // discard the rest, and the count reported is what actually landed.
  'cust-add': async ({ pg } = {}) => {
    const c = custState();
    const p = openPrograms().find((x) => x.id === pg) || prog();
    if (!p) throw new Error('Pick a program first.');
    if (!c.sel.size) return 'Tick at least one customer.';
    const sup = S.d?.suppressions || [];
    // The prospects this page has loaded are the NEWEST 500, so this map
    // spares a round trip and is not the duplicate guard: a customer added
    // longer ago, or from a second tab, is not in it. The guard is
    // `affiliate_prospects_customer_identity`, and a row it refuses is
    // adopted below rather than reported as a failure.
    const pid = new Map();
    // This program's rows only: the page holds every program's on People,
    // and a customer in another program is somebody to add HERE, not reuse.
    for (const x of (S.d?.prospects || [])) {
      const e = String(x.contact_email || '').toLowerCase();
      if (e && x.source === 'customer' && x.program_id === p.id && !pid.has(e)) pid.set(e, x.id);
    }
    // A prospect whose draft is missing -- the second write of the pair
    // failed last time -- must be FINISHED on a retry, not reported as
    // already in the program. There is no transaction from the browser, so
    // resuming is what makes the pair safe to retry.
    const drafted = new Set((S.d?.drafts || []).map((x) => x.prospect_id));
    // Consent as it is NOW, not as it was when the list loaded: a sync can
    // turn somebody unsubscribed while the page is open, and they must never
    // get an email draft. A failed read stops the press (fails closed).
    const selected = c.rows.filter((x) => c.sel.has(x.customer_key));
    // Hunt keeps archived rows in view, but seeing one is not permission to
    // reach out. Preserve the user's selection snapshot and re-check the
    // stage in storage so a find archived in another tab stays archived.
    const checkStage = c.view === 'hunt' && custReview;
    const picked0 = checkStage ? selected.filter((x) => huntStage(c.social[x.customer_key]) !== 'Archive') : selected;
    const nowConsent = new Map();
    const nowSocial = new Map();
    let skippedArchive = selected.length - picked0.length;
    for (let i = 0; i < picked0.length; i += 150) {
      const part = picked0.slice(i, i + 150).map((x) => x.customer_key);
      if (checkStage) {
        const r = await db.from('affiliate_customer_social').select(socialCols())
          .eq('company_entity_id', CO).in('customer_key', part);
        if (r.error) throw new Error('Could not re-check the stage of these finds, so nothing was added. Try again.');
        for (const row of r.data || []) nowSocial.set(row.customer_key, row);
      }
      const r = await db.from('company_customer_profiles').select('customer_key, email_consent_state')
        .eq('company_entity_id', CO).in('customer_key', part);
      if (r.error) throw new Error('Could not re-check their email consent, so nothing was added. Try again.');
      for (const row of r.data || []) nowConsent.set(row.customer_key, row.email_consent_state ?? null);
    }
    // Somebody no longer on file is not added.
    const picked = picked0.filter((x) => nowConsent.has(x.customer_key))
      .map((x) => ({ ...x, email_consent_state: nowConsent.get(x.customer_key) }));
    let added = 0; let resumed = 0; let skippedSup = 0; let skippedDupe = 0; let failed = 0; let noWay = picked0.length - picked.length; let dms = 0;
    const done = [];
    for (const x of picked) {
      const social = checkStage ? nowSocial.get(x.customer_key) : c.social[x.customer_key];
      if (checkStage && !social) { noWay += 1; continue; }
      if (checkStage && huntStage(social) === 'Archive') { skippedArchive += 1; continue; }
      if (x.email_lc && customerSuppressed(x.email_lc, sup)) { skippedSup += 1; continue; }
      // The consent tag decides the path: email where it allows, otherwise a
      // DM to the matched account, which SILO never sends. Nobody
      // unsubscribed ever gets an email draft.
      const path = customerContactPath(x, social || null, sup);
      if (!path) { noWay += 1; continue; }
      try {
        const row = customerProspectRow({ customer: x, social: social || null });
        let id = pid.get(x.email_lc) || null;
        let fresh = false;
        if (!id) {
          try {
            id = must(await db.from('affiliate_prospects').insert({
              ...row, company_entity_id: CO, program_id: p.id,
              reviewed_by: me.id, reviewed_at: new Date().toISOString(), created_by: me.id, changed_by: me.id,
            }).select('id').single()).id;
            fresh = true;
          } catch (e) {
            // 23505: the identity index already holds this customer, from
            // before the loaded window or from another tab. Adopt that row,
            // so one person still ends up with one prospect and one draft.
            if (e?.code !== '23505') throw e;
            id = must(await db.from('affiliate_prospects').select('id')
              // eq, not ilike: an underscore is a LIKE wildcard and is
              // ordinary in an email address, so ilike could adopt somebody
              // else's prospect row. The column holds what this tab wrote,
              // which is already the lowercased address.
              .eq('company_entity_id', CO).eq('program_id', p.id).eq('source', 'customer')
              .eq('contact_email', x.email_lc).limit(1).maybeSingle())?.id || null;
            if (!id) throw e;
          }
        }
        pid.set(x.email_lc, id);
        if (!fresh) {
          // This customer was already a prospect. They get a message only if
          // they have none AT ALL -- not a live one, not one already sent --
          // so finishing an interrupted attempt can never be a second
          // approach to somebody who has had one. The loaded drafts answer
          // this for the common case; beyond that window, the database does.
          const has = drafted.has(id) || (must(await db.from('affiliate_outreach_drafts').select('id')
            .eq('company_entity_id', CO).eq('prospect_id', id).limit(1)) || []).length > 0;
          if (has) { drafted.add(id); skippedDupe += 1; done.push(x.customer_key); continue; }
        }
        const { tpl, vars } = draftFor({ ...row, id, program_id: p.id });
        try {
          must(await db.from('affiliate_outreach_drafts').insert({
            company_entity_id: CO, program_id: p.id, prospect_id: id, channel: path.channel,
            recipient_email: path.email, recipient_handle: path.handle,
            subject: fillTemplate(tpl.subject, vars), body: fillTemplate(tpl.body, vars), created_by: me.id,
          }));
        } catch (e) {
          // One live draft per prospect is the database's rule. Hitting it
          // means the message this press would have written is already
          // waiting, which is not a failure to report.
          if (e?.code !== '23505') throw e;
          drafted.add(id); skippedDupe += 1; done.push(x.customer_key); continue;
        }
        drafted.add(id);
        if (path.channel === 'dm') dms += 1;
        if (fresh) added += 1; else resumed += 1;
        done.push(x.customer_key);
      } catch (_) { failed += 1; }
    }
    // Everyone now in a program (new, finished, or already there) moves to
    // Shortlisted. A failure here leaves them on the working list, no worse.
    if (custReview && done.length) await markCustomers(done, 'shortlisted').catch(() => {});
    custKeep(c, done, 'Reaching out', 'warn', false, (r) => huntStage(r) === 'Reaching out');
    c.sel.clear();
    loadCustomers(true);
    const bits = [`${num(added)} draft${added === 1 ? '' : 's'} created in ${p.name}`];
    if (resumed) bits.push(`${num(resumed)} message${resumed === 1 ? '' : 's'} finished from an earlier attempt`);
    if (skippedDupe) bits.push(`${num(skippedDupe)} already in the program`);
    if (dms) bits.push(`${num(dms)} unsubscribed, so a DM to send by hand`);
    if (skippedSup) bits.push(`${num(skippedSup)} on your do-not-contact list`);
    if (skippedArchive) bits.push(`${num(skippedArchive)} archived, not added`);
    if (noWay) bits.push(`${num(noWay)} with no way to reach them`);
    if (failed) bits.push(`${num(failed)} could not be added`);
    return `${bits.join(' · ')}.${added || resumed ? ' They are queued to send on Outreach.' : ''}`;
  },
  // "Not them": a find that is somebody else. The database keeps the row, so
  // that customer is never searched again for this company.
  'cust-social-reject': async ({ id }) => {
    const c = custState();
    must(await db.rpc('affiliate_customer_social_reject', { p_id: id }));
    await loadSocial(c, c.rows.map((x) => x.customer_key)).catch(() => {});
    renderCustomers();
    return 'Marked as not them. They will not be searched again.';
  },
  // A press while a scan runs joins it (the function answers with the running
  // scan), so pressing twice never pays twice.
  'cust-scan': async () => {
    const c = custState();
    // Company level: no program is sent. The program is chosen only when a
    // ticked customer is added to outreach.
    const spec = customerQuerySpec(c);
    const out = await invoke('affiliate-research', {
      action: 'customer_scan', finds: c.scanCount,
      // Saved as the company's own niche words with the press (not sent
      // until the box has been read, so an unread box never clears them).
      ...(c.scanTerms === null ? {} : { terms: c.scanTerms }),
      filters: { sort: spec.sort, minOrders: spec.minOrders, consent: spec.consent, from: spec.from, to: c.to || null },
    });
    if (c.view === 'hunt') {
      const h = await readHunt(c.huntTier, [...(c.kept?.keys() || [])]).catch(() => null);
      if (h) applyHunt(c, h);
    } else await loadSocial(c, c.rows.map((x) => x.customer_key)).catch(() => {});
    if (!c.scan || c.scan.status !== 'running') c.scan = { status: 'running', requested: 0, checked: 0, found: 0 };
    renderCustomers();
    pollScan();
    if (c.view === 'hunt') return out?.joined ? 'A search is already running. Its progress is below.' : 'Searching. Finds appear below as they come back.';
    return out?.joined ? 'A scan is already running. Its progress is below.' : 'Scanning. Results fill in on this list as they come back.';
  },
  'cust-filter-open': () => {
    const c = custState(); const spec = customerQuerySpec(c);
    const on = S.custFiltOpen === undefined ? custFiltersOn(c, spec).length > 0 : !!S.custFiltOpen;
    S.custFiltOpen = !on; renderCustomers(); return null;
  },
  'cust-view': ({ k }) => { const c = custState(); c.kept = new Map(); c.view = k === 'all' ? 'all' : 'hunt'; c.sel.clear(); c.page = 0; loadCustomers(true); return null; },
  'cust-undo': async ({ k }) => {
    const c = custState();
    const n = await markCustomers([k], null);
    c.kept?.delete(k);
    loadCustomers(true);
    return n ? 'Put back on the working list.' : 'That find was already back on the working list.';
  },
  'cust-hunt-tier': ({ k }) => { const c = custState(); c.kept = new Map(); c.huntTier = ['check', 'more', ...(custReview ? HUNT_DONE : [])].includes(k) ? k : 'top'; c.sel.clear(); loadCustomers(true); return null; },
  'cust-page': ({ p }) => { const c = custState(); c.kept = new Map(); c.page = Math.max(0, Number(p) || 0); loadCustomers(true); return null; },
  'prospect-show-all': () => { S.prospectShowAll = true; render(); scrollWorkflowTo('afCreatorsList'); return null; },
  'prospect-show-fewer': () => { S.prospectShowAll = false; render(); scrollWorkflowTo('afCreatorsList'); return null; },
  // `stay` is set by a press from the Outreach line: a message drafted there
  // belongs in that same line, so the page must not jump to People under the
  // person who pressed.
  'prospect-status': async ({ id, s, stay }) => {
    (S.dKept ||= new Set()).add(id);
    await updateRows('affiliate_prospects', { status: s, reviewed_by: me.id, reviewed_at: new Date().toISOString(), changed_by: me.id }, { id });
    if (s !== 'approved') return `Creator ${s}.`;
    // Someone added by hand or who applied is emailed their invite on approval.
    const x = S.d.prospectById[id];
    if (x && INVITE_SOURCES.has(x.source) && x.contact_email) return `Creator approved. ${await sendInvite(id)}`;
    // Approving drafts the message, unless one is already in progress.
    const live = S.d.drafts.some((x) => x.prospect_id === id && ['draft', 'approved', 'exported'].includes(x.state));
    if (!live) { await A['draft-create']({ id }); if (stay !== '1') S.tab = 'people'; }
    return live ? 'Already reaching out to them.' : 'Their message is written and queued to send on Outreach.';
  },
  'prospect-suppress': async ({ id }) => {
    (S.dKept ||= new Set()).add(id);
    const x = S.d.prospectById[id];
    const rows = [];
    if (x.contact_email) rows.push({ kind: 'email', value_normalized: x.contact_email });
    if (x.profile_url) rows.push({ kind: 'profile_url', value_normalized: x.profile_url });
    else if (x.handle) rows.push({ kind: 'handle', value_normalized: x.handle });
    for (const r of rows) {
      const { error } = await db.from('affiliate_suppressions').insert({ ...r, company_entity_id: CO, reason: 'do_not_contact', source: 'affiliate_studio', created_by: me.id });
      if (error && error.code !== '23505') throw error;
    }
    await updateRows('affiliate_prospects', { status: 'suppressed', reviewed_by: me.id, reviewed_at: new Date().toISOString() }, { id });
    return 'Added to the do-not-contact list.';
  },
  'aff-tool': async ({ id, k }) => {
    S.affTool = { id, k };
    // Opened from the More menu, this replaces it rather than hiding behind it.
    S.moreAffiliate = null;
    // Their other memberships, for the add-to-program dialog only. Fail-soft:
    // null is "could not read", and the dialog then behaves as it did before.
    if (k === 'program') {
      S.personProg = { id, rows: null };
      render();
      try {
        const { data, error } = await db.rpc('affiliate_person_programs', { p_affiliate: id });
        S.personProg = { id, rows: error ? null : (data || []) };
      } catch (_) { S.personProg = { id, rows: null }; }
    }
    render();
    scrollWorkflowTo('affiliatesBody');
    return null;
  },
  'aff-tool-close': () => { S.affTool = null; render(); return null; },
  'dialog-close': () => { closeDialogState(); render(); return null; },
  // Joined once, added anywhere: no second signup, their own rate if set.
  'aff-add-program': async () => {
    const kind = val('apKind') || null;
    const pct = kind === 'percent_of_net' ? Number(val('apPct')) : null;
    const fixed = kind === 'fixed_per_order' ? Math.round(Number(val('apFixed')) * 100) : null;
    if (kind === 'percent_of_net' && !(pct >= 0 && pct <= 100 && val('apPct') !== '')) throw new Error('Enter their % of each order.');
    if (kind === 'fixed_per_order' && !(fixed >= 0 && val('apFixed') !== '')) throw new Error('Enter their amount per order.');
    const target = S.programs.find((x) => x.id === val('apProg'));
    const r = must(await db.rpc('affiliate_add_to_program', { p_affiliate: val('apAff'), p_program: val('apProg'),
      p_commission_kind: kind, p_commission_percent: pct, p_commission_fixed_cents: fixed }));
    S.affTool = null;
    if (!r?.added) return `Already in ${target?.name || 'that program'}.`;
    const { data: waiting } = await db.from('affiliate_codes').select('id').eq('company_entity_id', CO).eq('affiliate_id', r.affiliate_id).eq('status', 'pending');
    const made = waiting?.length ? ` ${await makeInShopify(waiting.map((x) => x.id))}` : '';
    return `Added to ${target?.name || 'the program'}.${made}`;
  },
  'add-creators': () => { S.addCreators = !S.addCreators; render(); scrollWorkflowTo('prospectsBody'); return null; },
  'add-creators-close': () => { S.addCreators = false; render(); return null; },
  'prospect-assign': async ({ id, to }) => {
    if (S.d?.supUnknown) throw new Error('The do-not-contact list could not be read, so nobody was added. Reload and try again.');
    const p = S.programs.find((x) => x.id === to);
    await assignToProgram(id, to, 'approved');
    return `Added to ${p?.name || 'the program'}. Their message is written and queued to send on Outreach.`;
  },
  'prospect-edit': ({ id }) => { S.editProspect = id; render(); scrollWorkflowTo('prospectsBody'); return null; },
  'prospect-edit-close': () => { S.editProspect = null; render(); return null; },
  'aff-edit': ({ id }) => { S.editAffiliate = id; render(); return null; },
  'copy-edit': ({ k }) => { S.copyEdit = k; S.copyScope = 'program'; render(); setTimeout(copyPreview, 0); return null; },
  'copy-tag': ({ t }) => {
    const el = $('cpBody'); if (!el) return null;
    const at = el.selectionStart ?? el.value.length;
    el.value = `${el.value.slice(0, at)}${t}${el.value.slice(el.selectionEnd ?? at)}`;
    el.focus(); el.setSelectionRange(at + t.length, at + t.length);
    clearTimeout(copyPreviewTimer); copyPreviewTimer = setTimeout(copyPreview, 300);
    return null;
  },
  // One row per email per scope: updated where it exists, inserted where it
  // does not. A refused write (a manager limited to one program saving for
  // all programs) changes no row, and says so.
  'copy-save': async () => {
    const d = (S.copyDefs || []).find((x) => x.kind === S.copyEdit); const p = prog();
    if (!d || !p) return null;
    const pid = S.copyScope === 'all' ? null : p.id;
    const row = { ...copyDraft(d), enabled: d.required ? true : ($('cpOn')?.value ?? '1') !== '0', updated_by: me.id, updated_at: new Date().toISOString() };
    const had = copyRow(d.kind, pid);
    const got = had
      ? must(await db.from('affiliate_email_templates').update(row).eq('id', had.id).eq('company_entity_id', CO).select('*'))
      : must(await db.from('affiliate_email_templates').insert({ ...row, company_entity_id: CO, program_id: pid, kind: d.kind }).select('*'));
    const out = Array.isArray(got) ? got : got ? [got] : [];
    if (!out.length) throw new Error(pid ? 'Not saved: you cannot change this program’s emails.' : 'Not saved: only a manager of every program can change the email for all programs.');
    S.d.emailCopy = [...(S.d.emailCopy || []).filter((r) => r.id !== out[0].id), out[0]];
    S.copyEdit = null;
    return `Saved. The next ${d.name} email uses it${pid ? ` for ${p.name}` : ' for every program'}.`;
  },
  'copy-reset': async () => {
    const d = (S.copyDefs || []).find((x) => x.kind === S.copyEdit); const p = prog();
    if (!d || !p) return null;
    const pid = S.copyScope === 'all' ? null : p.id;
    const had = copyRow(d.kind, pid); if (!had) return null;
    const out = must(await db.from('affiliate_email_templates').delete().eq('id', had.id).eq('company_entity_id', CO).select('id'));
    if (!out?.length) throw new Error('Not changed: you cannot change these emails.');
    S.d.emailCopy = (S.d.emailCopy || []).filter((r) => r.id !== had.id);
    S.copyGen = (S.copyGen || 0) + 1;
    setTimeout(copyPreview, 0);
    return `${d.name} is back to SILO's words${pid ? ` for ${p.name}` : ''}.`;
  },
  'copy-test': async () => {
    const d = (S.copyDefs || []).find((x) => x.kind === S.copyEdit);
    if (!d) return null;
    const out = await invoke('affiliate-invite', { action: 'copy_preview', kind: d.kind, program_id: S.programId, draft: copyDraft(d), send: true });
    if (out.email !== 'sent') throw new Error(`The test did not send${out.reason ? `: ${out.reason}` : ''}.`);
    return `Test sent to ${out.to}.`;
  },
  'aff-save': async ({ id }) => {
    const a = S.d.affById[id]; if (!a) return null;
    const canEmail = affEmailEditable(a);
    // An affiliate may have no handle or link at all (imported reps), so
    // nothing here is required but a valid address where one is typed.
    const url = asWebUrl(val('eaUrl'));
    if (url === undefined) throw new Error('The profile URL should be a web address, like instagram.com/name.');
    const row = { display_name: val('eaName') || a.display_name, platform: val('eaPlat') || a.platform || null, handle: val('eaHandle') || null, profile_url: url || null };
    if (canEmail) {
      const email = val('eaEmail').toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('That email address is not valid.');
      row.contact_email = email;
    }
    await updateRows('affiliates', { ...row, changed_by: me.id }, { id });
    S.editAffiliate = null;
    return canEmail && row.contact_email && row.contact_email !== (a.contact_email || '').toLowerCase()
      ? 'Saved. Resend the invite to reach the new address.' : 'Saved.';
  },
  'prospect-save': async ({ id }) => {
    const x = S.d.prospectById[id]; if (!x) return null;
    const row = prospectEditRow({ name: val('epName'), platform: val('epPlat'), handle: val('epHandle'), url: val('epUrl'), email: val('epEmail') }, x);
    await updateRows('affiliate_prospects', { ...row, changed_by: me.id }, { id });
    // A creator who now has an email is reached by email: their waiting
    // message moves from DM to email. Sent ones keep their history.
    const moved = row.contact_email && row.contact_email !== (x.contact_email || '').toLowerCase()
      ? await moveWaitingToEmail({ ...x, ...row }) : 0;
    // Someone invited who has not signed up yet gets their next invite at
    // the corrected address, and their record shows it (Fix email).
    let fixed = false;
    if (row.contact_email && row.contact_email !== (x.contact_email || '').toLowerCase()) {
      const aff = S.d.affiliates.find((a) => a.from_prospect_id === id && !a.terms_accepted_at && a.status === 'invited');
      if (aff) fixed = (await updateRows('affiliates', { contact_email: row.contact_email, changed_by: me.id }, { id: aff.id })).length > 0;
    }
    // A DM already went and nothing is waiting: their next message is an
    // email, written and queued the way any first one is (the same path as
    // "Use email" on a sent DM).
    // Decided from the messages, not from "the email just changed", so a
    // Save pressed again after a failed queue still queues it.
    let queued = false;
    if (row.contact_email && !S.d.affiliates.some((a) => a.from_prospect_id === id)) {
      const ds = (S.d.drafts || []).filter((r) => r.prospect_id === id);
      const sentDm = ds.some((r) => r.state === 'sent' && isDm(r));
      const open = ds.some((r) => ['draft', 'approved'].includes(r.state));
      const emailed = ds.some((r) => !isDm(r));
      if (sentDm && !open && !emailed && (await prospectContact({ ...x, ...row }))?.channel === 'email') {
        // The message is written from the record as it is NOW, with the email.
        S.d.prospectById[id] = { ...x, ...row };
        S.lastDraftQueued = null;
        try { await A['draft-create']({ id }); } catch (e) {
          throw new Error(`Saved, but their email could not be queued (${e.message || e}). Press Save again to queue it.`);
        }
        queued = S.lastDraftQueued ? true : 'held';
      }
    }
    S.editProspect = null;
    if (queued === 'held') return `Saved. Their email to ${row.contact_email} is written but could not be queued to send: approve it on the Message queue.`;
    return `Saved.${fixed ? ' Resend the invite to reach the new address.' : ''}${moved ? ` ${num(moved)} waiting message(s) will now go by email.` : ''}${queued ? ` An email to ${row.contact_email} is queued to send.` : ''}`;
  },
  'prospect-add': async () => {
    // Addresses are tidied the way people type them (instagram.com/name gets
    // https://); "Where you found them" that is not an address ("Instagram",
    // "met at a show") is kept as a note instead of failing the save
    // (Blake 2026-11-18: affiliate_prospects_source_url_check).
    const url = asWebUrl(val('mpUrl')); const handle = val('mpHandle');
    if (url === undefined) throw new Error('The profile URL should be a web address, like instagram.com/name.');
    const source = asWebUrl(val('mpSource'));
    const foundVia = source === undefined ? val('mpSource') : null;
    if (!url && !handle) throw new Error('A handle or a profile URL is needed to tell creators apart.');
    if (val('mpEmail') && !val('mpEmail').includes('@')) throw new Error('That email address is not valid.');
    // Added with an email: approved and invited at once (the invite is emailed).
    const email = val('mpEmail') || null;
    const now = new Date().toISOString();
    const row = must(await db.from('affiliate_prospects').insert({
      company_entity_id: CO, program_id: S.programId, display_name: val('mpName') || handle || url, platform: val('mpPlat'),
      handle: handle || null, profile_url: url || null, contact_email: email,
      source: 'manual', source_url: source || null, evidence: { note: val('mpNote') || null, ...(foundVia ? { found_via: foundVia } : {}), entered_by: me.email || me.id }, created_by: me.id,
      ...(email ? { status: 'approved', reviewed_by: me.id, reviewed_at: now } : {}),
    }).select('id').single());
    if (!email) return 'Prospect added.';
    return `Added. ${await sendInvite(row.id, email, 'mpOut')}`;
  },
  'research-run': async () => {
    const out = await invoke('affiliate-research', { action: 'research', program_id: S.programId, focus: $('rsFocus')?.value || '', count: Number(val('rsCount')) || 25 });
    S.findFocus = '';
    watchResearch(out.run_id);
    return 'Searching. Its progress is shown on the list; it usually takes a few minutes, and new creators appear when it finishes.';
  },
  // The columns the import reads (affiliate-research importRowsToCandidates).
  'import-template': async () => {
    download('affiliate-import-template.csv', toCsv(...IMPORT_TEMPLATE));
    return 'Template downloaded. One creator per row; profile_url is required.';
  },
  'import-run': async () => {
    const file = $('impFile')?.files?.[0];
    if (!file) throw new Error('Choose a CSV file first.');
    if (file.size > 5_000_000) throw new Error('That file is too large. Split it into files under 5 MB.');
    const rows = parseCsv(await file.text());
    if (!rows.length) throw new Error('The file has no rows under its header.');
    const t = { kept: 0, prospects_new: 0, prospects_updated: 0, skipped_minors: 0, skipped_not_profile: 0, suppressed_skipped: 0 };
    const parts = chunk(rows, 200); // each part is one request, well inside the function's time limit
    for (const [i, part] of parts.entries()) {
      if (parts.length > 1) setStatus(`Importing part ${i + 1} of ${parts.length}…`, 'info');
      const o = await invoke('affiliate-research', { action: 'import', program_id: S.programId, rows: part });
      for (const k of Object.keys(t)) t[k] += Number(o[k]) || 0;
    }
    return `Imported ${num(t.kept)} creator(s): ${num(t.prospects_new)} new, ${num(t.prospects_updated)} updated.`
      + `${t.skipped_minors ? ` ${num(t.skipped_minors)} skipped as likely minors.` : ''}`
      + `${t.skipped_not_profile ? ` ${num(t.skipped_not_profile)} had no profile link.` : ''}`
      + `${t.suppressed_skipped ? ` ${num(t.suppressed_skipped)} are on the do-not-contact list.` : ''}`;
  },
  'suppression-add': async () => {
    if (!val('supVal')) throw new Error('Type the address, domain, handle or URL.');
    must(await db.from('affiliate_suppressions').insert({ company_entity_id: CO, kind: val('supKind'), value_normalized: val('supVal'), reason: val('supReason'), source: 'affiliate_studio', created_by: me.id }));
    return 'Added to the do-not-contact list.';
  },
  'suppression-remove': async ({ id }) => { const r = must(await db.from('affiliate_suppressions').delete().eq('id', id).eq('company_entity_id', CO).select('id')); if (!r.length) throw new Error('Only an Affiliate Studio manager can remove an entry.'); return 'Removed.'; },
  'invite-send': async ({ id }) => sendInvite(id),
  'signup-link': async ({ id }) => {
    const out = await invoke('affiliate-invite', { action: 'signup_link', prospect_id: id });
    S.flash = { el: 'signupOut', html: card('Signup link (send it yourself)', `<p>Personal to this person, valid until ${fmtTime(out.expires_at)}. SILO has not sent it. Making a new one cancels this one.</p><div class="bcn-field af-mono af-copy">${esc(out.signup_url)}</div>`) };
    return 'Signup link created.';
  },
  // Reached outside SILO (a DM, a call, their own email): recorded as a sent
  // message so the creator's history and counts include it.
  'prospect-contacted': async ({ id }) => {
    const x = S.d.prospectById[id]; if (!x) return null;
    const at = new Date().toISOString();
    must(await db.from('affiliate_outreach_drafts').insert({
      company_entity_id: CO, program_id: x.program_id, prospect_id: id, channel: x.contact_email ? 'email' : 'dm',
      recipient_email: x.contact_email || null, recipient_handle: x.contact_email ? null : (x.handle || x.profile_url),
      subject: null, body: 'Contacted outside SILO.', created_by: me.id, state: 'sent',
      approved_by: me.id, approved_at: at, sent_marked_by: me.id, sent_marked_at: at, sent_evidence: 'Contacted by hand',
    }));
    return 'Marked contacted.';
  },
  'draft-create': async ({ id }) => {
    // A customer prospect appears on the creators list too, so this path
    // picks its template by source as well -- and its channel by their
    // CURRENT consent: an unsubscribed customer gets a DM, never an email.
    const x = S.d.prospectById[id]; const { tpl, vars } = draftFor(x);
    const path = await prospectContact(x);
    if (!path) throw new Error('No way to reach them: no email they allow, and no account to message.');
    must(await db.from('affiliate_outreach_drafts').insert({
      company_entity_id: CO, program_id: x.program_id, prospect_id: id, channel: path.channel,
      recipient_email: path.email, recipient_handle: path.handle,
      subject: fillTemplate(tpl.subject, vars), body: fillTemplate(tpl.body, vars), created_by: me.id,
    }));
    // Reaching out IS the approval (Blake 2026-12-02): the old "To approve"
    // queue asked for the same yes a second time, on another tab. The row is
    // still written as a draft and then moved, so every database guard and
    // trigger runs exactly as it did when a person pressed Approve -- and a
    // row the database refuses to approve stays a draft, visible on To send
    // with its own line, rather than disappearing with the queue that held it.
    const approved = await approveDrafts(id);
    S.lastDraftQueued = !!approved;
    return approved ? 'Message written and queued to send.' : 'Message written. It could not be queued to send yet; it is on Outreach.';
  },
  'draft-edit': ({ id }) => { S.editDraft = id; render(); },
  'draft-edit-close': () => { S.editDraft = null; render(); },
  'draft-save': async ({ id }) => { await updateRows('affiliate_outreach_drafts', { subject: val('edSubject'), body: $('edBody').value, changed_by: me.id, updated_at: new Date().toISOString() }, { id, state: 'draft' }); S.editDraft = null; return 'Saved.'; },
  'draft-delete': async ({ id }) => { const r = must(await db.from('affiliate_outreach_drafts').delete().eq('id', id).eq('state', 'draft').eq('company_entity_id', CO).select('id')); if (!r.length) throw new Error('Not deleted: only a draft can be deleted, by a manager.'); return 'Deleted.'; },
  'draft-approve': async ({ id }) => { await updateRows('affiliate_outreach_drafts', { state: 'approved', approved_by: me.id, approved_at: new Date().toISOString() }, { id, state: 'draft' }); return 'Queued to send.'; },
  // One tap for a DM (Blake 2026-12-02: the DM path is manual and marking it
  // sent is a chore). It copies the message, opens their account, and records
  // the send -- the three presses that used to be Copy, Open and Mark as
  // sent. It only claims what it did: if the clipboard refuses, the text is
  // shown instead and nothing is marked, and a tap that was a mistake is
  // undone from the row for a minute afterwards.
  // The email twin of 'dm-send-open'. It mints this person's personal signup
  // link, puts it where {signup_link} is, copies subject and body, and marks
  // the row sent -- so the by-hand email route stops being the one that
  // pastes a placeholder. Nothing is marked if the clipboard refuses.
  'draft-copy-send': async ({ id }) => {
    const x = S.d.drafts.find((r) => r.id === id);
    if (!x) throw new Error('That message is no longer waiting.');
    if (!x.recipient_email) throw new Error('No email address on this one.');
    const again = !!x.token_id;
    const out = await invoke('affiliate-invite', { action: 'signup_link', prospect_id: x.prospect_id });
    // A message somebody edited may have lost {signup_link}; the link then
    // goes at the end rather than nowhere, which is what the AI route
    // (silo_api_claim_outreach) does with the same case.
    const body = String(x.body || '').includes('{signup_link}')
      ? fillTemplate(x.body, { signup_link: out.signup_url })
      : `${String(x.body || '').trimEnd()}\n\n${out.signup_url}`;
    const text = `${x.subject ? `${x.subject}\n\n` : ''}${body}`;
    // Nothing is marked when the clipboard refuses, and the text is shown so
    // the link in it can still be taken by hand. The row keeps a way back
    // either way: it now carries a minted link, so it offers a replacement.
    try { await navigator.clipboard.writeText(text); } catch {
      await reload();
      setStatus(`The clipboard refused. Copy this by hand, or press Copy a new link on the row:\n\n${text}`, 'info');
      return null;
    }
    const n = await markSentByHand([id]);
    const was = again ? ' The link minted before this one stopped working.' : '';
    if (!n) return `Copied with their sign-up link.${was} It could not be marked sent; mark it from the row.`;
    return `Copied with their sign-up link, and marked sent. It works until ${fmtTime(out.expires_at)}.${was} Undo is on the row.`;
  },
  // SILO sends it from the person's own mailbox: a card, then the run, both as
  // this person. An email that left cannot be called back, so it has no Undo.
  // Connect (or sign in again to) the mailbox outreach is sent from, right
  // here; the vendor sends the person back to Studio.
  'mail-connect': async ({ slug, conn }) => {
    await startMailSignIn(conn ? { connection_id: conn } : { slug });
    return null;
  },
  'lane-send': async ({ id, via, conn }) => {
    const x = S.d.drafts.find((r) => r.id === id);
    if (!x) throw new Error('That message is no longer waiting.');
    const card = await invoke('silo-action-run', { mode: 'draft', capability: 'send_affiliate_outreach', target: id, inputs: conn ? { connection_id: conn } : (via ? { connection: via } : {}) });
    if (!card?.action?.id) throw new Error(card?.message || 'SILO could not prepare that send. Nothing was sent.');
    const out = await invoke('silo-action-run', { action_id: card.action.id });
    if (out?.status !== 'done') throw new Error(out?.message || 'SILO could not confirm that send. Check your sent mail before trying again.');
    S.justSent[id] = { at: Date.now(), was: null, via: out.via || card.action.via || 'your mailbox' };
    return `Sent from ${S.justSent[id].via} to ${x.recipient_email}.`;
  },
  // They replied to the DM with an address: it goes on the person, their
  // waiting message becomes an email, and the same card now sends it.
  'lane-add-email': async ({ id, input }) => {
    const x = S.d.drafts.find((r) => r.id === id);
    if (!x) throw new Error('That message is no longer waiting.');
    const email = String(val(input === 'personEmail' ? 'personEmail' : 'laneEmail') || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('That email address is not valid.');
    const pr = S.d.prospectById[x.prospect_id];
    if (!pr) throw new Error('Their record is not in this program.');
    if (!(await updateRows('affiliate_prospects', { contact_email: email, changed_by: me.id }, { id: pr.id })).length) {
      throw new Error('Their email could not be saved.');
    }
    S.laneEmailDraft = null;
    const withEmail = { ...pr, contact_email: email };
    S.d.prospectById[pr.id] = withEmail;
    // A waiting DM becomes the email; one already sent stays as history and
    // their reply gets a NEW email message, written the way any first one is.
    if (x.state !== 'sent') {
      const moved = await moveWaitingToEmail(withEmail);
      S.laneAt = id;
      return moved ? `Saved. Their message now goes to ${email}.` : 'Saved. They unsubscribed from email, so their message stays a DM.';
    }
    if ((await prospectContact(withEmail))?.channel !== 'email') return 'Saved. They unsubscribed from email, so SILO will not email them.';
    S.lastDraftQueued = null;
    await A['draft-create']({ id: pr.id });
    S.laneFocusProspect = pr.id;
    // The database may refuse to queue it (the do-not-contact list, say):
    // the address is kept, and the page says the email is NOT ready.
    if (!S.lastDraftQueued) return `Saved ${email}, but their email could not be queued to send: they may be on the do-not-contact list. It is on Outreach, not sent.`;
    return `Saved. Their email to ${email} is next in the line.`;
  },
  'dm-send-open': async ({ id }) => {
    const x = S.d.drafts.find((r) => r.id === id);
    if (!x) throw new Error('That message is no longer waiting.');
    const t = dmText(x);
    try { await navigator.clipboard.writeText(t); } catch { setStatus(t, 'info'); return null; }
    const pr = S.d.prospectById[x.prospect_id] || {};
    const url = pr.profile_url || pr.evidence?.social?.profile_url || '';
    if (url) window.open(url, '_blank', 'noopener');
    const n = await markSentByHand([id]);
    if (!n) return 'Copied, but it could not be marked sent. Mark it from the row.';
    return url ? 'Copied, their account is open, and marked sent. Undo is on the row.' : 'Copied and marked sent. They have no account link on file. Undo is on the row.';
  },
  // Puts a row back where it was. The send stamps are cleared, so the record
  // does not keep a send that did not happen.
  'draft-sent-undo': async ({ id }) => {
    const was = S.justSent?.[id]?.was;
    if (!was) throw new Error('That one can no longer be undone here.');
    await updateRows('affiliate_outreach_drafts', { state: was, sent_marked_by: null, sent_marked_at: null, sent_evidence: null }, { id, state: 'sent' });
    delete S.justSent[id];
    return 'Put back.';
  },
  // Not now, but not never: the person goes to the back of the line for this
  // session only. Nothing is written, so a refresh brings them back.
  'lane-skip': ({ k }) => {
    (S.laneSkip ||= new Set()).add(k);
    S.laneAt = null;
    keepFields('outreachBody', render);
    return null;
  },
  // "Not a fit" on a message card: the person is archived and the message is
  // closed with why, so neither comes back into the line. It is not the
  // do-not-contact list -- that is 'Asked to stop', on Records.
  'lane-not-fit': async ({ id }) => {
    const x = S.d.drafts.find((r) => r.id === id);
    if (!x) throw new Error('That message is no longer waiting.');
    // The person first: if that write fails nothing has changed and the card
    // stays, so the press can simply be repeated. Closing the message first
    // would take the card away and leave the person active.
    if (x.prospect_id) await A['prospect-status']({ id: x.prospect_id, s: 'rejected' });
    try {
      await updateRows('affiliate_outreach_drafts', { state: 'declined', outcome_note: 'not a fit' }, { id });
    } catch {
      throw new Error('They are archived, but their message did not close. Press Not a fit again.');
    }
    S.laneAt = null;
    return 'Closed, and they are out of the line.';
  },
  'send-filter': ({ k }) => { S.sendFilter = ['email', 'dm'].includes(k) ? k : 'all'; keepFields('outreachBody', render); return null; },
  // Opening the menu re-renders the page, so what is typed in the template is
  // buffered first -- the same stance the chips take. Without it, opening the
  // menu to reach the Queue would wipe an unsaved template.
  'comms-more': () => {
    if ($('tplBody')) S.tplDraft = { subject: val('tplSubject'), body: $('tplBody').value };
    if ($('custTplBody')) S.custTplDraft = { subject: val('custTplSubject'), body: $('custTplBody').value };
    S.commsMore = true;
    render();
    return null;
  },
  'money-more': () => { S.moneyMore = true; render(); return null; },
  // Which slice of the one payout list is on: owed, in flight, paid, or all.
  'money-view': ({ k }) => { S.moneyView = k; renderPayoutsTab({ quiet: true }); return null; },
  'order-lookup-open': () => { S.orderLookup = true; render(); return null; },
  'pp-connect-open': () => { S.moneyMore = false; S.ppConnect = true; render(); return null; },
  // "I already sent this one myself." A message sent by hand outside SILO is
  // the ordinary case, so it is marked in one press from wherever the draft
  // sits -- approval and the send recorded together, because they happened
  // together. One row at a time: the evidence line names the channel, and a
  // row the database refuses leaves the others alone.
  'draft-sent-now': async ({ id }) => `${num(await markSentByHand([id]))} marked as sent.`,
  'q-msg-sent': async () => {
    const ids = picked('msgs');
    if (!ids.length) return 'Tick at least one.';
    const n = await markSentByHand(ids);
    qsel('msgs').clear();
    return `${num(n)} marked as sent.`;
  },
  'draft-optout': async ({ id }) => {
    const x = S.d.drafts.find((r) => r.id === id);
    await A['prospect-suppress']({ id: x.prospect_id });
    await updateRows('affiliate_outreach_drafts', { state: 'declined', outcome_note: 'asked not to be contacted' }, { id });
    return 'Recorded, and added to the do-not-contact list.';
  },
  // Approve the ticked messages and download them as a CSV in one press
  // (Blake 2026-11-19: "need csv email export from queue").
  'q-msg-export': async () => {
    const ids = picked('msgs'); if (!ids.length) return 'Tick at least one.';
    const email = ids.filter((id) => { const x = S.d.drafts.find((r) => r.id === id); return x && !isDm(x); });
    if (!email.length) return 'None of those has an email address: send them by DM.';
    // Only the rows this update really approved are exported: one another
    // person deleted or sent meanwhile is left out, and one the database
    // refuses to approve (the recipient asked not to be contacted) is named
    // rather than failing the whole press.
    const rows = email.map((id) => S.d.drafts.find((r) => r.id === id)).filter(Boolean);
    const { moved, refused } = await moveDrafts(rows.filter((x) => x.state === 'draft'), { state: 'approved', approved_by: me.id, approved_at: new Date().toISOString() }, 'draft');
    // One already queued to send is ready as it is.
    const done = [...rows.filter((x) => x.state === 'approved'), ...moved].map((r) => r.id);
    for (const x of S.d.drafts) if (done.includes(x.id)) x.state = 'approved';
    qsel('msgs').clear();
    const m = done.length ? await A['outreach-export']({ only: done }) : 'Nothing was exported.';
    const gone = email.length - done.length - refused.length;
    return `${m}${gone > 0 ? ` ${num(gone)} were no longer drafts and were left out.` : ''}${refused.length ? ` ${num(refused.length)} could not be approved: ${refused[0].why}` : ''}${email.length < ids.length ? ` ${num(ids.length - email.length)} with no email stay for DM.` : ''}`;
  },
  'outreach-export': async ({ only } = {}) => {
    const picks = S.d.drafts.filter((x) => x.state === 'approved' && !isDm(x) && (only ? only.includes(x.id) : inLens(x))).slice(0, 200);
    if (!picks.length) return 'Nothing to export: messages with no email are sent by DM.';
    // A batch and its file belong to one program, so a mixed pick makes one
    // of each per program.
    const now = new Date().toISOString();
    const pgs = [...new Set(picks.map((x) => x.program_id))];
    const refused = []; let n = 0; let missing = 0; let files = 0;
    // The drafts MOVE FIRST, and only the ones that moved are exported. The
    // database is what knows who may be contacted -- it refuses to export a
    // message to anyone added to the do-not-contact list since approval -- so
    // reading the list here would be a second, staler copy of that rule.
    // Doing it the other way round cost three things at once (review
    // 2026-11-23): a suppressed person's address went into the file, the one
    // refused row failed the whole batch's update, and the drafts stayed
    // 'approved' so the next export minted new signup links, killing the
    // links in the file someone may already have sent.
    // The page's own copy of the rows is left alone: the database decided,
    // and the reload after the action is what the screen follows.
    for (const pg of pgs) {
      const batch = must(await db.from('affiliate_outreach_batches').insert({ company_entity_id: CO, program_id: pg, channel: 'email', row_count: 0, exported_at: now, exported_by: me.id, created_by: me.id }).select('id').single());
      const out = await moveDrafts(picks.filter((x) => x.program_id === pg), { state: 'exported', batch_id: batch.id, exported_at: now }, 'approved');
      refused.push(...out.refused);
      if (!out.moved.length) {
        await db.from('affiliate_outreach_batches').delete().eq('id', batch.id).eq('company_entity_id', CO);
        continue;
      }
      missing += await deliverBatch(batch.id, out.moved, now, pg);
      n += out.moved.length; files += 1;
    }
    const left = refused.length ? ` ${num(refused.length)} left out: ${refused[0].why}` : '';
    if (!n) return `Nothing was exported.${left}`;
    return `Exported ${n}${files > 1 ? ` in ${num(files)} files, one per program` : ''}.${left} ${missing ? `${missing} have no personal link; the file says why.` : ''} Send them, then mark each one sent.`;
  },
  // A batch the browser claimed but never delivered -- the tab was closed or
  // refreshed between the claim and the download -- is finished from Records.
  // The rows are already this batch's, so nothing else is claimed and no
  // other batch's links are touched; it is the only way back to a file for
  // messages that are already marked exported (review of #1357).
  'batch-finish': async ({ id }) => {
    const b = (S.d.batches || []).find((x) => x.id === id);
    const rows = S.d.drafts.filter((x) => x.batch_id === id && x.state === 'exported');
    if (!rows.length) return 'Nothing is waiting in that batch.';
    const missing = await deliverBatch(id, rows, b?.exported_at || new Date().toISOString(), b?.program_id || rows[0].program_id);
    return `Downloaded ${rows.length}.${missing ? ` ${missing} have no personal link; the file says why.` : ''} Send them, then mark each one sent.`;
  },
  // View as rep (Blake 2026-11-24): their own portal, read-only, in a new
  // tab. A one-hour preview link made for this press: the raw link is made
  // here and only its hash is stored, it never replaces or resets the rep's
  // own links, and the server refuses every change it asks for. The tab is
  // opened inside the click, before anything is awaited, so the browser does
  // not block it as a pop-up.
  'view-as-rep': async ({ id }) => {
    const w = window.open('', '_blank');
    try {
      const raw = previewToken();
      must(await db.rpc('affiliate_issue_preview_token', { p_affiliate_id: id, p_token_hash: await sha256Hex(raw) }));
      const url = new URL('portal.html', location.href);
      url.searchParams.set('view', 'rep');
      url.searchParams.set('t', raw);
      if (!w) { setStatus('Your browser blocked the new tab. Allow pop-ups for SILO and press View as rep again.', 'neg'); return null; }
      w.opener = null;
      w.location.replace(url.toString());
      setStatus('Opened their portal in a new tab. Read-only, for one hour.', 'pos', 5000);
      return null;
    } catch (e) { w?.close(); throw e; }
  },
  'portal-link': async ({ id }) => {
    const out = await invoke('affiliate-invite', { action: 'portal_link', affiliate_id: id, email: true });
    // A link that went to the rep's own inbox is theirs alone: it is never
    // shown here, and it is the only kind that lets a rep who works with
    // several brands move between them. A link we hand you instead opens this
    // brand only, so send it yourself and tell them it is personal.
    S.flash = { el: 'affOut', html: card('Portal link', out.email === 'sent'
      ? `<p>Emailed to the affiliate. Valid until ${fmtTime(out.expires_at)}.</p>`
      : `<p>Not emailed (${esc(out.reason || out.email)}). Send this to them yourself; it opens ${esc(co?.title || 'this brand')} only. Valid until ${fmtTime(out.expires_at)}.</p><div class="bcn-field af-mono af-copy">${esc(out.portal_url || '')}</div>`) };
    return out.email === 'sent' ? 'Portal link emailed.' : 'Portal link created.';
  },
  'aff-pick': ({ id }) => { if (S.affSel.has(id)) S.affSel.delete(id); else S.affSel.add(id); render(); return null; },
  'aff-select-none': () => { S.affSel.clear(); render(); return null; },
  // ── Email current affiliates ──
  'am-pick': ({ id }) => { if (S.amSel.has(id)) S.amSel.delete(id); else S.amSel.add(id); render(); return null; },
  'am-pick-none': () => { S.amSel.clear(); render(); return null; },
  // Active only: a paused affiliate's code does not work, so they are not
  // ticked for them (Blake 2026-12-14), though they can be ticked by hand.
  'am-pick-active': () => {
    // Somebody active in two programs is ticked once: one message, one email.
    const have = new Set(amPeople().filter((a) => S.amSel.has(a.id)).map((a) => amAddress(a).email).filter(Boolean));
    for (const a of amPeople()) {
      if (a.status !== 'active' || S.amSel.has(a.id)) continue;
      const to = amAddress(a).email;
      if (to && have.has(to)) continue;
      if (to) have.add(to);
      S.amSel.add(a.id);
    }
    render(); return null;
  },
  'am-compose': () => { S.amCompose = true; S.amDraft = S.amDraft || { subject: '', body: '' }; render(); $('amSubject')?.focus(); return null; },
  'am-cancel': () => { S.amCompose = false; S.amDraft = null; render(); return null; },
  'am-field': ({ k }) => {
    const el = $('amBody');
    const at = el ? el.selectionStart ?? el.value.length : 0;
    const body = (S.amDraft?.body ?? '');
    S.amDraft = { ...(S.amDraft || { subject: '' }), body: `${body.slice(0, at)}${k}${body.slice(at)}` };
    render();
    return null;
  },
  'am-tpl-save': async () => {
    const dr = S.amDraft || {};
    if (!String(dr.subject || '').trim() || !String(dr.body || '').trim()) throw new Error('Write a subject and a message first.');
    // Kept for each program it was written to.
    const pgs = [...new Set((S.d.affiliates || []).filter((a) => S.amSel?.has(a.id)).map((a) => a.program_id))];
    if (!pgs.length && prog()) pgs.push(prog().id);
    if (!pgs.length) throw new Error('Pick a program first.');
    const saved = pgs.map((pg) => ({ company_entity_id: CO, program_id: pg, subject: dr.subject.trim(), body: dr.body, created_by: me.id }));
    must(await db.from('affiliate_message_templates').insert(saved));
    S.d.affTemplates = [...saved.map((x) => ({ ...x, id: `new-${x.program_id}` })), ...(S.d.affTemplates || [])];
    setStatus('Saved. It is under Saved messages next time.', 'pos', 4000);
    render();
    return null;
  },
  'am-send': async () => {
    const dr = S.amDraft || {};
    const plan = amPlan([...(S.amSel || [])], dr.subject || '', dr.body || '');
    if (!plan.go.length) throw new Error('Nobody selected can be emailed.');
    if (plan.go.length > AM_CAP) throw new Error(`One send reaches at most ${num(AM_CAP)} people.`);
    if (!canMail(S.sender)) throw new Error('Connect your mailbox first.');
    // Rows already waiting are sent or discarded first: a second press must
    // never queue the same people twice.
    const waiting = (S.d.affMessages || []).filter((m) => m.state === 'queued' && m.created_by === me.id && inLens(m)).length;
    if (waiting) throw new Error(`${num(waiting)} from an earlier send are still waiting: send or discard them first.`);
    const conn = amFrom();
    const group = amUuid();
    const rows = plan.go.map(({ a, to, subject, body }) => ({
      id: amUuid(), company_entity_id: CO, program_id: a.program_id, affiliate_id: a.id, send_group: group,
      recipient_email: to, subject, body, created_by: me.id,
    }));
    // Queued first, all of them: a closed tab then leaves Send the rest.
    // A batch that fails takes the batches before it back out, so nothing
    // of this press is left queued and a retry starts clean. If even that
    // fails, the reload after the error shows them as Send the rest.
    try {
      for (let i = 0; i < rows.length; i += 200) must(await db.from('affiliate_messages').insert(rows.slice(i, i + 200)));
    } catch (e) {
      try { must(await db.from('affiliate_messages').delete().eq('send_group', group).eq('state', 'queued').eq('company_entity_id', CO)); } catch { /* shown as Send the rest */ }
      throw e;
    }
    S.amCompose = false; S.amDraft = null; S.amSel.clear();
    return amRunQueue(rows.map((r) => r.id), conn);
  },
  'am-rest': async () => {
    const ids = (S.d.affMessages || []).filter((m) => m.state === 'queued' && m.created_by === me.id && inLens(m)).map((m) => m.id).reverse();
    if (!ids.length) return 'Nothing is waiting.';
    if (!canMail(S.sender)) throw new Error('Connect your mailbox first.');
    const many = (S.sender?.senders || []).length > 1;
    const conn = many ? val('amRestFrom') : amFrom();
    if (many && !conn) throw new Error('Choose which mailbox the rest go from.');
    return amRunQueue(ids, conn);
  },
  'am-stop': () => { if (S.amRun) S.amRun.stop = true; return null; },
  'am-discard': async () => {
    const ids = (S.d.affMessages || []).filter((m) => m.state === 'queued' && m.created_by === me.id && inLens(m)).map((m) => m.id);
    for (let i = 0; i < ids.length; i += 200) must(await db.from('affiliate_messages').delete().in('id', ids.slice(i, i + 200)).eq('company_entity_id', CO));
    return `Discarded ${num(ids.length)}. Nothing was sent to them.`;
  },
  // From People: the picked affiliates, on Outreach, with the message open.
  // Any mix of programs: each email carries its own person's code and link.
  'aff-email': async () => {
    const picked = (S.d.affiliates || []).filter((a) => S.affSel.has(a.id) && a.status !== 'terminated');
    if (!picked.length) throw new Error('Pick the affiliates to email first.');
    S.amSel = new Set(picked.map((a) => a.id));
    S.amCompose = true; S.amDraft = S.amDraft || { subject: '', body: '' };
    S.commsTab = 'affiliates';
    await goTab('comms');
    render();
    workflowFocusTab('comms');
    return null;
  },
  'aff-select-all': () => {
    const ids = S.affViewIds || [];
    if (ids.every((x) => S.affSel.has(x))) S.affSel.clear(); else for (const x of ids) S.affSel.add(x);
    render(); return null;
  },
  // Pause or resume everyone ticked, in one press (Blake 2026-12-02). The
  // affiliates MOVE FIRST, in one statement, and only then is Shopify told --
  // the same order as ending one, and for the same reason: a store that
  // cannot be reached leaves SILO right and the codes owed, and the button is
  // still there to press again. Someone already in the state asked for is
  // left out rather than written over, so the count says what really moved.
  'aff-bulk-status': async ({ s }) => {
    const from = s === 'paused' ? 'active' : 'paused';
    const ids = (S.d.affiliates || []).filter((a) => S.affSel.has(a.id) && a.status === from).map((a) => a.id);
    if (!ids.length) return `Nobody ticked is ${from}.`;
    await updateRows('affiliates', { status: s, changed_by: me.id }, { id: ids });
    S.affSel.clear();
    return affiliateCodesFollow(ids, s);
  },
  // ── Rep import ─────────────────────────────────────────────────────────
  'rep-import-open': () => {
    S.imp = { step: 'list', program: S.programId, grid: [IMP_BLANK(), IMP_BLANK(), IMP_BLANK()], hist: {} };
    S.moreAffiliate = null;
    render();
    return null;
  },
  'rep-import-addrow': () => {
    const grid = impReadGrid();
    if (grid.length >= IMP_MAX) throw new Error(`${IMP_MAX} rows is the most in one go.`);
    S.imp = { ...S.imp, grid: [...grid, IMP_BLANK()], gridSeq: (S.imp.gridSeq || 0) + 1 };
    render();
    return null;
  },
  'rep-import-droprow': ({ i }) => {
    const grid = impReadGrid().filter((_, n) => n !== Number(i));
    S.imp = { ...S.imp, grid: grid.length ? grid : [IMP_BLANK()], gridSeq: (S.imp.gridSeq || 0) + 1 };
    render();
    return null;
  },
  'rep-import-template': () => {
    download('affiliate-rep-import-template.csv', toCsv(...REP_IMPORT_TEMPLATE));
    return null;
  },
  'rep-import-back': () => {
    S.imp = { ...(S.imp || {}), step: 'list', rows: null, store: null };
    render();
    return null;
  },
  'rep-import-preview': async () => {
    const imp = S.imp || {};
    const program = impProgram();
    const grid = impReadGrid().filter(impFilled);
    if (!grid.length) throw new Error('Fill in a rep first.');
    if (grid.length > IMP_MAX) throw new Error(`${num(grid.length)} reps at once is too many. Do up to ${IMP_MAX} at a time.`);
    const rows = grid.map((r) => ({ name: r.name, email: r.email, code: r.code, commission_percent: r.pct || null }));
    const out = await impSend('preview', program, rows);
    S.imp = { ...S.imp, step: 'preview', seq: (imp.seq || 0) + 1, program, rows: out.rows, store: out.store, startsOn: out.startsOn, hist: {} };
    render();
    if (out.error) setStatus(out.error, 'neg');
    // What each code has already taken, so a brand sees the history it is NOT
    // paying for. Separate from the preview on purpose: it is information,
    // and a slow or missing answer must not stop the import.
    await impHistory();
    return null;
  },
  'rep-import-commit': async () => {
    const imp = S.imp || {};
    if (!imp.rows?.length) throw new Error('Nothing to import.');
    const out = await impSend('commit', imp.program || S.programId, impRowsFor(imp.rows));
    S.imp = { ...imp, step: 'done', seq: (imp.seq || 0) + 1, rows: out.rows, store: out.store, startsOn: out.startsOn };
    if (out.error) { render(); setStatus(out.error, 'neg'); return null; }
    const wrote = out.rows.filter((r) => r.wrote && r.wrote !== 'nothing').length;
    const failed = out.rows.filter((r) => r.plan === 'failed' || r.code_wrote === 'failed').length;
    const live = out.rows.filter((r) => r.code_live === 'live').length;
    return `${num(wrote)} imported${live ? `, ${num(live)} new code${live === 1 ? '' : 's'} live in Shopify` : ''}${failed ? `, ${num(failed)} with a problem` : ''}. No invites sent yet.`;
  },
  // Their invite, through the one path every other invite takes: the prospect
  // row the import made, so suppression, the log and the resend button all
  // behave exactly as they do for a person added by hand.
  'rep-import-invite': async () => {
    const rows = (S.imp?.rows || []).filter((r) => r.prospect_id && r.wrote && r.wrote !== 'nothing');
    if (!rows.length) throw new Error('Nobody to invite.');
    let sent = 0; const unsent = [];
    for (const r of rows) {
      try {
        const out = await invoke('affiliate-invite', { action: 'signup_link', prospect_id: r.prospect_id, email: true });
        if (out.emailed) sent += 1; else unsent.push(`${r.email}: ${out.reason || out.email || 'not sent'}`);
      } catch (e) { unsent.push(`${r.email}: ${friendly(e)}`); }
    }
    S.imp = null;
    return `${num(sent)} invite${sent === 1 ? '' : 's'} sent${unsent.length ? `. Not sent: ${unsent.slice(0, 3).join('; ')}${unsent.length > 3 ? ` and ${num(unsent.length - 3)} more` : ''}` : '.'}`;
  },
  // Scheduling, for one row or for the selection. Nothing is switched now:
  // the two dates are saved, and then written into Shopify as the code's own
  // window, which is what makes the day exact (armSchedules). Opening it from the More menu replaces that menu.
  'aff-schedule': ({ id }) => {
    const ids = id ? [id] : (S.d.affiliates || []).filter((a) => S.affSel.has(a.id) && ['active', 'paused'].includes(a.status)).map((a) => a.id);
    if (!ids.length) throw new Error('Tick somebody who is active or paused.');
    S.affSched = { ids };
    S.moreAffiliate = null;
    render();
    return null;
  },
  'aff-schedule-save': async () => {
    const ids = S.affSched?.ids || [];
    if (!ids.length) throw new Error('Nobody is selected.');
    const pause = val('schedPause') || null;
    const resume = val('schedResume') || null;
    const t = today();
    // A day already gone would fire on the very next run, which is not what
    // anyone picking a date means. The database refuses a backwards window
    // too; this says it in words first.
    if (pause && pause < t) throw new Error('Pick today or a later day to pause on.');
    if (resume && resume < t) throw new Error('Pick today or a later day to resume on.');
    if (pause && resume && resume <= pause) throw new Error('The resume day has to be after the pause day.');
    // What is armed in the store right now, before anything is written: a
    // change the store will not take has to be able to go back (saveSchedule).
    const prev = schedNow(ids);
    S.affSched = null;
    S.affSel.clear();
    // The days are saved; now the store, so the day itself is exact. Emptying
    // both boxes is how a schedule is cancelled, and that has to reach Shopify
    // too -- a pause already written there would otherwise still happen.
    const armed = await saveSchedule(ids, { pause_on: pause, resume_on: resume }, prev);
    const who = ids.length === 1 ? 'Scheduled' : `Scheduled for ${num(ids.length)} affiliates`;
    if (!pause && !resume) return `${ids.length === 1 ? 'Schedule' : `Schedule for ${num(ids.length)} affiliates`} cancelled.${armed ? ` ${armed}` : ''}`;
    return `${who}: ${[pause ? `pause ${fmtDate(pause)}` : '', resume ? `resume ${fmtDate(resume)}` : ''].filter(Boolean).join(', ')}.${armed ? ` ${armed}` : ''}`;
  },
  'aff-schedule-clear': async () => {
    const ids = S.affSched?.ids || [];
    if (!ids.length) throw new Error('Nobody is selected.');
    const prev = schedNow(ids);
    S.affSched = null;
    S.affSel.clear();
    const armed = await saveSchedule(ids, { pause_on: null, resume_on: null }, prev);
    const said = ids.length === 1 ? 'Schedule cancelled.' : `Schedule cancelled for ${num(ids.length)} affiliates.`;
    return armed ? `${said} ${armed}` : said;
  },
  'affiliate-status': async ({ id, s }) => {
    if (s === 'terminated') {
      // Ending someone ends their codes, here and at checkout. Pausing does
      // not: a paused affiliate comes back with the same code.
      //
      // The CODES go first, and nothing here is swallowed (review
      // 2026-11-23). Marking the affiliate ended first and then failing to
      // read or retire their codes said "Affiliate ended" while the code was
      // still live at checkout -- and the End button was gone, so the only
      // way back was retiring each code by hand. Now a failure leaves the
      // affiliate exactly as they were, with the button still there to press
      // again. Shopify is last because it reports rather than throws: a code
      // retired in SILO stops earning even if the store still has to be told.
      const codes = must(await db.from('affiliate_codes').select('id, status, source, shopify_discount_id, shopify_ended_at').eq('company_entity_id', CO).eq('affiliate_id', id));
      const live = codes.filter((c) => c.status === 'active' || c.status === 'pending');
      if (live.length) await updateRows('affiliate_codes', { status: 'retired', changed_by: me.id }, { id: live.map((c) => c.id) });
      await updateRows('affiliates', { status: s, changed_by: me.id }, { id });
      // Everything the store still has to be told about, which is not only
      // what this press retired: an attempt that retired the codes and then
      // failed on the affiliate left them retired, and a second press would
      // otherwise find nothing live and report an ending Shopify never heard
      // of (review of #1357). A code already retired counts only where there
      // is something to turn off -- SILO's own code carries its discount id,
      // and a code made by hand is reported as yours to turn off -- so one
      // that was only ever waiting to be made is left out.
      const owed = codes.filter((c) => !c.shopify_ended_at
        && (c.status === 'active' || (c.status === 'retired' && (c.shopify_discount_id || c.source === 'manual'))));
      if (!live.length && !owed.length) return 'Affiliate ended.';
      const ended = await endInShopify(owed.map((c) => c.id));
      return `Affiliate ended${live.length ? ` and ${num(live.length)} code(s) retired` : ''}. ${ended}`.trim();
    }
    await updateRows('affiliates', { status: s, changed_by: me.id }, { id });
    return `${await affiliateCodesFollow([id], s)}`.trim() || `Affiliate ${s}.`;
  },
  'code-add': async () => {
    if (!val('cAff') || !val('cCode')) throw new Error('Pick an affiliate and type the code.');
    const ai = val('cHow') === 'ai';
    const pct = Number(val('cPct'));
    if (ai && !(pct > 0 && pct <= 100)) throw new Error('Type the percent off your AI should give, from 1 to 100.');
    const aff = val('cAff'); const starts = val('cStart') || today();
    const added = must(await db.from('affiliate_codes').insert({ company_entity_id: CO, program_id: S.programId, affiliate_id: aff, code: val('cCode'), starts_on: starts, ends_on: val('cEnd') || null, created_by: me.id,
      ...(ai ? { status: 'pending', discount_percent: pct } : {}) }).select('id'));
    if (ai) { S.affTool = null; return makeInShopify((added || []).map((r) => r.id)); }
    // A code made by hand is live now (or on its start day): tell the rep.
    const live = starts <= today() && S.d.affiliates.find((a) => a.id === aff)?.status === 'active';
    S.affTool = null;
    return `Code added. Orders using it are credited overnight.${live ? await tellCodes(aff) : ''}`;
  },
  'feed-add': async ({ kind, src, p, to }) => {
    const x = JSON.parse(p || '{}');
    const pgs = String(to || '').split(',').filter((id) => S.programs.some((y) => y.id === id));
    if (!pgs.length) throw new Error('Tick at least one program.');
    // An ad's picture is private to the company; sharing copies exactly that
    // file to the public feed bucket, at the same path, so affiliates see it.
    if (x.image_path) x.image_url = await publishAdImage(x.image_path);
    await addToFeed(pgs.map((pg) => ({ company_entity_id: CO, program_id: pg, kind, source_id: String(src),
      title: String(x.title || '').slice(0, 200), note: x.note || null, image_url: x.image_url || null, product_path: x.product_path || null, event_on: x.event_on || null })));
    // A launch carries what it asks affiliates to push. Best effort: the
    // launch is shared either way, and a product list can be attached later
    // by sharing it again.
    if (kind === 'launch') await shareLaunchProducts(String(src), pgs);
    if (S.shareTicks) delete S.shareTicks[shareKey(kind, src)];
    return S.programs.length > 1 ? `${x.title || 'It'} shared with ${pgs.map(progName).join(', ')}.` : 'Shared. It shows in your affiliates\' portal now.';
  },
  'share-tick': ({ k, to }) => {
    const t = ((S.shareTicks ||= {})[k] ||= new Set(shareDefault()));
    if (t.has(to)) t.delete(to); else t.add(to);
    keepFields('shareBody', render); return null;
  },
  // One program's chip on something already shared: stop it there, or put the
  // same thing, as it was shared, in that program too.
  'feed-toggle': async ({ from, to }) => {
    const f = (S.d.feed || []).find((x) => x.id === from);
    if (!f) throw new Error('That is no longer shared. Reload the page.');
    const row = sharedRowsOf(f.kind, f.source_id).find((x) => x.program_id === to);
    if (row) { await stopSharing([row.id]); return `${f.title} is no longer shared with ${progName(to)}.`; }
    const copy = (x) => ({ company_entity_id: CO, program_id: to, kind: x.kind, source_id: x.source_id, title: x.title,
      note: x.note || null, image_url: x.image_url || null, product_path: x.product_path || null, event_on: x.event_on || null });
    await addToFeed([copy(f), ...(f.kind !== 'launch' ? [] : S.d.feed.filter((x) => x.program_id === f.program_id && x.parent_source_id && String(x.parent_source_id) === String(f.source_id))
      .map((x) => ({ ...copy(x), parent_source_id: x.parent_source_id })))]);
    return `${f.title} shared with ${progName(to)}.`;
  },
  'share-open': async ({ k }) => { S.shareTab = k; S.contentFilter = 'new'; S.shareAll = false; await goTab('share'); render(); window.scrollTo({ top: 0 }); return null; },
  'feed-who': ({ id }) => { S.feedWho = id; renderDialog(); return null; },
  // Nobody ticked is not an empty audience, it is no audience: the share goes
  // back to the whole program. So the rows are replaced, never merged.
  // One call, one transaction, with the share locked. Emptying the audience
  // and filling it again in two steps would leave the share open to the whole
  // program in between -- and open for good if the second step never landed,
  // because no audience rows means everyone (review of #1350).
  'feed-who-save': async ({ id }) => {
    // p_scope is literally the boxes the dialog drew. Anyone it never showed
    // -- a creator past a truncated page, or one who has left the program and
    // is still a named recipient -- keeps their row instead of being dropped
    // by a list that did not include them (review cycle 2 of #1350).
    const boxes = [...document.querySelectorAll('#afDialogBody .af-who')];
    const items = [...new Set(boxes.map((x) => x.dataset.item))];
    // Each program's list is its own save; one nobody touched is left alone.
    // The rows are the boxes' own, never the row the dialog was opened from:
    // that program may have nobody to list.
    const todo = items.length > 1 ? items.filter((it) => boxes.some((x) => x.dataset.item === it && x.checked !== x.defaultChecked)) : items;
    if (!todo.length) { S.feedWho = null; return 'Nothing changed.'; }
    const said = [];
    for (const it of todo) {
      const mine = boxes.filter((x) => x.dataset.item === it);
      const want = mine.filter((x) => x.checked).map((x) => x.value);
      const pg = progName(S.d.feed.find((x) => x.id === it)?.program_id);
      const r = await db.rpc('affiliate_feed_set_audience', { p_item: it, p_affiliates: want, p_scope: mine.map((x) => x.value) });
      if (r.error) {
        if (!said.length) throw r.error;
        S.feedWho = null; await reload();
        throw new Error(`${said.join(' ')} ${pg} was not changed: ${friendly(r.error)}`);
      }
      const n = Number(r.data?.named ?? want.length);
      said.push(items.length > 1 || it !== id ? `${pg}: ${n ? `${num(n)} creator(s)` : 'everyone'}.` : n ? `Shared with ${num(n)} creator(s).` : 'Shared with everyone in this program.');
    }
    S.feedWho = null;
    await reload();
    return said.join(' ');
  },
  'feed-remove': async ({ id }) => { await stopSharing(String(id).split(',')); return 'No longer shared.'; },
  'store-pick': async ({ shop: store }) => {
    await flushProgramSave();
    if (!(S.d.stores || []).includes(store)) throw new Error('Pick one of your connected stores.');
    await updateRows('affiliate_programs', { store_url: `https://${store}`, changed_by: me.id }, { id: S.programId });
    return `Affiliate links open ${storeName(store)}.`;
  },
  'store-save': async () => {
    await flushProgramSave();
    const v = val('storeUrl').toLowerCase().replace(/\/+$/, '');
    if (v && !/^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(v)) throw new Error('Use your store address only, like https://yourstore.com');
    await updateRows('affiliate_programs', { store_url: v || null, changed_by: me.id }, { id: S.programId });
    return 'Store address saved.';
  },
  'prod-search': async () => {
    const q = val('prodQ');
    S.share.q = q;
    S.share.otherStore = 0;
    if (!q) { S.share.products = []; render(); return; }
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    // What each program's own store sells, so every result carries a handle a
    // code can be made against (Blake 2026-11-20). Programs on the same store
    // are one read; a result is offered only to the programs whose store has it.
    const progs = shareProgs().filter((p) => shareDefault().includes(p.id));
    const byShop = new Map(); const loose = [];
    for (const p of progs) { const sh = programShop(p); if (sh) byShop.set(sh, [...(byShop.get(sh) || []), p.id]); else loose.push(p.id); }
    const found = new Map(); const read = [];
    const put = (x, pgs) => { const had = found.get(x.shopify_handle); if (had) had.pgs = [...new Set([...had.pgs, ...pgs])]; else found.set(x.shopify_handle, { ...x, pgs: [...pgs] }); };
    for (const [shop, pgs] of byShop) {
      const mine = await storeProducts(shop, like);
      if (!mine) { loose.push(...pgs); continue; }
      read.push(shop);
      for (const x of await withProductImages(mine.slice(0, 30))) put(x, pgs);
    }
    // No store picked, or its list is unreadable or not synced yet: fall back
    // to the company-wide list, as before.
    const wide = async (cols) => {
      const { data, error } = await db.from('products_master').select(cols)
        .eq('company_entity_id', CO).ilike('product_title', like).not('shopify_handle', 'is', null).limit(120);
      if (error) throw error;
      return data || [];
    };
    if (loose.length) {
      const seen = new Set();
      for (const x of (await wide('product_title, product_type, image_url, shopify_handle')).filter((y) => /^[A-Za-z0-9_.-]+$/.test(y.shopify_handle || '') && !seen.has(y.shopify_handle) && seen.add(y.shopify_handle)).slice(0, 30)) put(x, loose);
    } else if (!found.size) {
      // An empty list reads as a failed search unless it says where the
      // company's other matches are.
      S.share.shops = read.map(storeName).join(', ');
      S.share.otherStore = new Set((await wide('shopify_handle')).map((x) => x.shopify_handle)).size;
    }
    S.share.products = [...found.values()];
    render();
  },
  'copy-send-prompt': async () => {
    try { await navigator.clipboard.writeText(SEND_PROMPT); } catch { setStatus(SEND_PROMPT, 'info'); return null; }
    return 'Copied. Paste it into your AI, or set it as a daily task there.';
  },
  'copy-codes-prompt': async () => {
    try { await navigator.clipboard.writeText(CODES_PROMPT); } catch { setStatus(CODES_PROMPT, 'info'); return null; }
    return 'Copied. Paste it into your AI, or set it as a daily task there.';
  },
  // Every live code short of a store, 25 per call (the server's cap).
  'code-fill-all': async () => {
    const ids = S.d.codes.filter((c) => c.status === 'active' && codeStoreTag(c)).map((c) => c.id);
    if (!ids.length) return 'Nothing is waiting.';
    let results = [];
    for (const part of chunk(ids, 25)) results = results.concat((await invoke('affiliate-invite', { action: 'create_shopify_codes', code_ids: part }))?.results || []);
    return shopifyCodesMessage(results);
  },
  'code-make': async ({ id }) => makeInShopify(id ? [id] : S.d.codes.filter((c) => c.status === 'pending').map((c) => c.id)),
  'code-retire': async ({ id }) => {
    const was = S.d.codes.find((c) => c.id === id)?.status;
    await updateRows('affiliate_codes', { status: 'retired', is_link_code: false, changed_by: me.id }, { id });
    return was === 'pending' ? 'Code cancelled.' : `Code retired. ${await endInShopify([id])}`.trim();
  },
  'code-end': async ({ id }) => (await endInShopify([id])) || 'Nothing to turn off.',
  // Which code this rep's links apply. One write: the database clears the
  // affiliate's other codes (20261217223500), so there is no window where two
  // rows claim the links or none does.
  'code-link': async ({ id }) => {
    await updateRows('affiliate_codes', { is_link_code: true, changed_by: me.id }, { id });
    const c = S.d.codes.find((x) => x.id === id);
    return `Links now use ${c?.code || 'this code'}. The rep's portal shows it on their next load.`;
  },
  // Pausing ONE code: off at checkout, still theirs, still crediting the
  // orders it already earned. Retire is what ends a code for good.
  'code-pause': async ({ id }) => {
    // The named code KEEPS its flag through a pause: the links fall to the
    // next live code while it is off (linkCodeRow judges liveness first), and
    // a resume gives the brand back the code it chose. Retiring gives it up.
    await updateRows('affiliate_codes', { paused_at: new Date().toISOString(), changed_by: me.id }, { id });
    return `Code paused. ${await setCodesActive([id], false)}`.trim();
  },
  'code-resume': async ({ id }) => {
    const a = S.d.affById[S.d.codes.find((x) => x.id === id)?.affiliate_id];
    // The person is paused or ended: their codes stay off whatever this row
    // says, so the code's OWN pause is cleared and nothing is sent to the
    // store. Resuming the person then brings it back with the rest.
    if (a && a.status !== 'active') {
      await updateRows('affiliate_codes', { paused_at: null, changed_by: me.id }, { id });
      return `This code's own pause is cleared. It stays off until you resume ${a.display_name}.`;
    }
    // THE STORE FIRST, then SILO. A pause is safe the other way round (SILO
    // says off, the sweep finishes the job), but a resume is not: clearing the
    // pause before Shopify agreed would hand the rep a code that is still
    // deactivated at checkout, and nothing sweeps a code back ON.
    let results = [];
    try { results = (await invoke('affiliate-invite', { action: 'set_shopify_codes_active', code_ids: [id], active: true }))?.results || []; }
    catch (e) { throw new Error(`Shopify was not told (${e.message}); the code is still off there and still paused in SILO. Press Resume again.`); }
    const r = results.find((x) => x.code_id === id);
    // 'manual' is a code SILO did not make and 'gone' one the store no longer
    // has: there is nothing for SILO to switch, so the pause is honestly over.
    if (!r || !['resumed', 'manual', 'gone'].includes(r.status)) {
      throw new Error(`Shopify did not turn this code back on (${r?.reason || r?.status || 'no answer'}), so it stays paused. Press Resume again.`);
    }
    await updateRows('affiliate_codes', { paused_at: null, changed_by: me.id }, { id });
    return r.status === 'manual' ? 'Code resumed in SILO. You made this code yourself, so turn it back on in Shopify too.'
      : r.status === 'gone' ? 'Code resumed in SILO. The discount is no longer in Shopify, so make it again there.'
      : 'Code resumed, and back on in Shopify.';
  },
  'link-add': async () => {
    const dest = val('lDest');
    if (!/^https:\/\//i.test(dest)) throw new Error('The page must start with https://');
    must(await db.from('affiliate_links').insert({ company_entity_id: CO, program_id: S.programId, affiliate_id: val('lAff'), slug: val('lSlug'), destination_url: dest, utm_source: 'affiliate', utm_medium: 'affiliate', utm_campaign: val('lCamp') || null, starts_on: today(), created_by: me.id }));
    S.affTool = null;
    return 'Link added.';
  },
  'period-add': async () => { must(await db.from('affiliate_commission_periods').insert({ company_entity_id: CO, program_id: S.programId, period_start: val('perStart'), period_end: val('perEnd'), created_by: me.id })); return 'Period opened.'; },
  'period-submit': async ({ id }) => { must(await db.rpc('affiliate_submit_period', { p_period: id })); return 'Submitted for approval.'; },
  'period-approve': async ({ id }) => { must(await db.rpc('affiliate_approve_period', { p_period: id })); return 'Period approved.'; },
  adjust: async () => {
    const cents = parseMajorToMinor(val('adjAmt'), prog().currency);
    if (!cents || Number.isNaN(cents)) throw new Error('Enter a non-zero amount.');
    if (!val('adjMemo')) throw new Error('Say why. The reason is kept with the line forever.');
    const aff = val('adjAff'); const memo = val('adjMemo');
    // A hand-typed bonus is the one money line in Studio with nothing behind
    // it -- no order, no accrual, no provider -- so typing it twice is both
    // easy and invisible: the second line just raises what is owed. Before
    // writing one, look for the same person, the same amount and the same
    // reason already on the ledger in the last fortnight, and say so. It is a
    // WARNING, not a rule: a repeat can be deliberate (a second week of the
    // same bonus), so pressing again goes through.
    const dupe = await (async () => {
      try {
        const since = new Date(Date.now() - 14 * 86400000).toISOString();
        const { data, error } = await db.from('affiliate_commission_ledger')
          .select('id, amount_cents, memo, created_at')
          .eq('company_entity_id', CO).eq('program_id', S.programId).eq('affiliate_id', aff)
          .eq('kind', 'manual_adjustment').eq('amount_cents', cents)
          .gte('created_at', since).order('created_at', { ascending: false }).limit(5);
        if (error || !Array.isArray(data)) return null;
        const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
        return data.find((r) => same(r.memo, memo)) || null;
      } catch (_) { return null; }   // a check that cannot run never blocks the write
    })();
    const sig = `${aff}|${cents}|${String(memo).trim().toLowerCase()}`;
    if (dupe && S.adjDupeOk !== sig) {
      S.adjDupeOk = sig;
      throw new Error(`${formatMoney(cents, prog().currency)} for the same reason was already added to this person on ${fmtTime(dupe.created_at)}. Press Add adjustment again if you meant to add a second one.`);
    }
    S.adjDupeOk = null;
    must(await db.from('affiliate_commission_ledger').insert({ company_entity_id: CO, program_id: S.programId, affiliate_id: aff, kind: 'manual_adjustment', source: 'manual', amount_cents: cents, currency: prog().currency, memo, created_by: me.id }));
    return 'Adjustment added.';
  },
  // ── The PayPal rail. Every one of these is the edge function's answer, not
  // a claim this page makes: the page cannot see PayPal and does not pretend
  // to. 'pp-send' is the only action in Studio that moves money.
  'pp-connect': async () => {
    const id = val('ppId'); const secret = $('ppSecret')?.value?.trim();
    if (!id || !secret) throw new Error('Paste the client ID and the secret from your PayPal app.');
    const r = await invoke('affiliate-payouts', { action: 'connect', environment: 'live', client_id: id, client_secret: secret });
    // The form has done its job. It closes on the way out so the page behind
    // it shows the connected account, which is the answer to what was asked.
    S.ppConnect = false;
    return r.warning ? `Connected. ${r.warning}` : 'PayPal connected.';
  },
  'pp-test': async () => {
    const r = await invoke('affiliate-payouts', { action: 'test' });
    return r.payouts_enabled === false ? 'Connected, but PayPal has not enabled Payouts on this account yet.' : 'PayPal is working.';
  },
  'pp-use-rail': async () => {
    await updateRows('affiliate_programs', { payout_method: 'paypal_payouts', changed_by: me.id }, { id: S.programId });
    return 'This program now pays through PayPal. Connect the account below.';
  },
  'pp-disconnect': async () => { await invoke('affiliate-payouts', { action: 'disconnect' }); return 'Disconnected.'; },
  'pp-send': async ({ id }) => {
    const r = await invoke('affiliate-payouts', { action: 'send', payout_id: id });
    if (r.state === 'paid') {
      return S.d.payConn?.environment !== 'live'
        ? 'Sandbox test succeeded. Nobody was paid and the payout is still owed.'
        : `Paid.${await tellPayout(id)}`;
    }
    if (r.state === 'refused') return `PayPal refused it: ${r.message || r.code || 'no reason given'}. Nothing was sent.`;
    if (r.state === 'unclaimed') return 'Sent. They need a PayPal account to claim it; it comes back after 30 days if they do not.';
    return 'Sent. PayPal has not confirmed it yet — use Check payment status.';
  },
  // Pay day. One button, but still one payment per payout: each gets its own
  // claim, its own idempotency key and its own attempt row, so a failure in
  // the middle leaves every payout either sent once or not at all -- never a
  // batch half-believed. The list is read BEFORE the first call, so a payout
  // approved while this runs is not swept in without being seen.
  'pp-send-all': async () => {
    const ids = sendablePayouts().map((x) => x.id);
    if (!ids.length) throw new Error('Nothing is ready to send.');
    const tally = { paid: 0, sent: 0, unclaimed: 0, refused: 0, unknown: 0 };
    const trouble = [];
    for (const id of ids) {
      try {
        const r = await invoke('affiliate-payouts', { action: 'send', payout_id: id });
        if (tally[r.state] !== undefined) tally[r.state] += 1; else tally.unknown += 1;
        if (r.state === 'refused') trouble.push(r.message || r.code || 'refused');
      } catch (e) {
        // An attempt is on file whatever happened here, so the next Check
        // tells the truth. Keep going: one address PayPal dislikes must not
        // stop everyone else being paid.
        tally.unknown += 1;
        trouble.push(e.message);
      }
    }
    const said = [
      tally.paid ? `${num(tally.paid)} paid` : '',
      tally.sent ? `${num(tally.sent)} sent` : '',
      tally.unclaimed ? `${num(tally.unclaimed)} waiting to be claimed` : '',
      tally.refused ? `${num(tally.refused)} refused` : '',
      tally.unknown ? `${num(tally.unknown)} with no answer yet` : '',
    ].filter(Boolean).join(', ');
    const test = S.d.payConn?.environment !== 'live';
    return `${test ? 'Sandbox test: ' : ''}${said}.${test ? ' Nobody was paid and the payouts are still owed.' : ''}${trouble.length ? ` ${esc(trouble[0])}` : ''}`;
  },
  // The card's manual check runs the same targeted loop as the automatic one,
  // so it cannot be starved by the endpoint's oldest-50 window either.
  'order-lookup': async () => orderLookup(val('olq')),
  'order-lookup-clear': () => { S.lookup = null; renderDialog(); return null; },
  // Explain, from an order in Records. The lookup draws in a dialog since
  // 2026-12-03, so the flag that opens it has to be set here too -- without it
  // the lookup ran and showed nobody anything.
  'order-explain': async ({ q }) => { S.orderLookup = true; S.tab = 'payouts'; render(); return orderLookup(q); },
  'pp-retry': async ({ id }) => {
    const r = await invoke('affiliate-payouts', { action: 'refresh', payout_id: id, retry: true });
    const x = (r.results || [])[0] || {};
    if (x.error) return x.error;
    return x.state === 'paid' ? 'PayPal paid it.' : x.state === 'sent' ? 'PayPal accepted it. Checking again shortly.' : (x.message || 'PayPal has not answered yet.');
  },
  'pp-refresh': async () => {
    const results = await checkOpenAttempts();
    if (!results.length) return 'Nothing is waiting on PayPal.';
    const paid = results.filter((x) => x.state === 'paid').length;
    const failed = results.filter((x) => x.error).length;
    return `Checked ${num(results.length)}${paid ? `, ${num(paid)} now paid` : ''}${failed ? `, ${num(failed)} could not be checked` : ''}.`;
  },
  'payout-build': async ({ aff }) => { must(await db.rpc('affiliate_build_payout', { p_affiliate: aff, p_through: null })); return 'Draft payout built. It needs approval.'; },
  'payout-approve': async ({ id }) => { must(await db.rpc('affiliate_approve_payout', { p_payout: id })); return 'Payout approved.'; },
  // The claim comes first: the database moves the approved payouts to
  // exported under one batch, under the program's money lock, and returns
  // exactly what it claimed. The file is built from that answer, so a payout
  // approved, voided or exported elsewhere in the meantime can never be in a
  // file without being marked, or marked without being in a file.
  // Everything the file needs is captured BEFORE the first await: switching
  // program while the claim is in flight must not label program A's payouts
  // with program B's name and affiliates (review cycle 2).
  // On a company tab every program's approved payouts go out at once: one
  // claim and one file per program, since a claim, its batch and its
  // checksum belong to one program.
  'payout-export': async () => {
    const approved = S.d.payouts.filter((x) => x.status === 'approved');
    const jobs = companyMulti()
      ? [...new Set(approved.map((x) => x.program_id))].map((id) => ({ programId: id, slug: S.programs.find((y) => y.id === id)?.slug || 'program', ids: approved.filter((x) => x.program_id === id).map((x) => x.id) }))
      : [{ programId: S.programId, slug: prog().slug, ids: approved.map((x) => x.id) }];
    const affById = S.d.affById;
    let n = 0; let skippedN = 0; const notes = [];
    for (const { programId, slug, ids } of jobs) {
      const r = must(await db.rpc('affiliate_claim_payout_export', { p_program: programId, p_payouts: ids, p_batch: null }));
      const csv = toCsv(PAYOUT_HEADER, payoutRows(r.payouts || [], affById));
      download(`payouts-${slug}-${today()}.csv`, csv);
      n += (r.payouts || []).length; skippedN += (r.skipped || []).length;
      // The payouts are already exported and the file is downloaded; a missing
      // fingerprint only loses the file's checksum, so say so rather than fail.
      try { must(await db.rpc('affiliate_set_payout_export_fingerprint', { p_batch: r.batch_id, p_fingerprint: await sha256Hex(csv) })); } catch (e) { notes.push(`The file's checksum was not saved (${e.message}).`); }
    }
    const files = jobs.length > 1 ? ` in ${num(jobs.length)} files, one per program` : '';
    const done = `Exported ${n}${files}${skippedN ? ` (${skippedN} changed since the page loaded and were left out)` : ''}. Pay them in your own system, then record each reference.`;
    return notes.length ? `${done} ${notes[0]}` : done;
  },
  // Download a claimed export again (a lost or blocked download). Nothing is
  // re-marked; the payouts still waiting to be paid in that batch come back.
  'payout-redownload': async ({ batch }) => {
    const programId = S.programId; const slug = prog().slug; const affById = S.d.affById;
    const r = must(await db.rpc('affiliate_claim_payout_export', { p_program: programId, p_payouts: null, p_batch: batch }));
    download(`payouts-${slug}-${today()}-again.csv`, toCsv(PAYOUT_HEADER, payoutRows(r.payouts || [], affById)));
    return `Downloaded ${(r.payouts || []).length} again. Nothing was changed.`;
  },
  'payout-paid': async ({ id }) => {
    if (!val(`ref-${id}`) || !val(`pev-${id}`)) throw new Error('Enter the payment reference and where it shows as paid.');
    must(await db.rpc('affiliate_mark_payout_paid', { p_payout: id, p_external_reference: val(`ref-${id}`), p_evidence: val(`pev-${id}`) }));
    return `Recorded as paid.${await tellPayout(id)}`;
  },
  'payout-void-open': async ({ id }) => voidToggle(id, true),
  'payout-void-close': async ({ id }) => voidToggle(id, false),
  'payout-void': async ({ id }) => {
    if (!val(`vr-${id}`)) throw new Error('Say why it is being voided.');
    must(await db.rpc('affiliate_void_payout', { p_payout: id, p_reason: val(`vr-${id}`) }));
    return 'Payout voided. Its lines can be paid again in a new payout.';
  },
};

// Shows or hides one payout's void reason box in place (no render(), which
// would rebuild the whole Money tab and drop anything typed elsewhere).
// Re-render without losing what someone has typed in an open form (review
// on #1321: the Current/Ended filter wiped a half-filled Add code form).
function keepFields(rootId, fn) {
  const root = $(rootId);
  const saved = [...(root?.querySelectorAll('input[id], select[id], textarea[id]') || [])]
    .filter((el) => el.type !== 'file')
    .map((el) => [el.id, el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value]);
  fn();
  for (const [id, v] of saved) {
    const el = $(id);
    if (!el) continue;
    if (typeof v === 'boolean') el.checked = v; else el.value = v;
    document.querySelectorAll(`[data-seg="${CSS.escape(id)}"]`).forEach((b) => {
      const on = b.dataset.v === String(v);
      b.classList.toggle('is-on', on); b.setAttribute('aria-checked', String(on));
    });
  }
}
function voidToggle(id, open) {
  const wrap = $(`vw-${id}`);
  const opener = document.querySelector(`#payoutsBody [data-act="payout-void-open"][data-id="${CSS.escape(id)}"]`);
  if (!wrap || !opener) return;
  wrap.hidden = !open; opener.hidden = open;
  if (open) $(`vr-${id}`)?.focus(); else { const r = $(`vr-${id}`); if (r) r.value = ''; opener.focus(); }
}

// A card a press left behind (an invite's link, say), where it asked -- or,
// when that place is not on screen, in the open panel's flash slot.
function showFlash() {
  let el = $(S.flash.el);
  if (!el || !el.offsetParent) el = document.querySelector('.af-panel:not([hidden]) .af-flash');
  if (el) el.innerHTML = S.flash.html;
  else { const t = document.createElement('div'); t.innerHTML = S.flash.html; setStatus(t.textContent.trim(), 'info'); }
  S.flash = null;
}
// Two-click confirm for anything that cannot be quietly undone: the first
// click arms the button for four seconds.
document.addEventListener('click', async (ev) => {
  const tab = ev.target.closest('#tabs [data-tab]');
  if (tab) { await goTab(PANEL_OF[tab.dataset.tab] || tab.dataset.tab); S.creating = false; render(); window.scrollTo({ top: 0 }); return; }  // a tab opens at its top, tabs in view
  const b = ev.target.closest('[data-act]');
  if (!b || b.disabled) return;
  if (b.dataset.confirm && !b.dataset.armed) {
    // A press whose cost is not obvious says it on the arming press, rather
    // than in a hover title a touch screen never shows.
    b.dataset.armed = '1'; const label = b.textContent; b.textContent = b.dataset.confirmtext || 'Click again to confirm';
    setTimeout(() => { delete b.dataset.armed; b.textContent = label; }, 4000);
    return;
  }
  const fn = A[b.dataset.act]; if (!fn) return;
  // People lists every program at once, so a button there works in the
  // program of the row it sits on. Later steps (a dialog's Save) keep it.
  if (companyScope()) {
    const pg = ctxProgram(b.dataset);
    if (pg && pg !== S.programId) { S.programId = pg; }
  }
  b.disabled = true;
  // A press says it is working, on the button itself (Blake 2026-12-15).
  const label = b.textContent;
  if (b.dataset.busy) { b.textContent = b.dataset.busy; b.setAttribute('aria-busy', 'true'); }
  // On People and Overview a pressed row stays where it is for this visit,
  // and the line above the list says what the press did.
  const lineTab = ['home', 'people'].includes(S.tab);
  // A press that lands after the person moved on says so in the status bar
  // only; the line belongs to the place it was pressed.
  const pressedOn = S.tab;
  const stillHere = () => S.tab === pressedOn;
  const retry = b.dataset.act === 'pressed-retry' ? S.pressed : null;
  if (lineTab && b.dataset.keep) (S.kept ||= new Set()).add(b.dataset.keep);
  try {
    S.pressedUndo = null;
    const msg = await fn({ ...b.dataset });
    if (typeof msg === 'string') {
      if (lineTab && stillHere()) S.pressed = { ok: true, msg, undo: S.pressedUndo || null };
      setStatus(msg, 'pos', 5000);
      await reload();
      // A link the press could not email goes where the person is looking.
      if (S.flash) showFlash();
    }
  } catch (e) {
    setStatus(friendly(e), 'neg');
    if (lineTab && stillHere()) {
      const { act: _a, busy: _b, ...data } = b.dataset;
      const act = retry ? retry.act : b.dataset.act;
      S.pressed = { ok: false, msg: friendly(e), act: e?.noRetry || NO_RETRY.has(act) ? null : act, data: retry ? retry.data : data };
      if (!RELOAD_AFTER_FAILURE.has(b.dataset.act)) render();
    }
    // A send that FAILED may still have left an attempt on file -- that is
    // what `unknown` means, and the row must stop offering Send over stale
    // data, or the person clicks again at a payment that may already have
    // gone. Only the payment actions need this; everything else failed
    // before it changed anything.
    if (RELOAD_AFTER_FAILURE.has(b.dataset.act)) {
      try { await reload(); } catch { /* the message above is already shown */ }
    }
    // A failure can still leave something to show (an invite's link to send
    // by hand): it goes where the person is looking.
    if (S.flash) showFlash();
  } finally {
    b.disabled = false;
    if (b.dataset.busy && b.isConnected) { b.textContent = label; b.removeAttribute('aria-busy'); }
    // An action that finished its form (or failed after clearing it) must not
    // leave the modal sitting over the page: the dialog follows the state,
    // whether or not the action reloaded.
    renderDialog();
  }
});
// "Add to program…" on a person's row: picking a program adds them to it,
// exactly as the Add to button did.
document.addEventListener('change', async (ev) => {
  const sel = ev.target.closest?.('select.af-addto');
  if (!sel || !sel.value) return;
  const to = sel.value;
  // Like any People button, it works in the program of the row it sits on.
  const pg = ctxProgram({ id: sel.dataset.id });
  if (pg && pg !== S.programId) { S.programId = pg; }
  sel.disabled = true;
  try {
    const msg = await A['prospect-assign']({ id: sel.dataset.id, to });
    if (typeof msg === 'string') { setStatus(msg, 'pos', 5000); await reload(); }
  } catch (e) {
    setStatus(friendly(e), 'neg');
  } finally {
    sel.disabled = false; sel.value = '';
  }
});
// ── The import grid's code column IS the picker (Blake 2026-12-03: "pickcode
// from shopify should just be a row in rep form not some seperate module ...
// simply search in a column in the imported rep row?"). Typing in it asks
// Shopify for matching codes; picking one fills that row. Every bit of it is
// written straight into the DOM: a search must never re-render the dialog
// under the person's cursor, and a re-render for another reason reads the
// typed values back first (impReadGrid).
let impSearchTimer = null;
const impSearchCache = new Map();
const impSugCodes = new Map();
const impSugEl = (i) => $(`impSug${i}`);
function impCloseSug(i) {
  const el = impSugEl(i);
  if (el) { el.hidden = true; el.innerHTML = ''; }
}
function impSugItem(i, c) {
  const taken = c.taken_by ? `already ${c.taken_by}'s in SILO` : impKindOf(c);
  return `<button type="button" class="af-impsug-item${c.taken_by ? ' af-impsug-item--off' : ''}" data-i="${i}" data-code="${esc(c.code)}">
    <span class="af-mono">${esc(c.code)}</span><span class="af-muted">${esc(taken)}</span></button>`;
}
async function impSearch(i, q) {
  const box = impSugEl(i);
  if (!box) return;
  const program = S.imp?.program || S.programId;
  const key = `${program}\u0000${q}`;
  const still = () => (($(`impCode${i}`)?.value || '').trim().toUpperCase() === q);
  let out = impSearchCache.get(key);
  if (!out) {
    box.hidden = false;
    box.innerHTML = '<div class="af-impsug-note">Looking in your store…</div>';
    try { out = await invoke('affiliate-invite', { action: 'list_shopify_codes', program_id: program, q }); }
    catch (e) { out = { status: 'failed', reason: friendly(e), codes: [] }; }
    impSearchCache.set(key, out);
  }
  // Typed on since: that answer belongs to an older query.
  if (!still() || !impSugEl(i)) return;
  if (out.status !== 'ok') {
    box.hidden = false;
    box.innerHTML = `<div class="af-impsug-note">${esc(out.reason || 'Shopify could not be read.')} Type the code anyway -- the preview says what happens to it.</div>`;
    return;
  }
  const codes = (out.codes || []).slice(0, 8);
  impSugCodes.set(i, codes);
  box.hidden = false;
  box.innerHTML = codes.length
    ? codes.map((c) => impSugItem(i, c)).join('')
    : `<div class="af-impsug-note">${q ? 'No code like that in your store, so SILO will make it.' : 'Your store has no discount codes yet, so SILO will make one.'}</div>`;
}
// A pasted block fills ROWS, so a brand can bring a spreadsheet over without
// touching a format: the same reader the CSV upload uses. More than the cap is
// REFUSED, never cut short -- a list quietly truncated to 50 leaves the reps
// past it out of SILO with nothing said, which is the worst outcome here.
function impFillFrom(text, from = 0) {
  const parsed = parseRepImport(text);
  if (!parsed.rows.length) return 0;
  const grid = impReadGrid();
  const head = grid.slice(0, from).filter(impFilled);
  const total = head.length + parsed.rows.length;
  if (total > IMP_MAX) {
    throw new Error(`That is ${num(total)} reps${head.length ? ` with the ${num(head.length)} already here` : ''}. Do up to ${IMP_MAX} at a time and import the rest after.`);
  }
  const rows = parsed.rows.map((r) => ({
    code: String(r.code || '').toUpperCase(), name: r.name || '', email: r.email || '',
    pct: r.commission_percent === null || r.commission_percent === undefined ? '' : String(r.commission_percent),
    found: null,
  }));
  const next = [...head, ...rows];
  S.imp = { ...S.imp, grid: [...next, ...(next.length < IMP_MAX ? [IMP_BLANK()] : [])], gridSeq: (S.imp.gridSeq || 0) + 1 };
  render();
  return rows.length;
}
document.addEventListener('input', (ev) => {
  const el = ev.target.closest?.('.af-impsearch');
  if (!el) return;
  const i = Number(el.dataset.i);
  const q = (el.value || '').trim().toUpperCase();
  const st = $(`impState${i}`);
  // The row's own state goes back to "not checked" the moment the text
  // changes: a pill from the code picked before would be a lie about this one.
  if (S.imp?.grid?.[i]) S.imp.grid[i] = { ...S.imp.grid[i], code: q, found: null };
  if (st) st.innerHTML = impStateHtml(null, q);
  clearTimeout(impSearchTimer);
  if (q.length < 2) { impCloseSug(i); return; }
  impSearchTimer = setTimeout(() => { impSearch(i, q).catch(() => impCloseSug(i)); }, 350);
});
// An empty code cell lists the store's newest codes the moment it is
// focused, so a brand moving over sees its codes without guessing a name.
document.addEventListener('focusin', (ev) => {
  const el = ev.target.closest?.('.af-impsearch');
  if (!el || (el.value || '').trim()) return;
  const i = Number(el.dataset.i);
  impSearch(i, '').catch(() => impCloseSug(i));
});
// mousedown, not click: the input's blur must not take the list away first.
document.addEventListener('mousedown', (ev) => {
  const item = ev.target.closest?.('.af-impsug-item');
  if (!item) return;
  ev.preventDefault();
  const i = Number(item.dataset.i);
  const code = item.dataset.code || '';
  const found = (impSugCodes.get(i) || []).find((c) => String(c.code).toUpperCase() === code.toUpperCase()) || null;
  const codeEl = $(`impCode${i}`);
  if (codeEl) codeEl.value = code;
  // The discount's own title is a name to offer when the row has none; the
  // code text dressed up as a person never is.
  const title = String(found?.title || '').replace(/^Affiliate:\s*/i, '').trim();
  const nameEl = $(`impName${i}`);
  if (nameEl && !nameEl.value && title && title.toUpperCase() !== code.toUpperCase()) nameEl.value = title;
  if (S.imp?.grid?.[i]) S.imp.grid[i] = { ...S.imp.grid[i], code: code.toUpperCase(), found };
  const st = $(`impState${i}`);
  if (st) st.innerHTML = impStateHtml(found, code);
  impCloseSug(i);
  $(`impEmail${i}`)?.focus();
});
document.addEventListener('keydown', (ev) => {
  const el = ev.target.closest?.('.af-impsearch');
  if (el && ev.key === 'Escape') { impCloseSug(Number(el.dataset.i)); ev.stopPropagation(); }
});
document.addEventListener('focusout', (ev) => {
  const el = ev.target.closest?.('.af-impsearch');
  if (el) setTimeout(() => impCloseSug(Number(el.dataset.i)), 150);
});
document.addEventListener('paste', (ev) => {
  const cell = ev.target.closest?.('.af-improw input');
  if (!cell) return;
  const text = ev.clipboardData?.getData('text') || '';
  if (!/[\n\t,]/.test(text)) return;
  ev.preventDefault();
  const row = Number(ev.target.closest('.af-improw')?.dataset.i || 0);
  try {
    const n = impFillFrom(text, row);
    if (n) setStatus(`${num(n)} row${n === 1 ? '' : 's'} read from what you pasted.`, 'pos', 4000);
  } catch (e) { setStatus(friendly(e), 'neg'); }
});
document.addEventListener('change', async (ev) => {
  const f = ev.target.closest?.('#impRepFile');
  if (!f || !f.files?.[0]) return;
  const file = f.files[0];
  if (file.size > 2_000_000) { setStatus('That file is too large for a rep list. Split it up.', 'neg'); return; }
  try {
    const n = impFillFrom((await file.text()).trim(), 0);
    setStatus(n ? `${num(n)} rep${n === 1 ? '' : 's'} read from ${file.name}.` : `No reps could be read from ${file.name}.`, n ? 'pos' : 'neg', 5000);
  } catch (e) { setStatus(friendly(e), 'neg'); }
});
// Escape, the backdrop and the browser's own close all mean the same thing:
// nothing is open any more, so the state that opened it is cleared too.
$('afDialog')?.addEventListener('close', () => { if (S.dlgKey) { closeDialogState(); S.dlgKey = null; render(); } });
$('afDialog')?.addEventListener('click', (ev) => { if (ev.target === $('afDialog')) $('afDialog').close(); });
async function setProgram(id) { await flushProgramSave(); S.programId = id; S.creating = false; S.shareAll = false; S.affTool = null; S.lookup = null; S.tplDraft = null; S.custTplDraft = null; await loadProgramData(); render(); }
// The header switcher changes what the page SHOWS. A program picked there is
// also the one Settings opens on; "All programs" leaves it on the program it
// last showed, with its own picker.
function syncLens(id) {
  resetShare();
  S.lens = id && id !== ALL && S.programs.some((x) => x.id === id) ? id : ALL_LENS;
  const sel = $('programSel'); if (sel) sel.value = S.lens;
}
// What was ticked or searched on Share belongs to the programs it was done for.
function resetShare() {
  S.shareTicks = {};
  if (S.share) Object.assign(S.share, { products: [], q: '', otherStore: 0 });
}
async function setLens(v) {
  resetShare(); S.tplDraft = null; S.custTplDraft = null;
  S.lens = v || ALL_LENS; S.person = null; S.kept = new Set(); S.pressed = null; S.dmCopied = new Set();
  if (S.lens !== ALL_LENS && S.lens !== S.programId) {
    if (companyScope()) S.programId = S.lens;
    else { paintSkeleton(S.tab); await setProgram(S.lens); return; }
  }
  render();
}
$('programSel').addEventListener('change', (e) => setLens(e.target.value));
$('btnNewProgram').addEventListener('click', () => A['new-program']());
// A typed address survives the line drawing itself again (a late read, a
// refresh): it is kept per card until it is used.
document.addEventListener('input', (e) => {
  if (['cpSubject', 'cpHeading', 'cpBody', 'cpCta'].includes(e.target?.id)) { clearTimeout(copyPreviewTimer); copyPreviewTimer = setTimeout(copyPreview, 500); }
  if (e.target?.id === 'laneEmail') S.laneEmailDraft = { k: e.target.dataset.k, v: e.target.value };
  if (e.target?.id === 'amSubject' || e.target?.id === 'amBody') {
    S.amDraft = { subject: $('amSubject')?.value ?? '', body: $('amBody')?.value ?? '' };
    clearTimeout(amPreviewTimer);
    amPreviewTimer = setTimeout(() => { const at = document.activeElement?.id; const pos = document.activeElement?.selectionStart; render(); const el = at && $(at); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch { /* select */ } } }, 400);
  }
});
let amPreviewTimer = null;
// The email editor's scope: the dialog redraws for the row it now edits.
document.addEventListener('change', (e) => {
  if (e.target?.id !== 'cpScope' || !S.copyEdit) return;
  S.copyScope = e.target.value === 'all' ? 'all' : 'program';
  render(); setTimeout(copyPreview, 0);
});
// A saved message fills the composer.
document.addEventListener('change', (e) => {
  if (e.target?.id !== 'amTpl' || !e.target.value) return;
  const t = (S.d?.affTemplates || []).find((x) => x.id === e.target.value);
  if (t) { S.amDraft = { subject: t.subject, body: t.body }; render(); }
});
// Typing redraws the tab a beat after the last key; Escape clears it.
let findTimer = null;
$('studioQ')?.addEventListener('input', (e) => {
  clearTimeout(findTimer);
  findTimer = setTimeout(() => { S.find = e.target.value; render(); }, 150);
});
$('studioQx')?.addEventListener('click', () => { const q = $('studioQ'); if (q) { q.value = ''; q.focus(); } clearTimeout(findTimer); S.find = ''; render(); });
$('studioQ')?.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && e.target.value) { e.target.value = ''; clearTimeout(findTimer); S.find = ''; render(); }
});

// Back from a sign-in started on Outreach: land there, say how it went, and
// drop the parameters so a refresh does not say it again.
try {
  const u = new URL(location.href);
  const done = u.searchParams.get('mcp_connected'); const failed = u.searchParams.get('mcp_error');
  if (done || failed) {
    let back = null; try { back = sessionStorage.getItem('silo.affiliates.mailReturn'); sessionStorage.removeItem('silo.affiliates.mailReturn'); } catch { /* fine */ }
    S.tab = ['home', 'people'].includes(back) ? back : 'comms'; S.commsTab = 'lane';
    u.searchParams.delete('mcp_connected'); u.searchParams.delete('mcp_error');
    history.replaceState(null, '', u.pathname + u.search + u.hash);
    setStatus(done ? 'Connected. SILO sends outreach from your mailbox now.' : 'That sign-in did not finish. Press Connect to try again.', done ? 'pos' : 'neg', done ? 6000 : 0);
  }
} catch { /* the page works without it */ }
try {
  const { data: ent } = await db.from('entities').select('title').eq('id', CO).maybeSingle();
  S.brand = ent?.title || '';
  await ensureProfiles();
  await reload();
  if (!S.programs.length && MANAGE) { S.creating = true; S.tab = 'program'; render(); }
} catch (e) {
  setStatus(friendly(e), 'neg');
}
