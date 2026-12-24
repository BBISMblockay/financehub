## Today as each person's own desk (`20261224060000`)

- No new table. What a person looks after is a `silo_today_watch_mutes` row keyed `area.<area>`, with `stance`
  (`first`, `fewer`) and `origin` (they said it, or they accepted SILO's suggestion). It is written by
  `silo_today_prefer()` and removed like any other row there; RLS keeps it to its owner and workspace.
- A preference only orders. `silo_area_open()` decides whether an area is theirs at all, from the gate named in
  `silo_board_areas.gate`; `silo_board_areas.departments` is the starting order for a department.
- `silo_findings_list()` is the one ranking: at most three in place, two of one area, only what clears the company
  minimum (`entities.meta.silo_minimum_usd`, default 250) and carries a named record, a stake and one step. The rest
  is counted. `silo_findings_still()` reads every check the shown items stand on again, as the person; one that says something else waits for the background to rebuild it.
- `silo_finding_claim()` hands out looks: the company's limit (`entities.meta.today_background_per_day`), the person's
  (`entities.meta.today_background_per_person_day`, unset means none), four a day for one item. `silo_checks_paused()`
  keeps a paused watch from running in the background too.
- `silo_background_usage()` (workspace admins) gives looks and cost by person and day; provider cost is null for anyone
  but a platform admin. `silo_today_minimum_set()` changes the minimum. Both are on the Billing tab.
