// scripts/tests/affiliate-code-link-pause-database.test.mjs
//
// 20261217223500 on real PostgreSQL (PGlite), applied TWICE the way
// apply_all_post_merge.sql re-runs it, against stand-ins for the two live
// functions it rewrites -- because the columns alone change nothing: the fix
// is the portal feed PICKING differently, and that is text surgery on a
// definition that may have been hand-applied.
//
// What this proves:
//   A  the columns, the one-link-code index and the trigger exist, and the
//      migration is re-runnable (applied twice, same result)
//   B  the fault itself: a replacement code added today with an EARLIER start
//      date beats the code it replaced -- the old `starts_on desc` rule put
//      the old code first
//   C  a named link code (is_link_code) beats the newest one
//   D  naming one clears the last, so a rep's links are never claimed twice
//      and the unique index is never violated by two screens
//   E  a code paused on its own is out of the feed, and retired/out-of-window
//      codes stay out as before
//   F  the rep's statement carries paused_at and is_link_code, so the portal
//      can say why a code stopped working
//   G  the migration REFUSES a definition it does not recognise instead of
//      guessing (drifted function), and does nothing on a second run
//   H  the production verify_v2_schema.d fragment reads clean
//   I  the one rule, in all three copies: the SQL ordering, pickLinkCode in
//      the edge functions and linkCodeRow in Studio agree on the same cases
//
// Mutations (CI runs each and requires the suite to FAIL):
//   LINKCODE_DB_MUTATION=startsorder   the feed goes back to starts_on desc
//   LINKCODE_DB_MUTATION=nopausefilter a paused code is still offered
//   LINKCODE_DB_MUTATION=notrigger     naming a link code leaves the old one
//   LINKCODE_DB_MUTATION=noindex       two codes may claim one rep's links
//   LINKCODE_DB_MUTATION=jsstarts      the JS rule picks by start date

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const MUT = process.env.LINKCODE_DB_MUTATION || '';
const ROOT = new URL('../../', import.meta.url);
const db = new PGlite();
const CO = '11111111-1111-1111-1111-111111111111';
const PROG = 'aaaaaaaa-0000-4000-8000-000000000001';
const AFF = 'cccccccc-0000-4000-8000-000000000001';
const HASH = 'a'.repeat(64);

const q = async (sql) => (await db.query(sql)).rows;
let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log(`ok - ${name}`); }

await db.exec(`
create table public.entities (id uuid primary key);
create table public.profiles (id uuid primary key);
insert into public.entities (id) values ('${CO}');

create table public.affiliates (
  id uuid primary key,
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null,
  display_name text not null,
  status text not null default 'active'
);
insert into public.affiliates (id, company_entity_id, program_id, display_name)
values ('${AFF}', '${CO}', '${PROG}', 'Rep');

-- The columns this migration adds to, as they are in 20261110084000 and after.
create table public.affiliate_codes (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id uuid not null,
  affiliate_id uuid not null references public.affiliates(id) on delete cascade,
  code text not null,
  starts_on date not null,
  ends_on date,
  status text not null default 'active' check (status in ('active','retired','pending')),
  created_at timestamptz not null default now()
);

create table public.affiliate_access_tokens (
  token_hash text primary key,
  company_entity_id uuid not null,
  program_id uuid not null,
  affiliate_id uuid not null,
  purpose text not null,
  revoked_at timestamptz,
  expires_at timestamptz not null
);
insert into public.affiliate_access_tokens values ('${HASH}', '${CO}', '${PROG}', '${AFF}', 'portal', null, now() + interval '1 day');

create function public.silo_company_timezone(p_company_entity_id uuid) returns text
  language sql stable as $$ select 'UTC'::text $$;

-- Stand-ins for the two LIVE functions the migration rewrites: the fragments
-- it edits, copied exactly from production, inside definitions of their own.
create function public.affiliate_portal_feed(p_token_hash text) returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $function$
declare
  v_tok   record;
  v_today date;
begin
  select t.company_entity_id, t.program_id, t.affiliate_id into v_tok
    from public.affiliate_access_tokens t
   where t.token_hash = p_token_hash
     and t.purpose in ('portal', 'preview')
     and t.revoked_at is null
     and t.expires_at > now();
  if not found then
    return null;
  end if;
  v_today := (now() at time zone public.silo_company_timezone(v_tok.company_entity_id))::date;
  return jsonb_build_object(
    'codes', (
      select coalesce(jsonb_agg(c.code order by c.starts_on desc, c.code), '[]'::jsonb)
        from public.affiliate_codes c
       where c.company_entity_id = v_tok.company_entity_id
         and c.affiliate_id = v_tok.affiliate_id
         and c.status = 'active'
         and c.starts_on <= v_today
         and (c.ends_on is null or c.ends_on >= v_today)));
end;
$function$;

create function public.affiliate_portal_statement(p_token_hash text) returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $function$
declare
  v_tok record;
begin
  select t.* into v_tok from public.affiliate_access_tokens t where t.token_hash = p_token_hash;
  if not found then
    raise exception 'affiliate_portal_statement: link is not valid' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'codes', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'code', c.code, 'starts_on', c.starts_on, 'ends_on', c.ends_on,
               'status', c.status) order by c.starts_on desc), '[]'::jsonb)
        from public.affiliate_codes c
       where c.company_entity_id = v_tok.company_entity_id
         and c.affiliate_id = v_tok.affiliate_id));
end;
$function$;
`);

let MIG = await readFile(new URL('supabase/migrations/20261217223500_affiliate_code_link_and_pause.sql', ROOT), 'utf8');
const bite = (what, from, to) => {
  if (!MIG.includes(from)) { console.error(`mutation ${MUT} could not find its target`); process.exit(2); }
  MIG = MIG.replace(from, to);
};
if (MUT === 'startsorder') bite(MUT, "new_order constant text := 'order by c.is_link_code desc, c.created_at desc, c.code';", "new_order constant text := 'order by c.starts_on desc, c.is_link_code desc, c.code';");
if (MUT === 'nopausefilter') bite(MUT, "new_live  constant text := 'and c.status = ''active'' and c.paused_at is null';", "new_live  constant text := 'and c.status = ''active'' and (c.paused_at is null or true)';");
if (MUT === 'notrigger') bite(MUT, 'create trigger affiliate_codes_one_link_code_trg', 'create trigger affiliate_codes_one_link_code_trg_off');
if (MUT === 'noindex') bite(MUT, 'create unique index if not exists affiliate_codes_link_code_idx', 'create index if not exists affiliate_codes_link_code_idx');

// Applied TWICE, the way the rebuild re-runs it.
await db.exec(MIG);
await db.exec(MIG);

const codes = async () => JSON.parse((await q(`select public.affiliate_portal_feed('${HASH}') ->> 'codes' as c`))[0].c);
const add = async (code, { starts = '2026-12-01', ends = null, status = 'active', created = null, paused = null, link = false } = {}) =>
  (await q(`insert into public.affiliate_codes (company_entity_id, program_id, affiliate_id, code, starts_on, ends_on, status, created_at, paused_at, is_link_code)
            values ('${CO}', '${PROG}', '${AFF}', '${code}', date '${starts}', ${ends ? `date '${ends}'` : 'null'}, '${status}',
                    ${created ? `timestamptz '${created}'` : 'now()'}, ${paused ? `timestamptz '${paused}'` : 'null'}, ${link})
            returning id`))[0].id;

await test('A  columns, index and trigger are there after two applies', async () => {
  const cols = await q(`select attname from pg_attribute where attrelid = 'public.affiliate_codes'::regclass and attname in ('is_link_code','paused_at') and not attisdropped`);
  assert.equal(cols.length, 2, 'both columns');
  const idx = await q(`select indisunique, pg_get_expr(indpred, indrelid) as pred from pg_index
                        where indrelid = 'public.affiliate_codes'::regclass
                          and indexrelid::regclass::text like '%affiliate_codes_link_code_idx%'`);
  assert.equal(idx.length, 1, 'the index exists');
  assert.equal(idx[0].indisunique, true, 'and it is UNIQUE: one named link code per rep');
  assert.match(String(idx[0].pred), /is_link_code/, 'partial, so the other codes are unconstrained');
  const trg = await q(`select tgname from pg_trigger where tgrelid = 'public.affiliate_codes'::regclass and tgname = 'affiliate_codes_one_link_code_trg' and not tgisinternal`);
  assert.equal(trg.length, 1, 'the one-link-code trigger is attached');
});

await test('B  the fault: a replacement added today, starting EARLIER, is the link code', async () => {
  // Exactly the shape that sent a rep the wrong code: the old code starts
  // Dec 16, the replacement is adopted on the 17th but has run in the store
  // since the 10th.
  await add('OLDCODE', { starts: '2026-12-16', created: '2026-12-16 22:23:42+00' });
  await add('NEWCODE', { starts: '2026-12-10', created: '2026-12-17 22:09:48+00' });
  assert.deepEqual(await codes(), ['NEWCODE', 'OLDCODE'], 'the newest ADDED code leads, so the portal hands out the replacement');
});

await test('C  a named link code beats the newest one', async () => {
  await q(`update public.affiliate_codes set is_link_code = true where code = 'OLDCODE'`);
  assert.deepEqual(await codes(), ['OLDCODE', 'NEWCODE'], 'the brand\'s choice wins');
});

await test('D  naming one clears the last, and two can never claim the links', async () => {
  await q(`update public.affiliate_codes set is_link_code = true where code = 'NEWCODE'`);
  const named = await q(`select code from public.affiliate_codes where is_link_code order by code`);
  assert.deepEqual(named.map((r) => r.code), ['NEWCODE'], 'the old one was cleared by the database, not by the screen');
  assert.deepEqual(await codes(), ['NEWCODE', 'OLDCODE']);
  // And the index is the backstop if the trigger is ever dropped.
  await q(`alter table public.affiliate_codes disable trigger affiliate_codes_one_link_code_trg`);
  let refused = false;
  try { await db.exec(`update public.affiliate_codes set is_link_code = true where code = 'OLDCODE'`); }
  catch { refused = true; }
  await q(`alter table public.affiliate_codes enable trigger affiliate_codes_one_link_code_trg`);
  assert.equal(refused, true, 'the unique index refuses a second link code');
});

await test('E  paused, retired and out-of-window codes are not offered', async () => {
  await q(`update public.affiliate_codes set paused_at = now() where code = 'NEWCODE'`);
  assert.deepEqual(await codes(), ['OLDCODE'], 'a code paused on its own drops out, even though it is NAMED');
  await add('ENDED', { starts: '2026-01-01', ends: '2026-02-01', created: '2026-12-17 23:00:00+00' });
  await add('WAITING', { starts: '2026-12-01', status: 'pending', created: '2026-12-17 23:00:00+00' });
  await add('RETIRED', { starts: '2026-12-01', status: 'retired', created: '2026-12-17 23:00:00+00' });
  assert.deepEqual(await codes(), ['OLDCODE'], 'and the old rules still hold');
  await q(`update public.affiliate_codes set paused_at = null where code = 'NEWCODE'`);
});

await test('F  the rep\'s statement carries the pause and the link code', async () => {
  const row = (await q(`select public.affiliate_portal_statement('${HASH}') -> 'codes' as c`))[0].c;
  const named = row.find((c) => c.code === 'NEWCODE');
  assert.equal(named.is_link_code, true, 'the portal can mark the code in their link');
  assert.ok('paused_at' in named, 'and say when a code is paused');
});

await test('G  a definition it does not recognise is refused, not guessed', async () => {
  const other = new PGlite();
  await other.exec(`
    create table public.affiliate_codes (id uuid primary key, company_entity_id uuid, affiliate_id uuid, code text, starts_on date, ends_on date, status text, created_at timestamptz);
    create function public.affiliate_portal_feed(p_token_hash text) returns jsonb language sql stable as $$ select '{}'::jsonb $$;
    create function public.affiliate_portal_statement(p_token_hash text) returns jsonb language sql stable as $$ select '{}'::jsonb $$;
  `);
  let why = null;
  try { await other.exec(MIG); } catch (e) { why = String(e.message || e); }
  assert.match(String(why), /expected one/, 'it names what it expected instead of rewriting a function it does not know');
  await other.close();
});

await test('H  the production verify fragment reads clean', async () => {
  const sql = await readFile(new URL('supabase/verify_v2_schema.d/affiliate_code_link_and_pause.sql', ROOT), 'utf8');
  const [row] = await q(sql.replace(/;\s*$/, ''));
  assert.equal(row.affiliate_code_link_and_pause, 'ok', 'the check that runs on production agrees');
});

await test('I  one rule: the SQL, the edge functions and Studio agree', async () => {
  let coreSrc = await readFile(new URL('v2/affiliates/studio-core.js', ROOT), 'utf8');
  if (MUT === 'jsstarts') {
    const from = "const ay = String(a.created_at || ''); const by = String(b.created_at || '');";
    const core = coreSrc.includes("const rank = (c) => [c.is_link_code ? 0 : 1, String(c.created_at || ''), String(c.code || '')];");
    if (!core) { console.error(`mutation ${MUT} could not find its target`); process.exit(2); }
    coreSrc = coreSrc.replace("const rank = (c) => [c.is_link_code ? 0 : 1, String(c.created_at || ''), String(c.code || '')];",
                              "const rank = (c) => [c.is_link_code ? 0 : 1, String(c.starts_on || ''), String(c.code || '')];");
    void from;
  }
  const { linkCodeRow } = await import(`data:text/javascript;base64,${Buffer.from(coreSrc).toString('base64')}`);
  const { pickLinkCode } = await import(new URL('supabase/functions/affiliate-invite/affiliate-mail.mjs', ROOT));
  const today = '2026-12-17';
  const rows = [
    { code: 'OLDCODE', status: 'active', starts_on: '2026-12-16', ends_on: null, created_at: '2026-12-16T22:23:42Z', is_link_code: false, paused_at: null },
    { code: 'NEWCODE', status: 'active', starts_on: '2026-12-10', ends_on: null, created_at: '2026-12-17T22:09:48Z', is_link_code: false, paused_at: null },
  ];
  const sqlPick = async () => (await codes())[0];
  assert.equal(linkCodeRow(rows, today)?.code, 'NEWCODE', 'Studio picks the replacement');
  assert.equal(pickLinkCode(rows, today)?.code, 'NEWCODE', 'and so does the mail the rep gets');
  assert.equal(await sqlPick(), 'NEWCODE', 'and the portal feed');
  const named = rows.map((r) => ({ ...r, is_link_code: r.code === 'OLDCODE' }));
  assert.equal(linkCodeRow(named, today)?.code, 'OLDCODE');
  assert.equal(pickLinkCode(named, today)?.code, 'OLDCODE');
  const paused = rows.map((r) => ({ ...r, paused_at: r.code === 'NEWCODE' ? '2026-12-17T23:00:00Z' : null }));
  assert.equal(linkCodeRow(paused, today)?.code, 'OLDCODE', 'a paused code is never the link code');
  assert.equal(pickLinkCode(paused, today)?.code, 'OLDCODE');
  assert.equal(linkCodeRow([], today), null);
  assert.equal(pickLinkCode([], today), null);
});

await db.close();
console.log(`\n${passed} checks passed`);
