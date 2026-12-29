-- ── Private owner pay review (20261217190000) ──
select 'Owner pay review API is private and registered' as check_name,
  case when to_regnamespace('silo_pay_review') is null
     or to_regclass('silo_pay_review.people') is null
     or to_regclass('silo_pay_review.decision_versions') is null
     or to_regclass('silo_pay_review.letter_benefit_edits') is null
     or to_regclass('silo_pay_review.medical_rates') is null
     or to_regprocedure('public.owner_pay_review_letter_medical_rates(uuid)') is null
     or to_regprocedure('public.owner_pay_review_save_letter_benefits(uuid,uuid,integer,text,text,numeric,integer,numeric,text)') is null
     or to_regprocedure('public.owner_pay_review_save_benefit_participation(uuid,uuid,integer,text,text,numeric,integer,text)') is null
     or to_regclass('silo_pay_review.benefits') is null
     or to_regclass('silo_pay_review.benefit_imports') is null
     or to_regclass('silo_pay_review.letter_medical_imports') is null
     or to_regclass('silo_pay_review.letter_versions') is null
     or to_regprocedure('public.owner_pay_review_save_letter(uuid,integer,jsonb)') is null
     or to_regprocedure('public.owner_pay_review_import_benefits(uuid,integer,bigint,text[],jsonb)') is null
     or to_regprocedure('public.owner_pay_review_open(uuid)') is null
     or to_regprocedure('public.owner_pay_review_save(uuid,uuid,text,numeric,text,boolean,integer)') is null
     or to_regprocedure('public.owner_pay_review_export(uuid)') is null then 'MISSING'
   when has_schema_privilege('anon','silo_pay_review','usage')
     or has_schema_privilege('authenticated','silo_pay_review','usage')
     or has_function_privilege('anon','public.owner_pay_review_save_letter_benefits(uuid,uuid,integer,text,text,numeric,integer,numeric,text)','execute')
     or not has_function_privilege('authenticated','public.owner_pay_review_save_letter_benefits(uuid,uuid,integer,text,text,numeric,integer,numeric,text)','execute')
     or has_function_privilege('anon','public.owner_pay_review_save_benefit_participation(uuid,uuid,integer,text,text,numeric,integer,text)','execute')
     or not has_function_privilege('authenticated','public.owner_pay_review_save_benefit_participation(uuid,uuid,integer,text,text,numeric,integer,text)','execute')
     or has_table_privilege('authenticated','silo_pay_review.letter_benefit_edits','select,insert,update,delete')
     or has_function_privilege('anon','public.owner_pay_review_letter_medical_rates(uuid)','execute')
     or has_table_privilege('authenticated','silo_pay_review.medical_rates','select,insert,update,delete')
     or has_table_privilege('authenticated','silo_pay_review.benefits','select,insert,update,delete')
     or has_table_privilege('authenticated','silo_pay_review.benefit_imports','select,insert,update,delete')
     or has_table_privilege('authenticated','silo_pay_review.letter_medical_imports','select,insert,update,delete')
     or has_table_privilege('authenticated','silo_pay_review.letter_versions','select,insert,update,delete')
     or has_function_privilege('anon','public.owner_pay_review_save_letter(uuid,integer,jsonb)','execute')
     or not has_function_privilege('authenticated','public.owner_pay_review_save_letter(uuid,integer,jsonb)','execute')
     or has_function_privilege('anon','public.owner_pay_review_import_benefits(uuid,integer,bigint,text[],jsonb)','execute')
     or not has_function_privilege('authenticated','public.owner_pay_review_import_benefits(uuid,integer,bigint,text[],jsonb)','execute')
     or has_function_privilege('anon','public.owner_pay_review_open(uuid)','execute')
     or has_function_privilege('anon','public.owner_pay_review_save(uuid,uuid,text,numeric,text,boolean,integer)','execute')
     or has_function_privilege('anon','public.owner_pay_review_export(uuid)','execute')
     or (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
         where n.nspname='silo_pay_review' and c.relkind='r' and c.relrowsecurity) <> 12
     then 'CRITICAL: owner review boundary mismatch'
   else 'OK' end as status;
