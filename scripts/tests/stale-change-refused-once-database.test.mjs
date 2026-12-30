// The migration on a real Postgres: each function keeps its body, owner,
// grants and settings, and only the code it refuses with changes.
// Mutation (STALE_ONCE_MUTATION=nothing) leaves the code as it was; it must FAIL.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { readSharedText } from '../lib/shared-file-fragments.mjs';

let sql = await readFile(new URL('../../supabase/migrations/20261230070000_stale_change_is_refused_once.sql', import.meta.url), 'utf8');
if (process.env.STALE_ONCE_MUTATION === 'nothing') { assert.ok(sql.includes("''PT409''")); sql = sql.replace("''PT409''", "''40001''"); }
const db = new PGlite(), rows = async (q, a) => (await db.query(q, a)).rows;
await db.exec(`create role authenticated; create role anon;
create function public.one(p int) returns int language plpgsql security definer set search_path to '' as $f$
begin if p = 1 then raise exception 'This changed since you opened it.' using errcode = '40001'; end if;
  if p = 2 then raise exception 'Gone' using errcode='40001'; end if;
  if p = 3 then raise exception 'Not yours' using errcode = '42501'; end if; return p; end $f$;
revoke all on function public.one(int) from public; grant execute on function public.one(int) to authenticated;
create function public.other() returns text language sql as $f$ select 'errcode 40001 is only a word here' $f$;`);
const say = async () => (await rows("select p.proname, p.prosrc, p.prosecdef, p.proconfig::text c, p.proacl::text a, p.proowner from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1"));
const code = async (p) => { try { await rows('select public.one($1)', [p]); return 'ok'; } catch (e) { return e.code + ' ' + e.message; } };
const check = (await readSharedText('verify')).match(/select 'Stale changes refused once'[\s\S]*?as result;/)[0];
const before = await say();
assert.match((await rows(check))[0].result, /^BROKEN.*one/, 'the check sees it');
await db.exec(sql); await db.exec(sql);
assert.deepEqual([await code(1), await code(2), await code(3), await code(4)], ['PT409 This changed since you opened it.', 'PT409 Gone', '42501 Not yours', 'ok']);
assert.deepEqual(await say(), before.map((f) => ({ ...f, prosrc: f.prosrc.replace(/40001'/g, "PT409'") })), 'nothing else about them changed');
assert.equal((await rows(check))[0].result, 'ok');
for (const [n, how] of [['named', "raise exception 'x' using errcode = 'serialization_failure';"], ['state', "raise sqlstate '40P01';"], ['dashes', "raise exception 'This changed -- reload it.' using errcode = '40001';"]]) {
  await db.exec(`create function public.${n}() returns void language plpgsql as $f$ begin ${how} end $f$;`);
  assert.match((await rows(check))[0].result, new RegExp('^BROKEN.*' + n)); await db.exec(`drop function public.${n}();`);
}
await db.exec(`create function public.remark() returns void language plpgsql as $f$ begin
  -- never errcode = '40001'
  null; end $f$;`);
assert.equal((await rows(check))[0].result, 'ok', 'a comment is not one');
console.log('stale-change-refused-once: ok');
