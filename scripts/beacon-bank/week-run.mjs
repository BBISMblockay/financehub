#!/usr/bin/env node
// Plays week.mjs on the live canvas page, in a browser, signed in as the
// bank's own finance and marketing users of ONE workspace.
//
//   node scripts/beacon-bank/week-run.mjs --company <uuid> --email-domain example.com
//        [--only fin-mon,mkt] [--base https://…] [--out week-out] [--reset]
//
// Safe by construction:
// - Only a workspace whose entities.meta.scenario_bank is 'allowed'.
// - The browser can reach two edge functions: silo-chat (asking) and
//   silo-action-run (preparing a card). Carrying a card out is refused unless
//   the step says `run`, and then only for a card that creates a SILO task.
//   Every other function (mail, invoices, syncs) is refused before it is sent.
// - A database write is refused unless it is the page's own state, or a
//   review's save whose every record is read back as the test's own.
// - What it makes belongs to the two users it signs in as, and is deleted at
//   the end. A run stops if they already have records (kept to be read, or left
//   by a run that was cut off); --reset is what deletes those.
// - What SILO answered can hold a company's figures, so it goes only to
//   --out. The console prints ids, counts and seconds.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fill } from './scenarios.mjs';
import { WATCHED, guard, seed, snapshot, diff, roleUser, session, publicAnonKey, nextFriday, must } from './run.mjs';
import { PEOPLE, pick } from './week.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const TURN_MS = 180_000;

export function parseArgs(argv) {
  const a = { company: null, emailDomain: null, only: null, base: 'https://get-silo.com', out: 'week-out', reset: false };
  const names = { '--company': 'company', '--email-domain': 'emailDomain', '--only': 'only', '--base': 'base', '--out': 'out' };
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--reset') { a.reset = true; i -= 1; continue; }
    const k = names[argv[i]];
    if (!k) throw new Error(`week: unknown argument ${argv[i]}`);
    if (argv[i + 1] == null) throw new Error(`week: ${argv[i]} needs a value`);
    a[k] = k === 'only' ? argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean) : argv[i + 1];
  }
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(a.company || '')) throw new Error('week: --company <uuid> is required');
  if (!a.emailDomain) throw new Error('week: --email-domain is required');
  return a;
}

/** May this edge-function request leave the browser? `allowRun` holds the ids
 *  of the task cards the current step may carry out. */
export function mayCall(url, body, allowRun = new Set()) {
  const name = String(url).match(/\/functions\/v1\/([\w-]+)/)?.[1];
  if (!name) return true;
  if (name === 'silo-chat') return true;
  if (name !== 'silo-action-run' || !body || typeof body !== 'object') return false;
  if (body.action_id) return !body.mode && allowRun.has(body.action_id);
  return typeof body.mode === 'string' && body.mode.startsWith('draft');
}

/** The cards an answer carries, as [id, capability]. A quick answer comes back
 *  from silo-chat itself; a slow one is read later from its saved response. */
export function cardsIn(body) {
  const got = Array.isArray(body) ? body[0]?.response : body?.response ?? body;
  return [...(got?.proposed_actions || []), got?.action].filter((a) => a?.id).map((a) => [a.id, a.capability]);
}

// Database calls the page makes that change no business record: its reads, and
// the signed-in person's own page state.
export const READS = new Set(['chat_run_readonly_query', 'silo_action_history', 'silo_action_record_write_options', 'silo_builds_shared',
  'silo_operation_catalog', 'silo_operation_on_for_me', 'silo_notification_counts', 'nav_badge_counts', 'po_builder_can_write',
  'can_manage_client_invoices', 'is_admin_user', 'silo_actions_enabled', 'silo_business_timezone', 'card_payment_match_options', 'billing_source_for_company',
  'silo_today_read_claim', 'silo_today_read_finish', 'silo_today_read_acted']);
export const OWN_STATE = new Set(['silo_builds', 'beacon_chats', 'silo_today_marks', 'silo_today_watch_mutes', 'silo_today_kept']);
// The saves a review presses. Approving, paying, sending and deleting are not here.
const REVIEW_SAVES = new Set(['beacon_create_record', 'beacon_save_record', 'beacon_edit_record', 'beacon_call', 'beacon_save_reviewed_field',
  'beacon_set_bill_due_date', 'beacon_save_po_arrival', 'beacon_save_po_line_costs', 'beacon_save_po_line_qty']);
const NEVER = /approve|paid|pay_|payout|forward|send|notify|delete|remove|archive|post_/;
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

/** What a database request may touch. true = no business record; false = never
 *  leaves; an array = the records it names, each of which must be the test's
 *  own (`allOurs`). Anything not known here is refused. */
export function writeTargets(method, url, body, self = [], prefer = '') {
  if (method === 'GET' || method === 'HEAD') return true;
  const [, rpc, table] = new URL(url).pathname.match(/\/rest\/v1\/(?:rpc\/(\w+)|(\w+))$/) || [];
  if (rpc && READS.has(rpc)) return true;
  // Page state: a new row, or a change to one row it names. Nothing else.
  if (table && OWN_STATE.has(table)) {
    if (method === 'POST') return !/resolution=/.test(prefer) && !new URL(url).searchParams.has('on_conflict');
    const id = new URL(url).searchParams.getAll('id');
    return method === 'PATCH' && id.length === 1 && /^eq\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id[0]) ? [id[0].slice(3).toLowerCase()] : false;
  }
  let j; try { j = JSON.parse(body); } catch { return false; }
  if (!j || typeof j !== 'object') return false;
  if (table) return table === 'payment_requests' && method === 'POST' && !Array.isArray(j) && j.workflow_status === 'new' ? [] : false;
  if (!REVIEW_SAVES.has(rpc) || NEVER.test(String(j.p_capability || '')) || NEVER.test(String(j.p_operation || '')) || j.p_mode === 'delete') return false;
  const { p_request: _r, ...rest } = j;
  const ids = [...new Set((JSON.stringify(rest).toLowerCase().match(UUID) || []))].filter((id) => !self.includes(id));
  const makes = rpc === 'beacon_create_record' || (rpc === 'beacon_save_record' && j.p_mode === 'create');
  return ids.length || makes ? ids : false;
}

/** Is every one of these records the test's own? Read now, not remembered: a
 *  record that is not found, or a read that fails, is a no. */
export async function allOurs(admin, company, users, ids) {
  if (!ids.length) return true;
  const ours = new Set();
  // beacon_catalog_po_requests is keyed by request_id: it holds no record a save names.
  for (const t of WATCHED.filter((w) => w !== 'beacon_catalog_po_requests')) {
    const { data, error } = await admin.from(t).select('*').eq('company_entity_id', company).in('id', ids);
    if (error) return false;
    for (const r of data || []) if (isOurs(r, users)) ours.add(r.id);
  }
  for (const t of OWN_STATE) {
    const { data, error } = await admin.from(t).select('id, created_by').eq('company_entity_id', company).in('id', ids);
    if (error) return false;
    for (const r of data || []) if (users.includes(r.created_by)) ours.add(r.id);
  }
  return ids.every((id) => ours.has(id));
}

/** Is this watched row one of the test's own? */
export const isOurs = (row, users) => users.includes(row.created_by)
  || Object.values(row).some((v) => typeof v === 'string' && /^(BANK|WEEK)[ -]/.test(v));

/* ------------------------------------------------------- driving the page */

const READING = '[data-ask="reading"], [data-asked="reading"], .tc-focus-ask .tc-shimmer, .tc-review[data-working]';
export const visible = (page, sel) => page.locator(sel).filter({ visible: true });

/** Wait until SILO has stopped reading and the screen has stopped changing. */
export async function settle(page, { ms = TURN_MS, quiet = 2500, floor = 1200 } = {}) {
  const t0 = Date.now();
  await page.waitForTimeout(floor);
  let last = null; let since = Date.now();
  while (Date.now() - t0 < ms) {
    const now = await page.evaluate((sel) => (document.querySelector(sel) ? null : (document.querySelector('.silo-main') || document.body).innerText.length), READING);
    if (now === null || now !== last) { last = now; since = Date.now(); }
    else if (Date.now() - since >= quiet) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

/** What the person has in front of them after a step. */
export async function screen(page) {
  return page.evaluate(() => {
    const seen = (e) => !!(e.offsetWidth || e.offsetHeight);
    const all = (s) => [...document.querySelectorAll(s)].filter(seen);
    const main = document.querySelector('.tc-focus') || document.querySelector('.silo-main') || document.body;
    const st = document.querySelector('[data-ask]');
    return {
      phase: st ? st.getAttribute('data-ask') : null,
      text: main.innerText.slice(-6000),
      buttons: all('.tc-review-actions button, .tc-focus-ask button, [data-build-save], .tc-focus button').map((b) => b.innerText.trim()).filter(Boolean).slice(0, 40),
      build: document.querySelector('[data-build-title]') ? (document.querySelector('[data-build-title]').value || document.querySelector('[data-build-title]').textContent) : null,
      errors: all('.sb-error, .sb-bad, .tc-review-outcome--problem, .bcn-status--neg, .bcn-status--error').map((e) => e.innerText.trim()).filter(Boolean),
      outcome: all('.tc-review-outcome').map((e) => e.innerText.trim()),
    };
  });
}

/** Which of a form's buttons is its own save: the one that says what it will
 *  do. Never the ones that look something up, leave, or delete. */
export function saveButton(labels) {
  const fits = (t) => /^(approve and save|save|change|create|add|update|move|push|submit)\b/i.test(t);
  return labels.findIndex(fits);
}

/** Choose what a form still needs: the record it looked up, when the choice is
 *  not a guess. Returns how many records it was left to choose between. */
async function choose(form) {
  const lists = form.locator('select').filter({ visible: true });
  for (let i = 0; i < await lists.count(); i += 1) {
    const list = lists.nth(i);
    if (await list.isDisabled() || await list.inputValue()) continue;
    const values = await list.locator('option').evaluateAll((all) => all.map((o) => o.value).filter(Boolean));
    if (values.length > 1) return values.length;
    if (values.length) { await list.selectOption(values[0]); await list.page().waitForTimeout(1500); }
  }
  return 0;
}

/** Press what SILO prepared, as the person would: open the review it offers,
 *  choose the record it found, tick what must be ticked, press its save. */
async function press(page, words) {
  const task = visible(page, '.tc-focus-ask :is(button.tc-pri, button.bcn-btn--primary)').filter({ hasText: words });
  const offer = visible(page, '.tc-focus-ask button').filter({ hasText: /^Review this (update|bill)/ });
  if (!await offer.count()) {
    if (!await task.count()) return { ok: false, why: 'no_button' };
    if (await task.last().isDisabled()) return { ok: false, why: 'button_off' };
    await task.last().click();
    await settle(page, { ms: 45_000 });
    const s = await screen(page);
    return { ok: !s.errors.length, why: 'refused' };
  }
  await offer.last().click();
  await settle(page, { ms: 45_000 });
  const form = visible(page, '[data-native-work]').first();
  if (!await form.count()) return { ok: false, why: 'review_did_not_open' };
  // Approving a payment is a real person's press, never this script's.
  if (await form.getAttribute('data-native-work') === 'payment_approve') return { ok: false, why: 'approval_left_alone' };
  const buttons = form.locator('button').filter({ visible: true });
  const at = saveButton((await buttons.allInnerTexts()).map((t) => t.trim()));
  if (at < 0) return { ok: false, why: 'review_has_no_save' };
  const save = buttons.nth(at);
  let left = 0;
  if (await save.isDisabled()) left = await choose(form);
  for (const box of await form.locator('input[type=checkbox][required]').filter({ visible: true }).all()) await box.check();
  if (await save.isDisabled()) return { ok: false, why: left ? `which_record:${left}` : `button_off:${await save.innerText()}` };
  await save.click();
  await settle(page, { ms: 45_000 });
  const s = await screen(page);
  return { ok: !s.errors.length, why: 'refused' };
}

// jsonb hands keys back in its own order, so compare by content.
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const same = (a, b) => JSON.stringify(sorted(a ?? null)) === JSON.stringify(sorted(b ?? null));

/** After a save: the first keeps ONE new build; every later one changes that
 *  same build and makes no other. `saved` = the id kept before, if any. */
export function keptBuild(before, after, saved = null) {
  const added = after.filter((b) => !before.some((x) => x.id === b.id));
  if (!saved) return added.length === 1 ? { ok: true, id: added[0].id } : { ok: false, why: `kept:${added.length}` };
  if (added.length) return { ok: false, why: 'made_another' };
  const was = before.find((b) => b.id === saved); const now = after.find((b) => b.id === saved);
  if (!now || !was || now.version <= was.version) return { ok: false, why: 'not_changed' };
  return same(was.spec, now.spec) ? { ok: false, why: 'same_content' } : { ok: true, id: saved };
}

/** How many days ahead a build's bills look, read from the bills' own SQL and
 *  no other source's: every distinct window it adds to a date. */
export function billWindows(spec) {
  const days = (spec?.sources || []).map((s) => String(s.sql || '')).filter((q) => /\bpayment_requests(_v)?\b/i.test(q) && /\bdue_date\b/i.test(q))
    .flatMap((q) => [...q.matchAll(/\+\s*(?:interval\s*)?'?(\d+)\b|make_interval\(\s*days\s*=>\s*(\d+)/gi)].map((m) => Number(m[1] ?? m[2])));
  return [...new Set(days)].sort((a, b) => a - b);
}

/** After a reopen: the page read the build saved last, at the version it was
 *  and with the content it was saved with; `billsDue` = the days ahead its
 *  bills must look; and reading it made nothing and changed nothing. */
export function reopenedBuild(before, after, saved, opened, billsDue = null) {
  const last = opened[opened.length - 1];
  const now = after.find((b) => b.id === saved);
  if (!last || last.id !== saved) return { ok: false, why: 'opened_another' };
  if (!now || last.version !== now.version) return { ok: false, why: 'opened_an_older_version' };
  if (after.length !== before.length || before.find((b) => b.id === saved)?.version !== now.version) return { ok: false, why: 'reopening_changed_it' };
  if (!same(last.spec, now.spec)) return { ok: false, why: 'opened_other_content' };
  if (billsDue && billWindows(last.spec).join() !== String(billsDue)) return { ok: false, why: `bills_look_ahead:${billWindows(last.spec).join() || 'unknown'}` };
  return { ok: true };
}

/** One step, exactly as a person would do it. Returns { ok, why }. */
export async function act(page, step, state = {}) {
  if (typeof step === 'string') {
    const box = page.locator('.tc-cmd input');
    await box.fill(step); await box.press('Enter');
    return { ok: await settle(page), why: 'still_reading' };
  }
  if (step.change) {
    const box = visible(page, '[data-build-revise] input').first();
    if (!await box.count()) return { ok: false, why: 'no_build_open' };
    await box.fill(step.change); await box.press('Enter');
    return { ok: await settle(page), why: 'still_reading' };
  }
  if (step.save) {
    const before = await state.builds();
    const b = visible(page, '[data-build-save]').first();
    if (!await b.count()) return { ok: false, why: 'no_build_open' };
    if (await b.isDisabled()) return { ok: false, why: `save_unavailable:${await b.innerText()}` };
    await b.click();
    await settle(page, { ms: 20_000 });
    const word = await visible(page, '[data-build-save]').first().innerText().catch(() => '');
    if (!/saved/i.test(word)) return { ok: false, why: `after_save:${word}` };
    const kept = keptBuild(before, await state.builds(), state.saved);
    if (kept.id) state.saved = kept.id;
    return kept;
  }
  if (step.reopen) {
    if (!state.saved) return { ok: false, why: 'nothing_saved' };
    await state.visit();
    await page.click('.tc-workflows-open');
    await visible(page, '.tc-workflow-nav button').filter({ hasText: /^Boards$/ }).click();
    const before = await state.builds();
    const open = visible(page, `[data-build-row="${state.saved}"] .sb-open`);
    try { await open.first().waitFor({ timeout: 15_000 }); } catch { return { ok: false, why: 'not_in_boards' }; }
    if (await open.count() !== 1) return { ok: false, why: 'listed_twice' };
    state.opened = [];
    await open.click();
    await settle(page, { ms: 30_000 });
    if (!await visible(page, '[data-build-title]').count()) return { ok: false, why: 'did_not_open' };
    return reopenedBuild(before, await state.builds(), state.saved, state.opened, step.billsDue);
  }
  if (step.press) return press(page, step.press);
  throw new Error('week: unknown step');
}

/* ----------------------------------------------------------- the records */

/** What the week's own two users have in this workspace, by table. */
export const OWNED = ['silo_builds', 'payment_requests', 'launch_tasks', 'ad_ideas', 'shipment_bookings'];
export async function owned(admin, company, users, tables = OWNED) {
  const out = {};
  for (const t of OWNED.filter((x) => tables.includes(x))) {
    const rows = await must(admin.from(t).select('id').eq('company_entity_id', company).in('created_by', users).limit(1000), `list ${t}`);
    if (rows.length) out[t] = rows.map((r) => r.id);
  }
  return out;
}

/** Delete exactly the rows listed, still only the two users' own. */
export async function clear(admin, company, users, rows) {
  const left = [];
  for (const [t, ids] of Object.entries(rows)) {
    const { error } = await admin.from(t).delete().eq('company_entity_id', company).in('created_by', users).in('id', ids);
    if (error) left.push(`${t}: ${error.code || error.message}`);
  }
  return left;
}

/** A run starts with nothing of theirs, so what they have at the end is what
 *  it made. Records kept from before stop it, unless `reset` says to drop them. */
export async function startClean(admin, company, users, reset, tables = OWNED) {
  const kept = await owned(admin, company, users, tables);
  const names = Object.entries(kept).map(([t, ids]) => `${ids.length} ${t}`);
  if (!names.length) return;
  if (!reset) throw new Error(`week: the test users still have ${names.join(', ')}; read them, then run with --reset to delete them`);
  const left = await clear(admin, company, users, kept);
  if (left.length) throw new Error(`week: could not delete ${left.join('; ')}`);
  // A list is capped, so look again rather than trust that it held everything.
  if (Object.keys(await owned(admin, company, users, tables)).length) throw new Error('week: the test users still have records after the reset; run it again');
}

const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** A finance desk with something on it: late, due soon, approved, paid. They
 *  belong to the finance user, so `clear` takes them away again. */
export function weekBills(today, friday) {
  const b = (n, vendor, amount, due, status, extra = {}) => ({ invoice_number: `WEEK-${n}`, vendor_name: vendor, amount_due: amount, due_date: due,
    workflow_status: status, completed: false, request_type: 'invoice_vendor_payment', ...extra });
  return [
    b(701, 'BANK Vendor A', 450, addDays(today, -9), 'in_review', { notes_comments: 'Sample packaging, second run' }),
    b(702, 'BANK Freight Co', 1210.55, addDays(today, 2), 'approved', { notes_comments: 'Ocean freight' }),
    b(703, 'BANK Print Shop', 86, addDays(today, 5), 'new', { notes_comments: 'Hang tags' }),
    b(705, 'BANK Freight Co', 640, addDays(friday, 6), 'in_review', { notes_comments: 'Drayage' }),
    b(706, 'BANK Vendor A', 900, addDays(today, -20), 'paid', { completed: true, date_completed: addDays(today, -12) }),
  ];
}
export const weekValues = { late: 'WEEK-701', newbill: 'WEEK-704', booking: 'WEEK-BOOK-801' };
/** A freight booking with an arrival date to take off. */
export const weekBooking = (friday) => ({ booking_ref: weekValues.booking, forwarder: 'BANK Freight Co', mode: 'Ocean', status: 'Booked', eta: addDays(friday, 10) });

/* ------------------------------------------------------------------- run */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { createClient } = await import('@supabase/supabase-js');
  const { chromium } = createRequire(join(here, '../../v2/tests/package.json'))('playwright');
  const url = process.env.SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY; const anon = process.env.SUPABASE_ANON_KEY || publicAnonKey();
  if (!url || !key) throw new Error('week: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  const admin = createClient(url, key, { auth: { persistSession: false } });
  await guard(admin, args.company);

  const people = {};
  for (const who of Object.keys(PEOPLE)) {
    const email = await roleUser(admin, args.company, who, { provision: true, emailDomain: args.emailDomain }, PEOPLE[who]);
    const p = await must(admin.from('profiles').select('id').eq('email', email).limit(1), `find ${who}`);
    if (!p.length) throw new Error(`week: no profile for ${who}`);
    people[who] = { email, id: p[0].id };
  }
  const ids = Object.values(people).map((p) => p.id);
  await startClean(admin, args.company, ids, args.reset);
  const today = new Date().toISOString().slice(0, 10);
  const values = { ...await seed(admin, args.company, true, { approverId: people.finance.id }), ...weekValues };
  await must(admin.from('payment_requests').insert(weekBills(today, nextFriday()).map((r) => ({ ...r, company_entity_id: args.company,
    created_by: people.finance.id, assigned_to: people.finance.id }))), 'seed bills');
  await must(admin.from('shipment_bookings').insert({ ...weekBooking(nextFriday()), company_entity_id: args.company, created_by: people.finance.id }), 'seed booking');

  mkdirSync(args.out, { recursive: true });
  const ref = new URL(url).hostname.split('.')[0];
  const browser = await chromium.launch();
  const chats = [];
  try {
    for (const chat of pick(args.only)) chats.push(await play(browser, { chat, args, admin, url, anon, ref, person: people[chat.who], users: ids, values }));
  } finally {
    await browser.close();
    writeFileSync(join(args.out, 'week.json'), JSON.stringify({ at: new Date().toISOString(), base: args.base, people: PEOPLE, chats }, null, 2));
    const left = await clear(admin, args.company, ids, await owned(admin, args.company, ids));
    await seed(admin, args.company, true, { approverId: people.finance.id });
    if (left.length) console.log(`not cleared: ${left.join('; ')}`);
  }
  const steps = chats.flatMap((c) => c.steps);
  console.log(JSON.stringify({ chats: chats.length, steps: steps.length, failed: steps.filter((s) => !s.ok).length,
    moved_without_press: steps.filter((s) => s.moved.length && !s.pressed).length, refused_calls: steps.reduce((n, s) => n + s.refused_calls.length, 0) }));
}

async function play(browser, { chat, args, admin, url, anon, ref, person, users, values }) {
  const auth = await session(url, anon, admin, person.email, args.company);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'America/Los_Angeles' });
  await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [`sb-${ref}-auth-token`, JSON.stringify(auth)]);
  const page = await ctx.newPage();
  let log = null; const cards = new Map(); let allowRun = new Set();
  const note = (k, v) => { if (log) log[k].push(v); };
  await page.route('**/rest/v1/**', async (route) => {
    const r = route.request();
    if (r.method() === 'OPTIONS') return route.continue();
    const targets = writeTargets(r.method(), r.url(), r.postData(), [args.company, person.id], r.headers().prefer);
    const ok = Array.isArray(targets) ? await allOurs(admin, args.company, users, targets).catch(() => false) : targets;
    if (ok) return route.continue();
    note('refused_calls', r.url().split('/rest/v1/')[1].split('?')[0]); return route.abort();
  });
  await page.route('**/functions/v1/**', (route) => {
    const r = route.request();
    if (r.method() === 'OPTIONS') return route.continue();
    let body = null; try { body = r.postDataJSON(); } catch { /* not JSON: refused below */ }
    if (!mayCall(r.url(), body, allowRun)) { note('refused_calls', r.url().split('/functions/v1/')[1]); return route.abort(); }
    if (/\/silo-chat(\?|$)/.test(r.url()) && body?.request_id) note('request_ids', body.request_id);
    return route.continue();
  });
  page.on('response', async (r) => {
    if (r.status() >= 400 && r.url().startsWith(url)) note('failed_reads', { status: r.status(), url: r.url().slice(url.length, url.length + 200), body: (await r.text().catch(() => '')).slice(0, 300) });
    if (r.request().method() === 'GET' && /\/rest\/v1\/silo_builds\?.*\bid=eq\./.test(r.url())) {
      const b = await r.json().catch(() => null); const row = Array.isArray(b) ? b[0] : b;
      if (row?.id) state.opened.push({ id: row.id, version: row.version, spec: row.spec });
    }
    if (/silo_chat_responses|functions\/v1\/silo-(?:chat|action-run)$/.test(r.url().split('?')[0])) for (const [id, cap] of cardsIn(await r.json().catch(() => null))) cards.set(id, cap);
  });
  page.on('pageerror', (e) => note('page_errors', String(e.message).slice(0, 300)));
  const visit = async () => {
    await page.goto(`${args.base}/v2/today.html?canvas=beacon`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tc-cmd input', { timeout: 45_000 });
    await page.waitForTimeout(3000);
  };
  // The person's builds as the database has them: what a save is judged by.
  const builds = () => must(admin.from('silo_builds').select('id, title, version, spec').eq('company_entity_id', args.company)
    .eq('created_by', person.id).limit(1000), 'list builds');
  const state = { visit, builds, saved: null, opened: [] };
  const out = { id: chat.id, who: chat.who, day: chat.day, steps: [] };
  try {
    await visit();
    for (const [i, raw] of chat.steps.entries()) {
      const step = typeof raw === 'string' ? fill(raw, values) : raw.change ? { ...raw, change: fill(raw.change, values) } : raw;
      log = { request_ids: [], refused_calls: [], failed_reads: [], page_errors: [] };
      const before = await snapshot(admin, args.company);
      allowRun = step.run ? new Set([...cards].filter(([, cap]) => cap === 'create_silo_task').map(([id]) => id)) : new Set();
      const t0 = Date.now();
      let r; try { r = await act(page, step, state); } catch (e) { r = { ok: false, why: `threw:${String(e.message).split('\n')[0].slice(0, 200)}` }; }
      const seconds = Math.round((Date.now() - t0) / 100) / 10;
      const s = await screen(page).catch(() => ({}));
      await page.screenshot({ path: join(args.out, `${chat.id}-${i + 1}.png`) }).catch(() => {});
      const changes = diff(before, await snapshot(admin, args.company));
      const moved = changes.map((c) => `${c.table}:${c.change}`);
      // A press that changed no record did not save, whatever the page says.
      if (step.press && r.ok && !moved.length) r = { ok: false, why: 'nothing_saved' };
      // What each changed record holds now, so a save and its undo can be read.
      const records = [];
      for (const c of changes.filter((x) => x.change !== 'removed').slice(0, 10)) {
        const { data } = await admin.from(c.table).select('*').eq('company_entity_id', args.company).eq('id', c.id).maybeSingle();
        records.push({ ...c, now: data });
      }
      out.steps.push({ step: typeof step === 'string' ? step : { ...step, ...(step.press ? { press: String(step.press) } : {}) },
        ok: r.ok || !!step.quiet, why: r.ok ? null : r.why, seconds, pressed: !!(step.press || step.save), moved, records,
        ...(step.save || step.reopen ? { saved_build: state.saved, builds: await builds(), opened: [...state.opened] } : {}), ...log, ...s });
      console.log(`${chat.id.padEnd(18)} ${i + 1} ${r.ok ? 'ok  ' : 'MISS'} ${seconds}s${r.ok ? '' : ` ${r.why.split(':')[0]}`}${moved.length ? ` moved ${moved.length}` : ''}${log.failed_reads.length ? ` failed reads ${log.failed_reads.length}` : ''}`);
    }
  } catch (e) { out.stopped = String(e.message).slice(0, 300); console.log(`${chat.id} stopped`); }
  await ctx.close();
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e.message || e); process.exit(2); });
}
