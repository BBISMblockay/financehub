## silo_board_blocks + launch_stock_readiness_v — the suite board (20261211090000)

**What the migration creates.**

* `public.launch_stock_readiness_v` — one row per product on a launch:
  the launch and its date, the readiness row, the purchase order named on that
  row (joined `po_headers.po_name = launch_product_readiness.po_number`) and
  the stock behind the product title. `security_invoker = true`, so the launch
  tables' own RLS is the boundary. Stock arrives through
  `inventory_on_hand_current_v`, the DEFINER wrapper from 20260708060000 —
  **not** the matview, on which `authenticated` has no grant, which would make
  stock read as zero for every signed-in person. The lateral is a lateral and
  not a join so the planner does a title lookup per product instead of walking
  the whole wrapper. Two columns carry the distinction that matters:
  `is_sellable` ("the snapshot holds units") and `unknown_to_stock` ("the
  snapshot has never heard of this title").
* `public.silo_day_count(integer)` — immutable, `1 -> '1 day'`,
  `3 -> '3 days'`. Every block counts days in a sentence and a board that says
  "due 1 days ago" reads like a machine.
* `public.silo_board_blocks` — the blocks a suite's board is made of, as data:
  `block_key` unique, `company_entity_id` (NULL ships the block to every
  workspace), `suite` (owner / marketing / finance / purchasing), `slot`,
  `kind` (lead / queue / numbers / bars / quiet), `title`, `subtitle`, `query`,
  `active`.
* Thirteen seeded blocks, upserted on `block_key`.

**Invariants.**

* `silo_board_blocks_query_shape`: 20–4,000 characters, matches
  `^\s*(select|with)\s`, no semicolon anywhere, must contain the literal
  `{{company}}`, and matches no write word on a word boundary
  (`insert|update|delete|drop|alter|grant|revoke|create|truncate|copy|call|merge|vacuum|analyze|refresh|execute|prepare|listen|notify|lock|dblink|pg_sleep|pg_read_file|pg_write|lo_import|lo_export`).
  Word boundaries are what let `created_at` and `updated_at` through.
* **No write path exists.** One SELECT policy
  (`active and (company_entity_id is null or company_entity_id = active_company_id())`),
  no insert/update/delete policy, `grant select to authenticated` and
  `revoke insert, update, delete from authenticated`. A block is shipped by a
  migration or it does not exist. `{{company}}` is correctness, not security:
  the query runs through `chat_run_readonly_query` as the signed-in person, so
  RLS still decides every row.
* A company-specific block is a ROW with a `company_entity_id`, never a branch
  in shared code.

**How the page uses it.** `v2/today-board.js` reads the table (RLS filters it),
substitutes the active company's uuid — validated against a uuid pattern — for
`{{company}}`, and runs each query through `chat_run_readonly_query` with
`p_offset: 0`. Each `kind` fixes the columns its query must return; a block
whose first row is missing one is skipped rather than drawn with blanks, and a
block that comes back with a full 1,000-row page is refused as truncated. A
row's `open_href` is matched against `^/v2/[A-Za-z0-9._-]+\.html(\?...)?$`
before it becomes a link, because it arrives from a table row.

**Replay.** `apply_all_post_merge.sql` reaches it through
`supabase/post_merge.d/20261211090000_silo_board.sql`. Re-runnable: the view is
`drop view if exists ...` (deliberately WITHOUT `cascade`) then rebuilt, the function is
`create or replace`, the table is `create table if not exists`, and the blocks
upsert on `block_key` (so a later migration corrects a sentence by shipping the
same key again).

**Verified by** `supabase/verify_v2_schema.d/silo_board_blocks.sql` — the table
exists with RLS on, `authenticated` cannot write it, `anon` cannot read it, no
write policy exists, the read policy is scoped to `active_company_id()`, the
shape CHECK still requires `{{company}}`, the view is `security_invoker` and
does not read the matview, and `silo_day_count` is executable. It reads no row
of the new table: a plain table reference resolves at plan time and would abort
the whole verify file in the window between a merge and its apply. The seeded
rows are asserted against the shape in
`scripts/tests/silo-board-database.test.mjs` instead.

**Rollback.** `drop view if exists public.launch_stock_readiness_v;`,
`drop table if exists public.silo_board_blocks;`,
`drop function if exists public.silo_day_count(integer);`, and remove the nav
row. Nothing else reads any of the three, and nothing writes.

**Amendments from review cycle 1** (same migration, before merge):

* `launch_stock_readiness_v` matches the product title on `lower(btrim(...))`,
  and the migration creates
  `inventory_on_hand_current_mv_title_key_idx (company_entity_id, lower(btrim(product_title)))`
  so the lateral is an index lookup rather than a scan of the company's whole
  partition.
* The view is dropped WITHOUT `cascade`, so a later dependent makes a replay
  fail loudly instead of disappearing.
* Open AP in every block is `workflow_status not in ('paid','rejected','cancelled')`,
  not `= 'new'`: the column allows eight values and an allowlist loses a bill
  that is still owed.
* Every `po_status_options` join is a LEFT join on
  `lower(btrim(o.name)) = lower(btrim(p.status))` with `coalesce(o.is_open, true)`:
  an order whose status matches no option counts as still owed.
* Every launch block reads the same `current_date - 14 .. + 45` window, and the
  lead groups by `launch_id`.
* `REQUIRED.queue` in `v2/today-board.js` is
  `title, detail, record, open_label, open_href` — a queue row must be able to
  open its own record, or it is not drawn.
* A board whose blocks all failed says so; it never says "Nothing … needs you."
