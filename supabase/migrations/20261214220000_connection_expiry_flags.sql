-- Reconnect flags: tell a workspace before one of its grants dies.
--
-- The grant belongs to the customer, not to SILO (Blake, 2026-12-14: "qbo on
-- users, not me? so reconnect flag not backend force"), so nothing here
-- refreshes or forces anything. It reads the dates SILO already stores and
-- says, in the workspace's own Integrations page and bell, that a person has
-- to sign in again before a named day.
--
-- WHICH DATE IS THE ONE WORTH A BELL. Measured live 2026-12-14 across every
-- connection table that carries one:
--   * `token_expires_at` is the SHORT-LIVED access token everywhere -- an hour
--     for Shopify, hours for QuickBooks, minutes to days for Google -- and
--     every sync refreshes it by itself. Belling on it would be pure noise.
--   * `refresh_token_expires_at` is the date a PERSON has to act on. Only
--     quickbooks_connections (100 days) and shopify_connections (90 days)
--     carry one.
--   * The generic rule that covers the rest: when a row holds NO refresh
--     token, its access token is the whole grant, so `token_expires_at` IS its
--     life. That is what catches Meta -- ten active connections on 2026-12-14,
--     none with a refresh token, every one dying 2026-12-26, and a Meta
--     long-lived token can only be renewed by a person re-authorising.
-- So: reconnect_at = refresh_token_expires_at when the table has one and it is
-- set, else token_expires_at when there is no refresh token, else nothing. A
-- refreshable token with no refresh-token expiry never needs a person and is
-- deliberately absent from both views.
--
-- silo_mcp_connections is deliberately NOT here: a refused MCP call already
-- marks that row and the Ask SILO connector list already offers Sign in
-- (20261207043000), so a second flag on the same thing would be two voices.

-- ── What is expiring, for the workspace ─────────────────────────────────────
-- A deliberate definer wrapper (security_invoker = false): it reads token
-- columns no page is granted, and must say only whether a refresh token EXISTS
-- -- never a token value, which is why every select below is a boolean or a
-- date. Its explicit `company_entity_id = active_company_id()` is therefore the
-- tenant boundary, as it is for every other definer wrapper in this schema.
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
         coalesce(c.refresh_token_expires_at,
                  case when c.refresh_token is null then c.token_expires_at end),
         '/v2/integrations.html'
    from public.shopify_connections c
   where c.is_active
     and coalesce(c.refresh_token_expires_at,
                  case when c.refresh_token is null then c.token_expires_at end) is not null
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
 where r.company_entity_id = public.active_company_id();

comment on view public.silo_connection_expiry_v is
  'Every active connection of the ACTIVE workspace whose grant has an end date a '
  'person has to act on, with days left and a state of ok / due / expired. '
  'Definer wrapper on purpose: it reads token columns no page is granted and '
  'reports only whether a refresh token exists, so its own '
  'company_entity_id = active_company_id() is the tenant boundary.';

grant select on public.silo_connection_expiry_v to authenticated, service_role;
revoke all on public.silo_connection_expiry_v from anon;

-- ── The same thing for a platform admin, across every workspace ─────────────
create or replace view public.silo_connection_expiry_all_v
with (security_invoker = false) as
with rows as (
  select c.id as connection_id, c.company_entity_id, 'quickbooks'::text as provider,
         c.realm_id::text as account_label, c.refresh_token_expires_at as reconnect_at
    from public.quickbooks_connections c
   where c.is_active and c.refresh_token_expires_at is not null
  union all
  select c.id, c.company_entity_id, 'shopify', c.shop_domain,
         coalesce(c.refresh_token_expires_at,
                  case when c.refresh_token is null then c.token_expires_at end)
    from public.shopify_connections c
   where c.is_active
     and coalesce(c.refresh_token_expires_at,
                  case when c.refresh_token is null then c.token_expires_at end) is not null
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
 where public.is_platform_admin();

comment on view public.silo_connection_expiry_all_v is
  'Every expiring grant in every workspace, for a platform admin only. The '
  'is_platform_admin() predicate IS the boundary: this view is a definer '
  'wrapper and deliberately crosses tenants.';

grant select on public.silo_connection_expiry_all_v to authenticated, service_role;
revoke all on public.silo_connection_expiry_all_v from anon;

-- ── The daily watch ─────────────────────────────────────────────────────────
-- One bell per connection per threshold per GRANT -- not per day, and not once
-- for the life of the row. The event key carries the threshold and the end date
-- itself, and silo_notify collapses a repeat, so a grant that sits at 29 days
-- for a day does not bell twice and a person told at 30 hears again only at 14.
--
-- The end date is in the key because a connection is RENEWED IN PLACE: a Meta
-- reconnect, and a QuickBooks or Shopify re-grant, update the same row with a
-- new expiry. Keyed on the connection alone, the second grant's 30/14/3-day
-- bells would collide with the first grant's and be swallowed, and nobody would
-- be warned a second time -- which is exactly the case this feature exists for.
-- Day resolution: a date that moves is a new grant and deserves its own
-- countdown, and a bell can repeat only when that date has genuinely changed.
--
-- It reads the tables directly rather than through the views above, because
-- both views answer for the CALLER's workspace (or for a platform admin), and
-- this function runs on the cron clock with no caller at all.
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
               coalesce(c.refresh_token_expires_at,
                        case when c.refresh_token is null then c.token_expires_at end)
          from public.shopify_connections c
         where c.is_active
           and coalesce(c.refresh_token_expires_at,
                        case when c.refresh_token is null then c.token_expires_at end) is not null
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

revoke all on function public.silo_connection_expiry_watch() from public, anon, authenticated;

select public.silo_cron_define(
  'connection_expiry_watch',
  'Bells a workspace''s admins 30, 14 and 3 days before one of its grants dies, and on the day',
  '35 13 * * *',
  'select public.silo_connection_expiry_watch();',
  2980
);
