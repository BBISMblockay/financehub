## Shopify order webhooks (20261214100000)

`shopify_webhook_events` is a receipt book: one row per delivery per
connection, unique on `(connection_id, webhook_id)` — that index is what makes
Shopify's at-least-once retry a no-op. `shopify_live_refresh_days` is the work:
one row per connection + shop-local day, due while `dirty_at > refreshed_at`.

Three service-role functions, none reachable from a browser:
`shopify_webhook_record` (after the HMAC verified), `shopify_claim_live_refresh`
(`for update skip locked`, so two callers take different days) and
`shopify_finish_live_refresh`. **Settling well sets `refreshed_at` to the stamp
the claim was made for, never `now()`** — a webhook that arrived while its day
was being rebuilt has already pushed `dirty_at` past that, so the day stays
dirty and is rebuilt again. That one line is the whole concurrency design.

`shopify_live_freshness_v` is what a page reads to say "as of N min ago". It is
a DEFINER wrapper carrying its own explicit company filter (20261214140000);
see that migration's own note for why an invoker view could not be read by a
browser at all.
