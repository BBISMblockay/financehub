## 2026-12-08 — The report channel slicer reads the daily rollup, not 90 days of orders

Found in a sweep of SILO's slowest browser-facing reads. Measured on production as
`authenticated` with a real JWT whose active company is the biggest tenant,
`silo_report_channels_v` took **8,426 ms** — 16,102 ms under `EXPLAIN` — **to
return twelve rows**. `pg_stat_statements` had it at 230 calls, 2,032 ms mean and
7,994 ms max; the max *is* the 8 s cap, so some of those calls were cancelled and
`/v3/dashboard.html?tab=silo` drew a channel slicer with no choices in it.

The plan was already the right plan — an index scan on
`(company_entity_id, shopify_processed_at)` for the window. The cost was reaching
**121,324 order rows to collect one column**, `source_name`: 111,736 buffer
touches, 32,278 of them read from disk.

**No index fixes it**, which is worth recording because it is the obvious thing to
try. `shopify_orders_co_processed_idx` already `INCLUDE`s `cancelled_at`, so
`source_name` was the only column forcing the heap — but the count that is
*already* index-only on that index showed **Heap Fetches: 119,046 of 121,324**.
The sync upserts constantly, so almost no page of `shopify_orders` is ever
all-visible and the visibility map cannot help. The same read cost 212 ms with the
pages in cache and 16 s without: it is disk, and the fix has to read fewer rows.
`20261204214500` reached the same conclusion from the other end.

Migration `20261208060000_report_channels_from_orders_day.sql` — one view, no new
stored data, no new job:

- `silo_report_channels_v` now reads `silo_orders_day_v`, the rollup
  (`20261204214500`) that holds Shopify orders counted to
  (company, store, `source_name`, day, cancelled) — 20k rows against 1.02M — with
  `source_name` resolved through `shopify_channel_map` at read time and a live
  tail for any day newer than the rollup. It is the same source Sales by Channel
  itself reads since `20261204215000`, so the dropdown now offers exactly the
  channels the report it feeds can slice.
- **8,426 ms → 89 ms first run, 4 ms warm**; 111,736 buffers → 1,943. Same twelve
  rows.
- Name, columns, column order, `security_invoker`, grants and the 90-day bound all
  unchanged, so `v3/dashboard.html` and the two vendored `report-params` copies
  need no change and none was made.

**Proved row-identical rather than assumed.** The old definition and the new one
were run side by side on production over every company that has orders and
full-joined on (company, channel): zero rows on either side only — 12, 7, 1, 7 and
9 channels respectively. `scripts/tests/silo-daily-rollups-database.test.mjs` pins
the same comparison in a real PostgreSQL over a channel remap, a cancelled-only
channel, the 90-day edge, the live tail and both tenants, and over the leak that
removing that filter causes. 32 checks in the file, eight mutations, all eight
caught.

Two faults in the drift fragment itself came out of the second review, and both
are worth carrying because neither is visible in a passing run:

- It reached its objects through `'public.x'::regclass`. A literal cast is
  resolved when the statement is **parsed**, so the `MISSING:` branches written
  to name the unapplied migration could never run — the fragment raised instead,
  and the drift check would have printed `relation … does not exist` where it
  should have printed what to apply. Everything goes through `to_regclass()` now,
  and a check drops the view and asserts the message (mutation `castverify`).
- The tenant-filter guard counted the string `active_company_id`, and
  `pg_get_viewdef` writes each scalar subquery with an `AS active_company_id`
  alias — so the real count is **6, not 3**, and pulling one branch's filter out
  left 4 and still read `OK`. It counts the **comparisons** now
  (`company_entity_id = ( SELECT active_company_id`), which is exactly 3, and a
  check pulls one of the three and proves both the leak and the CRITICAL
  (mutations `countmentions`, and the leak itself).

Three things the migration's header spells out for whoever touches it next.

- The bound was an **instant** 90×24 h back and is now a **date**,
  `current_date - 90`, against the rollup's `day_date`. `current_date` is the
  *session's* date (UTC for a PostgREST session), so this is not a company-day
  window and is not claimed to be one: at the edge it can include or exclude one
  local day, for a channel whose only order in three months is that old. The old
  definition was cut off UTC `now()` and had the same class of edge, which is why
  the two still return the same rows. `public.silo_business_today()` would make it
  exact and is **deliberately not used**, because it would change which channels
  are offered at the edge and the one claim this change rests on is that it
  changes none. Worth doing on its own, with its own before/after.
- The live tail's bound inside `silo_orders_day_v` must stay a **scalar subquery**
  over the reader's own company: joined in per company instead, the planner cannot
  make it an index condition, and that mistake measured **2,135 ms against 89 ms**
  while scanning 825,704 rows it had no need to see.
- **Fail-soft:** a company with no rollup rows reads its orders directly through
  the tail. Still right, just at the old cost — a missing rollup must not empty a
  dropdown.

**Where the tenant boundary actually is**, since the obvious reading is wrong and
the first review found this stated wrongly here. `silo_orders_day_v` carries no
`with (security_invoker = ...)`, so PostgreSQL's default of **false** applies: it
runs as its owner, RLS on `silo_orders_day` and `shopify_channel_map` is bypassed
through it, and the boundary is that view's own explicit
`company_entity_id = active_company_id()` filter. (Checked on production —
`reloptions` is null. `20261204214500`'s comment claims the default is true; it is
not.) So the drift check reports **CRITICAL** if that filter ever goes missing —
the change that would really leak — and a test proves the leak does happen when it
is removed. `silo_report_channels_v` keeps `security_invoker = true` because the
frozen verify base asserts it and because it is what would carry RLS if the rollup
view were ever made invoker, not because it isolates tenants today.

One consequence of that filter: a session with no active company — the service
role, a platform job — now reads nothing here instead of every company's channels.
The only caller is the filter bar in a browser; the grant is left as it was so that
the day something else reads it, it fails visibly rather than crossing a tenant
line.
