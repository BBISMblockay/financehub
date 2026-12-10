// 20261210100000_buy_plan_locations.sql on real PostgreSQL (PGlite), applied
// after 20261210060000 and then BOTH applied again, the way
// apply_all_post_merge.sql re-runs every file.
//
// WHY THIS FILE EXISTS. The location question is the one where a plausible
// number is worse than no number. Purchase orders carry no destination, so any
// per-location figure for what is on order or what to buy is invented; a
// location's demand is its own sales and nothing else; and the exclusion
// setting is the only thing on this page that changes what the company plan
// says, so an exclusion that silently fails to bite looks exactly like a
// workspace with nothing stranded.
//
// What this proves:
//   A  both migrations APPLY, twice, both views are security_invoker and no
//      anon grant reaches either
//   B  the setting refuses a null tag, an empty tag and an absurd list
//   C  a location's demand is its OWN sales; the shares add up to 100
//   D  gap_units and cover_days are that location's run rate over the plan
//      window, to the unit
//   E  `placement` names every reading: stranded, heavy, balanced, light,
//      no sales, out of stock, excluded
//   F  the view carries NO per-location number for stock on order or to buy
//   G  another workspace's sales and stock reach neither view
//   H  an excluded location's stock stops counting as coverage in buy_plan_v,
//      is reported as on_hand_excluded, and the open to buy moves by exactly
//      those units
//   I  a category whose ONLY stock sits at an excluded location stays stocked
//      and gets an open to buy, instead of falling silently into "not stocked"
//   J  the drill-down is one row per location and category with either stock
//      or sales, and says what share of each stands there
//   K  both verify_v2_schema fragments answer ok here, and every statement in
//      them RUNS
//   M  an untagged location -- which the page offers as '(unassigned)' -- can
//      actually be excluded, rather than being saved and ignored
//
// Mutations (CI runs each and requires the suite to FAIL):
//   BUY_PLAN_LOC_MUTATION=excludedcounted  excluded stock counts as coverage again, so the open to buy goes to zero
//   BUY_PLAN_LOC_MUTATION=excludedsilent   buy_plan_v stops reporting what it held out
//   BUY_PLAN_LOC_MUTATION=exclusionunstocks  excluded-only stock makes a category "not stocked", so it goes quiet instead of being bought
//   BUY_PLAN_LOC_MUTATION=anycompanyloc    the locations view drops its company filter
//   BUY_PLAN_LOC_MUTATION=demandnotmine    a location's demand becomes the company total rather than its own sales
//   BUY_PLAN_LOC_MUTATION=sharefromstock   share of demand is computed from stock instead of sales
//   BUY_PLAN_LOC_MUTATION=strandednever    the stranded reading goes, and eight years of cover reads as heavy
//   BUY_PLAN_LOC_MUTATION=onorderperloc    the locations view divides what is on order between locations
//   BUY_PLAN_LOC_MUTATION=emptyrowskept    the drill-down keeps rows with neither stock nor sales
//   BUY_PLAN_LOC_MUTATION=anytagok         the setting's sanity check goes, so a null or empty tag excludes nothing
//   BUY_PLAN_LOC_MUTATION=nulltagslip      the plan tests the raw nullable tag, so excluding '(unassigned)' is saved and does nothing
//
// Run: node --test scripts/tests/buy-plan-locations-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const MUT = process.env.BUY_PLAN_LOC_MUTATION || '';
const MUTS = ['excludedcounted', 'excludedsilent', 'exclusionunstocks', 'anycompanyloc',
  'demandnotmine', 'sharefromstock', 'strandednever', 'onorderperloc',
  'emptyrowskept', 'anytagok', 'nulltagslip'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';   // admin of A
const UB = 'aaaaaaaa-0000-4000-8000-000000000003';   // member of B
const TODAY = '2026-12-10';
const HORIZON = 90;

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
const loc = async (tag) => one('select * from public.buy_plan_locations_v where location_tag = $1', [tag]);
const cat = async (name) => one('select * from public.buy_plan_v where product_type = $1', [name]);
const n = (v) => Number(v);

// ---------------------------------------------------------------------------
// Only what the migrations are entitled to assume exists. The two reads that
// carry a location are plain tables here with the same columns production's
// definer wrappers expose -- and having no filtering of their own is what
// makes G a real check.
await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users (id) values ('${UA}'), ('${UB}');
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

create table public.inventory_on_hand_current_v (
  company_entity_id uuid, product_title text, product_type text,
  location_tag text, location_name text,
  total_available_quantity numeric, total_available_inventory_value numeric);
create table public.sales_by_product_title_daily_v (
  company_entity_id uuid, product_title text, product_type text,
  location_tag text, day_date date, units_sold numeric, net_sales numeric);
create table public.demand_lead_time_v (
  company_entity_id uuid, scope text, factory_id uuid, product_title text,
  received_pos integer, received_median_days numeric, planned_median_days numeric);

grant select on all tables in schema public to authenticated;
`);

// ---------------------------------------------------------------------------
// The fixture. No projections at all, so every plan here is a run rate and
// each location's reading has exactly one cause. Sales run over the 90 days
// before today, so a location's daily rate is its units over the mix window.
//
//   online   Tee 8/day, 300 Tee on hand          -> 38 days of cover: light
//   store    Tee 1/day, 2,000 Tee on hand        -> 2,000 days: stranded
//   hub      Hat 1/day, 90 Hat on hand           -> 90 days: balanced
//   depot    Cap 1/day, 180 Cap on hand          -> 180 days: heavy
//   ghost    Sock 2/day, no stock                -> out of stock
//   shed     no sales, 100 Giveaway on hand      -> no sales
//   vault    no sales, 500 Sock on hand, EXCLUDED
//
// vault is the whole of H and I: Sock's only stock stands there, so excluding
// it leaves Sock stocked, uncovered, and the one category with an open to buy.
await db.exec(`
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', 'Tee One', 'Tee', 'online', d::date, 8, 160
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', 'Tee One', 'Tee', 'store', d::date, 1, 20
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', 'Hat One', 'Hat', 'hub', d::date, 1, 10
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', 'Cap One', 'Cap', 'depot', d::date, 1, 15
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', 'Sock One', 'Sock', 'ghost', d::date, 2, 10
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${A}', 'Pin One', 'Pin', 'online', d::date, 1, 5
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;
-- Outside the window on both sides: neither is this window's demand.
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
values ('${A}', 'Tee One', 'Tee', 'online', date '${TODAY}', 9999, 99990),
       ('${A}', 'Tee One', 'Tee', 'online', date '${TODAY}' - 200, 9999, 99990);
-- Another workspace, ten times over, at the same location names.
insert into public.sales_by_product_title_daily_v
  (company_entity_id, product_title, product_type, location_tag, day_date, units_sold, net_sales)
select '${B}', 'Their Tee', 'Tee', 'online', d::date, 100, 2000
  from generate_series(date '${TODAY}' - 90, date '${TODAY}' - 1, interval '1 day') d;

insert into public.inventory_on_hand_current_v
  (company_entity_id, product_title, product_type, location_tag, location_name,
   total_available_quantity, total_available_inventory_value) values
  ('${A}', 'Tee One', 'Tee', 'online', 'Online store', 300, 6000),
  ('${A}', 'Tee One', 'Tee', 'store', 'The Store', 2000, 40000),
  ('${A}', 'Hat One', 'Hat', 'hub', 'The Hub', 90, 900),
  -- A stock row standing at zero: a pair with neither stock nor sales, which
  -- the drill-down must not list. Production has thousands of these.
  ('${A}', 'Ornament One', 'Ornament', 'hub', 'The Hub', 0, 0),
  ('${A}', 'Cap One', 'Cap', 'depot', 'The Depot', 180, 1800),
  ('${A}', 'Giveaway Bag', 'Giveaway', 'shed', 'The Shed', 100, 0),
  ('${A}', 'Sock One', 'Sock', 'vault', 'The Vault', 500, 2500),
  -- location_tag is NULLABLE on the sales series, and an untagged row has to
  -- be excludable: the Locations section offers it as '(unassigned)'.
  ('${A}', 'Pin One', 'Pin', null, null, 250, 1250),
  ('${B}', 'Their Tee', 'Tee', 'online', 'Their online', 99999, 999999);

insert into public.demand_lead_time_v
  (company_entity_id, scope, factory_id, product_title, received_pos, received_median_days, planned_median_days) values
  ('${A}', 'company', null, null, 9, 30, 30),
  ('${B}', 'company', null, null, 9, 30, 30);
`);

// ---------------------------------------------------------------------------
const base = await readFile(new URL('../../supabase/migrations/20261210060000_buy_plan.sql', import.meta.url), 'utf8');
let sql = await readFile(new URL('../../supabase/migrations/20261210100000_buy_plan_locations.sql', import.meta.url), 'utf8');

// A mutation whose pattern no longer matches edits nothing and the suite goes
// vacuously green, which is the failure mode this repo has been bitten by.
const mutate = (find, replace) => {
  const next = sql.replace(find, replace);
  if (next === sql) throw new Error(`mutation ${MUT} matched nothing; its pattern is stale`);
  sql = next;
};

if (MUT === 'excludedcounted') {
  // The exclusion stops biting: stock a workspace told the plan to ignore
  // counts as coverage again, and the open to buy it was there to reveal
  // goes quietly to zero.
  mutate(`         sum(case when i.location_tag = any(cfg.excluded_tags) then 0
                  else coalesce(i.total_available_quantity, 0) end)::numeric        as on_hand,`,
         '         sum(coalesce(i.total_available_quantity, 0))::numeric as on_hand,');
}
if (MUT === 'excludedsilent') {
  // The plan holds the stock out but no longer says so, so the page shows a
  // category to buy with no way to see the units standing somewhere ignored.
  mutate(`         sum(case when i.location_tag = any(cfg.excluded_tags)
                  then coalesce(i.total_available_quantity, 0) else 0 end)::numeric as on_hand_excluded`,
         '         0::numeric as on_hand_excluded');
}
if (MUT === 'exclusionunstocks') {
  // stock_rows counts only the locations that still count, so a category
  // whose only stock is excluded stops being a category this workspace
  // stocks and falls silently out of the plan instead of being bought.
  mutate(`         (count(*))::integer as stock_rows,
         sum(case when i.location_tag = any(cfg.excluded_tags) then 0`,
         `         (count(*) filter (where not (i.location_tag = any(cfg.excluded_tags))))::integer as stock_rows,
         sum(case when i.location_tag = any(cfg.excluded_tags) then 0`);
}
if (MUT === 'anycompanyloc') {
  // The locations view drops its company filter, so another workspace's
  // sales decide this one's shares and run rates.
  mutate(`    from public.sales_by_product_title_daily_v s, co, today t, cfg
   where s.company_entity_id = co.cid
     and s.day_date >= t.d - cfg.mix_window_days`,
         `    from public.sales_by_product_title_daily_v s, co, today t, cfg
   where true
     and s.day_date >= t.d - cfg.mix_window_days`);
}
if (MUT === 'demandnotmine') {
  // A location's demand becomes the company total, so every location looks
  // short of stock it was never going to sell.
  mutate(`         case when cfg.mix_window_days > 0
              then coalesce(sd.units_window, 0) / cfg.mix_window_days end as daily_rate
    from universe u
    cross join cfg
    cross join today t
    cross join tot`,
         `         case when cfg.mix_window_days > 0
              then coalesce(tot.units_all, 0) / cfg.mix_window_days end as daily_rate
    from universe u
    cross join cfg
    cross join today t
    cross join tot`);
}
if (MUT === 'sharefromstock') {
  // Share of demand is computed from where the stock stands rather than from
  // where it sold -- which reads as a demand number and is the opposite one.
  mutate(`         case when tot.units_all is not null
              then 100 * coalesce(sd.units_window, 0) / tot.units_all end as share_units_pct,`,
         `         case when tot.units_all is not null
              then 100 * coalesce(st.on_hand, 0)
                   / nullif((select sum(on_hand) from stock), 0) end as share_units_pct,`);
}
if (MUT === 'strandednever') {
  // The stranded reading goes, so eight years of cover is reported with the
  // same word as four months of it.
  mutate(`         when b.daily_rate > 0
          and b.on_hand / b.daily_rate >= 3 * b.horizon_days then 'stranded'`, '');
}
if (MUT === 'onorderperloc') {
  // The locations view starts dividing what is on order between locations,
  // in the only way it could: by each location's share of demand. Purchase
  // orders have no destination, so every one of those numbers is invented.
  mutate('       b.is_excluded,\n       case\n         when b.is_excluded',
         `       b.is_excluded,
       round(coalesce(b.share_units_pct, 0) / 100.0 * (
         select coalesce(sum(coalesce(l.qty, 0)), 0) from public.po_lines l
          join public.po_headers h on h.id = l.po_header_id, co
         where h.company_entity_id = co.cid
           and coalesce(h.status, '') not in ('Draft', 'Cancelled', 'Closed', 'Received')))
         as on_order,
       case
         when b.is_excluded`);
}
if (MUT === 'emptyrowskept') {
  // The drill-down keeps every location-and-category pair, so a location
  // opens on a list of categories it has neither sold nor stocked.
  mutate(` where b.product_type is not null
   and (b.on_hand <> 0 or b.units_window <> 0);`,
         ' where b.product_type is not null;');
}
if (MUT === 'nulltagslip') {
  // The plan compares the raw nullable tag again. `null = any(array)` is
  // null, so an untagged row can never match an excluded tag: the box is
  // offered, ticked, saved -- and the units go on covering the plan.
  mutate(/coalesce\(i\.location_tag, '\(unassigned\)'\) = any\(cfg\.excluded_tags\)/g,
         'i.location_tag = any(cfg.excluded_tags)');
}
if (MUT === 'anytagok') {
  // The sanity check goes, so a null or empty tag can be stored. Neither
  // matches any location through `= any(...)`, so the exclusion is saved,
  // shown as saved, and does nothing.
  mutate(`    array_ndims(excluded_location_tags) is null
    or (array_ndims(excluded_location_tags) = 1
        and coalesce(array_length(excluded_location_tags, 1), 0) <= 200
        and array_position(excluded_location_tags, null) is null
        and not ('' = any(excluded_location_tags)))`, '    true');
}

await db.exec('reset role;');
await db.exec(base);
await db.exec(sql);
await db.exec(base);
await db.exec(sql);

// The exclusion a workspace has set, which is the state most of this suite
// reads. It is written as the admin, through the table's own policies.
await as(UA, A, true);
await db.query(
  `insert into public.buy_plan_settings (company_entity_id, excluded_location_tags)
   values ($1, array['vault', '(unassigned)']::text[])
   on conflict (company_entity_id) do update set excluded_location_tags = excluded.excluded_location_tags`,
  [A]);

test('A  both views are security_invoker and nothing is readable by anon', async () => {
  const guard = await one(`
    select
      coalesce((select option_value from pg_options_to_table(
                 (select reloptions from pg_class where oid = 'public.buy_plan_locations_v'::regclass))
                where option_name = 'security_invoker'), 'false') as loc_invoker,
      coalesce((select option_value from pg_options_to_table(
                 (select reloptions from pg_class where oid = 'public.buy_plan_location_categories_v'::regclass))
                where option_name = 'security_invoker'), 'false') as cat_invoker,
      has_table_privilege('anon', 'public.buy_plan_locations_v', 'select') as anon_loc,
      has_table_privilege('anon', 'public.buy_plan_location_categories_v', 'select') as anon_cat,
      has_table_privilege('authenticated', 'public.buy_plan_locations_v', 'select') as auth_loc`);
  assert.equal(guard.loc_invoker, 'true', 'a definer location view serves every workspace its neighbours stock');
  assert.equal(guard.cat_invoker, 'true');
  assert.equal(guard.anon_loc, false);
  assert.equal(guard.anon_cat, false);
  assert.equal(guard.auth_loc, true, 'the page has to be able to read it');
});

test('B  the setting refuses a tag that could never match a location', async () => {
  const nulls = await fails(
    'update public.buy_plan_settings set excluded_location_tags = array[null]::text[] where company_entity_id = $1', [A]);
  assert.ok(nulls && /excluded_sane|check/i.test(nulls), `a null tag has to be refused: ${nulls}`);
  const empty = await fails(
    `update public.buy_plan_settings set excluded_location_tags = array['']::text[] where company_entity_id = $1`, [A]);
  assert.ok(empty && /excluded_sane|check/i.test(empty), `an empty tag has to be refused: ${empty}`);
  const huge = await fails(
    `update public.buy_plan_settings set excluded_location_tags =
       (select array_agg('t' || g::text) from generate_series(1, 300) g) where company_entity_id = $1`, [A]);
  assert.ok(huge && /excluded_sane|check/i.test(huge), `300 tags is not a setting: ${huge}`);
  // The state the rest of the suite reads is untouched by a refused write.
  const still = await one('select excluded_location_tags as tags from public.buy_plan_settings where company_entity_id = $1', [A]);
  assert.deepEqual(still.tags, ['vault', '(unassigned)']);
});

test('C  a location sells what it sold, and the shares add up to 100', async () => {
  const all = await rows('select * from public.buy_plan_locations_v order by location_tag');
  assert.deepEqual(all.map((r) => r.location_tag),
    ['(unassigned)', 'depot', 'ghost', 'hub', 'online', 'shed', 'store', 'vault'],
    'every location with stock or sales, and nothing else -- an untagged row included');
  // 90 days: online 720 + 90 Pin, store 90, hub 90, depot 90, ghost 180 = 1,260.
  assert.equal(n((await loc('online')).units_window), 810,
    "720 Tee and 90 Pin; today's rows and a day 200 days ago are not this window");
  assert.equal(n((await loc('store')).units_window), 90);
  assert.equal(n((await loc('shed')).units_window), 0, 'a location that sold nothing sold nothing');
  assert.ok(Math.abs(n((await loc('online')).share_units_pct) - 64.29) < 0.05,
    `online was ${(await loc('online')).share_units_pct}% of 1,260 units`);
  const total = all.reduce((sum, r) => sum + n(r.share_units_pct), 0);
  assert.ok(Math.abs(total - 100) < 0.05, `the shares are a whole: ${total}`);
  assert.equal((await loc('online')).location_name, 'Online store');
});

test('D  the gap is that location\'s own run rate over the plan window', async () => {
  const online = await loc('online');
  // 810 units over 90 days is 9 a day; 9 a day over the 90-day plan window is
  // 810 again, against 300 standing there.
  assert.equal(n(online.plan_units), 810);
  assert.equal(n(online.gap_units), -510, '300 on hand against 810 the window needs');
  assert.equal(n(online.cover_days), 33, '300 at 9 a day');
  const store = await loc('store');
  assert.equal(n(store.plan_units), 90, '1 a day over the window');
  assert.equal(n(store.gap_units), 1910, '2,000 standing against 90 needed');
  assert.equal(n(store.cover_days), 2000);
  const ghost = await loc('ghost');
  assert.equal(n(ghost.on_hand), 0);
  assert.equal(n(ghost.cover_days), 0, 'nothing on hand is no days of cover, not a null');
});

test('E  placement names every reading there is', async () => {
  assert.equal((await loc('store')).placement, 'stranded', '2,000 days against a 90-day window');
  assert.equal((await loc('depot')).placement, 'heavy', '180 days: more than the window, short of three of them');
  assert.equal((await loc('hub')).placement, 'balanced', 'exactly the window');
  assert.equal((await loc('online')).placement, 'light', '33 days, under half the window');
  assert.equal((await loc('shed')).placement, 'no sales', 'stock standing where nothing sold');
  assert.equal((await loc('ghost')).placement, 'out of stock');
  assert.equal((await loc('vault')).placement, 'excluded', 'the workspace said not to count it');
  assert.equal((await loc('vault')).is_excluded, true);
  assert.equal((await loc('store')).is_excluded, false);
});

test('F  no per-location number for what is on order or what to buy', async () => {
  const cols = (await rows(`
    select a.attname from pg_attribute a
     where a.attrelid = 'public.buy_plan_locations_v'::regclass
       and a.attnum > 0 and not a.attisdropped`)).map((r) => r.attname);
  for (const forbidden of ['on_order', 'on_order_late', 'open_to_buy', 'position_units']) {
    assert.ok(!cols.includes(forbidden),
      `${forbidden} per location is invented: purchase orders carry no destination`);
  }
  assert.ok(cols.includes('on_hand'), 'stock does stand somewhere, and that is the point of the view');
});

test('G  another workspace reaches neither view', async () => {
  await as(UB, B, false);
  const theirs = await rows('select location_tag, units_window, on_hand from public.buy_plan_locations_v order by 1');
  assert.deepEqual(theirs.map((r) => r.location_tag), ['online'], "B sees B's one location");
  assert.equal(n(theirs[0].units_window), 9000, '100 a day for 90 days, B\'s own');
  assert.equal(n(theirs[0].on_hand), 99999);
  const theirCats = await rows('select location_tag, product_type from public.buy_plan_location_categories_v order by 1, 2');
  assert.deepEqual(theirCats.map((r) => r.product_type), ['Tee']);
  await as(UA, A, true);
});

test('H  excluded stock stops covering the plan, and says how much it was', async () => {
  const sock = await cat('Sock');
  assert.equal(n(sock.on_hand), 0, 'the 500 units in the vault do not cover anything');
  assert.equal(n(sock.on_hand_excluded), 500, 'and the plan says exactly how many it held out');
  assert.equal(n(sock.on_order), 0);
  // 180 units sold over 90 days is 2 a day, which over the 90-day window is
  // 180 to plan for, against nothing that counts.
  assert.equal(n(sock.plan_units), 180);
  assert.equal(n(sock.open_to_buy), 180, 'the whole window, because nothing countable is standing anywhere');

  // And the other side of it: a category with no excluded stock is unchanged.
  const tee = await cat('Tee');
  assert.equal(n(tee.on_hand), 2300, 'online and store, both counted');
  assert.equal(n(tee.on_hand_excluded), 0);
  assert.equal(n(tee.open_to_buy), 0, '810 planned against 2,300 standing');

  // Taking the exclusion away gives the units back, which is the only proof
  // that the number moved BECAUSE of the setting.
  await db.query('update public.buy_plan_settings set excluded_location_tags = $2 where company_entity_id = $1',
    [A, []]);
  const covered = await cat('Sock');
  assert.equal(n(covered.on_hand), 500);
  assert.equal(n(covered.on_hand_excluded), 0);
  assert.equal(n(covered.open_to_buy), 0, 'with the vault counted there is nothing to buy');
  await db.query('update public.buy_plan_settings set excluded_location_tags = $2 where company_entity_id = $1',
    [A, ['vault', '(unassigned)']]);
});

test('I  a category whose only stock is excluded is still a category this workspace stocks', async () => {
  const sock = await cat('Sock');
  assert.equal(sock.is_stocked, true,
    'otherwise excluding a location silences the category instead of revealing the buy');
  assert.equal(sock.plan_source, 'history', 'it has a plan, from its own run rate');
  assert.ok(n(sock.open_to_buy) > 0, 'and the open to buy is the whole point of the setting');
});

test('J  the drill-down is one row per location and category that has either', async () => {
  const vault = await rows(
    'select * from public.buy_plan_location_categories_v where location_tag = $1 order by product_type', ['vault']);
  assert.deepEqual(vault.map((r) => r.product_type), ['Sock'], 'the vault holds one category and sold none');
  assert.equal(n(vault[0].on_hand), 500);
  assert.equal(n(vault[0].units_window), 0);
  assert.equal(vault[0].plan_units, null, 'no sales is no run rate, not a zero plan');
  assert.equal(n(vault[0].stock_share_pct), 100, 'every Sock the workspace owns is standing here');
  assert.equal(n(vault[0].sales_share_pct), 0, 'and none of its sales happened here');
  assert.equal(vault[0].is_excluded, true);

  const tee = await rows(
    `select * from public.buy_plan_location_categories_v where product_type = 'Tee' order by location_tag`);
  assert.deepEqual(tee.map((r) => r.location_tag), ['online', 'store']);
  assert.equal(n(tee[0].category_on_hand), 2300, 'the same category company-wide, on the row');
  assert.equal(n(tee[0].category_units_window), 810);
  assert.ok(Math.abs(n(tee[1].stock_share_pct) - 87) < 0.1, `store holds ${tee[1].stock_share_pct}% of the Tees`);
  assert.ok(Math.abs(n(tee[1].sales_share_pct) - 11.1) < 0.1, `and sold ${tee[1].sales_share_pct}% of them`);

  // A pair with neither stock nor sales is not a row. The Ornament row
  // standing at zero in the hub is exactly that, and production has
  // thousands of them.
  const hub = await rows(
    'select product_type from public.buy_plan_location_categories_v where location_tag = $1 order by 1', ['hub']);
  assert.deepEqual(hub.map((r) => r.product_type), ['Hat'],
    'a stock row standing at zero with no sales behind it is not a line on the page');
  const all = await rows('select count(*) as c from public.buy_plan_location_categories_v');
  assert.equal(n(all[0].c), 9, 'one row per location and category that actually has one or the other');
});

test('M  an untagged location can actually be excluded', async () => {
  // The Locations section offers '(unassigned)' as a location to exclude, so
  // the plan has to test the tag the same way. `null = any(array)` is null
  // rather than true, so without one shared label a person ticks the box,
  // sees it saved, and nothing happens.
  const unassigned = await loc('(unassigned)');
  assert.equal(n(unassigned.on_hand), 250, 'the untagged stock is a location on the page');
  assert.equal(unassigned.placement, 'excluded');

  const pin = await cat('Pin');
  assert.equal(n(pin.on_hand), 0, 'and the plan holds those units out, as the box said it would');
  assert.equal(n(pin.on_hand_excluded), 250);
  assert.equal(pin.is_stocked, true);
  assert.equal(n(pin.plan_units), 90, '1 a day over the window');
  assert.equal(n(pin.open_to_buy), 90, 'the whole window, because nothing countable is standing anywhere');

  // Counted again once the box is cleared, which is the proof it was the
  // setting that moved the number.
  await db.query('update public.buy_plan_settings set excluded_location_tags = $2 where company_entity_id = $1',
    [A, ['vault']]);
  const counted = await cat('Pin');
  assert.equal(n(counted.on_hand), 250);
  assert.equal(n(counted.open_to_buy), 0);
  await db.query('update public.buy_plan_settings set excluded_location_tags = $2 where company_entity_id = $1',
    [A, ['vault', '(unassigned)']]);
});

test('K  both verify fragments run against the recreated view, and answer ok', async () => {
  // The buy plan's OWN fragment is checked here as well as the new one: this
  // migration recreates buy_plan_v, and a check written against the shape of
  // the old view is exactly what goes stale without a word -- the drift check
  // reports an unrunnable statement as "could not run", which at a glance is
  // indistinguishable from its race with a merge's auto-apply.
  const files = ['buy_plan_locations.sql', 'buy_plan.sql'];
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

test('L  the plan window is still the workspace\'s own, and the locations follow it', async () => {
  await db.query('update public.buy_plan_settings set horizon_days = 30 where company_entity_id = $1', [A]);
  const online = await loc('online');
  assert.equal(n(online.horizon_days), 30);
  assert.equal(n(online.plan_units), 270, '9 a day over 30 days');
  assert.equal(n(online.gap_units), 30, '300 on hand is more than 30 days now');
  assert.equal(online.placement, 'heavy', '33 days of cover against a 30-day window');
  await db.query('update public.buy_plan_settings set horizon_days = 90 where company_entity_id = $1', [A]);
  assert.equal(n((await loc('online')).horizon_days), HORIZON);
});
