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
// PAIRS below is EVERY such pair in production, read from `pg_constraint`
// grouped by child/parent `having count(*) > 1` on 2026-12-05 -- not only the
// pairs this repository happens to embed today, because the embed that breaks
// is the one nobody thought to list. A `_same_co` twin on a new table means a
// new entry here; the query that produced this list is in the test body below.
//
// Every embed form is judged, not just `!inner`: PostgREST refuses `parent(..)`
// and `parent!left(..)` over an ambiguous pair exactly as it refuses
// `parent!inner(..)`. What makes an embed safe is naming the CONSTRAINT, so a
// modifier on its own is not a disambiguation.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { join, extname } from 'node:path';

//   select (case when cn.nspname = 'public' then '' else cn.nspname || '.' end) || c.relname as child,
//          (case when pn.nspname = 'public' then '' else pn.nspname || '.' end) || p.relname as parent
//     from pg_constraint k
//     join pg_class c on c.oid = k.conrelid join pg_namespace cn on cn.oid = c.relnamespace
//     join pg_class p on p.oid = k.confrelid join pg_namespace pn on pn.oid = p.relnamespace
//    where k.contype = 'f' and cn.nspname = 'public'
//    group by 1, 2 having count(*) > 1 order by 1, 2;
//
// child table -> parent tables it has more than one foreign key to. `auth.users`
// is listed as `users`, which is how an embed would name it.
const PAIRS = {
  accounting_location_map: ['users'],
  ad_ideas: ['users'],
  ad_platform_connections: ['users'],
  affiliate_access_tokens: ['affiliate_programs', 'affiliate_prospects', 'affiliates', 'profiles'],
  affiliate_attributions: ['affiliate_codes', 'affiliate_links', 'affiliate_programs', 'affiliates'],
  affiliate_autopay_runs: ['affiliate_programs'],
  affiliate_code_shops: ['affiliate_codes'],
  affiliate_codes: ['affiliate_programs', 'affiliates', 'profiles'],
  affiliate_commission_ledger: ['affiliate_attributions', 'affiliate_commission_periods', 'affiliate_programs', 'affiliates'],
  affiliate_commission_periods: ['affiliate_programs', 'profiles'],
  affiliate_content_submissions: ['affiliate_commission_ledger', 'affiliate_programs', 'affiliates', 'profiles'],
  affiliate_customer_scans: ['affiliate_programs'],
  affiliate_customer_social: ['affiliate_customer_scans', 'affiliate_programs'],
  affiliate_discovery_runs: ['affiliate_programs', 'affiliate_prospect_sources'],
  affiliate_feed_audience: ['affiliate_feed_items', 'affiliates'],
  affiliate_feed_items: ['affiliate_programs'],
  affiliate_launch_claims: ['affiliate_feed_items', 'affiliate_programs', 'affiliates'],
  affiliate_links: ['affiliate_programs', 'affiliates'],
  affiliate_notifications: ['affiliate_payouts', 'affiliate_programs', 'affiliates'],
  affiliate_outreach_batches: ['affiliate_programs', 'profiles'],
  affiliate_outreach_drafts: ['affiliate_access_tokens', 'affiliate_outreach_batches', 'affiliate_programs', 'affiliate_prospects', 'profiles'],
  affiliate_payout_accounts: ['affiliates'],
  affiliate_payout_connections: ['users'],
  affiliate_payout_items: ['affiliate_commission_ledger', 'affiliate_payouts'],
  affiliate_payout_sends: ['affiliate_payouts'],
  affiliate_payouts: ['affiliate_programs', 'affiliates', 'profiles'],
  affiliate_program_managers: ['affiliate_programs', 'users'],
  affiliate_programs: ['profiles'],
  affiliate_prospect_observations: ['affiliate_prospect_sources', 'affiliate_prospects'],
  affiliate_prospect_sources: ['affiliate_programs'],
  affiliate_prospects: ['affiliate_programs', 'affiliate_prospect_sources', 'affiliates', 'profiles'],
  affiliate_seed_claims: ['affiliate_commission_ledger', 'affiliate_feed_items', 'affiliate_programs', 'affiliates'],
  affiliate_suppressions: ['affiliate_programs'],
  affiliates: ['affiliate_programs', 'affiliate_prospects', 'profiles'],
  card_coding_suggestions: ['users'],
  card_import_batches: ['card_sources', 'users'],
  card_payment_matches: ['card_transactions'],
  card_transactions: ['card_import_batches', 'users'],
  cash_forecast_items: ['plaid_accounts', 'users'],
  cash_forecast_overrides: ['plaid_accounts', 'users'],
  comp_adjustment_requests: ['profiles'],
  company_notification_contacts: ['profiles'],
  credit_facilities: ['users'],
  customer_account_activity: ['customer_accounts'],
  customer_account_addresses: ['customer_accounts'],
  customer_account_contacts: ['customer_accounts'],
  customer_account_invites: ['customer_accounts'],
  customer_account_tax_profiles: ['customer_accounts'],
  customer_accounts: ['users'],
  employee_managers: ['profiles'],
  employees: ['profiles'],
  entity_state: ['profiles'],
  fixed_assets: ['users'],
  incoming_shipment_lines: ['profiles'],
  incoming_shipments: ['profiles'],
  journal_adjustment_lines: ['journal_adjustments'],
  journal_adjustments: ['users'],
  klaviyo_connections: ['users'],
  landed_cost_bills: ['users'],
  launch_calendar: ['users'],
  launch_channel_items: ['users'],
  launch_tasks: ['users'],
  live_sessions: ['payment_requests', 'profiles'],
  locations: ['users'],
  mail_items: ['profiles'],
  marketing_tests: ['users'],
  on_deck_proposals: ['users'],
  payment_requests: ['profiles', 'users'],
  plaid_sync_exceptions: ['card_transactions', 'journal_adjustments'],
  platform_invites: ['users'],
  po_vendor_emails: ['users'],
  product_concepts: ['profiles'],
  quickbooks_connections: ['users'],
  quickbooks_journal_postings: ['users'],
  redo_connections: ['users'],
  revenue_projections: ['users'],
  schedule_items: ['users'],
  seo_approvers: ['users'],
  seo_tasks: ['users'],
  shipment_bookings: ['profiles'],
  shopify_connections: ['users'],
  silo_chat_managers: ['profiles'],
  silo_notifications: ['profiles'],
};

// Embed modifiers, which do NOT disambiguate. Anything else after `!` is a
// constraint or column name, which does.
const MODIFIERS = new Set(['inner', 'left']);

const ROOTS = ['supabase/functions', 'scripts', 'v2', 'v3', 'pages'];
const CODE = new Set(['.js', '.mjs', '.ts', '.html']);

async function* files(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === 'legacy') continue;
    // A test's own fixture strings are not queries anything runs.
    if (e.name.endsWith('.test.mjs')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (CODE.has(extname(e.name))) yield p;
  }
}

// Every `.select('...')` string in a file, with the table from the nearest
// preceding `.from('...')`. Working on the select STRING rather than on raw
// lines is what lets a bare `parent(col)` be judged at all: outside a select
// list that is just a function call.
export function selectsWithFrom(text) {
  const found = [];
  const re = /\.(from|select)\(\s*(['"`])((?:\\.|(?!\2)[\s\S])*)\2/g;
  let child = null;
  for (const m of text.matchAll(re)) {
    if (m[1] === 'from') { child = m[3].trim(); continue; }
    found.push({ child, select: m[3], index: m.index });
  }
  return found;
}

// The embeds in one select string that do not name a constraint.
export function bareEmbeds(select) {
  const out = [];
  for (const m of select.matchAll(/([a-z_][a-z0-9_]*)((?:![a-z0-9_]*)*)\s*\(/g)) {
    const [, parent, mods] = m;
    const parts = mods ? mods.split('!').filter(Boolean) : [];
    if (parts.some((p) => !MODIFIERS.has(p))) continue;   // names a constraint
    out.push(parent);
  }
  return out;
}

test('no embed can be ambiguous: every one over a two-key pair names its constraint', async () => {
  const offences = [];
  for (const root of ROOTS) {
    for await (const f of files(root)) {
      const text = await readFile(f, 'utf8');
      for (const { child, select, index } of selectsWithFrom(text)) {
        if (!child || !PAIRS[child]) continue;
        const line = text.slice(0, index).split('\n').length;
        for (const parent of bareEmbeds(select)) {
          if (PAIRS[child].includes(parent)) {
            offences.push(`${f}:${line}  ${child} -> ${parent} (embed names no constraint)`);
          }
        }
      }
    }
  }
  assert.deepEqual(offences, [],
    `PostgREST refuses these embeds with PGRST201; name the foreign key:\n${offences.join('\n')}`);
});

test('an embed is only safe when it names a constraint, whatever the modifier', () => {
  // The three forms PostgREST refuses over an ambiguous pair...
  assert.deepEqual(bareEmbeds('id, affiliate_programs(payout_mode)'), ['affiliate_programs']);
  assert.deepEqual(bareEmbeds('id, affiliate_programs!inner(payout_mode)'), ['affiliate_programs']);
  assert.deepEqual(bareEmbeds('id, affiliate_programs!left(payout_mode)'), ['affiliate_programs']);
  // ...and the two it accepts.
  assert.deepEqual(bareEmbeds('id, affiliate_programs!affiliate_payouts_program_id_fkey(x)'), []);
  assert.deepEqual(bareEmbeds('id, affiliate_programs!affiliate_payouts_program_id_fkey!inner(x)'), []);
  // The child comes from the nearest preceding `.from(`, so a select with no
  // `.from(` before it is judged against nothing rather than against the wrong
  // table.
  const found = selectsWithFrom(".from('affiliate_payouts')\n.select('id, affiliate_programs!inner(x)')");
  assert.equal(found.length, 1);
  assert.equal(found[0].child, 'affiliate_payouts');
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
