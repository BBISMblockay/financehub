-- ── A refund is subtracted once per order (20261229170000) ───────────────────
-- The sync treats a missing cleanup function as "not installed yet" and carries
-- on, so this is where losing it turns red.
select 'refund rows once per location' as check_name,
  case
    when to_regprocedure('public.shopify_drop_retagged_refunds(uuid,text,text,jsonb)') is null
      or to_regprocedure('public.shopify_refund_row_hash(uuid,text,date,text,text,text,text,text)') is null
      then 'MISSING — run 20261229170000; a refund fetched again under a new location is subtracted twice'
    when has_function_privilege('authenticated', to_regprocedure('public.shopify_drop_retagged_refunds(uuid,text,text,jsonb)'), 'EXECUTE')
      or has_function_privilege('anon', to_regprocedure('public.shopify_drop_retagged_refunds(uuid,text,text,jsonb)'), 'EXECUTE')
      then 'BROKEN — a browser can call the refund cleanup; revoke it from anon and authenticated'
    when not has_function_privilege('service_role', to_regprocedure('public.shopify_drop_retagged_refunds(uuid,text,text,jsonb)'), 'EXECUTE')
      then 'BROKEN — the sync cannot call the refund cleanup'
    else 'ok'
  end as status;
