## main's red Finance database shard was a date, not a merge

`shopify-live-refresh-database.test.mjs` pinned its fixture to `DAY = '2026-12-13'`, but
`shopify_claim_live_refresh` only hands out a day inside the live horizon,
`current_date - 3 .. current_date + 1` (migration 20261214170000). The suite was green at
22:38 UTC on 2026-12-16 and red at 00:15 UTC on the 17th **on code that had not changed**:
12-13 became `current_date - 4`, every claim returned nothing, and 7 of 27 checks failed —
the day-claim lease, the expired lease, settling well, a failure leaving the day due, a
webhook arriving mid-rebuild, and the attempt cap.

Review cycle 1 then found the suite failing in US timezones for a related reason: `ymd()`
shifted a `date` column by the HOST's offset before rendering it, and a `date` comes back
as a Date at UTC midnight, so on any host behind UTC it read a day early. Four checks
failed under `TZ=America/Los_Angeles` and passed in UTC and in Tokyo; all 27 now pass in
all three.

Cycle 2 closed the last of the same mix: the two horizon checks took "today" from the
host's UTC clock while the horizon is judged against the database's `current_date`, which
follows the host's local zone. And the `swapanyday` mutation's pattern had gone stale when
the swap's DELETE gained its stale-day clause, so it THREW before any check ran — which the
workflow, requiring only a non-zero exit, reported as caught. A mutation that cannot run
reads exactly like a mutation that caught the bug; it fails a real check again now.

And the job now runs this suite with `TZ=America/Los_Angeles` instead of the runner's UTC —
one run, in the zone where both faults show, rather than a second run added to the job. Every
date fault this suite has had was invisible in UTC.

It reads both fixture days from the database now (`current_date - 1` and `- 2`), which is
the same clock the horizon is judged against. All 27 pass.

Worth knowing because the red looked like whichever PR merged next: a bisect blamed #1764,
whose diff is five attribution files the suite does not read, and #1766 — the merge
actually between the green and red runs — had all four shards cancelled, so it was never
measured either. Running the suite against the "green" commit reproduced the failure, which
is what ruled both out. A suite that reds at a UTC midnight with no merge behind it is a
date.
