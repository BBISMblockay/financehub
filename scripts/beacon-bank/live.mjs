#!/usr/bin/env node
// Plays live/<name>.mjs on the live canvas page, in a browser signed in as one
// of the bank's own users of ONE workspace, on a desktop and then on a phone.
//
//   node scripts/beacon-bank/live.mjs --company <uuid> --email-domain example.com
//        --play ask-about [--base https://…] [--out live-out] [--reset]
//
// A play exports:
//   who                  the bank user it signs in as (a key of week.mjs PEOPLE)
//   seed(ctx)            makes that user's own records, once
//   play(ctx)            does the work, once per view
//   makes                optional: the only tables it writes, so what the user
//                        has in any other is neither in its way nor deleted
//
// The same limits as the week (week-run.mjs): only a workspace that allows the
// bank, only the asking and preparing server calls, only the page's own state
// and records that are the test user's own. One more call is let through:
// silo-action-run mode "fill", which reads with that user's own connections
// and returns values. What the user has is deleted at the end; records left
// from before stop the run unless --reset. The console prints the names of the
// checks and never what was seen, which goes only to --out.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { guard, must, publicAnonKey, roleUser, session } from './run.mjs';
import { PEOPLE } from './week.mjs';
import { OWNED, allOurs, clear, mayCall, owned, settle, startClean, writeTargets } from './week-run.mjs';
import { VIEWS } from './look.mjs';

const here = dirname(fileURLToPath(import.meta.url));

export function parseArgs(argv) {
  const a = { company: null, emailDomain: null, play: null, base: 'https://get-silo.com', out: 'live-out', reset: false };
  const names = { '--company': 'company', '--email-domain': 'emailDomain', '--play': 'play', '--base': 'base', '--out': 'out' };
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--reset') { a.reset = true; i -= 1; continue; }
    const k = names[argv[i]];
    if (!k) throw new Error(`live: unknown argument ${argv[i]}`);
    if (!argv[i + 1]) throw new Error(`live: ${argv[i]} needs a value`);
    a[k] = argv[i + 1];
  }
  for (const k of ['company', 'emailDomain', 'play']) if (!a[k]) throw new Error(`live: ${k} is required`);
  if (!/^[a-z][a-z-]{0,40}$/.test(a.play)) throw new Error('live: --play is the name of a file in live/');
  return a;
}

/** May this server call leave the browser? What the week allows, and a fill. */
export function mayCallLive(url, body) {
  if (mayCall(url, body)) return true;
  return /\/functions\/v1\/silo-action-run(\?|$)/.test(String(url)) && !!body && typeof body === 'object' && body.mode === 'fill' && !body.action_id;
}

/** What a question cost, from its log row and every hold it took. `settled` is
 *  true only when each hold is there once and closed with its price known. */
export async function receipt(admin, company, requestId, { tries = 20, wait = 3000 } = {}) {
  let got = null;
  for (let i = 0; i < tries; i += 1) {
    const [audit] = await must(admin.from('silo_chat_audit_log').select('*').eq('company_entity_id', company).eq('request_id', requestId).limit(2), 'read the log');
    const ids = audit?.diagnostics?.context?.credit_requests || [requestId];
    const holds = await must(admin.from('ai_credit_reservations').select('id, user_id, model, status, outcome, held_micros, charged_micros, provider_cost_micros').in('id', ids), 'read the holds');
    const settled = !!audit && holds.length === ids.length && holds.every((h) => h.status === 'settled' && Number(h.held_micros) === 0 && h.provider_cost_micros !== null);
    got = { audit: audit || null, holds, settled, cents: holds.reduce((n, h) => n + Number(h.provider_cost_micros || 0), 0) / 10_000 };
    if (settled) return got;
    if (i < tries - 1) await new Promise((r) => setTimeout(r, wait));
  }
  return got;
}

/** One view: a fresh sign-in, the guards, and the play. */
async function view(browser, name, { args, admin, url, anon, person, other, script, checks }) {
  const auth = await session(url, anon, admin, person.email, args.company);
  const { dark: _dark, ...opts } = VIEWS[name];
  const ctx = await browser.newContext({ ...opts, deviceScaleFactor: 2, timezoneId: 'America/Los_Angeles', serviceWorkers: 'block' });
  const store = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;
  await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [store, JSON.stringify(auth)]);
  const page = await ctx.newPage();
  const seen = { asks: [], refused: [], failed: [], errors: [] };
  await page.route('**/rest/v1/**', async (route) => {
    const r = route.request();
    if (r.method() === 'OPTIONS') return route.continue();
    const targets = writeTargets(r.method(), r.url(), r.postData(), [args.company, person.id], r.headers().prefer);
    const ok = Array.isArray(targets) ? await allOurs(admin, args.company, [person.id], targets).catch(() => false) : targets;
    if (ok) return route.continue();
    seen.refused.push(new URL(r.url()).pathname); return route.abort();
  });
  await page.route('**/storage/v1/**', (route) => {
    const r = route.request();
    if (['GET', 'HEAD', 'OPTIONS'].includes(r.method()) || new URL(r.url()).pathname.startsWith('/storage/v1/object/sign/')) return route.continue();
    seen.refused.push(new URL(r.url()).pathname); return route.abort();
  });
  await page.route('**/functions/v1/**', (route) => {
    const r = route.request();
    if (r.method() === 'OPTIONS') return route.continue();
    let body = null; try { body = r.postDataJSON(); } catch { /* not JSON: refused below */ }
    if (!mayCallLive(r.url(), body)) { seen.refused.push(new URL(r.url()).pathname); return route.abort(); }
    if (/\/silo-chat(\?|$)/.test(r.url()) && body?.request_id && !seen.asks.some((a) => a.request_id === body.request_id)) seen.asks.push(body);
    return route.continue();
  });
  page.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith(url)) seen.failed.push({ status: r.status(), path: new URL(r.url()).pathname }); });
  page.on('pageerror', (e) => seen.errors.push(String(e.message).slice(0, 300)));
  let shots = 0;
  const check = (what, ok, detail = null) => {
    checks.push({ view: name, what, ok: !!ok, detail });
    console.log(`${name.padEnd(8)} ${ok ? 'pass' : 'FAIL'} ${what}`);
  };
  const shot = (what) => page.screenshot({ path: join(args.out, `${name}-${shots += 1}-${what}.png`) }).catch(() => {});
  const visit = async (query = '') => {
    await page.goto(`${args.base}/v2/today.html?canvas=beacon${query}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tc-cmd input', { timeout: 45_000 });
    await settle(page, { ms: 45_000 });
    return page;
  };
  try {
    await script.play({ page, visit, admin, company: args.company, userId: person.id, view: name, check, shot, other, asks: seen.asks, receipt: (id) => receipt(admin, args.company, id) });
  } catch (e) {
    await shot('stopped');
    check('played to the end', false, String(e.message).slice(0, 600));
  }
  check('no error on the page', !seen.errors.length, seen.errors);
  await ctx.close();
  return seen;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const script = await import(pathToFileURL(join(here, 'live', `${args.play}.mjs`)).href);
  if (!PEOPLE[script.who]) throw new Error('live: the play names nobody the bank has');
  const { createClient } = await import('@supabase/supabase-js');
  const { chromium } = createRequire(join(here, '../../v2/tests/package.json'))('playwright');
  const url = process.env.SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY; const anon = process.env.SUPABASE_ANON_KEY || publicAnonKey();
  if (!url || !key) throw new Error('live: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  const admin = createClient(url, key, { auth: { persistSession: false } });
  await guard(admin, args.company);

  const find = async (who) => {
    const email = await roleUser(admin, args.company, who, { provision: false, emailDomain: args.emailDomain }, PEOPLE[who]);
    const [p] = await must(admin.from('profiles').select('id').eq('email', email).limit(1), `find ${who}`);
    return { email, id: p.id };
  };
  const person = await find(script.who);
  const makes = script.makes || OWNED;
  await startClean(admin, args.company, [person.id], args.reset, makes);
  // A second person of the same workspace, to see what they can read.
  const second = await find(Object.keys(PEOPLE).find((w) => w !== script.who));
  const auth = await session(url, anon, admin, second.email, args.company);
  const other = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${auth.access_token}` } } });

  mkdirSync(args.out, { recursive: true });
  const checks = []; const views = {}; const since = new Date().toISOString();
  const browser = await chromium.launch();
  try {
    await script.seed({ admin, company: args.company, userId: person.id });
    for (const name of ['desktop', 'phone']) views[name] = await view(browser, name, { args, admin, url, anon, person, other, script, checks });
  } finally {
    await browser.close();
    const left = await clear(admin, args.company, [person.id], await owned(admin, args.company, [person.id], makes));
    const { error } = await admin.from('beacon_chats').delete().eq('company_entity_id', args.company).eq('created_by', person.id).gte('created_at', since);
    if (error) left.push(`beacon_chats: ${error.code || error.message}`);
    checks.push({ view: 'after', what: 'its records are gone', ok: !left.length, detail: left });
    writeFileSync(join(args.out, 'live.json'), JSON.stringify({ at: since, play: args.play, base: args.base, checks, views }, null, 2));
  }
  const failed = checks.filter((c) => !c.ok).length;
  console.log(JSON.stringify({ checks: checks.length, failed }));
  if (failed) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message || e); process.exit(2); });
