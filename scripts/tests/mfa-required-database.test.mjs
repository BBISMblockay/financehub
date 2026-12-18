// 20261215010000_mfa_required_per_workspace.sql against real PostgreSQL
// (PGlite), applied ON TOP of 20261014000000, both read from disk. Proves:
//   - both apply, in order, twice
//   - a member with no factor passes while the flag is off (every other tenant),
//     passes while the deadline is in the future, and is refused with
//     mfa_enrollment_required once it has passed
//   - an ENROLLED user past the deadline gets the OLDER code (mfa_required):
//     the code step, not the enrol screen
//   - a membership with no mfa_due_at is never overdue
//   - the three allowlisted RPC paths answer while the session is blocked, and
//     nothing else does
//   - storage.objects refuses the same blocked session
//   - the requirement is per ACTIVE workspace: switching to a lax one passes
//   - turning the flag on dates every current member in the same call, someone
//     who JOINS later gets their own deadline, and an off -> on transition
//     re-dates a deadline that ran out while it was off (but a live countdown
//     is left alone)
//   - the writes are owner_admin-only, and the status RPCs take no arguments
//   - the verify fragment reads MISSING / ok / CRITICAL correctly
//
// Stand-ins: auth.uid()/auth.jwt() as PostgREST sets them, request.path as
// PostgREST sets it before the hook, and the auth.mfa_factors columns read.
// PostgREST itself is not run.
//
// Mutations: MFA_REQ_MUTATION=no-overdue-check | no-allowlist | nulldue-blocks
//   | no-join-stamp | reenable-keeps-spent | raw-grace-cast
//   | any-company | not-admin | storage-open | public-only-revoke
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.MFA_REQ_MUTATION || '';
const db = new PGlite();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAILED: ${name}\n`, e); process.exit(1); }
}

const base = await readFile(new URL('../../supabase/migrations/20261014000000_mfa_enforcement.sql', import.meta.url), 'utf8');
let sql = await readFile(new URL('../../supabase/migrations/20261215010000_mfa_required_per_workspace.sql', import.meta.url), 'utf8');
// 20261218234000 closes the anon EXECUTE that 20261215010000's revoke missed.
let anonRevoke = await readFile(new URL('../../supabase/migrations/20261218234000_mfa_status_rpcs_revoke_anon.sql', import.meta.url), 'utf8');

if (MUT === 'no-overdue-check') sql = sql.replace(/  if public\.mfa_enrollment_overdue\(\) then[\s\S]*?\n  end if;\n/, '');
if (MUT === 'no-allowlist') sql = sql.replace(/  if v_path in \('\/rpc\/mfa_requirement_status',[\s\S]*?\n  end if;\n/, '');
if (MUT === 'nulldue-blocks') sql = sql.replace('and em.mfa_due_at is not null\n              and em.mfa_due_at <= now()', 'and coalesce(em.mfa_due_at, now()) <= now()');
if (MUT === 'any-company') sql = sql.replace('               on em.user_id = p.id and em.entity_id = p.active_company_id\n', '               on em.user_id = p.id\n');
if (MUT === 'not-admin') sql = sql.replace(/  if not public\.is_owner_admin_of_company\(v_entity\) then\n    raise exception 'only an owner or admin of this workspace can change two-step sign-in'\n      using errcode = '42501';\n  end if;\n/, '');
if (MUT === 'raw-grace-cast') sql = sql.replace("          and e.meta ->> 'mfa_grace_days' ~ '^[0-9]{1,4}$'", '');
if (MUT === 'no-join-stamp') sql = sql.replace(/drop trigger if exists entity_memberships_stamp_mfa_due_at[\s\S]*?execute function public\.stamp_membership_mfa_due_at\(\);\n/, '');
if (MUT === 'reenable-keeps-spent') sql = sql.replace("            or (not v_was_on and em.mfa_due_at <= now()));", '            );');
if (MUT === 'public-only-revoke') anonRevoke = anonRevoke.replaceAll('from public, anon;', 'from public;');
if (MUT === 'storage-open') sql = sql.replace(/using \(\(select public\.mfa_session_satisfied\(\)\) and not \(select public\.mfa_enrollment_overdue\(\)\)\)\n  with check[\s\S]*?;/, 'using (true) with check (true);');

const verifyFragment = await readFile(new URL('../../supabase/verify_v2_schema.d/mfa_required_per_workspace.sql', import.meta.url), 'utf8');
const verify = async () => (await q(verifyFragment))[0].mfa_required_per_workspace;

const STRICT = '10000000-0000-0000-0000-000000000001'; // workspace that requires it
const LAX = '10000000-0000-0000-0000-000000000002';    // workspace that does not
const OWNER = '00000000-0000-0000-0000-0000000000f1';  // owner_admin of STRICT
const PLAIN = '00000000-0000-0000-0000-0000000000a1';  // member, no factor
const BOTH = '00000000-0000-0000-0000-0000000000a2';   // member of both, no factor
const ENROLLED = '00000000-0000-0000-0000-0000000000e1'; // verified factor

await db.exec(`
  create role anon; create role authenticated; create role service_role; create role authenticator;
  create schema auth; create schema storage;
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim', true), ''),
                    nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
  create function auth.uid() returns uuid language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on all functions in schema auth to anon, authenticated, service_role;
  create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null,
    status text not null, factor_type text not null default 'totp');
  insert into auth.mfa_factors (user_id, status) values ('${ENROLLED}', 'verified');

  create table public.entities (id uuid primary key, title text, meta jsonb default '{}'::jsonb);
  create table public.profiles (id uuid primary key, name text, email text, role text default 'admin',
    is_active boolean default true, active_company_id uuid);
  create table public.entity_memberships (id uuid primary key default gen_random_uuid(),
    entity_id uuid not null, user_id uuid not null, role text not null default 'member');
  insert into public.entities (id, title) values ('${STRICT}', 'Strict Co'), ('${LAX}', 'Lax Co');
  insert into public.profiles (id, name, email, active_company_id) values
    ('${OWNER}', 'Owner', 'owner@example.com', '${STRICT}'),
    ('${PLAIN}', 'Plain', 'plain@example.com', '${STRICT}'),
    ('${BOTH}', 'Both', 'both@example.com', '${STRICT}'),
    ('${ENROLLED}', 'Enrolled', 'enrolled@example.com', '${STRICT}');
  insert into public.entity_memberships (entity_id, user_id, role) values
    ('${STRICT}', '${OWNER}', 'owner_admin'),
    ('${STRICT}', '${PLAIN}', 'member'),
    ('${STRICT}', '${BOTH}', 'member'),
    ('${LAX}', '${BOTH}', 'member'),
    ('${STRICT}', '${ENROLLED}', 'member');
  grant usage on schema public to anon, authenticated, service_role;
  grant select, update on public.profiles to authenticated;
  grant select on public.entities to authenticated;
  grant select on public.entity_memberships to authenticated;

  create function public.active_company_id() returns uuid language sql stable security definer
    set search_path = '' as $$ select p.active_company_id from public.profiles p where p.id = (select auth.uid()) $$;
  create function public.is_owner_admin_of_company(p_entity_id uuid) returns boolean
    language sql stable security definer set search_path = '' as $$
      select exists (select 1 from public.entity_memberships em
                      where em.user_id = (select auth.uid()) and em.entity_id = p_entity_id
                        and em.role = 'owner_admin') $$;
  create function public.set_active_company(p_entity_id uuid) returns void
    language sql security definer set search_path = '' as $$
      update public.profiles set active_company_id = p_entity_id where id = (select auth.uid()) $$;
  grant execute on function public.active_company_id(), public.is_owner_admin_of_company(uuid),
    public.set_active_company(uuid) to authenticated;

  create table public.silo_notifications (id uuid primary key default gen_random_uuid(),
    company_entity_id uuid, kind text, source_table text, source_id uuid, title text, url text,
    severity text, target_user_id uuid, department text, actor_user_id uuid, event_key text,
    created_at timestamptz default now(), unique (event_key));
  create function public.silo_notify(p_company uuid, p_kind text, p_title text, p_url text default null,
    p_source_table text default null, p_source_id uuid default null, p_target_user uuid default null,
    p_severity text default 'info', p_actor uuid default null, p_event_key text default null)
    returns uuid language plpgsql security definer set search_path = public, pg_temp as $fn$
    declare v_id uuid; begin
      insert into public.silo_notifications (company_entity_id, kind, title, url, source_table,
        source_id, target_user_id, severity, actor_user_id, event_key)
      values (p_company, p_kind, p_title, p_url, p_source_table, p_source_id, p_target_user,
        p_severity, coalesce(p_actor, auth.uid()), p_event_key)
      on conflict do nothing returning id into v_id;
      return v_id; end; $fn$;

  create table storage.objects (id bigserial primary key, bucket_id text, name text, owner uuid);
  alter table storage.objects enable row level security;
  create policy objects_member_all on storage.objects for all to authenticated using (true) with check (true);
  grant usage on schema storage to authenticated;
  grant select, insert on storage.objects to authenticated;
  grant usage, select on sequence storage.objects_id_seq to authenticated;
  insert into storage.objects (bucket_id, name) values ('receipts', 'a.pdf');
`);

/** Run fn as PostgREST would: claims, request path, role. */
async function as(claims, fn, path = '/rest/v1/tasks') {
  await db.exec(`select set_config('request.jwt.claims', '${JSON.stringify(claims)}', false)`);
  await db.exec(`select set_config('request.path', '${path}', false)`);
  await db.exec(`set role ${claims.role || 'anon'}`);
  try { return await fn(); } finally { await db.exec('reset role'); }
}
const hook = () => db.query('select public.silo_check_request()');
const session = (sub, aal = 'aal1') => ({ role: 'authenticated', sub, aal });
const refusal = async (claims, path) => {
  const err = await as(claims, () => hook().then(() => null, (e) => e), path);
  return err ? JSON.parse(err.message).code : null;
};
const requireOn = async (days = 14) => {
  await as(session(OWNER), () => db.query('select public.set_workspace_mfa_requirement(true, $1)', [days]), '/rpc/set_workspace_mfa_requirement');
};

await test('the fragment reads MISSING before it applies', async () => {
  await db.exec(base);
  assert.match(await verify(), /^MISSING/);
});

await test('applies on top of 20261014000000, and applies again', async () => {
  await db.exec(sql);
  await db.exec(sql);
});

await test('with the flag off, a member with no factor passes (every other tenant)', async () => {
  assert.equal(await refusal(session(PLAIN)), null);
  assert.equal((await q('select public.mfa_required_for_company($1) as v', [STRICT]))[0].v, false);
});

await test('turning it on dates every current member in the same call', async () => {
  await requireOn(14);
  const rows = await q('select user_id, mfa_due_at from public.entity_memberships where entity_id = $1', [STRICT]);
  assert.equal(rows.length, 4);
  assert.ok(rows.every((r) => r.mfa_due_at instanceof Date || typeof r.mfa_due_at === 'string'),
    'no member is required without a deadline');
  const lax = await q('select mfa_due_at from public.entity_memberships where entity_id = $1', [LAX]);
  assert.equal(lax[0].mfa_due_at, null, 'the other workspace is untouched');
});

await test('a deadline in the future passes, and the status RPC counts the days', async () => {
  assert.equal(await refusal(session(PLAIN)), null);
  const [{ s }] = await as(session(PLAIN), () => q('select public.mfa_requirement_status() as s'), '/rpc/mfa_requirement_status');
  assert.equal(s.required, true);
  assert.equal(s.has_factor, false);
  assert.equal(s.overdue, false);
  assert.equal(s.workspace, 'Strict Co');
  assert.ok(s.days_left >= 13 && s.days_left <= 14, `days_left ${s.days_left}`);
});

await test('past the deadline, a member who never enrolled is refused: mfa_enrollment_required', async () => {
  await db.exec(`update public.entity_memberships set mfa_due_at = now() - interval '1 day' where entity_id = '${STRICT}'`);
  assert.equal(await refusal(session(PLAIN)), 'mfa_enrollment_required');
  const err = await as(session(PLAIN), () => hook().then(() => null, (e) => e));
  assert.equal(err.code, 'PGRST');
  const detail = JSON.parse(err.detail);
  assert.equal(detail.status, 403);
  assert.ok(detail.headers && typeof detail.headers === 'object', 'detail.headers is required or PostgREST answers 500');
});

await test('an ENROLLED user past the deadline gets the code step, not the enrol screen', async () => {
  assert.equal(await refusal(session(ENROLLED, 'aal1')), 'mfa_required');
  assert.equal(await refusal(session(ENROLLED, 'aal2')), null);
});

await test('a membership with no deadline is never overdue', async () => {
  await db.exec(`update public.entity_memberships set mfa_due_at = null where user_id = '${PLAIN}'`);
  assert.equal(await refusal(session(PLAIN)), null);
  await db.exec(`update public.entity_memberships set mfa_due_at = now() - interval '1 day' where user_id = '${PLAIN}' and entity_id = '${STRICT}'`);
});

await test('a blocked session can still read its deadline, list workspaces and switch', async () => {
  // The hook itself must pass on each allowlisted path: without this the
  // person is stuck on a dead page with no way to enrol or switch away.
  for (const path of ['/rpc/mfa_requirement_status', '/rpc/mfa_switchable_companies', '/rpc/set_active_company']) {
    assert.equal(await refusal(session(PLAIN), path), null, `${path} must stay reachable while blocked`);
  }
  const [{ s }] = await as(session(PLAIN), () => q('select public.mfa_requirement_status() as s'), '/rpc/mfa_requirement_status');
  assert.equal(s.overdue, true);
  const rows = await as(session(PLAIN), () => q('select * from public.mfa_switchable_companies()'), '/rpc/mfa_switchable_companies');
  assert.equal(rows.length, 1);
  await as(session(BOTH), () => db.query('select public.set_active_company($1)', [LAX]), '/rpc/set_active_company');
  // ...and nothing else is allowlisted.
  assert.equal(await refusal(session(PLAIN), '/rpc/anything_else'), 'mfa_enrollment_required');
  assert.equal(await refusal(session(PLAIN), '/rest/v1/profiles'), 'mfa_enrollment_required');
});

await test('the requirement belongs to the WORKSPACE: the same person passes in a lax one', async () => {
  assert.equal(await refusal(session(BOTH)), null, 'now active in Lax Co');
  // And it is judged on the ACTIVE workspace's own row, not on any overdue row
  // the person holds elsewhere: Lax Co now requires it too, with time to spare,
  // while this person is already past Strict Co's deadline.
  await db.exec(`update public.entities set meta = meta || '{"mfa_required":"on"}'::jsonb where id = '${LAX}'`);
  await db.exec(`update public.entity_memberships set mfa_due_at = now() + interval '10 days'
                  where entity_id = '${LAX}' and user_id = '${BOTH}'`);
  assert.equal(await refusal(session(BOTH)), null, 'Lax Co deadline has not passed');
  const [{ s }] = await as(session(BOTH), () => q('select public.mfa_requirement_status() as s'), '/rpc/mfa_requirement_status');
  assert.equal(s.workspace, 'Lax Co');
  assert.equal(s.overdue, false);
  await as(session(BOTH), () => db.query('select public.set_active_company($1)', [STRICT]), '/rpc/set_active_company');
  assert.equal(await refusal(session(BOTH)), 'mfa_enrollment_required', 'back in Strict Co');
});

await test('storage refuses the blocked session and nobody else', async () => {
  assert.equal((await as(session(PLAIN), () => q('select id from storage.objects'))).length, 0);
  const err = await as(session(PLAIN),
    () => db.query(`insert into storage.objects (bucket_id, name) values ('receipts', 'x.pdf')`).then(() => null, (e) => e));
  assert.ok(err && /row-level security/i.test(err.message), 'write refused');
  assert.equal((await as(session(ENROLLED, 'aal2'), () => q('select id from storage.objects'))).length, 1);
});

await test('anon and the service role are never touched', async () => {
  assert.equal(await refusal({ role: 'anon' }), null);
  assert.equal(await refusal({ role: 'service_role' }), null);
});

await test('only an owner_admin of this workspace can require it or move a deadline', async () => {
  const e1 = await as(session(PLAIN), () => db.query('select public.set_workspace_mfa_requirement(false)').then(() => null, (e) => e), '/rpc/set_workspace_mfa_requirement');
  assert.ok(e1 && /owner or admin/.test(e1.message), 'a member cannot change the requirement');
  const e2 = await as(session(PLAIN), () => db.query('select public.extend_member_mfa_deadline($1, 7)', [PLAIN]).then(() => null, (e) => e), '/rpc/extend_member_mfa_deadline');
  assert.ok(e2 && /owner or admin/.test(e2.message), 'a member cannot move a deadline');
  const due = await as(session(OWNER), () => q('select public.extend_member_mfa_deadline($1, 7) as d', [PLAIN]), '/rpc/extend_member_mfa_deadline');
  assert.ok(due[0].d, 'the owner can');
  assert.equal(await refusal(session(PLAIN)), null, 'and the extension lets that member back in');
  const e3 = await as(session(OWNER), () => db.query('select public.extend_member_mfa_deadline($1, 7)', [ENROLLED.replace(/.$/, '9')]).then(() => null, (e) => e), '/rpc/extend_member_mfa_deadline');
  assert.ok(e3 && /not a member/.test(e3.message), 'a stranger cannot be given a deadline here');
});

await test('Remind the N bells every member without a factor, once a day, owner_admin only', async () => {
  const e = await as(session(PLAIN), () => db.query('select public.remind_workspace_two_step()').then(() => null, (x) => x), '/rpc/remind_workspace_two_step');
  assert.ok(e && /owner or admin/.test(e.message), 'a member cannot send it');
  const [{ n }] = await as(session(OWNER), () => q('select public.remind_workspace_two_step() as n'), '/rpc/remind_workspace_two_step');
  assert.equal(n, 3, 'owner, plain and both have no factor; the enrolled member is left alone');
  const [{ again }] = await as(session(OWNER), () => q('select public.remind_workspace_two_step() as again'), '/rpc/remind_workspace_two_step');
  assert.equal(again, 0, 'pressing it twice in one day adds nothing');
  const rows = await q(`select target_user_id, url from public.silo_notifications where kind = 'two_step_required'`);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.url === '/v2/two-step.html'));
  assert.ok(!rows.some((r) => r.target_user_id === ENROLLED), 'nobody with a factor is nagged');
});

await test('an extension is bounded: 1 to 30 days', async () => {
  const far = await as(session(OWNER), () => q('select public.extend_member_mfa_deadline($1, 9000) as d', [PLAIN]), '/rpc/extend_member_mfa_deadline');
  const days = (new Date(far[0].d) - Date.now()) / 86400000;
  assert.ok(days <= 30.1, `capped at 30 days, got ${days}`);
});

await test('the status RPCs take no arguments, and anon cannot write the requirement', async () => {
  for (const fn of ['public.mfa_requirement_status()', 'public.mfa_switchable_companies()']) {
    const [{ args }] = await q('select pg_get_function_identity_arguments($1::regprocedure) as args', [fn]);
    assert.equal(args, '', `${fn} must read the caller's own rows only`);
  }
  for (const fn of ['public.set_workspace_mfa_requirement(boolean, integer)', 'public.extend_member_mfa_deadline(uuid, integer)']) {
    assert.equal((await q(`select has_function_privilege('anon', $1, 'execute') as v`, [fn]))[0].v, false, fn);
  }
});

// PGlite has none of Supabase's ALTER DEFAULT PRIVILEGES, so a function created
// here is NOT anon-executable to begin with and a revoke naming only PUBLIC
// would pass this on its own. The grant is handed to anon first, exactly as the
// platform's default does, so what is being proved is that the revoke NAMES
// anon -- which is the whole of 20261218234000 and was the whole of
// 20261212004500 before it.
await test('anon holds EXECUTE on no two-step RPC, even when the default handed it over', async () => {
  const STATUS = ['public.mfa_requirement_status()', 'public.mfa_switchable_companies()'];
  const WRITES = ['public.set_workspace_mfa_requirement(boolean, integer)', 'public.extend_member_mfa_deadline(uuid, integer)'];
  for (const fn of STATUS) await db.exec(`grant execute on function ${fn} to anon`);
  for (const fn of STATUS) {
    assert.equal((await q(`select has_function_privilege('anon', $1, 'execute') as v`, [fn]))[0].v, true,
      `${fn}: the stand-in for the platform default did not take`);
  }
  await db.exec(anonRevoke);
  await db.exec(anonRevoke); // idempotent
  for (const fn of STATUS) {
    assert.equal((await q(`select has_function_privilege('anon', $1, 'execute') as v`, [fn]))[0].v, false,
      `${fn} is still executable by anon -- a SECURITY DEFINER function's only boundary is this grant`);
    assert.equal((await q(`select has_function_privilege('authenticated', $1, 'execute') as v`, [fn]))[0].v, true,
      `${fn} must stay callable by the browser -- v2/two-step.html calls both`);
    assert.equal((await q(`select has_function_privilege('service_role', $1, 'execute') as v`, [fn]))[0].v, true, fn);
  }
  // The writes were never anon-executable and this migration does not name
  // them; a revoke that reached them would be scope it does not have.
  for (const fn of WRITES) {
    assert.equal((await q(`select has_function_privilege('anon', $1, 'execute') as v`, [fn]))[0].v, false, fn);
  }
});

await test('someone who JOINS a requiring workspace is given their own deadline', async () => {
  await requireOn(14);
  const JOINER = '00000000-0000-0000-0000-0000000000a9';
  await db.exec(`insert into public.profiles (id, name, email, active_company_id)
                 values ('${JOINER}', 'Joiner', 'joiner@example.com', '${STRICT}');
                 insert into public.entity_memberships (entity_id, user_id, role)
                 values ('${STRICT}', '${JOINER}', 'member');`);
  const due = (await q(`select mfa_due_at from public.entity_memberships
                         where user_id = '${JOINER}'`))[0].mfa_due_at;
  assert.ok(due, 'a NULL deadline would read as not due for ever');
  const days = (Number(new Date(due)) - Date.now()) / 86400000;
  assert.ok(days > 13 && days <= 14.1, `the workspace's own grace, from today, not ${days}`);

  // And a workspace that requires nothing still leaves the column alone.
  const OPEN_CO = '10000000-0000-0000-0000-000000000009';
  await db.exec(`insert into public.entities (id, title) values ('${OPEN_CO}', 'Open Co');
                 insert into public.entity_memberships (entity_id, user_id, role)
                 values ('${OPEN_CO}', '${JOINER}', 'member');`);
  assert.equal((await q(`select mfa_due_at from public.entity_memberships
                          where user_id = '${JOINER}' and entity_id = '${OPEN_CO}'`))[0].mfa_due_at, null);
});

await test('a grace value a person typed wrongly cannot make joining fail', async () => {
  const BAD_CO = '10000000-0000-0000-0000-000000000008';
  const JOINER2 = '00000000-0000-0000-0000-0000000000aa';
  await db.exec(`insert into public.entities (id, title, meta)
                 values ('${BAD_CO}', 'Typo Co', '{"mfa_required":"on","mfa_grace_days":"fourteen"}'::jsonb);
                 insert into public.profiles (id, name, email, active_company_id)
                 values ('${JOINER2}', 'Joiner2', 'j2@example.com', '${BAD_CO}');
                 insert into public.entity_memberships (entity_id, user_id, role)
                 values ('${BAD_CO}', '${JOINER2}', 'member');`);
  const due = (await q(`select mfa_due_at from public.entity_memberships
                         where user_id = '${JOINER2}'`))[0].mfa_due_at;
  const days = (Number(new Date(due)) - Date.now()) / 86400000;
  assert.ok(days > 13 && days <= 14.1,
    'the default grace is used, and the insert is not aborted by a failed cast');
});

await test('turning it off and on again is a NEW fortnight, not an instant refusal', async () => {
  // A deadline that ran out while the requirement was off.
  await db.exec(`update public.entity_memberships set mfa_due_at = now() - interval '5 days'
                  where entity_id = '${STRICT}';`);
  await as(session(OWNER), () => db.query('select public.set_workspace_mfa_requirement(false)'),
    '/rpc/set_workspace_mfa_requirement');
  await requireOn(14);

  const spent = await q(`select count(*)::int n from public.entity_memberships
                          where entity_id = '${STRICT}' and mfa_due_at <= now()`);
  assert.equal(spent[0].n, 0,
    'nobody is refused on the press that says they have fourteen days');
  assert.equal(await refusal(session(PLAIN)), null);
});

await test('but pressing on while it is already on does not hand out another fortnight', async () => {
  await db.exec(`update public.entity_memberships set mfa_due_at = now() + interval '2 days'
                  where entity_id = '${STRICT}';`);
  await requireOn(14);
  const left = (await q(`select min(mfa_due_at) m from public.entity_memberships
                          where entity_id = '${STRICT}'`))[0].m;
  const days = (Number(new Date(left)) - Date.now()) / 86400000;
  assert.ok(days < 3, `a live countdown stays live, not reset to ${days} days`);
});

await test('verify: ok applied; CRITICAL when the hook, the allowlist or storage loses it', async () => {
  assert.equal(await verify(), 'ok');
  await db.exec(`create or replace function public.silo_check_request() returns void language plpgsql
    stable security definer set search_path = '' as $f$ begin return; end; $f$;`);
  assert.match(await verify(), /CRITICAL: the Data API hook no longer refuses a member who never enrolled/);
  await db.exec(sql);
  assert.equal(await verify(), 'ok');
  await db.exec('drop policy mfa_session_required on storage.objects');
  await db.exec(`create policy mfa_session_required on storage.objects as restrictive for all to authenticated
    using ((select public.mfa_session_satisfied())) with check ((select public.mfa_session_satisfied()))`);
  assert.match(await verify(), /CRITICAL: storage\.objects does not refuse a member who never enrolled/);
  await db.exec(sql);
  assert.equal(await verify(), 'ok');
  await db.exec(`alter table public.entity_memberships drop column mfa_due_at cascade`);
  assert.match(await verify(), /MISSING: entity_memberships\.mfa_due_at/);
  await db.exec(sql);
  assert.equal(await verify(), 'ok');
});

console.log(`# pass ${passed}`);
