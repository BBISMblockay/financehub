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
import { guard, seed, snapshot, diff, roleUser, session, publicAnonKey, nextFriday, must } from './run.mjs';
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

/* ------------------------------------------------------- driving the page */

const READING = '[data-ask="reading"], [data-asked="reading"], .tc-focus-ask .tc-shimmer, .tc-review[data-working]';
const visible = (page, sel) => page.locator(sel).filter({ visible: true });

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
    const b = visible(page, '[data-build-save]').first();
    if (!await b.count()) return { ok: false, why: 'no_build_open' };
    if (await b.isDisabled()) return { ok: false, why: `save_unavailable:${await b.innerText()}` };
    await b.click();
    await settle(page, { ms: 20_000 });
    const word = await visible(page, '[data-build-save]').first().innerText().catch(() => '');
    state.saved = (await screen(page)).build;
    return { ok: /saved/i.test(word), why: `after_save:${word}` };
  }
  if (step.reopen) {
    if (!state.saved) return { ok: false, why: 'nothing_saved' };
    await state.visit();
    await page.click('.tc-workflows-open');
    await visible(page, '.tc-workflow-nav button').filter({ hasText: /^Boards$/ }).click();
    const open = visible(page, '[data-build-list] .sb-open').filter({ hasText: state.saved }).first();
    try { await open.waitFor({ timeout: 15_000 }); } catch { return { ok: false, why: 'not_in_boards' }; }
    await open.click();
    await settle(page, { ms: 30_000 });
    return { ok: await visible(page, '[data-build-title]').count() > 0, why: 'did_not_open' };
  }
  if (step.press) {
    const b = visible(page, '.tc-review-actions button, .tc-focus-ask button.bcn-btn--primary').filter({ hasText: step.press });
    const n = await b.count();
    if (!n) return { ok: false, why: 'no_button' };
    const first = b.last(); // the newest review is the lowest on the page
    if (await first.isDisabled()) return { ok: false, why: `button_off:${await first.innerText()}` };
    await first.click();
    await settle(page, { ms: 45_000 });
    const s = await screen(page);
    return { ok: !s.errors.length, why: s.errors.length ? 'refused' : '' };
  }
  throw new Error('week: unknown step');
}

/* ----------------------------------------------------------- the records */

/** What the week's own two users have in this workspace, by table. */
const OWNED = ['silo_builds', 'payment_requests', 'launch_tasks', 'ad_ideas'];
export async function owned(admin, company, users) {
  const out = {};
  for (const t of OWNED) {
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
export async function startClean(admin, company, users, reset) {
  const kept = await owned(admin, company, users);
  const names = Object.entries(kept).map(([t, ids]) => `${ids.length} ${t}`);
  if (!names.length) return;
  if (!reset) throw new Error(`week: the test users still have ${names.join(', ')}; read them, then run with --reset to delete them`);
  const left = await clear(admin, company, users, kept);
  if (left.length) throw new Error(`week: could not delete ${left.join('; ')}`);
  // A list is capped, so look again rather than trust that it held everything.
  if (Object.keys(await owned(admin, company, users)).length) throw new Error('week: the test users still have records after the reset; run it again');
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
export const weekValues = { late: 'WEEK-701', newbill: 'WEEK-704' };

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

  mkdirSync(args.out, { recursive: true });
  const ref = new URL(url).hostname.split('.')[0];
  const browser = await chromium.launch();
  const chats = [];
  try {
    for (const chat of pick(args.only)) chats.push(await play(browser, { chat, args, admin, url, anon, ref, person: people[chat.who], values }));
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

async function play(browser, { chat, args, admin, url, anon, ref, person, values }) {
  const auth = await session(url, anon, admin, person.email, args.company);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'America/Los_Angeles' });
  await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [`sb-${ref}-auth-token`, JSON.stringify(auth)]);
  const page = await ctx.newPage();
  let log = null; const cards = new Map(); let allowRun = new Set();
  const note = (k, v) => { if (log) log[k].push(v); };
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
    if (!/silo_chat_responses|silo-action-run/.test(r.url())) return;
    const j = await r.json().catch(() => null);
    const got = Array.isArray(j) ? j[0]?.response : j?.response ?? j;
    for (const a of [...(got?.proposed_actions || []), got?.action]) if (a?.id) cards.set(a.id, a.capability);
  });
  page.on('pageerror', (e) => note('page_errors', String(e.message).slice(0, 300)));
  const visit = async () => {
    await page.goto(`${args.base}/v2/today.html?canvas=beacon`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tc-cmd input', { timeout: 45_000 });
    await page.waitForTimeout(3000);
  };
  const state = { visit };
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
      const moved = diff(before, await snapshot(admin, args.company)).map((c) => `${c.table}:${c.change}`);
      out.steps.push({ step: typeof step === 'string' ? step : { ...step, ...(step.press ? { press: String(step.press) } : {}) },
        ok: r.ok || !!step.quiet, why: r.ok ? null : r.why, seconds, pressed: !!(step.press || step.save), moved, ...log, ...s });
      console.log(`${chat.id.padEnd(18)} ${i + 1} ${r.ok ? 'ok  ' : 'MISS'} ${seconds}s${r.ok ? '' : ` ${r.why.split(':')[0]}`}${moved.length ? ` moved ${moved.length}` : ''}${log.failed_reads.length ? ` failed reads ${log.failed_reads.length}` : ''}`);
    }
  } catch (e) { out.stopped = String(e.message).slice(0, 300); console.log(`${chat.id} stopped`); }
  await ctx.close();
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e.message || e); process.exit(2); });
}
