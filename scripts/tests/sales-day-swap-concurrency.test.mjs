// Two REAL PostgreSQL connections, rebuilding the same day at once.
//
// shopify_commit_sales_day_rebuild (20261214190000) replaces a day in ONE
// transaction, which is what stops a reader seeing it half-built. Atomic is
// not the whole promise: the nightly run and the minute refresh can rebuild
// the same day at the same time, each from its own fetch of Shopify, and
// atomicity alone says nothing about what the two of them leave behind.
//
// Without a lock the second swap's DELETE starts before the first commits, so
// its snapshot never contains the rows the first inserted. It deletes the OLD
// rows -- which the first has already deleted -- and then upserts its own,
// which refreshes a hash they share but cannot remove one that only the first
// run produced. A line cancelled between the two fetches therefore stays in
// the day for ever, with every individual swap still perfectly atomic.
//
// PGlite is a single connection, so scripts/tests/shopify-live-refresh-database
// .test.mjs can prove the swap replaces the right rows and never that two
// sessions leave the right ones behind. This is that second thing.
//
// Found by the independent review of PR #1692, cycle 1, and reproduced here
// against the unlocked function before the advisory lock was added.
//
// Mutations (each must make a specific assertion fail, for the right reason):
//   SALES_SWAP_MUTATION=swap-lock-removed    the per-shop advisory lock goes
//   SALES_SWAP_MUTATION=stale-overwrites     the staleness check goes, so a
//                                            slower older fetch wins
//
// Requires a reachable PostgreSQL server. It SKIPS -- exit 0, loudly -- when
// there is none, the same stance the other concurrency suites take.
//
//   SILO_PG_CONN=postgresql://postgres@/postgres?host=/var/run/postgresql \
//     node scripts/tests/sales-day-swap-concurrency.test.mjs
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e.message); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', (e && e.message) || e); process.exit(1); });
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const mutation = process.env.SALES_SWAP_MUTATION || '';
assert.ok(['', 'swap-lock-removed', 'stale-overwrites'].includes(mutation), `Unknown race mutation: ${mutation}`);

const root = new URL('../../', import.meta.url);
const BASE = process.env.SILO_PG_CONN || process.env.DATABASE_URL || '';

function skip(why) {
  if (process.env.SILO_PG_REQUIRED === '1') {
    console.error(`\nFAILED: a PostgreSQL server was required and ${why}`);
    process.exit(1);
  }
  console.log(`SKIP - sales-day swap concurrency suite: ${why}`);
  console.log('SKIP - set SILO_PG_CONN to a reachable PostgreSQL to run it.');
  process.exit(0);
}

if (spawnSync('psql', ['--version'], { encoding: 'utf8' }).status !== 0) skip('psql is not installed');
const probe = spawnSync('psql', [BASE || 'postgresql://postgres@/postgres', '-XtAc', 'select 1'],
  { encoding: 'utf8', timeout: 10000 });
if (probe.status !== 0) skip(`no server answered (${(probe.stderr || '').trim().split('\n')[0] || 'connection failed'})`);

const admin = BASE || 'postgresql://postgres@/postgres';
const dbName = `silo_swaprace_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const dbConn = admin.replace(/\/[^/?]*(\?|$)/, `/${dbName}$1`);

const run = (conn, args) => {
  const r = spawnSync('psql', [conn, '-X', '-v', 'ON_ERROR_STOP=1', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`psql failed:\n${r.stderr || r.stdout}`);
  return r.stdout;
};

const MARK = '__SILO_MARK__';
function session(name) {
  const p = spawn('bash', ['-c', 'exec psql "$SILO_CONN" -X -A -t -q 2>&1'],
    { env: { ...process.env, SILO_CONN: dbConn, PGAPPNAME: name }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  let waiter = null;
  let done = false;
  p.stdout.on('data', (d) => {
    buf += d.toString();
    if (waiter && buf.includes(MARK)) {
      const i = buf.indexOf(MARK);
      const out = buf.slice(0, i);
      buf = buf.slice(i + MARK.length);
      const w = waiter; waiter = null; w.resolve(out.trim());
    }
  });
  p.on('exit', () => { done = true; if (waiter) waiter.resolve(buf.trim()); });

  return {
    name,
    send(sql) {
      if (done) throw new Error(`${name}: session already closed`);
      if (!/;\s*$/.test(sql)) throw new Error(`${name}: statement must end in ';' -- ${sql.slice(0, 40)}`);
      if (waiter) throw new Error(`${name}: a statement is already in flight`);
      const promise = new Promise((resolve) => { waiter = { resolve }; });
      p.stdin.write(`${sql}\n\\echo ${MARK}\n`);
      return promise;
    },
    async end() { if (!done) { p.stdin.end(); await new Promise((r) => p.on('exit', r)); } },
  };
}

let passed = 0;
const test = async (title, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${title}`); };

const COMPANY = randomUUID();
const SHOP = 'one.myshopify.com';
const DAY = '2026-12-13';

run(admin, ['-c', `create database ${dbName}`]);
let work;
try {
  work = await mkdtemp(join(tmpdir(), 'silo-swaprace-'));

  // sales_by_day as the swap finds it in production, plus the two things the
  // migration is entitled to assume. Nothing else is needed: the function
  // touches one table and its staging.
  const bootstrap = `
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
    end $$;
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
    create function public.attach_stamp_company_entity_id_triggers() returns void
      language plpgsql as $$ begin return; end $$;
  `;

  let sql = await readFile(
    new URL('supabase/migrations/20261214190000_sales_day_atomic_swap.sql', root), 'utf8');

  if (mutation === 'stale-overwrites') {
    const before = sql;
    sql = sql.replace('     where x.newest > p_synced_at;', '     where false;');
    assert.notEqual(sql, before, 'stale-overwrites matched nothing; its pattern is stale');
  }
  if (mutation === 'swap-lock-removed') {
    const before = sql;
    sql = sql.replace(/perform pg_advisory_xact_lock\(\s*hashtextextended\([^;]+\);/, '-- lock removed by the swap-lock-removed mutation');
    assert.notEqual(sql, before, 'swap-lock-removed matched nothing; its pattern is stale');
  }

  const file = async (n, body) => { const f = join(work, n); await writeFile(f, body); return f; };
  run(dbConn, ['-f', await file('00-bootstrap.sql', bootstrap)]);
  run(dbConn, ['-f', await file('01-migration.sql', sql)]);

  // The day as it stands before either run: two rows, $100 of it.
  // synced_at explicitly OLDER than the fetches below: the swap declines a day
  // whose rows are newer than the fetch it carries, which is the subject of the
  // second check.
  run(dbConn, ['-c', `insert into public.sales_by_day
      (company_entity_id, location_tag, source, day_date, shop_domain, total_orders, total_sales, row_hash, synced_at)
    values ('${COMPANY}','online','shopify_api','${DAY}','${SHOP}', 1, 60, 'h-old-1', '2026-12-14T01:00:00Z'),
           ('${COMPANY}','online','shopify_api','${DAY}','${SHOP}', 1, 40, 'h-old-2', '2026-12-14T01:00:00Z')`]);

  const ctl = session('silo-ctl');
  const scalar = async (s, sqlText) => (await s.send(sqlText)).split('\n').pop().trim();

  async function waitUntilBlocked(appName) {
    for (let i = 0; i < 200; i += 1) {
      const ev = await scalar(ctl, `select coalesce(string_agg(wait_event,','),'') from pg_stat_activity
                                    where application_name='${appName}' and wait_event_type='Lock';`);
      if (ev) return ev;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  }

  const stage = (s, token, hashes, stamp = '2026-12-14T06:00:00Z') => s.send(hashes.map((h) => `insert into public.sales_by_day_rebuild (token, company_entity_id, row)
    values ('${token}', '${COMPANY}', jsonb_build_object(
      'company_entity_id','${COMPANY}','location_tag','online','source','shopify_api',
      'day_date','${DAY}','synced_at','${stamp}','shop_domain','${SHOP}','total_orders',1,'total_sales',50,
      'row_hash','${h}'));`).join('\n'));
  const swap = (s, token, stamp = '2026-12-14T06:00:00Z') => s.send(`select public.shopify_commit_sales_day_rebuild(
    '${token}'::uuid, '${COMPANY}'::uuid, '${SHOP}', 'shopify_api', '${DAY}'::date, '${DAY}'::date,
    '${stamp}'::timestamptz);`);
  const hashes = () => scalar(ctl, `select coalesce(string_agg(row_hash, ',' order by row_hash), '(none)')
      from public.sales_by_day where day_date = '${DAY}'::date and shop_domain = '${SHOP}';`);

  await test('two rebuilds of one day cannot leave a row neither of them built', async () => {
    assert.equal(await hashes(), 'h-old-1,h-old-2', 'the day did not start where this check needs it');

    const t1 = randomUUID();
    const t2 = randomUUID();
    const s1 = session('silo-s1');
    const s2 = session('silo-s2');
    let waited = null;
    try {
      // The nightly run: it saw two lines, one of which a later edit removes.
      await s1.send('begin;');
      await stage(s1, t1, ['h-shared', 'h-cancelled-later']);
      await s1.send(`select set_config('application_name','silo-s1',false);`);
      const first = await swap(s1, t1);
      assert.match(first, /"inserted": 2/, 'the first rebuild did not land at all');

      // The minute refresh, from a fetch taken after that edit: it sees the
      // shared line only. It must END the day, not add to it.
      await s2.send('begin;');
      await stage(s2, t2, ['h-shared']);
      await s2.send(`select set_config('application_name','silo-s2',false);`);
      const inflight = swap(s2, t2);

      waited = await waitUntilBlocked('silo-s2');
      assert.ok(waited, 'the second swap did not wait for the first at all');

      await s1.send('commit;');
      await inflight;
      await s2.send('commit;');

      assert.equal(await hashes(), 'h-shared',
        'the day kept a row the newer rebuild never produced: a cancelled line stays sold for ever');
    } finally {
      await s1.end();
      await s2.end();
    }
  });

  await test('a slower older fetch cannot undo a newer one that got there first', async () => {
    // The reverse order, and the one the first check cannot reach: the nightly
    // run reads an order, a cancellation arrives, the minute refresh fetches
    // and COMMITS the corrected day, and the nightly swap then takes the lock.
    // Serialised and atomic, and still wrong, unless the day's own stamps are
    // what decide. Review cycle 2 of #1692.
    run(dbConn, ['-c', `delete from public.sales_by_day`]);
    run(dbConn, ['-c', `insert into public.sales_by_day
        (company_entity_id, location_tag, source, day_date, shop_domain, total_orders, total_sales, row_hash, synced_at)
      values ('${COMPANY}','online','shopify_api','${DAY}','${SHOP}', 1, 100, 'h-before', '2026-12-14T01:00:00Z')`]);

    const older = randomUUID();
    const newer = randomUUID();
    const s1 = session('silo-s1b');
    const s2 = session('silo-s2b');
    try {
      // The nightly run fetched at 05:00 and is slow: it stages and holds.
      await s1.send('begin;');
      await stage(s1, older, ['h-before', 'h-cancelled-later'], '2026-12-14T05:00:00Z');

      // The minute refresh fetched at 06:00, after the cancellation, and
      // commits first.
      await s2.send('begin;');
      await stage(s2, newer, ['h-before'], '2026-12-14T06:00:00Z');
      await swap(s2, newer, '2026-12-14T06:00:00Z');
      await s2.send('commit;');

      const second = await swap(s1, older, '2026-12-14T05:00:00Z');
      await s1.send('commit;');
      assert.equal(await hashes(), 'h-before',
        'the older fetch wrote its pre-cancellation rows back over the corrected day');
      assert.match(second, /"superseded_days": \["2026-12-13"\]/,
        'the day was right, but the older swap did not say it had declined it');
    } finally {
      await s1.end();
      await s2.end();
    }
  });

  await test('the staging of both runs is gone, whoever went second', async () => {
    assert.equal(await scalar(ctl, 'select count(*) from public.sales_by_day_rebuild;'), '0');
  });

  await ctl.end();
  console.log(`\n${passed} race check(s) passed.`);
} finally {
  if (work) await rm(work, { recursive: true, force: true });
  run(admin, ['-c', `drop database if exists ${dbName} with (force)`]);
}
