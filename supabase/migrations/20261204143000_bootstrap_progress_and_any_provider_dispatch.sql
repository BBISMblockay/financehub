-- 20261204143000_bootstrap_progress_and_any_provider_dispatch.sql
--
-- TWO THINGS, both about a first sync starting NOW and being watchable.
--
-- 1. A CONNECT DISPATCHES A RUN FOR ANY PROVIDER, NOT ONLY META.
--
-- reserve_bootstrap_dispatch() was written for the Meta immediate import and
-- says so in SQL: `j.integration = 'meta_ads'` plus an existence check against
-- ad_platform_connections. Every other integration therefore had no way to
-- reserve a dispatch, integration-bootstrap-wake refused it in the handler,
-- and its queued job waited for the */15 cron -- which on this repo arrives
-- late and in bursts. Measured 2026-12-04: Amazon Ads was connected and its
-- data sat waiting for the next scheduled run, which is the complaint this
-- migration exists to answer.
--
-- The replacement keeps Meta's behaviour EXACTLY (same table, same platform,
-- same is_active + sync_enabled requirement, same two-minute throttle) and
-- states the same requirement for every other integration against ITS OWN
-- connection table. The check is not cosmetic: a dispatch spends a GitHub
-- Actions runner, and a job whose connection was deleted, switched off or
-- never belonged to this company must not be able to spend one. The drainer
-- would cancel such a job on sight, so reserving for it is pure waste.
--
-- WHY THE CONNECTION CHECK IS PER TABLE AND NOT A LOOKUP TABLE. There are
-- four shapes: one row per connection keyed by id (shopify, every ad
-- platform), and one row per company (redo, klaviyo). The `syncFlag` differs
-- too -- redo_connections has no sync_enabled column at all -- and these are
-- the same four facts scripts/lib/integration-bootstrap-runner.mjs states in
-- CONNECTION_SOURCES. Deliberately no company name, entity id or entity_key
-- appears here: the branch is on the INTEGRATION, which is the vocabulary the
-- queue's own CHECK constraint already uses.
--
-- 2. LIVE PROGRESS, AS FACTS, ON THE JOB ROW.
--
-- `stages` records a per-stage verdict (done / running / error / skipped),
-- which is enough to say "4 of 9" and nothing more -- so a Shopify history
-- import that takes two hours showed one unchanged line for two hours. The
-- new `progress` column holds what the RUNNING stage is actually doing, as
-- numbers from the server and nothing else:
--
--   { stage, stage_index, stage_count, started_at, at,
--     done, total, unit, note }
--
-- `done`/`total`/`unit` are a real count of real units (Shopify history
-- windows, Search Console chunks, Klaviyo chunks, the steps of one ad
-- connection's sync) written by whatever is doing the work; `note` is a short
-- count it wants on screen ("48,210 orders"). A stage that cannot say how
-- much is left sends `done` with no `total`, and the page then shows the
-- count and NO percentage, because an invented percentage is worse than
-- none. Nothing derived is stored -- no percent, no label -- so the page and
-- the server cannot disagree about the same job.
--
-- It is jsonb and not columns because every field is optional, the shape is
-- display data for one open job, and a provider that one day reports
-- something extra should not need a migration. It is not a second queue and
-- holds no history: the record of what was imported is `stages` plus
-- sync_jobs.
--
-- WRITTEN BY THE SERVICE ROLE ONLY. The browser reads it through the existing
-- select policy (company-scoped) and never writes it: the existing
-- `integration_bootstrap_jobs_cancel` update policy's WITH CHECK requires
-- `status = 'cancelled'`, so an authenticated caller still cannot patch
-- progress onto a running job. No new grant, no new policy.
--
-- Idempotent throughout; `create or replace` keeps the existing grants on
-- reserve_bootstrap_dispatch (service_role only).

-- ── 1. The progress column ─────────────────────────────────────────────────
alter table public.integration_bootstrap_jobs
  add column if not exists progress jsonb not null default '{}'::jsonb;

comment on column public.integration_bootstrap_jobs.progress is
  'Live progress of the RUNNING stage, as server facts: '
  '{stage, stage_index, stage_count, started_at, at, done, total, unit, note}. '
  'No percentage is stored -- the page derives it from done/total, and shows '
  'none when total is absent. Service role writes it; the browser reads it.';

-- ── 2. A dispatch reservation for any provider ─────────────────────────────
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
         -- This is Meta's former clause, generalised; Meta reaches it on
         -- exactly the same terms as before.
         or (j.integration in ('google_ads', 'ga4', 'meta_ads', 'tiktok_ads',
                               'amazon_ads', 'search_console')
             and exists (
            select 1 from public.ad_platform_connections c
             where c.id = j.connection_id
               and c.company_entity_id = j.company_entity_id
               and c.platform = j.integration
               and c.is_active = true
               and c.sync_enabled = true))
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
