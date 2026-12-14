-- ── Snapchat Ads connection (20261214210000) ──
-- Reads catalogs only: a plain table reference resolves at PLAN time and would
-- abort this file between a merge and its apply.
--
-- The COLUMN GRANT is the one worth stating out loud. ad_platform_connections
-- grants SELECT per column, and Postgres refuses a select that merely NAMES an
-- ungranted column with "permission denied for TABLE" -- so one ungranted
-- column empties the whole Integrations page, Google and Meta cards included,
-- which is exactly what the two Amazon columns did on 2026-12-01.
select
  case
    when to_regclass('public.ad_platform_connections') is null
      then 'MISSING: ad_platform_connections'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'ad_platform_connections'
                        and column_name = 'snapchat_ad_account_id')
      then 'MISSING: ad_platform_connections.snapchat_ad_account_id (20261214210000 not applied)'
    when not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'ad_platform_connections'
                        and column_name = 'snapchat_timezone')
      then 'MISSING: ad_platform_connections.snapchat_timezone (20261214210000 not applied)'
    when not has_column_privilege('authenticated', 'public.ad_platform_connections', 'snapchat_ad_account_id', 'select')
      then 'CRITICAL: snapchat_ad_account_id is not granted to authenticated -- every ad card on /v2/integrations.html goes blank'
    when not has_column_privilege('authenticated', 'public.ad_platform_connections', 'snapchat_timezone', 'select')
      then 'CRITICAL: snapchat_timezone is not granted to authenticated -- every ad card on /v2/integrations.html goes blank'
    -- The tokens stay withheld. A grant here would hand every member of the
    -- workspace a live Snapchat credential.
    when has_column_privilege('authenticated', 'public.ad_platform_connections', 'refresh_token', 'select')
      then 'CRITICAL: ad_platform_connections.refresh_token is readable by authenticated'
    else 'ok'
  end as snapchat_ads_columns;

-- Both platform CHECKs must carry snapchat_ads AND still carry every value
-- that was there before: the lists are re-typed rather than appended to, so a
-- dropped member is the real risk and it only fails at the next write.
select
  case
    when not exists (
      select 1 from pg_constraint
       where conname = 'ad_platform_connections_platform_check'
         and conrelid = 'public.ad_platform_connections'::regclass
         and pg_get_constraintdef(oid) like '%snapchat_ads%')
      then 'MISSING: ad_platform_connections_platform_check does not allow snapchat_ads'
    when not exists (
      select 1 from pg_constraint
       where conname = 'ad_platform_oauth_states_platform_check'
         and conrelid = 'public.ad_platform_oauth_states'::regclass
         and pg_get_constraintdef(oid) like '%snapchat_ads%')
      then 'MISSING: ad_platform_oauth_states_platform_check does not allow snapchat_ads'
    when exists (
      select 1 from unnest(array['google_ads', 'meta_ads', 'tiktok_ads', 'ga4', 'search_console', 'amazon_ads']) v
       where not exists (
         select 1 from pg_constraint
          where conname = 'ad_platform_connections_platform_check'
            and conrelid = 'public.ad_platform_connections'::regclass
            and pg_get_constraintdef(oid) like '%' || v || '%'))
      then 'CRITICAL: ad_platform_connections_platform_check dropped a platform while snapchat_ads was added'
    when not exists (
      select 1 from pg_constraint
       where conname = 'sync_jobs_job_type_check'
         and conrelid = 'public.sync_jobs'::regclass
         and pg_get_constraintdef(oid) like '%snapchat_ads_kpis%')
      then 'MISSING: sync_jobs.job_type does not allow snapchat_ads_kpis -- the nightly cannot open a job'
    when not exists (
      select 1 from pg_constraint
       where conrelid = 'public.integration_bootstrap_jobs'::regclass
         and contype = 'c'
         and pg_get_constraintdef(oid) like '%snapchat_ads%')
      then 'MISSING: integration_bootstrap_jobs.integration does not allow snapchat_ads -- choosing an account cannot queue the first import'
    else 'ok'
  end as snapchat_ads_checks;
