-- ── Store data deletion within 30 days (20261231220000) ──
-- Catalogs only, so it parses before the apply. The table list lives in
-- store_deletion_scope(), and this reads its text for any store table left out.
select 'Store data deletion' as check_name,
       case
         when to_regclass('public.store_deletion_requests') is null
           or to_regprocedure('public.store_deletion_step(uuid,integer)') is null
           or not exists (select 1 from pg_trigger where tgname = 'store_deletion_note_install' and tgrelid = to_regclass('public.shopify_connections'))
           then 'MISSING: 20261231220000 is owed'
         when exists (select 1 from pg_proc p
                       where p.pronamespace = 'public'::regnamespace and p.proname like 'store\_deletion\_%'
                         and has_function_privilege('anon', p.oid, 'execute'))
           or has_table_privilege('authenticated', to_regclass('public.store_deletion_requests'), 'insert, update, delete')
           or has_table_privilege('authenticated', to_regclass('public.shopify_store_installs'), 'select, insert, update, delete')
           then 'CRITICAL: a client can write or run a store deletion'
         when exists (
           -- A table that holds a store's rows and is not on the list would be
           -- left behind without anyone knowing.
           select 1 from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
            where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
              and (a.attname = 'shop_domain' or exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.contype = 'f'
                                                          and k.confrelid = to_regclass('public.shopify_connections') and a.attnum = any (k.conkey)
                                                          and a.attname = 'connection_id'))
              and position('''' || c.relname || '''' in (select prosrc from pg_proc
                    where oid = to_regprocedure('public.store_deletion_scope()'))) = 0)
           then 'INCOMPLETE: a table holds store data and is not in store_deletion_scope()'
         else 'ok applied'
       end as result;
