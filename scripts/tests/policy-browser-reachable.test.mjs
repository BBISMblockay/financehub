// scripts/tests/policy-browser-reachable.test.mjs
//
// The verify_v2_schema.sql check "RLS policies name only functions the browser
// may execute", run against a real PostgreSQL (PGlite) that has the fault in
// it, because a check is only worth what it catches.
//
// WHY. A policy is evaluated AS THE CALLER. A function it names that
// `authenticated` may not EXECUTE does not make the policy invalid -- it makes
// every request from every signed-in person fail at run time with "permission
// denied for function", while the policy itself reads perfectly. A test that
// runs as the database owner can never see it. That is how the three
// po_vendor_emails queue policies reached production on 2026-12-01 calling
// silo_api_may_set_po_status(uuid,uuid,uuid), with the result that nobody could
// queue a purchase-order email at all.
//
// What this proves:
//   1  the real shape -- an internal gate function named by a queue policy --
//      is reported, and naming the browser-facing wrapper instead is not
//   2  a grant added later clears it, so the check follows the live grants
//      rather than the migration text
//   3  no false positive on a policy a browser role is not subject to
//      (`to service_role`)
//   4  no false positive on built-ins: coalesce(), now(), lower() resolve in
//      pg_catalog, where everyone holds EXECUTE
//   5  an overload set passes as long as one overload is callable
//
// Mutations (CI runs each and requires this suite to FAIL):
//   POLICY_REACHABLE_MUTATION=all-roles    the policy's roles are not consulted
//   POLICY_REACHABLE_MUTATION=ignore-grant the grant is not consulted
//   POLICY_REACHABLE_MUTATION=catalog-too  built-ins are treated as public functions
//
// Run:  npm ci --prefix scripts/tests/finance-db --ignore-scripts
//       node scripts/tests/policy-browser-reachable.test.mjs
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e?.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.POLICY_REACHABLE_MUTATION || '';
const MUTATIONS = {
  'all-roles': [[
    `     and (p.polroles = '{0}'::oid[]
          or exists (select 1 from pg_roles r
                      where r.oid = any(p.polroles)
                        and r.rolname in ('authenticated', 'anon')))`,
    '',
  ]],
  'ignore-grant': [[
    `     and not exists (select 1 from pg_proc p join pg_namespace pn on pn.oid = p.pronamespace
                      where pn.nspname = 'public' and p.proname = named.fname
                        and has_function_privilege('authenticated', p.oid, 'execute'))`,
    '',
  ]],
  'catalog-too': [[
    `   where exists (select 1 from pg_proc p join pg_namespace pn on pn.oid = p.pronamespace
                  where pn.nspname = 'public' and p.proname = named.fname)
`,
    '   where true\n',
  ]],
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
      returns boolean language sql stable as $$ select public.internal_may_act(p_company, p_row, '00000000-0000-0000-0000-000000000000'::uuid) $$;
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
      with check (public.internal_may_act(company_entity_id, row_id, '00000000-0000-0000-0000-000000000000'::uuid));
  `);
  const s = await status();
  assert.ok(s.startsWith('CRITICAL:'), `expected CRITICAL, got: ${s}`);
  assert.ok(s.includes('queue.queue_insert'), `the table and policy must be named: ${s}`);
  assert.ok(s.includes('internal_may_act()'), `the function must be named: ${s}`);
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
      using (public.internal_may_act(company_entity_id, row_id, '00000000-0000-0000-0000-000000000000'::uuid));
  `);
  assert.ok((await status()).includes('queue.queue_select'));
  await db.exec("grant execute on function public.internal_may_act(uuid, uuid, uuid) to authenticated;");
  assert.equal(await status(), 'ok', 'granting EXECUTE is what makes the policy satisfiable');
  await db.exec(`
    revoke execute on function public.internal_may_act(uuid, uuid, uuid) from authenticated;
    drop policy queue_select on public.queue;
  `);
});

await check('3. a policy a browser role is not subject to may name what it likes', async () => {
  await db.exec(`
    create policy queue_service on public.queue for update to service_role
      using (public.internal_may_act(company_entity_id, row_id, '00000000-0000-0000-0000-000000000000'::uuid));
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

await check('5. an overload set passes while one overload is callable', async () => {
  await db.exec(`
    create function public.may_act(p_company uuid) returns boolean
      language sql stable as $$ select true $$;
    revoke all on function public.may_act(uuid) from public, anon, authenticated;
  `);
  assert.equal(await status(), 'ok',
    'the expression picks the overload; one callable overload is enough to clear the name');
});

console.log(`\n${passed} checks passed`);
process.exit(0);
