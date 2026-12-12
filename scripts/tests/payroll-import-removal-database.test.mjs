// 20261212110000_drop_payroll_import_surface.sql on real PostgreSQL (PGlite),
// applied and then applied AGAIN, the way apply_all_post_merge.sql re-runs
// every file.
//
// WHY THIS FILE EXISTS. A migration that only dropped tables would not need a
// suite. This one also performs SURGERY ON A LIVE VIEW DEFINITION, and that is
// the part no source-level test can see.
//
// calendar_events_v is a ten-branch UNION ALL projection that four later
// migrations have recreated, so the definition in the repo is not the
// definition on production (the live-session branch reads
// silo_company_timezone() now, which 20260810120000 does not). Hand-writing the
// nine branches that stay would silently revert whatever changed them last. So
// the migration reads the LIVE definition, splits it on the deparser's own
// UNION ALL separator, drops the one branch naming payroll_import_batches, and
// puts the rest back -- the stance 20261204230000 took on the same view.
//
// Two things make that dangerous, and both are staged here:
//
//   * "payroll" appears in a branch that MUST SURVIVE. The payment-request
//     branch projects AP rows whose request_type is 'payroll_payment' -- the
//     W-2 pay route for live-schedule hosts, which is live and is not being
//     removed. A substring match on 'payroll' would take two branches and the
//     calendar would lose its payment-due events for good.
//
//   * a drop whose dependency order is wrong, or a CASCADE, takes objects
//     nobody listed. The view here reaches the table being dropped, so the
//     branch must come off BEFORE the drop, and the register/time children
//     must go before their batch parent.
//
// What this proves:
//   A  the migration APPLIES, twice, with no transaction control of its own
//      (auto-apply-migrations.yml refuses a file that commits itself)
//   B  all three tables and all seven views are gone, and so are their
//      policies, grants, indexes and triggers -- and the views come off
//      DEPENDENTS FIRST, which the fixture can only prove because it carries
//      production's own dependency shape (three views read
//      payroll_combined_cost_v, one reads payroll_register_bucket_v)
//   C  calendar_events_v keeps its other NINE branches -- same columns, same
//      rows, still security_invoker -- and the payment-request branch that
//      merely mentions payroll_payment survives
//   D  the payroll rows leave silo_chat_schema_catalog and no other row does,
//      and the refresh does not bring them back. The fixture's refresh PRUNES,
//      the way production's own body does, so the suite does not credit the
//      explicit delete with work the refresh had already done -- and
//      calendar_events_v's own curated description stops advertising paydays,
//      which the refresh would otherwise preserve for ever
//   E  it FAILS CLOSED on a view it does not understand: an eleventh branch,
//      or a second branch naming the table, raises instead of reporting
//      success over a view it half-read
//   F  the verify fragment answers MISSING before and ok after, every
//      statement in it RUNS, and it names no dropped relation in a FROM --
//      which would abort the whole verify file between a merge and its apply
//
// Not mutation-proved, and said plainly: the migration's final "payroll
// relations survived the drop" guard cannot be reached by breaking anything
// else in the file. Every one of the seven views reads a payroll table or
// another payroll view, so a view left behind is a DEPENDENCY and the table
// drop is refused first (that is what keepview actually proves). The guard is
// a tripwire for a name that stops matching -- a renamed relation, a matview
// added later under one of these names -- not a guard with a path to it.
//
// Mutations (CI runs each and requires the suite to FAIL):
//   PAYROLL_REMOVAL_MUTATION=loosematch     the branch filter matches 'payroll', so the AP branch goes too
//   PAYROLL_REMOVAL_MUTATION=nosurgery      the view keeps its payday branch, and the drop is left to cascade or fail
//   PAYROLL_REMOVAL_MUTATION=definerview    the view is put back without security_invoker, making RLS decorative
//   PAYROLL_REMOVAL_MUTATION=keepcatalog    both the refresh and the delete go, so Ask SILO goes on offering relations that no longer exist
//   PAYROLL_REMOVAL_MUTATION=keepview       one read view is left behind
//   PAYROLL_REMOVAL_MUTATION=parentfirst    the batch parent is dropped before its children
//   PAYROLL_REMOVAL_MUTATION=viewalpha      the views are dropped alphabetically, so a view with dependents goes first
//   PAYROLL_REMOVAL_MUTATION=keepcalendardesc the calendar's own catalog description goes on advertising paydays
//   PAYROLL_REMOVAL_MUTATION=noidempotence  the second apply raises instead of doing nothing
//   PAYROLL_REMOVAL_MUTATION=nobranchcount  a drifted view is edited anyway instead of raising
//
// Run: node --test scripts/tests/payroll-import-removal-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { splitSqlStatements } from '../lib/sql-statements.mjs';
import { readSharedText } from '../lib/shared-file-fragments.mjs';

const MUT = process.env.PAYROLL_REMOVAL_MUTATION || '';
const MUTS = ['loosematch', 'nosurgery', 'definerview', 'keepcatalog', 'keepview',
  'parentfirst', 'viewalpha', 'keepcalendardesc', 'noidempotence', 'nobranchcount'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const MIGRATION = '20261212110000_drop_payroll_import_surface.sql';
const FRAGMENT = 'payroll_import_surface_gone.sql';
const root = new URL('../../', import.meta.url);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';

const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const applyText = async (text) => {
  for (const statement of splitSqlStatements(text)) {
    if (/^(begin|commit)$/i.test(statement.text.trim())) continue;
    await db.exec(statement.text);
  }
};

// ---------------------------------------------------------------------------
// The world the migration lands in. The payroll tables carry the columns,
// policies, grants, indexes and stamp trigger production has; the calendar
// view carries ten branches, one of them the payday branch and one of them the
// AP branch whose text says 'payroll_payment'. The other eight stand in for
// production's launches, campaign sends, tasks, two PO branches, manual
// events, live slots and mail -- what matters to the surgery is the COUNT and
// the deparsed separator, which is real Postgres either way.
// ---------------------------------------------------------------------------
await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users (id) values ('${UA}');
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.attach_stamp_company_entity_id_triggers() returns void
  language plpgsql as $$ begin return; end $$;

create table public.entities (id uuid primary key);
insert into public.entities (id) values ('${A}');

create table public.payroll_import_batches (
  id uuid primary key default gen_random_uuid(),
  batch_name text, pay_period_start date, pay_period_end date, check_date date,
  uploaded_by uuid references auth.users(id), uploaded_at timestamptz default now(),
  total_wages numeric, company_entity_id uuid references public.entities(id));
create table public.payroll_register_lines (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid references public.payroll_import_batches(id),
  ee_code text, ee_name text, amount numeric, wages numeric,
  pay_period_end date, company_entity_id uuid references public.entities(id));
create table public.payroll_time_lines (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid references public.payroll_import_batches(id),
  ee_code text, punch_date date, hours numeric,
  company_entity_id uuid references public.entities(id));

create index payroll_import_batches_company_check_idx
  on public.payroll_import_batches (company_entity_id, check_date);
create index idx_payroll_register_lines_batch_id
  on public.payroll_register_lines (batch_id);

alter table public.payroll_import_batches enable row level security;
alter table public.payroll_register_lines enable row level security;
alter table public.payroll_time_lines enable row level security;
create policy payroll_import_batches_active_all on public.payroll_import_batches
  for all using (company_entity_id = public.active_company_id());
create policy payroll_register_lines_active_all on public.payroll_register_lines
  for all using (company_entity_id = public.active_company_id());
create policy payroll_time_lines_active_all on public.payroll_time_lines
  for all using (company_entity_id = public.active_company_id());
grant select on public.payroll_import_batches, public.payroll_register_lines,
  public.payroll_time_lines to authenticated;

create function public.stamp_company_entity_id() returns trigger language plpgsql as $$
begin
  new.company_entity_id := coalesce(new.company_entity_id, public.active_company_id());
  return new;
end $$;
create trigger stamp_company_entity_id before insert on public.payroll_import_batches
  for each row execute function public.stamp_company_entity_id();

-- The seven views in PRODUCTION'S OWN DEPENDENCY SHAPE, read off pg_depend
-- 2026-12-12: three read payroll_combined_cost_v, one reads
-- payroll_register_bucket_v, and three read the tables. Flat views over the
-- tables would let an alphabetical drop order pass here and fail at the merge.
create view public.payroll_combined_cost_v with (security_invoker = true) as
  select r.company_entity_id, r.ee_code, b.pay_period_end,
         sum(r.amount) as amount, sum(r.wages) as wages, sum(t.hours) as hours
    from public.payroll_register_lines r
    join public.payroll_import_batches b on b.id = r.batch_id
    left join public.payroll_time_lines t on t.batch_id = r.batch_id
   group by 1, 2, 3;
create view public.payroll_register_bucket_v with (security_invoker = true) as
  select r.company_entity_id, b.pay_period_end, sum(r.wages) as wages
    from public.payroll_register_lines r
    join public.payroll_import_batches b on b.id = r.batch_id
   group by 1, 2;
create view public.payroll_time_daily_summary_v with (security_invoker = true) as
  select t.company_entity_id, t.punch_date, sum(t.hours) as hours
    from public.payroll_time_lines t
    join public.payroll_import_batches b on b.id = t.batch_id
   group by 1, 2;
create view public.payroll_department_cost_v with (security_invoker = true) as
  select company_entity_id, count(*) as employee_count, sum(hours) as time_hours
    from public.payroll_combined_cost_v group by 1;
create view public.payroll_employee_cost_v with (security_invoker = true) as
  select company_entity_id, ee_code, sum(amount) as total_payroll_amount
    from public.payroll_combined_cost_v group by 1, 2;
create view public.payroll_pay_type_summary_v with (security_invoker = true) as
  select company_entity_id, sum(amount) as amount from public.payroll_combined_cost_v group by 1;
create view public.payroll_register_monthly_v with (security_invoker = true) as
  select company_entity_id, date_trunc('month', pay_period_end)::date as month_start,
         sum(wages) as gross_wages
    from public.payroll_register_bucket_v group by 1, 2;

-- The other sources the calendar projects.
create table public.calendar_events (
  id uuid primary key default gen_random_uuid(), title text, event_type text,
  start_on date, company_entity_id uuid);
create table public.launch_calendar (
  id uuid primary key default gen_random_uuid(), title text, launch_date date,
  status text, archived_at timestamptz, company_entity_id uuid);
create table public.launch_channel_items (
  id uuid primary key default gen_random_uuid(), item_title text, channel text,
  scheduled_date date, status text, company_entity_id uuid);
create table public.launch_tasks (
  id uuid primary key default gen_random_uuid(), task_title text, due_date date,
  status text, company_entity_id uuid);
create table public.po_headers (
  id uuid primary key default gen_random_uuid(), po_name text, req_ship_date date,
  expected_arrival_date date, status text, company_entity_id uuid);
create table public.payment_requests (
  id uuid primary key default gen_random_uuid(), vendor_name text, request_type text,
  due_date date, workflow_status text, completed boolean default false,
  company_entity_id uuid);
create table public.live_sessions (
  id uuid primary key default gen_random_uuid(), payee_name text, slot_start timestamptz,
  status text, company_entity_id uuid);
create table public.mail_items (
  id uuid primary key default gen_random_uuid(), subject text, due_date date,
  status text, company_entity_id uuid);

-- Ten branches, in production's order. The AP branch's detail text carries
-- the words 'payroll_payment' on purpose: that is the live W-2 pay route and
-- its branch must survive.
create view public.calendar_events_v with (security_invoker = true) as
select 'manual:' || ce.id::text as event_id, 'manual' as source_type, ce.id as source_id,
       ce.event_type, ce.title, ce.start_on, null::text as url, ce.company_entity_id
  from public.calendar_events ce
union all
select 'launch:' || lc.id::text, 'launch', lc.id, 'launch', lc.title, lc.launch_date,
       '/v2/launch-calendar.html?launch=' || lc.id::text, lc.company_entity_id
  from public.launch_calendar lc
 where lc.launch_date is not null and lc.archived_at is null
union all
select 'campaign:' || ci.id::text, 'launch_channel_item', ci.id, 'campaign_send',
       ci.item_title, ci.scheduled_date, '/v2/launch-calendar.html', ci.company_entity_id
  from public.launch_channel_items ci
 where ci.scheduled_date is not null
union all
select 'task:' || t.id::text, 'launch_task', t.id, 'task_due', t.task_title, t.due_date,
       '/v2/tasks.html', t.company_entity_id
  from public.launch_tasks t
 where t.due_date is not null and t.status is distinct from 'done'
union all
select 'po_ship:' || ph.id::text, 'po', ph.id, 'po_ship', ph.po_name, ph.req_ship_date,
       '/v2/po-builder.html?po_id=' || ph.id::text, ph.company_entity_id
  from public.po_headers ph
 where ph.req_ship_date is not null
union all
select 'po_arrival:' || ph.id::text, 'po', ph.id, 'po_arrival', ph.po_name,
       ph.expected_arrival_date, '/v2/po-builder.html?po_id=' || ph.id::text, ph.company_entity_id
  from public.po_headers ph
 where ph.expected_arrival_date is not null
union all
select 'ap:' || pr.id::text, 'payment_request', pr.id, 'payment_due',
       coalesce(nullif(pr.vendor_name, ''), 'Payment request'), pr.due_date,
       case when pr.request_type = 'payroll_payment'
            then '/v2/request_manager.html?route=payroll_payment'
            else '/v2/request_manager.html' end, pr.company_entity_id
  from public.payment_requests pr
 where pr.due_date is not null and coalesce(pr.completed, false) = false
union all
select 'payroll:' || pb.id::text, 'payroll_batch', pb.id, 'payroll_payday', 'Payroll payday',
       pb.check_date, '/payroll.html', pb.company_entity_id
  from public.payroll_import_batches pb
 where pb.check_date is not null
union all
select 'live:' || ls.id::text, 'live_session', ls.id, 'live_session',
       coalesce(nullif(ls.payee_name, ''), 'claimed slot'),
       (ls.slot_start at time zone 'America/Los_Angeles')::date,
       '/v2/live-schedule.html', ls.company_entity_id
  from public.live_sessions ls
union all
select 'mail:' || mi.id::text, 'mail_item', mi.id, 'mail_due', mi.subject, mi.due_date,
       '/v2/mailroom.html?item=' || mi.id::text, mi.company_entity_id
  from public.mail_items mi
 where mi.due_date is not null and mi.status = 'open';
grant select on public.calendar_events_v to anon, authenticated;

-- Ask SILO's map, with the generated refresh the migration re-runs.
create table public.silo_chat_schema_catalog (
  relname text primary key, relkind text, description text, keywords text[],
  is_hidden boolean not null default false, reportable boolean not null default false,
  auto_refreshed_at timestamptz, updated_at timestamptz not null default now());
create function public.refresh_chat_schema_catalog() returns integer
  language plpgsql as $fn$
  declare v integer;
  begin
    insert into public.silo_chat_schema_catalog (relname, relkind, auto_refreshed_at)
    select c.relname,
           case c.relkind when 'r' then 'table' when 'v' then 'view' when 'm' then 'matview' end,
           now()
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'v', 'm')
    on conflict (relname) do update set auto_refreshed_at = now();
    -- Production's own body PRUNES, and the fixture must too, or the suite
    -- would credit the delete with work the refresh already did.
    delete from public.silo_chat_schema_catalog s
     where not exists (
       select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = s.relname
          and c.relkind in ('r', 'p', 'v', 'm'));
    select count(*) into v from public.silo_chat_schema_catalog;
    return v;
  end $fn$;
select public.refresh_chat_schema_catalog();
update public.silo_chat_schema_catalog
   set description = 'Imported payroll register detail.', keywords = array['payroll']
 where relname like 'payroll%';
-- The curated description production carries for the calendar, which the
-- refresh PRESERVES: it tells the model the view projects paydays.
update public.silo_chat_schema_catalog
   set description = $d$Org calendar -- one time layer over launches, tasks, POs, AP, paydays, live slots and mail.$d$,
       keywords = array['calendar','events','dates','deadline']
 where relname = 'calendar_events_v';

-- Rows, so "the nine branches still return what they returned" is a real
-- comparison and not an empty one.
insert into public.calendar_events (title, event_type, start_on, company_entity_id)
  values ('All hands', 'company_event', '2026-12-15', '${A}');
insert into public.launch_calendar (title, launch_date, status, company_entity_id)
  values ('Spring drop', '2026-12-20', 'planned', '${A}');
insert into public.launch_channel_items (item_title, channel, scheduled_date, status, company_entity_id)
  values ('Drop email', 'email', '2026-12-19', 'scheduled', '${A}');
insert into public.launch_tasks (task_title, due_date, status, company_entity_id)
  values ('Shoot the lookbook', '2026-12-16', 'open', '${A}');
insert into public.po_headers (po_name, req_ship_date, expected_arrival_date, status, company_entity_id)
  values ('PO-341', '2026-12-18', '2027-01-20', 'Sent to Factory', '${A}');
insert into public.payment_requests (vendor_name, request_type, due_date, workflow_status, company_entity_id)
  values ('A host', 'payroll_payment', '2026-12-17', 'open', '${A}'),
         ('A factory', 'invoice_vendor_payment', '2026-12-22', 'open', '${A}');
insert into public.live_sessions (payee_name, slot_start, status, company_entity_id)
  values ('A host', '2026-12-14 19:00+00', 'claimed', '${A}');
insert into public.mail_items (subject, due_date, status, company_entity_id)
  values ('A notice', '2026-12-21', 'open', '${A}');
insert into public.payroll_import_batches (batch_name, pay_period_start, pay_period_end, check_date, company_entity_id)
  values ('2026-05-22 register', '2026-05-09', '2026-05-22', '2026-05-29', '${A}');
insert into public.payroll_register_lines (batch_id, ee_code, ee_name, amount, wages, pay_period_end, company_entity_id)
  select id, 'E1', 'An employee', 100, 100, '2026-05-22', '${A}' from public.payroll_import_batches;
`);

await db.query('select set_config($1,$2,false)', ['test.company', A]);

const RELATIONS = ['payroll_import_batches', 'payroll_register_lines', 'payroll_time_lines',
  'payroll_combined_cost_v', 'payroll_department_cost_v', 'payroll_employee_cost_v',
  'payroll_pay_type_summary_v', 'payroll_register_bucket_v', 'payroll_register_monthly_v',
  'payroll_time_daily_summary_v'];

const original = await readFile(new URL(`supabase/migrations/${MIGRATION}`, root), 'utf8');
let sql = original;
const mutate = (from, to) => {
  if (!sql.includes(from)) throw new Error(`mutation ${MUT} could not find its target`);
  sql = sql.replace(from, to);
};
if (MUT === 'loosematch') {
  // 'payroll' instead of the table name: the AP branch says payroll_payment.
  mutate("    if position('payroll_import_batches' in v_part) > 0 then",
         "    if position('payroll' in v_part) > 0 then");
}
if (MUT === 'nosurgery') {
  mutate("  execute 'create or replace view public.calendar_events_v with (security_invoker = true) as '\n       || array_to_string(v_keep, E'\\nUNION ALL\\n');",
         '  null;');
}
if (MUT === 'definerview') {
  mutate("  execute 'create or replace view public.calendar_events_v with (security_invoker = true) as '",
         "  execute 'create or replace view public.calendar_events_v as '");
}
if (MUT === 'keepcatalog') {
  // BOTH statements, because either one on its own removes the rows: the
  // refresh prunes and the delete names them. What must not survive is a
  // catalog that still offers them.
  mutate('select public.refresh_chat_schema_catalog();', 'select 1;');
  // A valid no-op, not a type error: a mutation that makes the first apply
  // throw would "fail the suite" even with test D deleted, which is not proof.
  mutate('delete from public.silo_chat_schema_catalog\n where relname in (',
         'delete from public.silo_chat_schema_catalog where relname in (select null::text where false) and relname in (');
}
if (MUT === 'keepview') {
  // A view left behind does not merely survive: it is a dependency, so the
  // table drop below is refused and the whole file rolls back. That is the
  // same property the drop ORDER rests on, from the other side.
  mutate('drop view if exists public.payroll_register_monthly_v;', 'select 1;');
}
if (MUT === 'parentfirst') {
  mutate('drop table if exists public.payroll_register_lines;\ndrop table if exists public.payroll_time_lines;\ndrop table if exists public.payroll_import_batches;',
         'drop table if exists public.payroll_import_batches;\ndrop table if exists public.payroll_register_lines;\ndrop table if exists public.payroll_time_lines;');
}
if (MUT === 'keepcalendardesc') {
  mutate('  description = $d$Org calendar -- one time layer over launches, tasks, POs, AP, live slots and mail.$d$,',
         '  description = description,');
}
if (MUT === 'viewalpha') {
  // What this file had on its first pass, and what the merge would have
  // refused: payroll_combined_cost_v has three dependents.
  mutate(`drop view if exists public.payroll_department_cost_v;
drop view if exists public.payroll_employee_cost_v;
drop view if exists public.payroll_pay_type_summary_v;
drop view if exists public.payroll_register_monthly_v;
drop view if exists public.payroll_combined_cost_v;
drop view if exists public.payroll_register_bucket_v;
drop view if exists public.payroll_time_daily_summary_v;`,
         `drop view if exists public.payroll_combined_cost_v;
drop view if exists public.payroll_department_cost_v;
drop view if exists public.payroll_employee_cost_v;
drop view if exists public.payroll_pay_type_summary_v;
drop view if exists public.payroll_register_bucket_v;
drop view if exists public.payroll_register_monthly_v;
drop view if exists public.payroll_time_daily_summary_v;`);
}
if (MUT === 'noidempotence') {
  mutate("  if position('payroll_import_batches' in v_def) = 0 then\n    return;\n  end if;", '  null;');
}
if (MUT === 'nobranchcount') {
  mutate("  if coalesce(array_length(v_parts, 1), 0) <> 10 then", '  if false then');
}

const before = {
  def: (await one("select pg_get_viewdef('public.calendar_events_v'::regclass, true) as d")).d,
  events: await rows('select event_id, event_type, start_on, url from public.calendar_events_v order by event_id'),
  catalog: await rows('select relname from public.silo_chat_schema_catalog order by relname'),
};
assert.equal(before.events.filter((e) => e.event_type === 'payroll_payday').length, 1,
  'the fixture must start with a payday event to lose');

test('F0 the verify fragment reports the surface is still there, before the migration', async () => {
  const text = await readFile(new URL(`supabase/verify_v2_schema.d/${FRAGMENT}`, root), 'utf8');
  const statuses = [];
  for (const statement of splitSqlStatements(text)) {
    const r = await rows(statement.text);
    for (const row of r) statuses.push(row.status);
  }
  assert.ok(statuses.length > 0, 'the fragment must return at least one row');
  assert.ok(statuses.every((s) => typeof s === 'string' && s.startsWith('MISSING')),
    `before the drop every check must report MISSING, got ${JSON.stringify(statuses)}`);
});

test('A  it applies, and applies again', async () => {
  assert.doesNotMatch(original, /^\s*(begin|commit)\s*;/im,
    'a migration that controls its own transaction is refused by auto-apply-migrations.yml');
  await applyText(sql);
  await applyText(sql);
});

test('B  every table and view is gone, with its policies, grants, indexes and triggers', async () => {
  const left = await rows(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r','v','m') and c.relname = any($1)`,
    [RELATIONS]);
  assert.deepEqual(left, [], 'a payroll relation survived');
  assert.deepEqual(await rows(
    "select policyname from pg_policies where schemaname = 'public' and tablename like 'payroll%'"), []);
  assert.deepEqual(await rows(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'i' and c.relname like 'payroll%'`), []);
  assert.deepEqual(await rows(
    `select t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where c.relname like 'payroll%' and not t.tgisinternal`), []);
  assert.deepEqual(await rows(
    `select table_name from information_schema.role_table_grants
      where table_schema = 'public' and table_name like 'payroll%'`), []);
});

test('C  the calendar keeps its nine other branches, its rows and security_invoker', async () => {
  const def = (await one("select pg_get_viewdef('public.calendar_events_v'::regclass, true) as d")).d;
  assert.equal(def.includes('payroll_import_batches'), false, 'the payday branch is still there');
  assert.equal(def.includes('/payroll.html'), false, 'the dead deep link is still there');
  assert.equal(def.split('\nUNION ALL\n').length, 9, 'the view should be nine branches now');

  // Branch by branch: every branch that is not the payday one is preserved as
  // the deparser wrote it, not re-rendered or re-ordered.
  const kept = before.def.split('\nUNION ALL\n').filter((b) => !b.includes('payroll_import_batches'));
  assert.deepEqual(def.split('\nUNION ALL\n'), kept);

  assert.deepEqual(
    (await one(`select array_agg(attname order by attnum) as cols from pg_attribute
                 where attrelid = 'public.calendar_events_v'::regclass and attnum > 0 and not attisdropped`)).cols,
    ['event_id', 'source_type', 'source_id', 'event_type', 'title', 'start_on', 'url', 'company_entity_id']);

  const after = await rows('select event_id, event_type, start_on, url from public.calendar_events_v order by event_id');
  assert.deepEqual(after, before.events.filter((e) => e.event_type !== 'payroll_payday'),
    'the nine branches must return exactly what they returned, minus the paydays');
  assert.equal(after.filter((e) => e.event_type === 'payment_due').length, 2,
    'the AP branch survives -- payroll_payment is the live W-2 route, not a payroll table');
  assert.ok(after.some((e) => (e.url || '').includes('payroll_payment')),
    'the AP branch still routes a W-2 payment request');

  assert.ok((await one(
    `select reloptions from pg_class where oid = 'public.calendar_events_v'::regclass`))
    .reloptions.includes('security_invoker=true'),
    'every branch must go on reading under the caller\'s own RLS');
});

test('D  Ask SILO stops offering them, and the refresh does not bring them back', async () => {
  const names = (await rows('select relname from public.silo_chat_schema_catalog order by relname'))
    .map((r) => r.relname);
  assert.deepEqual(names.filter((nm) => nm.startsWith('payroll')), []);
  for (const nm of before.catalog.map((r) => r.relname).filter((nm) => !RELATIONS.includes(nm))) {
    assert.ok(names.includes(nm), `${nm} should not have been removed from the catalog`);
  }
  await db.exec('select public.refresh_chat_schema_catalog();');
  assert.deepEqual(
    await rows("select relname from public.silo_chat_schema_catalog where relname like 'payroll%'"), []);

  // And the calendar's OWN description stops advertising paydays. The refresh
  // preserves a curated description, so a model would otherwise be told the
  // view projects them, read zero rows, and answer "no paydays scheduled".
  const cal = await one("select description from public.silo_chat_schema_catalog where relname = 'calendar_events_v'");
  assert.equal(cal.description.includes('paydays'), false, cal.description);
  assert.match(cal.description, /launches, tasks, POs, AP, live slots and mail/);
});

test('E  a view it does not understand is left alone and raises', async () => {
  const fresh = new PGlite();
  await fresh.exec(`
    create table public.a (id int, company_entity_id uuid);
    create table public.payroll_import_batches (id int, check_date date, company_entity_id uuid);
    create view public.calendar_events_v with (security_invoker = true) as
      select 'a:' || a.id::text as event_id, a.company_entity_id from public.a
      union all
      select 'p:' || pb.id::text, pb.company_entity_id from public.payroll_import_batches pb
      union all
      select 'p2:' || pb.id::text, pb.company_entity_id from public.payroll_import_batches pb;`);
  // The MUTATED text, so a mutation that removes a guard is seen here too.
  const surgery = sql.split('-- ── 2. The read views')[0];
  await assert.rejects(
    (async () => { for (const s of splitSqlStatements(surgery)) await fresh.exec(s.text); })(),
    /expected exactly 1|not the 10 this migration was written against/,
    'two payroll branches, or a branch count it was not written against, must raise');
  assert.ok((await fresh.query(
    "select pg_get_viewdef('public.calendar_events_v'::regclass, true) as d")).rows[0].d
    .includes('payroll_import_batches'),
    'nothing may be replaced when the guard fires');
  await fresh.close();

  // And a view that DRIFTED -- one payday branch, but eleven branches rather
  // than the ten this file was written against -- is refused too, rather than
  // edited. Somebody changed the calendar while this was in flight, and the
  // branch this file would keep may no longer be the branch it means.
  const drifted = new PGlite();
  await drifted.exec(`
    create table public.a (id int, company_entity_id uuid);
    create table public.payroll_import_batches (id int, check_date date, company_entity_id uuid);
    create view public.calendar_events_v with (security_invoker = true) as
      select 'a1:' || a.id::text as event_id, a.company_entity_id from public.a
      ${Array.from({ length: 9 }, (_, i) => `union all
      select 'a${i + 2}:' || a.id::text, a.company_entity_id from public.a`).join('\n      ')}
      union all
      select 'p:' || pb.id::text, pb.company_entity_id from public.payroll_import_batches pb;`);
  assert.equal((await drifted.query(
    "select pg_get_viewdef('public.calendar_events_v'::regclass, true) as d")).rows[0].d
    .split('\nUNION ALL\n').length, 11, 'the drifted fixture must have eleven branches');
  await assert.rejects(
    (async () => { for (const s of splitSqlStatements(surgery)) await drifted.exec(s.text); })(),
    /not the 10 this migration was written against/,
    'a branch count this file was not written against must raise, not be edited');
  assert.ok((await drifted.query(
    "select pg_get_viewdef('public.calendar_events_v'::regclass, true) as d")).rows[0].d
    .includes('payroll_import_batches'),
    'the drifted view must be left exactly as it was');
  await drifted.close();
});

test('F  the verify fragment runs, answers ok, and names no dropped relation', async () => {
  const text = await readFile(new URL(`supabase/verify_v2_schema.d/${FRAGMENT}`, root), 'utf8');
  assert.ok(readSharedText('verify').includes('payroll import surface removed'),
    'the fragment has to be reachable through the composed verify text');
  // A plain reference to a dropped relation resolves at PLAN time and would
  // abort the whole verify file between a merge and its apply.
  for (const relname of RELATIONS) {
    assert.doesNotMatch(text, new RegExp(`from\\s+public\\.${relname}\\b`, 'i'),
      `the fragment must not read ${relname}, which no longer exists`);
  }
  const statuses = [];
  for (const statement of splitSqlStatements(text)) {
    const r = await rows(statement.text);
    assert.ok(r.length > 0, 'every statement in the fragment must return a row');
    for (const row of r) statuses.push(row.status);
  }
  assert.deepEqual(statuses, ['ok']);
});

test.after(async () => { await db.close(); });
