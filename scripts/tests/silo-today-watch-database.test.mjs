// 20261215120000_silo_today_watch.sql on real PostgreSQL (PGlite), applied
// twice, the way apply_all_post_merge.sql replays every file.
//
// A watch changes what a whole workspace sees, and its SQL runs on every
// reader's Today. So it is proved that: only an admin of the ACTIVE company
// starts or stops one; start copies the OFFER's query (never the caller's) into
// that company's own check; stop reaches only a watch started that way, in
// that company; a pause is the person's own row and only its date changes; the
// shipped Returns watcher and its backtest RUN and say what they should.
//
// Run: node --test scripts/tests/silo-today-watch-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const CANVAS = new URL('../../supabase/migrations/20261213090000_silo_today_canvas.sql', import.meta.url);
const MIGRATION = new URL('../../supabase/migrations/20261215120000_silo_today_watch.sql', import.meta.url);
const VERIFY = new URL('../../supabase/verify_v2_schema.d/silo_today_watch.sql', import.meta.url);

const MUT = process.env.SILO_TODAY_WATCH_MUTATION || '';
const MUTS = ['startanyone', 'stopanyone', 'stopshipped', 'stopanyco', 'startoverother', 'mutesall', 'muteother', 'muterewrite', 'offerwrite', 'firealways', 'nolyfloor'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

function mutate(sql) {
  const swap = (from, to) => {
    if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
    sql = sql.split(from).join(to);
  };
  if (MUT === 'startanyone') swap("    raise exception 'Only a workspace admin can start a watch' using errcode = '42501';", '    null;');
  if (MUT === 'stopanyone') swap("    raise exception 'Only a workspace admin can stop a watch for everyone' using errcode = '42501';", '    null;');
  if (MUT === 'stopshipped') swap("   where c.check_key = p_check and c.company_entity_id = v_co and c.origin = 'person' and c.active;", "   where c.check_key = p_check and (c.company_entity_id = v_co or c.company_entity_id is null) and c.active;");
  if (MUT === 'stopanyco') swap("   where c.check_key = p_check and c.company_entity_id = v_co and c.origin = 'person' and c.active;", "   where c.check_key = p_check and c.origin = 'person' and c.active;");
  if (MUT === 'startoverother') swap("   where public.silo_today_checks.company_entity_id = v_co\n     and public.silo_today_checks.origin = 'person';", "   where true;");
  if (MUT === 'mutesall') swap("  using (company_entity_id = public.active_company_id() and created_by = auth.uid());\ndrop policy if exists silo_today_watch_mutes_add", "  using (company_entity_id = public.active_company_id());\ndrop policy if exists silo_today_watch_mutes_add");
  if (MUT === 'muteother') swap("  with check (company_entity_id = public.active_company_id() and created_by = auth.uid());\ndrop policy if exists silo_today_watch_mutes_change", "  with check (company_entity_id = public.active_company_id());\ndrop policy if exists silo_today_watch_mutes_change");
  if (MUT === 'muterewrite') swap('revoke update on table public.silo_today_watch_mutes from authenticated;\ngrant update (until)', 'grant update on table public.silo_today_watch_mutes to authenticated;\ngrant update (until)');
  if (MUT === 'offerwrite') swap('revoke insert, update, delete on table public.silo_today_watch_offers from authenticated;', 'grant insert on table public.silo_today_watch_offers to authenticated;');
  if (MUT === 'firealways') swap('coalesce(t.n, 0) >= 1.25 * coalesce(l.n, 0) and coalesce(l.n, 0) >= 20 as fired', 'true as fired');
  if (MUT === 'nolyfloor') swap('coalesce(t.n, 0) >= 1.25 * coalesce(l.n, 0) and coalesce(l.n, 0) >= 20 as fired', 'coalesce(t.n, 0) >= 1.25 * coalesce(l.n, 0) as fired');
  return sql;
}

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002';
// Today is Tue 2026-12-15: last full week starts Mon Dec 7.
const TODAY = '2026-12-15';

const as = async (uid, company, admin) => {
  await db.exec('reset role;');
  await db.query('select set_config($1,$2,false), set_config($3,$4,false), set_config($5,$6,false)',
    ['test.uid', uid || '', 'test.company', company || '', 'test.admin', admin ? 'on' : '']);
  await db.exec(uid === 'anon' ? 'set role anon;' : 'set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const refused = async (sql, params = []) => { try { await db.query(sql, params); return false; } catch (e) { return true; } };

await db.exec(`
create role anon;
create role authenticated;
create role service_role;
create schema auth;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(nullif(current_setting('test.uid', true), ''), 'anon')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.is_entity_admin(p uuid) returns boolean language sql stable as
  $$ select coalesce(current_setting('test.admin', true), '') = 'on' and p = public.active_company_id() $$;
create function public.silo_business_today() returns date language sql stable as $$ select date '${TODAY}' $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}'), ('${B}');
create table public.silo_action_requests (id uuid primary key default gen_random_uuid());
create table public.redo_returns (id bigserial primary key, company_entity_id uuid, redo_created_at timestamptz, refund_amount numeric);
grant select on public.redo_returns to authenticated;
grant execute on function public.silo_business_today() to authenticated;
`);
// Workspace A: 30 a week last year, 30 a week this year, except the week of
// Nov 16 (60, +100%) and last week Dec 7 (40, +33%). Week of Nov 23: 37 (+23%,
// under the bar). Workspace B: 200 every week this year, nothing last year.
await db.exec(`
insert into public.redo_returns (company_entity_id, redo_created_at, refund_amount)
select '${A}', (wk + interval '1 day' + (g || ' minutes')::interval), 10
  from (select (date '2026-12-07' - 7 * k) as wk, k from generate_series(0, 70) k) w,
       lateral generate_series(1, case when wk = date '2026-11-16' then 60 when wk = date '2026-12-07' then 40
                                       when wk = date '2026-11-23' then 37 else 30 end) g;
insert into public.redo_returns (company_entity_id, redo_created_at, refund_amount)
select '${B}', (date '2026-12-07' - 7 * k + interval '1 day' + (g || ' minutes')::interval), 1
  from generate_series(0, 20) k, generate_series(1, 200) g;
`);

const canvasSql = await readFile(CANVAS, 'utf8');
const sql = mutate(await readFile(MIGRATION, 'utf8'));
const fill = (q, co) => q.split('{{company}}').join(`'${co}'::uuid`);

test('A  applies twice; one shipped offer; nobody but the migration writes offers', async () => {
  await db.exec('reset role;');
  await db.exec(canvasSql);
  for (let i = 0; i < 2; i++) for (const s of splitSqlStatements(sql)) if (s.text.trim()) await db.exec(s.text);
  const o = await rows('select offer_key, area_key, company_entity_id from public.silo_today_watch_offers');
  assert.deepEqual(o, [{ offer_key: 'returns.vs_last_year', area_key: 'returns', company_entity_id: null }]);
  await as(U1, A, true);
  assert.ok(await refused("insert into public.silo_today_watch_offers (offer_key, area_key, rule, cadence, check_title, check_query, backtest_query) values ('x.yz', 'returns', 'a rule here', 'weekly', 'T t', 'select 1 where c = {{company}}', 'select 1 where c = {{company}}')"));
  await as('anon', A);
  assert.ok(await refused('select * from public.silo_today_watch_offers'));
});

test('B  the backtest: the weeks over the bar, and never a week with too little last year', async () => {
  await as(U1, A, false);
  const o = await one('select backtest_query from public.silo_today_watch_offers');
  const r = await rows(fill(o.backtest_query, A));
  assert.equal(r.length, 12, 'twelve full weeks');
  assert.equal(r[11].label, 'Dec 7', 'ending with last full week');
  assert.deepEqual(r.filter((x) => x.fired).map((x) => x.label), ['Nov 16', 'Dec 7'], '+23% is under the bar');
  const rb = await rows(fill(o.backtest_query, B));
  assert.equal(rb.filter((x) => x.fired).length, 0, 'no last year (0) is never a 25% rise');
});

test('C  start: admins of the active company only; the offer\'s own query becomes the company\'s check', async () => {
  await as(U2, A, false);
  assert.ok(await refused("select public.silo_today_watch_start('returns.vs_last_year')"), 'a member cannot');
  await as(U1, A, true);
  assert.ok(await refused("select public.silo_today_watch_start('nope.nope')"), 'an unknown offer');
  const k = (await one("select public.silo_today_watch_start('returns.vs_last_year') as k")).k;
  assert.match(k, /^returns\.vs_last_year\.w[0-9a-f]{12}$/);
  await db.exec('reset role;');
  const c = await one('select c.company_entity_id, c.origin, c.area_key, c.active, c.query = o.check_query as same from public.silo_today_checks c, public.silo_today_watch_offers o where c.check_key = $1', [k]);
  assert.deepEqual(c, { company_entity_id: A, origin: 'person', area_key: 'returns', active: true, same: true });
  await as(U2, A, false);
  const seen = await rows('select check_key, query from public.silo_today_checks where check_key = $1', [k]);
  assert.equal(seen.length, 1, 'everyone in the workspace now reads it');
  const fired = await rows(fill(seen[0].query, A));
  assert.equal(fired.length, 12, 'last week fired: the story carries its twelve weeks');
  assert.match(fired[0].headline, /^Returns ran 40 last week, 33% over the same week last year\.$/);
  await as(U2, B, false);
  assert.equal((await rows('select 1 from public.silo_today_checks where check_key = $1', [k])).length, 0, 'not another workspace');
  await db.exec('reset role;');
  await db.query("update public.silo_today_checks set company_entity_id = $1 where check_key = $2", [B, k]);
  await as(U1, A, true);
  assert.ok(await refused("select public.silo_today_watch_start('returns.vs_last_year')"), 'never rewrites a check that is not its own company\'s');
  await db.exec('reset role;');
  await db.query("update public.silo_today_checks set company_entity_id = $1 where check_key = $2", [A, k]);
});

test('D  stop for the workspace: admins, own company, only a watch started on Today', async () => {
  await db.exec('reset role;');
  const k = (await one("select check_key from public.silo_today_checks where origin = 'person'")).check_key;
  const shipped = (await one("select check_key from public.silo_today_checks where company_entity_id is null and active limit 1")).check_key;
  await as(U2, A, false);
  assert.ok(await refused('select public.silo_today_watch_stop($1)', [k]), 'a member cannot');
  await as(U1, B, true);
  assert.ok(await refused('select public.silo_today_watch_stop($1)', [k]), 'not from another workspace');
  await as(U1, A, true);
  assert.ok(await refused('select public.silo_today_watch_stop($1)', [shipped]), 'a shipped check is paused per person, never switched off');
  await db.query('select public.silo_today_watch_stop($1)', [k]);
  await db.exec('reset role;');
  assert.equal((await one('select active from public.silo_today_checks where check_key = $1', [k])).active, false);
  assert.equal((await one('select active from public.silo_today_checks where check_key = $1', [shipped])).active, true);
  await as(U1, A, true);
  await db.query("select public.silo_today_watch_start('returns.vs_last_year')");
  await db.exec('reset role;');
  assert.equal((await one('select active from public.silo_today_checks where check_key = $1', [k])).active, true, 'and can be started again');
});

test('E  a pause is the person\'s own row; only its date changes', async () => {
  await as(U1, A, false);
  await db.query("insert into public.silo_today_watch_mutes (company_entity_id, check_key, until) values ($1, 'stock.runway', now() + interval '30 days')", [A]);
  assert.ok(await refused("insert into public.silo_today_watch_mutes (company_entity_id, created_by, check_key, until) values ($1, $2, 'stock.runway', 'infinity')", [A, U2]), 'not for someone else');
  await db.query("update public.silo_today_watch_mutes set until = 'infinity'");
  assert.ok(await refused("update public.silo_today_watch_mutes set check_key = 'sales.pace'"), 'never re-pointed at another check');
  await as(U2, A, false);
  assert.equal((await rows('select * from public.silo_today_watch_mutes')).length, 0, 'another person sees none of mine');
  await db.query('delete from public.silo_today_watch_mutes');
  await as(U1, A, false);
  assert.equal((await rows('select * from public.silo_today_watch_mutes')).length, 1, 'and cannot remove mine');
  await as(U1, B, false);
  assert.equal((await rows('select * from public.silo_today_watch_mutes')).length, 0, 'per workspace');
  await as('anon', A);
  assert.ok(await refused('select * from public.silo_today_watch_mutes'));
  await as(U1, A, false);
  assert.equal((await rows('delete from public.silo_today_watch_mutes returning id')).length, 1, 'I remove my own');
});

test('F  verify fragment says ok', async () => {
  await db.exec('reset role;');
  const v = await readFile(VERIFY, 'utf8');
  for (const s of splitSqlStatements(v)) {
    if (!s.text.trim()) continue;
    for (const row of await rows(s.text)) assert.equal(row.silo_today_watch, 'ok', row.silo_today_watch);
  }
});
