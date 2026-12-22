## 2026-12-22 — The weekly rollup rebuild takes its lock first

`20261222013000_rollup_rebuild_lock_order.sql`. Follow-up to #1908, found by
cycle 2 of its own review and shipped after it merged.

20261222001500 gave both refresh functions
`pg_advisory_xact_lock(hashtext('silo_rollup_rebuild'))` so two rebuilds can
never share a day, and left `rebuild_silo_rollups_full()` outside it. That
inverts the order the two paths take their locks in:

| | first | then waits for |
|---|---|---|
| weekly rebuild | row locks on the watermark rows it DELETEs | the advisory lock, inside the refresh it calls |
| incremental run | the advisory lock | row locks on the watermark row it UPSERTs |

PostgreSQL detects the cycle and aborts one of them, and the one it aborts may
be the weekly repair — the only thing that rebuilds a day whose source rows were
all deleted. The failure would surface as a cron error nobody reads, with a
rollup left wrong for another week.

One line: take the same lock first, before the DELETE. The advisory lock is
re-entrant within a transaction, so the refresh functions' own calls are
satisfied immediately.

Checked by `the weekly rebuild takes the lock before it clears the watermarks`
and the `lockafterdelete` mutation. A single-connection PGlite harness cannot
reproduce a deadlock, so the test pins the lock ORDER in the deployed function
body rather than the deadlock itself, and says so.
