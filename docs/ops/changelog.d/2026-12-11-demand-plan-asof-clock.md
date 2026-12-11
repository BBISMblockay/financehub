## 2026-12-11 — Demand plan: the arrival phrase reads the plan's as-of date, not the clock

`arrivalPhrase` in `v2/demand-plan.js` read the module's own `S.asOf` and fell back to
`new Date()`, while `decisionsFor(state)` takes the plan it is describing as an argument. Any
caller holding its own state therefore got a phrase measured against the real clock: the unit
suite's fixture (as-of 2026-12-10, arrival 2026-12-11) read "9,275 units land tomorrow" until
2026-12-11, then "land today", and `demand-plan` went red on every open PR.

It now takes the as-of date from the plan it is given. In the page nothing changes —
`decisionsFor` is called with `S`, so the value is the same one — and the fixture is no longer
calendar-dependent. Mutation `clockasof` puts the clock back and the suite fails.
