// scripts/tests/product-cost-cache-database.test.mjs
//
// 20261208120000 on real PostgreSQL (PGlite), applied after 20261206050000 and
// 20261207183000 -- the chain that defines the cost of record today -- and then
// applied TWICE the way apply_all_post_merge.sql re-runs every file. All three
// migration files run VERBATIM.
//
// Why a database test: this migration makes the Margin page read a STORED copy
// of an answer it used to derive. Every way that can be wrong is a SQL
// decision, and every one of them puts a confident wrong cost on the page or in
// Ask SILO: a cached row served after its inputs moved, a rebuild that writes
// another tenant's rows, a reader that can write the cache, a view that serves
// the cached and the live arm at once, or a pick a person just made that the
// cache does not know about.
//
// What this proves:
//   A  the cached rows ARE v_product_cost_live's rows -- every column, every
//      SKU -- and v_product_cost serves them while the cache is current
//   B  a write to ANY of the seven sources the cost of record is a function of
//      marks the cache stale, and the view then answers from the live
//      derivation, so the new answer is served immediately
//   C  the staleness triggers are FOR EACH STATEMENT, because a catalog sync
//      writes tens of thousands of rows and must not pay per row
//   D  a person's pick marks the cache stale like any other source, and the
//      live arm serves the cost they chose on their very next read
//   E  one company's rebuild never reads, writes or deletes another's rows,
//      and the reader's door takes no company argument
//   F  authenticated cannot write either table and cannot call either
//      company-named writer; anon holds nothing
//   G  exactly one arm of v_product_cost can match, so no row is served twice
//      and none is dropped -- including for a connection with no active
//      company, which still gets the live answer for every company
//   H  the warm-all door builds every company that has anything to cost, and
//      forces the rebuild rather than trusting the flag
//   I  the cache's columns are the live view's columns, in order and type, so
//      `insert ... select v.*` cannot silently drift
//   J  the file is idempotent and defines its nightly job after the
//      ticket-price refresh it depends on
//
// Mutations (CI runs each and requires the suite to FAIL):
//   PRODUCT_COST_CACHE_MUTATION=nostaleflag     a source write leaves the cache current
//   PRODUCT_COST_CACHE_MUTATION=fewersources    product_price_ref and company_settings stop marking it stale
//   PRODUCT_COST_CACHE_MUTATION=rowlevelstale   the staleness triggers fire per row
//   PRODUCT_COST_CACHE_MUTATION=writeunscoped   a rebuild writes every company's rows
//   PRODUCT_COST_CACHE_MUTATION=deleteunscoped  a rebuild deletes every company's rows
//   PRODUCT_COST_CACHE_MUTATION=forceignored    a forced rebuild trusts the flag anyway
//   PRODUCT_COST_CACHE_MUTATION=stalenotcleared a rebuild leaves the cache marked stale
//   PRODUCT_COST_CACHE_MUTATION=decisionnotasource a pick leaves the cache current
//   PRODUCT_COST_CACHE_MUTATION=nostaterow      a company starts without a state row to lock
//   PRODUCT_COST_CACHE_MUTATION=noseedtrigger   a NEW company starts without one
//   PRODUCT_COST_CACHE_MUTATION=nolockorder     the trigger and the sweep lock in different orders
//   PRODUCT_COST_CACHE_MUTATION=warmneverraises a sweep that builds nothing reports success
//   PRODUCT_COST_CACHE_MUTATION=nullcompanyopen a caller with no active company reads every tenant
//   PRODUCT_COST_CACHE_MUTATION=catalogvisible  the cache tables are offered to Ask SILO
//   PRODUCT_COST_CACHE_MUTATION=markonlywhenfresh  an already-stale cache takes no lock
//   PRODUCT_COST_CACHE_MUTATION=noforupdate     a rebuild reads the sources before taking the row
//   PRODUCT_COST_CACHE_MUTATION=viewnogrants    the recreated view is left with no grant of its own
//   PRODUCT_COST_CACHE_MUTATION=viewanonreads   anon is granted the cost of record
//   PRODUCT_COST_CACHE_MUTATION=warmraises      a failing company discards what the sweep built
//   PRODUCT_COST_CACHE_MUTATION=warmnarrow      a workspace costed only in SILO is never warmed
//   PRODUCT_COST_CACHE_MUTATION=livecrosstenant the live arm is not scoped to the reader's company
//   PRODUCT_COST_CACHE_MUTATION=cacheunscoped   the cached arm is not scoped to the reader's company
//   PRODUCT_COST_CACHE_MUTATION=liveunguarded   the live arm runs even when the cache is current
//   PRODUCT_COST_CACHE_MUTATION=readerwrites    authenticated is granted the company-named writer
//   PRODUCT_COST_CACHE_MUTATION=cachewritable   authenticated is granted writes on the cache
//   PRODUCT_COST_CACHE_MUTATION=warmonecompany  the warm-all door builds only the first company
//   PRODUCT_COST_CACHE_MUTATION=cronbeforeprice the nightly rebuild runs before the ticket price

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.PRODUCT_COST_CACHE_MUTATION || '';
const MUTATIONS = {
  nostaleflag: [
    `  update public.product_cost_cache_state
     set stale       = true,
         stale_since = coalesce(stale_since, now())
   where company_entity_id in (
     select s.company_entity_id from public.product_cost_cache_state s
      order by s.company_entity_id
        for update);
  return null;`,
    `  return null;`,
  ],
  fewersources: [
    `    'po_lines', 'po_costing_lines', 'shopify_product_skus', 'products_master',
    'product_price_ref', 'company_settings'`,
    `    'po_lines', 'po_costing_lines', 'shopify_product_skus', 'products_master'`,
  ],
  rowlevelstale: [
    `      'create trigger %I after insert or update or delete or truncate on public.%I'
      ' for each statement execute function public.product_cost_cache_mark_stale()',`,
    `      'create trigger %I after insert or update or delete on public.%I'
      ' for each row execute function public.product_cost_cache_mark_stale()',`,
  ],
  writeunscoped: [
    `   where v.company_entity_id = p_company;`,
    `   where v.company_entity_id is not null
  on conflict (company_entity_id, sku) do nothing;`,
  ],
  deleteunscoped: [
    `  delete from public.product_cost_cache c where c.company_entity_id = p_company;`,
    `  delete from public.product_cost_cache c where c.company_entity_id is not null;`,
  ],
  forceignored: [
    `  if not p_force and v_stale is not null and v_stale = false then`,
    `  if v_stale is not null and v_stale = false then`,
  ],
  stalenotcleared: [
    `                  stale       = false,
                  stale_since = null;`,
    `                  stale       = true,
                  stale_since = now();`,
  ],
  decisionnotasource: [
    `'product_price_ref', 'company_settings', 'product_cost_decisions'`,
    `'product_price_ref', 'company_settings'`,
  ],
  nostaterow: [
    `insert into public.product_cost_cache_state (company_entity_id, row_count, stale, stale_since)
select e.id, 0, true, now() from public.entities e
on conflict (company_entity_id) do nothing;

create or replace function public.product_cost_cache_state_seed()`,
    `create or replace function public.product_cost_cache_state_seed()`,
  ],
  noseedtrigger: [
    `create trigger trg_entities_product_cost_state
  after insert on public.entities
  for each statement execute function public.product_cost_cache_state_seed();`,
    `-- no seed trigger`,
  ],
  nolockorder: [
    `   where company_entity_id in (
     select s.company_entity_id from public.product_cost_cache_state s
      order by s.company_entity_id
        for update);`,
    `;`,
  ],
  warmneverraises: [
    `  if v_failed > 0 and v_built = 0 then
    raise exception 'product_cost_cache_warm_all: every company failed (% of them); see the server log for each',
      v_failed using errcode = 'data_exception';
  elsif v_failed > 0 then`,
    `  if v_failed > 0 then`,
  ],
  nullcompanyopen: [
    `   and v.company_entity_id = (select public.active_company_id());`,
    `   and (v.company_entity_id = (select public.active_company_id())
        or (select public.active_company_id()) is null);`,
  ],
  catalogvisible: [
    `update public.silo_chat_schema_catalog
   set is_hidden = true
 where relname in ('product_cost_cache', 'product_cost_cache_state');`,
    `-- left visible`,
  ],
  markonlywhenfresh: [
    `         stale_since = coalesce(stale_since, now())
   where company_entity_id in (`,
    `         stale_since = coalesce(stale_since, now())
   where stale = false and company_entity_id in (`,
  ],
  noforupdate: [
    `   where s.company_entity_id = p_company
     for update;`,
    `   where s.company_entity_id = p_company;`,
  ],
  viewnogrants: [
    `revoke all on public.v_product_cost from public, anon;
grant select on public.v_product_cost to authenticated, service_role;`,
    `-- no grants`,
  ],
  viewanonreads: [
    `grant select on public.v_product_cost to authenticated, service_role;`,
    `grant select on public.v_product_cost to authenticated, service_role, anon;`,
  ],
  warmraises: [
    `    raise warning 'product_cost_cache_warm_all: % companies built, % failed (see the server log for each)',
      v_built, v_failed;`,
    `    raise exception 'product_cost_cache_warm_all: % companies built, % failed',
      v_built, v_failed using errcode = 'data_exception';`,
  ],
  warmnarrow: [
    `        or exists (select 1 from public.products_master pm
                    where pm.company_entity_id = e.id and pm.unit_cost is not null and pm.unit_cost > 0)
        or exists (select 1 from public.product_cost_decisions d where d.company_entity_id = e.id)`,
    ``,
  ],
  livecrosstenant: [
    `   and v.company_entity_id = (select public.active_company_id());`,
    `;`,
  ],
  cacheunscoped: [
    `select c.* from public.product_cost_cache c
 where c.company_entity_id = (select public.active_company_id())
   and exists (select 1 from public.product_cost_cache_state s`,
    `select c.* from public.product_cost_cache c
 where exists (select 1 from public.product_cost_cache_state s`,
  ],
  liveunguarded: [
    ` where not exists (select 1 from public.product_cost_cache_state s
                    where s.company_entity_id = (select public.active_company_id())
                      and s.stale = false)`,
    ` where true`,
  ],
  readerwrites: [
    `grant execute on function public.product_cost_cache_write(uuid, boolean) to service_role;`,
    `grant execute on function public.product_cost_cache_write(uuid, boolean) to service_role, authenticated;`,
  ],
  cachewritable: [
    `grant select on public.product_cost_cache to authenticated;`,
    `grant select, insert, update, delete on public.product_cost_cache to authenticated;`,
  ],
  warmonecompany: [
    `     order by 1
  loop`,
    `     order by 1 limit 1
  loop`,
  ],
  cronbeforeprice: [
    `  '50 9 * * *',`,
    `  '30 9 * * *',`,
  ],
};
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }

const db = new PGlite();
const CO = '11111111-1111-1111-1111-111111111111';
const CO_B = '22222222-2222-2222-2222-222222222222';
// Costed only in the SILO catalogue: no PO, no Shopify cost, no sale, so the
// only thing that makes it a company with a cost of record is products_master.
const CO_C = '33333333-3333-3333-3333-333333333333';
const UID = '99999999-9999-4999-8999-999999999999';

const fail = [];
const pass = [];
const t = async (name, fn) => {
  try { await fn(); pass.push(name); }
  catch (e) { fail.push(`${name}: ${e.message}`); }
};
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const all = async (sql, params = []) => (await db.query(sql, params)).rows;

// ---------------------------------------------------------------------------
// The tables the three migrations build on, and the gate functions they call --
// the same fixture scripts/tests/cost-above-price-database.test.mjs uses, plus
// service_role, which this migration grants its two company-named writers to.
// ---------------------------------------------------------------------------
await db.exec(`
create schema if not exists auth;
create table auth.users (id uuid primary key);
insert into auth.users (id) values ('${UID}');

create table public.entities (id uuid primary key, title text);
insert into public.entities (id, title) values ('${CO}', 'Co A'), ('${CO_B}', 'Co B');

create table public.company_settings (
  company_entity_id uuid primary key references public.entities(id)
);
insert into public.company_settings (company_entity_id) values ('${CO}'), ('${CO_B}');

create table public.products_master (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null,
  sku text, product_title text, unit_cost numeric,
  unique (company_entity_id, sku)
);

create table public.po_headers (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null, po_name text, order_date date
);
create table public.po_lines (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null, po_header_id uuid references public.po_headers(id),
  sku_snapshot text, unit_cost numeric, qty numeric,
  created_at timestamptz not null default now()
);
create table public.po_costing_lines (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null, po_line_id uuid references public.po_lines(id),
  fob_unit numeric, landed_unit numeric,
  freight_alloc numeric, duty_alloc numeric, misc_alloc numeric
);
create table public.shopify_product_skus (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null, shop_domain text, shopify_product_id text,
  shopify_variant_id text, sku text, last_seen_at timestamptz,
  unique (company_entity_id, shop_domain, shopify_variant_id)
);
create table public.sales_by_day (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null, day_date date, sku text, shop_domain text,
  total_quantity_sold numeric, total_gross_sales numeric, total_net_sales numeric
);

create or replace function public.active_company_id() returns uuid
language sql stable as $$ select nullif(current_setting('silo.co', true), '')::uuid $$;

create or replace function public.po_costing_can_write() returns boolean
language sql stable as $$ select coalesce(current_setting('silo.canwrite', true), 'on') = 'on' $$;

create or replace function auth.uid() returns uuid
language sql stable as $$ select '${UID}'::uuid $$;

create or replace function public.attach_stamp_company_entity_id_triggers() returns void
language sql as $$ select $$;
create or replace function public.refresh_chat_schema_catalog() returns void
language sql as $$ select $$;

-- pg_cron is not installed here; the real helper writes the manifest row and
-- schedules the job, and the migration calls it exactly once.
-- The real one upserts its manifest row and cron.schedule replaces a job of
-- the same name, so this stub is idempotent for the same reason.
create table public.silo_cron_jobs_calls (job_key text primary key, schedule text, command text);
create or replace function public.silo_cron_define(
  p_job_key text, p_purpose text, p_schedule text, p_command text, p_overdue_minutes integer)
returns void language sql as $$
  insert into public.silo_cron_jobs_calls (job_key, schedule, command)
  values (p_job_key, p_schedule, p_command)
  on conflict (job_key) do update set schedule = excluded.schedule, command = excluded.command;
$$;

create role authenticated;
create role anon;
create role service_role;
`);

// The verify fragment reads the cron manifest by name, and the real
// silo_cron_define (20261205020000) upserts a row there, so the stub has to as
// well -- otherwise the fragment's last branch would be the only one never
// exercised here.
await db.exec(`
create table public.silo_cron_jobs (
  job_key text primary key, schedule text, command text
);
-- Ask SILO's schema map. The real refresh_chat_schema_catalog() lists every
-- readable table and view; is_hidden is also the allowlist the Developer API
-- and the SILO MCP read (20261030110000), so a plumbing table left visible is
-- a table a person could be handed.
create table public.silo_chat_schema_catalog (
  relname text primary key, is_hidden boolean not null default false
);
create or replace function public.refresh_chat_schema_catalog() returns void
language sql as $$
  insert into public.silo_chat_schema_catalog (relname)
  select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'v')
  on conflict (relname) do nothing;
$$;
create or replace function public.silo_cron_define(
  p_job_key text, p_purpose text, p_schedule text, p_command text, p_overdue_minutes integer)
returns void language sql as $$
  insert into public.silo_cron_jobs (job_key, schedule, command)
  values (p_job_key, p_schedule, p_command)
  on conflict (job_key) do update set schedule = excluded.schedule, command = excluded.command;
  insert into public.silo_cron_jobs_calls (job_key, schedule, command)
  values (p_job_key, p_schedule, p_command)
  on conflict (job_key) do update set schedule = excluded.schedule, command = excluded.command;
$$;
`);

const chain = [
  '20261206050000_product_cost_and_margin.sql',
  '20261207183000_cost_above_price_guard.sql',
];
for (const file of chain) {
  await db.exec(await readFile(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8'));
}

let sql = await readFile(
  new URL('../../supabase/migrations/20261208120000_product_cost_cache.sql', import.meta.url), 'utf8');
const needle = (name) => {
  const [from] = MUTATIONS[name];
  if (!sql.includes(from)) {
    console.error(`mutation ${name}: pattern missing in the migration -- the mutation is stale, not caught`);
    process.exit(3);
  }
};
if (MUT) {
  needle(MUT);
  const [from, to] = MUTATIONS[MUT];
  sql = sql.split(from).join(to);
} else {
  for (const name of Object.keys(MUTATIONS)) needle(name);
}

// ---------------------------------------------------------------------------
// Seed BEFORE the cache migration, so the rebuild it runs at the end of the
// file has something to build -- which is also the production order: the data
// is already there when the migration applies.
// ---------------------------------------------------------------------------
await db.exec(`
insert into public.entities (id, title) values ('${CO_C}', 'Co C');
insert into public.company_settings (company_entity_id) values ('${CO_C}');
insert into public.products_master (company_entity_id, sku, product_title, unit_cost) values
  ('${CO_C}', 'SILO-ONLY', 'Costed in SILO alone', 3.75);

insert into public.po_headers (id, company_entity_id, po_name, order_date) values
  ('aaaaaaaa-0000-4000-8000-000000000001', '${CO}',   'PO-A', current_date - 20),
  ('aaaaaaaa-0000-4000-8000-000000000002', '${CO_B}', 'PO-B', current_date - 20);

insert into public.po_lines (id, company_entity_id, po_header_id, sku_snapshot, unit_cost, created_at) values
  ('bbbbbbbb-0000-4000-8000-000000000001','${CO}',  'aaaaaaaa-0000-4000-8000-000000000001','LANDED', 6, now()),
  ('bbbbbbbb-0000-4000-8000-000000000002','${CO}',  'aaaaaaaa-0000-4000-8000-000000000001','PICKED', 9, now()),
  ('bbbbbbbb-0000-4000-8000-000000000003','${CO_B}','aaaaaaaa-0000-4000-8000-000000000002','SHARED', 3, now());

insert into public.po_costing_lines (company_entity_id, po_line_id, fob_unit, landed_unit, freight_alloc, duty_alloc, misc_alloc) values
  ('${CO}',  'bbbbbbbb-0000-4000-8000-000000000001', null, 7.00, 1.00, 0, 0),
  ('${CO_B}','bbbbbbbb-0000-4000-8000-000000000003', null, 3.50, 0.50, 0, 0);

insert into public.shopify_product_skus (company_entity_id, shop_domain, shopify_variant_id, sku, unit_cost, unit_cost_currency, unit_cost_seen_at) values
  ('${CO}',  'shop-a','v1','SHOPIFY', 11.00, 'USD', now()),
  ('${CO}',  'shop-a','v2','PICKED',  12.00, 'USD', now()),
  ('${CO_B}','shop-b','vb1','SHARED',  4.00, 'USD', now());

insert into public.products_master (company_entity_id, sku, product_title, unit_cost) values
  ('${CO}',  'LANDED',  'Costed from a PO',      null),
  ('${CO}',  'SHOPIFY', 'Costed from Shopify',   null),
  ('${CO}',  'PICKED',  'A person will pick',    null),
  ('${CO}',  'SILO',    'Costed in SILO',        4.25),
  ('${CO_B}','SHARED',  'Same SKU, two tenants', null);

insert into public.sales_by_day (company_entity_id, day_date, sku, shop_domain, total_quantity_sold, total_gross_sales, total_net_sales) values
  ('${CO}',   current_date - 10, 'LANDED',  'shop-a', 100, 4000, 3800),
  ('${CO}',   current_date - 10, 'SHOPIFY', 'shop-a',  50, 2000, 1900),
  ('${CO}',   current_date - 10, 'PICKED',  'shop-a',  20, 1200, 1100),
  ('${CO}',   current_date - 10, 'SILO',    'shop-a',  10,  400,  380),
  ('${CO_B}', current_date - 10, 'SHARED',  'shop-b',  10,  300,  290);
`);
await db.query(`select public.refresh_product_price_ref()`);

await db.exec(sql);
// Applied twice: apply_all_post_merge.sql re-runs every file, so anything not
// idempotent breaks production the next time that script is run.
await db.exec(sql);

const asCompany = async (co) => db.exec(co ? `set silo.co = '${co}'` : `set silo.co = ''`);
const cacheRows = async (co) => all(
  `select * from public.product_cost_cache where company_entity_id = $1 order by sku`, [co]);
const liveRows = async (co) => all(
  `select * from public.v_product_cost_live where company_entity_id = $1 order by sku`, [co]);
const viewRows = async () => all(`select * from public.v_product_cost order by company_entity_id, sku`);
const state = async (co) => one(
  `select * from public.product_cost_cache_state where company_entity_id = $1`, [co]);
const cols = async (rel) => all(
  `select a.attname, a.atttypid::regtype::text as typ, a.attnum
     from pg_attribute a
    where a.attrelid = to_regclass($1) and a.attnum > 0 and not a.attisdropped
    order by a.attnum`, [rel]);

await asCompany(CO);

// ---------------------------------------------------------------------------
// A. the cache IS the live answer
// ---------------------------------------------------------------------------
await t('A0 every company has a state row, stale, and nothing was warmed', async () => {
  // The migration deliberately does NOT sweep: it holds the trigger DDL locks
  // on all seven source tables, so warming inside it would block every
  // tenant's writes for the length of the sweep, at whatever hour a merge
  // lands. The first load takes the live path, as it does today.
  for (const co of [CO, CO_B, CO_C]) {
    const st = await state(co);
    assert.ok(st, `company ${co} has a state row`);
    assert.equal(st.stale, true);
  }
  assert.equal((await all(`select 1 from public.product_cost_cache limit 1`)).length, 0,
    'the migration warmed the cache inside its own transaction');
});
await t('A0b a company created later gets a state row too', async () => {
  const CO_D = '44444444-4444-4444-4444-444444444444';
  await db.exec(`insert into public.entities (id, title) values ('${CO_D}', 'Co D')`);
  assert.ok(await state(CO_D), 'a new company has no row for the staleness protocol to lock');
  await db.exec(`delete from public.product_cost_cache_state where company_entity_id = '${CO_D}'`);
  await db.exec(`delete from public.entities where id = '${CO_D}'`);
});
await t('A1 the sweep builds every company it has data for', async () => {
  await db.query(`select public.product_cost_cache_warm_all()`);
  const a = await state(CO);
  const b = await state(CO_B);
  assert.equal(a.stale, false);
  assert.equal(b.stale, false);
  assert.equal(Number(a.row_count), (await cacheRows(CO)).length);
  assert.ok(Number(a.row_count) > 0, 'it cached something');
});
await t('A2 the cached rows equal the live rows, column for column', async () => {
  const cached = await cacheRows(CO);
  const live = await liveRows(CO);
  assert.equal(cached.length, live.length);
  assert.deepEqual(cached, live);
});
await t('A3 v_product_cost serves the cache while it is current', async () => {
  // A sentinel only the cache can produce: if the view answered from the live
  // derivation, this cost would be the resolved 7.00 again.
  await db.exec(`update public.product_cost_cache set cost_unit = 99.99
                  where company_entity_id = '${CO}' and sku = 'LANDED'`);
  const r = (await viewRows()).find((x) => x.sku === 'LANDED');
  assert.equal(Number(r.cost_unit), 99.99, 'the stored row is what is served');
  await db.exec(`update public.product_cost_cache set cost_unit = 7.00
                  where company_entity_id = '${CO}' and sku = 'LANDED'`);
});
await t('A4 the margin reads see the cached rows', async () => {
  const s = await one(`select * from public.product_margin_summary(current_date - 30, current_date)`);
  assert.equal(Number(s.net_sales), 7180, '3800 + 1900 + 1100 + 380');
  assert.ok(Number(s.cogs) > 0);
});

// ---------------------------------------------------------------------------
// B. a write to a source is what makes it stale
// ---------------------------------------------------------------------------
const sourceWrites = {
  po_lines: `update public.po_lines set unit_cost = unit_cost where company_entity_id = '${CO}'`,
  po_costing_lines: `update public.po_costing_lines set landed_unit = landed_unit where company_entity_id = '${CO}'`,
  shopify_product_skus: `update public.shopify_product_skus set unit_cost = unit_cost where company_entity_id = '${CO}'`,
  products_master: `update public.products_master set unit_cost = unit_cost where company_entity_id = '${CO}'`,
  product_price_ref: `update public.product_price_ref set ticket_unit = ticket_unit where company_entity_id = '${CO}'`,
  company_settings: `update public.company_settings set product_cost_max_price_ratio = product_cost_max_price_ratio where company_entity_id = '${CO}'`,
  product_cost_decisions: `insert into public.product_cost_decisions
      (company_entity_id, sku, cost_source, unit_cost, decided_at, decided_by)
    values ('${CO}', 'LANDED', 'manual', 6.10, now(), '${UID}')`,
};
for (const [table, write] of Object.entries(sourceWrites)) {
  await t(`B1 a write to ${table} marks the cache stale`, async () => {
    await db.query(`select public.product_cost_cache_write($1, true)`, [CO]);
    assert.equal((await state(CO)).stale, false, 'current before the write');
    await db.exec(write);
    const s = await state(CO);
    assert.equal(s.stale, true, `${table} did not mark it stale`);
    assert.ok(s.stale_since, 'and recorded when');
  });
}
await t('B2 a stale cache is not served -- the view answers live', async () => {
  await db.query(`select public.product_cost_cache_write($1, true)`, [CO]);
  await db.exec(`update public.product_cost_cache set cost_unit = 99.99
                  where company_entity_id = '${CO}' and sku = 'LANDED'`);
  await db.exec(`update public.company_settings set product_cost_tolerance_pct = 3
                  where company_entity_id = '${CO}'`);
  const r = (await viewRows()).find((x) => x.sku === 'LANDED');
  const liveNow = (await liveRows(CO)).find((x) => x.sku === 'LANDED');
  assert.equal(Number(r.cost_unit), Number(liveNow.cost_unit),
    'the live derivation answers, not the poisoned row');
  assert.notEqual(Number(r.cost_unit), 99.99);
});
await t('B3 the new answer is what the rebuild stores', async () => {
  await db.exec(`update public.shopify_product_skus set unit_cost = 2.50
                  where company_entity_id = '${CO}' and sku = 'SHOPIFY'`);
  const rebuilt = await db.query(`select public.refresh_product_cost_cache() as n`);
  assert.ok(Number(rebuilt.rows[0].n) > 0, 'a stale cache rebuilds through the reader door');
  const r = (await cacheRows(CO)).find((x) => x.sku === 'SHOPIFY');
  assert.equal(Number(r.cost_unit), 2.5);
  assert.deepEqual(await cacheRows(CO), await liveRows(CO));
});
await t('B4 the reader door does nothing while the cache is current', async () => {
  const again = await one(`select public.refresh_product_cost_cache() as n`);
  assert.equal(Number(again.n), -1, 'a current cache is not rebuilt on every page load');
});

// ---------------------------------------------------------------------------
// C. statement level, not row level
// ---------------------------------------------------------------------------
await t('C1 every staleness trigger is FOR EACH STATEMENT', async () => {
  const rows = await all(`
    select c.relname, g.tgname, (g.tgtype & 1) = 1 as per_row
      from pg_trigger g join pg_class c on c.oid = g.tgrelid
     where g.tgfoid = to_regprocedure('public.product_cost_cache_mark_stale()')
       and not g.tgisinternal
     order by c.relname`);
  assert.equal(rows.length, 7, 'one per source table');
  for (const r of rows) assert.equal(r.per_row, false, `${r.relname}'s trigger fires per row`);
});
await t('C2 a many-row write to a source costs one trigger call', async () => {
  // Proved by what the trigger CAN see: a statement trigger has no OLD/NEW, so
  // a row-level body would fail outright. The guard that matters in production
  // is C1; this pins that the bulk path still works after 1,000 rows at once.
  await db.query(`select public.product_cost_cache_write($1, true)`, [CO]);
  await db.exec(`insert into public.products_master (company_entity_id, sku, product_title, unit_cost)
                 select '${CO}', 'BULK-' || g, 'Bulk', 1.00 from generate_series(1, 1000) g`);
  assert.equal((await state(CO)).stale, true);
  await db.exec(`delete from public.products_master where sku like 'BULK-%'`);
});

// ---------------------------------------------------------------------------
// D. a pick shows at once
// ---------------------------------------------------------------------------
await t('D1 a pick is served on the next read, through the live arm', async () => {
  await db.query(`select public.product_cost_cache_write($1, true)`, [CO]);
  await db.exec(`insert into public.product_cost_decisions
                   (company_entity_id, sku, cost_source, unit_cost, decided_at, decided_by)
                 values ('${CO}', 'PICKED', 'manual', 5.55, now(), '${UID}')`);
  assert.equal((await state(CO)).stale, true, 'the pick marked the cache stale');
  const r = (await viewRows()).find((x) => x.sku === 'PICKED');
  assert.equal(Number(r.cost_unit), 5.55, 'the person sees the cost they just chose');
  assert.equal(r.cost_is_chosen, true);
});
await t('D2 and the next rebuild stores it', async () => {
  await db.query(`select public.refresh_product_cost_cache()`);
  const r = (await cacheRows(CO)).find((x) => x.sku === 'PICKED');
  assert.equal(Number(r.cost_unit), 5.55);
  assert.equal((await state(CO)).stale, false);
});
await t('D3 nothing rebuilds per row any more', async () => {
  // A row trigger here rebuilt the whole company once per row: a company
  // delete cascades product_cost_decisions, and a backfill writes in bulk.
  const n = await one(`
    select count(*)::int as c from pg_trigger g join pg_class c on c.oid = g.tgrelid
     where c.relname = 'product_cost_decisions' and not g.tgisinternal
       and (g.tgtype & 1) = 1
       and pg_get_triggerdef(g.oid) ilike '%product_cost%'`);
  assert.equal(n.c, 0);
});

// ---------------------------------------------------------------------------
// E. one company's rebuild is one company's rows
// ---------------------------------------------------------------------------
await t('E1 a rebuild for A leaves B exactly as it was', async () => {
  await db.query(`select public.product_cost_cache_write($1, true)`, [CO_B]);
  const before = await cacheRows(CO_B);
  assert.ok(before.length > 0, 'B has rows to lose');
  await db.query(`select public.product_cost_cache_write($1, true)`, [CO]);
  assert.deepEqual(await cacheRows(CO_B), before);
});
await t('E2 a rebuild for A writes no row of B', async () => {
  await db.exec(`delete from public.product_cost_cache where company_entity_id = '${CO_B}'`);
  await db.exec(`update public.product_cost_cache_state set stale = true where company_entity_id = '${CO}'`);
  await db.query(`select public.product_cost_cache_write($1, false)`, [CO]);
  assert.equal((await cacheRows(CO_B)).length, 0, "A's rebuild wrote B's rows");
  await db.query(`select public.product_cost_cache_write($1, true)`, [CO_B]);
});
await t('E3 the reader door rebuilds the caller\'s own company, whoever asks', async () => {
  await db.exec(`update public.product_cost_cache_state set stale = true`);
  await db.exec(`delete from public.product_cost_cache`);
  await asCompany(CO_B);
  await db.query(`select public.refresh_product_cost_cache()`);
  assert.equal((await cacheRows(CO)).length, 0, 'it rebuilt the company it was not pointed at');
  assert.ok((await cacheRows(CO_B)).length > 0);
  await asCompany(CO);
  await db.query(`select public.refresh_product_cost_cache()`);
  assert.ok((await cacheRows(CO)).length > 0);
});
await t('E4 with no company the reader door changes nothing', async () => {
  await asCompany(null);
  const r = await one(`select public.refresh_product_cost_cache() as n`);
  assert.equal(Number(r.n), -1);
  await asCompany(CO);
});

// ---------------------------------------------------------------------------
// F. who can write
// ---------------------------------------------------------------------------
await t('F1 authenticated cannot write either table, and anon holds nothing', async () => {
  for (const rel of ['product_cost_cache', 'product_cost_cache_state']) {
    assert.equal(await one(`select has_table_privilege('authenticated', $1, 'select') as ok`, [rel])
      .then((x) => x.ok), true, `${rel} is readable`);
    for (const priv of ['insert', 'update', 'delete']) {
      const r = await one(`select has_table_privilege('authenticated', $1, $2) as ok`, [rel, priv]);
      assert.equal(r.ok, false, `authenticated holds ${priv} on ${rel}`);
    }
    const an = await one(`select has_table_privilege('anon', $1, 'select') as ok`, [rel]);
    assert.equal(an.ok, false, `anon can read ${rel}`);
  }
});
await t('F2 authenticated cannot call either company-named writer', async () => {
  for (const fn of ['public.product_cost_cache_write(uuid, boolean)', 'public.product_cost_cache_warm_all()']) {
    const r = await one(`select has_function_privilege('authenticated', $1, 'execute') as ok`, [fn]);
    assert.equal(r.ok, false, `authenticated can call ${fn}`);
    const an = await one(`select has_function_privilege('anon', $1, 'execute') as ok`, [fn]);
    assert.equal(an.ok, false, `anon can call ${fn}`);
  }
});
await t('F3 the reader door is the one thing authenticated may call', async () => {
  const r = await one(
    `select has_function_privilege('authenticated', 'public.refresh_product_cost_cache()', 'execute') as ok`);
  assert.equal(r.ok, true);
  const an = await one(
    `select has_function_privilege('anon', 'public.refresh_product_cost_cache()', 'execute') as ok`);
  assert.equal(an.ok, false);
});
await t('F3b the recreated view carries its own grants', async () => {
  // The rename took the old view's ACL to v_product_cost_live, so the view
  // created under the old name holds nothing unless this file grants it --
  // and on Supabase "nothing" means the default, which includes anon.
  const auth = await one(
    `select has_table_privilege('authenticated', 'public.v_product_cost', 'select') as ok`);
  assert.equal(auth.ok, true, 'authenticated cannot read the cost of record');
  for (const rel of ['public.v_product_cost', 'public.v_product_cost_live']) {
    const an = await one(`select has_table_privilege('anon', $1, 'select') as ok`, [rel]);
    assert.equal(an.ok, false, `anon can read ${rel}`);
  }
});
await t('F4 RLS is on, and the view is security_invoker', async () => {
  const rls = await all(`select relname, relrowsecurity from pg_class
                          where relname in ('product_cost_cache','product_cost_cache_state')`);
  assert.equal(rls.length, 2);
  for (const r of rls) assert.equal(r.relrowsecurity, true, `${r.relname} has RLS off`);
  const v = await one(`select reloptions::text as o from pg_class where relname = 'v_product_cost'`);
  assert.ok(String(v.o).includes('security_invoker=true'), `v_product_cost: ${v.o}`);
  const l = await one(`select reloptions::text as o from pg_class where relname = 'v_product_cost_live'`);
  assert.ok(String(l.o).includes('security_invoker=true'), `v_product_cost_live: ${l.o}`);
});

// ---------------------------------------------------------------------------
// F5/F6. the two halves of the staleness protocol
// ---------------------------------------------------------------------------
// These two are SHAPE checks, and say so: a single-connection harness cannot
// run two transactions at once, so the race they guard -- a rebuild clearing
// the flag over a sync it could not see -- is not reproducible here. What is
// checkable is that both halves are present, because either one alone is the
// bug: a trigger that skips an already-stale row takes no lock, and a rebuild
// that reads the sources before taking the row has nothing to wait for.
await t('F5 the staleness trigger writes every state row, unconditionally', async () => {
  const def = await one(
    `select pg_get_functiondef(to_regprocedure('public.product_cost_cache_mark_stale()')) as d`);
  const body = String(def.d);
  assert.match(body, /update public\.product_cost_cache_state/);
  assert.ok(!/where\s+stale\s*=\s*false/i.test(body),
    'the trigger skips rows that are already stale, so it takes no lock');
});
await t('F5b the trigger takes the rows in company order', async () => {
  // product_cost_cache_warm_all() walks companies in the same order, one at a
  // time. Without a shared order the two lock the same rows in different
  // orders, and a source write deadlocks against the nightly sweep.
  const def = await one(
    `select pg_get_functiondef(to_regprocedure('public.product_cost_cache_mark_stale()')) as d`);
  assert.match(String(def.d), /order by s\.company_entity_id\s+for update/,
    'the staleness trigger locks the state rows in no particular order');
});
await t('F6 the rebuild takes the state row FOR UPDATE before it reads a source', async () => {
  const def = await one(
    `select pg_get_functiondef(to_regprocedure('public.product_cost_cache_write(uuid, boolean)')) as d`);
  const body = String(def.d);
  const lock = body.indexOf('for update');
  const read = body.indexOf('v_product_cost_live');
  assert.ok(lock > 0, 'the rebuild never locks the state row');
  assert.ok(lock < read, 'the rebuild reads the sources before it takes the row');
});

// ---------------------------------------------------------------------------
// G. exactly one arm answers
// ---------------------------------------------------------------------------
await t('G1 a current cache is served once, not twice', async () => {
  await db.query(`select public.product_cost_cache_write($1, true)`, [CO]);
  const rows = (await viewRows()).filter((x) => x.company_entity_id === CO);
  const skus = rows.map((x) => x.sku);
  assert.deepEqual(skus, [...new Set(skus)], 'a SKU is served twice');
  assert.equal(rows.length, (await cacheRows(CO)).length);
});
await t('G2 a stale cache is served once, not dropped', async () => {
  await db.exec(`update public.product_cost_cache_state set stale = true where company_entity_id = '${CO}'`);
  const rows = (await viewRows()).filter((x) => x.company_entity_id === CO);
  const skus = rows.map((x) => x.sku);
  assert.deepEqual(skus, [...new Set(skus)], 'a SKU is served twice');
  assert.equal(rows.length, (await liveRows(CO)).length);
  await db.query(`select public.product_cost_cache_write($1, true)`, [CO]);
});
await t('G4 a reader sees only its own company, whatever else is cached', async () => {
  await db.query(`select public.product_cost_cache_write($1, true)`, [CO]);
  await db.query(`select public.product_cost_cache_write($1, true)`, [CO_B]);
  const seen = new Set((await viewRows()).map((x) => x.company_entity_id));
  // RLS says the same thing in production; this harness runs as the owner, so
  // the view's own company test is the only thing standing here -- and that is
  // exactly the branch a reader with no RLS (the service role, Ask SILO's
  // definer wrappers) depends on.
  assert.deepEqual([...seen], [CO], 'the view served another company\'s cached costs');
});

await t('G5 a stale cache serves only the reader\'s own company', async () => {
  // The live arm inherits the policies under it, and po_lines' own select
  // policy is `using (true)`: a SKU costed only from a PO line is visible
  // across tenants that way. The arms have to agree about whose rows they are,
  // or a reader's row set would change with cache freshness.
  await db.exec(`update public.product_cost_cache_state set stale = true`);
  const seen = new Set((await viewRows()).map((x) => x.company_entity_id));
  assert.deepEqual([...seen], [CO], 'the live arm served another company\'s costs');
  await db.query(`select public.product_cost_cache_write($1, true)`, [CO]);
});

await t('G3 a caller with no active company reads nothing, not everything', async () => {
  // An authenticated session whose active company is unset is exactly the
  // caller that must not see another tenant's costs, and the live arm's own
  // policies would let it (po_lines is `using (true)`). A connection that
  // means to read every company reads v_product_cost_live and names the
  // company itself.
  await db.query(`select public.product_cost_cache_write($1, true)`, [CO]);
  await db.exec(`update public.product_cost_cache_state set stale = true where company_entity_id = '${CO_B}'`);
  await asCompany(null);
  assert.equal((await viewRows()).length, 0, 'v_product_cost answered a caller with no company');
  assert.ok((await liveRows(CO_B)).length > 0, 'and the live view still answers when named');
  await asCompany(CO);
});

// ---------------------------------------------------------------------------
// H. the warm-all door
// ---------------------------------------------------------------------------
await t('H1 warm_all rebuilds every company that has anything to cost', async () => {
  await db.exec(`delete from public.product_cost_cache`);
  await db.exec(`update public.product_cost_cache_state set stale = true`);
  const n = await one(`select public.product_cost_cache_warm_all() as n`);
  assert.equal(Number(n.n), 3, 'all three companies');
  assert.ok((await cacheRows(CO)).length > 0);
  assert.ok((await cacheRows(CO_B)).length > 0);
  assert.ok((await cacheRows(CO_C)).length > 0,
    'a workspace costed only in the SILO catalogue was skipped');
});
await t('H3 one failing company does not discard what the sweep built', async () => {
  // The sweep is one transaction, and the migration itself calls it: raising
  // at the end would roll back every company it had just built, and roll the
  // migration back with it. A company made to fail on purpose.
  await db.exec(`create or replace function public.pcc_break() returns trigger
                 language plpgsql as $fn$
                 begin
                   if new.company_entity_id = '${CO_B}' then
                     raise exception 'broken on purpose';
                   end if;
                   return new;
                 end; $fn$;`);
  await db.exec(`create trigger pcc_break_t before insert on public.product_cost_cache
                 for each row execute function public.pcc_break()`);
  await db.exec(`delete from public.product_cost_cache`);
  await db.exec(`update public.product_cost_cache_state set stale = true`);
  const n = await one(`select public.product_cost_cache_warm_all() as n`);
  assert.equal(Number(n.n), 2, 'the two healthy companies are reported as built');
  assert.ok((await cacheRows(CO)).length > 0, 'and their rows survived the failure');
  await db.exec(`drop trigger pcc_break_t on public.product_cost_cache`);
  await db.query(`select public.product_cost_cache_warm_all()`);
});
await t('H4 a sweep that builds NOTHING raises, so it cannot pass quietly', async () => {
  // Nothing to lose by raising then, and the cron watchdog only sees that the
  // job ran -- not that it achieved nothing.
  await db.exec(`create or replace function public.pcc_break() returns trigger
                 language plpgsql as $fn$ begin raise exception 'broken on purpose'; end; $fn$;`);
  await db.exec(`create trigger pcc_break_t before insert on public.product_cost_cache
                 for each row execute function public.pcc_break()`);
  await db.exec(`update public.product_cost_cache_state set stale = true`);
  await assert.rejects(() => db.query(`select public.product_cost_cache_warm_all()`));
  await db.exec(`drop trigger pcc_break_t on public.product_cost_cache`);
  await db.query(`select public.product_cost_cache_warm_all()`);
});
await t('H2 warm_all forces the rebuild rather than trusting the flag', async () => {
  // Every company is current now. A sentinel the rebuild must overwrite.
  await db.exec(`update public.product_cost_cache set cost_unit = 99.99
                  where company_entity_id = '${CO}' and sku = 'LANDED'`);
  await db.query(`select public.product_cost_cache_warm_all()`);
  const r = (await cacheRows(CO)).find((x) => x.sku === 'LANDED');
  assert.notEqual(Number(r.cost_unit), 99.99, 'the nightly job skipped a company it thought was current');
});

// ---------------------------------------------------------------------------
// I. the column list cannot drift
// ---------------------------------------------------------------------------
await t('I1 the cache has the live view\'s columns, in order and type', async () => {
  const cache = (await cols('public.product_cost_cache')).map((c) => `${c.attname}:${c.typ}`);
  const live = (await cols('public.v_product_cost_live')).map((c) => `${c.attname}:${c.typ}`);
  assert.deepEqual(cache, live);
});
await t('I2 v_product_cost keeps the columns its readers already use', async () => {
  const v = (await cols('public.v_product_cost')).map((c) => `${c.attname}:${c.typ}`);
  const live = (await cols('public.v_product_cost_live')).map((c) => `${c.attname}:${c.typ}`);
  assert.deepEqual(v, live);
});

// ---------------------------------------------------------------------------
// J. the nightly job, and idempotence
// ---------------------------------------------------------------------------
await t('J1 the rebuild is scheduled after the ticket-price refresh it reads', async () => {
  const job = await one(`select * from public.silo_cron_jobs_calls where job_key = 'product_cost_cache_refresh'`);
  assert.ok(job, 'the job is defined');
  assert.equal(job.schedule, '50 9 * * *');
  assert.match(job.command, /product_cost_cache_warm_all/);
  const price = await one(`select * from public.silo_cron_jobs_calls where job_key = 'product_price_ref_refresh'`);
  assert.ok(price, 'the ticket-price job is still defined');
  const minutes = (s) => { const [m, h] = s.split(' '); return Number(h) * 60 + Number(m); };
  assert.ok(minutes(job.schedule) > minutes(price.schedule),
    `the rebuild runs at ${job.schedule}, before the prices it judges costs against (${price.schedule})`);
});
await t('J2 the file applied twice left one of each object', async () => {
  const n = await one(`
    select count(*)::int as c from pg_trigger g
     where g.tgfoid = to_regprocedure('public.product_cost_cache_mark_stale()') and not g.tgisinternal`);
  assert.equal(n.c, 7, 'a second apply doubled the triggers');
  const live = await one(`select to_regclass('public.v_product_cost_live') is not null as ok`);
  assert.equal(live.ok, true, 'the live view survived the second apply under its new name');
});

await t('J3 Ask SILO is told the new names, and the cache tables are hidden', async () => {
  const rows = await all(
    `select relname, is_hidden from public.silo_chat_schema_catalog
      where relname in ('product_cost_cache','product_cost_cache_state','v_product_cost','v_product_cost_live')
      order by relname`);
  const by = Object.fromEntries(rows.map((r) => [r.relname, r.is_hidden]));
  assert.equal(by.v_product_cost, false, 'the name every reader uses is offered');
  assert.equal(by.v_product_cost_live, false);
  assert.equal(by.product_cost_cache, true, 'plumbing is hidden');
  assert.equal(by.product_cost_cache_state, true);
});

// ---------------------------------------------------------------------------
// K. the drift fragment
// ---------------------------------------------------------------------------
const fragment = await readFile(
  new URL('../../supabase/verify_v2_schema.d/product_cost_cache.sql', import.meta.url), 'utf8');
const verify = async () => (await all(fragment)).map((r) => Object.values(r)[0]).join('\n');
await t('K1 the drift fragment reports OK on a healthy schema', async () => {
  const out = await verify();
  assert.ok(out.includes('OK:'), out);
  assert.ok(!/MISSING|CRITICAL|BROKEN/.test(out), out);
});
await t('K2 the fragment names a missing staleness trigger', async () => {
  await db.exec(`drop trigger trg_company_settings_product_cost_stale on public.company_settings`);
  const out = await verify();
  assert.match(out, /company_settings/, out);
  assert.match(out, /MISSING|CRITICAL/, out);
  await db.exec(`create trigger trg_company_settings_product_cost_stale
                   after insert or update or delete or truncate on public.company_settings
                   for each statement execute function public.product_cost_cache_mark_stale()`);
});
await t('K3 the fragment names a staleness trigger turned per-row', async () => {
  await db.exec(`drop trigger trg_products_master_product_cost_stale on public.products_master`);
  await db.exec(`create trigger trg_products_master_product_cost_stale
                   after insert or update or delete on public.products_master
                   for each row execute function public.product_cost_cache_mark_stale()`);
  const out = await verify();
  assert.match(out, /FOR EACH ROW/, out);
  await db.exec(`drop trigger trg_products_master_product_cost_stale on public.products_master`);
  await db.exec(`create trigger trg_products_master_product_cost_stale
                   after insert or update or delete or truncate on public.products_master
                   for each statement execute function public.product_cost_cache_mark_stale()`);
});

// ---------------------------------------------------------------------------
// The header is a promise about what CI runs; a mutation added without a line
// of its own there is a guard nobody knows is proved.
await t('L1 the header documents every mutation, and no other', async () => {
  const self = await readFile(new URL(import.meta.url), 'utf8');
  const documented = [...self.matchAll(/PRODUCT_COST_CACHE_MUTATION=(\w+)/g)]
    .map((m) => m[1]).filter((n) => n !== 'badname');
  assert.deepEqual([...new Set(documented)].sort(), Object.keys(MUTATIONS).sort());
});

for (const p of pass) console.log(`ok - ${p}`);
for (const f of fail) console.log(`not ok - ${f}`);
console.log(`\n${pass.length} passed, ${fail.length} failed`);
await db.close();
process.exit(fail.length ? 1 : 0);
