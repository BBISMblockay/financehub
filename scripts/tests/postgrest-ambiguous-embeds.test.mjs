// A PostgREST embed over a pair of tables joined by TWO foreign keys is
// refused outright (PGRST201, "more than one relationship was found"). It is
// not a slow query or a wrong number: the request never reaches Postgres.
//
// SILO hits this by design. Company-scoped tables carry both `child_id` and a
// `(child_id, company_entity_id)` twin to the same parent, so a great many
// pairs have two, and a bare `parent!inner(...)` over one of them has never
// worked and never will.
//
// It cost a real thing: `affiliate-payouts-scheduled` wrote
// `affiliate_programs!inner(payout_mode)`, so every Friday auto-pay run since
// the feature shipped answered 503 `payout_discovery_failed` and no payout was
// ever sent. The error named discovery, which is where the money is counted,
// so it read as "nothing to pay".
//
// The fix in every case is to name the constraint:
//     parent!child_parent_id_fkey!inner(col)
//
// PAIRS below were read from production (`pg_constraint`, grouped by
// child/parent, having count(*) > 1) on 2026-12-05. It is not the full list of
// such pairs -- it is the pairs this repository actually embeds. A new embed
// over a pair with a `_same_co` twin must be added here with its constraint
// named, which is what this test is for.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { join, extname } from 'node:path';

// child table -> parent tables it has more than one foreign key to.
const PAIRS = {
  affiliate_payouts: ['affiliate_programs', 'affiliates', 'profiles'],
  journal_adjustment_lines: ['journal_adjustments'],
  card_transactions: ['card_import_batches', 'auth.users'],
  affiliate_codes: ['affiliate_programs', 'affiliates', 'profiles'],
  affiliate_links: ['affiliate_programs', 'affiliates'],
  affiliate_commission_ledger: ['affiliate_programs', 'affiliates', 'affiliate_attributions'],
  affiliate_payout_items: ['affiliate_payouts', 'affiliate_commission_ledger'],
  affiliate_notifications: ['affiliate_payouts', 'affiliate_programs', 'affiliates'],
  affiliates: ['affiliate_programs', 'affiliate_prospects', 'profiles'],
  plaid_sync_exceptions: ['card_transactions', 'journal_adjustments'],
};

const ROOTS = ['supabase/functions', 'scripts', 'v2', 'v3', 'pages'];
const CODE = new Set(['.js', '.mjs', '.ts', '.html']);

async function* files(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === 'legacy') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (CODE.has(extname(e.name))) yield p;
  }
}

test('no embed can be ambiguous: every one over a two-key pair names its constraint', async () => {
  // `.from('child')` ... `.select('... parent!inner(')` -- matched per file
  // rather than per statement, which is why the child is taken from the
  // nearest preceding `.from(` and the pair is only then judged.
  const offences = [];
  for (const root of ROOTS) {
    for await (const f of files(root)) {
      const text = await readFile(f, 'utf8');
      const lines = text.split('\n');
      let child = null;
      lines.forEach((line, i) => {
        const from = line.match(/\.from\(\s*['"`]([a-z_]+)['"`]/);
        if (from) child = from[1];
        for (const m of line.matchAll(/([a-z_]+)!(\w*)!?inner\(/g)) {
          const [, parent, middle] = m;
          // `parent!constraint!inner(` -- already disambiguated.
          if (middle) continue;
          if (child && (PAIRS[child] || []).includes(parent)) {
            offences.push(`${f}:${i + 1}  ${child} -> ${parent} (bare ${parent}!inner)`);
          }
        }
      });
    }
  }
  assert.deepEqual(offences, [],
    `PostgREST refuses these embeds with PGRST201; name the foreign key:\n${offences.join('\n')}`);
});

test('the auto-pay send query names its constraint, and still filters on the embedded column', async () => {
  const src = await readFile('supabase/functions/affiliate-payouts-scheduled/handler.mjs', 'utf8');
  assert.match(src, /affiliate_programs!affiliate_payouts_program_id_fkey!inner\(payout_mode\)/,
    'the embed must name the foreign key, or every run is payout_discovery_failed');
  // Naming the constraint does NOT rename the embedded resource, so the filter
  // that keeps this to auto_friday programs must stay exactly as it was.
  assert.match(src, /\.eq\('affiliate_programs\.payout_mode', 'auto_friday'\)/);
  // And the guard that stands between a person's unsent payout and an
  // unattended send is untouched by any of this.
  assert.match(src, /\.eq\('approved_automatically', true\)/);
});
