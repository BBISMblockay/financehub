// A NEW workspace is born with the guided setup conversation switched on.
//
// 20261204013000 is one trigger and one row, and the whole point of it is a
// DEFAULT, so what has to be proven is where the default does NOT reach:
//
//   1. A new company is stamped meta.onboarding_chat = true.
//   2. A meta that already NAMES the key is left alone -- both ways, so a
//      workspace deliberately created with the flag off stays off.
//   3. Anything that is not a company is untouched; `entities` holds products,
//      factories and more, and none of them has an owner to walk through setup.
//   4. With the default row switched off, a new company is NOT stamped.
//   5. A company that already exists is not changed by any of it (the trigger
//      is BEFORE INSERT, not an UPDATE sweep over eighteen tenants).
//   6. A browser role cannot read or write the default, and the function that
//      reads it is SECURITY DEFINER -- without that, the insert (which runs as
//      the founder) sees no row and every new workspace is born off.
//
// Mutations (each must make a specific assertion fail):
//   ONBOARDING_CHAT_MUTATION=stamp-overrides-explicit  (the `?` guard removed)
//   ONBOARDING_CHAT_MUTATION=stamp-every-entity        (the entity_type guard removed)
//   ONBOARDING_CHAT_MUTATION=stamp-ignores-default     (the defaults row not consulted)
//   ONBOARDING_CHAT_MUTATION=stamp-invoker             (the function made SECURITY INVOKER)
//   ONBOARDING_CHAT_MUTATION=stamp-callable            (20261204220000's revoke not applied)
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e.message); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e && e.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';

const mutation = process.env.ONBOARDING_CHAT_MUTATION || '';
assert.ok(['', 'stamp-overrides-explicit', 'stamp-every-entity', 'stamp-ignores-default',
  'stamp-invoker', 'stamp-callable'].includes(mutation), `Unknown mutation: ${mutation}`);

const db = new PGlite({ extensions: { pgcrypto } });
const root = new URL('../../', import.meta.url);
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await q(sql, params))[0];

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

await db.exec(await readFile(new URL('./onboarding-db-bootstrap.sql', import.meta.url), 'utf8'));

// The incumbent tenant, as it stands before the migration is applied: no flag
// in its meta, which is exactly how the eighteen real ones look.
const incumbent = randomUUID();
await q(`insert into public.entities(id,module,entity_type,entity_key,source,title)
         values ($1,'finance_hub','company','incumbent','seed','Incumbent')`, [incumbent]);

let sql = await readFile(
  new URL('supabase/migrations/20261204013000_onboarding_chat_for_new_companies.sql', root), 'utf8');

if (mutation === 'stamp-overrides-explicit') {
  sql = sql.replace("if coalesce(new.meta, '{}'::jsonb) ? 'onboarding_chat' then\n    return new;\n  end if;", '');
}
if (mutation === 'stamp-every-entity') {
  sql = sql.replace("if new.entity_type is distinct from 'company' then\n    return new;\n  end if;", '');
}
if (mutation === 'stamp-ignores-default') {
  sql = sql.replace(`if exists (select 1 from public.onboarding_chat_defaults
              where id and enable_for_new_companies) then`, 'if true then');
}
if (mutation === 'stamp-invoker') {
  sql = sql.replace('security definer\nset search_path', 'security invoker\nset search_path');
}
await db.exec(sql);
// 20261204220000: the stamp is not callable by a browser role. Twice, the way
// apply_all_post_merge.sql re-runs it.
const revoke = await readFile(
  new URL('supabase/migrations/20261204220000_onboarding_chat_stamp_not_callable.sql', root), 'utf8');
if (mutation !== 'stamp-callable') { await db.exec(revoke); await db.exec(revoke); }

const metaOf = async (id) => (await one(`select meta from public.entities where id=$1`, [id])).meta;
const newCompany = async (key, meta = null, type = 'company') => {
  const id = randomUUID();
  await q(`insert into public.entities(id,module,entity_type,entity_key,source,title,meta)
           values ($1,'finance_hub',$2,$3,'platform_invite',$4,coalesce($5::jsonb,'{}'::jsonb))`,
    [id, type, key, key, meta === null ? null : JSON.stringify(meta)]);
  return id;
};

await test('a new company is born with the guided setup conversation on', async () => {
  const meta = await metaOf(await newCompany('fresh-signup'));
  assert.equal(meta.onboarding_chat, true,
    'a workspace created from here on must open the guided setup for its owner');
});

await test('an explicit choice in the meta wins, both ways', async () => {
  const off = await metaOf(await newCompany('opted-out', { onboarding_chat: false }));
  assert.equal(off.onboarding_chat, false,
    'a workspace created deliberately without the walk must stay without it');
  const on = await metaOf(await newCompany('opted-in', { onboarding_chat: true }));
  assert.equal(on.onboarding_chat, true);
});

await test('the rest of the meta survives the stamp', async () => {
  const meta = await metaOf(await newCompany('with-meta', { platform_invite: true, invite_id: 'abc' }));
  assert.equal(meta.onboarding_chat, true);
  assert.equal(meta.platform_invite, true, 'the stamp must merge, not replace');
  assert.equal(meta.invite_id, 'abc');
});

await test('an entity that is not a company is not stamped', async () => {
  // `entities` holds products, factories and concepts too. None of them has an
  // owner with a setup conversation to open.
  const meta = await metaOf(await newCompany('a-product', null, 'product'));
  assert.equal(meta.onboarding_chat, undefined,
    'only a company gets the flag');
});

await test('switching the default off stops new workspaces getting it', async () => {
  await q(`update public.onboarding_chat_defaults set enable_for_new_companies = false where id`);
  const meta = await metaOf(await newCompany('after-the-switch'));
  assert.equal(meta.onboarding_chat, undefined,
    'the default is DATA: turning it off must need no deploy');
  await q(`update public.onboarding_chat_defaults set enable_for_new_companies = true where id`);
});

await test('a company that already existed is untouched', async () => {
  const meta = await metaOf(incumbent);
  assert.equal(meta.onboarding_chat, undefined,
    'applying the migration must not opt eighteen live tenants into a pilot');
});

await test('the default row is service-role only, and the stamp is definer', async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const priv of ['select', 'update', 'insert', 'delete']) {
      assert.equal(
        (await one(`select has_table_privilege($1,'public.onboarding_chat_defaults',$2) as ok`, [role, priv])).ok,
        false, `${role} must not ${priv} the guided-setup default`);
    }
  }
  assert.equal(
    (await one(`select prosecdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                 where n.nspname='public' and p.proname='onboarding_chat_for_new_company'`)).prosecdef,
    true,
    'the stamp must be SECURITY DEFINER: the insert runs as the founder, who cannot read the default');
});

await test('no browser role may call the stamp, and it still fires for a role that cannot', async () => {
  for (const role of ['anon', 'authenticated']) {
    assert.equal(
      (await one(`select has_function_privilege($1,'public.onboarding_chat_for_new_company()','execute') as ok`, [role])).ok,
      false, `${role} must not hold EXECUTE on a SECURITY DEFINER function`);
  }
  // A trigger's function is not privilege-checked when it fires. Insert as a
  // role with INSERT on the table and no EXECUTE on the stamp.
  await db.exec(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'stamp_probe') then create role stamp_probe bypassrls; end if; end $$;
                 grant usage on schema public to stamp_probe;
                 grant insert, select on public.entities to stamp_probe;`);
  assert.equal((await one(`select has_function_privilege('stamp_probe','public.onboarding_chat_for_new_company()','execute') as ok`)).ok, false);
  const id = randomUUID();
  await db.exec('set role stamp_probe;');
  try {
    await q(`insert into public.entities(id,module,entity_type,entity_key,source,title,meta)
             values ($1,'finance_hub','company','probe-signup','platform_invite','Probe','{}'::jsonb)`, [id]);
  } finally { await db.exec('reset role;'); }
  assert.equal((await metaOf(id)).onboarding_chat, true, 'the stamp fired for a role with no EXECUTE on it');
});

await test('the trigger is BEFORE INSERT on entities', async () => {
  const row = await one(`select pg_get_triggerdef(t.oid) as def from pg_trigger t
                          where t.tgrelid='public.entities'::regclass
                            and t.tgname='trg_onboarding_chat_for_new_company'`);
  assert.ok(row, 'the trigger must exist');
  assert.match(row.def, /BEFORE INSERT/,
    'AFTER INSERT would mean an UPDATE of a company one millisecond old');
});

await db.close();
console.log(`\n  onboarding-chat default: ${passed}/${passed} passed`);
