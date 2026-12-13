// scripts/tests/affiliate-payout-blocks-database.test.mjs
//
// 20261213060000 on real PostgreSQL (PGlite), applied TWICE the way
// apply_all_post_merge.sql re-runs it, with the REAL accrual function
// (20261210190000) behind it -- because "an order stops paying" is only true
// if the ledger actually gives the money back, and that is arithmetic between
// two migrations, not a property of either one alone.
//
// What this proves:
//   A  a rule ships OFF: copying SILO's starter list changes no money
//   B  a channel rule blocks: basis blocked_source, base ZERO (never NULL),
//      the previous basis kept, the reason stored -- and the accrual that
//      follows appends the reversing delta, to the cent
//   C  LAST CLICK decides: a coupon host in the middle of the journey does
//      not block the order; the same rule with touch = any does
//   D  suffix covers subdomains and nothing else; exact does not cover them
//   E  effective_from holds the rule off the orders placed before it
//   F  money already claimed by a payout is NEVER clawed back: basis, base
//      and ledger untouched, the rule only flagged beside them
//   G  switching a rule off restores the exact basis and base, and the next
//      accrual pays it again
//   H  a blocked row cannot carry money: the shape CHECK refuses it, and the
//      per-rep performance view stops counting it
//   I  the gates: another company and a non-manager are refused, anon has no
//      EXECUTE at all
//   K  a DRAFT payout is not money: the order blocks like any other, and the
//      reversal leaves the stale draft un-approvable rather than payable
//   L  deleting a rule RELEASES what it blocked instead of failing on the
//      shape check, and the credit is paid again
//   M  and it accrues the dates it released, so an order older than any
//      window the caller will ask for does not come back unpaid
//   N  20261213190000: the same-company twin refuses a rule naming another
//      company's program, blocked_rule_id's twin still lets a delete through,
//      and a scoped manager cannot write a program they were not given
//   J  the production verify_v2_schema.d fragment predicates read clean
//
// Mutations (CI runs each and requires the suite to FAIL):
//   BLOCKS_DB_MUTATION=activedefault  rules ship ON
//   BLOCKS_DB_MUTATION=nullbase       a blocked order's base is NULL, not 0
//   BLOCKS_DB_MUTATION=lastclick      any touch in the journey blocks
//   BLOCKS_DB_MUTATION=suffixloose    suffix matches any ending
//   BLOCKS_DB_MUTATION=noeffective    effective_from is ignored
//   BLOCKS_DB_MUTATION=clawback       paid commission is reversed too
//   BLOCKS_DB_MUTATION=norelease      a rule switched off keeps the block
//   BLOCKS_DB_MUTATION=opengate       the pass is callable by anyone
//   BLOCKS_DB_MUTATION=draftpaid      a draft payout counts as money sent
//   BLOCKS_DB_MUTATION=deletenorelease  deleting a rule does not release
//   BLOCKS_DB_MUTATION=deletenoaccrue   the release is not accrued with it
//   BLOCKS_DB_MUTATION=noguards       20261213190000 attaches neither sweep

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BLOCKS_DB_MUTATION || '';
const db = new PGlite();
const CO = '11111111-1111-1111-1111-111111111111';
const CO_B = '22222222-2222-2222-2222-222222222222';
const PROG = 'aaaaaaaa-0000-4000-8000-000000000001';
const PROG_B = 'bbbbbbbb-0000-4000-8000-000000000001';
const UID = '99999999-9999-4999-8999-999999999999';
const AFF = 'cccccccc-0000-4000-8000-000000000001';
const CONN = 'dddddddd-0000-4000-8000-000000000001';
const SHOP = 'brand.myshopify.com';

const q = async (sql) => (await db.query(sql)).rows;
let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log(`ok - ${name}`); }
async function refused(sql) { try { await db.exec(sql); return false; } catch { return true; } }

// The tables this pass reads and writes, copied from their own migrations with
// the constraints intact: affiliate_attributions' basis CHECKs are the subject
// here, so they are the real ones (20261110085000 as widened by 20261204040000).
await db.exec(`
create role anon; create role authenticated; create role service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function auth.role() returns text language sql as $$ select coalesce(nullif(current_setting('test.role', true), ''), 'authenticated') $$;
create function public.active_company_id() returns uuid language sql as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.can_manage_affiliate_programs() returns boolean language sql as $$ select coalesce(current_setting('test.manage', true), 'yes') = 'yes' $$;
create function public.affiliate_lock_program_money(p uuid) returns void language sql as $$ select null::void $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select null::void $$;
create function public.refresh_chat_schema_catalog() returns void language sql as $$ select null::void $$;
create function public.affiliate_currency_minor_units(p_currency text) returns integer language sql immutable as $$
  select case upper(coalesce(p_currency, 'USD')) when 'JPY' then 1 else 100 end $$;

create table public.entities (id uuid primary key);
create table public.profiles (id uuid primary key);
insert into public.entities (id) values ('${CO}'), ('${CO_B}');
insert into public.profiles (id) values ('${UID}');

create table public.affiliate_programs (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  name text not null,
  status text not null default 'active',
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  commission_kind text not null default 'percent_of_net'
    check (commission_kind in ('percent_of_net','fixed_per_order')),
  commission_percent numeric(6,3) default 10,
  commission_fixed_cents integer,
  changed_by uuid references public.profiles(id)
);
create table public.affiliates (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  display_name text not null,
  status text not null default 'active',
  commission_kind text check (commission_kind in ('percent_of_net','fixed_per_order')),
  commission_percent numeric(6,3),
  commission_fixed_cents integer,
  not_earning_since timestamptz,
  not_earning_ranges tstzmultirange not null default '{}'::tstzmultirange
);
create table public.affiliate_codes (id uuid primary key default gen_random_uuid());
create table public.affiliate_links (id uuid primary key default gen_random_uuid());
create table public.affiliate_attributions (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  affiliate_id uuid references public.affiliates(id) on delete set null,
  affiliate_code_id uuid references public.affiliate_codes(id) on delete set null,
  shop_domain text not null,
  order_id text not null,
  order_number text,
  order_day date not null,
  order_currency text,
  codes_on_order integer not null check (codes_on_order >= 0),
  matched_code text,
  credit_source text not null default 'code' check (credit_source in ('code','link_visit')),
  matched_utm_campaign text, link_visit_id text, link_visit_at timestamptz,
  affiliate_link_id uuid references public.affiliate_links(id) on delete set null,
  basis text not null,
  gross_subtotal_cents bigint,
  refunded_subtotal_cents bigint,
  commissionable_cents bigint,
  resolver_version integer not null default 1,
  run_id uuid,
  attributed_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index affiliate_attributions_order_identity
  on public.affiliate_attributions (company_entity_id, shop_domain, order_id);
create table public.affiliate_commission_periods (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  period_start date not null, period_end date not null,
  status text not null default 'open' check (status in ('open','under_review','approved','paid','void'))
);
create table public.affiliate_commission_ledger (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  affiliate_id uuid not null references public.affiliates(id) on delete restrict,
  period_id uuid references public.affiliate_commission_periods(id) on delete set null,
  attribution_id uuid references public.affiliate_attributions(id) on delete set null,
  kind text not null check (kind in ('accrual','refund_adjustment','manual_adjustment')),
  amount_cents bigint not null check (amount_cents <> 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  rate_kind text check (rate_kind in ('percent_of_net','fixed_per_order')),
  rate_value numeric(12,4), basis_cents bigint,
  order_id text, order_day date,
  source text not null default 'resolver' check (source in ('resolver','manual')),
  memo text, run_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles(id)
);
create table public.affiliate_payouts (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null references public.affiliate_programs(id) on delete cascade,
  affiliate_id uuid not null references public.affiliates(id) on delete restrict,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  amount_cents bigint not null check (amount_cents > 0),
  status text not null default 'draft'
    check (status in ('draft','approved','exported','marked_paid','void'))
);
create table public.affiliate_payout_items (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  payout_id uuid not null references public.affiliate_payouts(id) on delete cascade,
  ledger_entry_id uuid not null references public.affiliate_commission_ledger(id) on delete restrict,
  amount_cents bigint not null
);
create unique index affiliate_payout_items_entry_once on public.affiliate_payout_items (ledger_entry_id);

create table public.shopify_connections (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  shop_domain text not null
);
create table public.shopify_orders (
  company_entity_id uuid not null references public.entities(id),
  connection_id uuid not null references public.shopify_connections(id) on delete cascade,
  shop_domain text not null, order_id text not null, order_number text,
  source_name text, cancelled_at timestamptz,
  currency text, subtotal_price numeric(14,2), refunded_subtotal numeric(14,2),
  discount_codes jsonb, customer_email text,
  shopify_created_at timestamptz not null,
  primary key (connection_id, order_id)
);
create table public.shopify_channel_map (
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null references public.entities(id),
  source_name text not null, display_name text not null,
  unique (company_entity_id, source_name)
);
create table public.shopify_attribution_orders (
  company_entity_id uuid not null references public.entities(id),
  connection_id uuid not null references public.shopify_connections(id) on delete cascade,
  order_id text not null, evidence jsonb not null, fetched_at timestamptz not null default now(),
  primary key (connection_id, order_id)
);
-- The per-rep revenue view, verbatim from 20261110085000: a blocked order must
-- drop out of it without the view being touched.
create view public.affiliate_performance_v as
select a.company_entity_id, a.program_id, a.affiliate_id,
       count(distinct a.order_id) as attributed_orders,
       sum(a.gross_subtotal_cents) as gross_subtotal_cents,
       sum(a.commissionable_cents) as commissionable_cents
from public.affiliate_attributions a
where a.affiliate_id is not null
  and a.basis in ('single_affiliate_code','first_affiliate_code')
group by 1,2,3;

insert into public.affiliate_programs (id, company_entity_id, name) values
  ('${PROG}', '${CO}', 'Starting Lineup'), ('${PROG_B}', '${CO_B}', 'Another company');
insert into public.affiliates (id, company_entity_id, program_id, display_name) values
  ('${AFF}', '${CO}', '${PROG}', 'Jon');
insert into public.shopify_connections (id, company_entity_id, shop_domain) values
  ('${CONN}', '${CO}', '${SHOP}');
insert into public.shopify_channel_map (company_entity_id, source_name, display_name) values
  ('${CO}', '3890849', 'Shop App');
`);

// Orders, their journeys and their attributions. Each `ord` is one case the
// pass has to get right; the journey is shaped exactly as Shopify's
// customerJourneySummary arrives in shopify_attribution_orders.
const visit = (id, at, { referrer = null, source = null, landing = null, utmSource = null } = {}) => ({
  __typename: 'CustomerVisit', id, occurredAt: at,
  referrerUrl: referrer, source, landingPage: landing,
  utmParameters: { source: utmSource, medium: null, campaign: null, content: null, term: null },
});
const journey = (visits) => ({
  order: { customerJourneySummary: { ready: true, firstVisit: visits[0], lastVisit: visits[visits.length - 1], moments: { nodes: visits } } },
});

const ORDERS = [
  // The live leak: the Shop App channel, and no journey at all -- 121 of
  // JON10's orders are exactly this (measured on production 2026-12-13).
  { id: 'o-shopapp', day: '2026-12-12', channel: '3890849', sub: 100, journey: null },
  // A coupon extension was the LAST click.
  { id: 'o-coupon-last', day: '2026-12-12', channel: 'web', sub: 200, journey: journey([
    visit('v1', '2026-12-11T10:00:00Z', { referrer: 'https://instagram.com/p/x', source: 'Instagram' }),
    visit('v2', '2026-12-12T09:00:00Z', { referrer: 'https://www.capitaloneshopping.com/offers', source: 'https://capitaloneshopping.com/' }),
  ]) },
  // The rep's own post was the last click, a coupon site only in the middle.
  { id: 'o-coupon-middle', day: '2026-12-12', channel: 'web', sub: 300, journey: journey([
    visit('v3', '2026-12-10T10:00:00Z', { referrer: 'https://capitaloneshopping.com/offers' }),
    visit('v4', '2026-12-12T09:00:00Z', { referrer: 'https://instagram.com/p/y', source: 'Instagram' }),
  ]) },
  // A host that merely ENDS with the pattern, which is not the same site.
  { id: 'o-notcoupon', day: '2026-12-12', channel: 'web', sub: 400, journey: journey([
    visit('v5', '2026-12-12T09:00:00Z', { referrer: 'https://mycapitaloneshopping.com/x' }),
  ]) },
  // A subdomain of the banned host.
  { id: 'o-subdomain', day: '2026-12-12', channel: 'web', sub: 500, journey: journey([
    visit('v6', '2026-12-12T09:00:00Z', { referrer: 'https://deals.capitaloneshopping.com/x' }),
  ]) },
  // Before the rule's effective_from.
  { id: 'o-old', day: '2026-11-20', channel: '3890849', sub: 600, journey: null },
  // Already paid out.
  { id: 'o-paid', day: '2026-12-12', channel: '3890849', sub: 700, journey: null },
  // Older than any window the nightly run or Studio will ever ask for, which
  // is the case a delete has to get right by itself.
  { id: 'o-ancient', day: '2026-09-15', channel: '3426665', sub: 1000, journey: null },
  // Its commission sits in a DRAFT payout -- a proposal nobody has signed.
  { id: 'o-draft', day: '2026-12-12', channel: '2329312', sub: 900, journey: null },
  // A clean order, which must never be touched by any of this.
  { id: 'o-clean', day: '2026-12-12', channel: 'web', sub: 800, journey: journey([
    visit('v7', '2026-12-12T09:00:00Z', { referrer: 'https://instagram.com/p/z', source: 'Instagram' }),
  ]) },
];

for (const o of ORDERS) {
  await db.exec(`
    insert into public.shopify_orders (company_entity_id, connection_id, shop_domain, order_id, order_number,
      source_name, currency, subtotal_price, refunded_subtotal, discount_codes, shopify_created_at)
    values ('${CO}', '${CONN}', '${SHOP}', '${o.id}', '#${o.id}', '${o.channel}', 'USD', ${o.sub}, 0,
            '["JON10"]'::jsonb, '${o.day}T12:00:00Z');
    insert into public.affiliate_attributions (company_entity_id, program_id, affiliate_id, shop_domain,
      order_id, order_number, order_day, order_currency, codes_on_order, matched_code, basis,
      gross_subtotal_cents, refunded_subtotal_cents, commissionable_cents)
    values ('${CO}', '${PROG}', '${AFF}', '${SHOP}', '${o.id}', '#${o.id}', '${o.day}', 'USD', 1, 'JON10',
            'single_affiliate_code', ${o.sub * 100}, 0, ${o.sub * 100});`);
  if (o.journey) {
    await db.query(
      `insert into public.shopify_attribution_orders (company_entity_id, connection_id, order_id, evidence)
       values ($1, $2, $3, $4::jsonb)`,
      [CO, CONN, o.id, JSON.stringify(o.journey)],
    );
  }
}

// The REAL accrual, sliced out of 20261210190000 ahead of its do-block, which
// patches a resolver this fixture does not have. Accrual is what turns "the
// base is zero" into "the money came back", so it is not stubbed.
const accrualSql = await readFile(new URL('../../supabase/migrations/20261210190000_affiliate_closed_program_reversals.sql', import.meta.url), 'utf8');
const accrualCut = accrualSql.indexOf('-- ─────');
assert.ok(accrualCut > 0, 'the accrual migration still has its divider');
await db.exec(accrualSql.slice(0, accrualCut));

let sql = await readFile(new URL('../../supabase/migrations/20261213060000_affiliate_payout_blocks.sql', import.meta.url), 'utf8');
const mutate = (from, to) => {
  assert.ok(sql.includes(from), `mutation ${MUT}: pattern not found`);
  sql = sql.split(from).join(to);
};
switch (MUT) {
  case '': break;
  case 'activedefault':
    mutate('  active            boolean not null default false,', '  active            boolean not null default true,');
    break;
  case 'nullbase':
    mutate('           commissionable_cents = 0,\n', '           commissionable_cents = null,\n');
    mutate(`      when 'blocked_source'        then affiliate_id is not null and commissionable_cents = 0`,
      `      when 'blocked_source'        then affiliate_id is not null and commissionable_cents is null`);
    break;
  case 'lastclick':
    mutate(`       and (r.touch = 'any' or f.is_last)`, '       and true');
    break;
  case 'suffixloose':
    mutate(`             when 'suffix'   then f.v = lower(btrim(r.pattern))
                               or f.v like ('%.' || lower(btrim(r.pattern)))`,
      `             when 'suffix'   then f.v like ('%' || lower(btrim(r.pattern)))`);
    break;
  case 'noeffective':
    mutate('       and (r.effective_from is null or f.order_day >= r.effective_from)', '       and true');
    break;
  case 'clawback':
    mutate('       and not exists (select 1 from settled s where s.attribution_id = a.id)', '       and true');
    break;
  case 'norelease':
    mutate('       and not exists (select 1 from matched x where x.attribution_id = a.id)\n    returning 1\n  ),\n  -- And an "approved before this rule" flag',
      '       and false\n    returning 1\n  ),\n  -- And an "approved before this rule" flag');
    break;
  case 'opengate':
    mutate(`  if coalesce(auth.role()::text, '') <> 'service_role'
     and (v_company is distinct from public.active_company_id()
          or not public.can_manage_affiliate_programs()) then
    raise exception 'affiliate_apply_payout_blocks: not permitted for this company'
      using errcode = '42501';
  end if;`, '  if false then raise exception \'unreachable\'; end if;');
    mutate('revoke execute on function public.affiliate_apply_payout_blocks(uuid, date, date) from public, anon;', '');
    break;
  case 'draftpaid':
    mutate(`          and po.status in ('approved', 'exported', 'marked_paid')`,
      `          and po.status <> 'void'`);
    break;
  case 'deletenoaccrue':
    mutate(`    perform public.affiliate_accrue_commissions(
      (r->>'p')::uuid, (r->>'f')::date, (r->>'t')::date);`, '    perform 1;');
    break;
  case 'deletenorelease':
    mutate(`create trigger affiliate_payout_blocks_release_before_delete
  before delete on public.affiliate_payout_blocks
  for each row execute function public.affiliate_payout_block_release_on_delete();`, '');
    break;
  // Handled later, where 20261213190000 is read.
  case 'noguards': break;
  default: throw new Error(`unknown mutation ${MUT}`);
}

// Applied twice, the way apply_all_post_merge.sql re-runs every migration.
await db.exec(sql);
await db.exec(sql);

// The two sweeps every new affiliate table is supposed to end with, taken
// verbatim from the migrations that own them, plus the two scope predicates
// they call. 20261213190000 is the migration that calls them for this table,
// and it is applied here so its own assertions run for real.
const slice = (text, from, to) => {
  const a = text.indexOf(from);
  assert.ok(a >= 0, `slice: ${from} not found`);
  const b = text.indexOf(to, a);
  assert.ok(b > a, `slice: ${to} not found after ${from}`);
  return text.slice(a, b + to.length);
};
const twinsSql = await readFile(new URL('../../supabase/migrations/20261201214000_close_drift_gaps_and_payout_returns.sql', import.meta.url), 'utf8');
const scopeSql = await readFile(new URL('../../supabase/migrations/20261121210000_affiliate_program_scoped_access.sql', import.meta.url), 'utf8');
await db.exec(`
create function public.affiliate_manager_scoped() returns boolean language sql as $$
  select coalesce(current_setting('test.scoped', true), 'no') = 'yes' $$;
create function public.affiliate_visible_program(p uuid) returns boolean language sql as $$
  select p is not null and p::text = coalesce(current_setting('test.held_program', true), '') $$;`);
await db.exec(slice(twinsSql, 'create or replace function public.attach_affiliate_same_company_twins()', 'end $fn$;'));
await db.exec(slice(scopeSql, 'create or replace function public.affiliate_program_scope_guard()', '$$;'));
await db.exec(slice(scopeSql, 'create or replace function public.attach_affiliate_program_scope_triggers()', 'end $fn$;'));
let guardsSql = await readFile(new URL('../../supabase/migrations/20261213190000_affiliate_payout_blocks_guards.sql', import.meta.url), 'utf8');
if (MUT === 'noguards') {
  // Both sweeps removed: the migration's own assertions must refuse to apply
  // rather than leave the table unguarded, which is how 20261213060000 went
  // out in the first place.
  guardsSql = guardsSql
    .replace('select public.attach_affiliate_same_company_twins();', '')
    .replace('select public.attach_affiliate_program_scope_triggers();', '');
}
await db.exec(guardsSql);
await db.exec(guardsSql);

const apply = async () => (await q(
  `select public.affiliate_apply_payout_blocks('${PROG}'::uuid, '2026-11-01'::date, '2026-12-31'::date) as r`))[0].r;
const accrue = async () => (await q(
  `select public.affiliate_accrue_commissions('${PROG}'::uuid, '2026-11-01'::date, '2026-12-31'::date) as r`))[0].r;
const row = async (id) => (await q(
  `select basis, commissionable_cents, blocked_prior_basis, blocked_value, blocked_rule_id is not null as flagged
     from public.affiliate_attributions where order_id = '${id}'`))[0];
const ledger = async (id) => Number((await q(
  `select coalesce(sum(l.amount_cents), 0)::bigint as owed
     from public.affiliate_commission_ledger l
     join public.affiliate_attributions a on a.id = l.attribution_id
    where a.order_id = '${id}'`))[0].owed);

await db.exec(`set test.role = 'service_role';`);

await test('A: SILO’s starter list changes no money until somebody switches a rule on', async () => {
  const cat = (await q('select count(*)::int as n from public.silo_coupon_source_catalog'))[0].n;
  assert.ok(cat >= 35, `the catalogue ships rows (${cat})`);
  // "Use SILO's list" is an INSERT of the catalogue, nothing more.
  await db.exec(`insert into public.affiliate_payout_blocks (company_entity_id, kind, pattern, match_mode, label)
    select '${CO}', c.kind, c.pattern, c.match_mode, c.label from public.silo_coupon_source_catalog c`);
  const off = (await q(`select count(*)::int as n from public.affiliate_payout_blocks where company_entity_id = '${CO}' and active`))[0].n;
  assert.equal(off, 0, 'every copied rule is off');
  // The first accrual is what the orders are worth before any rule bites:
  // 10% of each subtotal.
  const first = await accrue();
  // Every order but o-ancient, which is months outside this window -- that is
  // the whole point of it (M).
  assert.equal(first.entries_accrued, ORDERS.length - 1);
  assert.equal(await ledger('o-shopapp'), 1000);
  const r = await apply();
  assert.equal(r.rules_active, 0);
  assert.equal(r.orders_blocked, 0);
  assert.equal((await row('o-shopapp')).basis, 'single_affiliate_code');
});

// The order o-paid's commission is claimed by a payout that is not void,
// BEFORE any rule exists. That is the "paid before this rule" case.
await db.exec(`
insert into public.affiliate_payouts (id, company_entity_id, program_id, affiliate_id, currency, amount_cents, status)
values ('eeeeeeee-0000-4000-8000-000000000001', '${CO}', '${PROG}', '${AFF}', 'USD', 7000, 'marked_paid');
insert into public.affiliate_payout_items (company_entity_id, payout_id, ledger_entry_id, amount_cents)
select '${CO}', 'eeeeeeee-0000-4000-8000-000000000001', l.id, l.amount_cents
  from public.affiliate_commission_ledger l
  join public.affiliate_attributions a on a.id = l.attribution_id
 where a.order_id = 'o-paid';`);

await test('B: a channel rule blocks, with a base of zero, and the accrual reverses to the cent', async () => {
  await db.exec(`insert into public.affiliate_payout_blocks
    (company_entity_id, kind, pattern, match_mode, label, active, effective_from)
    values ('${CO}', 'channel', 'Shop App', 'exact', 'Shop App', true, '2026-12-01')`);
  const r = await apply();
  assert.equal(r.rules_active, 1);
  const a = await row('o-shopapp');
  assert.equal(a.basis, 'blocked_source');
  assert.equal(Number(a.commissionable_cents), 0, 'zero, not unknown');
  assert.equal(a.blocked_prior_basis, 'single_affiliate_code');
  assert.equal(a.blocked_value, 'shop app');
  // The channel map's display name is matched as well as Shopify's own id,
  // so a person writes "Shop App" and not 3890849.
  const owedBefore = await ledger('o-shopapp');
  assert.equal(owedBefore, 1000);
  const acc = await accrue();
  assert.ok(acc.entries_reduced >= 1, 'the reversal is appended');
  assert.equal(await ledger('o-shopapp'), 0, 'nothing is owed on a blocked order');
  // What the rule has held back is a measured number, not a guess: one order,
  // and the commission the reversal took back, to the cent.
  const [eff] = await q(`select orders_held::int as held, orders_paid_before_rule::int as paid,
                                revenue_not_credited_cents::bigint as rev, commission_reversed_cents::bigint as comm
                           from public.affiliate_payout_block_effect_v`);
  assert.equal(eff.held, 1);
  assert.equal(Number(eff.rev), 10000);
  assert.equal(Number(eff.comm), 1000, 'the rule took back exactly what was accrued');
  // And the clean order is untouched throughout.
  assert.equal((await row('o-clean')).basis, 'single_affiliate_code');
  assert.equal(await ledger('o-clean'), 8000);
});

await test('C: last click decides -- a coupon site mid-journey keeps the credit', async () => {
  // The rule is already there, copied from SILO's list in A and switched off.
  // Switching one on is the whole gesture.
  await db.exec(`update public.affiliate_payout_blocks
                    set active = true, touch = 'last', match_mode = 'suffix'
                  where company_entity_id = '${CO}' and kind = 'referrer_host'
                    and pattern = 'capitaloneshopping.com'`);
  await apply();
  assert.equal((await row('o-coupon-last')).basis, 'blocked_source', 'last click on the coupon site');
  assert.equal((await row('o-coupon-middle')).basis, 'single_affiliate_code', 'only a middle touch');
  // The same rule asked for any touch does block it.
  await db.exec(`update public.affiliate_payout_blocks set touch = 'any' where kind = 'referrer_host' and active`);
  await apply();
  assert.equal((await row('o-coupon-middle')).basis, 'blocked_source', 'any touch');
  await db.exec(`update public.affiliate_payout_blocks set touch = 'last' where kind = 'referrer_host' and active`);
  await apply();
  assert.equal((await row('o-coupon-middle')).basis, 'single_affiliate_code', 'and back');
});

await test('D: suffix covers subdomains and nothing else', async () => {
  await apply();
  assert.equal((await row('o-subdomain')).basis, 'blocked_source', 'deals.capitaloneshopping.com');
  assert.equal((await row('o-notcoupon')).basis, 'single_affiliate_code', 'mycapitaloneshopping.com is another site');
  // exact does not reach a subdomain at all.
  await db.exec(`update public.affiliate_payout_blocks set match_mode = 'exact' where kind = 'referrer_host' and active`);
  await apply();
  assert.equal((await row('o-subdomain')).basis, 'single_affiliate_code', 'exact is exact');
  await db.exec(`update public.affiliate_payout_blocks set match_mode = 'suffix' where kind = 'referrer_host' and active`);
  await apply();
  assert.equal((await row('o-subdomain')).basis, 'blocked_source');
});

await test('E: effective_from holds the rule off earlier orders', async () => {
  const a = await row('o-old');
  assert.equal(a.basis, 'single_affiliate_code', 'placed before the rule took effect');
  assert.equal(await ledger('o-old'), 6000);
});

await test('F: money already paid out is never clawed back', async () => {
  const a = await row('o-paid');
  assert.equal(a.basis, 'single_affiliate_code', 'the basis stands');
  assert.equal(Number(a.commissionable_cents), 70000, 'and so does the base');
  assert.equal(a.flagged, true, 'the rule is recorded beside it');
  assert.equal(a.blocked_prior_basis, null);
  await accrue();
  assert.equal(await ledger('o-paid'), 7000, 'the ledger is untouched');
});

await test('G: switching a rule off restores the exact basis and base, and it pays again', async () => {
  await db.exec(`update public.affiliate_payout_blocks set active = false where kind = 'channel'`);
  const r = await apply();
  assert.ok(r.orders_released >= 1);
  const a = await row('o-shopapp');
  assert.equal(a.basis, 'single_affiliate_code');
  assert.equal(Number(a.commissionable_cents), 10000);
  assert.equal(a.blocked_prior_basis, null);
  assert.equal(a.flagged, false);
  await accrue();
  assert.equal(await ledger('o-shopapp'), 1000, 'paid again');
  // The flag on the paid order goes too.
  assert.equal((await row('o-paid')).flagged, false);
  await db.exec(`update public.affiliate_payout_blocks set active = true where kind = 'channel'`);
  await apply();
  await accrue();
  assert.equal(await ledger('o-shopapp'), 0);
});

await test('H: a blocked order cannot carry money, and drops out of the rep’s revenue', async () => {
  const perf = (await q(`select coalesce(sum(gross_subtotal_cents), 0)::bigint as gross, coalesce(sum(attributed_orders), 0)::int as orders
     from public.affiliate_performance_v where affiliate_id = '${AFF}'`))[0];
  const blocked = (await q(`select count(*)::int as n from public.affiliate_attributions where basis = 'blocked_source'`))[0].n;
  assert.ok(blocked >= 3, `blocked rows exist (${blocked})`);
  assert.equal(perf.orders, ORDERS.length - blocked, 'blocked orders are not in the per-rep revenue');
  // The shape CHECK, not a convention: a blocked row with money in it is
  // refused outright, whoever writes it.
  assert.ok(await refused(`update public.affiliate_attributions set commissionable_cents = 5000
    where basis = 'blocked_source' and order_id = 'o-shopapp'`), 'blocked + money is refused');
  assert.ok(await refused(`update public.affiliate_attributions set blocked_rule_id = null
    where basis = 'blocked_source' and order_id = 'o-shopapp'`), 'blocked without a reason is refused');
});

await test('I: the gates hold', async () => {
  await db.exec(`set test.role = 'authenticated'; set test.uid = '${UID}'; set test.company = '${CO_B}';`);
  assert.ok(await refused(`select public.affiliate_apply_payout_blocks('${PROG}'::uuid, '2026-12-01'::date, '2026-12-31'::date)`),
    'another company');
  await db.exec(`set test.company = '${CO}'; set test.manage = 'no';`);
  assert.ok(await refused(`select public.affiliate_apply_payout_blocks('${PROG}'::uuid, '2026-12-01'::date, '2026-12-31'::date)`),
    'not a program manager');
  await db.exec(`set test.manage = 'yes';`);
  await db.exec(`select public.affiliate_apply_payout_blocks('${PROG}'::uuid, '2026-12-01'::date, '2026-12-31'::date)`);
  const [g] = await q(`select has_function_privilege('anon', 'public.affiliate_apply_payout_blocks(uuid,date,date)', 'execute') as anon,
                              has_function_privilege('authenticated', 'public.affiliate_apply_payout_blocks(uuid,date,date)', 'execute') as auth`);
  assert.equal(g.anon, false, 'anon has no EXECUTE');
  assert.equal(g.auth, true);
  // A range nobody should ask for is refused rather than quietly timed out.
  assert.ok(await refused(`select public.affiliate_apply_payout_blocks('${PROG}'::uuid, '2020-01-01'::date, '2026-12-31'::date)`),
    'an unbounded range');
  await db.exec(`set test.role = 'service_role';`);
});

await test('K: a DRAFT payout is not money -- the order blocks, and the stale draft cannot be approved', async () => {
  // The draft claims o-draft's commission, built before anybody wrote a rule.
  await db.exec(`
    insert into public.affiliate_payouts (id, company_entity_id, program_id, affiliate_id, currency, amount_cents, status)
    values ('eeeeeeee-0000-4000-8000-000000000002', '${CO}', '${PROG}', '${AFF}', 'USD', 9000, 'draft');
    insert into public.affiliate_payout_items (company_entity_id, payout_id, ledger_entry_id, amount_cents)
    select '${CO}', 'eeeeeeee-0000-4000-8000-000000000002', l.id, l.amount_cents
      from public.affiliate_commission_ledger l
      join public.affiliate_attributions a on a.id = l.attribution_id
     where a.order_id = 'o-draft';`);
  assert.equal(await ledger('o-draft'), 9000, 'accrued and claimed by the draft');

  await db.exec(`insert into public.affiliate_payout_blocks
    (company_entity_id, kind, pattern, match_mode, label, active)
    values ('${CO}', 'channel', '2329312', 'exact', 'Meta Shop', true)`);
  await apply();
  const a = await row('o-draft');
  assert.equal(a.basis, 'blocked_source', 'a draft is a proposal, not a payment');
  assert.equal(Number(a.commissionable_cents), 0);
  assert.equal(a.blocked_prior_basis, 'single_affiliate_code');
  await accrue();
  assert.equal(await ledger('o-draft'), 0, 'the commission is reversed');

  // Which is exactly the state affiliate_approve_payout refuses on: an
  // unclaimed negative entry for this affiliate means "void it and build
  // again", so the old total can never be approved and paid.
  const [n] = await q(`select coalesce(sum(l.amount_cents), 0)::bigint as newer
     from public.affiliate_commission_ledger l
    where l.company_entity_id = '${CO}' and l.affiliate_id = '${AFF}' and l.currency = 'USD'
      and l.amount_cents < 0
      and not exists (select 1 from public.affiliate_payout_items i where i.ledger_entry_id = l.id)`);
  assert.ok(Number(n.newer) <= -900, `the reversal is unclaimed and negative (${n.newer})`);
  // And the draft's own stored total no longer equals what its items are
  // worth once the reversal lands beside them -- the second guard in approve.
  const [d] = await q(`select p.amount_cents::bigint as says,
                              (select coalesce(sum(amount_cents), 0) from public.affiliate_payout_items where payout_id = p.id)::bigint as claims
                         from public.affiliate_payouts p where p.id = 'eeeeeeee-0000-4000-8000-000000000002'`);
  assert.equal(Number(d.says), 9000);
  assert.equal(Number(d.claims), 9000, 'the claim itself is history; the reversal is a new entry');
});

await test('L: deleting a rule releases what it blocked, and it pays again', async () => {
  // The shape check says a blocked_source row must name its rule, so without
  // the release this DELETE cannot succeed at all.
  await db.exec(`delete from public.affiliate_payout_blocks
                  where company_entity_id = '${CO}' and kind = 'channel' and pattern = '2329312'`);
  const a = await row('o-draft');
  assert.equal(a.basis, 'single_affiliate_code', 'the rule never applied');
  assert.equal(Number(a.commissionable_cents), 90000);
  assert.equal(a.blocked_prior_basis, null);
  assert.equal(a.flagged, false);
  // No accrual of our own: the delete carried its own, so the ledger is
  // already whole when it returns.
  assert.equal(await ledger('o-draft'), 9000, 'paid again, by the delete itself');
  // And a rule deleted while it was only FLAGGING a paid order takes its
  // reason with it rather than leaving a value pointing at nothing.
  await db.exec(`delete from public.affiliate_payout_blocks where company_entity_id = '${CO}' and kind = 'channel'`);
  const paid = await row('o-paid');
  assert.equal(paid.flagged, false);
  assert.equal(paid.blocked_value, null);
  assert.equal((await row('o-shopapp')).basis, 'single_affiliate_code');
});

await test('M: a delete accrues the dates it released, however old they are', async () => {
  await db.exec(`insert into public.affiliate_payout_blocks
    (company_entity_id, kind, pattern, match_mode, label, active)
    values ('${CO}', 'channel', '3426665', 'exact', 'An old channel', true)`);
  // Blocked over a range that reaches it. Nothing else ever will: the nightly
  // run and Studio both ask for the last 45 days.
  await db.exec(`select public.affiliate_apply_payout_blocks('${PROG}'::uuid, '2026-09-01'::date, '2026-12-31'::date)`);
  await db.exec(`select public.affiliate_accrue_commissions('${PROG}'::uuid, '2026-09-01'::date, '2026-12-31'::date)`);
  assert.equal((await row('o-ancient')).basis, 'blocked_source');
  assert.equal(await ledger('o-ancient'), 0, 'the commission was reversed');

  await db.exec(`delete from public.affiliate_payout_blocks
                  where company_entity_id = '${CO}' and kind = 'channel' and pattern = '3426665'`);
  const a = await row('o-ancient');
  assert.equal(a.basis, 'single_affiliate_code', 'the credit is back');
  assert.equal(Number(a.commissionable_cents), 100000);
  // And so is the money. Releasing the basis without this would count the
  // order as the rep's revenue again while the reversal stood in the ledger
  // unpaid, which no later 45-day run would ever reach.
  assert.equal(await ledger('o-ancient'), 10000, 'the commission came back with it');
  // The recent window a caller would ask for next changes nothing more.
  const after = await accrue();
  assert.equal(await ledger('o-ancient'), 10000);
  assert.ok(after.entries_accrued >= 0);
});

await test('N: the same-company twin and the program scope guard hold on the rules table', async () => {
  // The twin. A rule in company A naming company B's program is refused by
  // the database, not by a policy -- which is the point, because a dozen
  // definer functions are callable on the company gate alone.
  const [t] = await q(`select
    (select count(*)::int from pg_constraint
      where conrelid = 'public.affiliate_payout_blocks'::regclass
        and contype = 'f' and array_length(conkey, 1) = 2) as twins,
    (select confdeltype::text from pg_constraint
      where conrelid = 'public.affiliate_attributions'::regclass
        and conname = 'affiliate_attributions_blocked_rule_id_same_co') as blocked_rule_action,
    (select count(*)::int from pg_trigger
      where tgrelid = 'public.affiliate_payout_blocks'::regclass
        and tgname like '%\\_program\\_scope\\_%' and tgenabled <> 'D') as scope_triggers`);
  assert.ok(t.twins >= 1, 'program_id has a same-company twin');
  assert.equal(t.blocked_rule_action, 'n', "blocked_rule_id's twin still sets null, so a delete is not refused");
  assert.equal(t.scope_triggers, 3);

  await db.exec(`insert into public.affiliate_programs (id, company_entity_id, name)
                 values ('dddddddd-0000-4000-8000-000000000009', '${CO_B}', 'Another company')`);
  assert.ok(await refused(`insert into public.affiliate_payout_blocks
    (company_entity_id, program_id, kind, pattern, label)
    values ('${CO}', 'dddddddd-0000-4000-8000-000000000009', 'channel', 'x', 'x')`),
    "a rule cannot name another company's program");

  // The scope guard. A manager given ONE program cannot write a rule for
  // another, nor a company-wide rule (program_id null is everything).
  await db.exec(`set test.role = 'authenticated'; set test.uid = '${UID}';
                 set test.scoped = 'yes'; set test.held_program = '${PROG}';`);
  assert.ok(await refused(`insert into public.affiliate_payout_blocks
    (company_entity_id, program_id, kind, pattern, label)
    values ('${CO}', 'dddddddd-0000-4000-8000-000000000009', 'channel', 'y', 'y')`),
    'a program they were not given');
  assert.ok(await refused(`insert into public.affiliate_payout_blocks
    (company_entity_id, kind, pattern, label) values ('${CO}', 'channel', 'z', 'z')`),
    'and company-wide is not theirs to write');
  await db.exec(`insert into public.affiliate_payout_blocks
    (company_entity_id, program_id, kind, pattern, label)
    values ('${CO}', '${PROG}', 'channel', 'their own', 'their own')`);
  await db.exec(`set test.scoped = 'no'; set test.role = 'service_role';`);
  await db.exec(`delete from public.affiliate_payout_blocks where pattern = 'their own'`);
});

await test('J: the production verify fragment predicates read clean', async () => {
  const frag = await readFile(new URL('../../supabase/verify_v2_schema.d/affiliate-payout-blocks.sql', import.meta.url), 'utf8');
  for (const block of frag.split(/\n(?=select ')/).map((s) => s.trim()).filter((s) => s.startsWith("select '"))) {
    const [r] = await q(block);
    assert.equal(r.status, 'ok', `${r.check_name}: ${r.status}`);
  }
  // Not vacuously ok: with the shape CHECK gone it must say so.
  await db.exec('alter table public.affiliate_attributions drop constraint affiliate_attributions_basis_shape');
  const blocks = frag.split(/\n(?=select ')/).map((s) => s.trim()).filter((s) => s.startsWith("select '"));
  const statuses = [];
  for (const b of blocks) statuses.push((await q(b))[0].status);
  assert.ok(statuses.some((s) => s !== 'ok'), 'the fragment notices a missing shape check');
});

console.log(`# affiliate payout blocks database: ${passed} checks passed`);
