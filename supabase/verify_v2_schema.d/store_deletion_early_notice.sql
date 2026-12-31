-- ── Early Shopify deletion notice (20261231230000) ──
select 'Store deletion: a notice sooner than 48 hours' as check_name,
       case when coalesce((select prosrc from pg_proc where oid = to_regprocedure('public.store_deletion_record(uuid,text,text,timestamptz)')), '')
                 like '%p_asked_at := v_granted%' then 'ok applied'
            else 'MISSING: 20261231230000 is owed; such a request can never run' end as result;
