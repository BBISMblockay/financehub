-- ── Early Shopify deletion notice (20261231230000) ──
select 'Store deletion: a notice sooner than 48 hours' as check_name,
       case when (select count(*) from pg_proc where prosrc like '%uninstalled_at%'
                   and oid in (to_regprocedure('public.store_deletion_from_notice(text,timestamptz)'),
                               to_regprocedure('public.shopify_app_uninstalled(text,timestamptz)'))
                   and prosrc like '%shopify_store_installs%') = 2 then 'ok applied'
            else 'MISSING: 20261231230000 is owed; such a request can never run' end as result;
