## Tie-out tolerance as a share (`20261229001000`)

`silo_report_tieouts.tolerance_rate` (default 0, at most 0.001). A check passes
when its two sides differ by no more than the larger of `tolerance` and
`tolerance_rate` times the larger side. The rule is written in
`run_report_tieouts()` and in `classify()`
(`scripts/lib/report-tieouts-nightly.mjs`); change both together.

Used by one check, "Ad-level spend agrees with campaign-level paid spend"
(0.0001): Meta's ad-level totals run a few parts per million below its campaign
totals. A migration that regenerates that check must set the rate again.

Tests: `scripts/tests/report-tieouts-tolerance-database.test.mjs`.
