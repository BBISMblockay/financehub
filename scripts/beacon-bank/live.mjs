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
//   may(rpc, body, ids)  optional: database calls of its own the page may make,
//                        given { users, ours }: the two test users, and the
//                        player's own bills as they are at that moment
//   views                optional: the screens it is played on, by name, in place
//                        of the desktop and the phone
//   raises               optional: its page may raise a new test bill of the
//                        player's own, with its files (mayRaise). What it
//                        would email about that stays refused
//
// The same limits as the week (week-run.mjs): only a workspace that allows the
// bank, only the asking and preparing server calls, only the page's own state
// that is the test user's own. The page may save no business record, whatever
// the week lets it save: a play's bills are made by seed, not by the page. One more call is let through:
// silo-action-run mode "fill", which reads with that user's own connections
// and returns values. What the user has is deleted at the end; records left
// from before stop the run unless --reset. The console prints the names of the
// checks and never what was seen, which goes only to --out.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { guard, must, publicAnonKey, session } from './run.mjs';
import { PEOPLE } from './week.mjs';
import { OWNED, OWN_STATE, READS, allOurs, clear, mayCall, owned, settle, startClean, writeTargets } from './week-run.mjs';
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

/** May this server call leave the browser? What the week allows, a fill, and a brief. */
export function mayCallLive(url, body) {
  if (mayCall(url, body)) return true;
  return /\/functions\/v1\/silo-action-run(\?|$)/.test(String(url)) && !!body && typeof body === 'object' && ['fill', 'brief'].includes(body.mode) && !body.action_id;
}

/** What the page may write in a live play: its reads, and the test user's own
 *  page state. A bill or a review's save, which the week allows, is refused. */
export function writeTargetsLive(method, url, body, self, prefer) {
  if (method === 'GET' || method === 'HEAD') return true;
  const [, rpc, table] = new URL(url).pathname.match(/\/rest\/v1\/(?:rpc\/(\w+)|(\w+))$/) || [];
  return (rpc && READS.has(rpc)) || (table && OWN_STATE.has(table)) ? writeTargets(method, url, body, self, prefer) : false;
}

/** A database call, or a new row ('insert <table>'), the week refuses and this play says it makes. */
export async function mayAlso(script, admin, company, users, method, url, body, prefer = '') {
  const [, rpc, table] = new URL(url).pathname.match(/\/rest\/v1\/(?:rpc\/(\w+)|(\w+))$/) || [], what = rpc || (table && 'insert ' + table);
  if (!script.may || !what || method !== 'POST' || new URL(url).searchParams.has('on_conflict') || /resolution=/.test(prefer)) return false;
  const ours = await must(admin.from('payment_requests').select('id').eq('company_entity_id', company).eq('created_by', users[0]).limit(1000), 'read the test\'s bills');
  return script.may(what, JSON.parse(body || '{}'), { users, company, ours: ours.map((r) => r.id) }) === true;
}

const BUCKET = 'payment-request-files';
const bills = async (admin, company, user) => (await must(admin.from('payment_requests').select('id').eq('company_entity_id', company).eq('created_by', user).limit(1000), 'read the test\'s bills')).map((r) => r.id);

/** Raising a bill, for a play that says so: one new bill of the player's own,
 *  marked as the test's and waiting for approval, and files on a bill that is
 *  already theirs. Never a change to one, and never over a file. */
export async function mayRaise(script, admin, company, user, method, url, body, headers = {}) {
  if (!script.raises || method !== 'POST') return false;
  const { pathname, searchParams } = new URL(url), [, table] = pathname.match(/\/rest\/v1\/(\w+)$/) || [], [, folder] = pathname.match(/\/storage\/v1\/object\/payment-request-files\/([0-9a-f-]{36})\/[^/]+$/) || [];
  if (folder) return headers['x-upsert'] !== 'true' && (await bills(admin, company, user)).includes(folder);
  if (/resolution=/.test(headers.prefer || '') || searchParams.has('on_conflict')) return false;
  if (table !== 'payment_requests' && table !== 'payment_request_files') return false;
  const row = JSON.parse(body);
  if (!row || Array.isArray(row) || row.company_entity_id !== company || row.created_by !== user) return false;
  if (table === 'payment_request_files') return (await bills(admin, company, user)).includes(row.payment_request_id);
  return row.workflow_status === 'new' && !row.completed && !row.melio_forwarded_at && /^WEEK-\d+$/.test(row.invoice_number || '');
}
/** The files of these bills, out of storage, until none is listed: deleting a
 *  bill leaves them. Returns the bills that still have some, which must stay,
 *  since only their ids say where those files are. */
export async function dropFiles(admin, ids) {
  const kept = [];
  for (const id of ids) {
    let empty = false;
    for (let i = 0; i < 20 && !empty; i += 1) {
      const { data, error } = await admin.storage.from(BUCKET).list(id, { limit: 100 });
      if (error || !data) break;
      if (!data.length) { empty = true; break; }
      if ((await admin.storage.from(BUCKET).remove(data.map((f) => `${id}/${f.name}`))).error) break;
    }
    if (!empty) kept.push(id);
  }
  return kept;
}
/** What the player has, gone, files first. Returns what is left. */
export async function finish(admin, company, user, makes, raises) {
  const rows = await owned(admin, company, [user], makes), kept = raises ? await dropFiles(admin, rows.payment_requests || []) : [];
  if (kept.length) rows.payment_requests = rows.payment_requests.filter((id) => !kept.includes(id));
  return [...await clear(admin, company, [user], rows), ...(kept.length ? [`${kept.length} bills kept: their files could not be deleted`] : [])];
}

/** One of the bank's users as it stands. A live play changes nobody: a user
 *  who is missing, belongs to another workspace as well or no longer has the
 *  department played stops it. */
export async function person(admin, company, who, emailDomain) {
  const email = `bank-${who}@${emailDomain}`;
  const [p] = await must(admin.from('profiles').select('id, department').eq('email', email).limit(1), `find ${who}`);
  if (!p) throw new Error(`live: this workspace has no ${who} user; play the week once first`);
  const of = await must(admin.from('entity_memberships').select('entity_id').eq('user_id', p.id).limit(5), `find the memberships of ${who}`);
  if (of.length !== 1 || of[0].entity_id !== company) throw new Error(`live: the ${who} user must belong to this workspace and no other`);
  if (p.department !== PEOPLE[who].department) throw new Error(`live: the ${who} user is no longer in ${PEOPLE[who].department}`);
  return { email, id: p.id };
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
async function view(browser, name, { args, admin, url, anon, person: me, second, other, script, checks }) {
  const auth = await session(url, anon, admin, me.email, args.company);
  const { dark: _dark, ...opts } = (script.views || VIEWS)[name];
  const ctx = await browser.newContext({ ...opts, deviceScaleFactor: 2, timezoneId: 'America/Los_Angeles', serviceWorkers: 'block' });
  const store = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;
  await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [store, JSON.stringify(auth)]);
  const page = await ctx.newPage();
  const seen = { asks: [], refused: [], failed: [], errors: [] };
  await page.route('**/rest/v1/**', async (route) => {
    const r = route.request();
    if (r.method() === 'OPTIONS') return route.continue();
    const targets = writeTargetsLive(r.method(), r.url(), r.postData(), [args.company, me.id], r.headers().prefer);
    const ok = Array.isArray(targets) ? await allOurs(admin, args.company, [me.id], targets).catch(() => false)
      : targets || await mayAlso(script, admin, args.company, [me.id, second.id], r.method(), r.url(), r.postData(), r.headers().prefer).catch(() => false)
        || await mayRaise(script, admin, args.company, me.id, r.method(), r.url(), r.postData(), r.headers()).catch(() => false);
    if (ok) return route.continue();
    seen.refused.push(new URL(r.url()).pathname); return route.abort();
  });
  await page.route('**/storage/v1/**', async (route) => {
    const r = route.request();
    if (['GET', 'HEAD', 'OPTIONS'].includes(r.method()) || new URL(r.url()).pathname.startsWith('/storage/v1/object/sign/')
      || await mayRaise(script, admin, args.company, me.id, r.method(), r.url(), null, r.headers()).catch(() => false)) return route.continue();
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
    await script.play({ page, visit, admin, company: args.company, userId: me.id, view: name, check, shot, other, otherId: second.id, asks: seen.asks, refused: seen.refused, receipt: (id) => receipt(admin, args.company, id) });
  } catch (e) {
    await shot('stopped');
    check('played to the end', false, String(e.message).slice(0, 600));
  }
  check('no error on the page', !seen.errors.length, seen.errors);
  await ctx.close();
  return seen;
}

/** The player and a second person of the same workspace, to see what they can
 *  read. Both are known to be right before anything is cleared. */
export async function begin(admin, args, script) {
  const me = await person(admin, args.company, script.who, args.emailDomain);
  const second = await person(admin, args.company, Object.keys(PEOPLE).find((w) => w !== script.who), args.emailDomain);
  const makes = script.makes || OWNED;
  if (script.raises && args.reset && (await dropFiles(admin, await bills(admin, args.company, me.id))).length) throw new Error('live: the files of an earlier run could not be deleted; run it again');
  await startClean(admin, args.company, [me.id], args.reset, makes);
  return { me, second, makes };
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

  const { me, second, makes } = await begin(admin, args, script);
  const auth = await session(url, anon, admin, second.email, args.company);
  const other = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${auth.access_token}` } } });

  mkdirSync(args.out, { recursive: true });
  const checks = []; const views = {}; const since = new Date().toISOString();
  const browser = await chromium.launch();
  try {
    await script.seed({ admin, company: args.company, userId: me.id });
    for (const name of Object.keys(script.views || { desktop: 1, phone: 1 })) views[name] = await view(browser, name, { args, admin, url, anon, person: me, second, other, script, checks });
  } finally {
    await browser.close();
    const left = await finish(admin, args.company, me.id, makes, script.raises);
    const { error } = await admin.from('beacon_chats').delete().eq('company_entity_id', args.company).eq('created_by', me.id).gte('created_at', since);
    if (error) left.push(`beacon_chats: ${error.code || error.message}`);
    const still = await owned(admin, args.company, [me.id], makes).catch(() => null), kept = still && Object.values(still).reduce((n, ids) => n + ids.length, 0);
    if (kept !== 0) left.push(still ? `${kept} still there` : 'could not be read again');
    checks.push({ view: 'after', what: 'its records are gone', ok: !left.length, detail: left });
    console.log(`after    ${left.length ? 'FAIL' : 'pass'} its records are gone`);
    writeFileSync(join(args.out, 'live.json'), JSON.stringify({ at: since, play: args.play, base: args.base, checks, views }, null, 2));
  }
  const failed = checks.filter((c) => !c.ok).length;
  console.log(JSON.stringify({ checks: checks.length, failed }));
  if (failed) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message || e); process.exit(2); });
