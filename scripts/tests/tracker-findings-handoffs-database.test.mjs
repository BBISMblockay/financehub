// 20261229190000 on real PostgreSQL (PGlite), applied twice: a tracker's rows
// and their notice are one save and a row is told once; a task with a record
// goes only to someone who can open it, tells both people the right thing, and
// is private to them.
//
// Mutations (FINDINGS_DB_MUTATION=<name>; CI requires each to FAIL): see MUTS.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.FINDINGS_DB_MUTATION || '';
export const MUTS = {
  toldagain: ["     where not exists (select 1 from public.silo_build_told t where t.build_id = p_build and t.row_key = f.k and (not v_reply or t.answer = f.answer))\n", ''],
  oldrows: ["       and not exists (select 1 from before b where b.k = x.r ->> '_key' and not (v_col is not null and b.due)\n             and not (v_reply and case when b.msg is null or nullif(x.r -> '_look' ->> 'id', '') is null\n                                       then b.had <> btrim(coalesce(x.r ->> v_col, '')) else b.msg <> x.r -> '_look' ->> 'id' end))\n", ''],
  answermissed: ["\n             and not (v_reply and case when b.msg is null or nullif(x.r -> '_look' ->> 'id', '') is null\n                                       then b.had <> btrim(coalesce(x.r ->> v_col, '')) else b.msg <> x.r -> '_look' ->> 'id' end)", ''],
  typedtells: ["       and (not v_reply or x.r -> '_ai' ->> v_col = x.r ->> v_col)\n", ''],
  firstansweronly: ["(not v_reply or t.answer = f.answer)", 'true'],
  samewords: ["coalesce(nullif(x.r -> '_look' ->> 'id', ''), btrim(coalesce(x.r ->> v_col, '')))", "btrim(coalesce(x.r ->> v_col, ''))"],
  cameback: ["from held h where h.msg is not null", 'from held h where false'],
  rowalone: ["(not v_reply or t.answer = f.answer)", 't.answer = f.answer'],
  heldwords: ["then has.msg end\n", "then coalesce(has.msg, has.says) end\n"],
  heldlast: ["case when had.k is null or (had.says", "case when true or (had.says"],
  partlost: ["p_outcome not in ('ok', 'partial')", "p_outcome <> 'ok'"],
  replyunsaid: ["\n   where c.v ->> 'name' = p_notify ->> 'column' or coalesce(c.v ->> 'fill', '') <> '' or c.v ->> 'name' = v_grid -> 'replies' ->> 'words'", "\n   where c.v ->> 'name' = p_notify ->> 'column' or coalesce(c.v ->> 'fill', '') <> ''"],
  stillwaiting: ["not x.r ? '_due' and ", ''],
  filledlater: [' and not (v_col is not null and b.due)', ''],
  noswitch: ['  if not v_tell then return true; end if;\n', ''],
  staleversion: ['(p_rows is not null and v_was.version <> p_version)', 'false'],
  stuckagain: ["p_outcome = 'failed' and v_was.stuck_since is null", "p_outcome = 'failed'"],
  stuckforever: ["then null when p_outcome = 'failed'", "then stuck_since when p_outcome = 'failed'"],
  neverheard: ["  if v_rule ->> 'when' = 'never' then return true; end if;\n", ''],
  anyrecipient: ['     and public.silo_person_can_open(public.active_company_id(), p_to, p_type, p_key)\n', ''],
  noguard: ["    raise exception 'That person cannot open this record. Sending it does not give access.' using errcode = '22023';", '    null;'],
  senderblind: ["       or not public.silo_person_can_open(new.company_entity_id, auth.uid(), new.record_type, new.record_key)) then", '       ) then'],
  recordmoves: ["      raise exception 'The record on a task does not change.' using errcode = '22023';", '      null;'],
  assignblind: ["  if p_to is not null and not public.silo_handoff_can_open(p_to, 'bill', p_id::text) then", '  if false then'],
  notprivate: ["p_due, true, auth.uid(), p_type", "p_due, false, auth.uid(), p_type"],
  blindupdate: ["create policy launch_tasks_active_update on public.launch_tasks for update\n  using (company_entity_id = (select public.active_company_id())\n         and (not is_private or assigned_to_user_id = (select auth.uid()) or created_by = (select auth.uid())))", 'create policy launch_tasks_active_update on public.launch_tasks for update\n  using (company_entity_id = (select public.active_company_id()))'],
  resentchanged: ['and t.assigned_to_user_id = p_to and t.task_title = left(btrim(p_ask), 200) and ', 'and '],
  stalechange: [' or v_t.handoff_rev is distinct from p_rev', ''],
  unprivate: ['  if new.record_type is not null and not new.is_private then', '  if false then'],
  neverbumps: ['    else old.handoff_rev + 1 end;', '    else old.handoff_rev end;'],
  bumpsonorder: ["array['sort_order', 'updated_at', 'handoff_rev'] = to_jsonb(old) - array['sort_order', 'updated_at', 'handoff_rev']", "array['updated_at', 'handoff_rev'] = to_jsonb(old) - array['updated_at', 'handoff_rev']"],
  othersender: ['    if new.record_type is not null and new.created_by is distinct from old.created_by then', '    if false then'],
  senderfinishes: ['       and coalesce(old.assigned_to_user_id, old.created_by) is distinct from auth.uid() then', '       and false then'],
  strangerchange: ['\n     and (t.created_by = v_me or t.assigned_to_user_id = v_me) for update', ' for update'],
  oldnotice: ["update public.silo_notifications n set resolved_at = now()", 'update public.silo_notifications n set resolved_at = null'],
  quietdone: ['       where new.created_by <> auth.uid() on conflict do nothing;', '       where false;'],
  twicesent: ['  on conflict (id) do nothing returning id into v_id;', '  returning id into v_id;'],
  otherco: ['where r.company_entity_id = p_company and r.id::text = p_key', 'where r.id::text = p_key'],
  gone: ['m.user_id = p_user and p.is_active = true', 'm.user_id = p_user'],
  placealone: ['p_added) is not true then return false; end if;', 'p_added) is null then return false; end if;'],
  placekept: ['do update set place = excluded.place', 'do update set place = r.place'],
  placeshown: ['revoke all on public.silo_build_reading from public, anon, authenticated;', 'grant select on public.silo_build_reading to authenticated;'],
};
if (MUT && !MUTS[MUT]) throw new Error(`unknown mutation ${MUT}`);
let sql = await readFile(new URL('../../supabase/migrations/20261229190000_tracker_findings_and_handoffs.sql', import.meta.url), 'utf8');
// It says two of those functions again, for a new answer on a row already there.
let later = await readFile(new URL('../../supabase/migrations/20261230080000_tracker_reply_notice.sql', import.meta.url), 'utf8');
// And keeps where a tracker of mail got to, in the same save as its rows.
let place = await readFile(new URL('../../supabase/migrations/20270101165000_tracker_reading_place.sql', import.meta.url), 'utf8');
if (MUT) {
  if (!(sql + later + place).includes(MUTS[MUT][0])) throw new Error(`mutation ${MUT} could not find its target`);
  [sql, later, place] = [sql, later, place].map((x) => x.split(MUTS[MUT][0]).join(MUTS[MUT][1]));
}

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const id = (n) => 'aaaaaaaa-0000-4000-8000-00000000000' + n;
const DANA = id(1), SAM = id(2), LEE = id(3), OUT = id(4), GONE = id(5);
const BILL = 'dddddddd-0000-4000-8000-000000000001', BILLB = 'dddddddd-0000-4000-8000-000000000002', PO = 'dddddddd-0000-4000-8000-000000000003';
const BUILD = 'cccccccc-0000-4000-8000-000000000001';
const T = (n) => 'eeeeeeee-0000-4000-8000-00000000000' + n;
const db = new PGlite();
const as = async (uid) => {
  await db.exec('reset role;');
  await db.query("select set_config('test.uid', $1, false), set_config('test.company', $2, false)", [uid || '', uid === OUT ? B : A]);
  await db.exec(uid ? 'set role authenticated;' : 'set role service_role;');
};
const owner = async (q, p = []) => { await db.exec('reset role;'); await db.query("select set_config('test.uid', '', false)"); return (await db.query(q, p)).rows; };
const rows = async (q, p = []) => (await db.query(q, p)).rows;
const fails = async (q, p = []) => { try { await db.query(q, p); return ''; } catch (e) { return String(e.message || e); } };

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; grant usage on schema auth, public to anon, authenticated, service_role;
create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, name text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.silo_operation_on_for_me(p text) returns boolean language sql stable as $$ select true $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
create table public.entities (id uuid primary key, meta jsonb default '{}');
insert into public.entities values ('${A}', '{"tracker_notices":"on","handoffs":"on"}'), ('${B}', '{}');
create type public.role_kind as enum ('admin', 'member');
create table public.profiles (id uuid primary key, name text, department text, is_active boolean default true);
insert into public.profiles values ('${DANA}', 'Dana Reyes', null, true), ('${SAM}', 'Sam Ortiz', 'finance', true), ('${LEE}', 'Lee Park', 'design', true), ('${OUT}', 'Outsider', 'finance', true), ('${GONE}', 'Gone', 'finance', false);
create table public.entity_memberships (entity_id uuid, user_id uuid, role text);
insert into public.entity_memberships values ('${A}', '${DANA}', 'admin'), ('${A}', '${SAM}', 'member'), ('${A}', '${LEE}', 'member'), ('${A}', '${GONE}', 'admin'), ('${B}', '${OUT}', 'admin');
create function public.is_admin_user() returns boolean language sql stable security definer as $$ select exists (select 1 from public.entity_memberships m where m.user_id = auth.uid() and m.entity_id = public.active_company_id() and m.role = 'admin') $$;
create function public.current_user_can_manage_payment_requests() returns boolean language sql stable security definer as $$ select public.is_admin_user() or exists (select 1 from public.profiles p where p.id = auth.uid() and p.department = 'finance') $$;
create table public.payment_requests (id uuid primary key, company_entity_id uuid, vendor_name text, vendor_name_manual text, invoice_number text, amount_due numeric, due_date date, workflow_status text default 'new', completed boolean default false,
  assigned_to uuid, created_by uuid, updated_by uuid, updated_at timestamptz default clock_timestamp(), imported_at timestamptz, legacy_request_id text);
insert into public.payment_requests (id, company_entity_id, vendor_name, invoice_number, amount_due, created_by) values ('${BILL}', '${A}', 'Harbor Mill', 'INV-1', 18420, '${DANA}'), ('${BILLB}', '${B}', 'Other Co', 'INV-1', 5, '${OUT}');
create table public.payment_request_activity (id uuid primary key default gen_random_uuid(), company_entity_id uuid, payment_request_id uuid, activity_type text, field_name text, old_value text, new_value text, message text, created_by uuid, created_at timestamptz default clock_timestamp());
create table public.po_status_options (company_entity_id uuid, name text, is_open boolean);
insert into public.po_status_options values ('${A}', 'Confirmed', true);
create table public.po_headers (id uuid primary key, company_entity_id uuid, po_name text, status text, expected_arrival_date date, created_by uuid, assigned_to uuid, assigned_by uuid, assigned_at timestamptz, updated_at timestamptz default clock_timestamp());
insert into public.po_headers (id, company_entity_id, po_name, status, created_by) values ('${PO}', '${A}', 'PO-1187', 'Confirmed', '${DANA}');
create table public.products_master (company_entity_id uuid, product_title text);
create table public.launch_calendar (company_entity_id uuid, title text);
create table public.launch_tasks (id uuid primary key default gen_random_uuid(), created_at timestamptz default clock_timestamp(), updated_at timestamptz default clock_timestamp(), task_title text, status text, due_date date, completed_at timestamptz, completed_by uuid, notes text,
  assigned_to_user_id uuid, company_entity_id uuid, is_private boolean not null default false, sort_order integer, created_by uuid);
create function public.touch() returns trigger language plpgsql as $$ begin new.updated_at := clock_timestamp(); return new; end $$;
create trigger touch before update on public.launch_tasks for each row execute function public.touch();
create trigger touch before update on public.payment_requests for each row execute function public.touch();
create table public.silo_builds (id uuid primary key, company_entity_id uuid, created_by uuid, title text, spec jsonb, rows jsonb, schedule jsonb, version integer default 1, last_run_at timestamptz, last_run_outcome text, last_run_note text, last_run_added integer);
create function public.bump() returns trigger language plpgsql as $$ begin if (new.title, new.spec, new.rows) is distinct from (old.title, old.spec, old.rows) then new.version := old.version + 1; end if; return new; end $$;
create trigger bump before update on public.silo_builds for each row execute function public.bump();
create table public.silo_notifications (id uuid primary key default gen_random_uuid(), company_entity_id uuid, kind text, source_table text, source_id uuid, title text, url text, severity text default 'info', target_user_id uuid, department text, actor_user_id uuid, event_key text, created_at timestamptz default now(), resolved_at timestamptz);
create unique index silo_notifications_event_uq on public.silo_notifications (company_entity_id, kind, coalesce(source_id, '00000000-0000-0000-0000-000000000000'), coalesce(target_user_id, '00000000-0000-0000-0000-000000000000'), coalesce(event_key, ''));
create table public.silo_notification_reads (notification_id uuid, user_id uuid, read_at timestamptz default now(), primary key (notification_id, user_id));
create view public.silo_notifications_v with (security_invoker = true) as select n.id, n.company_entity_id, n.kind, split_part(n.kind, '.', 1) as kind_prefix, n.source_table, n.source_id, n.title, n.url, n.severity, n.target_user_id, n.department, n.created_at,
  coalesce(n.target_user_id = auth.uid(), false) as is_mine, r.notification_id is not null as is_read, r.read_at from public.silo_notifications n left join public.silo_notification_reads r on r.notification_id = n.id and r.user_id = auth.uid();
create function public.silo_notify(p_company uuid, p_kind text, p_title text, p_url text default null, p_source_table text default null, p_source_id uuid default null, p_target_user uuid default null, p_severity text default 'info', p_actor uuid default null, p_event_key text default null)
returns uuid language plpgsql security definer as $$ begin
  if p_target_user is not null and p_target_user = coalesce(p_actor, auth.uid()) then return null; end if;
  insert into public.silo_notifications (company_entity_id, kind, title, url, source_table, source_id, target_user_id, severity, actor_user_id, event_key, department)
  values (p_company, p_kind, p_title, p_url, p_source_table, p_source_id, p_target_user, p_severity, coalesce(p_actor, auth.uid()), p_event_key, case when p_target_user is null then 'finance' end) on conflict do nothing; return null; end $$;
alter table public.payment_requests enable row level security;
create policy s on public.payment_requests for select using (company_entity_id = public.active_company_id() and (created_by = auth.uid() or public.current_user_can_manage_payment_requests()));
create policy u on public.payment_requests for update using (company_entity_id = public.active_company_id() and public.current_user_can_manage_payment_requests());
alter table public.po_headers enable row level security;
create policy s on public.po_headers for all using (company_entity_id = public.active_company_id() and (created_by = auth.uid() or public.is_admin_user()));
alter table public.launch_tasks enable row level security;
create policy launch_tasks_active_select on public.launch_tasks for select using (company_entity_id = public.active_company_id() and (not is_private or assigned_to_user_id = auth.uid() or created_by = auth.uid()));
create policy launch_tasks_active_insert on public.launch_tasks for insert with check (company_entity_id = public.active_company_id());
create policy launch_tasks_active_update on public.launch_tasks for update using (company_entity_id = public.active_company_id());
create policy launch_tasks_active_delete on public.launch_tasks for delete using (company_entity_id = public.active_company_id());
alter table public.silo_notifications enable row level security;
create policy s on public.silo_notifications for select using (company_entity_id = public.active_company_id() and target_user_id = auth.uid());
alter table public.silo_builds enable row level security;
create policy s on public.silo_builds for all using (company_entity_id = public.active_company_id() and created_by = auth.uid());
grant select, insert, update, delete on public.launch_tasks to authenticated;
grant select, update on public.payment_requests, public.po_headers to authenticated;
grant select, insert on public.payment_request_activity to authenticated;
grant select on public.entities, public.profiles, public.entity_memberships, public.po_status_options, public.silo_notifications, public.silo_notifications_v, public.silo_notification_reads, public.silo_builds to authenticated;
`);
await db.exec(sql);
await db.exec(`create trigger zz_notify_launch_task after insert or update on public.launch_tasks for each row execute function public.tg_notify_launch_task();
create trigger zz_notify_payment_request after insert or update on public.payment_requests for each row execute function public.tg_notify_payment_request();`);
await db.exec('reset role;'); await db.exec(sql); await db.exec(later); await db.exec(later); await db.exec(place); await db.exec(place);

/* ---------------------------------------------------------- what it found */
const SPEC = { sources: [{ id: 'C1', kind: 'app' }], blocks: [{ type: 'grid', source: 'C1', columns: [{ name: 'Subject', type: 'text' }, { name: 'Action Item', type: 'text', fill: 'what it asks' }] }] };
const row = (k, action, due) => ({ _key: k, Subject: 'Mail ' + k, 'Action Item': action, ...(due ? { _due: { n: 0 } } : {}) });
await owner('insert into public.silo_builds (id, company_entity_id, created_by, title, spec, rows) values ($1, $2, $3, $4, $5, $6)', [BUILD, A, DANA, 'Vendor emails', SPEC, JSON.stringify([row('old', 'Was here before')])]);
const run = async (list, { outcome = 'ok', note = 'n', version } = {}) => {
  const v = version ?? (await owner('select version from public.silo_builds where id = $1', [BUILD]))[0].version;
  await as(null);
  const r = await rows('select public.silo_build_store_run_v2($1, $2, $3, $4, $5, $6) as ok', [BUILD, v, list && JSON.stringify(list), outcome, note, 1]);
  return r[0].ok;
};
const told = async (kind = 'tracker.found') => owner('select id, title, detail, url, target_user_id, resolved_at from public.silo_notifications where kind = $1 and source_id = $2 order by created_at, title', [kind, BUILD]);
const clear = () => owner('delete from public.silo_notifications');

let grid = [row('old', 'Was here before'), row('a', 'Approve INV-20418'), row('b', 'Reply about 1042'), row('c', ''), row('d', 'half read', true)];
assert.equal(await run(grid), true);
let got = await told();
assert.equal(got.length, 1, 'one notice a run');
assert.equal(got[0].title, 'Vendor emails: 2 need you');
assert.equal(got[0].detail, 'Approve INV-20418, and 1 more');
assert.equal(got[0].target_user_id, DANA);
assert.equal(got[0].url, `/v2/today.html?canvas=beacon&build=${BUILD}&notice=${got[0].id}`);
await as(DANA);
assert.deepEqual((await rows('select row_key from public.silo_build_told where notification_id = $1 order by 1', [got[0].id])).map((r) => r.row_key), ['a', 'b'], 'its owner sees which rows');
await as(SAM);
assert.equal((await rows('select * from public.silo_build_told')).length, 0, 'nobody else does');
assert.equal((await rows('select * from public.silo_notifications')).length, 0);

assert.equal(await run(grid), true);
assert.equal((await told()).length, 1, 'a repeat tells nothing');
await run(grid.filter((r) => r._key !== 'a')); await run(grid);
assert.equal((await told()).length, 1, 'a row that went and came back tells nothing');
grid = grid.map((r) => (r._key === 'd' ? row('d', 'Send the form') : r));
await run(grid);
assert.equal((await told()).length, 2, 'filled in on this run is told on this run');
assert.ok((await told()).some((n) => n.title === 'Vendor emails: 1 needs you' && n.detail === 'Send the form'));
assert.equal(await run([...grid, row('late', 'x')], { version: 1 }), false, 'a run over an edit saved meanwhile stores nothing');
assert.equal((await told()).length, 2, 'and tells nothing');

await as(DANA);
assert.equal(await fails("update public.silo_builds set notify = '{\"when\":\"never\"}' where id = $1", [BUILD]), '');
assert.match(await fails("update public.silo_builds set notify = '{\"when\":\"sometimes\"}' where id = $1", [BUILD]), /notify_check/);
assert.match(await fails("update public.silo_builds set notify = '{}' where id = $1", [BUILD]), /notify_check/);
assert.match(await fails("update public.silo_builds set last_ok_added = 5 where id = $1", [BUILD]), /permission denied/);
grid = [...grid, row('e', 'Quiet one')]; await run(grid);
assert.equal((await told()).length, 2, 'never means never');
await owner("update public.silo_builds set notify = '{\"when\":\"any\"}' where id = $1", [BUILD]);
grid = [...grid, row('f', '')]; await run(grid);
assert.ok((await told()).some((n) => n.title === 'Vendor emails: 1 new' && n.detail === 'Mail f'), 'any new row, by its first words');
const rule = async (notify, spec = SPEC) => (await owner('select public.silo_build_notice_rule($1, $2) as r', [spec, notify]))[0].r;
assert.deepEqual(await rule(null), { when: 'value', column: 'Action Item' });
assert.deepEqual(await rule({ when: 'value', column: 'Subject' }), { when: 'value', column: 'Subject' });
assert.deepEqual(await rule({ when: 'value', column: 'Gone' }), { when: 'value', column: 'Action Item' }, 'a column that is gone falls back');
assert.deepEqual(await rule(null, { blocks: [{ type: 'grid', source: 'R1', columns: [{ name: 'X' }] }] }), { when: 'any' });
assert.deepEqual(await rule(null, {}), { when: 'any' });

// An emailed answer on a row that was already there.
{
  const PO = 'cccccccc-0000-4000-8000-000000000002', SPECR = { blocks: [{ type: 'grid', source: 'R1', replies: { words: 'Reply' }, columns: [{ name: 'PO' }, { name: 'Reply' }, { name: 'Notes' }] }] };
  const at = (k, words, typed) => ({ _key: k, PO: 'PO ' + k, Reply: words, ...(words && !typed ? { _ai: { Reply: words } } : {}) });
  await owner('insert into public.silo_builds (id, company_entity_id, created_by, title, spec, rows) values ($1, $2, $3, $4, $5, $6)', [PO, A, DANA, 'Late orders', SPECR, JSON.stringify([at('1', ''), at('2', 'Told before the switch')])]);
  const go = async (list) => { const v = (await owner('select version from public.silo_builds where id = $1', [PO]))[0].version; await as(null); await rows('select public.silo_build_store_run_v2($1, $2, $3, $4, $5, 0)', [PO, v, JSON.stringify(list), 'ok', 'n']); };
  const said = async () => (await owner('select title, detail from public.silo_notifications where source_id = $1 order by created_at, title', [PO])).map((n) => n.title + ' | ' + n.detail);
  assert.deepEqual(await rule(null, SPECR), { when: 'value', column: 'Reply' });
  const two = at('2', 'Told before the switch');
  await go([at('1', ''), two]); assert.deepEqual(await said(), [], 'nothing new');
  await go([at('1', 'It ships Jan 8'), two]); assert.deepEqual(await said(), ['Late orders: 1 new reply | It ships Jan 8']);
  await go([at('1', 'It ships Jan 8'), two]); await go([at('1', ''), two]); await go([at('1', 'It ships Jan 8'), two]);
  assert.equal((await said()).length, 1, 'the same answer read again');
  await go([at('1', 'Now Jan 12'), at('2', 'Typed by a person', true)]);
  assert.deepEqual((await said()).slice(1), ['Late orders: 1 new reply | Now Jan 12'], 'the next answer, and not what a person typed');
  await go([at('1', 'Now Jan 12'), at('2', 'b'), at('3', 'c')]);
  assert.deepEqual((await said()).slice(2), ['Late orders: 2 new replies | b, and 1 more'], 'one notice a run, new rows too');
  // By message: the same words in a later one are told, one message under two readings is not.
  const from = (k, words, id) => ({ ...at(k, words), _look: { of: 'x', at: 1, id } }), rest = [at('2', 'b'), at('3', 'c')];
  await go([from('1', 'Now Jan 12', 'm0'), ...rest]); assert.equal((await said()).length, 3, 'a message put on record for an answer already there');
  await go([from('1', 'Jan 8', 'm1'), ...rest]); await go([from('1', 'Jan 15', 'm2'), ...rest]); await go([from('1', 'Jan 8', 'm3'), ...rest]); await go([from('1', 'Jan 8.', 'm3'), ...rest]);
  assert.deepEqual((await said()).slice(3), ['Jan 8', 'Jan 15', 'Jan 8'].map((w) => 'Late orders: 1 new reply | ' + w), 'Jan 8, Jan 15, and Jan 8 again');
  await go([at('1', ''), ...rest]); await go([from('1', 'Jan 8', 'm3'), ...rest]); assert.equal((await said()).length, 6, 'the last one, gone for a run');
  // Told before messages were on record; it left and came back.
  await owner('insert into public.silo_build_told (build_id, row_key, company_entity_id, notification_id) select $1, $2, $3, id from public.silo_notifications where source_id = $1 limit 1', [PO, '9', A]);
  await go([...rest, from('9', 'old', 'm4')]); assert.equal((await said()).length, 6, 'taken as told');
  await go([...rest, from('9', 'new', 'm5')]); assert.deepEqual((await said()).slice(6), ['Late orders: 1 new reply | new'], 'and its next one is told');
  await go(rest); await go([...rest, from('9', 'newest', 'm5b')]); assert.deepEqual((await said()).slice(7), ['Late orders: 1 new reply | newest'], 'one that comes while the row is away');
  await go(rest); await go([...rest, from('9', 'newest', 'm5b')]); assert.equal((await said()).length, 8, 'and not twice');
  // Told as a row before this, and still there: the answer it holds is not news, the one that replaces it is.
  await go([...rest, from('9', 'newest', 'm5b'), from('8', 'held', 'k1')]); const n8 = (await said()).length;
  await owner("update public.silo_build_told set answer = '' where build_id = $1 and row_key = '8'", [PO]);
  await go([...rest, from('9', 'newest', 'm5b'), from('8', 'held on', 'k2')]); assert.equal((await said()).length, n8 + 1, 'the next one');
  await go([...rest, from('9', 'newest', 'm5b')]); await go([...rest, from('9', 'newest', 'm5b'), from('8', 'held', 'k1')]); assert.equal((await said()).length, n8 + 1, 'the one it held');
  // Told before messages had ids, then a run that could not search its mailbox: the id is taken when it is read.
  await owner("update public.silo_builds set rows = rows || $2::jsonb where id = $1", [PO, JSON.stringify([at('7', 'Ships Jan 8')])]);
  await owner('insert into public.silo_build_told (build_id, row_key, company_entity_id) values ($1, $2, $3)', [PO, '7', A]);
  const kept9 = [...rest, from('9', 'newest', 'm5b')], n7 = (await said()).length;
  await go([...kept9, at('7', 'Ships Jan 8')]); await go([...kept9, from('7', 'Ships Jan 8', 'j1')]); await go(kept9); await go([...kept9, from('7', 'Ships Jan 8', 'j1')]);
  assert.equal((await said()).length, n7, 'the same email, whatever the first run could read');
  await go([...kept9, from('7', 'Ships Jan 8', 'j2')]); assert.equal((await said()).length, n7 + 1, 'another that says the same is told'); await go(kept9);
  // A rule about rows goes by the row, whatever was told of it.
  await owner("update public.silo_builds set notify = '{\"when\":\"any\"}' where id = $1", [PO]);
  await go([from('9', 'newest', 'm5b')]); await go([...rest, from('9', 'newest', 'm5b')]); assert.equal((await said()).length, n7 + 1, 'told already, by their answers');
  await owner('update public.silo_builds set notify = null where id = $1', [PO]);
  // The mailbox could not be searched for every row: what was read is kept.
  const v = (await owner('select version from public.silo_builds where id = $1', [PO]))[0].version; await as(null);
  await rows('select public.silo_build_store_run_v2($1, $2, $3, $4, $5, 0)', [PO, v, JSON.stringify([...rest, from('9', 'newer', 'm6')]), 'partial', 'n']);
  const kept = (await owner('select rows, last_run_outcome from public.silo_builds where id = $1', [PO]))[0];
  assert.deepEqual([kept.rows.length, kept.rows[2].Reply, kept.last_run_outcome, (await said()).length], [3, 'newer', 'partial', n7 + 2]);
}

// A run that stops working is told once, and that is over when it works.
await run(null, { outcome: 'failed', note: 'Gmail needs signing in again.' });
await run(null, { outcome: 'skipped', note: 's' });
await run(null, { outcome: 'failed', note: 'Gmail needs signing in again.' });
got = await told('tracker.stuck');
assert.equal(got.length, 1, 'told once until it works');
assert.equal(got[0].title, 'Vendor emails did not finish'); assert.equal(got[0].detail, 'Gmail needs signing in again.');
let b = (await owner('select * from public.silo_builds where id = $1', [BUILD]))[0];
assert.ok(b.stuck_since && b.last_ok_at < b.stuck_since || b.stuck_since); assert.equal(b.last_ok_added, 1);
await run(grid);
assert.ok((await told('tracker.stuck'))[0].resolved_at, 'over once it works');
assert.equal((await owner('select stuck_since from public.silo_builds where id = $1', [BUILD]))[0].stuck_since, null);
await run(null, { outcome: 'failed' });
assert.equal((await told('tracker.stuck')).length, 2, 'and told again the next time');
await clear();
await owner(`update public.entities set meta = meta - 'tracker_notices' where id = '${A}'`);
grid = [...grid, row('g', 'Nobody hears')]; await run(grid); await run(null, { outcome: 'failed' });
assert.equal((await owner('select 1 from public.silo_notifications')).length, 0, 'off is silent');
assert.equal((await owner('select rows from public.silo_builds where id = $1', [BUILD]))[0].rows.length, grid.length, 'and still stores');
await as(DANA);
assert.match(await fails('select public.silo_build_store_run_v2($1, 1, null, $2, $3, 0)', [BUILD, 'ok', '']), /permission denied/);

/* -------------------------------------------------------------- handoffs */
const send = (n, to, type = 'bill', key = BILL) => fails('select public.silo_handoff_send($1, $2, $3, $4, $5, $6, $7)', [T(n), to, 'Confirm the quantity', '2027-01-01', type, key, 'Harbor Mill · INV-1']);
// As the person asking read it, unless an older revision is named.
const rev = async (n) => (await rows('select handoff_rev from public.launch_tasks where id = $1', [T(n)]))[0]?.handoff_rev ?? 0;
const change = async (n, action, to = null, at = null) => fails('select public.silo_handoff_change($1, $2, $3, $4)', [T(n), action, at ?? await rev(n), to]);
const bell = async (u) => { await as(u); return rows('select kind, title, detail, url from public.silo_notifications_v order by created_at desc, title'); };
const items = async (u) => { await as(u); return rows('select * from public.silo_my_items()'); };

await as(DANA);
assert.deepEqual((await rows('select public.silo_handoff_can_open($1, $2, $3) a, public.silo_handoff_can_open($4, $2, $3) b, public.silo_handoff_can_open($5, $2, $3) c, public.silo_handoff_can_open($1, $2, $6) d', [SAM, 'bill', BILL, LEE, GONE, BILLB]))[0],
  { a: true, b: false, c: false, d: false });
assert.match(await send(1, LEE), /cannot open this record/);
assert.match(await send(1, GONE), /cannot open this record/);
assert.match(await send(1, OUT), /cannot open this record/);
assert.match(await send(1, SAM, 'bill', BILLB), /cannot open this record/, 'nor another company\'s bill');
assert.match(await send(1, DANA), /Choose a teammate/);
assert.match(await send(1, SAM, 'secret', 'x'), /cannot open this record/, 'a type it does not know is refused');
assert.equal((await owner('select 1 from public.launch_tasks')).length, 0, 'nothing refused was written');
await as(DANA);
assert.equal(await send(1, SAM), '');
assert.equal(await send(1, SAM), '', 'the same press twice');
assert.match(await fails('select public.silo_handoff_send($1, $2, $3, $4, $5, $6, $7)', [T(1), SAM, 'Something else', '2027-01-01', 'bill', BILL, 'x']), /already sent/, 'a changed one is not called sent');
assert.equal((await owner('select 1 from public.launch_tasks')).length, 1, 'is one task');
got = await bell(SAM);
assert.deepEqual(got, [{ kind: 'task.assigned', title: 'Dana Reyes needs you: Confirm the quantity', detail: 'Harbor Mill · INV-1 · due Jan 1', url: '/v2/today.html?canvas=beacon&item=' + T(1) }]);
got = await items(SAM);
assert.equal(got.length, 1); assert.equal(got[0].side, 'mine'); assert.equal(got[0].who, 'Dana Reyes'); assert.equal(got[0].record_key, BILL); assert.equal(got[0].state, 'open');
got = await items(DANA);
assert.equal(got.length, 1); assert.equal(got[0].side, 'sent'); assert.equal(got[0].who, 'Sam Ortiz');
assert.equal((await items(LEE)).length, 0);
await as(LEE);
assert.equal((await rows('select 1 from public.launch_tasks')).length, 0, 'private to the two');
await db.query("update public.launch_tasks set task_title = 'x'"); await db.query("delete from public.launch_tasks");
assert.equal((await owner("select 1 from public.launch_tasks where task_title = 'Confirm the quantity'")).length, 1, 'and untouched by a third, even blind');
await as(LEE); assert.match(await change(1, 'done'), /not yours/);
// Straight at the table is no way round.
await as(DANA);
assert.match(await fails('update public.launch_tasks set assigned_to_user_id = $2 where id = $1', [T(1), LEE]), /cannot open this record/);
assert.match(await fails("update public.launch_tasks set record_key = 'z' where id = $1", [T(1)]), /does not change/);
await as(LEE);
assert.match(await fails("insert into public.launch_tasks (company_entity_id, task_title, status, assigned_to_user_id, created_by, is_private, record_type, record_key) values ($1, 't', 'open', $2, $3, true, 'bill', $4)", [A, SAM, LEE, BILL]), /You cannot open this record/);
// Given on, stale, taken back, done.
await owner('update public.entity_memberships set role = $1 where user_id = $2', ['admin', LEE]);
await as(SAM);
assert.equal(await change(1, 'give', LEE), '');
assert.equal((await bell(SAM)).length, 0, 'the old notice is over');
assert.equal((await bell(LEE))[0].title, 'Sam Ortiz needs you: Confirm the quantity');
assert.equal((await items(SAM)).length, 0);
await as(DANA);
assert.match(await change(1, 'back', null, 0), /changed since/, 'against what the person looked at');
assert.match(await change(1, 'done'), /Only the person who has it/);
await as(LEE); assert.match(await change(1, 'back'), /Only the person who sent it/);
await as(DANA); assert.equal(await change(1, 'back'), '');
assert.equal((await bell(LEE)).length, 0);
assert.equal((await items(DANA))[0].state, 'back'); assert.equal((await items(LEE)).length, 0);
await as(DANA); assert.equal(await change(1, 'give', SAM), '');
// Away and back: with the same person, but not what was read.
await as(DANA); const read = (await items(DANA))[0].rev;
assert.equal(await change(1, 'give', LEE), ''); assert.equal(await change(1, 'give', SAM), '');
assert.match(await change(1, 'back', null, read), /changed since/, 'who has it is the same, the item is not');
// Task Manager's save, from a drawer opened before it moved: no row.
assert.equal((await rows("update public.launch_tasks set due_date = '2027-02-01', assigned_to_user_id = $2 where id = $1 and handoff_rev = $3 returning id", [T(1), LEE, read])).length, 0);
const placed = await rev(1); await db.query('update public.launch_tasks set sort_order = 7, handoff_rev = 99 where id = $1', [T(1)]);
assert.equal(await rev(1), placed, 'its place in a list is not a change, and nobody sets the count');
// Nobody but the person who has it finishes it, by the item or by the table.
assert.match(await fails("update public.launch_tasks set status = 'done' where id = $1", [T(1)]), /Only the person who has it/);
assert.match(await fails("update public.launch_tasks set status = 'done', assigned_to_user_id = $2 where id = $1", [T(1), DANA]), /Only the person who has it/);
// Either of the two, at the table: it stays theirs alone.
await owner('update public.entity_memberships set role = $1 where user_id = $2', ['member', LEE]);
for (const who of [DANA, SAM]) {
  await as(who);
  assert.match(await fails('update public.launch_tasks set is_private = false where id = $1', [T(1)]), /stays private/);
  assert.match(await fails('update public.launch_tasks set created_by = $2 where id = $1', [T(1), LEE]), /does not change/);
}
await as(DANA);
assert.match(await fails("insert into public.launch_tasks (company_entity_id, task_title, status, assigned_to_user_id, created_by, record_type, record_key) values ($1, 't', 'open', $2, $3, 'bill', $4)", [A, SAM, DANA, BILL]), /stays private/, 'nor made open to all');
await as(LEE); assert.equal((await rows('select 1 from public.launch_tasks')).length, 0, 'a third person still sees nothing');
await clear(); await as(DANA); await change(1, 'give', DANA); await as(DANA); await change(1, 'back');
await as(DANA); assert.equal(await change(1, 'give', SAM), '');
await as(SAM); assert.equal(await change(1, 'done'), '');
assert.equal((await bell(SAM)).length, 0);
got = await bell(DANA);
assert.equal(got.length, 1); assert.equal(got[0].title, 'Sam Ortiz finished: Confirm the quantity');
assert.equal((await items(DANA))[0].state, 'done');
assert.equal((await owner('select 1 from public.launch_tasks')).length, 1, 'one task throughout');
assert.equal((await owner('select workflow_status, assigned_to from public.payment_requests where id = $1', [BILL]))[0].workflow_status, 'new', 'done is not approved');

/* ------------------------------------------------------- bills and orders */
await clear(); await owner('update public.entity_memberships set role = $1 where user_id = $2', ['member', LEE]);
await as(DANA);
assert.match(await fails('select public.beacon_assign_bill($1, null, $2)', [BILL, LEE]), /cannot open this bill/);
assert.equal(await fails('select public.beacon_assign_bill($1, null, $2)', [BILL, SAM]), '');
assert.equal((await bell(SAM))[0].title, 'Dana Reyes gave you Harbor Mill · $18,420.00');
assert.equal((await items(DANA)).filter((x) => x.kind === 'bill' && x.side === 'sent' && x.who === 'Sam Ortiz').length, 1);
await as(DANA); assert.equal(await fails('select public.beacon_assign_bill($1, $2, null)', [BILL, SAM]), '');
assert.equal((await bell(SAM)).length, 0, 'taken off it, the notice is over');
await owner('update public.entity_memberships set role = $1 where user_id = $2', ['admin', SAM]);
await as(DANA); await db.query('update public.po_headers set assigned_to = $2, assigned_by = $3, assigned_at = now() where id = $1', [PO, SAM, DANA]);
got = await bell(SAM);
assert.equal(got[0].title, 'Dana Reyes gave you PO-1187'); assert.equal(got[0].url, '/v2/today.html?canvas=beacon&item=' + PO);
assert.equal((await items(SAM)).filter((x) => x.kind === 'po' && x.side === 'mine').length, 1);

// Off: tasks and bills say what they always said, and nothing new opens.
await owner(`update public.entities set meta = '{}' where id = '${A}'`); await clear();
await as(DANA);
assert.match(await send(2, SAM), /not on in this workspace/); assert.equal((await items(DANA)).length, 0);
await as(DANA); await db.query("insert into public.launch_tasks (company_entity_id, task_title, status, assigned_to_user_id, created_by) values ($1, 'Plain', 'open', $2, $3)", [A, SAM, DANA]);
assert.equal((await bell(SAM))[0].title, 'Task “Plain” was assigned to you');
await as(DANA); await db.query('update public.po_headers set assigned_to = null where id = $1', [PO]); await db.query('update public.po_headers set assigned_to = $2 where id = $1', [PO, SAM]);
assert.equal((await bell(SAM)).length, 1, 'no PO notice while off');
await db.exec('reset role; set role anon;');
for (const f of ['silo_my_items()', "silo_handoff_can_open(null, 'bill', 'x')", "silo_handoff_change(null, 'done', null, null)", 'silo_handoffs_on()']) assert.match(await fails('select * from public.' + f), /permission denied/);
await as(DANA);
for (const f of [`silo_person_can_open('${A}', '${SAM}', 'bill', 'x')`, `silo_company_switch('${A}', 'handoffs')`, `silo_notice_over('${A}', 'launch_tasks', '${T(1)}', 'x', '${SAM}')`]) assert.match(await fails('select public.' + f), /permission denied/);

/* ------------------------------------------- where a tracker of mail got to */
// The real runner over these real functions: 430 made-up emails, three runs.
const { runBuild } = await import('../../supabase/functions/silo-build-run/handler.mjs');
const MAILS = 'cccccccc-0000-4000-8000-000000000009', T0 = 1800000000;
const MSPEC = { sources: [{ id: 'C1', kind: 'app', connection: 'Gmail', connection_id: MAILS, tool: 'search_threads', pages: 4, arguments: { query: '{subject:invoice subject:bill} newer_than:2d -from:me', pageSize: 50 } }],
  blocks: [{ type: 'grid', source: 'C1', key: 'id', rows_path: 'threads', columns: [{ name: 'Subject', type: 'text', field: 'subject' }, { name: 'Status', type: 'choice', options: ['Open', 'Done'], start: 'Open' }] }] };
const MSCHED = { cadence: 'daily', at: '07:00', mode: 'append' };
await owner(`update public.entities set meta = '{"tracker_notices":"on"}' where id = '${A}'`); await clear();
await owner('insert into public.silo_builds (id, company_entity_id, created_by, title, spec, rows, schedule) values ($1, $2, $3, $4, $5, $6, $7)', [MAILS, A, DANA, 'Vendor invoices', MSPEC, '[]', MSCHED]);
const inbox = Array.from({ length: 430 }, (_, i) => ({ id: 'm' + i, at: T0 - 1 - i * 60 }));
const readMail = async ({ args }) => {
  const [, from, to] = /after:(\d+) before:(\d+)/.exec(args.query).map(Number), at = Number(args.pageToken || 0), all = inbox.filter((t) => t.at >= from && t.at < to);
  return { ok: true, structured: { threads: all.slice(at, at + 50).map((t) => ({ id: t.id, subject: 'Invoice ' + t.id })), ...(at + 50 < all.length ? { nextPageToken: String(at + 50) } : {}) } };
};
const answer = async (q, p, pick) => { await as(null); try { return { data: pick((await db.query(q, p)).rows), error: null }; } catch (e) { return { data: null, error: { message: e.message } }; } };
const api = {
  rpc: async (n, a) => n === 'silo_actions_enabled' ? { data: true, error: null } : n === 'silo_build_owner_connections' ? { data: [], error: null }
    : answer(`select public.${n}(${Object.keys(a).map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, Object.values(a).map((v) => (v && typeof v === 'object' ? JSON.stringify(v) : v)), (r) => r[0].r),
  from: (t) => ({ insert: (r) => answer(`insert into public.${t} (${Object.keys(r).join(', ')}) values (${Object.keys(r).map((_, i) => '$' + (i + 1)).join(', ')})`, Object.values(r), () => null), select: (c) => ({ eq: (k, v) => ({ maybeSingle: () => answer(`select ${c} from public.${t} where ${k} = $1`, [v], (r) => r[0] || null) }) }) }),
};
const mailRun = async (day) => { const [b] = await owner('select * from public.silo_builds where id = $1', [MAILS]); return runBuild({ db: api, build: { ...b, owner_live: true }, read: readMail, clock: () => (T0 + day * 86400) * 1000 }); };
const kept = async () => (await owner('select place, company_entity_id from public.silo_build_reading where build_id = $1', [MAILS]))[0];
const held = async () => (await owner('select rows from public.silo_builds where id = $1', [MAILS]))[0].rows.map((r) => r._key);
assert.equal(await mailRun(0), 'partial'); assert.equal((await held()).length, 200);
assert.equal((await kept()).company_entity_id, A); const first = (await kept()).place; assert.equal(first.left.length, 1);
assert.equal(await mailRun(1), 'partial'); assert.equal(await mailRun(2), 'ok');
assert.deepEqual((await held()).sort(), inbox.map((t) => t.id).sort(), 'every one of them, once');
const { mark, ...got2 } = (await kept()).place; assert.ok(mark.ids.length && mark.ids.every((k) => /^m\d+$/.test(k)));
assert.deepEqual(got2, { of: first.of, to: T0 + 2 * 86400, left: [] });
assert.equal((await owner('select count(*)::int as n from public.silo_build_told where build_id = $1', [MAILS]))[0].n, 430, 'each told once');
const notices = async () => (await owner("select count(*)::int as n from public.silo_notifications where kind = 'tracker.found' and source_id = $1", [MAILS]))[0].n;
const toldRuns = await notices();
assert.equal(await mailRun(3), 'ok'); assert.equal(await notices(), toldRuns, 'nothing new, nothing told');
// A save over an edit made meanwhile keeps neither; one that fails keeps neither.
const before = await kept(), put = (v, rs, pl) => `select public.silo_build_store_run_v3('${MAILS}', ${v}, ${rs}, 'ok', 'n', 0, ${pl}) as ok`;
await as(null); assert.equal((await rows(put(1, "'[]'", `'{"of":"x","to":1,"left":[]}'`)))[0].ok, false);
const ver = (await owner('select version from public.silo_builds where id = $1', [MAILS]))[0].version;
await as(null); assert.match(await fails(put(ver, "'[]'", "'[1]'")), /check constraint/); assert.match(await fails(put(ver, 'null', "'{}'")), /stored with its rows/); assert.match(await fails(put(ver, "'[]'", 'null')), /stored with its rows/);
assert.deepEqual(await kept(), before); assert.equal((await held()).length, 430, 'the rows went back with it');
// Nobody but the runner.
for (const who of [DANA, OUT]) { await as(who); assert.match(await fails('select * from public.silo_build_reading'), /permission denied/); assert.match(await fails(put(ver, "'[]'", "'{}'")), /permission denied/); }
await db.exec('reset role;'); assert.match(await fails(put(ver, "'[]'", "'{}'")), /Not the runner/, 'not by its owner role either');
console.log('PASS tracker findings and handoffs database');
