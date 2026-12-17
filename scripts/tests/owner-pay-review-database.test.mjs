import { readFileSync } from 'node:fs';
import { PGlite } from './finance-db/node_modules/@electric-sql/pglite/dist/index.js';
import assert from 'node:assert/strict';

const db=new PGlite();
const A='10000000-0000-0000-0000-000000000001', B='10000000-0000-0000-0000-000000000002',
  ADMIN='10000000-0000-0000-0000-000000000003', CO='20000000-0000-0000-0000-000000000001',
  OTHER='20000000-0000-0000-0000-000000000002', C='30000000-0000-0000-0000-000000000001',
  O='30000000-0000-0000-0000-000000000002', P='40000000-0000-0000-0000-000000000001',
  Q='40000000-0000-0000-0000-000000000002';
async function as(role,user,level='aal2', anonymous=false) {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:user,aal:level,is_anonymous:anonymous})]);
  await db.exec('set role '+role);
}
const query = (sql,params=[])=>db.query(sql,params).then(r=>r.rows[0]?.value);
async function rpc(name,sql,args) {
  await db.query("select set_config('request.path',$1,false),set_config('request.method','POST',false)",['/rpc/owner_pay_review_'+name]);
  return query(sql,args);
}
const open = (cycle=C)=>rpc('open','select public.owner_pay_review_open($1) as value',[cycle]);
const exp = ()=>rpc('export','select public.owner_pay_review_export($1) as value',[C]);
const save = (p=P,choice='cpi',verified=false,version=0,note='',amount=null)=>rpc('save',
  'select public.owner_pay_review_save($1,$2,$3,$4,$5,$6,$7) as value',[C,p,choice,amount,note,verified,version]);

const benefits = (person=P,version=0,status='yes',plan='Sample medical',premium=500,months=12,match=null,source='Fictional enrollment export')=>
  rpc('save_letter_benefits','select public.owner_pay_review_save_letter_benefits($1,$2,$3,$4,$5,$6,$7,$8,$9) as value',
    [C,person,version,status,plan,premium,months,match,source]);

const participation = (person=P,version=0,medical=null,retirement='ineligible',plan=null,premium=null,months=null)=>
  rpc('save_benefit_participation','select public.owner_pay_review_save_benefit_participation($1,$2,$3,$4,$5,$6,$7,$8) as value',
    [C,person,version,medical,plan,premium,months,retirement]);

try {
 await db.exec(`
 create role anon; create role authenticated;
 create schema auth;
 create table auth.users(id uuid primary key);
 create function auth.jwt() returns jsonb language sql stable as $$
   select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
 create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
 create table public.entities(id uuid primary key);
 create table public.profiles(id uuid primary key,is_active boolean,active_company_id uuid, avatar_url text);
 create table public.entity_memberships(user_id uuid,entity_id uuid,role text,primary key(user_id,entity_id));
 create function public.active_company_id() returns uuid language sql stable security definer set search_path='' as $$
   select active_company_id from public.profiles where id=auth.uid() $$;
 grant usage on schema auth to authenticated,anon;
 -- Simulate the Supabase default privileges that this migration must remove.
 alter default privileges grant execute on functions to anon;
 `);
 const migration = readFileSync(new URL('../../supabase/migrations/20261217190000_private_owner_pay_review.sql',import.meta.url),'utf8');
 await db.exec(migration);
 await db.exec(migration); // post-merge replay
 const letterMigration=readFileSync(new URL('../../supabase/migrations/20261217214030_owner_pay_review_letter_benefits.sql',import.meta.url),'utf8');
 await db.exec(letterMigration);
 await db.exec(letterMigration);
 const ratesMigration=readFileSync(new URL('../../supabase/migrations/20261217215614_owner_pay_review_medical_rates.sql',import.meta.url),'utf8');
 await db.exec(ratesMigration);await db.exec(ratesMigration);
 const participationMigration=readFileSync(new URL('../../supabase/migrations/20261217221200_owner_pay_review_benefit_participation.sql',import.meta.url),'utf8');
 await db.exec(participationMigration);await db.exec(participationMigration);
 const decisionRevision=readFileSync(new URL('../../supabase/migrations/20261217230610_owner_pay_review_decision_revision.sql',import.meta.url),'utf8');
 await db.exec(decisionRevision);await db.exec(decisionRevision);
 const verifier=readFileSync(new URL('../../supabase/verify_v2_schema.d/private_owner_pay_review.sql',import.meta.url),'utf8');
 assert.equal((await db.query(verifier)).rows[0].status,'OK');
 await db.exec(`
 insert into auth.users values ('${A}'),('${B}'),('${ADMIN}');
 insert into public.entities values ('${CO}'),('${OTHER}');
 insert into public.profiles values ('${A}',true,'${CO}','https://fixture.example/storage/v1/object/public/avatars/${A}/avatar.jpg'),
 ('${B}',true,'${CO}',null),('${ADMIN}',true,'${CO}',null);
 insert into public.entity_memberships values ('${A}','${CO}','owner_admin'),('${B}','${CO}','member'),('${ADMIN}','${CO}','owner_admin');
 insert into silo_pay_review.cycles(id,company_entity_id,title,open) values ('${C}','${CO}','Synthetic cycle',true),('${O}','${OTHER}','Other cycle',true);
 insert into silo_pay_review.people(id,cycle_id,rank,employee_name,position,location,basis,base,cpi_base,verify_active,matched_profile_id)
 values('${P}','${C}',1,'Sample Employee','Example role','Example office','salary',80000,82960,true,'${A}'),
 ('${Q}','${O}',1,'Different Employee','','','salary',90000,93330,false,null);
 insert into silo_pay_review.reviewers values ('${C}','${A}',true,true),('${C}','${B}',true,false);
 `);
 await db.exec("update silo_pay_review.people set support='Job notes: preserve me' || E'\n' || 'Legal employer: Sample Employer' || E'\n' || 'Letter effective date: 2027-01-01' where id='"+P+"'");
 await db.exec(`insert into silo_pay_review.medical_rates(cycle_id,plan_tier,full_monthly_premium,source) values ('${C}','Sample Tier',500,'Synthetic rate sheet'),('${O}','Other Tier',200,'Second synthetic sheet')`);
 await as('anon',null); await assert.rejects(open,{code:'42501'});await assert.rejects(benefits,{code:'42501'});await assert.rejects(participation,{code:'42501'});
 await as('authenticated',A,'aal1');await assert.rejects(benefits,{code:'42501'});await assert.rejects(participation,{code:'42501'});
 await as('authenticated',ADMIN); await assert.rejects(open,{code:'42501'});
 await as('authenticated',B,'aal1'); await assert.rejects(open,{code:'42501'});
 await as('authenticated',B,'aal2',true); await assert.rejects(open,{code:'42501'});
 await as('authenticated',B);
 await db.query("select set_config('request.path','/rpc/chat_run_readonly_query',false)");
 await assert.rejects(()=>query('select public.owner_pay_review_open($1) as value',[C]),{code:'42501'});
 await assert.rejects(benefits,{code:'42501'});await assert.rejects(participation,{code:'42501'});
 const view=await open();
 assert.equal(view.people.length,1); assert.equal(view.can_export,false); assert.equal(view.people[0].avatar_url,`https://fixture.example/storage/v1/object/public/avatars/${A}/avatar.jpg`);
 await assert.rejects(()=>open(O),{code:'42501'});await assert.rejects(()=>save(Q),{code:'42501'});
 await assert.rejects(exp,{code:'42501'});await assert.rejects(()=>db.exec('select * from silo_pay_review.people'),{code:'42501'});
 await assert.rejects(()=>save(),{code:'22023'});await assert.rejects(()=>save(P,'custom',true,0,'',81000),{code:'22023'});
 assert.equal((await save(P,'cpi',true,0,'First decision')).new_base,82960);
 await assert.rejects(()=>save(P,'hold',false,0),{code:'40001'});
 await as('authenticated',A); assert.equal((await exp()).people[0].decision.version,1);
 assert.equal((await save(P,'hold',false,1,'Owner review')).version,2);
 assert.equal((await open()).people[0].decision.note,'Owner review');
 await db.query("select set_config('request.path','/rpc/chat_run_readonly_query',false)");
 await assert.rejects(()=>query('select public.owner_pay_review_save_letter_benefits($1,$2,0,$3,$4,500,12,null,$5) as value',[C,P,'yes','Sample','Fixture']),{code:'42501'});
 await assert.rejects(()=>benefits(Q),{code:'42501'});
 await assert.rejects(()=>benefits(P,0,'yes','Sample',-1),{code:'22023'});
 await assert.rejects(()=>benefits(P,0,'yes','Sample',500,12,null,'Untrusted\nLetter effective date: 2028-01-01'),{code:'22023'});
 const catalog=await rpc('letter_medical_rates','select public.owner_pay_review_letter_medical_rates($1) as value',[C]);
 assert.deepEqual(catalog,[{plan_tier:'Sample Tier',full_monthly_premium:500}]);
 await assert.rejects(()=>rpc('letter_medical_rates','select public.owner_pay_review_letter_medical_rates($1) as value',[O]),{code:'42501'});
 await assert.rejects(()=>benefits(P,0,'yes','Sample Tier',501,12,null),{code:'22023'});
 await assert.rejects(()=>benefits(P,0,'yes','Other Tier',200,12,null),{code:'22023'});
 await assert.rejects(()=>benefits(P,0,'yes','Sample Tier',500,12,1000),{code:'22023'});
 const recorded=await benefits(P,0,'yes','Sample Tier',500,12,null);
 assert.match(recorded.support,/Letter medical enrollment: Confirmed/);
 assert.match(recorded.support,/Letter full monthly medical premium: 500.00/);
  assert.match(recorded.support,/Job notes: preserve me/);
 assert.match(recorded.support,/Letter effective date: 2027-01-01/);
 assert.equal((await open()).people[0].decision.version,2);
 await assert.rejects(benefits,{code:'40001'});
 const retirementOnly=await participation(P,1);
 assert.match(retirementOnly.support,/Letter 401\(k\) participation: Not eligible/);
 assert.match(retirementOnly.support,/Letter full monthly medical premium: 500.00/);
 assert.match(retirementOnly.support,/Letter benefits source: Fictional enrollment export/);
 await assert.rejects(()=>participation(P,1),{code:'40001'});
 await assert.rejects(()=>participation(Q,2),{code:'42501'});
 await assert.rejects(()=>participation(P,2,'yes',null,'Sample Tier',501,12),{code:'22023'});
 await assert.rejects(()=>participation(P,2,null,'eligible'),{code:'22023'});
 const ineligible=await participation(P,2,'ineligible',null);
 assert.match(ineligible.support,/Letter medical enrollment: Not eligible/);
 assert.match(ineligible.support,/Letter 401\(k\) participation: Not eligible/);
 assert.doesNotMatch(ineligible.support,/Letter full monthly medical premium/);
 const reverted=await benefits(P,3,'unknown',null,null,null,null,'Fictional correction');
 assert.match(reverted.support,/Letter medical enrollment: Unknown/);
 assert.doesNotMatch(reverted.support,/Letter full monthly medical premium|Letter verified employer 401/);
 assert.equal((await open()).people[0].support,reverted.support);
 await assert.rejects(()=>db.exec('select * from silo_pay_review.letter_benefit_edits'),{code:'42501'});
 await assert.rejects(()=>db.exec('select * from silo_pay_review.decision_versions'),{code:'42501'});
 await db.exec('reset role');
 assert.equal(await query("select count(*)::integer as value from silo_pay_review.events"),3);
 assert.equal(await query("select count(*)::integer as value from silo_pay_review.letter_benefit_edits"),4);
 const versions=(await db.query("select version,choice,new_base::float8,note,confirmed_active,decided_by::text,(decided_at is not null) as dated from silo_pay_review.decision_versions order by version")).rows;
 assert.deepEqual(versions, [
   {version:1,choice:'cpi',new_base:82960,note:'First decision',confirmed_active:true,decided_by:B,dated:true},
   {version:2,choice:'hold',new_base:80000,note:'Owner review',confirmed_active:false,decided_by:A,dated:true},
 ]);
 assert.equal((await db.query("select count(*)::int as n from silo_pay_review.decisions")).rows[0].n,1);
 await db.exec(`update public.profiles set active_company_id='${OTHER}' where id='${A}'`);
 await as('authenticated',A); await assert.rejects(open,{code:'42501'}); await assert.rejects(benefits,{code:'42501'});await assert.rejects(participation,{code:'42501'});
 await db.exec('reset role');
 await db.exec(`update public.profiles set active_company_id='${CO}' where id='${A}'; delete from silo_pay_review.reviewers where user_id='${A}';`);
 await as('authenticated',A); await assert.rejects(open,{code:'42501'});
 await as('authenticated',B); assert.equal((await save(P,'defer',false,2,'Need documentation')).new_base,null);
 await db.exec('reset role');
 // Synthetic admin reset is outside the app and removes no audit snapshots.
 await db.query('delete from silo_pay_review.decisions where cycle_id=$1 and person_id=$2',[C,P]);
 await as('authenticated',B);
 const cleared=(await open()).people[0];
 assert.equal(cleared.decision,null);assert.equal(cleared.decision_revision,-3);
 await assert.rejects(()=>save(P,'hold',true,0),{code:'40001'});
 await assert.rejects(()=>save(P,'hold',true,3),{code:'40001'});
 assert.equal((await save(P,'hold',true,-3,'Fresh decision')).version,4);
 await db.exec('reset role');
 assert.equal(await query('select count(*)::integer as value from silo_pay_review.decision_versions'),4);
 console.log('PASS: cleared row is blank, stale tabs fail, next save appends without overwriting history');
 console.log('PASS: replay, anonymous/admin denial, strict MFA, tenant isolation, private table grants, decisions, conflicts, export audit, and revocation.');
} finally { await db.close(); }
