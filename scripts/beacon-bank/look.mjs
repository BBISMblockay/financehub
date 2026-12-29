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
import { guard, publicAnonKey, roleUser, session } from './run.mjs';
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
 *  one that names any address, or hides one in an escape, is refused. */
export function safeSheet(css) {
  if (!css.trim()) throw new Error('look: the stylesheet is empty');
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  if (/\\|@import|url\s*\(|image-set|src\s*\(|:\/\//i.test(bare)) throw new Error('look: the stylesheet may not load anything');
  return css;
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
      return { what: e.tagName.toLowerCase(), name: name.replace(/\b\d{1,2}:\d\d ?(AM|PM)\b/gi, '<time>').slice(0, 120), off: !!e.disabled, w: Math.round(r.width), h: Math.round(r.height) };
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

/** What the stylesheet changed that a stylesheet may not. [] = nothing. */
export function differences(was, now, { phone = false } = {}) {
  const out = [];
  if (was.reached !== now.reached) return [now.reached ? 'opened only with the stylesheet' : 'no longer opens'];
  const say = (c) => `${c.what} "${c.name}"${c.off ? ' (off)' : ''}`;
  const a = was.controls.map(say); const b = now.controls.map(say);
  if (a.join('\n') !== b.join('\n')) {
    const at = a.findIndex((x, i) => x !== b[i]);
    out.push(`controls differ from number ${(at < 0 ? a.length : at) + 1}: ${a[at] || 'none'} is now ${b[at < 0 ? a.length : at] || 'none'}`);
  } else if (phone) {
    now.controls.forEach((c, i) => { const p = was.controls[i]; if (c.h < 44 && c.h < p.h) out.push(`smaller press: ${say(c)} ${p.h} to ${c.h}`); });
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
const library = async (page, tab) => {
  await header(page, '.tc-workflows-open', /^Library/);
  await shown(page, '.tc-workflow-nav button').filter({ hasText: new RegExp(`^${tab}$`) }).click();
};
const first = async (page, sel) => { const one = shown(page, sel).first(); await one.waitFor({ timeout: 15_000 }); await one.click(); };

/** The screens, each reached from a fresh visit so one cannot change the next. */
export const SCREENS = {
  home: async () => {},
  item: (page) => first(page, '.sf-row, .sf-lead button, .tc-beacon-queue-row'),
  map: (page) => page.click('[data-canvas-map]'),
  chats: (page) => header(page, '[data-chats-toggle]', /^Chats/),
  chat: async (page) => { await header(page, '[data-chats-toggle]', /^Chats/); await first(page, '[data-chat]'); },
  library: (page) => library(page, 'Boards'),
  board: async (page) => { await library(page, 'Boards'); await first(page, '[data-board-row] .sb-open'); },
  tracker: async (page) => { await library(page, 'Boards'); await first(page, '[data-build-row] .sb-open'); },
  row: async (page) => { await library(page, 'Boards'); await first(page, '[data-build-row] .sb-open'); await first(page, '.tc-row-open'); },
};

/** One screen, reached and measured. `visit` opens the canvas and returns its
 *  page; `requests` is filled by whoever listens. */
export async function reach(name, visit, requests) {
  requests.length = 0;
  const page = await visit();
  let reached = true;
  try { await SCREENS[name](page); } catch { reached = false; }
  // Where the last press left the mouse is not part of the screen.
  await page.mouse.move(0, 0);
  await settle(page, { ms: 45_000 });
  return { reached, requests: [...new Set(requests)].sort(), ...(await look(page)) };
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
  const email = await roleUser(admin, args.company, 'finance', { provision: false, emailDomain: args.emailDomain }, PEOPLE.finance);
  const store = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;
  mkdirSync(args.out, { recursive: true });
  const browser = await chromium.launch();
  const report = { at: new Date().toISOString(), base: args.base, views: {} };
  let problems = 0;
  try {
    for (const [view, { dark, ...opts }] of Object.entries(VIEWS)) {
      const auth = await session(url, anon, admin, email, args.company);
      const open = async (previewed) => {
        const ctx = await browser.newContext({ ...opts, deviceScaleFactor: 2, colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce', timezoneId: 'America/Los_Angeles', serviceWorkers: 'block' });
        await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [store, JSON.stringify(auth)]);
        const page = await ctx.newPage(); const requests = []; let laid = 0;
        await page.route(`${url}/**`, (route) => {
          const r = route.request();
          if (r.method() === 'OPTIONS') return route.continue();
          requests.push(requestKey(r.method(), r.url(), r.postData()));
          return mayRead(r.method(), r.url(), r.postData()) ? route.continue() : route.abort();
        });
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
        return { page, requests, visit, close: () => ctx.close() };
      };
      const was = await open(false); const now = await open(true);
      report.views[view] = {};
      for (const name of Object.keys(SCREENS)) {
        const a = await reach(name, was.visit, was.requests); await was.page.screenshot({ path: join(args.out, `${view}-${name}-was.png`) });
        const b = await reach(name, now.visit, now.requests); await now.page.screenshot({ path: join(args.out, `${view}-${name}-now.png`) });
        const found = differences(a, b, { phone: view === 'phone' });
        report.views[view][name] = { was: a, now: b, found }; problems += found.length;
        console.log(`${view.padEnd(8)} ${name.padEnd(8)} ${a.reached ? `${a.controls.length} controls, ${a.requests.length} requests` : 'not in this workspace'}, ${found.length} differences`);
      }
      await was.close(); await now.close();
    }
  } finally {
    await browser.close();
    writeFileSync(join(args.out, 'look.json'), JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify({ problems }));
  if (problems) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message || e); process.exit(2); });
