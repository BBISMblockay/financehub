-- 20261204050000 -- the per-store code records get their same-company twin,
-- and the codes:create verifier is pointed at the per-store function.
--
-- 20261204010000 added affiliate_code_shops with a single-column reference
-- to affiliate_codes and did NOT end with
-- attach_affiliate_same_company_twins(), which every affiliate migration owes
-- (20261111181000). RLS checks only a row's own company, so without the
-- composite twin a company A row can name company B's code id -- and that is
-- exactly the row that hands back a discount id. `verify_v2_schema.sql` has
-- reported CRITICAL "an affiliate reference has no same-company twin" on
-- production since 20261204010000 was applied, which is how this was found.
--
-- Safe by construction: the function only ADDS constraints, and only where
-- parent and child both carry company_entity_id. The guard trigger on
-- affiliate_code_shops stamps company_entity_id FROM the code, so no existing
-- row can disagree with its code and the ALTER cannot fail on today's data.
--
-- The cascade stays the cascade: affiliate_code_shops.code_id was created
-- `on delete cascade` first, so its trigger fires first and the NO ACTION
-- twin added here sees no rows left to refuse.

select public.attach_affiliate_same_company_twins();

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.affiliate_code_shops'::regclass
                    and contype = 'f' and array_length(conkey, 1) = 2) then
    raise exception 'affiliate_code_shops still has no same-company twin';
  end if;
end $$;

-- The codes made BEFORE per-store records existed get theirs, so nothing has
-- to infer which store a code's own shopify_discount_id belongs to.
--
-- It can be inferred safely only today: back then SILO made a code solely
-- where the program resolved to ONE store (pickConnection), which is the
-- single ticked store, or the connection the program's links open. Once a
-- brand re-points a program at a different store that is no longer true, and
-- the id would be read as naming a discount in a shop it was never made in --
-- a number that names somebody else's discount there.
--
-- Idempotent: nothing is inserted where a record already exists, and a code
-- with no store to name is left alone rather than guessed at.
do $backfill$
declare
  -- The pause/end stamps live on affiliate_codes in production
  -- (20261119050000 and the pause work that followed). They are named through
  -- the catalog so this file also applies to a schema built without them.
  v_paused text := case when exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'affiliate_codes' and column_name = 'shopify_paused_at')
    then 'c.shopify_paused_at' else 'null::timestamptz' end;
  v_ended text := case when exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'affiliate_codes' and column_name = 'shopify_ended_at')
    then 'c.shopify_ended_at' else 'null::timestamptz' end;
  v_one text :=
    $sql$ select conn.shop_domain
            from public.shopify_connections conn
           where conn.company_entity_id = c.company_entity_id
             and coalesce(conn.is_active, true)
             and (
               -- the one store the program ticks
               (coalesce(array_length(p.shop_domains, 1), 0) = 1
                  and lower(conn.shop_domain) = lower(p.shop_domains[1]))
               -- or, with nothing ticked, the store the program's links open
               or (coalesce(array_length(p.shop_domains, 1), 0) = 0
                  and p.store_url is not null
                  and lower(conn.shop_domain) = lower(split_part(regexp_replace(p.store_url, '^https?://', ''), '/', 1)))
               -- or, nothing ticked and a store address that names no store
               -- of theirs -- a brand's own domain, which is the common case
               -- -- the company's SOLE live connection, which is the last
               -- thing pickConnection falls back to and so is where the code
               -- was made.
               or (coalesce(array_length(p.shop_domains, 1), 0) = 0
                  and 1 = (select count(*) from public.shopify_connections c2
                            where c2.company_entity_id = c.company_entity_id
                              and coalesce(c2.is_active, true)))
             ) $sql$;
begin
  execute format($fmt$
    insert into public.affiliate_code_shops
      (company_entity_id, code_id, shop_domain, shopify_discount_id, shopify_created_at,
       shopify_created_via_app, shopify_paused_at, shopify_ended_at)
    select c.company_entity_id, c.id, s.shop_domain, c.shopify_discount_id, c.created_at, 'SILO', %s, %s
      from public.affiliate_codes c
      join public.affiliate_programs p
        on p.id = c.program_id and p.company_entity_id = c.company_entity_id
      cross join lateral (%s limit 2) s
     where c.shopify_discount_id is not null
       and not exists (select 1 from public.affiliate_code_shops x where x.code_id = c.id)
       and 1 = (select count(*) from (%s) t)
    on conflict (code_id, shop_domain) do nothing
  $fmt$, v_paused, v_ended, v_one, v_one);
end $backfill$;
