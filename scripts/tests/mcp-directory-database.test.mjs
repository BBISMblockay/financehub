// 20261205073000_mcp_directory_click_to_connect.sql on real PostgreSQL
// (PGlite), applied on top of 20261205031000 and then applied TWICE, the way
// apply_all_post_merge.sql re-runs a file.
//
// Why a database suite and not source assertions: every guarantee here is a
// grant, a policy, a CHECK or a view predicate, and each of those reads
// perfectly in the file while being wrong in the database. The sibling suite
// exists because of exactly that -- a policy that was not a privilege.
//
// What this proves:
//   A  every signed-in person reads the directory, and nobody but a platform
//      admin writes it
//   B  a vendor SILO already syncs natively is NOT in the directory, by the
//      view's own predicate -- it is reached from that integration's row
//   C  a catalog row cannot carry markup, and cannot carry a colour that is
//      not a hex triplet: the page builds the <svg> from both
//   D  the sign-in-in-flight table is the service role's alone: RLS is on, no
//      policy exists for a browser role, and the grant is revoked
//   E  the new credential columns -- refresh_token, oauth_client_secret --
//      are outside the browser's column grant, exactly as auth_token is,
//      while has_token stays readable
//   F  an actions-only connection cannot hold a tool that only reads: the
//      CHECK refuses it and the save RPC raises before reaching the CHECK
//   G  a fresh token clears needs_reauth, and a save that brings no token
//      leaves it as it stands
//   H  silo_mcp_catalog_entry answers under the CALLER's rights, so the URL a
//      sign-in is sent to comes from the catalog and not from a request
//   I  silo_mcp_user_may_share answers is_admin_user()'s question with the
//      person and the workspace named, and no browser role may ask it
//
// Mutations (CI runs each and requires the suite to FAIL):
//   MCP_DIRECTORY_MUTATION=dialectpeek the remembered MCP dialect joins the browser's column grant
//   MCP_DIRECTORY_MUTATION=dialectany  the remembered MCP dialect may hold any text
//   MCP_DIRECTORY_MUTATION=nativetile   the view stops withholding a natively covered vendor
//   MCP_DIRECTORY_MUTATION=secretgrant  the refresh token joins the browser's column grant
//   MCP_DIRECTORY_MUTATION=statepeek    the sign-in-in-flight table is granted to the browser
//   MCP_DIRECTORY_MUTATION=markup       a catalog row may carry markup
//   MCP_DIRECTORY_MUTATION=actionsread  an actions-only connection may hold a read tool
//   MCP_DIRECTORY_MUTATION=logopath     a catalog row may name a path, not just a filename
//   MCP_DIRECTORY_MUTATION=logohidden   the logo column never reaches the page's view
//   MCP_DIRECTORY_MUTATION=refuserlisted a vendor that refuses SILO stays in the directory
//   MCP_DIRECTORY_MUTATION=refuserurl   ...and keeps an address a sign-in would reach
//   MCP_DIRECTORY_MUTATION=anyonewrites anyone signed in may write the directory
//   MCP_DIRECTORY_MUTATION=anyoneshares  the share check passes for an ordinary member
//   MCP_DIRECTORY_MUTATION=soonurl      a listed-only row may carry a server address
//   MCP_DIRECTORY_MUTATION=keyheaderany a directory row may name any header at all
//   MCP_DIRECTORY_MUTATION=keypeek      the header a credential travels in joins the browser's column grant
//   MCP_DIRECTORY_MUTATION=nokeyadopt   a pasted connection is not adopted by the directory row at its address
//   MCP_DIRECTORY_MUTATION=keyrouteplain a vendor that refuses SILO's sign-in is pressed as if it did not
//   MCP_DIRECTORY_MUTATION=keyundecided the new credential-header column is left undecided in the grant list
//   MCP_DIRECTORY_MUTATION=stickyslug   a connection keeps a vendor's slug after being moved off that vendor's address
//   MCP_DIRECTORY_MUTATION=anydocsurl   a directory row may link anywhere, javascript: included
//   MCP_DIRECTORY_MUTATION=rederivealways an ordinary save re-derives the header and slug from the address
//
// Run: node --test scripts/tests/mcp-directory-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.MCP_DIRECTORY_MUTATION || '';
const MUTS = ['dialectundecided', 'dialectpeek', 'dialectany', 'nativetile', 'secretgrant', 'statepeek', 'markup', 'actionsread', 'anyonewrites', 'anyoneshares', 'soonurl', 'refusedtile', 'stillactive', 'canvapressable', 'logopath', 'logohidden', 'refuserlisted', 'refuserurl', 'stripestilllisted', 'newrowlogoless', 'mondaysse', 'keyheaderany', 'keypeek', 'nokeyadopt', 'keyrouteplain', 'keyundecided', 'stickyslug', 'anydocsurl', 'rederivealways'];
if (MUT && !MUTS.includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
const A = '11111111-1111-1111-1111-111111111111';
const UA = 'aaaaaaaa-0000-4000-8000-000000000001';   // an ordinary member of A
const UP = 'aaaaaaaa-0000-4000-8000-000000000009';   // a platform admin

const as = async (uid, company) => {
  await db.exec('reset role;');
  await db.query('select set_config($1, $2, false), set_config($3, $4, false)',
    ['test.uid', uid || '', 'test.company', company || '']);
  await db.exec('set role authenticated;');
};
const asService = async () => { await db.exec('reset role;'); await db.exec('set role service_role;'); };
const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await rows(sql, params))[0];
const fails = async (sql, params = []) => {
  try { await db.query(sql, params); return null; } catch (error) { return String(error.message || error); }
};

// The same minimal foundation the sibling suite uses: only what the two
// migrations reach for, nothing of production.
await db.exec(`
create role anon;
create role authenticated;
create role service_role bypassrls;
create role silo_revoked;
create role silo_integration;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create schema auth;
create schema extensions;
create function extensions.gen_random_bytes(n integer) returns bytea language sql as
  $$ select decode(md5(random()::text || clock_timestamp()::text), 'hex') $$;
create function extensions.digest(data text, kind text) returns bytea language sql as
  $$ select decode(md5(data), 'hex') $$;
create table auth.users (id uuid primary key);
insert into auth.users (id) values ('${UA}'), ('${UP}');
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.active_company_id() returns uuid language sql stable as
  $$ select nullif(current_setting('test.company', true), '')::uuid $$;
create function public.is_admin_user() returns boolean language sql stable as $$ select true $$;
-- Only UP is the platform. This is the whole difference the catalog's write
-- policy turns on, so it must not be a constant.
create function public.is_platform_admin() returns boolean language sql stable as
  $$ select auth.uid() = '${UP}'::uuid $$;
create function public.attach_stamp_company_entity_id_triggers() returns void language plpgsql as $$ begin return; end $$;
create function public.refresh_chat_schema_catalog() returns void language plpgsql as $$ begin return; end $$;

create table public.entities (id uuid primary key, meta jsonb);
insert into public.entities (id, meta) values ('${A}', '{"ask_silo_actions":"on"}'::jsonb);
create table public.profiles (id uuid primary key, active_company_id uuid, is_active boolean default true, role text);
insert into public.profiles values ('${UA}', '${A}', true, 'member'), ('${UP}', '${A}', true, 'owner');
-- Roles are per company. silo_mcp_user_may_share reads this table directly,
-- the way is_admin_user() does, so the suite needs the real shape: UP is an
-- admin of A, UA is an ordinary member of it.
create table public.entity_memberships (user_id uuid, entity_id uuid, role text);
insert into public.entity_memberships values ('${UP}', '${A}', 'owner_admin'), ('${UA}', '${A}', 'member');

create table public.po_headers (id uuid primary key, company_entity_id uuid not null, po_name text, status text);
create table public.po_vendor_emails (
  id uuid primary key default gen_random_uuid(), company_entity_id uuid not null, po_header_id uuid not null,
  to_email text, cc_emails text[], subject text, body text, status text not null default 'queued',
  queued_at timestamptz default now(), claimed_at timestamptz, claimed_by_grant_id uuid, claimed_by_app text,
  idempotency_key text, doc_token_hash text, doc_token_expires_at timestamptz,
  sent_at timestamptz, sent_evidence text, sent_via text, updated_at timestamptz default now());
create table public.silo_api_writes (id uuid primary key default gen_random_uuid(), company_entity_id uuid,
  grant_id uuid, user_id uuid, via text, kind text, target_id uuid, idempotency_key text, created_at timestamptz default now());
create function public.po_vendor_send_step(p_company uuid) returns text language sql stable as
  $$ select 'Sent to Factory'::text $$;
create function public.silo_api_may_set_po_status(p_user uuid, p_company uuid, p_po uuid)
  returns boolean language sql stable as $$ select true $$;
`);

// The migration this one builds on, unmutated.
const base = await readFile(new URL('../../supabase/migrations/20261205031000_ask_silo_actions_and_mcp_connections.sql', import.meta.url), 'utf8');
await db.exec(base);

let sql = await readFile(new URL('../../supabase/migrations/20261205073000_mcp_directory_click_to_connect.sql', import.meta.url), 'utf8');
const mutate = (from, to) => {
  assert.ok(sql.includes(from), `mutation ${MUT}: pattern not found`);
  sql = sql.split(from).join(to);
};
switch (MUT) {
  case 'nativetile': mutate('   and c.native_provider is null\n', ''); break;
  case 'secretgrant': mutate("v_cols text := 'id, company_entity_id, label", "v_cols text := 'refresh_token, id, company_entity_id, label"); break;
  case 'statepeek': mutate('revoke all on public.silo_mcp_oauth_states from anon, authenticated;',
    `grant select on public.silo_mcp_oauth_states to authenticated;
     drop policy if exists silo_mcp_oauth_states_peek on public.silo_mcp_oauth_states;
     create policy silo_mcp_oauth_states_peek on public.silo_mcp_oauth_states for select to authenticated using (true);`); break;
  case 'markup': mutate("check (mark_path is null or mark_path !~ '[<>]')", 'check (true)'); break;
  case 'actionsread':
    mutate('check (not is_actions_only or tool_allowlist <@ write_allowlist)', 'check (true)');
    mutate('if v_actions and not (v_tools <@ v_writes) then', 'if false then');
    break;
  case 'anyoneshares': mutate("            then em.role in ('owner_admin','admin')\n            else p.role::text in ('owner','admin')\n          end\n  );\n$$;\n\ncomment on function public.silo_mcp_user_may_share", "            then true\n            else true\n          end\n  );\n$$;\n\ncomment on function public.silo_mcp_user_may_share"); break;
  case 'anyonewrites': mutate('  using (public.is_platform_admin())\n  with check (public.is_platform_admin());', '  using (true)\n  with check (true);'); break;
}

// Applied twice, as a re-run of apply_all_post_merge.sql would.
await db.exec(sql);
await db.exec(sql);

// The curation that followed it, which adds the 'not_available' route: a row
// listed so a brand can see its stack is known, with NO server to sign in to.
// Applied here because the pair is what production runs, and because the two
// CHECKs it adds are the whole guarantee that a null server address can never
// reach discovery.
let curate = await readFile(new URL('../../supabase/migrations/20261205090000_mcp_directory_dtc_curation.sql', import.meta.url), 'utf8');
const mutateCurate = (from, to) => {
  assert.ok(curate.includes(from), `mutation ${MUT}: pattern not found in the curation migration`);
  curate = curate.split(from).join(to);
};
switch (MUT) {
  case 'soonurl':
    mutateCurate("  check ((sign_in_route = 'not_available') = (server_url is null));", '  check (true);');
    break;
}
await db.exec(curate);
await db.exec(curate);

// And the column that records which redirect a registered client was bound to.
const redirectCol = await readFile(new URL('../../supabase/migrations/20261205100000_mcp_connection_redirect_uri.sql', import.meta.url), 'utf8');
await db.exec(redirectCol);
await db.exec(redirectCol);

// And the vendors that were re-probed with the redirect the client document
// now carries, and refuse it: they move to the listed-only route, which the
// two-way CHECK above means also blanks their address. This migration is the
// only thing standing between a person and a tile that opens a refusal.
let measured = await readFile(new URL('../../supabase/migrations/20261205110000_mcp_directory_sign_in_measured.sql', import.meta.url), 'utf8');
const mutateMeasured = (from, to) => {
  assert.ok(measured.includes(from), `mutation ${MUT}: pattern not found in the measured migration`);
  measured = measured.split(from).join(to);
};
switch (MUT) {
  case 'refusedtile':
    // One of them left pressable: the person gets a tile that can only refuse.
    mutateMeasured("'shipstation','shippo'", "'shippo'");
    break;
  case 'canvaoff':
    // Canva swept up with them, hiding a vendor that does work.
    mutateMeasured("'shipstation','shippo'", "'canva','shipstation','shippo'");
    break;
}
await db.exec(measured);
await db.exec(measured);

// And the ten that will not let SILO sign in leaving the directory
// altogether. Blake: "Remove incompatibility ones" -- a dimmed row still
// reads as a vendor SILO supports.
let removed = await readFile(new URL('../../supabase/migrations/20261205120000_mcp_directory_incompatible_removed.sql', import.meta.url), 'utf8');
const mutateRemoved = (from, to) => {
  assert.ok(removed.includes(from), `mutation ${MUT}: pattern not found in the removal migration`);
  removed = removed.split(from).join(to);
};
switch (MUT) {
  case 'stillactive':
    // One left in the directory: a tile that can only open a refusal.
    mutateRemoved("   set active = false,", "   set active = active,");
    break;
  case 'canvapressable':
    // Canva out of the directory but still carrying an address, which the
    // start function would happily go and talk to.
    mutateRemoved("   and sign_in_route <> 'not_available';", "   and false;");
    break;
}
await db.exec(removed);
await db.exec(removed);

// And the logos: each vendor's own mark, as a file SILO itself serves.
let logos = await readFile(new URL('../../supabase/migrations/20261205235000_mcp_directory_logo_files.sql', import.meta.url), 'utf8');
const mutateLogos = (from, to) => {
  assert.ok(logos.includes(from), `mutation ${MUT}: pattern not found in the logo migration`);
  logos = logos.split(from).join(to);
};
switch (MUT) {
  // THIS MIGRATION RECREATES silo_mcp_catalog_v, so a mutation that cuts a
  // filter out of 20261205073000 has it put straight back here and stops
  // proving anything -- the trap PR #1539 already paid for once. Every
  // mutation touching this view has to cut it from BOTH files.
  case 'nativetile':
    mutateLogos('   and c.native_provider is null\n', '');
    break;
  case 'logopath':
    // A row allowed to name a path instead of a bare filename, which would
    // let a catalog row aim a tile outside what SILO serves.
    mutateLogos("check (icon_file is null or icon_file ~ '^[a-z0-9][a-z0-9-]{0,48}\\.(svg|png)$')",
                'check (icon_file is null or length(icon_file) < 200)');
    break;
  case 'logohidden':
    // The column added but never exposed, so the page reads nothing and every
    // tile quietly falls back to the letters this change exists to remove.
    mutateLogos('       c.icon_file,\n', '');
    break;
}
await db.exec(logos);
await db.exec(logos);

// And two more vendors measured as refusing SILO, out of the directory.
let refused2 = await readFile(new URL('../../supabase/migrations/20261206010000_mcp_directory_dropbox_expensify_removed.sql', import.meta.url), 'utf8');
const mutateRefused2 = (from, to) => {
  assert.ok(refused2.includes(from), `mutation ${MUT}: pattern not found in the second removal migration`);
  refused2 = refused2.split(from).join(to);
};
switch (MUT) {
  case 'refuserlisted':
    // Left in the directory: a tile that can only open a refusal, which is
    // the thing Blake asked to stop seeing.
    mutateRefused2('   set active = false,', '   set active = active,');
    break;
  case 'refuserurl':
    // Out of the directory but still carrying an address the start function
    // would go and talk to.
    mutateRefused2("   and sign_in_route <> 'not_available';", '   and false;');
    break;
}
await db.exec(refused2);
await db.exec(refused2);

// And the twelve apps the 2026-12-06 sweep measured as working, Stripe among
// them. Every row here is a row: no column, no route, no page change.
let twelve = await readFile(new URL('../../supabase/migrations/20261206071500_mcp_directory_twelve_more_apps.sql', import.meta.url), 'utf8');
const mutateTwelve = (from, to) => {
  assert.ok(twelve.includes(from), `mutation ${MUT}: pattern not found in the twelve-apps migration`);
  twelve = twelve.split(from).join(to);
};
switch (MUT) {
  case 'stripestilllisted':
    // Stripe given its address back but left on the listed-only route. The
    // two-way CHECK from 20261205090000 refuses that while the migration is
    // still being applied, so this mutation fails the suite at apply time
    // rather than at an assertion -- which is the guard working one layer
    // earlier than the test, not the mutation missing.
    mutateTwelve("       sign_in_route = 'discover',\n", '');
    break;
  case 'newrowlogoless':
    // A new vendor added with no logo, which is exactly the lettered tile
    // Blake asked to be rid of -- and nothing but a test would say so.
    mutateTwelve("'5265FF', 'mercury.svg'", "'5265FF', null");
    break;
}
await db.exec(twelve);
await db.exec(twelve);

// monday's address, corrected: the twelve-apps migration stored the web
// login, not the MCP server, so a sign-in that worked was refused on every
// call afterwards.
let monday = await readFile(new URL('../../supabase/migrations/20261207043000_monday_mcp_endpoint.sql', import.meta.url), 'utf8');
if (MUT === 'mondaysse') {
  const from = "set server_url = 'https://mcp.monday.com/mcp',";
  assert.ok(monday.includes(from), `mutation ${MUT}: pattern not found in the monday migration`);
  monday = monday.split(from).join("set server_url = 'https://mcp.monday.com/sse',");
}
await db.exec(monday);
await db.exec(monday);

await db.exec(`grant all on all tables in schema public to service_role;
grant usage on schema public, extensions, auth to service_role, authenticated, anon;`);

// A vendor SILO already syncs natively, and an ordinary directory row.
await asService();
await db.query(`insert into public.silo_mcp_catalog (slug, name, category, server_url, sign_in_route, native_provider, sort)
  values ('test-native', 'Test Native', 'Commerce', 'https://mcp.example.com/native', 'discover', 'test_native', 900)
  on conflict (slug) do update set native_provider = excluded.native_provider`);
await db.query(`insert into public.silo_mcp_catalog (slug, name, category, server_url, sign_in_route, mark_path, mark_hex, sort)
  values ('test-plain', 'Test Plain', 'Email', 'https://mcp.example.com/plain', 'discover', 'M2 4h20v16H2z', 'FF8800', 901)
  on conflict (slug) do update set mark_path = excluded.mark_path`);

await test('A: every signed-in person reads the directory; only the platform writes it', async () => {
  await as(UA, A);
  const seen = await rows('select slug from public.silo_mcp_catalog_v where slug = $1', ['test-plain']);
  assert.equal(seen.length, 1, 'the directory must be readable by an ordinary member');

  const denied = await fails(
    `update public.silo_mcp_catalog set name = 'Renamed by a customer' where slug = 'test-plain'`);
  const after = await one('select name from public.silo_mcp_catalog where slug = $1', ['test-plain']);
  assert.ok(denied !== null || after.name === 'Test Plain',
    'a workspace member must not be able to rewrite SILO’s own catalogue');

  await as(UP, A);
  await db.query(`update public.silo_mcp_catalog set sort = 902 where slug = 'test-plain'`);
  const moved = await one('select sort from public.silo_mcp_catalog where slug = $1', ['test-plain']);
  assert.equal(Number(moved.sort), 902, 'a platform admin must be able to curate it');
});

await test('B: a vendor SILO already syncs is withheld from the directory', async () => {
  await as(UA, A);
  const listed = await rows('select slug from public.silo_mcp_catalog_v where slug = $1', ['test-native']);
  assert.equal(listed.length, 0,
    'a natively covered vendor must not be a directory tile -- it is offered from its own integration row');
  // ...but the row still exists, because that row is what the Add actions
  // button on the integration reads.
  const held = await rows('select slug from public.silo_mcp_catalog where slug = $1', ['test-native']);
  assert.equal(held.length, 1, 'the row itself must remain, for the actions path');
});

await test('C: a catalog row can carry neither markup nor a colour that is not a hex', async () => {
  await asService();
  const markup = await fails(`insert into public.silo_mcp_catalog (slug, name, category, server_url, sign_in_route, mark_path)
    values ('test-markup', 'Markup', 'Email', 'https://mcp.example.com/m', 'discover', '"/><script>x</script>')`);
  assert.ok(markup, 'a mark that could close the attribute and open an element must be refused');
  const hex = await fails(`insert into public.silo_mcp_catalog (slug, name, category, server_url, sign_in_route, mark_hex)
    values ('test-hex', 'Hex', 'Email', 'https://mcp.example.com/h', 'discover', 'red;background:url(x)')`);
  assert.ok(hex, 'a colour that is not six hex digits must be refused');
});

await test('D: a sign-in in flight is the service role’s alone', async () => {
  await asService();
  await db.query(`insert into public.silo_mcp_oauth_states
    (nonce, company_entity_id, user_id, catalog_slug, label, server_url, issuer, token_endpoint, client_id, code_verifier, registration_route)
    values ('nonce-1', $1, $2, 'test-plain', 'Test Plain', 'https://mcp.example.com/plain',
            'https://auth.example.com', 'https://auth.example.com/token',
            'https://get-silo.com/assets/mcp-client.json', 'verifier-1', 'cimd')`, [A, UA]);

  await as(UA, A);
  const read = await fails('select code_verifier from public.silo_mcp_oauth_states');
  if (read === null) {
    const seen = await rows('select nonce from public.silo_mcp_oauth_states');
    assert.equal(seen.length, 0,
      'with RLS on and no policy for a browser role, a signed-in read must return nothing');
  }
  // The PKCE verifier is the one secret the browser must never hold: with it
  // and the code from the query string, the redirect could be exchanged by
  // anyone who saw it.
  const peek = await fails('select code_verifier from public.silo_mcp_oauth_states where nonce = $1', ['nonce-1']);
  if (peek === null) {
    const got = await rows('select code_verifier from public.silo_mcp_oauth_states where nonce = $1', ['nonce-1']);
    assert.equal(got.length, 0, 'the verifier must be unreachable from the browser');
  }
});

await test('E: the new credential columns are outside the browser’s grant', async () => {
  await as(UA, A);
  for (const col of ['refresh_token', 'oauth_client_secret', 'auth_token']) {
    const denied = await fails(`select ${col} from public.silo_mcp_connections`);
    assert.ok(denied, `${col} must not be readable by a signed-in role`);
    assert.match(denied, /permission denied|does not exist/i);
  }
  const ok = await fails('select has_token, needs_reauth, is_actions_only from public.silo_mcp_connections');
  assert.equal(ok, null, 'the page still needs to know a credential is stored and whether it has expired');
});

await test('F: an actions-only connection cannot hold a tool that only reads', async () => {
  await as(UA, A);
  const id = (await one(`select public.silo_mcp_connection_save(null, 'Native actions', 'https://mcp.example.com/native',
    array['create_order'], array['create_order'], 'tok', true) as id`)).id;
  await asService();
  await db.query('update public.silo_mcp_connections set is_actions_only = true where id = $1', [id]);

  const broadened = await fails(
    `update public.silo_mcp_connections set tool_allowlist = array['create_order','list_orders'] where id = $1`, [id]);
  assert.ok(broadened, 'the CHECK must refuse a read tool on an actions-only connection');

  await as(UA, A);
  const saved = await fails(`select public.silo_mcp_connection_save($1, 'Native actions', 'https://mcp.example.com/native',
    array['create_order','list_orders'], array['create_order'], null, true)`, [id]);
  assert.ok(saved, 'and the RPC must refuse it before the CHECK is reached');
  assert.match(saved, /actions/i);
});

await test('G: a fresh token clears the sign-in-again flag; a save without one leaves it', async () => {
  await as(UA, A);
  const id = (await one(`select public.silo_mcp_connection_save(null, 'Expiring', 'https://mcp.example.com/exp',
    array['send_message'], array['send_message'], 'first-token', true) as id`)).id;
  await asService();
  await db.query('update public.silo_mcp_connections set needs_reauth = true where id = $1', [id]);

  await as(UA, A);
  await db.query(`select public.silo_mcp_connection_save($1, 'Expiring', 'https://mcp.example.com/exp',
    array['send_message'], array['send_message'], null, true)`, [id]);
  await asService();
  let state = await one('select needs_reauth from public.silo_mcp_connections where id = $1', [id]);
  assert.equal(state.needs_reauth, true,
    'editing the tools must not pretend the expired sign-in has been renewed');

  await as(UA, A);
  await db.query(`select public.silo_mcp_connection_save($1, 'Expiring', 'https://mcp.example.com/exp',
    array['send_message'], array['send_message'], 'second-token', true)`, [id]);
  await asService();
  state = await one('select needs_reauth from public.silo_mcp_connections where id = $1', [id]);
  assert.equal(state.needs_reauth, false, 'a fresh credential must clear it');
});

await test('H: the server address comes from the catalog, under the caller’s own rights', async () => {
  await as(UA, A);
  const entry = await one(`select * from public.silo_mcp_catalog_entry('test-plain')`);
  assert.equal(entry.server_url, 'https://mcp.example.com/plain');
  assert.equal(entry.sign_in_route, 'discover');
  // A slug SILO does not list answers nothing, rather than a row a caller
  // could have smuggled in.
  const none = await rows(`select * from public.silo_mcp_catalog_entry('not-a-vendor')`);
  assert.equal(none.length, 0, 'an unknown slug must answer nothing');
});

await test('I: the share check names the person and the workspace, and is the service role’s', async () => {
  // The OAuth callback has no session to ask is_admin_user() with, so this is
  // the same rule with both arguments made explicit. UP is a platform admin
  // and an admin of A; UA is an ordinary member.
  await asService();
  const admin = await one('select public.silo_mcp_user_may_share($1, $2) as ok', [UP, A]);
  assert.equal(admin.ok, true, 'an admin of the workspace must pass');
  const member = await one('select public.silo_mcp_user_may_share($1, $2) as ok', [UA, A]);
  assert.equal(member.ok, false, 'an ordinary member must not');
  // Membership decides per workspace: UA is a member of A and nothing
  // anywhere else, so another workspace's answer is no.
  const elsewhere = await one('select public.silo_mcp_user_may_share($1, $2) as ok',
    [UA, '99999999-9999-9999-9999-999999999999']);
  assert.equal(elsewhere.ok, false, 'membership in one workspace says nothing about another');
  // The legacy global role still carries where a person has NO membership row
  // for that workspace -- UP's profile role is owner. That is is_admin_user()'s
  // own documented fallback and this function mirrors it deliberately: a
  // second definition of "admin" would drift from the one the save RPC asks.
  // In practice the callback only ever asks about the company the state row
  // carries, which came from that person's own active workspace.
  const legacy = await one('select public.silo_mcp_user_may_share($1, $2) as ok',
    [UP, '99999999-9999-9999-9999-999999999999']);
  assert.equal(legacy.ok, true, 'the global-role fallback must match is_admin_user()');

  await as(UA, A);
  const denied = await fails('select public.silo_mcp_user_may_share($1, $2)', [UA, A]);
  assert.ok(denied, 'no browser role may ask about anybody’s authority');
  assert.match(denied, /permission denied|does not exist/i);
});

await test('J: a vendor listed without a server can hold no address, and one with a server must', async () => {
  // Blake, the first hour the directory was live: "Or not allow but list". A
  // DTC brand looking for Recharge or Attentive should be told SILO knows
  // them, not shown a directory that looks like it has never heard of them.
  // What makes that safe is that such a row cannot carry a server address: the
  // sign-in reads the address from the catalog, so a marketing URL parked in
  // that column would be a server SILO would actually go and talk to.
  await asService();

  const listed = await rows(
    `select slug, server_url, sign_in_route from public.silo_mcp_catalog_v
      where sign_in_route = 'not_available' order by slug`);
  assert.ok(listed.length >= 5, 'the listed-only rows must reach the directory view');
  for (const row of listed) {
    assert.equal(row.server_url, null, `${row.slug} is listed only and must hold no server address`);
  }

  // The CHECK is both ways round, and that is the point: neither half alone
  // keeps a null address out of the sign-in.
  const withUrl = await fails(
    `insert into public.silo_mcp_catalog (slug, name, category, server_url, sign_in_route, sort)
     values ('test-soon-url', 'Soon With URL', 'Commerce', 'https://mcp.example.com/soon', 'not_available', 950)`);
  assert.ok(withUrl, 'a listed-only row must not be allowed a server address');
  assert.match(withUrl, /silo_mcp_catalog_url_present/);

  const withoutUrl = await fails(
    `insert into public.silo_mcp_catalog (slug, name, category, server_url, sign_in_route, sort)
     values ('test-connectable-no-url', 'No URL', 'Commerce', null, 'discover', 951)`);
  assert.ok(withoutUrl, 'a connectable row must not be allowed a null server address');
  assert.match(withoutUrl, /silo_mcp_catalog_url_present/);

  // And the route itself is still closed: a third value is now legal, a fourth
  // is not.
  const madeUp = await fails(
    `insert into public.silo_mcp_catalog (slug, name, category, server_url, sign_in_route, sort)
     values ('test-bad-route', 'Bad Route', 'Commerce', 'https://mcp.example.com/x', 'whatever', 952)`);
  assert.ok(madeUp, 'an unknown sign-in route must be refused');
  assert.match(madeUp, /silo_mcp_catalog_route_check/);
});

await test('K: the curation leaves a DTC group first and the developer tools last', async () => {
  // The order is data, so this asserts the SHAPE the data must keep: whatever
  // leads the directory is something a brand runs its storefront on, and the
  // developer tools are last. Nothing here names a vendor as required.
  await as(UA, A);
  const groups = await rows(
    `select category, min(sort) as first from public.silo_mcp_catalog_v
      where slug not like 'test-%' group by category order by first`);
  assert.ok(groups.length >= 6, 'the directory must still be grouped');
  assert.equal(groups[0].category, 'Marketing and messaging');
  assert.equal(groups[groups.length - 1].category, 'Anything else');
  const dev = groups.findIndex((g) => g.category === 'Developer tools');
  assert.ok(dev > 0, 'the developer tools must be a group of their own');
  assert.ok(dev >= groups.length - 2, 'and they must sit at the bottom');

  // Typeform was retired, not deleted: the row stays as the record that it was
  // checked and has no server.
  const gone = await rows(`select slug from public.silo_mcp_catalog_v where slug = 'typeform'`);
  assert.equal(gone.length, 0, 'a retired vendor must leave the directory');
  await asService();
  const kept = await one(`select active, verified_note from public.silo_mcp_catalog where slug = 'typeform'`);
  assert.equal(kept.active, false);
  assert.match(kept.verified_note, /302|no hosted server/i);

  // Redo is natively synced, so it is reachable as a row but never a tile.
  const redoTile = await rows(`select slug from public.silo_mcp_catalog_v where slug = 'redo'`);
  assert.equal(redoTile.length, 0, 'a natively covered vendor must stay out of the directory');
  const redo = await one(`select native_provider from public.silo_mcp_catalog where slug = 'redo'`);
  assert.equal(redo.native_provider, 'redo');
});

await test('L: the redirect a registered client was bound to is recorded, and withheld from the browser', async () => {
  // A dynamically registered client is registered WITH a redirect. SILO's
  // moved, so a sign-in may reuse a stored client id only while the redirect
  // recorded beside it is the one SILO asks for today -- otherwise the
  // authorization server rejects the request before the person reaches a
  // login. Found in review of #1543.
  await asService();
  const col = await one(`select data_type, is_nullable from information_schema.columns
     where table_schema = 'public' and table_name = 'silo_mcp_connections'
       and column_name = 'oauth_redirect_uri'`);
  assert.ok(col, 'the column must exist');
  assert.equal(col.is_nullable, 'YES', 'a registration from before it existed has none, and that must be representable');

  // It is NOT in the browser's column grant: the page has no use for it, and
  // 20261205073000 grants a named list rather than the table.
  await as(UA, A);
  const denied = await fails('select oauth_redirect_uri from public.silo_mcp_connections limit 1');
  assert.ok(denied, 'the browser must not be able to read it');
  assert.match(denied, /permission denied/i);
  // While the columns the page does read still work, so the grant was not
  // replaced by accident.
  const fine = await rows('select label, has_token from public.silo_mcp_connections limit 1');
  assert.ok(Array.isArray(fine), 'the page must still read what it is granted');
});

await test('M: 20261205110000 made the eight unpressable and addressless (superseded by N)', async () => {
  // The eight measured 2026-12-05. Each keeps a private allowlist of redirect
  // addresses that SILO is not on, so a tile for it could only ever open a
  // refusal the person cannot act on -- and SILO cannot see that refusal,
  // because it happens in their browser after the redirect.
  const refused = ['shipstation', 'shippo', 'intercom', 'square', 'richpanel', 'omnisend', 'brevo', 'figma'];
  await asService();
  const seen = await rows(
    `select slug, sign_in_route, server_url, verified_note from public.silo_mcp_catalog
      where slug = any($1) order by slug`, [refused]);
  assert.equal(seen.length, refused.length, 'every one of them must still be LISTED, not deleted');
  for (const row of seen) {
    assert.equal(row.sign_in_route, 'not_available', `${row.slug} must not be pressable`);
    assert.equal(row.server_url, null, `${row.slug} must hold no address a sign-in could reach`);
    assert.ok(row.verified_note && /2026-12-05/.test(row.verified_note),
      `${row.slug} must say what was measured, so nobody re-probes it blind`);
  }
});

await test('M: the entry function refuses to hand one of them to a sign-in', async () => {
  // The route and the address are checked in the database, not only in the
  // page: a listed-only row reaching the start function is the failure this
  // prevents.
  await as(UA, A);
  const entry = await rows(`select * from public.silo_mcp_catalog_entry('shipstation')`);
  for (const row of entry) {
    assert.equal(row.server_url, null);
    assert.equal(row.sign_in_route, 'not_available');
  }
});

await test('N: a vendor that will not let SILO in is OUT of the directory, not dimmed in it', async () => {
  // Blake, after pressing Canva and reaching a wall: "Remove incompatibility
  // ones". `active = false` is what takes a row out of silo_mcp_catalog_v,
  // which is the only thing the page reads.
  const refused = ['canva', 'aftership', 'shipstation', 'shippo', 'intercom',
                   'square', 'richpanel', 'omnisend', 'brevo', 'figma'];
  await asService();
  const rows_ = await rows(
    `select slug, active, sign_in_route, server_url, verified_note from public.silo_mcp_catalog
      where slug = any($1) order by slug`, [refused]);
  assert.equal(rows_.length, refused.length, 'the rows stay on file as the record of what was measured');
  for (const row of rows_) {
    assert.equal(row.active, false, `${row.slug} must be out of the directory`);
    assert.equal(row.sign_in_route, 'not_available', `${row.slug} must not be pressable either`);
    assert.equal(row.server_url, null, `${row.slug} must hold no address a sign-in could reach`);
    assert.ok(row.verified_note && /2026-12-05/.test(row.verified_note),
      `${row.slug} must say what was measured, and keep its address in prose for the day it works`);
  }

  await as(UA, A);
  const seen = await rows('select slug from public.silo_mcp_catalog_v where slug = any($1)', [refused]);
  assert.deepEqual(seen, [], 'and none of them reaches the page at all');
});

await test('N: Canva registered SILO and refused it anyway, and the row says so', async () => {
  // The reason this one needed a second migration: 20261205110000 kept it as
  // a working tile because its REGISTRATION accepted SILO's redirect. Pressing
  // it live showed the authorization endpoint refusing the client that
  // registration had just issued.
  await asService();
  const canva = await one('select verified_note from public.silo_mcp_catalog where slug = $1', ['canva']);
  assert.match(canva.verified_note, /echoes SILO's redirect back/);
  assert.match(canva.verified_note, /authorize then answers 400/);
});

await test('O: every listed vendor carries a logo file, and the page can read it', async () => {
  // Blake, on the live directory: "Would like to use these servers logos not
  // just a letter for directory design." The letters were never a design --
  // they are the fallback for a row with no mark, and every row had none.
  await as(UA, A);
  const all = await rows('select slug, icon_file from public.silo_mcp_catalog_v order by slug');
  // The fixture adds synthetic rows of its own; they are not vendors.
  const listed = all.filter((r) => !r.slug.startsWith('test-'));
  assert.ok(listed.length > 20, 'the directory should still be the whole directory');
  const without = listed.filter((r) => !r.icon_file).map((r) => r.slug);
  assert.ok(without.length <= 1,
    `at most one listed vendor may still be lettered, found: ${without.join(', ')}`);
  for (const row of listed) {
    if (!row.icon_file) continue;
    assert.match(row.icon_file, /^[a-z0-9][a-z0-9-]{0,48}\.(svg|png)$/,
      `${row.slug}: a row names a bare filename, never a path or a URL`);
  }
});

// ── 20261209233000 applied here, BEFORE the logo test below: that test
// fails on a file in v2/mcp-logos/ no catalog row asks for, and this
// migration is what adds the row for the one it ships.
const { readSharedText } = await import('../lib/shared-file-fragments.mjs');
const verify = readSharedText('verify');
const start = verify.indexOf("-- ── The header a connected server's credential travels in (20261209233000) ──");
assert.ok(start > 0, 'the auth-header check must be in the verify fragments');
const check = verify.slice(start, verify.indexOf(';', start) + 1);
const said = async () => Object.values(await one(check))[0];

await db.exec('reset role;');
assert.match(await said(), /^MISSING: .*20261209233000 not applied/,
  'before the migration the check says so, and does not abort the file');

let keys = await readFile(new URL('../../supabase/migrations/20261209233000_mcp_catalog_key_header.sql', import.meta.url), 'utf8');
const mutateKeys = (from, to) => {
  assert.ok(keys.includes(from), `mutation ${MUT}: pattern not found`);
  keys = keys.replace(from, to);
};
// MUTATE WHAT THE FILE SAYS NOW. This named the pre-review wording after
// review cycle 1 widened the CHECK, so it relaxed nothing and the suite
// failed on a missing pattern rather than on a missing guard -- a mutation
// indistinguishable from a working one. Found in review cycle 2. Both CHECKs
// are relaxed, because either alone leaves the other to raise.
if (MUT === 'keyheaderany') {
  const before = keys;
  keys = keys.split("    or (auth_header ~ '^[A-Za-z][A-Za-z0-9-]{1,40}$'\n        and lower(auth_header) not in ('authorization', 'content-type', 'accept',\n                                       'mcp-session-id', 'mcp-protocol-version',\n                                       'mcp-method', 'mcp-name'))")
    .join('    or true');
  assert.notEqual(keys, before, 'mutation keyheaderany: pattern not found');
  assert.ok(!keys.includes("'mcp-method', 'mcp-name'"), 'mutation keyheaderany: a CHECK was left standing');
}
if (MUT === 'keypeek') keys += '\ngrant select (auth_header) on public.silo_mcp_connections to authenticated;\n';
if (MUT === 'nokeyadopt') {
  mutateKeys("     and rtrim(c.server_url, '/') = rtrim(v_url, '/')", '     and false');
}
if (MUT === 'stickyslug') mutateKeys('         catalog_slug = case when v_moved then v_slug else catalog_slug end,',
  '         catalog_slug = coalesce(catalog_slug, v_slug),');
if (MUT === 'rederivealways') mutateKeys("  select rtrim(server_url, '/') is distinct from rtrim(v_url, '/') into v_moved",
  '  select true into v_moved');
if (MUT === 'anydocsurl') {
  mutateKeys("    docs_url is null or docs_url ~ '^https://[a-zA-Z0-9.-]+(:[0-9]+)?(/|$)'", '    true');
}
if (MUT === 'keyrouteplain') {
  mutateKeys("   'https://api.apparelmagic.com/mcp', 'paste_key', 'X-API-Key'",
    "   'https://api.apparelmagic.com/mcp', 'discover', 'X-API-Key'");
}
await db.exec(keys);
await db.exec(keys);               // apply_all_post_merge.sql re-runs it
assert.match(await said(), /^ok: /);

await test('O: the file every row names is one SILO actually ships', async () => {
  // A filename the page cannot resolve is a broken image, and the row would
  // look correct in the database while the tile fell back to letters. The
  // test that catches that has to read the repository, not the database.
  const { readdirSync } = await import('node:fs');
  const dir = new URL('../../v2/mcp-logos/', import.meta.url);
  const shipped = new Set(readdirSync(dir));
  await asService();
  const named = await rows(
    'select slug, icon_file from public.silo_mcp_catalog where icon_file is not null order by slug');
  assert.ok(named.length >= 30, 'the migration should have named a logo for nearly every vendor');
  for (const row of named) {
    assert.ok(shipped.has(row.icon_file),
      `${row.slug} names ${row.icon_file}, which is not in v2/mcp-logos/`);
  }
  // And nothing ships that no row asks for: an orphan file is dead weight in
  // every deploy and a sign the two halves drifted apart.
  const wanted = new Set(named.map((r) => r.icon_file));
  const orphans = [...shipped].filter((f) => !wanted.has(f));
  assert.deepEqual(orphans, [], 'every file in v2/mcp-logos/ must be named by a catalog row');
});

await test('O: a row cannot aim a tile anywhere but at a file SILO serves', async () => {
  // The CHECK is the guard that survives a bad seed, a restored backup, or a
  // person editing the catalog by hand.
  await asService();
  for (const bad of ['../../etc/passwd.svg', '/absolute.svg', 'https://evil.example/x.svg',
                     'Notion.SVG', 'notion.svg?x=1', 'notion.js']) {
    await assert.rejects(
      () => db.query('update public.silo_mcp_catalog set icon_file = $1 where slug = $2', [bad, 'notion']),
      /icon_file_name/,
      `${bad} must be refused by the column's own constraint`);
  }
});

await test('O: the schema check still answers on a database the migration has not reached', async () => {
  // Found by review cycle 1 on #1550. A COLUMN NAME is resolved when the
  // statement is planned, so `where icon_file ...` in a branch that never runs
  // still aborts the whole statement where the column does not exist yet --
  // and verify_v2_schema.sql's one production run is the drift check, whose
  // push-triggered run races the apply and meets exactly that state. An
  // aborted statement reports nothing at all, so the MISSING it should have
  // said is lost, and so is every other check in the same statement.
  const file = await readFile(new URL('../../supabase/verify_v2_schema.sql', import.meta.url), 'utf8');
  const start = file.indexOf("  'mcp directory: vendor logo files' as check_name");
  assert.ok(start > 0, 'the logo check must still be in verify_v2_schema.sql under that name');
  const statement = 'select\n' + file.slice(start, file.indexOf(';', start) + 1);

  const before = new PGlite();
  try {
    // The catalog as it stands BEFORE 20261205235000: the table and the view,
    // and no icon_file anywhere.
    await before.exec(`
      create table public.silo_mcp_catalog (
        slug text primary key, name text, active boolean default true,
        native_provider text, mark_path text, mark_hex text);
      create view public.silo_mcp_catalog_v as
        select c.slug, c.name, c.mark_path, c.mark_hex from public.silo_mcp_catalog c where c.active;
      insert into public.silo_mcp_catalog (slug, name) values ('notion', 'Notion');`);
    const answer = (await before.query(statement)).rows[0];
    assert.match(answer.status, /^MISSING/,
      'it must SAY the migration is owed, not abort the statement');
    assert.match(answer.status, /20261205235000/, 'and name the migration to run');
  } finally {
    await before.close();
  }
});

await test('P: Dropbox and Expensify refuse SILO, so they are out of the directory', async () => {
  // Blake, after the logos went live: "Logos look better still some alla nkt
  // letting us in". Both were among the five left UNCLASSIFIED on 2026-12-05
  // because the probe itself was blocked; re-run through the real sign-in
  // path they answered for themselves.
  const refused = ['dropbox', 'expensify'];
  await asService();
  const stored = await rows(
    `select slug, active, sign_in_route, server_url, verified_note from public.silo_mcp_catalog
      where slug = any($1) order by slug`, [refused]);
  assert.equal(stored.length, refused.length, 'the rows stay on file as the record of what was measured');
  for (const row of stored) {
    assert.equal(row.active, false, `${row.slug} must be out of the directory`);
    assert.equal(row.sign_in_route, 'not_available', `${row.slug} must not be pressable`);
    assert.equal(row.server_url, null, `${row.slug} must hold no address a sign-in could reach`);
    assert.ok(row.verified_note && /2026-12-06/.test(row.verified_note),
      `${row.slug} must say what was measured, in the vendor's own words`);
  }

  await as(UA, A);
  const seen = await rows('select slug from public.silo_mcp_catalog_v where slug = any($1)', [refused]);
  assert.deepEqual(seen, [], 'and neither reaches the page at all');
});

await test('P: the entry function will not hand either of them to a sign-in', async () => {
  // The page is not the boundary: the start function reads the address from
  // the catalog, so the refusal has to hold in the database too.
  await as(UA, A);
  for (const slug of ['dropbox', 'expensify']) {
    const entry = await rows('select * from public.silo_mcp_catalog_entry($1)', [slug]);
    for (const row of entry) {
      assert.equal(row.server_url, null, `${slug} must offer no address`);
      assert.equal(row.sign_in_route, 'not_available', `${slug} must not be pressable`);
    }
  }
});

await test('P: Expensify registered SILO and refused it anyway, and the row says so', async () => {
  // The distinction that cost this project four PRs: a successful
  // registration is not permission. Expensify echoes SILO's redirect back at
  // 200 and then answers 400 at authorize for the client it just issued.
  await asService();
  const row = await one('select verified_note from public.silo_mcp_catalog where slug = $1', ['expensify']);
  assert.match(row.verified_note, /ECHOES SILO's redirect back/);
  assert.match(row.verified_note, /redirect_uri host is not permitted/);
  const dbx = await one('select verified_note from public.silo_mcp_catalog where slug = $1', ['dropbox']);
  assert.match(dbx.verified_note, /pre-registered MCP\s+trusted partners/);
  assert.match(dbx.verified_note, /Confirmed with curl/,
    'a 403 to a probe is not a verdict until it is checked another way');
});

await test('Q: the twelve apps measured on 2026-12-06 are in the directory and pressable', async () => {
  // Blake: "Add capable connectors to library", trimmed to what a Shopify
  // brand runs on. A row only belongs here if a person pressing Sign in
  // lands on that vendor's own login -- which is measured by FOLLOWING the
  // authorize URL, not by the vendor advertising a mechanism and not by a
  // registration succeeding (Canva and Expensify both did that and refused).
  const ADDED = ['mercury', 'wise', 'mollie', 'avalara', 'attio', 'wix',
                 'basecamp', 'monday', 'airtable', 'miro', 'calcom'];
  await as(UA, A);
  const seen = await rows(
    `select slug, sign_in_route, server_url, icon_file, category
       from public.silo_mcp_catalog_v where slug = any($1) order by slug`, [ADDED]);
  assert.equal(seen.length, ADDED.length,
    `every added vendor must reach the directory, got ${seen.map((r) => r.slug).join(', ')}`);
  for (const row of seen) {
    assert.equal(row.sign_in_route, 'discover', `${row.slug} is pressable`);
    assert.match(row.server_url, /^https:\/\//, `${row.slug} carries its own https address`);
    assert.ok(row.icon_file, `${row.slug} carries a logo, not letters`);
  }
  // Placed in the groups the directory already has, so the page gains rows
  // and not a new shape.
  const known = new Set(['Money and books', 'Customers and support', 'Site and data', 'Work and files']);
  for (const row of seen) assert.ok(known.has(row.category), `${row.slug}: ${row.category} is an existing group`);
});

await test('Q: Stripe comes back from listed-only, and keeps its history', async () => {
  // 20261205090000 listed it as having "a server but no open registration".
  // It registers now. The row is UPDATED rather than re-inserted, so the slug
  // and the record of the earlier check survive the change.
  await as(UA, A);
  const tile = await one(
    `select sign_in_route, server_url, icon_file from public.silo_mcp_catalog_v where slug = 'stripe'`);
  assert.ok(tile, 'Stripe is in the directory');
  // verified_note is not a tile field -- the page never shows it -- so the
  // record of the earlier check is read from the table itself.
  await asService();
  const row = { ...tile, ...(await one(
    `select verified_note, verified_at from public.silo_mcp_catalog where slug = 'stripe'`)) };
  assert.equal(row.sign_in_route, 'discover');
  assert.equal(row.server_url, 'https://mcp.stripe.com');
  assert.equal(row.icon_file, 'stripe.svg');
  assert.match(row.verified_note, /2026-12-06/, 'the note records the day it was re-probed');
  assert.match(row.verified_note, /not connectable on 2026-12-05|no open registration/,
    'and keeps why it was listed-only before');
});

await test('Q: the entry function hands each new vendor its own address', async () => {
  // The address a sign-in uses comes from the catalog under the caller's own
  // rights, never from the page. A row that cannot be handed over is a tile
  // that cannot be pressed, whatever the directory shows.
  await as(UA, A);
  for (const slug of ['stripe', 'mercury', 'airtable', 'calcom']) {
    const entry = await one('select * from public.silo_mcp_catalog_entry($1)', [slug]);
    assert.ok(entry, `${slug} is handed to a sign-in`);
    assert.match(entry.server_url, /^https:\/\//, `${slug} hands over its https address`);
  }
});

await test('Q: monday is handed the MCP server, not its web login', async () => {
  // The fault this guards was invisible to every other check: the row was
  // present, active, pressable and carried a logo, and the only thing wrong
  // with it was WHERE it pointed. https://mcp.monday.com/sse redirects a GET
  // to monday's /users/sign_in and sends no WWW-Authenticate at all; the MCP
  // resource is /mcp, which is what the server's own protected-resource
  // document names. A token minted for the resource and presented to the web
  // app comes back 401, so a wrong address reads exactly like an expired
  // sign-in -- the report is one step away from the fault.
  await as(UA, A);
  const tile = await one(
    `select server_url, sign_in_route from public.silo_mcp_catalog_v where slug = 'monday'`);
  assert.ok(tile, 'monday is still in the directory');
  assert.equal(tile.server_url, 'https://mcp.monday.com/mcp');
  assert.equal(tile.sign_in_route, 'discover', 'and is still pressable');
  // The address a sign-in uses comes from the function, not from the tile, so
  // the correction has to reach it too.
  const entry = await one('select * from public.silo_mcp_catalog_entry($1)', ['monday']);
  assert.equal(entry.server_url, 'https://mcp.monday.com/mcp');
  // The record of the correction survives, the way Stripe's did.
  await asService();
  const row = await one(
    `select verified_note, verified_at from public.silo_mcp_catalog where slug = 'monday'`);
  assert.match(row.verified_note, /\/sse/, 'the note says what it used to point at');
  assert.equal(new Date(row.verified_at).toISOString().slice(0, 10), '2026-12-07');
});

await test('R: the remembered MCP dialect belongs to the service role alone, and is one of two words', async () => {
  // 20261208090000. The note silo-action-run keeps about which dialect a
  // server speaks lives on the table that holds credentials, so the one thing
  // that must not happen is a browser role reading or setting it.
  const { readSharedText } = await import('../lib/shared-file-fragments.mjs');
  const verify = readSharedText('verify');
  const start = verify.indexOf('-- ── MCP dialect remembered per connection (20261208090000) ──');
  assert.ok(start > 0, 'the dialect check must be in the verify fragments');
  const check = verify.slice(start, verify.indexOf(';', start) + 1);
  const said = async () => Object.values(await one(check))[0];

  await db.exec('reset role;');
  assert.match(await said(), /^MISSING: .*20261208090000 not applied/, 'before the migration the check says so, and does not abort');

  let dialect = await readFile(new URL('../../supabase/migrations/20261208090000_silo_mcp_connection_protocol_dialect.sql', import.meta.url), 'utf8');
  if (MUT === 'dialectpeek') dialect += '\ngrant select (protocol_dialect) on public.silo_mcp_connections to authenticated;\n';
  if (MUT === 'dialectany') {
    const from = "check (protocol_dialect is null or protocol_dialect in ('modern', 'legacy'))";
    assert.ok(dialect.includes(from), 'mutation dialectany: pattern not found');
    dialect = dialect.replace(from, 'check (true)');
  }
  await db.exec(dialect);
  await db.exec(dialect);
  assert.match(await said(), /^ok: /);

  await asService();
  const id = (await one(
    `insert into public.silo_mcp_connections (company_entity_id, label, server_url, auth_token, owner_user_id)
     values ($1, 'Dialect probe', 'https://mcp.example/mcp', 't', $2) returning id`, [A, UA])).id;
  await db.query(`update public.silo_mcp_connections set protocol_dialect = 'modern', protocol_dialect_at = now() where id = $1`, [id]);
  assert.match(String(await fails(`update public.silo_mcp_connections set protocol_dialect = 'newest' where id = $1`, [id])),
    /protocol_dialect_check/, 'only the two words the client knows');

  await as(UA, A);
  assert.match(String(await fails('select protocol_dialect from public.silo_mcp_connections')), /permission denied/);
  assert.match(String(await fails(`update public.silo_mcp_connections set protocol_dialect = 'legacy'`)), /permission denied/);
  const view = await rows('select * from public.silo_mcp_connections_v where id = $1', [id]);
  assert.equal(view.length, 1, 'the owner still sees their connection');
  assert.ok(!('protocol_dialect' in view[0]), 'and the view does not carry the note');
  await db.exec('reset role;');

  // The drift check that runs on production after every merge: every column
  // of a column-granted table is granted or deliberately withheld. 20261208090000
  // shipped these two columns as neither, and nothing here ran that check, so it
  // was first seen as CRITICAL on main. It is run here against this schema, so a
  // column added to this table without a decision fails before the merge.
  const gStart = verify.indexOf('with withheld(table_name, column_name) as (');
  assert.ok(gStart > 0, 'the column-grant check must be in the verify file');
  let grants = verify.slice(gStart, verify.indexOf('end as status;', gStart) + 'end as status'.length);
  if (MUT === 'dialectundecided') grants = grants.replace("('silo_mcp_connections','protocol_dialect'),", '');
  assert.equal((await one(grants)).status, 'ok', 'no column of the connections table is left undecided');
});

await test('S: a credential may travel in the vendor’s own header, and a key route is storable', async () => {
  // 20261209233000. Measured on the real server, with no credential: one ERP
  // answers an unauthenticated call by naming four headers it accepts, and a
  // made-up value in each gets a DIFFERENT refusal -- its Authorization:
  // Bearer and its X-API-Key are separate validators. So which header a
  // credential travels in is a fact about the vendor and lives on its row.

  const { readSharedText } = await import('../lib/shared-file-fragments.mjs');
  const verify = readSharedText('verify');

  // A header TOKEN, never a value, never a second header, and never the one
  // the client sets itself.
  await asService();
  for (const bad of ['X-API-Key: v', 'X API Key', 'Authorization', 'authorization', '', 'X'.repeat(64),
                     // The client's own headers: a row naming one would
                     // overwrite it with the credential, not add a header.
                     'Content-Type', 'accept', 'MCP-Protocol-Version', 'mcp-session-id',
                     'Mcp-Method', 'mcp-name']) {
    assert.match(String(await fails(
      `insert into public.silo_mcp_catalog (slug, name, category, server_url, sign_in_route, auth_header, sort)
       values ('bad-header', 'Bad', 'Work and files', 'https://mcp.example.com/bad', 'paste_key', $1, 900)`, [bad])),
      /auth_header_name/, `a row must not carry the header ${JSON.stringify(bad)}`);
  }
  assert.match(String(await fails(
    `insert into public.silo_mcp_connections (company_entity_id, label, server_url, auth_token, owner_user_id, auth_header)
     values ($1, 'Bad header', 'https://mcp.example.com/bad', 't', $2, 'X API Key')`, [A, UA])),
    /auth_header_name/, 'and neither may a connection');

  // The vendor measured on 2026-12-09, as DATA: pressable, on the key route,
  // with the header its own 401 named.
  const am = await one(`select sign_in_route, auth_header, server_url, active, icon_file, category
                          from public.silo_mcp_catalog where slug = 'apparelmagic'`);
  assert.equal(am.sign_in_route, 'paste_key');
  assert.equal(am.auth_header, 'X-API-Key');
  assert.equal(am.server_url, 'https://api.apparelmagic.com/mcp');
  assert.equal(am.active, true);
  assert.equal(am.icon_file, 'apparelmagic.png');
  const listed = await rows(`select slug from public.silo_mcp_catalog_v where slug = 'apparelmagic'`);
  assert.equal(listed.length, 1, 'it is a tile, not a listed-only row');

  // A pasted connection whose ADDRESS is a listed vendor's address is that
  // vendor's connection: it takes the header the vendor wants and the slug
  // that draws its logo. Without that, a key pasted here would go out as a
  // bearer token and be refused however right it is.
  await as(UA, A);
  const id = (await one(`select public.silo_mcp_connection_save(null, 'ApparelMagic',
    'https://api.apparelmagic.com/mcp/', array[]::text[], array[]::text[], 'am-key', false, false) as id`)).id;
  await asService();
  const saved = await one('select auth_header, catalog_slug from public.silo_mcp_connections where id = $1', [id]);
  assert.equal(saved.auth_header, 'X-API-Key', 'the key must travel in the header that vendor named');
  assert.equal(saved.catalog_slug, 'apparelmagic', 'and the row is adopted by its directory entry');

  // A server SILO does not list is exactly what it was before this existed.
  await as(UA, A);
  const own = (await one(`select public.silo_mcp_connection_save(null, 'Our own',
    'https://mcp.internal.example/mcp', array[]::text[], array[]::text[], 'k', false, false) as id`)).id;
  await asService();
  const ownRow = await one('select auth_header, catalog_slug from public.silo_mcp_connections where id = $1', [own]);
  assert.equal(ownRow.auth_header, null, 'an unlisted server still gets Authorization: Bearer');
  assert.equal(ownRow.catalog_slug, null);

  // An EDIT follows the address too: a stale header is a refused call nobody
  // can diagnose.
  await as(UA, A);
  await db.query(`select public.silo_mcp_connection_save($1, 'Our own',
    'https://api.apparelmagic.com/mcp', array[]::text[], array[]::text[], null, false, false)`, [own]);
  await asService();
  assert.equal((await one('select auth_header from public.silo_mcp_connections where id = $1', [own])).auth_header,
    'X-API-Key', 'moving a connection onto a listed address takes that vendor’s header');
  await as(UA, A);
  await db.query(`select public.silo_mcp_connection_save($1, 'Our own',
    'https://mcp.internal.example/mcp', array[]::text[], array[]::text[], null, false, false)`, [own]);
  await asService();
  assert.equal((await one('select auth_header from public.silo_mcp_connections where id = $1', [own])).auth_header,
    null, 'and moving it away drops back to the default');

  // AN ORDINARY SAVE IS NOT A MOVE. Turning a connection on, or choosing its
  // tools, calls this with the address the row already holds -- and two live
  // states make re-deriving there destructive: a connection made against an
  // address the catalog has since corrected (20261207043000 moved monday's
  // and deliberately left existing connections alone), and one to a vendor
  // whose row is now inactive. Found in review cycle 2.
  await asService();
  await db.query(`update public.silo_mcp_connections
                     set server_url = 'https://api.apparelmagic.com/old',
                         catalog_slug = 'apparelmagic', auth_header = 'X-API-Key'
                   where id = $1`, [id]);
  await as(UA, A);
  await db.query(`select public.silo_mcp_connection_save($1, 'ApparelMagic',
    'https://api.apparelmagic.com/old', array['list_orders']::text[], array[]::text[], null, true, false)`, [id]);
  await asService();
  const unmoved = await one('select auth_header, catalog_slug, enabled from public.silo_mcp_connections where id = $1', [id]);
  assert.equal(unmoved.auth_header, 'X-API-Key', 'turning a connection on must not drop the header its key travels in');
  assert.equal(unmoved.catalog_slug, 'apparelmagic', '...nor the row carrying its corrected address');
  assert.equal(unmoved.enabled, true);

  // A FRESH KEY CLEARS THE REFUSAL THAT ASKED FOR IT. The OAuth callback does
  // this; a pasted key is the same event, and without it the row reads
  // "Connected" with "Sign in again" in red underneath. Found in cycle 2.
  await asService();
  await db.query(`update public.silo_mcp_connections
                     set needs_reauth = true, last_error = 'Sign in again to reconnect this app.'
                   where id = $1`, [id]);
  await as(UA, A);
  await db.query(`select public.silo_mcp_connection_save($1, 'ApparelMagic',
    'https://api.apparelmagic.com/old', array['list_orders']::text[], array[]::text[], 'am-key-2', true, false)`, [id]);
  await asService();
  const rekeyed = await one('select needs_reauth, last_error from public.silo_mcp_connections where id = $1', [id]);
  assert.equal(rekeyed.needs_reauth, false);
  assert.equal(rekeyed.last_error, null, 'a fresh key clears the line that asked for it');

  // Back to the vendor's real address for what follows.
  await as(UA, A);
  await db.query(`select public.silo_mcp_connection_save($1, 'ApparelMagic',
    'https://api.apparelmagic.com/mcp', array['list_orders']::text[], array[]::text[], null, true, false)`, [id]);

  // THE SLUG FOLLOWS THE ADDRESS TOO. mcp-oauth-start reads a connection's
  // server address off its catalog row, so a sticky slug on a connection
  // moved to the customer's own server would silently move it back to the
  // vendor at the next sign-in. Found in review.
  await asService();
  assert.equal((await one('select catalog_slug from public.silo_mcp_connections where id = $1', [own])).catalog_slug,
    null, 'a connection moved off a listed address carries no vendor slug');

  // A docs link is the one catalog value the page puts in an href.
  for (const bad of ['javascript:alert(1)', 'http://apparelmagic.example/keys', '/keys', 'data:text/html,x']) {
    assert.match(String(await fails(
      `update public.silo_mcp_catalog set docs_url = $1 where slug = 'apparelmagic'`, [bad])),
      /docs_url_https/, `a row must not link to ${bad}`);
  }

  // How the token travels is not the browser's business, and the view does
  // not carry it.
  await as(UA, A);
  assert.match(String(await fails('select auth_header from public.silo_mcp_connections')), /permission denied/);
  const view = await rows('select * from public.silo_mcp_connections_v where id = $1', [id]);
  assert.equal(view.length, 1);
  assert.ok(!('auth_header' in view[0]), 'the page draws a row without it');
  await db.exec('reset role;');

  // And the column-grant drift check: a new column on a column-granted table
  // is granted or deliberately withheld. This is the check that found
  // 20261208090000's two columns on main rather than before the merge.
  const gStart = verify.indexOf('with withheld(table_name, column_name) as (');
  assert.ok(gStart > 0, 'the column-grant check must be in the verify file');
  let grants = verify.slice(gStart, verify.indexOf('end as status;', gStart) + 'end as status'.length);
  if (MUT === 'keyundecided') grants = grants.replace("    ('silo_mcp_connections','auth_header')", "    ('silo_mcp_connections','protocol_dialect')");
  assert.equal((await one(grants)).status, 'ok', 'no column of the connections table is left undecided');
});
