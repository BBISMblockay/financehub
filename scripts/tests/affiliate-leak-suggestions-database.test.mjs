// scripts/tests/affiliate-leak-suggestions-database.test.mjs
//
// 20261214080000 on real PostgreSQL (PGlite), applied TWICE the way
// apply_all_post_merge.sql re-runs it.
//
// The subject is a SUGGESTION, so the thing to prove is not that a number is
// produced but that the right sources are left alone: a suggestion that names
// the brand's own store, or a site a person already judged, costs more trust
// than one it misses.
//
// What this proves:
//   A  the summariser counts a day: orders, any-code orders, this brand's own
//      affiliate-code orders, orders with no journey at all, and for a site
//      its touches, first touches and late-last touches
//   B  a host is read one way: scheme, www and path stripped, lowercased, and
//      "direct" / "email" / "an unknown source" are never a host
//   C  the brand's OWN addresses never appear -- its Shopify domain and its
//      programs' store_url, read from its own records, not from a list here
//   D  journey POSITION is the discriminator: a site that always arrives last
//      is suggested; one that starts journeys is not, at the same volume
//   E  affiliate-code LIFT against the brand's own baseline suggests a
//      channel, and two signals make it likely
//   F  a site a rule already covers, and a site a person dismissed, are both
//      silent -- and deleting the dismissal brings it back
//   G  the evidence floors: the minimum-orders argument is honoured, and a
//      host counts by its LAST visit, not by any touch
//   H  the gates: another company and a non-manager are refused, anon has no
//      EXECUTE, nothing a person presses can write a count, and one
//      workspace's suggestions never read another's days
//   I  a re-run writes the same numbers
//   J  the migration still calls both affiliate sweeps (the guards that went
//      missing three times)
//   L  a backfill is resumable: a day that did not finish is pending again and
//      nothing already committed went back with it
//   M  20261214110000: a day is finished when its journeys ARRIVED, not when
//      they counted -- part of a day, an own-store journey, a quiet day, the
//      and the backfill of a day recorded before it
//   K  the production verify_v2_schema.d fragment predicates read clean
//
// Mutations (CI runs each and requires the suite to FAIL):
//   LEAK_DB_MUTATION=nofloor     the minimum-orders argument is ignored
//   LEAK_DB_MUTATION=firstloose  a site that starts journeys still counts
//   LEAK_DB_MUTATION=noown       the brand's own hosts are summarised
//   LEAK_DB_MUTATION=nodismiss   a dismissal stops suppressing
//   LEAK_DB_MUTATION=norule      a covered source is suggested again
//   LEAK_DB_MUTATION=lastany     a host counts every touch, not the last
//   LEAK_DB_MUTATION=hostloose   anything becomes a host
//   LEAK_DB_MUTATION=opengate    the summariser is callable for any company
//   LEAK_DB_MUTATION=anonexec    anon keeps EXECUTE
//   LEAK_DB_MUTATION=nodelete    a day is added to instead of replaced
//   LEAK_DB_MUTATION=recheckdropped  the most recent days are never re-read
//   LEAK_DB_MUTATION=wholewindow a call does the whole window, not one day
//   LEAK_DB_MUTATION=noguards    the migration drops the affiliate sweeps
//   LEAK_DB_MUTATION=noprovisional  a day with no journeys counts as finished
//   LEAK_DB_MUTATION=provisionalnotpending  a provisional day is never re-read
//   LEAK_DB_MUTATION=anontables  anon keeps its default rights on a new table
//   LEAK_DB_MUTATION=pacifictwice  the Pacific fallback is written a second time
//   LEAK_DB_MUTATION=touchesnotevidence  one early journey finishes the day
//   LEAK_DB_MUTATION=nobackfill  a day recorded before the columns keeps its zeros
//   LEAK_DB_MUTATION=backfillassumes  one early journey finishes an older day

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.LEAK_DB_MUTATION || '';
const db = new PGlite();
const CO = '11111111-1111-1111-1111-111111111111';
const CO_B = '22222222-2222-2222-2222-222222222222';
const PROG = 'aaaaaaaa-0000-4000-8000-000000000001';
const UID = '99999999-9999-4999-8999-999999999999';
const CONN = 'dddddddd-0000-4000-8000-000000000001';
const SHOP = 'brand.myshopify.com';
const TZ = 'America/Los_Angeles';

const q = async (sql, params) => (await db.query(sql, params)).rows;
let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log(`ok - ${name}`); }
async function refused(sql) { try { await db.exec(sql); return false; } catch { return true; } }

await db.exec(`
create role anon; create role authenticated; create role service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated;
-- Supabase grants anon and authenticated EVERY right on a table created in
-- public. Reproduced here because a migration that forgets to take them off
-- ships an exposed table, which is exactly what 20261214080000 and
-- 20261214110000 did (drift checks #438, #439, #355).
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
create schema auth;
create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function auth.role() returns text language sql as $$ select coalesce(nullif(current_setting('test.role', true), ''), 'authenticated') $$;
create function public.active_company_id() returns uuid language sql as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.can_manage_affiliate_programs() returns boolean language sql as $$ select coalesce(current_setting('test.manage', true), 'yes') = 'yes' $$;
-- The ONE place the Pacific fallback is written, as on production (verify #236).
create function public.silo_company_timezone(p_company_entity_id uuid) returns text language sql stable as $$ select '${TZ}'::text $$;
create function public.silo_business_today() returns date language sql stable as $$ select (now() at time zone public.silo_company_timezone(null))::date $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select null::void $$;
create function public.attach_affiliate_same_company_twins() returns void language sql as $$ select null::void $$;
create function public.attach_affiliate_program_scope_triggers() returns void language sql as $$ select null::void $$;

create table public.entities (id uuid primary key);
create table public.profiles (id uuid primary key);
insert into public.entities (id) values ('${CO}'), ('${CO_B}');
insert into public.profiles (id) values ('${UID}');

create table public.company_settings (
  company_entity_id uuid primary key references public.entities(id) on delete cascade,
  business_timezone text
);
insert into public.company_settings (company_entity_id, business_timezone) values ('${CO}', '${TZ}');

create table public.affiliate_programs (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  name text not null,
  store_url text
);
insert into public.affiliate_programs (id, company_entity_id, name, store_url)
  values ('${PROG}', '${CO}', 'Starting Lineup', 'https://shop.brand.com/pages/affiliates');

create table public.affiliate_codes (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  code text not null
);
insert into public.affiliate_codes (company_entity_id, code) values ('${CO}', 'JON10');

create table public.shopify_connections (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  shop_domain text not null
);
insert into public.shopify_connections (id, company_entity_id, shop_domain) values ('${CONN}', '${CO}', '${SHOP}');

create table public.shopify_orders (
  company_entity_id uuid not null references public.entities(id),
  connection_id uuid not null references public.shopify_connections(id) on delete cascade,
  shop_domain text not null, order_id text not null, source_name text,
  currency text, subtotal_price numeric(14,2), discount_codes jsonb,
  shopify_created_at timestamptz not null,
  primary key (connection_id, order_id)
);
create table public.shopify_channel_map (
  id bigint generated by default as identity primary key,
  company_entity_id uuid not null references public.entities(id),
  source_name text not null, display_name text not null,
  unique (company_entity_id, source_name)
);
insert into public.shopify_channel_map (company_entity_id, source_name, display_name) values
  ('${CO}', 'web', 'Online Store'), ('${CO}', '3890849', 'Shop App');
create table public.shopify_attribution_orders (
  company_entity_id uuid not null references public.entities(id),
  connection_id uuid not null references public.shopify_connections(id) on delete cascade,
  order_id text not null, evidence jsonb not null, fetched_at timestamptz not null default now(),
  primary key (connection_id, order_id)
);

-- The rules table, as 20261213060000 ships it: only the columns this pass
-- reads, with RLS on, because the suggestions function is SECURITY INVOKER and
-- the exclusion of an already-covered source must hold for the caller.
create table public.affiliate_payout_blocks (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  kind text not null check (kind in ('channel','referrer_host','journey_source','utm_source','landing_param')),
  pattern text not null,
  match_mode text not null default 'exact' check (match_mode in ('exact','suffix','contains')),
  active boolean not null default false
);
alter table public.affiliate_payout_blocks enable row level security;
create policy blocks_select on public.affiliate_payout_blocks for select to authenticated
  using (company_entity_id = public.active_company_id());
grant select, insert, update, delete on public.affiliate_payout_blocks to authenticated;
grant all on public.affiliate_payout_blocks to service_role;

create table public.silo_coupon_source_catalog (
  slug text primary key,
  company_entity_id uuid references public.entities(id) on delete cascade,
  label text not null, kind text not null, pattern text not null,
  match_mode text not null default 'suffix', active boolean not null default true
);
insert into public.silo_coupon_source_catalog (slug, label, kind, pattern, match_mode) values
  ('capitalone', 'Capital One Shopping', 'referrer_host', 'capitaloneshopping.com', 'suffix'),
  ('off-the-list', 'Retired entry', 'referrer_host', 'couponfarm.example', 'suffix');
update public.silo_coupon_source_catalog set active = false where slug = 'off-the-list';
grant select on public.silo_coupon_source_catalog to authenticated;
grant all on public.silo_coupon_source_catalog to service_role;
`);

// ── The fixture store ───────────────────────────────────────────────────────
// One day of orders. The plain ones carry the baseline; the journey ones each
// pose one question the suggestions have to answer.
const DAY = `(now() - interval '1 day')`;
const WEB_PLAIN = 1000;         // of which 140 used a code, 2 of them JON10
const SHOP_ORDERS = 100;        // of which 60 used a code, 40 of them JON10

await db.exec(`
insert into public.shopify_orders (company_entity_id, connection_id, shop_domain, order_id,
  source_name, currency, subtotal_price, discount_codes, shopify_created_at)
select '${CO}', '${CONN}', '${SHOP}', 'web-' || g, 'web', 'USD', 100,
       case when g <= 2 then '["JON10"]'::jsonb
            when g <= 140 then '["SAVE10"]'::jsonb
            else '[]'::jsonb end,
       ${DAY}
  from generate_series(1, ${WEB_PLAIN}) g;
insert into public.shopify_orders (company_entity_id, connection_id, shop_domain, order_id,
  source_name, currency, subtotal_price, discount_codes, shopify_created_at)
select '${CO}', '${CONN}', '${SHOP}', 'shop-' || g, '3890849', 'USD', 100,
       case when g <= 40 then '["JON10"]'::jsonb
            when g <= 60 then '["SAVE10"]'::jsonb
            else '[]'::jsonb end,
       ${DAY}
  from generate_series(1, ${SHOP_ORDERS}) g;
`);

const visit = (id, at, { referrer = null, source = null } = {}) => ({
  __typename: 'CustomerVisit', id, occurredAt: at, referrerUrl: referrer, source,
  landingPage: null, utmParameters: { source: null, medium: null, campaign: null, content: null, term: null },
});
const journey = (visits) => ({
  order: { customerJourneySummary: { ready: true, firstVisit: visits[0], lastVisit: visits[visits.length - 1], moments: { nodes: visits } } },
});
const ref = (host) => ({ referrer: `https://${host}/offers?utm=1` });

// Each set is 25 orders on the Online Store with a two-visit journey.
const SETS = [
  // Always arrives last, after a search engine introduced the shopper.
  { prefix: 'cf', first: ref('google.com'), last: ref('couponfarm.example') },
  // The same shape, on a name SILO ships in its coupon catalogue.
  { prefix: 'silo', first: ref('google.com'), last: ref('capitaloneshopping.com') },
  // The brand's own Shopify domain, and its programs' own store_url.
  { prefix: 'own1', first: ref('google.com'), last: ref(SHOP) },
  { prefix: 'own2', first: ref('google.com'), last: ref('shop.brand.com') },
  // Judged "not a leak" by a person.
  { prefix: 'dis', first: ref('google.com'), last: ref('dismissed.example') },
  // A subdomain of a host an active rule already covers.
  { prefix: 'cov', first: ref('google.com'), last: ref('sub.covered.example') },
  // Arrives FIRST every time: a real referrer at the same volume.
  { prefix: 'mid', first: ref('midcoupon.example'), last: ref('google.com') },
  // A real referring site that both starts journeys and ends them -- a blog
  // whose readers come back. It arrives last as often as the coupon site
  // does, so ONLY "it never introduces anyone" tells the two apart.
  { prefix: 'blogA', first: ref('blogpost.example'), last: ref('google.com') },
  { prefix: 'blogB', first: ref('google.com'), last: ref('blogpost.example') },
];

let seq = 0;
const addOrder = async (orderId, visits, codes = '[]') => {
  await db.query(
    `insert into public.shopify_orders (company_entity_id, connection_id, shop_domain, order_id,
       source_name, currency, subtotal_price, discount_codes, shopify_created_at)
     values ($1, $2, $3, $4, 'web', 'USD', 100, $5::jsonb, now() - interval '1 day')`,
    [CO, CONN, SHOP, orderId, codes]);
  if (visits) {
    await db.query(
      `insert into public.shopify_attribution_orders (company_entity_id, connection_id, order_id, evidence)
       values ($1, $2, $3, $4::jsonb)`,
      [CO, CONN, orderId, JSON.stringify(journey(visits))]);
  }
};

for (const s of SETS) {
  for (let i = 1; i <= 25; i += 1) {
    seq += 1;
    // The last of the couponfarm set arrives as Shopify really writes it:
    // upper case, with www and a path. It must land on the same host.
    const lastOpts = (s.prefix === 'cf' && i === 25)
      ? { referrer: 'https://WWW.CouponFarm.Example/deals?x=1' } : s.last;
    await addOrder(`${s.prefix}-${i}`, [
      visit(`v${seq}a`, '2026-12-01T10:00:00Z', s.first),
      visit(`v${seq}b`, '2026-12-01T11:00:00Z', lastOpts),
    ]);
  }
}
// Journeys whose visits name no site at all. Shopify writes these words into
// the same field as a referrer.
for (const [i, src] of ['direct', 'email', 'an unknown source', 'Shop App', 'Unknown'].entries()) {
  await addOrder(`junk-${i}`, [visit(`vj${i}`, '2026-12-01T10:00:00Z', { source: src })]);
}

const WEB_TOTAL = WEB_PLAIN + SETS.length * 25 + 5;
const STORE_ORDERS = WEB_TOTAL + SHOP_ORDERS;
const STORE_CODED = 140 + 60;
const STORE_AFFILIATE = 2 + 40;

// ── The migration, applied twice ────────────────────────────────────────────
let sql = await readFile(new URL('../../supabase/migrations/20261214080000_affiliate_leak_suggestions.sql', import.meta.url), 'utf8');
let sql2 = await readFile(new URL('../../supabase/migrations/20261214110000_affiliate_source_provisional_days.sql', import.meta.url), 'utf8');
let sql3 = await readFile(new URL('../../supabase/migrations/20261214120000_affiliate_source_tables_revoke_anon.sql', import.meta.url), 'utf8');
// 20261214110000 RECREATES the summariser and the pending function, so a guard
// removed from 20261214080000 alone is restored by the one after it and the
// mutation proves nothing (the trap in /mutation-harness-later-migration-restores.md).
// Every mutation therefore edits both texts wherever the pattern appears.
const mutate = (from, to) => {
  const found = [sql, sql2, sql3].some((t) => t.includes(from));
  // "could not find its target" is the wording every mutation loop in
  // sync-tests.yml greps for: a mutation whose pattern has drifted out of the
  // migration still makes the suite exit non-zero, so without this the loop
  // reads a DEAD mutation as a guard proved. noown, lastany and
  // recheckdropped were all dead for exactly that reason.
  assert.ok(found, `mutation ${MUT}: could not find its target in any of the three migrations`);
  if (sql.includes(from)) sql = sql.split(from).join(to);
  if (sql2.includes(from)) sql2 = sql2.split(from).join(to);
  if (sql3.includes(from)) sql3 = sql3.split(from).join(to);
};
switch (MUT) {
  case '': break;
  case 'nofloor':
    mutate('   and n.orders >= w.min_orders\n', '');
    break;
  case 'firstloose':
    mutate('l.first_touch_share <= 0.10', 'l.first_touch_share <= 0.80');
    break;
  case 'noown':
    mutate("       and not exists (select 1 from own w where v.host = w.host or v.host like ('%.' || w.host))\n", '');
    break;
  case 'nodismiss':
    mutate(`   and not exists (
     select 1 from public.affiliate_payout_block_dismissals x
      where x.kind = n.kind and lower(btrim(x.pattern)) = n.value)`, '');
    break;
  case 'norule':
    mutate(`   and not exists (
     select 1 from public.affiliate_payout_blocks r
      where r.active and r.kind = n.kind`, `   and not exists (
     select 1 from public.affiliate_payout_blocks r
      where false and r.active and r.kind = n.kind`);
    break;
  case 'lastany':
    mutate('           count(distinct v.order_id) filter (where v.pos = v.n)::int as orders,',
      '           count(distinct v.order_id)::int as orders,');
    break;
  case 'hostloose':
    mutate("   where h <> '' and position('.' in h) > 0 and position(' ' in h) = 0",
      "   where h <> ''");
    break;
  case 'opengate':
    mutate(`  if coalesce(auth.role()::text, '') <> 'service_role'`, '  if false');
    break;
  case 'anonexec':
    mutate('revoke execute on function public.affiliate_payout_block_suggestions(integer, integer) from public, anon;', '');
    break;
  case 'nodelete':
    mutate(`  delete from public.affiliate_source_daily
   where company_entity_id = p_company and day = v_day;`, '');
    break;
  case 'recheckdropped':
    // The most recent days stop being asked for again, so an order that
    // arrives after its own day was summarised is never counted.
    // Written as the one substring both migrations share: 20261214110000
    // reformatted the predicate onto its own commented lines.
    mutate('or w.d > v_today - v_recheck', 'or false');
    break;
  case 'wholewindow':
    // One call does the whole window again: the fault review cycle 1 found.
    mutate(`  delete from public.affiliate_source_daily
   where company_entity_id = p_company and day = v_day;`,
      `  delete from public.affiliate_source_daily
   where company_entity_id = p_company and day > v_day - 90;`);
    break;
  case 'noprovisional':
    // A day with orders and no journeys counts as finished, so it keeps its
    // zeros however late Shopify's journeys arrive.
    mutate('(v_orders > v_evidence), now())', 'false, now())');
    break;
  case 'touchesnotevidence':
    // The fault review cycle 1 of #1680 found: one journey among a thousand
    // orders ends the day, and the other 999 are never counted.
    mutate('(v_orders > v_evidence), now())', '(v_orders > 0 and v_touches = 0), now())');
    mutate("'provisional', (v_orders > v_evidence));", "'provisional', (v_orders > 0 and v_touches = 0));");
    break;
  case 'nobackfill':
    mutate('   and s.orders = 0 and s.touches = 0 and not s.provisional;', '   and false;');
    break;
  case 'backfillassumes':
    mutate('       provisional = (c.orders > c.orders_with_evidence)',
      '       provisional = (c.orders > 0 and coalesce(t.touches, 0) = 0)');
    break;
  case 'anontables':
    mutate('revoke all on public.affiliate_source_daily from anon, authenticated;\n', '');
    break;
  case 'pacifictwice':
    mutate('  select public.silo_company_timezone(p_company)\n',
      "  select coalesce((select nullif(btrim(cs.business_timezone), '') from public.company_settings cs\n"
      + "    where cs.company_entity_id = p_company), 'America/Los_Angeles')\n");
    break;
  case 'provisionalnotpending':
    mutate('      or h.provisional                                        -- still waiting on its journeys\n', '');
    break;
  case 'noguards':
    mutate('select public.attach_affiliate_same_company_twins();\n', '');
    mutate('select public.attach_affiliate_program_scope_triggers();\n', '');
    break;
  default: throw new Error(`unknown mutation ${MUT}`);
}
await db.exec(sql);
await db.exec(sql);    // apply_all_post_merge.sql re-runs every migration

// A day 20261214080000 had already recorded, with seven orders of which ONE
// had an attribution row by the time it ran: the state the follow-up has to
// correct rather than freeze, and the case that proves it cannot read the day
// as finished just because that one journey left a touch behind.
const LEGACY_DAY = (await q(`select (public.affiliate_company_today('${CO}') - 45)::text d`))[0].d;
for (let i = 1; i <= 7; i += 1) {
  await db.query(
    `insert into public.shopify_orders (company_entity_id, connection_id, shop_domain, order_id,
       source_name, currency, subtotal_price, discount_codes, shopify_created_at)
     values ($1, $2, $3, $4, 'web', 'USD', 100, '[]'::jsonb,
             ($5::date + time '12:00') at time zone 'America/Los_Angeles')`,
    [CO, CONN, SHOP, `LEG-${i}`, LEGACY_DAY]);
}
await db.query(
  `insert into public.shopify_attribution_orders (company_entity_id, connection_id, order_id, evidence)
   values ($1, $2, 'LEG-1', $3::jsonb)`,
  [CO, CONN, JSON.stringify({ order: { customerJourneySummary: {
    lastVisit: { referrerUrl: 'https://legacyleak.example/x' },
    moments: { nodes: [{ id: 'lg1', occurredAt: '2026-11-01T10:00:00Z', referrerUrl: 'https://legacyleak.example/x' }] },
  } } })]);
await db.query(
  `insert into public.affiliate_source_daily (company_entity_id, day, kind, value, orders, orders_with_code, orders_with_affiliate_code)
   values ($1, $2::date, 'channel', 'Online Store', 7, 1, 0)`, [CO, LEGACY_DAY]);
await db.query(
  `insert into public.affiliate_source_daily (company_entity_id, day, kind, value, orders, touches, first_touches, late_last_touches)
   values ($1, $2::date, 'referrer_host', 'legacyleak.example', 1, 1, 1, 0)`, [CO, LEGACY_DAY]);
await db.query(
  `insert into public.affiliate_source_day_state (company_entity_id, day, rows_written)
   values ($1, $2::date, 2)`, [CO, LEGACY_DAY]);

await db.exec(sql2);
await db.exec(sql2);
await db.exec(sql3);
await db.exec(sql3);

// What the backfill made of that day, read before the nightly loop below
// summarises it again.
const legacyAfterBackfill = (await q(
  `select orders, orders_with_evidence, touches, provisional from public.affiliate_source_day_state
    where company_entity_id = $1 and day = $2::date`, [CO, LEGACY_DAY]))[0];
await db.exec(`select set_config('test.role', 'service_role', false)`);
const legacyPending = (await q(
  `select day::text as day from public.affiliate_source_days_pending('${CO}', 90, 3)`,
)).some((d) => d.day === LEGACY_DAY);
await db.exec(`select set_config('test.role', '', false)`);

await db.exec(`
insert into public.affiliate_payout_blocks (company_entity_id, kind, pattern, match_mode, active)
  values ('${CO}', 'referrer_host', 'covered.example', 'suffix', true);
insert into public.affiliate_payout_block_dismissals (company_entity_id, kind, pattern, created_by)
  values ('${CO}', 'referrer_host', 'Dismissed.Example', '${UID}');
`);

// ── The nightly run ─────────────────────────────────────────────────────────
// The nightly run, as the caller does it: ask which days are pending, then
// ONE call per day. A loop inside the function would share one statement
// timeout and roll back every day it had written (review cycle 1 of #1677).
await db.exec(`select set_config('test.role', 'service_role', false)`);
const pendingFirst = await q(`select day::text as day, already_summarised from public.affiliate_source_days_pending('${CO}', 90, 3)`);
let firstRun = null;
for (const d of pendingFirst) {
  firstRun = (await q(`select public.affiliate_summarise_order_sources('${CO}', '${d.day}'::date) as j`))[0].j;
}
await db.exec(`select set_config('test.role', '', false)`);

// Scoped off the legacy day on purpose: that day carries its own orders, so
// the counts the rest of this suite asserts are the summarised day's alone.
const daily = async (kind, value) => (await q(
  `select * from public.affiliate_source_daily
    where company_entity_id = $1 and kind = $2 and value = $3 and day <> $4::date`,
  [CO, kind, value, LEGACY_DAY]))[0] || null;

await test('A  the summariser counts a day, channel and site', async () => {
  assert.equal(pendingFirst.length, 90, 'a company with nothing summarised yet is asked for the whole window');
  assert.ok(pendingFirst.filter((d) => d.day !== LEGACY_DAY).every((d) => d.already_summarised === false));
  assert.ok(pendingFirst[0].day > pendingFirst[1].day, 'newest first, so a run that cannot finish still has today right');
  assert.ok(firstRun && firstRun.day, 'each call answers for the one day it wrote');

  const shop = await daily('channel', 'Shop App');
  assert.equal(shop.orders, SHOP_ORDERS);
  assert.equal(shop.orders_with_code, 60);
  assert.equal(shop.orders_with_affiliate_code, 40, 'only this brand\'s own affiliate codes count');
  assert.equal(shop.no_journey_orders, SHOP_ORDERS, 'the shape a referring-site rule can never see');
  assert.equal(shop.touches, 0, 'a channel has no journey position of its own');

  const web = await daily('channel', 'Online Store');
  assert.equal(web.orders, WEB_TOTAL, 'the channel map names it, not the raw source_name');
  assert.equal(web.orders_with_code, 140);
  assert.equal(web.orders_with_affiliate_code, 2);

  const cf = await daily('referrer_host', 'couponfarm.example');
  assert.equal(cf.touches, 25);
  assert.equal(cf.first_touches, 0);
  assert.equal(cf.late_last_touches, 25);
  assert.equal(cf.orders, 25);

  const g = await daily('referrer_host', 'google.com');
  assert.equal(g.touches, SETS.length * 25, 'every visit, wherever it sat');
  assert.equal(g.first_touches, (SETS.length - 2) * 25);
  assert.equal(g.late_last_touches, 50, 'only the sets it ends');

  const sum = (await q(`select sum(orders)::int o, sum(orders_with_code)::int c, sum(orders_with_affiliate_code)::int a
                          from public.affiliate_source_daily
                         where kind = 'channel' and day <> '${LEGACY_DAY}'::date`))[0];
  assert.deepEqual([sum.o, sum.c, sum.a], [STORE_ORDERS, STORE_CODED, STORE_AFFILIATE],
    'the channel rows add up to the store, which is what the baseline is');
});

await test('B  a host is read one way, and a word is never a host', async () => {
  const one = await q(`select public.affiliate_journey_host($1::jsonb) h`,
    [JSON.stringify({ referrerUrl: 'https://WWW.CouponFarm.Example/deals?x=1' })]);
  assert.equal(one[0].h, 'couponfarm.example');
  for (const v of [{ source: 'direct' }, { source: 'email' }, { source: 'an unknown source' },
    { source: 'Shop App' }, { referrerUrl: '' }, {}]) {
    const r = await q(`select public.affiliate_journey_host($1::jsonb) h`, [JSON.stringify(v)]);
    assert.equal(r[0].h, null, `${JSON.stringify(v)} is not a site a rule could match`);
  }
  // The visit's own source is the fallback when there is no referrer URL.
  const fb = await q(`select public.affiliate_journey_host($1::jsonb) h`,
    [JSON.stringify({ source: 'https://partner.example/x' })]);
  assert.equal(fb[0].h, 'partner.example');

  const junk = await q(`select count(*)::int n from public.affiliate_source_daily
                         where kind = 'referrer_host' and value in ('direct','email','an unknown source','shop app','unknown')`);
  assert.equal(junk[0].n, 0);
});

await test('C  the brand\'s own addresses are never summarised', async () => {
  assert.equal(await daily('referrer_host', SHOP), null, 'its own Shopify domain');
  assert.equal(await daily('referrer_host', 'shop.brand.com'), null, 'its own programs\' store_url');
});

const suggest = async (days = 30, min = 20) => q(
  `select * from public.affiliate_payout_block_suggestions($1, $2)`, [days, min]);
const byValue = (rows, v) => rows.find((r) => r.value === v) || null;
let rows = await suggest();

await test('D  journey position is the discriminator', async () => {
  const cf = byValue(rows, 'couponfarm.example');
  assert.ok(cf, 'a site that always arrives last is suggested');
  assert.deepEqual(cf.reasons, ['journey_position']);
  assert.equal(cf.confidence, 'possible', 'one signal and not on SILO\'s list');
  assert.equal(Number(cf.first_touch_share), 0);
  assert.equal(Number(cf.late_last_share), 1);
  assert.equal(cf.on_silo_list, false, 'an inactive catalogue entry is not a hint');

  assert.equal(byValue(rows, 'midcoupon.example'), null, 'a site that starts journeys is not');
  const blog = await daily('referrer_host', 'blogpost.example');
  assert.deepEqual([blog.touches, blog.first_touches, blog.late_last_touches, blog.orders], [50, 25, 25, 25]);
  assert.equal(byValue(rows, 'blogpost.example'), null,
    'nor one that arrives last as often as the coupon site but also introduces shoppers');
  assert.equal(byValue(rows, 'google.com'), null, 'and neither is a search engine at four times the volume');

  const silo = byValue(rows, 'capitaloneshopping.com');
  assert.ok(silo);
  assert.deepEqual(silo.reasons, ['journey_position', 'on_silo_list']);
  assert.equal(silo.confidence, 'likely', 'the same shape on a name SILO ships');
});

await test('E  affiliate-code lift suggests a channel, two signals make it likely', async () => {
  const shop = byValue(rows, 'Shop App');
  assert.ok(shop, 'the JON10 signature');
  assert.equal(shop.kind, 'channel');
  assert.deepEqual(shop.reasons, ['affiliate_code_lift', 'discount_code_lift']);
  assert.equal(shop.confidence, 'likely');
  assert.equal(Number(shop.affiliate_code_rate), 0.4);
  assert.ok(Number(shop.affiliate_code_lift) > 5, `lift ${shop.affiliate_code_lift}`);
  assert.equal(Number(shop.store_affiliate_code_rate),
    Math.round((STORE_AFFILIATE / STORE_ORDERS) * 10000) / 10000);
  assert.equal(Number(shop.share_of_store_orders),
    Math.round((SHOP_ORDERS / STORE_ORDERS) * 10000) / 10000);
  assert.equal(Number(shop.no_journey_orders), SHOP_ORDERS);

  assert.equal(byValue(rows, 'Online Store'), null, 'the baseline never suggests itself');
});

await test('F  a covered source and a dismissed one are both silent', async () => {
  assert.equal(byValue(rows, 'sub.covered.example'), null, 'an active suffix rule already covers it');
  assert.ok(await daily('referrer_host', 'sub.covered.example'), 'but it is still counted');
  assert.equal(byValue(rows, 'dismissed.example'), null, 'a person judged it');

  // A dismissal is remembered case-insensitively and is never a rule.
  const kept = await q(`select pattern from public.affiliate_payout_block_dismissals`);
  assert.equal(kept[0].pattern, 'Dismissed.Example');
  assert.ok(await refused(`insert into public.affiliate_payout_block_dismissals (company_entity_id, kind, pattern)
                           values ('${CO}', 'referrer_host', 'dismissed.example')`), 'and only once');
  assert.ok(await refused(`insert into public.affiliate_payout_block_dismissals (company_entity_id, kind, pattern)
                           values ('${CO}', 'utm_source', 'x.example')`), 'only what a suggestion can name');

  await db.exec(`delete from public.affiliate_payout_block_dismissals`);
  const back = await suggest();
  assert.ok(byValue(back, 'dismissed.example'), 'undismissing brings the suggestion back');
  await db.exec(`insert into public.affiliate_payout_block_dismissals (company_entity_id, kind, pattern, created_by)
                 values ('${CO}', 'referrer_host', 'Dismissed.Example', '${UID}')`);
});

await test('G  the evidence floors hold', async () => {
  const strict = await suggest(30, 30);
  assert.equal(byValue(strict, 'couponfarm.example'), null, '25 orders is under a floor of 30');
  assert.ok(byValue(strict, 'Shop App'), 'and 100 is not');

  const mid = await daily('referrer_host', 'midcoupon.example');
  assert.equal(mid.touches, 25);
  assert.equal(mid.orders, 0, 'an order belongs to its LAST visit, which is what the rules judge by');

  const narrow = await suggest(0);
  assert.equal(narrow.length, 0, 'nothing in the window, nothing to suggest');
});

await test('H  the gates', async () => {
  // anon can reach neither function.
  for (const f of ['affiliate_summarise_order_sources(uuid, date)',
    'affiliate_source_days_pending(uuid, integer, integer)',
    'affiliate_company_today(uuid)',
    'affiliate_payout_block_suggestions(integer, integer)']) {
    const r = await q(`select has_function_privilege('anon', 'public.${f}', 'execute') p`);
    assert.equal(r[0].p, false, `anon has EXECUTE on ${f}`);
  }

  // A manager of another company cannot summarise this one.
  await db.exec(`select set_config('test.company', '${CO_B}', false)`);
  let blocked = false;
  try { await q(`select public.affiliate_summarise_order_sources('${CO}', null)`); }
  catch (e) { blocked = /not permitted/.test(e.message); }
  assert.ok(blocked, 'another company summarised this one');
  let listed = false;
  try { await q(`select * from public.affiliate_source_days_pending('${CO}', 90, 3)`); }
  catch (e) { listed = /not permitted/.test(e.message); }
  assert.ok(listed, 'another company read which of this one\'s days are pending');

  await db.exec(`select set_config('test.company', '${CO}', false); select set_config('test.manage', 'no', false)`);
  let gated = false;
  try { await q(`select public.affiliate_summarise_order_sources('${CO}', null)`); }
  catch (e) { gated = /not permitted/.test(e.message); }
  assert.ok(gated, 'a non-manager summarised the store');
  await db.exec(`select set_config('test.manage', 'yes', false)`);

  // Nothing a person presses writes a count, and one workspace's suggestions
  // never read another's days: both answered by RLS, so they are checked as
  // the role that RLS applies to.
  await db.exec(`set role authenticated`);
  await db.exec(`select set_config('test.company', '${CO}', false)`);
  const own = await q(`select count(*)::int n from public.affiliate_source_daily`);
  assert.ok(own[0].n > 0, 'its own counts are readable');
  const mine = await q(`select count(*)::int n from public.affiliate_payout_block_suggestions(30, 20)`);
  assert.ok(mine[0].n > 0);

  let wrote = true;
  try {
    await db.exec(`insert into public.affiliate_source_daily (company_entity_id, day, kind, value, orders)
                   values ('${CO}', current_date, 'channel', 'Made up', 999)`);
  } catch { wrote = false; }
  assert.equal(wrote, false, 'a person wrote a count');

  await db.exec(`select set_config('test.company', '${CO_B}', false)`);
  const theirs = await q(`select count(*)::int n from public.affiliate_source_daily`);
  assert.equal(theirs[0].n, 0);
  const none = await q(`select count(*)::int n from public.affiliate_payout_block_suggestions(30, 20)`);
  assert.equal(none[0].n, 0, 'another workspace read these suggestions');
  await db.exec(`reset role`);
  await db.exec(`select set_config('test.company', '${CO}', false)`);
});

await test('I  a re-run writes the same numbers', async () => {
  const before = await q(`select kind, value, orders, touches, first_touches, late_last_touches
                            from public.affiliate_source_daily order by kind, value`);
  await db.exec(`select set_config('test.role', 'service_role', false)`);
  const again = await q(`select day::text as day from public.affiliate_source_days_pending('${CO}', 90, 3)`);
  assert.deepEqual([again.length, again.some((d) => d.day === LEGACY_DAY)], [4, true],
    'once a window is written, only the three days that can still change are asked for again -- plus the one day still short of its journeys');
  const quiet = await q(`select count(*)::int n from public.affiliate_source_day_state where company_entity_id = $1`, [CO]);
  assert.equal(quiet[0].n, 90, 'a day that held nothing is still recorded as done, or the backfill would never finish');
  for (const d of again) await q(`select public.affiliate_summarise_order_sources('${CO}', '${d.day}'::date)`);
  await db.exec(`select set_config('test.role', '', false)`);
  const after = await q(`select kind, value, orders, touches, first_touches, late_last_touches
                           from public.affiliate_source_daily order by kind, value`);
  assert.deepEqual(after, before);
});

await test('J  the migration still calls both affiliate sweeps', async () => {
  const text = await readFile(new URL('../../supabase/migrations/20261214080000_affiliate_leak_suggestions.sql', import.meta.url), 'utf8');
  for (const sweep of ['attach_stamp_company_entity_id_triggers', 'attach_affiliate_same_company_twins',
    'attach_affiliate_program_scope_triggers']) {
    assert.ok(sql.includes(`select public.${sweep}();`), `the applied migration dropped ${sweep}`);
    assert.ok(text.includes(`select public.${sweep}();`), `the migration on disk dropped ${sweep}`);
  }
});

await test('L  a backfill is resumable: one day is one committed result', async () => {
  const day = pendingFirst[1].day;
  const before = (await q(`select sum(orders)::int n from public.affiliate_source_daily where company_entity_id = $1`, [CO]))[0].n;
  // What a failed day leaves behind: the day is not recorded, so it is pending
  // again, and every day already committed is untouched.
  await db.query(`delete from public.affiliate_source_day_state where company_entity_id = $1 and day = $2::date`, [CO, day]);
  await db.exec(`select set_config('test.role', 'service_role', false)`);
  const pend = await q(`select day::text as day from public.affiliate_source_days_pending('${CO}', 90, 3)`);
  assert.ok(pend.some((d) => d.day === day), 'the day that did not finish is asked for again');
  const after = (await q(`select sum(orders)::int n from public.affiliate_source_daily where company_entity_id = $1`, [CO]))[0].n;
  assert.equal(after, before, 'and nothing already written was rolled back with it');

  // A day the company has not had yet is refused rather than written empty.
  let future = false;
  try { await q(`select public.affiliate_summarise_order_sources('${CO}', (public.affiliate_company_today('${CO}') + 1))`); }
  catch (e) { future = /not a day this company has had yet/.test(e.message); }
  assert.ok(future);
  await q(`select public.affiliate_summarise_order_sources('${CO}', '${day}'::date)`);
  await db.exec(`select set_config('test.role', '', false)`);
});

await test('M  a day is finished when its journeys ARRIVED, not when they counted', async () => {
  // Shopify's customerJourneySummary arrives a day or more after the order:
  // measured on Baseballism 2026-12-14, yesterday's 1,723 orders had none at
  // all. So a day is summarised first with no journeys, and must not count as
  // finished -- its referring sites are UNKNOWN, not absent.
  const mk = async (day, n, withEvidence, visits) => {
    for (let i = 1; i <= n; i += 1) {
      const id = `${day}-${i}`;
      await db.query(
        `insert into public.shopify_orders (company_entity_id, connection_id, shop_domain, order_id,
           source_name, currency, subtotal_price, discount_codes, shopify_created_at)
         values ($1, $2, $3, $4, 'web', 'USD', 100, '[]'::jsonb, ($5::date + time '12:00') at time zone 'America/Los_Angeles')`,
        [CO, CONN, SHOP, id, day]);
      if (i <= withEvidence) {
        await db.query(
          `insert into public.shopify_attribution_orders (company_entity_id, connection_id, order_id, evidence)
           values ($1, $2, $3, $4::jsonb)`,
          [CO, CONN, id, JSON.stringify(journey(visits))]);
      }
    }
  };
  const dayOf = async (back) => (await q(`select (public.affiliate_company_today($1) - ${back})::text as d`, [CO]))[0].d;
  const summarise = async (day) => (await q(`select public.affiliate_summarise_order_sources('${CO}', '${day}'::date) as j`))[0].j;
  const pending = async () => q(`select day::text as day, provisional from public.affiliate_source_days_pending('${CO}', 90, 3)`);
  await db.exec(`select set_config('test.role', 'service_role', false)`);

  // 1. No evidence at all: provisional, and still asked for well outside the
  //    three-day window.
  const d1 = await dayOf(5);
  await mk(d1, 2, 0, null);
  let r = await summarise(d1);
  assert.deepEqual([r.orders, r.orders_with_evidence, r.provisional], [2, 0, true]);
  assert.ok((await pending()).some((d) => d.day === d1 && d.provisional));

  // 2. PART of the day arrives. One journey among many must not end the day,
  //    or the rest are never counted (review cycle 1 of #1680).
  const d2 = await dayOf(6);
  await mk(d2, 4, 1, [visit('p1', '2026-11-01T10:00:00Z', ref('google.com')),
    visit('p2', '2026-11-01T11:00:00Z', ref('couponfarm.example'))]);
  r = await summarise(d2);
  assert.deepEqual([r.orders, r.orders_with_evidence, r.touches > 0, r.provisional], [4, 1, true, true],
    'a counted touch is not the same as the evidence being in');
  assert.ok((await pending()).some((d) => d.day === d2));

  // 3. Every order answered: done, even where the answer yields no site at
  //    all -- a journey to the brand's own store is an answer, not a gap.
  const d3 = await dayOf(7);
  await mk(d3, 3, 3, [visit('o1', '2026-11-01T10:00:00Z', ref(SHOP))]);
  r = await summarise(d3);
  assert.deepEqual([r.orders, r.orders_with_evidence, r.touches, r.provisional], [3, 3, 0, false],
    'own-store journeys filter down to no touches, and the day is still finished');
  assert.ok(!(await pending()).some((d) => d.day === d3), 'so it is not re-read every night for 90 days');

  // 4. A day with no orders is done the first time, or a quiet store would be
  //    re-read for ever.
  const d4 = await dayOf(8);
  r = await summarise(d4);
  assert.deepEqual([r.orders, r.provisional], [0, false]);
  assert.ok(!(await pending()).some((d) => d.day === d4));

  // 5. Evidence that arrives LATE, after any window a guess would have set:
  //    the day is still asked for, which is the whole point (review cycle 2).
  const d5 = await dayOf(40);
  await mk(d5, 2, 0, null);
  r = await summarise(d5);
  assert.equal(r.provisional, true);
  assert.ok((await pending()).some((d) => d.day === d5),
    'a day 40 nights old whose journeys never came is still asked for; the budget bounds the work, not a staleness guess');
  assert.ok(!(await q(`select day::text as day from public.affiliate_source_days_pending('${CO}', 20, 3)`))
    .some((d) => d.day === d5), 'and the backfill window is what finally stops it');

  // 6. The day 20261214080000 recorded before these columns existed: seven
  //    orders, ONE of them answered. The backfill has to count the answers,
  //    not assume the day is finished because that one left a touch behind.
  assert.deepEqual([legacyAfterBackfill.orders, legacyAfterBackfill.orders_with_evidence,
    legacyAfterBackfill.touches, legacyAfterBackfill.provisional],
  [7, 1, 1, true], 'a partly answered older day is queued, not read as finished');
  assert.ok(legacyPending, 'and asked for again, instead of keeping its zeros for ever');
  await db.exec(`select set_config('test.role', '', false)`);
});

await test('N  anon holds nothing on the new tables, and Pacific is written once', async () => {
  // affiliate_payout_blocks is 20261213060000's, which this suite does not
  // apply: its own suite proves it, and on production it is already clean.
  for (const t of ['affiliate_source_daily', 'affiliate_source_day_state',
    'affiliate_payout_block_dismissals']) {
    for (const priv of ['select', 'insert', 'update', 'delete']) {
      const r = await q(`select has_table_privilege('anon', 'public.${t}', $1) p`, [priv]);
      assert.equal(r[0].p, false, `anon has ${priv} on ${t} -- Supabase's default grants were never taken off`);
    }
    const a = await q(`select has_table_privilege('authenticated', 'public.${t}', 'select') p`);
    assert.equal(a[0].p, true, `a signed-in person cannot read ${t} at all`);
    if (t !== 'affiliate_payout_block_dismissals') {
      const w = await q(`select has_table_privilege('authenticated', 'public.${t}', 'insert') p`);
      assert.equal(w[0].p, false, `${t} is written by the nightly run alone, but authenticated may insert`);
    }
  }
  // RLS is still the boundary, and it is what actually kept the rows shut.
  for (const t of ['affiliate_source_daily', 'affiliate_source_day_state', 'affiliate_payout_block_dismissals']) {
    const r = await q(`select relrowsecurity p from pg_class where oid = to_regclass('public.${t}')`);
    assert.equal(r[0].p, true, `${t} has row level security off`);
  }
  const pacific = await q(`select string_agg(p.proname, ', ' order by p.proname) n
                             from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
                            where ns.nspname = 'public' and p.prokind = 'f'
                              and p.proname <> 'silo_company_timezone'
                              and p.prosrc like '%America/Los_Angeles%'`);
  assert.equal(pacific[0].n, null,
    `${pacific[0].n} writes the Pacific fallback a second time; it belongs to silo_company_timezone alone (verify #236)`);
});

await test('K  the production verify fragment reads clean here', async () => {
  const frag = await readFile(new URL('../../supabase/verify_v2_schema.d/affiliate-leak-suggestions.sql', import.meta.url), 'utf8');
  const results = await db.exec(frag);
  const rows = results.flatMap((r) => r.rows || []);
  assert.ok(rows.length >= 2, 'both predicates ran');
  for (const r of rows) assert.equal(r.status, 'ok', `${r.check_name}: ${r.status}`);
});

console.log(`\naffiliate-leak-suggestions-database: ${passed} checks passed`);
await db.close();
