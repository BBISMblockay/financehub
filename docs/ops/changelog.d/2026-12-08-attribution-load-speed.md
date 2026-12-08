## 2026-12-08 — Attribution: three waits removed from the load

Blake: *"attribution still loading too slow to show ui"*. Page files only; no migration, nothing
deployed, no change to any figure the page reports.

- **Boot was six round trips before the report's own chrome could mount.** The profile, the store
  list, the day-coverage rollup and the workspace's chosen stores do not depend on one another;
  they now go out together, so it is three (session, active company, then the batch).
- **Ad spend was asked for only once the last day of orders had landed**, although it depends on
  no order. Its request now goes out alongside the ledger read, so the two waits overlap instead
  of running end to end.
- **Both big reads went in lock-step waves** (`for(i+=4) await Promise.all(slice)`): a wave could
  not start until its own slowest request returned, so with four in flight and one slow day, three
  connections sat idle every wave. `v2/silo-attribution-pool.js` keeps exactly the same ceiling
  (four for the ledger, six for the journey read — the ceiling is the point, a wide burst of
  report RPCs is what made the WoW report cancel its own queries) and holds it full. Modelled over
  31 days with occasional stragglers: 3.5s → 2.2s at four in flight, 3.1s → 1.5s at six.

Pinned by `scripts/tests/silo-attribution-pool.test.mjs` and, in the browser suite, by the order of
the reads themselves — the page draws the same thing either way, so no assertion about what it
*shows* could ever have caught these. Six mutations: lockstep, unbounded, finishorder,
startprogress, serialboot, spendafter.
