// The daily sales/orders rollups (20261204214500) and the six SILO reports
// moved onto them (20261204215000), executed in a real PostgreSQL (PGlite):
// both migrations verbatim, over the pre-migration objects they expect, plus
// 20261208060000 (the report channel slicer moved onto the orders rollup).
//
// What this pins, in order of what would hurt most if it broke:
//
//   1. The rewritten reports return THE SAME ROWS as the pre-rollup reports.
//      The old SQL is kept verbatim in fixtures/silo-pre-rollup-reports.mjs
//      (captured from production) and both versions are run on the same data,
//      over several windows, and compared as JSON. A speed fix that moves a
//      number is not a speed fix.
//   2. The reader views equal their base tables -- including the LIVE TAIL, the
//      day that arrives after the rollup was built, which is the whole reason
//      the views are unions and the one part a totals check cannot see.
//   3. The dedup sales_by_day_verification_v performs survives pre-aggregation:
//      a better_reports row is dropped where a shopify_api row exists for the
//      same company, location and day, and KEPT where one does not.
//   4. Tenant isolation: company B's sales never reach company A, through
//      either branch of either view.
//   5. Every regenerated tie-out reconciles, and its md5 guard matches the
//      report it is attached to (a blank left_value is the failure mode the
//      nightly run reports as STALE).
//   6. The rebuild stays CHAINED inside refresh_wow_sales_daily_mv(), which is
//      what the Shopify sync calls. A rollup nothing refreshes is a frozen
//      number, which is worse than a slow one.
//   7. The report channel slicer (20261208060000) offers THE SAME CHANNELS it
//      offered when it read 90 days of orders -- the old definition is lifted
//      verbatim out of 20261021200000 and both are run on the same data -- plus
//      the remap, the 90-day edge, the cancelled-only channel and the live tail.
//
// Run:  npm ci --prefix scripts/tests/finance-db && node scripts/tests/silo-daily-rollups-database.test.mjs
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { PRE_ROLLUP_REPORTS } from './fixtures/silo-pre-rollup-reports.mjs';

const ROLLUPS = readFileSync('supabase/migrations/20261204214500_silo_daily_sales_rollups.sql', 'utf8');
const REPORTS = readFileSync('supabase/migrations/20261204215000_silo_reports_on_daily_rollups.sql', 'utf8');
const VERIFY = readFileSync('supabase/verify_v2_schema.sql', 'utf8');

// 20261222001500 turned these rebuilds from "delete everything and re-aggregate
// all of history, on every sync" into "rebuild the keys whose source moved".
// ROLLUPS_MUTATION rewrites it before it is applied, so that undoing a bound is
// proved to fail a check here:
//
//   ROLLUPS_MUTATION=nowatermark   never record how far a run read, so every run
//                                  rebuilds from scratch again
//   ROLLUPS_MUTATION=noemptyguard  trust the watermark over an empty table, so a
//                                  truncate leaves the rollup permanently partial
//   ROLLUPS_MUTATION=nolag         no overlap window, so a row committed during a
//                                  run is never folded in
//   ROLLUPS_MUTATION=unboundlines  the order-lines aggregate unbounded again --
//                                  3.2M rows read to add one day
//   ROLLUPS_MUTATION=ordersbyage   orders keyed by "processed in the last 45
//                                  days" instead of by what changed, which is
//                                  the bug the suite caught in the first draft
//   ROLLUPS_MUTATION=globalempty   the empty-rollup guard back to one global
//                                  test, so one company's repair is ignored
//   ROLLUPS_MUTATION=notitleguard  a retitled SKU no longer forces a full copy,
//                                  so old days keep the old product title
//   ROLLUPS_MUTATION=lockafterdelete  the weekly rebuild clears the watermarks
//                                  before taking the rebuild lock, which is the
//                                  opposite order to an incremental run and
//                                  deadlocks against one
//   ROLLUPS_MUTATION=titlebytimestamp  the guard asks whether a title SOURCE was
//                                  touched rather than whether a TITLE changed --
//                                  true on every sync, so the copy is never
//                                  incremental at all
//   ROLLUPS_MUTATION=bylocation    the touched sales key is a location's day
//                                  again, so a day whose sales moved to another
//                                  location tag is counted under both
//   ROLLUPS_MUTATION=norepair      the watermark is left alone, so days already
//                                  counted twice stay that way until the weekly
//                                  rebuild
const ROLLUPS_MUT = process.env.ROLLUPS_MUTATION || '';
// 20261229160000 defines refresh_silo_daily_rollups() again, so a bound in that
// function has a dead copy in 20261222001500 and a live one here. `swap` rewrites
// EVERY copy; a pattern that stopped matching the live one leaves the suite
// green, which the CI loop reports as an untested bound.
const INCREMENTAL_BASE = readFileSync('supabase/migrations/20261222001500_incremental_silo_rollups.sql', 'utf8')
  + '\n' + readFileSync('supabase/migrations/20261222013000_rollup_rebuild_lock_order.sql', 'utf8');
const WHOLE_DAYS = readFileSync('supabase/migrations/20261229160000_sales_rollup_rebuilds_whole_days.sql', 'utf8');
const mutateRollups = (source) => {
  let sql = source;
  const must = (next, name) => {
    if (next === sql) throw new Error(`ROLLUPS_MUTATION=${name} matched nothing; the migration it rewrites was reformatted`);
    return next;
  };
  if (ROLLUPS_MUT === 'lockafterdelete') {
    sql = must(sql.replace(`  perform pg_advisory_xact_lock(hashtext('silo_rollup_rebuild'));
  delete from public.silo_rollup_watermark where true;`,
      `  delete from public.silo_rollup_watermark where true;
  perform pg_advisory_xact_lock(hashtext('silo_rollup_rebuild'));`), 'lockafterdelete');
  }
  if (ROLLUPS_MUT === 'nowatermark') {
    sql = must(sql.split(`  insert into public.silo_rollup_watermark (rollup, synced_through, rebuilt_at)
  values ('silo_sales_day', v_cut, now()), ('silo_orders_day', v_cut, now())
  on conflict (rollup) do update
    set synced_through = excluded.synced_through, rebuilt_at = excluded.rebuilt_at;`).join(''), 'nowatermark');
  }
  if (ROLLUPS_MUT === 'noemptyguard') {
    sql = must(sql.replaceAll(`  if exists (
    select 1 from public.entities e
     where e.entity_type = 'company'
       and exists (select 1 from public.sales_by_day s where s.company_entity_id = e.id)
       and not exists (select 1 from public.silo_sales_day r where r.company_entity_id = e.id)
  ) then v_sales_wm := null; end if;
`, ''), 'noemptyguard');
  }
  if (ROLLUPS_MUT === 'nolag') {
    sql = must(sql.split("constant interval := interval '6 hours'").join("constant interval := interval '0 minutes'"), 'nolag');
  }
  if (ROLLUPS_MUT === 'ordersbyage') {
    sql = must(sql.replaceAll(`     and (v_orders_wm is null
          or o.synced_at is null
          or (o.synced_at > v_orders_wm - v_lag and o.synced_at <= v_cut));`,
      `     and (v_orders_wm is null
          or o.shopify_processed_at >= v_cut - interval '45 days');`), 'ordersbyage');
  }
  if (ROLLUPS_MUT === 'globalempty') {
    const from = sql.split('  if exists (\n    select 1 from public.entities e\n     where e.entity_type = \'company\'\n       and exists (select 1 from public.sales_by_day s where s.company_entity_id = e.id)\n       and not exists (select 1 from public.silo_sales_day r where r.company_entity_id = e.id)\n  ) then v_sales_wm := null; end if;');
    if (from.length < 2) throw new Error('ROLLUPS_MUTATION=globalempty matched nothing; the guard it rewrites was reformatted');
    sql = from.join('  if not exists (select 1 from public.silo_sales_day) then v_sales_wm := null; end if;');
  }
  if (ROLLUPS_MUT === 'notitleguard') {
    sql = must(sql.replace(`  if v_wm is not null and v_titles is distinct from (
       select w.source_fingerprint from public.silo_rollup_watermark w
        where w.rollup = 'silo_product_day') then
    v_wm := null;
  end if;
`, ''), 'notitleguard');
  }
  // The guard as it was first written: "did a title SOURCE get touched", which
  // the catalog stage makes true on every single sync.
  if (ROLLUPS_MUT === 'titlebytimestamp') {
    sql = must(sql.replace(`  if v_wm is not null and v_titles is distinct from (
       select w.source_fingerprint from public.silo_rollup_watermark w
        where w.rollup = 'silo_product_day') then`,
      `  if v_wm is not null and (
       exists (select 1 from public.products_master pm
                where pm.updated_at > v_wm - v_lag and pm.updated_at <= v_cut)
    or exists (select 1 from public.shopify_product_skus ps
                where ps.last_seen_at > v_wm - v_lag and ps.last_seen_at <= v_cut
                  and ps.product_title is not null)) then`), 'titlebytimestamp');
  }
  if (ROLLUPS_MUT === 'unboundlines') {
    sql = must(sql.replaceAll(`     where v_orders_wm is null
        or exists (select 1 from scoped s
                    where s.company_entity_id = l.company_entity_id
                      and s.shop_domain       = l.shop_domain
                      and s.order_id          = l.order_id)
`, ''), 'unboundlines');
  }
  if (ROLLUPS_MUT === 'bylocation') {
    sql = must(sql
      .replace('select distinct s.company_entity_id, s.day_date\n    from public.sales_by_day s\n     -- On a FULL',
        'select distinct s.company_entity_id, s.location_tag, s.day_date\n    from public.sales_by_day s\n     -- On a FULL')
      .replace(`     where d.company_entity_id = t.company_entity_id
       and d.day_date          = t.day_date;
  end if;

  insert into public.silo_sales_day (`, `     where d.company_entity_id = t.company_entity_id
       and d.day_date          = t.day_date
       and d.location_tag is not distinct from t.location_tag;
  end if;

  insert into public.silo_sales_day (`)
      .replace(`      and t.day_date          = s.day_date
   where
     -- Unchanged`, `      and t.day_date          = s.day_date
      and t.location_tag is not distinct from s.location_tag
   where
     -- Unchanged`), 'bylocation');
  }
  if (ROLLUPS_MUT === 'norepair') {
    sql = must(sql.replace("delete from public.silo_rollup_watermark where rollup = 'silo_sales_day';", ''), 'norepair');
  }
  return sql;
};
const INCREMENTAL = mutateRollups(`${INCREMENTAL_BASE}\n${WHOLE_DAYS}`);
const WHOLE_DAYS_APPLIED = INCREMENTAL.slice(INCREMENTAL.indexOf('-- 20261229160000:'));
const WHOLE_DAYS_VERIFY = readFileSync('supabase/verify_v2_schema.d/sales_rollup_whole_days.sql', 'utf8');

// The verify arm for these rollups, lifted verbatim out of verify_v2_schema.sql
// so the test runs what the drift check runs rather than a paraphrase.
const VERIFY_BLOCK = (() => {
  const start = VERIFY.lastIndexOf("select 'silo daily rollups' as check_name,");
  if (start < 0) throw new Error('verify_v2_schema.sql no longer carries the silo daily rollups check');
  const end = VERIFY.indexOf('end as status;', start);
  if (end < 0) throw new Error('could not find the end of the silo daily rollups check');
  return VERIFY.slice(start, end + 'end as status;'.length);
})();

const CO_A = '00000000-0000-4000-a000-00000000000a';
const CO_B = '00000000-0000-4000-a000-00000000000b';
const USER_A = '00000000-0000-4000-b000-00000000000a';

// A company whose calendar is NOT UTC, so a day boundary mistake shows up.
const TZ_A = 'America/Phoenix';
const TZ_B = 'Australia/Sydney';

// "Today" is fixed so the tie-outs (which are written in terms of
// silo_business_today()) land on seeded data.
const TODAY = '2026-03-10';

const ONLINE = 'shop-online.myshopify.com';
const RETAIL = 'shop-retail.myshopify.com';

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

const db = new PGlite();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;

// ---------------------------------------------------------------------------
// Fixtures: what the migrations expect to find.
// ---------------------------------------------------------------------------
await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.user', true), '')::uuid $$;

create table entities(id uuid primary key, entity_key text, entity_type text default 'company');
create table company_settings(company_entity_id uuid primary key, business_timezone text);
-- The two title sources sales_by_product_title_daily_mv resolves through in
-- production. Empty here: this suite's matview is the simplified one, and what
-- the rollup migration needs from them is their CHANGE MARKERS.
create table products_master(company_entity_id uuid, sku text, product_title text,
  product_type text, updated_at timestamptz default now());
create table shopify_product_skus(company_entity_id uuid, sku text, product_title text,
  last_seen_at timestamptz default now());

create function active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;

-- The one definition of a company's calendar, fallback included, exactly as
-- production layers them.
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (version text primary key, name text);
create table silo_cron_jobs (job_key text primary key, purpose text, schedule text,
  command text, overdue_minutes integer);
create function silo_cron_define(p_job_key text, p_purpose text, p_schedule text,
  p_command text, p_overdue_minutes integer) returns void language sql as $$
  insert into public.silo_cron_jobs values (p_job_key, p_purpose, p_schedule, p_command, p_overdue_minutes)
    on conflict (job_key) do update set schedule = excluded.schedule, command = excluded.command $$;
create function silo_company_timezone(p_company_entity_id uuid) returns text
  language sql stable security definer as $$
  select coalesce((select cs.business_timezone from company_settings cs
                    where cs.company_entity_id = p_company_entity_id), 'America/Los_Angeles') $$;
create function silo_business_timezone() returns text language sql stable security definer as
  $$ select public.silo_company_timezone(public.active_company_id()) $$;
create function silo_business_today() returns date language sql stable as
  $$ select nullif(current_setting('test.today', true), '')::date $$;

create table locations(
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null, location_code text, location_name text,
  store_type text, is_active boolean default true);

-- The channel resolver, same shape as production (text[], not a set).
create function silo_channel_location_tags(p_channel text) returns text[]
  language sql stable as $$
  select coalesce(array_agg(nullif(btrim(regexp_replace(
           lower(coalesce(nullif(l.location_code, ''), l.location_name)), '[^a-z0-9]+', '_', 'g'), '_'), '')), '{}')
    from locations l
   where l.company_entity_id = public.active_company_id() and l.store_type = p_channel $$;

create function stamp_company_entity_id() returns trigger language plpgsql as
  $$ begin if new.company_entity_id is null then new.company_entity_id := public.active_company_id(); end if;
     return new; end $$;
create function attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$
declare t text; v_oid oid;
begin
  foreach t in array array['silo_sales_day', 'silo_orders_day', 'marketing_kpis_daily'] loop
    v_oid := to_regclass('public.' || t);
    if v_oid is not null
       and not exists (select 1 from pg_trigger where tgrelid = v_oid and tgname = 'stamp_company_entity_id') then
      execute format('create trigger stamp_company_entity_id before insert on public.%I
                        for each row execute function public.stamp_company_entity_id()', t);
    end if;
  end loop;
end $$;
create function refresh_chat_schema_catalog() returns void language sql as $$ select $$;

create table sales_by_day(
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null, location_tag text, day_date date not null,
  source text not null, product_name text, sku text, product_type text,
  total_quantity_sold integer, total_orders integer,
  total_gross_sales numeric(12,2), total_discounts numeric(12,2),
  total_refunds numeric(12,2), total_net_sales numeric(12,2),
  total_sales numeric, taxes numeric, shipping numeric,
  shop_domain text, synced_at timestamptz default now());
alter table sales_by_day enable row level security;
create policy sbd_select on sales_by_day for select to authenticated
  using (company_entity_id = (select public.active_company_id()));

create view sales_by_day_verification_v with (security_invoker = true) as
select * from sales_by_day s
 where not (s.source = 'better_reports' and exists (
   select 1 from sales_by_day api
    where api.company_entity_id = s.company_entity_id and api.location_tag = s.location_tag
      and api.day_date = s.day_date and api.source = 'shopify_api'));

create table shopify_channel_map(
  company_entity_id uuid not null, source_name text not null, display_name text,
  primary key (company_entity_id, source_name));

create table shopify_orders(
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null, shop_domain text not null, order_id text not null,
  source_name text, cancelled_at timestamptz, shopify_processed_at timestamptz,
  subtotal_price numeric, total_discounts numeric, total_tax numeric,
  total_shipping numeric, total_price numeric, line_item_count integer default 0,
  synced_at timestamptz default now(),
  unique (shop_domain, order_id, company_entity_id));
alter table shopify_orders enable row level security;
create policy so_select on shopify_orders for select to authenticated
  using (company_entity_id = (select public.active_company_id()));

create view shopify_orders_v with (security_invoker = true) as
select o.*, coalesce(m.display_name, o.source_name) as resolved_channel_name
  from shopify_orders o
  left join shopify_channel_map m
    on m.company_entity_id = o.company_entity_id and m.source_name = o.source_name;

create table shopify_order_lines(
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null, shop_domain text not null, order_id text not null,
  sku text, quantity integer);
alter table shopify_order_lines enable row level security;
create policy sol_select on shopify_order_lines for select to authenticated
  using (company_entity_id = (select public.active_company_id()));

create table marketing_kpis_daily(
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null, platform text not null, day_date date not null,
  spend numeric, conversions numeric, conversion_value numeric,
  row_hash text not null unique);
alter table marketing_kpis_daily enable row level security;
create policy mkd_select on marketing_kpis_daily for select to authenticated
  using (company_entity_id = (select public.active_company_id()));
create view v_marketing_mer_daily with (security_invoker = true) as
select day_date, sum(spend) as ad_spend from marketing_kpis_daily
 where platform <> 'ga4' group by day_date;

create materialized view sales_by_product_title_daily_mv as
select s.company_entity_id, s.product_name as product_title, 'sales_fallback'::text as title_source,
       s.product_type, s.location_tag, s.day_date,
       count(distinct s.sku) as variant_skus,
       sum(s.total_quantity_sold) as units_sold, sum(s.total_orders) as orders,
       sum(s.total_gross_sales) as gross_sales, sum(s.total_discounts) as discounts,
       sum(s.total_refunds) as refunds, sum(s.total_net_sales) as net_sales
  from sales_by_day_verification_v s
 group by 1, 2, 3, 4, 5, 6;
create view sales_by_product_title_daily_v with (security_invoker = false) as
select * from sales_by_product_title_daily_mv where company_entity_id = public.active_company_id();

-- The product-title matview's own refresh function, in the shape production
-- carries it (CONCURRENT with a plain fallback -- there is no unique index on
-- this fixture matview, so the fallback is what runs). The migration patches
-- this body in place to chain the product copy's rebuild behind it, which is
-- the ONLY point in the sync where the copy can be taken and be current.
create function refresh_sales_by_product_title_mv() returns void
  language plpgsql security definer set search_path = public as $fn$
begin
  begin
    refresh materialized view concurrently public.sales_by_product_title_daily_mv;
  exception when others then
    refresh materialized view public.sales_by_product_title_daily_mv;
  end;
end;
$fn$;

create table silo_chat_saved_reports(
  id uuid primary key, company_entity_id uuid, created_by uuid, title text,
  question text, answer text, queries_run text[], source text,
  description text, columns_metadata jsonb, parameters jsonb,
  row_estimate bigint, archived_at timestamptz,
  created_at timestamptz default now(), updated_at timestamptz default now(),
  visibility text default 'company');
create table silo_report_tieouts(
  id bigint generated by default as identity primary key,
  report_id uuid not null, name text not null, kind text not null,
  check_sql text not null, tolerance numeric, note text);

-- The wow rollup and its refresh function, in the shape production carries --
-- CONCURRENT refresh with a plain fallback -- because the chaining migration
-- patches that body in place rather than retyping it.
create materialized view wow_sales_daily_type_mv as
select company_entity_id, lower(btrim(location_tag)) as location_tag, day_date, product_type,
       sum(total_net_sales) as total_net_sales
  from sales_by_day group by 1, 2, 3, 4;
create unique index wow_key on wow_sales_daily_type_mv
  (company_entity_id, location_tag, day_date, product_type) nulls not distinct;
create function refresh_wow_sales_daily_mv() returns void
  language plpgsql security definer set search_path = public as $fn$
begin
  begin
    refresh materialized view concurrently public.wow_sales_daily_type_mv;
  exception when others then
    refresh materialized view public.wow_sales_daily_type_mv;
  end;
end;
$fn$;

alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
grant select on sales_by_day, shopify_orders, shopify_order_lines, marketing_kpis_daily,
  sales_by_day_verification_v, shopify_orders_v, v_marketing_mer_daily,
  shopify_channel_map, locations, silo_chat_saved_reports, silo_report_tieouts,
  sales_by_product_title_daily_v to authenticated;
`);

await db.exec(`
insert into entities(id, entity_key) values ('${CO_A}', 'co-a'), ('${CO_B}', 'co-b');
insert into company_settings values ('${CO_A}', '${TZ_A}'), ('${CO_B}', '${TZ_B}');
insert into locations(company_entity_id, location_code, location_name, store_type) values
  ('${CO_A}', 'online', 'Online', 'online'),
  ('${CO_A}', 'tempe', 'Tempe', 'retail'),
  ('${CO_B}', 'online', 'Online', 'online');
insert into shopify_channel_map values ('${CO_A}', 'web', 'Online Store');
`);

/* Sales rows. The shapes that matter:
 *  - a day with TWO locations, so a (location, day) rollup is not a day rollup;
 *  - a day carrying BOTH better_reports and shopify_api for the same location,
 *    where the better_reports row must be dropped;
 *  - a day carrying better_reports ALONE, which must be kept;
 *  - the other company's rows on the same days. */
const sales = [];
const day = (n) => {
  const d = new Date(Date.UTC(2026, 2, 10) - n * 86400000);
  return d.toISOString().slice(0, 10);
};
// [company, location, day, source, units, orders, gross, discounts, refunds, net, product]
for (let n = 1; n <= 70; n += 1) {
  const d = day(n);
  sales.push([CO_A, 'online', d, 'shopify_api', 10 + n, 3, 100 + n, 5, 2, 93 + n, `Tee ${n % 3}`]);
  sales.push([CO_A, 'online', d, 'better_reports', 999, 99, 9999, 0, 0, 9999, `Tee ${n % 3}`]); // dropped
  // Package Protection, which Top Products excludes by name: it must be in the
  // rollup (it is real revenue) and out of the report.
  sales.push([CO_A, 'online', d, 'shopify_api', 1, 1, 9, 0, 0, 9, 'x-redo']);
  sales.push([CO_A, 'tempe', d, 'shopify_api', 4, 1, 40, 1, 0, 39, 'Cap']);
  if (n % 7 === 0) sales.push([CO_A, 'popup', d, 'better_reports', 2, 1, 20, 0, 0, 20, 'Cap']); // kept
  sales.push([CO_B, 'online', d, 'shopify_api', 500, 50, 5000, 0, 0, 5000, 'Other Co Tee']);
}
let skuNo = 0;
for (const r of sales) {
  skuNo += 1;
  await q(`insert into sales_by_day(company_entity_id, location_tag, day_date, source,
    total_quantity_sold, total_orders, total_gross_sales, total_discounts, total_refunds,
    total_net_sales, total_sales, taxes, shipping, product_name, sku, product_type)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$8,$9,$11,'sku-' || $12,'tee')`, [...r, skuNo]);
}
await db.exec('refresh materialized view sales_by_product_title_daily_mv');

/* Orders. The shapes that matter: two stores, two channels, a cancelled order,
 * an order placed at 23:30 local (which is the NEXT day in UTC, so a rollup
 * built in UTC would file it on the wrong day), and lines per order. */
let orderNo = 0;
async function order(co, shop, source, localDate, hour, { cancelled = false, units = 2, subtotal = 50 } = {}) {
  orderNo += 1;
  const id = `o${orderNo}`;
  const tz = co === CO_A ? TZ_A : TZ_B;
  await q(`insert into shopify_orders(company_entity_id, shop_domain, order_id, source_name,
      cancelled_at, shopify_processed_at, subtotal_price, total_discounts, total_tax,
      total_shipping, total_price, line_item_count)
    values($1,$2,$3,$4,$5::timestamptz, ($6::timestamp at time zone $7::text), $8::numeric, 1, 2, 3, $8::numeric + 6, 1)`,
    [co, shop, id, source, cancelled ? new Date().toISOString() : null,
     `${localDate} ${String(hour).padStart(2, '0')}:30:00`, tz, subtotal]);
  await q(`insert into shopify_order_lines(company_entity_id, shop_domain, order_id, sku, quantity)
           values($1,$2,$3,'sku-1',$4)`, [co, shop, id, units]);
}
for (let n = 1; n <= 70; n += 1) {
  const d = day(n);
  await order(CO_A, ONLINE, 'web', d, 10);
  await order(CO_A, ONLINE, 'web', d, 23, { units: 1, subtotal: 25 }); // local-late
  await order(CO_A, RETAIL, 'pos', d, 14, { units: 5, subtotal: 120 });
  if (n % 11 === 0) await order(CO_A, ONLINE, 'web', d, 12, { cancelled: true, subtotal: 999 });
  await order(CO_B, ONLINE, 'web', d, 9, { subtotal: 777 });
}
for (let n = 1; n <= 40; n += 1) {
  const d = day(n);
  await q(`insert into marketing_kpis_daily(company_entity_id, platform, day_date, spend,
             conversions, conversion_value, row_hash)
           values($1,'meta',$2,$3,2,$4,$5)`, [CO_A, d, 20 + n, 200 + n, `a-meta-${d}`]);
  await q(`insert into marketing_kpis_daily(company_entity_id, platform, day_date, spend,
             conversions, conversion_value, row_hash)
           values($1,'ga4',$2,9999,0,0,$3)`, [CO_A, d, `a-ga4-${d}`]);
}

// The six reports as they were before the rewrite.
for (const r of PRE_ROLLUP_REPORTS) {
  await q(`insert into silo_chat_saved_reports(id, company_entity_id, title, queries_run,
             source, parameters, visibility)
           values($1, null, $2, $3, 'system', $4::jsonb, 'company')`,
    [r.id, r.title, r.queries, r.parameters]);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
async function asUser(company, fn) {
  await db.exec('begin');
  try {
    await q("select set_config('test.company', $1, true)", [company]);
    await q("select set_config('test.user', $1, true)", [USER_A]);
    await q("select set_config('test.today', $1, true)", [TODAY]);
    await db.exec('set local role authenticated');
    const out = await fn();
    await db.exec('commit');
    return out;
  } catch (err) {
    await db.exec('rollback');
    throw err;
  }
}
const asAdmin = async (sql, params = []) => {
  await q("select set_config('test.today', $1, false)", [TODAY]);
  return q(sql, params);
};

const substitute = (sql, from, to, extra = {}) => {
  let out = sql
    .replace(/\{\{date_from\}\}/g, `date '${from}'`)
    .replace(/\{\{date_to\}\}/g, `date '${to}'`)
    .replace(/\{\{as_of\}\}/g, `date '${to}'`);
  for (const [k, v] of Object.entries(extra)) out = out.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), v);
  return out;
};

// ---------------------------------------------------------------------------
// The pre-rollup answers, recorded before the migrations run.
// ---------------------------------------------------------------------------
const WINDOWS = [
  ['2026-03-01', '2026-03-09'],   // short
  ['2026-01-05', '2026-03-09'],   // long
  ['2026-02-10', '2026-03-09'],   // the report defaults' shape
];
const EXTRA = { location: "'all'", channel: "'all'", platform: "'all'" };
const before = {};
for (const r of PRE_ROLLUP_REPORTS) {
  before[r.key] = [];
  for (const [from, to] of WINDOWS) {
    const rows = [];
    for (const sql of r.queries) {
      rows.push(await asUser(CO_A, () => q(`select coalesce(json_agg(t), '[]'::json) j from (${substitute(sql, from, to, EXTRA)}) t`)));
    }
    before[r.key].push(rows.map((x) => x[0].j));
  }
}

// ---------------------------------------------------------------------------
// Apply the migrations.
// ---------------------------------------------------------------------------
await db.exec(ROLLUPS);
await db.exec(REPORTS);
await db.exec(INCREMENTAL);

await test('the rebuild is chained inside refresh_wow_sales_daily_mv()', async () => {
  const [{ def }] = await q(`select pg_get_functiondef(p.oid) def from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'refresh_wow_sales_daily_mv'`);
  assert.match(def, /perform public\.refresh_silo_daily_rollups\(\);/,
    'refresh_wow_sales_daily_mv() must rebuild the daily rollups; a rollup nothing refreshes is a frozen number');
  // And it survives being run: the sync calls this, not the rollup function.
  await db.exec('truncate silo_sales_day; truncate silo_orders_day;');
  await asAdmin('select public.refresh_wow_sales_daily_mv()');
  const [{ n }] = await q('select count(*)::int n from silo_sales_day');
  assert.ok(n > 0, 'calling the sync-facing refresh must repopulate the rollups');
});

await test('applying the migration twice changes nothing', async () => {
  const fingerprint = async () => (await q(`select md5(string_agg(x, '|' order by x)) m from (
      select company_entity_id || location_tag || day_date || total_net_sales || total_quantity_sold || sku_rows x
        from silo_sales_day) z`))[0].m;
  const first = await fingerprint();
  await db.exec(ROLLUPS);
  await db.exec(REPORTS);
  assert.equal(await fingerprint(), first, 'the migration must be idempotent');
  const [{ n }] = await q(`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'public' and p.proname = 'refresh_silo_daily_rollups'`);
  assert.equal(n, 1);
  const [{ def }] = await q(`select pg_get_functiondef(p.oid) def from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'refresh_wow_sales_daily_mv'`);
  assert.equal((def.match(/refresh_silo_daily_rollups/g) || []).length, 1,
    're-applying must not chain the rebuild twice');
});

await test("the migration's own proof survives a day straddling its 60-day cut", async () => {
  // The regression this guards is the one that refused the FIRST production
  // apply of this file (2026-12-04). The orders proof cut the base side at an
  // INSTANT (now() - 60 days) and the rollup side at a DATE, so the oldest day
  // in the window was half-covered on one side and whole on the other, and the
  // block raised against perfectly correct data -- 4 groups on production.
  //
  // The fixture's own orders sit in a fixed, long-past window, which is exactly
  // why the suite could not see it: the 60-day proof window held nothing. So
  // this seeds the straddle on purpose. Three orders in ONE group, placed so
  // that whatever local time the cut happens to fall at, at least one lands on
  // the same local day on either side of it: one a minute before the cut, one a
  // minute after, and one at local noon of the cut's own day.
  await db.exec('begin');
  const offsets = [
    "(now() - interval '60 days') - interval '1 minute'",
    "(now() - interval '60 days') + interval '1 minute'",
    `(date_trunc('day', (now() - interval '60 days') at time zone '${TZ_A}')`
      + ` + interval '12 hours') at time zone '${TZ_A}'`,
  ];
  for (const [i, at] of offsets.entries()) {
    await q(`insert into shopify_orders(company_entity_id, shop_domain, order_id, source_name,
        cancelled_at, shopify_processed_at, subtotal_price, total_discounts, total_tax,
        total_shipping, total_price, line_item_count)
      values($1,'straddle.myshopify.com',$2,'web',null, ${at}, 40, 0, 0, 0, 40, 1)`,
      [CO_A, `straddle-${i}`]);
    await q(`insert into shopify_order_lines(company_entity_id, shop_domain, order_id, sku, quantity)
             values($1,'straddle.myshopify.com',$2,'sku-1',3)`, [CO_A, `straddle-${i}`]);
  }
  // Re-applying runs every proof block in the file against this data. Under the
  // old windowing this throws; it must not now.
  await db.exec(ROLLUPS);
  const [{ n }] = await q(`select sum(orders)::int n from silo_orders_day
    where shop_domain = 'straddle.myshopify.com'`);
  assert.equal(n, 3, 'every straddling order must be rolled up, whichever side of the cut it falls');
  await db.exec('rollback');
  await asAdmin('select public.refresh_silo_daily_rollups()');
});

await test('silo_sales_day equals the verification view at its own grain', async () => {
  const rows = await q(`
    with base as (
      select company_entity_id, location_tag, day_date,
             sum(total_net_sales) net, sum(total_refunds) ref,
             sum(total_quantity_sold)::bigint units, count(*)::bigint rows_in
        from sales_by_day_verification_v group by 1,2,3)
    select count(*)::int n from base b
      full join silo_sales_day r
        on r.company_entity_id = b.company_entity_id and r.day_date = b.day_date
       and r.location_tag is not distinct from b.location_tag
     where b.company_entity_id is null or r.company_entity_id is null
        or r.total_net_sales <> b.net or r.total_refunds <> b.ref
        or r.total_quantity_sold <> b.units or r.sku_rows <> b.rows_in`);
  assert.equal(rows[0].n, 0, 'every rolled-up row must equal the deduped base rows it came from');
});

await test('the better_reports dedup survives pre-aggregation', async () => {
  // online carries both sources: the better_reports row (9,999) must be gone.
  const [{ net }] = await q(`select total_net_sales net from silo_sales_day
    where company_entity_id = $1 and location_tag = 'online' and day_date = $2`, [CO_A, day(1)]);
  // 94 for the tee + 9 for Package Protection; the 9,999 better_reports row is
  // dropped because a shopify_api row covers the same company, location and day.
  assert.equal(Number(net), 93 + 1 + 9, 'a better_reports row must be dropped where shopify_api exists');
  // popup carries better_reports alone: it must be kept, not silently lost.
  const [{ net: popup }] = await q(`select total_net_sales net from silo_sales_day
    where company_entity_id = $1 and location_tag = 'popup' and day_date = $2`, [CO_A, day(7)]);
  assert.equal(Number(popup), 20, 'a better_reports row with no shopify_api partner must be kept');
});

await test('silo_orders_day files an order on the company-local day', async () => {
  // The 23:30 Phoenix order is the NEXT day in UTC. It must be on the local day.
  const [{ orders }] = await q(`select orders from silo_orders_day
    where company_entity_id = $1 and shop_domain = $2 and source_name = 'web'
      and day_date = $3 and not is_cancelled`, [CO_A, ONLINE, day(1)]);
  assert.equal(Number(orders), 2, 'both same-local-day online orders belong to that day');
  const [{ units }] = await q(`select units from silo_orders_day
    where company_entity_id = $1 and shop_domain = $2 and day_date = $3 and not is_cancelled`,
    [CO_A, ONLINE, day(1)]);
  assert.equal(Number(units), 3, 'units come from the order lines through (company, shop, order)');
});

await test('cancelled orders stay separable, never silently summed in', async () => {
  const [{ n }] = await q(`select count(*)::int n from silo_orders_day
    where company_entity_id = $1 and is_cancelled`, [CO_A]);
  assert.ok(n > 0, 'cancelled orders are kept in the rollup, as their own rows');
  const [{ s }] = await q(`select sum(orders)::int s from silo_orders_day
    where company_entity_id = $1 and not is_cancelled`, [CO_A]);
  const [{ b }] = await q(`select count(*)::int b from shopify_orders
    where company_entity_id = $1 and cancelled_at is null`, [CO_A]);
  assert.equal(s, b, 'live orders must be counted exactly once');
});

await test('the reader views carry a live tail for days after the rollup', async () => {
  // A day the rollup has never seen: one sale and one order, after the rebuild.
  const fresh = '2026-03-10';
  await asAdmin(`insert into sales_by_day(company_entity_id, location_tag, day_date, source,
      total_quantity_sold, total_orders, total_gross_sales, total_discounts, total_refunds,
      total_net_sales, total_sales, taxes, shipping)
    values($1, 'online', $2, 'shopify_api', 7, 2, 80, 0, 0, 80, 80, 0, 0)`, [CO_A, fresh]);
  await order(CO_A, ONLINE, 'web', fresh, 8, { units: 4, subtotal: 60 });

  const sales = await asUser(CO_A, () => q(`select day_date, total_net_sales, total_quantity_sold, is_live
    from silo_sales_day_v where day_date = $1`, [fresh]));
  assert.equal(sales.length, 1, 'the live day must appear exactly once');
  assert.equal(Number(sales[0].total_net_sales), 80);
  assert.equal(sales[0].is_live, true, 'and it must say it is live');

  const orders = await asUser(CO_A, () => q(`select sum(orders)::int o, sum(units)::int u
    from silo_orders_day_v where day_date = $1 and not is_cancelled`, [fresh]));
  assert.equal(orders[0].o, 1);
  assert.equal(orders[0].u, 4, 'the live tail must carry units too');

  // And no day is counted twice across the union.
  const dupes = await asUser(CO_A, () => q(`select count(*)::int n from (
      select day_date, location_tag, count(*) c from silo_sales_day_v group by 1,2 having count(*) > 1) z`));
  assert.equal(dupes[0].n, 0, 'the rolled-up and live branches must never overlap');
});

await test('the views equal their base tables over every window', async () => {
  for (const [from, to] of [...WINDOWS, ['2026-03-01', '2026-03-10']]) {
    const [v] = await asUser(CO_A, () => q(`select coalesce(sum(total_net_sales),0) net,
        coalesce(sum(total_quantity_sold),0) units from silo_sales_day_v
       where day_date between $1 and $2`, [from, to]));
    const [b] = await asUser(CO_A, () => q(`select coalesce(sum(total_net_sales),0) net,
        coalesce(sum(total_quantity_sold),0) units from sales_by_day_verification_v
       where day_date between $1 and $2`, [from, to]));
    assert.equal(String(v.net), String(b.net), `net sales must agree over ${from}..${to}`);
    assert.equal(String(v.units), String(b.units), `units must agree over ${from}..${to}`);

    const [ov] = await asUser(CO_A, () => q(`select coalesce(sum(orders),0) o, coalesce(sum(units),0) u
        from silo_orders_day_v where day_date between $1 and $2 and not is_cancelled`, [from, to]));
    const [ob] = await asUser(CO_A, () => q(`select count(*) o, coalesce(sum(l.units),0) u
        from shopify_orders x
        left join lateral (select sum(quantity) units from shopify_order_lines l
                            where l.company_entity_id = x.company_entity_id
                              and l.shop_domain = x.shop_domain and l.order_id = x.order_id) l on true
       where x.cancelled_at is null
         and (x.shopify_processed_at at time zone (select public.silo_business_timezone()))::date
             between $1 and $2`, [from, to]));
    assert.equal(String(ov.o), String(ob.o), `orders must agree over ${from}..${to}`);
    assert.equal(String(ov.u), String(ob.u), `order units must agree over ${from}..${to}`);
  }
});

await test('one company never sees another through either branch', async () => {
  const [a] = await asUser(CO_A, () => q('select count(*)::int n, count(distinct company_entity_id)::int c from silo_sales_day_v'));
  assert.equal(a.c, 1, 'a reader sees exactly one company');
  const [b] = await asUser(CO_B, () => q(`select coalesce(sum(total_net_sales),0) net from silo_sales_day_v`));
  const [bb] = await asUser(CO_B, () => q(`select coalesce(sum(total_net_sales),0) net from sales_by_day_verification_v`));
  assert.equal(String(b.net), String(bb.net), "company B must see its own numbers, not A's");
  const [o] = await asUser(CO_B, () => q('select count(distinct company_entity_id)::int c from silo_orders_day_v'));
  assert.equal(o.c, 1);
  // The rollup tables themselves are readable only through the policy.
  const [{ n }] = await q(`select count(*)::int n from pg_policy
    where polrelid = 'public.silo_sales_day'::regclass and polcmd = 'r'`);
  assert.equal(n, 1, 'exactly one select policy');
  const [{ w }] = await q(`select count(*)::int w from pg_policy
    where polrelid in ('public.silo_sales_day'::regclass, 'public.silo_orders_day'::regclass)
      and polcmd <> 'r'`);
  assert.equal(w, 0, 'no write policy: nothing in a browser may publish a number under a report');
});

await test('the narrow product copy equals the shared title rollup', async () => {
  const [{ n }] = await q(`select count(*)::int n from (
      (select company_entity_id, day_date, location_tag, product_title, units_sold::bigint,
              orders::bigint, net_sales from sales_by_product_title_daily_mv
       except all
       select company_entity_id, day_date, location_tag, product_title, units_sold,
              orders, net_sales from silo_product_day)
      union all
      (select company_entity_id, day_date, location_tag, product_title, units_sold,
              orders, net_sales from silo_product_day
       except all
       select company_entity_id, day_date, location_tag, product_title, units_sold::bigint,
              orders::bigint, net_sales from sales_by_product_title_daily_mv)) z`);
  assert.equal(n, 0, 'the copy must equal its source row for row, in both directions');
  // The (company, day) index is what a windowed read needs; the narrow row is
  // what makes the read cheap. The rebuild also inserts in day order, which
  // helps when the heap can be filled sequentially -- but that is a hint, not
  // an invariant (a delete + insert reuses whatever pages the FSM offers), so
  // what is asserted here is the index, not the physical order.
  const [{ idx }] = await q(`select count(*)::int idx from pg_indexes
    where tablename = 'silo_product_day' and indexdef like '%(company_entity_id, day_date)%'`);
  assert.equal(idx, 1, 'the windowed read needs a (company, day) index');
  const [{ cols }] = await q(`select count(*)::int cols from information_schema.columns
    where table_name = 'silo_product_day'`);
  assert.ok(cols <= 8, `the copy must stay narrow, found ${cols} columns`);
  // And Package Protection is still in the rollup while out of the report.
  const [{ c }] = await q(`select count(*)::int c from silo_product_day where product_title = 'x-redo'`);
  assert.ok(c > 0, 'the rollup carries every product, exclusions are the report\'s job');
  const [{ s: tpSql }] = await q(
    `select queries_run[1] s from silo_chat_saved_reports where id = '5110de50-0000-4000-a000-000000000002'`);
  const titles = await asUser(CO_A, () => q(
    `select product_title from (${substitute(tpSql, '2026-01-05', '2026-03-09', EXTRA)}) t`));
  assert.ok(titles.length > 0);
  assert.ok(!titles.some((t) => t.product_title === 'x-redo'), 'Package Protection stays out of Top Products');
});

await test('a sync in its real order leaves Top Products current, not a sync behind', async () => {
  // The ordering bug this guards (found in review of PR #1518): the product
  // copy's source matview is refreshed LATER in scripts/shopify-sync.mjs than
  // refresh_wow_sales_daily_mv(). A copy taken during the first call is a copy
  // of the PREVIOUS sync's matview, so a new sale or a corrected title would
  // not reach Top Products until the sync after next -- a wrong number, with
  // nothing erroring. So this runs the sync's real sequence against mutated
  // source sales and compares the copy with the refreshed matview.
  await db.exec('begin');
  await q(`insert into sales_by_day(company_entity_id, location_tag, day_date, source,
      total_quantity_sold, total_orders, total_gross_sales, total_discounts, total_refunds,
      total_net_sales, total_sales, taxes, shipping, product_name, sku, product_type)
      values($1,'online','2026-03-09','shopify_api',7,3,700,0,0,700,700,0,0,
             'brand-new-title','sku-new-after-sync','tee')`, [CO_A]);

  // The sync's order, verbatim: the sales refresh first, the title matview
  // after it. Nothing here calls either rollup function directly.
  await asAdmin('select public.refresh_wow_sales_daily_mv()');
  await asAdmin('select public.refresh_sales_by_product_title_mv()');

  const [{ n }] = await q(`select count(*)::int n from (
      (select company_entity_id, day_date, location_tag, product_title, units_sold::bigint,
              orders::bigint, net_sales from sales_by_product_title_daily_mv
       except all
       select company_entity_id, day_date, location_tag, product_title, units_sold,
              orders, net_sales from silo_product_day)
      union all
      (select company_entity_id, day_date, location_tag, product_title, units_sold,
              orders, net_sales from silo_product_day
       except all
       select company_entity_id, day_date, location_tag, product_title, units_sold::bigint,
              orders::bigint, net_sales from sales_by_product_title_daily_mv)) z`);
  assert.equal(n, 0, 'after one sync in its real order the copy must equal the refreshed matview');
  const [{ c }] = await q(
    `select count(*)::int c from silo_product_day where product_title = 'brand-new-title'`);
  assert.equal(c, 1, 'a sale imported by this sync must be in Top Products after this sync, not the next one');

  // And the new sale reached the sales rollup on the same run.
  const [{ units }] = await q(`select total_quantity_sold units from silo_sales_day
    where company_entity_id = $1 and day_date = '2026-03-09' and location_tag = 'online'`, [CO_A]);
  assert.ok(Number(units) >= 7, 'the sales rollup must carry the sale this sync imported');
  await db.exec('rollback');
  await asAdmin('select public.refresh_sales_by_product_title_mv()');
  await asAdmin('select public.refresh_wow_sales_daily_mv()');
});

await test('the rewritten reports return exactly the pre-rollup rows', async () => {
  for (const r of PRE_ROLLUP_REPORTS) {
    const [{ queries_run: now }] = await q('select queries_run from silo_chat_saved_reports where id = $1', [r.id]);
    assert.equal(now.length, r.queries.length, `${r.title} must keep its part count`);
    for (const [i, [from, to]] of WINDOWS.entries()) {
      for (const [j, sql] of now.entries()) {
        const [{ j: got }] = await asUser(CO_A, () => q(
          `select coalesce(json_agg(t), '[]'::json) j from (${substitute(sql, from, to, EXTRA)}) t`));
        assert.deepEqual(got, before[r.key][i][j],
          `${r.title} part ${j + 1} changed over ${from}..${to}`);
      }
    }
  }
});

await test('every regenerated tie-out reconciles, and its guard matches', async () => {
  const checks = await q(`select t.name, t.kind, t.tolerance, t.check_sql, r.title
    from silo_report_tieouts t join silo_chat_saved_reports r on r.id = t.report_id order by r.title, t.name`);
  assert.ok(checks.length >= 11, `expected the regenerated checks, got ${checks.length}`);
  for (const c of checks) {
    const [row] = await asUser(CO_A, () => q(c.check_sql));
    assert.notEqual(row.left_value, null,
      `${c.title} / ${c.name}: left_value is null, which is the STALE guard -- the md5 pin no longer matches the report`);
    const diff = Math.abs(Number(row.left_value) - Number(row.right_value));
    assert.ok(diff <= Number(c.tolerance || 0) + 1e-9,
      `${c.title} / ${c.name}: ${row.left_value} vs ${row.right_value}`);
  }
});

await test('a stale rollup is caught by the tie-outs, not hidden by them', async () => {
  // Mutation test: corrupt one rolled-up day and prove a check goes red.
  await db.exec('begin');
  await asAdmin(`update silo_sales_day set total_net_sales = total_net_sales + 1
    where company_entity_id = '${CO_A}' and day_date = '${day(5)}' and location_tag = 'online'`);
  const [c] = await q(`select check_sql, tolerance from silo_report_tieouts t
    join silo_chat_saved_reports r on r.id = t.report_id
   where r.id = '5110de50-0000-4000-a000-000000000001' and t.name = 'Daily sales agree with canonical total'`);
  const [row] = await asUser(CO_A, () => q(c.check_sql));
  const diff = Math.abs(Number(row.left_value) - Number(row.right_value));
  assert.ok(diff > Number(c.tolerance || 0), 'a wrong rollup must fail its tie-out');
  await db.exec('rollback');
});

await test('the rollups are not reachable by anon, and only service_role rebuilds', async () => {
  for (const t of ['silo_sales_day', 'silo_orders_day']) {
    assert.equal((await q(`select has_table_privilege('anon', $1, 'SELECT') p`, [t]))[0].p, false,
      `${t} must not be readable by anon`);
    assert.equal((await q(`select has_table_privilege('authenticated', $1, 'INSERT') p`, [t]))[0].p, false,
      `${t} must not be writable by authenticated`);
  }
  assert.equal((await q(`select has_function_privilege('authenticated',
    'public.refresh_silo_daily_rollups()', 'EXECUTE') p`))[0].p, false);
  assert.equal((await q(`select has_function_privilege('service_role',
    'public.refresh_silo_daily_rollups()', 'EXECUTE') p`))[0].p, true);
});

await test('the drift check reports these rollups as ok', async () => {
  const [row] = await q(VERIFY_BLOCK);
  assert.equal(row.status, 'ok', `verify_v2_schema.sql says: ${row.status}`);
});

await test('the drift check names the break when the chain is lost', async () => {
  // Mutation test: the one failure that produces a frozen number rather than
  // an error, which is why verify has to be the thing that notices.
  await db.exec('begin');
  await db.exec(`create or replace function refresh_wow_sales_daily_mv() returns void
    language plpgsql security definer set search_path = public as $fn$
    begin refresh materialized view public.wow_sales_daily_type_mv; end; $fn$`);
  const [row] = await q(VERIFY_BLOCK);
  assert.match(row.status, /no longer rebuilds the daily rollups/);
  await db.exec('rollback');
});

await test('the drift check names the break when the product chain is lost', async () => {
  // The same mutation for the second chain. Losing this one freezes Top
  // Products specifically, and chaining it to the sales refresh instead would
  // leave it a sync behind -- which is why verify asserts WHICH function
  // carries it, not merely that something does.
  await db.exec('begin');
  await db.exec(`create or replace function refresh_sales_by_product_title_mv() returns void
    language plpgsql security definer set search_path = public as $fn$
    begin refresh materialized view public.sales_by_product_title_daily_mv; end; $fn$`);
  const [row] = await q(VERIFY_BLOCK);
  assert.match(row.status, /no longer rebuilds silo_product_day/);
  await db.exec('rollback');
});

// ---------------------------------------------------------------------------
// The report channel slicer moved onto the rollup (20261208060000).
// ---------------------------------------------------------------------------
// `silo_report_channels_v` was 8,426 ms on production to return twelve rows,
// because it read 121,324 order rows to collect one column. It now reads
// silo_orders_day_v. The rows it offers decide what a person can slice a report
// by, so the only assertion that matters is that they did not change -- and the
// old definition is lifted VERBATIM out of 20261021200000 under a second name,
// rather than retyped, so the comparison cannot drift from what shipped.

const SLICER_BEFORE = (() => {
  const src = readFileSync('supabase/migrations/20261021200000_channel_report_units_and_slicer.sql', 'utf8');
  const start = src.indexOf('create or replace view public.silo_report_channels_v');
  if (start < 0) throw new Error('20261021200000 no longer carries the pre-rollup channel slicer');
  const end = src.indexOf(';', start);
  if (end < 0) throw new Error('could not find the end of the pre-rollup channel slicer');
  return src.slice(start, end + 1)
    .replace('public.silo_report_channels_v', 'public.silo_report_channels_before_v');
})();
const CHANNELS_VERIFY = (() => {
  let sql = readFileSync('supabase/verify_v2_schema.d/report_channels_from_orders_day.sql', 'utf8');
  // A mutation whose needle stops matching applies NOTHING and the suite goes
  // green, which reads as "that guard is tested". String.replace is a silent
  // no-op on a miss, so every mutation here asserts it changed the text. The
  // unknown-NAME throw below covers the other half of the same hazard.
  const must = (next, name) => {
    if (next === sql) throw new Error(`CHANNELS_MUTATION=${name} matched nothing; the file it rewrites was reformatted`);
    return next;
  };
  const m = process.env.CHANNELS_MUTATION || '';
  if (m === 'castverify') sql = must(sql.replace(/to_regclass\('(public\.[a-z0-9_]+)'\)/g, "'$1'::regclass"), m);
  if (m === 'countmentions') {
    // The LEAK arm as it was before this hardening: count the mentions of
    // active_company_id, threshold 3. That is the real historical flaw -- it
    // passes a healthy schema (the mentions are 6, because pg_get_viewdef
    // writes an `AS active_company_id` alias on each scalar subquery) and then
    // fails to see one filter of three being pulled. Only the leak arm is
    // rewritten: moving the SHAPE arm to mentions too would report a healthy
    // schema as broken, which fails closed and proves nothing.
    const lost = sql.indexOf('-- A FILTER LOST');
    const shape = sql.indexOf('-- THE SHAPE CHANGED');
    if (lost < 0 || shape < lost) throw new Error('could not find the leak arm to rewrite');
    const arm = sql.slice(lost, shape)
      // The per-side arm did not exist before this hardening, so it goes too:
      // leaving a weakened copy of it in place would let the LIVE-TAIL test
      // catch this mutation and the mentions-only shape would never be pinned.
      .replace(/exists \(\n(?:.*\n)*?            where seg !~\* '[^']*'\)\n      or /, '')
      .replace(/'company_entity_id = [^']*'(,\s*'gi')/, "'active_company_id'$1");
    sql = must(sql.slice(0, lost) + arm + sql.slice(shape), m);
  }
  if (m === 'totalonly') {
    // The per-UNION-ALL-side arm removed, leaving only the counts. The live
    // tail could then lose its filter while the rolled side carried two.
    sql = must(sql.replace(/exists \(\n(?:.*\n)*?            where seg !~\* 'company_entity_id = \\\(\+\\s\*SELECT active_company_id'\)\n      or /, ''), m);
  }
  if (m === 'unionall') {
    // The split narrowed back to `UNION ALL`, which is what it was when cycle
    // 2 found that a leg attached with a BARE `UNION` hides inside the last
    // segment and reads as filtered.
    sql = must(sql.replace(/'\\m\(UNION\|EXCEPT\|INTERSECT\)\( ALL\)\?\\M'/g,
      "'\\mUNION ALL\\M'"), m);
  }
  if (m === 'atleast') {
    // The upper bound relaxed by one, so a branch added WITH a filter slips
    // past the arm written to make a rewrite come and re-read this check.
    sql = must(sql.replace("'gi')) > 3", "'gi')) > 4"), m);
  }
  return sql;
})();
//
// MUTATIONS. CHANNELS_MUTATION rewrites the slicer migration before it is
// applied, so that breaking the fix is proved to fail a check here:
//
//   CHANNELS_MUTATION=norollup   back on raw orders (the old, 8.4s definition)
//   CHANNELS_MUTATION=notail     reads the rollup table, so a new channel waits
//   CHANNELS_MUTATION=nobound    the 90-day window dropped
//   CHANNELS_MUTATION=cancelled  cancelled-only channels offered as slices
//   CHANNELS_MUTATION=rawname    the raw source_name offered, not the display name
//   CHANNELS_MUTATION=definer    security_invoker dropped, so RLS stops applying
//   CHANNELS_MUTATION=castverify the drift check reaches objects by a ::regclass
//                                cast, so a missing one raises instead of being
//                                reported
//   CHANNELS_MUTATION=countmentions the guard as it was before the hardening --
//                                mentions of active_company_id, counted against
//                                the threshold that matches them -- which
//                                passes a healthy schema and misses a pulled
//                                filter
//   CHANNELS_MUTATION=unionall   the set-operation split narrowed back to
//                                `UNION ALL`, so a bare-UNION leg hides
//   CHANNELS_MUTATION=atleast    the upper bound relaxed, so a branch added
//                                with a filter is no longer reported
//   CHANNELS_MUTATION=totalonly  the per-UNION-ALL-side arm dropped, so the live
//                                tail can lose its filter unnoticed
const CHANNELS_MUT = process.env.CHANNELS_MUTATION || '';
const CHANNELS = (() => {
  let sql = readFileSync('supabase/migrations/20261208060000_report_channels_from_orders_day.sql', 'utf8');
  // Same rule as CHANNELS_VERIFY: a needle that stops matching must throw, not
  // quietly apply nothing and let the run go green. These are pinned to exact
  // formatting in the migration, so a reformat is the realistic way they rot.
  const must = (next, name) => {
    if (next === sql) throw new Error(`CHANNELS_MUTATION=${name} matched nothing; the migration it rewrites was reformatted`);
    return next;
  };
  if (CHANNELS_MUT === 'notail') {
    // The rollup TABLE, not the reader view: same resolution, no live tail. The
    // join is what silo_orders_day_v does on its rolled branch, so the only
    // thing this mutation removes is the tail.
    sql = must(sql.replace('public.silo_orders_day_v d',
      `(select r.company_entity_id, r.day_date, r.is_cancelled,
                coalesce(m.display_name, r.source_name) as resolved_channel_name, r.source_name
           from public.silo_orders_day r
           left join public.shopify_channel_map m
             on m.company_entity_id = r.company_entity_id and m.source_name = r.source_name
          where r.company_entity_id = (select public.active_company_id())) d`), 'notail');
  }
  if (CHANNELS_MUT === 'nobound') sql = must(sql.replace(/where d\.day_date >= \(current_date - interval '90 days'\)::date/, 'where true'), 'nobound');
  if (CHANNELS_MUT === 'cancelled') sql = must(sql.replace('and d.is_cancelled = false', 'and true'), 'cancelled');
  if (CHANNELS_MUT === 'rawname') sql = must(sql.replace(/d\.resolved_channel_name as channel,\s*\n\s*d\.resolved_channel_name as label/, 'd.source_name as channel,\n       d.source_name as label'), 'rawname');
  if (CHANNELS_MUT === 'definer') sql = must(sql.replace('with (security_invoker = true)', ''), 'definer');
  if (CHANNELS_MUT && !['norollup', 'notail', 'nobound', 'cancelled', 'rawname', 'definer',
                        'castverify', 'countmentions', 'totalonly',
                        'atleast', 'unionall'].includes(CHANNELS_MUT)) {
    // A typo in a mutation name would otherwise apply NO mutation and pass
    // green, which in a CI loop reads as "that guard is untested".
    throw new Error(`unknown CHANNELS_MUTATION: ${CHANNELS_MUT}`);
  }
  if (CHANNELS_MUT === 'norollup') {
    const start = sql.indexOf('create or replace view public.silo_report_channels_v');
    sql = sql.slice(0, start) + SLICER_BEFORE.replace('public.silo_report_channels_before_v', 'public.silo_report_channels_v')
            + '\n' + sql.slice(sql.indexOf(';', start) + 1);
  }
  return sql;
})();

// Orders near the real `now()`, because this view's window is 90 days back from
// today rather than from the fixture's frozen TODAY. One of each case the
// dropdown has to get right.
const SEED = [
  [CO_A, 'recent-web',     "now() - interval '5 days'",   null],
  [CO_A, 'mapped-src',     "now() - interval '10 days'",  null],
  [CO_A, 'ancient-only',   "now() - interval '200 days'", null],
  [CO_A, 'cancelled-only', "now() - interval '7 days'",   "now() - interval '6 days'"],
  [CO_B, 'b-only-channel', "now() - interval '5 days'",   null],
];
for (const [co, source, at, cancelled] of SEED) {
  await q(`insert into shopify_orders(company_entity_id, shop_domain, order_id, source_name,
      cancelled_at, shopify_processed_at, subtotal_price, total_discounts, total_tax,
      total_shipping, total_price, line_item_count)
    values($1, 'slicer.myshopify.com', $2, $3, ${cancelled || 'null'}, ${at}, 25, 0, 0, 0, 25, 1)`,
    [co, `slicer-${co.slice(-1)}-${source}`, source]);
}
await q(`insert into shopify_channel_map values ($1, 'mapped-src', 'Mapped Channel')`, [CO_A]);
await asAdmin('select public.refresh_wow_sales_daily_mv()');

await db.exec(SLICER_BEFORE);
await db.exec(CHANNELS);
await db.exec('grant select on public.silo_report_channels_before_v to authenticated');

const channelsFor = (co, view) =>
  asUser(co, () => q(`select coalesce(json_agg(c order by c), '[]'::json) j from (
      select distinct channel c from ${view}) t`)).then((r) => r[0].j);

await test('the slicer offers exactly the channels it offered before the rollup', async () => {
  for (const co of [CO_A, CO_B]) {
    const before = await channelsFor(co, 'public.silo_report_channels_before_v');
    const after = await channelsFor(co, 'public.silo_report_channels_v');
    assert.deepEqual(after, before,
      `the channel slicer must offer the same choices for ${co}; a speed fix that changes what a person can filter by is not a speed fix`);
  }
  // And it is not vacuously equal: the seeded channels are actually there.
  const a = await channelsFor(CO_A, 'public.silo_report_channels_v');
  assert.ok(a.includes('recent-web'), 'a recent channel must be offered');
  assert.ok(a.includes('Mapped Channel'), 'a remapped channel must be offered by its display name');
  assert.ok(!a.includes('mapped-src'), 'the raw source_name must not be offered alongside its display name');
  assert.ok(!a.includes('ancient-only'), 'a channel last used 200 days ago is outside the 90-day bound');
  assert.ok(!a.includes('cancelled-only'),
    'a channel with nothing but cancelled orders offers a slice the report cannot show');
});

await test('the drift check reports the slicer as ok', async () => {
  const [row] = await q(CHANNELS_VERIFY);
  assert.match(row.report_channels_rollup_check, /^OK: report channel slicer/);
});

await test('one company never sees another company’s channels', async () => {
  const a = await channelsFor(CO_A, 'public.silo_report_channels_v');
  const b = await channelsFor(CO_B, 'public.silo_report_channels_v');
  assert.ok(!a.includes('b-only-channel'), 'company A must not see company B’s channel');
  assert.ok(b.includes('b-only-channel'), 'company B must see its own');
  assert.ok(!b.includes('recent-web'), 'company B must not see company A’s channel');
});

await test('a channel remapped in Integrations takes effect without a sync', async () => {
  // The resolution happens at READ time inside silo_orders_day_v, which is the
  // reason the rollup stores source_name raw. If this ever regressed, renaming
  // a channel would appear to do nothing until the next rebuild.
  //
  // Undone by an explicit write, NOT by begin/rollback: asUser() -- which
  // channelsFor goes through -- opens its own transaction and COMMITS, so a
  // rollback wrapped around it would commit the change and then roll back
  // nothing. Every later check in this file would then be reading a remapped
  // fixture.
  await q(`update shopify_channel_map set display_name = 'Renamed Channel'
            where company_entity_id = $1 and source_name = 'mapped-src'`, [CO_A]);
  try {
    const a = await channelsFor(CO_A, 'public.silo_report_channels_v');
    assert.ok(a.includes('Renamed Channel'), 'a remap must show up on the next read');
    assert.ok(!a.includes('Mapped Channel'), 'the old display name must be gone');
  } finally {
    await q(`update shopify_channel_map set display_name = 'Mapped Channel'
              where company_entity_id = $1 and source_name = 'mapped-src'`, [CO_A]);
  }
  const back = await channelsFor(CO_A, 'public.silo_report_channels_v');
  assert.ok(back.includes('Mapped Channel'), 'the fixture must be left as it was found');
});

await test('a brand-new channel is offered before the rollup catches up', async () => {
  // The live tail. Without it, a channel’s first order would be in the report
  // (silo_orders_day_v reads orders directly for days after the rollup) but
  // missing from the dropdown that filters it.
  // Undone by a delete, not a rollback, for the reason spelled out above.
  await q(`insert into shopify_orders(company_entity_id, shop_domain, order_id, source_name,
      cancelled_at, shopify_processed_at, subtotal_price, total_discounts, total_tax,
      total_shipping, total_price, line_item_count)
    values($1, 'slicer.myshopify.com', 'slicer-tail', 'first-order-ever', null, now(), 10, 0, 0, 0, 10, 1)`,
    [CO_A]);
  try {
    const a = await channelsFor(CO_A, 'public.silo_report_channels_v');
    assert.ok(a.includes('first-order-ever'),
      'a channel whose first order arrived after the last rebuild must still be offered');
  } finally {
    await q(`delete from shopify_orders where company_entity_id = $1 and order_id = 'slicer-tail'`, [CO_A]);
  }
  const back = await channelsFor(CO_A, 'public.silo_report_channels_v');
  assert.ok(!back.includes('first-order-ever'), 'the fixture must be left as it was found');
});

await test('the tenant boundary is silo_orders_day_v\u2019s own company filter', async () => {
  // Not this view's security_invoker, which is the obvious and wrong reading.
  // silo_orders_day_v carries no `with (security_invoker = ...)`, so the
  // PostgreSQL default of FALSE applies: it runs as its owner, RLS on the
  // rollup is bypassed through it, and its explicit active_company_id() filter
  // is what separates tenants. Asserting the default here means a future
  // PostgreSQL that flipped it, or a rewrite that dropped the filter, is
  // caught where the consequence is -- the channel names of every workspace.
  const [row] = await q(`select
      (select c.reloptions from pg_class c where c.oid = 'public.silo_orders_day_v'::regclass) opts,
      (select pg_get_viewdef('public.silo_orders_day_v'::regclass) ilike '%active_company_id%') filtered`);
  assert.equal(row.opts, null, 'silo_orders_day_v is a definer view; if that changes, re-read the boundary');
  assert.equal(row.filtered, true, 'silo_orders_day_v must keep its own company filter; it IS the boundary');
  // And the consequence, proved rather than reasoned: drop the filter and
  // company A sees company B's channel -- and the drift check says so. Put
  // back by re-creating the view from its own definition, not by a rollback:
  // channelsFor goes through asUser(), which commits.
  const [{ def }] = await q(`select pg_get_viewdef('public.silo_orders_day_v'::regclass) def`);
  try {
    await db.exec(`create or replace view public.silo_orders_day_v as
      select r.company_entity_id, r.shop_domain, r.source_name,
             coalesce(m.display_name, r.source_name) as resolved_channel_name,
             r.day_date, r.is_cancelled, r.orders, r.units, r.subtotal_price,
             r.total_discounts, r.total_tax, r.total_shipping, r.total_price, false as is_live
        from public.silo_orders_day r
        left join public.shopify_channel_map m
          on m.company_entity_id = r.company_entity_id and m.source_name = r.source_name`);
    const leaked = await channelsFor(CO_A, 'public.silo_report_channels_v');
    assert.ok(leaked.includes('b-only-channel'),
      'this test is only meaningful if dropping the filter does leak; it did not, so re-read the chain');
    const [bad] = await q(CHANNELS_VERIFY);
    assert.match(bad.report_channels_rollup_check, /has lost a company filter/,
      'the drift check must name the leak, since nothing on the page would');
  } finally {
    await db.exec(`create or replace view public.silo_orders_day_v as ${def}`);
  }
  // Asserted on the filter itself, not on the whole fragment: a slicer broken
  // some OTHER way would make that fragment report its own break here and
  // blame this test for it.
  const [{ filtered: back }] = await q(
    `select (select pg_get_viewdef('public.silo_orders_day_v'::regclass) ilike '%active_company_id%') filtered`);
  assert.equal(back, true, 'the company filter must be left as it was found');
  const a = await channelsFor(CO_A, 'public.silo_report_channels_v');
  assert.ok(!a.includes('b-only-channel'), 'and isolation must hold again');
});

await test('the drift check catches ONE of the three company filters going', async () => {
  // The fault a substring test misses. silo_orders_day_v carries the filter in
  // three places -- the rolled-through CTE, the rolled branch and the live tail
  // -- and dropping it from the ROLLED BRANCH alone puts every workspace's
  // rolled channel names in every other workspace's dropdown while two
  // mentions of active_company_id() remain in the definition. So the check
  // counts them.
  const [{ def }] = await q(`select pg_get_viewdef('public.silo_orders_day_v'::regclass) def`);
  // Neutralise the SECOND of the three comparisons -- the rolled branch -- by
  // comparing the column with itself, which is a tautology and therefore a
  // leak. The pattern is PAREN-BALANCED on purpose: a trailing `\)+` eats the
  // enclosing WHERE group's closing paren too and the view then fails to parse,
  // which would look like a test bug rather than a guard that works.
  const FILTER = /(\w+)\.company_entity_id = \(\s*SELECT active_company_id\(\) AS active_company_id\)/g;
  const hits = [...def.matchAll(FILTER)];
  assert.equal(hits.length, 3,
    'silo_orders_day_v must carry the filter in three places; re-read it and re-read the drift check');
  const second = hits[1];
  const onePulled = def.slice(0, second.index)
    + `${second[1]}.company_entity_id = ( SELECT ${second[1]}.company_entity_id)`
    + def.slice(second.index + second[0].length);
  try {
    await db.exec(`create or replace view public.silo_orders_day_v as ${onePulled}`);
    const [bad] = await q(CHANNELS_VERIFY);
    assert.match(bad.report_channels_rollup_check, /has lost a company filter/,
      'losing ONE filter of the three must be CRITICAL, not OK');
    const leaked = await channelsFor(CO_A, 'public.silo_report_channels_v');
    assert.ok(leaked.includes('b-only-channel'),
      'and it must actually leak, or this check is guarding nothing');
  } finally {
    await db.exec(`create or replace view public.silo_orders_day_v as ${def}`);
  }
  const [{ n }] = await q(`select (select count(*) from regexp_matches(
      pg_get_viewdef('public.silo_orders_day_v'::regclass),
      'company_entity_id = \\(+\\s*SELECT active_company_id', 'gi'))::int n`);
  assert.equal(n, 3, 'the three filters must be left as they were found');
});

await test('the drift check catches the LIVE TAIL losing its filter', async () => {
  // The hole the per-UNION-ALL-side arm exists for. Pull the tail's filter and
  // add a redundant one on the rolled side: the total is still 3, so a count
  // alone says OK -- but every company's tail rows land in every company's
  // dropdown. Made leakable on purpose by giving company B a tail: an order
  // placed after the last rebuild, which no rollup row covers yet.
  const [{ def }] = await q(`select pg_get_viewdef('public.silo_orders_day_v'::regclass) def`);
  const FILTER = /(\w+)\.company_entity_id = \(\s*SELECT active_company_id\(\) AS active_company_id\)/g;
  const hits = [...def.matchAll(FILTER)];
  assert.equal(hits.length, 3, 'three filters expected; re-read silo_orders_day_v and the drift check');
  const [cte, , tail] = hits;
  // Right to left, so the earlier index stays valid.
  let mutated = def.slice(0, tail.index) + `${tail[1]}.company_entity_id = ( SELECT ${tail[1]}.company_entity_id)`
    + def.slice(tail.index + tail[0].length);
  mutated = mutated.slice(0, cte.index + cte[0].length) + ` AND ${cte[0]}`
    + mutated.slice(cte.index + cte[0].length);
  await q(`insert into shopify_orders(company_entity_id, shop_domain, order_id, source_name,
      cancelled_at, shopify_processed_at, subtotal_price, total_discounts, total_tax,
      total_shipping, total_price, line_item_count)
    values($1, 'slicer.myshopify.com', 'slicer-b-tail', 'b-tail-channel', null, now(), 10, 0, 0, 0, 10, 1)`,
    [CO_B]);
  try {
    await db.exec(`create or replace view public.silo_orders_day_v as ${mutated}`);
    const [{ n: total }] = await q(`select (select count(*) from regexp_matches(
        pg_get_viewdef('public.silo_orders_day_v'::regclass),
        'company_entity_id = \\(+\\s*SELECT active_company_id', 'gi'))::int n`);
    assert.equal(total, 3, 'the point of this check is that the TOTAL still reads 3');
    const [bad] = await q(CHANNELS_VERIFY);
    assert.match(bad.report_channels_rollup_check, /has lost a company filter/,
      'a count alone cannot see this; the per-UNION-ALL-side arm must');
    const leaked = await channelsFor(CO_A, 'public.silo_report_channels_v');
    assert.ok(leaked.includes('b-tail-channel'),
      'and it must actually leak through the tail, or this check guards nothing');
  } finally {
    await db.exec(`create or replace view public.silo_orders_day_v as ${def}`);
    await q(`delete from shopify_orders where company_entity_id = $1 and order_id = 'slicer-b-tail'`, [CO_B]);
  }
  const [ok] = await q(CHANNELS_VERIFY);
  assert.match(ok.report_channels_rollup_check, /^OK: report channel slicer/, 'left as it was found');
});

await test('the drift check catches a FOURTH filter appearing, not just a third going', async () => {
  // `< 3` would pass a rewrite that adds a branch, filtered or not, and the
  // unfiltered case is the leak. `<> 3` makes any change to the shape come and
  // change the check, which is the only honest contract a text guard can offer.
  const [{ def }] = await q(`select pg_get_viewdef('public.silo_orders_day_v'::regclass) def`);
  const FILTER = /(\w+)\.company_entity_id = \(\s*SELECT active_company_id\(\) AS active_company_id\)/;
  const hit = def.match(FILTER);
  assert.ok(hit, 'a company filter must be found; re-read silo_orders_day_v and the drift check');
  try {
    await db.exec(`create or replace view public.silo_orders_day_v as `
      + def.slice(0, hit.index + hit[0].length) + ` AND ${hit[0]}` + def.slice(hit.index + hit[0].length));
    const [bad] = await q(CHANNELS_VERIFY);
    // A fourth FILTERED branch is a safe change, so this is the shape message,
    // not the leak one. Reported all the same, so a rewrite re-reads the check.
    assert.match(bad.report_channels_rollup_check, /has a new shape/);
  } finally {
    await db.exec(`create or replace view public.silo_orders_day_v as ${def}`);
  }
  const [ok] = await q(CHANNELS_VERIFY);
  assert.match(ok.report_channels_rollup_check, /^OK: report channel slicer/, 'left as it was found');
});

await test('an UNGUARDED leg attached with a bare UNION is caught, not hidden', async () => {
  // Found in cycle 2 by rewriting the view rather than by reading the check.
  // pg_get_viewdef parenthesises the two UNION ALL legs and emits
  // ") UNION SELECT ...", so a split on `UNION ALL` alone leaves the new leg
  // INSIDE the last segment -- that segment still carries the tail's filter,
  // the sides still count 2, and an unfiltered leg reads as OK. The split is on
  // UNION / EXCEPT / INTERSECT, with or without ALL, for exactly this reason.
  const [{ def }] = await q(`select pg_get_viewdef('public.silo_orders_day_v'::regclass) def`);
  const bare = `${def.replace(/;\s*$/, '')}\nUNION\n`
    + `select r9.company_entity_id, r9.shop_domain, r9.source_name,\n`
    + `       r9.source_name as resolved_channel_name, r9.day_date, r9.is_cancelled,\n`
    + `       r9.orders, r9.units, r9.subtotal_price, r9.total_discounts, r9.total_tax,\n`
    + `       r9.total_shipping, r9.total_price, false as is_live\n`
    + `  from public.silo_orders_day r9`;
  try {
    await db.exec(`create or replace view public.silo_orders_day_v as ${bare}`);
    const [bad] = await q(CHANNELS_VERIFY);
    assert.doesNotMatch(bad.report_channels_rollup_check, /^OK: report channel slicer/,
      'an unfiltered leg must never read as OK, however it is attached');
    assert.match(bad.report_channels_rollup_check, /CRITICAL/,
      'and it is a live cross-tenant leak, so it is the CRITICAL message');
    const leaked = await channelsFor(CO_A, 'public.silo_report_channels_v');
    assert.ok(leaked.includes('b-only-channel'),
      'and it must actually leak, or this check is guarding nothing');
  } finally {
    await db.exec(`create or replace view public.silo_orders_day_v as ${def}`);
  }
  const [ok] = await q(CHANNELS_VERIFY);
  assert.match(ok.report_channels_rollup_check, /^OK: report channel slicer/, 'left as it was found');
});

await test('the drift check reports a THIRD branch as a new shape, filtered or not', async () => {
  // The exactly-two-sides arm. A third branch is a definition this check has
  // never been read against: even fully filtered it may carry a join or a
  // window the per-side regexp cannot judge, so the honest answer is "come and
  // re-read this", not OK. Added here fully filtered on purpose, so what is
  // being asserted is the SHAPE message and not a leak.
  const [{ def }] = await q(`select pg_get_viewdef('public.silo_orders_day_v'::regclass) def`);
  const third = `${def.replace(/;\s*$/, '')}\nUNION ALL\n`
    + `select r3.company_entity_id, r3.shop_domain, r3.source_name,\n`
    + `       r3.source_name as resolved_channel_name, r3.day_date, r3.is_cancelled,\n`
    + `       r3.orders, r3.units, r3.subtotal_price, r3.total_discounts, r3.total_tax,\n`
    + `       r3.total_shipping, r3.total_price, false as is_live\n`
    + `  from public.silo_orders_day r3\n`
    + ` where r3.company_entity_id = ( SELECT active_company_id() AS active_company_id)\n`
    + `   and false`;
  try {
    await db.exec(`create or replace view public.silo_orders_day_v as ${third}`);
    const [bad] = await q(CHANNELS_VERIFY);
    assert.match(bad.report_channels_rollup_check, /has a new shape/,
      'three sides is a shape this check has not been read against');
    assert.doesNotMatch(bad.report_channels_rollup_check, /lost a company filter/,
      'every branch is filtered, so it must not be reported as a leak');
  } finally {
    await db.exec(`create or replace view public.silo_orders_day_v as ${def}`);
  }
  const [ok] = await q(CHANNELS_VERIFY);
  assert.match(ok.report_channels_rollup_check, /^OK: report channel slicer/, 'left as it was found');
});

await test('KNOWN LIMIT: a filter written as a direct call reads as no filter', async () => {
  // Both count arms and the per-side arm look for the scalar-subquery form
  // pg_get_viewdef renders today ("( SELECT active_company_id"). A branch
  // filtered by a DIRECT call -- company_entity_id = active_company_id() --
  // is filtered and safe, and every arm reads it as unfiltered, so the check
  // cries CRITICAL. That is the safe direction (a false alarm, never a missed
  // leak) and it is pinned here so whoever writes that form finds out why.
  const [{ def }] = await q(`select pg_get_viewdef('public.silo_orders_day_v'::regclass) def`);
  const direct = def.replace(
    /company_entity_id = \( SELECT active_company_id\(\) AS active_company_id\)/,
    'company_entity_id = active_company_id()');
  assert.notStrictEqual(direct, def, 'the scalar-subquery form must be there to rewrite');
  try {
    await db.exec(`create or replace view public.silo_orders_day_v as ${direct}`);
    const [bad] = await q(CHANNELS_VERIFY);
    assert.match(bad.report_channels_rollup_check, /CRITICAL/,
      'a form the arms do not recognise must fail loudly, not quietly pass');
  } finally {
    await db.exec(`create or replace view public.silo_orders_day_v as ${def}`);
  }
  const [ok] = await q(CHANNELS_VERIFY);
  assert.match(ok.report_channels_rollup_check, /^OK: report channel slicer/, 'left as it was found');
});

await test('KNOWN LIMIT: the CTE and the rolled branch cannot be told apart', async () => {
  // Written down rather than left to be rediscovered. Both sit on the same side
  // of the UNION ALL, so pulling the ROLLED BRANCH's filter while adding a
  // redundant one in the CTE keeps the total at 3 and both sides non-empty --
  // and this leaks while the drift check says OK. Isolating them would mean
  // splitting deparsed text on its indentation, which is not a contract. If
  // this check ever starts FAILING because the guard got sharper, delete it and
  // the paragraph in the fragment that admits the hole.
  const [{ def }] = await q(`select pg_get_viewdef('public.silo_orders_day_v'::regclass) def`);
  const FILTER = /(\w+)\.company_entity_id = \(\s*SELECT active_company_id\(\) AS active_company_id\)/g;
  const hits = [...def.matchAll(FILTER)];
  assert.equal(hits.length, 3, 'three filters expected; re-read silo_orders_day_v and the drift check');
  const [cte, rolled] = hits;
  let mutated = def.slice(0, rolled.index) + `${rolled[1]}.company_entity_id = ( SELECT ${rolled[1]}.company_entity_id)`
    + def.slice(rolled.index + rolled[0].length);
  mutated = mutated.slice(0, cte.index + cte[0].length) + ` AND ${cte[0]}`
    + mutated.slice(cte.index + cte[0].length);
  try {
    await db.exec(`create or replace view public.silo_orders_day_v as ${mutated}`);
    const [row] = await q(CHANNELS_VERIFY);
    const leaked = await channelsFor(CO_A, 'public.silo_report_channels_v');
    assert.ok(leaked.includes('b-only-channel'), 'the hole is only a hole if it leaks');
    assert.match(row.report_channels_rollup_check, /^OK: report channel slicer/,
      'this records what the guard CANNOT see; if it now says CRITICAL, the guard improved -- delete this check');
  } finally {
    await db.exec(`create or replace view public.silo_orders_day_v as ${def}`);
  }
  const [ok] = await q(CHANNELS_VERIFY);
  assert.match(ok.report_channels_rollup_check, /^OK: report channel slicer/, 'left as it was found');
});

await test('the drift check says MISSING, rather than raising, when the view is gone', async () => {
  // An object reached by a '...'::regclass cast is resolved when the statement
  // is PARSED, so a CASE branch written to report it missing never runs and the
  // whole fragment raises instead -- which in the drift check reads as a broken
  // check rather than as the name of the migration to run. No asUser() here --
  // q() is a bare db.query and runs on the open transaction without committing,
  // where asUser() opens its own and COMMITS -- so this rollback is a real one.
  await db.exec('begin');
  await db.exec('drop view public.silo_report_channels_v');
  const [row] = await q(CHANNELS_VERIFY);
  assert.match(row.report_channels_rollup_check, /^MISSING: silo_report_channels_v is gone/);
  await db.exec('rollback');
});

await test('the slicer is not reachable by anon and keeps security_invoker', async () => {
  const [row] = await q(`select
      (select 'security_invoker=true' = any (c.reloptions) from pg_class c
        where c.oid = 'public.silo_report_channels_v'::regclass) invoker,
      has_table_privilege('anon', 'public.silo_report_channels_v', 'select') anon_reads,
      has_table_privilege('authenticated', 'public.silo_report_channels_v', 'select') auth_reads`);
  // NOT because it isolates tenants -- silo_orders_day_v's own filter does
  // that, and the definer mutation proves dropping this leaks nothing. It is
  // asserted because the frozen verify base asserts it, and because it is what
  // would carry RLS if that view were ever made invoker.
  assert.equal(row.invoker, true,
    'silo_report_channels_v must stay security_invoker; the frozen verify base asserts it too');
  assert.equal(row.anon_reads, false);
  assert.equal(row.auth_reads, true);
});

await test('applying the slicer migration twice changes nothing', async () => {
  const fingerprint = async () => (await asUser(CO_A, () =>
    q(`select md5(string_agg(channel || '|' || label, ',' order by channel)) m
         from public.silo_report_channels_v`)))[0].m;
  const first = await fingerprint();
  await db.exec(CHANNELS);
  assert.equal(await fingerprint(), first, 'the migration must be idempotent');
});


await test('the drift check names the break when the slicer goes back on raw orders', async () => {
  // The mutation that matters: putting the old definition back leaves every
  // answer correct and only the speed wrong, so nothing else in this suite --
  // or on the page -- would notice until it started timing out again.
  await db.exec('begin');
  await db.exec(SLICER_BEFORE.replace('public.silo_report_channels_before_v', 'public.silo_report_channels_v'));
  const [row] = await q(CHANNELS_VERIFY);
  assert.match(row.report_channels_rollup_check, /is not reading silo_orders_day_v/);
  await db.exec('rollback');
});

await test('the drift check names the break when the slicer drops the live tail', async () => {
  // The quiet one. Reading the rollup TABLE instead of silo_orders_day_v is
  // fast and returns the right answer for every channel that existed at the
  // last rebuild, so the only symptom is a channel whose first ever order is
  // missing from the dropdown that filters it.
  await db.exec('begin');
  await db.exec(`create or replace view public.silo_report_channels_v with (security_invoker = true) as
    select r.company_entity_id,
           coalesce(m.display_name, r.source_name) as channel,
           coalesce(m.display_name, r.source_name) as label
      from public.silo_orders_day r
      left join public.shopify_channel_map m
        on m.company_entity_id = r.company_entity_id and m.source_name = r.source_name
     where r.day_date >= (current_date - interval '90 days')::date
       and r.is_cancelled = false
       and coalesce(m.display_name, r.source_name) is not null
     group by 1, 2`);
  const [row] = await q(CHANNELS_VERIFY);
  assert.match(row.report_channels_rollup_check, /silently loses the live tail/);
  await db.exec('rollback');
});

await test('the drift check names the break when the slicer loses security_invoker', async () => {
  await db.exec('begin');
  await db.exec('alter view public.silo_report_channels_v set (security_invoker = false)');
  const [row] = await q(CHANNELS_VERIFY);
  assert.match(row.report_channels_rollup_check, /silo_report_channels_v is not security_invoker/);
  await db.exec('rollback');
});



// ---------------------------------------------------------------------------
// 20261222001500: the rebuilds are incremental, and still equal a full rebuild.
// ---------------------------------------------------------------------------

// Every rollup row, as one string, so "the incremental run and the full rebuild
// agree" is one comparison rather than a per-column assertion that can drift.
const rollupPrint = async () => (await q(`select
  (select md5(coalesce(string_agg(x, '|' order by x), '')) from (
     select company_entity_id::text || coalesce(location_tag,'~') || day_date::text || total_net_sales
            || total_quantity_sold || sku_rows as x from silo_sales_day) a) as sales,
  (select md5(coalesce(string_agg(x, '|' order by x), '')) from (
     select company_entity_id::text || shop_domain || coalesce(source_name,'~') || day_date::text
            || is_cancelled || orders || coalesce(units,0) || total_price as x
       from silo_orders_day) b) as orders,
  (select md5(coalesce(string_agg(x, '|' order by x), '')) from (
     select company_entity_id::text || day_date::text || coalesce(location_tag,'~') || product_title
            || units_sold || orders || net_sales as x from silo_product_day) c) as product`))[0];

await test('applying the incremental migration twice changes nothing, and schedules the full rebuild', async () => {
  await db.exec(INCREMENTAL);
  const [{ n }] = await q(`select count(*)::int n from silo_cron_jobs where job_key = 'silo_rollups_full_rebuild'`);
  assert.equal(n, 1, 'the weekly full rebuild is what catches a deleted day; it must be scheduled');
  const [{ c }] = await q(`select count(*)::int c from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'public' and p.proname = 'refresh_silo_daily_rollups'`);
  assert.equal(c, 1, 'exactly one signature: verify_v2_schema.sql probes the zero-argument one by name');
});

await test('an incremental run leaves the rollups exactly where a full rebuild would', async () => {
  await asAdmin('select public.rebuild_silo_rollups_full()');
  const full = await rollupPrint();

  // A day nobody has rolled up yet, in both sources.
  const day = '2026-03-20';
  await asAdmin(`insert into sales_by_day(company_entity_id, location_tag, day_date, source,
      total_quantity_sold, total_orders, total_gross_sales, total_discounts, total_refunds,
      total_net_sales, total_sales, taxes, shipping, product_name, sku, product_type)
    values($1, 'online', $2, 'shopify_api', 5, 1, 90, 0, 0, 90, 90, 0, 0, 'Incremental tee', 'sku-inc', 'tee')`, [CO_A, day]);
  await order(CO_A, ONLINE, 'web', day, 9, { units: 3, subtotal: 70 });
  await db.exec('refresh materialized view sales_by_product_title_daily_mv');

  await asAdmin('select public.refresh_silo_daily_rollups()');
  await asAdmin('select public.refresh_silo_product_day()');
  const incremental = await rollupPrint();
  assert.notEqual(incremental.sales, full.sales, 'the new day must actually have been folded in');

  await asAdmin('select public.rebuild_silo_rollups_full()');
  const rebuilt = await rollupPrint();
  assert.deepEqual(incremental, rebuilt,
    'an incremental run must leave byte-identical rollups to a rebuild from scratch');
});

// What the sync does when a day is fetched again after its location was mapped:
// shopify_commit_sales_day_rebuild() deletes the shop's rows for the day and
// writes them back under the new tag. Nothing is left under the old one.
const moveDay = async (dayDate, from, to) => asAdmin(`with gone as (
    delete from sales_by_day where company_entity_id = $1 and day_date = $2 and location_tag = $3 returning *)
  insert into sales_by_day(company_entity_id, location_tag, day_date, source, product_name, sku, product_type,
      total_quantity_sold, total_orders, total_gross_sales, total_discounts, total_refunds,
      total_net_sales, total_sales, taxes, shipping, shop_domain, synced_at)
    select company_entity_id, $4, day_date, source, product_name, sku, product_type,
      total_quantity_sold, total_orders, total_gross_sales, total_discounts, total_refunds,
      total_net_sales, total_sales, taxes, shipping, shop_domain, now() from gone`, [CO_A, dayDate, from, to]);
const dayNet = async (dayDate) => (await q(`select
    (select sum(total_net_sales) from silo_sales_day where company_entity_id = $1 and day_date = $2)::numeric as rolled,
    (select sum(total_net_sales) from sales_by_day_verification_v where company_entity_id = $1 and day_date = $2)::numeric as source,
    (select string_agg(coalesce(location_tag, '~'), ',' order by location_tag) from silo_sales_day
      where company_entity_id = $1 and day_date = $2) as tags`, [CO_A, dayDate]))[0];

await test('a day whose sales moved to another location is counted once', async () => {
  await db.exec(`update sales_by_day set synced_at = now() - interval '12 hours'`);
  await asAdmin('select public.rebuild_silo_rollups_full()');
  const moved = day(20);
  const before = await dayNet(moved);
  assert.equal(before.tags, 'online,tempe', 'the fixture day must have a second location that does not move');
  const otherCompany = await q(`select * from silo_sales_day where company_entity_id = $1 order by day_date`, [CO_B]);

  await moveDay(moved, 'tempe', 'tempe_marketplace');
  await db.exec('refresh materialized view sales_by_product_title_daily_mv');
  await asAdmin('select public.refresh_silo_daily_rollups()');
  await asAdmin('select public.refresh_silo_product_day()');

  const after = await dayNet(moved);
  assert.equal(after.tags, 'online,tempe_marketplace', 'the old location must leave the rollup with its sales');
  assert.equal(after.rolled, after.source, 'the day is counted under both names');
  assert.equal(after.rolled, before.rolled, "moving a day between locations must not change the company's total");
  assert.deepEqual(await q(`select * from silo_sales_day where company_entity_id = $1 order by day_date`, [CO_B]),
    otherCompany, "another company's rows must not move");

  const incremental = await rollupPrint();
  await asAdmin('select public.rebuild_silo_rollups_full()');
  assert.deepEqual(incremental, await rollupPrint(), 'all three rollups must equal a rebuild from scratch');
});

await test('a location that keeps a few old rows is rebuilt beside the new one', async () => {
  // Refund rows are exempt from the day swap, so the old tag can survive with
  // only those. Its rollup row must shrink to them, not keep the whole day.
  const moved = day(21);
  await db.exec(`update sales_by_day set synced_at = now() - interval '12 hours'`);
  await asAdmin(`insert into sales_by_day(company_entity_id, location_tag, day_date, source, total_quantity_sold,
      total_orders, total_gross_sales, total_discounts, total_refunds, total_net_sales, total_sales, taxes, shipping,
      synced_at) values($1, 'tempe_marketplace', $2, 'shopify_api', -1, 0, 0, 0, 7, -7, -7, 0, 0, now() - interval '12 hours')`,
    [CO_A, moved]);
  await asAdmin('select public.rebuild_silo_rollups_full()');
  await moveDay(moved, 'online', 'online_store');
  await asAdmin(`insert into sales_by_day(company_entity_id, location_tag, day_date, source, total_quantity_sold,
      total_orders, total_gross_sales, total_discounts, total_refunds, total_net_sales, total_sales, taxes, shipping,
      synced_at) values($1, 'online', $2, 'shopify_api', -1, 0, 0, 0, 5, -5, -5, 0, 0, now() - interval '12 hours')`,
    [CO_A, moved]);
  await asAdmin('select public.refresh_silo_daily_rollups()');
  const [{ net }] = await q(`select total_net_sales::numeric net from silo_sales_day
    where company_entity_id = $1 and day_date = $2 and location_tag = 'online'`, [CO_A, moved]);
  assert.equal(Number(net), -5, 'the old location must hold only what its source still holds');
  const after = await dayNet(moved);
  assert.equal(after.rolled, after.source);
});

await test('days already counted twice are repaired by the first sync after the migration', async () => {
  // Production's state: the old function ran, the day moved, both rows stayed,
  // and the day then left the six-hour window, so no later run would touch it.
  const moved = day(22);
  await db.exec(`update sales_by_day set synced_at = now() - interval '12 hours'`);
  await db.exec(INCREMENTAL_BASE);
  await asAdmin('select public.rebuild_silo_rollups_full()');
  await moveDay(moved, 'tempe', 'tempe_marketplace');
  await asAdmin('select public.refresh_silo_daily_rollups()');
  const doubled = await dayNet(moved);
  assert.equal(doubled.tags, 'online,tempe,tempe_marketplace', 'the old function must reproduce the fault, or this proves nothing');
  assert.notEqual(doubled.rolled, doubled.source);
  await db.exec(`update sales_by_day set synced_at = now() - interval '12 hours'`);

  await db.exec(WHOLE_DAYS_APPLIED);
  await asAdmin('select public.refresh_silo_daily_rollups()');
  const repaired = await dayNet(moved);
  assert.equal(repaired.tags, 'online,tempe_marketplace');
  assert.equal(repaired.rolled, repaired.source, 'a day doubled before the migration must be repaired by the next sync');

  // And applying it again is harmless, which is what apply_all_post_merge does.
  const settled = await rollupPrint();
  await db.exec(WHOLE_DAYS_APPLIED);
  await asAdmin('select public.refresh_silo_daily_rollups()');
  assert.deepEqual(await rollupPrint(), settled);
  // INCREMENTAL_BASE above is unmutated; put back what every later test judges.
  await db.exec(INCREMENTAL);
});

await test('the drift check reports whole-day rebuilds as ok, and names the break', async () => {
  assert.equal((await q(WHOLE_DAYS_VERIFY))[0].status, 'ok');
  await db.exec('begin');
  await db.exec(INCREMENTAL_BASE);
  assert.match((await q(WHOLE_DAYS_VERIFY))[0].status, /^BROKEN/);
  await db.exec('rollback');
});

await test('an untouched day is not rebuilt, which is the whole point', async () => {
  // Every fixture row was stamped seconds ago, so without this they all fall
  // inside the overlap window and nothing here would be "untouched".
  // Older than the six-hour overlap window, or nothing here is "untouched".
  await db.exec(`update sales_by_day set synced_at = now() - interval '12 hours';
                 update shopify_orders set synced_at = now() - interval '12 hours';`);
  await asAdmin('select public.rebuild_silo_rollups_full()');

  // Vandalise a day whose source has not moved. An incremental run must leave it
  // alone; only the full rebuild repairs it. This is the one assertion that
  // proves work is actually being SKIPPED rather than merely repeated correctly.
  const [{ day_date: quiet }] = await q(`select day_date from silo_sales_day
    where company_entity_id = $1 order by day_date limit 1`, [CO_A]);
  await asAdmin(`update silo_sales_day set total_net_sales = -1
    where company_entity_id = $1 and day_date = $2`, [CO_A, quiet]);

  await asAdmin('select public.refresh_silo_daily_rollups()');
  const [{ net }] = await q(`select min(total_net_sales) net from silo_sales_day
    where company_entity_id = $1 and day_date = $2`, [CO_A, quiet]);
  assert.equal(Number(net), -1, 'an incremental run must not re-read a day whose source has not moved');

  await asAdmin('select public.rebuild_silo_rollups_full()');
  const [{ net: fixed }] = await q(`select min(total_net_sales) net from silo_sales_day
    where company_entity_id = $1 and day_date = $2`, [CO_A, quiet]);
  assert.notEqual(Number(fixed), -1, 'the weekly full rebuild must repair what the increment cannot see');
});

await test('a truncated rollup is rebuilt in full, whatever the watermark says', async () => {
  await db.exec('truncate silo_sales_day');
  await asAdmin('select public.refresh_silo_daily_rollups()');
  const [{ n }] = await q('select count(*)::int n from silo_sales_day');
  assert.ok(n > 1, `an empty rollup is never built, however recent the watermark: found ${n} rows`);
});

await test('a row committed while a run was reading is still folded in', async () => {
  await asAdmin('select public.rebuild_silo_rollups_full()');
  const day = '2026-03-21';
  // synced_at BEFORE the watermark the rebuild just wrote: this is what a
  // transaction that started before the run and committed after it looks like.
  await asAdmin(`insert into sales_by_day(company_entity_id, location_tag, day_date, source,
      total_quantity_sold, total_orders, total_gross_sales, total_discounts, total_refunds,
      total_net_sales, total_sales, taxes, shipping, synced_at)
    values($1, 'online', $2, 'shopify_api', 2, 1, 40, 0, 0, 40, 40, 0, 0, now() - interval '5 minutes')`,
    [CO_A, day]);
  await asAdmin('select public.refresh_silo_daily_rollups()');
  const [{ n }] = await q(`select count(*)::int n from silo_sales_day where day_date = $1`, [day]);
  assert.equal(n, 1, 'the overlap window is what stops a late commit being skipped for ever');
});

await test('the order-lines aggregate is bounded by the orders being rebuilt', async () => {
  const [{ def }] = await q(`select pg_get_functiondef(p.oid) def from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'refresh_silo_daily_rollups'`);
  assert.match(def, /lines as materialized \([\s\S]*?exists \(select 1 from scoped s/,
    'unbounded, this aggregates every order line in the database on every sync');
});


await test('one company\'s rollup being cleared rebuilds THAT company, not nothing', async () => {
  await asAdmin('select public.rebuild_silo_rollups_full()');
  await db.exec(`update sales_by_day set synced_at = now() - interval '12 hours';
                 update shopify_orders set synced_at = now() - interval '12 hours';`);
  await asAdmin('select public.rebuild_silo_rollups_full()');
  // The repair a person actually performs in a multi-tenant database.
  await asAdmin(`delete from silo_sales_day where company_entity_id = $1`, [CO_B]);

  await asAdmin('select public.refresh_silo_daily_rollups()');
  const [{ n }] = await q(`select count(*)::int n from silo_sales_day where company_entity_id = $1`, [CO_B]);
  assert.ok(n > 0, 'a company with no rollup rows has never been built, whatever the watermark says');
  const [{ a }] = await q(`select count(*)::int a from silo_sales_day where company_entity_id = $1`, [CO_A]);
  assert.ok(a > 0, "and company A's rows must survive the repair");
});

await test('a retitled SKU forces the full product copy, not a day-scoped one', async () => {
  await asAdmin('select public.rebuild_silo_rollups_full()');
  await db.exec(`update sales_by_day set synced_at = now() - interval '12 hours'`);
  await asAdmin('select public.refresh_silo_product_day()');
  // Nothing has moved: an incremental run must leave a vandalised old day.
  const [{ day_date: quiet }] = await q(`select day_date from silo_product_day
    where company_entity_id = $1 order by day_date limit 1`, [CO_A]);
  await asAdmin(`update silo_product_day set units_sold = -1
    where company_entity_id = $1 and day_date = $2`, [CO_A, quiet]);
  await asAdmin('select public.refresh_silo_product_day()');
  const [{ u }] = await q(`select min(units_sold)::int u from silo_product_day
    where company_entity_id = $1 and day_date = $2`, [CO_A, quiet]);
  assert.equal(u, -1, 'with nothing moved, the copy must be day-scoped');

  // A canonical title moving rewrites the matview for ALL of that product's
  // history, so the copy has to be full or old days keep the old title.
  await asAdmin(`insert into products_master(company_entity_id, sku, product_title, updated_at)
    values($1, 'sku-1', 'Renamed tee', now())`, [CO_A]);
  await asAdmin('select public.refresh_silo_product_day()');
  const [{ u: fixed }] = await q(`select min(units_sold)::int u from silo_product_day
    where company_entity_id = $1 and day_date = $2`, [CO_A, quiet]);
  assert.notEqual(fixed, -1, 'a title source that moved must force the whole copy');
});

await test('the orders read is driven FROM the touched days, not filtered after them', async () => {
  const [{ def }] = await q(`select pg_get_functiondef(p.oid) def from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'refresh_silo_daily_rollups'`);
  assert.match(def, /from _silo_touched_orders d\s+join tz t/,
    'the touched days must DRIVE the orders read; a materialized CTE above the filter is an optimisation fence, and every run then spools all 1.1M orders');
  assert.doesNotMatch(def, /dated as materialized/,
    'the fenced shape is the one that made this read the whole table anyway');
});

await test('service_role can run the repair the docs tell people to run', async () => {
  const [{ ok }] = await q(`select has_function_privilege('service_role',
    'public.rebuild_silo_rollups_full()', 'EXECUTE') ok`);
  assert.equal(ok, true, '"run it by hand after a backfill" is an rpc call; without this it is permission denied');
});


await test('a title source merely restamped does NOT force the full copy', async () => {
  // The catalog stage of every sync upserts every products_master row with
  // `now`. A guard that reads those timestamps is true on every run, so the
  // copy would never be incremental -- measured on production 2026-12-22:
  // 10,081 of 30,081 rows restamped in six hours with no title changed.
  await asAdmin('select public.rebuild_silo_rollups_full()');
  await db.exec(`update sales_by_day set synced_at = now() - interval '12 hours'`);
  await asAdmin('select public.refresh_silo_product_day()');
  const [{ day_date: quiet }] = await q(`select day_date from silo_product_day
    where company_entity_id = $1 order by day_date limit 1`, [CO_A]);
  await asAdmin(`update silo_product_day set units_sold = -1
    where company_entity_id = $1 and day_date = $2`, [CO_A, quiet]);

  // Same titles, new timestamps: what a catalog sync does.
  await asAdmin(`update products_master set updated_at = now()`);
  await asAdmin(`update shopify_product_skus set last_seen_at = now()`);
  await asAdmin('select public.refresh_silo_product_day()');

  const [{ u }] = await q(`select min(units_sold)::int u from silo_product_day
    where company_entity_id = $1 and day_date = $2`, [CO_A, quiet]);
  assert.equal(u, -1, 'a restamped title source is not a changed title; the copy must stay day-scoped');
});


await test('the weekly rebuild takes the lock before it clears the watermarks', async () => {
  // Lock ORDER, not just presence. The weekly rebuild deletes the watermark
  // rows (row locks) and then calls a refresh, which waits for the advisory
  // lock; an incremental run holds the advisory lock and then upserts its
  // watermark row, which waits for those row locks. Opposite orders deadlock,
  // and the run PostgreSQL aborts may be the weekly repair -- the only thing
  // that rebuilds a day whose source rows were all deleted.
  //
  // This harness is a single connection, so the deadlock itself cannot be
  // reproduced here. What is checked is the invariant that prevents it: in the
  // DEPLOYED function body, the lock is taken before the delete.
  const [{ def }] = await q(`select pg_get_functiondef(
    to_regprocedure('public.rebuild_silo_rollups_full()')) as def`);
  const lock = def.indexOf('pg_advisory_xact_lock');
  const del = def.indexOf('delete from public.silo_rollup_watermark');
  assert.ok(lock >= 0, 'the weekly rebuild must take the rebuild lock at all');
  assert.ok(del >= 0, 'the weekly rebuild must still clear the watermarks');
  assert.ok(lock < del, 'the lock must come FIRST, or the two paths lock in opposite orders');
});

console.log(`\n${passed} checks passed`);
