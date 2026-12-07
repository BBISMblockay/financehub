// scripts/tests/cost-above-price-database.test.mjs
//
// 20261207183000 on real PostgreSQL (PGlite), applied after 20261206050000 and
// then applied TWICE the way apply_all_post_merge.sql re-runs every file. Both
// migration files are run VERBATIM, so the view and the two report functions
// under test are the ones that will be on production.
//
// Why a database test: every way this guard can be wrong is a SQL decision. A
// candidate judged against another tenant's price, a discounted sale mistaken
// for an impossible cost, a refused number that quietly comes back as the cost
// of record, a workspace setting that is read once and then ignored -- none of
// those are visible from JavaScript, and each one puts a confident wrong
// number on the Margin page.
//
// What this proves:
//   A  a candidate at or above the SKU's own ticket price never becomes the
//      cost of record, and resolution falls through to the next plausible
//      source in the workspace's own order
//   B  with nothing plausible left the SKU has NO cost -- not zero, not the
//      refused number -- and its revenue leaves COGS while staying in net sales
//   C  a SKU with no sales has no ticket price, so its cost is not judged
//   D  the comparison is against GROSS, so a genuinely discounted sale keeps
//      its real cost and its real negative margin
//   E  the threshold is the workspace's own product_cost_max_price_ratio
//   F  a person's pick still wins and is marked cost_above_price
//   G  rejected_sources names every refused candidate, whatever the priority
//      order would have reached
//   H  agreement is judged on usable numbers -- an impossible one is noise,
//      not a second opinion
//   I  the above_price filter and the above_price_skus counter agree with the
//      rows they claim to describe
//   J  one tenant's price reference cannot judge another tenant's cost
//   K  the reference is a nightly table nobody can write from the browser, the
//      view is security_invoker, anon holds nothing, and the file is idempotent
//   L  a refresh for one workspace leaves another workspace's prices alone,
//      and a SKU that sold after the last refresh is simply not judged yet
//
// Mutations (CI runs each and requires the suite to FAIL):
//   COST_PRICE_DB_MUTATION=guardoff       resolution ignores the ceiling
//   COST_PRICE_DB_MUTATION=pickwins       the guard overrides a person's pick
//   COST_PRICE_DB_MUTATION=nopricenoguard a SKU with no sales is judged anyway
//   COST_PRICE_DB_MUTATION=ratioignored   the workspace setting is ignored
//   COST_PRICE_DB_MUTATION=netnotgross    the ticket price is taken after discounts
//   COST_PRICE_DB_MUTATION=crosstenant    the price join drops the company key
//   COST_PRICE_DB_MUTATION=agreeall       agreement counts refused candidates
//   COST_PRICE_DB_MUTATION=nofilter       the above_price filter matches everything
//   COST_PRICE_DB_MUTATION=refreshleak    a one-company refresh clears every company
//   COST_PRICE_DB_MUTATION=keptnotcounted a cost kept by a pick is not counted as kept

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.COST_PRICE_DB_MUTATION || '';
const MUTATIONS = {
  guardoff: [
    `    where v.unit is not null
      and (c.ticket_unit is null or v.unit < c.ticket_unit * c.max_ratio)
    order by t.ord`,
    `    where v.unit is not null
    order by t.ord`,
  ],
  pickwins: [
    `  case when r.decided_source is not null then r.decided_unit  else r.auto_unit   end as cost_unit,`,
    `  case when r.decided_source is not null
            and not (r.price_ceiling is not null and r.decided_unit >= r.price_ceiling)
         then r.decided_unit else r.auto_unit end as cost_unit,`,
  ],
  nopricenoguard: [
    `      and (c.ticket_unit is null or v.unit < c.ticket_unit * c.max_ratio)`,
    `      and (v.unit < coalesce(c.ticket_unit, 0) * c.max_ratio)`,
  ],
  ratioignored: [
    `    coalesce(cs.product_cost_max_price_ratio,
             public.product_cost_default_max_price_ratio())                    as max_ratio`,
    `    public.product_cost_default_max_price_ratio()                           as max_ratio`,
  ],
  netnotgross: [
    `    (sum(s.total_gross_sales)::numeric / sum(s.total_quantity_sold)::numeric),`,
    `    (sum(s.total_net_sales)::numeric / sum(s.total_quantity_sold)::numeric),`,
  ],
  refreshleak: [
    `   where p_company is null or r.company_entity_id = p_company;`,
    `   where p_company is null or r.company_entity_id is not null;`,
  ],
  crosstenant: [
    `  left join public.product_price_ref pr
    on pr.company_entity_id = k.company_entity_id and pr.sku = k.sku`,
    `  left join public.product_price_ref pr
    on pr.sku = k.sku`,
  ],
  agreeall: [
    `    where x.unit is not null
      and (c.ticket_unit is null or x.unit < c.ticket_unit * c.max_ratio)
  ) p on true`,
    `    where x.unit is not null
  ) p on true`,
  ],
  nofilter: [
    `          or (p_filter = 'above_price' and coalesce(array_length(j.rejected_sources, 1), 0) > 0)`,
    `          or (p_filter = 'above_price')`,
  ],
  keptnotcounted: [
    `    count(*) filter (where j.cost_above_price)::bigint                    as above_price_kept_skus`,
    `    0::bigint                                                             as above_price_kept_skus`,
  ],
};
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }

const db = new PGlite();
const CO = '11111111-1111-1111-1111-111111111111';
const CO_B = '22222222-2222-2222-2222-222222222222';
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
// The tables both migrations build on, with the columns they read, and the two
// gate functions they call. sales_by_day carries total_gross_sales here
// because the price reference is the whole point of this file.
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
`);

const base = await readFile(new URL('../../supabase/migrations/20261206050000_product_cost_and_margin.sql', import.meta.url), 'utf8');
let sql = await readFile(new URL('../../supabase/migrations/20261207183000_cost_above_price_guard.sql', import.meta.url), 'utf8');
if (MUT) {
  const [from, to] = MUTATIONS[MUT];
  if (!sql.includes(from)) {
    console.error(`mutation ${MUT}: pattern missing in the migration -- the mutation is stale, not caught`);
    process.exit(3);
  }
  sql = sql.split(from).join(to);
} else {
  for (const [name, [from]] of Object.entries(MUTATIONS)) {
    if (!sql.includes(from)) {
      console.error(`mutation ${name}: pattern missing in the migration -- the mutation is stale, not caught`);
      process.exit(3);
    }
  }
}

await db.exec(base);
await db.exec(sql);
// Applied twice: apply_all_post_merge.sql re-runs every file, so anything not
// idempotent breaks production the next time that script is run.
await db.exec(sql);

// ---------------------------------------------------------------------------
// Seed. Eight shapes of the same question, plus the same SKU in two tenants.
// Dates are relative so the 365-day price window never expires on this file.
// ---------------------------------------------------------------------------
await db.exec(`
insert into public.po_headers (id, company_entity_id, po_name, order_date) values
  ('aaaaaaaa-0000-4000-8000-000000000001', '${CO}', 'PO-1', current_date - 20);

-- FALL-THROUGH: a landed cost above the tag, a believable factory cost under it
-- DISCOUNTED:   a real landed cost on something sold below cost
-- AGREE-NOISE:  two usable numbers plus one impossible one
insert into public.po_lines (id, company_entity_id, po_header_id, sku_snapshot, unit_cost, created_at) values
  ('bbbbbbbb-0000-4000-8000-000000000001','${CO}','aaaaaaaa-0000-4000-8000-000000000001','FALL-THROUGH', 6,  now()),
  ('bbbbbbbb-0000-4000-8000-000000000002','${CO}','aaaaaaaa-0000-4000-8000-000000000001','DISCOUNTED',   20, now()),
  ('bbbbbbbb-0000-4000-8000-000000000003','${CO}','aaaaaaaa-0000-4000-8000-000000000001','AGREE-NOISE',  10, now());

insert into public.po_costing_lines (company_entity_id, po_line_id, fob_unit, landed_unit, freight_alloc, duty_alloc, misc_alloc) values
  ('${CO}','bbbbbbbb-0000-4000-8000-000000000001', null, 49.00, 0, 0, 0),
  ('${CO}','bbbbbbbb-0000-4000-8000-000000000002', null, 21.40, 1.40, 0, 0),
  ('${CO}','bbbbbbbb-0000-4000-8000-000000000003', null, 10.00, 0, 0, 0);

insert into public.shopify_product_skus (company_entity_id, shop_domain, shopify_variant_id, sku, unit_cost, unit_cost_currency, unit_cost_seen_at) values
  ('${CO}','shop-one','v1','SHOPIFY-AT-PRICE', 49.00, 'USD', now()),
  ('${CO}','shop-one','v2','NO-SALES',         80.00, 'USD', now()),
  ('${CO}','shop-one','v3','RATIO',            27.50, 'USD', now()),
  ('${CO}','shop-one','v4','RATIO-OVER',       30.45, 'USD', now()),
  ('${CO}','shop-one','v5','PICKED',           49.00, 'USD', now()),
  ('${CO}','shop-one','v6','AGREE-NOISE',      49.00, 'USD', now()),
  ('${CO}','shop-one','v7','CROSS',            40.00, 'USD', now()),
  ('${CO_B}','shop-b','vb1','CROSS',            5.00, 'USD', now());

insert into public.products_master (company_entity_id, sku, product_title, unit_cost) values
  ('${CO}','SHOPIFY-AT-PRICE','Cost is the tag price', null),
  ('${CO}','FALL-THROUGH','Landed above the tag', null),
  ('${CO}','DISCOUNTED','Sold below cost', null),
  ('${CO}','RATIO','Just under the tag', null),
  ('${CO}','RATIO-OVER','Just over the tag', null),
  ('${CO}','PICKED','Chosen anyway', null),
  ('${CO}','AGREE-NOISE','Two real and one impossible', null),
  ('${CO}','CROSS','Same SKU, two tenants', null),
  ('${CO}','NO-SALES','Never sold', null),
  ('${CO_B}','CROSS','Same SKU, two tenants', null);

insert into public.sales_by_day (company_entity_id, day_date, sku, shop_domain, total_quantity_sold, total_gross_sales, total_net_sales) values
  ('${CO}', current_date - 10, 'SHOPIFY-AT-PRICE', 'shop-one', 100, 2900, 2353),
  ('${CO}', current_date - 10, 'FALL-THROUGH',     'shop-one',  50, 1450, 1400),
  ('${CO}', current_date - 10, 'DISCOUNTED',       'shop-one', 100, 6800, 1890),
  ('${CO}', current_date - 10, 'RATIO',            'shop-one',  10,  290,  290),
  ('${CO}', current_date - 10, 'RATIO-OVER',       'shop-one',  10,  290,  290),
  ('${CO}', current_date - 10, 'PICKED',           'shop-one',  20,  580,  560),
  ('${CO}', current_date - 10, 'AGREE-NOISE',      'shop-one',  10,  290,  280),
  ('${CO}', current_date - 10, 'CROSS',            'shop-one',  10, 1000,  950),
  ('${CO_B}', current_date - 10, 'CROSS',          'shop-b',    10,  200,  200);
`);

// The migration fills the table at apply time, which here was before the seed
// above existed -- so the first refresh after seeding is what the fixture runs,
// exactly as the nightly job will.
await db.query(`select public.refresh_product_price_ref()`);

const asCompany = async (co) => db.exec(`set silo.co = '${co}'`);
await asCompany(CO);
const costOf = async (sku, co = CO) => one(
  `select * from public.v_product_cost where company_entity_id = $1 and sku = $2`, [co, sku]);
const summary = async () => one(
  `select * from public.product_margin_summary(current_date - 30, current_date)`);
const rows = async (filter = 'all') => all(
  `select * from public.product_margin_rows(current_date - 30, current_date, $1, null, 'net_sales', 500, 0)`,
  [filter]);

// ── A. a cost at or above the tag is not a cost ──────────────────────────
await t('A1 the ticket price is gross sales over units', async () => {
  const r = await costOf('SHOPIFY-AT-PRICE');
  assert.equal(Number(r.price_ref), 29);
  assert.equal(r.price_ref_source, 'sales_gross');
});
await t('A2 a Shopify cost at the tag price is refused', async () => {
  const r = await costOf('SHOPIFY-AT-PRICE');
  assert.equal(Number(r.shopify_unit), 49, 'the candidate is still reported');
  assert.equal(r.cost_unit, null, 'but it is not the cost of record');
  assert.equal(r.cost_source, null);
  assert.deepEqual(r.rejected_sources, ['shopify']);
});
await t('A3 resolution falls through to the next plausible source', async () => {
  const r = await costOf('FALL-THROUGH');
  assert.equal(Number(r.landed_unit), 49);
  assert.equal(r.cost_source, 'fob', 'landed is above the tag, so the factory cost answers');
  assert.equal(Number(r.cost_unit), 6);
  assert.deepEqual(r.rejected_sources, ['landed']);
});
await t('A4 the fall-through follows the workspace order, not a fixed one', async () => {
  await db.exec(`update public.company_settings set product_cost_priority = array['shopify','landed','fob','silo'] where company_entity_id = '${CO}'`);
  const r = await costOf('AGREE-NOISE');
  // Shopify is first now, and impossible, so landed answers -- not a silent
  // fall back to the SILO default order.
  assert.equal(r.cost_source, 'landed');
  assert.equal(Number(r.cost_unit), 10);
  await db.exec(`update public.company_settings set product_cost_priority = null where company_entity_id = '${CO}'`);
});

// ── B. nothing plausible means no cost ──────────────────────────────────
await t('B1 the refused SKU is listed with nulls, not with the bad number', async () => {
  const r = (await rows()).find((x) => x.sku === 'SHOPIFY-AT-PRICE');
  assert.ok(r, 'the SKU is still listed');
  assert.equal(r.cost_unit, null);
  assert.equal(r.cogs, null);
  assert.equal(r.margin, null);
  assert.equal(Number(r.net_sales), 2353);
  assert.equal(Number(r.price_ref), 29);
  assert.deepEqual(r.rejected_sources, ['shopify']);
});
await t('B2 its revenue stays in net sales and leaves COGS', async () => {
  const s = await summary();
  // 2353 + 1400 + 1890 + 290 + 290 + 560 + 280 + 950
  assert.equal(Number(s.net_sales), 8013);
  assert.equal(Number(s.costed_skus), 5, 'FALL-THROUGH, DISCOUNTED, RATIO, AGREE-NOISE, CROSS');
  assert.equal(Number(s.no_cost_skus), 3, 'SHOPIFY-AT-PRICE, RATIO-OVER, PICKED');
  // 50*6 + 100*21.40 + 10*27.50 + 10*10 + 10*40
  assert.equal(Number(s.cogs), 3215);
});

// ── C. nothing to judge against ─────────────────────────────────────────
await t('C1 a SKU that never sold has no ticket price and is not judged', async () => {
  const r = await costOf('NO-SALES');
  assert.equal(r.price_ref, null);
  assert.equal(r.cost_source, 'shopify');
  assert.equal(Number(r.cost_unit), 80);
  assert.deepEqual(r.rejected_sources, []);
});

// ── D. gross, so a real loss is still a real loss ───────────────────────
await t('D1 a SKU sold below cost keeps its cost and its negative margin', async () => {
  const r = await costOf('DISCOUNTED');
  assert.equal(Number(r.price_ref), 68, 'judged against the tag, not the 18.90 it realised');
  assert.equal(r.cost_source, 'landed');
  assert.equal(Number(r.cost_unit), 21.4);
  assert.deepEqual(r.rejected_sources, []);
  const row = (await rows()).find((x) => x.sku === 'DISCOUNTED');
  assert.equal(Number(row.cogs), 2140);
  assert.equal(Number(row.margin), -250, 'the loss is reported, not guarded away');
});

// ── E. the workspace's own threshold ────────────────────────────────────
await t('E1 just under the tag passes at the default ratio', async () => {
  const r = await costOf('RATIO');
  assert.equal(Number(r.price_max_ratio), 1);
  assert.equal(r.cost_source, 'shopify');
  assert.equal(Number(r.cost_unit), 27.5);
});
await t('E2 just over the tag is refused at the default ratio', async () => {
  const r = await costOf('RATIO-OVER');
  assert.equal(r.cost_unit, null);
  assert.deepEqual(r.rejected_sources, ['shopify']);
});
await t('E3 a workspace that leaves room gets its own answer', async () => {
  await db.exec(`update public.company_settings set product_cost_max_price_ratio = 1.10 where company_entity_id = '${CO}'`);
  const over = await costOf('RATIO-OVER');
  assert.equal(over.cost_source, 'shopify', '30.45 is under 29 x 1.10');
  assert.equal(Number(over.cost_unit), 30.45);
  assert.equal(Number(over.price_max_ratio), 1.1);
  await db.exec(`update public.company_settings set product_cost_max_price_ratio = null where company_entity_id = '${CO}'`);
});
await t('E4 a workspace that insists on a margin gets that answer too', async () => {
  await db.exec(`update public.company_settings set product_cost_max_price_ratio = 0.90 where company_entity_id = '${CO}'`);
  const r = await costOf('RATIO');
  assert.equal(r.cost_unit, null, '27.50 is above 29 x 0.90');
  assert.deepEqual(r.rejected_sources, ['shopify']);
  await db.exec(`update public.company_settings set product_cost_max_price_ratio = null where company_entity_id = '${CO}'`);
});

// ── G. everything refused is named ──────────────────────────────────────
await t('G1 rejected_sources names a candidate the priority order never reached', async () => {
  // Default order is landed first, so Shopify's 49 is never consulted for
  // AGREE-NOISE -- and the rail still has to be able to show it as refused.
  const r = await costOf('AGREE-NOISE');
  assert.equal(r.cost_source, 'landed');
  assert.deepEqual(r.rejected_sources, ['shopify']);
});

// ── H. agreement is about usable numbers ────────────────────────────────
await t('H1 an impossible candidate is not a dissenting opinion', async () => {
  const r = await costOf('AGREE-NOISE');
  // landed 10 and fob 10 are the usable pair; Shopify's 49 is noise.
  assert.equal(r.agreement, 'agree');
});
await t('H2 a lone usable number is single, not agreement', async () => {
  assert.equal((await costOf('SHOPIFY-AT-PRICE')).agreement, 'none');
  assert.equal((await costOf('RATIO')).agreement, 'single');
});

// ── I. the page's filter and counter tell the same story ────────────────
await t('I1 above_price_skus counts every SKU with a refused candidate', async () => {
  const s = await summary();
  // SHOPIFY-AT-PRICE, FALL-THROUGH, RATIO-OVER, PICKED, AGREE-NOISE
  assert.equal(Number(s.above_price_skus), 5);
});
await t('I2 the above_price filter returns exactly those SKUs', async () => {
  const got = (await rows('above_price')).map((r) => r.sku).sort();
  assert.deepEqual(got, ['AGREE-NOISE', 'FALL-THROUGH', 'PICKED', 'RATIO-OVER', 'SHOPIFY-AT-PRICE']);
});
await t('I3 and the filter is not simply everything', async () => {
  const everything = (await rows()).length;
  const refused = (await rows('above_price')).length;
  assert.ok(refused < everything, `${refused} refused of ${everything} sold`);
});

// ── J. one tenant's prices judge only its own costs ─────────────────────
await t('J1 company A is judged against company A\'s ticket price', async () => {
  const r = await costOf('CROSS');
  assert.equal(Number(r.price_ref), 100);
  assert.equal(r.cost_source, 'shopify');
  assert.equal(Number(r.cost_unit), 40, '40 is well under A\'s own 100 tag');
});
await t('J2 company B is judged against its own, and refuses the same shape', async () => {
  await asCompany(CO_B);
  const r = await costOf('CROSS', CO_B);
  assert.equal(Number(r.price_ref), 20);
  assert.equal(Number(r.shopify_unit), 5);
  assert.equal(r.cost_source, 'shopify');
  await asCompany(CO);
});

// ── F. a person's pick still wins, and says so ──────────────────────────
await t('F1 a pick keeps a cost the guard would have refused', async () => {
  await db.query(`select public.set_product_cost('PICKED', 'shopify')`);
  const r = await costOf('PICKED');
  assert.equal(r.cost_source, 'shopify');
  assert.equal(Number(r.cost_unit), 49);
  assert.equal(r.cost_is_chosen, true);
  assert.equal(r.cost_above_price, true, 'and the row says the cost is above the tag');
});
await t('F2 automatic resolution can never set cost_above_price', async () => {
  for (const sku of ['FALL-THROUGH', 'DISCOUNTED', 'RATIO', 'AGREE-NOISE', 'CROSS', 'NO-SALES']) {
    const r = await costOf(sku);
    assert.equal(r.cost_above_price, false, `${sku} resolved automatically`);
  }
});
await t('F3 the chosen cost is counted in COGS again', async () => {
  const s = await summary();
  assert.equal(Number(s.costed_skus), 6);
  assert.equal(Number(s.chosen_skus), 1);
  assert.equal(Number(s.cogs), 3215 + 20 * 49);
  assert.equal(Number(s.above_price_skus), 5, 'the refused candidate is still named');
  // Review cycle 1: "above price" and "not used" are not the same count. The
  // page says one number is in use because a person chose it, and it can only
  // say that if the summary distinguishes them.
  assert.equal(Number(s.above_price_kept_skus), 1, 'exactly the one a person kept');
});
await t('F4 nothing is counted as kept where no pick kept it', async () => {
  await asCompany(CO_B);
  const s = await summary();
  assert.equal(Number(s.above_price_kept_skus), 0);
  await asCompany(CO);
});

// ── K. shape, grants and idempotency ────────────────────────────────────
await t('K1 the cost view reads as the caller', async () => {
  const v = await one(`select c.reloptions from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'v_product_cost'`);
  assert.ok((v.reloptions || []).some((o) => o === 'security_invoker=true'),
    'v_product_cost must be security_invoker');
});
await t('K2 the price table is readable but not writable from the browser', async () => {
  const g = await one(`select
      has_table_privilege('anon', 'public.product_price_ref', 'select') a,
      has_table_privilege('authenticated', 'public.product_price_ref', 'select') s,
      has_table_privilege('authenticated', 'public.product_price_ref', 'insert') i,
      has_table_privilege('authenticated', 'public.product_price_ref', 'update') u,
      has_table_privilege('authenticated', 'public.product_price_ref', 'delete') d,
      has_function_privilege('authenticated', 'public.refresh_product_price_ref(uuid,integer)', 'execute') f,
      relrowsecurity rls
    from pg_class where oid = 'public.product_price_ref'::regclass`);
  assert.equal(g.a, false, 'anon');
  assert.equal(g.s, true, 'a person reads their own workspace\'s prices');
  assert.equal(g.i, false, 'insert');
  assert.equal(g.u, false, 'update');
  assert.equal(g.d, false, 'delete');
  assert.equal(g.f, false, 'the refresh is the job\'s, not a caller\'s');
  assert.equal(g.rls, true, 'RLS is what scopes the read');
});
await t('K2b the read policy is scoped to the active company', async () => {
  const p = await all(`select polname, pg_get_expr(polqual, polrelid) q
    from pg_policy where polrelid = 'public.product_price_ref'::regclass and polcmd = 'r'`);
  assert.equal(p.length, 1);
  assert.match(p[0].q, /active_company_id/);
});
await t('K2c the nightly refresh is defined through the watched manifest', async () => {
  const j = await all(`select * from public.silo_cron_jobs_calls`);
  assert.equal(j.length, 1, 'defined once, and idempotently -- the file is applied twice above');
  assert.equal(j[0].job_key, 'product_price_ref_refresh');
  assert.match(j[0].command, /refresh_product_price_ref/);
});
await t('K3 the report functions kept their grants through the drop and recreate', async () => {
  const g = await one(`select
      has_function_privilege('anon', 'public.product_margin_rows(date,date,text,text,text,int,int,text[])', 'execute') a1,
      has_function_privilege('authenticated', 'public.product_margin_rows(date,date,text,text,text,int,int,text[])', 'execute') a2,
      has_function_privilege('anon', 'public.product_margin_summary(date,date,text[])', 'execute') b1,
      has_function_privilege('authenticated', 'public.product_margin_summary(date,date,text[])', 'execute') b2`);
  assert.equal(g.a1, false);
  assert.equal(g.a2, true);
  assert.equal(g.b1, false);
  assert.equal(g.b2, true);
});
await t('K4 the view keeps the column order 20261206050000 published', async () => {
  const cols = (await all(`select attname from pg_attribute
    where attrelid = 'public.v_product_cost'::regclass and attnum > 0 and not attisdropped
    order by attnum`)).map((r) => r.attname);
  // create or replace view may only ADD columns at the end; a reordering here
  // means the migration will fail to apply on production.
  assert.deepEqual(cols.slice(0, 22), [
    'company_entity_id', 'sku', 'landed_unit', 'fob_unit', 'shopify_unit', 'silo_unit',
    'freight_included', 'po_name', 'po_order_date', 'shopify_currency', 'shopify_seen_at',
    'shopify_shop_domain', 'decided_source', 'decided_unit', 'decided_at', 'decided_by',
    'priority', 'cost_source', 'cost_unit', 'cost_is_chosen', 'agreement', 'decision_stale',
  ]);
  for (const c of ['price_ref', 'price_ref_source', 'price_ref_last_day', 'price_max_ratio',
                   'rejected_sources', 'cost_above_price']) {
    assert.ok(cols.includes(c), `${c} is missing`);
  }
});
await t('K5 the migration carries no transaction of its own', async () => {
  const text = await readFile(new URL('../../supabase/migrations/20261207183000_cost_above_price_guard.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(text, /^\s*begin\s*;/im);
  assert.doesNotMatch(text, /^\s*commit\s*;/im);
});

await t('L1 a refresh for one workspace leaves the other\'s prices alone', async () => {
  const before = await one(`select count(*)::int c from public.product_price_ref where company_entity_id = '${CO_B}'`);
  assert.equal(before.c, 1, 'company B has its one priced SKU');
  await db.query(`select public.refresh_product_price_ref($1::uuid)`, [CO]);
  const after = await one(`select count(*)::int c from public.product_price_ref where company_entity_id = '${CO_B}'`);
  assert.equal(after.c, 1, 'and still has it after company A was recomputed');
});
await t('L2 a SKU that sold after the last refresh is not judged yet, and is after one', async () => {
  await db.exec(`insert into public.shopify_product_skus (company_entity_id, shop_domain, shopify_variant_id, sku, unit_cost, unit_cost_currency, unit_cost_seen_at)
    values ('${CO}','shop-one','v9','BRAND-NEW', 60.00, 'USD', now());
    insert into public.products_master (company_entity_id, sku, product_title) values ('${CO}','BRAND-NEW','Just started selling');
    insert into public.sales_by_day (company_entity_id, day_date, sku, shop_domain, total_quantity_sold, total_gross_sales, total_net_sales)
      values ('${CO}', current_date - 1, 'BRAND-NEW', 'shop-one', 5, 145, 140);`);
  const stale = await costOf('BRAND-NEW');
  assert.equal(stale.price_ref, null, 'no ticket price is known yet');
  assert.equal(Number(stale.cost_unit), 60, 'so the cost is taken at face value, not refused on a guess');
  await db.query(`select public.refresh_product_price_ref($1::uuid)`, [CO]);
  const fresh = await costOf('BRAND-NEW');
  assert.equal(Number(fresh.price_ref), 29);
  assert.equal(fresh.cost_unit, null, 'and once the price is known the cost is refused');
  assert.deepEqual(fresh.rejected_sources, ['shopify']);
});

await t('K6 the production verify_v2_schema predicates read this view correctly', async () => {
  // Run the deployment check's own expressions VERBATIM. They read the
  // DEPARSED view definition, which is not the text in the migration file, so
  // a predicate that looks right can still never match -- that is how
  // deployment-drift-check has gone red on a healthy database before.
  const v = await one(`select
    position('ticket_unit * c.max_ratio' in pg_get_viewdef(to_regclass('public.v_product_cost'))) ceiling,
    position('total_gross_sales' in pg_get_functiondef(to_regprocedure('public.refresh_product_price_ref(uuid,integer)'))) gross,
    position('company_entity_id' in pg_get_viewdef(to_regclass('public.v_product_cost'))) co,
    position('above_price_skus' in pg_get_functiondef(to_regprocedure('public.product_margin_summary(date,date,text[])'))) counter,
    position('above_price' in pg_get_functiondef(to_regprocedure('public.product_margin_rows(date,date,text,text,text,int,int,text[])'))) flt`);
  assert.ok(Number(v.ceiling) > 0, 'the ceiling expression must be findable in the stored view');
  assert.ok(Number(v.gross) > 0, 'the gross basis must be findable');
  assert.ok(Number(v.co) > 0, 'the company key must be findable');
  assert.ok(Number(v.counter) > 0, 'the summary counter must be findable');
  assert.ok(Number(v.flt) > 0, 'the rows filter must be findable');
});

// ---------------------------------------------------------------------------
console.log(`# cost-above-price guard on PostgreSQL${MUT ? ` (mutation: ${MUT})` : ''}`);
pass.forEach((n, i) => console.log(`ok ${i + 1} - ${n}`));
fail.forEach((n, i) => console.log(`not ok ${pass.length + i + 1} - ${n}`));
console.log(`1..${pass.length + fail.length}`);
if (fail.length) {
  console.error(`\n${fail.length} failed:`);
  fail.forEach((f) => console.error(`  - ${f}`));
  process.exit(1);
}
console.log(`\nAll ${pass.length} checks passed.`);
await db.close();
