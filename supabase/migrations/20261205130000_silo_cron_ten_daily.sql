-- Supabase Cron, phase 2: the ten daily jobs.
--
-- 20261205021000 moved the nine jobs whose timing is part of a promise. These
-- ten are the nightly ones, and the measurements that justify moving them are
-- the same ones: over the seven days to 2026-12-04 the daily workflows ran a
-- median EIGHT HOURS from the hour they asked for. `report-tieouts-nightly`,
-- whose cron says 13:17 UTC, started at 21:29, 15:53, 11:48, 03:52, 21:17,
-- 20:55 and 21:58 on successive days. A nightly number that lands at 21:29 is
-- not a nightly number.
--
-- WHAT DOES NOT MOVE, DELIBERATELY
--
-- `shopify-sync` and `ad-platforms-sync` stay on GitHub's clock. They were
-- measured and they are the two that arrive on time, their runs are long, and
-- a dropped run of either loses data nothing can recover -- so there is no
-- problem here to fix and a real cost to touching them. (Blake, 2026-12-05:
-- "shopify sync seemed to be great prior to this".)
--
-- EVERY CADENCE IS THE OLD ONE
--
-- Hour for hour, minute for minute, run count for run count. Two jobs keep
-- their two slots a day (`klaviyo-sync`, `redo-marketing-sync`) and the
-- forecast candidate run keeps its ONE day a month. Nothing is made more
-- frequent: a job that starts when it asked to is the whole of the problem.
--
-- Each workflow's own `schedule:` block is deleted in the same commit, so no
-- job has two clocks -- `scripts/tests/silo-cron-dispatch.test.mjs` fails if
-- one grows one back.

-- The attribution pair. Both ask for 12:25 and only one of them runs: the
-- repo variables decide, and the collector's own `if` stands down when
-- coverage is enabled. They are scheduled a minute apart so two dispatches
-- never land in the same second, which is the only thing that changes about
-- them.
select public.silo_cron_define(
  'silo_shopify_attribution',
  'Collect and publish Shopify attribution snapshots',
  '25 12 * * *',
  $cmd$select public.silo_cron_call_once('silo_shopify_attribution', 'silo-cron-dispatch', '{"job":"shopify_attribution"}'::jsonb);$cmd$,
  1560
);

select public.silo_cron_define(
  'silo_shopify_attribution_coverage',
  'Walk each store attribution history deeper, oldest gap first',
  '26 12 * * *',
  $cmd$select public.silo_cron_call_once('silo_shopify_attribution_coverage', 'silo-cron-dispatch', '{"job":"shopify_attribution_coverage"}'::jsonb);$cmd$,
  1560
);

-- Windsor (ad spend).
select public.silo_cron_define(
  'silo_windsor_sync',
  'Pull marketing spend and metrics through Windsor',
  '15 11 * * *',
  $cmd$select public.silo_cron_call_once('silo_windsor_sync', 'silo-cron-dispatch', '{"job":"windsor_sync"}'::jsonb);$cmd$,
  1560
);

-- The tie-outs. This is the one the measurement embarrassed most, and it is
-- the check that tells anybody a SILO report has stopped reconciling.
select public.silo_cron_define(
  'silo_report_tieouts',
  'Reconcile every SILO report against a second path to its numbers',
  '17 13 * * *',
  $cmd$select public.silo_cron_call_once('silo_report_tieouts', 'silo-cron-dispatch', '{"job":"report_tieouts"}'::jsonb);$cmd$,
  1560
);

-- Affiliate discovery's nightly find.
select public.silo_cron_define(
  'silo_affiliate_nightly_find',
  'Find the night''s affiliate candidates for each program',
  '15 13 * * *',
  $cmd$select public.silo_cron_call_once('silo_affiliate_nightly_find', 'silo-cron-dispatch', '{"job":"affiliate_nightly_find"}'::jsonb);$cmd$,
  1560
);

-- The drift check. It is the thing that notices a migration not applied or a
-- function not deployed, so its own silence is expensive.
select public.silo_cron_define(
  'silo_deployment_drift',
  'Compare production schema and deployed functions with main',
  '0 12 * * *',
  $cmd$select public.silo_cron_call_once('silo_deployment_drift', 'silo-cron-dispatch', '{"job":"deployment_drift"}'::jsonb);$cmd$,
  1560
);

-- The integration reconciler.
select public.silo_cron_define(
  'silo_reconcile_integrations',
  'Reconcile every workspace integration against what it last synced',
  '0 15 * * *',
  $cmd$select public.silo_cron_call_once('silo_reconcile_integrations', 'silo-cron-dispatch', '{"job":"reconcile_integrations"}'::jsonb);$cmd$,
  1560
);

-- Klaviyo. TWO slots a day, as before: a morning pull and an evening one.
-- pg_cron takes the same comma list GitHub's two `- cron:` lines expressed,
-- so this is one job with two slots rather than two jobs.
--
-- The second slot existed BECAUSE GitHub drops runs, and it is kept anyway:
-- the sync is an idempotent overwrite of a trailing window, so a second run
-- after a successful first costs a few requests, and Klaviyo's campaign report
-- allows only 2 a minute and 225 a day -- which the workflow's own concurrency
-- group, untouched here, is what protects.
--
-- Its 11:00 was chosen so Pacific yesterday is complete, not to sit behind the
-- ad-platforms sync: the two write different tables, and ad platforms stays on
-- GitHub's clock, so no ordering between them could be promised either way.
select public.silo_cron_define(
  'silo_klaviyo_sync',
  'Pull Klaviyo campaigns, flows and metrics',
  '0 11,17 * * *',
  $cmd$select public.silo_cron_call_once('silo_klaviyo_sync', 'silo-cron-dispatch', '{"job":"klaviyo_sync"}'::jsonb);$cmd$,
  960
);

-- Redo marketing. Also two slots a day, for the same reason and with the same
-- idempotent trailing window.
select public.silo_cron_define(
  'silo_redo_marketing_sync',
  'Pull Redo returns and exchange marketing data',
  '45 10,16 * * *',
  $cmd$select public.silo_cron_call_once('silo_redo_marketing_sync', 'silo-cron-dispatch', '{"job":"redo_marketing_sync"}'::jsonb);$cmd$,
  960
);

-- The forecast candidate run: ONE day a month, the 3rd, at 13:00. Its overdue
-- window is 32 days, because anything shorter would bell every platform admin
-- for the 29 days a monthly job is correctly silent.
select public.silo_cron_define(
  'silo_forecast_candidate_run',
  'Score the month''s forecast candidates',
  '0 13 3 * *',
  $cmd$select public.silo_cron_call_once('silo_forecast_candidate_run', 'silo-cron-dispatch', '{"job":"forecast_candidate_run"}'::jsonb);$cmd$,
  46080
);
