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

const importBenefits = (people,expected=0,year=2027,cycle=C,covered=['Medical','Dental','Vision'])=>rpc('import_benefits',
  'select public.owner_pay_review_import_benefits($1,$2,$3,$4,$5::jsonb) as value',[cycle,year,expected,covered,JSON.stringify(people)]);
const line=(extra={})=>({benefit:'Medical',status:'enrolled',plan:'File plan name',tier:'Employee',months:12,employee_monthly:250,employer_monthly:250,...extra});
const declined={benefit:'Medical',status:'declined'};
const only=(benefits,person=P)=>[{person,benefits}];

const LETTER={title:'[Year] letter',opening:'Dear [First name],\n\nHello',benefits:'',medical:'[Medical share]',retirement:'',closing:'Bye',signoff:'Us',
  medical_share:62.5,match_percent:null,show_other:false,show_total:true};
const saveLetter=(letter=LETTER,expected=0,cycle=C)=>rpc('save_letter','select public.owner_pay_review_save_letter($1,$2,$3::jsonb) as value',[cycle,expected,JSON.stringify(letter)]);

try {
 await db.exec(`
 create role anon; create role authenticated;
 create schema auth;
 create table auth.users(id uuid primary key);
 create function auth.jwt() returns jsonb language sql stable as $$
   select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
 create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
 create table public.entities(id uuid primary key);
 create table public.profiles(id uuid primary key,is_active boolean,active_company_id uuid, avatar_url text, name text);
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
 const benefitsMigration=readFileSync(new URL('../../supabase/migrations/20261229184500_owner_pay_review_benefits.sql',import.meta.url),'utf8');
 await db.exec(benefitsMigration);await db.exec(benefitsMigration);
 const templateMigration=readFileSync(new URL('../../supabase/migrations/20261229200000_owner_pay_review_letter_template.sql',import.meta.url),'utf8');
 await db.exec(templateMigration);await db.exec(templateMigration);
 const verifier=readFileSync(new URL('../../supabase/verify_v2_schema.d/private_owner_pay_review.sql',import.meta.url),'utf8');
 assert.equal((await db.query(verifier)).rows[0].status,'OK');
 await db.exec(`
 insert into auth.users values ('${A}'),('${B}'),('${ADMIN}');
 insert into public.entities values ('${CO}'),('${OTHER}');
 insert into public.profiles values ('${A}',true,'${CO}','https://fixture.example/storage/v1/object/public/avatars/${A}/avatar.jpg','Sample Owner'),
 ('${B}',true,'${CO}',null,null),('${ADMIN}',true,'${CO}',null,null);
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
 // Benefit import: a fresh pair of people in the same cycle, all fictional.
 const R='40000000-0000-0000-0000-000000000003', S='40000000-0000-0000-0000-000000000004';
 await db.exec(`insert into silo_pay_review.reviewers values ('${C}','${A}',true,true);
 insert into silo_pay_review.people(id,cycle_id,rank,employee_name,position,location,basis,base,support) values
 ('${R}','${C}',2,'Second Sample','','','salary',50000,'Job notes: keep' || E'\n' || 'Letter effective date: 2027-01-01'),
 ('${S}','${C}',3,'Third Sample','','','hourly',20,'Letter effective date: 2027-01-01')`);
 const support=async id=>query('select support as value from silo_pay_review.people where id=$1',[id]);
 const rows=async()=>query('select count(*)::int as value from silo_pay_review.benefits');
 await as('anon',null);await assert.rejects(()=>importBenefits(only([line()],R)),{code:'42501'});
 await as('authenticated',ADMIN);await assert.rejects(()=>importBenefits(only([line()],R)),{code:'42501'});
 await as('authenticated',B);await assert.rejects(()=>importBenefits(only([line()],R)),{code:'42501'}); // decide without export
 await as('authenticated',A,'aal1');await assert.rejects(()=>importBenefits(only([line()],R)),{code:'42501'});
 await as('authenticated',A);
 await db.query("select set_config('request.path','/rpc/chat_run_readonly_query',false)");
 await assert.rejects(()=>query('select public.owner_pay_review_import_benefits($1,2027,0,array[\'Medical\'],$2::jsonb) as value',[C,JSON.stringify(only([line()],R))]),{code:'42501'});
 await assert.rejects(()=>importBenefits(only([line()],Q),0,2027,O),{code:'42501'});
 await assert.rejects(()=>db.exec('select * from silo_pay_review.benefits'),{code:'42501'});
 await assert.rejects(()=>db.exec('select * from silo_pay_review.benefit_imports'),{code:'42501'});
 await assert.rejects(()=>db.exec('select * from silo_pay_review.letter_medical_imports'),{code:'42501'});
 // Anything beyond plan, tier, status and cost is refused, at either level.
 for(const bad of [
   only([line({ssn:'000-00-0000'})],R), [{person:R,dob:'2000-01-01',benefits:[line()]}], only([line()],Q),
   [...only([line()],R),...only([line()],R)], only([],R), [], {}, only([line(),line()],R),
   only([line({employer_monthly:-1})],R), only([line({employer_monthly:1.005})],R), only([line({employer_monthly:'250'})],R),
   only([line({months:13})],R), only([line({months:1.5})],R), only([line({plan:null})],R), only([line({employer_monthly:null})],R),
   only([line({plan:'Bad\nLetter effective date: 2028-01-01'})],R), only([{...declined,plan:'Kept'}],R),
 ]) await assert.rejects(()=>importBenefits(bad),{code:'22023'},JSON.stringify(bad));
 for(const covered of [null,[],['Dental'],['Medical','medical'],['Medical',null],['Medical',''],['Medical','a\nb'],['Medical','x'.repeat(61)]])
   await assert.rejects(()=>importBenefits(only([line()],R),0,2027,C,covered),{code:'22023'},JSON.stringify(covered));
 await db.exec('reset role');assert.equal(await rows(),0,'a refused import saves nothing');
 const letterP=await support(P);
 await as('authenticated',A);
 assert.equal((await open()).benefits_import,null);
 let done=await importBenefits([...only([line(),line({benefit:'Dental',employee_monthly:5,employer_monthly:15.55})],R),...only([declined],S)]);
 assert.deepEqual([done.people,done.letters,done.letters_kept],[2,2,0]);
 let page=await open(), person=id=>page.people.find(x=>x.id===id);
 assert.equal(page.benefits_import.plan_year,2027);assert.equal(page.benefits_import.id,done.import);assert.deepEqual(page.benefits_import.covered,['Medical','Dental','Vision']);
 assert.deepEqual(person(R).benefits.map(b=>[b.benefit,b.status,b.employer_monthly,b.months]),[['Medical','enrolled',250,12],['Dental','enrolled',15.55,12]]);
 assert.equal(person(P).benefits,null,'someone not in the file stays unknown, not zero');
 // The letter takes the tier from the rate table by price, never the file's plan name.
 assert.match(person(R).support,/Letter medical plan and tier: Sample Tier/);assert.match(person(R).support,/Letter full monthly medical premium: 500.00/);
 assert.match(person(R).support,/Job notes: keep/);assert.match(person(S).support,/Letter medical enrollment: Not participating/);
 await as('authenticated',B);assert.equal((await open()).people.find(x=>x.id===R).benefits.length,2);
 await as('authenticated',A);
 await assert.rejects(()=>importBenefits(only([line()],R),0),{code:'40001'});
 // A changed election replaces what the last import wrote; no longer in the file means unknown again.
 done=await importBenefits(only([declined],R),done.import);
 page=await open();
 assert.match(person(R).support,/Letter medical enrollment: Not participating/);assert.doesNotMatch(person(R).support,/full monthly medical premium/);
 assert.match(person(S).support,/Letter medical enrollment: Unknown/);assert.equal(person(S).benefits,null);
 // A reviewer's own choice is kept.
 const version=Number(/Letter benefits version: (\d+)/.exec(person(R).support)[1]);
 await participation(R,version,'ineligible',null);
 done=await importBenefits(only([line()],R),done.import);
 assert.deepEqual([done.letters,done.letters_kept],[0,1]);page=await open();
 assert.match(person(R).support,/Letter medical enrollment: Not eligible/);
 done=await importBenefits(only([line()],S),done.import);page=await open();
 assert.match(person(R).support,/Letter medical enrollment: Not eligible/);assert.match(person(S).support,/Letter medical enrollment: Confirmed/);
 // A 401(k)-only edit is not a medical choice: the next file still corrects medical.
 const versionOf=id=>Number(/Letter benefits version: (\d+)/.exec(person(id).support)[1]);
 await participation(S,versionOf(S),null,'yes');
 done=await importBenefits(only([declined],S),done.import);page=await open();
 assert.equal(done.letters,1);assert.match(person(S).support,/Letter medical enrollment: Not participating/);assert.doesNotMatch(person(S).support,/Sample Tier/);
 assert.match(person(S).support,/Letter 401\(k\) participation: Participating/);
 // Another year's import in between leaves the letter and its history alone.
 done=await importBenefits(only([line()],S),done.import,2028);
 const settled=versionOf(S);
 done=await importBenefits(only([declined],S),done.import);page=await open();
 assert.deepEqual([done.letters,versionOf(S)],[1,settled],'the same election is not written twice');
 done=await importBenefits(only([line()],S),done.import);page=await open();
 assert.match(person(S).support,/Letter medical enrollment: Confirmed/);
 // A hand-made choice stays through a 401(k) edit too.
 await participation(R,versionOf(R),null,'yes');
 done=await importBenefits([...only([line()],R),...only([line()],S)],done.import);page=await open();
 assert.deepEqual([done.letters,done.letters_kept],[1,1]);assert.match(person(R).support,/Letter medical enrollment: Not eligible/);
 // Choosing by hand what the file said is still a hand-made choice, through either edit.
 await participation(S,versionOf(S),'ineligible',null);page=await open();
 await participation(S,versionOf(S),'yes',null,'Sample Tier',500,12);
 done=await importBenefits(only([declined],S),done.import);page=await open();
 assert.deepEqual([done.letters,done.letters_kept],[0,1]);assert.match(person(S).support,/Letter medical enrollment: Confirmed/);
 await participation(S,versionOf(S),'unknown',null);
 done=await importBenefits(only([line()],S),done.import);page=await open();assert.equal(done.letters,1);
 await benefits(S,versionOf(S),'yes','Sample Tier',500,12,null);
 done=await importBenefits(only([declined],S),done.import);page=await open();
 assert.equal(done.letters_kept,1);assert.match(person(S).support,/Letter medical enrollment: Confirmed/);
 await participation(S,versionOf(S),'unknown',null);
 done=await importBenefits(only([line()],S),done.import);page=await open();
 // No rate at that price, or another plan year: costs are saved and the letter claims nothing.
 done=await importBenefits(only([line({employer_monthly:251})],S),done.import);page=await open();
 assert.match(person(S).support,/Letter medical enrollment: Unknown/);assert.equal(person(S).benefits[0].employer_monthly,251);
 const before=person(S).support;
 done=await importBenefits(only([line()],S),done.import,2028);page=await open();
 assert.equal(person(S).support,before);assert.equal(page.benefits_import.plan_year,2028);
 await db.exec('reset role');
 assert.equal(await support(P),letterP,'people outside the file are untouched');
 assert.equal(await query("select count(*)::int as value from silo_pay_review.people where id in ('"+R+"','"+S+"') and base in (50000,20)"),2,'pay is never changed');
 // The saved letter: same gate as the import, one version per save.
 await as('anon',null);await assert.rejects(()=>saveLetter(),{code:'42501'});
 await as('authenticated',ADMIN);await assert.rejects(()=>saveLetter(),{code:'42501'});
 await as('authenticated',B);await assert.rejects(()=>saveLetter(),{code:'42501'}); // decide without export
 await as('authenticated',A,'aal1');await assert.rejects(()=>saveLetter(),{code:'42501'});
 await as('authenticated',A);
 await db.query("select set_config('request.path','/rpc/chat_run_readonly_query',false)");
 await assert.rejects(()=>query('select public.owner_pay_review_save_letter($1,0,$2::jsonb) as value',[C,JSON.stringify(LETTER)]),{code:'42501'});
 await assert.rejects(()=>saveLetter(LETTER,0,O),{code:'42501'});
 await assert.rejects(()=>db.exec('select * from silo_pay_review.letter_versions'),{code:'42501'});
 await assert.rejects(()=>query('select silo_pay_review.current_letter($1) as value',[C]),{code:'42501'});
 const {title:_,...untitled}=LETTER;
 for(const bad of [null,[],{},untitled,{...LETTER,extra:1},{...LETTER,title:' '},{...LETTER,title:'two\nlines'},{...LETTER,title:'x'.repeat(201)},
   {...LETTER,opening:'\n '},{...LETTER,closing:'x'.repeat(4001)},{...LETTER,closing:'a\u0007b'},{...LETTER,closing:null},{...LETTER,medical_share:101},{...LETTER,medical_share:-1},
   {...LETTER,match_percent:'4'},{...LETTER,match_percent:1.005},{...LETTER,show_total:'true'},{...LETTER,show_total:null}])
   await assert.rejects(()=>saveLetter(bad),{code:'22023'},JSON.stringify(bad)?.slice(0,80));
 assert.equal((await open()).letter,null);
 const first=await saveLetter();
 const {version:saved,at,by,...content}=first;
 assert.deepEqual([saved,by,content],[1,'Sample Owner',LETTER]);assert.ok(at);
 await assert.rejects(()=>saveLetter(LETTER,0),{code:'40001'});
 assert.equal((await saveLetter({...LETTER,match_percent:4},1)).version,2);
 assert.equal((await open()).letter.match_percent,4);assert.equal((await exp()).letter.version,2);
 await as('authenticated',B);assert.equal((await open()).letter.version,2);
 await db.exec('reset role');
 assert.equal(await query('select count(*)::int as value from silo_pay_review.letter_versions'),2,'an earlier letter is kept');
 console.log('PASS: letter gate, refused content, conflicts and kept versions');
 await db.exec(`update silo_pay_review.cycles set open=false where id='${C}'`);
 await as('authenticated',A);await assert.rejects(()=>saveLetter(LETTER,2),{code:'42501'});
 await as('authenticated',A);await assert.rejects(()=>importBenefits(only([line()],S),done.import),{code:'42501'});
 console.log('PASS: benefit import gate, refused fields, atomic replace, conflicts, letter fill by price, and hand-made choices kept');
} finally { await db.close(); }
