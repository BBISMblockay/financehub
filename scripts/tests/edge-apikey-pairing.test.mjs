// scripts/tests/edge-apikey-pairing.test.mjs
//
// Every call an edge function makes to the Data API must send an `apikey` that
// MATCHES its bearer.
//
// WHY. Supabase's gateway authorizes the request from the pair. The public
// (anon) key beside a service-role bearer -- or the reverse -- is refused with
// a 401 before anything reaches Postgres, so the call fails 100% of the time
// and the failure looks like a bad row, a bad id or a missing grant rather than
// a header. `po-document` shipped that way on 2026-12-01: every
// purchase-order document link answered 502 lookup_failed, and the email it
// backs would have gone to the factory with no PO attached.
//
// This reads the sources the way a reviewer would: for each `apikey:` in a
// header object, what does the bearer beside it come from? A function whose
// bearer is the CALLER'S token paired with the anon key is the normal,
// correct first-party shape and is not flagged; only a service-role bearer
// paired with the public key, or a public bearer paired with the service-role
// key, is.
//
// The scanner's own teeth are proved on fixtures at the end, so a change that
// quietly stops it matching fails here rather than passing an empty sweep.
//
// Run:  node scripts/tests/edge-apikey-pairing.test.mjs
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FUNCTIONS = join(ROOT, 'supabase', 'functions');

let passed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (err) { console.error(`FAIL ${name}\n  ${err?.message || err}`); throw err; }
}

const SERVICE = /SERVICE_ROLE|serviceRole|serviceKey|service_key|nightlyKey/i;
const ANON = /ANON_KEY|anonKey|anon_key|publishable|\banon\b/i;

/** Which key an expression resolves to, as far as a reader can tell. */
function kindOf(expr) {
  const service = SERVICE.test(expr);
  const anon = ANON.test(expr);
  if (service && !anon) return 'service';
  if (anon && !service) return 'anon';
  return 'unknown';   // the caller's own token, a variable, or both as a fallback chain
}

/** The object literal surrounding `at`, by brace matching. */
function enclosingObject(src, at) {
  let depth = 0;
  let start = -1;
  for (let i = at; i >= 0; i -= 1) {
    const c = src[i];
    if (c === '}') depth += 1;
    else if (c === '{') { if (depth === 0) { start = i; break; } depth -= 1; }
  }
  if (start < 0) return null;
  depth = 0;
  for (let i = start; i < src.length; i += 1) {
    const c = src[i];
    if (c === '{') depth += 1;
    else if (c === '}') { depth -= 1; if (depth === 0) return src.slice(start, i + 1); }
  }
  return null;
}

/** The value of `key` in an object literal, up to the next top-level comma. */
function valueOf(obj, key) {
  const m = new RegExp('[{,\\s]' + key + '\\s*:', 'i').exec(obj);
  if (!m) return null;
  let i = m.index + m[0].length;
  let depth = 0;
  let out = '';
  for (; i < obj.length; i += 1) {
    const c = obj[i];
    if ('{[('.includes(c)) depth += 1;
    else if ('}])'.includes(c)) { if (depth === 0) break; depth -= 1; }
    else if (c === ',' && depth === 0) break;
    out += c;
  }
  return out.trim();
}

/** Every mismatched (apikey, bearer) pair in one source file. */
export function mismatchedPairs(src) {
  const out = [];
  const re = /apikey\s*:/gi;
  let m;
  while ((m = re.exec(src))) {
    // The CORS allow-headers lists name `apikey` in a string, not as a key.
    const obj = enclosingObject(src, m.index);
    if (!obj) continue;
    const apikey = valueOf(obj, 'apikey');
    const bearer = valueOf(obj, 'authorization') || valueOf(obj, 'Authorization');
    if (!apikey || !bearer) continue;
    const a = kindOf(apikey);
    const b = kindOf(bearer);
    if ((a === 'anon' && b === 'service') || (a === 'service' && b === 'anon')) {
      out.push({ apikey, bearer, at: m.index });
    }
  }
  return out;
}

function sources(dir) {
  const found = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) { found.push(...sources(p)); continue; }
    if (!/\.(ts|mjs|js)$/.test(entry)) continue;
    if (/\.test\.(ts|mjs|js)$/.test(entry)) continue;
    found.push(p);
  }
  return found;
}

check('every edge function pairs its apikey with its bearer', () => {
  const files = sources(FUNCTIONS);
  assert.ok(files.length > 50, `expected the function sources to be found, got ${files.length}`);
  const bad = [];
  for (const f of files) {
    for (const hit of mismatchedPairs(readFileSync(f, 'utf8'))) {
      bad.push(`${relative(ROOT, f)}: apikey ${hit.apikey} beside bearer ${hit.bearer}`);
    }
  }
  assert.deepEqual(bad, [], `the Data API refuses these pairs with a 401:\n  ${bad.join('\n  ')}`);
});

check('the scanner catches the fault it exists for (po-document, 2026-12-01)', () => {
  const broken = `
    const res = await fetch(base + '/rest/v1/po_vendor_emails', {
      headers: {
        apikey: env.SUPABASE_ANON_KEY,
        Authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY,
        Accept: 'application/json',
      },
    });`;
  assert.equal(mismatchedPairs(broken).length, 1, 'the anon key beside a service-role bearer must be caught');
});

check('and the reverse', () => {
  const broken = `fetch(url, { headers: { apikey: serviceKey, authorization: 'Bearer ' + anonKey } })`;
  assert.equal(mismatchedPairs(broken).length, 1);
});

check('a matched pair is not flagged, either way round', () => {
  assert.deepEqual(mismatchedPairs(
    `fetch(url, { headers: { apikey: anonKey, Authorization: 'Bearer ' + anonKey } })`), []);
  assert.deepEqual(mismatchedPairs(
    `fetch(url, { headers: { apikey: token, authorization: 'Bearer ' + token } })`), []);
});

check('the caller\'s own token beside the anon key is the normal shape', () => {
  assert.deepEqual(mismatchedPairs(
    `fetch(url, { headers: { Authorization: authHeader, apikey: Deno.env.get('SUPABASE_ANON_KEY') ?? '' } })`), []);
});

check('a fallback chain naming both keys is not read as either', () => {
  // po-document's fixed shape: the apikey is whichever key went with the
  // bearer the handler chose, with the public key only as a last resort.
  assert.deepEqual(mismatchedPairs(
    `fetch(url, { headers: { apikey: apiKey || env.SUPABASE_ANON_KEY, Authorization: auth } })`), []);
});

check('the CORS allow-headers list is not mistaken for a header pair', () => {
  assert.deepEqual(mismatchedPairs(
    `const headers = { 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };`), []);
});

console.log(`\n${passed} checks passed`);
process.exit(0);
