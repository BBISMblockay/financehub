## 2026-12-17 -- Today: SILO's read

The lead story on Today is now READ, not just shown: on the first open of a visit SILO runs Ask's own
engine over the story (at most 4 read-only queries, as the reader), shows the tables it read as a live
trace, writes the cause in one sentence and proposes ONE move as a card (approved with the existing
card path). Other stories are read on a press. A read is saved per person, per story value, so a
reopen costs nothing; a changed value reads afresh. Reads are metered like any Ask question and capped
per workspace per day (`entities.meta.today_reads_per_day`, default 10). The day after a move is
pressed, its story opens with "Your last move ... Then ... Now ..." so the person sees whether it
worked. Migration 20261217010000.
