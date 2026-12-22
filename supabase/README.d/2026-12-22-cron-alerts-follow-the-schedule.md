## Job alerts follow the schedule, and clear (20261222190417)

- `silo_cron_watchdog()` calls a job late only when BOTH its `overdue_minutes`
  since the last good run AND its next scheduled turn (plus up to two hours) have
  passed. `silo_cron_next_turn(schedule, after)` reads the cron expression. A
  weekly job may therefore carry a window shorter than a week.
- `silo_notifications.resolved_at` marks an alert that stopped being true. Every
  watchdog tick resolves the `cron_job_overdue` rows it did not raise itself, and
  `silo_notifications_v` leaves resolved rows out. Rows are kept; the resolved
  row gives up its `event_key` so the same stall can be reported again.
- One open item per person: it follows a platform admin between workspaces.
- The newest good run of each job is never pruned from `silo_cron_runs`.
