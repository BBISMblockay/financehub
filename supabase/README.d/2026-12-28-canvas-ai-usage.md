## Canvas and proactive AI usage (`20261228230000`)

`ai_credit_reservations.feature` also accepts `silo_canvas` and `silo_proactive`.

| Function | Change |
|---|---|
| `ai_credit_usage_feature(feature, source_ref)` | New, service role only. `ask_silo` with a `source_ref` is an investigation from before this migration, and reads as `silo_proactive` |
| `ai_credit_summary()` | `usage_by_feature` groups by the function above. The unread `on_deck` cap block is gone; On Deck's charges stay in `usage_by_feature` |
| `silo_background_usage()` | Reads the ledger line instead of joining to findings; only a succeeded investigation has a charge |

No row is rewritten. Invoicing is untouched: every feature but `affiliate_research` is on the `ai` line.
`20261110100000` now skips its feature check where the value is already allowed, so a replay does not refuse newer rows.

Order: the migration applies before the functions deploy. Without it, `silo-chat` and `silo-today-background`
are refused at the credit hold for these two features.

Rollback: redeploy both functions first, then restore the two functions' earlier bodies. Leave the feature check as it is.

Tests: `scripts/tests/canvas-ai-usage-database.test.mjs`.
