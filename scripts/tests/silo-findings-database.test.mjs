// 20261224010000_silo_findings.sql on real PostgreSQL (PGlite), on top of the
// real 20261217040000 background engine: the same consent, the same clock.
//
// What it is for: a declared check runs while Today is closed, as the person,
// and becomes ONE item that stays until its fact is over.
//
// Mutations (SILO_FINDINGS_MUTATION=<name>, CI requires a FAIL each):
//   readasrunner    the read never drops to the person
//   oldgrant        a grant given before findings existed covers them
//   nomark          an item read with an older role still shows
//   nomarkkeep      a read made before a role change is still stored
//   goneisdone      out of sight after a role change is reported as done
//   errorisclear    an unreadable answer closes what was open
//   everychange     any number moving is news
//   perissue        two checks on one issue make two items
//   nosnoozewake    getting worse does not bring back a set-aside item
//   earlyread       a read begun before the action closes the item
//   stalestep       an old version of an item can still be pressed
//   anystep         a step is kept whatever the person may run
//   falldown        an item passed by bigger ones is closed
//   lostreread      acting while a check is reading loses the re-read
//   anyone          one person can act on another's item
//   oldeyes         what another role's read said stays on the item
//   oldwords        so do the reason and the steps written from it
//   oldevidence     and what the look opened
//   oldvalue        and a value only that role could see, as the "was"
//   oldreceipt      and the words of a receipt from the wider role
//   oldparty        and who it said it was waiting on
//   oldstatus       a sentence keeps quoting what a record used to say
//   latelook        a look that began before the change still writes its sentence
//   twobills        one bill makes two items
//   shippedback     a vendor email is offered on an order past the send step
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';

const sqlFile = (n) => readFile(new URL(`../../supabase/${n}`, import.meta.url), 'utf8');
const MUT = process.env.SILO_FINDINGS_MUTATION || '';
const MUTS = {
  readasrunner: ["  perform set_config('role', 'authenticated', true);\n", ''],
  oldgrant: [" and 'today_checks' = any (g.tools)", ''],
  nomark: ['     and p_mark is not distinct from public.silo_access_mark(public.active_company_id(), auth.uid())\n', ''],
  nomarkkeep: [' is null or v_mark is distinct from v_run.access_mark then', ' is null then'],
  goneisdone: ['    if f.access_mark is distinct from v_mark then', '    if false then'],
  errorisclear: ["  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) >= 1000\n     or exists", "  if false and exists"],
  everychange: ["greatest(coalesce((p_rule ->> 'up_usd')::numeric, 250),\n                                            abs(p_was) * coalesce((p_rule ->> 'up_pct')::numeric, 20) / 100.0)", '1'],
  perissue: ["coalesce(nullif(btrim(x.r ->> 'issue'), ''), v_chk.check_key)", "v_chk.check_key || coalesce(x.r ->> 'issue', '')"],
  nosnoozewake: ["    v_open := f.status in ('resolved', 'withdrawn') or v_worse\n", "    v_open := f.status in ('resolved', 'withdrawn') or (v_worse and f.status <> 'snoozed')\n"],
  earlyread: ['       and (x.acted_at is null or v_run.started_at > x.acted_at)\n', ''],
  stalestep: ["f.id = p_id and f.version = p_version and f.status = 'open'", 'f.id = p_id'],
  anystep: ["where s.s ->> 'capability' = any (coalesce(p_allowed, '{}')) and s.o <= 4", 'where s.o <= 4'],
  falldown: ["and not (x.issue_key = any (v_seen))", 'and not (x.issue_key = any (v_seen[1:v_top]))'],
  lostreread: ['case when next_at <= now() then next_at\n                        else', 'case when false then next_at\n                        else'],
  anyone: ['x.id = p_id and x.user_id = auth.uid() and', 'x.id = p_id and'],
  oldeyes: ['case when v_eyes or f.status in', 'case when f.status in'],
  oldwords: [' or v_worse or v_eyes or v_redo;', ' or v_worse or v_redo;'],
  oldevidence: ["evidence = case when v_eyes then '[]'::jsonb else x.evidence end", 'evidence = x.evidence'],
  oldvalue: ['read_back = case when v_eyes then null when', 'read_back = case when'],
  oldreceipt: ["acted = case when v_eyes then x.acted - 'receipt' else x.acted end", 'acted = x.acted'],
  oldparty: ['waiting_on = case when v_eyes then null else x.waiting_on end', 'waiting_on = x.waiting_on'],
  oldstatus: ["(f.sources -> v_chk.check_key ->> 'basis') is distinct from (p ->> 'basis')", 'false'],
  latelook: ['look_token = case when v_eyes or v_stale then null', 'look_token = case when v_eyes then null'],
  twobills: ["select 'money.bills_due' as issue,", 'select'],
  shippedback: ["is not distinct from lower(btrim(k.sent_step)) as mailable", "is not null as mailable"],
  // Each person's own desk (20261224060000)
  gateshown: ['       and d.open is not false\n', ''],
  gateread: ['if not public.silo_area_open(v_area) then', 'if false then'],
  threeofone: ['in_area <= 2', 'in_area <= 9'],
  nodepartment: ['case when d.mine then 100 else 200 end', '200'],
  nobar: ["x.status = 'open' and x.clears and", "x.status = 'open' and"],
  fewerleads: [" when 'fewer' then 900", " when 'fewer' then 200"],
  worsestays: ["case when d.stance = 'fewer' and f.moved = 'worse' then 200 else", 'case when false then 200 else'],
  pausedruns: ['       and not public.silo_check_paused(x.company_entity_id, x.user_id, x.check_key)\n', ''],
  pausedunread: ['   where x.token is null and public.silo_check_paused(', '   where false and public.silo_check_paused('],
  pausedshows: ['       and exists (select 1 from jsonb_object_keys(f.sources) s(s) where not s.s = any (k.paused))\n', ''],
  pausedlooks: ['       and exists (select 1 from jsonb_object_keys(x.sources) k(k) where not public.silo_check_paused(x.company_entity_id, x.user_id, k.k))\n', ''],
  noperson: ['public.silo_bg_person_cap(p_company) - public.silo_bg_person_used(p_company, p_user)', '1000'],
  endlesslooks: ['x.looks_today < 4 or', 'true or'],
  loudestfirst: ['order by coalesce(t.tier, 200), x.stake_usd', 'order by x.stake_usd'],
  smalllooks: ['       and public.silo_finding_clears(x.steps, x.stake_usd, public.silo_minimum_usd(x.company_entity_id))\n', ''],
  asksagain: ["  if p_origin = 'accepted' then", '  if false then'],
  onceisenough: ['having count(distinct x.day) >= 3', 'having count(distinct x.day) >= 1'],
  halfstake: ['coalesce(o.extra, 0) > 0 and', 'false and'],
  settledstays: ['       and not (f.status = \'open\' and f.id = any (p_settled))\n', ''],
  settledshows: ["'still', v_still", "'still', true"],
  leadonly: ['on f.sources ? c.check_key\n   where f.id = p_id', 'on f.lead_check = c.check_key\n   where f.id = p_id'],
  sameacts: ['          and public.silo_finding_acts((select jsonb_agg(s.s order by s.o)', '          or public.silo_finding_acts((select jsonb_agg(s.s order by s.o)'],
  keptsteps: ['or v_eyes or v_redo;', 'or v_eyes;'],
  everynight: ["- array['due_date', 'title', 'subject', 'body']", "- array['title', 'subject', 'body']"],
  rewords: ["- array['due_date', 'title', 'subject', 'body']", "- array['due_date']"],
  mixedfacts: ["'same', v_same", "'same', true"],
  halfgone: ['if v_row is null then v_same := false; continue; end if;', 'if v_row is null then continue; end if;'],
  anyquery: ['f.id = p_id and f.user_id = auth.uid() and', 'f.id = p_id and'],
  anyusage: ['  if not public.is_admin_user() or not exists', '  if not exists'],
};
if (process.argv.includes('--list')) { console.log(Object.keys(MUTS).join('\n')); process.exit(0); }
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);
let raw = await sqlFile('migrations/20261224010000_silo_findings.sql');
let current = await sqlFile('migrations/20261224020000_silo_findings_stay_current.sql');
let desk = await sqlFile('migrations/20261224060000_silo_personal_desk.sql');
if (MUT) {
  // Some functions are written again by a later file: the guard goes from all of them.
  if (!(raw + current + desk).includes(MUTS[MUT][0])) throw new Error(`mutation ${MUT} could not find its target`);
  raw = raw.split(MUTS[MUT][0]).join(MUTS[MUT][1]);
  current = current.split(MUTS[MUT][0]).join(MUTS[MUT][1]);
  desk = desk.split(MUTS[MUT][0]).join(MUTS[MUT][1]);
}
const BILLS = (await sqlFile('migrations/20261213090000_silo_today_canvas.sql')).match(/\('money\.bills_due'[^$]*\$q\$([\s\S]*?)\$q\$/)[1];
const NAMED = await sqlFile('migrations/20261224010100_bills_due_names_bills.sql');

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const U2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const F1 = 'ffffffff-0000-4000-8000-000000000001';
const po = (n) => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`;
const jid = (n) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;

const claims = (c) => db.query("select set_config('request.jwt.claims', $1, false)", [c ? JSON.stringify(c) : '']);
const as = async (uid) => { await db.exec('reset role;'); await claims({ sub: uid, role: 'authenticated' }); await db.exec('set role authenticated;'); };
const asRunner = async () => { await db.exec('reset role;'); await claims({ role: 'service_role' }); await db.exec('set role service_role;'); };
const asOwner = async () => { await db.exec('reset role;'); await claims(null); };
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const all = async (sql, p = []) => (await db.query(sql, p)).rows;
const own = async (sql, p = []) => { await asOwner(); return all(sql, p); };
const refused = async (sql, p = []) => { try { await db.query(sql, p); return false; } catch (e) { return e.message; } };
const TODAY = '2026-12-23';

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
create function public.silo_api_claims() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(public.silo_api_claims() ->> 'sub', '')::uuid $$;
create function public.silo_api_is_integration() returns boolean language sql stable as $$ select false $$;
create function public.silo_api_grant() returns table (company_entity_id uuid) language sql stable as $$ select null::uuid where false $$;
create function public.silo_company_timezone(p uuid) returns text language sql stable as $$ select 'UTC' $$;
create function public.silo_business_timezone() returns text language sql stable as $$ select 'UTC' $$;
create table public.clock (d date); insert into public.clock values ('${TODAY}'); grant select on public.clock to public;
create function public.silo_business_today() returns date language sql stable security definer as $$ select d from public.clock $$;
create function public.silo_day_count(n integer) returns text language sql immutable as $$ select n || case when n = 1 then ' day' else ' days' end $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create table public.silo_cron_jobs (job_key text, timeout_ms int, updated_at timestamptz);
create function public.silo_cron_define(k text, p text, s text, c text, m int) returns void language sql as $$ select $$;
create table public.entities (id uuid primary key, meta jsonb not null default '{}'::jsonb);
insert into public.entities values ('${A}', '{}'), ('${B}', '{}');
create table public.profiles (id uuid primary key, active_company_id uuid, is_active boolean default true, role text default 'member', department text, name text, email text);
insert into public.profiles (id, active_company_id) values ('${U1}', '${B}'), ('${U2}', '${A}');
create function public.active_company_id() returns uuid language sql stable security definer set search_path = '' as $$ select p.active_company_id from public.profiles p where p.id = auth.uid() $$;
create table public.entity_memberships (entity_id uuid, user_id uuid, role text);
insert into public.entity_memberships values ('${A}', '${U1}', 'admin'), ('${B}', '${U1}', 'admin'), ('${A}', '${U2}', 'admin');
create function public.is_admin_here() returns boolean language sql stable security definer set search_path = '' as $$ select exists (select 1 from public.entity_memberships m where m.user_id = auth.uid() and m.entity_id = public.active_company_id() and m.role = 'admin') $$;
create function public.is_admin_user() returns boolean language sql stable as $$ select public.is_admin_here() $$;
create function public.is_platform_admin() returns boolean language sql stable as $$ select false $$;
create function public.can_manage_affiliate_programs() returns boolean language sql stable as $$ select public.is_admin_here() $$;
create table public.no_books (user_id uuid); grant select on public.no_books to public;
create function public.can_manage_journal_entries() returns boolean language sql stable security definer as $$ select not exists (select 1 from public.no_books n where n.user_id = auth.uid()) $$;
create function public.current_user_can_manage_payment_requests() returns boolean language sql stable as $$ select true $$;
create table public.silo_board_areas (area_key text primary key, company_entity_id uuid, label text, slot int, active boolean default true);
insert into public.silo_board_areas (area_key, label, slot) select k, k, o * 10 from unnest(array['launches','purchasing','stock','seo','marketing','affiliates','sales','customers','returns','cash','ap','cost','close','team']) with ordinality x(k, o);
alter table public.silo_board_areas enable row level security; create policy r on public.silo_board_areas for select to authenticated using (true); grant select on public.silo_board_areas to authenticated;
create table public.silo_today_watch_mutes (id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, created_by uuid not null default auth.uid(), check_key text not null check (check_key ~ '^[a-z][a-z0-9_.]{2,60}$'),
  until timestamptz not null, created_at timestamptz not null default clock_timestamp(), unique (company_entity_id, created_by, check_key));
alter table public.silo_today_watch_mutes enable row level security;
create policy s on public.silo_today_watch_mutes for select to authenticated using (created_by = auth.uid() and company_entity_id = public.active_company_id());
create policy i on public.silo_today_watch_mutes for insert to authenticated with check (created_by = auth.uid() and company_entity_id = public.active_company_id());
create policy d on public.silo_today_watch_mutes for delete to authenticated using (created_by = auth.uid() and company_entity_id = public.active_company_id());
grant select, insert, delete on public.silo_today_watch_mutes to authenticated; grant update (until) on public.silo_today_watch_mutes to authenticated;
create table public.ai_credit_reservations (user_id uuid, company_entity_id uuid, source_ref text, provider_cost_micros bigint, computed_charge_micros bigint, created_at timestamptz default now());
create table public.factories (id uuid primary key, factory_name text, company_entity_id uuid);
create table public.po_headers (id uuid primary key, po_name text, factory_id uuid, order_date date, req_ship_date date, expected_arrival_date date, status text, notes text, company_entity_id uuid, updated_at timestamptz default now());
create table public.po_lines (id uuid primary key default gen_random_uuid(), po_header_id uuid, title_snapshot text, qty int, unit_cost numeric, company_entity_id uuid);
create table public.po_status_options (company_entity_id uuid, name text, is_open boolean, is_active boolean default true);
insert into public.po_status_options select c, n, o from unnest(array['${A}'::uuid, '${B}'::uuid]) c, (values ('Draft', false), ('Sent to Factory', true), ('Shipped', true), ('Received', false)) x(n, o);
create function public.po_vendor_send_step(p uuid) returns text language sql stable as $$ select 'Sent to Factory'::text $$;
create table public.launch_calendar (id uuid primary key, title text, launch_date date, status text, linked_po_id uuid, po_number text, archived_at timestamptz, company_entity_id uuid);
create table public.launch_tasks (id uuid primary key, launch_id uuid, task_title text, status text, due_date date, assigned_to_user_id uuid, assigned_to_name text, completed_at timestamptz, is_private boolean default false, created_by uuid, company_entity_id uuid);
create table public.inventory_on_hand_current_v (product_title text, product_type text, total_available_quantity int, snapshot_at timestamptz, company_entity_id uuid);
create table public.sales_by_product_title_daily_v (product_title text, day_date date, units_sold int, net_sales numeric, company_entity_id uuid);
create table public.journal_adjustments (id uuid primary key, company_entity_id uuid, entry_date date, memo text, status text, posting_id uuid, approved_at timestamptz, created_at timestamptz default now(), accounting_source text, accounting_source_ref text);
create table public.journal_adjustment_lines (id uuid primary key default gen_random_uuid(), company_entity_id uuid, adjustment_id uuid, line_no int, qbo_account_id text, qbo_account_name text, posting_type text, amount numeric, qbo_location_id text, entity_type text, entity_qbo_id text);
create table public.accounting_period_locks (company_entity_id uuid, locked_through date);
create table public.payment_requests (id uuid primary key, company_entity_id uuid, vendor_name text, invoice_number text, amount_due numeric, due_date date, completed boolean, workflow_status text, file_path text);
create table public.payment_request_files (id uuid, payment_request_id uuid, company_entity_id uuid);
create table public.marketing_kpis_daily (platform text, campaign_id text, campaign_name text, day_date date, spend numeric, conversion_value numeric, synced_at timestamptz default now(), company_entity_id uuid);
create table public.ad_product_performance_daily (platform text, product_label text, day_date date, spend numeric, synced_at timestamptz default now(), company_entity_id uuid);
create table public.silo_today_events (company_entity_id uuid, table_name text, created_at timestamptz default clock_timestamp());
do $$ declare t text; begin
  foreach t in array array['factories','po_lines','launch_calendar','launch_tasks','inventory_on_hand_current_v','sales_by_product_title_daily_v','journal_adjustments','journal_adjustment_lines','accounting_period_locks','payment_requests','payment_request_files','marketing_kpis_daily','ad_product_performance_daily','po_status_options'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy co on public.%I for select to authenticated using (company_entity_id = public.active_company_id())', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;
alter table public.po_headers enable row level security;
create policy co on public.po_headers for select to authenticated using (company_entity_id = public.active_company_id() and public.is_admin_here());
grant select on public.po_headers to authenticated;
create table public.silo_today_checks (
  check_key text primary key check (check_key ~ '^[a-z][a-z0-9_.]{2,60}$'), company_entity_id uuid, area_key text, title text not null, slot int not null default 100,
  origin text not null default 'shipped', query text not null check (length(query) between 20 and 8000 and query ~* '^\\s*(select|with)\\s' and position(';' in query) = 0 and position('{{company}}' in query) > 0
    and query !~* '\\y(insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export)\\y'),
  active boolean not null default true, created_at timestamptz default now());
create table public.silo_action_capabilities (capability text primary key, label text, target_table text, active boolean, needs text);
insert into public.silo_action_capabilities values ('send_po_email', 'Email a PO', 'po_headers', true, 'admin'), ('create_silo_task', 'Create a task', null, true, null),
  ('set_po_arrival', 'Change arrival', null, false, 'admin'), ('post_journal', 'Post', null, false, 'nobody'), ('draft_journal', 'Draft', null, false, 'admin');
grant select on public.silo_action_capabilities to authenticated, service_role;
create function public.silo_operation_catalog(p text) returns table (capability text, allowed boolean) language plpgsql stable security invoker as $$
begin if current_user = 'service_role' then raise exception 'asked as the runner'; end if;
return query select c.capability, case c.needs when 'admin' then public.is_admin_here() when 'nobody' then false else true end from public.silo_action_capabilities c; end $$;
create table public.silo_record_types (record_type text, company_entity_id uuid, active boolean, row_actions text[], card_query text);
insert into public.silo_record_types values ('po', null, true, array['set_po_arrival','send_po_email','create_silo_task'], 'select h.po_name as key, h.status from public.po_headers h where h.company_entity_id = {{company}} and h.po_name = any ({{keys}})');
create function public.silo_actions_enabled(p uuid) returns boolean language sql stable as $$ select true $$;
create function public.silo_action_authority_ok(u uuid, c uuid, cap text, t uuid, conn uuid) returns boolean language sql stable as $$ select true $$;
create function public.chat_run_readonly_query(query text, p_offset integer default 0) returns json language plpgsql volatile set search_path to 'public' as $f$
declare result json; begin
  execute 'set transaction read only';
  execute format('select coalesce(json_agg(t), ''[]''::json) from (select * from (%s) q limit 1000 offset %s) t', query, p_offset) into result;
  return result;
end $f$;
revoke all on function public.chat_run_readonly_query(text, integer) from public;
grant execute on function public.chat_run_readonly_query(text, integer) to authenticated;
insert into public.factories values ('${F1}', 'Cincor', '${A}');
`);
const apply = async (sql) => { await asOwner(); for (const s of splitSqlStatements(sql)) if (s.text.trim()) await db.exec(s.text); };
await apply(await sqlFile('migrations/20261217040000_silo_today_background.sql'));
await as(U2);
const OLD = (await one('select public.silo_delegate_grant_start(14) r')).r;   // before findings existed
await own("insert into public.silo_today_checks (check_key, area_key, title, query) values ('money.bills_due', 'ap', 'Bills falling due', $1)", [BILLS]);
await apply(raw); await apply(raw);
await asOwner(); await db.exec(NAMED);
await apply(current); await apply(current);
await apply(desk); await apply(desk);
await db.exec('grant all on all tables in schema public to service_role;');

/** One tick of the clock, as the function does it. */
async function tick({ between, only, answer } = {}) {
  const out = {};
  for (;;) {
    await asRunner();
    const [c] = await all('select * from public.silo_check_claim(1)');
    if (!c) return out;
    if (only && c.check_key !== only) { await all('select public.silo_check_keep($1, $2, $3, $4)', [c.run_id, c.token, '{}', []]); continue; }
    let read;
    await db.exec('begin');
    try { read = (await one('select public.silo_check_read($1, $2) r', [c.run_id, c.token])).r; await db.exec('commit'); } catch (e) { await db.exec('rollback'); read = { error: e.message }; }
    if (between) await between(c);
    await asRunner();
    if (read.error) { await all('select public.silo_check_release($1, $2, $3)', [c.run_id, c.token, read.error]); out[c.check_key] = 'error: ' + read.error; continue; }
    out[c.check_key] = (await one('select public.silo_check_keep($1, $2, $3, $4) r', [c.run_id, c.token, JSON.stringify(answer ? answer(c, read.rows) : read.rows), read.allowed])).r;
  }
}
const due = () => own('update public.silo_check_runs set next_at = now(), token = null');
const items = async (uid = U1) => { await as(uid); return (await one('select public.silo_findings_list() r')).r; };
const item = async (key, uid) => (await items(uid)).find((f) => f.issue_key === key);
const CAP = 'stock|Fan Cap';

test('A  tables are closed: RLS on, nobody writes, the runner\'s calls are the runner\'s', async () => {
  await asOwner();
  for (const t of ['silo_findings', 'silo_check_runs']) {
    assert.equal((await one('select relrowsecurity r from pg_class where oid = $1::regclass', ['public.' + t])).r, true);
    for (const p of ['insert', 'update', 'delete']) assert.equal((await one('select has_table_privilege($1, $2, $3) h', ['authenticated', 'public.' + t, p])).h, false, t + p);
  }
  const fns = await all("select p.oid::regprocedure::text f, has_function_privilege('authenticated', p.oid, 'execute') a, has_function_privilege('anon', p.oid, 'execute') n from pg_proc p where p.pronamespace = 'public'::regnamespace and (proname like 'silo_finding%' or proname like 'silo_check_%' or proname in ('silo_access_mark', 'silo_background_checks'))");
  const open = fns.filter((x) => x.a).map((x) => x.f.replace(/\(.*/, '')).sort();
  assert.deepEqual(open, ['silo_checks_paused', 'silo_finding_acted', 'silo_finding_acts', 'silo_finding_bring_back', 'silo_finding_clears', 'silo_finding_opened', 'silo_finding_queries', 'silo_finding_ready', 'silo_finding_set_aside', 'silo_findings_list', 'silo_findings_reread', 'silo_findings_shown', 'silo_findings_state', 'silo_findings_still']);
  assert.equal(fns.filter((x) => x.n).length, 0);
  assert.equal((await one("select count(*)::int n from public.silo_today_checks where background and active and check_key like 'purchasing%'")).n, 0, 'no open page runs the new checks');
});

test('B  off is off: a grant from before, and a workspace without the flag, run nothing', async () => {
  assert.deepEqual(await tick(), {}, 'flag unset');
  await own("update public.entities set meta = jsonb_build_object('silo_findings', jsonb_build_array($1::text, $2::text)) where id = $3", [U1, U2, A]);
  assert.ok(!OLD.tools.includes('today_checks'));
  assert.deepEqual(await tick(), {}, 'the old grant never named the checks');
  await as(U2);
  assert.deepEqual([(await one('select public.silo_findings_state() r')).r].map((s) => [s.on, s.live]), [[true, false]]);
});

async function seed() {
  await own("insert into public.po_headers (id, po_name, factory_id, expected_arrival_date, status, company_entity_id) values ($1, 'PO-8', $2, '2027-01-12', 'Sent to Factory', $3)", [po(8), F1, A]);
  await own("insert into public.po_lines (po_header_id, title_snapshot, qty, unit_cost, company_entity_id) values ($1, 'Fan Cap', 500, 6, $2)", [po(8), A]);
  await own("insert into public.inventory_on_hand_current_v values ('Fan Cap', 'Hats', 60, now(), $1), ('Tee', 'Shirts', 9000, now(), $1)", [A]);
  await own("insert into public.sales_by_product_title_daily_v select t, d::date, 10, 200, $1 from unnest(array['Fan Cap', 'Tee']) t, generate_series(date '2026-11-26', date '2026-12-22', interval '1 day') d", [A]);
}

test('C  the item is there before anyone opens Today: facts, reason, stake, the step filled in', async () => {
  await seed();
  await own('update public.profiles set active_company_id = $1 where id = $2', [A, U1]);
  await as(U1);
  const g = (await one('select public.silo_delegate_grant_start(14) r')).r;
  assert.ok(g.tools.includes('today_checks'));
  const st = (await one('select public.silo_findings_state() r')).r;
  assert.equal(st.live, true); assert.ok(st.covers.includes('stock.runway'), 'the open page stops drawing what this covers');
  // They are looking at another company while it runs: the read is still this one's.
  await own('update public.profiles set active_company_id = $1 where id = $2', [B, U1]);
  const ran = await tick();
  for (const [k, v] of Object.entries(ran)) assert.equal(v.outcome, 'ok', `${k}: ${JSON.stringify(v)}`);
  assert.ok(Object.keys(ran).length >= 7);
  assert.equal((await items()).length, 0, 'and it shows only in its own workspace');
  await own('update public.profiles set active_company_id = $1 where id = $2', [A, U1]);
  const f = await item(CAP);
  assert.equal(f.headline, 'Fan Cap sells out Dec 29, 14 days before PO-8 lands');
  assert.equal(f.why, 'About $2,800 of sales over 14 days with nothing to sell.');
  assert.equal(Number(f.stake_usd), 2800);
  assert.equal(f.source.stake_kind, 'estimate');
  assert.deepEqual(f.source.facts.map((x) => x.kind), ['verified', 'estimate', 'verified', 'verified']);
  assert.deepEqual(f.steps.map((s) => s.capability), ['send_po_email', 'create_silo_task']);
  assert.equal(f.steps[0].recommended, true);
  assert.equal(f.steps[0].record.id, po(8));
  assert.match(f.steps[0].fields.body, /Can any of it ship sooner\?/);
  assert.equal(f.first_opened_at, null, 'found before it was ever opened');
  assert.equal((await items(U2)).length, 0, 'and it is theirs alone');
});

test('D  a small move is not news; a material one raises the same item; one row throughout', async () => {
  await as(U1); await one('select public.silo_finding_opened($1)', [(await item(CAP)).id]);
  const v1 = (await item(CAP)).version;
  await own("update public.inventory_on_hand_current_v set total_available_quantity = 55 where product_title = 'Fan Cap'");
  await due(); await tick();
  let f = await item(CAP);
  assert.equal(f.version, v1, 'same version: a prepared step still stands'); assert.equal(f.moved, 'new');
  assert.equal(Number(f.stake_usd), 2900, 'the number itself is current');
  await own("update public.inventory_on_hand_current_v set total_available_quantity = 0 where product_title = 'Fan Cap'");
  await due(); await tick();
  f = await item(CAP);
  assert.equal(f.moved, 'worse'); assert.ok(f.version > v1);
  assert.equal((await own('select count(*)::int n from public.silo_findings where issue_key = $1', [CAP]))[0].n, 1);
});

test('E  two checks on one issue are one item; when one clears, the other stands', async () => {
  await own("insert into public.ad_product_performance_daily (platform, product_label, day_date, spend, company_entity_id) values ('meta_ads', 'Fan Cap', '2026-12-22', 90, $1)", [A]);
  await due(); await tick();
  const rows = (await items()).filter((x) => /Fan Cap/.test(x.headline));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].also.length, 1); assert.match(rows[0].also[0].headline, /Ads are still running/);
  assert.ok(rows[0].steps.some((s) => s.label === 'Ask for its ads to be paused'), 'its step came with it');
  await own('delete from public.ad_product_performance_daily');
  await due(); await tick();
  const f = await item(CAP);
  assert.equal(f.status, 'open'); assert.equal(f.also.length, 0);
});

test('F  set aside follows the person, comes back when worse or when its day comes', async () => {
  await own("update public.inventory_on_hand_current_v set total_available_quantity = 60 where product_title = 'Fan Cap'");
  await due(); await tick();
  let f = await item(CAP);
  await as(U1);
  assert.match(await refused('select public.silo_finding_set_aside($1, $2, null)', [f.id, f.version - 1]), /changed/, 'what they saw is not what is there');
  assert.ok(await refused("select public.silo_finding_set_aside($1, $2, now() - interval '1 hour')", [f.id, f.version]));
  await one('select public.silo_finding_set_aside($1, $2, null)', [f.id, f.version]);
  await due(); await tick();
  assert.equal((await item(CAP)).status, 'snoozed', 'nothing changed: still aside');
  await own("update public.inventory_on_hand_current_v set total_available_quantity = 0 where product_title = 'Fan Cap'");
  await due(); await tick();
  f = await item(CAP);
  assert.equal(f.status, 'open'); assert.equal(f.moved, 'worse');
  await as(U1); await one("select public.silo_finding_set_aside($1, $2, now() + interval '1 day')", [f.id, f.version]);
  await own("update public.silo_findings set snooze_until = now() - interval '1 minute' where id = $1", [f.id]);
  await tick();
  f = await item(CAP);
  assert.equal(f.status, 'open'); assert.equal(f.moved, 'due');
  await as(U1); await one('select public.silo_finding_set_aside($1, $2, null)', [f.id, f.version]); await one('select public.silo_finding_bring_back($1)', [f.id]);
  assert.equal((await item(CAP)).status, 'open');
});

test('G  another person cannot touch it', async () => {
  const f = await item(CAP);
  await as(U2); await one('select public.silo_delegate_grant_start(14)');
  for (const q of ['select public.silo_finding_bring_back($1)', "select public.silo_finding_acted($1, 'x', 'y')", 'select public.silo_finding_opened($1)'])
    assert.ok(await refused(q, [f.id]), q);
  assert.equal((await one("select public.silo_finding_ready($1, $2, 'create_silo_task') r", [f.id, f.version])).r, false);
  await one('select public.silo_delegate_grant_stop()');
});

test('H  acting waits, never closes: only a read made after it can', async () => {
  await own("update public.inventory_on_hand_current_v set total_available_quantity = 60 where product_title = 'Fan Cap'");
  await due(); await tick();
  const f = await item(CAP);
  await as(U1);
  assert.equal((await one("select public.silo_finding_ready($1, $2, 'send_po_email') r", [f.id, f.version])).r, true);
  assert.equal((await one("select public.silo_finding_ready($1, $2, 'send_po_email') r", [f.id, f.version - 1])).r, false, 'a draft from older facts');
  assert.equal((await one("select public.silo_finding_ready($1, $2, 'post_journal') r", [f.id, f.version])).r, false, 'not theirs to run');
  // They act while the check is reading, and that read (begun before) finds nothing.
  await due(); await asRunner();
  const c = (await all('select * from public.silo_check_claim(20)')).find((x) => x.check_key === 'purchasing.runs_out');
  await as(U1); await one("select public.silo_finding_acted($1, 'send_po_email', 'Email sent', 'Cincor', now() + interval '2 days')", [f.id]);
  await asRunner(); await one("select public.silo_check_keep($1, $2, '[]', '{}')", [c.run_id, c.token]);
  const w = await item(CAP);
  assert.equal(w.status, 'waiting', 'an answer read before the action says nothing about after');
  assert.equal(w.waiting_on, 'Cincor'); assert.equal(w.acted.receipt, 'Email sent');
});

test('I  the read after it: unchanged keeps waiting with the value read back; a new date reopens or closes', async () => {
  await due(); await tick();
  let f = await item(CAP);
  assert.equal(f.status, 'waiting');
  assert.deepEqual(f.read_back.changed, [], 'nothing on the record changed yet, and it says so');
  // The vendor moves it a little: still a gap, but news.
  await own("update public.po_headers set expected_arrival_date = '2027-01-06' where id = $1", [po(8)]);
  await due(); await tick();
  f = await item(CAP);
  assert.equal(f.status, 'open'); assert.equal(f.moved, 'changed');
  // The person enters the earlier date: read back, and over.
  await as(U1); await one("select public.silo_finding_acted($1, 'set_po_arrival', 'PO-8 now Dec 28', null, null)", [f.id]);
  await own("update public.po_headers set expected_arrival_date = '2026-12-28' where id = $1", [po(8)]);
  await tick();
  f = await item(CAP);
  assert.equal(f.status, 'resolved'); assert.equal(f.resolved_how, 'acted'); assert.ok(f.done_headline);
  // Worse again: the same row, saying it came back.
  await own("update public.po_headers set expected_arrival_date = '2027-01-20' where id = $1", [po(8)]);
  await due(); await tick();
  const g = await item(CAP);
  assert.equal(g.id, f.id); assert.equal(g.status, 'open'); assert.equal(g.moved, 'back');
});

test('J  acting while a check reads: it reads again at once', async () => {
  const f = await item(CAP);
  await due(); await asRunner();
  const claimed = await all('select * from public.silo_check_claim(20)');
  const c = claimed.find((x) => x.check_key === 'purchasing.runs_out');
  await as(U1); await one("select public.silo_finding_acted($1, 'create_silo_task', 'Assigned', null, null)", [f.id]);
  await asRunner();
  await one('select public.silo_check_keep($1, $2, $3, $4)', [c.run_id, c.token, '[]', []]);
  assert.equal((await item(CAP)).status, 'waiting');
  assert.equal((await own('select next_at <= now() d from public.silo_check_runs where id = $1', [c.run_id]))[0].d, true);
  // No answer by the day it said: back on the list.
  await due(); await tick();
  await own("update public.silo_findings set check_at = now() - interval '1 minute' where id = $1", [f.id]);
  await tick();
  assert.equal((await item(CAP)).moved, 'no_answer');
});

test('K  a read that broke, or answered nonsense, changes nothing and is said', async () => {
  const before = JSON.stringify((await items()).map((x) => [x.id, x.status, x.version]));
  await due(); await tick({ answer: () => ({ oops: true }) });
  assert.equal(JSON.stringify((await items()).map((x) => [x.id, x.status, x.version])), before);
  await as(U1);
  assert.ok((await one('select public.silo_findings_state() r')).r.unread.length > 0, 'the page can say what was not read');
  await due(); await tick({ answer: () => Array.from({ length: 1000 }, (_, i) => ({ headline: 'x' + i, issue: 'x' + i })) });
  assert.equal(JSON.stringify((await items()).map((x) => [x.id, x.status, x.version])), before);
});

test('L  a changed role hides it at once, is read again at once, and is never called done', async () => {
  const role = (r) => own('update public.entity_memberships set role = $3 where user_id = $1 and entity_id = $2', [U1, A, r]);
  await own("insert into public.po_headers (id, po_name, factory_id, expected_arrival_date, status, company_entity_id) values ($1, 'PO-9', $2, '2026-12-01', 'Sent to Factory', $3)", [po(9), F1, A]);
  await due(); await tick();
  assert.equal((await item('purchasing.late_orders')).status, 'open');
  await role('member');
  assert.equal((await items()).length, 0, 'gone from the page before anything runs');
  await as(U1);
  assert.ok((await one('select public.silo_findings_state() r')).r.reading > 0, 'being read again, not "nothing needs you"');
  await tick();
  const [row] = await own("select status, resolved_at from public.silo_findings where issue_key = 'purchasing.late_orders'");
  assert.equal(row.status, 'withdrawn', 'out of sight is not over'); assert.equal(row.resolved_at, null);
  const f = await item(CAP);
  assert.equal(f.headline, 'Fan Cap sells out Dec 29', 'orders they cannot see are not "nothing on order"');
  assert.equal(f.source.facts.at(-1).kind, 'missing');
  await role('admin'); await tick();
  assert.equal((await item('purchasing.late_orders')).status, 'open');
  await own('delete from public.po_headers where id = $1', [po(9)]);
});

test('L2 an item that outlives a narrower role is built again from what that role can read', async () => {
  // Orders a member may see: only the one with this name.
  await own("create policy narrow on public.po_headers for select to authenticated using (company_entity_id = public.active_company_id() and po_name = 'PO-SMALL')");
  await own("insert into public.po_headers (id, po_name, factory_id, expected_arrival_date, status, company_entity_id) values ($1, 'PO-SMALL', $3, '2026-12-01', 'Sent to Factory', $4), ($2, 'PO-SECRET', $3, '2026-12-01', 'Sent to Factory', $4)", [po(71), po(72), F1, A]);
  await due(); await tick();
  const was = await item('purchasing.late_orders');
  assert.match(JSON.stringify(was), /PO-SECRET/);
  // What a look, another check and a read-back under the wider role left on it.
  await own(`update public.silo_findings set why = 'PO-SECRET is why', steps = '[{"capability":"create_silo_task","label":"Chase PO-SECRET"}]', evidence = '[{"label":"PO-SECRET"}]',
    looked_version = version, sources = sources || '{"other.check":{"headline":"PO-SECRET too","steps":[],"facts":[{"label":"Order","value":"PO-SECRET"}]}}',
    status = 'waiting', acted_at = now() - interval '1 minute', acted = '{"capability":"send_po_email","receipt":"Email about PO-SECRET sent"}', waiting_on = 'SECRET Mill', rebase = true, read_back = '{"changed":[{"was":"PO-SECRET"}]}' where id = $1`, [was.id]);
  await own("update public.entity_memberships set role = 'member' where user_id = $1 and entity_id = $2", [U1, A]);
  await tick();
  const [row] = await own('select * from public.silo_findings where id = $1', [was.id]);
  assert.equal(row.status, 'waiting', 'a role is not news about the order');
  assert.doesNotMatch(JSON.stringify(row), /SECRET|1 more order/, 'nothing from the wider role is left in the row');
  assert.deepEqual(row.acted, { capability: 'send_po_email' }, 'that they acted is kept, so it is not offered as new');
  assert.equal(row.version, was.version + 1, 'so an older draft cannot be approved'); assert.ok(row.looked_version < row.version);
  assert.match((await item('purchasing.late_orders')).headline, /^PO-SMALL is 22 days late with no new date$/);
  assert.equal(row.read_back, null, 'and no "was" from before the role changed');
  assert.equal(row.rebase, true, 'the next read says what their action changed');
  await due(); await tick();
  const [next] = await own('select read_back, rebase from public.silo_findings where id = $1', [was.id]);
  assert.equal(next.rebase, false); assert.doesNotMatch(JSON.stringify(next.read_back), /SECRET/); assert.ok(next.read_back.at);
  // Other access and the very same step: still a new version, whatever a press would do.
  const same = async () => (await own('select version, public.silo_finding_acts(steps) acts from public.silo_findings where id = $1', [was.id]))[0];
  const kept = await same();
  await own("update public.silo_findings set access_mark = 'another' where id = $1", [was.id]); await due(); await tick();
  assert.deepEqual(await same(), { version: kept.version + 1, acts: kept.acts });
  await own('drop policy narrow on public.po_headers'); await own('delete from public.po_headers where id = any ($1)', [[po(71), po(72)]]);
  await own("update public.entity_memberships set role = 'admin' where user_id = $1 and entity_id = $2", [U1, A]);
});

test('M  a role change in the middle of a read stores nothing from it', async () => {
  await own('delete from public.silo_findings'); await due(); await asRunner();
  const c = (await all('select * from public.silo_check_claim(20)')).find((x) => x.check_key === 'purchasing.runs_out');
  await db.exec('begin'); const read = (await one('select public.silo_check_read($1, $2) r', [c.run_id, c.token])).r; await db.exec('commit');
  assert.ok(read.rows.length);
  await own("update public.entity_memberships set role = 'member' where user_id = $1 and entity_id = $2", [U1, A]);
  await asRunner();
  assert.equal((await one('select public.silo_check_keep($1, $2, $3, $4) r', [c.run_id, c.token, JSON.stringify(read.rows), read.allowed])).r.outcome, 'stopped');
  assert.equal((await own('select count(*)::int n from public.silo_findings'))[0].n, 0);
  await own("update public.entity_memberships set role = 'admin' where user_id = $1 and entity_id = $2", [U1, A]);
  await due(); await tick();
  assert.equal((await item(CAP)).status, 'open');
});

test('N  stopping hides it, runs nothing more, and a stop in the middle of a read stores nothing', async () => {
  await due();
  const f = await item(CAP);
  await asRunner();
  const [c] = await all('select * from public.silo_check_claim(1)');
  await as(U1); await one('select public.silo_delegate_grant_stop()');
  await asRunner();
  assert.match(await refused('select public.silo_check_read($1, $2)', [c.run_id, c.token]), /stopped/);
  assert.equal((await one('select public.silo_check_keep($1, $2, $3, $4) r', [c.run_id, c.token, '[]', []])).r.outcome, 'stopped');
  assert.deepEqual(await tick(), {});
  assert.equal((await items()).length, 0);
  await as(U1); assert.ok(await refused('select public.silo_finding_bring_back($1)', [f.id]));
  await one('select public.silo_delegate_grant_start(14)');
  assert.equal((await item(CAP)).status, 'open', 'turned on again, it is where it was');
});

test('O  an order past the send step gets no vendor email: sending would move it back', async () => {
  await own("update public.po_headers set status = 'Shipped' where id = $1", [po(8)]);
  await due(); await tick();
  const f = await item(CAP);
  assert.deepEqual(f.steps.map((s) => s.capability), ['create_silo_task']); assert.equal(f.steps[0].recommended, true);
  await own("update public.po_headers set status = 'Sent to Factory' where id = $1", [po(8)]);
});

test('P  sold out long enough to stop selling is still sold out', async () => {
  await own("delete from public.sales_by_product_title_daily_v where product_title = 'Fan Cap' and day_date >= '2026-12-10'");
  await own("update public.inventory_on_hand_current_v set total_available_quantity = 0 where product_title = 'Fan Cap'");
  await due(); await tick();
  const f = await item(CAP);
  assert.equal(f.status, 'open'); assert.match(f.headline, /is out of stock/);
});

test('Q  the look: options are the person\'s own, one claim, kept only for the facts it read', async () => {
  await due(); await tick();
  await asRunner();
  const c = (await one('select public.silo_finding_claim() r')).r;
  assert.ok(c.token); assert.equal(c.version >= 1, true);
  assert.ok(c.options.every((o) => ['send_po_email', 'create_silo_task', 'set_po_arrival', 'draft_journal'].includes(o.capability)), JSON.stringify(c.options));
  assert.ok(c.options.some((o) => o.key.startsWith('r') && o.capability === 'set_po_arrival'), 'a record type\'s own action is an option too');
  const i = c.records.findIndex((r) => r.type === 'po');
  await db.exec('begin'); const card = (await one("select public.silo_finding_read($1, $2, 'card', $3) r", [c.id, c.token, i])).r; await db.exec('commit');
  assert.equal(card[0].key, 'PO-8');
  await db.exec('begin'); const tool = (await one("select public.silo_finding_read($1, $2, 'po_detail', $3) r", [c.id, c.token, i])).r; await db.exec('commit');
  assert.equal(tool[0].po_name, 'PO-8');
  await asRunner(); assert.ok(await refused("select public.silo_finding_read($1, $2, 'task_detail', $3)", [c.id, c.token, i]));
  await asRunner();
  const steps = JSON.stringify([{ capability: 'post_journal', label: 'no' }, { ...c.options[0], recommended: true }]);
  assert.equal((await one("select public.silo_finding_looked($1, $2, $3, 'Because.', $4, '[]') r", [c.id, c.token, c.version - 1, steps])).r, 'superseded');
  await own('update public.silo_findings set looked_version = version where id <> $1', [c.id]); await asRunner();
  const d = (await one('select public.silo_finding_claim() r')).r;
  assert.equal((await one("select public.silo_finding_looked($1, $2, $3, 'Because.', $4, '[]') r", [d.id, d.token, d.version, steps])).r, 'prepared');
  assert.equal((await one('select public.silo_finding_claim() r')).r, null, 'looked at once');
  const f = (await items()).find((x) => x.id === d.id);
  assert.equal(f.why, 'Because.'); assert.equal(f.steps.length, 1, 'an action they may not run never lands');
  await due(); await tick();
  assert.equal((await items()).find((x) => x.id === d.id).why, 'Because.', 'and stands while the facts do');
});

test('R  the day\'s allowance covers looks at findings', async () => {
  await own("update public.entities set meta = meta || '{\"today_background_per_day\": \"0\"}' where id = $1", [A]);
  await own('update public.silo_findings set looked_version = 0');
  await asRunner(); assert.equal((await one('select public.silo_finding_claim() r')).r, null);
  await own("update public.entities set meta = meta - 'today_background_per_day' where id = $1", [A]);
});

const still = async (id, uid = U1) => { await as(uid); await db.exec('begin'); const r = (await one('select public.silo_findings_still($1) r', [[id]])).r; await db.exec('commit'); return r; };

test('S  close: approved but unposted, and a monthly entry nobody drafted, filled in from last month', async () => {
  const j = (n, memo, date, status, ref) => own("insert into public.journal_adjustments (id, company_entity_id, entry_date, memo, status, posting_id, approved_at, accounting_source, accounting_source_ref) values ($1, $2, $3, $4, $5, $6, $7, 'prepaid_amortization', $8)",
    [jid(n), A, date, memo, status, status === 'posted' ? jid(n) : null, date, ref]).then(() => own("insert into public.journal_adjustment_lines (company_entity_id, adjustment_id, line_no, qbo_account_id, qbo_account_name, posting_type, amount) values ($1, $2, 1, '61', 'Insurance', 'Debit', 5000), ($1, $2, 2, '14', 'Prepaid', 'Credit', 5000)", [A, jid(n)]));
  await j(1, 'Prepaid amortization — 2026-08', '2026-08-31', 'posted', '2026-08');
  await j(2, 'Prepaid amortization — 2026-09', '2026-09-30', 'posted', '2026-09');
  await j(3, 'Prepaid amortization — 2026-10', '2026-10-31', 'approved', '2026-10');
  await due(); await tick();
  const list = await items();
  // One entry, one item: what was never posted and the month that has none.
  const entries = list.filter((x) => x.area_key === 'close' && x.status === 'open');
  assert.equal(entries.length, 1);
  const np = entries[0];
  assert.equal(np.issue_key, 'close.entry|prepaid amortization'); assert.equal(Number(np.stake_usd), 10000, 'both months are missing from the books');
  assert.equal(np.why, 'SILO has no posting for it, so October may be off by $5,000. November has none yet.');
  assert.match(np.headline, /^Prepaid amortization — 2026-10 was approved Oct 31 but never posted$/);
  assert.deepEqual(np.steps.map((s) => s.capability), ['create_silo_task', 'draft_journal', 'create_silo_task'], 'posting is not theirs, so it is not offered');
  assert.equal(np.steps[0].do, 'Get Prepaid amortization — 2026-10 posted');
  const ms = { issue_key: np.issue_key, source: { facts: np.also[0].facts } };
  assert.equal(np.also[0].headline, 'November has no Prepaid amortization entry in SILO');
  const s = np.steps[1];
  assert.equal(s.label, 'Draft the November Prepaid amortization entry');
  assert.equal(s.capability, 'draft_journal'); assert.equal(s.fields.memo, 'Prepaid amortization — 2026-11'); assert.equal(s.fields.entry_date, '2026-11-30');
  assert.equal(s.fields.source_ref, '2026-11'); assert.deepEqual(s.fields.lines.map((l) => [l.accountId, l.postingType, Number(l.amount)]), [['61', 'Debit', 5000], ['14', 'Credit', 5000]]);
  assert.ok(ms.source.facts.some((x) => x.kind === 'missing'));
  // The fact that speaks for it settles first: the page keeps the item, does not
  // offer its old step, and the background rebuilds it around what is left.
  assert.deepEqual(await still(np.id), [{ id: np.id, still: true, same: true }]);
  await own("update public.journal_adjustments set status = 'posted', posting_id = id where id = $1", [jid(3)]);
  assert.deepEqual(await still(np.id), [{ id: np.id, still: true, same: false }], 'November is still missing');
  // One of its two checks reads again first: the item is newly read, and still not what it says.
  await own("update public.silo_check_runs set next_at = now() + interval '1 hour'");
  await own("update public.silo_check_runs set next_at = now() - interval '1 minute' where check_key = 'close.missing_recurring'"); await tick();
  assert.equal((await item(np.issue_key)).steps[0].do, 'Get Prepaid amortization — 2026-10 posted');
  assert.deepEqual(await still(np.id), [{ id: np.id, still: true, same: false }]);
  await due(); await tick();
  assert.deepEqual([(await item(np.issue_key)).status, (await item(np.issue_key)).headline], ['open', 'November has no Prepaid amortization entry in SILO']);
  await own("update public.journal_adjustments set status = 'approved', posting_id = null where id = $1", [jid(3)]);
  await due(); await tick();
  assert.deepEqual(await still(np.id), [{ id: np.id, still: true, same: true }]);
  // Last month's entry moves to another account, same words and same total: the draft it would fill is not the same.
  const account = (id) => own("update public.journal_adjustment_lines set qbo_account_id = $1 where adjustment_id = $2 and line_no = 1", [id, jid(3)]);
  const before = (await item(np.issue_key)).version;
  await account('62');
  assert.deepEqual(await still(np.id), [{ id: np.id, still: true, same: false }]);
  await due(); await tick();
  assert.deepEqual([(await item(np.issue_key)).version, (await item(np.issue_key)).steps.find((x) => x.capability === 'draft_journal').fields.lines[0].accountId], [before + 1, '62'], 'rebuilt, and a review open on the old one is refused');
  assert.deepEqual(await still(np.id), [{ id: np.id, still: true, same: true }]);
  await account('61'); await due(); await tick();
  // The day a task falls due moves every night; that alone is not a change.
  const night = (await item(np.issue_key)).version;
  await own("update public.clock set d = d + 1");
  assert.deepEqual(await still(np.id), [{ id: np.id, still: true, same: true }]);
  await due(); await tick(); assert.equal((await item(np.issue_key)).version, night);
  await own(`update public.clock set d = '${TODAY}'`); await due(); await tick();
  // A new month does not make the old one's gap go away.
  await own("update public.clock set d = '2027-01-08'"); await due(); await tick();
  assert.equal((await item(ms.issue_key)).status, 'open');
  await own(`update public.clock set d = '${TODAY}'`);
  await j(4, 'Prepaid amortization true-up — 2026-11', '2026-11-30', 'draft', 'x');
  await due(); await tick();
  assert.equal((await item(ms.issue_key)).status, 'open', 'October is still not posted');
  assert.deepEqual((await item(ms.issue_key)).also, []);
  assert.equal((await item(ms.issue_key)).why, 'SILO has no posting for it, so October may be off by $5,000.', 'and November is no longer said to be missing');
  await own("update public.journal_adjustments set status = 'posted', posting_id = id where id = $1", [jid(3)]);
  await due(); await tick();
  assert.equal((await item(ms.issue_key)).status, 'resolved', 'settled elsewhere: closed with no press');
  assert.equal((await item(ms.issue_key)).resolved_how, 'itself');
});

test('S2 a monthly entry is named without the month it was copied from', async () => {
  for (const [n, memo, base, mon] of [[70, 'Store insurance August 2026', 'store insurance', '08-31'], [71, 'Store insurance September 2026', '', '09-30'], [72, 'Store insurance October 2026', '', '10-31'],
    [80, 'Aug rent accrual', 'rent accrual', '08-31'], [81, 'Sep rent accrual', '', '09-30'], [82, 'Oct rent accrual', '', '10-31']]) {
    await own("insert into public.journal_adjustments (id, company_entity_id, entry_date, memo, status) values ($1, $2, $3, $4, 'draft')", [jid(n), A, '2026-' + mon, memo]);
    await own("insert into public.journal_adjustment_lines (company_entity_id, adjustment_id, line_no, qbo_account_id, posting_type, amount) values ($1, $2, 1, '61', 'Debit', 700), ($1, $2, 2, '14', 'Credit', 700)", [A, jid(n)]);
  }
  await due(); await tick();
  const list = await items();
  assert.equal(list.find((x) => x.issue_key === 'close.entry|store insurance').headline, 'November has no Store insurance entry in SILO');
  assert.equal(list.find((x) => x.issue_key === 'close.entry|rent accrual').headline, 'November has no rent accrual entry in SILO');
  await own('delete from public.journal_adjustment_lines where adjustment_id = any ($1)', [[70, 71, 72, 80, 81, 82].map(jid)]);
  await own('delete from public.journal_adjustments where id = any ($1)', [[70, 71, 72, 80, 81, 82].map(jid)]);
  await due(); await tick();
});

test('T  marketing: spend up and return down is an estimate, and profit is said to be missing', async () => {
  const w = (from, to, spend, sales) => own("insert into public.marketing_kpis_daily (platform, campaign_id, campaign_name, day_date, spend, conversion_value, company_entity_id) select 'meta_ads', 'c1', 'Holiday', d::date, $3, $4, $5 from generate_series($1::date, $2::date, interval '1 day') d", [from, to, spend, sales, A]);
  await w('2026-12-07', '2026-12-13', 100, 400); await w('2026-12-14', '2026-12-20', 150, 300); await w('2026-12-21', '2026-12-22', 150, 0);
  await due(); await tick();
  const f = await item('ads|meta_ads|c1');
  assert.equal(f.headline, 'Meta Holiday spent 50% more and returned 50% less per dollar');
  assert.equal(Number(f.stake_usd), 525); assert.equal(f.source.stake_kind, 'estimate');
  assert.ok(f.source.facts.some((x) => x.label === 'Profit' && x.kind === 'missing'));
  await own("update public.clock set d = '2026-12-28'");
  await due(); await tick();
  assert.notEqual((await item('ads|meta_ads|c1'))?.status, 'open', 'old numbers are not today\'s news');
  await own(`update public.clock set d = '${TODAY}'`);
});

test('U  many late orders are one item, and bills without an invoice are one item', async () => {
  for (let n = 20; n < 60; n += 1) await own("insert into public.po_headers (id, po_name, factory_id, expected_arrival_date, status, company_entity_id) values ($1, $2, $3, '2026-11-01', 'Sent to Factory', $4)", [po(n), 'L-' + n, F1, A]);
  await own("insert into public.payment_requests (id, company_entity_id, vendor_name, amount_due, due_date, completed, workflow_status) values ($1, $3, 'Acme', 900, '2026-12-20', false, 'new'), ($2, $3, 'Zed', null, null, null, null)", [po(901), po(902), A]);
  await due(); await tick();
  const list = await items();
  const late = list.filter((x) => /late with no new date/.test(x.headline));
  assert.equal(late.length, 1); assert.equal(late[0].headline, 'L-20 is 52 days late with no new date, and 39 more orders are late too');
  assert.equal(late[0].steps[0].do, 'Get a new date for L-20');
  assert.equal(list.find((x) => x.issue_key === 'money.bills_due').headline, "Acme's $900 bill due Dec 20 has no invoice, and 1 more bill has none");
  assert.equal(list[0].issue_key === 'purchasing.late_orders', false, 'a pattern with no dollars at stake does not lead');
});

test('U2 one bill is one item, and its sentence follows the bill', async () => {
  await own('delete from public.payment_requests');
  await due(); await tick();
  await own("insert into public.payment_requests (id, company_entity_id, vendor_name, invoice_number, amount_due, due_date, completed, workflow_status) values ($1, $2, 'Acme', 'A-1', 125, '2027-01-01', false, 'in_review')", [po(905), A]);
  await due(); await tick();
  const bills = (await items()).filter((x) => x.area_key === 'ap' && x.status === 'open');
  assert.equal(bills.length, 1);
  assert.equal(bills[0].headline, "Acme's $125 bill due Jan 1 has no invoice");
  assert.match(bills[0].also[0].headline, /^\$125 of bills fall due/);
  // The look wrote a sentence that quotes the bill, and they opened it.
  await own("update public.silo_findings set why = 'It is still in review.', looked_version = version, opened_version = version where id = $1", [bills[0].id]);
  await due(); await tick();
  assert.equal((await item('money.bills_due')).why, 'It is still in review.', 'nothing moved: it stands');
  await own("update public.payment_requests set workflow_status = 'approved' where id = $1", [po(905)]);
  await due(); await tick();
  const now = await item('money.bills_due');
  assert.doesNotMatch(now.why, /in review/, 'the bill was approved: the old sentence goes at once');
  assert.equal(now.looked, false, 'and it is looked at again');
  assert.equal(now.moved_at, bills[0].moved_at, 'not news');
  assert.equal(now.version, bills[0].version, 'and a review they have open still stands');
  // A look that began before a change does not write its sentence after it.
  await own('update public.silo_findings set looked_version = version where id <> $1', [now.id]);
  await asRunner();
  assert.equal((await one('select public.silo_finding_claim() r')).r, null, 'under the smallest amount this company wants raised: not looked at');
  await own(`update public.entities set meta = meta || '{"silo_minimum_usd": 50}' where id = $1`, [A]);
  await asRunner();
  const look = (await one('select public.silo_finding_claim() r')).r;
  assert.equal(look.id, now.id);
  await own("update public.payment_requests set amount_due = 126 where id = $1", [po(905)]);
  await due(); await tick();
  await asRunner();
  assert.equal((await one('select public.silo_finding_looked($1, $2, $3, $4, $5, $6) r', [look.id, look.token, look.version, 'It is $125.', '[]', '[]'])).r, 'stale');
  await own("update public.payment_requests set amount_due = 125 where id = $1", [po(905)]);
  await due(); await tick();
  // The invoice arrives: the rest of the item stands.
  await own("insert into public.payment_request_files values (gen_random_uuid(), $1, $2)", [po(905), A]);
  await due(); await tick();
  const left = await item('money.bills_due');
  assert.equal(left.status, 'open'); assert.match(left.headline, /^\$125 of bills fall due/); assert.deepEqual(left.also, []);
  await own("update public.payment_requests set workflow_status = 'paid' where id = $1", [po(905)]);
  await due(); await tick();
  assert.equal((await item('money.bills_due')).done_headline, 'No bills fall due in the next two weeks');
});

test('U3 a bill waiting on someone is not brought back by its own status', async () => {
  await own("insert into public.payment_requests (id, company_entity_id, vendor_name, amount_due, due_date, completed, workflow_status) values ($1, $2, 'Zed', 80, '2026-12-30', false, 'new')", [po(906), A]);
  await due(); await tick();
  const f = await item('money.bills_due');
  await as(U1); await all("select public.silo_finding_acted($1, 'create_silo_task', 'Task created')", [f.id]);
  await due(); await tick(); await due(); await tick();
  await own("update public.payment_requests set workflow_status = 'approved' where id = $1", [po(906)]);
  await due(); await tick();
  assert.equal((await item('money.bills_due')).status, 'waiting');
});

test('V  passed by bigger ones is not over', async () => {
  await own("insert into public.inventory_on_hand_current_v select 'Big ' || n, 'Hats', 0, now(), $1 from generate_series(1, 9) n", [A]);
  await own("insert into public.sales_by_product_title_daily_v select 'Big ' || n, d::date, 50, 5000, $1 from generate_series(1, 9) n, generate_series(date '2026-12-16', date '2026-12-22', interval '1 day') d", [A]);
  await due(); await tick();
  assert.equal((await item(CAP)).status, 'open');
  assert.equal((await items()).filter((x) => /^stock\|Big/.test(x.issue_key)).length, 5, 'and only the biggest few start one');
});

test('X  the bills story names the bills themselves, ones awaiting a decision first, and its sums do not move', async () => {
  await own("create table public.kept_check as select * from public.silo_today_checks where check_key = 'money.bills_due'");
  await own("delete from public.payment_requests");
  await own("delete from public.silo_today_checks where check_key = 'money.bills_due'");
  await own("insert into public.silo_today_checks (check_key, area_key, title, query) values ('money.bills_due', 'ap', 'Bills falling due', $1)", [BILLS]);
  await own(`insert into public.payment_requests (id, company_entity_id, vendor_name, amount_due, due_date, completed, workflow_status) values
    ($1, $5, 'Settled soonest', 5000, '2026-12-24', false, 'approved'), ($2, $5, 'Later', 100, '2026-12-30', false, 'new'), ($3, $5, 'Sooner', 50, '2026-12-28', false, 'needs_info'), ($4, $6, 'Theirs', 9, '2026-12-24', false, 'new')`,
  [po(911), po(912), po(913), po(914), A, B]);
  const read = async () => { await asOwner(); return all((await one("select query from public.silo_today_checks where check_key = 'money.bills_due'")).query.replaceAll('{{company}}', `'${A}'::uuid`)); };
  const before = await read();
  const step = NAMED;
  await db.exec(step); await db.exec(step);
  const after = await read();
  const strip = (rows) => rows.map(({ records, as_of, ...r }) => r);
  assert.deepEqual(strip(after), strip(before));
  assert.deepEqual(after[0].records.map((r) => [r.type, r.key]), [['bill', po(913)], ['bill', po(912)], ['vendor', 'Settled soonest'], ['vendor', 'Later']]);
  await own("update public.silo_today_checks set query = replace(query, 'named as (', 'other as (') where check_key = 'money.bills_due'");
  assert.match(await refused(step), /unexpected shape/, 'a query someone changed is not half rewritten');
  await own("delete from public.silo_today_checks where check_key = 'money.bills_due'");
  await own("insert into public.silo_today_checks select * from public.kept_check");
  await own("drop table public.kept_check");
});

// ── Each person's own desk (20261224060000) ─────────────────────────────
const RULES = async (meta) => own("update public.entities set meta = (meta - 'silo_minimum_usd' - 'area_departments' - 'today_background_per_day' - 'today_background_per_person_day') || $2::jsonb where id = $1", [A, JSON.stringify(meta)]);
const open = async (uid) => (await items(uid)).filter((x) => x.status === 'open');
const myDesk = async (uid = U1) => { await as(uid); return (await one('select public.silo_today_desk() r')).r; };
const say = async (uid, area, stance, origin = 'said') => { await as(uid); await one('select public.silo_today_prefer($1, $2, $3)', [area, stance, origin]); };
/** One open item, as a check would have left it. */
const put = (uid, key, area, stake, more = {}) => own(`insert into public.silo_findings (company_entity_id, user_id, issue_key, area_key, headline, stake_usd, lead_check, sources, steps, access_mark, base_stake)
  values ($1, $2, $3, $4, $3, $5, $6, jsonb_build_object($6::text, jsonb_build_object('headline', $3::text, 'steps', '[]'::jsonb)), $7, public.silo_access_mark($1, $2), $5) returning id`,
  [A, uid, key, area, stake, more.check || 'purchasing.late_orders', JSON.stringify(more.steps || [{ capability: 'create_silo_task', label: 'Do ' + key, record: { type: 'po', key: key } }])]).then((r) => r[0].id);

test('Y1 two people with one role: each has their own order, and neither can read or change the other\'s', async () => {
  await RULES({}); await own('delete from public.silo_findings');
  await own("update public.profiles set active_company_id = $1, department = 'Finance' where id = any ($2)", [A, [U1, U2]]);
  await as(U2); await one('select public.silo_delegate_grant_start(14)');
  for (const u of [U1, U2]) { await put(u, 'late', 'purchasing', 5000); await put(u, 'gap', 'close', 1000); await put(u, 'spend', 'marketing', 9000); }
  assert.deepEqual((await open(U1)).map((x) => x.issue_key), ['gap', 'spend', 'late'], 'finance starts with the books, whatever is bigger elsewhere');
  await say(U1, 'marketing', 'first'); await say(U2, 'purchasing', 'first');
  assert.deepEqual((await open(U1)).map((x) => x.issue_key), ['spend', 'gap', 'late']);
  assert.deepEqual((await open(U2)).map((x) => x.issue_key), ['late', 'gap', 'spend']);
  await as(U1);
  assert.deepEqual((await all('select check_key from public.silo_today_watch_mutes')).map((r) => r.check_key), ['area.marketing']);
  await all("delete from public.silo_today_watch_mutes where check_key = 'area.purchasing'");
  assert.ok(await refused("insert into public.silo_today_watch_mutes (company_entity_id, created_by, check_key, until, stance) values ($1, $2, 'area.close', 'infinity', 'fewer')", [A, U2]));
  assert.equal((await myDesk(U2)).areas.find((x) => x.area === 'purchasing').stance, 'first', 'still theirs');
  // The latest one said comes first.
  await say(U1, 'purchasing', 'first');
  assert.deepEqual((await open(U1)).map((x) => x.issue_key), ['late', 'spend', 'gap']);
  // Their other company has its own list.
  await own('update public.profiles set active_company_id = $1 where id = $2', [B, U1]);
  assert.equal((await myDesk(U1)).areas.filter((x) => x.stance).length, 0);
  await say(U1, 'team', 'first');
  await own('update public.profiles set active_company_id = $1 where id = $2', [A, U1]);
  assert.deepEqual((await myDesk(U1)).areas.filter((x) => x.stance).map((x) => x.area).sort(), ['marketing', 'purchasing']);
});

test('Y2 a department starts the order, a company may say otherwise, and neither opens anything', async () => {
  await own('delete from public.silo_today_watch_mutes');
  await own("update public.profiles set department = 'marketing' where id = $1", [U2]);
  await own('update public.silo_findings set access_mark = public.silo_access_mark(company_entity_id, user_id)');
  assert.deepEqual((await open(U1)).map((x) => x.issue_key), ['gap', 'spend', 'late']);
  assert.deepEqual((await open(U2)).map((x) => x.issue_key), ['spend', 'late', 'gap']);
  await RULES({ area_departments: { purchasing: ['Finance'], close: [] } });
  assert.deepEqual((await open(U1)).map((x) => x.issue_key), ['late', 'spend', 'gap']);
  await RULES({});
  // Outside the books: putting it first shows nothing, says so on the ring, and does not read it.
  await own('insert into public.no_books values ($1)', [U2]);
  await say(U2, 'close', 'first');
  const d = (await myDesk(U2)).areas.find((x) => x.area === 'close');
  assert.equal(d.open, false); assert.equal(d.stance, 'first', 'the choice stays');
  assert.deepEqual((await open(U2)).map((x) => x.issue_key), ['spend', 'late']);
  await due();
  const ran = await tick();
  assert.equal((await own("select outcome from public.silo_check_runs where user_id = $1 and check_key = 'close.not_posted'", [U2])).length, 1);
  assert.match((await own("select error from public.silo_check_runs where user_id = $1 and check_key = 'close.not_posted'", [U2]))[0].error, /stopped/);
  assert.match((await own("select outcome from public.silo_check_runs where user_id = $1 and check_key = 'close.not_posted'", [U1]))[0].outcome, /ok/);
  assert.ok(ran);
  await own('delete from public.no_books');
  assert.equal((await myDesk(U2)).areas.find((x) => x.area === 'close').open, true);
  await own('delete from public.silo_today_watch_mutes');
});

test('Y3 three lead, no more than two from one area, and the rest is all still there', async () => {
  await own('delete from public.silo_findings');
  for (const [k, a, n] of [['it-a', 'close', 9000], ['it-b', 'close', 8000], ['it-c', 'close', 7000], ['it-d', 'sales', 600], ['it-e', 'sales', 500]]) await put(U1, k, a, n);
  await put(U1, 'small', 'close', 40); await put(U1, 'loose', 'close', 90000, { steps: [] });
  await put(U1, 'vague', 'close', 90000, { steps: [{ capability: 'create_silo_task', label: 'Look into it' }] }); await put(U1, 'nomoney', 'sales', null);
  let l = await open();
  assert.deepEqual(l.filter((x) => x.place).map((x) => [x.issue_key, x.place]), [['it-a', 1], ['it-b', 2], ['it-d', 3]]);
  assert.equal(l.length, 9, 'nothing is dropped');
  assert.deepEqual(l.filter((x) => !x.clears).map((x) => x.issue_key).sort(), ['loose', 'small', 'vague']);
  // One found to be over as the page opened: the next takes its place.
  const gone = l.find((x) => x.place === 1).id;
  await as(U1);
  assert.deepEqual((await one('select public.silo_findings_list($1) r', [[gone]])).r.filter((x) => x.place).map((x) => x.issue_key), ['it-b', 'it-c', 'it-d']);
  await RULES({ silo_minimum_usd: 700 });
  assert.deepEqual((await open()).filter((x) => x.place).map((x) => x.issue_key), ['it-a', 'it-b', 'nomoney'], 'an item with no amount stands on its record and step');
  await RULES({});
  // Fewer: out of the lead, still counted, and back when it gets much worse.
  await say(U1, 'close', 'fewer');
  l = await open();
  assert.deepEqual(l.filter((x) => x.place).map((x) => x.issue_key), ['it-d', 'it-e']); assert.equal(l.length, 9);
  await own("update public.silo_findings set moved = 'worse' where issue_key = 'it-c'");
  assert.deepEqual((await open()).filter((x) => x.place).map((x) => x.issue_key), ['it-c', 'it-d', 'it-e']);
  await say(U1, 'close', null);
});

test('Y4 the same choice on three days earns one suggestion, which changes nothing by itself', async () => {
  const days = (col, n) => own(`update public.silo_findings set ${col} = (select coalesce(array_agg((now() at time zone 'UTC')::date - g), '{}') from generate_series(0, $1::int - 1) g) where issue_key = 'it-a'`, [n]);
  await days('acted_days', 2); assert.deepEqual((await myDesk()).suggest, []);
  await days('acted_days', 3);
  assert.deepEqual((await myDesk()).suggest, [{ area: 'close', stance: 'first', days: 3 }]);
  assert.equal((await myDesk()).areas.find((x) => x.area === 'close').stance, null, 'only suggested');
  await as(U1); await one("insert into public.silo_today_watch_mutes (company_entity_id, created_by, check_key, until) values ($1, $2, 'suggest.first.close', 'infinity')", [A, U1]);
  assert.deepEqual((await myDesk()).suggest, [], 'not for me: it does not return');
  await own('delete from public.silo_today_watch_mutes');
  await say(U1, 'close', 'first', 'accepted');
  const c = (await myDesk()).areas.find((x) => x.area === 'close');
  assert.equal(c.origin, 'accepted'); assert.ok(c.since);
  await say(U1, 'close', null);
  assert.deepEqual((await myDesk()).suggest, [], 'taken back is not asked again'); assert.equal((await myDesk()).areas.find((x) => x.area === 'close').stance, null);
  await own('delete from public.silo_today_watch_mutes'); await days('aside_days', 3);
  assert.deepEqual((await myDesk()).suggest, [], 'both at once says nothing');
  await days('acted_days', 0);
  assert.deepEqual((await myDesk()).suggest, [{ area: 'close', stance: 'fewer', days: 3 }]);
  // The days come from what they press.
  const f = (await open()).find((x) => x.issue_key === 'it-d');
  await as(U1); await one('select public.silo_finding_set_aside($1, $2, null)', [f.id, f.version]); await one('select public.silo_finding_bring_back($1)', [f.id]);
  await one('select public.silo_finding_set_aside($1, $2, null)', [f.id, f.version]); await one('select public.silo_finding_bring_back($1)', [f.id]);
  await one("select public.silo_finding_acted($1, 'create_silo_task', 'Done')", [f.id]);
  const [row] = await own('select cardinality(aside_days) a, cardinality(acted_days) b from public.silo_findings where id = $1', [f.id]);
  assert.deepEqual(row, { a: 1, b: 1 }, 'twice in a day is one day');
  await own('delete from public.silo_today_watch_mutes');
});

test('Y5 a paused watch is paused in the background', async () => {
  await own('delete from public.silo_findings'); await due(); await tick();
  assert.ok((await open()).some((x) => /^stock\|/.test(x.issue_key)), 'there to begin with');
  // What they paused is the page's own check; the background one answers for it.
  await as(U1); await one("insert into public.silo_today_watch_mutes (company_entity_id, created_by, check_key, until) values ($1, $2, 'stock.runway', 'infinity')", [A, U1]);
  assert.equal((await open()).some((x) => /^stock\|/.test(x.issue_key)), false, 'gone at once');
  await due(); await asRunner();
  const claimed = await all('select user_id, check_key from public.silo_check_claim(40)');
  assert.equal(claimed.some((c) => c.user_id === U1 && c.check_key === 'purchasing.runs_out'), false);
  assert.ok(claimed.some((c) => c.user_id === U2 && c.check_key === 'purchasing.runs_out'), 'someone else\'s runs');
  // Paused before it was ever read, or after a read that failed: neither pending nor unread.
  for (const was of ["outcome = null, ok_at = null, error = null", "outcome = 'error', error = 'x'", "access_mark = 'old'"]) {
    await own("update public.silo_check_runs set token = null, outcome = 'ok', ok_at = now(), access_mark = public.silo_access_mark(company_entity_id, user_id) where user_id = $1", [U1]);
    await own(`update public.silo_check_runs set ${was} where user_id = $1 and check_key = 'purchasing.runs_out'`, [U1]);
    await asRunner(); await all('select * from public.silo_check_claim(40)'); await as(U1);
    const st = (await one('select public.silo_findings_state() r')).r;
    assert.deepEqual([st.reading, st.unread], [0, []], was);
  }
  await own("update public.silo_findings set looked_version = 0, look_tries = 0, look_token = null, looks_today = 0 where user_id = $1 and issue_key like 'stock|%'", [U1]);
  await own("update public.silo_findings set looked_version = version where issue_key not like 'stock|%' or user_id = $1 and false or user_id = $2", [U1, U2]);
  await asRunner(); assert.equal((await one('select public.silo_finding_claim() r')).r, null, 'and no look is spent on it');
  await own('delete from public.silo_today_watch_mutes');
  assert.ok((await open()).some((x) => /^stock\|/.test(x.issue_key)), 'watching again: back');
});

test('Y6 one person\'s looks do not come out of another\'s, one item takes four at most, and theirs come first', async () => {
  await RULES({ today_background_per_person_day: 3, today_background_per_day: 5 }); await own("update public.profiles set department = 'logistics' where id = $1", [U2]); await own('delete from public.silo_findings');
  for (let n = 0; n < 6; n += 1) { await put(U1, 'u1-' + n, 'sales', 90000 - n); await put(U2, 'u2-' + n, 'sales', 1000 - n); }
  await put(U1, 'mine', 'close', 300);
  const claim = async () => { await asRunner(); return (await one('select public.silo_finding_claim() r')).r; };
  const got = [];
  for (let c = await claim(); c; c = await claim()) got.push([c.user_id === U1 ? 1 : 2, (await own('select issue_key k from public.silo_findings where id = $1', [c.id]))[0].k]);
  assert.deepEqual(got, [[1, 'mine'], [1, 'u1-0'], [1, 'u1-1'], [2, 'u2-0'], [2, 'u2-1']], 'theirs first, three each, five in all');
  assert.equal((await myDesk(U1)).used, 3); assert.equal((await myDesk(U1)).per_day, 3); assert.equal((await myDesk(U2)).used, 2);
  // An item whose records keep moving.
  await RULES({ today_background_per_person_day: 100, today_background_per_day: 200 });
  await own("delete from public.silo_findings where issue_key <> 'mine'");
  await own('update public.silo_findings set looks_today = 0');
  let looks = 0;
  for (let n = 0; n < 6; n += 1) { await own('update public.silo_findings set version = version + 1, look_token = null, look_tries = 0'); if (await claim()) looks += 1; }
  assert.equal(looks, 4);
  await own("update public.silo_findings set look_at = look_at - interval '1 day', look_token = null, look_tries = 0"); assert.ok(await claim(), 'tomorrow is a new day');
  await RULES({});
});

test('Y7 read again as it shows: still so, or settled, or not read, each said as it is', async () => {
  await own("update public.profiles set department = 'Finance'");
  await own('delete from public.silo_findings'); await own("update public.entity_memberships set role = 'admin'"); await due(); await tick();
  const f = await item('purchasing.late_orders');
  await as(U1);
  assert.deepEqual(await still(f.id), [{ id: f.id, still: true, same: true }]);
  assert.deepEqual(await still(f.id, U2), [], 'only their own');
  await as(U2); assert.equal((await all('select * from public.silo_finding_queries($1)', [f.id])).length, 0);
  // The latest order gets a new date, others are still late: another record speaks for it.
  const first = f.steps[0].record.key;
  const [was] = await own('select expected_arrival_date::text d from public.po_headers where po_name = $1', [first]);
  await own('update public.po_headers set expected_arrival_date = $1 where po_name = $2', ['2027-02-01', first]);
  assert.deepEqual(await still(f.id), [{ id: f.id, still: true, same: false }]);
  await own('update public.po_headers set expected_arrival_date = $1 where po_name = $2', [was.d, first]);
  await own('update public.po_headers set expected_arrival_date = $1 where expected_arrival_date < $2', ['2027-02-01', TODAY]);
  assert.deepEqual((await still(f.id)).map((x) => x.still), [false]);
  await own("update public.silo_check_runs set started_at = now() - interval '1 hour', next_at = now() + interval '1 hour'");
  await as(U2); await one('select public.silo_findings_reread($1)', [[f.id]]);
  const next = () => own("select count(*)::int n from public.silo_check_runs where next_at <= now()");
  assert.equal((await next())[0].n, 0, 'not someone else\'s');
  await as(U1); await one('select public.silo_findings_reread($1)', [[f.id]]);
  assert.equal((await next())[0].n, 1);
  await tick(); assert.equal((await item('purchasing.late_orders')).status, 'resolved', 'the background says so too');
});

test('Y8 the Billing tab: looks and cost by person and day, for this company\'s admins', async () => {
  await RULES({ today_background_per_person_day: 15, today_background_per_day: 150 });
  await own("update public.profiles set name = 'Ana' where id = $1", [U1]);
  const id = await put(U1, 'cost', 'sales', 500);
  await own("insert into public.ai_credit_reservations values ($1, $2, $3, 9000, 4000), ($1, $2, $3, 9000, 5000), ($1, $4, $3, 1, 1), ($1, $2, 'a chat', 7, 7)", [U1, A, id, B]);
  await as(U1);
  const u = (await one('select public.silo_background_usage() r')).r;
  assert.equal(u.on, true); assert.equal(u.per_person, 15); assert.equal(u.per_company, 150); assert.equal(u.minimum, 250);
  assert.deepEqual(u.rows.map((r) => [r.who, r.looks, r.charge_micros, r.cost_micros]), [['Ana', 2, 9000, null]]);
  await one('select public.silo_today_minimum_set(400)');
  assert.equal((await one('select public.silo_background_usage() r')).r.minimum, 400);
  assert.ok(await refused('select public.silo_today_minimum_set(-1)'));
  await own("update public.entity_memberships set role = 'member' where user_id = $1 and entity_id = $2", [U2, A]);
  await as(U2);
  assert.match(await refused('select public.silo_background_usage()'), /admin/); assert.match(await refused('select public.silo_today_minimum_set(1)'), /admin/);
  await RULES({});
});

test('W  verify fragment reads OK', async () => {
  await asOwner();
  for (const file of ['silo_findings.sql', 'silo_findings_stay_current.sql', 'silo_personal_desk.sql']) {
  const v = (await sqlFile('verify_v2_schema.d/' + file)).replace(/^\s*--.*$/gm, '').trim().replace(/;$/, '');
  for (const r of await all(v)) assert.match(JSON.stringify(r), /OK/, JSON.stringify(r));
  }
});
