## 2026-12-28 — Billing — Canvas questions and SILO's own investigations have their own usage lines

Both were already charged once each, but counted as Ask SILO.

- **SILO canvas** and **SILO while you are away** are lines in Credit usage: count, failures (free), cost, and the daily investigation limits.
- **On Deck is no longer a line.** A period that still has its charges lists them, closed, under Past charges, so the total adds up. No ledger row changed.
- **Investigations no longer drop out of the count** when their finding is deleted, and a failed one no longer shows a cost.
- Price, credit enforcement, limits, rollout and invoice lines are unchanged.

Not covered, reported rather than counted: planning drafts (`projection-draft`) call the model with no ledger row.

Files: `supabase/migrations/20261228230000_canvas_ai_usage.sql`, `silo-chat`, `silo-today-background`, `v2/billing.html`.
Tests: `scripts/tests/canvas-ai-usage-database.test.mjs`, with mutations.
