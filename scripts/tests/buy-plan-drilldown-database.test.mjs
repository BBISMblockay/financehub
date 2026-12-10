// 20261210170000_buy_plan_drilldown.sql on real PostgreSQL (PGlite), applied
// after 20261210060000 and 20261210100000, then ALL THREE applied again, the
// way apply_all_post_merge.sql re-runs every file.
//
// WHY THIS FILE EXISTS. The drill-down is where the fault that got the
// per-title page rejected comes back if nobody is watching: a title short of
// its share of the plan looks exactly like a title to order, and summing those
// shortfalls asks for stock the category does not need. Measured on
// production: 119,269 units of title-level shortfall against a category open
// to buy of 4,736. So the arithmetic that matters here is not "is this number
// bigger than zero" but "does it add up to the category's own number, and no
// further".
//
// What this proves:
//   A  all three migrations APPLY, twice; both new views are security_invoker
//      and no anon grant reaches either
//   B  a category divides over its titles by NET share, to the unit, and the
//      shares add up to 100
//   C  the titles' buy_units add up to exactly the category's open to buy
//   D  a light title inside a COVERED category is handed nothing to order,
//      while its gap still says it is light
//   E  gap_units is signed, so a long title reports a negative gap rather
//      than a zero
//   F  a title that sold nothing in the window takes no share and no plan,
//      and says 'no sales' while its stock still counts for the category
//   G  a title whose window is net NEGATIVE takes no share, and the other
//      titles' shares still add up to 100
//   H  another workspace's titles, stock and POs reach neither view
//   I  sizes are one row per SKU within a title -- the same SKU under two
//      variant labels is ONE row, and says how many labels it collapsed
//   J  a size's share comes from the stock series bucket nearest the
//      workspace's own mix window, and window_days says which
//   K  the sizes' buy_units add up to exactly the title's buy_units
//   L  an excluded location's stock is held out at the title AND size level,
//      so a drill-down cannot add up to more stock than the row it opened
//   M  a size that exists only on an open PO line is listed, with no demand
//   N  all three verify fragments answer ok here, and every statement in them RUNS
//   O  every column the PAGE asks these views for actually exists on them
//
// Mutations (CI runs each and requires the suite to FAIL):
//   BUY_PLAN_DRILL_MUTATION=titleownbuy      a title is asked to order its own shortfall, so a covered category hands out units
//   BUY_PLAN_DRILL_MUTATION=unsignedgap      the gap is clamped at zero, so a long title is indistinguishable from a balanced one
//   BUY_PLAN_DRILL_MUTATION=unitshare        the title share is units rather than net, so a cheap title takes an expensive one's money
//   BUY_PLAN_DRILL_MUTATION=negativeshare    the share clamp goes, so a refunded title takes a negative quantity and inflates the rest
//   BUY_PLAN_DRILL_MUTATION=deadtitleplan    a title with no sales in the window is handed a share of the plan
//   BUY_PLAN_DRILL_MUTATION=anycompanytitle  the titles view drops its company filter
//   BUY_PLAN_DRILL_MUTATION=skuperlabel      sizes group by variant label, so one SKU under two names reads as two half-covered sizes
//   BUY_PLAN_DRILL_MUTATION=bucketfixed      the size window ignores the workspace's mix window and always reads 90 days
//   BUY_PLAN_DRILL_MUTATION=sizeownbuy       a size is asked to order its own shortfall rather than its share of the title's
//   BUY_PLAN_DRILL_MUTATION=titleskipexcluded  excluded stock counts again at the title level
//   BUY_PLAN_DRILL_MUTATION=sizeskipexcluded   excluded stock counts again at the size level
//   BUY_PLAN_DRILL_MUTATION=orderonlysize    a size that exists only on an open PO is dropped
//   BUY_PLAN_DRILL_MUTATION=naiveroundtitle  each title rounds its own share, so three titles order 3 of 2 units
//   BUY_PLAN_DRILL_MUTATION=naiveroundsize   each size rounds its own share, so two sizes order 2 of 1 unit
//
// Run: node --test scripts/tests/buy-plan-drilldown-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';
import { readSharedText } from '../lib/shared-file-fragments.mjs';

const MUT = process.env.BUY_PLAN_DRILL_MUTATION || '';
const MUTS = ['titleownbuy', 'unsignedgap', 'unitshare', 'negativeshare', 'deadtitleplan',
  'anycompanytitle', 'skuperlabel', 'bucketfixed', 'sizeownbuy',
  'titleskipexcluded', 'sizeskipexcluded', 'orderonlysize', 'naiveroundtitle', 'naiveroundsize'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';
const TODAY = '2026-12-10';

const as = async (uid, company, admin) => {
  await db.exec('reset role;');
  await db.query('select set_config($1,$2,false), set_config($3,$4,false), set_config($5,$6,false)',
    ['test.uid', uid || '', 'test.company', company || '', 'test.admin', admin ? 'on' : 'off']);
  await db.exec('set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const cat = async (name) => one('select * from public.buy_plan_v where product_type = $1', [name]);
const title = async (name) => one('select * from public.buy_plan_titles_v where product_title = $1', [name]);
const size = async (sku) => one('select * from public.buy_plan_sizes_v where variant_sku = $1', [sku]);
const n = (v) => Number(v);

// ---------------------------------------------------------------------------
await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users (id) values ('${UA}');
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
  sku text, product_type text, product_title text);
create table public.po_headers (
  id uuid primary key, company_entity_id uuid, factory_id uuid, po_name text,
  order_date date, expected_arrival_date date, status text);
create table public.po_lines (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  po_header_id uuid, title_snapshot text, variant_title_snapshot text,
  sku_snapshot text, product_type_snapshot text, qty numeric);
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

create table public.inventory_on_hand_current_v (
  company_entity_id uuid, product_title text, product_type text,
  variant_sku text, variant_title text,
  location_tag text, location_name text,
  total_available_quantity numeric, total_available_inventory_value numeric);
create table public.inventory_workboard_v (
  company_entity_id uuid, product_title text, product_type text,
  variant_sku text, variant_title text, location_tag text, location_name text,
  total_available_quantity numeric, total_available_inventory_value numeric,
  qty_7d numeric, sold_30 numeric, qty_90d numeric, qty_120d numeric,
  qty_365d numeric, last_sold_date date);
create table public.sales_by_product_title_daily_v (
  company_entity_id uuid, product_title text, product_type text,
  location_tag text, day_date date, units_sold numeric, net_sales numeric);
create table public.demand_lead_time_v (
  company_entity_id uuid, scope text, factory_id uuid, product_title text,
  received_pos integer, received_median_days numeric, planned_median_days numeric);

grant select on all tables in schema public to authenticated;
`);

// ---------------------------------------------------------------------------
// THE FIXTURE, built so that every number below is arithmetic rather than a
// range. No projections, so every plan is that category's own run rate over
// the 90-day window, and the window is exactly 90 days of equal days.
//
//   Tee   (short)    Tee Red  10/day at $20  -> 900 units, $18,000 net
//                    Tee Blue  5/day at $10  -> 450 units,  $4,500 net
//                    Tee Dead  nothing in the window, 100 on hand
//                    stock 100 + 50 + 100 = 250, plus 30 on an UNTITLED row
//                    on order 200 (Tee Red)
//                    plan 1,350 ; position 480 ; open to buy 870
//   Hat   (covered)  Hat Big  10/day at $10 -> 900 units, 3,000 on hand
//                    Hat Small 1/day at $10 ->  90 units,     0 on hand
//                    plan 990 ; position 3,000 ; open to buy 0
//   Sock  (refunds)  Sock Good 2/day at $10 -> 180 units, $1,800, 400 on hand
//                    Sock Even 1/day at $10 ->  90 units,   $900,  87 on hand
//                    Sock Back a single refund day: -10 units, -$500
//
//   Tee Red's sizes, from the stock series:
//     TR-S  40 on hand, 90d 450, 30d 300   ... and its stock arrives under
//           TWO labels, 'S' and 'Small', from two locations
//     TR-M  60 on hand, 90d 450, 30d 100, plus 500 units at the EXCLUDED
//           'vault' location
//     TR-L  no stock row at all; 100 units on an open PO
await db.exec(`
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', 'Tee Red', 'Tee', 'online', d::date, 10, 200
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', 'Tee Blue', 'Tee', 'online', d::date, 5, 50
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
-- Sold out before the window: real history, no demand in the window.
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
values ('${A}', 'Tee Dead', 'Tee', 'online', date '${TODAY}' - 200, 500, 10000);
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', 'Hat Big', 'Hat', 'online', d::date, 10, 100
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', 'Hat Small', 'Hat', 'online', d::date, 1, 10
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', 'Sock Good', 'Sock', 'online', d::date, 2, 20
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', 'Sock Even', 'Sock', 'online', d::date, 1, 10
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
values ('${A}', 'Sock Back', 'Sock', 'online', date '${TODAY}' - 5, -10, -500);
-- Another workspace, at the same titles, ten times over.
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${B}', 'Tee Red', 'Tee', 'online', d::date, 100, 2000
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;

-- Pin: the category whose numbers DO NOT DIVIDE. Three titles selling
-- exactly the same, a plan of 270 that thirds to 89.999..., and an open to
-- buy of 2 over three titles -- 0.667 each, which rounded on its own would
-- ask for 3. Pin A's two sizes then split its single unit 0.5 / 0.5.
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', t, 'Pin', 'online', d::date, 1, 10
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d,
       unnest(array['Pin A', 'Pin B', 'Pin C']) t;

insert into public.inventory_on_hand_current_v
  (company_entity_id, product_title, product_type, variant_sku, variant_title,
   location_tag, location_name, total_available_quantity, total_available_inventory_value) values
  ('${A}', 'Tee Red',  'Tee', 'TR-S', 'S',     'online', 'Online store', 40, 800),
  ('${A}', 'Tee Red',  'Tee', 'TR-S', 'Small', 'store',  'The Store',     0, 0),
  ('${A}', 'Tee Red',  'Tee', 'TR-M', 'M',     'online', 'Online store', 60, 1200),
  ('${A}', 'Tee Red',  'Tee', 'TR-M', 'M',     'vault',  'The Vault',   500, 10000),
  ('${A}', 'Tee Blue', 'Tee', 'TB-S', 'S',     'online', 'Online store', 50, 500),
  ('${A}', 'Tee Dead', 'Tee', 'TD-S', 'S',     'online', 'Online store', 100, 1000),
  -- A stock row with no title: it counts for the category and can belong to
  -- no title, which is why a drill-down reports the category's own total.
  ('${A}', null,       'Tee', null,   null,    'online', 'Online store', 30, 300),
  ('${A}', 'Hat Big',   'Hat', 'HB-1', 'One',  'online', 'Online store', 3000, 30000),
  ('${A}', 'Sock Good', 'Sock', 'SG-1', 'One', 'online', 'Online store', 400, 4000),
  ('${A}', 'Sock Even', 'Sock', 'SE-1', 'One', 'online', 'Online store',  87, 870),
  ('${A}', 'Pin A', 'Pin', 'PA-S', 'S',   'online', 'Online store', 45, 450),
  ('${A}', 'Pin A', 'Pin', 'PA-M', 'M',   'online', 'Online store', 45, 450),
  ('${A}', 'Pin B', 'Pin', 'PB-1', 'One', 'online', 'Online store', 90, 900),
  ('${A}', 'Pin C', 'Pin', 'PC-1', 'One', 'online', 'Online store', 88, 880),
  ('${B}', 'Tee Red',  'Tee', 'TR-S', 'S',     'online', 'Their online', 99999, 999999);

-- The stock series the sizes are read from, row for row the same stock.
insert into public.inventory_workboard_v
  (company_entity_id, product_title, product_type, variant_sku, variant_title,
   location_tag, location_name, total_available_quantity, total_available_inventory_value,
   qty_7d, sold_30, qty_90d, qty_120d, qty_365d, last_sold_date) values
  ('${A}', 'Tee Red',  'Tee', 'TR-S', 'S',     'online', 'Online store', 40, 800,
     20, 300, 450, 500, 1800, date '${TODAY}' - 1),
  ('${A}', 'Tee Red',  'Tee', 'TR-S', 'Small', 'store',  'The Store',     0, 0,
     0, 0, 0, 0, 0, date '${TODAY}' - 40),
  ('${A}', 'Tee Red',  'Tee', 'TR-M', 'M',     'online', 'Online store', 60, 1200,
     10, 100, 450, 500, 1800, date '${TODAY}' - 2),
  ('${A}', 'Tee Red',  'Tee', 'TR-M', 'M',     'vault',  'The Vault',   500, 10000,
     0, 0, 0, 0, 0, null),
  ('${A}', 'Tee Blue', 'Tee', 'TB-S', 'S',     'online', 'Online store', 50, 500,
     10, 150, 450, 500, 1800, date '${TODAY}' - 1),
  ('${A}', 'Tee Dead', 'Tee', 'TD-S', 'S',     'online', 'Online store', 100, 1000,
     0, 0, 0, 0, 500, date '${TODAY}' - 200),
  ('${A}', 'Hat Big',   'Hat', 'HB-1', 'One',  'online', 'Online store', 3000, 30000,
     70, 300, 900, 1000, 3600, date '${TODAY}' - 1),
  ('${A}', 'Sock Good', 'Sock', 'SG-1', 'One', 'online', 'Online store', 400, 4000,
     14, 60, 180, 200, 720, date '${TODAY}' - 1),
  ('${A}', 'Sock Even', 'Sock', 'SE-1', 'One', 'online', 'Online store',  87, 870,
     7, 30, 90, 100, 360, date '${TODAY}' - 1),
  ('${A}', 'Pin A', 'Pin', 'PA-S', 'S',   'online', 'Online store', 45, 450,
     3, 15, 45, 50, 180, date '${TODAY}' - 1),
  ('${A}', 'Pin A', 'Pin', 'PA-M', 'M',   'online', 'Online store', 45, 450,
     3, 15, 45, 50, 180, date '${TODAY}' - 1),
  ('${A}', 'Pin B', 'Pin', 'PB-1', 'One', 'online', 'Online store', 90, 900,
     7, 30, 90, 100, 360, date '${TODAY}' - 1),
  ('${A}', 'Pin C', 'Pin', 'PC-1', 'One', 'online', 'Online store', 88, 880,
     7, 30, 90, 100, 360, date '${TODAY}' - 1),
  ('${B}', 'Tee Red',  'Tee', 'TR-S', 'S',     'online', 'Their online', 99999, 999999,
     999, 999, 999, 999, 999, date '${TODAY}' - 1);

insert into public.po_headers (id, company_entity_id, status, order_date, expected_arrival_date) values
  ('33333333-0000-4000-8000-000000000001', '${A}', 'Sent to Factory', date '${TODAY}' - 30, date '${TODAY}' + 30),
  ('33333333-0000-4000-8000-000000000002', '${B}', 'Sent to Factory', date '${TODAY}' - 30, date '${TODAY}' + 30);
insert into public.po_lines
  (company_entity_id, po_header_id, title_snapshot, variant_title_snapshot, sku_snapshot, product_type_snapshot, qty) values
  ('${A}', '33333333-0000-4000-8000-000000000001', 'Tee Red', 'S', 'TR-S', 'Tee', 100),
  -- A size nothing in stock knows about: it exists only on this open PO.
  ('${A}', '33333333-0000-4000-8000-000000000001', 'Tee Red', 'L', 'TR-L', 'Tee', 100),
  ('${B}', '33333333-0000-4000-8000-000000000002', 'Tee Red', 'S', 'TR-S', 'Tee', 9999);

insert into public.demand_lead_time_v
  (company_entity_id, scope, factory_id, product_title, received_pos, received_median_days, planned_median_days) values
  ('${A}', 'company', null, null, 9, 30, 30),
  ('${B}', 'company', null, null, 9, 30, 30);
`);

// ---------------------------------------------------------------------------
const base = await readFile(new URL('../../supabase/migrations/20261210060000_buy_plan.sql', import.meta.url), 'utf8');
const locs = await readFile(new URL('../../supabase/migrations/20261210100000_buy_plan_locations.sql', import.meta.url), 'utf8');
let sql = await readFile(new URL('../../supabase/migrations/20261210170000_buy_plan_drilldown.sql', import.meta.url), 'utf8');

const mutate = (find, replace) => {
  const next = sql.replace(find, replace);
  if (next === sql) throw new Error(`mutation ${MUT} matched nothing; its pattern is stale`);
  sql = next;
};

if (MUT === 'titleownbuy') {
  // A title is asked to order its own shortfall, which is the fault the
  // per-title page was rejected for: a covered category starts handing out
  // units because one of its titles is light.
  mutate('       p.buy_units::bigint as buy_units,',
         `       case when p.plan_units is not null
            then greatest(p.plan_units - (p.on_hand + p.on_order), 0)::bigint end as buy_units,`);
}
if (MUT === 'unsignedgap') {
  // The gap is clamped at zero, so a title holding three times its share
  // reads the same as one holding exactly its share.
  mutate(`       case when p.plan_units is not null
            then (p.plan_units - (p.on_hand + p.on_order))::bigint end as gap_units,`,
         `       case when p.plan_units is not null
            then greatest(p.plan_units - (p.on_hand + p.on_order), 0)::bigint end as gap_units,`);
}
if (MUT === 'unitshare') {
  // The share becomes units rather than net, so a cheap title takes the
  // money of an expensive one -- the category plan came from DOLLARS.
  mutate(`         case when s.cat_net_window > 0   then 100 * greatest(s.net_window, 0) / s.cat_net_window
              when s.cat_units_window > 0 then 100 * greatest(s.units_window, 0) / s.cat_units_window
         end as share_pct,`,
         `         case when s.cat_units_window > 0 then 100 * greatest(s.units_window, 0) / s.cat_units_window
         end as share_pct,`);
}
if (MUT === 'negativeshare') {
  // The clamp goes: a title that refunded more than it sold takes a NEGATIVE
  // share of the plan, and sits in the denominator inflating every other
  // title's share past 100%.
  mutate(`         sum(greatest(b.net_window, 0))   over (partition by b.product_type) as cat_net_window,
         sum(greatest(b.units_window, 0)) over (partition by b.product_type) as cat_units_window`,
         `         sum(b.net_window)   over (partition by b.product_type) as cat_net_window,
         sum(b.units_window) over (partition by b.product_type) as cat_units_window`);
}
if (MUT === 'deadtitleplan') {
  // Every title in the category gets an equal share whatever it sold, so a
  // title that has not sold in three months is handed a quarter of the plan.
  mutate(`         case when s.cat_net_window > 0   then 100 * greatest(s.net_window, 0) / s.cat_net_window`,
         `         case when s.cat_net_window > 0   then 100.0 / count(*) over (partition by s.product_type)`);
}
if (MUT === 'anycompanytitle') {
  // The titles view stops filtering the sales series by company.
  mutate(`    from public.sales_by_product_title_daily_v s, co, today t, cfg
   where s.company_entity_id = co.cid`,
         `    from public.sales_by_product_title_daily_v s, co, today t, cfg
   where true`);
}
if (MUT === 'skuperlabel') {
  // Sizes group by the label rather than the SKU, so one size arriving as
  // 'S' from one store and 'Small' from another reads as two sizes, each
  // holding half the stock and each looking half covered.
  mutate(`         w.variant_sku,
         min(w.variant_title)                     as variant_title,
         count(distinct w.variant_title)::integer as variant_labels,`,
         `         w.variant_sku,
         w.variant_title                          as variant_title,
         1::integer                               as variant_labels,`);
  mutate(`     and w.variant_sku is not null
   group by 1, 2, 3`, `     and w.variant_sku is not null
   group by 1, 2, 3, 4`);
}
if (MUT === 'bucketfixed') {
  // The size window ignores the workspace's own mix window and always reads
  // the 90-day bucket, so a workspace planning on 30 days of demand gets its
  // sizes weighted by a quarter it did not ask about.
  mutate(`         case when coalesce(s.mix_window_days, 90) <= 15  then 7
              when coalesce(s.mix_window_days, 90) <= 60  then 30
              when coalesce(s.mix_window_days, 90) <= 105 then 90
              when coalesce(s.mix_window_days, 90) <= 240 then 120
              else 365 end as window_days`, '         90 as window_days');
}
if (MUT === 'sizeownbuy') {
  // A size is asked to order its own shortfall instead of its share of what
  // the title was given, so the sizes of a title add up past the title.
  mutate('       a.buy_units::bigint as buy_units,',
         `       case when a.plan_units is not null
            then greatest(a.plan_units - (a.on_hand + a.on_order), 0)::bigint end as buy_units,`);
}
if (MUT === 'titleskipexcluded') {
  // Excluded stock counts as coverage again at the title level, so the
  // drill-down adds up to more stock than the category row it opened from.
  mutate(`         sum(case when coalesce(i.location_tag, '(unassigned)') = any(cfg.excluded_tags) then 0
                  else coalesce(i.total_available_quantity, 0) end)::numeric        as on_hand,`,
         '         sum(coalesce(i.total_available_quantity, 0))::numeric as on_hand,');
}
if (MUT === 'sizeskipexcluded') {
  mutate(`         sum(case when coalesce(w.location_tag, '(unassigned)') = any(cfg.excluded_tags) then 0
                  else coalesce(w.total_available_quantity, 0) end)::numeric        as on_hand,`,
         '         sum(coalesce(w.total_available_quantity, 0))::numeric as on_hand,');
}
if (MUT === 'orderonlysize') {
  // A size that exists only on an open purchase order is dropped, so 100
  // units in flight belong to no size on the page.
  mutate(`  select product_type, product_title, variant_sku from stock
  union select product_type, product_title, variant_sku from sku_order`,
         '  select product_type, product_title, variant_sku from stock');
}
if (MUT === 'naiveroundtitle') {
  // Every title rounds its own share on its own, so a category with 2 units
  // open to buy over three equal titles asks the buyer for 3.
  mutate(`         case when f.buy_exact is not null
              then f.buy_floor + case
                   when coalesce(f.share_pct, 0) > 0
                    and f.buy_rank <= greatest(coalesce(f.category_open_to_buy, 0) - f.buy_floor_total, 0)
                   then 1 else 0 end
         end as buy_units`, '         round(f.buy_exact) as buy_units');
}
if (MUT === 'naiveroundsize') {
  // The same at the size level: a title with 1 unit to order over two equal
  // sizes rounds 0.5 up twice and orders 2.
  mutate(`         case when f.buy_exact is not null
              then f.buy_floor + case
                   when coalesce(f.share_pct, 0) > 0
                    and f.buy_rank <= greatest(coalesce(f.title_buy_units, 0) - f.buy_floor_total, 0)
                   then 1 else 0 end
         end as buy_units`, '         round(f.buy_exact) as buy_units');
}

await db.exec('reset role;');
for (const pass of [1, 2]) {
  void pass;
  await db.exec(base);
  await db.exec(locs);
  await db.exec(sql);
}

// The workspace's own settings: 'vault' does not count as coverage.
await as(UA, A, true);
await db.query(
  `insert into public.buy_plan_settings (company_entity_id, excluded_location_tags)
   values ($1, array['vault']::text[])
   on conflict (company_entity_id) do update set excluded_location_tags = excluded.excluded_location_tags`,
  [A]);

test('A  both views are security_invoker and nothing reaches anon', async () => {
  const guard = await one(`
    select
      coalesce((select option_value from pg_options_to_table(
                 (select reloptions from pg_class where oid = 'public.buy_plan_titles_v'::regclass))
                where option_name = 'security_invoker'), 'false') as t_invoker,
      coalesce((select option_value from pg_options_to_table(
                 (select reloptions from pg_class where oid = 'public.buy_plan_sizes_v'::regclass))
                where option_name = 'security_invoker'), 'false') as s_invoker,
      has_table_privilege('anon', 'public.buy_plan_titles_v', 'select') as anon_t,
      has_table_privilege('anon', 'public.buy_plan_sizes_v', 'select')  as anon_s,
      has_table_privilege('authenticated', 'public.buy_plan_titles_v', 'select') as auth_t,
      has_table_privilege('authenticated', 'public.buy_plan_sizes_v', 'select')  as auth_s`);
  assert.equal(guard.t_invoker, 'true', 'a definer drill-down serves every workspace its neighbours titles');
  assert.equal(guard.s_invoker, 'true');
  assert.equal(guard.anon_t, false);
  assert.equal(guard.anon_s, false);
  assert.equal(guard.auth_t, true);
  assert.equal(guard.auth_s, true);
});

test('B  a category divides over its titles by net share, to the unit', async () => {
  const tee = await cat('Tee');
  // 1,350 units of run rate: (900 + 450) units over 90 days, over 90 days.
  assert.equal(n(tee.plan_units), 1350, 'the category plan this drill-down divides');
  const red = await title('Tee Red');
  const blue = await title('Tee Blue');
  assert.equal(red.share_basis, 'net');
  // $18,000 of $22,500 is 80%, and 80% of 1,350 is 1,080 -- not the 67% a
  // unit share would have given it.
  assert.equal(n(red.share_pct), 80);
  assert.equal(n(red.plan_units), 1080);
  assert.equal(n(blue.share_pct), 20);
  assert.equal(n(blue.plan_units), 270);
  const all = await rows(`select share_pct from public.buy_plan_titles_v where product_type = 'Tee'`);
  const total = all.reduce((sum, r) => sum + n(r.share_pct), 0);
  assert.ok(Math.abs(total - 100) < 0.05, `the shares of a category are a whole: ${total}`);
  assert.equal(n(red.category_allocated_units), 1350,
    'every unit of the category plan landed on a title');
});

test('C  the titles buy_units add up to the category open to buy, and no further', async () => {
  const tee = await cat('Tee');
  // 1,350 planned against 250 on hand (the 30 untitled units included, the
  // 500 excluded ones not) and 200 on order.
  assert.equal(n(tee.on_hand), 280);
  assert.equal(n(tee.open_to_buy), 870);
  const all = await rows(
    `select product_title, buy_units, gap_units from public.buy_plan_titles_v
      where product_type = 'Tee' order by product_title`);
  const buy = all.reduce((sum, r) => sum + n(r.buy_units), 0);
  assert.equal(buy, n(tee.open_to_buy), `the titles asked for ${buy} of ${tee.open_to_buy}`);
  // And the shortfalls do NOT add up to it: that difference is the whole
  // reason buy_units exists.
  const gaps = all.filter((r) => n(r.gap_units) > 0).reduce((sum, r) => sum + n(r.gap_units), 0);
  assert.ok(gaps > n(tee.open_to_buy),
    `title shortfalls (${gaps}) are not an order quantity (${tee.open_to_buy})`);
});

test('D  a light title inside a covered category is handed nothing', async () => {
  const hat = await cat('Hat');
  assert.equal(n(hat.plan_units), 990);
  assert.equal(n(hat.on_hand), 3000);
  assert.equal(n(hat.open_to_buy), 0, 'the category is bought three times over');
  const small = await title('Hat Small');
  assert.equal(n(small.plan_units), 90, 'its share of the plan is still its share');
  assert.equal(n(small.gap_units), 90, 'and it is still 90 units light of it');
  assert.equal(small.stance, 'light');
  assert.equal(small.buy_units, null,
    'a covered category orders nothing, however light one of its titles is');
});

test('E  a long title reports a negative gap rather than a zero', async () => {
  const big = await title('Hat Big');
  assert.equal(n(big.plan_units), 900);
  assert.equal(n(big.gap_units), -2100, '3,000 on hand against 900 the window needs');
  assert.equal(big.stance, 'stranded', 'more than three times its share');
  // Every reading the view can give, so none of them is an unreachable
  // branch nobody has seen.
  const seen = await rows('select distinct stance from public.buy_plan_titles_v order by 1');
  assert.deepEqual(seen.map((r) => r.stance),
    ['balanced', 'heavy', 'light', 'no sales', 'nothing here', 'stranded'],
    'every reading occurs in the fixture');
  const even = await title('Sock Even');
  assert.equal(n(even.gap_units), 0, '87 on hand against the 87 its share plans for');
  assert.equal(even.stance, 'balanced');
  assert.equal((await title('Sock Good')).stance, 'heavy', '400 against 173');
});

test('F  a title that sold nothing takes no share, and says so', async () => {
  const dead = await title('Tee Dead');
  assert.equal(n(dead.units_window), 0, 'its sales are 200 days old');
  assert.equal(n(dead.share_pct), 0);
  assert.equal(n(dead.plan_units), 0);
  assert.equal(dead.stance, 'no sales');
  assert.equal(n(dead.on_hand), 100, 'its stock still counts for the category');
  assert.equal(n(dead.buy_units), 0, 'and it is never a quantity to order');
});

test('G  a refunded title takes no share, and the rest still add up to 100', async () => {
  const back = await title('Sock Back');
  assert.ok(n(back.net_window) < 0, 'the fixture refunded more than it sold');
  assert.equal(n(back.share_pct), 0, 'a negative share is not a share');
  assert.equal(n(back.plan_units), 0);
  const sock = await cat('Sock');
  assert.equal(n(sock.plan_units), 260, '180 and 90 sold, 10 refunded, over the window');
  const all = await rows(`select product_title, share_pct, plan_units from public.buy_plan_titles_v
                           where product_type = 'Sock' order by product_title`);
  const total = all.reduce((sum, r) => sum + n(r.share_pct), 0);
  assert.ok(Math.abs(total - 100) < 0.05, `the shares are still a whole: ${total}`);
  const planned = all.reduce((sum, r) => sum + n(r.plan_units), 0);
  assert.equal(planned, n(sock.plan_units), 'and every unit of the plan still lands on a title');
});

test('H  another workspace reaches neither view', async () => {
  const mine = await rows('select distinct product_title from public.buy_plan_titles_v order by 1');
  assert.deepEqual(mine.map((r) => r.product_title),
    ['Hat Big', 'Hat Small', 'Pin A', 'Pin B', 'Pin C',
      'Sock Back', 'Sock Even', 'Sock Good',
      'Tee Blue', 'Tee Dead', 'Tee Red']);
  const red = await title('Tee Red');
  assert.equal(n(red.units_window), 900, "not 900 plus the other workspace's 9,000");
  assert.equal(n(red.on_order), 200, "its two open lines, not the other workspace's 9,999");
  const sizes = await rows('select sum(on_hand) as on_hand from public.buy_plan_sizes_v');
  assert.ok(n(sizes[0].on_hand) < 99999, 'no neighbour stock in the sizes either');
  await as(null, null, false);
  assert.equal((await rows('select * from public.buy_plan_titles_v')).length, 0,
    'no active company, no rows');
  await as(UA, A, true);
});

test('I  one SKU under two labels is one size, and says how many it collapsed', async () => {
  const s = await rows(
    `select variant_sku, variant_labels, on_hand, units_window from public.buy_plan_sizes_v
      where product_title = 'Tee Red' order by variant_sku`);
  assert.deepEqual(s.map((r) => r.variant_sku), ['TR-L', 'TR-M', 'TR-S'],
    'three sizes, and TR-S once rather than twice');
  const trs = await size('TR-S');
  assert.equal(n(trs.variant_labels), 2, "'S' at one store and 'Small' at another");
  assert.equal(n(trs.on_hand), 40, 'both rows of it, added up once');
});

test('J  a size share comes from the bucket nearest the workspace mix window', async () => {
  const trs = await size('TR-S');
  assert.equal(n(trs.window_days), 90, 'the default 90-day window reads the 90-day bucket');
  assert.equal(n(trs.units_window), 450);
  assert.equal(n(trs.share_pct), 50, 'half the title 900 units over that window');
  await db.query('update public.buy_plan_settings set mix_window_days = 30 where company_entity_id = $1', [A]);
  const narrow = await size('TR-S');
  assert.equal(n(narrow.window_days), 30, 'a 30-day workspace reads the 30-day bucket');
  assert.equal(n(narrow.units_window), 300);
  assert.equal(n(narrow.share_pct), 75, '300 of the 400 units that window saw');
  await db.query('update public.buy_plan_settings set mix_window_days = 90 where company_entity_id = $1', [A]);
  assert.equal(n((await size('TR-S')).share_pct), 50, 'and back again');
});

test('K  the sizes buy_units add up to the title buy_units, and no further', async () => {
  const red = await title('Tee Red');
  assert.equal(n(red.buy_units), 696, '80% of the category 870');
  const s = await rows(
    `select variant_sku, buy_units, plan_units, gap_units from public.buy_plan_sizes_v
      where product_title = 'Tee Red' order by variant_sku`);
  const buy = s.reduce((sum, r) => sum + n(r.buy_units), 0);
  assert.equal(buy, n(red.buy_units), `the sizes asked for ${buy} of ${red.buy_units}`);
  const trs = s.find((r) => r.variant_sku === 'TR-S');
  assert.equal(n(trs.plan_units), 540, 'half of the title 1,080');
  assert.equal(n(trs.buy_units), 348, 'half of the title 696');
  assert.equal(n(trs.gap_units), 400, '540 wanted against 40 on hand and 100 on order');
});

test('L  excluded stock is held out at the title and the size level', async () => {
  const red = await title('Tee Red');
  assert.equal(n(red.on_hand), 100, '40 and 60; the 500 in the vault do not count');
  assert.equal(n(red.on_hand_excluded), 500, 'and are reported rather than dropped');
  const trm = await size('TR-M');
  assert.equal(n(trm.on_hand), 60);
  assert.equal(n(trm.on_hand_excluded), 500);
  const sizes = await rows(
    `select sum(on_hand) as on_hand from public.buy_plan_sizes_v where product_title = 'Tee Red'`);
  assert.equal(n(sizes[0].on_hand), n(red.on_hand),
    'a drill-down cannot hold more stock than the row it opened from');
});

test('M  a size that exists only on an open PO is listed, with no demand', async () => {
  const trl = await size('TR-L');
  assert.ok(trl, '100 units in flight belong to a size');
  assert.equal(n(trl.on_hand), 0);
  assert.equal(n(trl.on_order), 100);
  assert.equal(n(trl.units_window), 0);
  assert.equal(trl.stance, 'nothing here');
  assert.equal(trl.variant_title, 'L', 'named from the PO line that carries it');
});

test('N  all three verify fragments run against the rebuilt views, and answer ok', async () => {
  // The buy plan's own fragments are checked beside the new one: this
  // migration's cascade drop makes 20261210060000 rebuild buy_plan_v on every
  // re-run, and a check written against the shape of the old view is what
  // goes stale without a word -- the drift check reports an unrunnable
  // statement as "could not run", which at a glance is indistinguishable from
  // its race with a merge's auto-apply.
  const files = ['buy_plan_drilldown.sql', 'buy_plan_locations.sql', 'buy_plan.sql'];
  // The composed verify text is what production actually runs, so the new
  // fragment has to be reachable through it and not only on disk.
  const composed = readSharedText('verify');
  assert.ok(composed.includes('buy_plan_titles_v') && composed.includes('buy_plan_sizes_v'),
    'the new fragment has to be part of the composed verify text');
  await db.exec('reset role;');
  for (const file of files) {
    const text = await readFile(
      new URL(`../../supabase/verify_v2_schema.d/${file}`, import.meta.url), 'utf8');
    const statements = splitSqlStatements(text);
    assert.ok(statements.length >= 1, `${file} has to contain a statement`);
    for (const statement of statements) {
      const answer = await rows(statement.text);
      assert.ok(answer.length === 1, 'each check answers with one row');
      const value = String(Object.values(answer[0])[0] || '');
      assert.ok(value.startsWith('ok '), `${file} said: ${value}`);
    }
  }
  await as(UA, A, true);
});

test('O  every column the page asks for exists on the view it asks', async () => {
  // The page names its columns in one list per view, and a column that is not
  // there fails the whole read at run time with "column ... does not exist" --
  // a fault no fixture in v2/tests can see, because those fixtures answer with
  // whatever keys the test wrote.
  const page = await readFile(new URL('../../v2/buy-plan.js', import.meta.url), 'utf8');
  const named = (name) => {
    const block = page.split('var ' + name + ' = [')[1];
    assert.ok(block, `${name} is no longer declared in v2/buy-plan.js`);
    return (block.split('].join')[0].match(/'[a-z_]+'/g) || []).map((one) => one.replace(/'/g, ''));
  };
  const columns = async (view) => (await rows(
    `select a.attname from pg_attribute a
      where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped`, [view]))
    .map((one) => one.attname);
  for (const [list, view] of [['TITLE_COLUMNS', 'public.buy_plan_titles_v'],
    ['SIZE_COLUMNS', 'public.buy_plan_sizes_v']]) {
    const asked = named(list);
    assert.ok(asked.length >= 10, `${list} looks empty: ${asked.length}`);
    const have = await columns(view);
    const missing = asked.filter((one) => have.indexOf(one) < 0);
    assert.deepEqual(missing, [], `${view} does not carry ${missing.join(', ')}`);
  }
});

test('P  a category whose numbers do not divide still adds up exactly', async () => {
  const pin = await cat('Pin');
  // 270 units of run rate (three titles at 1/day over 90 days), 268 on hand.
  assert.equal(n(pin.plan_units), 270);
  assert.equal(n(pin.on_hand), 268);
  assert.equal(n(pin.open_to_buy), 2, 'two units open to buy over three titles');
  const all = await rows(
    `select product_title, share_pct, plan_units, buy_units, category_allocated_units
       from public.buy_plan_titles_v where product_type = 'Pin' order by product_title`);
  // Each title's exact third of the plan is 89.999..., which floors to 89 and
  // would lose three units; each title's exact third of the open to buy is
  // 0.667, which rounded on its own would ask for three units of two.
  assert.deepEqual(all.map((r) => n(r.plan_units)), [90, 90, 90], 'the plan divides to the unit');
  const planned = all.reduce((sum, r) => sum + n(r.plan_units), 0);
  assert.equal(planned, n(pin.plan_units), 'and sums to the category plan exactly');
  assert.equal(n(all[0].category_allocated_units), 270);
  const buy = all.reduce((sum, r) => sum + n(r.buy_units), 0);
  assert.equal(buy, n(pin.open_to_buy), `the titles asked for ${buy} of 2`);
  // Deterministic, not arbitrary: equal remainders are broken by title, so
  // the same workspace reading twice is handed the same two units.
  assert.deepEqual(all.map((r) => [r.product_title, n(r.buy_units)]),
    [['Pin A', 1], ['Pin B', 1], ['Pin C', 0]]);
});

test('Q  a title whose single unit does not halve still adds up exactly', async () => {
  const a = await title('Pin A');
  assert.equal(n(a.plan_units), 90);
  assert.equal(n(a.buy_units), 1, 'one of the category two units');
  const sizes = await rows(
    `select variant_sku, share_pct, plan_units, buy_units, title_allocated_units
       from public.buy_plan_sizes_v where product_title = 'Pin A' order by variant_sku`);
  assert.deepEqual(sizes.map((r) => n(r.share_pct)), [50, 50], 'two sizes selling the same');
  assert.deepEqual(sizes.map((r) => n(r.plan_units)), [45, 45]);
  assert.equal(n(sizes[0].title_allocated_units), 90, 'and the title plan is whole');
  const buy = sizes.reduce((sum, r) => sum + n(r.buy_units), 0);
  assert.equal(buy, n(a.buy_units), `the sizes asked for ${buy} of 1`);
  assert.deepEqual(sizes.map((r) => [r.variant_sku, n(r.buy_units)]),
    [['PA-M', 1], ['PA-S', 0]], 'the odd unit goes to one size, chosen by SKU');
});
