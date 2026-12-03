-- The channel map becomes the source of truth for attribution channels.
--
-- WHY. v2/silo-attribution-model.js carried two hardcoded objects naming every
-- sales channel, INCLUDING one company's own Shopify app ids. That breaks the
-- project's standing rule -- company facts live in data, never in shared code --
-- and it is wrong for everyone else: another tenant's marketplace orders match
-- none of those keys, so they fall through to the advertising model and can be
-- credited to Meta, Google or TikTok. A marketplace order arrives already
-- attributed to its channel; inferring ad credit for it inflates the ad
-- channels.
--
-- public.shopify_channel_map already holds one row per source_name per company
-- with the company's own label. Two columns make it answer the two questions
-- the model actually asks:
--
--   commerce_channel  TRUE  = the sale belongs to this channel outright, and no
--                             advertising credit is inferred (a marketplace,
--                             POS, wholesale, a draft order).
--                     FALSE = ordinary storefront traffic; run the attribution
--                             model.
--                     NULL  = not decided yet; the model falls back to Shopify's
--                             own universal source names, which is all a company
--                             that has never opened this page can be judged by.
--
--   ad_platform       the ad_platform_connections.platform whose spend belongs
--                     beside this channel's revenue, or NULL. Amazon Ads buys
--                     placements on the Amazon channel, so its spend is honest
--                     beside Amazon-channel sales and dishonest divided into
--                     storefront-attributed revenue.
--
-- Both are nullable and nothing is seeded here: WHICH of a company's channels
-- are marketplaces is that company's own fact, and a migration that wrote one
-- company's answer would be the hardcoding this removes.
--   credit_name       the name this channel is CREDITED under, when it differs
--                     from display_name. display_name is already published --
--                     shopify_orders_v.resolved_channel_name reads it, and Ask
--                     SILO answers from that -- so a company cannot rename a
--                     channel for attribution without moving a number someone
--                     else reads. It also matters backwards: allocations are
--                     stored with the name they were credited under, so a
--                     rename splits one channel's history into two rows on the
--                     report. NULL means display_name.
alter table public.shopify_channel_map
  add column if not exists commerce_channel boolean,
  add column if not exists credit_name text,
  add column if not exists ad_platform text;

comment on column public.shopify_channel_map.commerce_channel is
  'TRUE: sales on this channel are credited to the channel itself and never to an ad channel. FALSE: run the attribution model. NULL: undecided, the model uses Shopify''s universal source names.';
comment on column public.shopify_channel_map.credit_name is
  'Name this channel is credited under in attribution when it differs from display_name (which is published through shopify_orders_v). NULL means display_name.';
comment on column public.shopify_channel_map.ad_platform is
  'ad_platform_connections.platform whose spend belongs beside this channel''s revenue, or NULL.';

-- A platform name has the same shape the ad tables use. Checked by shape, not
-- by a list, for the same reason ad_platform_connections stopped listing them:
-- a new platform must not need a migration here.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.shopify_channel_map'::regclass
       and conname = 'shopify_channel_map_ad_platform_shape') then
    alter table public.shopify_channel_map
      add constraint shopify_channel_map_ad_platform_shape
      check (ad_platform is null or ad_platform ~ '^[a-z][a-z0-9_]{1,40}$');
  end if;
end $$;

select public.refresh_chat_schema_catalog();
