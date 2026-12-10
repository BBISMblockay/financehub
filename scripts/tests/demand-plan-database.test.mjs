// 20261210003000_demand_plan.sql on real PostgreSQL (PGlite), applied TWICE
// the way apply_all_post_merge.sql re-runs a file.
//
// WHY THIS FILE EXISTS. The Demand plan tab tells a buyer what to order and
// how much. Every claim it makes is this migration's arithmetic, so the things
// that can go wrong are silent and expensive: a lead time that quietly falls
// back to the company median without saying so, a seasonal verdict passed on a
// title too young to have one, a variant split that double-counts a SKU
// carrying two variant names, or a plan that reads another workspace's stock.
//
// What this proves:
//   A  the file APPLIES, twice, and both new tables have row-level security,
//      a company read policy, an admin write policy and no anon grant
//   B  lead time falls through title receipts -> factory receipts -> title
//      planned -> factory planned -> company, and NAMES the step it used
//   C  a planned date is never reported as measured
//   D  a title with no selling history from a year ago is never called
//      out_of_season, however empty its arrival window is
//   E  a title that WAS selling a year ago and sold nothing in the arrival
//      window is called out_of_season and gets no quantity
//   F  risk_30d uses the price actually realised, and above_threshold follows
//      the workspace's own threshold
//   G  an excluded title, and a hand-excluded product type, get no quantity
//   H  at_risk means it runs dry before its own PO lands, which is not
//      order_now
//   I  the variant split groups by SKU, so one SKU under two variant names is
//      ONE row with both locations' stock, and the shares total the title
//   J  a member of another workspace sees none of it, and no member can write
//      the plan
//   K  the verify_v2_schema fragment answers ok here and PARSES on a database
//      that has none of these objects
//
// Mutations (CI runs each and requires the suite to FAIL):
//   DEMAND_PLAN_MUTATION=leadsilent     lead_source always says company median, so a measured number looks like a guess
//   DEMAND_PLAN_MUTATION=plannedismeasured  planned dates are reported as measured, and a buyer trusts a date that runs 19 days late
//   DEMAND_PLAN_MUTATION=seasonguess    the year-of-history guard goes, so a first-year title gets a seasonal verdict
//   DEMAND_PLAN_MUTATION=excludedbuys   an excluded title gets a quantity again
//   DEMAND_PLAN_MUTATION=variantbyname  variants group by variant title, so one SKU with two names is split in two
//   DEMAND_PLAN_MUTATION=nothreshold    above_threshold ignores the workspace's threshold
//   DEMAND_PLAN_MUTATION=anycompany     the plan drops its company filter
//
// Run: node --test scripts/tests/demand-plan-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { readSharedText } from '../lib/shared-file-fragments.mjs';

const MUT = process.env.DEMAND_PLAN_MUTATION || '';
const MUTS = ['leadsilent', 'plannedismeasured', 'seasonguess', 'excludedbuys',
  'variantbyname', 'nothreshold', 'anycompany', 'companywindow', 'seasonbuys', 'fixed90'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';   // admin of A
const UM = 'aaaaaaaa-0000-4000-8000-000000000002';   // plain member of A
const UB = 'aaaaaaaa-0000-4000-8000-000000000003';   // member of B
const TODAY = '2026-12-09';

const asSuper = () => db.exec('reset role;');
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
const plan = async (title) => one(
  'select * from public.demand_plan_v where product_title = $1', [title]);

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

create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');

create table public.factories (
  id uuid primary key, company_entity_id uuid, factory_name text);
create table public.po_headers (
  id uuid primary key, company_entity_id uuid, factory_id uuid, po_name text,
  order_date date, expected_arrival_date date, status text);
create table public.po_lines (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  po_header_id uuid, title_snapshot text, sku_snapshot text,
  product_type_snapshot text, qty numeric);
create table public.incoming_shipments (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  po_header_id uuid, received_date date);
create table public.product_type_profile (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  product_type text, is_forecastable boolean, classification_note text);

-- The three reads the plan takes from inventory and sales. In production these
-- are definer wrappers over matviews that already filter by company; here they
-- are plain tables with the same columns, which is all the migration may
-- assume about them.
create table public.inventory_on_hand_current_v (
  company_entity_id uuid, product_title text, product_type text,
  total_available_quantity numeric, total_available_inventory_value numeric);
create table public.inventory_workboard_v (
  company_entity_id uuid, product_title text, variant_title text, variant_sku text,
  location_tag text, total_available_quantity numeric,
  qty_7d numeric, sold_30 numeric, qty_90d numeric, qty_120d numeric, qty_365d numeric,
  avg_day_7 numeric, avg_day_30 numeric, avg_day_90 numeric, avg_day_120 numeric,
  avg_day_365 numeric, velocity_matched boolean, last_sold_date date);
create table public.sales_by_product_title_daily_v (
  company_entity_id uuid, product_title text, product_type text, day_date date,
  units_sold numeric, net_sales numeric);

-- In production every one of these is readable by a member, each behind its
-- own RLS or a definer wrapper that filters by company. The plan may assume
-- the read, never the filtering -- which is why J checks the company boundary
-- against stand-ins that have none.
grant select on all tables in schema public to authenticated;
`);

// ---------------------------------------------------------------------------
// The fixture, built so each claim has exactly one cause.
//
//  STEADY      sells every day, has a year of history, its own receipts, so it
//              is the measured case
//  FACTORYONLY no receipts of its own but its factory has two, so it inherits
//  PLANNEDONLY only planned dates anywhere, so it must say so
//  NEWTHING    first sold six weeks ago: an empty arrival window proves nothing
//  SANTA       sold heavily a year ago but nothing in the arrival window
//  EXCLUDED    a title somebody took out of the plan
//  GIVEAWAY    a product type excluded by hand
//  INFLIGHT    covered for 20 days, with a PO that lands in 60
//  SHORTLEAD   its own receipts land in 14 days while the company median is
//              ~95, and it sold a year ago ONLY in its own 14-day window --
//              so the company's window would call it out of season
const F1 = 'ffffffff-0000-4000-8000-000000000001';   // factory with receipts
const F2 = 'ffffffff-0000-4000-8000-000000000002';   // factory with plans only
const F3 = 'ffffffff-0000-4000-8000-000000000003';   // factory that ships in 14 days
const po = (n) => `cccccccc-0000-4000-8000-00000000000${n}`;

await db.exec(`
insert into public.factories (id, company_entity_id, factory_name) values
  ('${F1}', '${A}', 'Receipts Factory'), ('${F2}', '${A}', 'Planner Factory'),
  ('${F3}', '${A}', 'Quick Factory');

-- F1: two POs ordered 120 days ago, received 100 days later -> 100-day lead
insert into public.po_headers (id, company_entity_id, factory_id, po_name, order_date, expected_arrival_date, status) values
  ('${po(1)}', '${A}', '${F1}', 'PO-1', date '${TODAY}' - 200, date '${TODAY}' - 130, 'Received'),
  ('${po(2)}', '${A}', '${F1}', 'PO-2', date '${TODAY}' - 190, date '${TODAY}' - 120, 'Received'),
  -- F2 has planned dates only, 60 days apart
  ('${po(3)}', '${A}', '${F2}', 'PO-3', date '${TODAY}' - 300, date '${TODAY}' - 240, 'Received'),
  ('${po(4)}', '${A}', '${F2}', 'PO-4', date '${TODAY}' - 280, date '${TODAY}' - 220, 'Received'),
  -- the open PO that lands in 60 days, covering INFLIGHT
  ('${po(5)}', '${A}', '${F1}', 'PO-5', date '${TODAY}' - 30, date '${TODAY}' + 60, 'In Production'),
  -- another workspace's PO, which must never reach A's plan
  ('${po(6)}', '${B}', null, 'PO-6', date '${TODAY}' - 20, date '${TODAY}' + 40, 'In Production'),
  -- F3 ships in 14 days, twice over
  ('${po(7)}', '${A}', '${F3}', 'PO-7', date '${TODAY}' - 60, date '${TODAY}' - 46, 'Received'),
  ('${po(8)}', '${A}', '${F3}', 'PO-8', date '${TODAY}' - 50, date '${TODAY}' - 36, 'Received');

insert into public.incoming_shipments (company_entity_id, po_header_id, received_date) values
  ('${A}', '${po(1)}', date '${TODAY}' - 100),
  ('${A}', '${po(2)}', date '${TODAY}' - 90),
  ('${A}', '${po(7)}', date '${TODAY}' - 46),
  ('${A}', '${po(8)}', date '${TODAY}' - 36);

insert into public.po_lines (company_entity_id, po_header_id, title_snapshot, sku_snapshot, qty) values
  ('${A}', '${po(1)}', 'STEADY', 'STEADY-M', 500),
  ('${A}', '${po(2)}', 'STEADY', 'STEADY-M', 500),
  ('${A}', '${po(3)}', 'PLANNEDONLY', 'PLANNEDONLY-M', 100),
  ('${A}', '${po(4)}', 'PLANNEDONLY', 'PLANNEDONLY-M', 100),
  ('${A}', '${po(5)}', 'INFLIGHT', 'INFLIGHT-M', 600),
  ('${B}', '${po(6)}', 'THEIRS', 'THEIRS-M', 900),
  ('${A}', '${po(7)}', 'SHORTLEAD', 'SHORTLEAD-M', 200),
  ('${A}', '${po(8)}', 'SHORTLEAD', 'SHORTLEAD-M', 200);

insert into public.product_type_profile (company_entity_id, product_type, is_forecastable, classification_note) values
  ('${A}', 'Giveaway', false, 'free with purchase, never bought');
`);

// Stock: every title in A, plus one row in B that must stay invisible.
await db.exec(`
insert into public.inventory_on_hand_current_v
  (company_entity_id, product_title, product_type, total_available_quantity, total_available_inventory_value) values
  ('${A}', 'STEADY', 'Tee', 100, 2000),
  ('${A}', 'FACTORYONLY', 'Tee', 50, 1000),
  ('${A}', 'PLANNEDONLY', 'Tee', 40, 800),
  ('${A}', 'NEWTHING', 'Tee', 10, 200),
  ('${A}', 'SANTA', 'Tee', 5, 100),
  ('${A}', 'EXCLUDED', 'Tee', 0, 0),
  ('${A}', 'GIVEAWAY', 'Giveaway', 300, 0),
  ('${A}', 'INFLIGHT', 'Tee', 200, 4000),
  ('${A}', 'SHORTLEAD', 'Tee', 20, 400),
  ('${B}', 'THEIRS', 'Tee', 999, 9999);
`);

// FACTORYONLY has no PO line of its own, so its only route to a lead time is
// its factory -- which it reaches through the PO its stock came in on.
await db.exec(`
insert into public.po_lines (company_entity_id, po_header_id, title_snapshot, sku_snapshot, qty) values
  ('${A}', '${po(1)}', 'FACTORYONLY', 'FACTORYONLY-M', 10);
`);

// Sales. generate_series keeps the fixture honest: a real velocity over the
// real window rather than one hand-written number.
await db.exec(`
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', 'STEADY', 'Tee', d::date, 10, 200
  from generate_series(date '${TODAY}' - 400, date '${TODAY}' - 1, interval '1 day') d;

insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', t, 'Tee', d::date, 4, 80
  from generate_series(date '${TODAY}' - 400, date '${TODAY}' - 1, interval '1 day') d,
       (values ('FACTORYONLY'), ('PLANNEDONLY'), ('INFLIGHT'), ('EXCLUDED')) v(t);

-- GIVEAWAY sells like anything else; it is excluded by its TYPE, not by demand
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', 'GIVEAWAY', 'Giveaway', d::date, 20, 0
  from generate_series(date '${TODAY}' - 400, date '${TODAY}' - 1, interval '1 day') d;

-- NEWTHING: six weeks old. Nothing a year ago, nothing in the arrival window.
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', 'NEWTHING', 'Tee', d::date, 30, 900
  from generate_series(date '${TODAY}' - 42, date '${TODAY}' - 1, interval '1 day') d;

-- SANTA: selling hard now and a year ago, nothing at all in the spring.
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', 'SANTA', 'Tee', d::date, 25, 500
  from generate_series(date '${TODAY}' - 40, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', 'SANTA', 'Tee', d::date, 25, 500
  from generate_series(date '${TODAY}' - 400, date '${TODAY}' - 360, interval '1 day') d;

-- SHORTLEAD: selling now, and a year ago ONLY in the window its own 14-day
-- lead lands in. The company's 95-day window a year ago is empty for it, so
-- judging it on the company's window would call it out of season and drop it
-- out of the buy list.
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', 'SHORTLEAD', 'Tee', d::date, 6, 120
  from generate_series(date '${TODAY}' - 40, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${A}', 'SHORTLEAD', 'Tee', d::date, 20, 400
  from generate_series(date '${TODAY}' - 380, date '${TODAY}' - 325, interval '1 day') d;

insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, day_date, units_sold, net_sales)
select '${B}', 'THEIRS', 'Tee', d::date, 50, 1000
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
`);

// Variants. STEADY-S carries TWO variant names over two locations, which is
// the production shape this grouping exists for.
await db.exec(`
-- The 7-day columns carry a DIFFERENT mix from the 90-day ones on purpose:
-- STEADY-L has just taken over the size mix, which is what a workspace that
-- shortens its window is trying to see.
insert into public.inventory_workboard_v
  (company_entity_id, product_title, variant_title, variant_sku, location_tag,
   total_available_quantity, qty_7d, sold_30, qty_90d, qty_120d, qty_365d,
   avg_day_7, avg_day_30, avg_day_90, avg_day_120, avg_day_365,
   velocity_matched, last_sold_date) values
  ('${A}', 'STEADY', 'S',      'STEADY-S', 'online', 60,  7, 100, 300, 400, 1200, 1.0, 3.33, 3.33, 3.33, 3.29, true, date '${TODAY}' - 1),
  ('${A}', 'STEADY', 'Small',  'STEADY-S', 'retail', 40,  0,  30, 100, 130,  400, 0.0, 1.00, 1.11, 1.08, 1.10, true, date '${TODAY}' - 2),
  ('${A}', 'STEADY', 'M',      'STEADY-M', 'online', 10,  7, 160, 500, 650, 2000, 1.0, 5.33, 5.55, 5.42, 5.48, true, date '${TODAY}' - 1),
  ('${A}', 'STEADY', 'L',      'STEADY-L', 'online', 30, 56,  40, 100, 130,  400, 8.0, 1.33, 1.11, 1.08, 1.10, true, date '${TODAY}' - 3),
  ('${A}', 'INFLIGHT', 'M',    'INFLIGHT-M', 'online', 200, 28, 120, 360, 480, 1400, 4.0, 4.0, 4.0, 4.0, 3.8, true, date '${TODAY}' - 1),
  ('${B}', 'THEIRS', 'M',      'THEIRS-M', 'online', 99,  70, 300, 900, 1200, 3600, 10.0, 10.0, 10.0, 10.0, 9.8, true, date '${TODAY}' - 1);
`);

// ---------------------------------------------------------------------------
let sql = await readFile(new URL('../../supabase/migrations/20261210003000_demand_plan.sql', import.meta.url), 'utf8');

// A mutation whose pattern no longer matches edits nothing and the suite goes
// vacuously green, which is the failure mode this repo has been bitten by.
const mutate = (find, replace) => {
  const next = sql.replace(find, replace);
  if (next === sql) throw new Error(`mutation ${MUT} matched nothing; its pattern is stale`);
  sql = next;
};

if (MUT === 'leadsilent') {
  // Every row claims the company median, so a measured lead time and a guess
  // read the same on screen.
  mutate("when lt.received_pos >= 2   then 'this title''s own receipts'",
                    "when false then 'this title''s own receipts'");
}
if (MUT === 'plannedismeasured') {
  // Planned dates are reported as measured. Production's planned dates run
  // about 19 days optimistic, so this is a date a buyer would trust wrongly.
  mutate("when lt.planned_pos >= 2 or lfac.planned_pos >= 2   then 'planned'",
                    "when lt.planned_pos >= 2 or lfac.planned_pos >= 2   then 'received'");
}
if (MUT === 'seasonguess') {
  // The year-of-history guard goes, so a six-week-old title whose arrival
  // window is empty because it did not exist gets a confident verdict.
  mutate('         p.has_year_of_history\n         and coalesce(p.window_units_last_year, 0) = 0',
                    '         coalesce(p.window_units_last_year, 0) = 0');
}
if (MUT === 'excludedbuys') {
  // A title somebody took out of the plan is bought again.
  mutate('when p.excluded or np.product_type is not null then null::numeric',
                    'when np.product_type is not null then null::numeric');
}
if (MUT === 'variantbyname') {
  // Grouping by the variant NAME, which splits one SKU into two rows and makes
  // half the size look covered.
  mutate('group by w.product_title, w.variant_sku',
         'group by w.product_title, w.variant_sku, w.variant_title');
  mutate('min(w.variant_title) as variant_title', 'w.variant_title as variant_title');
}
if (MUT === 'nothreshold') {
  // The workspace's own threshold is ignored, so the page cannot be made
  // quieter and every tiny title is a decision again.
  mutate('(coalesce(p.risk_30d, 0) >= p.risk_threshold) as above_threshold',
                    'true as above_threshold');
}
if (MUT === 'anycompany') {
  // The stock read loses its company filter.
  mutate('and i.company_entity_id = co.cid', 'and true');
}
if (MUT === 'companywindow') {
  // Every title is judged on ONE company-wide arrival window again, so a
  // title that ships in two weeks is tested against evidence from the season
  // its company's median lead would have landed in.
  mutate('(round(tl.lead_days / 7.0) * 7)::integer as lead_bucket',
         '(round(coalesce((select days from lead_co), 90) / 7.0) * 7)::integer as lead_bucket');
}
if (MUT === 'seasonbuys') {
  // The plan says do not order it, and hands over a quantity anyway.
  mutate('    when p.out_of_season then null::numeric\n', '');
}
if (MUT === 'fixed90') {
  // The size split is pinned to 90 days whatever window the workspace chose.
  mutate('           when velocity_days < 19  then 7', '           when velocity_days < 19  then 90');
  mutate('           when velocity_days < 60  then 30', '           when velocity_days < 60  then 90');
}

await asSuper();
await db.exec(sql);
await db.exec(sql);   // apply_all_post_merge.sql re-runs every file

// ---------------------------------------------------------------------------
test('A  applies twice, with RLS, policies and no anon grant', async () => {
  await asSuper();
  for (const t of ['demand_plan_settings', 'demand_plan_exclusions']) {
    const r = await one('select relrowsecurity from pg_class where oid = $1::regclass', [`public.${t}`]);
    assert.equal(r.relrowsecurity, true, `${t} has RLS`);
    const pols = await rows('select polname from pg_policy where polrelid = $1::regclass', [`public.${t}`]);
    assert.equal(pols.length, 2, `${t} has exactly a read and a write policy`);
    const anon = await one(
      `select has_table_privilege('anon', $1, 'select') as ok`, [`public.${t}`]);
    assert.equal(anon.ok, false, `${t} is not readable by anon`);
  }
  for (const v of ['demand_plan_v', 'demand_plan_variants_v', 'demand_lead_time_v']) {
    const r = await one(
      `select coalesce((select option_value from pg_options_to_table(c.reloptions)
                         where option_name = 'security_invoker'), 'false') as inv
         from pg_class c where c.oid = $1::regclass`, [`public.${v}`]);
    assert.equal(String(r.inv), 'true', `${v} is security_invoker`);
  }
});

test('B  lead time falls through, and names the step it used', async () => {
  await as(UA, A, true);
  const steady = await plan('STEADY');
  assert.equal(Number(steady.lead_days), 100, 'its own receipts: 100 days');
  assert.equal(steady.lead_source, "this title's own receipts");

  const inherited = await plan('FACTORYONLY');
  assert.equal(Number(inherited.lead_days), 100, "its factory's receipts");
  assert.equal(inherited.lead_source, "this factory's receipts");

  const planned = await plan('PLANNEDONLY');
  assert.equal(Number(planned.lead_days), 60, 'planned dates, 60 days apart');
  assert.equal(planned.lead_source, "this title's planned dates");
});

test('C  a planned date is never reported as measured', async () => {
  await as(UA, A, true);
  assert.equal((await plan('STEADY')).lead_basis, 'received');
  assert.equal((await plan('PLANNEDONLY')).lead_basis, 'planned');
  assert.equal((await plan('PLANNEDONLY')).confidence, 'planned dates only');
});

test('D  a first-year title gets silence, not a seasonal verdict', async () => {
  await as(UA, A, true);
  const n = await plan('NEWTHING');
  assert.equal(n.has_year_of_history, false);
  assert.equal(Number(n.window_units_last_year ?? 0), 0, 'its arrival window is empty');
  assert.notEqual(n.status, 'out_of_season', 'an empty window proves nothing about a new title');
  assert.equal(n.confidence, 'first year, no window history');
});

test('E  a title that sold a year ago and not in the arrival window is out_of_season', async () => {
  await as(UA, A, true);
  const s = await plan('SANTA');
  assert.equal(s.has_year_of_history, true);
  assert.equal(Number(s.window_units_last_year ?? 0), 0);
  assert.equal(s.status, 'out_of_season');
});

test('F  risk uses the realised price, and the threshold is the workspace\'s', async () => {
  await as(UA, A, true);
  const s = await plan('STEADY');
  // 10 units a day at $20 realised over 30 days
  assert.equal(Number(s.price_per_unit), 20);
  assert.equal(Number(s.risk_30d), 6000);
  assert.equal(s.above_threshold, true, 'over the default 500');

  await db.query(`insert into public.demand_plan_settings (company_entity_id, risk_threshold)
                  values ($1, 99999) on conflict (company_entity_id) do update set risk_threshold = excluded.risk_threshold`, [A]);
  assert.equal((await plan('STEADY')).above_threshold, false, 'the workspace raised the bar');
  await db.query('delete from public.demand_plan_settings where company_entity_id = $1', [A]);
});

test('G  an excluded title and an excluded type get no quantity', async () => {
  await as(UA, A, true);
  await db.query(`insert into public.demand_plan_exclusions (company_entity_id, product_title, reason, excluded_by)
                  values ($1, 'EXCLUDED', 'one-off drop', $2)`, [A, UA]);
  const e = await plan('EXCLUDED');
  assert.equal(e.excluded, true);
  assert.equal(e.suggested_order_qty, null, 'nothing is suggested for it');
  assert.equal(e.status, 'excluded');

  const g = await plan('GIVEAWAY');
  assert.equal(g.status, 'type_excluded');
  assert.equal(g.suggested_order_qty, null);
  assert.equal(g.not_planned_because, 'free with purchase, never bought');
});

test('H  at_risk is a PO that lands after the stock runs out', async () => {
  await as(UA, A, true);
  const f = await plan('INFLIGHT');
  assert.equal(Number(f.on_order), 600);
  assert.equal(Number(f.days_of_cover), 50, '200 on hand at 4 a day');
  assert.equal(f.status, 'at_risk', 'its PO lands in 60 days, 10 days after it runs dry');
});

test('I  the variant split groups by SKU, and the shares total the title', async () => {
  await as(UA, A, true);
  const vs = await rows(
    'select * from public.demand_plan_variants_v where product_title = $1 order by variant_sku', ['STEADY']);
  assert.equal(vs.length, 3, 'three SKUs, not four rows');
  const s = vs.find((v) => v.variant_sku === 'STEADY-S');
  assert.equal(Number(s.on_hand), 100, 'both variant names, both locations');
  assert.equal(Number(s.locations), 2);
  const share = vs.reduce((t, v) => t + Number(v.demand_share_pct || 0), 0);
  assert.ok(Math.abs(share - 100) < 0.5, `shares total 100, got ${share}`);
  const m = vs.find((v) => v.variant_sku === 'STEADY-M');
  assert.equal(Number(m.on_order), 0, 'its two POs were received, so nothing is still coming');
  const inflight = await rows(
    'select * from public.demand_plan_variants_v where variant_sku = $1', ['INFLIGHT-M']);
  assert.equal(Number(inflight[0].on_order), 600, 'the open PO is what counts as on order');
});

test('J  another workspace sees none of it, and no member writes the plan', async () => {
  await as(UB, B, false);
  const mine = await rows('select product_title from public.demand_plan_v');
  assert.ok(!mine.some((r) => r.product_title === 'STEADY'), "B cannot see A's plan");
  const theirs = await rows('select product_title from public.demand_plan_v where product_title = $1', ['THEIRS']);
  assert.equal(theirs.length, 1, 'B sees its own');

  await as(UM, A, false);
  const refused = await fails(
    `insert into public.demand_plan_exclusions (company_entity_id, product_title) values ($1, 'STEADY')`, [A]);
  assert.ok(refused, 'a plain member cannot exclude a title');
  const settings = await fails(
    `insert into public.demand_plan_settings (company_entity_id, safety_days) values ($1, 0)`, [A]);
  assert.ok(settings, 'a plain member cannot change the planning numbers');
});

test('L  a title with its own lead is judged on ITS OWN arrival window', async () => {
  await as(UA, A, true);
  const q = await plan('SHORTLEAD');
  assert.equal(Number(q.lead_days), 14, 'its own receipts, not the company median');
  assert.equal(q.lead_source, "this title's own receipts");
  const co = await plan('STEADY');
  assert.ok(Number(co.lead_days) > 60, 'while the company/title median elsewhere is months');
  // The evidence it is judged on is the window its OWN units would land in.
  assert.ok(Number(q.window_units_last_year) > 0,
    'it sold in its own window a year ago');
  assert.notEqual(q.status, 'out_of_season',
    'the company-wide window is empty for it, and judging it on that would drop it');
  assert.equal(q.status, 'order_now');
  // And the window it reports is the one it read: the same weeks a year ago
  // that its own units would land in.
  const center = new Date(q.window_start);
  center.setDate(center.getDate() + Number(q.seasonal_window_days));
  const expected = new Date(TODAY);
  expected.setDate(expected.getDate() + 14 - 365);
  assert.ok(Math.abs(center - expected) / 86400000 <= 4,
    `the window it read is its own: ${q.window_start}..${q.window_end}`);
});

test('M  an out-of-season title carries no quantity, only what the maths asked', async () => {
  await as(UA, A, true);
  const s = await plan('SANTA');
  assert.equal(s.status, 'out_of_season');
  assert.equal(s.suggested_order_qty, null, 'nothing that orders by this can pick it up');
  assert.ok(Number(s.would_have_ordered_qty) > 0,
    'what the flat arithmetic would have asked for is still reported, for the refusal to quote');
});

test('N  the size mix follows the window the workspace chose', async () => {
  await as(UA, A, true);
  const share = async (sku) => {
    const vs = await rows(
      'select variant_sku, demand_share_pct, window_days from public.demand_plan_variants_v where product_title = $1',
      ['STEADY']);
    return vs.find((v) => v.variant_sku === sku);
  };
  const at90 = await share('STEADY-L');
  assert.equal(Number(at90.window_days), 90);
  assert.ok(Number(at90.demand_share_pct) < 15, `90 days: ${at90.demand_share_pct}%`);

  await db.query(`insert into public.demand_plan_settings (company_entity_id, velocity_days)
                  values ($1, 14) on conflict (company_entity_id) do update set velocity_days = excluded.velocity_days`, [A]);
  const at7 = await share('STEADY-L');
  assert.equal(Number(at7.window_days), 7, 'the nearest window the workboard keeps');
  assert.ok(Number(at7.demand_share_pct) > 60,
    `the size that just took over: ${at7.demand_share_pct}%`);
  await db.query('delete from public.demand_plan_settings where company_entity_id = $1', [A]);
});

test('K  the verify fragment answers ok, and parses where nothing exists', async () => {
  const verify = await readFile(new URL('../../supabase/verify_v2_schema.d/demand_plan.sql', import.meta.url), 'utf8');
  await asSuper();
  const here = await rows(verify);
  for (const r of here) {
    const value = String(Object.values(r)[0] ?? '');
    assert.ok(/^ok\b/.test(value), `verify says: ${value}`);
  }
  // The same statements against a database that has none of these objects must
  // REPORT, not raise: a plain table reference resolves at plan time, which is
  // how a fragment aborts the whole file between a merge and its apply.
  const empty = new PGlite();
  await empty.exec('create schema if not exists public;');
  const bare = await empty.query(verify);
  const value = String(Object.values(bare.rows[0] ?? {})[0] ?? '');
  assert.ok(/^MISSING/.test(value), `on an empty database verify says: ${value}`);
  await empty.close();

  // And the fragment is reachable through the reader, not only on disk: the
  // frozen base file will never contain anything new again.
  const whole = await readSharedText('verify');
  assert.ok(whole.includes('demand_plan_v'), 'the fragment is part of the verify text');
});

test.after(() => db.close());
