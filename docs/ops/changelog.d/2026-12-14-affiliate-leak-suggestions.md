## 2026-12-14 — Affiliate Studio suggests which sources may be leaking a code

Affiliate Studio → Setup → Payout blocks now lists the channels and referring
sites that look like affiliate code discovery, with the evidence behind each
one, a press that adds the rule switched off, and a press that records "Not a
leak". Until now the panel could only show a source already sitting on an
affiliate order, which finds the leak you have and never the one arriving.

Each source is scored against the brand's own baseline — affiliate-code lift,
journey position (does it start journeys or only arrive last), discount-code
lift — so nothing is judged by a threshold or a domain written into the code.
SILO's shipped coupon catalogue only raises confidence on a name it already
knows.

- `20261214080000` — `affiliate_source_daily` (nightly counts per channel and
  per referring site), `affiliate_source_day_state`,
  `affiliate_summarise_order_sources()` (one day per call),
  `affiliate_source_days_pending()`, `affiliate_journey_host()`,
  `affiliate_payout_block_suggestions()` and
  `affiliate_payout_block_dismissals`.
- The nightly affiliate commissions run asks which days are pending and
  summarises them one call at a time under a wall-clock budget, so a first
  90-day backfill commits as it goes and resumes the next night. Fail-soft: a
  missing or failing summary never costs a commission.
