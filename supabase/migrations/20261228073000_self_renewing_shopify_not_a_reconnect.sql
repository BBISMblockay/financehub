-- A Shopify login that renews itself is not a reconnect.
--
-- 20261214220000 read "no refresh token" as "the access token is the whole
-- grant". That is wrong for shopify_connections.auth_method =
-- 'client_credentials': SILO holds the store's own app id and secret in
-- shopify_client_credentials and mints a new 24-hour token from them before
-- every sync (ensureShopifyAccessToken, scripts/lib/shopify-auth-lib.mjs). There
-- is no refresh token because none is needed. So the watch told those
-- workspaces' admins to sign in again every single day, about a new expiry date
-- each time, while their stores synced normally.
--
-- The Shopify rule is now:
--   * client_credentials WITH its stored credentials: renews itself, so nothing
--     -- until the token is three days past its end while sync is on. Syncs run
--     every two hours and renew inside the last two hours of a token's life, so
--     that long means the store's app is being refused and a person is needed.
--     With sync off nobody renews it, and a lapsed token means nothing.
--   * client_credentials WITHOUT stored credentials: cannot renew. Its token's
--     end is a real one, as before.
--   * everything else: unchanged.
-- QuickBooks, ad platforms and Klaviyo are unchanged. The same expression is in
-- both views and the watch; the suite asserts the three agree.

create or replace view public.silo_connection_expiry_v
with (security_invoker = false) as
with rows as (
  select c.id                        as connection_id,
         c.company_entity_id,
         'quickbooks'::text          as provider,
         'QuickBooks'::text          as provider_label,
         c.realm_id::text            as account_label,
         c.refresh_token_expires_at  as reconnect_at,
         '/v2/integrations.html'::text as reconnect_url
    from public.quickbooks_connections c
   where c.is_active and c.refresh_token_expires_at is not null
  union all
  select c.id, c.company_entity_id, 'shopify', 'Shopify', c.shop_domain,
         case
           when c.auth_method = 'client_credentials'
                and exists (select 1 from public.shopify_client_credentials k where k.connection_id = c.id)
             then case when c.sync_enabled and c.token_expires_at < now() - interval '3 days'
                       then c.token_expires_at end
           else coalesce(c.refresh_token_expires_at,
                         case when c.refresh_token is null then c.token_expires_at end)
         end,
         '/v2/integrations.html'
    from public.shopify_connections c
   where c.is_active
  union all
  select c.id, c.company_entity_id, c.platform, initcap(replace(c.platform, '_', ' ')), null,
         case when c.refresh_token is null then c.token_expires_at end,
         '/v2/integrations.html'
    from public.ad_platform_connections c
   where c.is_active and c.refresh_token is null and c.token_expires_at is not null
  union all
  select c.id, c.company_entity_id, 'klaviyo', 'Klaviyo', null,
         case when c.refresh_token is null then c.token_expires_at end,
         '/v2/integrations.html'
    from public.klaviyo_connections c
   where c.is_active and c.refresh_token is null and c.token_expires_at is not null
)
select r.connection_id,
       r.company_entity_id,
       r.provider,
       r.provider_label,
       r.account_label,
       r.reconnect_at,
       -- Whole days, never negative, and rounded the same way the two-step
       -- countdown rounds (20261214210000): two countdowns in one product that
       -- disagree about what "3 days" means are worse than either rule. A date
       -- already past is 0, not a negative number.
       greatest(0, ceil(extract(epoch from (r.reconnect_at - now())) / 86400.0))::integer as days_left,
       case when r.reconnect_at <= now() then 'expired'
            when r.reconnect_at <= now() + interval '30 days' then 'due'
            else 'ok' end as state,
       r.reconnect_url
  from rows r
 where r.company_entity_id = public.active_company_id()
   and r.reconnect_at is not null;

create or replace view public.silo_connection_expiry_all_v
with (security_invoker = false) as
with rows as (
  select c.id as connection_id, c.company_entity_id, 'quickbooks'::text as provider,
         c.realm_id::text as account_label, c.refresh_token_expires_at as reconnect_at
    from public.quickbooks_connections c
   where c.is_active and c.refresh_token_expires_at is not null
  union all
  select c.id, c.company_entity_id, 'shopify', c.shop_domain,
         case
           when c.auth_method = 'client_credentials'
                and exists (select 1 from public.shopify_client_credentials k where k.connection_id = c.id)
             then case when c.sync_enabled and c.token_expires_at < now() - interval '3 days'
                       then c.token_expires_at end
           else coalesce(c.refresh_token_expires_at,
                         case when c.refresh_token is null then c.token_expires_at end)
         end
    from public.shopify_connections c
   where c.is_active
  union all
  select c.id, c.company_entity_id, c.platform, null,
         case when c.refresh_token is null then c.token_expires_at end
    from public.ad_platform_connections c
   where c.is_active and c.refresh_token is null and c.token_expires_at is not null
  union all
  select c.id, c.company_entity_id, 'klaviyo', null,
         case when c.refresh_token is null then c.token_expires_at end
    from public.klaviyo_connections c
   where c.is_active and c.refresh_token is null and c.token_expires_at is not null
)
select r.connection_id,
       r.company_entity_id,
       e.title as company_title,
       r.provider,
       r.account_label,
       r.reconnect_at,
       greatest(0, ceil(extract(epoch from (r.reconnect_at - now())) / 86400.0))::integer as days_left,
       case when r.reconnect_at <= now() then 'expired'
            when r.reconnect_at <= now() + interval '30 days' then 'due'
            else 'ok' end as state
  from rows r
  left join public.entities e on e.id = r.company_entity_id
 where public.is_platform_admin()
   and r.reconnect_at is not null;

create or replace function public.silo_connection_expiry_watch()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r_con  record;
  r_adm  record;
  v_mark integer;
  v_sent integer := 0;
  v_rows integer := 0;
begin
  for r_con in
    select x.*
      from (
        select c.id as connection_id, c.company_entity_id, 'QuickBooks'::text as label,
               c.realm_id::text as account, c.refresh_token_expires_at as reconnect_at
          from public.quickbooks_connections c
         where c.is_active and c.refresh_token_expires_at is not null
        union all
        select c.id, c.company_entity_id, 'Shopify', c.shop_domain,
               case
                 when c.auth_method = 'client_credentials'
                      and exists (select 1 from public.shopify_client_credentials k where k.connection_id = c.id)
                   then case when c.sync_enabled and c.token_expires_at < now() - interval '3 days'
                             then c.token_expires_at end
                 else coalesce(c.refresh_token_expires_at,
                               case when c.refresh_token is null then c.token_expires_at end)
               end
          from public.shopify_connections c
         where c.is_active
        union all
        select c.id, c.company_entity_id, initcap(replace(c.platform, '_', ' ')), null,
               case when c.refresh_token is null then c.token_expires_at end
          from public.ad_platform_connections c
         where c.is_active and c.refresh_token is null and c.token_expires_at is not null
        union all
        select c.id, c.company_entity_id, 'Klaviyo', null,
               case when c.refresh_token is null then c.token_expires_at end
          from public.klaviyo_connections c
         where c.is_active and c.refresh_token is null and c.token_expires_at is not null
      ) x
     where x.reconnect_at <= now() + interval '30 days'
     order by x.reconnect_at
  loop
    v_rows := v_rows + 1;

    -- Which threshold this crossing belongs to. 0 is the day it died.
    v_mark := case
      when r_con.reconnect_at <= now() then 0
      when r_con.reconnect_at <= now() + interval '3 days'  then 3
      when r_con.reconnect_at <= now() + interval '14 days' then 14
      else 30 end;

    for r_adm in
      select em.user_id
        from public.entity_memberships em
       where em.entity_id = r_con.company_entity_id
         and em.role in ('owner_admin', 'admin')
    loop
      if public.silo_notify(
           r_con.company_entity_id,
           'connection_expiring',
           case when v_mark = 0
                then r_con.label || ' needs you to sign in again'
                else r_con.label || ' needs you to sign in again within '
                     || v_mark::text || ' days' end
             || coalesce(' (' || r_con.account || ')', ''),
           '/v2/integrations.html',
           'silo_connection_expiry_v',
           r_con.connection_id,
           r_adm.user_id,
           case when v_mark <= 3 then 'warn' else 'info' end,
           null,
           'conn_expiry:' || r_con.connection_id::text
             || ':' || (r_con.reconnect_at at time zone 'UTC')::date::text
             || ':' || v_mark::text
         ) is not null
      then
        v_sent := v_sent + 1;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('expiring', v_rows, 'notified', v_sent);
end;
$$;

-- `create or replace` keeps the grants; stated again because the function must
-- never be client-callable.
revoke all on function public.silo_connection_expiry_watch() from public, anon, authenticated;

-- ── The false bells already sent ────────────────────────────────────────────
-- Resolved, not deleted: silo_notifications_v hides a resolved row. Only bells
-- about a connection that renews itself and is not overdue under the rule above,
-- so a re-run can never clear a genuine one.
--
-- The event key is released with it. silo_notifications_event_uq counts resolved
-- rows, and the genuine warning for the same token has the same key as an
-- "expired" bell the old rule sent: left in place it would swallow that warning.
update public.silo_notifications n
   set resolved_at = now(),
       event_key = n.event_key || ':resolved:' || n.id::text
  from public.shopify_connections c
 where n.kind = 'connection_expiring'
   and n.source_id = c.id
   and n.resolved_at is null
   and c.auth_method = 'client_credentials'
   and exists (select 1 from public.shopify_client_credentials k where k.connection_id = c.id)
   and not (c.sync_enabled and c.token_expires_at < now() - interval '3 days');
