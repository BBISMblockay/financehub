select 'Owner pay review API is private and registered' as check_name,
  case when to_regnamespace('silo_pay_review') is null
     or to_regclass('silo_pay_review.people') is null
     or to_regclass('silo_pay_review.decision_versions') is null
     or to_regprocedure('public.owner_pay_review_open(uuid)') is null
     or to_regprocedure('public.owner_pay_review_save(uuid,uuid,text,numeric,text,boolean,integer)') is null
     or to_regprocedure('public.owner_pay_review_export(uuid)') is null then 'MISSING'
   when has_schema_privilege('anon','silo_pay_review','usage')
     or has_schema_privilege('authenticated','silo_pay_review','usage')
     or has_function_privilege('anon','public.owner_pay_review_open(uuid)','execute')
     or has_function_privilege('anon','public.owner_pay_review_save(uuid,uuid,text,numeric,text,boolean,integer)','execute')
     or has_function_privilege('anon','public.owner_pay_review_export(uuid)','execute')
     or (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
         where n.nspname='silo_pay_review' and c.relkind='r' and c.relrowsecurity) <> 6
     then 'CRITICAL: owner review boundary mismatch'
   else 'OK' end as status;
