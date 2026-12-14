-- Bootstrap dispatch: stop naming the ad platforms, test the ROW instead.
--
-- 20261204143000 generalised reserve_bootstrap_dispatch() from Meta to every
-- integration, and in doing so wrote the ad platforms out as a list:
--
--   j.integration in ('google_ads','ga4','meta_ads','tiktok_ads',
--                     'amazon_ads','search_console')
--
-- Snapchat Ads (20261214240000) added a sixth ad platform to
-- integration_bootstrap_jobs.integration and to ad_platform_connections.platform
-- but could not add itself to that list, because the list lives inside a
-- function body in an earlier migration. The effect is silent and is exactly
-- the failure 20261204143000 was written to fix: the job is queued,
-- integration-bootstrap-wake asks to reserve a dispatch, the reservation
-- refuses because the integration is not in the list, the handler answers
-- `requested: false`, the admin is told the import "is already requested or
-- running" -- and nothing runs until the */15 cron happens along. Measured on
-- Amazon before that migration: 2h14m.
--
-- The list was never load-bearing. The clause's real test is the next line,
-- `c.platform = j.integration`: a row in ad_platform_connections whose own
-- platform column equals the integration IS an ad platform, by definition of
-- that table's CHECK constraint. The list only restated, less reliably, what
-- the join already proves -- and no other integration can collide with it,
-- because 'shopify', 'redo' and 'klaviyo' are not values ad_platform_connections
-- will accept in that column.
--
-- So the list goes. Every other condition is unchanged: same table, same
-- is_active + sync_enabled requirement, same two-minute throttle, same
-- Meta-only lease check. Meta still reaches it on exactly the same terms. The
-- next ad platform after Snapchat needs nothing here.
--
-- Idempotent; `create or replace` keeps the existing grants (service_role
-- only), which are re-stated below for the same reason the original did.

create or replace function public.reserve_bootstrap_dispatch(p_job_id uuid)
returns boolean
language sql
set search_path to ''
as $function$
  with reserved as (
    update public.integration_bootstrap_jobs j
       set dispatch_requested_at = now()
     where j.id = p_job_id
       and j.status = 'pending'
       -- The throttle. A double-click, two tabs, or a retry after a network
       -- blip must not each spend a runner.
       and (j.dispatch_requested_at is null
            or j.dispatch_requested_at < now() - interval '2 minutes')
       and (
         -- Shopify: one row per connection, and sync must be switched on --
         -- the page switches it on as part of connecting, so a false here is
         -- somebody's later decision and is respected.
         (j.integration = 'shopify' and exists (
            select 1 from public.shopify_connections c
             where c.id = j.connection_id
               and c.company_entity_id = j.company_entity_id
               and c.is_active = true
               and c.sync_enabled = true))
         -- Every ad platform, Search Console included: one shared table, and
         -- the row's own `platform` must be the integration the job names.
         -- That equality is the whole test; see the header for why the list
         -- of platform names that used to sit here is gone.
         or exists (
            select 1 from public.ad_platform_connections c
             where c.id = j.connection_id
               and c.company_entity_id = j.company_entity_id
               and c.platform = j.integration
               and c.is_active = true
               and c.sync_enabled = true)
         -- Redo: one row per company, carries NO sync_enabled column, so
         -- is_active is the whole test (its nightly runs on is_active alone).
         or (j.integration = 'redo' and exists (
            select 1 from public.redo_connections c
             where c.company_entity_id = j.company_entity_id
               and c.is_active = true))
         -- Klaviyo: one row per company, and its sync does read sync_enabled.
         or (j.integration = 'klaviyo' and exists (
            select 1 from public.klaviyo_connections c
             where c.company_entity_id = j.company_entity_id
               and c.is_active = true
               and c.sync_enabled = true))
       )
       -- Meta's lease, unchanged and still Meta's alone: ad_sync_leases is
       -- taken by every Meta sync path, and dispatching a run that would
       -- immediately find the connection leased is a wasted runner.
       -- claim_integration_bootstrap_job() applies the same condition.
       and not exists (
         select 1 from public.ad_sync_leases l
          where j.integration = 'meta_ads'
            and l.connection_id = j.connection_id
            and l.company_entity_id = j.company_entity_id
            and l.lease_until > now())
    returning 1
  )
  select exists(select 1 from reserved);
$function$;

revoke all on function public.reserve_bootstrap_dispatch(uuid) from anon;
revoke all on function public.reserve_bootstrap_dispatch(uuid) from authenticated;
revoke all on function public.reserve_bootstrap_dispatch(uuid) from public;
grant execute on function public.reserve_bootstrap_dispatch(uuid) to service_role;
