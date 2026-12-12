// 20261211220000_mcp_workspace_clients.sql on real PostgreSQL (PGlite),
// applied TWICE the way apply_all_post_merge.sql re-runs a file.
//
// Why it exists. The workspace application is the one place in SILO where a
// SECRET is deliberately shared between people, so the thing worth proving is
// what is NOT shared: the secret itself never leaves the service role, by any
// route, while the client id has to be readable or a member cannot see that an
// application is set up at all. A policy is not a privilege (the lesson from
// 20261205031000's review), and a column grant is the only thing that stops a
// select naming the secret.
//
// What this proves:
//   A  a member of the workspace reads the view: client id and has_secret, and
//      the secret by no route at all -- not the view, not the table, not a
//      function's default
//   B  another workspace's member sees none of it, and anon nothing
//   C  the browser may not write the table; the two functions are the way in
//   D  saving asks the database for an admin, not the caller's word
//   E  a save must state the authorization server and redirect the application
//      was registered against, because a stored client is only reusable while
//      both still match
//   F  re-saving with the secret box empty KEEPS the stored secret, since the
//      page can never read one back to re-send it
//   G  forgetting reports the ROW COUNT: a delete that matched nothing raises
//      nothing, and the caller has to tell the difference
//   H  the vendor's per-application limit is DATA on the catalog row and
//      reaches the page through the directory view
//
// Mutations (CI runs each and requires the suite to FAIL):
//   MCP_WS_CLIENT_MUTATION=secretgrant   the secret column is granted to the browser
//   MCP_WS_CLIENT_MUTATION=nogrant       the column grant is dropped, so the view is permission denied
//   MCP_WS_CLIENT_MUTATION=nopolicy      the read policy stops filtering by workspace
//   MCP_WS_CLIENT_MUTATION=noviewcompany the view stops filtering by workspace
//   MCP_WS_CLIENT_MUTATION=anyonesaves   the save RPC stops asking for an admin
//   MCP_WS_CLIENT_MUTATION=anyoneforgets the forget RPC stops asking for an admin
//   MCP_WS_CLIENT_MUTATION=nobinding     a save may omit the issuer and redirect
//   MCP_WS_CLIENT_MUTATION=emptyclears   a re-save with no secret wipes the stored one
//   MCP_WS_CLIENT_MUTATION=forgetblind   forget returns true whether or not a row went
//   MCP_WS_CLIENT_MUTATION=anonforgets   anon keeps its direct execute grant on forget
//   MCP_WS_CLIENT_MUTATION=browserwrites the browser is granted writes on the table
//   MCP_WS_CLIENT_MUTATION=twoapps       two applications may be stored for one vendor
//
// Run: node --test scripts/tests/mcp-workspace-clients-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.MCP_WS_CLIENT_MUTATION || '';
const MUTS = ['secretgrant', 'nogrant', 'nopolicy', 'noviewcompany', 'anyonesaves', 'anyoneforgets',
  'nobinding', 'emptyclears', 'keepsecret', 'putforanyone', 'forgetblind', 'browserwrites', 'twoapps', 'anonforgets'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';   // admin of A
const UB = 'aaaaaaaa-0000-4000-8000-000000000002';   // member of B
const CALLBACK = 'https://get-silo.com/oauth/mcp-callback.html';
const ISSUER = 'https://accounts.google.com';

const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false), set_config($5, $6, false)',
    ['test.uid', uid || '', 'test.company', company || '', 'test.admin', 'true']);
  await db.exec('set role authenticated;');
};
const asMember = async (uid, company) => {
  await as(uid, company);
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false)', ['test.admin', 'false']);
  await db.exec('set role authenticated;');
};
const asAnon = async () => { await db.exec('reset role;'); await db.exec('set role anon;'); };
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const fails = async (sql, params = []) => {
  try { await db.query(sql, params); return null; } catch (error) { return String(error.message || error); }
};

await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
create role silo_revoked;
create role silo_integration;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users (id) values ('${UA}'), ('${UB}');
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
-- Admin-ness is the DATABASE's answer in production. Here it is a setting, so
-- one test can be a member and the next an admin without a second harness.
create function public.is_admin_user() returns boolean language sql stable as
  $$ select coalesce(nullif(current_setting('test.admin', true), '')::boolean, true) $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create function public.refresh_chat_schema_catalog() returns void language plpgsql as $$ begin return; end $$;

create table public.entities (id uuid primary key);
-- The in-flight sign-in the offer now rides on. Only the column the
-- migration adds matters here.
create table public.silo_mcp_oauth_states (nonce text primary key, company_entity_id uuid, user_id uuid);
insert into public.entities (id) values ('${A}'), ('${B}');

-- The directory, with the columns the view this migration rebuilds selects.
create table public.silo_mcp_catalog (
  slug text primary key, name text not null, category text not null,
  server_url text, sign_in_route text not null, mark_path text, mark_hex text,
  icon_file text, docs_url text, native_provider text, active boolean not null default true,
  sort integer not null default 0);
insert into public.silo_mcp_catalog (slug, name, category, server_url, sign_in_route, sort) values
  ('gmail', 'Gmail', 'Mail and messaging', 'https://gmailmcp.googleapis.com/mcp/v1', 'own_client', 16),
  ('linear', 'Linear', 'Work tracking', 'https://mcp.linear.app/mcp', 'discover', 3);
create view public.silo_mcp_catalog_v with (security_invoker = true) as
  select c.slug, c.name, c.category, c.server_url, c.sign_in_route, c.mark_path,
         c.mark_hex, c.icon_file, c.docs_url, c.sort
    from public.silo_mcp_catalog c where c.active and c.native_provider is null;
grant select on public.silo_mcp_catalog to authenticated;
grant select on public.silo_mcp_catalog_v to authenticated;
`);

let sql = await readFile(new URL('../../supabase/migrations/20261211220000_mcp_workspace_clients.sql', import.meta.url), 'utf8');

// ---- mutations: each removes ONE guard the migration carries ---------------
const mutate = (from, to, label) => {
  if (!sql.includes(from)) throw new Error(`mutation ${label} no longer matches the migration`);
  sql = sql.replace(from, to);
};
if (MUT === 'secretgrant') {
  mutate('grant select (id, company_entity_id, catalog_slug, client_id, has_secret,\n              issuer, redirect_uri, created_at, updated_at, created_by)',
    'grant select (id, company_entity_id, catalog_slug, client_id, client_secret, has_secret,\n              issuer, redirect_uri, created_at, updated_at, created_by)', MUT);
}
if (MUT === 'nogrant') {
  mutate('grant select (id, company_entity_id, catalog_slug, client_id, has_secret,\n              issuer, redirect_uri, created_at, updated_at, created_by)\n  on public.silo_mcp_workspace_clients to authenticated;',
    '-- no grant', MUT);
}
if (MUT === 'nopolicy') {
  // The POLICY is the boundary: the table carries RLS and the view is
  // security_invoker, so this is what actually keeps one workspace's
  // application out of another's read.
  mutate('  using (company_entity_id = public.active_company_id());', '  using (true);', MUT);
}
if (MUT === 'noviewcompany') {
  mutate(' where w.company_entity_id = public.active_company_id();\n\ncomment on view public.silo_mcp_workspace_clients_v',
    ';\n\ncomment on view public.silo_mcp_workspace_clients_v', MUT);
}
if (MUT === 'anyonesaves') {
  mutate(`  if not public.is_admin_user() then
    raise exception 'not_permitted: only an admin can save the workspace application' using errcode = 'insufficient_privilege';
  end if;`, '', MUT);
}
if (MUT === 'anyoneforgets') {
  mutate(`  if not public.is_admin_user() then
    raise exception 'not_permitted: only an admin can remove the workspace application' using errcode = 'insufficient_privilege';
  end if;`, '', MUT);
}
if (MUT === 'nobinding') {
  mutate(`  if btrim(coalesce(p_issuer, '')) = '' or btrim(coalesce(p_redirect_uri, '')) = '' then
    raise exception 'no_binding: the application must be saved with the authorization server and redirect it was registered against' using errcode = 'check_violation';
  end if;`, '', MUT);
}
if (MUT === 'emptyclears') {
  mutate(`        client_secret = case
          when excluded.client_secret is not null then excluded.client_secret
          when public.silo_mcp_workspace_clients.client_id = excluded.client_id
            then public.silo_mcp_workspace_clients.client_secret
          else null
        end,`, '        client_secret = excluded.client_secret,', MUT);
}
if (MUT === 'keepsecret') {
  // The defect review cycle 1 found: a new client id paired with the old
  // application's secret fails at the token endpoint, after consent.
  mutate(`          when public.silo_mcp_workspace_clients.client_id = excluded.client_id
            then public.silo_mcp_workspace_clients.client_secret
          else null`,
  '          else public.silo_mcp_workspace_clients.client_secret', MUT);
}
if (MUT === 'putforanyone') {
  mutate(`revoke all on function public.silo_mcp_workspace_client_put(uuid, uuid, text, text, text, text, text)
  from public, anon, authenticated, silo_revoked, silo_integration;`,
  'grant execute on function public.silo_mcp_workspace_client_put(uuid, uuid, text, text, text, text, text) to authenticated;', MUT);
}
if (MUT === 'forgetblind') {
  mutate('  return v_rows > 0;', '  return true;', MUT);
}
if (MUT === 'browserwrites') {
  mutate('grant select (id, company_entity_id, catalog_slug, client_id, has_secret,',
    'grant insert, update, delete on public.silo_mcp_workspace_clients to authenticated;\ngrant select (id, company_entity_id, catalog_slug, client_id, has_secret,', MUT);
}
if (MUT === 'twoapps') {
  mutate(`  constraint silo_mcp_workspace_clients_one
    unique (company_entity_id, catalog_slug)`, '  constraint silo_mcp_workspace_clients_one check (true)', MUT);
  // The upsert needs its arbiter to exist, so without the constraint the save
  // becomes a plain insert -- which is the behaviour this mutation describes.
  mutate(`  on conflict (company_entity_id, catalog_slug) do update
    set issuer       = excluded.issuer,`, `  on conflict do nothing
    returning id into v_id;
  if false then
    update public.silo_mcp_workspace_clients
    set issuer       = excluded.issuer,`, MUT);
}

// Applied twice, the way the rebuild re-runs every file.
await db.exec('reset role;');
await db.exec(sql);
if (MUT !== 'twoapps') await db.exec(sql);
// The follow-up that closes anon's direct execute grant on forget
// (20261212004500): this fixture's default privileges grant anon directly,
// as Supabase's do, which is how the first migration's revoke missed it.
if (MUT !== 'anonforgets') {
  await db.exec(await readFile(new URL('../../supabase/migrations/20261212004500_mcp_workspace_client_forget_anon.sql', import.meta.url), 'utf8'));
}

// ---- H: the vendor's limit is data, and the page can see it ---------------

test('the per-application limit is a catalog row, and the directory carries it', async () => {
  await db.exec('reset role;');
  const row = await one("select quota_note from public.silo_mcp_catalog where slug = 'gmail'");
  assert.match(String(row.quota_note), /5,000/);
  assert.match(String(row.quota_note), /application/i);
  await as(UA, A);
  const seen = await one("select quota_note from public.silo_mcp_catalog_v where slug = 'gmail'");
  assert.match(String(seen.quota_note), /5,000/, 'the page reads the directory through the view');
  // And no vendor is named in page code to get it: a second vendor with no
  // stated limit reads as null rather than as a default sentence.
  const other = await one("select quota_note from public.silo_mcp_catalog_v where slug = 'linear'");
  assert.equal(other.quota_note, null);
});

// ---- D, E: saving ---------------------------------------------------------

test('an admin saves the workspace application with its issuer and redirect', async () => {
  await as(UA, A);
  const saved = await one('select public.silo_mcp_workspace_client_save($1,$2,$3,$4,$5) as id',
    ['gmail', 'google-app.apps.googleusercontent.com', 'google-secret', ISSUER, CALLBACK]);
  assert.ok(saved.id, 'it returns the row id');
  const row = await one('select catalog_slug, client_id, has_secret, issuer, redirect_uri from public.silo_mcp_workspace_clients_v where catalog_slug = $1', ['gmail']);
  assert.equal(row.client_id, 'google-app.apps.googleusercontent.com');
  assert.equal(row.has_secret, true);
  assert.equal(row.issuer, ISSUER);
  assert.equal(row.redirect_uri, CALLBACK);
});

test('a member cannot save one, however they call it', async () => {
  await asMember(UB, A);
  const said = await fails('select public.silo_mcp_workspace_client_save($1,$2,$3,$4,$5)',
    ['gmail', 'sneaky-app', 'sneaky-secret', ISSUER, CALLBACK]);
  assert.match(String(said), /not_permitted/);
});

test('a save with no authorization server or redirect is refused', async () => {
  await as(UA, A);
  for (const args of [['gmail', 'app', 'secret', null, CALLBACK], ['gmail', 'app', 'secret', ISSUER, null]]) {
    const said = await fails('select public.silo_mcp_workspace_client_save($1,$2,$3,$4,$5)', args);
    assert.match(String(said), /no_binding/, 'a client is only reusable while both still match');
  }
});

test('a vendor SILO does not list, and an empty client id, are both refused', async () => {
  await as(UA, A);
  assert.match(String(await fails('select public.silo_mcp_workspace_client_save($1,$2,$3,$4,$5)',
    ['not-a-vendor', 'app', null, ISSUER, CALLBACK])), /unknown_slug/);
  assert.match(String(await fails('select public.silo_mcp_workspace_client_save($1,$2,$3,$4,$5)',
    ['gmail', '   ', null, ISSUER, CALLBACK])), /no_client_id/);
});

// ---- F: re-saving ---------------------------------------------------------

test('re-saving the SAME client id with the secret box empty keeps the stored secret', async () => {
  // The page can never read a secret back to re-send it, so an empty box on
  // an unchanged application has to mean "leave it".
  await as(UA, A);
  await db.query('select public.silo_mcp_workspace_client_save($1,$2,$3,$4,$5)',
    ['gmail', 'google-app.apps.googleusercontent.com', null, ISSUER, CALLBACK]);
  await db.exec('reset role;');
  const row = await one('select client_id, client_secret from public.silo_mcp_workspace_clients where catalog_slug = $1', ['gmail']);
  assert.equal(row.client_secret, 'google-secret');
});

test('a NEW client id with no secret clears the old one rather than pairing them', async () => {
  // Found in review, cycle 1. A new id with the previous application's secret
  // is sent as Basic authentication at the token endpoint and fails AFTER
  // consent -- and it would fail that way for everybody, not just the person
  // who rotated it.
  await as(UA, A);
  await db.query('select public.silo_mcp_workspace_client_save($1,$2,$3,$4,$5)',
    ['gmail', 'rotated-app', null, ISSUER, CALLBACK]);
  await db.exec('reset role;');
  const row = await one('select client_id, client_secret, has_secret from public.silo_mcp_workspace_clients where catalog_slug = $1', ['gmail']);
  assert.equal(row.client_id, 'rotated-app');
  assert.equal(row.client_secret, null);
  assert.equal(row.has_secret, false, 'and the page can see that one is now needed');
  // Put it back for the checks that follow.
  await as(UA, A);
  await db.query('select public.silo_mcp_workspace_client_save($1,$2,$3,$4,$5)',
    ['gmail', 'rotated-app', 'rotated-secret', ISSUER, CALLBACK]);
});

test('the callback saves through a service-role door, and the browser has none', async () => {
  // The callback has no session: the company and the person come from the
  // single-use state row, so its door must not be open to a browser that
  // could pass any company it liked.
  await as(UA, A);
  const said = await fails('select public.silo_mcp_workspace_client_put($1,$2,$3,$4,$5,$6,$7)',
    [B, UA, 'gmail', 'planted-app', 'planted-secret', ISSUER, CALLBACK]);
  assert.match(String(said), /permission denied/i);
  const internal = await fails('select public.silo_mcp_workspace_client_apply($1,$2,$3,$4,$5,$6,$7)',
    [A, UA, 'gmail', 'planted-app', null, ISSUER, CALLBACK]);
  assert.match(String(internal), /permission denied/i, 'and the shared rule is granted to nobody');

  await db.exec('reset role;'); await db.exec('set role service_role;');
  const put = await one('select public.silo_mcp_workspace_client_put($1,$2,$3,$4,$5,$6,$7) as id',
    [A, UA, 'gmail', 'rotated-app', null, ISSUER, CALLBACK]);
  assert.ok(put.id, 'the callback may');
  await db.exec('reset role;');
  const row = await one('select client_secret from public.silo_mcp_workspace_clients where catalog_slug = $1', ['gmail']);
  assert.equal(row.client_secret, 'rotated-secret', 'and the same rotation rule applies to it');
});

test('one application per vendor per workspace, so a sign-in cannot pick a stale half', async () => {
  await db.exec('reset role;');
  const n = await one('select count(*)::int as n from public.silo_mcp_workspace_clients where company_entity_id = $1 and catalog_slug = $2', [A, 'gmail']);
  assert.equal(n.n, 1);
});

// ---- A, B: who may read what ---------------------------------------------

test('the secret is readable by no browser route at all', async () => {
  await as(UA, A);
  const viaTable = await fails('select client_secret from public.silo_mcp_workspace_clients');
  assert.match(String(viaTable), /permission denied|does not exist/i, 'the column grant does not name it');
  const viaView = await fails('select client_secret from public.silo_mcp_workspace_clients_v');
  assert.match(String(viaView), /does not exist|permission denied/i, 'and the view never selects it');
  // has_secret is the question a page actually has, and it is answerable.
  const row = await one('select has_secret from public.silo_mcp_workspace_clients_v where catalog_slug = $1', ['gmail']);
  assert.equal(row.has_secret, true);
});

test('another workspace sees none of it, and anon nothing', async () => {
  await as(UB, B);
  const mine = await rows('select catalog_slug from public.silo_mcp_workspace_clients_v');
  assert.equal(mine.length, 0, "a workspace reads its own application and nobody else's");
  await asAnon();
  const said = await fails('select 1 from public.silo_mcp_workspace_clients_v');
  assert.match(String(said), /permission denied/i);
  const forget = await fails('select public.silo_mcp_workspace_client_forget($1)', ['gmail']);
  assert.match(String(forget), /permission denied/i, 'anon cannot even reach the forget RPC');
});

test('the view filters by workspace itself, not only through the policy', async () => {
  // Belt and braces, and the braces are testable: the policy is what refuses
  // another workspace's row at read time, so a view that quietly stopped
  // filtering would pass every live read here. Asserted structurally for that
  // reason.
  await db.exec('reset role;');
  const def = await one("select pg_get_viewdef('public.silo_mcp_workspace_clients_v'::regclass, true) as def");
  assert.match(String(def.def), /active_company_id\(\)/);
  const policies = await rows(`select pg_get_expr(polqual, polrelid) as q, polcmd::text as cmd
                                 from pg_policy where polrelid = 'public.silo_mcp_workspace_clients'::regclass`);
  assert.deepEqual(policies.map((p) => p.cmd), ['r'], 'reading is the only policy; writing goes through the functions');
  assert.match(String(policies[0].q), /active_company_id\(\)/);
});

test('a member of the workspace CAN see that an application is set up', async () => {
  // Not an admin: a member has to know whether pressing Sign in will work,
  // and the client id is not a secret.
  await asMember(UA, A);
  const row = await one('select client_id, has_secret from public.silo_mcp_workspace_clients_v where catalog_slug = $1', ['gmail']);
  assert.equal(row.client_id, 'rotated-app');
});

// ---- C: the browser may not write the table ------------------------------

test('the browser may not write the table; the functions are the way in', async () => {
  await as(UA, A);
  for (const statement of [
    `insert into public.silo_mcp_workspace_clients (company_entity_id, catalog_slug, issuer, redirect_uri, client_id) values ('${A}', 'linear', '${ISSUER}', '${CALLBACK}', 'x')`,
    "update public.silo_mcp_workspace_clients set client_id = 'x'",
    'delete from public.silo_mcp_workspace_clients',
  ]) {
    assert.match(String(await fails(statement)), /permission denied/i, statement);
  }
});

// ---- G: forgetting reports the row count ---------------------------------

test('forgetting says whether anything went, and only an admin may', async () => {
  await asMember(UB, A);
  assert.match(String(await fails('select public.silo_mcp_workspace_client_forget($1)', ['gmail'])), /not_permitted/);

  await as(UA, A);
  const first = await one('select public.silo_mcp_workspace_client_forget($1) as gone', ['gmail']);
  assert.equal(first.gone, true);
  const again = await one('select public.silo_mcp_workspace_client_forget($1) as gone', ['gmail']);
  assert.equal(again.gone, false, 'a delete that matched nothing raises nothing, so the count is the answer');
  const left = await rows('select 1 from public.silo_mcp_workspace_clients_v');
  assert.equal(left.length, 0);
});

test("forgetting one workspace's application leaves another's alone", async () => {
  await as(UA, A);
  await db.query('select public.silo_mcp_workspace_client_save($1,$2,$3,$4,$5)', ['gmail', 'app-a', 'secret-a', ISSUER, CALLBACK]);
  await as(UB, B);
  await db.query('select public.silo_mcp_workspace_client_save($1,$2,$3,$4,$5)', ['gmail', 'app-b', 'secret-b', ISSUER, CALLBACK]);
  await db.query('select public.silo_mcp_workspace_client_forget($1)', ['gmail']);
  await db.exec('reset role;');
  const left = await rows('select company_entity_id, client_id from public.silo_mcp_workspace_clients');
  assert.deepEqual(left.map((r) => r.client_id), ['app-a']);
});
