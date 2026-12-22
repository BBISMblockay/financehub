-- A job is late only by its own schedule; a stale alert leaves the bell.
\ir ../migrations/20261222190417_cron_alerts_follow_the_schedule.sql
