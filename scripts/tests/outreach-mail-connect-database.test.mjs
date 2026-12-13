// 20261213010000_outreach_mail_connect.sql on real PostgreSQL (PGlite),
// applied TWICE the way apply_all_post_merge.sql re-runs a file.
//
// What this proves:
//   A  a sign-in may now return to Affiliate Studio, and still only to a page
//      SILO lists -- never a path somebody put in the request
//   B  what a vendor can do for SILO's features is catalog DATA: Gmail offers
//      send_email, and a word SILO does not know is refused
//
// Mutations (CI runs each and requires the suite to FAIL):
//   MAIL_CONNECT_MUTATION=nopage     the return-page check still leaves Studio out
//   MAIL_CONNECT_MUTATION=anyoffer   any word may be put in offers
//   MAIL_CONNECT_MUTATION=nooffer    Gmail is not tagged as sending email
//
// Run: node --test scripts/tests/outreach-mail-connect-database.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.MAIL_CONNECT_MUTATION || '';
if (MUT && !['nopage', 'anyoffer', 'nooffer'].includes(MUT)) throw new Error(`unknown mutation ${MUT}`);

const db = new PGlite();
// The two tables as 20261205073000 left them, with only the columns in play.
await db.exec(`
create table public.silo_mcp_oauth_states (
  nonce text primary key,
  return_page text not null default 'silo-chat'
    constraint silo_mcp_oauth_states_return_page check (return_page in ('silo-chat', 'integrations')));
create table public.silo_mcp_catalog (slug text primary key, name text not null);
insert into public.silo_mcp_catalog (slug, name) values ('gmail', 'Gmail'), ('linear', 'Linear');
`);

let sql = await readFile(new URL('../../supabase/migrations/20261213010000_outreach_mail_connect.sql', import.meta.url), 'utf8');
const mutate = (from, to) => {
  if (!sql.includes(from)) throw new Error(`mutation ${MUT} no longer matches the migration`);
  sql = sql.replace(from, to);
};
if (MUT === 'nopage') mutate("check (return_page in ('silo-chat', 'integrations', 'affiliates'));", "check (return_page in ('silo-chat', 'integrations'));");
if (MUT === 'anyoffer') mutate("check (offers <@ array['send_email']::text[]);", 'check (true);');
if (MUT === 'nooffer') mutate("   set offers = array['send_email']\n", "   set offers = '{}'\n");

await db.exec(sql);
await db.exec(sql);   // idempotent: a re-run changes nothing and raises nothing

const fails = async (q) => { try { await db.query(q); return null; } catch (e) { return String(e.message || e); } };

test('a sign-in may return to Affiliate Studio', async () => {
  assert.equal(await fails("insert into public.silo_mcp_oauth_states (nonce, return_page) values ('n1', 'affiliates')"), null);
});

test('and still only to a page SILO lists', async () => {
  assert.match(await fails("insert into public.silo_mcp_oauth_states (nonce, return_page) values ('n2', 'https://evil.example/')") || '', /return_page/);
  assert.equal(await fails("insert into public.silo_mcp_oauth_states (nonce, return_page) values ('n3', 'integrations')"), null);
});

test('Gmail is tagged as sending email, and nothing else is', async () => {
  const { rows } = await db.query('select slug, offers from public.silo_mcp_catalog order by slug');
  assert.deepEqual(rows, [{ slug: 'gmail', offers: ['send_email'] }, { slug: 'linear', offers: [] }]);
});

test('a word SILO does not know cannot go in offers', async () => {
  assert.match(await fails("update public.silo_mcp_catalog set offers = array['send_sms'] where slug = 'linear'") || '', /offers_known/);
});
