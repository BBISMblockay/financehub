-- ── Seeding is offered on the shared side of products only (20261210220000) ──
-- A product inside a launch card is what the launch asks reps to push: it is
-- written from a PLAN and carries no store path, so the one-product discount a
-- seed code needs cannot be made, and a claim against it sits approved for
-- ever showing the rep "Code on its way". Both halves of the gate are checked,
-- because losing either one re-opens that dead end. Written as a scalar, so a
-- function that was dropped or renamed is reported rather than returning no
-- row at all.
select
  case
    when to_regprocedure('public.affiliate_portal_seed_request(text, uuid, text, text)') is null
      then 'MISSING: affiliate_portal_seed_request (20261113093000/20261120030000 not applied)'
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'affiliate_portal_seed_request'
         and p.prosrc like '%f.parent_source_id is null%')
      then 'CRITICAL: affiliate_portal_seed_request offers seeding on a launch''s products (20261210220000 not applied)'
    when not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'affiliate_portal_seed_request'
         and p.prosrc like '%f.product_path is not null%')
      then 'CRITICAL: affiliate_portal_seed_request offers seeding on a product with no store path, whose code can never be made (20261210220000)'
    else 'ok'
  end as affiliate_seed_shared_products_only_check;
