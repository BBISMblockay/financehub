-- 20261210220000: seeding is offered on the SHARED side of products only.
-- A product inside a launch card is what the launch asks reps to push, and it
-- carries no store path, so a one-product discount cannot be made for it and a
-- claim against it sits approved forever. Both halves of the gate are checked:
-- losing either one re-opens that dead end.
select 'Affiliate seeding, shared products only' as check_name,
       case when p.prosrc like '%f.parent_source_id is null%'
             and p.prosrc like '%f.product_path is not null%'
            then 'OK' else 'CRITICAL: affiliate_portal_seed_request no longer gates seeding to shared products with a store path (20261210220000)' end as status
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'affiliate_portal_seed_request';
