// scripts/tests/marketing-mer-pushdown-database.test.mjs
//
// 20261208110000 on real PostgreSQL (PGlite). The original view
// (20260810230000) is applied first and its output MATERIALISED into a table;
// the new file is then applied over it and the two are compared row for row.
// Both migration files run VERBATIM, and the new one twice, the way
// apply_all_post_merge.sql re-runs every file.
//
// Why a database test: this change makes a read 68x faster by changing the
// SHAPE of an aggregate, and the numbers are the whole point of the view --
// `report-tieouts-nightly.yml` reconciles paid spend against it. Every way a
// UNION ALL plus GROUP BY can differ from a FULL OUTER JOIN is invisible from
// JavaScript: a day present on one side only, a zero that should be a zero and
// not a NULL, a bigint that becomes numeric, a company key dropped from the
// grouping, a slug that stops matching.
//
// What this proves:
//   A  the new view returns EXACTLY the old view's rows -- every column, every
//      (company, day), both directions of `except` empty
//   B  a day with spend and no online revenue, and a day with revenue and no
//      spend, both still appear, with 0 on the other side and never NULL
//   C  the column names, order and types are unchanged (online_order_lines is
//      still bigint, which sum() would have made numeric)
//   D  one company's spend never lands on another company's revenue row
//   E  retail and warehouse locations stay out of online revenue, and the
//      location join still matches on the SLUGIFIED code the sync writes
//   F  GA4 rows are still excluded from blended spend
//   G  a filter on day_date reaches BOTH base tables, which is the entire
//      point: the plan carries the qual below the aggregate, not above a join
//   H  the view is security_invoker, anon holds nothing, and the file is
//      idempotent
//   I  the drift fragment reports OK here, and names each break
//
// Mutations (CI runs each and requires the suite to FAIL):
//   MER_PUSHDOWN_MUTATION=nozerofill     a one-sided day reports NULL, not 0
//   MER_PUSHDOWN_MUTATION=linesnumeric   online_order_lines stops being bigint
//   MER_PUSHDOWN_MUTATION=groupbyday     the grouping drops the company
//   MER_PUSHDOWN_MUTATION=crosscompany   the location join drops the company key
//   MER_PUSHDOWN_MUTATION=anylocation    revenue is no longer online-only
//   MER_PUSHDOWN_MUTATION=rawlocation    the join stops slugifying the code
//   MER_PUSHDOWN_MUTATION=ga4counted     GA4 rows are counted as spend
//   MER_PUSHDOWN_MUTATION=fulljoinagain  the old full-join shape returns
//   MER_PUSHDOWN_MUTATION=nozerofillonline a sales row with no amounts reports NULL revenue
//   MER_PUSHDOWN_MUTATION=anonkept       anon keeps the SELECT it holds today
//
// The migration's `grant select … to authenticated, service_role` has NO
// mutation on purpose: it is idempotent insurance, and removing it changes
// nothing, because `create or replace view` keeps the grant the relation
// already holds. That preservation is the property H2 pins.
//
// Two of those -- linesnumeric and groupbyday -- are refused by PostgreSQL
// itself: `create or replace view` will not change a column's type, and a
// grouping that drops company_entity_id leaves it ungrouped. The file does not
// apply, the suite exits non-zero, and that is the detection.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.MER_PUSHDOWN_MUTATION || '';
const MUTATIONS = {
  anonkept: [
    `revoke all on public.v_marketing_mer_daily from public, anon, authenticated, service_role;`,
    `revoke all on public.v_marketing_mer_daily from public, authenticated, service_role;`,
  ],
  nozerofill: [
    `  coalesce(sum(t.ad_spend), 0)                     as ad_spend,`,
    `  sum(t.ad_spend)                                  as ad_spend,`,
  ],
  nozerofillonline: [
    `  coalesce(sum(t.online_net_sales), 0)             as online_net_sales,`,
    `  sum(t.online_net_sales)                          as online_net_sales,`,
  ],
  linesnumeric: [
    `  coalesce(sum(t.online_order_lines), 0)::bigint   as online_order_lines`,
    `  coalesce(sum(t.online_order_lines), 0)           as online_order_lines`,
  ],
  groupbyday: [
    `group by t.company_entity_id, t.day_date;`,
    `group by t.day_date, t.day_date;`,
  ],
  crosscompany: [
    `  join public.locations l
    on l.company_entity_id = s.company_entity_id
   and l.store_type = 'online'`,
    `  join public.locations l
    on l.store_type = 'online'`,
  ],
  anylocation: [
    `   and l.store_type = 'online'`,
    `   and l.store_type is not null`,
  ],
  rawlocation: [
    `   and nullif(btrim(regexp_replace(lower(coalesce(nullif(l.location_code, ''), l.location_name)), '[^a-z0-9]+', '_', 'g'), '_'), '')
       = s.location_tag`,
    `   and coalesce(nullif(l.location_code, ''), l.location_name) = s.location_tag`,
  ],
  ga4counted: [
    `  where k.platform <> 'ga4'`,
    `  where k.platform is not null`,
  ],
  fulljoinagain: [
    `group by t.company_entity_id, t.day_date;`,
    `group by t.company_entity_id, t.day_date
having true;`,
  ],
};
if (MUT && !MUTATIONS[MUT]) { console.error(`Unknown mutation ${MUT}`); process.exit(3); }

const db = new PGlite();
const CO = '11111111-1111-1111-1111-111111111111';
const CO_B = '22222222-2222-2222-2222-222222222222';

const fail = [];
const pass = [];
const t = async (name, fn) => {
  try { await fn(); pass.push(name); }
  catch (e) { fail.push(`${name}: ${e.message}`); }
};
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const all = async (sql, params = []) => (await db.query(sql, params)).rows;

// ---------------------------------------------------------------------------
// The three tables the view reads, with the columns it reads.
// ---------------------------------------------------------------------------
await db.exec(`
create table public.marketing_kpis_daily (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null,
  day_date date not null,
  platform text not null,
  spend numeric,
  conversions numeric,
  conversion_value numeric
);
create table public.sales_by_day (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null,
  day_date date not null,
  sku text,
  location_tag text,
  total_net_sales numeric,
  total_orders integer
);
create table public.locations (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null,
  location_code text,
  location_name text,
  store_type text
);
create role authenticated;
create role anon;
create role service_role;
grant select on public.marketing_kpis_daily, public.sales_by_day, public.locations to authenticated;
`);

// ---------------------------------------------------------------------------
// Seven shapes of the same question, in two tenants. The slug cases matter:
// the sync writes slugify(code || name), so a code with punctuation or spaces
// only joins through the regexp.
// ---------------------------------------------------------------------------
await db.exec(`
insert into public.locations (company_entity_id, location_code, location_name, store_type) values
  ('${CO}',   'Online Store', 'Online',    'online'),
  ('${CO}',   'TX-01',        'Texas',     'retail'),
  ('${CO}',   null,           'Warehouse', 'warehouse'),
  ('${CO_B}', 'web',          'Web',       'online'),
  -- The SAME slug as company A's online store, in another tenant: a location
  -- join that dropped the company key would match A's sales to this row too.
  ('${CO_B}', 'Online Store', 'Online',    'online');

insert into public.marketing_kpis_daily (company_entity_id, day_date, platform, spend, conversions, conversion_value) values
  ('${CO}',   current_date - 3, 'meta',   100.50, 4, 900),
  ('${CO}',   current_date - 3, 'google',  49.50, 2, 300),
  ('${CO}',   current_date - 3, 'ga4',    999.00, 9, 999),   -- directional, never spend
  ('${CO}',   current_date - 2, 'meta',   200.00, 5, 1100),  -- spend, no online revenue
  ('${CO}',   current_date - 7, 'meta',   null,   null, null),  -- a platform row with no amounts
  ('${CO_B}', current_date - 3, 'meta',    10.00, 1, 20);

insert into public.sales_by_day (company_entity_id, day_date, sku, location_tag, total_net_sales, total_orders) values
  ('${CO}',   current_date - 3, 'A', 'online_store', 400.00, 1),
  ('${CO}',   current_date - 3, 'B', 'online_store', 150.00, 1),
  ('${CO}',   current_date - 3, 'C', 'tx_01',        777.00, 1),  -- retail, excluded
  ('${CO}',   current_date - 1, 'A', 'online_store', 320.00, 2),  -- revenue, no spend
  ('${CO}',   current_date - 9, 'A', 'online_store', 500.00, 1),  -- outside a 5-day window
  ('${CO}',   current_date - 3, 'D', 'Online Store', 999.00, 1),  -- unslugified: matches nothing
  ('${CO_B}', current_date - 3, 'A', 'web',           60.00, 1),
  -- An online sale row with no amounts, on a day with no ad spend: the only
  -- shape in which the revenue side's own zero-fill is load-bearing.
  -- total_net_sales is nullable and nothing stops a sync writing one.
  ('${CO}',   current_date - 6, 'E', 'online_store', null,    null);
`);

// The ORIGINAL view, verbatim, and its answer kept as a table.
const before = await readFile(
  new URL('../../supabase/migrations/20260810230000_marketing_mer_view.sql', import.meta.url), 'utf8');
await db.exec(before);
// Production's copy of this view carries BOTH of these at the FULL arwdDxtm
// default, because
// 20260810230000 granted nothing and so took Supabase's defaults -- measured
// 2026-12-08: {postgres=…,anon=…,authenticated=…,service_role=…}. And
// `create or replace view` keeps a relation's ACL where a drop and create
// would lose it, so the fixture has to start where production is or H2 proves
// nothing: anon has to be REVOKED by the migration, and authenticated's grant
// has to survive it.
await db.exec(`grant all on public.v_marketing_mer_daily to authenticated, anon`);
await db.exec(`create table public.mer_before as select * from public.v_marketing_mer_daily`);
const beforeCols = await all(
  `select a.attname, a.atttypid::regtype::text as typ from pg_attribute a
    where a.attrelid = to_regclass('public.v_marketing_mer_daily') and a.attnum > 0 and not a.attisdropped
    order by a.attnum`);

let sql = await readFile(
  new URL('../../supabase/migrations/20261208110000_marketing_mer_daily_pushdown.sql', import.meta.url), 'utf8');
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
// fulljoinagain is the one mutation that cannot be a text swap inside the new
// file: it is the OLD file, applied after it.
if (MUT === 'fulljoinagain') {
  await db.exec(sql);
  await db.exec(before);
} else {
  await db.exec(sql);
  await db.exec(sql);
}

const rows = async (rel) => all(
  `select company_entity_id, day_date, ad_spend, platform_conversions,
          platform_conv_value, online_net_sales, online_order_lines
     from ${rel} order by company_entity_id, day_date`);

// ── A. the same rows ─────────────────────────────────────────────────────
await t('A1 every row of the old answer is in the new one, and the other way', async () => {
  const onlyOld = await all(
    `select * from (select * from public.mer_before except select * from public.v_marketing_mer_daily) d`);
  const onlyNew = await all(
    `select * from (select * from public.v_marketing_mer_daily except select * from public.mer_before) d`);
  assert.deepEqual(onlyOld, [], 'the new view lost rows the old one returned');
  assert.deepEqual(onlyNew, [], 'the new view invented rows');
});
await t('A2 and the same number of them', async () => {
  const a = await one(`select count(*)::int as c from public.mer_before`);
  const b = await one(`select count(*)::int as c from public.v_marketing_mer_daily`);
  assert.equal(b.c, a.c);
  assert.ok(a.c > 0, 'the fixture produced no rows at all');
});

// ── B. a day on one side only ────────────────────────────────────────────
await t('B1 spend with no online revenue reports 0 revenue, not NULL', async () => {
  const r = (await rows('public.v_marketing_mer_daily'))
    .find((x) => x.company_entity_id === CO && Number(x.ad_spend) === 200);
  assert.ok(r, 'the spend-only day is missing');
  assert.equal(Number(r.online_net_sales), 0);
  assert.equal(Number(r.online_order_lines), 0);
  assert.notEqual(r.online_net_sales, null);
});
await t('B2 online revenue with no spend reports 0 spend, not NULL', async () => {
  const r = (await rows('public.v_marketing_mer_daily'))
    .find((x) => x.company_entity_id === CO && Number(x.online_net_sales) === 320);
  assert.ok(r, 'the revenue-only day is missing');
  assert.equal(Number(r.ad_spend), 0);
  assert.equal(Number(r.platform_conversions), 0);
  assert.notEqual(r.ad_spend, null);
});
await t('B2b a platform row with no amounts reports 0, not NULL', async () => {
  // marketing_kpis_daily.spend is nullable, and sum() of one NULL is NULL --
  // the zero-fill is what keeps a reader from dividing by NULL.
  const r = await one(
    `select * from public.v_marketing_mer_daily
      where company_entity_id = $1 and day_date = current_date - 7`, [CO]);
  assert.ok(r, 'the amount-less day is missing');
  assert.equal(Number(r.ad_spend), 0);
  assert.notEqual(r.ad_spend, null);
  assert.notEqual(r.platform_conversions, null);
});
await t('B2c an online row with no amounts reports 0 revenue, not NULL', async () => {
  const r = await one(
    `select * from public.v_marketing_mer_daily
      where company_entity_id = $1 and day_date = current_date - 6`, [CO]);
  assert.ok(r, 'the amount-less online day is missing');
  assert.equal(Number(r.online_net_sales), 0);
  assert.notEqual(r.online_net_sales, null, 'the page would render a blank MER');
  assert.equal(Number(r.online_order_lines), 0);
  assert.notEqual(r.online_order_lines, null);
});
await t('B3 a day with both sides sums each side once', async () => {
  const r = (await rows('public.v_marketing_mer_daily'))
    .find((x) => x.company_entity_id === CO && Number(x.online_net_sales) === 550);
  assert.ok(r, 'the two online lines did not land on one day');
  assert.equal(Number(r.ad_spend), 150, 'meta + google, and GA4 left out');
  assert.equal(Number(r.platform_conversions), 6);
  assert.equal(Number(r.online_order_lines), 2);
});

// ── C. the contract ──────────────────────────────────────────────────────
await t('C1 the columns are unchanged, in order and type', async () => {
  const after = await all(
    `select a.attname, a.atttypid::regtype::text as typ from pg_attribute a
      where a.attrelid = to_regclass('public.v_marketing_mer_daily') and a.attnum > 0 and not a.attisdropped
      order by a.attnum`);
  assert.deepEqual(after, beforeCols);
  assert.equal(after[6].attname, 'online_order_lines');
  assert.equal(after[6].typ, 'bigint', 'sum(bigint) is numeric -- the cast is what keeps this');
});

// ── D. two tenants ───────────────────────────────────────────────────────
await t('D1 one company\'s spend never meets another\'s revenue', async () => {
  const b = (await rows('public.v_marketing_mer_daily')).filter((x) => x.company_entity_id === CO_B);
  assert.equal(b.length, 1);
  assert.equal(Number(b[0].ad_spend), 10);
  assert.equal(Number(b[0].online_net_sales), 60, "company B's own online sale, and only that");
});

// ── E. which location is online ──────────────────────────────────────────
await t('E1 retail and warehouse sales are not online revenue', async () => {
  const total = await one(
    `select coalesce(sum(online_net_sales), 0) as s from public.v_marketing_mer_daily where company_entity_id = $1`, [CO]);
  assert.equal(Number(total.s), 1370, '400 + 150 + 320 + 500, with the 777 retail line excluded');
});
await t('E2 the join matches the SLUGIFIED code the sync writes', async () => {
  // The sync writes slugify('Online Store') = 'online_store', so the locations
  // side has to be slugified too: a raw comparison matches nothing and online
  // revenue is silently zero. The fixture also holds one unslugified tag
  // ('Online Store'), which must match NOTHING -- a join that stopped
  // slugifying would pick that row up instead.
  const r = (await rows('public.v_marketing_mer_daily'))
    .filter((x) => x.company_entity_id === CO && Number(x.online_net_sales) > 0);
  assert.ok(r.length >= 3, 'the slug join matched nothing');
  const total = await one(
    `select coalesce(sum(online_net_sales), 0) as s from public.v_marketing_mer_daily where company_entity_id = $1`, [CO]);
  assert.equal(Number(total.s), 1370, 'the unslugified tag was counted');
});

// ── F. GA4 ───────────────────────────────────────────────────────────────
await t('F1 GA4 is not billed, so it is not spend', async () => {
  const total = await one(
    `select coalesce(sum(ad_spend), 0) as s from public.v_marketing_mer_daily where company_entity_id = $1`, [CO]);
  assert.equal(Number(total.s), 350, "100.50 + 49.50 + 200, with GA4's 999 left out");
});

// ── G. the pushdown itself ───────────────────────────────────────────────
await t('G1 a day filter reaches BOTH base tables, below the aggregate', async () => {
  const plan = (await all(
    `explain select day_date, ad_spend, online_net_sales
       from public.v_marketing_mer_daily
      where day_date >= current_date - 5`)).map((r) => Object.values(r)[0]).join('\n');
  // The qual appears once per branch, under the aggregate -- not once above a
  // join. On a fixture this small the scans are sequential; what is being
  // asserted is WHERE the filter is applied, which is the whole change.
  const quals = plan.split('\n').filter((l) => /day_date >=/.test(l));
  assert.equal(quals.length, 2, `the filter was not pushed into both branches:\n${plan}`);
  assert.ok(!/Full Join/i.test(plan), plan);
  const agg = plan.split('\n').findIndex((l) => /Aggregate|GroupAggregate/.test(l));
  const firstQual = plan.split('\n').findIndex((l) => /day_date >=/.test(l));
  assert.ok(agg >= 0 && firstQual > agg, `the filter is applied above the aggregate:\n${plan}`);
});
await t('G2 the filtered answer is the right answer', async () => {
  const r = await all(
    `select day_date, ad_spend, online_net_sales from public.v_marketing_mer_daily
      where company_entity_id = $1 and day_date >= current_date - 5 order by day_date`, [CO]);
  assert.equal(r.length, 3, 'three days in the window: -3, -2, -1');
  assert.equal(Number(r[0].online_net_sales), 550);
  assert.equal(Number(r[2].online_net_sales), 320);
});

// ── H. the boundary and idempotence ──────────────────────────────────────
await t('H1 the view is security_invoker, so RLS still scopes it', async () => {
  const v = await one(`select reloptions::text as o from pg_class where relname = 'v_marketing_mer_daily'`);
  assert.ok(String(v.o).includes('security_invoker=true'), `${v.o}`);
});
await t('H2 anon is revoked, and the page\'s grant survived the replace', async () => {
  const an = await one(
    `select has_table_privilege('anon', to_regclass('public.v_marketing_mer_daily'), 'select') as ok`);
  assert.equal(an.ok, false, 'anon still holds the SELECT it holds on production today');
  const au = await one(
    `select has_table_privilege('authenticated', to_regclass('public.v_marketing_mer_daily'), 'select') as ok`);
  assert.equal(au.ok, true, 'the rewrite dropped the grant the page needs');
  // And the ACL now says only what is true: SELECT, not the whole default set.
  for (const priv of ['insert', 'update', 'delete']) {
    const w = await one(
      `select has_table_privilege('authenticated', to_regclass('public.v_marketing_mer_daily'), $1) as ok`, [priv]);
    assert.equal(w.ok, false, `authenticated still holds ${priv} from the Supabase default`);
  }
});

// ── I. the drift fragment ────────────────────────────────────────────────
const fragment = await readFile(
  new URL('../../supabase/verify_v2_schema.d/marketing_mer_daily_pushdown.sql', import.meta.url), 'utf8');
const verify = async () => (await all(fragment)).map((r) => Object.values(r)[0]).join('\n');
await t('I1 the drift fragment reports OK on this schema', async () => {
  const out = await verify();
  assert.ok(out.startsWith('OK:'), out);
});
await t('I2 the fragment names the full join if it comes back', async () => {
  await db.exec(before);
  const out = await verify();
  assert.match(out, /FULL OUTER JOIN again/, out);
  await db.exec(sql);
});
await t('I3 the fragment names a missing view instead of raising', async () => {
  await db.exec(`drop view public.v_marketing_mer_daily`);
  const out = await verify();
  assert.match(out, /^MISSING: v_marketing_mer_daily/, out);
  await db.exec(sql);
});

await t('J1 the header documents every mutation, and no other', async () => {
  const self = await readFile(new URL(import.meta.url), 'utf8');
  const documented = [...self.matchAll(/MER_PUSHDOWN_MUTATION=(\w+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(documented)].sort(), Object.keys(MUTATIONS).sort());
});

for (const p of pass) console.log(`ok - ${p}`);
for (const f of fail) console.log(`not ok - ${f}`);
console.log(`\n${pass.length} passed, ${fail.length} failed`);
await db.close();
process.exit(fail.length ? 1 : 0);
