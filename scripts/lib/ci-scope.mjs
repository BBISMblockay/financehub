#!/usr/bin/env node
/* What a change can reach, for the Scope job of the two big test workflows.
 *
 *   node scripts/lib/ci-scope.mjs pages   < changed.txt   styles and scripts, followed to what loads them
 *   node scripts/lib/ci-scope.mjs logic   < changed.txt   the database jobs of sync-tests.yml
 *   node scripts/lib/ci-scope.mjs listed <workflow> < changed.txt   does its path list cover any of it
 *
 * Both only ever narrow what is PROVEN narrow. A path outside the few kinds
 * below, a sensitive page, a stylesheet nothing is seen to load, a job whose
 * files cannot be read: each answers "everything".
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const CODE = /\.(html|js|mjs|cjs|css)$/;
// The only kinds of file under the page folders whose readers can be told from
// the sources: code, and pictures and prose that nothing executes. Any other
// kind -- a .wasm, a .json, no extension at all -- may be loaded in a way the
// walks below cannot see, so it runs everything.
const PAGE_TREE = /^(v2|v3|pages)\//;
const KNOWN_KIND = /\.(html|js|mjs|cjs|css|md|png|jpe?g|gif|webp|svg|ico|pdf)$/;
const unknownKind = (path) => PAGE_TREE.test(path) && !KNOWN_KIND.test(path);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function walk(root, dir, out = []) {
  let entries;
  try { entries = readdirSync(join(root, dir), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(root, path, out);
    else if (CODE.test(e.name)) out.push(path);
  }
  return out;
}

/* ---- pages: a stylesheet or script, followed to whatever loads it ------- */

// Mounted by every page. Their blast radius is all of v2 whatever loads them.
export const SHELL_STYLES = ['v2/beacon.css', 'v2/silo-brand.css', 'v2/beacon-mirrors-unified.css', 'v2/v2-mobile.css'];
const SHELL_SCRIPTS = /^v2\/(silo-chrome|nav-config|v2-shell|avatar|silo-date-range|billing-gate)\.js$/;
// A stylesheet this many pages load is a shared one, listed above or not.
const MANY_PAGES = 5;

/** changed -> { reached, sharedStyles }. A page is where a walk ends: another
 *  page linking to it does not depend on it. */
export function pageReach(changed, root = '.') {
  const sources = new Map();
  for (const dir of ['v2', 'v3', 'pages']) {
    for (const path of walk(root, dir)) sources.set(path, readFileSync(join(root, path), 'utf8'));
  }
  const loads = (name) => new RegExp(`["'\`(]([^"'\`()\\s]*/)?${escape(name)}([?#][^"'\`()]*)?["'\`)]`);
  const consumersOf = (path) => {
    const re = loads(basename(path));
    return [...sources].filter(([p, text]) => p !== path && re.test(text)).map(([p]) => p);
  };
  const reached = new Set(changed);
  const sharedStyles = [];
  for (const start of changed) {
    if (!PAGE_TREE.test(start) || !/\.(js|mjs|cjs|css)$/.test(start) || start.startsWith('v2/tests/')) continue;
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const path = queue.shift();
      // The shell is mounted everywhere, so following it reaches everything
      // and says nothing; a change to it is shared by the workflow's own rule.
      if (SHELL_SCRIPTS.test(path) || SHELL_STYLES.includes(path)) continue;
      for (const next of consumersOf(path)) {
        if (seen.has(next)) continue;
        seen.add(next);
        if (!next.endsWith('.html') && !next.startsWith('v2/tests/')) queue.push(next);
      }
    }
    const pages = [...seen].filter((p) => p.endsWith('.html'));
    for (const p of seen) reached.add(p);
    if (start.endsWith('.css') && (SHELL_STYLES.includes(start) || !existsSync(join(root, start))
      || !pages.length || pages.length >= MANY_PAGES || [...seen].some((p) => SHELL_SCRIPTS.test(p)))) {
      sharedStyles.push(start);
    }
  }
  return { reached: [...reached].sort(), sharedStyles };
}

/* ---- logic: which database jobs a change can reach ---------------------- */

const JOBS_FILE = '.github/workflows/sync-tests.yml';
// Sign-in, permission and money pages run every database job, whatever the
// suites are seen to read.
export const SENSITIVE = /(^|[/_.-])(auth|login|password|mfa|two-step|invites?|consent|grants?|access|roles?|permissions?|teams?|platform|backend|settings|profile|config|pay|payments?|payroll|payouts?|requests?|billing|invoices?|bills?|ledger|journals?|je|accounting|books|banks?|cards?|plaid|stripe|quickbooks|qbo|credits?|schedules|transactions?|receivables?|costs?|costing|margin|finance|commissions?|refunds?)([/_.-]|$)/i;
// The private compensation review: owner-pay-review-tests.yml runs its
// database suite and its page suites on every change to these files.
const OWN_WORKFLOW = /^v2\/owner-pay-[a-z-]+\.(html|js|css)$/;

/** Paths whose effect on the database suites is only through a suite that
 *  reads them. Anything else may reach all of them. */
function narrow(path) {
  if (unknownKind(path)) return false;
  if (path.startsWith('scripts/tests/')) return /^scripts\/tests\/[^/]+\.test\.mjs$/.test(path);
  if (/^(docs|\.github\/workflows)\//.test(path)) return path !== JOBS_FILE;
  if (/^[A-Za-z-]+\.md$/.test(path) || /^(scripts\/beacon-bank|supabase\/README\.d|v2\/tests\/(browser|unit))\//.test(path)) return true;
  if (PAGE_TREE.test(path)) return OWN_WORKFLOW.test(path) || !SENSITIVE.test(path);
  return false;
}

export function jobBlocks(source) {
  const lines = source.slice(source.indexOf('\njobs:\n') + 1).split('\n');
  const starts = lines.flatMap((line, i) => (/^ {2}[a-z][a-z0-9-]*:$/.test(line) ? [i] : []));
  return new Map(starts.map((s, k) => [lines[s].trim().slice(0, -1), lines.slice(s, starts[k + 1] ?? lines.length).join('\n')]));
}

const FRAGMENTS = 'scripts/lib/shared-file-fragments.mjs';
// Prose names files without reading them.
const uncommented = (text, yaml) => (yaml
  ? text.replace(/^\s*#.*$/gm, '')
  : text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, ''));

/** Every repository path a job runs, and every path those scripts name: whole
 *  files, and prefixes where the rest of the name is built at run time. */
export function jobReads(block, root = '.') {
  const files = new Set();
  const prefixes = new Set();
  const queue = [];
  const add = (path) => {
    const full = join(root, path);
    if (files.has(path) || !existsSync(full)) return;
    if (statSync(full).isDirectory()) { prefixes.add(`${path.replace(/\/$/, '')}/`); return; }
    files.add(path);
    if (/\.(mjs|js|cjs|sh)$/.test(path) && path !== FRAGMENTS) queue.push(path);
  };
  const name = (path, open) => { if (open || path.endsWith('/')) prefixes.add(path); else add(path.replace(/\.$/, '')); };
  const scan = (raw, from) => {
    const text = uncommented(raw, !from);
    const dir = from?.slice(0, from.lastIndexOf('/'));
    // A page's own script is followed through what it imports. The paths it
    // mentions are links and requests, which no database suite follows.
    const page = /^(v2|v3|pages)\//.test(from || '') && !from.startsWith('v2/tests/');
    if (page) {
      for (const m of text.matchAll(/(?:from|import|import\()\s*["'`](\.{1,2}\/[A-Za-z0-9_.@/-]+)/g)) add(resolve('/', dir, m[1]).slice(1));
      return;
    }
    // A bare `v2/` counts only where a string ends or a name is spliced in.
    for (const m of text.matchAll(/(?:scripts|v2|v3|pages|supabase|docs|assets)\/([A-Za-z0-9_.@/-]+(\$|\*)?|(\$|\*)|(?=["'`]))/g)) name(m[0].replace(/[$*]$/, ''), m[2] || m[3]);
    if (!from) return;
    for (const m of text.matchAll(/["'`](\.{1,2}\/[A-Za-z0-9_.@/-]+)(\$)?/g)) {
      const path = resolve('/', dir, m[1]).slice(1);
      if (path) name(m[1].endsWith('/') ? `${path}/` : path, m[2]);
    }
    // The frozen shared files are read through one helper, by name.
    if (/readSharedText\(\s*(['"`]changelog|[^'"`])/.test(text)) { files.add('docs/ops/CHANGELOG.md'); prefixes.add('docs/ops/changelog.d/'); }
    if (/readSharedText\(\s*(['"`]supabaseReadme|[^'"`])/.test(text)) prefixes.add('supabase/README.d/');
  };
  scan(block, null);
  while (queue.length) { const path = queue.shift(); scan(readFileSync(join(root, path), 'utf8'), path); }
  return { files, prefixes };
}

/** changed -> the gated jobs it can reach, and why when that is all of them. */
export function logicJobs(changed, root = '.', source = readFileSync(join(root, JOBS_FILE), 'utf8')) {
  const gated = [...jobBlocks(source)].filter(([, text]) => /^ {4}if: .*needs\.scope\.outputs\.run/m.test(text));
  if (!gated.length) throw new Error('no gated job was found');
  // A file that is gone cannot be found among what a suite reads, and a suite
  // that still reads it is exactly the one that has to run.
  const wide = changed.filter((p) => !narrow(p) || !existsSync(join(root, p)));
  const all = gated.map(([name]) => name);
  if (wide.length) return { run: all, why: wide };
  return {
    run: gated.filter(([, text]) => {
      const { files, prefixes } = jobReads(text, root);
      return changed.some((p) => files.has(p) || [...prefixes].some((x) => p.startsWith(x)));
    }).map(([name]) => name),
    why: [],
  };
}

/* ---- listed: a workflow's own push path list ---------------------------- */

export function pathList(source) {
  const lines = source.split('\n');
  const at = lines.findIndex((l, i) => /^ {4}paths:/.test(l) && lines.slice(0, i).some((x) => x === '  push:'));
  if (at < 0) throw new Error('the workflow has no push path list');
  const out = [];
  for (const line of lines.slice(at + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const m = /^ {6}- ['"]([^'"]+)['"]\s*(#.*)?$/.exec(line);
    if (!m) break;
    out.push(m[1]);
  }
  if (!out.length) throw new Error('the workflow has an empty push path list');
  return out;
}
const globRe = (glob) => new RegExp(`^${glob.split(/(\*\*\/?|\*|\?)/).map((part) => {
  if (part === '**/') return '(?:.*/)?';
  if (part === '**') return '.*';
  if (part === '*') return '[^/]*';
  if (part === '?') throw new Error(`cannot read ${glob}`);
  return escape(part);
}).join('')}$`);
export function isListed(changed, source) {
  const list = pathList(source).map(globRe);
  return changed.some((p) => list.some((re) => re.test(p)));
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  const changed = readFileSync(0, 'utf8').split('\n').filter(Boolean);
  const [, , mode, file] = process.argv;
  if (mode === 'pages') {
    const { reached, sharedStyles } = pageReach(changed);
    // The workflow's area patterns read this list; a shared stylesheet, or a
    // file of an unknown kind, is marked so that `shared` forces every job.
    process.stdout.write([...reached, ...[...sharedStyles, ...changed.filter(unknownKind)].map((p) => `shared:${p}`)].map((p) => `${p}\n`).join(''));
  } else if (mode === 'logic') {
    const { run, why } = logicJobs(changed);
    if (why.length) console.error(`Every database job: ${why.slice(0, 5).join(', ')}${why.length > 5 ? ` and ${why.length - 5} more` : ''}`);
    process.stdout.write(`,${run.map((j) => `${j},`).join('')}\n`);
  } else if (mode === 'listed') {
    process.stdout.write(`${isListed(changed, readFileSync(file, 'utf8'))}\n`);
  } else {
    console.error('usage: ci-scope.mjs pages|logic|listed'); process.exit(2);
  }
}
