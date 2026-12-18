## 2026-12-18 — Today: one banner per sync, and a break that shows what is stuck

Blake, 2026-12-18: "notifications on beacon page feel redundant or duplicative"
(three near-identical sync banners stacked) and "hitting '2 breaks' didn't
really generate much on canvas".

**Banners.** A sync writes its rows in batches, each its own `silo_today_events`
row, and each 1.5 s burst raised its own banner — so one sync read as three
cards saying almost the same thing. A live banner now carries a key (its table
and writer): while batches from the same run keep landing (60 s window) the
banner already on screen ticks up to the run's total instead of a second card
appearing, its life starts over, and a banner someone is reading is never
pulled away by the next batch.

**Breaks.** Pressing a break opened a headline, one link and a stranded count.
It now opens with what is stuck at it: the from-area's loop (records and the
press each one allows) where one is declared, and otherwise the stories Today
already holds for both areas, each opening with its own actions. The stuck
count moved onto the hand-off line, and the back press no longer stretches its
column.

**Two reads that gave up too easily.** A loop's stages and items were read with
`Promise.all`, so one failing took the whole panel down to "Launches could not
be read" — the stages are the loop, so the picture is now drawn on them alone.
And a read was tried again only on the words "statement timeout"; any dropped or
cancelled read is now tried once more.

Three mutation patterns in the Today suites had gone stale against main
(`nokeys`, `noretry`, `nolead`), which aborted those suites before they ran a
single assertion. Re-pinned.
