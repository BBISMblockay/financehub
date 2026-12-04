-- Supabase Cron, part 2 of 2: the nine jobs whose timing is part of the
-- promise. Part 1 (20261205020000) is the machinery.
--
-- Each job is one line: at the minute it is due, ask `silo-cron-dispatch` to
-- start that job's existing workflow. Nothing else about any job changes --
-- not its driver, not its identity, not its logs -- and each workflow's own
-- `schedule:` block is deleted in the same commit, so there is exactly one
-- clock.
--
-- WHY THE CADENCES ARE THE OLD ONES
--
-- Every schedule below is the one that workflow already asked for. The fix is
-- that it will now happen: the first-sync sweep asking for every 15 minutes
-- has been getting about two runs a day. Asking MORE often was tempting and
-- is left alone on purpose -- a job that starts on time is the whole of the
-- problem, and more runs an hour would add queue pressure to the same GitHub
-- that is already dropping work.
--
-- Minutes are staggered so nine jobs never queue in the same second.
--
-- WHAT HAPPENS BEFORE THE SECRETS ARE SET
--
-- silo_cron_call returns `scheduler_not_configured` until Vault holds the base
-- URL and the scheduler key, and the function answers 503 until it has the
-- repository and a token. So merging this is safe on its own: every job
-- records an error row and nothing runs twice, nothing runs early, and
-- nothing is lost. The old workflows keep their manual buttons throughout.

-- Auto-pay. Four times a day because "Friday" is each company's own Friday in
-- its own timezone, which no single UTC time can be; the database claims each
-- Friday once, so the later calls are no-ops. Its own catch-up reaches back
-- three days, which is why eight hours of silence is the point at which
-- somebody should hear about it.
select public.silo_cron_define(
  'silo_affiliate_autopay',
  'Build, approve and send the Friday affiliate payouts',
  '35 1,7,13,19 * * *',
  $cmd$select public.silo_cron_call_once('silo_affiliate_autopay', 'silo-cron-dispatch', '{"job":"affiliate_autopay"}'::jsonb);$cmd$,
  480
);

-- The first-sync sweep. The one job whose GitHub coverage was 2%: a new
-- workspace's first import waited hours for a slot that mostly never came.
select public.silo_cron_define(
  'silo_integration_bootstrap',
  'Start the queued first imports for newly connected integrations',
  '3-59/15 * * * *',
  $cmd$select public.silo_cron_call_once('silo_integration_bootstrap', 'silo-cron-dispatch', '{"job":"integration_bootstrap"}'::jsonb);$cmd$,
  45
);

-- Scheduled reports. Customers chose these hours, which is where late is
-- embarrassing rather than untidy.
select public.silo_cron_define(
  'silo_report_email_sync',
  'Send the reports whose schedule is due',
  '5 13,14,15,18,23 * * *',
  $cmd$select public.silo_cron_call_once('silo_report_email_sync', 'silo-cron-dispatch', '{"job":"report_email_sync"}'::jsonb);$cmd$,
  960
);

-- Affiliate code pauses and resumes, and the emails that go with them. Dated
-- by the person who set them.
select public.silo_cron_define(
  'silo_affiliate_code_schedules',
  'Apply affiliate code pauses and resumes that have come due',
  '25 */2 * * *',
  $cmd$select public.silo_cron_call_once('silo_affiliate_code_schedules', 'silo-cron-dispatch', '{"job":"affiliate_code_schedules"}'::jsonb);$cmd$,
  300
);

-- Commissions, which have to settle before the payout window.
select public.silo_cron_define(
  'silo_affiliate_commissions',
  'Accrue affiliate commissions for the window just closed',
  '0 14 * * *',
  $cmd$select public.silo_cron_call_once('silo_affiliate_commissions', 'silo-cron-dispatch', '{"job":"affiliate_commissions"}'::jsonb);$cmd$,
  1560
);

select public.silo_cron_define(
  'silo_on_deck_prepare',
  'Refresh the On deck queue',
  '20 * * * *',
  $cmd$select public.silo_cron_call_once('silo_on_deck_prepare', 'silo-cron-dispatch', '{"job":"on_deck_prepare"}'::jsonb);$cmd$,
  180
);

select public.silo_cron_define(
  'silo_card_coding_prepare',
  'Prepare card coding suggestions for the morning queue',
  '41 10 * * *',
  $cmd$select public.silo_cron_call_once('silo_card_coding_prepare', 'silo-cron-dispatch', '{"job":"card_coding_prepare"}'::jsonb);$cmd$,
  1560
);

select public.silo_cron_define(
  'silo_quickbooks_ledger_mirror',
  'Mirror the QuickBooks ledger so the books agree',
  '23 12 * * *',
  $cmd$select public.silo_cron_call_once('silo_quickbooks_ledger_mirror', 'silo-cron-dispatch', '{"job":"quickbooks_ledger_mirror"}'::jsonb);$cmd$,
  1560
);

select public.silo_cron_define(
  'silo_billing_usage_post',
  'Post the usage billing for the day just closed',
  '40 9 * * *',
  $cmd$select public.silo_cron_call_once('silo_billing_usage_post', 'silo-cron-dispatch', '{"job":"billing_usage_post"}'::jsonb);$cmd$,
  1560
);
