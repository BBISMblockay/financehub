// 20261210060000_buy_plan.sql on real PostgreSQL (PGlite), applied TWICE the
// way apply_all_post_merge.sql re-runs a file.
//
// WHY THIS FILE EXISTS. buy_plan_v answers one question -- how much of this
// category to order -- by adding up a plan and a position. Everything that can
// go wrong with it is silent: a run rate presented as the company's own frozen
// forecast, a projection share taken from a person's override without saying
// so, a service line nobody can buy appearing as the largest order on the
// page, an over-bought category reading as a negative order, an order-by date
// in the past read as an instruction, or another workspace's sales inflating
// the mix.
//
// What this proves:
//   A  the file APPLIES, twice, and both new tables have row-level security,
//      a company read policy, an admin write policy and no anon grant
//   B  a window the workspace has partly projected is a HYBRID plan, and the
//      two halves add up to the whole window
//   C  the frozen forecast used is the method the company's own competition
//      SELECTED, not whichever ledger row is newest
//   D  a category with no frozen forecast says so and uses its own run rate
//   E  a category nobody stocks and nobody has ever ordered gets no open to buy
//   F  a category taken out of planning carries no quantity, and says why
//   G  units past their ETA count as coverage and are reported separately
//   H  open_to_buy is the plan minus the position, floored at zero
//   I  order_by_date is never in the past
//   J  lead time falls through this factory's receipts -> this factory's
//      planned dates -> the company median, and NAMES the step it used
//   K  a hand-set mix share is reported as the person's number, never silently
//   L  a launch inside the window is flagged on its category
//   M  another workspace's sales, stock and POs reach none of it, and a member
//      who is not an admin cannot write the settings
//   N  the verify_v2_schema fragment answers ok here, and every statement in
//      it RUNS -- nothing else in this repo executes a verify fragment before
//      production does
//
// Mutations (CI runs each and requires the suite to FAIL):
//   BUY_PLAN_MUTATION=latededucted   late PO units stop counting as coverage, manufacturing an open to buy ~4x the real one
//   BUY_PLAN_MUTATION=anyforecast    the frozen forecast ignores which method was selected, so the newest ledger row wins
//   BUY_PLAN_MUTATION=notstockedbuys a category nobody stocks gets an open to buy again
//   BUY_PLAN_MUTATION=plannedbuys    a category taken out of planning carries a quantity again
//   BUY_PLAN_MUTATION=negativeotb    open_to_buy loses its floor, so an over-bought category reads as a negative order
//   BUY_PLAN_MUTATION=pastorderby    order_by_date loses its clamp and hands back a date in the past
//   BUY_PLAN_MUTATION=leadsilent     a measured factory lead time is reported as planned dates
//   BUY_PLAN_MUTATION=mixsilent      a person's own mix share is reported as a measurement
//   BUY_PLAN_MUTATION=anycompany     the sales mix drops its company filter
//
// Run: node --test scripts/tests/buy-plan-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const MUT = process.env.BUY_PLAN_MUTATION || '';
const MUTS = ['latededucted', 'anyforecast', 'notstockedbuys', 'plannedbuys',
  'negativeotb', 'pastorderby', 'leadsilent', 'mixsilent', 'anycompany',
  'projtwice', 'overallocate', 'oversum', 'noracelock', 'unscaledoverride'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';   // admin of A
const UM = 'aaaaaaaa-0000-4000-8000-000000000002';   // plain member of A
const UB = 'aaaaaaaa-0000-4000-8000-000000000003';   // member of B
const TODAY = '2026-12-10';
const HORIZON = 90;
const PROJ_DAYS = 20;

const as = async (uid, company, admin) => {
  await db.exec('reset role;');
  await db.query('select set_config($1,$2,false), set_config($3,$4,false), set_config($5,$6,false)',
    ['test.uid', uid || '', 'test.company', company || '', 'test.admin', admin ? 'on' : 'off']);
  await db.exec('set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const fails = async (sql, params = []) => {
  try { await db.query(sql, params); return null; } catch (error) { return String(error.message || error); }
};
const cat = async (name) => one('select * from public.buy_plan_v where product_type = $1', [name]);
const n = (v) => Number(v);
// A date column comes back as a Date here and as a string in production, and
// String(Date) is 'Thu Dec 10' -- which compares equal to nothing.
const ymd = (v) => (v instanceof Date
  ? new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  : String(v || '').slice(0, 10));

// ---------------------------------------------------------------------------
// Only what the migration is entitled to assume exists.
await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users (id) values ('${UA}'), ('${UM}'), ('${UB}');
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.is_admin_user() returns boolean language sql stable as
  $$ select current_setting('test.admin', true) = 'on' $$;
create function public.silo_business_today() returns date language sql stable as
  $$ select date '${TODAY}' $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create function public.refresh_chat_schema_catalog() returns void language plpgsql as $$ begin return; end $$;

create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');

create table public.revenue_projections (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  projection_date date, projected_sales numeric, projected_units integer, scenario text);
create table public.products_master (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  sku text, product_type text);
create table public.po_headers (
  id uuid primary key, company_entity_id uuid, factory_id uuid, po_name text,
  order_date date, expected_arrival_date date, status text);
create table public.po_lines (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  po_header_id uuid, title_snapshot text, sku_snapshot text,
  product_type_snapshot text, qty numeric);
create table public.product_type_profile (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  product_type text, is_forecastable boolean, classification_note text);
create table public.launch_calendar (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  product_type text, launch_date date, archived_at timestamptz);
create table public.forecast_method_selections (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  sku_category text, horizon_months integer, selected_method text,
  effective_from_cutoff date);
create table public.forecast_candidate_ledger (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  candidate_id text, cutoff_date date, sku_category text, horizon_days integer,
  forecast_qty numeric, voided_at timestamptz);

-- The three reads the plan takes from inventory, sales and lead times. In
-- production the first two are definer wrappers over matviews that already
-- filter by company and the third is a view from 20261210003000; here they are
-- plain tables with the same columns, which is all the migration may assume --
-- and having no filtering of their own is what makes M a real check.
create table public.inventory_on_hand_current_v (
  company_entity_id uuid, product_title text, product_type text,
  total_available_quantity numeric, total_available_inventory_value numeric);
create table public.sales_by_product_title_daily_v (
  company_entity_id uuid, product_title text, product_type text, day_date date,
  units_sold numeric, net_sales numeric);
create table public.demand_lead_time_v (
  company_entity_id uuid, scope text, factory_id uuid, product_title text,
  received_pos integer, received_median_days numeric, planned_median_days numeric);

grant select on all tables in schema public to authenticated;
`);

// ---------------------------------------------------------------------------
// The fixture, built so each claim has exactly one cause.
//
//  Tee        projections cover part of the window, a SELECTED frozen forecast
//             of 10 a day, a factory with receipts, and an open PO of which
//             part is already past its ETA           -> hybrid, short, measured
//  Hat        no frozen forecast, four times its plan on hand, a launch inside
//             the window and a mix share set by hand -> run rate, over-bought
//  Sock       six days of cover against a 90-day company lead  -> order today
//  Ornament   stocked and once ordered, but no sales at all    -> no plan
//  Service    sells, but no stock row and never on a PO        -> not stocked
//  Giveaway   taken out of planning by hand                    -> no quantity
const F1 = 'ffffffff-0000-4000-8000-000000000001';   // receipts: 30 days
const F2 = 'ffffffff-0000-4000-8000-000000000002';   // planned dates only: 50
const po = (i) => `cccccccc-0000-4000-8000-00000000000${i}`;

await db.exec(`
-- 20 days of the 90-day window are projected, at $1,000 a day.
insert into public.revenue_projections (company_entity_id, projection_date, projected_sales, projected_units, scenario)
select '${A}', d::date, 1000, 0, 'active'
  from generate_series(date '${TODAY}', date '${TODAY}' + ${PROJ_DAYS - 1}, interval '1 day') d;
-- A scenario nobody is working to, and days beyond the window: neither counts.
insert into public.revenue_projections (company_entity_id, projection_date, projected_sales, projected_units, scenario)
values ('${A}', date '${TODAY}' + 1, 500000, 0, 'what if'),
       ('${A}', date '${TODAY}' + 200, 500000, 0, 'active'),
       ('${B}', date '${TODAY}' + 1, 500000, 0, 'active');

-- Sales over the trailing 90 days: Tee 10/day at $20, Hat 5/day at $10,
-- Sock 2/day at $5, Service 1/day at $30.
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', 'Tee One', 'Tee', d::date, 10, 200
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', 'Hat One', 'Hat', d::date, 5, 50
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', 'Sock One', 'Sock', d::date, 2, 10
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', 'Protection', 'Service', d::date, 1, 30
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
-- The previous equal window, so momentum is a measured change and not a guess:
-- Tee sold half as much then.
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', 'Tee One', 'Tee', d::date, 5, 100
  from generate_series(date '${TODAY}' - 180, date '${TODAY}' - 91, interval '1 day') d;
-- Another workspace, selling the same categories ten times over.
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${B}', 'Their Tee', 'Tee', d::date, 100, 2000
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;

insert into public.inventory_on_hand_current_v
  (company_entity_id, product_title, product_type, total_available_quantity, total_available_inventory_value) values
  ('${A}', 'Tee One', 'Tee', 300, 6000),
  ('${A}', 'Hat One', 'Hat', 2000, 20000),
  ('${A}', 'Sock One', 'Sock', 10, 50),
  ('${A}', 'Ornament One', 'Ornament', 400, 1200),
  ('${A}', 'Giveaway Bag', 'Giveaway', 900, 0),
  ('${B}', 'Their Tee', 'Tee', 99999, 999999);

insert into public.po_headers (id, company_entity_id, factory_id, po_name, order_date, expected_arrival_date, status) values
  -- Tee: 200 units landing in three weeks, 100 units already two weeks late.
  ('${po(1)}', '${A}', '${F1}', 'PO-1', date '${TODAY}' - 40, date '${TODAY}' + 21, 'In Production'),
  ('${po(2)}', '${A}', '${F1}', 'PO-2', date '${TODAY}' - 90, date '${TODAY}' - 14, 'In Production'),
  -- Hat's only PO ever, from the factory that has planned dates alone.
  ('${po(3)}', '${A}', '${F2}', 'PO-3', date '${TODAY}' - 300, date '${TODAY}' - 250, 'Received'),
  -- Ornament was ordered once, from nobody in particular.
  ('${po(4)}', '${A}', null, 'PO-4', date '${TODAY}' - 200, date '${TODAY}' - 150, 'Received'),
  -- A draft, which is not an order, and another workspace's open PO.
  ('${po(5)}', '${A}', '${F1}', 'PO-5', date '${TODAY}' - 2, date '${TODAY}' + 30, 'Draft'),
  ('${po(6)}', '${B}', null, 'PO-6', date '${TODAY}' - 2, date '${TODAY}' + 30, 'In Production');

insert into public.po_lines (company_entity_id, po_header_id, title_snapshot, sku_snapshot, product_type_snapshot, qty) values
  ('${A}', '${po(1)}', 'Tee One', 'TEE-M', 'Tee', 200),
  ('${A}', '${po(2)}', 'Tee One', 'TEE-M', 'Tee', 100),
  ('${A}', '${po(3)}', 'Hat One', 'HAT-OS', 'Hat', 500),
  -- No type on the line: the catalog answers for the SKU.
  ('${A}', '${po(4)}', 'Ornament One', 'ORN-1', null, 300),
  ('${A}', '${po(5)}', 'Tee One', 'TEE-M', 'Tee', 9000),
  ('${B}', '${po(6)}', 'Their Tee', 'THEIR-M', 'Tee', 9000);

insert into public.products_master (company_entity_id, sku, product_type) values
  ('${A}', 'ORN-1', 'Ornament'), ('${A}', 'TEE-M', 'Tee');

-- The frozen forecast. The competition picked ratio_v1 for Tee; naive_v1 is a
-- LATER row for the same category that nothing selected, so a read that
-- ignores the selection takes it and forecasts ten times the demand.
insert into public.forecast_method_selections
  (company_entity_id, sku_category, horizon_months, selected_method, effective_from_cutoff) values
  ('${A}', 'Tee', 3, 'ratio_v1', date '2026-12-01'),
  ('${A}', 'Tee', 3, 'naive_v1', date '2026-09-01'),
  ('${A}', 'Hat', 6, 'ratio_v1', date '2026-12-01');
insert into public.forecast_candidate_ledger
  (company_entity_id, candidate_id, cutoff_date, sku_category, horizon_days, forecast_qty, voided_at) values
  ('${A}', 'ratio_v1', date '2026-12-01', 'Tee', 90, 900, null),
  ('${A}', 'naive_v1', date '2026-12-05', 'Tee', 90, 9000, null),
  -- Voided, and the wrong horizon: neither may be read.
  ('${A}', 'ratio_v1', date '2026-12-06', 'Tee', 90, 50000, now()),
  ('${A}', 'ratio_v1', date '2026-12-01', 'Hat', 180, 18000, null),
  ('${B}', 'ratio_v1', date '2026-12-01', 'Tee', 90, 99999, null);

-- Lead times. F1 has enough receipts to be measured; F2 has planned dates
-- only; the company median is the floor.
insert into public.demand_lead_time_v
  (company_entity_id, scope, factory_id, product_title, received_pos, received_median_days, planned_median_days) values
  ('${A}', 'factory', '${F1}', null, 4, 30, 25),
  ('${A}', 'factory', '${F2}', null, 1, null, 50),
  ('${A}', 'company', null, null, 9, 90, 70);

insert into public.product_type_profile (company_entity_id, product_type, is_forecastable, classification_note) values
  ('${A}', 'Giveaway', false, 'free with purchase, never bought');

insert into public.launch_calendar (company_entity_id, product_type, launch_date, archived_at) values
  ('${A}', 'Hat', date '${TODAY}' + 30, null),
  -- Archived, and beyond the window: neither is a launch to plan around.
  ('${A}', 'Hat', date '${TODAY}' + 10, now()),
  ('${A}', 'Tee', date '${TODAY}' + 200, null);
`);

// ---------------------------------------------------------------------------
let sql = await readFile(new URL('../../supabase/migrations/20261210060000_buy_plan.sql', import.meta.url), 'utf8');

// A mutation whose pattern no longer matches edits nothing and the suite goes
// vacuously green, which is the failure mode this repo has been bitten by.
const mutate = (find, replace) => {
  const next = sql.replace(find, replace);
  if (next === sql) throw new Error(`mutation ${MUT} matched nothing; its pattern is stale`);
  sql = next;
};

if (MUT === 'latededucted') {
  // Late units stop counting as coverage. On production they are 46% of
  // everything on order and none of it more than six months late, so this
  // manufactures an open to buy about four times the real one.
  mutate('         sum(p.qty)::numeric as on_order,',
         `         sum(p.qty) filter (
           where p.expected_arrival_date is null
             or p.expected_arrival_date >= (select d from today))::numeric as on_order,`);
}
if (MUT === 'anyforecast') {
  // The frozen read stops asking which method was selected, so the newest
  // ledger row wins whether anything picked it or not.
  mutate('    join sel s on s.sku_category = l.sku_category and s.selected_method = l.candidate_id',
         '    left join sel s on s.sku_category = l.sku_category');
}
if (MUT === 'notstockedbuys') {
  // A category with no stock row that has never been on a purchase order gets
  // an open to buy again -- which is how a checkout service line became the
  // largest order on the page.
  mutate('       case when c.not_planned or not (c.stock_rows > 0 or c.ever_ordered) then null\n            else greatest(',
         '       case when c.not_planned then null\n            else greatest(');
}
if (MUT === 'plannedbuys') {
  // A category somebody took out of planning carries a quantity again.
  mutate("       case when c.not_planned then null\n            else round(coalesce(c.projection_units_raw, 0) + c.history_units_raw) end as plan_units,",
         '       round(coalesce(c.projection_units_raw, 0) + c.history_units_raw) as plan_units,');
}
if (MUT === 'negativeotb') {
  // open_to_buy loses its floor, so a category holding four times its quarter
  // reads as an order for a negative number of units.
  mutate('            else greatest(round(coalesce(c.projection_units_raw, 0) + c.history_units_raw)\n                          - (c.on_hand + c.on_order), 0) end as open_to_buy,',
         '            else round(coalesce(c.projection_units_raw, 0) + c.history_units_raw)\n                          - (c.on_hand + c.on_order) end as open_to_buy,');
}
if (MUT === 'pastorderby') {
  // The order-by date loses its clamp, so a category already past its date is
  // handed a day in the past as an instruction.
  mutate(`            then greatest(
                   c.as_of + (round((c.on_hand + c.on_order)
                        / ((coalesce(c.projection_units_raw, 0) + c.history_units_raw)
                           / nullif(c.horizon_days, 0))) - c.lead_days)::integer,
                   c.as_of)`,
         `            then c.as_of + (round((c.on_hand + c.on_order)
                        / ((coalesce(c.projection_units_raw, 0) + c.history_units_raw)
                           / nullif(c.horizon_days, 0))) - c.lead_days)::integer`);
}
if (MUT === 'leadsilent') {
  // A measured factory lead time is reported as that factory's planned dates.
  // The number is still right, which is what makes it the dangerous one: a
  // buyer who distrusts planned dates has no way to see this one was measured.
  mutate("         case when b.factory_received_pos >= 2 and b.factory_received_days is not null\n                then 'this factory''s receipts'",
         "         case when false\n                then 'this factory''s receipts'");
}
if (MUT === 'mixsilent') {
  // A share a person set by hand is reported as a measurement.
  mutate(`         case when l.share_override_pct is null then 'actuals'
              when l.override_was_scaled then 'override, scaled to fit'
              else 'override' end as mix_source,`,
         "         'actuals' as mix_source,");
}
if (MUT === 'projtwice') {
  // The projected dollars are prorated by the projected fraction of the
  // window a second time, although they only ever covered those days. On a
  // 90-day window with 21 projected days that throws away 77% of the
  // projected half and can hide an open to buy outright.
  mutate(`              then p.proj_sales * (p.share_pct / 100.0) / p.price_per_unit`,
         `              then (p.proj_sales * (p.share_pct / 100.0) / p.price_per_unit)
                   * (p.proj_days::numeric / nullif(p.horizon_days, 0))`);
}
if (MUT === 'overallocate') {
  // A hand-set share stops taking from the others, so the categories without
  // one still divide the whole projection between them and the same dollar is
  // planned twice.
  mutate('         coalesce(l.share_override_pct, l.share_remainder_pct) as share_pct,',
         '         coalesce(l.share_override_pct, l.share_actual_pct) as share_pct,');
}
if (MUT === 'oversum') {
  // The set of hand-set shares may add up past 100%, so two categories can
  // each be given the whole projected total.
  mutate('  if v_total > 100 then', '  if v_total > 1000000 then');
}
if (MUT === 'noracelock') {
  // The per-company lock goes, so two sessions inserting 60% for two
  // different categories each see only their own uncommitted row, each sum to
  // 60%, and both commit. PGlite is one connection, so this is caught at the
  // source rather than by two live writers -- see the note on check K.
  mutate(`  perform pg_advisory_xact_lock(
    hashtext('public.buy_plan_mix_overrides'),
    hashtext(v_company::text));`, '');
}
if (MUT === 'unscaledoverride') {
  // A stored set over 100% is planned as it stands.
  mutate(`         case when coalesce(sum(o.share_pct), 0) > 100
              then 100 / sum(o.share_pct) else 1 end as override_scale`,
         '         1::numeric as override_scale');
}
if (MUT === 'anycompany') {
  // The sales mix drops its company filter, so another workspace's sales
  // decide this one's category shares and run rates.
  mutate(`    from public.sales_by_product_title_daily_v s, co, today t, cfg
   where s.company_entity_id = co.cid`,
         `    from public.sales_by_product_title_daily_v s, co, today t, cfg
   where true`);
}

// A: applied twice, the way apply_all_post_merge.sql re-runs a file.
await db.exec('reset role;');
await db.exec(sql);
await db.exec(sql);

await as(UA, A, true);

test('A  both new tables are locked down, and nothing is readable by anon', async () => {
  const guard = await one(`
    select
      (select count(*) from pg_class where oid in (
         'public.buy_plan_settings'::regclass, 'public.buy_plan_mix_overrides'::regclass)
         and relrowsecurity) as rls_on,
      (select count(*) from pg_policy
        where polrelid in ('public.buy_plan_settings'::regclass,
                           'public.buy_plan_mix_overrides'::regclass)) as policies,
      has_table_privilege('anon', 'public.buy_plan_settings', 'select') as anon_settings,
      has_table_privilege('anon', 'public.buy_plan_mix_overrides', 'select') as anon_mix,
      has_table_privilege('anon', 'public.buy_plan_v', 'select') as anon_view,
      coalesce((select option_value from pg_options_to_table(
                 (select reloptions from pg_class where oid = 'public.buy_plan_v'::regclass))
                where option_name = 'security_invoker'), 'false') as invoker`);
  assert.equal(n(guard.rls_on), 2, 'both tables need row-level security');
  assert.equal(n(guard.policies), 4, 'a read policy and a write policy on each');
  assert.equal(guard.anon_settings, false);
  assert.equal(guard.anon_mix, false);
  assert.equal(guard.anon_view, false);
  assert.equal(guard.invoker, 'true', 'the view must be security_invoker or it serves every workspace');
});

test('B  a partly projected window is a hybrid plan, and its halves cover it', async () => {
  const tee = await cat('Tee');
  assert.equal(tee.plan_source, 'hybrid');
  assert.equal(n(tee.projection_days), PROJ_DAYS, 'only the days actually projected, in the active scenario');
  assert.equal(n(tee.history_days), HORIZON - PROJ_DAYS);
  assert.ok(Math.abs(n(tee.plan_units) - (n(tee.projection_units) + n(tee.history_units))) <= 1,
    'the plan is its two halves and nothing else');
  // $26,100 of net sales over the window, $18,000 of it Tee.
  assert.equal(n(tee.price_per_unit), 20);
  assert.ok(Math.abs(n(tee.mix_share_pct) - 68.97) < 0.05, `share was ${tee.mix_share_pct}`);
  // The EXACT units, which is the only form of this check that catches a
  // second proration: $20,000 projected over 20 days, 68.9655% of it Tee, at
  // $20 a unit = 690. Prorating again by 20/90 would say 153 and the row
  // would still look plausible.
  assert.equal(n(tee.projection_units), 690,
    'the projected dollars already cover only the projected days');
});

test('C  the frozen forecast used is the method that was selected', async () => {
  const tee = await cat('Tee');
  assert.equal(tee.history_basis, 'frozen forecast');
  assert.equal(tee.forecast_method, 'ratio_v1');
  assert.equal(ymd(tee.forecast_cutoff), '2026-12-01');
  // 900 units over 90 days is 10 a day over the 70 unprojected days.
  assert.equal(n(tee.history_units), 700, 'the selected method, not the newest ledger row');
});

test('D  a category with no frozen forecast says so and uses its own run rate', async () => {
  const hat = await cat('Hat');
  assert.equal(hat.history_basis, 'run rate');
  assert.equal(hat.forecast_method, null, 'a 6-month ledger row is not this window');
  assert.equal(n(hat.history_units), 350, '5 a day over the 70 unprojected days');
});

test('E  a category nobody stocks and nobody ever ordered gets no open to buy', async () => {
  const svc = await cat('Service');
  assert.equal(svc.is_stocked, false);
  assert.equal(svc.plan_source, 'not stocked');
  assert.equal(svc.open_to_buy, null, 'the largest order on the page was once a checkout service line');
  const orn = await cat('Ornament');
  assert.equal(orn.is_stocked, true, 'stocked and ordered once, through the catalog type of its SKU');
  assert.equal(orn.plan_source, 'no plan', 'no sales in the window is not a quantity');
  assert.equal(orn.has_plan, false);
});

test('F  a category taken out of planning carries no quantity, and says why', async () => {
  const give = await cat('Giveaway');
  assert.equal(give.not_planned, true);
  assert.equal(give.plan_units, null);
  assert.equal(give.open_to_buy, null);
  assert.equal(give.plan_source, 'not planned');
  assert.equal(give.not_planned_because, 'free with purchase, never bought');
});

test('G  units past their ETA count as coverage and are reported separately', async () => {
  const tee = await cat('Tee');
  assert.equal(n(tee.on_order), 300, '200 landing in three weeks and 100 already late; the Draft is not an order');
  assert.equal(n(tee.on_order_late), 100);
  assert.equal(n(tee.position_units), n(tee.on_hand) + 300);
  assert.equal(n(tee.on_hand), 300);
});

test('H  open to buy is the plan minus the position, floored at zero', async () => {
  const tee = await cat('Tee');
  assert.equal(n(tee.open_to_buy), Math.max(n(tee.plan_units) - n(tee.position_units), 0));
  assert.ok(n(tee.open_to_buy) > 0, 'Tee is short against its own plan');
  const hat = await cat('Hat');
  assert.ok(n(hat.position_units) > n(hat.plan_units) * 2, 'Hat holds more than twice its window');
  assert.equal(n(hat.open_to_buy), 0, 'an over-bought category is not a negative order');
  assert.ok(n(hat.cover_x) > 2, `cover was ${hat.cover_x}`);
});

test('I  the order-by date is never in the past', async () => {
  const sock = await cat('Sock');
  assert.ok(n(sock.cover_days) < n(sock.lead_days), 'Sock runs out long before an order could land');
  assert.equal(ymd(sock.order_by_date), TODAY, 'already past its date reads as today, not as a day gone by');
  const tee = await cat('Tee');
  assert.ok(ymd(tee.order_by_date) > TODAY, 'Tee has time, and the date says how much');
});

test('J  lead time names the step it stopped at', async () => {
  const tee = await cat('Tee');
  assert.equal(n(tee.lead_days), 30);
  assert.equal(tee.lead_source, "this factory's receipts");
  assert.equal(tee.lead_basis, 'received');
  const hat = await cat('Hat');
  assert.equal(n(hat.lead_days), 50);
  assert.equal(hat.lead_source, "this factory's planned dates");
  assert.equal(hat.lead_basis, 'planned', 'a planned date is never reported as measured');
  const sock = await cat('Sock');
  assert.equal(n(sock.lead_days), 90);
  assert.equal(sock.lead_source, 'company median');
});

test('K  a hand-set mix share takes from the others, and a set over 100% is refused', async () => {
  const before = await cat('Hat');
  assert.equal(before.mix_source, 'actuals');
  await db.query(`insert into public.buy_plan_mix_overrides
      (company_entity_id, product_type, share_pct, note) values ($1, 'Hat', 40, 'pushing hats')`, [A]);
  const after = await cat('Hat');
  assert.equal(after.mix_source, 'override');
  assert.equal(n(after.mix_share_pct), 40);
  assert.ok(n(after.projection_units) > n(before.projection_units), 'the override is what the plan uses');

  // The 60% left over is divided between the categories WITHOUT one, in
  // proportion to their own sales -- so one projected dollar is never planned
  // twice. Tee had 68.97% of everything; of the three categories with no
  // override it has $18,000 of $21,600, and 60% of that is 50%.
  const tee = await cat('Tee');
  assert.equal(tee.mix_source, 'actuals');
  assert.ok(Math.abs(n(tee.mix_share_pct) - 50) < 0.05, `Tee took ${tee.mix_share_pct}`);
  const shares = (await rows('select mix_share_pct from public.buy_plan_v where mix_share_pct is not null'))
    .reduce((t, r) => t + n(r.mix_share_pct), 0);
  assert.ok(Math.abs(shares - 100) < 0.2, `the shares add up to ${shares}`);

  // Two categories at 60% each would plan 120% of the projection.
  const refused = await fails(`insert into public.buy_plan_mix_overrides
      (company_entity_id, product_type, share_pct) values ($1, 'Tee', 61)`, [A]);
  assert.ok(refused && /buy_plan_mix_overrides_total_exceeded/.test(refused),
    `a set of shares over 100% must be refused: ${refused}`);
  // Moving a share from one category to another inside one transaction must
  // still be possible, which is why the trigger is deferrable.
  await db.exec('begin; set constraints all deferred;');
  await db.query(`insert into public.buy_plan_mix_overrides
      (company_entity_id, product_type, share_pct) values ($1, 'Sock', 60)`, [A]);
  await db.query(`delete from public.buy_plan_mix_overrides
     where company_entity_id = $1 and product_type = 'Hat'`, [A]);
  await db.exec('commit;');
  const sock = await cat('Sock');
  assert.equal(n(sock.mix_share_pct), 60, 'the move went through as one change');

  await db.query('delete from public.buy_plan_mix_overrides where company_entity_id = $1', [A]);
});

test('K2 the check is serialised per company, and the plan is right even if it is not', async () => {
  // TWO WRITERS. PGlite is a single connection, so the race itself cannot be
  // staged here: what is asserted is that the check takes a transaction-scoped
  // lock on the company BEFORE it sums, which is the only thing that
  // serialises two inserts of rows that do not exist yet (there is no row for
  // the second writer to have locked). Mutation `noracelock`. The live
  // two-session proof belongs on a real database and is named in the PR.
  await db.exec('reset role;');
  const body = (await one(
    "select pg_get_functiondef(p.oid) as src from pg_proc p where p.proname = 'buy_plan_mix_overrides_total_ok'")).src;
  const lockAt = body.indexOf('pg_advisory_xact_lock');
  const sumAt = body.indexOf('sum(share_pct)');
  assert.ok(lockAt > 0, 'the check must serialise writers for the company');
  assert.ok(lockAt < sumAt, 'the lock has to be taken before the sum, or it serialises nothing');

  // And the state that race would leave cannot make the PLAN wrong. Written
  // here with the trigger off, which is exactly what two winning writers
  // would have produced.
  await db.exec('alter table public.buy_plan_mix_overrides disable trigger buy_plan_mix_overrides_total;');
  await db.query(`insert into public.buy_plan_mix_overrides (company_entity_id, product_type, share_pct)
       values ($1, 'Hat', 60), ($1, 'Tee', 60)`, [A]);
  await db.exec('alter table public.buy_plan_mix_overrides enable trigger buy_plan_mix_overrides_total;');
  await as(UA, A, true);

  const hat = await cat('Hat');
  const tee = await cat('Tee');
  assert.equal(hat.mix_source, 'override, scaled to fit', 'the row says the number is not the one typed');
  assert.ok(Math.abs(n(hat.mix_share_pct) - 50) < 0.05, `Hat took ${hat.mix_share_pct}`);
  assert.ok(Math.abs(n(tee.mix_share_pct) - 50) < 0.05, `Tee took ${tee.mix_share_pct}`);
  const shares = (await rows('select mix_share_pct from public.buy_plan_v where mix_share_pct is not null'))
    .reduce((t, r) => t + n(r.mix_share_pct), 0);
  assert.ok(Math.abs(shares - 100) < 0.2, `120% stored, ${shares}% planned`);

  await db.query('delete from public.buy_plan_mix_overrides where company_entity_id = $1', [A]);
});

test('L  a launch inside the window is flagged on its category', async () => {
  const hat = await cat('Hat');
  assert.equal(n(hat.launches_in_window), 1, 'the archived one and the one 200 days out are not launches to plan around');
  assert.equal(ymd(hat.next_launch_date), '2027-01-09');
  const tee = await cat('Tee');
  assert.equal(n(tee.launches_in_window), 0);
});

test('M  another workspace reaches none of it, and a member cannot write settings', async () => {
  await as(UA, A, true);
  const tee = await cat('Tee');
  assert.equal(n(tee.units_window), 900, "10 a day for 90 days: this workspace's own sales alone");
  assert.equal(n(tee.units_prior), 450);
  assert.equal(n(tee.momentum_pct), 100);

  await as(UB, B, false);
  const theirs = await rows('select product_type, on_hand from public.buy_plan_v order by 1');
  assert.deepEqual(theirs.map((r) => r.product_type), ['Tee'], "B sees B's one category");
  assert.equal(n(theirs[0].on_hand), 99999);

  await as(UM, A, false);
  const refused = await fails(
    'insert into public.buy_plan_settings (company_entity_id, horizon_days) values ($1, 30)', [A]);
  assert.ok(refused && /policy/i.test(refused), `a member must not set the plan window: ${refused}`);
  await as(UA, A, true);
  await db.query('insert into public.buy_plan_settings (company_entity_id, horizon_days) values ($1, 30)', [A]);
  const short = await cat('Tee');
  assert.equal(n(short.horizon_days), 30, "an admin's own window is the one the plan uses");
  assert.equal(n(short.history_days), 10, '20 projected days of a 30-day window leaves 10');
  await db.query('delete from public.buy_plan_settings where company_entity_id = $1', [A]);
});

test('N  every statement of the verify fragment runs, and it answers ok', async () => {
  const text = await readFile(new URL('../../supabase/verify_v2_schema.d/buy_plan.sql', import.meta.url), 'utf8');
  // Split the way the drift check itself splits it: a naive split on ';'
  // breaks inside the quoted messages, which is exactly the kind of statement
  // that cannot run and that the drift check reports as "could not run".
  const statements = splitSqlStatements(text);
  assert.ok(statements.length >= 1, 'the fragment has to contain a statement');
  await db.exec('reset role;');
  for (const statement of statements) {
    const answer = await rows(statement.text);
    assert.ok(answer.length === 1, 'each check answers with one row');
    const value = String(Object.values(answer[0])[0] || '');
    assert.ok(value.startsWith('ok '), `verify fragment said: ${value}`);
  }
  await as(UA, A, true);
});
