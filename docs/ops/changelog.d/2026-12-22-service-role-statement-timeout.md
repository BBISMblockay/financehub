## 2026-12-22 — The sync's own role gets 60 seconds, not a browser's 8

`20261222014500_service_role_statement_timeout.sql`.

Every write the Shopify sync makes goes through PostgREST as `service_role`,
and PostgREST's login role `authenticator` carries `statement_timeout = 8s` on
the session. `set role` does not change a session's timeout, and `service_role`
had no setting of its own — so the nightly sync has been rebuilding runs of
sales days on the same budget as a page read.

From `pg_db_role_setting` on production: `anon` 3s, `authenticated` 8s,
`silo_integration` 30s, `silo_revoked` 5s, `sammie_ro` 120s. Every role was
deliberately given a number except the one the platform's own jobs run as.

What it cost: from 2026-12-20 to 2026-12-22, `shopify_commit_sales_day_rebuild`
failed on every store on every run with `canceling statement due to statement
timeout` — 55 recorded failures — while the instance's burst IO credits were
exhausted. The work itself is small: an average swap stages 485 rows and the
largest 4,404, which is milliseconds on a healthy instance. It had been fitting
inside 8 seconds by luck, and stopped.

60 seconds, Blake's pick: it clears every measured sync write with room over,
and a runaway service-role statement is still stopped inside a minute. Anything
that genuinely needs longer — a full matview refresh — does not belong on the
API in the first place.

Checked by a new verify fragment, because nothing else would notice the setting
going away: the sync would simply start failing again the next time the disk is
slow. The fragment checks the VALUE, not the key — a role reset to 8s carries a
`statement_timeout` of its own and would have passed a presence test while being
the exact fault this migration exists to fix (cycle 1 of #1913 caught that). It
reads the bound as an interval rather than comparing to the literal `60s`, so a
later deliberate raise to 90s or 120s is not a false red; what can never return
is a budget at or under the browser's, or none at all.
