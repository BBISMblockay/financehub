-- Snapchat Ads: the CONNECTION only. No new metric tables, by design.
--
-- Snapchat is the fifth ad platform, and the fifth to land in
-- `marketing_kpis_daily` beside Google, Meta, TikTok and Amazon -- so this
-- migration adds no table. `marketing_kpis_daily.platform` has been a
-- name-shape CHECK since 20261103080000 ('^[a-z][a-z0-9_]{1,63}$'), which
-- 'snapchat_ads' satisfies, so the KPI table needs nothing at all. What
-- blocks reusing the existing plumbing is the four CHECKs and the two account
-- columns below.
--
-- WHAT SNAPCHAT NEEDS THAT GOOGLE, META AND TIKTOK DO NOT: the ad account's
-- OWN TIMEZONE. Snap refuses a DAY-granularity stats request whose start_time
-- and end_time are not aligned to midnight in the ad account's timezone, and
-- "midnight UTC" is not that boundary for any account outside UTC. So the
-- zone is a column of its own rather than a key in `meta`, for exactly the
-- reason `amazon_region` is (20261120050000): the nightly sync reads it on
-- every call, and the wrong value does not fail loudly -- it quietly fetches
-- the wrong days. A null is allowed because the OAuth callback inserts the
-- row before the account is chosen, the two-step every ad platform here
-- follows; fetchSnapchatAdsRows then asks Snap for the account rather than
-- guessing.
--
-- Read live before writing (pg_get_constraintdef, 2026-12-14) -- the lists are
-- re-typed, not appended to, so dropping a value while extending them is the
-- real risk, and verify_v2_schema.sql asserts each existing value separately:
--   ad_platform_connections_platform_check:
--     CHECK (platform = ANY (ARRAY['google_ads','meta_ads','tiktok_ads','ga4','search_console','amazon_ads']))
--   ad_platform_oauth_states_platform_check:
--     CHECK (platform = ANY (ARRAY['google_ads','ga4','tiktok_ads','search_console','meta_ads','amazon_ads']))

alter table public.ad_platform_connections
  drop constraint if exists ad_platform_connections_platform_check;
alter table public.ad_platform_connections
  add constraint ad_platform_connections_platform_check
  check (platform in ('google_ads', 'meta_ads', 'tiktok_ads', 'ga4', 'search_console', 'amazon_ads', 'snapchat_ads'));

alter table public.ad_platform_oauth_states
  drop constraint if exists ad_platform_oauth_states_platform_check;
alter table public.ad_platform_oauth_states
  add constraint ad_platform_oauth_states_platform_check
  check (platform in ('google_ads', 'ga4', 'tiktok_ads', 'search_console', 'meta_ads', 'amazon_ads', 'snapchat_ads'));

-- The account selector, alongside google_customer_id / ga4_property_id /
-- meta_ad_account_id / tiktok_advertiser_id / amazon_profile_id. Snap calls it
-- an AD ACCOUNT and identifies it with a UUID, stored as text for the same
-- reason every other account id here is: it is an opaque identifier SILO
-- echoes back in a URL, never arithmetic.
alter table public.ad_platform_connections
  add column if not exists snapchat_ad_account_id text;

alter table public.ad_platform_connections
  add column if not exists snapchat_timezone text;

comment on column public.ad_platform_connections.snapchat_ad_account_id is
  'Snapchat Ads ad account id (a UUID). Addressed as /v1/adaccounts/{id} on every Marketing API call. Chosen by the Integrations account picker after OAuth, which is also what switches sync_enabled on.';
comment on column public.ad_platform_connections.snapchat_timezone is
  'The IANA zone of that Snapchat ad account, e.g. America/Los_Angeles. A DAY-granularity stats request must be aligned to midnight in it, so the sync needs it on every call; null means the sync asks Snapchat for the account instead.';

-- THE COLUMN GRANT, and it is not optional. ad_platform_connections grants
-- SELECT to `authenticated` COLUMN BY COLUMN (access_token and refresh_token
-- are withheld on purpose), and Postgres rejects a select that merely NAMES an
-- ungranted column with "permission denied for table" -- for the TABLE. On
-- 2026-12-01 the two Amazon columns shipped without this and /v2/integrations
-- rendered NO ad cards at all for every workspace, Google and Meta included,
-- because one query lists every column. 20261201004000 fixed it after the
-- fact; this migration does it in the same breath as the columns, which is
-- the rule that incident bought. verify_v2_schema.sql now fails on an
-- ungranted, non-withheld column on this table, so a repeat is caught before
-- it reaches a browser.
grant select (snapchat_ad_account_id, snapchat_timezone)
  on public.ad_platform_connections to authenticated;

-- The nightly's sync_jobs row for this platform. job_type is a CHECK list, so
-- it is extended the way 20261120050000 extended it: read the LIVE definition,
-- keep every member, add one. Re-typing the list by hand is how a value gets
-- silently dropped, and a dropped value only fails at the next write.
do $$
declare
  cur text;
  members text;
begin
  select pg_get_constraintdef(oid) into cur
    from pg_constraint
   where conname = 'sync_jobs_job_type_check' and conrelid = 'public.sync_jobs'::regclass;
  if cur is null then
    raise exception 'sync_jobs_job_type_check not found; read the live job_type constraint before adding snapchat_ads_kpis';
  end if;
  if cur ~ '''snapchat_ads_kpis''' then
    return;
  end if;
  members := substring(cur from 'ARRAY\[(.*?)\]');
  if members is null or members = '' then
    raise exception 'sync_jobs_job_type_check has an unexpected shape (%); extend it by hand after reading it', cur;
  end if;
  execute 'alter table public.sync_jobs drop constraint sync_jobs_job_type_check';
  execute format(
    'alter table public.sync_jobs add constraint sync_jobs_job_type_check check (job_type = any (array[%s, %L::text]))',
    members, 'snapchat_ads_kpis'
  );
end $$;

-- ── integration_bootstrap_jobs.integration: append 'snapchat_ads' ───────────
-- The first-sync queue refuses an integration it does not know, deliberately:
-- an unknown value must fail at enqueue rather than sit in the queue as a row
-- no drainer claims. Snapchat now has a plan (BOOTSTRAP_PLANS in
-- scripts/lib/integration-bootstrap-core.mjs) and the account picker enqueues
-- against it, so it belongs in the list. Without this the picker's "choose the
-- ad account" step saves the account and then fails to queue the first import,
-- leaving a connection that tests fine and syncs nothing until the nightly.
do $$
declare
  cname text;
  cur text;
  members text;
begin
  select conname, pg_get_constraintdef(oid) into cname, cur
  from pg_constraint
  where conrelid = 'public.integration_bootstrap_jobs'::regclass
    and contype = 'c'
    and pg_get_constraintdef(oid) like '%integration%'
    and pg_get_constraintdef(oid) like '%shopify%'
  limit 1;

  if cname is null then
    raise exception 'no integration CHECK found on integration_bootstrap_jobs; read the live constraint before adding snapchat_ads';
  end if;

  if cur ~ '''snapchat_ads''' then
    return;
  end if;

  members := substring(cur from 'ARRAY\[(.*?)\]');
  if members is null or members = '' then
    raise exception 'the integration CHECK has an unexpected shape (%); extend it by hand after reading it', cur;
  end if;

  execute format('alter table public.integration_bootstrap_jobs drop constraint %I', cname);
  execute format(
    'alter table public.integration_bootstrap_jobs add constraint %I check (integration = any (array[%s, %L::text]))',
    cname, members, 'snapchat_ads'
  );
end $$;

-- New columns on a public table: refresh Ask SILO's map.
select public.refresh_chat_schema_catalog();
