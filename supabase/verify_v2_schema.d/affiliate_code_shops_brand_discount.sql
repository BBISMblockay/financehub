-- ── Imported codes connected per store (20261216180000) ──
-- Catalog reads only: a plain table reference resolves at PLAN time.
select
  case
    when to_regclass('public.affiliate_code_shops') is null
      then 'MISSING: affiliate_code_shops'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'affiliate_code_shops'
                        and column_name = 'brand_discount_id')
      then 'MISSING: affiliate_code_shops.brand_discount_id (20261216180000 not applied) -- the store sweep cannot record an imported code as connected'
    else 'ok'
  end as affiliate_code_shops_brand_discount;
