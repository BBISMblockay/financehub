-- ── Early Shopify deletion notice (20261231230000) ──
select 'Store deletion: a notice sooner than 48 hours' as check_name,
       case when (select count(*) from pg_proc where prosrc like '%uninstalled_at%'
                   and oid in (to_regprocedure('public.store_deletion_from_shopify()'),
                               to_regprocedure('public.store_deletion_note_uninstall(text,timestamptz)'))) < 2
              then 'MISSING: 20261231230000 is owed; such a request can never run'
            when has_function_privilege('authenticated', to_regprocedure('public.store_deletion_note_uninstall(text,timestamptz)'), 'execute')
              then 'CRITICAL: a client can write when a store left'
            else 'ok applied' end as result;
