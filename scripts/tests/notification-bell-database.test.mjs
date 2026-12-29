// scripts/tests/notification-bell-database.test.mjs
//
// 20261201230000_notification_bell.sql, then
// 20261202003000_notification_bell_trigger_grants.sql, on real PostgreSQL
// (PGlite), each applied TWICE the way apply_all_post_merge.sql re-runs a
// migration.
//
// What this proves:
//   A  routing is data: a finance-routed event reaches finance and nobody
//      else, and a company's own route overrides the product default
//   B  a targeted row is visible to its target only -- exec/owner see every
//      department's UNCLAIMED work but never another person's targeted row
//   C  the same event fired twice is one row (idempotent by unique index)
//   D  nobody is notified of their own act
//   E  fail-soft: a broken notification path still lets the business write
//      commit
//   F  mark-read is additive and the counts go to zero
//   G  the writer, the router and all four trigger functions are not
//      executable by anon or authenticated -- the default Supabase grant
//      that 20261202003000 revokes
//   H  an imported/legacy payment request posts nothing
//   I  20261229173000: the person who raised a request hears it was approved,
//      once per approval, only where the workspace turned it on
//
// Mutations (CI runs each and requires the suite to FAIL):
//   BELL_DB_MUTATION=noidem     drop the idempotency index
//   BELL_DB_MUTATION=selfnotify the writer notifies the actor
//   BELL_DB_MUTATION=leakexec   exec/owner also see targeted rows
//   BELL_DB_MUTATION=hardfail   a trigger stops swallowing its errors
//   BELL_DB_MUTATION=lifetimeuq the idempotency key drops the revision, so a
//                               draft that becomes ready again stays silent
//   BELL_DB_MUTATION=noassignee an assignee given at INSERT is ignored
//   BELL_DB_MUTATION=grantexec  a trigger function keeps the default grant to
//                               anon, as 20261201230000 shipped it
//   BELL_DB_MUTATION=noswitch   the approval notice ignores the workspace switch
//   BELL_DB_MUTATION=reopened   reopening a paid request reads as an approval
//   BELL_DB_MUTATION=nobody     a request nobody here raised goes to finance
//   BELL_DB_MUTATION=approveelse an approval saved with an assignee is lost

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.BELL_DB_MUTATION || '';
const db = new PGlite();

const CO_A = '11111111-1111-1111-1111-111111111111';
const CO_B = '22222222-2222-2222-2222-222222222222';
const U_FIN = 'aaaaaaaa-0000-4000-8000-000000000001'; // finance
const U_MKT = 'aaaaaaaa-0000-4000-8000-000000000002'; // marketing
const U_EXEC = 'aaaaaaaa-0000-4000-8000-000000000003'; // exec + owner

// PGlite runs as a superuser, which BYPASSES RLS outright -- so every
// assertion about who sees what is made while acting as `authenticated`.
const asSuper = async () => { await db.exec('reset role;'); };
const as = async (uid, company = CO_A) => {
  await db.exec('reset role;');
  await db.query(`select set_config('test.uid', $1, false), set_config('test.company', $2, false)`, [uid || '', company || '']);
  await db.exec('set role authenticated;');
};
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;

// ---------------------------------------------------------------------------
// The world the migration lands in: only what it actually touches.
// ---------------------------------------------------------------------------
await db.exec(`
create role anon;
create role authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.is_exec_or_owner() returns boolean language sql stable as
  $$ select auth.uid() = '${U_EXEC}'::uuid $$;
create function public.is_admin_user() returns boolean language sql stable as
  $$ select true $$;
-- The real sweep walks information_schema and is exercised by its own test;
-- here it only has to be callable.
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as
  $$ begin return; end $$;

create table public.entities (id uuid primary key, meta jsonb);
insert into public.entities (id) values ('${CO_A}'), ('${CO_B}');

create table public.profiles (
  id uuid primary key, department text, email text, name text
);
insert into public.profiles (id, department, email) values
  ('${U_FIN}',  'finance',   'fin@example.com'),
  ('${U_MKT}',  'marketing', 'mkt@example.com'),
  ('${U_EXEC}', 'exec',      'exec@example.com');

create table public.payment_requests (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null,
  vendor_name text, vendor_name_manual text, amount_due numeric,
  workflow_status text default 'new', assigned_to uuid, created_by uuid,
  imported_at timestamptz, legacy_request_id text,
  updated_at timestamptz default now()
);
create table public.launch_tasks (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null,
  task_title text, status text default 'open', due_date date,
  assigned_to_user_id uuid, updated_at timestamptz default now()
);
create table public.comp_adjustment_requests (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null, status text default 'draft', created_by uuid,
  updated_at timestamptz default now()
);
create table public.on_deck_proposals (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null, kind text, title text, status text default 'preparing',
  version integer not null default 1
);
`);

const sql = await readFile(new URL('../../supabase/migrations/20261201230000_notification_bell.sql', import.meta.url), 'utf8');
const sqlGrants = await readFile(new URL('../../supabase/migrations/20261202003000_notification_bell_trigger_grants.sql', import.meta.url), 'utf8');
await db.exec(sql);
await db.exec(sql);   // apply_all_post_merge re-runs it
await db.exec(sqlGrants);
await db.exec(sqlGrants);
await db.exec(`create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text);
  grant execute on function public.tg_notify_payment_request() to anon, authenticated;`);
const cut = (text, from, to) => { assert.ok(text.includes(from), 'pattern missing: ' + from); return text.replace(from, to); };
let sqlApproved = await readFile(new URL('../../supabase/migrations/20261229173000_bill_approved_notice.sql', import.meta.url), 'utf8');
if (MUT === 'noswitch') sqlApproved = cut(sqlApproved, "and e.meta ->> 'bill_approved_notice' = 'on'", '');
if (MUT === 'reopened') sqlApproved = cut(sqlApproved, "not in ('approved', 'paid')", "not in ('approved')");
if (MUT === 'nobody') sqlApproved = cut(sqlApproved, 'and new.created_by is not null', '');
if (MUT === 'approveelse') sqlApproved = cut(sqlApproved, "if tg_op = 'UPDATE'", "if tg_op = 'UPDATE' and new.assigned_to is not distinct from old.assigned_to");
await db.exec(sqlApproved);
await db.exec(sqlApproved);

// --- mutations ------------------------------------------------------------
if (MUT === 'noidem') await db.exec('drop index public.silo_notifications_event_uq;');
if (MUT === 'selfnotify') {
  await db.exec(`create or replace function public.silo_notify(
      p_company uuid, p_kind text, p_title text, p_url text default null,
      p_source_table text default null, p_source_id uuid default null,
      p_target_user uuid default null, p_severity text default 'info', p_actor uuid default null,
      p_event_key text default null)
    returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
    declare v_dept text; v_id uuid;
    begin
      if p_target_user is null then
        v_dept := public.silo_notification_department(p_company, p_kind);
        if v_dept is null then return null; end if;
      end if;
      insert into public.silo_notifications
        (company_entity_id, kind, title, url, source_table, source_id, target_user_id, department, severity, actor_user_id, event_key)
      values (p_company, p_kind, btrim(p_title), p_url, p_source_table, p_source_id, p_target_user, v_dept, 'info', coalesce(p_actor, auth.uid()), p_event_key)
      on conflict do nothing returning id into v_id;
      return v_id;
    end; $$;`);
}
if (MUT === 'leakexec') {
  await db.exec(`drop policy silo_notifications_select on public.silo_notifications;
    create policy silo_notifications_select on public.silo_notifications for select to authenticated
    using (company_entity_id = public.active_company_id()
           and (target_user_id = auth.uid()
                or (target_user_id is null and department is not null and department = public.silo_my_department())
                or public.is_exec_or_owner()));`);
}
if (MUT === 'lifetimeuq') {
  await db.exec(`drop index public.silo_notifications_event_uq;
    create unique index silo_notifications_event_uq on public.silo_notifications
      (company_entity_id, kind, coalesce(source_id, '00000000-0000-0000-0000-000000000000'::uuid),
       coalesce(target_user_id, '00000000-0000-0000-0000-000000000000'::uuid));`);
}
if (MUT === 'noassignee') {
  await db.exec(`create or replace function public.tg_notify_payment_request() returns trigger
    language plpgsql security definer set search_path = public, pg_temp as $$
    begin
      begin
        if tg_op = 'INSERT' then
          perform public.silo_notify(new.company_entity_id, 'payment_request.new',
            coalesce(new.vendor_name, 'Unknown vendor') || ' needs review',
            '/v2/request_manager.html?request=' || new.id,
            'payment_requests', new.id, null, 'info', new.created_by, new.updated_at::text);
        end if;
      exception when others then null; end;
      return null;
    end; $$;`);
}
if (MUT === 'grantexec') {
  await db.exec('grant execute on function public.tg_notify_on_deck() to anon, authenticated;');
}
if (MUT === 'hardfail') {
  await db.exec(`create or replace function public.tg_notify_launch_task() returns trigger
    language plpgsql security definer set search_path = public, pg_temp as $$
    begin
      perform public.silo_notify(new.company_entity_id, 'task.assigned', '', null, null, null, new.assigned_to_user_id);
      raise exception 'notification path broken';
    end; $$;`);
}

// RLS has to actually be enforced for the policy assertions to mean anything.
await db.exec(`
  alter table public.silo_notifications force row level security;
  alter table public.silo_notification_reads force row level security;
  alter table public.silo_notification_routes force row level security;
  grant usage on schema public, auth to authenticated, anon;
  grant select, insert, update on public.payment_requests, public.launch_tasks,
        public.comp_adjustment_requests, public.on_deck_proposals, public.profiles to authenticated;
`);

// ---------------------------------------------------------------------------
// A. routing is data
// ---------------------------------------------------------------------------
await as(U_FIN);
await db.query(
  `insert into public.payment_requests (company_entity_id, vendor_name, amount_due, created_by) values ($1,$2,$3,$4)`,
  [CO_A, 'Air Tiger Express', 10309.8, U_MKT]);

let seen = await rows(`select kind, department, target_user_id from public.silo_notifications_v`);
assert.equal(seen.length, 1, 'finance sees the routed payment request');
assert.equal(seen[0].department, 'finance');
assert.equal(seen[0].target_user_id, null, 'an unassigned request belongs to the department, not a person');

await as(U_MKT);
assert.equal((await rows(`select 1 from public.silo_notifications_v`)).length, 0,
  'marketing does not see finance work');

// A company's own route beats the product default.
await as(U_FIN, CO_B);
await db.query(`insert into public.silo_notification_routes (company_entity_id, kind_prefix, department) values ($1,'payment_request','logistics')`, [CO_B]);
await db.query(`insert into public.payment_requests (company_entity_id, vendor_name, created_by) values ($1,'B vendor',$2)`, [CO_B, U_MKT]);
await asSuper();   // reading what was WRITTEN, not what a reader may see
const bRow = await rows(`select department from public.silo_notifications where company_entity_id = $1`, [CO_B]);
assert.equal(bRow[0].department, 'logistics', 'the company override wins over the product default');
// ...and it did not change company A.
assert.equal((await rows(`select department from public.silo_notifications where company_entity_id = $1`, [CO_A]))[0].department,
  'finance', 'one company\'s route does not reach another');

// ---------------------------------------------------------------------------
// B. targeted rows, and what exec may see
// ---------------------------------------------------------------------------
await as(U_EXEC);
const task = (await rows(
  `insert into public.launch_tasks (company_entity_id, task_title, assigned_to_user_id) values ($1,'Launch Video',$2) returning id`,
  [CO_A, U_MKT]))[0];

await as(U_MKT);
const mine = await rows(`select kind, is_mine, url from public.silo_notifications_v where is_mine`);
assert.equal(mine.length, 1, 'the assignee sees their task');
assert.equal(mine[0].kind, 'task.assigned');
assert.equal(mine[0].url, `/v2/tasks.html?task=${task.id}`, 'the row links to the item');

await as(U_FIN);
assert.equal((await rows(`select 1 from public.silo_notifications_v where kind = 'task.assigned'`)).length, 0,
  'a colleague does not see work targeted at someone else');

await as(U_EXEC);
const execSees = await rows(`select kind, target_user_id from public.silo_notifications_v order by kind`);
assert.ok(execSees.some(r => r.kind === 'payment_request.new'),
  'exec sees unclaimed work in a department that is not theirs');
assert.ok(!execSees.some(r => r.target_user_id !== null),
  'exec does not see another person\'s targeted row');

// ---------------------------------------------------------------------------
// C. idempotency
// ---------------------------------------------------------------------------
await as(U_EXEC);
const od = (await rows(
  `insert into public.on_deck_proposals (company_entity_id, kind, title) values ($1,'restock','Restock draft') returning id`,
  [CO_A]))[0];
await db.query(`update public.on_deck_proposals set status='ready' where id=$1`, [od.id]);
// A replay of the SAME change -- same version -- adds nothing.
await db.query(`update public.on_deck_proposals set status='needs_info' where id=$1`, [od.id]);
await db.query(`update public.on_deck_proposals set status='ready' where id=$1`, [od.id]);
await asSuper();
assert.equal((await rows(
  `select 1 from public.silo_notifications where source_id=$1 and kind='on_deck.ready'`, [od.id])).length, 1,
  'the same change replayed is one row');

// But a REVISION that becomes ready again is a new event, even after the
// first one was read -- otherwise the corrected draft is silent forever.
await as(U_EXEC);
await db.query(`select public.silo_notifications_mark_read()`);
await db.query(`update public.on_deck_proposals set status='needs_info', version = version + 1 where id=$1`, [od.id]);
await db.query(`update public.on_deck_proposals set status='ready', version = version + 1 where id=$1`, [od.id]);
await asSuper();
const odRows = await rows(
  `select event_key from public.silo_notifications where source_id=$1 and kind='on_deck.ready' order by created_at`, [od.id]);
assert.equal(odRows.length, 2, 'a draft that becomes ready again notifies again');
assert.notEqual(odRows[0].event_key, odRows[1].event_key, 'the two are told apart by the revision, not by time');
await as(U_EXEC);
assert.ok(Number((await rows(`select * from public.silo_notification_counts()`))[0].department) >= 1,
  'and it comes back unread after the first was marked read');

// A request that arrives already assigned goes to the assignee, not to the
// department -- the mail intake and the importers both set one on insert.
await as(U_EXEC);
await db.query(
  `insert into public.payment_requests (company_entity_id, vendor_name, created_by, assigned_to) values ($1,'Assigned on arrival',$2,$3)`,
  [CO_A, U_EXEC, U_FIN]);
await asSuper();
const arrived = await rows(
  `select kind, target_user_id, department from public.silo_notifications where title like 'Assigned on arrival%'`);
assert.equal(arrived.length, 1, 'exactly one notification for a request that arrives assigned');
assert.equal(arrived[0].kind, 'payment_request.assigned');
assert.equal(arrived[0].target_user_id, U_FIN, 'it goes to the person it was assigned to');
assert.equal(arrived[0].department, null, 'and not to the department as unclaimed work');

// ---------------------------------------------------------------------------
// D. no self-notification
// ---------------------------------------------------------------------------
await as(U_MKT);
await db.query(
  `insert into public.launch_tasks (company_entity_id, task_title, assigned_to_user_id) values ($1,'Self assigned',$2)`,
  [CO_A, U_MKT]);
await asSuper();
assert.equal((await rows(`select 1 from public.silo_notifications where title like 'Task “Self assigned%'`)).length, 0,
  'assigning work to yourself tells you nothing');

// ---------------------------------------------------------------------------
// E. fail-soft
// ---------------------------------------------------------------------------
await asSuper();
// Break the router itself: the writer must still not take the business write down.
await db.exec(`create or replace function public.silo_notification_department(p_company uuid, p_kind text)
  returns text language plpgsql stable security definer set search_path = public, pg_temp as
  $$ begin raise exception 'router down'; end $$;`);
await as(U_EXEC);
await db.query(`insert into public.payment_requests (company_entity_id, vendor_name, created_by) values ($1,'After break',$2)`,
  [CO_A, U_MKT]);
assert.equal((await rows(`select 1 from public.payment_requests where vendor_name='After break'`)).length, 1,
  'the payment request commits even when the notification path is broken');
await asSuper();
assert.equal((await rows(`select 1 from public.silo_notifications where title like 'After break%'`)).length, 0,
  'and no half-written notification is left behind');
// put it back for the rest of the suite
await asSuper();
await db.exec(sql);
await db.exec(sqlApproved);
await db.exec(`
  alter table public.silo_notifications force row level security;
  alter table public.silo_notification_reads force row level security;
  alter table public.silo_notification_routes force row level security;
`);

// ---------------------------------------------------------------------------
// F. mark read and counts
// ---------------------------------------------------------------------------
await as(U_MKT);
let counts = (await rows(`select * from public.silo_notification_counts()`))[0];
assert.ok(Number(counts.mine) >= 1, 'the assignee has unread items of their own');
assert.equal(counts.department_label, 'marketing', 'the tab is labelled with the reader\'s department');

const marked = (await rows(`select public.silo_notifications_mark_read() as n`))[0];
assert.ok(Number(marked.n) >= 1, 'mark-all-read writes a marker');
counts = (await rows(`select * from public.silo_notification_counts()`))[0];
assert.equal(Number(counts.mine), 0, 'marking read zeroes the badge');
assert.equal(Number(counts.department), 0);
// Additive: marking again changes nothing and never errors.
assert.equal(Number((await rows(`select public.silo_notifications_mark_read() as n`))[0].n), 0,
  'marking read twice is a no-op');
// One person's read state is their own.
await as(U_EXEC);
assert.ok(Number((await rows(`select * from public.silo_notification_counts()`))[0].department) >= 1,
  'another person\'s unread count is untouched');

// ---------------------------------------------------------------------------
// G. grants
// ---------------------------------------------------------------------------
for (const [fn, who] of [
  ['public.silo_notify(uuid, text, text, text, text, uuid, uuid, text, uuid, text)', 'authenticated'],
  ['public.silo_notify(uuid, text, text, text, text, uuid, uuid, text, uuid, text)', 'anon'],
  ['public.silo_notification_department(uuid, text)', 'authenticated'],
  ['public.silo_notifications_purge()', 'authenticated'],
  // The trigger functions are SECURITY DEFINER too, and `create function`
  // under Supabase's default privileges hands EXECUTE to both browser roles.
  // Calling one outside a trigger raises before its body runs, so nothing was
  // reachable through them -- but the grant is the only boundary a definer
  // function has, so it is asserted here per function and per role.
  ['public.tg_notify_payment_request()', 'anon'],
  ['public.tg_notify_payment_request()', 'authenticated'],
  ['public.tg_notify_launch_task()', 'anon'],
  ['public.tg_notify_launch_task()', 'authenticated'],
  ['public.tg_notify_comp_request()', 'anon'],
  ['public.tg_notify_comp_request()', 'authenticated'],
  ['public.tg_notify_on_deck()', 'anon'],
  ['public.tg_notify_on_deck()', 'authenticated'],
]) {
  const r = (await rows(`select has_function_privilege($1, $2, 'execute') as ok`, [who, fn]))[0];
  assert.equal(r.ok, false, `${who} must not execute ${fn}`);
}
assert.equal((await rows(
  `select has_function_privilege('authenticated', 'public.silo_notifications_mark_read(uuid[])', 'execute') as ok`))[0].ok,
  true, 'but a person may mark their own items read');
assert.equal((await rows(
  `select has_table_privilege('anon', 'public.silo_notifications', 'select') as ok`))[0].ok,
  false, 'anon reads nothing');

// ---------------------------------------------------------------------------
// H. imports post nothing
// ---------------------------------------------------------------------------
await as(U_FIN);
await db.query(
  `insert into public.payment_requests (company_entity_id, vendor_name, created_by, imported_at) values ($1,'Legacy co',$2, now())`,
  [CO_A, U_MKT]);
await asSuper();
assert.equal((await rows(`select 1 from public.silo_notifications where title like 'Legacy co%'`)).length, 0,
  'a backfilled request is not news');

// ---------------------------------------------------------------------------
// I. approved: the person who raised it hears, where the workspace says so
// ---------------------------------------------------------------------------
await asSuper();
const raise = async (vendor, by, status = 'in_review', co = CO_A) => (await rows(
  `insert into public.payment_requests (company_entity_id, vendor_name, amount_due, created_by, workflow_status) values ($1,$2,125,$3,$4) returning id`,
  [co, vendor, by, status]))[0].id;
let tick = 0;
const change = async (who, id, set, co = CO_A) => {
  await as(who, co);
  await db.query(`update public.payment_requests set ${set}, updated_at = now() + interval '${++tick} seconds' where id = $1`, [id]);
  await asSuper();
};
const heard = async (id) => rows(
  `select title, url, target_user_id, department, severity, actor_user_id from public.silo_notifications where source_id = $1 and kind = 'payment_request.approved' order by created_at`, [id]);

const off = await raise('Switched off', U_MKT);
await change(U_FIN, off, `workflow_status = 'approved'`);
assert.deepEqual(await heard(off), [], 'nothing until the workspace turns it on');

await db.query(`update public.entities set meta = '{"bill_approved_notice":"on"}' where id = $1`, [CO_A]);
const bill = await raise('Acme', U_MKT);
await change(U_FIN, bill, `workflow_status = 'approved'`);
assert.deepEqual(await heard(bill), [{ title: 'Acme · $125.00 was approved', url: `/v2/request_manager.html?request=${bill}`,
  target_user_id: U_MKT, department: null, severity: 'info', actor_user_id: U_FIN }]);
await as(U_MKT);
assert.equal((await rows(`select 1 from public.silo_notifications_v where kind = 'payment_request.approved' and is_mine`)).length, 1, 'it is in their My items');
await as(U_EXEC);
assert.equal((await rows(`select 1 from public.silo_notifications_v where kind = 'payment_request.approved'`)).length, 0, 'and in nobody else\'s');
await change(U_FIN, bill, `amount_due = 130`);
assert.equal((await heard(bill)).length, 1, 'a later edit of an approved bill is not an approval');
await change(U_FIN, bill, `workflow_status = 'needs_info'`);
await change(U_FIN, bill, `workflow_status = 'approved'`);
assert.equal((await heard(bill)).length, 2, 'approved again after a question is told again');
await change(U_FIN, bill, `workflow_status = 'paid'`);
await change(U_FIN, bill, `workflow_status = 'approved'`);
assert.equal((await heard(bill)).length, 2, 'reopening a paid bill is not an approval');

const both = await raise('Assigned and approved', U_MKT);
await change(U_FIN, both, `assigned_to = '${U_EXEC}', workflow_status = 'approved'`);
assert.equal((await heard(both)).length, 1, 'one save that assigns and approves tells the requester too');
const own = await raise('Own bill', U_FIN);
await change(U_FIN, own, `workflow_status = 'approved'`);
assert.deepEqual(await heard(own), [], 'nobody is told what they approved themselves');
const none = await raise('From nobody', null);
await change(U_FIN, none, `workflow_status = 'approved'`);
assert.deepEqual(await heard(none), [], 'no requester here: silence, never the department');
const other = await raise('Other company', U_MKT, 'in_review', CO_B);
await change(U_FIN, other, `workflow_status = 'approved'`, CO_B);
assert.deepEqual(await heard(other), [], 'one workspace\'s switch does not reach another');


 // J. A versioned connected-AI upgrade notice: one personal bell event,
 // never writes a grant, and never nags a post-release opt-out.
await asSuper();
await db.exec(`
 alter table public.profiles add column is_active boolean not null default true;
 create table public.entity_memberships (entity_id uuid not null,user_id uuid not null);
 insert into public.entity_memberships values ('${CO_A}','${U_FIN}'),('${CO_A}','${U_MKT}'),('${CO_A}','${U_EXEC}'),('${CO_B}','${U_MKT}');
 create table public.silo_api_grants (
   id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, user_id uuid not null,
   app_key text not null,slot smallint not null default 0,generation bigint not null default 1,
   scopes text[] not null default array['data:read','reports:read'],
   consented_at timestamptz not null default '2026-11-19 17:00+00',
   last_used_at timestamptz default now()-interval '1 day',
   expires_at timestamptz not null default now()+interval '90 days',
   revoked_at timestamptz,writes_paused_at timestamptz
 );
 insert into public.silo_api_grants(company_entity_id,user_id,app_key,slot) values
   ('${CO_A}','${U_FIN}','claude|claude.ai',0),('${CO_A}','${U_FIN}','claude|claude.ai',1),
   ('${CO_A}','${U_MKT}','claude|claude.ai',0),('${CO_B}','${U_MKT}','claude|claude.ai',0),
   ('${CO_B}','${U_FIN}','claude|claude.ai',0); -- no membership
 insert into public.silo_api_grants(company_entity_id,user_id,app_key,slot,generation,consented_at) values
   ('${CO_A}','${U_MKT}','claude|claude.ai',0,2,'2026-12-23 21:00+00');
 insert into public.silo_api_grants(company_entity_id,user_id,app_key,slot,scopes) values
   ('${CO_A}','${U_EXEC}','claude|claude.ai',0,array['reports:read','reports:write']);
 insert into public.silo_api_grants(company_entity_id,user_id,app_key,slot,writes_paused_at) values
   ('${CO_A}','${U_EXEC}','paused',1,now());
 insert into public.silo_api_grants(company_entity_id,user_id,app_key,slot,revoked_at) values
   ('${CO_A}','${U_EXEC}','revoked',2,now());
 insert into public.silo_api_grants(company_entity_id,user_id,app_key,slot,last_used_at) values
   ('${CO_A}','${U_EXEC}','idle',3,now()-interval '31 days');
 insert into public.silo_api_grants(company_entity_id,user_id,app_key,slot,expires_at) values
   ('${CO_A}','${U_EXEC}','expired',4,now()-interval '1 second');
`);
const toolNotice = await readFile('supabase/migrations/20261229173800_mcp_dashboard_upgrade_notice.sql', 'utf8');
const beforeGrants = await rows('select * from public.silo_api_grants order by id');
await db.exec(toolNotice);
await db.exec(toolNotice);
const upgradeNotices = await rows("select company_entity_id,target_user_id,department,url from public.silo_notifications where kind='mcp.new_tools' order by company_entity_id");
const upgradeUrl='/v2/settings-connect-ai.html#mcp-upgrade';
assert.deepEqual(upgradeNotices,[
  {company_entity_id:CO_A,target_user_id:U_FIN,department:null,url:upgradeUrl},
  {company_entity_id:CO_B,target_user_id:U_MKT,department:null,url:upgradeUrl},
], 'two eligible personal notices; multiple slots and replay are deduplicated, opt-out and nonmembers are excluded');
assert.deepEqual(await rows('select * from public.silo_api_grants order by id'),beforeGrants,'no grant changed');
await as(U_FIN,CO_A);
assert.equal((await rows("select 1 from public.silo_notifications_v where kind='mcp.new_tools' and is_mine")).length,1);
await as(U_EXEC,CO_A);
assert.equal((await rows("select 1 from public.silo_notifications_v where kind='mcp.new_tools'")).length,0,'not visible to exec or coworkers');
await as(U_MKT,CO_A);
assert.equal((await rows("select 1 from public.silo_notifications_v where kind='mcp.new_tools'")).length,0,'new consent is respected');
await as(U_MKT,CO_B);
assert.equal((await rows("select 1 from public.silo_notifications_v where kind='mcp.new_tools' and is_mine")).length,1);
await asSuper();

console.log('notification-bell-database: all assertions passed');
await db.close();
