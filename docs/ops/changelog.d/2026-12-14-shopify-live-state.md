## 2026-12-14 — the Shopify live feed keeps its state in its own table

Follow-up to the live order webhooks (#1682, 20261214100000), from the review
that finished after it merged. Everything the live feed knew was being written
into `shopify_connections.meta`, which caused three separate faults:

- `shopify_live_freshness_v` could not be read by a browser at all. It was
  `security_invoker`, and its `days_pending` subquery counts
  `shopify_live_refresh_days`, which is revoked from `authenticated` — so any
  `select` naming that column raised `permission denied`. The database test read
  it as the owner and passed. Nothing read it yet; the Integrations page now
  does.
- The store's whole SKU catalogue (hundreds of KB for a real store) sat in
  `meta.live_sku_meta` — a column the Integrations page selects in full for
  every connection, and that every read-modify-write of `meta` carried.
- `shopify_webhook_record` rewrote that same jsonb on every delivery to stamp
  `last_webhook_at`. Four topics per order is thousands of full jsonb rewrites a
  day on one row, all serialising, all leaving dead tuples.

**`shopify_live_state`** (migration 20261214140000) is now one service-role row
per connection: the two stamps, the webhook registration (when, where, which
topics) and the cached catalogue. `shopify_webhook_record` and
`shopify_finish_live_refresh` stamp it instead of `meta`; the migration MOVES
what #1682 already wrote, so no store re-registers and no catalogue is re-read.
`shopify_live_freshness_v` becomes a definer wrapper with its own explicit
`company_entity_id = active_company_id()` filter — the pattern
`supabase/CLAUDE.md` allows over a table a browser may not read — and that
filter is now the tenant boundary, pinned by the verify fragment and by two
mutations.

Four more findings from the same review, all on the live path:

- `ensureShopPlan` is called before a live rebuild builds rows. Without it a
  connection whose plan has not been stored yet is treated as a real store, and
  a development store's day would have its rows deleted and none inserted.
- `orderFactsHeldElsewhere` now guards the live path, as it already guards every
  other order-fact writer: one delivery is deliberately fanned out to every live
  connection to that shop, so it has more reason to ask, not less.
- `BUDGET_MS` 20s → 12s, comfortably inside `silo_cron_http`'s 25s curl timeout.
  A run that outlives its caller is recorded as an error even though it
  succeeded, and the watchdog then tells every platform admin a working job has
  stopped.
- The Integrations page reads the freshness view rather than `meta`.

Four findings from this PR's own review, fixed in it:

- Both JS guards above are now pinned by tests with mutations (`anytenant`,
  `noplan`); they had none, and the three SQL fixes did.
- The nightly sync writes the live catalogue cache (`cacheLiveSkuMeta`, shared
  with the live path). `BUDGET_MS` bounds claiming, not a rebuild, so a live run
  with no cache walks the whole catalogue and can still outrun the 25s caller;
  warming it nightly makes that at most one run per store.
- The database test now grants `select` on new public tables by default, as
  Supabase does, so the `revoke` lines in both migrations are actually tested
  (mutations `queuegrant`, `stategrant`). The check passed either way before.
- `retryisnews`'s mutation anchor had gone stale against the handler, which made
  that mutation vacuous. Re-anchored.

And three from review cycle 2:

- The nightly warm-up wrote NOTHING. It was called in `scripts/shopify-sync.mjs`
  off `result.caches?.skuMeta`, and `runIncrementalSales` returns no `caches`
  key — so `cacheLiveSkuMeta` returned `{ written: false }` silently, every
  night, for every store, while being the stated reason `BUDGET_MS` could drop
  to 12s. The call now lives inside `runIncrementalSales`, beside the catalogue
  it has just built, and mutation `nowarm` fails if it leaves.
- `queuegrant` and `stategrant` were in the suite but not in the CI loop, so
  deleting either `revoke` line would still have gone green.
- A FAILED read of the live-state row read as a store that was never
  registered, which would re-register all four topics on every run for as long
  as the read kept failing. It now reports `state_unreadable` and does nothing
  (mutation `statefail`), and the cheap gates — inactive, paused, no
  `read_orders` — run before the query rather than after it.
