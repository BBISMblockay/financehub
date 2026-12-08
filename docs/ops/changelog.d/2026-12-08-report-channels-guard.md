## 2026-12-08 — The tenant guard added with the channel slicer could fail open

A post-merge review of #1607 (merged before its last head was reviewed) found the
drift check it added **reporting `OK:` on a real cross-tenant leak**. Nothing in
the live app is wrong — `silo_report_channels_v` is correct and fast, verified on
production — but the only automated guard on the boundary it now depends on did
not hold.

`silo_orders_day_v` is a definer view, so its own explicit
`company_entity_id = active_company_id()` filters are the tenant boundary, in
three places: the rolled-through CTE, the rolled branch and the live tail. Two
attempts at guarding them both failed open:

1. A presence test (`not ilike '%active_company_id%'`) fires only if *every*
   filter goes. Caught in #1607's first review cycle.
2. Counting the comparison and requiring 3 was better, but still counts
   occurrences rather than placements. Demonstrated: pull the **rolled branch's**
   filter and add one behaviour-free redundant comparison in the CTE — the total
   stays 3, the check says `OK`, and company A sees company B's channels.

The guard now binds two things instead of one: the total is **exactly 3** (so a
fourth, unguarded branch reports CRITICAL too, where `< 3` passed it), and **each
side of the `UNION ALL`** carries at least one (so the live tail cannot lose its
filter while the rolled side carries two). The one hole that remains is written
down in the fragment and pinned by a test named `KNOWN LIMIT`: the CTE and the
rolled branch sit on the same side of the `UNION ALL` and cannot be told apart
without splitting deparsed text on its indentation, which is not a contract. That
test asserts the leak *and* the `OK:`, and says to delete itself if the guard ever
gets sharper.

Also fixed, from the same review:

- **A mutation whose needle stopped matching applied nothing and the suite went
  green** — `String.replace` is a silent no-op on a miss, so every mutation that
  rewrites a file now asserts the text changed, the way an unknown mutation *name*
  already threw. Two of the four were pinned to one-line literals that a reformat
  would have broken, and `castverify` would have missed any relation name with a
  digit in it.
- One new comment stated the wrong reason for a correct conclusion (it said a
  rollback was genuine because there was no `q()` in the check, when the check
  calls `q()`; the real reason is that `q()` does not commit and `asUser()` does).

35 checks in `scripts/tests/silo-daily-rollups-database.test.mjs`; ten mutations,
all ten caught, plus the three new ones that exercise the new arms — the tail
losing its filter while the total still reads 3, a fourth filter appearing, and
the known limit.
