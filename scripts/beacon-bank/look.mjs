#!/usr/bin/env node
// Walks the live canvas signed in as the bank's finance user, first as it is
// and then with a branch's stylesheet laid over it, and says what differs.
//
//   node scripts/beacon-bank/look.mjs --company <uuid> --email-domain example.com
//        --sheet canvas.css [--base https://…] [--out look-out]
//
// A stylesheet may move and recolour things. It may not take a control away,
// rename or reorder one, make a press smaller than a finger, or ask the server
// for anything new, so each of those is compared screen by screen.
//
// Reading only: the browser may read the database and nothing else. Every edge
// function, every write and every upload is refused before it is sent. What
// the screens hold goes only to --out; the console prints counts.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { guard, must, publicAnonKey, session } from './run.mjs';
import { PEOPLE } from './week.mjs';
import { settle, writeTargets } from './week-run.mjs';

export const VIEWS = {
  desktop: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  dark: { viewport: { width: 1440, height: 900 }, dark: true },
};
/** The stylesheet the page links last: the preview is served as its ending. */
const LAST = '**/v2/canvas-design.css*';

export function parseArgs(argv) {
  const a = { company: null, emailDomain: null, sheet: null, base: 'https://get-silo.com', out: 'look-out' };
  const names = { '--company': 'company', '--email-domain': 'emailDomain', '--sheet': 'sheet', '--base': 'base', '--out': 'out' };
  for (let i = 0; i < argv.length; i += 2) {
    const k = names[argv[i]];
    if (!k) throw new Error(`look: unknown argument ${argv[i]}`);
    if (!argv[i + 1]) throw new Error(`look: ${argv[i]} needs a value`);
    a[k] = argv[i + 1];
  }
  for (const k of ['company', 'emailDomain', 'sheet']) if (!a[k]) throw new Error(`look: ${k} is required`);
  return a;
}

/** A stylesheet that can fetch something could send what the page shows, so
 *  one that names any address, or hides one in an escape, is refused. Its
 *  comments are read too: telling a comment from a quoted one is a parser's
 *  job, and a wrong guess would let an address through. */
export function safeSheet(css) {
  if (!css.trim()) throw new Error('look: the stylesheet is empty');
  if (/\\|@import|url\s*\(|image-set|src\s*\(|:\/\//i.test(css)) throw new Error('look: the stylesheet may not load anything');
  return css;
}

/** The bank's finance user as it stands. A look changes nobody: one that is
 *  missing, or no longer in finance, stops it instead of being put right. */
export async function reader(admin, company, emailDomain) {
  const email = `bank-finance@${emailDomain}`;
  const who = await must(admin.from('profiles').select('id, department').eq('email', email).limit(1), 'find the finance user');
  if (!who.length) throw new Error('look: this workspace has no bank finance user; play the week once first');
  const member = await must(admin.from('entity_memberships').select('role').eq('entity_id', company).eq('user_id', who[0].id).limit(1), 'find its membership');
  if (!member.length) throw new Error('look: the bank finance user is not a member of this workspace');
  if (who[0].department !== PEOPLE.finance.department) throw new Error('look: the bank finance user is no longer in finance');
  return email;
}

/** May the previewed page reach this address? Only where the page itself goes
 *  without the stylesheet, whatever the stylesheet says. */
export const sameReach = (url, origins) => /^(data|blob|about):/.test(url) || origins.has(new URL(url).origin);

/** A tracker and a board to look at when the bank has none, given to the page in
 *  the browser and written nowhere. Their figures are read live, as the reader. */
export function samples(company, user) {
  const own = { company_entity_id: company, created_by: user, updated_at: '2026-12-29T12:00:00Z' };
  const board = '00000000-0000-4000-8000-00000000b0a2'; const mine = `company_entity_id = '${company}'`;
  const columns = [['Vendor', 'text', 'vendor_name'], ['Invoice', 'text', 'invoice_number'], ['Amount', 'money', 'amount_due'], ['Due', 'date', 'due_date'], ['Status', 'choice'], ['Notes', 'text']]
    .map(([name, type, field]) => ({ name, type, ...(field ? { field } : {}), ...(type === 'choice' ? { options: ['Open', 'Done'] } : {}) }));
  const widget = (id, title, visual_type, visual_config, layout, query_sql, i) => ({ id: `${board.slice(0, -1)}${id}`, dashboard_id: board, company_entity_id: company, title, visual_type, visual_config, layout, sort_order: i,
    report_id: `${board.slice(0, -1)}${id}`, report_title: title, query_sql, query_index: 0, report_query_count: 1, report_source: 'user', report_visibility: 'company', report_columns_metadata: null, report_parameters: null });
  const bills = `select id as bill_id, vendor_name, invoice_number, amount_due, due_date from payment_requests where ${mine} order by due_date desc nulls last limit 6`;
  return {
    silo_builds: [{ id: '00000000-0000-4000-8000-00000000b0a1', ...own, title: 'Sample bills', version: 1, shared: false, schedule: { cadence: 'daily', at: '07:00', mode: 'append' }, next_run_at: null, rows: [],
      spec: { sources: [{ id: 'S1', kind: 'sql', sql: bills }], blocks: [{ type: 'grid', title: 'Bills', source: 'S1', key: 'bill_id', columns }] } }],
    dashboards_v: [{ id: board, ...own, name: 'Sample board', description: null, visibility: 'private', source: 'user', created_by_name: 'Sample', filter_state: {}, widget_count: 2 }],
    dashboard_widgets_v: [widget('3', 'Bills', 'kpi', { y_field: 'bills', aggregate: 'sum' }, { x: 0, y: 0, w: 4, h: 2 }, `select count(*) as bills from payment_requests where ${mine}`, 0),
      widget('4', 'Bills by status', 'table', {}, { x: 0, y: 2, w: 12, h: 5 }, `select workflow_status::text as status, count(*) as bills from payment_requests where ${mine} group by 1`, 1)],
  };
}

/** What a read that came back empty is given instead: the samples its own
 *  filters ask for, or null when there are none for it. A filter it cannot
 *  read matches nothing: a sample must never answer for a real record. */
export function filled(url, got, all) {
  const u = new URL(url); const rows = all[u.pathname.replace('/rest/v1/', '')];
  if (!rows || !Array.isArray(got) || got.length) return null;
  const fits = rows.filter((r) => [...u.searchParams].every(([k, v]) => {
    if (['select', 'order', 'limit', 'offset'].includes(k)) return true;
    const eq = v.match(/^eq\.(.*)$/); const one = v.match(/^in\.\((.*)\)$/);
    return eq ? String(r[k]) === eq[1] : one ? one[1].split(',').map((x) => x.replace(/"/g, '')).includes(String(r[k])) : false;
  }));
  return fits.length ? fits : null;
}

/** May this request leave the browser? Reads only. */
export function mayRead(method, url, body = null) {
  const path = new URL(url).pathname;
  if (path.startsWith('/functions/v1/')) return false;
  if (path.startsWith('/storage/v1/')) return method === 'GET' || method === 'HEAD' || (method === 'POST' && path.startsWith('/storage/v1/object/sign/'));
  if (path.startsWith('/rest/v1/')) return method === 'GET' || method === 'HEAD' || (/\/rpc\/(?!silo_today_read_)/.test(path) && writeTargets(method, url, body) === true);
  return true;
}

/** One request, without what differs between two visits (ids made on the spot, clock times). */
export function requestKey(method, url, body = null) {
  const u = new URL(url);
  return `${method} ${u.pathname}${u.search} ${body || ''}`.trim()
    .replace(/\d{4}-\d\d-\d\d(T|%20| )\d\d(:|%3A)\d\d((:|%3A)\d\d)?(\.\d+)?(Z|(\+|%2B|-)\d\d(:|%3A)?\d\d)?/gi, '<time>')
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '<id>');
}

/** Everything a person can press or type in, in order, and the words too faint to read. */
export function look(page) {
  return page.evaluate(() => {
    const cv = document.createElement('canvas'); cv.width = 1; cv.height = 1;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    const px = (v) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = v; cx.fillRect(0, 0, 1, 1); return [...cx.getImageData(0, 0, 1, 1).data]; };
    const over = (f, b) => [0, 1, 2].map((i) => f[i] * f[3] / 255 + b[i] * (1 - f[3] / 255)).concat(255);
    const lum = (c) => [0.2126, 0.7152, 0.0722].reduce((n, k, i) => { const v = c[i] / 255; return n + k * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); }, 0);
    const under = (e) => {
      const all = [];
      for (let n = e; n; n = n.parentElement) { const b = px(getComputedStyle(n).backgroundColor); if (b[3]) all.push(b); if (b[3] === 255) break; }
      return all.reverse().reduce((r, b) => over(b, r), [255, 255, 255, 255]);
    };
    // A control that fades in under the mouse is still there for the keyboard; its words are judged when they show.
    const seen = (e, faded = false) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && e.checkVisibility({ visibilityProperty: true, opacityProperty: !faded }); };
    const words = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const open = document.querySelector('dialog[open]');
    const root = open || document.querySelector('.tc-wrap') || document.body;
    const controls = [...root.querySelectorAll('button, a[href], input, select, textarea, summary, [role="button"], [tabindex="0"], [contenteditable="true"]')].filter((e) => seen(e, true)).map((e) => {
      const r = e.getBoundingClientRect();
      const name = words(e.getAttribute('aria-label') || e.textContent || e.getAttribute('placeholder') || e.title);
      return { what: e.tagName.toLowerCase(), name: name.replace(/\b\d{1,2}:\d\d ?(AM|PM)\b/gi, '<time>').slice(0, 120), off: !!e.disabled, deaf: getComputedStyle(e).pointerEvents === 'none', w: Math.round(r.width), h: Math.round(r.height) };
    });
    const faint = [];
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const text = words(walk.currentNode.textContent); const e = walk.currentNode.parentElement;
      if (!text || !seen(e) || e.closest(':disabled, svg, [aria-hidden="true"], script, style') || !parseFloat(getComputedStyle(e).fontSize)) continue;
      const b = under(e); const x = lum(over(px(getComputedStyle(e).color), b)); const y = lum(b);
      const ratio = (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
      if (ratio < 4.5) faint.push({ text: text.slice(0, 40), on: String(e.className.baseVal ?? e.className).slice(0, 60), ratio: Math.round(ratio * 100) / 100 });
    }
    return { controls, faint, sideways: document.documentElement.scrollWidth > innerWidth + 1 };
  });
}

/** Was this screen really seen, both times? '' = yes. A screen this workspace
 *  has nothing for is named, never counted as a match. */
export const unseen = (was, now) => (was.absent && now.absent ? 'nothing here to open' : '');

/** What the stylesheet changed that a stylesheet may not. [] = nothing. */
export function differences(was, now, { phone = false } = {}) {
  const out = [];
  if (was.reached !== now.reached) return [now.reached ? 'opened only with the stylesheet' : 'no longer opens'];
  if (!was.reached) return was.absent && now.absent ? [] : ['did not open'];
  if (!was.settled || !now.settled) return ['never stopped changing, so nothing was compared'];
  const say = (c) => `${c.what} "${c.name}"${c.off ? ' (off)' : ''}${c.deaf ? ' (cannot be pressed)' : ''}`;
  const a = was.controls.map(say); const b = now.controls.map(say);
  if (a.join('\n') !== b.join('\n')) {
    const at = a.findIndex((x, i) => x !== b[i]);
    out.push(`controls differ from number ${(at < 0 ? a.length : at) + 1}: ${a[at] || 'none'} is now ${b[at < 0 ? a.length : at] || 'none'}`);
  } else if (phone) {
    now.controls.forEach((c, i) => { const p = was.controls[i]; if ((c.h < 44 && c.h < p.h) || (c.w < 44 && c.w < p.w)) out.push(`smaller press: ${say(c)} ${p.w}x${p.h} to ${c.w}x${c.h}`); });
  }
  const asked = new Set(was.requests); const asks = new Set(now.requests);
  for (const r of asks) if (!asked.has(r)) out.push(`new request: ${r}`);
  for (const r of asked) if (!asks.has(r)) out.push(`request gone: ${r}`);
  const key = (f) => `${f.on}|${f.text}`; const before = new Map(was.faint.map((f) => [key(f), f.ratio]));
  for (const f of now.faint) if (!(before.get(key(f)) <= f.ratio)) out.push(`too faint: "${f.text}" ${f.ratio}`);
  if (now.sideways && !was.sideways) out.push('scrolls sideways');
  return out;
}

const shown = (page, sel) => page.locator(sel).filter({ visible: true });
/** Press a header button, or the row that stands for it on a phone. */
async function header(page, sel, name) {
  if (await shown(page, sel).count()) return shown(page, sel).first().click();
  await shown(page, '[data-pal-open]').first().click();
  await shown(page, 'dialog[open] button').filter({ hasText: name }).first().click();
}
export const library = async (page) => {
  await header(page, '.tc-workflows-open', /^Library/);
  await shown(page, '.tc-workflow-nav button').filter({ hasText: /^Boards$/ }).click();
  await shown(page, '[data-build-list]').first().waitFor({ timeout: 15_000 });
};
/** Open the first of these, or say that this workspace has none. */
const first = async (page, sel) => {
  const one = shown(page, sel).first();
  try { await one.waitFor({ timeout: 15_000 }); } catch { throw Object.assign(new Error('none'), { absent: true }); }
  await one.click();
};
const chats = (page) => header(page, '[data-chats-toggle]', /^Chats/);
const tracker = async (page) => { await library(page); await first(page, '[data-build-row] .sb-open'); };

/** The screens, each reached from a fresh visit so one cannot change the next:
 *  how to get there, and what is on the page once there. */
export const SCREENS = {
  home: { go: async () => {}, at: '.tc-beacon-landing, .sf-home' },
  item: { go: (page) => first(page, '.sf-row, .sf-lead [data-details], .tc-beacon-queue-row'), at: '.sf-in, .tc-focus-story, .tc-sheet' },
  map: { go: (page) => page.click('[data-canvas-map]'), at: 'dialog[open]' },
  chats: { go: chats, at: '[data-chats]' },
  chat: { go: async (page) => { await chats(page); await first(page, '[data-chat]'); }, at: '.tc-focus-ask' },
  library: { go: library, at: '[data-build-list]' },
  board: { go: async (page) => { await library(page); await first(page, '[data-board-row] .sb-open'); }, at: '#grid .dw' },
  tracker: { go: tracker, at: '[data-build-title]' },
  row: { go: async (page) => { await tracker(page); await settle(page, { ms: 20_000 }); await first(page, '[data-build-grid] .tc-row-open'); }, at: '.tc-row-detail' },
};

/** One screen, reached and measured. `visit` opens the canvas and returns its
 *  page; `requests` is filled by whoever listens. */
export async function reach(name, visit, requests, { ms = 45_000 } = {}) {
  requests.length = 0;
  const page = await visit();
  let reached = true; let absent = false;
  try {
    await SCREENS[name].go(page);
    await shown(page, SCREENS[name].at).first().waitFor({ timeout: 20_000 });
  } catch (e) { reached = false; absent = !!e.absent; }
  // Where the last press left the mouse is not part of the screen.
  await page.mouse.move(0, 0);
  const settled = await settle(page, { ms });
  return { reached, absent, settled, requests: [...new Set(requests)].sort(), ...(await look(page)) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sheet = safeSheet(readFileSync(args.sheet, 'utf8'));
  const { createClient } = await import('@supabase/supabase-js');
  const { chromium } = createRequire(join(dirname(fileURLToPath(import.meta.url)), '../../v2/tests/package.json'))('playwright');
  const url = process.env.SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY; const anon = process.env.SUPABASE_ANON_KEY || publicAnonKey();
  if (!url || !key) throw new Error('look: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  const admin = createClient(url, key, { auth: { persistSession: false } });
  await guard(admin, args.company);
  const email = await reader(admin, args.company, args.emailDomain);
  const store = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;
  mkdirSync(args.out, { recursive: true });
  const browser = await chromium.launch();
  const report = { at: new Date().toISOString(), base: args.base, samples: new Set(), views: {} };
  let problems = 0; const notChecked = [];
  try {
    for (const [view, { dark, ...opts }] of Object.entries(VIEWS)) {
      const auth = await session(url, anon, admin, email, args.company);
      const sample = samples(args.company, auth.user.id);
      const origins = new Set([new URL(args.base).origin, new URL(url).origin]);
      const open = async (previewed) => {
        const ctx = await browser.newContext({ ...opts, deviceScaleFactor: 2, colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce', timezoneId: 'America/Los_Angeles', serviceWorkers: 'block' });
        await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [store, JSON.stringify(auth)]);
        const page = await ctx.newPage(); const requests = []; const strays = []; let laid = 0;
        // Playwright asks the newest route first, so what is not the server's comes here.
        await page.route('**/*', (route) => {
          const to = route.request().url();
          if (!previewed) { if (/^https?:/.test(to)) origins.add(new URL(to).origin); return route.continue(); }
          if (sameReach(to, origins)) return route.continue();
          strays.push(new URL(to).origin); return route.abort();
        });
        await page.route(`${url}/**`, (route) => {
          const r = route.request();
          if (r.method() === 'OPTIONS') return route.continue();
          requests.push(requestKey(r.method(), r.url(), r.postData()));
          return mayRead(r.method(), r.url(), r.postData()) ? route.continue() : route.abort();
        });
        for (const table of Object.keys(sample)) {
          await page.route((to) => to.pathname === `/rest/v1/${table}`, async (route) => {
            const r = route.request();
            if (r.method() !== 'GET') return route.fallback();
            requests.push(requestKey('GET', r.url()));
            const response = await route.fetch(); const got = await response.json().catch(() => null);
            const more = response.ok() ? filled(r.url(), got, sample) : null;
            if (more) report.samples.add(table);
            return route.fulfill(more ? { response, json: more } : { response });
          });
        }
        if (previewed) {
          await page.route(LAST, async (route) => {
            const got = await route.fetch(); laid += 1;
            await route.fulfill({ response: got, body: `${await got.text()}\n${sheet}` });
          });
        }
        const visit = async () => {
          await page.goto(`${args.base}/v2/today.html?canvas=beacon`, { waitUntil: 'domcontentloaded' });
          await page.waitForSelector('.tc-cmd input', { timeout: 45_000 });
          if (dark) await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
          await settle(page, { ms: 45_000 });
          if (previewed && !laid) throw new Error('look: the page did not load the stylesheet the preview is laid over');
          return page;
        };
        return { page, requests, strays, visit, close: () => ctx.close() };
      };
      const was = await open(false); const now = await open(true);
      report.views[view] = {};
      for (const name of Object.keys(SCREENS)) {
        const a = await reach(name, was.visit, was.requests); await was.page.screenshot({ path: join(args.out, `${view}-${name}-was.png`) });
        const b = await reach(name, now.visit, now.requests); await now.page.screenshot({ path: join(args.out, `${view}-${name}-now.png`) });
        const found = differences(a, b, { phone: view === 'phone' });
        for (const to of new Set(now.strays.splice(0))) found.push(`tried to reach ${to}`);
        const gap = unseen(a, b); if (gap) notChecked.push(`${view} ${name}`);
        report.views[view][name] = { was: a, now: b, found, gap }; problems += found.length;
        console.log(`${view.padEnd(8)} ${name.padEnd(8)} ${gap ? `NOT CHECKED: ${gap}` : `${a.controls.length} controls, ${a.requests.length} requests, ${found.length} differences`}`);
      }
      await was.close(); await now.close();
    }
  } finally {
    await browser.close();
    writeFileSync(join(args.out, 'look.json'), JSON.stringify({ ...report, samples: [...report.samples] }, null, 2));
  }
  console.log(JSON.stringify({ problems, not_checked: notChecked, samples: [...report.samples] }));
  // A screen nobody saw is not a pass.
  if (problems || notChecked.length) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message || e); process.exit(2); });
