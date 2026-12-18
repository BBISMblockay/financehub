import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';

const migration = await readFile(new URL('../../supabase/migrations/20261218050000_beacon_recurring_reviews.sql', import.meta.url),'utf8');
const trackers = await readFile(new URL('../../supabase/migrations/20261218032300_beacon_private_trackers.sql', import.meta.url),'utf8');
const a='10000000-0000-4000-8000-000000000001', b='10000000-0000-4000-8000-000000000002';
const x='20000000-0000-4000-8000-000000000001', y='20000000-0000-4000-8000-000000000002';
const source='30000000-0000-4000-8000-000000000001', alt='30000000-0000-4000-8000-000000000002';
const sourceY='30000000-0000-4000-8000-000000000003';
const row = (item,status='Not started',notes='') => ({item,status,notes});

async function setup(t) {
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec(
    "create role anon; create role authenticated; create schema auth;" +
    "create table auth.users(id uuid primary key); create table public.entities(id uuid primary key);" +
    "create table public.entity_memberships(entity_id uuid,user_id uuid,primary key(entity_id,user_id));" +
    "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.user',true),'')::uuid $$;" +
    "create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('test.jwt',true),'')::jsonb,'{}'::jsonb) $$;" +
    "create function public.active_company_id() returns uuid language sql stable as $$ select nullif(current_setting('test.company',true),'')::uuid $$;" +
    "grant usage on schema auth to authenticated; grant select on public.entity_memberships to authenticated;" +
    // The clock stubs qualify their tables and pin search_path, as the real
    // silo_cron_run_start / _finish do: beacon_review_tick() runs with
    // search_path='', so a stub reading an unqualified cron_runs cannot
    // resolve it and the tick records an error instead of a run.
    "create table public.cron_manifest(job text primary key, schedule text, command text, active boolean default true);" +
    "create table public.cron_runs(id uuid default gen_random_uuid(),job text,outcome text,detail jsonb);" +
    "create function public.silo_cron_define(text,text,text,text,int) returns void language sql set search_path='public,pg_temp' as " +
    "$$ insert into public.cron_manifest(job,schedule,command) values($1,$3,$4) $$;" +
    "create function public.silo_cron_run_start(text) returns uuid language sql set search_path='public,pg_temp' as " +
    "$$ insert into public.cron_runs(job) select job from public.cron_manifest where job=$1 and active returning id $$;" +
    "create function public.silo_cron_run_finish(uuid,text,int,jsonb) returns void language sql set search_path='public,pg_temp' as " +
    "$$ update public.cron_runs set outcome=$2,detail=$4 where id=$1 $$;"
  );
  await db.exec(trackers);
  await db.exec(migration);
  await db.query("insert into auth.users values ($1),($2)",[a,b]);
  await db.query("insert into public.entities values ($1),($2)",[x,y]);
  await db.query("insert into public.entity_memberships values ($1,$2),($1,$3),($4,$2)",[x,a,b,y]);
  for(const [id,co,user,title,items] of [
    [source,x,a,'Launch review',[row('Old note')]],
    [alt,x,b,'Another owner',[row('Never cross owners')]],
    [sourceY,y,a,'Another workspace',[row('Never cross tenants')]],
  ]) {
    await db.query("insert into public.beacon_private_trackers(id,company_entity_id,created_by,title,items) values($1,$2,$3,$4,$5)",[id,co,user,title,JSON.stringify(items)]);
  }
  return db;
}
async function session(db,user,co,jwt={}) {
  await db.exec('reset role; set role authenticated');
  await db.query("select set_config('test.user',$1,false),set_config('test.company',$2,false),set_config('test.jwt',$3,false)",
    [user,co,JSON.stringify(jwt)]);
}
async function save(db,id=source,active=true,cadence='daily',weekday=null) {
  return (await db.query("select * from public.beacon_review_schedule_save($1,$2,$3,'09:30','America/Los_Angeles',$4)",[id,cadence,weekday,active])).rows[0];
}
async function scalar(db,sql,params=[]) { return Object.values((await db.query(sql,params)).rows[0])[0]; }
async function forceDue(db,id,date='2026-12-18T17:30:00Z') {
  await db.exec('reset role');
  await db.query("update public.beacon_review_schedules set next_due_at=$2::timestamptz where id=$1",[id,date]);
}

test('registered prepare runner reads the most recent owned version and emits one exact occurrence',async t=>{
  const db=await setup(t);
  await session(db,a,x);
  const schedule=await save(db);
  assert.equal(schedule.is_active,true);
  assert.ok(schedule.next_due_at);
  assert.equal((await save(db)).id,schedule.id);
  assert.equal(await scalar(db,"select count(*)::int from public.beacon_review_runs"),0);
  await assert.rejects(db.query("select public.beacon_review_prepare_due(now())"),/permission denied/);
  await assert.rejects(db.query("update public.beacon_review_schedules set next_due_at=now()"),/permission denied/);
  await db.query("update public.beacon_private_trackers set title='Current launch review', items=$2 where id=$1",
    [source,JSON.stringify([row('Review packaging','In progress','Current detail'),row('Already checked','Done')])]);
  const revision=await scalar(db,'select updated_at from public.beacon_private_trackers where id=$1',[source]);
  await forceDue(db,schedule.id);
  for(const expected of [1,0]) assert.equal(await scalar(db,"select public.beacon_review_prepare_due('2026-12-18 17:31Z')"),expected);
  assert.equal(await scalar(db,"select next_due_at = '2026-12-19 17:30Z'::timestamptz from public.beacon_review_schedules where id=$1",[schedule.id]),true);
  await session(db,a,x);
  const receipt=(await db.query("select * from public.beacon_review_runs")).rows[0];
  assert.deepEqual(receipt.result,{total_items:2,open_items:[row('Review packaging','In progress','Current detail')]});
  assert.equal(receipt.source_title,'Current launch review');
  assert.equal(receipt.source_revision.toISOString(),revision.toISOString());
  assert.equal(receipt.status,'prepared');
  assert.equal(receipt.scheduled_for.toISOString(),'2026-12-18T17:30:00.000Z');
  assert.equal(receipt.prepared_at.toISOString(),'2026-12-18T17:31:00.000Z');
  await session(db,b,x);
  assert.equal(await scalar(db,"select count(*)::int from public.beacon_review_runs"),0);
  await session(db,a,y);
  assert.equal(await scalar(db,"select count(*)::int from public.beacon_review_runs"),0);
  await db.exec('reset role');
  const manifest=(await db.query("select * from public.cron_manifest where job='silo_beacon_review_prepare'")).rows[0];
  assert.equal(manifest.command,'select public.beacon_review_tick();');
  await db.query("update public.beacon_review_schedules set next_due_at=now()-interval '1 second' where id=$1",[schedule.id]);
  await db.exec(manifest.command);
  assert.equal(await scalar(db,"select outcome from public.cron_runs where job='silo_beacon_review_prepare'"),'ok');
});

test('cannot enroll foreign sources or a scoped integration; pause and membership revocation stop work',async t=>{
  const db=await setup(t);
  await session(db,a,x);
  await assert.rejects(save(db,alt),/No authorized saved source/);
  await assert.rejects(save(db,sourceY),/No authorized saved source/);
  await assert.rejects(save(db,source,true,'weekly',null),/Invalid review cadence/);
  await assert.rejects(save(db,source,true,'daily',1),/Invalid review cadence/);
  await assert.rejects(db.query("select public.beacon_review_schedule_save($1,'daily',null,'09:30','Unknown/TZ',true)",[source]),/Invalid review cadence/);
  await session(db,a,x,{client_id:'read-only-app'});
  await assert.rejects(save(db),/No authorized workspace/);
  await session(db,a,x);
  const schedule=await save(db,source,true,'weekly',5);
  await forceDue(db,schedule.id);
  await session(db,a,x);
  const paused=await save(db,source,false,'weekly',5);
  assert.equal(paused.id,schedule.id);
  assert.equal(paused.is_active,false); assert.equal(paused.next_due_at,null);
  await db.exec('reset role');
  assert.equal(await scalar(db,"select public.beacon_review_prepare_due('2026-12-18 17:31Z')"),0);
  await session(db,a,x);
  await save(db,source,true,'weekly',5);
  await forceDue(db,schedule.id);
  await db.query("delete from public.entity_memberships where user_id=$1 and entity_id=$2",[a,x]);
  assert.equal(await scalar(db,"select public.beacon_review_prepare_due('2026-12-18 17:31Z')"),0);
  assert.equal(await scalar(db,'select is_active from public.beacon_review_schedules where id=$1',[schedule.id]),false);
  await session(db,a,x);
  assert.equal(await scalar(db,'select count(*)::int from public.beacon_review_schedules'),0);
});

test('weekly occurrence uses the selected local day and retains wall time across DST',async t=>{
  const db=await setup(t);
  assert.equal((await scalar(db,"select public.beacon_review_next_due('2027-03-13 17:00Z','weekly',1,'09:30','America/Los_Angeles')")).toISOString(),'2027-03-15T16:30:00.000Z');
  assert.equal((await scalar(db,"select public.beacon_review_next_due('2027-03-15 16:30Z','weekly',1,'09:30','America/Los_Angeles')")).toISOString(),'2027-03-22T16:30:00.000Z');
});
