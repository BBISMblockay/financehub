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
//   ONBOARDING_CHAT_MUTATION=canvas-overrides-explicit (canvas_home's own `?` guard removed)
//   ONBOARDING_CHAT_MUTATION=canvas-ignores-default    (canvas_for_new_companies not consulted)
//   ONBOARDING_CHAT_MUTATION=canvas-without-setup      (given to a company with no guided setup)
//
// 20261228233000 rewrites the stamp to add meta.canvas_home, so every case here
// runs against the function as BOTH migrations leave it.
process.on('uncaughtException', (e) => { console.error('\nFAILED:', e.message); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('\nFAILED:', e && e.message || e); process.exit(1); });
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from './finance-db/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';

const mutation = process.env.ONBOARDING_CHAT_MUTATION || '';
assert.ok(['', 'stamp-overrides-explicit', 'stamp-every-entity', 'stamp-ignores-default',
  'stamp-invoker', 'stamp-callable', 'canvas-overrides-explicit', 'canvas-ignores-default', 'canvas-without-setup'].includes(mutation), `Unknown mutation: ${mutation}`);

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

const migration = (name) => readFile(new URL('supabase/migrations/' + name, root), 'utf8');
const first = await migration('20261204013000_onboarding_chat_for_new_companies.sql');
const revoke = await migration('20261204220000_onboarding_chat_stamp_not_callable.sql');
let sql = await migration('20261228233000_new_companies_start_on_the_canvas.sql');
const written = sql;
const mutate = (name, from, to) => {
  assert.ok(written.includes(from), `mutation ${name} is stale`);
  if (mutation === name) sql = sql.split(from).join(to);
};
mutate('stamp-overrides-explicit', "if not new.meta ? 'onboarding_chat' and ", 'if ');
mutate('stamp-every-entity', "if new.entity_type is distinct from 'company' then\n    return new;\n  end if;", '');
mutate('stamp-ignores-default', ' and v_defaults.enable_for_new_companies then', ' then');
mutate('stamp-invoker', 'security definer\nset search_path', 'security invoker\nset search_path');
mutate('stamp-callable', 'revoke all on function public.onboarding_chat_for_new_company() from public, anon, authenticated;',
  'grant execute on function public.onboarding_chat_for_new_company() to anon, authenticated;');
mutate('canvas-overrides-explicit', "if not new.meta ? 'canvas_home' and ", 'if ');
mutate('canvas-ignores-default', ' and v_defaults.canvas_for_new_companies\n', '\n');
mutate('canvas-without-setup', "\n     and new.meta -> 'onboarding_chat' = 'true'::jsonb then", ' then');
await db.exec(first); await db.exec(revoke);
// A company made while only the first migration was applied.
const pilot = randomUUID();
await q(`insert into public.entities(id,module,entity_type,entity_key,source,title)
         values ($1,'finance_hub','company','pilot','seed','Pilot')`, [pilot]);
// All of it twice, in order, the way the full rebuild re-runs it.
await db.exec(sql);
await db.exec(first); await db.exec(revoke); await db.exec(sql);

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

await test('a new company starts on the canvas, unless it was made another way', async () => {
  assert.equal((await metaOf(await newCompany('canvas-new'))).canvas_home, 'on');
  assert.equal((await metaOf(await newCompany('canvas-no', { canvas_home: 'off' }))).canvas_home, 'off');
  assert.equal((await metaOf(await newCompany('canvas-no-setup', { onboarding_chat: false }))).canvas_home, undefined,
    'the canvas arrives with the guided setup, never without it');
  assert.equal((await metaOf(await newCompany('canvas-product', null, 'product'))).canvas_home, undefined);
});

await test('and that is one row to switch off', async () => {
  await q(`update public.onboarding_chat_defaults set canvas_for_new_companies = false where id`);
  const meta = await metaOf(await newCompany('canvas-switched-off'));
  assert.equal(meta.canvas_home, undefined);
  assert.equal(meta.onboarding_chat, true, 'the guided setup itself stays on');
  await q(`update public.onboarding_chat_defaults set canvas_for_new_companies = true where id`);
});

await test('a company already on SILO is not moved to the canvas', async () => {
  assert.equal((await metaOf(pilot)).onboarding_chat, true);
  for (const id of [incumbent, pilot]) assert.equal((await metaOf(id)).canvas_home, undefined);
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
