// scripts/tests/policy-browser-reachable.test.mjs
//
// The verify_v2_schema.sql check "RLS policies name only functions the browser
// may execute", run against a real PostgreSQL (PGlite) that has the fault in
// it, because a check is only worth what it catches.
//
// WHY. A policy is evaluated AS THE CALLER. A function it names that the
// caller may not EXECUTE does not make the policy invalid -- it makes every
// request from every person the policy was written for fail at run time with
// "permission denied for function", while the policy itself reads perfectly.
// A test that runs as the database owner can never see it. That is how the
// three po_vendor_emails queue policies reached production on 2026-12-01
// calling silo_api_may_set_po_status(uuid,uuid,uuid), with the result that
// nobody could queue a purchase-order email at all.
//
// What this proves:
//   1  the real shape -- an internal gate function named by a queue policy --
//      is reported with the role it breaks, and naming the browser-facing
//      wrapper instead is not
//   2  a grant added later clears it, so the check follows the live grants
//      rather than the migration text
//   3  no false positive on a policy no browser role is subject to
//      (`to service_role`)
//   4  no false positive on built-ins: coalesce(), now(), lower() resolve in
//      pg_catalog, where everyone holds EXECUTE
//   5  overloads are judged by SIGNATURE: a callable overload clears a policy
//      that calls it, and does NOT excuse one that calls the revoked sibling
//   6  `anon` is judged on its own, for a policy that names anon and on a
//      table anon can actually reach -- including a `to public` policy on a
//      table that HAS an anon surface, which PostgreSQL applies to anon too,
//      while a `to public` policy on an internal table is left alone
//
// Mutations (CI runs each and requires this suite to FAIL):
//   POLICY_REACHABLE_MUTATION=authenticated-only  anon is never judged
//   POLICY_REACHABLE_MUTATION=all-roles           the policy's roles are not consulted
//   POLICY_REACHABLE_MUTATION=ignore-grant        the EXECUTE grant is not consulted
//   POLICY_REACHABLE_MUTATION=any-overload        any same-named overload excuses the call
//   POLICY_REACHABLE_MUTATION=ignore-table-grant  the role's table privilege is not consulted
//   POLICY_REACHABLE_MUTATION=public-is-anon       every `to public` policy is judged for anon
//
// Run:  npm ci --prefix scripts/tests/finance-db --ignore-scripts
//       node scripts/tests/policy-browser-reachable.test.mjs
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const GRANT_LINE = "   where not has_function_privilege(subject.rolname, d.refobjid, 'execute')";
const TABLE_GRANT = `   where has_table_privilege(applies.rolname, applies.reloid,
           case applies.polcmd when 'r' then 'select' when 'a' then 'insert'
                               when 'w' then 'update' when 'd' then 'delete'
                               else 'select, insert, update, delete' end)`;
const AUTH_ROLES = `   where pol.polroles = '{0}'::oid[]
      or exists (select 1 from pg_roles r
                  where r.oid = any(pol.polroles) and r.rolname = 'authenticated')`;
const ANON_BRANCH_HEAD = `  union all
  select pol.*, 'anon'::name
    from pol
`;
const PUBLIC_IS_ANON_SURFACE = `      or (pol.polroles = '{0}'::oid[]
          and exists (select 1 from pg_policy p2
                       where p2.polrelid = pol.reloid
                         and exists (select 1 from pg_roles r2
                                      where r2.oid = any(p2.polroles)
                                        and r2.rolname = 'anon')))`;
const ANON_ROLES = `   where exists (select 1 from pg_roles r
                  where r.oid = any(pol.polroles) and r.rolname = 'anon')
${PUBLIC_IS_ANON_SURFACE}`;
const ANON_BRANCH = ANON_BRANCH_HEAD + ANON_ROLES;

const MUT = process.env.POLICY_REACHABLE_MUTATION || '';
const MUTATIONS = {
  'authenticated-only': [[ANON_BRANCH, '']],
  'all-roles': [[AUTH_ROLES, '   where true'], [ANON_ROLES, '   where true']],
  'ignore-grant': [[GRANT_LINE, '   where true']],
  // The shape the first draft of this check had: it reduced the call to a NAME
  // and cleared it when any same-named overload was executable.
  'any-overload': [[GRANT_LINE,
    `   where not exists (select 1 from pg_proc p2
                      where p2.proname = (select p3.proname from pg_proc p3 where p3.oid = d.refobjid)
                        and has_function_privilege(subject.rolname, p2.oid, 'execute'))`]],
  'ignore-table-grant': [[TABLE_GRANT, '   where true']],
  // Every `to public` policy treated as an anonymous surface -- which on
  // production would bury ~180 policies that refuse anon by design.
  'public-is-anon': [[PUBLIC_IS_ANON_SURFACE, "      or pol.polroles = '{0}'::oid[]"]],
};
assert.ok(!MUT || MUTATIONS[MUT], `Unknown mutation ${MUT}`);

const db = new PGlite();
let passed = 0;
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); }
  catch (err) { console.error(`FAIL ${name}\n  ${err?.message || err}`); throw err; }
}

// The check, taken from the file the drift workflow runs, by its own marker --
// never a copy pasted in here, which would pass while production's check rots.
const verify = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
const MARKER = '-- ── An RLS policy the BROWSER can actually satisfy';
const at = verify.indexOf(MARKER);
assert.ok(at > 0, 'the check must be in supabase/verify_v2_schema.sql, under its own marker');
const TAIL = '  from unreachable;';
const endAt = verify.indexOf(TAIL, at);
assert.ok(endAt > at, 'the check must end with "from unreachable;"');
let CHECK = verify.slice(at, endAt + TAIL.length);
for (const [from, to] of MUTATIONS[MUT] || []) {
  assert.ok(CHECK.includes(from), `mutation ${MUT}: pattern no longer in the check`);
  CHECK = CHECK.split(from).join(to);
}
const status = async () => (await db.query(CHECK)).rows[0].status;
const NOBODY = "'00000000-0000-0000-0000-000000000000'::uuid";

await check('the schema this check is asked about builds', async () => {
  // PGlite starts with no Supabase roles. These are the three the check names.
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema if not exists public;

    -- The real shape: an internal authority function the developer-platform
    -- tools call, which the browser must never be able to probe, and the
    -- browser-facing wrapper that asks the same question.
    create function public.internal_may_act(p_company uuid, p_row uuid, p_user uuid)
      returns boolean language sql stable as $$ select true $$;
    revoke all on function public.internal_may_act(uuid, uuid, uuid) from public, anon, authenticated;

    create function public.may_act(p_company uuid, p_row uuid)
      returns boolean language sql stable as $$ select public.internal_may_act(p_company, p_row, ${NOBODY}) $$;
    revoke all on function public.may_act(uuid, uuid) from public, anon;
    grant execute on function public.may_act(uuid, uuid) to authenticated;

    create table public.queue (id uuid primary key default gen_random_uuid(),
                               company_entity_id uuid not null,
                               row_id uuid not null);
    alter table public.queue enable row level security;
    grant select, insert, update on public.queue to authenticated;
  `);
  assert.equal(await status(), 'ok', 'a schema with no policies yet is ok');
});

await check('1. the internal gate named by a browser-facing policy is reported', async () => {
  await db.exec(`
    create policy queue_insert on public.queue for insert to authenticated
      with check (public.internal_may_act(company_entity_id, row_id, ${NOBODY}));
  `);
  const s = await status();
  assert.ok(s.startsWith('CRITICAL:'), `expected CRITICAL, got: ${s}`);
  assert.ok(s.includes('queue.queue_insert'), `the table and policy must be named: ${s}`);
  assert.ok(s.includes('(authenticated)'), `the role it breaks must be named: ${s}`);
  assert.ok(s.includes('internal_may_act(uuid,uuid,uuid)'),
    `the exact signature must be named: ${s}`);
});

await check('and the browser-facing wrapper in its place is not', async () => {
  await db.exec(`
    drop policy queue_insert on public.queue;
    create policy queue_insert on public.queue for insert to authenticated
      with check (public.may_act(company_entity_id, row_id));
  `);
  assert.equal(await status(), 'ok');
});

await check('2. a grant added later clears it: the check reads the live grants', async () => {
  await db.exec(`
    create policy queue_select on public.queue for select to authenticated
      using (public.internal_may_act(company_entity_id, row_id, ${NOBODY}));
  `);
  assert.ok((await status()).includes('queue.queue_select'));
  await db.exec("grant execute on function public.internal_may_act(uuid, uuid, uuid) to authenticated;");
  assert.equal(await status(), 'ok', 'granting EXECUTE is what makes the policy satisfiable');
  await db.exec(`
    revoke execute on function public.internal_may_act(uuid, uuid, uuid) from authenticated;
    drop policy queue_select on public.queue;
  `);
});

await check('3. a policy no browser role is subject to may name what it likes', async () => {
  await db.exec(`
    create policy queue_service on public.queue for update to service_role
      using (public.internal_may_act(company_entity_id, row_id, ${NOBODY}));
  `);
  assert.equal(await status(), 'ok', 'a service_role-only policy is not the browser\'s problem');
});

await check('4. built-ins are not reported: they resolve in pg_catalog', async () => {
  await db.exec(`
    create policy queue_builtin on public.queue for select to authenticated
      using (coalesce(lower(row_id::text), '') <> '' and now() is not null);
  `);
  assert.equal(await status(), 'ok');
});

await check('5. a callable overload clears the policy that calls IT', async () => {
  await db.exec(`
    create function public.may_act(p_row uuid) returns boolean
      language sql stable as $$ select true $$;
    revoke all on function public.may_act(uuid) from public, anon, authenticated;
  `);
  // queue_insert still calls the two-argument may_act, which IS granted.
  assert.equal(await status(), 'ok',
    'the granted two-argument overload is the one the policy calls');
});

await check('and does NOT excuse a policy that calls the revoked sibling', async () => {
  await db.exec(`
    create policy queue_overload on public.queue for update to authenticated
      using (public.may_act(row_id));
  `);
  const s = await status();
  assert.ok(s.includes('queue.queue_overload'), `the policy must be named: ${s}`);
  assert.ok(s.includes('may_act(uuid)'), `the revoked signature must be named: ${s}`);
  assert.ok(!s.includes('may_act(uuid,uuid)'),
    `the granted overload must not be reported: ${s}`);
  await db.exec('drop policy queue_overload on public.queue;');
});

await check('6. a policy naming anon on a table anon cannot reach is not a fault', async () => {
  await db.exec(`
    create table public.locked (id uuid primary key default gen_random_uuid(),
                                company_entity_id uuid not null, row_id uuid not null);
    alter table public.locked enable row level security;
    grant select on public.locked to authenticated;
    grant execute on function public.internal_may_act(uuid, uuid, uuid) to authenticated;
    create policy locked_select on public.locked for select to anon, authenticated
      using (public.internal_may_act(company_entity_id, row_id, ${NOBODY}));
  `);
  assert.equal(await status(), 'ok',
    'anon holds no SELECT on that table, so the policy never runs for anon');
  await db.exec('revoke execute on function public.internal_may_act(uuid, uuid, uuid) from authenticated;');
});

await check('and anon IS judged where the policy names it and anon holds the grant', async () => {
  await db.exec(`
    create table public.public_read (id uuid primary key default gen_random_uuid(),
                                     company_entity_id uuid not null, row_id uuid not null);
    alter table public.public_read enable row level security;
    grant select on public.public_read to anon;
    -- Granted to authenticated only: the shape that passes a check which asks
    -- about authenticated alone.
    grant execute on function public.internal_may_act(uuid, uuid, uuid) to authenticated;
    create policy public_read_select on public.public_read for select to anon
      using (public.internal_may_act(company_entity_id, row_id, ${NOBODY}));
  `);
  const s = await status();
  assert.ok(s.includes('public_read.public_read_select'), `the policy must be named: ${s}`);
  assert.ok(s.includes('(anon)'), `anon must be named as the role it breaks: ${s}`);
});

await check('7. a `to public` policy on an internal table is not anon\'s business', async () => {
  await db.exec(`
    drop policy public_read_select on public.public_read;
    create table public.open_tbl (id uuid primary key default gen_random_uuid(),
                                  company_entity_id uuid not null, row_id uuid not null);
    alter table public.open_tbl enable row level security;
    grant select on public.open_tbl to anon, authenticated;
    -- The production shape: a company-scoped policy written TO PUBLIC, whose
    -- gate only signed-in people may execute. anon holds SELECT (Supabase's
    -- default grants) and is refused -- by design, not by mistake.
    create policy open_tbl_select on public.open_tbl for select
      using (public.internal_may_act(company_entity_id, row_id, ${NOBODY}));
  `);
  assert.equal(await status(), 'ok',
    'anon being refused by an internal table\'s `to public` policy is the intent');
});

await check('but it IS, once that table has an anon surface of its own', async () => {
  // PostgreSQL applies a `to public` policy to anon as well, so on a table
  // somebody has deliberately opened to anon, a `to public` policy calling an
  // authenticated-only function refuses real anonymous requests.
  await db.exec(`
    create policy open_tbl_anon_insert on public.open_tbl for insert to anon
      with check (true);
  `);
  const s = await status();
  assert.ok(s.includes('open_tbl.open_tbl_select'), `the policy must be named: ${s}`);
  assert.ok(s.includes('(anon)'), `anon must be named as the role it breaks: ${s}`);
});

console.log(`\n${passed} checks passed`);
process.exit(0);
