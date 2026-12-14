-- ── Bootstrap dispatch reserves for every ad platform (20261214220000) ──
-- Catalog only: a plain table reference resolves at PLAN time and would abort
-- this file between a merge and its apply.
--
-- reserve_bootstrap_dispatch() used to list the ad platforms by name, so a new
-- one could be queued with no way to reserve a runner: the connect answers
-- "already requested or running" and nothing runs until the */15 cron. The
-- list is gone and the row's own platform column is the test. A reappearing
-- list is the regression, and it is invisible from the outside, so it is
-- checked here against the live function body.
select
  case
    when to_regprocedure('public.reserve_bootstrap_dispatch(uuid)') is null
      then 'MISSING: reserve_bootstrap_dispatch(uuid)'
    when pg_get_functiondef('public.reserve_bootstrap_dispatch(uuid)'::regprocedure)
         not like '%c.platform = j.integration%'
      then 'CRITICAL: reserve_bootstrap_dispatch no longer matches a connection by its own platform'
    when pg_get_functiondef('public.reserve_bootstrap_dispatch(uuid)'::regprocedure)
         like '%j.integration in (%'
      then 'CRITICAL: reserve_bootstrap_dispatch names ad platforms in a list again; a new platform cannot start its first import (20261214220000 undone)'
    else 'ok: reserve_bootstrap_dispatch reserves for any ad platform by its connection row'
  end as reserve_bootstrap_dispatch_any_platform;
