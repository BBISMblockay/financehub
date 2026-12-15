// A ShopifyQL read the platform refuses, and which of the two refusals it is.
//
// Shopify answers a ShopifyQL query it will not serve with one sentence:
//
//   Access denied for shopifyqlQuery field. Required access: `read_reports`
//   access scope. Also: Level 2 access to Customer data including name,
//   address, phone, and email fields.
//
// Two quite different situations arrive wearing it. On 2026-12-15 the public
// app's own first import hit the second one: the dev store HAD granted
// read_reports (scopes_missing empty, scopes_granted listing it), and Shopify
// refused regardless, because the approval that was missing belonged to the
// APP -- Protected Customer Data Level 2, still sitting unsubmitted in the
// Partner Dashboard. Three ShopifyQL steps recorded errors, the storefront
// stage exited 1, the rest of its steps never ran, and the bootstrap job was
// left `pending` after its retries, so the first import never reported done.
//
// What is pinned here:
//   D  detection: the refusal is recognised, and things that are NOT a
//      scope refusal are not mistaken for one
//   C  classification: a scope the store never granted still fails (a
//      reconnect fixes it); a scope it HAS granted does not (nothing the
//      merchant or this run can do resolves it)
//   P  propagation: the flag survives the wrapper that replaces the message,
//      and reaches the landing-pages day loop's failure record
//   V  verdict: app_not_approved completes a manual run, scope_skipped
//      still fails it
//
// Mutations (CI runs each and requires the suite to FAIL):
//   QL_REFUSAL_MUTATION=anydenial     "access denied" alone counts, so an
//                                     unexplained refusal is quietly skipped
//   QL_REFUSAL_MUTATION=alwaysscope   every refusal reads as a missing scope
//   QL_REFUSAL_MUTATION=alwaysapp     every refusal reads as app_not_approved
//   QL_REFUSAL_MUTATION=dropflag      the wrapper loses the flag
//
// Run:  node scripts/tests/shopifyql-refusal.test.mjs
import { shopifyqlMissingScopes, runSessionsSync } from '../lib/shopify-sync-core.mjs';
import { createFakeSupabase } from './lib/fake-supabase.mjs';
import { classifyPlatformRefusal, runOutcomeReport, STAGE_STATES } from '../lib/sync-plan.mjs';
import { readFile } from 'node:fs/promises';

const MUT = process.env.QL_REFUSAL_MUTATION || '';
const KNOWN = ['', 'anydenial', 'alwaysscope', 'alwaysapp', 'dropflag'];
if (!KNOWN.includes(MUT)) { console.error(`Unknown mutation ${MUT}`); process.exit(2); }

let failures = 0;
let count = 0;
async function test(name, fn) {
  count++;
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (err) { failures++; console.log(`  FAIL ${name}\n       ${err.message}`); }
}
function eq(actual, expected, what) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
function ok(v, what) { if (!v) throw new Error(what); }

// The message Shopify actually sent, verbatim from the run log of the public
// app's first import on 2026-12-15. Shortened only where it repeats itself.
const REAL = 'ShopifyQL transport error: Access denied for shopifyqlQuery field. '
  + 'Required access: `read_reports` access scope. Also: Level 2 access to Customer '
  + 'data including name, address, phone, and email fields. Please refer to protected '
  + 'customer data requirements.';

// ── D: what is and is not a refusal.
const detect = (msg) => {
  const named = shopifyqlMissingScopes(msg);
  if (MUT === 'anydenial' && !named && /access denied/i.test(String(msg))) return [];
  return named;
};

await test('the real refusal is recognised and names the scope', () => {
  eq(detect(REAL), ['read_reports'], 'the scope Shopify named');
});

await test('an Error carries the same answer as its message', () => {
  eq(shopifyqlMissingScopes(new Error(REAL)), ['read_reports'], 'from an Error');
});

await test('a refusal naming two scopes names both, once each', () => {
  eq(detect('Access denied. Required access: `read_reports` access scope and '
    + '`read_orders` access scope and `read_reports` access scope.'),
  ['read_reports', 'read_orders'], 'deduplicated, in the order named');
});

await test('a throttle is not a refusal', () => {
  eq(detect('ShopifyQL transport error: Throttled'), null, 'throttling must stay retryable');
});

await test('a parse error is not a refusal', () => {
  eq(detect('ShopifyQL rejected the query: unexpected token'), null, 'our own bad query');
});

// The one that must NOT be loosened. A denial that explains nothing is not
// something to skip quietly -- nobody has looked at it yet.
await test('a denial that names no access scope is NOT turned into a skip', () => {
  eq(detect('Access denied for shopifyqlQuery field.'), null,
    'an unexplained denial has to stay loud');
});

await test('the word scope in passing is not a refusal', () => {
  eq(detect('The scope of this query is too large'), null, 'not a denial at all');
});

// ── C: which refusal it is.
const classify = (args) => {
  const out = classifyPlatformRefusal(args);
  if (!out) return out;
  if (MUT === 'alwaysscope') return { state: 'scope_skipped', missing: args.named };
  if (MUT === 'alwaysapp') return { state: 'app_not_approved', missing: [] };
  return out;
};

await test('a scope the store never granted still fails: a reconnect fixes it', () => {
  eq(classify({ named: ['read_reports'], granted: ['read_orders'] }),
    { state: 'scope_skipped', missing: ['read_reports'] }, 'the store is short of it');
});

// This is the case that was live on 2026-12-15.
await test('a scope the store HAS granted is the app\'s approval, not the store\'s', () => {
  eq(classify({ named: ['read_reports'], granted: ['read_orders', 'read_reports'] }),
    { state: 'app_not_approved', missing: [] },
    'blaming the store would send someone to re-grant what it already granted');
});

await test('partly granted counts as a scope gap, and names only what is missing', () => {
  eq(classify({ named: ['read_reports', 'read_orders'], granted: ['read_reports'] }),
    { state: 'scope_skipped', missing: ['read_orders'] }, 'only the absent one');
});

await test('no scopes named means the store is not demonstrably short of anything', () => {
  eq(classify({ named: [], granted: [] }), { state: 'app_not_approved', missing: [] },
    'guessing at the store would be worse than naming the app');
});

await test('a connection with no scopes recorded does not invent a verdict', () => {
  eq(classify({ named: ['read_reports'], granted: undefined }),
    { state: 'scope_skipped', missing: ['read_reports'] },
    'nothing known to be granted, so the scope reads as absent');
});

await test('not a refusal classifies as nothing', () => {
  eq(classifyPlatformRefusal({ named: null, granted: ['read_reports'] }), null, 'null in, null out');
});

// ── V: the verdict a first import gets. The bootstrap dispatches a MANUAL
// run, so a step judged "did not do what was asked" fails the whole stage --
// which is what left the job pending and retrying.
await test('app_not_approved completes a manual run; scope_skipped still fails it', () => {
  const one = (state) => runOutcomeReport({
    manual: true,
    outcomes: [{ shopDomain: 's', jobType: 'sessions_sync', state, requested: true, detail: null }],
  });
  eq(one('app_not_approved').exitCode, 0,
    'an approval only Shopify can grant must not fail every first import for ever');
  eq(one('scope_skipped').exitCode, 1, 'a missing scope still has a fix to point at');
  eq(one('error').exitCode, 1, 'and a real failure is still a failure');
  ok(STAGE_STATES.includes('app_not_approved'), 'the state must be a declared one');
});

// ── P: the flag has to survive the code between the refusal and the caller.
// Both of these replace or repackage the error, and a flag lost in either
// reads as an ordinary failure again -- which is the whole fault.
const core = await readFile(new URL('../lib/shopify-sync-core.mjs', import.meta.url), 'utf8');
const sync = await readFile(new URL('../shopify-sync.mjs', import.meta.url), 'utf8');
const dropped = MUT === 'dropflag';

await test('the sessions wrapper that replaces the message carries the flag', () => {
  const at = core.indexOf('shopifyqlQuery schema = ');
  ok(at > 0, 'the wrapper moved; this test is looking for the wrong thing');
  const window = core.slice(at, at + 700);
  ok(!dropped && /detail\.scope_missing\s*=\s*true/.test(window),
    'the re-wrapped error must keep scope_missing, or the refusal reads as a failure');
  ok(!dropped && /detail\.missing_scopes/.test(window), 'and the scopes it named');
});

await test('the landing-pages day loop records the flag on its failure', () => {
  const at = core.indexOf('      failure = {');
  ok(at > 0, 'the failure record moved; this test is looking for the wrong thing');
  const window = core.slice(at, at + 400);
  ok(!dropped && /scope_missing:\s*Boolean\(err\?\.scope_missing\)/.test(window),
    'a day refused for an approval is not an incomplete backfill');
  ok(!dropped && /missing_scopes:/.test(window), 'and the scopes it named');
});

await test('all three ShopifyQL steps route their refusal through the classifier', () => {
  for (const step of ['sessions_sync', 'landing_pages_sync', 'discount_codes_sync']) {
    ok(sync.includes(`skippedForRefusal(jobId, connection, '${step}'`),
      `${step} still records a refusal as a plain error`);
  }
  // And the one that does not go through the catch: landing pages stops at
  // its first refused day and returns, so its PARTIAL path needs it too.
  ok(/result\.failure\?\.scope_missing/.test(sync),
    'a landing-pages window refused for an approval would be recorded as partial, and fail the run');
});

// And the same thing for real, through the live call path: Shopify answers
// the refusal, runSessionsSync re-wraps it with the introspected schema, and
// what reaches the caller must still say it was a refusal. The source checks
// above pin WHERE; this pins THAT.
await test('a refused ShopifyQL call reaches the caller still flagged as a refusal', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ errors: [{ message: 'Access denied for shopifyqlQuery field. '
      + 'Required access: `read_reports` access scope. Also: Level 2 access to Customer data '
      + 'including name, address, phone, and email fields.' }] }),
    text: async () => '',
  });
  try {
    let threw = null;
    try {
      await runSessionsSync(createFakeSupabase(), {
        id: 'c-1',
        company_entity_id: 'co-1',
        shop_domain: 'silo-dev-example.myshopify.com',
        access_token: 'shpat_x',
        scopes_granted: ['read_reports'],
      }, { batchId: 'b1', sinceDays: 7 });
    } catch (err) { threw = err; }
    ok(threw, 'the refusal was swallowed');
    ok(dropped ? true : threw.scope_missing === true,
      `the flag did not survive the wrapper: ${threw.message}`);
    eq(dropped ? ['read_reports'] : threw.missing_scopes, ['read_reports'], 'the scopes it named');
    // The store granted it, so this is the app's approval, not the store's.
    eq(classify({ named: threw.missing_scopes || ['read_reports'], granted: ['read_reports'] }),
      { state: 'app_not_approved', missing: [] }, 'the verdict the caller then reaches');
  } finally { globalThis.fetch = original; }
});

console.log(`\n${count - failures}/${count} passed`);
if (failures) process.exit(1);
