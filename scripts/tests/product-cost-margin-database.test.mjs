// scripts/tests/product-cost-margin-database.test.mjs
//
// 20261206050000 on real PostgreSQL (PGlite), applied TWICE the way
// apply_all_post_merge.sql re-runs it. The migration file is run VERBATIM --
// the view, both report functions and set_product_cost are the ones that will
// be on production, not a paraphrase of them.
//
// The reason this is a database test and not a unit test: every way this
// feature can lie is a SQL decision. A cost that falls through to another
// SKU, a zero standing in for "not known", a pick that keeps answering after
// the number under it moved, a margin whose denominator quietly includes
// revenue it has no cost for -- none of those are visible from JavaScript,
// and each one makes the page confidently wrong.
//
// What this proves:
//   A  the four candidates resolve in the workspace's own priority order, and
//      a workspace that orders them differently gets a different cost of
//      record from the same rows
//   B  a SKU with no candidate has NO cost -- not zero, not a sibling's, not
//      an average -- and its revenue is excluded from COGS and margin while
//      still being counted in net sales and in costed_pct
//   C  landed cost with no freight/duty/misc allocation reports
//      freight_included = false, so the page cannot call a factory price
//      "landed" without saying so
//   D  agreement is single / agree / disagree / none against the workspace's
//      own tolerance
//   E  a pick wins over the priority order, and goes STALE when a candidate
//      moves beyond tolerance after it was made
//   F  set_product_cost refuses a source that has no number, records the
//      amounts the pick was made against, and queues a push as blocked_scope
//      (the Shopify app has no write_inventory scope yet) without failing
//   G  neither report function leaks another company's sales or costs
//   H  the write policies carry po_costing_can_write(), not is_admin_user(),
//      and anon holds nothing
//
// Mutations (CI runs each and requires the suite to FAIL):
//   PRODUCT_COST_DB_MUTATION=zerocost   a missing cost resolves to 0
//   PRODUCT_COST_DB_MUTATION=nostale    a pick never goes stale
//   PRODUCT_COST_DB_MUTATION=freightlie freight_included is always true
//   PRODUCT_COST_DB_MUTATION=countall   margin % is taken over ALL net sales
//   PRODUCT_COST_DB_MUTATION=opengate   anyone may write a pick
//   PRODUCT_COST_DB_MUTATION=crosstenant the margin join drops the company key

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.PRODUCT_COST_DB_MUTATION || '';
const MUTATIONS = {
  zerocost: [
    '      case when c.cost_unit is null then null else sold.units * c.cost_unit end as cogs,',
    '      sold.units * coalesce(c.cost_unit, 0) as cogs,',
  ],
  nostale: ['    r.decided_source is not null\n    and (', '    false\n    and ('],
  freightlie: [
    `  (coalesce(pcl.freight_alloc, 0) + coalesce(pcl.duty_alloc, 0)
     + coalesce(pcl.misc_alloc, 0)) > 0                        as freight_included,`,
    '  true                                                       as freight_included,',
  ],
  countall: [
    `              / sum(j.net_sales) filter (where j.cost_unit is not null) * 100 end as margin_pct,`,
    `              / sum(j.net_sales) * 100 end as margin_pct,`,
  ],
  opengate: ['    and public.po_costing_can_write()\n  );\n\ndrop policy if exists product_cost_pushes_select', '  );\n\ndrop policy if exists product_cost_pushes_select'],
  crosstenant: [
    `    left join public.v_product_cost c
      on c.sku = sold.sku and c.company_entity_id = (select public.active_company_id())
    left join public.products_master pm`,
    `    left join public.v_product_cost c
      on c.sku = sold.sku
    left join public.products_master pm`,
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
// The tables the migration builds on, with the columns it actually reads, and
// the two gate functions it calls. Everything else is the real file.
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
  total_quantity_sold numeric, total_net_sales numeric
);

-- The session's active company, the same shape active_company_id() has in
-- production (one uuid, decided outside the query).
create or replace function public.active_company_id() returns uuid
language sql stable as $$ select nullif(current_setting('silo.co', true), '')::uuid $$;

create or replace function public.po_costing_can_write() returns boolean
language sql stable as $$ select coalesce(current_setting('silo.canwrite', true), 'on') = 'on' $$;

create or replace function auth.uid() returns uuid
language sql stable as $$ select '${UID}'::uuid $$;

-- Called at the end of the migration; the real ones live on production.
create or replace function public.attach_stamp_company_entity_id_triggers() returns void
language sql as $$ select $$;
create or replace function public.refresh_chat_schema_catalog() returns void
language sql as $$ select $$;

create role authenticated;
create role anon;
`);

let sql = await readFile(new URL('../../supabase/migrations/20261206050000_product_cost_and_margin.sql', import.meta.url), 'utf8');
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

// Applied twice: apply_all_post_merge.sql re-runs every file, so anything not
// idempotent breaks production the next time that script is run.
await db.exec(sql);
await db.exec(sql);

// ---------------------------------------------------------------------------
// Seed. Five SKUs, each a different shape of the same question.
// ---------------------------------------------------------------------------
await db.exec(`
insert into public.po_headers (id, company_entity_id, po_name, order_date) values
  ('aaaaaaaa-0000-4000-8000-000000000001', '${CO}', 'PO-1', date '2026-11-01');

-- LANDED-FREIGHT: landed carries real freight
insert into public.po_lines (id, company_entity_id, po_header_id, sku_snapshot, unit_cost, created_at) values
  ('bbbbbbbb-0000-4000-8000-000000000001','${CO}','aaaaaaaa-0000-4000-8000-000000000001','WITH-FREIGHT', 10, now()),
  ('bbbbbbbb-0000-4000-8000-000000000002','${CO}','aaaaaaaa-0000-4000-8000-000000000001','NO-FREIGHT',  10, now()),
  ('bbbbbbbb-0000-4000-8000-000000000003','${CO}','aaaaaaaa-0000-4000-8000-000000000001','FOB-ONLY',     7, now());

insert into public.po_costing_lines (company_entity_id, po_line_id, fob_unit, landed_unit, freight_alloc, duty_alloc, misc_alloc) values
  ('${CO}','bbbbbbbb-0000-4000-8000-000000000001', 10, 12.50, 2.50, 0, 0),
  ('${CO}','bbbbbbbb-0000-4000-8000-000000000002', 10, 10.00, 0, 0, 0);

insert into public.shopify_product_skus (company_entity_id, shop_domain, shopify_variant_id, sku, unit_cost, unit_cost_currency, unit_cost_seen_at) values
  ('${CO}','shop-one','v1','WITH-FREIGHT', 12.60, 'USD', now()),
  ('${CO}','shop-one','v2','NO-FREIGHT',   14.00, 'USD', now()),
  ('${CO}','shop-one','v3','SHOPIFY-ONLY',  5.00, 'USD', now()),
  ('${CO_B}','shop-b','vb1','WITH-FREIGHT', 99.00, 'USD', now());

insert into public.products_master (company_entity_id, sku, product_title, unit_cost) values
  ('${CO}','WITH-FREIGHT','With freight', null),
  ('${CO}','NO-FREIGHT','No freight', null),
  ('${CO}','FOB-ONLY','Fob only', null),
  ('${CO}','SHOPIFY-ONLY','Shopify only', null),
  ('${CO}','NO-COST','No cost at all', null),
  ('${CO_B}','WITH-FREIGHT','Other company', null);

insert into public.sales_by_day (company_entity_id, day_date, sku, shop_domain, total_quantity_sold, total_net_sales) values
  ('${CO}', date '2026-12-01', 'WITH-FREIGHT', 'shop-one', 100, 4000),
  ('${CO}', date '2026-12-01', 'NO-FREIGHT',   'shop-one',  50, 2000),
  ('${CO}', date '2026-12-01', 'FOB-ONLY',     'shop-two',  10,  300),
  ('${CO}', date '2026-12-01', 'NO-COST',      'shop-one', 200, 9000),
  ('${CO_B}', date '2026-12-01', 'WITH-FREIGHT','shop-b',  999, 99999);
`);

const asCompany = async (co) => db.exec(`set silo.co = '${co}'`);
await asCompany(CO);
const costOf = async (sku, co = CO) => one(
  `select * from public.v_product_cost where company_entity_id = $1 and sku = $2`, [co, sku]);

// ── A. priority order, and that it is the workspace's own ────────────────
await t('A1 landed wins by default', async () => {
  const r = await costOf('WITH-FREIGHT');
  assert.equal(r.cost_source, 'landed');
  assert.equal(Number(r.cost_unit), 12.5);
});
await t('A2 factory cost is used when nothing was costed', async () => {
  const r = await costOf('FOB-ONLY');
  assert.equal(r.cost_source, 'fob');
  assert.equal(Number(r.cost_unit), 7);
});
await t('A3 Shopify fills what purchasing never costed', async () => {
  const r = await costOf('SHOPIFY-ONLY');
  assert.equal(r.cost_source, 'shopify');
  assert.equal(Number(r.cost_unit), 5);
});
await t('A4 a workspace that trusts Shopify first gets Shopify first', async () => {
  await db.exec(`update public.company_settings set product_cost_priority = array['shopify','landed','fob','silo'] where company_entity_id = '${CO}'`);
  const r = await costOf('WITH-FREIGHT');
  assert.equal(r.cost_source, 'shopify');
  assert.equal(Number(r.cost_unit), 12.6);
  await db.exec(`update public.company_settings set product_cost_priority = null where company_entity_id = '${CO}'`);
});

// ── B. no cost means no cost ─────────────────────────────────────────────
await t('B1 a SKU with no candidate has no cost at all', async () => {
  const r = await costOf('NO-COST');
  // Not in the view at all, or in it with a null cost -- never a number.
  assert.ok(r == null || r.cost_unit == null, `expected no cost, got ${r && r.cost_unit}`);
});
await t('B2 its revenue is counted in net sales but not in margin', async () => {
  const s = await one(`select * from public.product_margin_summary(date '2026-11-01', date '2026-12-31')`);
  assert.equal(Number(s.net_sales), 15300);          // 4000 + 2000 + 300 + 9000
  assert.equal(Number(s.costed_net_sales), 6300);    // the 9000 has no cost
  assert.equal(Number(s.no_cost_skus), 1);
  // 12.50*100 + 10*50 + 7*10 = 1250 + 500 + 70
  assert.equal(Number(s.cogs), 1820);
  assert.equal(Number(s.margin), 4480);
  // margin % is over the COUNTED base, not over everything sold
  assert.equal(Number(s.margin_pct).toFixed(2), '71.11');
  assert.equal(Number(s.costed_pct).toFixed(2), '41.18');
});
await t('B3 the uncosted row is still listed, with nulls not zeros', async () => {
  const rows = await all(`select * from public.product_margin_rows(date '2026-11-01', date '2026-12-31')`);
  const r = rows.find((x) => x.sku === 'NO-COST');
  assert.ok(r, 'the uncosted SKU is listed');
  assert.equal(r.cost_unit, null);
  assert.equal(r.cogs, null);
  assert.equal(r.margin, null);
  assert.equal(r.margin_pct, null);
  assert.equal(Number(r.net_sales), 9000);
});

// ── C. freight honesty ───────────────────────────────────────────────────
await t('C1 landed with an allocation says freight is included', async () => {
  assert.equal((await costOf('WITH-FREIGHT')).freight_included, true);
});
await t('C2 landed with no allocation says it is not', async () => {
  assert.equal((await costOf('NO-FREIGHT')).freight_included, false);
});

// ── D. agreement ─────────────────────────────────────────────────────────
await t('D1 two numbers far apart disagree', async () => {
  assert.equal((await costOf('NO-FREIGHT')).agreement, 'disagree');   // 10 vs 14
});
await t('D2 one number on its own is single, not agreement', async () => {
  assert.equal((await costOf('SHOPIFY-ONLY')).agreement, 'single');
});
await t('D3 numbers inside the workspace tolerance agree', async () => {
  await db.exec(`update public.company_settings set product_cost_tolerance_pct = 50 where company_entity_id = '${CO}'`);
  assert.equal((await costOf('NO-FREIGHT')).agreement, 'agree');
  await db.exec(`update public.company_settings set product_cost_tolerance_pct = null where company_entity_id = '${CO}'`);
});

// ── E / F. the pick ──────────────────────────────────────────────────────
await t('F1 a source with no number is refused by name', async () => {
  await assert.rejects(
    () => db.query(`select public.set_product_cost('SHOPIFY-ONLY', 'landed')`),
    /no landed cost to choose/,
  );
});
await t('E1 a pick wins over the priority order', async () => {
  await db.query(`select public.set_product_cost('WITH-FREIGHT', 'shopify', null, true)`);
  const r = await costOf('WITH-FREIGHT');
  assert.equal(r.cost_source, 'shopify');
  assert.equal(Number(r.cost_unit), 12.6);
  assert.equal(r.cost_is_chosen, true);
  assert.equal(r.decision_stale, false);
});
await t('F2 the pick records what it was decided against', async () => {
  const d = await one(`select * from public.product_cost_decisions where sku = 'WITH-FREIGHT' order by decided_at desc limit 1`);
  assert.equal(Number(d.seen_landed), 12.5);
  assert.equal(Number(d.seen_shopify), 12.6);
  assert.equal(d.decided_by, UID);
});
await t('F3 a push with no scope is recorded, not failed', async () => {
  const p = await one(`select * from public.product_cost_pushes where sku = 'WITH-FREIGHT' order by requested_at desc limit 1`);
  assert.equal(p.state, 'blocked_scope');
  assert.match(p.reason, /write_inventory/);
  assert.equal(p.completed_at, null);
});
await t('F4 no push row is written when none was asked for', async () => {
  await db.query(`select public.set_product_cost('FOB-ONLY', 'fob')`);
  const n = await one(`select count(*)::int c from public.product_cost_pushes where sku = 'FOB-ONLY'`);
  assert.equal(n.c, 0);
});
await t('E2 the pick goes stale when the number under it moves', async () => {
  await db.exec(`update public.shopify_product_skus set unit_cost = 19.90 where sku = 'WITH-FREIGHT' and company_entity_id = '${CO}'`);
  const r = await costOf('WITH-FREIGHT');
  assert.equal(r.decision_stale, true, 'a moved candidate makes the pick stale');
  // ...and the pick still answers until a person looks at it again, rather
  // than silently switching to the new number.
  assert.equal(Number(r.cost_unit), 12.6);
  await db.exec(`update public.shopify_product_skus set unit_cost = 12.60 where sku = 'WITH-FREIGHT' and company_entity_id = '${CO}'`);
});
await t('E3 a small move inside tolerance is not stale', async () => {
  await db.exec(`update public.shopify_product_skus set unit_cost = 12.61 where sku = 'WITH-FREIGHT' and company_entity_id = '${CO}'`);
  assert.equal((await costOf('WITH-FREIGHT')).decision_stale, false);
  await db.exec(`update public.shopify_product_skus set unit_cost = 12.60 where sku = 'WITH-FREIGHT' and company_entity_id = '${CO}'`);
});
await t('E4 the history is kept, not overwritten', async () => {
  await db.query(`select public.set_product_cost('WITH-FREIGHT', 'landed')`);
  const n = await one(`select count(*)::int c from public.product_cost_decisions where sku = 'WITH-FREIGHT'`);
  assert.ok(n.c >= 2, `expected the earlier pick to survive, found ${n.c}`);
  assert.equal((await costOf('WITH-FREIGHT')).cost_source, 'landed');
});

// ── G. one company's numbers ─────────────────────────────────────────────
await t('G1 the other company\'s sales are not in this company\'s margin', async () => {
  const s = await one(`select * from public.product_margin_summary(date '2026-11-01', date '2026-12-31')`);
  assert.ok(Number(s.net_sales) < 99999, 'company B\'s $99,999 is not here');
});
await t('G2 nor is its cost for the same SKU', async () => {
  const rows = await all(`select * from public.product_margin_rows(date '2026-11-01', date '2026-12-31')`);
  const r = rows.find((x) => x.sku === 'WITH-FREIGHT');
  assert.ok(Number(r.shopify_unit) !== 99, 'company B\'s $99 Shopify cost is not used here');
  assert.equal(Number(r.shopify_unit), 12.6);
});
await t('G3 the other company sees its own', async () => {
  await asCompany(CO_B);
  const rows = await all(`select * from public.product_margin_rows(date '2026-11-01', date '2026-12-31')`);
  const r = rows.find((x) => x.sku === 'WITH-FREIGHT');
  assert.ok(r, 'company B has its own row');
  assert.equal(Number(r.shopify_unit), 99);
  await asCompany(CO);
});

// ── H. the gates ─────────────────────────────────────────────────────────
await t('H1 writing a pick is purchasing/finance authority, not is_admin_user()', async () => {
  const p = await all(`select polname, pg_get_expr(polwithcheck, polrelid) chk
    from pg_policy where polrelid = 'public.product_cost_decisions'::regclass and polcmd = 'a'`);
  assert.equal(p.length, 1);
  assert.match(p[0].chk, /po_costing_can_write/);
  assert.doesNotMatch(p[0].chk, /is_admin_user/);
  assert.match(p[0].chk, /active_company_id/);
});
await t('H2 the gate is a real predicate, and refuses when it is false', async () => {
  await db.exec(`set silo.canwrite = 'off'`);
  const can = await one(`select public.po_costing_can_write() w`);
  assert.equal(can.w, false);
  // set_product_cost runs as the CALLER, so the policy above is what refuses
  // -- a definer function here would hand the gate away to everyone.
  const def = await one(`select p.prosecdef d from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'set_product_cost'`);
  assert.equal(def.d, false, 'set_product_cost must not be security definer');
  await db.exec(`set silo.canwrite = 'on'`);
});

await t('H3 anon holds nothing on either table', async () => {
  for (const tbl of ['product_cost_decisions', 'product_cost_pushes']) {
    const g = await one(`select has_table_privilege('anon', 'public.${tbl}', 'select') s,
                                has_table_privilege('anon', 'public.${tbl}', 'insert') i`);
    assert.equal(g.s, false, `${tbl} select`);
    assert.equal(g.i, false, `${tbl} insert`);
  }
});
await t('H4 the report functions are not callable by anon', async () => {
  const g = await one(`select
      has_function_privilege('anon', 'public.product_margin_rows(date,date,text,text,text,int,int,text[])', 'execute') a,
      has_function_privilege('authenticated', 'public.product_margin_rows(date,date,text,text,text,int,int,text[])', 'execute') b`);
  assert.equal(g.a, false);
  assert.equal(g.b, true);
});
await t('H5 both views read as the caller, so RLS applies through them', async () => {
  const v = await all(`select c.relname, c.reloptions from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in ('v_product_cost','v_product_cost_po','v_product_cost_shopify')`);
  assert.equal(v.length, 3);
  for (const row of v) {
    assert.ok((row.reloptions || []).some((o) => o === 'security_invoker=true'),
      `${row.relname} must be security_invoker`);
  }
});

// ── I. the production verify predicates read clean ──────────────────────
// Run verbatim, sliced from this check's own marker to the end of its block,
// so a predicate that can never be true is caught here rather than by turning
// the nightly drift check red.
await t('I1 verify_v2_schema.sql says ok for this migration', async () => {
  const verify = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const start = verify.indexOf('    -- 20261206050000 — product margin.');
  assert.ok(start > 0, 'the checks are in verify_v2_schema.sql');
  const end = verify.indexOf("    else 'ok'", start);
  assert.ok(end > start, 'and the block ends where this check ends');
  const arms = verify.slice(start, end);
  const row = await one(`select case\n${arms}\n else 'ok' end as status`);
  assert.equal(row.status, 'ok');
});

// ---------------------------------------------------------------------------
console.log(`\n  product-cost-margin: ${pass.length}/${pass.length + fail.length} passed`);
for (const f of fail) console.error(`  FAIL ${f}`);
process.exit(fail.length ? 1 : 0);
