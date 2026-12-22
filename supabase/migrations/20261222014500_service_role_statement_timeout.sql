-- 20261222014500: the sync's own role gets 60 seconds, not a browser's 8.
--
-- Every write the Shopify sync makes goes through PostgREST as `service_role`,
-- and PostgREST's login role `authenticator` carries `statement_timeout = 8s`
-- at the session level. `set role` does not change a session's timeout, and
-- service_role had no setting of its own, so a server job rebuilding a run of
-- days has been working to a browser's budget.
--
-- Measured on production 2026-12-22, from `pg_db_role_setting`: anon 3s,
-- authenticated 8s, silo_integration 30s, silo_revoked 5s, sammie_ro 120s --
-- every role deliberately given a number except the one the platform's own
-- jobs run as.
--
-- What that cost, 2026-12-20 to 2026-12-22: `shopify_commit_sales_day_rebuild`
-- failed on every store on every run with `canceling statement due to
-- statement timeout`, 55 recorded failures, while the gp3 burst credits were
-- exhausted and every page read came off a throttled disk. The work itself is
-- small -- an average swap stages 485 rows and the largest 4,404 -- so on a
-- healthy instance it fits in 8s easily. That is the problem: it fit by luck.
--
-- 60s, not more, and Blake chose the number (2026-12-22): it clears every
-- measured sync write with room over, and a runaway service-role statement is
-- still stopped inside a minute. A service-role query that genuinely needs
-- longer -- a full matview refresh -- does not belong on the API at all.
alter role service_role set statement_timeout = '60s';

-- PostgREST reads a role's settings when it builds its schema cache, so
-- without this the change waits for the next reload.
notify pgrst, 'reload config';

insert into supabase_migrations.schema_migrations (version, name)
values ('20261222014500', 'service_role_statement_timeout')
on conflict do nothing;
