# supabase/ — database rules

Loaded when you work in `supabase/`. Table-by-table invariants, every gate function and RPC:
[`docs/agents/database.md`](../docs/agents/database.md). **Read the row for any table you touch** —
most carry a decision that looks like a bug and is not.

## Before you write SQL
- Read live definitions: `pg_policy`, `pg_constraint`, `pg_trigger` / `pg_get_functiondef`,
  `has_function_privilege`. Migration files are not the live state: some triggers and functions were
  applied by hand and exist in no migration.
- Supabase's default privileges re-grant EXECUTE on every new `public` function to `anon` and
  `authenticated`. Revoke explicitly from BOTH whenever a function must not be client-callable. A
  `create or replace` keeps the existing grants.

## New table or migration
1. `supabase/migrations/YYYYMMDDHHMMSS_description.sql`, idempotent (`if not exists`, `create or replace`).
2. `alter table ... enable row level security` plus policies. Company-scoped tables filter on
   `company_entity_id = active_company_id()`.
3. If it has `company_entity_id`, end with `select public.attach_stamp_company_entity_id_triggers();`
   (the insert backstop; not automatic — verify check 6 fails without it).
4. Add its checks, its include and its notes as **one new file each** --
   `verify_v2_schema.d/<name>.sql`, `post_merge.d/<version>_<name>.sql` (with
   `\ir ../migrations/...`) and `README.d/YYYY-MM-DD-<slug>.md`. The three base
   files are **frozen**; appending to them is what made every PR conflict with
   every merge. Conventions in each directory's `README.md`; why, measured:
   [`scripts/lib/shared-file-fragments.mjs`](../scripts/lib/shared-file-fragments.mjs).
   A test asserting its own new verify check reads `readSharedText('verify')`,
   not the frozen file.
5. After any public table/view change, re-run `refresh_chat_schema_catalog()` (Ask SILO's map).
6. **A migration merged to `main` applies itself** -- `auto-apply-migrations.yml` applies the files
   that merge ADDED, in version order, each as one all-or-nothing request, skipping any version already in
   `supabase_migrations.schema_migrations`. It never scans the folder and never backfills, so a
   migration not added by that push is never run. **Write a new migration without explicit `BEGIN`/`COMMIT`** -- the applier's request is
   already one transaction, and a file that commits itself is refused. Two things still need Blake's
   explicit approval in the session: an agent applying or writing to production BY HAND, and a
   migration this workflow refuses (`CONCURRENTLY`, `VACUUM`, or its own transaction control). If one was applied directly with
   that approval, open the PR in the same session -- the later merge skips it.
7. `20260922170000` still runs LAST in the rebuild, and nothing has to
   remember it: it lives in `post_merge.d/99999999999999_record_report_catalog_cleanup.sql`
   and filename order keeps it there. Never give a fragment a version at or
   above all-nines.
8. **Nothing in CI applied a migration until 2026-12-06.** A path-triggered
   "Migration versions" check reads file NAMES. So a migration whose objects do
   not line up -- a backfill that inserts into a table an edit deleted, a grant
   left off a table the browser must read -- passes every source-level test and
   fails at the merge, where the apply rolls back. A migration with behaviour
   worth trusting gets a `scripts/tests/*-database.test.mjs` that APPLIES it on
   PGlite (twice, as `apply_all_post_merge.sql` re-runs it) and asserts what it
   is for: `ask-silo-actions-database.test.mjs` and
   `ask-silo-schema-map-database.test.mjs` are the two patterns to copy.

## Rules that have each caused a real incident
- **Views: `security_invoker = true` by default.** Use `security_invoker = false` ONLY for a wrapper
  that must read something RLS cannot cover (a matview, or a rollup too slow under the caller's RLS),
  and then the view MUST filter `company_entity_id = active_company_id()` and expose only the columns
  it means to disclose. Production's eleven such wrappers (2026-10-12): `inventory_on_hand_current_v`,
  `sales_velocity_by_sku_location_v`, `sales_by_product_title_daily_v`,
  `sales_monthly_product_type_rollup_v`, `wow_sales_daily_type_v`, `search_console_query_rollup_v`,
  `search_console_query_rollup_28d_v`, `demand_coverage_base_v`, `product_type_forecastable_v`,
  `stripe_connect_status_v`, and `inventory_workboard_v` (eleventh, 2026-10-12, `20261012210000`). One more, `ar_sync_status_v`, is definer with NO company filter —
  `job_sync_state` has no `company_entity_id`, so there is nothing to filter on. Since
  `20261113010000` its COLUMN LIST is the boundary instead: `payload` is an allowlist built with
  `jsonb_build_object`, never the stored column (which held the retired Google Sheets URLs), and
  `anon` no longer reads it. Still not a pattern to copy — a new wrapper filters by company.
- **Materialized views have no RLS.** Read them only through their wrapper view (above). Never grant a matview to
  `authenticated`, and never point a global (`source = 'system'`) report at a matview.
- **`chat_run_readonly_query` returns `json`, not `jsonb`** — jsonb reorders columns. Leave it.
- **Business days:** use `silo_business_today()` / `_yesterday()` / `silo_company_timezone()`, never
  `current_date`. `'America/Los_Angeles'` may appear only in `silo_company_timezone()` (verify enforces).
- **Channels:** `location_tag = any((select silo_channel_location_tags('online'))::text[])` — hoisted,
  with the cast. Never the literal `'online'` (verify enforces). An empty channel means "not
  configured", never $0.
- **Sales by product:** join through `sales_by_product_title_daily_v`; never group by
  `sales_by_day.product_name`.
- **Inventory velocity:** check `inventory_workboard_v.velocity_matched` before trusting a quantity.
- **NULL means not measured, never zero** — across Search Console, SERP, Shopify payment terms, Meta
  creatives and row estimates. Do not coalesce these to 0.
- **Ratios are pooled from their parts, never averaged.**
- **Storage:** private bucket paths start with the PARENT row's id, and the policy is an `EXISTS` on the
  parent table. Do not copy another bucket's policy body.
- **Refuse a stale change with `errcode = 'PT409'`, never `40001`**: PostgREST retries `40001` forever, so the page
  hangs and the call keeps running after the person has gone (2026-12-30). `no-retried-refusals.test.mjs` holds it.
- **A PostgREST embed over a pair with TWO foreign keys is refused outright** (PGRST201), before the
  query reaches Postgres. SILO's company-scoped twins make that pair ordinary: a child usually has
  both `parent_id` and a `(parent_id, company_entity_id)` twin to the same parent. So an embed
  ALWAYS names its constraint -- `affiliate_programs!affiliate_payouts_program_id_fkey!inner(...)`,
  never a bare `affiliate_programs!inner(...)`. Naming it does not rename the embedded resource, so
  `.eq('affiliate_programs.payout_mode', ...)` is unchanged. This cost the entire Friday auto-pay
  feature: every run answered 503 `payout_discovery_failed` and no payout was ever sent
  (found 2026-12-05). `scripts/tests/postgrest-ambiguous-embeds.test.mjs` fails on a bare embed over
  a known two-key pair -- in ANY embed form, since `parent(...)` and `parent!left(...)` are refused
  exactly as `parent!inner(...)` is, and a modifier is not a disambiguation. Its PAIRS list is every
  such pair in production, not only the ones the repo embeds today; regenerate it (the query is in the
  test's header) when a `_same_co` twin is created.
- **An RLS-refused UPDATE succeeds with zero rows**, it does not error. Handle that case by name.
- **A SILO report edit must regenerate its tie-outs in the same migration**, or the nightly tie-out run
  goes red.
- **Every `system` report needs a `silo_report_tieouts` reconciliation**; `run_report_tieouts()` checks
  them.
- `inventory_on_hand` holds one snapshot. Do not remove the purge to get history.
- **`inventory_workboard_v` is now a definer wrapper over its own
  `inventory_workboard_mv`** (2026-10-12): it used to join the two input matviews through their wrapper
  views on every read, which is correct but costs ~8.6s of database time per `/v2/inventory.html` load,
  because PostgREST pages it and the whole 67.6k-row join plus a 57,330-group aggregate is rebuilt before
  any offset can be honoured. The rows are unchanged (proved by per-row md5 on production) and the view
  keeps its name, columns, order and types. Two rules come with that: the matview is built across EVERY
  company, so `company_entity_id` MUST be part of both velocity join keys or one tenant's inventory picks
  up another's sales -- and a cross-tenant build can have the RIGHT row count and the wrong numbers, so
  the migration and verify assert the join keys structurally, not by counting rows. **Its refresh is CHAINED
  inside `refresh_inventory_current_mv()` and `refresh_sales_velocity_mv()`, not wired into a caller.**
  That is deliberate and it is the correction from PR #953's first review: the workboard is derived, and
  three separate places refresh a source (`scripts/shopify-sync.mjs`, the retry step in
  `shopify-sync.yml`, and `handleInventorySnapshot` in `shopify-sync-run`, the last an edge function that
  only changes when it is deployed), so hand-wiring is three chances to leave the page frozen -- the first
  version of that PR wired it into the one script whose workflow was retired in July, which would have
  frozen the workboard indefinitely. Before it was materialized the view was a live join and so ALWAYS
  agreed with `inventory_on_hand_current_v` and `sales_velocity_by_sku_location_v`; chaining is what keeps
  that unconditional. `verify_v2_schema.sql` fails BROKEN if either source function loses the call. So:
  **anything derived from a matview refreshes inside that matview's refresh function, not at a call
  site** -- and if you `create or replace` either source function, keep the trailing refresh. Do not
  point the view back at the input matviews directly and do not drop the company join keys; see
  `docs/agents/database.md`.
- **Marketing revenue:** platform `conversion_value` is what an ad platform CLAIMS, not sales, and the
  platforms overlap. Never present it as revenue next to Shopify sales without naming which is which.
- **Search Console:** site, page and query are three grains in three tables, never joined into one
  figure. Query rows are partial by construction. A missing page row means "not returned", not zero.
- **Money and the ledger:** card split lines must total the transaction to the cent, and split RULES
  never store amounts. `quickbooks-post-journal` is the only write path to QuickBooks, and it posts only
  from a finance-approved, hashed snapshot. Posted rows are immutable; a change is a void or reversal.
  `ledger_entries` is append-only.
- **AI credit pricing** (rates, multiplier, packs, `mode`) is configured at rollout and is never
  committed to the repo.
- `authenticated` has an 8s statement timeout, and `SET LOCAL` inside a function cannot raise it for the
  running statement. Size browser-facing queries to 8s.

## After any DB change
Run `verify_v2_schema.sql` (all rows `ok`). The drift check runs it on production daily and on every
push to `main` under `supabase/`.
