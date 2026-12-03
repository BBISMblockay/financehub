-- Checks and rollback for 20261203081500_shopify_channel_map_attribution.sql.
--
-- NOTHING HERE NEEDS RUNNING BY HAND. The migration itself adds the three
-- columns AND seeds the answer the removed hardcoded list gave, for every
-- company that already has orders, so no workspace's numbers move on the
-- merge. These are the queries that prove it, and the one that undoes it.
--
-- 1. READ-ONLY. Every channel a company has orders on, and what attribution
--    now does with it. A row with commerce_channel NULL is not a problem: the
--    model falls back to Shopify's universal source names for it. A row whose
--    source_name is a numeric app id AND is NULL would be -- that is the case
--    the seed exists to cover.
select e.entity_key,
       o.source_name,
       count(*)                                        as orders,
       m.display_name,
       m.commerce_channel,
       coalesce(m.credit_name, m.display_name)         as credited_as,
       m.ad_platform
  from public.shopify_orders o
  join public.entities e on e.id = o.company_entity_id
  left join public.shopify_channel_map m
         on m.company_entity_id = o.company_entity_id
        and m.source_name = o.source_name
 group by e.entity_key, o.source_name, m.display_name, m.commerce_channel, m.credit_name, m.ad_platform
 order by e.entity_key, count(*) desc;

-- 2. READ-ONLY. The one thing that would be wrong: a numeric Shopify app id
--    with orders and no decision. Must return no rows.
select e.entity_key, o.source_name, count(*) as orders
  from public.shopify_orders o
  join public.entities e on e.id = o.company_entity_id
  left join public.shopify_channel_map m
         on m.company_entity_id = o.company_entity_id
        and m.source_name = o.source_name
 where o.source_name ~ '^[0-9]+$'
   and o.source_name in ('2329312', '3890849')
   and m.commerce_channel is null
 group by e.entity_key, o.source_name;

-- 3. Linking an ad platform to a channel. Amazon Ads buys placements on the
--    Amazon channel, so once that connection is live this gives its spend its
--    own row on the attribution page beside Amazon-channel sales, instead of
--    dividing it into storefront-attributed revenue. Run it for ONE company,
--    with that company's entity id.
--
-- update public.shopify_channel_map
--    set ad_platform = 'amazon_ads'
--  where company_entity_id = '<entity id>'
--    and source_name in ('amazon', 'amazon-us', 'sell-on-amazon');

-- 4. Rollback. Dropping the columns takes the CHECK and every seeded value
--    with them, and the model falls straight back to its universal defaults.
--
-- alter table public.shopify_channel_map
--   drop column commerce_channel,
--   drop column credit_name,
--   drop column ad_platform;
-- select public.refresh_chat_schema_catalog();
