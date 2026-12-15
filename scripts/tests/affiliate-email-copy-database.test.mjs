// scripts/tests/affiliate-email-copy-database.test.mjs
//
// affiliate_email_templates (20261215210000) on real PostgreSQL (PGlite): a
// company's own words for the emails SILO sends affiliates.
//
// The migration runs verbatim, twice (the post-merge rebuild re-runs it). The
// guard sweeps it calls are the LIVE definitions read from production
// 2026-12-15, so the migration's own "both guards landed" check is real here.
//
//   W  who writes: a company-wide row only by a manager not limited to one
//      program; a program row by that program's manager; nobody else
//   R  who reads: managers, their company's rows and the programs they see
//   K  an email an affiliate needs (invite, welcome, payout paid...) can't be
//      turned off; one row per kind per company / program
//   G  anon reads nothing
//
// Mutations (CI runs each and requires the suite to FAIL):
//   AFFILIATE_COPY_MUTATION=scopedcompany  a one-program manager may rewrite every program's email
//   AFFILIATE_COPY_MUTATION=requiredoff    the invite may be turned off
//   AFFILIATE_COPY_MUTATION=twodefaults    a company may hold two company-wide rows for one email
//   AFFILIATE_COPY_MUTATION=anonread       anon may read the rows
//
// Run:  (cd scripts/tests/finance-db && npm install) && node scripts/tests/affiliate-email-copy-database.test.mjs
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.AFFILIATE_COPY_MUTATION || '';
const db = new PGlite();
let passed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (err) { console.error(`FAIL ${name}\n  ${err?.message || err}`); throw err; }
}

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const U = { full: '10000000-0000-0000-0000-000000000001', scoped: '10000000-0000-0000-0000-000000000002', member: '10000000-0000-0000-0000-000000000003', other: '10000000-0000-0000-0000-000000000004' };
const P = { one: '20000000-0000-0000-0000-000000000001', two: '20000000-0000-0000-0000-000000000002', b: '20000000-0000-0000-0000-000000000003' };

await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create table entities(id uuid primary key);
create table profiles(id uuid primary key, active_company_id uuid);
create function active_company_id() returns uuid language sql stable security definer as
  $$ select active_company_id from public.profiles where id = auth.uid() $$;
create function attach_stamp_company_entity_id_triggers() returns void language sql as $$ select $$;
create table affiliate_programs(id uuid primary key, company_entity_id uuid not null, name text);
-- program_id null = every program of the company (the live shape).
create table affiliate_program_managers(user_id uuid, company_entity_id uuid, program_id uuid);
create function can_manage_affiliate_programs() returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from public.affiliate_program_managers g where g.user_id = auth.uid() and g.company_entity_id = public.active_company_id()) $$;
create function affiliate_manager_scoped() returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from public.affiliate_program_managers g where g.user_id = auth.uid() and g.company_entity_id = public.active_company_id() and g.program_id is not null)
     and not exists (select 1 from public.affiliate_program_managers g where g.user_id = auth.uid() and g.company_entity_id = public.active_company_id() and g.program_id is null) $$;
create function affiliate_visible_program(p_program uuid) returns boolean language sql stable security definer set search_path to 'public' as $$
  select not public.affiliate_manager_scoped()
      or exists (select 1 from public.affiliate_program_managers g where g.user_id = auth.uid() and g.company_entity_id = public.active_company_id() and g.program_id = p_program) $$;
create function can_manage_affiliate_program(p_program uuid) returns boolean language sql stable security definer set search_path to 'public' as $$
  select public.can_manage_affiliate_programs() and public.affiliate_visible_program(p_program) $$;
grant execute on all functions in schema public to authenticated;

-- Live definitions (production, 2026-12-15).
create or replace function public.affiliate_program_scope_guard() returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_any boolean;
begin
  if auth.uid() is null or not public.affiliate_manager_scoped() then return null; end if;
  if tg_op = 'INSERT' then
    select true into v_any from new_rows where not public.affiliate_visible_program(program_id) limit 1;
  elsif tg_op = 'UPDATE' then
    select true into v_any from new_rows where not public.affiliate_visible_program(program_id) limit 1;
    if v_any is null then select true into v_any from old_rows where not public.affiliate_visible_program(program_id) limit 1; end if;
  else
    select true into v_any from old_rows where not public.affiliate_visible_program(program_id) limit 1;
  end if;
  if v_any then raise exception 'affiliate_program_scope: % on %.% touches a program this user was not given', tg_op, tg_table_schema, tg_table_name using errcode = '42501'; end if;
  return null;
end $$;
create or replace function public.attach_affiliate_program_scope_triggers() returns void language plpgsql as $$
declare r record;
begin
  for r in select c.relname as tbl from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and (c.relname = 'affiliates' or c.relname like 'affiliate\\_%')
       and c.relname not in ('affiliate_customer_scans', 'affiliate_customer_social')
       and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'program_id' and not a.attisdropped)
       and c.relname <> 'affiliate_program_managers'
     order by 1
  loop
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || r.tbl)::regclass and tgname = r.tbl || '_program_scope_ins') then
      execute format($q$create trigger %I after insert on public.%I referencing new table as new_rows for each statement execute function public.affiliate_program_scope_guard()$q$, r.tbl || '_program_scope_ins', r.tbl);
    end if;
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || r.tbl)::regclass and tgname = r.tbl || '_program_scope_upd') then
      execute format($q$create trigger %I after update on public.%I referencing old table as old_rows new table as new_rows for each statement execute function public.affiliate_program_scope_guard()$q$, r.tbl || '_program_scope_upd', r.tbl);
    end if;
    if not exists (select 1 from pg_trigger where tgrelid = ('public.' || r.tbl)::regclass and tgname = r.tbl || '_program_scope_del') then
      execute format($q$create trigger %I after delete on public.%I referencing old table as old_rows for each statement execute function public.affiliate_program_scope_guard()$q$, r.tbl || '_program_scope_del', r.tbl);
    end if;
  end loop;
end $$;
create or replace function public.attach_affiliate_same_company_twins() returns void language plpgsql as $$
declare r record; v_uq text; v_fk text; v_act text;
begin
  for r in
    select c.conrelid, c.confrelid, cl.relname as child, pl.relname as parent, ca.attname as col, c.confdeltype
      from pg_constraint c join pg_class cl on cl.oid = c.conrelid join pg_namespace n on n.oid = cl.relnamespace
      join pg_class pl on pl.oid = c.confrelid
      join pg_attribute ca on ca.attrelid = c.conrelid and ca.attnum = c.conkey[1]
      join pg_attribute pa on pa.attrelid = c.confrelid and pa.attnum = c.confkey[1]
     where c.contype = 'f' and n.nspname = 'public' and array_length(c.conkey, 1) = 1 and pa.attname = 'id'
       and (cl.relname = 'affiliates' or cl.relname like 'affiliate\\_%') and (pl.relname = 'affiliates' or pl.relname like 'affiliate\\_%')
       and exists (select 1 from pg_attribute a where a.attrelid = c.conrelid and a.attname = 'company_entity_id' and not a.attisdropped)
       and exists (select 1 from pg_attribute a where a.attrelid = c.confrelid and a.attname = 'company_entity_id' and not a.attisdropped)
     order by 3, 5
  loop
    v_uq := left(r.parent, 48) || '_id_company_key';
    if not exists (select 1 from pg_constraint where conrelid = r.confrelid and conname = v_uq) then
      execute format('alter table public.%I add constraint %I unique (id, company_entity_id)', r.parent, v_uq);
    end if;
    v_act := case r.confdeltype when 'n' then format(' on delete set null (%I)', r.col) when 'd' then format(' on delete set default (%I)', r.col)
               when 'c' then ' on delete cascade' when 'r' then ' on delete restrict' else '' end;
    v_fk := left(r.child, 30) || '_' || left(r.col, 20) || '_same_co';
    if not exists (select 1 from pg_constraint where conrelid = r.conrelid and conname = v_fk) then
      execute format('alter table public.%I add constraint %I foreign key (%I, company_entity_id) references public.%I (id, company_entity_id)%s', r.child, v_fk, r.col, r.parent, v_act);
    end if;
  end loop;
end $$;
`);

let sql = await readFile(new URL('../../supabase/migrations/20261215210000_affiliate_email_copy.sql', import.meta.url), 'utf8');
const MUTS = {
  scopedcompany: ['then public.can_manage_affiliate_programs() and not public.affiliate_manager_scoped()', 'then public.can_manage_affiliate_programs()'],
  requiredoff: ["  constraint affiliate_email_templates_required_on check (enabled or kind not in (\n    'signup_invite',", "  constraint affiliate_email_templates_required_on check (enabled or kind not in (\n    'nothing',"],
  twodefaults: ['unique nulls not distinct (company_entity_id, program_id, kind)', 'unique (company_entity_id, program_id, kind)'],
  anonread: ['revoke all on public.affiliate_email_templates from anon;\n', 'grant select on public.affiliate_email_templates to anon;\ncreate policy anon_all on public.affiliate_email_templates for select to anon using (true);\n'],
};
if (MUT) {
  const m = MUTS[MUT];
  if (!m) { console.error(`unknown mutation ${MUT}`); process.exit(2); }
  if (!sql.includes(m[0])) { console.error(`mutation ${MUT}: pattern missing -- stale, not caught`); process.exit(2); }
  sql = sql.split(m[0]).join(m[1]);
}
// Production's affiliate_program_managers has a program_id too; the sweep is
// told to leave this fixture's copy alone (above), so the twins sweep only
// sees the new table.
await db.exec(sql);
await db.exec(sql.replace(/drop policy if exists anon_all[^\n]*\n/, '').replace('create policy anon_all', 'drop policy if exists anon_all on public.affiliate_email_templates;\ncreate policy anon_all'));

await db.exec(`
insert into entities values ('${A}'), ('${B}');
insert into profiles values ('${U.full}', '${A}'), ('${U.scoped}', '${A}'), ('${U.member}', '${A}'), ('${U.other}', '${B}');
insert into affiliate_programs values ('${P.one}', '${A}', 'One'), ('${P.two}', '${A}', 'Two'), ('${P.b}', '${B}', 'Theirs');
insert into affiliate_program_managers values ('${U.full}', '${A}', null), ('${U.scoped}', '${A}', '${P.one}'), ('${U.other}', '${B}', null);
`);

async function as(uid, fn, role = 'authenticated') {
  await db.exec(`set test.uid = '${uid || ''}'`);
  await db.exec(`set role ${role}`);
  try { return await fn(); } finally { await db.exec('reset role'); await db.exec(`set test.uid = ''`); }
}
async function fails(promise, re) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  assert.ok(err, `expected a refusal matching ${re}`);
  if (re) assert.match(String(err.message), re);
}
const ins = (program, kind, extra = '') => `insert into affiliate_email_templates(company_entity_id, program_id, kind, subject${extra ? ', enabled' : ''})
  values ('${A}', ${program ? `'${program}'` : 'null'}, '${kind}', 'Hi {name}'${extra ? `, ${extra}` : ''})`;
const rows = async () => (await db.query('select program_id, kind from affiliate_email_templates order by kind, program_id nulls first')).rows;

await check('W: a manager of every program writes the company-wide email and a program\'s', async () => {
  await as(U.full, async () => {
    await db.exec(ins(null, 'signup_invite'));
    await db.exec(ins(P.two, 'signup_invite'));
  });
  assert.equal((await rows()).length, 2);
});

await check('W: a manager limited to one program writes only that program\'s email', async () => {
  await as(U.scoped, async () => {
    // The policy refuses it, before the scope trigger (the second wall) is reached.
    await fails(db.exec(ins(null, 'earnings')), /row-level security/);
    await fails(db.exec(ins(P.two, 'earnings')), /row-level security|affiliate_program_scope/);
    await db.exec(ins(P.one, 'earnings'));
  });
  assert.ok((await rows()).some((r) => r.program_id === P.one && r.kind === 'earnings'));
});

await check('W: a member who manages nothing writes nothing; another workspace cannot write here', async () => {
  await as(U.member, () => fails(db.exec(ins(P.one, 'code_paused')), /row-level security/));
  await as(U.other, () => fails(db.exec(ins(null, 'code_paused')), /row-level security/));
});

await check('R: managers read their company\'s rows and the programs they see; nobody else reads any', async () => {
  const seen = async (u) => as(u, async () => (await db.query('select program_id from affiliate_email_templates')).rows.map((r) => r.program_id));
  assert.equal((await seen(U.full)).length, 3);
  assert.deepEqual((await seen(U.scoped)).sort(), [null, P.one].sort(), 'company row + their program, not program Two');
  assert.deepEqual(await seen(U.member), []);
  assert.deepEqual(await seen(U.other), []);
});

await check('K: an email the affiliate needs cannot be turned off; an optional one can', async () => {
  await as(U.full, async () => {
    for (const k of ['signup_invite', 'signup_reminder', 'application_approved', 'signup_confirmation', 'portal_link', 'payout_status']) {
      await fails(db.exec(`update affiliate_email_templates set enabled = false where kind = '${k}'; ${ins(P.one, k, 'false')}`), /required_on|check constraint/);
    }
    await db.exec(`insert into affiliate_email_templates(company_entity_id, kind, enabled) values ('${A}', 'earnings', false)`);
  });
});

await check('K: one company-wide row and one per program for each email', async () => {
  await as(U.full, async () => {
    await fails(db.exec(ins(null, 'signup_invite')), /duplicate key|unique/);
    await fails(db.exec(ins(P.two, 'signup_invite')), /duplicate key|unique/);
    await fails(db.exec(ins(null, 'not_an_email')), /kind|check constraint/);
  });
});

await check('K: a row may not name another workspace\'s program', async () => {
  await fails(db.exec(`insert into affiliate_email_templates(company_entity_id, program_id, kind) values ('${A}', '${P.b}', 'earnings')`), /foreign key|same_co/);
});

await check('G: anon reads nothing', async () => {
  const r = await as(null, async () => {
    try { return (await db.query('select count(*)::int n from affiliate_email_templates')).rows[0].n; } catch { return 0; }
  }, 'anon');
  assert.equal(r, 0);
});

console.log(`\naffiliate-email-copy-database: ${passed} passed`);
