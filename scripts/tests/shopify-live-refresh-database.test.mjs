// 20261214100000_shopify_order_webhooks.sql on real PostgreSQL (PGlite),
// applied TWICE the way apply_all_post_merge.sql re-runs a file.
//
// WHY THIS FILE EXISTS. Everything this migration gets wrong is silent. A
// delivery counted twice costs a wasted rebuild and nobody notices. A delivery
// counted ONCE TOO FEW -- the webhook that lands while its own day is being
// rebuilt -- leaves today's sales short by that order until the nightly run,
// and the page looks exactly as healthy as it did before. There is no error,
// no red check and no row out of place: the number is just smaller than the
// truth, which is the one thing this whole feature exists to prevent.
//
// What this proves:
//   A  the file APPLIES, twice; both tables have RLS and neither is readable
//      by a browser; the retry index is there
//   B  one delivery marks the day for EVERY live connection to that shop, and
//      for none that is inactive, has sync off, or belongs to another shop
//   C  a retried delivery records nothing and moves no day
//   D  a claim leases the day: a second caller gets nothing while it is held
//   E  settling well clears the day; settling as the wrong owner clears nothing
//   F  a webhook that arrives MID-REBUILD survives that rebuild's own success
//   G  a day that has failed its way to the attempt cap stops being claimed,
//      and a NEW event gives it another chance
//   H  pruning clears old receipts and finished days, and keeps a dirty one
//   I  the freshness view is a DEFINER wrapper carrying its own tenant filter,
//      and reads its stamps from the live-state row
//   K  the live feed's stamps land in shopify_live_state, and 20261214140000
//      MOVES what #1682 left in the connection's meta rather than copying it
//   L  a browser may read the freshness view, and sees only its own workspace
//   J  the verify_v2_schema fragment answers ok here, and every statement in it
//      RUNS -- nothing else in this repo executes a verify fragment before
//      production does
//   N  a day is replaced in ONE transaction: the staged rows go in and the
//      window's old rows go out together, refund rows and other shops and
//      other days untouched, and the staging is cleared after
//   O  staging is invisible to a browser and a stale stage is cleaned up
//
// Mutations (CI runs each and requires the suite to FAIL):
//   SHOPIFY_LIVE_DB_MUTATION=settlenow      finishing sets refreshed_at = now(), so a webhook that arrived mid-rebuild is swallowed
//   SHOPIFY_LIVE_DB_MUTATION=nodedupe       the unique index goes, so Shopify's retries each count as news
//   SHOPIFY_LIVE_DB_MUTATION=anyowner       finish ignores the lease, so an expired run can mark a day clean under the live one
//   SHOPIFY_LIVE_DB_MUTATION=syncoffcounts  recording ignores sync_enabled, so a paused store queues work for ever
//   SHOPIFY_LIVE_DB_MUTATION=capforever     a new event no longer resets the attempt cap, so a day that once failed is dead for good
//   SHOPIFY_LIVE_DB_MUTATION=alwayskick     every delivery asks for a rebuild, so a drop of 400 orders becomes 400 calls that can claim nothing
//   SHOPIFY_LIVE_DB_MUTATION=invokerview    the freshness view goes back to security_invoker, so a browser's read hits the revoked queue table
//   SHOPIFY_LIVE_DB_MUTATION=viewnofilter   the definer view loses its explicit company filter, so one workspace reads another's stores
//   SHOPIFY_LIVE_DB_MUTATION=nomove         the backfill moves nothing, so a store silently re-registers its webhooks and re-reads its catalogue
//   SHOPIFY_LIVE_DB_MUTATION=queuegrant     the queue tables keep Supabase's default grant, so a browser reads the receipt book
//   SHOPIFY_LIVE_DB_MUTATION=stategrant     shopify_live_state keeps it, so a browser reads the catalogue cache and the stamps
//   SHOPIFY_LIVE_DB_MUTATION=anyoldclaim    a live rebuild claims a historical day again, and today's sales wait behind a backlog that can only fail
//   SHOPIFY_LIVE_DB_MUTATION=keepunclaimable a day nothing can claim is kept for ever, so the queue grows a row per historical day ever touched
//   SHOPIFY_LIVE_DB_MUTATION=pendinganyday  days_pending counts days the live feed has handed to the nightly, so a page reports a backlog that can never drain
//   SHOPIFY_LIVE_DB_MUTATION=swapkeepsnone   the swap deletes refund rows too, so every refund on a rebuilt day is lost
//   SHOPIFY_LIVE_DB_MUTATION=swapanyshop     the swap ignores shop and source, so one store's rebuild empties another's day
//   SHOPIFY_LIVE_DB_MUTATION=swapanyday      the swap ignores the window, so rebuilding today deletes the whole history
//   SHOPIFY_LIVE_DB_MUTATION=stagestays      the staging is never cleared, so the next rebuild writes the previous one's rows as well
//   SHOPIFY_LIVE_DB_MUTATION=stagegrant      the staging table keeps Supabase's default grant, so a browser reads another workspace's rows
//   SHOPIFY_LIVE_DB_MUTATION=staleoverwrites the swap stops declining a day already rebuilt from a newer fetch, so a slow nightly run undoes a corrected day
//
// Run: node scripts/tests/shopify-live-refresh-database.test.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const MUT = process.env.SHOPIFY_LIVE_DB_MUTATION || '';
const MUTS = ['settlenow', 'nodedupe', 'anyowner', 'syncoffcounts', 'capforever', 'alwayskick',
  'invokerview', 'viewnofilter', 'nomove', 'queuegrant', 'stategrant', 'anyoldclaim',
  'keepunclaimable', 'pendinganyday', 'swapkeepsnone', 'swapanyshop', 'swapanyday',
  'stagestays', 'stagegrant', 'staleoverwrites'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const C1 = 'cccccccc-0000-4000-8000-000000000001'; // shop one, workspace A
const C2 = 'cccccccc-0000-4000-8000-000000000002'; // shop one, workspace B (same store, two tenants)
const C3 = 'cccccccc-0000-4000-8000-000000000003'; // shop one, workspace A, sync OFF
const C4 = 'cccccccc-0000-4000-8000-000000000004'; // shop one, workspace A, inactive
const C5 = 'cccccccc-0000-4000-8000-000000000005'; // another shop entirely
const SHOP = 'one.myshopify.com';
// THE FIXTURE'S DAYS MOVE WITH THE CLOCK. `shopify_claim_live_refresh` only hands out a day inside
// the live horizon (`current_date - 3 .. current_date + 1`, migration 20261214170000), so a hardcoded
// date walks out of that window as soon as the calendar passes it: this suite was green on
// 2026-12-16 with DAY = '2026-12-13' and went red at the UTC midnight after it, on code that had
// not changed, because 12-13 became `current_date - 4` and every claim returned nothing. Seven of
// 27 checks failed and the fault looked like whichever PR merged next. Read both days from the
// DATABASE, which is the same clock the horizon is judged against.
const [{ day: DAY, prev: PREV }] = (await db.query(
  "select (current_date - 1)::text as day, (current_date - 2)::text as prev")).rows;

const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
// A `date` column comes back as a Date at UTC midnight, so its calendar day is its UTC day and
// nothing else: render it straight. Shifting it by the HOST's offset first moved it a day
// backwards on any host behind UTC, so four of these checks failed under
// `TZ=America/Los_Angeles` -- B, F and both M -- while UTC and Tokyo passed. Found by review
// cycle 1 on #1775, in the file whose whole subject is reading one clock consistently. Verified
// in all three zones, not reasoned about: this is the kind of thing that is wrong both ways.
const ymd = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v || '').slice(0, 10));

// ---------------------------------------------------------------------------
// Only what the migration is entitled to assume exists.
await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
alter default privileges in schema public grant execute on functions to anon, authenticated;

create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');

create table public.shopify_connections (
  id uuid primary key, company_entity_id uuid not null references public.entities(id),
  shop_domain text, is_active boolean, sync_enabled boolean, meta jsonb default '{}'::jsonb);
insert into public.shopify_connections (id, company_entity_id, shop_domain, is_active, sync_enabled) values
  ('${C1}', '${A}', '${SHOP}', true,  true),
  ('${C2}', '${B}', '${SHOP}', true,  true),
  ('${C3}', '${A}', '${SHOP}', true,  false),
  ('${C4}', '${A}', '${SHOP}', false, true),
  ('${C5}', '${A}', 'two.myshopify.com', true, true);

create table public.silo_cron_jobs (
  job_key text primary key, purpose text, schedule text, overdue_minutes integer,
  is_active boolean not null default true, created_at timestamptz default now(),
  updated_at timestamptz default now());
create function public.silo_cron_define(text, text, text, text, integer) returns void
  language plpgsql as $$ begin
    insert into public.silo_cron_jobs (job_key, purpose, schedule, overdue_minutes)
    values ($1, $2, $3, $5) on conflict (job_key) do update set purpose = excluded.purpose;
  end $$;
create function public.attach_stamp_company_entity_id_triggers() returns void
  language plpgsql as $$ begin return; end $$;
create function public.active_company_id() returns uuid
  language sql stable as $$
    select nullif(current_setting('silo.company', true), '')::uuid $$;

-- sales_by_day as the swap has to find it: these are the columns the sync
-- writes plus the unique hash the upsert conflicts on. It is NOT created by
-- the migration under test -- it is older than all of this -- so a column the
-- swap names and production does not have would fail here exactly as it would
-- there.
create table public.sales_by_day (
  id bigserial primary key,
  company_entity_id uuid, location_tag text not null default 'online', location_name text,
  source text not null default 'better_reports', day_date date not null,
  product_name text, sku text, product_type text, vendor_original text,
  total_quantity_sold integer, total_orders integer,
  total_gross_sales numeric, total_discounts numeric, total_refunds numeric,
  total_net_sales numeric, taxes numeric, shipping numeric, total_sales numeric,
  shop_domain text, sync_batch_id text, synced_at timestamptz not null default now(),
  row_hash text);
create unique index sales_by_day_row_hash_uq on public.sales_by_day (row_hash);

grant select on all tables in schema public to authenticated;

-- Supabase grants select on a NEW public table to anon and authenticated by
-- default, so a migration that wants a table kept out of the browser has to
-- REVOKE. Without this the grant check below would pass whether or not the
-- revoke is there, which is how a load-bearing line goes untested.
alter default privileges in schema public grant select on tables to anon, authenticated;
`);

// ---------------------------------------------------------------------------
let sql = await readFile(new URL('../../supabase/migrations/20261214100000_shopify_order_webhooks.sql', import.meta.url), 'utf8');

// A mutation whose pattern no longer matches edits nothing and the suite goes
// vacuously green, which is the failure mode this repo has been bitten by.
const mutate = (find, replace) => {
  const next = sql.replace(find, replace);
  if (next === sql) throw new Error(`mutation ${MUT} matched nothing; its pattern is stale`);
  sql = next;
};

if (MUT === 'settlenow') {
  mutate('refreshed_at     = case when p_ok then coalesce(d.claim_dirty_at, d.dirty_at) else d.refreshed_at end,',
         'refreshed_at     = case when p_ok then now() else d.refreshed_at end,');
}
if (MUT === 'nodedupe') {
  mutate("create unique index if not exists shopify_webhook_events_once\n  on public.shopify_webhook_events (connection_id, webhook_id);",
         "create index if not exists shopify_webhook_events_once\n  on public.shopify_webhook_events (connection_id, webhook_id);");
}
if (MUT === 'anyowner') {
  mutate("     and d.claimed_by = btrim(coalesce(p_owner, ''));", '     and true;');
}
if (MUT === 'syncoffcounts') {
  mutate('       and coalesce(c.sync_enabled, false) is true\n  loop', '       and true\n  loop');
}
if (MUT === 'alwayskick') {
  mutate(`    if exists (select 1 from public.shopify_live_refresh_days d
                where d.connection_id = r_conn.id
                  and d.day_date = any (v_days)
                  and d.claim_expires_at > now())
    then
      v_busy := true;
    end if;`, '    -- the busy check, removed');
}
if (MUT === 'queuegrant') {
  mutate('revoke all on table public.shopify_webhook_events from anon, authenticated;',
         '-- the revoke, removed');
}
if (MUT === 'capforever') {
  mutate(`          attempts = case when public.shopify_live_refresh_days.attempts >= 8 then 0
                          else public.shopify_live_refresh_days.attempts end;`,
  '          attempts = public.shopify_live_refresh_days.attempts;');
}

await db.exec(sql);
await db.exec(sql);

// ---------------------------------------------------------------------------
// What #1682 left in the connection's meta, so the move in 20261214140000 has
// something to move.
await db.query(`update public.shopify_connections
   set meta = jsonb_build_object(
     'last_sales_sync_at', '2026-12-14T02:00:00Z',
     'last_webhook_at', '2026-12-14T05:00:00Z',
     'live_sku_meta', jsonb_build_object('at', '2026-12-14T04:00:00Z',
        'skus', jsonb_build_object('TEE-1', jsonb_build_object('product_title', 'Tee'))),
     'order_webhooks', jsonb_build_object('registered_at', '2026-12-10T00:00:00Z',
        'address', 'https://p/functions/v1/shopify-order-webhook',
        'topics', jsonb_build_array('ORDERS_CREATE')))
 where id = $1`, [C1]);

let sql2 = await readFile(new URL('../../supabase/migrations/20261214140000_shopify_live_state.sql', import.meta.url), 'utf8');
const mutate2 = (find, replace) => {
  const next = sql2.replace(find, replace);
  if (next === sql2) throw new Error(`mutation ${MUT} matched nothing; its pattern is stale`);
  sql2 = next;
};
if (MUT === 'invokerview') {
  mutate2('with (security_invoker = false) as', 'with (security_invoker = true) as');
}
if (MUT === 'viewnofilter') {
  mutate2('   and c.company_entity_id = public.active_company_id();', ';');
}
if (MUT === 'stategrant') {
  mutate2('revoke all on table public.shopify_live_state from anon, authenticated;',
          '-- the revoke, removed');
}
if (MUT === 'nomove') {
  mutate2(" where c.meta ?| array['last_webhook_at', 'last_live_refresh_at', 'order_webhooks', 'live_sku_meta']\non conflict",
    ' where false\non conflict');
}

// 20261214140000 RE-CREATES both functions, so a mutation of either has to be
// made in this file too or the second migration quietly undoes it and the
// suite goes green on the unmutated code.
if (MUT === 'settlenow') {
  mutate2('refreshed_at     = case when p_ok then coalesce(d.claim_dirty_at, d.dirty_at) else d.refreshed_at end,',
          'refreshed_at     = case when p_ok then now() else d.refreshed_at end,');
}
if (MUT === 'anyowner') {
  mutate2("     and d.claimed_by = btrim(coalesce(p_owner, ''))\n  returning", '     and true\n  returning');
}
if (MUT === 'syncoffcounts') {
  mutate2('       and coalesce(c.sync_enabled, false) is true\n  loop', '       and true\n  loop');
}
if (MUT === 'alwayskick') {
  mutate2(`    if exists (select 1 from public.shopify_live_refresh_days d
                where d.connection_id = r_conn.id
                  and d.day_date = any (v_days)
                  and d.claim_expires_at > now())
    then
      v_busy := true;
    end if;`, '    -- the busy check, removed');
}
if (MUT === 'capforever') {
  mutate2(`          attempts = case when public.shopify_live_refresh_days.attempts >= 8 then 0
                          else public.shopify_live_refresh_days.attempts end;`,
  '          attempts = public.shopify_live_refresh_days.attempts;');
}
await db.exec(sql2);
await db.exec(sql2);

// ---------------------------------------------------------------------------
let sql3 = await readFile(new URL('../../supabase/migrations/20261214170000_shopify_live_claim_horizon.sql', import.meta.url), 'utf8');
const mutate3 = (find, replace) => {
  const next = sql3.replace(find, replace);
  if (next === sql3) throw new Error(`mutation ${MUT} matched nothing; its pattern is stale`);
  sql3 = next;
};
// 20261214170000 RE-CREATES the freshness view, so a mutation of it has to be
// made here too -- the same trap that made five mutations vacuous when
// 20261214140000 re-created the two functions.
if (MUT === 'invokerview') {
  mutate3('with (security_invoker = false) as', 'with (security_invoker = true) as');
}
if (MUT === 'viewnofilter') {
  mutate3('   and c.company_entity_id = public.active_company_id();', ';');
}
if (MUT === 'keepunclaimable') {
  mutate3("  delete from public.shopify_live_refresh_days\n   where (refreshed_at is null or dirty_at > refreshed_at)\n     and day_date < current_date - 10;",
    '  -- the unclaimable-day prune, removed');
}
if (MUT === 'pendinganyday') {
  mutate3("                    and d.day_date >= current_date - 3\n                    and d.day_date <= current_date + 1), 0) as days_pending",
    '), 0) as days_pending');
}
if (MUT === 'anyoldclaim') {
  mutate3('       and d.day_date >= current_date - 3\n       and d.day_date <= current_date + 1\n', '');
}
await db.exec(sql3);
await db.exec(sql3);

// ---------------------------------------------------------------------------
let sql4 = await readFile(new URL('../../supabase/migrations/20261214190000_sales_day_atomic_swap.sql', import.meta.url), 'utf8');
const mutate4 = (find, replace) => {
  const next = sql4.replace(find, replace);
  if (next === sql4) throw new Error(`mutation ${MUT} matched nothing; its pattern is stale`);
  sql4 = next;
};
if (MUT === 'swapkeepsnone') {
  // Anchored on the DELETE, not on the staleness query above it, which carries
  // the same line more deeply indented -- a shorter pattern matched that one
  // instead and the mutation went vacuously green.
  mutate4(`     and coalesce(d.total_orders, 0) > 0
     and d.day_date >= p_start
     and d.day_date <= p_end
     and not (d.day_date = any (v_stale));`,
  `     and d.day_date >= p_start
     and d.day_date <= p_end
     and not (d.day_date = any (v_stale));`);
}
if (MUT === 'swapanyshop') {
  mutate4("     and d.shop_domain = p_shop\n     and d.source = p_source\n", '');
}
if (MUT === 'swapanyday') {
  // The window bound on the swap's DELETE. Its pattern went stale when that statement gained the
  // stale-day clause, and `mutate4` then THREW before a single check ran -- which the workflow,
  // requiring only a non-zero exit, reported as "swapanyday failed the suite, as it must". A
  // mutation that cannot run reads exactly like a mutation that caught the bug. Cycle 2 on #1775.
  mutate4("     and d.day_date >= p_start\n     and d.day_date <= p_end\n     and not (d.day_date = any (v_stale));",
    "     and not (d.day_date = any (v_stale));");
}
if (MUT === 'stagestays') {
  mutate4('  delete from public.sales_by_day_rebuild s where s.token = p_token;',
    '  -- the staging clear, removed');
}
if (MUT === 'stagegrant') {
  mutate4('revoke all on table public.sales_by_day_rebuild from anon, authenticated;',
    '-- the revoke, removed');
}
if (MUT === 'staleoverwrites') {
  mutate4('     where x.newest > p_synced_at;', '     where false;');
}
await db.exec(sql4);
await db.exec(sql4);

const record = (webhookId, days = [DAY], topic = 'orders/create', shop = SHOP) =>
  one('select public.shopify_webhook_record($1,$2,$3,$4,$5) as out',
    [shop, topic, webhookId, new Date().toISOString(), days]);
const claim = (owner, limit = 5, lease = 120) =>
  rows('select * from public.shopify_claim_live_refresh($1,$2,$3)', [owner, lease, limit]);
const finish = (conn, day, owner, ok, err = null) =>
  one('select public.shopify_finish_live_refresh($1,$2,$3,$4,$5) as out', [conn, day, owner, ok, err]);
const dueDays = () => rows(`select connection_id, day_date, attempts from public.shopify_live_refresh_days
   where refreshed_at is null or dirty_at > refreshed_at order by connection_id, day_date`);

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

const selectable = async (relation, role = 'authenticated') => {
  const { ok } = await one('select has_table_privilege($1, $2, \'select\') as ok', [role, `public.${relation}`]);
  return ok;
};

// A ── the shape ------------------------------------------------------------
check('A tables have RLS and no browser grant, and the retry index is unique', async () => {
  const rls = await rows(`select c.relname, c.relrowsecurity from pg_class c
     where c.relname in ('shopify_webhook_events','shopify_live_refresh_days')`);
  assert.equal(rls.length, 2);
  for (const r of rls) assert.equal(r.relrowsecurity, true, `${r.relname} has RLS off`);
  for (const t of ['shopify_webhook_events', 'shopify_live_refresh_days']) {
    for (const role of ['authenticated', 'anon']) {
      const { ok } = await one('select has_table_privilege($1, $2, \'select\') as ok', [role, `public.${t}`]);
      assert.equal(ok, false, `${role} can read ${t}`);
    }
  }
  const idx = await rows(`select i.indisunique, pg_get_indexdef(i.indexrelid) as def from pg_index i
     where i.indrelid = 'public.shopify_webhook_events'::regclass and i.indisunique
       and pg_get_indexdef(i.indexrelid) like '%webhook_id%'`);
  assert.equal(idx.length, 1, 'no unique index on (connection_id, webhook_id)');
});

check('A the three functions are out of the browser\'s reach', async () => {
  for (const sig of ['public.shopify_webhook_record(text, text, text, timestamptz, date[])',
    'public.shopify_claim_live_refresh(text, integer, integer)',
    'public.shopify_finish_live_refresh(uuid, date, text, boolean, text)']) {
    const { exists } = await one('select to_regprocedure($1) is not null as exists', [sig]);
    assert.equal(exists, true, `${sig} is missing`);
    for (const role of ['authenticated', 'anon']) {
      const { ok } = await one('select has_function_privilege($1,$2,\'execute\') as ok', [role, sig]);
      assert.equal(ok, false, `${role} can execute ${sig}`);
    }
  }
});

// B ── one delivery, every live connection ----------------------------------
check('B a delivery marks the day for every LIVE connection to that shop and no other', async () => {
  const { out } = await record('delivery-1');
  assert.equal(Number(out.connections), 2, 'the paused, the inactive or another shop\'s connection was counted');
  assert.equal(Number(out.recorded), 2);
  const due = await dueDays();
  assert.deepEqual(due.map((d) => d.connection_id).sort(), [C1, C2].sort());
  assert.equal(ymd(due[0].day_date), DAY);
  const stamped = await rows('select connection_id from public.shopify_live_state where last_webhook_at is not null order by connection_id');
  assert.deepEqual(stamped.map((r) => r.connection_id).sort(), [C1, C2].sort());
  const inMeta = await rows(`select id from public.shopify_connections where meta ? 'last_webhook_at'`);
  assert.equal(inMeta.length, 0, 'the stamp is still rewriting the connection\'s jsonb on every delivery');
});

check('B a shop nobody has connected is recorded as nothing, not as an error', async () => {
  const { out } = await record('delivery-stranger', [DAY], 'orders/create', 'nobody.myshopify.com');
  assert.equal(Number(out.connections), 0);
  assert.equal(Number(out.recorded), 0);
});

// C ── Shopify retries ------------------------------------------------------
check('C a retried delivery records nothing and moves no day', async () => {
  const before = await one('select dirty_at from public.shopify_live_refresh_days where connection_id = $1', [C1]);
  const { out } = await record('delivery-1');
  assert.equal(Number(out.recorded), 0, 'a retried delivery counted as news');
  assert.equal(Number(out.duplicate), 2);
  const after = await one('select dirty_at from public.shopify_live_refresh_days where connection_id = $1', [C1]);
  assert.equal(String(after.dirty_at), String(before.dirty_at), 'a retry moved the dirty stamp');
  const { n } = await one('select count(*)::int as n from public.shopify_webhook_events where webhook_id = $1', ['delivery-1']);
  assert.equal(n, 2, 'a retried delivery was written again');
});

check('C a delivery while that day is already being rebuilt asks for no second rebuild', async () => {
  // Nothing claimed: this is the delivery that should start a rebuild.
  const first = await record('delivery-kick-1', [DAY]);
  assert.equal(first.out.kick, true);
  // Now one is in flight, holding the lease...
  const held = await claim('runner-kick');
  assert.ok(held.length >= 1);
  // ...and the next order of the same drop arrives. It is news -- the day
  // stays dirty and will be rebuilt again -- but it must not ask for a second
  // run that can only claim nothing.
  const second = await record('delivery-kick-2', [DAY]);
  assert.ok(Number(second.out.recorded) >= 1, 'the second order was not recorded');
  assert.equal(second.out.kick, false, 'a drop of 400 orders would become 400 calls that can claim nothing');
  // Clean up: give the days back for the checks that follow.
  await db.query('update public.shopify_live_refresh_days set claim_expires_at = null, claimed_by = null, claim_dirty_at = null');
});

// D ── the lease ------------------------------------------------------------
check('D a claim leases the day, and a second caller gets nothing while it is held', async () => {
  const mine = await claim('runner-one');
  assert.equal(mine.length, 2);
  const theirs = await claim('runner-two');
  assert.equal(theirs.length, 0, 'a leased day was handed to a second runner');
});

check('D an expired lease is claimable again', async () => {
  await db.query('update public.shopify_live_refresh_days set claim_expires_at = now() - interval \'1 minute\'');
  const again = await claim('runner-three');
  assert.equal(again.length, 2);
});

// E ── settling -------------------------------------------------------------
check('E settling as the wrong owner clears nothing', async () => {
  const { out } = await finish(C1, DAY, 'somebody-else', true);
  assert.equal(out, false);
  const due = await dueDays();
  assert.equal(due.length, 2, 'a day was settled by a runner that did not hold it');
});

check('E settling well clears the day and stamps the live-state row', async () => {
  const { out } = await finish(C1, DAY, 'runner-three', true);
  assert.equal(out, true);
  const due = await dueDays();
  assert.deepEqual(due.map((d) => d.connection_id), [C2]);
  const state = await one('select last_live_refresh_at from public.shopify_live_state where connection_id = $1', [C1]);
  assert.ok(state.last_live_refresh_at, 'the live-state row was not stamped');
});

check('E a failure leaves the day due, with its reason', async () => {
  // C2's day is still leased to runner-three, which claimed both and settled
  // only C1 -- so this is that same runner reporting its second day failed.
  const { out } = await finish(C2, DAY, 'runner-three', false, 'Shopify said 429');
  assert.equal(out, true);
  const row = await one('select last_error, attempts, claimed_by from public.shopify_live_refresh_days where connection_id = $1', [C2]);
  assert.match(row.last_error, /429/);
  assert.equal(row.claimed_by, null);
  const due = await dueDays();
  assert.ok(due.some((d) => d.connection_id === C2), 'a failed day stopped being due');
});

// F ── the race this whole design is about ----------------------------------
check('F a webhook that arrives mid-rebuild survives that rebuild\'s own success', async () => {
  // The day is claimed...
  const held = await claim('runner-five', 5);
  assert.ok(held.length >= 1);
  const target = held[0];
  const day = ymd(target.day_date);
  // ...and while it is being rebuilt, a NEW order for the same day arrives.
  const { out } = await record('delivery-mid-rebuild', [day]);
  assert.ok(Number(out.recorded) >= 1);
  // The rebuild then finishes, successfully, with what it fetched BEFORE that
  // order existed.
  const { out: settled } = await finish(target.connection_id, day, 'runner-five', true);
  assert.equal(settled, true);
  const due = await dueDays();
  assert.ok(due.some((d) => d.connection_id === target.connection_id && ymd(d.day_date) === day),
    'the order that arrived mid-rebuild was swallowed by that rebuild -- today\'s sales would stay short until the nightly run');
});

// G ── the attempt cap ------------------------------------------------------
check('G a day at the attempt cap stops being claimed, and a new event revives it', async () => {
  await db.exec(`delete from public.shopify_live_refresh_days;
                 delete from public.shopify_webhook_events;`);
  await record('delivery-cap');
  await db.query('update public.shopify_live_refresh_days set attempts = 8, claim_expires_at = null');
  assert.equal((await claim('runner-six')).length, 0, 'a day past the cap was claimed again');
  const { out } = await record('delivery-cap-2');
  assert.ok(Number(out.recorded) >= 1);
  assert.ok((await claim('runner-seven')).length >= 1, 'a new event did not revive a capped day');
});

// H ── housekeeping ---------------------------------------------------------
check('H pruning clears old receipts and finished days, and keeps a dirty one', async () => {
  await db.exec(`delete from public.shopify_live_refresh_days;
                 delete from public.shopify_webhook_events;`);
  await record('delivery-old');
  await db.exec(`update public.shopify_webhook_events set received_at = now() - interval '10 days';`);
  // One day finished a fortnight ago, one still dirty.
  await db.query(`update public.shopify_live_refresh_days
                     set refreshed_at = now() - interval '14 days', dirty_at = now() - interval '14 days'
                   where connection_id = $1`, [C1]);
  const { out } = await one('select public.shopify_webhook_prune(3) as out');
  assert.equal(Number(out), 2, 'the old receipts were not pruned');
  const left = await rows('select connection_id from public.shopify_live_refresh_days');
  assert.deepEqual(left.map((r) => r.connection_id), [C2], 'pruning took a day that still needed doing');
});

// I ── what a page reads ----------------------------------------------------
check('I the freshness view is a definer wrapper with its own tenant filter', async () => {
  const { opts } = await one(`select c.reloptions::text as opts from pg_class c
     where c.oid = 'public.shopify_live_freshness_v'::regclass`);
  // days_pending counts shopify_live_refresh_days, which no browser may read,
  // so an invoker view raises "permission denied" on any select naming it.
  assert.match(String(opts), /security_invoker=false/);
  const { def } = await one(`select pg_get_viewdef('public.shopify_live_freshness_v'::regclass) as def`);
  assert.match(def, /active_company_id/, 'a definer view with no company filter has no tenant boundary at all');
});

check('I the freshness view reads the live-state stamps, not the connection\'s meta', async () => {
  await db.query(`insert into public.shopify_live_state
      (connection_id, company_entity_id, last_webhook_at, last_live_refresh_at, webhooks_registered_at)
    values ($1, $2, '2026-12-14T05:00:00Z', '2026-12-14T05:01:00Z', '2026-12-10T00:00:00Z')
    on conflict (connection_id) do update
      set last_webhook_at = excluded.last_webhook_at,
          last_live_refresh_at = excluded.last_live_refresh_at,
          webhooks_registered_at = excluded.webhooks_registered_at`, [C1, A]);
  await db.query(`select set_config('silo.company', $1, false)`, [A]);
  const row = await one('select * from public.shopify_live_freshness_v where connection_id = $1', [C1]);
  assert.ok(row.last_webhook_at);
  assert.ok(row.last_live_refresh_at);
  assert.ok(row.webhooks_registered_at);
  assert.ok(row.last_sales_sync_at, 'the nightly watermark is still read from the connection itself');
  assert.equal(Number(row.days_pending), 0);
  const gone = await rows('select 1 from public.shopify_live_freshness_v where connection_id = $1', [C4]);
  assert.equal(gone.length, 0, 'a removed connection is still offered as live');
});

// L ── the tenant boundary of a definer view is its own where clause ---------
check('L the freshness view shows a workspace only its own stores', async () => {
  await db.query(`select set_config('silo.company', $1, false)`, [B]);
  const mine = await rows('select connection_id from public.shopify_live_freshness_v order by connection_id');
  assert.deepEqual(mine.map((r) => r.connection_id), [C2], 'a workspace can read another workspace\'s stores');
  assert.equal(await selectable('shopify_live_freshness_v'), true, 'no browser can read the view at all');
  assert.equal(await selectable('shopify_live_state'), false, 'the live-state row, catalogue and all, is open to the browser');
  await db.query(`select set_config('silo.company', $1, false)`, [A]);
});

// K ── the move out of meta -------------------------------------------------
check('K the migration MOVED what #1682 left in meta, rather than copying it', async () => {
  const state = await one(`select webhooks_registered_at, webhooks_address, webhooks_topics,
      sku_meta, sku_meta_at from public.shopify_live_state where connection_id = $1`, [C1]);
  assert.ok(state.webhooks_registered_at, 'the registration was not carried over, so the store re-registers');
  assert.match(String(state.webhooks_address), /shopify-order-webhook/);
  assert.deepEqual(state.webhooks_topics, ['ORDERS_CREATE']);
  assert.ok(state.sku_meta && state.sku_meta['TEE-1'], 'the catalogue cache was not carried over');
  assert.ok(state.sku_meta_at);
  const { meta } = await one('select meta from public.shopify_connections where id = $1', [C1]);
  assert.deepEqual(Object.keys(meta).sort(), ['last_sales_sync_at'],
    'the live feed is still carrying its state, catalogue and all, in the connection\'s jsonb');
});

check('I the minute job that drains the queue is scheduled', async () => {
  const job = await one(`select * from public.silo_cron_jobs where job_key = 'shopify_live_refresh'`);
  assert.ok(job, 'the sweep is not scheduled, so a day left dirty is never rebuilt');
});

// N ── a day is replaced in one transaction ---------------------------------
const stage = async (token, rows) => {
  for (const row of rows) {
    await db.query('insert into public.sales_by_day_rebuild (token, company_entity_id, row) values ($1,$2,$3::jsonb)',
      [token, A, JSON.stringify(row)]);
  }
};
const salesRow = (over = {}) => ({
  company_entity_id: A, location_tag: 'online', location_name: 'Online', source: 'shopify_api',
  day_date: DAY, product_name: 'Tee', sku: 'TEE-1', product_type: 'Apparel', vendor_original: 'BB',
  total_quantity_sold: 1, total_orders: 1, total_gross_sales: 100, total_discounts: 0,
  total_refunds: 0, total_net_sales: 100, taxes: 0, shipping: 0, total_sales: 100,
  shop_domain: SHOP, sync_batch_id: 'b', synced_at: '2026-12-14T06:00:00Z', row_hash: 'h-new',
  ...over,
});
const TOKEN = '44444444-4444-4444-8444-444444444444';
// The fetch every staged row below came from.
const STAMP = '2026-12-14T06:00:00Z';

check('N the swap replaces the window and leaves everything else alone', async () => {
  await db.query('delete from public.sales_by_day');
  await db.query('delete from public.sales_by_day_rebuild');
  // What a reader would see half-built: the OLD rows of the day being rebuilt,
  // a refund row dated inside it, a day outside the window, and another shop.
  // synced_at is set explicitly and OLDER than STAMP: these are the rows a
  // previous fetch left, and the swap declines a day whose rows are newer than
  // the fetch it is carrying.
  await db.query(`insert into public.sales_by_day
      (company_entity_id, location_tag, source, day_date, shop_domain, total_orders, total_sales, row_hash, synced_at)
    values ($1,'online','shopify_api',$2::date,$3, 4, 87750, 'h-old', $4::timestamptz),
           ($1,'online','shopify_api',$2::date,$3, 0, -10, 'h-refund', $4::timestamptz),
           ($1,'online','shopify_api',$2::date - 1,$3, 2, 500, 'h-other-day', $4::timestamptz),
           ($1,'online','shopify_api',$2::date,'two.myshopify.com', 3, 900, 'h-other-shop', $4::timestamptz),
           ($1,'online','better_reports',$2::date,$3, 9, 42, 'h-other-source', $4::timestamptz)`,
    [A, DAY, SHOP, '2026-12-14T02:00:00Z']);

  await stage(TOKEN, [salesRow({ total_sales: 135669 })]);
  const { out } = await one(
    'select public.shopify_commit_sales_day_rebuild($1,$2,$3,$4,$5::date,$6::date,$7::timestamptz) as out',
    [TOKEN, A, SHOP, 'shopify_api', DAY, DAY, STAMP],
  );
  assert.equal(out.deleted, 1, 'the day\'s own sales row was not replaced');
  assert.equal(out.inserted, 1);

  const left = await rows('select row_hash, total_sales from public.sales_by_day order by row_hash');
  assert.deepEqual(left.map((r) => r.row_hash),
    ['h-new', 'h-other-day', 'h-other-shop', 'h-other-source', 'h-refund'],
    'the swap reached past the window it was given');
  assert.equal(Number(left.find((r) => r.row_hash === 'h-new').total_sales), 135669);

  // Staging is cleared, so the next rebuild cannot write this one's rows too.
  assert.equal((await one('select count(*)::int as n from public.sales_by_day_rebuild')).n, 0);
});

check('N a refund row inside the window is refreshed by hash, not duplicated', async () => {
  await db.query('delete from public.sales_by_day_rebuild');
  await stage(TOKEN, [salesRow({ row_hash: 'h-refund', total_orders: 0, total_sales: -25 })]);
  await one('select public.shopify_commit_sales_day_rebuild($1,$2,$3,$4,$5::date,$6::date,$7::timestamptz) as out',
    [TOKEN, A, SHOP, 'shopify_api', DAY, DAY, STAMP]);
  const refunds = await rows("select total_sales from public.sales_by_day where row_hash = 'h-refund'");
  assert.equal(refunds.length, 1, 'the refund row was duplicated');
  assert.equal(Number(refunds[0].total_sales), -25, 'the refund row was not refreshed');
});

check('N a day whose orders all went away is emptied, and the window is required', async () => {
  await db.query('delete from public.sales_by_day_rebuild');
  const { out } = await one(
    'select public.shopify_commit_sales_day_rebuild($1,$2,$3,$4,$5::date,$6::date,$7::timestamptz) as out',
    [TOKEN, A, SHOP, 'shopify_api', DAY, DAY, STAMP],
  );
  assert.equal(out.inserted, 0);
  assert.equal((await one("select count(*)::int as n from public.sales_by_day where row_hash = 'h-new'")).n, 0,
    'a cancelled day keeps its sales for ever');

  await assert.rejects(
    db.query('select public.shopify_commit_sales_day_rebuild($1,$2,$3,$4,$5::date,$6::date,$7::timestamptz)',
      [TOKEN, A, SHOP, 'shopify_api', DAY, '2026-12-01', STAMP]),
    /window/,
    'an end before its start was accepted, which deletes nothing and inserts anyway',
  );
});

check('N a day already rebuilt from a NEWER fetch is left exactly as it is', async () => {
  // Two rebuilds of one day can finish in either order. The lock serialises
  // them; this is what decides which one's numbers survive. Judged per day, so
  // a run whose newest day was overtaken still rebuilds the rest -- that is
  // how yesterday keeps converging on the nightly run.
  await db.query('delete from public.sales_by_day');
  await db.query('delete from public.sales_by_day_rebuild');
  await db.query(`insert into public.sales_by_day
      (company_entity_id, location_tag, source, day_date, shop_domain, total_orders, total_sales, row_hash, synced_at)
    values ($1,'online','shopify_api',$2::date,$3, 1, 135669, 'h-fresh', $4::timestamptz),
           ($1,'online','shopify_api',$2::date - 1,$3, 1, 500, 'h-yesterday-old', $5::timestamptz)`,
  [A, DAY, SHOP, '2026-12-14T07:00:00Z', '2026-12-14T02:00:00Z']);

  // An older fetch, carrying the day as it was BEFORE the cancellation, over a
  // two-day window.
  await stage(TOKEN, [
    salesRow({ row_hash: 'h-stale', total_sales: 87750 }),
    salesRow({ row_hash: 'h-yesterday-new', day_date: PREV, total_sales: 480 }),
  ]);
  const { out } = await one(
    'select public.shopify_commit_sales_day_rebuild($1,$2,$3,$4,$5::date,$6::date,$7::timestamptz) as out',
    [TOKEN, A, SHOP, 'shopify_api', PREV, DAY, STAMP],
  );
  assert.deepEqual(out.superseded_days, [DAY], 'the overtaken day was not reported');

  const left = await rows('select row_hash from public.sales_by_day order by row_hash');
  assert.deepEqual(left.map((r) => r.row_hash), ['h-fresh', 'h-yesterday-new'],
    'a slower older rebuild wrote its pre-cancellation rows back over a corrected day');

  // And with no stamp at all the caller is not judged, which is what keeps a
  // by-hand repair possible.
  await db.query('delete from public.sales_by_day_rebuild');
  await stage(TOKEN, [salesRow({ row_hash: 'h-repair', total_sales: 1 })]);
  await one('select public.shopify_commit_sales_day_rebuild($1,$2,$3,$4,$5::date,$6::date,$7::timestamptz) as out',
    [TOKEN, A, SHOP, 'shopify_api', DAY, DAY, null]);
  assert.equal((await one("select count(*)::int as n from public.sales_by_day where row_hash = 'h-repair'")).n, 1);
});

// O ── the staging table ----------------------------------------------------
check('O staging is invisible to a browser, and a stale stage is cleaned up', async () => {
  const { relrowsecurity } = await one("select relrowsecurity from pg_class where oid = 'public.sales_by_day_rebuild'::regclass");
  assert.equal(relrowsecurity, true, 'the staging table has RLS off');
  for (const role of ['anon', 'authenticated']) {
    assert.equal(await selectable('sales_by_day_rebuild', role), false, `${role} can read the staging table`);
    const { ok } = await one(
      "select has_function_privilege($1, 'public.shopify_commit_sales_day_rebuild(uuid, uuid, text, text, date, date, timestamptz)', 'execute') as ok",
      [role],
    );
    assert.equal(ok, false, `${role} can run the swap, which writes sales_by_day directly`);
  }

  // A run that died between staging and the swap leaves rows behind.
  await db.query(`insert into public.sales_by_day_rebuild (token, company_entity_id, row, staged_at)
    values ($1, $2, '{}'::jsonb, now() - interval '2 days')`,
  ['55555555-5555-4555-8555-555555555555', A]);
  await db.query('delete from public.sales_by_day_rebuild where token = $1', [TOKEN]);
  await one('select public.shopify_commit_sales_day_rebuild($1,$2,$3,$4,$5::date,$6::date,$7::timestamptz) as out',
    [TOKEN, A, SHOP, 'shopify_api', DAY, DAY, STAMP]);
  assert.equal((await one('select count(*)::int as n from public.sales_by_day_rebuild')).n, 0,
    'an abandoned stage is kept for ever');
});

// J ── the verify fragment --------------------------------------------------
check('J the verify fragments answer ok, and every statement in them runs', async () => {
  const text = (await Promise.all([
    'shopify_order_webhooks.sql',
    'shopify_live_claim_horizon.sql',
    'sales_day_atomic_swap.sql',
  ].map((f) => readFile(new URL(`../../supabase/verify_v2_schema.d/${f}`, import.meta.url), 'utf8')))).join('\n');
  const statements = splitSqlStatements(text);
  assert.ok(statements.length >= 1);
  let answered = 0;
  for (const statement of statements) {
    const result = await db.query(statement.text);
    for (const row of result.rows || []) {
      for (const value of Object.values(row)) {
        answered += 1;
        assert.equal(value, 'ok', `verify fragment answered ${value}`);
      }
    }
  }
  assert.ok(answered >= 1, 'the fragment answered nothing');
});

// M ── which days a live rebuild may CLAIM ----------------------------------
check('M a day outside the live horizon is never claimed, and today\'s still is', async () => {
  // The webhook refuses to queue one, but the days already queued would still
  // be claimed -- oldest dirty first, one per run -- so today's sales would wait
  // behind a backlog that can only end in WORKER_RESOURCE_LIMIT.
  await db.query('delete from public.shopify_live_refresh_days');
  const old = '2026-09-01';
  const { today } = await one("select (current_date)::text as today");
  await db.query(`insert into public.shopify_live_refresh_days
      (connection_id, day_date, company_entity_id, dirty_at)
    values ($1, $2::date, $3, now() - interval '2 days'),
           ($1, $4::date, $3, now())`, [C1, old, A, today]);

  const claimed = await rows(`select * from public.shopify_claim_live_refresh('sweep', 60, 5)`);
  assert.deepEqual(claimed.map((r) => ymd(r.day_date)), [today],
    'a historical day was claimed, which is a worker killed and a day that still is not done');

  // Not deleted and not marked clean: it is an honest record that the day is
  // owed to the nightly, and the prune clears it once it is no longer dirty.
  const left = await one('select refreshed_at, attempts from public.shopify_live_refresh_days where day_date = $1::date', [old]);
  assert.equal(left.refreshed_at, null);
  assert.equal(left.attempts, 0, 'an unclaimable day still burned an attempt');
});

check('M a dirty day nothing can claim is pruned, and is not counted as pending', async () => {
  // It can never be settled -- the claim skips it -- so without the prune it is
  // dirty for ever: one row per historical day ever touched, and days_pending
  // reporting a backlog that can never drain on the view a page reads.
  await db.query('delete from public.shopify_live_refresh_days');
  const { today } = await one("select (current_date)::text as today");
  await db.query(`insert into public.shopify_live_refresh_days
      (connection_id, day_date, company_entity_id, dirty_at)
    values ($1, (current_date - 40)::date, $2, now()),
           ($1, $3::date, $2, now())`, [C1, A, today]);

  await db.query(`select set_config('silo.company', $1, false)`, [A]);
  const seen = await one('select days_pending from public.shopify_live_freshness_v where connection_id = $1', [C1]);
  assert.equal(Number(seen.days_pending), 1, 'a day the live feed has handed to the nightly is still counted against it');

  await db.query('select public.shopify_webhook_prune(3)');
  const left = await rows('select day_date from public.shopify_live_refresh_days where connection_id = $1', [C1]);
  assert.deepEqual(left.map((r) => ymd(r.day_date)), [today],
    'the day nothing can claim is still in the queue');
});

let failed = 0;
for (const [name, fn] of checks) {
  try { await fn(); console.log(`ok   ${name}`); } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}\n     ${String(err?.message ?? err)}`);
  }
}
await db.close();
if (failed) { console.error(`\n${failed} of ${checks.length} checks failed.`); process.exit(1); }
console.log(`\n${checks.length} checks passed.`);
