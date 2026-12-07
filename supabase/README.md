# Supabase SQL (SILO purchasing, costing & launch)

**Merging app PRs does not update your database.** Paste these scripts into **Supabase Dashboard → SQL → New query → Run**.

## Quick start (recommended)

| Step | File | What it does |
|------|------|----------------|
| 1 | `verify_v2_schema.sql` | See which tables/views/functions are missing |
| 2 | `apply_all_post_merge.sql` | Applies everything in one run (safe to re-run) |
| 3 | `verify_v2_schema.sql` | Confirm all rows show `ok` |


**One canonical product title per (company, SKU):** `migrations/20261104193000_product_title_canonical.sql`. Ask SILO reported 151 units / $5,796 for a product that sold 430 / $17,166 online in Nov 2025, while Blake's own report page said 429 / $17,430.24. Both were right against their own query. `sales_by_product_title_daily_mv` resolved the title through `products_master`, which is UNIQUE (company, sku) while `runCatalogSync` runs once per **store** — so for a SKU carried by two catalogs the stored title is whichever store synced LAST, alphabetically by `shop_domain` (`loadConnections()`). Three of that hoodie's four youth sizes are also in the wholesale catalog, whose draft product swaps the word order ("Short Sleeve **Hoodie Youth**"), and wholesale sorts after the storefront: one product, two titles, in every title-grouped report. Nothing is wrong in Shopify and there is nothing to merge there — the order lines all carried the storefront title. The title is now resolved per (company, sku) from the per-shop map `shopify_product_skus`, preferring the **published** store copy (`active`, then `online_published_at` present, then most recently seen, then `shop_domain`, then product id), falling back to `products_master.product_title` and then `sales_by_day.product_name`. One title per SKU rather than per selling store on purpose: 796 SKUs are published in two stores under different names, so a per-store title would split 796 products in company-wide rollups to un-split 56 (measured). No tenant-specific signal is used — "published in Shopify" is a property every tenant's catalog carries. **Unchanged:** select list, column order, grain, both `title_source` values, both indexes, the grants, `refresh_sales_by_product_title_mv()` and `products_master` itself, so every caller (six saved reports, four tie-outs, the report-builder start-here list, Ask SILO's catalog, `product_type_profile`, the SEO candidate function) is untouched. `product_type` still comes from `products_master`. **A matview cannot be redefined in place and other views read it**, so this builds the new rollup under a temporary name, runs both tie-outs against it while the live one still serves reads, then swaps in one transaction. **The first apply, 2026-11-04 19:40Z, failed and rolled back** on `cannot drop view sales_by_product_title_daily_v because other objects depend on it`: `reorder_plan_v` reads the wrapper and **exists in no migration in this repo**, so a preflight that only looked at the matview's own dependents missed it. The swap now walks the whole rewrite-dependency closure to any depth and **captures** each dependent view's definition, reloptions, comment and grants, dropping deepest-first and recreating shallowest-first exactly as found — nothing is transcribed, so a hand-applied view on any tenant is carried too. Measured on production: the build itself took 21.5s and the whole run reached the swap in about 45s, so this is a minute, not an evening — but that transaction is still the only moment a report can fail, so prefer a quiet moment. It refuses to swap if the totals move, if it builds empty, if it produces more untitled rows than before, or if it splits more products than `products_master` did. 21 tests on PGlite (`scripts/tests/product-title-canonical-database.test.mjs`), five mutations each caught; `verify_v2_schema.sql` goes red if the canonical join is ever dropped. **No deploy.** `refresh_chat_schema_catalog()` is harmless to re-run but not required here: the relation names and their columns are unchanged, and the refresh preserves description/keywords/is_hidden. Rollback: re-apply `20260907120000_sales_by_product_title_daily_mv.sql`, which rebuilds the matview from `products_master` alone and recreates the wrapper, then recreate `product_type_forecastable_v` from `20260917180000_product_type_profile.sql`.

**The same canonical title in `products_master` itself:** `migrations/20261105080000_products_master_canonical_title.sql`. The entry above fixed the sales ROLLUP and deliberately left `products_master` alone — but that column is what the Catalog tab, the PO builder, the launch-calendar product picker, SEO Studio and the v3 report builder read, so a product was still called one thing in a report and another in the tool you act on it with. Measured on production before this ran: **1,259 SKUs across four companies** (Baseballism 1,194 of 20,934 resolved, then 48, 9, 8 and 0), so it is not one tenant's problem. `apply_canonical_product_titles()` sets `product_title` to the canonical copy using the **same** resolution as `sales_by_product_title_daily_mv`, and the Shopify sync calls it after every store in the run has upserted and before the rollup refresh, so the two agree. Safe to overwrite because `product_title` is sync-owned: the sync's own contract keeps the human-owned fields (`subcategory`, `department`, `tags`, `notes`) separate and rewrites title/category/status/published-at every run, and nothing in SILO writes `product_title` from the UI — this changes WHICH store's copy of a Shopify-owned title is stored, from "last to sync" to one deterministic choice. A SKU with no catalog row, or a catalog row with no title, is left exactly as it is and never blanked. Only rows whose title actually differs are written, so a no-op run touches nothing and does not move `updated_at` on 30,000 rows; the migration backfills on apply and then **calls the function a second time and raises if anything changed**, which is the proof the resolution is deterministic. 15 tests on PGlite (`scripts/tests/products-master-canonical-title-database.test.mjs`), six mutations each caught; `verify_v2_schema.sql` goes red if the function disappears or becomes executable by `anon`/`authenticated`. **No deploy.** Rollback: the previous titles are not kept, and there is nothing to roll back to that is not simply "whichever store synced last" — dropping the function and letting the next sync upsert restores that behaviour for rows a store re-sends.

## Individual migrations (same content, split)

**The bell's four trigger functions are no longer EXECUTE-able by a browser role:** `migrations/20261202003000_notification_bell_trigger_grants.sql`. The entry below created them as SECURITY DEFINER and did not revoke EXECUTE, so Supabase's default privileges on `public` granted all four to `anon` and `authenticated` and the definer-reachability check in `verify_v2_schema.sql` went red the same evening. Nothing was reachable through them — a trigger function called outside a trigger raises before its body runs — but the grant is the only boundary a definer function has, and that check's allowlist is for functions that must stay callable, which these must not. The live triggers are undisturbed: EXECUTE on a trigger function is checked at `CREATE TRIGGER`, not on each fire, and `create or replace function` keeps existing grants, so re-running `20261201230000` after this does not restore them. The bell's own verify check now asserts it per function and per role. **No deploy.** Rollback: `grant execute on function public.tg_notify_payment_request() to authenticated;` and the same for the other three — but there is no reason to.

**The notification bell becomes a feed of events, in two scopes:** `migrations/20261201230000_notification_bell.sql`. The bell in the chrome did nothing at all — one comment in `v2/silo-chrome.js`. It now shows what is **targeted at you** and what is **waiting on your department** with nobody on it. Deliberately events, not a count of open work: measured on production 2026-12-01, one company had **184 open payment requests with zero assigned**, 104 open launch initiatives and 16 open tasks, so a backlog badge would have read "99+" permanently and been ignored — "what happened since you last looked" is the only count that can reach zero, and it is also the one thing Open work and Home's "Needs you" do not already say, so this adds a surface rather than duplicating one. Every row links out to the page where the work is done. **Routing is data, never code:** `silo_notification_routes` holds a product-default row (`company_entity_id is null`) per kind prefix, which any company overrides with its own row; `profiles.department` is the only department the schema has and it is GLOBAL (one value per person, not per workspace — `entity_memberships` carries none), and no work item carries a department at all, which is why the map exists. `silo_notifications` carries exactly ONE policy, a select: you read your own targeted rows, your department's unclaimed rows, and — for exec/owner — any department's unclaimed rows, never another person's. There is no write policy, because the only writer is `silo_notify()`, SECURITY DEFINER and revoked from `public, anon, authenticated`; the four triggers (payment requests, launch tasks, comp requests, On Deck drafts) are themselves SECURITY DEFINER so they may call it, and **each swallows its own errors** — a bell row must never fail or roll back the business write it describes. Idempotent by construction: a unique index on (company, kind, source, audience, **event_key**) with `on conflict do nothing`. `event_key` is the marker the source table already maintains for "which change is this" — On Deck's `version`, everyone else's trigger-kept `updated_at` — so a replayed trigger or a re-run adds nothing, while a draft that goes ready → needs_info → **ready again** is a NEW event and notifies again; keying on the first four alone would have left the corrected draft silent forever once the first notification was read. A payment request that ARRIVES with an assignee (mail intake, importers) notifies that person rather than being offered to the department as unclaimed. Nobody is ever notified of their own act. Imported/legacy payment requests post nothing, or a backfill of N rows would post N notifications. Read state is additive (`silo_notification_reads`), so a lost marker shows an item again rather than hiding it; `silo_notifications_mark_read()` is SECURITY INVOKER so the caller's own RLS decides what they may mark. The feed view shows 30 days; `silo_notifications_purge()` (service-role only) drops beyond 90. 8 assertions on PGlite (`scripts/tests/notification-bell-database.test.mjs`, four mutations each caught) and 9 browser checks against the real chrome (`v2/tests/browser/notification-bell.test.js`, two mutations each caught). `verify_v2_schema.sql` goes red if RLS is off, if a browser can post or route a notification, if a write policy appears, if exec/owner gain sight of another person's row, or if the product defaults disappear. **No deploy.** Rollback: `drop trigger` the four `zz_notify_*`, then `drop table public.silo_notifications cascade; drop table public.silo_notification_routes;` — the chrome fails soft and simply stops showing a badge.


**Bookkeeping handover safety (first lifecycle slice):** `migrations/20261111201400_bookkeeping_transition_safety.sql` adds `accounting_settings.bookkeeping_version`, the configurable takeover window (`takeover_earliest_on` / `takeover_latest_on` with `silo_takeover_window()`), `set_bookkeeping_mode_checked(text,date,uuid,bigint)`, and the two predicates that decide what blocks a handover. `silo_claim_blocks_handover()` judges a QuickBooks post SILO has already attempted on its STATUS ALONE -- never on a date, because every `submitting`/`unknown` row is an attempted send and a takeover date moved later must not release one (verify fails if a date reappears in it). `silo_batch_blocks_handover()` judges an approved import on the dates, because an import approved before SILO started posting the account can never be sent, so counting it strands the company. `silo_handover_blockers()` is the finance-gated list the card shows, with a `review_path` per row. All four posting-claim triggers now cover `insert or update of status`. Claim INSERT and entry into submitting now take the existing company lock before reading mode; reporting-only handover refuses submitting/unknown claims from every source. Checked edits require the reviewed company/version and validate takeover dates server-side. The legacy RPC remains compatible and serialized, without stale-editor protection. No ledger resync, journal payload, source override precedence or QBO statement authority changes. Static assets can precede the migration; versioned clients never fall back on checked errors. No Edge Function deploy. Apply only with Blake's approval, verify the schema, then test two finance tabs and denied roles in a test company. See [the runbook](../docs/ops/accounting-transition-safety.md) for remaining scope, rollback and evidence.


**Consent cannot drop a permission, and the tool list cannot overstate one:** `migrations/20261104234500_api_consent_strict_scopes.sql`, written after the first live test of `work:write`. Two silences. (1) `silo_api_consent()` filtered `p_scopes` through its allowlist and stored what survived, so an approval that ticked the write box stored the two read scopes and said it had worked -- the page was running an older cached `v2/api-connections.js` in which the write-scope constant did not exist, so it sent a `null`. An unrecognised scope (or a `null`) is now **refused** with `unknown_scope`; `v2/api-consent.html` also falls back to the literals rather than the constants and reads the grant back before reporting success. (2) The MCP server advertised the same tool list to every connection, so Claude's connector showed "Write/delete tools 1" for a grant with no `work:write`. `silo_api_scopes()` (STABLE, definer, empty array when there is no live grant) is added with `/rpc/silo_api_scopes` on the path allowlist, and `functions/mcp` filters `tools/list` through it -- failing closed, because a missing tool is a reconnect while an unexplained refusal is a mystery. The per-call gate is unchanged and is still the boundary. Verified by the "consent scope strictness" check in `verify_v2_schema.sql`, `scripts/tests/api-work-write-database.test.mjs` and `scripts/tests/mcp-server.test.mjs`. **The tool-list half needs a deploy of the `mcp` function.** Rollback: restore `silo_api_consent()` and `silo_api_path_allowed()` from `20261104230000_api_work_write_tasks.sql`, then `drop function public.silo_api_scopes();`.

**work:write (a connection opening a task):** `migrations/20261104230000_api_work_write_tasks.sql` adds the `work:write` scope to `silo_api_consent()`'s allowlist, `silo_api_writes` (one row per write a connection made or replayed: company, grant, person, kind, target, idempotency key), `silo_api_write_cap()` (50 a rolling day, one place), `silo_api_create_task()`, `silo_api_report_hint()`, `silo_api_set_writes_paused()`, `silo_api_grants.writes_paused_at`, and `created_by_grant_id` / `created_via` / `created_by_app` on `launch_tasks`. `silo_api_create_task()` is the only way a connection reaches a table it may write: `silo_integration` holds no table privileges at all, the function is SECURITY DEFINER and VOLATILE (a STABLE function would be run read-only by PostgREST), and `/rpc/silo_api_create_task` is added to `silo_api_path_allowed()` so `silo_check_request()` admits it. It re-checks by hand what RLS would have checked -- company and person from the GRANT row, assignee and launch inside that company, approver still a member -- and refuses a paused connection, a revoked one, one without the scope, and more than `silo_api_write_cap()` writes a rolling day. An idempotency key is CLAIMED in the ledger before the task exists (partial unique index `silo_api_writes_idempotent`), so two parallel retries cannot both create one and a replay returns the first task. `authenticated` is deliberately NOT granted execute: Ask SILO's own front door is a separate change, because there the authority comes from the signed-in person rather than from a grant. Every created task comes back with `report_matches` from `silo_api_report_hint()` -- the reports that share two or more meaningful words with the request, drawn only from what that connection may already see -- so a bot asked for numbers SILO already reports can deliver the report instead; it is a hint and never a refusal. Shown in the app on `/v2/api-consent.html` (the tick box), `/v2/settings-connect-ai.html` (the per-connection switch) and `/v2/tasks.html` (the "Via <app>" chip and the "Opened by an app" filter; `created_by_app` is stored on the row because a colleague cannot read somebody else's grant). Verified by the "work:write task tool" check in `verify_v2_schema.sql` and `scripts/tests/api-work-write-database.test.mjs`. **The MCP tool that calls it needs a deploy of the `mcp` function;** until that deploy the migration changes nothing a bot can reach. Run `refresh_chat_schema_catalog()` after applying. Rollback: `drop function public.silo_api_create_task(text, text, text, date, uuid, text, text); drop function public.silo_api_report_hint(uuid, uuid, text); drop function public.silo_api_set_writes_paused(uuid, boolean); drop table public.silo_api_writes;` then restore `silo_api_consent()` and `silo_api_path_allowed()` from `20261104020000_developer_api_app_connection_slots.sql` and `20261103210000`.

**Connection call log:** `migrations/20261103240000_api_call_log.sql` adds `silo_api_call_log` (one row per AUTHORIZED call a SILO AI connection makes: company, grant, client, approver, tool, scope, time; kept 90 days until `20261112050000_api_call_log_keep_history.sql`, which removes the delete so the log is kept as the usage record) and `silo_api_record_call()`, and replaces `silo_api_require_scope()` — the one function every tool begins with — so it is VOLATILE and records the call it just authorized. Coverage therefore includes every tool now and any tool added later, over MCP and the developer API alike, with the tool name taken from PostgREST's own request path. **That coverage needed a second migration** -- `migrations/20261104030000_api_call_log_catalog_tools.sql`: PostgREST chooses a request's access mode from the function's **volatility**, not from the HTTP verb, so a STABLE function runs in a read-only transaction on POST as well, and `silo_api_describe_tables` and both `silo_api_list_reports` were STABLE. Measured through the live connector minutes after the first migration was applied (2026-11-04 02:48Z): `silo_api_query` wrote a row, `silo_api_list_reports` wrote none. The follow-up declares those three VOLATILE, bodies unchanged (they contain no dynamic SQL and write nothing). Consequence to know: PostgREST answers **405 to a GET** of a VOLATILE function; every caller here POSTs (`functions/mcp` `callRpc`, supabase-js `.rpc()`, the Power BI recipe). The read-only guard inside `silo_api_record_call()` stays, because `silo_api_query` and `silo_api_run_report` set the transaction read-only themselves. Two limits by construction: a refused call records nothing (the refusal rolls its own transaction back) and no answer is recorded (`silo_api_query` and `silo_api_run_report` go read-only after the scope check); recording either needs the `mcp` edge function and a deploy. Recording a call also calls `silo_api_touch_grant()`, which closes an idle-policy hole: before this, only the query, report and Windsor tools registered activity, so a connection whose bot lived on `describe_tables` and `list_reports` could be disconnected at 30 days while in daily use. Select is limited to the approver (`user_id = auth.uid()`) or an owner/executive of the active company; no role can insert, update or delete. Shown per connection on `/v2/settings-connect-ai.html`. Verified by the "connection call log" check in `verify_v2_schema.sql` and `scripts/tests/api-call-log-database.test.mjs`. Run `refresh_chat_schema_catalog()` after applying. Rollback: restore `silo_api_require_scope()` from `20261028070000_developer_api_idle_disconnect.sql` (STABLE, without the record call), then `drop function public.silo_api_record_call(text); drop table public.silo_api_call_log;`.

**Integration feed health:** `migrations/20261103220000_integration_feed_health.sql` adds `integration_feed_health` (one CURRENT row per company, feed and connection -- state, severity, lag against that feed's own tolerance, coverage, and `observed_at`; every row names its connection, including for the company-grained feeds, so two connections of one company cannot collide into a single upserted row), the `silo_feed_health_v` view over it (adds `observed_hours_ago` and `observation_stale`, true past 36 hours) and the "Data freshness" system report `c8000000-0000-4000-a000-000000000001`. The verdicts are not computed in SQL: `scripts/reconcile-integrations.mjs` already forms them every morning from `scripts/lib/integration-reconcile-core.mjs`, where which stamp each feed is judged on is per-feed and counter-intuitive, and it now upserts them here and prunes rows older than the run. Nothing but that script writes the table (no insert/update/delete policy); select is scoped to the active company. The report's second tie-out compares rows observed in the last 48 hours against all rows, so `report-tieouts-nightly` turns red if the reconciler stops. It also rewrites 14 catalog descriptions from 20261103190000 to carry no dates, and stops `silo_ledger_lines_v` describing itself as the books. Applying it turns nothing on: until the workflow next runs the table is empty, and `/v2/setup-checklist.html` says so rather than claiming health. Verified by the "integration feed health" check in `verify_v2_schema.sql` and `scripts/tests/integration-feed-health-database.test.mjs`. Run `refresh_chat_schema_catalog()` after applying (the migration already calls it). Rollback: `drop view public.silo_feed_health_v; drop table public.integration_feed_health; delete from public.silo_chat_saved_reports where id = 'c8000000-0000-4000-a000-000000000001';`.

**Ad metric adjustments:** `migrations/20261120020000_ad_metric_adjustments.sql` adds `ad_metric_adjustments` (one correction to a metric an ad platform reported wrong: company, platform, optional account/campaign, date range, the metric, exclude or override, the reason and who filed it; read within the active company, written by its admins). A correction is applied to `marketing_kpis_daily` itself, not only in reporting views, because the pages, saved reports, Ask SILO and the MCP all read that table directly: `apply_ad_metric_adjustments()` corrects stored rows when an adjustment is filed or edited, and the `zz_apply_ad_metric_adjustments` trigger corrects every row a later sync writes. That trigger fires AFTER the write, not before: the syncs upsert the metric columns only and never send `extra`, so a value corrected on the proposed insert reaches the update already equal to the target and the platform's restated number would be unreadable. Letting the raw row land and correcting it in place keeps the raw value current. It is fail-soft -- a broken adjustment raises a warning and stores the platform's raw row rather than failing the sync. The raw value is re-captured on every sync write (told apart from a correction by `synced_at`, which only a sync stamps), so it is always the platform's latest number even when that number equals the correction's own target. Two active corrections for the same row and metric are refused (`zz_ad_metric_adjustments_no_overlap`, named to sort after the company stamp and serialized with an advisory lock), and a metric the platform did not measure (NULL) is never excluded into a measured zero -- a mark left from a day it did measure is dropped. The platform's own value is kept in `extra.silo_adjusted.<metric>.raw` and restored when the adjustment is deleted or deactivated. Applying it changes no number on its own: it only creates the table. Verified by the "ad metric adjustments" check in `verify_v2_schema.sql` and `scripts/tests/ad-metric-adjustments-database.test.mjs`. Run `refresh_chat_schema_catalog()` after applying (the migration does). Rollback: `drop table public.ad_metric_adjustments cascade; drop trigger if exists zz_apply_ad_metric_adjustments on public.marketing_kpis_daily;` then put back any raw value still in `extra.silo_adjusted`.

**Windsor tenant broker (test phase):** `migrations/20261102220000_windsor_connections.sql` adds `windsor_links` (one row per Windsor authorization link SILO minted, with its token and its company) and `windsor_linked_accounts` (one row per Windsor account SILO has attributed to a company). SILO holds one Windsor owner key for every company, so this mapping is the tenant boundary: `(ds_id, account_id)` is unique across all companies, a composite foreign key makes an account's company the company of the link it came through, link tokens are readable by no client role (no policy, no grant), and admins read only their own company's accounts. Only the `windsor-broker` edge function writes either table. Applying it turns nothing on. Verified by the "Windsor tenant broker" check in `verify_v2_schema.sql` and `scripts/tests/windsor-connections-database.test.mjs`. Run `refresh_chat_schema_catalog()` after applying. Rollback: `drop table public.windsor_linked_accounts, public.windsor_links;`.

**Windsor sync:** `migrations/20261103060000_windsor_sync.sql` adds `klaviyo_performance_daily` (Klaviyo account, campaign and flow-message numbers per day, through Windsor; select within the active company only, written only by `scripts/windsor-sync.mjs`), sync bookkeeping columns on `windsor_linked_accounts` (`history_from`, `synced_through`, `last_synced_at`, `last_sync_status`, `last_sync_error`) and `windsor_sync` to `sync_jobs.job_type`. TikTok Ads through Windsor lands in the existing `marketing_kpis_daily` with `source = 'windsor'`. Applying it turns nothing on: the `windsor-sync` workflow needs the `WINDSOR_API_KEY` repo secret. Verified by the "Windsor sync" check in `verify_v2_schema.sql` and `scripts/tests/windsor-sync-database.test.mjs`. Run `refresh_chat_schema_catalog()` after applying. Rollback: `drop table public.klaviyo_performance_daily;` (the added columns are harmless).

**Windsor any connector:** `migrations/20261103080000_windsor_any_connector.sql` adds `windsor_metrics_daily` (daily numbers from any Windsor connector with no table of its own: common typed columns plus every numeric field in `metrics`; select within the active company only, written only by `scripts/windsor-sync.mjs`), `windsor_linked_accounts.refused_fields`, and turns `marketing_kpis_daily_platform_check` from a fixed list into a name-shape check (`^[a-z][a-z0-9_]{1,63}$`) so an ad platform reached through Windsor (`pinterest_ads`, `microsoft_ads` ...) lands next to Meta and Google without a migration. It also adds `windsor_field_mappings` (per company and data source, which Windsor field fills each SILO measure; read and written by admins of the active company from `/v2/windsor-test.html`; a change sets that connector's `history_from` to NULL through the `windsor_field_mappings_rewind` trigger so its history is pulled again, and bumps `windsor_linked_accounts.mapping_generation` so a run already in flight under the old mapping cannot save its cursor over that rewind). Verified by the "Windsor any connector" check in `verify_v2_schema.sql` and `scripts/tests/windsor-sync-database.test.mjs`. Run `refresh_chat_schema_catalog()` after applying. Rollback: `drop table public.windsor_metrics_daily, public.windsor_field_mappings; drop function public.windsor_field_mappings_rewind();` and restore the fixed platform list (first delete any `source = 'windsor'` rows whose platform is not in it).

**Instagram account + Facebook Page content:** `migrations/20261026210000_meta_organic_profile_and_page_posts.sql` adds three read-only tenant tables that SILO's organic Meta reporting never had: `instagram_account_profile` (one current snapshot row per Instagram account -- @handle, name, bio, follower and post counts, plus Meta's `total_value` window metrics with the window they cover), `instagram_account_insights_daily` (account-level `reach`, the only account metric Meta still serves as a time series) and `facebook_page_posts` (the Page's OWN published posts, from `/{page}/published_posts` with a Page token -- not `/feed`, which also returns visitors' posts and needs `pages_read_user_content`). Everything that existed before was per-POST (`instagram_media_insights`) or per-DAY (`facebook_page_insights_daily`); nothing named the account the posts belong to, measured the account as a whole, or showed what the Page published. RLS is select-only to the active company, exactly like its two siblings; the nightly sync writes as the service role. Applying it turns nothing on by itself -- `scripts/lib/ad-platforms-sync-core.mjs` fills the tables and each of its three new reads fails soft, so an unapplied migration leaves the existing Instagram and Page rows untouched.

**On Deck date caching:** `migrations/20261009171424_on_deck_source_date_once.sql` caches the company-local date once per source fingerprint call without changing cutoff semantics, grants or timeouts.

**Two-step login enforced:** `migrations/20261014000000_mfa_enforcement.sql` adds `mfa_session_satisfied()` and the PostgREST pre-request hook `silo_check_request()` (set on `authenticator` as `pgrst.db_pre_request`), which refuses every Data API request from an `aal1` session of a user holding a verified authenticator factor (403 `mfa_required`), plus a restrictive `mfa_session_required` policy on `storage.objects`. Accounts without a factor are untouched. **Apply before deploying** the sixteen edge functions that carry `mfa-gate.mjs` (they fail closed without it). Rollback: `alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';`. See `docs/ops/two-step-login.md`.

**Developer platform permission layer (nothing enabled):** `migrations/20261020030000_developer_api_integration_access.sql` is the boundary a third-party application will be held behind: acting for a person who approved it, it can run SILO's global (`source = 'system'`) reports for **one** company and reach nothing else. **Applying it turns nothing on.** Supabase's OAuth 2.1 server is off, no OAuth client exists and the Custom Access Token hook is not pointed at `silo_api_access_token_hook()` -- all three are dashboard settings -- so no token can carry a `client_id` claim and every branch it adds is unreachable until they are set. First-party behaviour is unchanged: the `else` branches of `active_company_id()` and `mfa_session_satisfied()` are the existing bodies verbatim. It adds `silo_api_grants` (one live grant per client+user, company-bound, scope-bearing, bound to its Auth `session_id` at first issuance, with `expires_at` and `revoked_at`). **No client writes that table.** A person reads their own connections (and an `owner_admin` of a company reads that company's), and the two writes a person legitimately makes go through `silo_api_consent(client, scopes)` and `silo_api_revoke(grant)`, which derive the person, company, assurance and dates from request state rather than accepting them -- a row-level policy says which ROWS you may touch, never which COLUMNS, so a client INSERT/UPDATE privilege here would be a way to write `consented_aal = 'aal2'` with no second factor, rebind a session, widen scopes, move the expiry or un-revoke a disconnected connection. The `silo_api_grants_frozen` BEFORE UPDATE trigger then keeps the table revoke-only and bind-once for **every** writer, the consent function and the token hook included. It also adds the `nologin` roles `silo_integration` (EXECUTE on `silo_api_run_report` and nothing else -- `chat_run_readonly_query` is deliberately NOT granted, so arbitrary SQL is refused by privilege rather than policy), `silo_revoked` (holds nothing; a token already issued cannot be relabelled, so a client with no usable grant has to be dead-ended at issuance and on every refresh) and `silo_api_exec`, the `nologin` owner of the one wrapper -- it owns no tables, so SECURITY DEFINER does not bypass RLS. Enforcement is in four places, because **an OAuth access token is an ordinary Supabase session token** that reaches PostgREST, Storage and every `verify_jwt` edge function: the role above; one new refusal in `silo_check_request()` decided **before** the MFA check (`integration_revoked`, plus `integration_not_allowed` for a path outside `/rpc/silo_api_run_report`); `active_company_id()` resolving from the grant and returning **NULL** when it is not usable, never falling back to `profiles.active_company_id`; and `silo_api_require_scope()`, which reads the **grant row, not the `silo_scopes` claim**, so narrowing a connection bites on the next request the way revocation does. Storage gets its own restrictive policy (`no_third_party_clients` on `storage.objects`, `client_id is null`) because it runs none of the above. The typed `{{token}}` substitution moves into the database (`silo_api_substitute`, the port of `v3/js/report-params.js`) since the restricted role cannot execute the engine; it **assembles** the output by alternating the original template's segments with validated literals rather than substituting into its own output, because a value equal to a later placeholder otherwise had that parameter's literal spliced inside its quotes and became SQL (reproduced in the database, mutation M11). `silo_api_run_report` runs with `search_path = public, pg_temp` rather than the usual `''`: every shipped report writes its tables unqualified, exactly as `chat_run_readonly_query` does, and `pg_temp` is named LAST because an unlisted `pg_temp` is searched first and would let a caller shadow a report's table. The migration ends with a `DO` block that raises if any of its own grants silently no-opped. **Not in it:** no machine-to-machine access (Supabase has no `client_credentials` grant), no `aal2` stamping (an OAuth token reads `aal1` even from a genuine two-factor consent, so the MFA branch asks whether the **grant** was consented at `aal2`), no writes, no client registry and no Developers screen. The edge-function half is `scripts/lib/integration-gate.mjs`, vendored into the nineteen functions that verify the caller and then act with the service role (PR1, below). Verified on a disposable Supabase branch with real GoTrue, PostgREST, Storage and a deployed function (`/mnt/project-files/specs/pr0-proof-round4-hosted-2026-10-20.md`) and by the "developer API boundary" and "developer API period tokens" checks in `verify_v2_schema.sql`. Rollback: `drop` the two functions it adds, restore `active_company_id()`, `mfa_session_satisfied()` and `silo_check_request()` from `20261014000000`, drop the Storage policy and the table, then `drop role silo_integration, silo_revoked, silo_api_exec`.

**Developer platform PR1 (still nothing enabled):** `migrations/20261028070000_developer_api_idle_disconnect.sql` plus the per-function copies of `scripts/lib/integration-gate.mjs`. Blake's policy is 90 days maximum and **disconnect after 30 days unused**; 20261020030000 built the maximum and said in its own comment that the idle half needed a WRITE on the path every integration request runs, so it belonged with its own review. The window is one function, `silo_api_idle_window()` (30 days), applied in `silo_api_grant()` -- the single predicate everything downstream resolves through, so an idle connection resolves to no grant in `active_company_id()`, `mfa_session_satisfied()`, `silo_check_request()` and `silo_api_require_scope()` at once, and to a **NULL** company rather than the browser's. `silo_api_access_token_hook()` applies it to both of its lookups, so an idle connection is stamped `silo_revoked` at its next refresh instead of being handed a live-looking token that works nowhere. The write is `silo_api_touch_grant()`, called by `silo_api_run_report()` **after** the scope check and keyed to `silo_api_grant()` -- two independent guards against a grant touching itself back to life, and the harness shows it takes removing BOTH to break (each alone survives). It writes at most once an hour per grant, or every API request would take a row lock on the same row and a client's parallel requests would serialise on it. The idle test is `coalesce(last_used_at, consented_at)`, because `last_used_at > ...` alone makes a fresh grant unusable the moment it is created and `last_used_at is null or ...` makes one immortal -- opposite mistakes, both asserted. **An idle grant is unusable, NOT revoked:** `revoked_at` stays null and nothing is deleted, because a predicate is reversible where an automatic revoke written from a path that runs on every token refresh is not. The edge half covers the nineteen functions whose caller token never reaches PostgREST before they act (the seventeen of the two-step-login rule, plus `silo-chat`, which meters credit and writes its audit row first, and `report-email-deliver`, whose service-role read of the schedule named BY THE REQUEST happens before the caller's membership check and would otherwise reopen the schedule-id existence oracle). Thirty-four functions take a caller token; the other fifteen make a caller-token PostgREST call whose failure aborts and are refused there -- including `stripe-billing`, `stripe-connect` and `stripe-invoice`, whose earlier service-role read is of the caller's OWN profile keyed by the id `getUser` just verified, which is why an early service-role read is not on its own a gap. `scripts/tests/integration-gate.test.mjs` pins the list, the byte-for-byte copies and the placement; the `developer API idle window` check in `verify_v2_schema.sql` asserts every one of the invariants above and each of nine mutations turns it CRITICAL. Proof run: `/mnt/project-files/specs/pr1-idle-harness/`. Deploying the edge half is **twenty** functions, not nineteen: `card-coding-prepare-scheduled` imports `../card-categorize/prepare.ts`, so changing that file changes its bundle too and the drift check stays red until both are deployed. **This still turns nothing on** -- the OAuth server, the client registration and the hook assignment remain Blake's dashboard settings. Rollback: re-apply 20261020030000's `silo_api_grant()`, `silo_api_access_token_hook()` and `silo_api_run_report()` bodies, then `drop function public.silo_api_touch_grant(), public.silo_api_idle_window();` -- and the edge copies are inert on their own, since no token can carry `client_id` until the hook is set.

**Developer platform -- restoring a repeat connection:** `migrations/20261029234000_developer_api_client_for_authorization.sql` adds one function and nothing else. Supabase AUTO-APPROVES a repeat authorization: when a person has consented to a client before, `getAuthorizationDetails()` returns no `authorization_id`, only a `redirect_url` to follow -- and does **not** name the client. SILO keeps its own grant row and every boundary in the database resolves through it, so on that path `v2/api-consent.html` must still call `silo_api_consent()`; with no client id it cannot, and a connection that went idle (30 days unused), expired (90 days) or that an `owner_admin` disconnected for someone ELSE can never be restored -- the person reconnects from the application and SILO has nothing to write the grant against. Measured in production on 2026-10-29: the page refused with "This request did not name an application", the honest failure, but the restore could not complete. Disconnecting your OWN connection is NOT one of those cases, because that also revokes the Supabase consent and the next connect gets a real consent screen. `silo_api_client_for_authorization(authorization_id)` is the missing lookup: the browser cannot read schema `auth` itself, so the function is SECURITY DEFINER, scoped to the caller's own authorizations by `user_id`, refused to an integration token before anything else (`integration_not_allowed`), and granted to `authenticated` only -- never to `silo_integration`, `silo_revoked`, `anon` or PUBLIC. It reads the subject from `silo_api_claims()` rather than `auth.uid()`, since `grant usage on schema auth` is a silent no-op on Supabase. It returns NULL both for an unknown id and for an authorization belonging to someone else -- deliberately the same answer, so it is not an oracle for whether an authorization id is real, and the caller has nothing to do differently either way. It adds no table, no policy and no write: the only write still goes through `silo_api_consent()`, which derives person, company, assurance and dates from request state. Seven tests on real PostgreSQL 16 and five mutations (user scoping, integration guard, subject guard, the integration grant, raising instead of returning NULL), each breaking a named assertion; the `developer API client lookup` check in `verify_v2_schema.sql` asserts the body, the SECURITY DEFINER marking and all four role grants. **No deploy owed** -- no edge function changes.  **The lookup alone is not the fix.** Resolving the client makes the repeat path able to write, and writing it without asking is worse than refusing: `silo_api_consent()` reads `active_company_id()` and revokes the prior grant, so a person who had switched companies would silently repoint the application. `v2/api-consent.html` therefore runs the repeat path through the same consent pane as a fresh one, defaulting the company selector to the prior grant's company, and skips only Supabase's approval call, which has already happened. Rollback: `drop function public.silo_api_client_for_authorization(text);` and the consent screen falls back to its honest refusal.

**Developer platform -- naming other people's connections:** `migrations/20261030190000_developer_api_connection_labels.sql` adds one function and nothing else. Connect AI named an application from Supabase's own list of what the VIEWER authorized, which has nothing for anyone else's connection, so an `owner_admin` saw "Application 8d035da1" for a colleague's ChatGPT and "Approved by" a bare user id (2026-10-30, the first connections made by other people). `silo_api_connection_labels(grant_ids)` returns `client_name` from `auth.oauth_clients` and the approver's `name`/`email` from `profiles` for exactly the grants the caller can already SELECT under `silo_api_grants_select` (their own, or their `owner_admin` company's); any other id is absent, not refused, so it is not an oracle. SECURITY DEFINER (owner postgres, BYPASSRLS) because schema `auth` is not readable by `authenticated`; refused to an integration token first; granted to `authenticated` only. Eight tests on PGlite (`developer-api-connection-labels-database.test.mjs`) and the `developer API connection labels` verify check. **No deploy owed.** The page works before the apply, showing "someone else" instead of a user id. Rollback: `drop function public.silo_api_connection_labels(uuid[]);`.

**Developer platform -- up to three live connections per person per APPLICATION, in slots:** `migrations/20261104020000_developer_api_app_connection_slots.sql`. 20261102180000 made the key the application and Blake chose "always replace", which stopped the orphan pile-up and also meant **one Claude connection in total** -- claude.ai web, the Claude desktop app and Claude on a phone all register the same `client_name` and the same redirect host, so they all key to `claude|claude.ai` and connecting on one silently ended the others. Measured on production 2026-11-03/04: Blake re-consented seven times in three hours. (The other half of that symptom was SILO's own `supabase.auth.signOut()`, which defaults to scope `global` and deletes every GoTrue session the person has, including the one the connector holds; that is a frontend fix in the same change and needs no migration.) The limit is now `silo_api_app_connection_limit()` = **3** (Blake, 2026-11-04), in one place for the same reason `silo_api_idle_window()` exists. A unique partial index can say "at most one" and cannot say "at most three", so each live grant carries a **`slot`** and `silo_api_grants_one_live_slot` is unique on `(app_key, user_id, slot) where revoked_at is null`: the cap stays in the schema, so a writer that bypasses `silo_api_consent()` still cannot create a fourth live connection to one application. `silo_api_grants_one_live_app` is dropped (it would hold the limit at one whatever the allocator decides); `silo_api_grants_one_live` on `(client_id, user_id)` stays, because a client registration is still one connection. `slot` is frozen by the `silo_api_grants_frozen` trigger and range-checked to 0..9, so raising the limit needs no constraint change. Consent now revokes in two steps, and the distinction matters: **(1)** live grants for that application with `auth_session_id is null and last_used_at is null` -- no access token was ever issued, so they are abandoned or retried authorize attempts and nobody's connection (three of Blake's seven consents were exactly this) -- and `auth_session_id` is load-bearing, because `last_used_at` is written by `silo_api_touch_grant()` on first **data** use and reads NULL for a working connection that has not run a tool yet; **(2)** if every slot is still taken, the **least recently used** grant, ordered `last_used_at desc nulls last, consented_at desc` and the bottom row evicted -- never `coalesce(last_used_at, consented_at)`, which compares a never-used row's consent time against another row's actual use and evicts the working connection (review cycle 1 of #1095; a revocation is monotonic, so getting it backwards is not recoverable). Serialized per (person, application) with `pg_advisory_xact_lock`, with the unique index as the backstop if two consents still race. `silo_api_access_token_hook()`, `silo_api_grant()` and `silo_api_touch_grant()` are **unchanged**: each resolves a token by its own `client_id`, so three live grants for one application are three separate connections to every later layer. The policy is untouched -- two-factor approval, the 90-day `expires_at` CHECK, the 30-day idle window, fail-closed revocation. The backfill runs on the **first apply only**, keyed on the new index: `apply_all_post_merge.sql` re-runs every file, and the slots in use are the allocator's rather than a usage ranking, so re-ranking them would renumber live connections and be refused by the frozen trigger. Consent also revokes this person's live grant for the **same `client_id`** first, whatever its state: `silo_api_grants_one_live (client_id, user_id)` from 20261020030000 is still in force, the old blanket revoke satisfied it for free and rule 1 does not, so without that a client whose registration is **not dynamic** -- the SILO Test Client, any customer-registered confidential client -- could not reconnect at all while a slot was free (the insert died on a duplicate key). An idle or expired grant whose `revoked_at` is still null blocks it just the same, so state is not consulted. **Replay:** `apply_all_post_merge.sql` re-runs every file in order, so 20261102180000 runs again before this one; its collapse to one live grant per application, the `silo_api_grants_one_live_app` index and the two guards asserting that rule are now skipped once `slot` exists -- guarded in that file, because a replay must not monotonically revoke two of somebody's three connections for doing what this migration intends. Connect AI says why one application now appears more than once, so nobody removes a working connection to tidy up. 23 tests on PGlite (`developer-api-app-connection-slots-database.test.mjs`), thirteen mutations each caught, and the limit function, the NOT NULL `slot`, the new index, the range CHECK, a duplicate slot, both consent rules and the function's privileges are checks in `verify_v2_schema.sql`. **No deploy.** Rollback: re-apply `silo_api_consent()` and `silo_api_grants_frozen()` from 20261102180000, `create unique index silo_api_grants_one_live_app on public.silo_api_grants (app_key, user_id) where revoked_at is null;` (it will fail while anybody holds two, which is the honest answer -- revoke the extras first), `drop index public.silo_api_grants_one_live_slot;`, `alter table public.silo_api_grants drop column slot;`, `drop function public.silo_api_app_connection_limit();`.

**Developer platform -- one live connection per person per APPLICATION:** `migrations/20261102180000_developer_api_one_connection_per_app.sql`. `silo_api_grants` has allowed only one live grant per `(client_id, user_id)` since 20261020030000 -- `silo_api_grants_one_live` says so and `silo_api_consent()` revokes the previous row before inserting -- and that rule **had never once fired in production**, because `client_id` is not the application. Every MCP client registers itself through OAuth Dynamic Client Registration: measured on 2026-11-02, every row in `auth.oauth_clients` is `registration_type = 'dynamic'`, and Cursor, Claude, Codex, ChatGPT and Grok each hand SILO a brand-new `client_id` on every connect, so the dedupe key was fresh every time, the revoke matched nothing, and each reconnect left another live grant behind (Travis held four live Cursor connections, only the newest of which had ever been used). The fix is a stored `app_key` column, `silo_api_app_key(client_id)` at consent time: the registered `client_name` plus the **hosts** of `redirect_uris`, so `cursor|localhost,www.cursor.com`, `claude|claude.ai`, `codex|127.0.0.1`. Hosts, not URIs -- Codex redirects to an ephemeral localhost port and both Codex and ChatGPT carry a per-install token in the path, so a full-URI key would be as fresh as `client_id`. When the registration cannot be read (deleted, or a `client_id` that is not a uuid) the key falls back to `client:<id>`, which is unique per registration and dedupes **nothing**: the failure mode is today's behaviour, never a wrong collapse of two connections that might not be the same app. The key is per **user**, never per company (Blake, 2026-11-02): two people in the same company each connect Cursor, and one person holds a Claude, a ChatGPT, a Cursor and a Codex connection at once -- what they cannot hold is two of the same application. Reconnecting **replaces** (Blake's decision the same day, having been shown it also ends that application's connection on a second machine). `silo_api_grants_one_live_app` is the rule in the schema, the `silo_api_grants_frozen` trigger freezes `app_key` with everything else consent decided, and the migration collapses the duplicates that already exist, keeping the one most recently used (falling back to the most recent consent) rather than waiting for each person to reconnect. `silo_api_app_key()` is SECURITY DEFINER and executable by **nobody** -- only the two definer functions that call it. It also fixes the consent screen's company default, same root cause: `v2/api-consent.html` looked the prior company up by `client_id`, which a reconnect never carries, so the "company this application already had" default had in practice always fallen back to the active company; `silo_api_prior_company(client_id)` answers from the application key instead, own grants only, NULL with no history. `silo_api_access_token_hook()` is unchanged and still resolves a token by its own `client_id`, so a replaced connection's token finds no live grant and is stamped `silo_revoked` on its next refresh: fail closed. Sixteen tests on PGlite (`developer-api-one-connection-per-app-database.test.mjs`), seven mutations each caught, and the index, the NOT NULL column, a live duplicate, the consent body and both function grants are checks in `verify_v2_schema.sql`. **No deploy owed.** Rollback: `drop index public.silo_api_grants_one_live_app;`, re-apply `silo_api_consent()` and `silo_api_grants_frozen()` from 20261030110000 and 20261020030000, `drop function public.silo_api_prior_company(text), public.silo_api_app_key(text);`, `alter table public.silo_api_grants drop column app_key;` -- and revert `v2/api-consent.html` to the `client_id` match. The collapsed duplicates stay revoked; a revocation is monotonic by design and those connections had never been used.

**Developer platform -- the report catalog and the MCP server:** `migrations/20261030050000_developer_api_report_catalog.sql` plus `functions/mcp/`. Until now a connection could RUN a report but had no way to find one: `silo_api_path_allowed()` admitted exactly `/rpc/silo_api_run_report`, so a client had to already know a UUID. A human developer can be handed a list; an MCP client cannot, because the model chooses the tool and fills its arguments from a description -- the catalog IS the interface. `silo_api_list_reports()` returns every `source = 'system'` report with its title, description, typed parameter spec, column metadata and query count -- **never its SQL** -- behind the same `reports:read` scope and the same `silo_api_exec` ownership as the runner, and the allowlist widens from one path to two. Nothing it returns is company-specific: system reports are SILO's own and identical for every tenant, and a connection could already run any of them by id. **The `developer API boundary` check's allowlist of functions an integration role may execute had to gain it too**, or that check would have gone CRITICAL every night after the apply; proved locally by running the old check against the new schema. The edge function `mcp` is an MCP server (Streamable HTTP, two read-only tools) that **holds no authority of its own**: it never touches the service role, and every data call is PostgREST with the caller's own OAuth token, so the pre-request gate, `silo_integration`, the grant's company and its scope decide everything it can return. It is deployed with `verify_jwt` OFF for one reason: an MCP client discovers where to sign in by being turned away with `WWW-Authenticate: Bearer resource_metadata=...`, which the gateway's own 401 does not carry. `initialize` makes a data call on purpose, so PostgREST verifies the token's signature at connect time and a revoked or idle connection is answered 401 `invalid_token` -- which sends the client back through OAuth and onto SILO's consent screen. It refuses first-party SILO sessions: those have no grant row, so nothing could ever expire them or disconnect them from Connected apps. Eleven SQL tests on real PostgreSQL 16 and six migration mutations (three refused by the migration's own assertions, all caught by the `developer API report catalog` verify check, seven verify mutations each CRITICAL or BROKEN); 26 handler tests and ten handler mutations. **Owed after merge: apply the migration, then deploy `mcp`.** **Dynamic client registration is OFF in production** (measured 2026-10-30: `POST /auth/v1/oauth/clients/register` answers `oauth_dynamic_client_registration_disabled`, and the authorization-server metadata carries no `registration_endpoint`), so until it is switched on each AI app needs a client registered by hand and its id and secret entered in that app's connector settings. Rollback: re-apply 20261020030000's `silo_api_path_allowed()`, then `drop function public.silo_api_list_reports();`; undeploying `mcp` is independent of both.

**Shopify order facts per company:** `migrations/20261013220000_shopify_order_facts_per_company.sql` puts `company_entity_id` into the unique keys of `shopify_orders`, `shopify_order_lines`, `shopify_draft_orders` and `shopify_payouts`, so one store connected under two companies holds one copy of its orders per company instead of the second company's sync moving the first's rows. Adds `shopify_order_facts_keyed_by_company()` (service role only), which the sync's tenant guard reads to stand aside. **Apply only after** the PR is merged and `shopify-sync-run` and `ad-platform-sync-run` are redeployed: the new code falls back to the old keys until this applies, but code without it fails once the old keys are dropped. Builds a unique index on `shopify_order_lines` (~2.3M rows) under a write lock, so apply outside the Shopify sync window, or pre-build the indexes `concurrently` as the migration header shows.

**Conversational onboarding pilot:** `migrations/20261201233000_onboarding_sessions.sql` adds `onboarding_sessions` -- one row per workspace owner per workspace (unique on `company_entity_id, user_id`), holding the step they are on, their own confirmations and deferrals, and the id of the first dashboard. It is NOT the source of truth for progress: whether a store is connected, whether its first import landed, whether an invite was accepted and what the plan is are all read from the records that already hold them. RLS scopes every policy to BOTH `active_company_id()` and `auth.uid()`, and there is no DELETE policy. It also adds `onboarding_first_dashboard(text,text,uuid,jsonb,jsonb)`, SECURITY INVOKER (so the caller's own RLS decides the insert and the tenant boundary is untouched), which creates the first dashboard EXACTLY ONCE: it locks the session row, inserts the dashboard and its widgets, then claims the id conditionally -- so a double click, a refresh, a reconnect and two tabs all end with one board, and the FK's `on delete set null` means deleting that board frees the slot rather than leaving a dead link. Applying it switches nothing on: the pilot's entry point is gated OUTSIDE the database by `entities.meta.onboarding_chat`, and the page says "not installed" rather than failing if the migration is absent. Verified by the "Onboarding pilot storage" block in `verify_v2_schema.sql`.

**Guided setup for new workspaces:** `migrations/20261204013000_onboarding_chat_for_new_companies.sql` is what finally WRITES that flag. `onboarding_chat_defaults` is one service-role-only row (`enable_for_new_companies`, default true), and a BEFORE INSERT trigger on `entities` stamps `meta.onboarding_chat = true` on every newly created company unless its meta already names the key. On the table rather than inside `redeem_platform_invite()`, so a second creation path cannot be born without it. Companies that already existed are untouched -- opting one in is still a one-row update -- and turning it off for new signups is an update of the defaults row, not a deploy. Verified by the "Guided setup for new workspaces" block in `verify_v2_schema.sql`. `migrations/20261204220000_onboarding_chat_stamp_not_callable.sql` revokes the default EXECUTE grant the stamp function kept for `anon` and `authenticated` (it is SECURITY DEFINER, and the "Definer functions reachable by anon" row was CRITICAL because of it); the trigger fires regardless of that grant.

**First-connect auto sync:** `migrations/20261013060000_integration_bootstrap_jobs.sql` adds `integration_bootstrap_jobs`, the queue a newly connected integration's first full sync is claimed from by `scripts/integration-bootstrap.mjs` (the "Integration Bootstrap" workflow). Admin-only insert within the active company, `claim_integration_bootstrap_jobs()` service-role only, and a lease rather than a status flag so two overlapping drainers cannot run the same import. Applying it is what switches the feature on; until then the page's enqueue fails and the connect paths say so.

**Meta immediate import:** `migrations/20261113220322_immediate_meta_import_leases.sql` adds `ad_sync_leases` (service-role only, RLS on, no client grants) and the lease RPCs `claim_ad_sync_lease()` / `renew_ad_sync_lease()` / `release_ad_sync_lease()` that every Meta sync path -- scheduled, manual, bootstrap and edge -- now shares, so two of them cannot import one connection at once. It also adds `claim_integration_bootstrap_job()` (a targeted single-job claim beside the existing plural drainer) and `reserve_bootstrap_dispatch()` (a durable two-minute throttle on the GitHub wake), plus `deferrals` and `dispatch_requested_at` on `integration_bootstrap_jobs`: a claim that was merely busy defers without spending the five-attempt failure budget. **Apply it BEFORE merging the runners and before deploying `integration-bootstrap-wake` or `ad-platform-sync-run`** -- the missing RPCs fail closed. Verified by the "Meta import leases" block in `verify_v2_schema.sql`.

**First import on connect, for every provider, with a bar:** `migrations/20261204143000_bootstrap_progress_and_any_provider_dispatch.sql` replaces `reserve_bootstrap_dispatch()` -- which named `meta_ads` in SQL, so every other integration's queued first sync waited for the `*/15` cron (an Amazon Ads connect waited 2h14m on production, 2026-12-04) -- with one that checks the job's OWN integration against that integration's own connection table: present, belonging to the job's company, `is_active`, and `sync_enabled` wherever the table has that column (`redo_connections` does not). Meta's terms, including its `ad_sync_leases` check and the two-minute throttle, are unchanged. It also adds `integration_bootstrap_jobs.progress` (jsonb): the RUNNING stage's own facts -- `{stage, stage_index, stage_count, started_at, at, done, total, unit, note}` -- written by the service role and read by `/v2/integrations.html`, which derives the percentage and shows NONE when `total` is absent. No new grant and no new policy: the existing company-scoped select is what the page reads it through, and the cancel policy's `WITH CHECK` still refuses any authenticated write but a cancellation. Verified by the extended "Integration bootstrap queue" block in `verify_v2_schema.sql`.

**Attribution discount codes:** `migrations/20261026180000_attribution_discount_codes.sql` adds `discount_codes` (jsonb array) and `discount_code` (the first code, for grouping) to `silo_attribution_ledger_v`, reading them from the evidence the journey fetch now stores. No new table, no policy change, every existing column untouched. NULL means the evidence predates the capture, an empty array means the order used no code -- do not coalesce them. Apply after the two original attribution migrations; verified by `verify_attribution_schema.sql`. See [the attribution runbook](../docs/ops/silo-attribution.md).

**Attribution coverage (disabled draft):** `migrations/20261007031733_attribution_coverage.sql` adds service-only enrollment/cursor state after the original attribution migrations. It does not backfill customer data or enable scheduling. See [the attribution runbook](../docs/ops/silo-attribution.md).

**Attribution history cursor:** `migrations/20261113060000_attribution_history_cursor.sql` adds one nullable `history_day` column to that same service-only table, the cursor for the automatic backward history walk. Additive and idempotent; until it is applied the coverage script plans no history days and writes no such column.

**On Deck coding review:** `migrations/20261004120000_on_deck_coding_review.sql` adds five authenticated, finance-gated functions and changes no table, policy or existing function: `on_deck_coding_items()` (the finance review queue over existing import batches, with a derived stage), `card_import_batch_preview(batch)` (runs `approve_card_import_batch` inside a rolled-back block, so the previewed entry and hash are exactly what approval freezes; a refusal comes back as the specific blocker), `approve_reviewed_card_import_batch(batch, hash)` (approves in SILO only when the frozen entry hashes to what was reviewed; sending to QuickBooks stays optional), `on_deck_coding_access()` and `on_deck_ready_count()` (Home's compact count), plus one trigger, `qbo_card_claim_matches_approval` on `quickbooks_journal_postings`, which refuses a card-import QuickBooks claim whose batch was reopened or reapproved after the posting function read it. Pair with the `quickbooks-post-journal` redeploy (optional `expected_approval_hash`). Verified by the two "On Deck coding" checks in `verify_v2_schema.sql`; runbook [docs/ops/on-deck.md](../docs/ops/on-deck.md).

**SILO daily ledger:** `migrations/20261005120000_silo_daily_ledger.sql` records every categorized, settled bank or card transaction in SILO's own ledger at commit time (`ledger_entries` / `ledger_lines`, append-only, balanced by a deferred constraint trigger), with corrections written as a reversal plus a new entry and nothing dated on or before `accounting_period_locks.locked_through` (`set_accounting_period_lock`, finance-only, forward-only). Lines come from `card_coding_effective_lines` plus the source's balancing account, never before `greatest(accounting_start_date, authoritative_from)`. Read through `silo_ledger_lines_v` (finance-gated, `in_quickbooks` / `quickbooks_date`). Replaces `on_deck_ready_count()` so only uncategorized transactions count as pending. Backfills existing coded rows. No edge function change. Verified by the three "SILO ledger" checks in `verify_v2_schema.sql`; runbook [docs/ops/silo-ledger.md](../docs/ops/silo-ledger.md).

**SILO ledger mirrors journal adjustments:** `migrations/20261014040000_silo_ledger_mirror_journal_adjustments.sql` records every POSTED journal adjustment (manual, schedules, fixed assets, Shopify sales, reclasses) as a ledger entry on its QuickBooks date, by deferred trigger; unposting writes a reversal on the same date; posting again a new entry. Same append-only, fingerprinted engine and books-start rule as card transactions; the SILO period lock does not move a mirrored date. `silo_ledger_lines_v` gains `transaction_id` (a reclass is tied to its transaction), `adjustment_id` and `posting_id`; Books -> Ledger skips mirrored lines whose posting it already counts, so its figures do not move. Backfills existing posted adjustments. No edge function change. Verified by the "SILO ledger mirrors journal adjustments" check.

**Who keeps the books:** `migrations/20261015190000_bookkeeping_mode.sql` adds `accounting_settings.bookkeeping_mode` (`silo` | `qbo`, default `silo`) and `silo_takeover_on`, so a company states its position once instead of having it inferred from four per-account fields. `qbo` means QuickBooks keeps the books: SILO records nothing in its own ledger and sends nothing to QuickBooks from any surface. That is enforced by `bookkeeping_mode_claim`, a BEFORE INSERT trigger on `quickbooks_journal_postings` -- the claim every send must take, whatever its source -- named to fire before every other claim guard, because when SILO is to send nothing at all that is the answer the reader needs. The date precedence moves into `silo_posting_start_for_source(card_sources)`: `greatest(books start, authoritative_from, coalesce(the account's posting_start_on, the company's silo_takeover_on, books start))`, or `infinity` in `qbo` mode, so reporting-only runs through the paths that already exist rather than a second set of them. `silo_ledger_start` keeps its name and signature and delegates to it. An account's own `posting_start_on` still wins, which is what stops an account that came onboard later being dragged back to the company date. `set_bookkeeping_mode(mode, takeover, company)` is the only write path (the table has a read policy and no write policy), finance-gated, and it drops the takeover date when the answer is `qbo` so a stale one cannot reappear. It takes the company the reader was looking at and refuses a mismatch with `active_company_id()`: the confirmation dialog is appended to `document.body`, outside the element the company-switch shield makes inert, so a switch in another tab can land while it is open. It also refuses the handover to `qbo` while any batch is `approved` and unsent -- that entry came from a frozen approval snapshot and the resync deliberately never touches it, so switching would leave SILO holding an entry it can no longer send and report a reversal that did not happen; reopening or posting it is the reader's decision. A `posted` month stays: QuickBooks holds it and its entry is the record of that. Both that count and the approval trigger take `bookkeeping_mode_lock(company)`, a company-scoped `pg_advisory_xact_lock` held to commit: without it an approval in flight commits after the count found none, and the company lands in reporting-only holding a frozen entry the resync never touches. Each side takes only that one lock. Switching either way reverses or restores through the same paged `silo_ledger_resync_posting_start`, never deleting. No edge function change. Verified by the "Bookkeeping mode" check in `verify_v2_schema.sql`.


**When SILO starts posting an account:** `migrations/20261015020000_card_posting_start.sql` adds `card_sources.posting_start_on`, the first day SILO may post an account and the first day its transactions enter SILO's own ledger. NULL -- every account's state until a date is set -- keeps today's behaviour exactly. It exists because an account can come under SILO later than the company's books: Baseballism's Plaid bank feed backloaded three months whose July and August were categorized inside QuickBooks by hand, and SILO had no way to tell those months from months nobody had got to -- On Deck listed both at stage `approve`, Approve would have accepted them, and the SILO ledger had already recorded August's 620 coded rows as its own unsent activity. Four changes, all idempotent: `silo_ledger_start(card_sources)` takes the `greatest` of the books start, `authoritative_from` and this date, so `silo_ledger_desired_lines` returns null for an earlier transaction; the `card_batch_posting_start` BEFORE INSERT OR UPDATE OF status trigger on `card_import_batches` refuses an approval of a period ending before it, which closes posting too because `quickbooks-post-journal` refuses any batch that is not already `approved`; `on_deck_coding_items()` drops such periods unless they are already approved or posted; and `card_import_batches_v` gains `source_posting_start_on`, which Transactions reads to say a period was handled outside SILO. Entries the ledger already wrote are **reversed, never deleted** (`ledger_entries` is append-only) by `silo_ledger_resync_posting_start(source, limit, before)`, a finance-gated paged RPC the Books & setup control loops until it returns 0 -- `posting_start_on` is deliberately NOT in `silo_ledger_on_source`'s change list, because that trigger's in-statement full-source resync would exceed the 8s `authenticated` timeout and roll the date back. That RPC reconciles **both directions**: a transaction is a candidate (`silo_ledger_resync_candidates`, not client-callable) exactly when the ledger's state disagrees with `silo_ledger_desired_lines`, so setting a date reverses and clearing or lowering one records again. Reversal-only was the first version's bug: clearing a date reported a finished save while those months stayed absent, since nothing else resyncs on this column. The guard also judges the batch's **contents**, not only `period_end` -- a cut-over inside a period (September 15 on a September 1-30 import) otherwise let approval freeze a September 10 line that `silo_ledger_start` keeps out of the ledger and posting would have sent -- and it asks `card_coding_effective_lines`, the same lines approval freezes, so an excluded row does not block. No edge function change. Verified by the "Card posting cut-over" check in `verify_v2_schema.sql`. The same migration adds the `qbo_card_posting_start_claim` trigger on `quickbooks_journal_postings` (a pre-cut-over month cannot take a posting claim even if it is already approved) and makes `card_import_batch_preview` report such a month unpostable.

**Scheduled report CSV email:** `migrations/20261013180000_report_email_schedules.sql` adds `report_email_schedules`, `report_email_subscriptions`, `report_email_runs`, the invoker view `report_email_schedules_v`, `resolve_report_email_recipients()` / `pause_all_report_email_schedules()` / `duplicate_report_email_schedule()` (all admin- or service-role-gated), and the private `report-email-exports` bucket for exports too large to attach. All three tables are company-scoped and admin-gated through `is_entity_admin()`; member self-subscribe is allowed only where the schedule sets `allow_member_subscribe`. It deliberately does **not** touch `chat_run_readonly_query` -- delivery pages through the existing 1,000-row cap with `p_offset` (the migration header records why the `p_limit` overload was removed, and the three `verify_v2_schema.sql` checks it would have turned red). Needs `report-email-deliver` deployed (`verify_jwt` ON -- both callers send a JWT) and the `REPORT_EMAIL_CRON_SECRET` GitHub secret plus edge `SUPABASE_JWT_SECRET`. Until it applies, the Reports library's Scheduled email tab says the feature is not enabled. Verified by the "Scheduled report CSV email" check in `verify_v2_schema.sql`. `migrations/20261014060000_report_email_external_recipients.sql` then adds a fourth recipient kind, `{"kind":"email","value":"someone@example.com"}`, so a schedule can also reach an address with no SILO account (an accountant, a wholesale buyer). It replaces `resolve_report_email_recipients()` and nothing else -- no table, column, policy or grant changes -- and the resolver skips an entry it cannot parse, with the browser refusing to save a malformed one. The same verify check fails if a later replacement drops that branch, because outside recipients would then be dropped silently rather than erroring. `migrations/20261202190000_report_email_retry_and_tag_index.sql` adds `report_email_schedules.consecutive_failures` and rebuilds `report_email_schedules_v` (it selects `s.*`, which a view stores expanded, so a replace cannot add the column): the runner claims a due row by advancing `next_run_at` BEFORE delivering, so a failed send used to forfeit its slot -- a whole month on a monthly schedule, with `last_error` landing in a column no surface read. A failure now re-arms `next_run_at` for up to three bounded retries, never later than the slot the cadence produced. The same migration adds the partial index `shopify_orders_co_tags_idx (company_entity_id, tags) where tags is not null`, because `where tags = '<tag>'` over a million orders is a sequential scan that exceeds the 8s `authenticated` allows -- the December 2026 delivery failure. Both are verified by the "Scheduled report CSV email" and "Order tag index" checks.

**Report location filter:** `migrations/20261014080000_report_location_filter.sql` adds the invoker view `silo_report_locations_v`, the per-company choices a report's location slicer offers. It has **no company filter of its own on purpose** -- RLS on `locations` and `sales_by_day` is the tenant boundary, which is why `security_invoker = true` is asserted by verify rather than left to a reviewer. It prefers the `locations` catalog (real names, and instant: 28 rows for Baseballism) and falls back to the distinct `location_tag` values in a company's sales only when it has no catalog rows at all -- measured on production 2026-10-14, three client companies are in exactly that state, and a DISTINCT over Baseballism's 1.19M sales rows costs 1.23s against 62ms for a single-store client. `migrations/20261014090000_report_location_parameter.sql` then declares `{{location}}` on **Sales by Location** and **Top Products** and regenerates both tie-outs in the same migration (a tie-out is guarded by an md5 of the report's `queries_run || parameters`, so editing a report without refreshing its check makes report-tieouts-nightly read NO DATA). The parameter is `text` with `options_source: 'location'`, not an `enum`: a SILO report is one global row read by every client while locations are per company, so the choices cannot live in the report. `options_source` is a UI hint only -- the value is still substituted by text's rules -- so the dropdown moves no security boundary. The default `'all'` makes the predicate the constant `'all' = 'all'`, which the planner folds away, and both reports were proved to return byte-identical rows at that default. `migrations/20261014180000_report_location_filter_speed.sql` then rewrites the view, same rows, because that fallback shape was unusable: the `not exists` ran per sales ROW, so the planner scanned all 1.19M of Baseballism's rows -- 16.3s measured under Blake's own RLS against the 8s cap on `authenticated` -- and every location slicer came up empty, with `canceling statement due to statement timeout` swallowed in the console. The fallback is now driven from `entities` (17 rows) through a `LATERAL` keyed on the company, so the catalog test is answered per company before any sales row is read: 15ms under RLS, 86ms as service role across every company, `except all` empty in both directions. Verified by the "Report location filter" check in `verify_v2_schema.sql`, which also asserts the view still contains that `LATERAL`.

**Card paydown matched to its bank payment:** `migrations/20261125020000_card_payment_match.sql` adds `card_payment_matches` (one card transaction and one bank transaction, company-scoped, finance-gated) plus `card_payment_match_candidates()`, `link_card_payment_match()` and `unlink_card_payment_match()`, all SECURITY INVOKER. A card feed and a bank feed both carry the same paydown and only one of them may reach the books -- approval refuses a card paying a card -- so the bank row is the one that posts and the card row has to stay out of the entry. Left categorized it posts the paydown a second time: a balanced entry that reduces the card liability twice and leaves the clearing account holding the other side. Linking excludes the card row with the bank payment named in `exclude_reason`, and writes the pair. **The bank row is read and never written**, which is the design decision that matters: the paying account normally runs ahead of the card review, so its row is often already coded, approved or posted, and anything that had to change it could not settle the common case at all. The RPCs are invoker so the card-row UPDATE is checked by the same RLS as any coding edit (an approved or posted import is refused, and an RLS-refused UPDATE changes zero rows rather than raising, so the row count is read back by name). `card_payment_match_integrity`, a BEFORE INSERT OR UPDATE trigger on the record, holds a DIRECT write to the same rules the RPC applies -- same company, amounts that offset to the cent, the payer a `source_type = 'bank'` account, a different account, and the card row actually excluded -- so the table is not a back door around the RPC. Nothing here names a company, an account or a provider. No edge function change. Verified by the "Card paydown match" check in `verify_v2_schema.sql`; regressions in `scripts/tests/card-payment-match-database.test.mjs`.

**A matched paydown settles both sides:** `migrations/20261125060000_card_payment_match_both_sides.sql` adds `card_payment_posting_treatment()` and `card_payment_match_proposals()`, and redefines the candidates query, the record's integrity trigger, `link_card_payment_match()` and `unlink_card_payment_match()`. Two things were left to the person and neither was a judgement. (1) The PAYING row stayed uncategorized, although the account it must hit is the liability account of the source being paid, which `card_sources` already names: confirming a match now codes it, with the treatment taken from the QuickBooks account TYPE (`Credit Card`/`Accounts Payable` → `card_payment`, `Other Current Asset`/`Other Current Liability`/`Bank` → `transfer`, anything else → left alone, because approval would refuse a guess). The prior coding is snapshotted in `card_payment_matches.payer_prior`, so undoing the match puts it back — and only while the row still carries exactly what the match wrote, since coding somebody did themselves is the newer decision. A paying row in an approved or posted import is left untouched: it is in the books already, and the RLS-refused UPDATE is read by row count, not treated as an error. (2) Finding a match meant opening every row; `card_payment_match_proposals(uuid[], integer)` answers for a whole screen in one call, naming the single candidate or returning the count when there is more than one. The two sides are now told apart by the ACCOUNT TYPE behind each source (a payer's credit account is of type `Bank`), not by `source_type = 'bank'`, so a line of credit or a payable card needs no special case. Verified by the extended "Card paydown match" check in `verify_v2_schema.sql`; regressions in `scripts/tests/card-payment-match-database.test.mjs` and `scripts/tests/card-payment-match-ui.test.mjs`.

**The undo restores the person's state, not the match's:** `migrations/20261125070000_card_payment_match_relink.sql` redefines `link_card_payment_match()` and `unlink_card_payment_match()` only. A link for a pair that is already matched now returns `already_matched` and writes nothing — otherwise a lost response plus a second press would snapshot the paying row AS THE MATCH LEFT IT, and the undo would restore that — and re-pointing a match at a different payment is refused until the first is undone, since undoing it is the only thing that puts its paying row back. The undo also restores `coding_conflict`, and restores at all only while the paying row's `updated_at` still equals the `payer_coded_at` the match stamped: an account and treatment comparison cannot tell the match's own work from a person saving the same values again. Verified by the "Card paydown match" check; regressions in the same two test files (mutations `relink-resnapshots`, `restore-unstamped`).

**Either side can confirm the match:** `migrations/20261125080000_card_payment_match_either_side.sql` adds `card_payment_settlement_candidates()` (a bank row → the paydowns it could settle) and `card_payment_match_offers(uuid[], integer)`, which answers for a whole screen whichever side the screen is: `side` says which row was asked about and the `other_*` columns describe its counterpart. The reverse lookup is not the forward one with its arguments swapped — from the bank side the row the confirm must CHANGE is the other one, so only a paydown whose import is still `draft` or `categorized` is a candidate; from the card side the paying row is read and never written, so its import may be anything. A new name rather than widening `card_payment_match_proposals`, whose columns a `create or replace` cannot change and whose drop would make `20261125060000` fail the next time `apply_all_post_merge.sql` ran it in order. Also adds `card_transactions (company_entity_id, txn_date)`, since both directions walk a date window and the reverse one is asked for a whole bank screen at once. Verified by the "Card paydown match" check; regressions in the same two test files (mutation `settle-frozen-import`).

**A paydown is matched to the payment that NAMES it:** `migrations/20261125090000_card_payment_match_names.sql` replaces the two candidate queries and the offers call with `card_payment_match_options()`, `card_payment_settlement_options()` and `card_payment_offers()`, all carrying a `name_signal`. Amount and date alone were offering a 15,000.00 card paydown against a bank line paid to a different creditor, with a one-click Confirm on both. What counts as a name is built from the company's OWN accounts — every word in a source's display name, QuickBooks account name, vendor, Plaid account and institution name, and its mask — and a word is a name only where it belongs to exactly ONE source, which is what lets it tell them apart (`card_payment_source_names()`). So FLEX names the Flex account, 2008 names Spark Cash Plus, while CAPITAL (two cards) and the company's own vendor name (three accounts) say nothing; words under four characters and words that are generic in banking are dropped. A candidate is `named`, `unknown` (names none of them — still offered, because most CSV sources have no distinctive word anywhere) or `other_source` (names a DIFFERENT account — never offered, still listed in the picker, because a name is evidence about which row to offer, never a rule about which pairing is legal; the record's integrity trigger is untouched). `card_payment_offers()` also marks a counterpart that could settle more than one row as `contested` — the question is asked of the COUNTERPART, not of the rows in the call, because a screen holds one account and counting the claims in front of it would miss a paydown on another card's screen: it stays listed and is a one-click for none of them, where before the second press was refused after the fact. New names and the old functions dropped, because these gain columns and a `create or replace` cannot — dropping is what stays safe under `apply_all_post_merge.sql`, which re-runs every file in order. Verified by the "Card paydown match" check; regressions in `scripts/tests/card-payment-match-database.test.mjs` (mutations `names-ignored`, `names-shared`, `contest-ignored`) and `scripts/tests/card-payment-match-ui.test.mjs`.

**Imported-history read policy, once per query:** `migrations/20261125160000_history_read_policy_once_per_query.sql` rewrites `history_finance_read` on `qbo_history_imports` and `qbo_history_lines` with each gate call in a scalar sub-select, so it runs once per query instead of once per row. Same predicate, same readers; a read of the whole books as a signed-in finance user was 11.9s before it.

**QuickBooks sent-entries check, fast:** `migrations/20261127200000_quickbooks_sent_entries_check_fast.sql` replaces `quickbooks_sent_entries_check_v` with the same columns, rows and rules, reading the company's chart once and computing each step once. The first version took 16 s on production against the 8 s limit of a signed-in user, so the sync page got no answer and showed no agree / Differs by.

**SILO against QuickBooks, account by account:** `migrations/20261127213000_quickbooks_balance_check.sql` adds `quickbooks_ledger_mirror_balances` (QuickBooks' own Profit and Loss and Trial Balance figures per month and account, written only by the service-role function `quickbooks_ledger_mirror_balances_store`, and only for the read that still holds the month's `read_token`, which `quickbooks_ledger_mirror_read_store` (the line store plus a token, one transaction) hands out, so overlapping reads cannot cross, read by the company's finance users), four columns on `quickbooks_ledger_mirror_periods` (`balances_read_at`, `balances_hash`, `balances_error`, `read_token`), and the `security_invoker` views `quickbooks_balance_check_v` (per account: SILO's movement, QuickBooks' movement, `match` / `differs` / `not_compared`) and `quickbooks_balance_check_months_v` (one row a month for the sync page). `quickbooks_ledger_mirror_due` gains one reason: a read month with no balances and no recorded failure. Balances count only for the ledger lines they were read beside (`balances_hash = content_hash`). Nothing writes to QuickBooks. Applies on merge.

**QuickBooks settle and Mirror now:** `migrations/20261125235000_quickbooks_settle_and_mirror_now.sql` (1) patches `quickbooks_ledger_mirror_store` in place so its one UPDATE without a WHERE says `where true` (production's safeupdate refused it, so the first read-back stored no month) and clears that error from the months it failed so they are due at once; (2) adds `quickbooks_ledger_mirror_my_due(since, months_back)` (signed-in finance user, own active company only; the next month not attempted since `since`), which the `quickbooks-ledger-mirror-scheduled` function calls with the caller's own token for the sync page's **Mirror now**; (3) adds `quickbooks_sent_entries_check_v` (`security_invoker`; one row per entry SILO posted: `unread` / `as_sent` / `changed` / `settled`), the table `quickbooks_entry_settlements` (finance read, no client write) and `quickbooks_accept_quickbooks_version(posting_id, expected_state)` (finance; records the exact QuickBooks state accepted, so a later change in QuickBooks flags the entry again). Nothing writes to QuickBooks. Rollback: drop the function, view, table and `my_due`; the `where true` patch needs no rollback.

**SILO's books read QuickBooks back each night:** `migrations/20261125150000_quickbooks_ledger_mirror.sql` adds `quickbooks_ledger_mirror_periods` and `quickbooks_ledger_mirror_lines` (a replaceable mirror of QuickBooks' general ledger, one calendar month per company and connection; finance read, no client write), `quickbooks_ledger_mirror_store(company, connection, period_start, read_through, report, account_types)` (service role only; replaces a month only when the report ties out and balances, otherwise keeps the last accepted read and records why), `quickbooks_ledger_mirror_failed(...)` (records a read that never reached the store), `quickbooks_ledger_mirror_due(months_back, limit)` (which months to read next), and the view `silo_books_ledger_v` (`security_invoker`): a read month from the mirror, every other day from `accounting_ledger_v`, each line carrying `source` = `silo` / `quickbooks_edited` / `quickbooks` / `history`. Fed by the `quickbooks-ledger-mirror-scheduled` edge function from `quickbooks-ledger-mirror.yml` (nightly, GitHub OIDC, read only toward QuickBooks). No data is changed by the migration itself. Rollback: drop the view, the three functions and the two tables.

**The continuous ledger counts each imported day once:** `migrations/20261125140000_ledger_history_one_import_per_day.sql` replaces `accounting_ledger_v` (same columns, same grants) and regenerates the "No imported history is hidden by the cut-over" tie-out. `qbo_history_imports` / `qbo_history_lines` are immutable, so importing a period again leaves both copies, and the view summed them: with nine overlapping imports one company's 2026 history read at four times its size (224,795 lines for 97,517 real ones). Now, among the imports of the same company AND the same QuickBooks connection whose `period_start..period_end` covers a line's date, only the newest (`created_at`, then `id`) supplies that day; an older, wider import still supplies days no newer one reaches, and another connection (another QuickBooks company file) never replaces this one. Nothing is deleted. No data change, no deploy. Rollback: re-run the view and the last tie-out from `20261113200000`.

**Saved rules run without a page, and an entry made by hand can be marked:** `migrations/20261125130000_rules_auto_apply_and_entered_by_hand.sql` adds `card_coding_infer_treatment()` (the page's `inferTreatment()` in SQL, parity-tested), `apply_saved_card_coding_rules(limit)` (service-role only; the page's `applyRules()` for the scheduler, writing through `apply_card_coding`, and only for rows with `updated_by is null` on accounts with `auto_prepare_coding`), the table `quickbooks_entered_by_hand` (RLS on, finance read, no write policy), `set_entry_entered_in_quickbooks(kind, id, marked)` (finance only) and the claim guard `qbo_entered_by_hand_claim` on `quickbooks_journal_postings`, which refuses to send a marked entry (`P0PS3`). A mark is bound to the content it was made on (`snapshot`: a journal entry's approval hash, or `card_import_content_fingerprint()` for a month); once the entry changes the mark stops counting until a person marks it again. The page reads marks through `quickbooks_entered_by_hand_list()`. The mark and a claim for the same entry take one advisory lock (`quickbooks_entry_lock`), so one always sees the other. Additive: no existing function is replaced. Verified by the "Saved rules auto-apply and entered by hand" check; regressions in `scripts/tests/card-rules-auto-apply-database.test.mjs`. Rollback: `drop trigger qbo_entered_by_hand_claim on quickbooks_journal_postings;` then drop the four functions and the table.

**View as rep:** `migrations/20261125030000_affiliate_view_as_rep.sql` lets staff open one affiliate's portal read-only. `affiliate_access_tokens.purpose` gains `'preview'`, and `affiliate_issue_preview_token(p_affiliate_id, p_token_hash)` (SECURITY DEFINER, authenticated only) stores the sha-256 of a browser-made token as a one-hour preview link for a signed-up (`active`/`paused`, terms accepted) affiliate of the active company, for a manager of that affiliate's program. The four portal READS (`affiliate_portal_content`, `_feed`, `_orders`, `_seeds`) are rewritten from their live definitions to accept `purpose in ('portal', 'preview')`; every portal WRITE, the brand list, link switching and renewal still demand `'portal'`, so a preview link is read-only by construction. The rep's own links are never touched. Edge function: `affiliate-portal` refuses every non-read action for a preview before it reaches the database (deploy it; until then preview links are refused everywhere, which fails closed). Verified by the "Affiliate view as rep" check in `verify_v2_schema.sql`; regressions in `scripts/tests/affiliate-view-as-rep-database.test.mjs`.

**Customer find decisions:** `migrations/20261125210000_affiliate_customer_review.sql` adds `affiliate_customer_social.review` (`shortlisted` / `not_fit` / `suppressed`, NULL = to review) with `reviewed_at`/`reviewed_by`, and `affiliate_customer_social_review(p_keys text[], p_review text)` (SECURITY DEFINER, `can_manage_affiliate_programs()`, active company only; NULL restores Not a fit only). It backfills finds already added to a program (Shortlisted) and finds on the do-not-contact list by email (Archive). The scan never writes these columns. Your customers > Find creators shows the undecided on Likely / Check / Under the bar, and the rest on Shortlisted and Archive (with Not them, `status = 'rejected'`).

**Content offers and post numbers:** `migrations/20261125230000_affiliate_content_offers_stats.sql` adds offer columns (`offer_cents`, `offer_currency`, `offer_state` open/accepted/declined/withdrawn, `offered_at`, `offered_by`, `offer_answered_at`) and post numbers (`view_count`, `like_count`, `comment_count`, `duration_seconds`, `thumbnail_url` on `i.ytimg.com` only, `stats_source`, `stats_at`; NULL = not measured) to `affiliate_content_submissions`. `affiliate_content_offer(p_id, p_cents)` (Studio manager AND `can_approve_affiliate_commissions()`, active company; NULL withdraws) names a price for one post; `affiliate_portal_content_answer(p_token_hash, p_id, p_accept, p_offer_cents)` (service role, the affiliate's own `portal` link; refused if the price shown is no longer the offer) accepts it, writing the price once to `affiliate_commission_ledger` as a `manual_adjustment` and marking the post `used`, or declines it. Any decision on the post after the offer voids it. Numbers are written only by `affiliate-research` (`content_stats`, YouTube Data API).

**Customer-find guards:** `migrations/20261125233000_affiliate_customer_tables_guards.sql` runs `attach_affiliate_same_company_twins()` so `affiliate_customer_scans` and `affiliate_customer_social` get same-company twins, and revokes client EXECUTE on the trigger functions `affiliate_payout_account_mirror()` and `affiliate_person_email_follows()`. The two customer tables are company-level (program_id is history only), so `attach_affiliate_program_scope_triggers()` now skips them by name and they carry no program-scope trigger: one would refuse a scoped manager's company-wide "Not them". Verify #357 reads them as company-level and fails if a scope trigger is ever put on them. Clears drift-check rows #212, #352 and #357.

**Affiliate Studio spend:** `migrations/20261125040000_affiliate_studio_spend.sql` makes everything Affiliate Studio does ONE bill line (credit feature `affiliate_research`: Find creators among customers and Discovery outward, searches and AI together, never split). `affiliate_studio_spend_settings` (RLS: members of the company read; no client writes) holds each company's nightly Find switch (off by default), customers per night (300), spend per night ($3) and an optional monthly cap, in customer micro-USD; `affiliate_studio_set_spend(p_nightly, p_night_customers, p_night_usd, p_month_usd)` is the only write, owner/admin of the active company only. `affiliate_studio_spend_summary()` (authenticated) is what Billing shows: this month's Studio usage in customer dollars (charged where enforced, priced where in shadow), the limits, the last nightly run -- never provider cost, rates or the multiplier. `affiliate_studio_spend(p_company, p_scan)` is the same figure plus one scan's own spend, service role only, for the edge function's limit checks. The `affiliate-research` function meters its Google searches through the credit RPCs as model `dataforseo-serp` (usage `web_search`): price it with an `ai_provider_rates` row (`web_search_micros_per_request`) at rollout -- until then searches are recorded unpriced and charged nothing. Nightly job: `.github/workflows/affiliate-nightly-find.yml` → `scripts/affiliate-nightly-find.mjs`. Verified by the "Affiliate Studio spend" check in `verify_v2_schema.sql`; regressions in `scripts/tests/affiliate-studio-spend-database.test.mjs`. **Nightly Discovery** (`migrations/20261125100000_affiliate_studio_nightly_discovery.sql`): its own switch and limits beside nightly Find (`discovery_nightly_enabled`, `discovery_night_creators` default 10, `discovery_night_max_micros` default $1), off by default; `affiliate_discovery_runs.nightly` marks the runs the schedule started; `affiliate_studio_spend(p_company, p_scan)` now also counts a still-running run's recorded usage toward its own figure; `affiliate_studio_set_spend` takes the Discovery settings (null = keep). The monthly cap still covers everything.

**Posted transaction reclass:** `migrations/20261013180000_card_transaction_reclass.sql` adds `card_transaction_reclasses` (client read-only, company-scoped) and `card_transaction_reclasses_v`, plus `stage_card_transaction_reclass()` (finance-gated): a transaction in a POSTED card/bank period is moved to another category by a two-line DRAFT journal adjustment (`accounting_source = 'card_reclass'`) that goes through the existing composer review and `quickbooks-post-journal`. The posted entry and the transaction row never change. Two BEFORE triggers guard it: approval refuses a reclass adjustment whose lines, connection or date no longer match its record (or whose period is no longer posted), a reclass cannot be unposted under a later one, and a period with an active reclass cannot be reopened for recoding. Not a SILO ledger entry (Books counts the posted journal). No edge function change. Verified by the "Posted transaction reclass" check in `verify_v2_schema.sql`; runbook [docs/ops/transaction-reclass.md](../docs/ops/transaction-reclass.md).

**Reclass every posted bank treatment:** `migrations/20261014020000_card_reclass_all_bank_treatments.sql` replaces `stage_card_transaction_reclass()` and `card_transaction_reclass_from()` in place. Any posted bank row can be reclassified, not only purchases and refunds; the target is held to the account rule its treatment already has in approval and the SILO ledger (transfer/payroll/Shopify settlement → Other Current Asset or Liability; card payment → Credit Card or Accounts Payable). No table, policy or trigger change. The "Posted transaction reclass" verify check reports STALE until it is applied.

**Early-access interest queue:** `migrations/20261003221720_onboarding_interest_queue.sql` adds platform-admin-only contact requests from the standalone `/demo.html` page and service-only intake counters (two global plus one per address, reset in place, nothing ever removed). Authenticated clients may update only status; ordinary company administrators and anonymous clients cannot read the queue. No account, company, invite, billing or email side effect. Deploy `onboarding-interest` separately with JWT verification disabled, after the migration. Verified by the two "Early-access intake" checks in `verify_v2_schema.sql`; runbook [docs/ops/early-access-queue.md](../docs/ops/early-access-queue.md).

**Early-access auto-invite:** `migrations/20261019000000_onboarding_interest_auto_invite.sql` adds `onboarding_interest_queue.auto_invited_at` and two service-role-only functions (`claim_auto_invite`, `finish_auto_invite`) that let the `onboarding-interest-invite` edge function mint and record a founding invite for a new lead, bounded by a daily cap (default 100). Inert until the edge function secret `ONBOARDING_AUTO_INVITE=true` is set.

**Product Studio SKU spread:** `migrations/20260927074820_product_studio_variant_spread.sql` adds store-mapped product search, per-SKU restock evidence and atomic multi-line PO handoffs. Existing single-SKU briefs remain supported. Apply after the original preview migration; no menu promotion or edge deploy.

**Product workflow preview:** `migrations/20260926082115_product_workflow_preview.sql`
adds saved, company-scoped briefs and RPC-only reviewed handoffs into existing
PO/launch records. It also supplies the bounded 90-day restock evidence RPC.
Direct-link page: `/v3/product-workflow.html`; no menu promotion. Apply after
existing concept, PO, launch-brief and company-timezone migrations. No production
apply was performed by this PR. See [preview runbook](../docs/ops/product-workflow-preview.md).

**Plaid bank feeds:** `migrations/20260912052930_plaid_bank_feed.sql` follows the Finance V1 posting controls. It adds encrypted service-only Plaid credentials, account mapping, account-scoped atomic sync, provider lifecycle exceptions, CSV authority enforcement and finance audit events. It does not connect an institution or post a journal. Deploy `plaid-finance` and the updated `card-categorize` separately; see [the rollout and recovery runbook](../docs/ops/plaid-bank-feed-v1.md). Scheduled ingestion remains off until explicitly enabled.

Run in order:

1. **`migrations/20260521110000_po_builder_module.sql`** — required first  
   `factories`, `po_headers`, `po_lines`, `v_po_header_summary`, `generate_next_po_name()`, `po_builder_can_write()`

2. **`migrations/20260521120000_po_costing_module.sql`** — landed cost  
   `po_costing`, `po_costing_lines`, `v_po_costing_summary`, `v_po_sku_prior_cost`, `po_costing_can_write()`

3. **`migrations/20260521130000_profiles_self_service.sql`** — `/v2/profile.html`  
   RLS so users can read/update their own `profiles` row; adds `default_page` column

4. **`migrations/20260602140000_launch_workbench_crud_rls.sql`** — Launch Workbench  
   RLS on all launch tables (`launch_calendar`, `launch_tasks`, `launch_comments`, etc.)

5. **`migrations/20260602150000_launch_images_storage_bucket.sql`** — image uploads  
   Creates `launch-images` Supabase storage bucket

6. **`migrations/20260603120000_launch_comments_author.sql`** — comment attribution  
   Adds `user_id` column to `launch_comments`, backfills from `created_by`

7. **`migrations/20260603130000_launch_comments_author_denorm.sql`** — denormalized author  
   Adds `author_name` + `author_email` to `launch_comments` so display works without a join

8. **`migrations/20260603140000_launch_tasks_assignee.sql`** — task assignment  
   Adds `assigned_to_user_id` (FK to auth.users) and `assigned_to_name` (denormalized) to `launch_tasks`

9. **`migrations/20260609000000_payment_requests_legacy_import.sql`** — legacy payment request import  
   Adds `legacy_source`, `legacy_url`, `legacy_external_id`, `imported_at` to `payment_requests` plus a dedupe index

10. **`migrations/20260616010000_company_entity_backfill.sql`** — multi-tenant backfill  
    Adds `company_entity_id uuid` to 40+ operational tables, backfills Baseballism entity id, creates `entities` and `entity_memberships` tables

11. **`migrations/20260616020000_rls_active_company_isolation.sql`** — active-company RLS  
    Adds `profiles.active_company_id`, `active_company_id()` function, `set_active_company()` RPC, and `*_active_*` RLS policies on all company-scoped tables. **Required for multi-tenant isolation.**

12. **`migrations/20260616030000_views_security_invoker.sql`** — view RLS propagation  
    Sets `security_invoker = true` on all 30+ views so RLS policies on base tables apply when data is accessed through a view. **Run after migration #11.**

13. **`migrations/20260616060000_stamp_company_entity_id_on_insert.sql`** — insert company stamp  
    `BEFORE INSERT` trigger on all `company_entity_id` tables (except `inventory_on_hand` / `sales_by_day`) stamps `active_company_id()` when the client omits the column. Pair with `withCompany()` in `pages/config.js` for UI writes.

14. **`migrations/20260624000000_sales_verification_company_scope.sql`** — sales verification multi-tenant  
    Backfills `sales_by_day.company_entity_id`, rewrites `refresh_sales_verification_store_comp_summary()` per company, fixes summary PK to `(company_entity_id, location_tag)`, and adds `sales_by_day` RLS via `active_company_id()`.

15. **`migrations/20260713180000_approve_access_request_entity_membership.sql`** — fix employee onboarding  
    `approve_access_request()` was creating the `profiles` row for a newly approved employee but never an `entity_memberships` row, so `resolveCompany()` found no company at login, `active_company_id` was never set, and every company-scoped RLS policy returned zero rows regardless of department/role. Now upserts `entity_memberships` from the request's `company_entity_id` (falling back to Baseballism), mapping `profiles.role` → `entity_memberships.role` (`owner`→`owner_admin`, `admin`→`admin`, `user`→`member`).

16. **`migrations/20260713190000_harden_active_company_function_grants.sql`** — revoke anon execute  
    Revokes `anon`/`PUBLIC` execute on `active_company_id()`, `set_active_company()`, `po_*_can_write()`, and the Shopify company-meta helpers; grants stay on `authenticated`. Follow-up to #20260625140000.

17. **`migrations/20260713200000_performance_reviews_phase1.sql`** — performance reviews (Phase 1)  
    Adds `executive` to `app_role` (also passes `is_admin()` now), `is_exec_or_owner()` / `reviews_can_manage()` helpers, and 8 tables: `employees` (roster, auto-links `profiles` by email), `review_templates` + `review_template_questions` (exec-only writes), `reviews`, `review_answers`, `review_private_notes` (author-only, not even exec), `employee_goals`, `review_access_tokens` (RLS deny-all — edge-function/service-role only). Manager-scoped RLS: managers see only rows where they're `employees.manager_user_id`; exec/owner see all; linked employees see their own non-draft reviews.

18. **`migrations/20260714170000_reviews_employee_template_read.sql`** — my-review page read access  
    Lets a SILO-authenticated employee read the template title and question labels for templates used by one of their own non-draft reviews (previously manager-only), so `/v2/my-review.html` can render. Template contents never leak ahead of a sent review.

19. **`migrations/20260804000000_reviews_can_manage_self_service.sql`** — roster/reviews open to any manager, not just admins  
    `reviews_can_manage()` required owner/executive/admin role on top of every write policy's own `manager_user_id = auth.uid() OR is_exec_or_owner()` scoping, so a non-admin manager (a retail store manager, say) couldn't roster or review their own direct reports at all. Redefined to true-for-any-active-user; per-row scoping is unchanged (Blake stays company-wide super-admin via `is_exec_or_owner()`, template building stays exec-only).

20. **`migrations/20260804010000_employee_managers_multi_manager.sql`** — an employee can now have more than one manager  
    `employees.manager_user_id` was a single required column, so the same person could never be rostered under two managers at once (e.g. dual reporting to both Loomis and Brett) — the company-wide unique email index blocked adding them a second time. New `employee_managers` many-to-many join table (backfilled from the existing single column) is now the source of truth for who manages whom; RLS on `employees`/`employee_goals` moves from the column to an `is_employee_manager()` check, and `reviews_active_insert` is tightened to actually verify the inserting manager is linked to the employee (previously trusted the client with no relationship check at all). `employees.manager_user_id` is kept but is informational-only now (original creator, not authorization). `v2/reviews.html` gained a Managers list (add/remove co-managers) in the edit-employee dialog and an exec-only "assign to manager" picker when starting a review for a shared employee.  
    `is_employee_manager()` is `SECURITY DEFINER` specifically to avoid RLS self-reference: a raw `EXISTS` subquery against `employee_managers` embedded inside `employee_managers`' own policy (or `employees`'/`employee_goals`'/`reviews`' policies, which need the same check) re-triggers `employee_managers`' RLS on every access — genuine infinite recursion, caught live (`infinite recursion detected in policy for relation "employee_managers"`) and fixed same-day before this migration reached `main`. The function bypasses RLS on its internal query the same way `active_company_id()`/`is_exec_or_owner()` already do.

21. **`migrations/20260804020000_employee_managers_creator_link_visibility.sql`** — self-service employee creation was fully broken for non-exec users  
    Two compounding bugs, both live in prod since the previous migration and caught while building the "add a co-manager at creation" UX: (1) `v2/reviews.html`'s employee insert chained `.select()`, which requires `INSERT ... RETURNING` to pass `employees_active_select` on the just-inserted row — but a brand-new employee has no `employee_managers` link yet, so a non-exec creator was denied visibility of their own row and the whole insert threw `violates row-level security policy`. Fixed by generating the employee id client-side (`crypto.randomUUID()`, same pattern as mail intake) and dropping `.select()` entirely — same fix applied to CSV import. (2) Even without `.select()`, the very next statement — self-linking as manager — also failed: `employee_managers_active_insert`'s "creator self-link" branch did a raw `EXISTS` against `employees`, itself gated by `employees_active_select`, which can't see an unlinked brand-new employee either — the exact same class of bug `is_employee_manager()` fixed, one level deeper. New `is_employee_creator()` (same `SECURITY DEFINER` bypass pattern) replaces that raw subquery. Verified end-to-end under real RLS impersonation: a non-exec user creating an employee, self-linking, adding a second manager, and both managers seeing the employee back, all pass cleanly now.

22. **`migrations/20260804170000_payment_requests_insert_requires_active_company.sql`** — no more ghost payment requests from not-yet-activated accounts  
    `payment_requests_insert_own` had no company check while the files-table insert policy does, so a user in the signup→activation window (no membership yet → `active_company_id()` NULL) could insert the parent request — stamped NULL company, invisible to everyone — then fail on the attachments with a cryptic RLS error, minting another ghost per retry. Caught live with the first real member-tier user (6 ghosts cleaned up). Insert now requires `company_entity_id = active_company_id()` (no-op for activated users — the stamp trigger fills it), and `v2/purchase_request.html` shows a plain "account not activated yet" message with submit disabled instead of letting the user reach the RLS error.

23. **`migrations/20260804200000_admin_update_profile_executive_role.sql`** — the backend can now actually grant the `executive` role  
    `admin_update_profile()`'s role mapping only knew owner/admin; every other value the Edit dialog offers (executive, member, viewer, and the never-real superadmin) was silently coerced to profile `user` and the membership sync then set the person's `entity_memberships` row to `member` — so "promote to executive" both failed AND stripped their admin membership (profile-name visibility, PO writes, etc.). Full vocabulary now mapped explicitly — `executive` → profile `executive` + membership `admin`; `member`/`viewer` → profile `user` + the matching membership tier — with unknown values raising instead of coercing. `superadmin` removed from the backend dropdown.

24. **`migrations/20260805030000_ar_sync_status_v_restore_definer_read.sql`** — AR sync freshness banner was silently returning nothing for every real user  
    `ar_sync_status_v` reads `job_sync_state`, which is intentionally locked down (RLS enabled, zero policies — service-role/bypassrls only). The view is meant to be the one safe read surface into it, which only works with `security_invoker = false` (view runs as its owner `postgres`, which has `BYPASSRLS`) — but the view had `security_invoker = true` set (no tracked migration ever created it; this predates migration history), so it ran as the *calling* role instead and hit the deny-all RLS, returning zero rows with no error for every non-bypassrls caller. Confirmed live via `set local role authenticated`. Broke the freshness banner on `pages/baseballismwholesale.html` and the new Ops status panel on `v2/backend.html` identically. Fix: `security_invoker` back to `false` — `job_sync_state` itself is untouched and stays exactly as locked down as documented.

25. **`migrations/20260805040000_default_page_bootstrap_profile.sql`** — one-time data backfill, paired with the `pages/login.html` fix below  
    Bootstraps every existing profile's `default_page` to `/v2/profile.html`. Until the `login.html` fix, this column was write-only (saved by `/v2/profile.html`, never read at login), so any existing value — a few users had already set one — had no real effect. This gives everyone a neutral, working landing page immediately; each person can still change it themselves from Profile → Default page.

`pages/login.html` — `getRouteFromProfile()` now actually reads and honors `profiles.default_page` (validated through the same same-origin-path guard as the `?next=` deep-link param) before falling back to the role/department routing, which previously sent every department to `/v2/finance.html` regardless.

26. **`migrations/20260805050000_profile_avatars.sql`** — real profile photos, replacing the bold-initials block everywhere it appears  
    Adds `profiles.avatar_url` and a public `avatars` storage bucket (path `avatars/{auth.uid()}/avatar.{ext}`, RLS-scoped so each user can only write their own folder; public read since other people need to see the photo too — Request Manager, Tasks, the sidebar). `payment_requests_v` gained `assigned_to_avatar_url` (new column appended at the end, `security_invoker` explicitly re-set to `true` after the `CREATE OR REPLACE VIEW` — same lesson as #24). Shared render/upload logic lives in `v2/avatar.js` (`.bcn-avatar` component in `beacon.css`) so any page can drop in a real photo with initials-fallback in one call: `SiloAvatar.html({name, email, avatarUrl}, size)`. Wired into `/v2/profile.html` (upload UI), the sidebar (`silo-chrome.js`, resolved the same session-cache-then-resolve way as nav department), `/v2/request_manager.html`, and `/v2/tasks.html`. A follow-up fix (`v2/avatar.js`) converts iPhone HEIC photos to JPEG client-side before upload, since HEIC uploads fine but doesn't render outside Safari.

27. **`migrations/20260805060000_mail_items_v_avatars.sql`** — extends the avatar rollout to Mailroom, Launch comments, and Reviews' Managers column  
    `mail_items_v` gained `assigned_to_avatar_url`/`submitted_by_avatar_url`/`processed_by_avatar_url` (same appended-column + explicit `security_invoker=true` pattern as `payment_requests_v`). Launch comments (`v2/launch-calendar.html`) and the Reviews roster's Managers column (`v2/reviews.html`) needed no view change — both already maintain a client-side `profiles` lookup map (`profileById` / `employee_managers` embed), so just added `avatar_url` to those selects and swapped their own bespoke initials-block markup for `SiloAvatar.html(...)`. Reviews' employee rows (not managers) were deliberately left alone — associates in `employees` don't always have a linked `profiles` row (`profile_id` can be null; no SILO login), so there's often no avatar to show there anyway.

28. **`migrations/20260805070000_sales_comp_as_of_rpc.sql`** — pick-a-date comparisons on Sales Performance Overview  
    `sales_verification_store_comp_summary` is a single snapshot row per store, truncated and rebuilt nightly by `refresh_sales_verification_store_comp_summary()` — there's no history to browse, only ever "as of yesterday." New function `sales_comp_as_of(p_as_of_date date)` mirrors that refresh function's exact Day/MTD/YTD-vs-prior-year math (same literal `interval '1 year'` alignment, same `sales_by_day_verification_v` source so the shopify_api-over-better_reports dedup stays consistent) but computed live for whatever date the caller passes, scoped to one company instead of looping every company. Deliberately not `security definer` — `sales_by_day` already has proper `company_entity_id = active_company_id()` RLS, so a plain function inherits it; the explicit filter in the function body is for index use, not because RLS needs the help. Verified against the live snapshot for `2026-08-04` (exact dollar match, 27/27 locations) before wiring into `v2/bi-sales-overview.html`.

29. **`migrations/20260805080000_sales_comp_as_of_perf_fix.sql`** — the above timed out in production  
    `EXPLAIN ANALYZE` showed 6.3s / 1.29M buffer hits for one date. Two causes: `base` was referenced by six downstream CTEs, and a plain (non-materialized) CTE gets inlined and re-evaluated per reference in modern Postgres — so the expensive shopify_api-over-better_reports anti-join ran six times, not once — and `base` had no date lower bound (removed in the prior migration specifically so a defunct pop-up location, `bld_houston`, still showed as a zero row for historical dates), so each of those six scans covered the full multi-year sales history. Fix: `with base as materialized (...)` so it's computed exactly once, bounded to `as_of_date - ~2 years` (covers day/mtd/ytd for the current and full prior year with a buffer), and the six separate `GROUP BY` CTEs collapsed into one pass using `FILTER`. Down to 2.1s / 198K buffer hits — same exact dollar-match verified again after the rewrite. Trade-off accepted: a location with zero activity in that ~2 year window won't appear for a custom date picked from before it — `sales_by_day` is SKU-grain, not pre-aggregated by day, so a live per-request query over any wider window is inherently expensive; a proper fix would add a nightly-refreshed daily (not SKU-grain) rollup the way `sales_verification_store_comp_summary` already does for "as of yesterday" — noted as a follow-up if 2s ever proves not fast enough in practice.

30. **`migrations/20260810120000_org_calendar.sql`** — Organization Calendar V1 (`/v2/calendar.html`)  
    Hybrid date layer: a `calendar_events` table for manual company events (meetings, holidays, deadlines, milestones — visibility `company`/`finance`/`private`, standard stamp triggers) plus `calendar_events_v`, a `security_invoker` UNION ALL view projecting system dates into one event contract: launches + campaign sends (`launch_calendar`/`launch_channel_items`), open task due dates (`launch_tasks`), active-PO ship/arrival (`po_headers`), open AP due dates (`payment_requests`), paydays (`payroll_import_batches`), claimed live slots (`live_sessions`, UTC → Pacific), open mail deadlines (`mail_items`). Because the view is invoker-rights, each branch inherits its source table's RLS — restricted sources (POs, AP, payroll) stay restricted with no calendar-specific ACL. Clients must range-bound on `start_on`. Full audit + architecture rationale: `docs/ops/org-calendar.md`.

## App workflow after SQL succeeds

1. **PO builder** (`/v2/po-builder.html`) — create header + lines (needs at least one factory)
2. **PO costing** (`/v2/po-costing.html`) — FOB → mark shipped → freight → landed unit
3. **Profile** (`/v2/profile.html`) — name and default landing page
4. **Launch calendar** (`/v2/launch-calendar.html`) — marketing launch planning and comments

## Legacy payment request import

After migration **#9** is applied, use **GitHub Actions** (no local Node required):

**Unpaid AP backlog (CSV-controlled cutover):**

1. Curate the set and export a CSV. **The AP Manager page (`/accountspayable.html`) that produced these exports was retired 2026-08-16** — this step is historical. The importer still auto-detects the AP Workbench export format, so an already-exported CSV works as-is; the raw Jotform-sheet format works too.
2. Upload the CSV to `data/imports/` via GitHub (see `data/imports/README.md`)
3. GitHub → **Actions** → **Legacy Payment Requests Import** → **Run workflow**: `dry_run` = **true**, `file_path` = your upload, `unpaid_only` = **true** (safety net even if the export already excluded paid)
4. Check the job log: `Unpaid-only: kept N of M rows`, per-row `would insert` lines, `failed: 0`
5. Re-run with `dry_run` = **false** to import, then retire the old AP sheet flow

Imported rows land as `new` (or `needs_info` for Hold items) in Request Manager, stamped with the Baseballism `company_entity_id` and backdated `created_at` from the sheet's submission date. Re-running is safe — rows dedupe on the Jotform submission id (`legacy_external_id`).

Uses the same repo secrets as nightly sync: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`.

Local run (optional):

```bash
node scripts/import-payment-requests-legacy.mjs --file /path/to/your-export.tsv --dry-run
```

Keep personal exports out of git when possible — `data/legacy-payment-requests*.csv` and `*.tsv` are gitignored locally.

## Multi-tenant isolation

SILO supports multiple companies in one Supabase project. Isolation is enforced at the DB level via `profiles.active_company_id`.

**How it works:**
1. At login, `resolveCompany()` in `pages/login.html` reads `entity_memberships` for the user
2. Single-company users: `set_active_company(entity_id)` RPC is called automatically
3. Multi-company users: routed to `/v2/company-picker.html` to pick, then RPC is called
4. All RLS policies use `company_entity_id = active_company_id()` — only rows belonging to the active company are visible
5. All 30+ views have `security_invoker = true` so RLS applies through views
6. `BEFORE INSERT` trigger `stamp_company_entity_id` stamps `company_entity_id` from `active_company_id()` when omitted (UI modules do not need per-page patches)
7. Frontend helpers `withCompany(row)` / `withCompanyRows(rows)` in `pages/config.js` stamp inserts client-side for clarity

**Key tables:** `entities` (`entity_type = 'company'`), `entity_memberships` (`entity_id`, `user_id`, `role`)  
**Key functions:** `active_company_id()`, `set_active_company(p_entity_id uuid)`, `stamp_company_entity_id()`, `attach_stamp_company_entity_id_triggers()`, `attach_affiliate_same_company_twins()` (end any new affiliate migration with it, as a company-scoped table ends with the stamp triggers: it adds the composite `(col, company_entity_id)` foreign keys that stop one company's row pointing at another's program or affiliate)  
**Key column:** `company_entity_id uuid` on all operational tables  
**Baseballism entity id:** `3bd934c9-4cdd-429b-9076-f8f6b45d4eb7`

**All operational tables are company-isolated** as of 20260709000000. `inventory_on_hand` was the last data holdout (20260708030000: Sheets-sync rows stamped, legacy NULLs backfilled, company-blind admin policy replaced); `launch_task_templates` was the last schema holdout (20260709000000: empty table with `true` policies, scoped before first use). A full audit of every remaining table/view without `company_entity_id` confirmed the rest are correct by design: the `entity_*` family, `activity_events`, and `files` scope by membership, `profiles` is per-user, `job_sync_state` is service_role-only (RLS on, zero policies = deny clients), and all 31 flagged views are either security_invoker over scoped tables or DEFINER MV readers filtering `active_company_id()`.

## Action Items & Insights — retired 2026-09-01

`/v2/insights.html`, `compute_silo_insights()`, `silo_insights_digest`, and `scripts/generate-insights.mjs` are gone (`20260901030000_retire_silo_insights.sql`). The rules engine hadn't been touched since it shipped 2026-07-09 and didn't know about anything built since — card coding, journal adjustments, comp requests, mail routing, product concepts, returns. Its six original domains (sales pace, inventory stockout/dead stock, purchasing draft/overdue POs, launch readiness/overdue tasks, AR aging, AP overdue/large payment requests) still ran correctly against live data when checked, so this wasn't a bug fix — it was a call that the module wasn't worth keeping current.

The half that had been silently broken since the feature existed: the nightly AI narrative needs the `ANTHROPIC_API_KEY` GitHub Actions secret, which was never set. Every digest ever generated logged `ANTHROPIC_API_KEY not set` and stored `narrative = null` — the "Briefing" card always showed the fallback placeholder, never the real thing, confirmed from the last real run's job log before retiring it.

## Write access

`profiles.role` is an enum with values: `owner`, `admin`, `user`.

`po_builder_can_write()` and `po_costing_can_write()` grant write access to `owner` and `admin`. Users with role `user` are read-only on PO tables.

## Repo paths

```
supabase/
  apply_all_post_merge.sql      ← one-shot apply
  verify_v2_schema.sql          ← health check
  README.md
  migrations/
    20260521110000_po_builder_module.sql
    20260521120000_po_costing_module.sql
    20260521130000_profiles_self_service.sql
    20260602140000_launch_workbench_crud_rls.sql
    20260602150000_launch_images_storage_bucket.sql
    20260603120000_launch_comments_author.sql
    20260603130000_launch_comments_author_denorm.sql
    20260603140000_launch_tasks_assignee.sql
    20260609000000_payment_requests_legacy_import.sql
    20260616010000_company_entity_backfill.sql
    20260616020000_rls_active_company_isolation.sql
    20260616030000_views_security_invoker.sql
    20260616060000_stamp_company_entity_id_on_insert.sql
    20260702170000_shopify_sync_variance_fixes.sql
    20260706220000_store_comp_summary_total_sales.sql
    20260706230000_fix_store_comp_summary_refresh_timeout.sql
    20260707000000_wire_sales_velocity_mv_refresh.sql
    20260707010000_store_comp_summary_discounts.sql
    20260707020000_sales_verification_summary_tax_shipping.sql
    20260707030000_comp_summary_complete_day_anchor.sql
    20260708000000_product_samples_tracker_link.sql
    20260708010000_tasks_evergreen_personal.sql
    20260708020000_product_tags_company_scope.sql
    20260708030000_inventory_on_hand_company_scope.sql
    20260708040000_sales_rollup_mv_company_scope.sql
    20260708050000_sales_velocity_mv_company_scope.sql
    20260708060000_mv_reader_views_definer.sql
    20260709000000_launch_task_templates_company_scope.sql
    20260709010000_shopify_payouts_accounting.sql
    20260709020000_sync_jobs_allow_payouts_sync.sql
    20260709030000_slack_po_status_accuracy.sql
    20260709040000_slack_skip_draft_po_posts.sql
    20260710000000_accounting_tax_income_wash.sql
    20260713180000_approve_access_request_entity_membership.sql
    20260713190000_harden_active_company_function_grants.sql
    20260713200000_performance_reviews_phase1.sql
    20260714170000_reviews_employee_template_read.sql
    20260714180000_admin_update_profile_entity_membership.sql
    20260714190000_new_org_signup_flow.sql
    20260714200000_org_invites.sql
    20260714210000_per_company_roles.sql
    20260714220000_stamp_created_by.sql
    20260715120000_fix_refresh_inventory_current_mv_timeout.sql
    20260715130000_slack_task_notify_launch_only.sql
    20260716000000_supermetrics_kpis.sql
    20260717190000_inventory_current_mv_company_index.sql
    20260720170000_payment_request_activity_file_uploaded.sql
    20260720180000_payment_request_paid_notification.sql
    20260720190000_products_master_sku_unique.sql
    20260720193000_products_master_drop_global_sku_unique.sql
    20260721000000_fix_launch_tasks_private_select_leak.sql
    20260721000000_mailroom_rebuild.sql
    20260723150000_shopify_draft_orders.sql
    20260723160000_mlb_shopify_default_location.sql
    20260723170000_wholesale_gross_reconciliation.sql
    20260723180000_link_launch_product_readiness_tracker.sql
    20260723190000_products_master_legacy_tag_backfill.sql
    20260723200000_product_tracker_expected_units.sql
    20260723210000_launch_readiness_factory_link.sql
    20260723220000_products_master_category_from_shopify.sql
    20260723230000_product_tracker_po_backfill.sql
    20260723240000_products_master_surface_legacy_attributes_as_tags.sql
    20260723250000_products_master_subcategory_department_from_tag_book.sql
    20260723260000_pair_historical_launch_products_with_tracker.sql
    20260803160000_ar_company_entity_backfill.sql
    20260805090000_backfill_uncategorized_product_types.sql
    20260805100000_payment_request_melio_forward.sql
    20260807000000_ad_platform_direct_api.sql
    20260807120000_tiktok_live_schedule.sql
    20260807150000_live_schedule_payroll_payout.sql
    20260810120000_org_calendar.sql
    20260810230000_marketing_mer_view.sql
    20260811000000_meta_ad_creative_performance.sql
    20260811120000_meta_funnel_events.sql
    20260812000000_meta_organic_insights.sql
    20260812000000_product_sample_tracker_links.sql
    20260812120000_redo_returns_integration.sql
    20260812130000_redo_return_items.sql
    20260813180000_silo_chat_readonly_query.sql
    20260813210000_silo_chat_notes.sql
    20260813220000_silo_chat_notes_category.sql
    20260813230000_silo_chat_managers.sql
    20260814000000_lock_connection_secrets_to_admin.sql
    20260814130000_payment_request_activity_amount_and_removed.sql
    20260814150000_launch_calendar_release_brief.sql
    20260814170000_launch_calendar_audience_tags.sql
    20260814190000_silo_chat_audit_log.sql
    20260817180000_launch_calendar_approved_copy_creatives.sql
    20260817190000_sample_notifications.sql
    20260817200000_product_samples_request_source.sql
    20260817210000_shopify_order_level_analytics.sql
    20260818050000_silo_chat_saved_reports.sql
    20260818060000_orders_backfill_job_type.sql
    20260818130000_product_samples_assignee_notifications.sql
    20260818150000_sample_notification_log.sql
    20260818170000_sample_requested_vs_received_on_insert.sql
    20260818180000_sample_insert_no_double_fire.sql
    20260818190000_sample_pps_full_run_received.sql
    20260818200000_sample_received_transition_within_family.sql
    20260818210000_incoming_shipment_lines.sql
    20261028220000_shipment_bookings_and_po_arrival.sql
    20261029190000_live_schedule_moderator_payout.sql
    20260818220000_factories_country.sql
    20260820130000_sales_by_day_trgm_search_indexes.sql
    20260820140000_inventory_on_hand_trgm_search_indexes.sql
    20260821090000_silo_chat_saved_reports_visibility.sql
    20260821110000_product_concepts.sql
    20260821130000_product_concept_images.sql
    20260821140000_product_concept_po_link.sql
    20260821160000_product_concept_launch_plan_fields.sql
    20260821170000_product_concept_collections.sql
    20260821170000_sku_collision_velocity_fix.sql
    20260821180000_product_search_rollup_rpc.sql
    20260821210000_silo_chat_schema_catalog.sql
    20260822010000_shopify_order_lines_trgm_indexes.sql
    20260824000000_comp_adjustment_requests.sql
    20260825120000_product_concept_structured_workflow.sql
    20260826060000_marketing_explorer_views.sql
    20260826070000_launch_measurability.sql
    20260826080000_launch_product_actuals.sql
    20260826100000_chat_query_timeout_30s.sql
    20260826070000_quickbooks_integration.sql
    20260826090000_quickbooks_locations.sql
    20260826110000_per_location_accounts.sql
    20260827210000_quickbooks_reports.sql
    20260827220000_schedule_items.sql
    20260827230000_schedule_exclusions_and_files.sql
    20260827240000_schedule_payment_request_link.sql
    20260826120000_top_sellers_type_variance.sql
    20260826230000_sales_by_product_title_daily.sql
    20260826130000_wow_report_rpc.sql
    20260826140000_wow_report_entries.sql
    20260826150000_shopify_sessions_daily.sql
    20260827180000_paid_media_reality_check.sql
    20260901120000_wow_grain_windows.sql
    20260901130000_wow_narrow_sbd_cte.sql
    20260901140000_wow_sales_daily_rollup.sql
    20260901150000_wow_organic_posts.sql
    20260901160000_meta_followers_group.sql
    20260901170000_wow_creatives.sql
    20260901180000_products_shopify_status.sql
    20260902000000_meta_creative_body_source.sql
    20260902010000_ad_level_thruplays_leads.sql
    20260902020000_meta_ad_performance_v_thruplays.sql
    20260827200000_review_scale_1_4_and_goal_dates.sql
    20260831180000_card_coding.sql
    20260831190000_card_name_and_holder.sql
    20260831200000_qbo_entities_and_line_entity.sql
    20260831210000_apply_card_coding_rpc.sql
    20260831220000_void_card_posting.sql
    20260831230000_rule_hits_and_conflicts.sql
    20260901000000_journal_adjustments.sql
    20260901010000_void_journal_adjustment.sql
    20260901020000_posted_status_not_client_writable.sql
    20260901030000_retire_silo_insights.sql
    20260902030000_fixed_assets.sql
    20260902100000_fix_top_products_redo_filter.sql
    20260902110000_report_builder_reportable.sql
    20260902120000_report_builder_start_here.sql
    20260828120000_v3_dashboards.sql
    20260828130000_saved_report_source.sql
    20260828140000_saved_report_column_semantics.sql
    20260828150000_seed_system_reports.sql
    20260903100000_report_parameters.sql
    20260903200000_matrix_visual.sql
    20260903210000_section_widget.sql
    20260904100000_saved_report_edit.sql
    20260904120000_storage_company_scoping.sql
    20260904140000_demand_coverage_grants.sql
    20260904160000_logistics_reports.sql
    20260904180000_logistics_dashboard.sql
    20260904200000_readonly_query_column_order.sql
    20260904210000_demand_coverage_base_mv.sql
    20260904220000_is_admin_user_definer.sql
    20260904230000_demand_coverage_uses_base.sql
    20260904240000_ownership_reports.sql
    20260904260000_ownership_dashboard.sql
    20260904280000_business_timezone_and_channel_revenue.sql
    20260904300000_report_tieouts.sql
    20260904310000_cash_flow_forecast.sql
    20260904320000_readonly_query_pagination.sql
    20260904330000_readonly_query_revoke_anon.sql
    20260904340000_answer_widget.sql
    20260907120000_sales_by_product_title_daily_mv.sql
    20260907140000_report_row_estimate.sql
    20260908120000_drop_retired_better_reports_inventory.sql
    20260908130000_dashboard_filter_views.sql
    20260908140000_v3_visual_types.sql
    20260908150000_chat_catalog_evidence_caveats.sql
    20260909120000_shopify_collections_registry.sql
    20260909140000_landing_pages_day_level_truncation.sql
    20260909160000_collections_registry_now_populated.sql
    20260909180000_search_console_connection.sql
    20260909200000_shopify_product_skus.sql
    20260909220000_page_inspection.sql
    20260909240000_seo_project_workflow.sql
    20260909260000_seo_workflow_integrity.sql
    20260909300000_seo_baseline_business_timezone.sql
    20260909320000_collection_skus_show_empty_collections.sql
    20260909340000_sync_jobs_skipped_status.sql
    20260909360000_landing_pages_resume_and_sweep.sql
    20260909380000_seo_collection_candidates.sql
    20260909400000_seo_candidates_coverage_and_pacific.sql
    20260909420000_seo_candidates_top_n_day_names.sql
    20260910120000_tasks_on_initiatives.sql
    20260910130000_seo_approvers_stamp_and_granted_by.sql
    20260910140000_initiative_delete_cascades_tasks.sql
    20260910150000_restore_lost_catalog_caveats.sql
    20260910160000_notify_sample_events_as_deployed.sql
  seeds/
    launch_calendar_jun_jul_2026.sql
```

- `20260910120000_tasks_on_initiatives.sql` — a task can be attached to an
  **initiative** (`launch_channel_items`), not only a launch. Adds
  `launch_tasks.channel_item_id` (`ON DELETE CASCADE` since
  `20260910140000` — see below; it shipped as SET NULL), a BEFORE trigger deriving `launch_id` from the
  initiative so the two columns can never disagree about which launch a task is on,
  an AFTER trigger on `launch_channel_items` so moving an initiative moves its
  tasks, and `tasks_v` (**`security_invoker`** — `launch_tasks` hides private tasks
  from all but their assignee and creator). Nothing is required: a task created in
  Task Manager with no parent stays evergreen and never reaches the new triggers.

- `20260910130000_seo_approvers_stamp_and_granted_by.sql` — `seo_approvers`
  (and the other 11 tables created 2026-09-09) had no `stamp_company_entity_id`
  trigger, so the "DB trigger is the backstop" promise was false for exactly the
  newest tables; re-runs `attach_stamp_company_entity_id_triggers()`, which is
  idempotent and never overwrites an explicitly passed company. Also defaults
  `seo_approvers.granted_by` to `auth.uid()`, matching `silo_chat_managers`.
  Surfaced by wiring the SEO approver grant into `/v2/backend.html`

- `20260910140000_initiative_delete_cascades_tasks.sql` — deleting an initiative
  deletes its tasks. Deleting a **launch** has always done this
  (`launch_tasks_launch_id_fkey` has been CASCADE since the table existed), so an
  initiative behaving differently meant two rules for the same gesture. A task tied
  to **neither** survives both deletes — that needs no rule, since an unattached task
  references nothing to cascade from. Applied when zero tasks carried a
  `channel_item_id`, so it rewrote a rule rather than deleting anything.

- `20260910150000_restore_lost_catalog_caveats.sql` — two Ask SILO catalog
  caveats were lost to later migrations that wrote `set description = '...'`
  instead of appending: `CLAIMED, NOT ACTUAL` on `marketing_kpis_daily`
  (dropped by `20260908150000`) and `ABSENCE IS NOT NONEXISTENCE` on
  `shopify_landing_pages_daily` (the SEO project's step 1, dropped the next day
  by `20260909140000` and `20260909360000`). Re-appended, guarded. Found by the
  first scheduled run of `deployment-drift-check.yml`, whose verify checks had
  been reporting MISSING since the rewrites. Edit these rows by appending

- `20260910160000_notify_sample_events_as_deployed.sql` — the trigger function
  production actually runs, verbatim: SAMPLE_REQUESTED / SAMPLE_RECEIVED on
  insert, SAMPLE_SIZE_REQUEST for catalog photo pulls only. The wider version in
  `20260818130000` → `20260818200000` (ASSIGNED, WAREHOUSE_READY, received on
  update) never ran in production; by decision it stays that way until the Slack
  rebuild defines notifications deliberately. Verify checks 28 and 33 assert this
  shape now. A no-op when applied

- `20260910180000_search_console_daily.sql` — Search Console performance data,
  three grains in three tables (`search_console_site_daily` / `_page_daily` /
  `_query_daily`), built to what `scripts/search-console-probe.mjs` measured on
  2026-09-10 rather than recalled: final data ends 2 days back, 498 days of
  history, 25k-row pages, the page cut complete on clicks, the query cut
  recovering only 56.9% of clicks (Google anonymises the rest). The site row
  stores the per-day attributed sums from the same fetch and derives
  `unattributed_query_clicks` / `_share` as generated columns (NULL = never
  measured, never 0). Service-role writes only. Extends `sync_jobs.job_type`
  with `search_console_daily` by reading the LIVE constraint definition and
  appending, so a value that exists only in production survives. Seeds the
  Ask SILO catalog entries as guarded appends and refreshes columns. Verify
  check `search_console_daily_tables`. Tested twice over against a scratch
  Postgres (idempotent; a prod-only job_type value survived the rewrite)

- `20260910190000_search_console_page_absence_caveat.sql` — forward-corrective.
  The migration above shipped the `search_console_page_daily` catalog row saying
  a page with no row on a day "genuinely had no search clicks", from the probe's
  aggregate 102.8% page recovery. That is a per-row guarantee Google explicitly
  does not make (the Search Analytics API does not promise every row, even with
  pagination), and it teaches Ask SILO the negative-claim-from-a-partial-list
  error the SEO project exists to prevent. Replaces the sentence on the page
  and site rows with an ABSENCE IS NOT ZERO caveat; idempotent. Verify's
  `search_console_daily_tables` goes CRITICAL if the wrong sentence returns.
  Found in review of PR #666 after 20260910180000 was already applied

- `20260910200000_search_console_query_cap_caveat.sql` — records the repeated
  5,000-row daily averages as an observed pattern, not a confirmed cap.
  Missing rows have unknown causes; use weighted window coverage for the same
  company/property, withholding the share for unmeasured or truncated days.
- `20260910210000_search_console_overview_rpcs.sql` — three read-only RPCs
  behind `/v2/seo-overview.html`: `search_console_overview(p_days, p_end)`
  (freshness, window, current + prior totals with POOLED ctr and
  impression-weighted position, the unattributed share over measured days,
  observed 5,000-row/truncated day counts, a daily series), `search_console_top_pages` and
  `search_console_top_queries` (top rows with the same row's prior-window
  figures; `prior_*` NULL = not returned, never 0; a prior of 0 clicks gives a
  NULL percent change). The window ends on the NEWEST INGESTED day, not
  today−2, so a missed nightly reads as lag, not as a collapse. SECURITY
  INVOKER, `authenticated` only, `anon` revoked. Behaviour test
  `scripts/sql/verify_search_console_overview.sql` (16 assertions, fixture
  rows, rolled back); verify's `search_console_daily_tables` checks existence
  and grants

- `20260914120000_seo_measurement_capture.sql` — the measurement half of the
  SEO workflow. `seo_capture_measurements(task, window_kind, start, end)` is
  the ONLY writer of a captured measurement: the `seo_measurements` insert
  policy refuses `search_console_page` / `shopify_landing_pages` rows from any
  client, the function is SECURITY DEFINER with `company_entity_id =
  active_company_id()` on every read, and a partial unique index on (task,
  window, period, source, metric) backs "frozen on repeat" (a
  `unique_violation` returns `already_captured`). Pooled CTR,
  impression-weighted position, absent page = NULL never 0, the latest
  `page_inspections` row as evidence. `seo_follow_up_window(task, days)`
  names the window equivalent to the latest baseline. Triggers: a publication
  may cite only an `approved` task and never a future date; a baseline ends
  before the FIRST publication and a follow-up starts after the LAST; a
  publication is refused while an existing follow-up would then start on or
  before it. Executed by `scripts/tests/seo-workflow-database.test.mjs`
  (PGlite, real migrations, authenticated roles, six mutations)
- `20260914130000_search_console_newest_run_wins.sql` — the nightly and the
  manual backfill overlap with no concurrency gate. The sync core's retirement
  sweep is ordered by `synced_at`, but a plain upsert from an OLDER run
  resuming after a newer one completed would still rewrite shared identities
  and the site totals with the older payload. One BEFORE INSERT OR UPDATE
  trigger on all three `search_console_*_daily` tables: an update whose
  `synced_at` is older than the stored row is dropped (equal passes, a retry
  within one run), and a page/query insert for a day whose site row already
  carries a newer `synced_at` is dropped. Deliberately not a GitHub
  concurrency group — see CLAUDE.md's shopify-sync note on why a group can
  silently cancel a scheduled nightly. Verify: `search_console_newest_run_wins`
- `20260912000000_finance_v1_posting_controls.sql` — Finance V1 posting
  prerequisites without a second approval surface: approval moves to
  authorization-checked RPCs that validate QBO references and freeze a hashed,
  QBO-ready snapshot; RLS makes approved card/adjustment content immutable;
  each approval binds one active QBO connection; generated Shopify, prepaid,
  and depreciation entries carry stable source identity; and posting claims
  now distinguish `submitting`, `unknown`, `posted`, and `failed`.
  Unknown Intuit outcomes recover by deterministic DocNumber before a retry,
  while local persistence failures remain recoverable from the same path.
  Approval verification hashes the stored JSONB inside Postgres via a
  service-role-only RPC, binding the exact hash/version the posting function
  loaded; JavaScript serialization never determines approval validity.
  `void_journal_adjustment` supports both typed source identities and legacy
  adjustment IDs, preserving the exact posting link and the operator's reason.
  Confirmed postings remain locked when recovery cannot find the QBO entry.
  Recovery and reopen actions use explicit finance dialogs in the account workspace.
  This migration retains snapshots and posting/reopen/void metadata. A separate
  append-only finance event ledger is still a Finance V1 prerequisite.

- `20260912203725_bank_feed_workspace_history.sql` — records the history requested
  at new Plaid Item initialization. Existing Items remain NULL (not recorded),
  never backfilled from today's configuration. No policy, approval, cursor, or
  posting changes. Apply separately after review; deploy plaid-finance and
  card-categorize with the workspace frontend. See the Plaid runbook.

### Accounting foundation (20260912231606)

`20260912231606_accounting_foundation.sql` adds QBO-seeded Silo account identities, accounting settings, reviewed immutable local opening history and the existing-source journal register. Apply after the Plaid history migration. Deploy `quickbooks-report` for explicit connection selection. See `docs/ops/accounting-foundation.md` for scope and rollout gates. This is not an independent Silo ledger cutover.


### QBO historical ledger (20260913022606)

`20260913022606_qbo_historical_ledger.sql` adds immutable `qbo_history_imports`
and `qbo_history_lines`, finance/company read policies, and the authenticated
`archive_qbo_ledger(uuid,uuid)` RPC. Depends on accounting foundation and finance
controls. The RPC validates stored, unfiltered GL/TB reports, preserves independent
copies, and records per-account reconciliation exceptions. It creates no journals.
Apply only this new migration after review; no Edge Function change is required.
See [QBO history operations](../docs/ops/qbo-history.md) for limits and test gates.

### QBO history number formats (20260914220000)

`20260914220000_qbo_history_number_formats.sql` adds `qbo_report_number(text,text)`
(one parser for every numeric report cell: QBO writes fractions as `.44` / `-.67`,
which the first archive migration rejected as `Invalid ledger movement`) and
re-creates `archive_qbo_ledger(uuid,uuid)` to use it, to settle a blank amount from
the running balance only when the balance did not move, to treat a missing `value`
key as a shape failure, and to name the cell, row ordinal and QBO account id in
format errors. Zero lines (blank or `.00`) get `row_kind = 'zero_amount'` (the
`row_kind` CHECK is widened, and a second CHECK refuses a zero-amount `transaction`
row) so the categorizer's `row_kind = 'transaction'` evidence read never treats
them as precedent. The second CHECK is the compatibility proof: over an archive
that already held such a row the `ALTER` fails and the migration stops before the
RPC is re-created (production held no archives when written). Additive; the 20260913 migration is untouched. Apply after it. No
Edge Function change. `verify_v2_schema.sql` reports STALE until applied.

### QBO history bounded archive (20260915000000)

`20260915000000_qbo_history_bounded_archive.sql` replaces the single-call archive,
which appended every ledger line to one growing `jsonb` value and was therefore
quadratic: measured on a real PostgreSQL 16, 1k rows 1.4 s, 2k 5.1 s, 4k 19.7 s,
8k 77.9 s, 16k 431 s, against PostgREST's 8 s ceiling -- both production imports
(36,778 rows and a half-year window) fetched their reports and died in the RPC. A
function-level `statement_timeout` cannot raise that ceiling (the timer is armed
before the function's SET applies; measured), so the hand-applied 55 s override is
dropped by this migration's `create or replace` rather than kept. The archive is now
a job: `qbo_history_jobs` (finance-readable progress, no client writes, partial
unique index on one running job per source) plus `qbo_history_staging_sections` and
`qbo_history_staging_lines` (closed to every client). Each call of
`archive_qbo_ledger(uuid,uuid)` does at most 5,000 rows / ~3 s, persists where it
stopped inside a section, and returns `in_progress` with counts; the last call
inserts the import and copies the staged lines set-based, so nothing partial ever
reaches the evidence tables. A malformed row marks the job failed with the same
cell-level message and drops its staging. The import's audit trigger now runs
`qbo_history_audit_event()`, which omits the snapshot body. After: 36,778 rows in
8 calls / 5.7 s, longest call 2.9 s. Two phases stay unbounded by construction
(hashing the frozen source; the final copy, which must be atomic because the
evidence tables are immutable), so a job refuses a report over 100,000 ledger
rows or 8 MB of stored JSON before any work rather than risking a timeout
mid-import -- the byte ceiling is measured, since hashing is worse than linear
in document size (7.7 MB 1.21 s, 15.5 MB 7.10 s, 31 MB 21.1 s against an 8 s
timeout) -- the refusal runs before the snapshot is built or hashed, and
finalization carries its own exception block so a final-copy error terminates
the job instead of stranding it as `running`. Tests: `scripts/tests/qbo-history-database.test.mjs` (40,000-row
synthetic archive, six mutations), `qbo-history-ui.test.mjs`; timing harness
`scripts/tests/qbo-history-benchmark.mjs`. Verify: `QBO history bounded archive`.

### Plaid removal classification (20260915220000)

`20260915220000_plaid_removed_from_status.sql` adds
`card_transactions.removed_from_status` and makes `plaid_project_transaction`
stamp it whenever the feed removes a row.

Plaid maps every `transactions/sync` removal to `provider_status='removed'`,
whether the institution retired a **pending** id (it posted, or the
authorisation was dropped) or retracted a **posted** transaction that was real,
codeable and possibly already coded. One status, two entirely different events.

A pending row is `status='excluded'` and fails `isAvailable()`, so it was never
codeable and never reached the books: retiring its id costs a reader nothing and
is the feed's own bookkeeping. A posted row being retracted is money that was in
the books and is now gone. The transactions page hides the first and keeps the
second reachable, which it cannot do unless the row says which it was.

It has to be recorded at removal time. Observed on the live feed 2026-09-15: 26
pending rows retired in one sync cycle, their posted twins delivered in a LATER
cycle, **none carrying `pending_transaction_id`** — this connection never
populates it, so the pairing cannot be recovered from the row afterwards.

Constrained to `pending` / `posted` / null, cleared when a row comes back, and
backfilled from the surviving pre-removal payload (`raw->>'pending'`) for rows
removed before the migration. `verify_v2_schema.sql` fails STALE if any removed
Plaid row is left unclassified, since an unclassified row reads as a retraction.

### QBO history trial balance period (20260915210000)

`20260915210000_qbo_history_trial_balance_period.sql` makes `archive_qbo_ledger`
refuse a trial balance that does not cover the ledger's own period. It checked
only that the two reports ENDED on the same date.

QBO's trial balance is period-scoped: a balance-sheet account reports its as-at
balance, so the start date does not move it, but an income or expense account
reports ACTIVITY for the range. `/v2/qbo-history.js` had been requesting the
trial balance from the FISCAL YEAR START rather than the ledger's start; every
window tried began on January 1 so the two coincided, and the first window to
cross a fiscal-year boundary (2025-08-01 → 2026-07-31, 2026-09-15) compared
twelve months of ledger against seven months of trial balance -- 63 P&L accounts
out by $33.3m with every balance-sheet account tying exactly. All 36,686 lines
were archived correctly; only the verdict was wrong.

Both the stored columns (`tb.start_date` vs `gl.start_date`) and each report's
own `Header.StartPeriod` are checked. **Correction (2026-09-15, same day):** the
header half cannot fire for a trial balance -- QBO ignores `start_date` on that
report and echoes the requested value back, so two runs asking for different
starts return byte-identical rows. The diagnosis this migration was written on
was wrong: the trial balance is fiscal-year-to-date whatever is asked, so only a
ledger window beginning on the fiscal year start can reconcile at all. The
practical fix is the fiscal-year buttons on `/v2/accounting-books.html`; this
migration's remaining value is the stored-column check. Logged P3 in
`docs/ops/bugs.md`. The page is fixed in the same change, but a
UI asking the wrong question must not be able to turn itself into a headline
number, so the refusal lives where the comparison is made. Verified across all
22 distinct stored report windows: every run carries `Header.StartPeriod` equal
to its `start_date`, so nothing existing is refused. Additive; re-creates
`archive_qbo_ledger` from `20260915200000` with that one edit. Apply after it.
Verify: the two new rows inside `QBO history bounded archive`.

### QBO history unattributed section (20260915200000)

`20260915200000_qbo_history_unattributed_section.sql` stops `archive_qbo_ledger`
refusing the whole import over QuickBooks' own account-less section. Measured on
the stored Baseballism reports: exactly one leaf section per window has no
account id (209 sections / 36,778 rows in the full year; 193 / 23,002 in the half
year) and there are zero duplicate ids, so the `duplicate` half of the old
message was never involved. That section is `Not Specified`, 24 rows, every one a
Journal Entry for `.00` or a Payment with a blank amount reading `Created by QB
Online to link credits to ...`. Nobody can assign those an account, so the
refusal left the full-year window permanently unarchivable.

The section is now **archived, not skipped**: every row kept under
`silo:unattributed` (cannot collide with a numeric QBO id), `account_type`
`Unattributed`, and named in the reconciliation under its own
`unattributed_ledger_section` issue with a null difference.

**Admission checks four cells, not one.** The placeholder has no trial-balance
counterpart, so the comparison is skipped for it and whatever admission lets
through is never checked again -- admission is the only test this section faces.
It therefore requires each row's amount cell, each row's running balance cell,
the section's period total (`Summary.ColData[6]`) and the section's ending
balance (`Summary.ColData[7]`, `rbal_nat_amount`) all to be present and all
blank or zero; any of them non-zero refuses the whole import, naming what it
found. Each is a separate claim: a `Beginning Balance` row has a blank amount
and a real running balance, so an amounts-only test admits a $250 closing
balance and reports `matched`; and a section can report zero movement in column
6 while reporting a balance carried out in column 7, so the period total does
not vouch for the balance.

**A blank running balance reads as zero on the placeholder only**, since
admission has already established the section is all zero; on a real account it
stays a hard refusal. Four of the seven stored windows carry exactly one row
with both cells blank and previously failed on `Missing running balance`, so
without this the fix would have covered only the window that was reported.

**The exemption from `exception_count` is the notice, not the section.** Only
`unattributed_ledger_section` is exempt; a running balance gap, a disagreeing
period total or a missing transaction reference on that section counts like it
would anywhere else, so `matched` keeps meaning matched.

Additive; re-creates `archive_qbo_ledger` from `20260915000000` with those edits
only. Apply after it. Verify: the six new rows inside `QBO history bounded
archive`.

### Card transaction splits (20260915100000)

`20260915100000_card_transaction_splits.sql` lets one card or bank transaction be
coded across several accounts. A coded row carried exactly one `qbo_account_id`
and the approval snapshot built exactly one journal line per row, so a $25,187.68
loan payment that is part principal and part interest had three bad options: all
to the liability (overstating principal paid), all to interest (never reducing
the loan), or excluding the row and hand-writing a journal adjustment every
month with nothing linking the two. The same shape covers a card payment with a
fee, payroll drafts and a charge spanning two cost centres.

`card_transaction_splits` holds the lines: a signed `numeric(14,2)` that may not
be zero, its own account, location, entity and memo, and a composite FK to
`(card_transactions.id, company_entity_id)` so a split can never point across
tenants. **The lines must total the parent to the cent**, which is the whole
safety property -- the settlement leg of the journal entry is computed from the
batch total, so a split that summed to anything else would unbalance the entry or
move money the statement never moved. It is enforced three times: in
`set_card_transaction_splits`, by the deferred constraint trigger
`card_splits_must_tie` that a service-role write cannot dodge, and again by
`approve_card_import_batch` before it freezes the snapshot. A split row's own
`qbo_account_id` is null and `card_transaction_splits_still_tie` keeps it that
way, so a query reading only that column returns "no account" rather than one
account standing for several.

`card_split_rules` / `card_split_rule_lines` learn the SHAPE of a recurring
split -- the ordered accounts, matched on merchant or card name -- and
**deliberately have no amount column at all**: an amortizing payment divides
differently every month, so a remembered amount would be wrong by construction
and would look authoritative while being wrong. `suggest_card_transaction_splits`
returns those lines with `amount` null, and refuses to suggest anything when a
merchant rule and a card-name rule disagree, the same stance `card_coding_rules`
takes on a conflicting single-account coding. `verify_v2_schema.sql` fails
CRITICAL if any amount-shaped column appears on either rule table.

`card_coding_effective_lines` (security_invoker) is the one definition of a
posted line -- the split lines of a split row, or the single line of an unsplit
row -- and `approve_card_import_batch` is re-created from `20260912000000` to
validate and aggregate through it. Duplicating the account/location/entity
checks for splits would have been the obvious change and the wrong one: the next
check added to one copy would be missing from the other, and the gap would be
invisible until a split line posted to an account nobody validated.

**Two bank-feed interactions the first version got wrong** and this migration
now owns. `plaid_guard_batch` is re-created from `20260912052930` because its
direction and clearing-account checks ran through one INNER JOIN on
`card_transactions.qbo_account_id` -- null on a split row, so every split row
fell out of the join and skipped all four: a `card_payment` could be split into
expense accounts and approved where the same row unsplit is refused. Direction
is now checked on the transaction (no account join) and account type through
`card_coding_effective_lines`, per posted line. And
`card_splits_follow_provider_change` drops a split when the bank corrects a
DRAFT row's amount, because the feed discards that row's coding and a split is
coding: left behind, the tie check would raise inside `plaid_apply_sync` and
roll back its cursor, so every later sync of that account would re-read the
same correction and fail identically -- one split would stop the feed for good.

Writes are RPC-only (`revoke all`, `grant select`), finance-gated by
`can_manage_journal_entries()`, and refused once the batch leaves `draft` /
`categorized`. UI: the split editor in `v2/card-splits.js`, opened from the
category cell and the review panel on `/v2/transactions.html`. Tests:
`scripts/tests/card-splits-database.test.mjs` (28 cases, two mutations) and
`scripts/tests/card-splits-ui.test.mjs`. Verify: `Card transaction splits`.
Apply after `20260912000000`. No Edge Function change.

### Profiles active-company scope (20260913054723)

`20260913054723_profiles_active_company_scope.sql` scopes profile visibility to
the caller's ACTIVE company. `profiles` carried three OR'd SELECT policies, none
of which constrained the ROW being read to a company, and `is_owner_admin()` has
no `entity_id` filter — so an owner of one tenant read every profile in the
database while active in another. Reported as Baseballism people appearing in
Test Company's assignee dropdown on `/v2/tasks.html`; twelve people-pickers read
`profiles` directly and all relied on RLS for scoping.

`profiles` has no `company_entity_id` of its own, so the scope comes from
`entity_memberships` via `shares_active_company(uuid)` — SECURITY DEFINER with
`row_security = off`, because a policy on `profiles` reading
`entity_memberships` directly would re-enter that table's RLS. The UPDATE side
becomes self-only: the only client writes are the two self-edits in
`/v2/profile.html`, and `admin_update_profile()` is SECURITY DEFINER.

Measured against production first: Baseballism 34 → 33 visible (losing only a
Test-Company-only account referenced by no Baseballism row), Test Company
34 → 2, zero profiles orphaned. Regressions in
`scripts/tests/profiles-tenant-scope.test.mjs`; `verify_v2_schema.sql` asserts
exactly one SELECT policy.

## 20260915140000 / 20260915150000 — where a Meta ad sends the customer

`meta_ad_creatives` gains `link_url`, `link_url_source`, `link_url_tags` and a
generated `link_path`; `meta_ad_performance_v` and `wow_creatives` expose them.

Two things are worth knowing before touching either file.

**The source is not decoration.** 2,565 of 4,079 stored creatives are
`object_type = SHARE` — a page-post ad, which carries no `object_story_spec`
of its own. Their only available source is `creative.effective_object_url`,
and Meta may resolve that to the POST rather than to the advertiser's site. So
a URL from that source is the best answer available for the ad and is NOT
automatically a landing page. `link_url` and `link_url_source` are therefore
constrained null-or-non-null together, and every reader shows the host.

**`wow_creatives` was drifted.** Production was running a version carrying
`thruplays` / `leads` / `cost_per_thruplay` / `cost_per_lead` that no migration
in this repo contained, with its comments stripped — applied by hand. The
`20260915150000` body is reconstructed from `pg_get_functiondef()` against
production, with this repo's comments restored, because building it from
`20260901170000` would have deleted a shipped feature `/v2/wow-report.html`
reads by name. `verify_v2_schema.sql` now fails CRITICAL if `cost_per_thruplay`
leaves the deployed function again. Read the live definition before re-creating
any RPC.

Regressions in `scripts/tests/meta-creative-links-database.test.mjs` (executes
both migrations twice, so a non-re-appliable one fails here rather than during
an `apply_all_post_merge.sql` re-run) and, for the sync and page,
`meta-creative-links.test.mjs` / `wow-report-destination.test.mjs`.

`20260915230000_product_tracker_po_link.sql` adds `product_tracker.po_header_id`.
`/v2/products.html`'s Pipeline drawer has always offered a "PO / Incoming"
product search and has always labelled its Expected Units field "(from the
originating PO)", but there was no column to hold which PO — so the pick could
not be saved, and Expected Units was typed by hand. Additive, nullable, and
`on delete set null`: a deleted purchase order must not delete the pipeline item
that came from it, nor block the delete. `product_samples.po_header_id` is the
existing counterpart on the samples side.

The page **feature-detects the column** (one `select po_header_id limit 1` probe
at boot) and omits it from the write until it exists, because merging a PR does
not apply a migration — sending an unknown column fails the whole update, which
would turn "the PO link is not stored yet" into "nothing on this page saves".
Only a `42703` is read as absent; any other error is logged and the column is
still treated as present, so one bad request cannot quietly stop the link being
saved on a database that has it.

## 20260916030000 — the Ask SILO destination caveat, corrected by measurement

`20260915140000` taught the catalog that `effective_object_url` is the source
page-post ads "rely on". The first clean sync disproved both halves: the
account **refuses** that field as unknown, and the SHARE ads said to rely on it
are the 82 resolving through `asset_feed_spec`.

It is a **targeted `replace()` of that one sentence**, because rewriting this
column whole is how two caveats were silently dropped and had to be restored in
`20260910150000`. It is idempotent, and it no-ops silently if production's text
has drifted — so `verify_v2_schema.sql` asserts the OUTCOME (`Ask SILO ad
destination caveat`) rather than trusting the update, and doubles as a guard
against a later migration reintroducing the claim.

Confirmed against production before commit: the expected sentence matches
exactly, and the verify check flags today (pre-apply) as it should.

## 20260916120000 / 20260916121000 — Ask SILO reliability (2026-09-16 audit)

**`chat_run_readonly_query` now runs in a read-only transaction.** The
existing guard — single `SELECT`/`WITH`, no semicolon — is a check on the
*shape of the statement text*, and a SELECT is not a read. A SELECT can call a
VOLATILE function, which runs with the caller's own privileges, and
`set_active_company(uuid)` is granted to `authenticated`:

```sql
select public.set_active_company('<an entity the caller belongs to>');
```

is a single semicolon-free SELECT that passes every existing check and
**UPDATEs `profiles.active_company_id`** — the column every RLS policy in SILO
reads to decide which company's rows the caller sees. It is not a cross-tenant
read (the function validates membership first), but it silently repoints the
caller's session at another of their companies mid-answer, which is precisely
what a shared read-only reporting engine must not be able to do.

`20260916120000` issues **`SET TRANSACTION READ ONLY` through `EXECUTE`** before
it runs the caller's statement. Enforcement moves to the executor, so it holds
however the write is reached — directly, through a function, or through a
function called by a function — and a write attempt raises `25006` like any
other query error. Nothing changes for a genuine read; every caller today (Ask
SILO's tool loop and Refresh button, every `/v3/` widget, the report builder
preview) runs SELECTs only.

**It is a TRANSACTION property, not a function one, so the rest of the
transaction stays read-only after the call returns.** Under PostgREST that is
the end of the request, and every caller today is an HTTP RPC from the browser
or the silo-chat edge function — nothing in this repo calls it from SQL inside
a larger transaction. If something ever does, its later write fails loudly with
`25006` rather than quietly, which is the right direction for that mistake to
fall, but it is a real constraint on where this function may be called from.

**Two mechanisms that look like this fix are not, and both were measured**
(`scripts/tests/chat-readonly-query-database.test.mjs` pins all three):

- A function-level `set transaction_read_only to 'on'` clause, or a `set local`
  in the body. Postgres marks the parameter `GUC_DISALLOW_IN_FUNC` and rejects
  both: `parameter "transaction_read_only" cannot be set locally in functions`.
- Declaring the function **`STABLE`**, since PostgREST runs a STABLE function in
  a read-only transaction. This is the one to know about, because it reads as
  the safer declaration and is not: SPI's non-volatile guard is **per function**,
  so a nested VOLATILE function still wrote the row in test, and a non-volatile
  function may not run `set local statement_timeout` at all — which would
  silently drop the 30s query budget as well. The function must stay `VOLATILE`;
  `verify_v2_schema.sql` fails CRITICAL if it does not.

**Scope, so nobody reads more into it than it earns:** this stops WRITES. It
does not allowlist which functions may be called, and it does not stop a
function that writes outside transactional visibility (dblink, an untrusted PL
opening its own connection). No such function is reachable from
`authenticated` today. An allowlist would be the stronger boundary and is
deliberately not attempted, since it would have to enumerate every function
every legitimate report already calls.

**`silo_chat_audit_log.request_id`** gives one chat request an identity.
`/v2/silo-chat.html` recovers a finished answer out of this table when the
fetch dies but the edge function completed — it matched on `question` text
plus recency, and question text repeats inside a conversation ("yes", "keep
going", "now by month"). Worse, the select policy is `created_by = auth.uid()
OR is_exec_or_owner()`, so for an exec the match was not scoped to their own
rows at all. The column is nullable (pre-migration rows and cached browser tabs
have none; recovery simply does not fire for them, which is the right failure)
and deliberately **not unique** — a unique violation would fail the audit
INSERT, and the edge function now reports insert failures rather than swallowing
them, so a duplicate id must not become a user-visible error on a good answer.
`silo_chat_audit_log_v` carries an explicit column list, so `request_id` is
appended at the END (a `create or replace view` can only add columns after the
existing ones) and `verify_v2_schema.sql` checks the view, not only the table.

### 20260916140000_silo_chat_evidence_diagnostics.sql

Two traced Ask SILO answers (`silo_chat_audit_log`
`c0b642ca-3bc4-4703-be94-995cb7f0a7b9`, `7c90b2cd-84a2-4ce8-888f-a2186ba0927c`)
published correct figures under labels their SQL never supported — a week of ad
spend pooled across every platform was called one platform's spend and then
divided by that platform's own attributed value. Establishing that from the
audit log meant re-running every statement by hand against live data, which
answers what the database says *today*; marketing attribution moves, so today
is not the evidence.

`silo_chat_audit_log.diagnostics jsonb` closes that: per query, the statement,
the evidence scope derived from it, the row count, the duration and the error
text; plus which relations were in the up-front schema slice and which the
model fetched mid-request. **No result rows, ever** — a returned row is the
business data RLS exists to scope, and a second copy is a second policy to get
right; counts and shapes are what diagnose a mislabelled figure. No new table,
grant or reader: it is a column on a row that already lands through the
caller's own JWT under this table's existing select policy. Size is capped in
the edge function *before* the insert (detail shed in order, what was shed
recorded), and the function retries the insert without the column when it is
absent — so the function and this migration apply in either order. Retention is
deliberately unchanged: the table has no update or delete policy at all, and
adding a sweep here would be the first thing in it that could destroy a record.

The same file drops the Meta ad-level card's coverage sentence. It said about
seven weeks from 2026-07-08 and *do not use it for launch comps*; measured
2026-09-16 the table held 415 days back to 2025-07-28, so a true sentence had
become an instruction to avoid the history it forbade using. It is **not**
replaced with a fresher range — a hardcoded range is the defect, and the next
one ages the same way. The card now says to measure, `describe_relations` reads
min/max of the day-grain column at request time, and `verify_v2_schema.sql`
goes CRITICAL if any hardcoded range returns. `marketing_daily_totals_v`'s card
gains the fact that it carries no platform or campaign column at all.

The migration ends with `refresh_chat_schema_catalog()` — `silo_chat_audit_log`
and its view are both in the catalog and both gained a column, which
`verify_v2_schema.sql` otherwise flags as STALE. The refresh preserves the
curated descriptions set above it.
## 20260916150000 — a job_type for the Meta creative backfill

One line of schema: `meta_creative_backfill` added to the `sync_jobs.job_type`
CHECK. The interesting part is why it is its own type rather than reusing
`meta_ads_kpis`.

The nightly (`runMetaAdLevelSync`) asks Meta about creatives only for ad ids
that have **insights rows in its trailing window** (`days_back ?? 30`). That is
correct for a nightly and it is why destination coverage looked thin. Measured
2026-09-16 on Baseballism: **126 of 4,079 stored creatives had ever been asked
about**, 82 resolved a destination, and **$5,304,686 of SHARE spend sat on ads
that had never been requested at all** — not refused, never asked.

`scripts/meta-creative-backfill.mjs` (manual workflow) fills that in. It writes
no performance rows whatsoever, so folding its runs into `meta_ads_kpis` would
make "did the nightly run" unanswerable from `sync_jobs` — the same reason
`search_console_daily` was split out.

The backfill **only ever adds**: a resolved link, recovered page-post copy, or
a full row for an ad that had none. It never writes a null over a destination
the nightly already found, and never blanks copy the page-post pass recovered.
That safety rests on `ON CONFLICT DO UPDATE` touching only the columns named in
its SET list, which `meta-creative-links-database.test.mjs` proves against a
real Postgres rather than trusting to documentation.

Idempotent: `drop constraint if exists` then re-add. Verified against
production before commit that no stored `job_type` falls outside the new list,
so the `ADD CONSTRAINT` cannot fail on existing rows.

## Demand Planner candidate ledger (`20260917140000`)

Prospective forecasts for a candidate demand model, written at a cutoff and
scored only once actuals mature. Source specification: saved report
`f98754f7-47a6-4eeb-8a8b-eece9a069432` ("SILO - Demand Model Workbench"),
frozen candidate `Candidate_YoY_Shift_v1` — Youth, 30-day horizon.

It changes **nothing** in the production purchasing path. The workbench report,
its locked per-category models, `v_po_*`, `po_headers`/`po_lines` and the
existing 90/180-day logic are untouched; this is a parallel record kept so a
candidate can earn promotion instead of being adopted because a backtest
flattered it.

**Why a table rather than another saved report.** A saved report re-runs its SQL
every time it is opened, so a "forecast" held in one is a restatement: change
the rule, or let another month land, and the number a planner acted on is gone
with no trace it existed. Prospective evaluation needs the opposite — a number
written before the outcome and provably untouched after. Hence an append-only
ledger (`forecast_candidate_ledger`), a calculation that cannot read past its own
cutoff, and a scorer that refuses to grade a partial month.

Three things worth knowing before changing any of it:

- **The grain is a calendar month.** "30-day horizon" is the label kept in
  `horizon_days`; the measured window is the calendar month beginning at the
  cutoff, and `t-N` means N calendar months back. That is not a convenience — it
  is the only reading that reproduces the frozen run's three inputs exactly
  (115,699 / 59,124 / 4,297 → 7,735). A literal 30-day window does not: Jun–Aug
  2026 is 92 days.
- **Absent is not zero.** The monthly rollup emits a row only where the sync
  recorded something, so a missing month is "no data". A missing month makes a
  cutoff ineligible and writes nothing; a *recorded* 0 is data and stays 0. The
  Youth series has both, plus twelve genuinely negative months (returns
  exceeding sales), which are refused as a ratio denominator or forecast base.
- **Authorization is by GRANT, not by an in-function role check.** The engine
  functions take an explicit company id and are granted to `service_role` alone;
  the planner-facing ones are gated on `active_company_id()` and granted to
  `authenticated`. An earlier version asked
  `pg_has_role(current_user, 'service_role', 'member')` inside a SECURITY DEFINER
  function, where `current_user` is the function's **owner** — so it answered yes
  for every signed-in user. `session_user` is no better: in Supabase that is
  `authenticator`, which holds every role. `verify_v2_schema.sql` fails CRITICAL
  if that check returns.

- **A forecast cannot be written after its own outcome.** The runner still
  attempts a catch-up range — a dropped monthly run is what catch-up is for —
  but the database refuses any cutoff whose horizon has already fully synced
  (`expired`), backed by a CHECK a service-role job cannot dodge and by the
  scorer refusing to grade such a row. Without it a missed run was a licence to
  backfill retrospective evidence into a prospective ledger.
- **Voiding requires exec/owner**, not merely the same company: a void can turn
  a HOLD into a promotion recommendation by removing the cycle that broke the
  streak.
- **A forecast must be issued within a bounded lag** (`max_issuance_lag_days`,
  default 5, stored per row). One frozen on day 16 would still be scored against
  the whole month, including the half that had already elapsed. A late freeze is
  written and labelled `ISSUED LATE — NOT SCORED`, never scored. Recording the
  lag without gating on it protected nothing.

Runner: `scripts/forecast-candidate-run.mjs` via
`.github/workflows/forecast-candidate-run.yml` (monthly, the 3rd — not the 1st,
because a cutoff may only be frozen once the source has synced through the day
before it). Re-running is a no-op on any frozen cutoff: the writer returns the
existing row **without recomputing**.

Retrospective score: `scripts/forecast-candidate-backtest.mjs` /
`scripts/sql/forecast_candidate_backtest.sql`. It writes nothing, and its number
is not prospective performance — see `docs/ops/demand-candidate-yoy-shift.md`.

Tests: `scripts/tests/forecast-candidate.test.mjs` (unit) and
`scripts/tests/forecast-candidate-database.test.mjs` (real PostgreSQL via
PGlite, with ten mutations).

## Tenant boundary hardening (2026-09-17)

`20260917210000_tenant_boundary_hardening.sql`. RLS was already complete on the
base tables; the holes were beside it. A SECURITY DEFINER function runs as its
owner and bypasses RLS, so its EXECUTE grant is the entire tenant boundary —
and Supabase's default privileges grant EXECUTE to `public` on every new
function unless revoked, so the insecure state is the default. Four functions
were reachable from a browser session, two of them cross-tenant destructive and
both confirmed callable as `anon` against a company the caller had no
relationship to. Also removes the last `coalesce(active_company_id(),
'<Baseballism>')` fallbacks from the two RPCs that grant membership.

Guard trap worth remembering: `current_user` is the OWNER inside a definer
function, so the obvious guard is inert. Use `current_setting('role', true)`.

Audit: `docs/ops/multi-tenant-audit-2026-09.md`.
Onboarding: `docs/ops/new-client-onboarding.md`.
Tests: `scripts/tests/tenant-boundary.test.mjs` (real PostgreSQL via PGlite,
five mutations) and `scripts/tests/nav-profile.test.mjs`.

## Membership self-enrollment (2026-09-18)

`20260917220000_membership_self_enrollment.sql`. `memberships_insert_self` let
any authenticated user insert `(entity_id = <any company>, user_id = self, role
= 'owner_admin')` — the WITH CHECK constrained only *who the row was about*.

Read this one together with `20260917210000`: it is not a smaller sibling of the
profiles hole, it **defeats** it. Nothing is forged. The attacker creates a real
membership row, then calls `set_active_company()` — SECURITY DEFINER, which
validates membership before writing — and it validates against the row just
created. Narrowing the profiles column privileges does not touch that path.

Nothing legitimate used the policy: every membership INSERT runs through a
SECURITY DEFINER function or the service-role client. SELECT is untouched — the
company picker and login resolve memberships from it.

Audit: `docs/ops/multi-tenant-audit-2026-09.md` (P0-5).
Tests: `scripts/tests/tenant-boundary.test.mjs`, which pins the vulnerability
*before* applying the migration so the fix assertion cannot pass vacuously.

## Forecast method competition (`20260918000000`)

*(Originally numbered `20260917200000`; renamed to avoid colliding with the
same prefix in PR #722.)*

`20260917140000` proves ONE method prospectively. This runs several against each
other and — the part that matters — records **which one was chosen, before the
cutoff it governs**.

`forecast_method_selections` is that record: one row per
(company, category, horizon, first cutoff it governs), carrying the evidence
window the choice was made from and every method's score over it, not just the
winner's. It is append-only, and

```sql
constraint fms_evidence_precedes_cutoff check (evidence_to < effective_from_cutoff)
```

is the whole point of the table. A competition where all four forecasts are
frozen but the pick is not is unfalsifiable: any winner can be named afterwards
and the ledger cannot contradict it. That is the exact failure mode a week of
retrospective testing kept producing.

The methods — `forecast_seasonal_naive_v1`, `forecast_run_rate_v1`,
`forecast_blend_v1`, plus the existing `Candidate_YoY_Shift_v1` — share one
signature and one return shape, so `forecast_for_method` dispatches on a name
and a method added later is one branch. Their parameters (3-month recent window,
12-month seasonal lookback, an even blend) are **conventional defaults fixed in
advance, not values searched against this tenant's history**. Searching them is
what produced a week of results that did not survive their own holdout.

Four things worth knowing before changing any of it:

- **The ledger's guarantee was generalised, not weakened.** Its provenance
  columns (`recent_demand`, `raw_ratio`, …) are specific to
  `Candidate_YoY_Shift_v1` and were `NOT NULL`, so no other method could be
  stored. They are nullable now — and the old no-look-ahead CHECK keyed on them
  would have passed **trivially on NULL**. So every method must record
  `inputs_through_date`, `NOT NULL`, bound by
  `forecast_ledger_inputs_precede_cutoff` to be strictly before its own cutoff.
  Method-agnostic, and inherited by anything added later without anyone
  remembering to.
- **The selection is written BEFORE the forecasts, and only the runner enforces
  that.** Nothing in the database can tell the two orderings apart — the
  evidence CHECK passes either way. `runMethodCompetition` in
  `scripts/lib/forecast-candidate-core.mjs` does it in that order and a unit
  test pins the call sequence. That is one of the very few guarantees here that
  is not a constraint.
- **The scorer and selector are service-role only.** They take an explicit
  company id and read that company's sales, and inside a SECURITY DEFINER
  function there is no way to tell a service-role caller from a user — so an
  `authenticated` grant would be a tenant leak dressed as a research tool. Users
  read the *result* through `forecast_method_selections`, whose RLS scopes it.
  `verify_v2_schema.sql` fails CRITICAL on either grant.
- **The monthly rollup is grained by LOCATION, and counting its rows as months
  is the mistake to make.** `sales_monthly_product_type_rollup_mv` is grouped by
  `(company, month, location_tag, channel, product_type)` — measured on
  production 2026-09-18, Youth carries 12 to 14 location rows in *every* month.
  So anything asking "are all six months of this window present" must collapse
  to one row per month first, or `count(distinct month_start)`. The shipped
  `forecast_yoy_shift_v1` does this with its `visible` CTE, which is why it was
  never affected; `score_forecast_methods` and the buy report did not, and would
  have scored and selected **nothing at all** in production while every test
  passed. The test fixture was one row per month and hid it. It now carries the
  real grain, and `forecast-method-competition.test.mjs` has a three-location
  regression category.
- **`record_forecast_candidate_run` is re-copied here from `20260917180000`.**
  `inputs_through_date` is `NOT NULL` and that function did not know about it, so
  without the copy the existing monthly job would have started failing on its
  next run, in production, silently until somebody read the Actions log. Copied
  from the *second* migration, not the first: the second dropped and recreated it
  to remove a tenant-specific default, and a create-or-replace cannot remove a
  default but can add one back. Both were caught by the test suite, not by
  reading.

The buy report (`scripts/sql/category_buy_forecast.sql`, saved report
`1143dcd9-f2f1-4165-a299-ec21952aa465`) reads the ledger for its `fwd_*` columns.
**Every one of them belongs to the method of the figure beside it**, joined on
that method — never pooled across a category. Two earlier versions of that block
were wrong in the same direction and are worth not repeating:

1. Pooling every frozen forecast the *selection* had named, discarding which
   method made each one. That measures how the selection procedure has
   performed — a real question, but not this one.
2. Comparing the displayed method to the *current* selection before allowing a
   proven status. That does not close it: six accurate `seasonal_naive_v1`
   cycles, then a switch to the run rate, and the displayed method and the
   current selection agree while the evidence belongs to neither.

A forward record can only belong to the method it measured. `governing_method`
is surfaced separately, because it says what the next cutoff will freeze, not
what the numbers on the row mean. Until cycles mature the `fwd_` columns are
**NULL, never 0**, and the record line names the method so "no record" is never
read as "no record of anything".

**The report's own arithmetic must equal the method it names.** Two errors found
on 2026-09-18, both by tracing the report's formulas against the shipped
functions rather than reading either alone:

- The live blend's seasonal term read `cum(nl-11+h) - cum(nl-11)` — one month
  late at both ends. With August complete and a six-month window that sums
  October–March where `forecast_blend_v1` sums September–February, so the figure
  displayed was a different calculation from the method whose forward record sat
  beside it. Correct endpoints: `cum(nl-12+h) - cum(nl-12)`. Note the BACKTEST's
  seasonal term was always right — the two disagreed with each other, which is
  the tell.
- The backtest's recent-velocity term read `cum(n) - cum(n-4)`, four months over
  three, **including month `n` — the first month of its own outcome**. Every
  error column the report publishes was computed by a forecast that had seen
  part of what it was scored against. On a flat 100-a-month history it inflated
  a 600-unit forecast to 700 and published 16.7% WAPE where the specified method
  scores 0%. Correct: `cum(n-1) - cum(n-4)`.

Both halves are now floored at zero and rounded the way the governed functions
round, and `forecast-method-competition.test.mjs` holds the report to an
EQUALITY against `forecast_blend_v1` / `forecast_run_rate_v1` on a seasonal
fixture, plus a flat-history zero-error check and a spike that a forecast issued
before it must under-call. Anything added to this report's formulas belongs in
that equality test.

`select_forecast_method` reads any already-frozen selection for its exact key
**before** scoring anything, and returns it. A selection is append-only, so
nothing computed afterwards can change it — and reaching for the scorer first
was a defect in its own right: a late deletion or source gap leaves today's
scores empty, and the empty-score path returned NULL and logged "NO SELECTION"
while the durable selection sat in the table. Reading first also makes a re-run
free.

Tests: `scripts/tests/forecast-method-competition.test.mjs` (real PostgreSQL via
PGlite, thirteen mutations, including the whole buy report run as a signed-in
user and held to an equality against the governed formulas).

## Guided company onboarding (`20260918120000`)

Founding a new tenant, invite-gated. Read the migration header first — it
records why each piece is shaped the way it is. The four decisions worth
knowing before touching this:

**The gate is `handle_new_user`, not the login form.** Company creation used to
run off an `org_name` key in the signup metadata. `signUp` is a public Supabase
Auth endpoint and the anon key ships in `pages/config.js` by design, so that key
was caller-controlled input — anyone could found a tenant. The branch is gone;
`pages/login.html` lost its organization field in the same change, but that is
cosmetic and the migration is the fix.

**`platform_admins`, not `owner_admin`.** Founding spends this project's
Supabase and Anthropic quota, so it is a platform act rather than a company one.
28 of 29 Baseballism profiles are membership `admin`; gating on `is_admin()`
would have handed company creation to nearly everyone, the same blast radius
that made `current_user_can_manage_comp_requests()` diverge from the AP gate. No
RPC adds a platform admin — it takes a migration or a service-role write.

**The redeem is idempotent, not merely atomic.** One `SECURITY DEFINER`
function makes it atomic for free. What atomicity does not cover is a committed
row with a lost response, and a user who presses the button again. The invite
stores `created_company_id`, and a repeat redeem by the same user returns that
company with `repeated = true`. The token is the idempotency key. A repeat
naming a different company still returns the original.

**A refused timezone beats a stored one nothing honours.**
`silo_business_today()` / `_yesterday()` now read
`company_settings.business_timezone` — the change 20260904280000 said was
needed. Ten further public functions and seven files under `scripts/` and `v2/`
still hardcode `America/Los_Angeles` (measured 2026-09-18), so
`supported_business_timezones` holds one row and onboarding refuses anything
else, naming what does not honour it. Finishing the sweep is an INSERT there
plus a test.

Also: `company_settings.default_currency` (declared) is reconciled against
`accounting_settings.base_currency` (measured from QuickBooks' trial balance) by
a trigger on **each** table that raises on divergence — one side alone is not an
invariant, since a trigger on `accounting_settings` never fires when only
`company_settings` is edited — the row cannot merge into
`accounting_settings`, whose `qbo_connection_id` is NOT NULL. And
`create_entity_with_owner` is dropped: it inserted membership role `'owner'`,
which the CHECK has forbidden since the multi-tenant work, so every call failed
`23514` and rolled back its own entity insert. Measured failing on production
before removal; its `verify_v2_schema.sql` anon-allowlist entry went with it.

Tests: `scripts/tests/company-onboarding-database.test.mjs` (real PostgreSQL via
PGlite, 47 assertions, thirteen mutations), which also executes the four new
`verify_v2_schema.sql` checks and then breaks each guard to confirm they can go
red.

Plus `scripts/tests/onboarding-concurrency.test.mjs`, which is a separate file
for a structural reason rather than a tidiness one: **PGlite is a single
connection.** It can prove a guard refuses a bad state, and it can never prove
that two sessions racing cannot assemble that state between them — which is the
shape of all three concurrency guarantees here (the invite row lock, the
profiles `FOR UPDATE`, the per-company currency lock). That suite drives two
real `psql` sessions and a control session reading `pg_stat_activity`, so the
block is observed in the server's own wait state rather than inferred from
timing. Measured 2026-09-18, each lock removed in turn: without the currency
lock a company commits with its books in USD under a CAD declaration; without
the profiles lock an administrator's deactivation is undone by the redeem it
raced; without the invite lock one invite founds **two** companies. CI runs it
against a `postgres:16` service and requires all three mutations to go red.

Do not add a concurrency assertion to the PGlite file. It would exercise the
sequential case and be credited as coverage of the concurrent one.


### Cycle-1 review corrections (PR #724)

Five findings, all valid, all fixed in one batch. Three are worth carrying
forward as rules rather than as changelog:

- **Founding must not write the global profile fields for a user who already
  belongs to another org.** `profiles.role`/`department` are the legacy GLOBAL
  fields, and `can_manage_journal_entries()` admits
  `p.department in ('finance','exec')` on its own — no membership check. So
  `department = 'exec'` written while founding company B is journal-entry
  authority inside company A. `accept_org_invite` already had the guard
  (`v_has_other_org`); this now matches it. Per-company authority comes from
  the membership row.
- **`create or replace` RETAINS existing grants.** Production grants `anon`
  EXECUTE on `silo_business_today()`/`_yesterday()`. Marking them SECURITY
  DEFINER would therefore have created two anon-reachable definer functions —
  and this migration's own new "Definer functions reachable by anon" check
  would have gone CRITICAL the moment it was applied. They stay INVOKER (only
  `silo_business_timezone()` needs definer rights) and lose the anon grant.
- **A fixture looser than production reports violations the database does not
  have.** `onboarding-db-bootstrap.sql` now mirrors production's real anon
  grants: kept on `can_manage_journal_entries` / `handle_new_user` /
  `is_entity_member` (all allowlisted), revoked on `active_company_id` /
  `is_exec_or_owner` / `set_active_company`. Same correction `20260918000000`'s
  fixture needed.

The two browser-side findings — `supabase-js` resolving `{ data: null, error }`
rather than throwing, and the emailed auth callbacks dropping `next` — are
covered by `v2/tests/unit/onboarding-callbacks.test.js`.


### Cycle-2 review corrections (PR #724)

Two findings, both valid, both fixed.

- **`profiles.is_active` is global too, and the cycle-1 fix stopped one column
  short.** Preserving `role`/`department` for a multi-org founder while still
  writing `is_active = true` left the same escalation in its most direct form:
  deactivation does not remove memberships, so an account disabled by company A
  could redeem a legitimate company-B founding invite and have A's
  deactivation undone — every authorization helper gates on that one column.
  A disabled account is now refused outright, and `is_active` is preserved for
  a multi-org founder as well. Refusing beats founding-without-reactivating: an
  account somebody disabled should not be acquiring tenants either, and a
  silent half-success is the harder state to reason about later.
- **Two guards are not an invariant unless they serialise.** Starting from
  declared USD with no books, one transaction can move the declaration to CAD
  and read "no books", while another inserts USD books and reads the
  still-committed USD declaration; both BEFORE triggers pass and both commit.
  Both now take `pg_advisory_xact_lock` on one shared per-company key before
  reading. The interleaving is NOT demonstrated by the suite — PGlite is
  single-connection — so the suite asserts both functions still take the lock,
  on the same key, and the migration header says plainly that the race is
  argued rather than measured.


### Third-cycle corrections (PR #724, self-directed)

The cycle-2 fixes were themselves unreviewed — the automated budget was spent
producing them — so they got an explicit adversarial pass. Five more findings,
three of which no earlier cycle had raised:

- **A guard on UPDATE only is not a guard.** `check_declared_currency_matches_books`
  fired `before update of default_currency`, so an INSERT contradicting existing
  books was accepted — and that is the state EVERY pre-migration company is in:
  `accounting_settings` already carries a currency, `company_settings` has no row,
  and this migration backfills none. The first declaration written for such a
  company is an INSERT, the one path the invariant was not watching. Now
  `before insert or update`, keyed off `TG_OP`.
- **A two-layer guard can hide its inner layer from the tests.** With the
  disabled-account refusal in place, no disabled account reaches the profile
  upsert, so the assertion about what that upsert preserves could not fail —
  coverage in name only. The inner layer is now exercised under
  `ONBOARDING_MUTATION=refusal-only-removed`, and the test runs BEFORE the
  refusal test so a mutation stripping the outer layer reaches it. Each layer
  now has a mutation that fails its own assertion.
- **Time-of-check/time-of-use on `is_active`.** The read took no lock while the
  upsert's fallback arm wrote a literal `true`, so a concurrent
  `admin_update_profile(..., is_active => false)` was undone. That is the
  unclaimed-profile branch — precisely what any admin may edit. The read is now
  `for update`.
- The refusal moved above the idempotent-retry branch, which bypassed it (no
  escalation — every helper gates on `is_active` — but the RPC should give a
  disabled account one answer).
- Advisory keys use `hashtextextended(..., 0)` like `20260912052930`'s Plaid
  locks, not `hashtext` (int4) crowding the same shared space at a quarter of
  its width.

Also removed: the expired-invite `status = 'expired'` UPDATE, which the `raise`
on the next line rolled back. It read like bookkeeping and never persisted;
expiry is derived from `expires_at` everywhere it is shown.

## Usage billed monthly on the card (`20261130043000`)

`migrations/20261130043000_billing_usage_invoicing.sql` is what makes metered
AI usage reach a customer's card. **It changes nothing about metering.** Usage
has been priced and recorded on every operation since `20261001120000` --
1,019 of them -- with nothing charged, because `ai_billing_settings.mode` is
`'shadow'`. Shadow is exactly right for postpaid (price and record, hold
nothing), so the mode is untouched and none of the credit machinery is read or
written. `'enforce'` remains what it always was: the PREPAID path, holds
against a balance, never used (0 ledger rows, 0 accounts, 0 grants).

What it adds is one switch per workspace and a daily record of what was billed:

- `billing_usage_settings` — `enabled` (no row means not switched on) and an
  optional `monthly_ceiling_micros`. Set through `billing_usage_set()`, which an
  owner or admin of that workspace calls. The ceiling PACES the bill: a day over
  it is recorded `held` and its whole amount carries forward, so charges wait
  and are never forgiven. That is a different thing from Affiliate Studio's own
  monthly cap (`20261125040000`), which stops the WORK happening.
- `billing_usage_postings` — one row per `(company_entity_id, usage_date, line)`,
  which is the primary key and so the idempotency key: a retried night, a double
  invoke and a replayed workflow all land on the row already there, and
  `billing_usage_record()` answers `repeated` without touching Stripe. `line` is
  `'ai'` or `'affiliate_studio'` (the Studio line is `feature =
  'affiliate_research'`, kept apart because Affiliate Studio reads as one thing).
  **`billing_usage_nothing_lost` is the constraint to know about**: `micros +
  carried_micros = cents * 10000 + remainder_micros`. Usage is metered in micros
  and billed in cents, so most days do not divide; what does not divide carries
  to the next day, and the invariant is in the schema rather than in the code
  that writes it.

- `billing_usage_attempts` — one row per `(company_entity_id, usage_date, line)`
  while a night is in the middle of sending that day to Stripe, written BEFORE
  the create and deleted by `billing_usage_record()` in the same transaction as
  the posting. So "a row here and none in `billing_usage_postings`" is durable
  evidence that Stripe may be holding an invoice item nobody wrote down, and
  `first_attempt_at` is how far back the night's Stripe search reaches.
  **`first_attempt_at` is never moved** — `billing_usage_attempt_note()` bumps
  `attempts` and `last_attempt_at` only, because moving the first one forward on
  each retry is exactly how an orphaned item would age out of reach. No RLS
  policy and no grant for either browser role: it is the night's own record, and
  a client that could write it could send the night searching the wrong window
  or none. Both heuristics that tried to do without it failed in opposite
  directions — a search reaching back to the usage day cannot finish for a
  workspace catching up months of usage, and a search reaching back a fixed
  number of days ages the orphan out once a fault outlasts the window.

The functions, all service-role only except the last two:

- `billing_usage_next_day(company, line, as_of)` — the one definition of which
  day a line bills next: the oldest day that is OVER in the workspace's own
  timezone, after everything already billed, that has usage or a carry worth a
  cent. Days with neither are skipped rather than written down. Both the night's
  list and the recorder that enforces it call this, so "the next day due" cannot
  mean two things.
- `billing_usage_day_plan(company, line, as_of)` — **the one place money is
  worked out**: the day, what came in, what carried, the cents to charge, what
  carries on, and whether the ceiling holds it. Both the night's list and the
  recorder call this. If the recorder had its own copy, the STATUS would be a
  decision its caller makes, and a caller that said `posted` about a day the
  ceiling holds would charge it anyway.
- `billing_usage_next_due(company, as_of)` — the plan per line plus the Stripe
  facts a create needs (customer, currency, period). Only closed days, which is
  what makes the answer immutable under its caller.
- `billing_usage_record(company, day, line, status, invoice_item, note, as_of)` —
  writes it down. The caller supplies the Stripe invoice-item id and nothing else
  that matters: the day, the amounts and the status all come from
  `billing_usage_day_plan()`, and `status` is only CHECKED against it. A caller
  that claimed `posted` about a held day, or named a day out of turn, is refused
  rather than believed — out of turn matters because the night only walks
  forward, so a day written early is a day never billed.
- `billing_usage_attempt_seen(company, day, line)` /
  `billing_usage_attempt_note(company, day, line, cents, at)` — read the attempt
  record, and write it. `seen` answers null in every ordinary night, which is
  what keeps the Stripe search off the normal path entirely; `note` must succeed
  before anything is created, because a create with no row behind it is an item
  nothing can find again. `at` exists so a test can hold two clocks over one
  retry; it sets the timestamps on the first attempt only.
- `billing_usage_companies()` — the workspaces a night visits: switched on, with
  a Stripe customer and a live subscription.
- `billing_usage_summary()` / `billing_usage_set(enabled, ceiling_usd)` —
  `authenticated`, for `/v2/billing.html`: what is on this invoice per line, what
  is measured but not billed yet, what a ceiling is holding, and the switch.
  Customer dollars only; no provider cost, rate or multiplier.

The night itself is `supabase/functions/billing-usage-post/` driven by
`scripts/billing-usage-post.mjs` from `.github/workflows/billing-usage-post.yml`
(09:40 UTC, after yesterday has closed in Pacific). The function holds the
Stripe secret so Actions never needs a second copy of a key that can charge
customers, creates a PENDING invoice item (which rides the next renewal rather
than charging separately), and sends Stripe an idempotency key built from the
workspace, line and day.

Requires `20260919120000` (`billing_subscriptions`) and `20261001120000`
(`ai_credit_reservations`).

## The pay gate: a seven-day trial, then Billing (`20261129213000`)

`migrations/20261129213000_pay_gate_trial.sql` turns `is_entitled` from a
display fact into a gate. Before it, paying SILO was voluntary and nothing in
the product cared.

| Table / function | What it is |
|---|---|
| `billing_gate_defaults` | Singleton: `trial_days` (7) and `gate_new_companies`. The trial length is **data**, so changing it, or switching the gate off for new signups, needs no deploy. |
| `billing_company_gate` | One row per company: `billing_required`, `trial_started_at`, `trial_ends_at`. **No row means not gated** — that is how every company created before the gate stays open, with no date and no company list in code. |
| `billing_gate_for_new_company()` | Trigger on `entities`, so a company created by any future path is gated without that path remembering to. |
| `billing_entitlement()` | The ONE answer: `subscribed` / `not_required` / `trialing` / `payment_issue` / `locked`, with `days_left`. SECURITY DEFINER, because the lock has to reach a member who cannot read `billing_subscriptions` at all. Returns no amount, price or Stripe id. |
| `billing_set_company_gate()` | `is_platform_admin()` only — a tenant admin must not lift their own wall. Exempt a workspace, extend a trial, or bring a grandfathered company in. `trial_started_at` is never rewritten. |
| `billing_trial_end_for_checkout()` | Service role only. The remaining trial end, which `stripe-billing` passes to Checkout as an **absolute** `trial_end`, so subscribing on day 3 of 7 still bills on day 7 and waiting buys no extra free days. Inside 48 hours the handler drops the trial, because Stripe refuses one that close and a refused checkout at the moment someone is paying is the worse failure. |
| `billing_ungated_companies_v` | Platform admin only: who the gate does not cover, so a trigger miss is visible rather than silent. |
| `billing_company_gate.billing_source` | Which rail bills the workspace: `stripe` (signed up on the web) or `shopify` (installed from the Shopify App Store, billed by Shopify App Pricing). Set once by the path that CREATED the workspace and never moved automatically — connecting a Shopify store is not a billing event. No row, or no value, reads as `stripe`. 20261203050000. |
| `shopify_found_company_from_install()` | Founds a workspace for a merchant who installed SILO from the Shopify App Store and belongs to none, and sets `billing_source = 'shopify'` in the same transaction. SECURITY DEFINER, `service_role` ONLY — the one-time install claim held by `shopify-install-claim` is the authorization, and founding must never be something a browser can ask for (20260918120000). Refuses an expired claim, a disabled account, an unsupported timezone, a non-code currency, and leaves the global `profiles.role`/`department` of anyone who already belongs to another company alone. Does NOT connect the store; the caller then calls `shopify_claim_pending_install()`. 20261203220000. |
| `ai_credit_open()` / `billing_usage_day_plan()` | Both follow the BILLING RAIL since 20261203234500. A shopify-rail company (`billing_source_for_company() = 'shopify'`) is PRICED but never enforced: it has no Stripe subscription, so no included grant, and it cannot top up (a card charge is the off-platform charge Shopify's requirement 1.2.1 refuses), so under `mode = 'enforce'` it would be refused `insufficient_credit` on every AI call. Not enforcing is not free -- `billing_usage_day_micros()` bills an unenforced reservation from `computed_charge_micros`, which is the figure `billing-usage-post` sends to Shopify App Pricing; enforcing credit AS WELL would charge twice. `billing_usage_day_plan()` measures the monthly ceiling against the Shopify billing cycle when there is no Stripe period, which a null period had turned into a lifetime ceiling. 20261203234500. |
| `billing_source_for_company()` | The one answer to "which rail", defaulting to `stripe`. Every Stripe edge function asks it first and refuses a `shopify` workspace: an App Store app may not charge off platform (1.2.1) or offer a payment path outside Shopify checkout (1.1.2, 1.1.7). |
| `shopify_app_subscriptions` | Mirror of what Shopify says about a workspace's app subscription: status, plan, trial end, current cycle, shop id. Written only from a Shopify payload or answer, never from what SILO believes happened. Only `ACTIVE` entitles; a mirror nobody could refresh for 26 hours reports `unknown` and locks nobody. |
| `shopify_app_subscription_upsert()` | Service role only: the one write path for that mirror. Refuses to guess — a shop no live public-app connection claims, or one claimed by two workspaces, comes back unapplied. |
| `shopify_billing_companies()` | Service role only: the shopify-rail workspaces and their shops, for the nightly reconcile (`scripts/shopify-billing-reconcile.mjs`). |

Two deliberate decisions. **`past_due` does not lock** — Stripe is still
retrying the renewal and its own dunning handles it better than a wall;
`unpaid`, `canceled` and `incomplete_expired` are Stripe giving up, and those
lock. And **the lock is UI, not RLS**: `v2/billing-gate.js`, loaded by the
chrome, draws a banner while trialing and a wall after. A pay wall is a
commercial rule, not a permission — a locked tenant's data is still theirs —
so the gate fails open if the module or the RPC fails, and RLS is untouched as
the security boundary. The way to pay (Billing, the workspace picker,
onboarding) is never walled.

## Stripe: subscription billing and Connect invoicing (`20260919120000`)

`migrations/20260919120000_stripe_billing_and_connect.sql` adds two Stripe
surfaces that share a vendor and nothing else.

| | Who is the merchant | Who pays | Tables |
|---|---|---|---|
| **Billing** | SILO | the tenant company | `billing_plans`, `billing_subscriptions`, `billing_invoices` |
| **Connect** | the tenant | the tenant's own customer | `stripe_connect_accounts`, `stripe_invoice_customers`, `stripe_invoices`, `stripe_invoice_lines` |

Money on the Connect side never touches SILO's balance, and SILO stores no key
for a tenant: Connect **Standard** means the client owns the account, keeps
their own Stripe dashboard and carries their own dispute liability, and every
call is the platform secret key plus a `Stripe-Account` header.

### The five properties worth knowing before changing any of it

1. **Every table is a read-only mirror.** There is no INSERT/UPDATE/DELETE
   policy on any of them and no write grant to `authenticated`. Rows arrive
   only through the SECURITY DEFINER `stripe_sync_*` functions, called by an
   edge function from an object Stripe returned. A client-writable row would be
   an invoice SILO claims to have sent and Stripe has never heard of — the same
   stance Card Coding takes toward QuickBooks.
2. **The two surfaces cannot be crossed.** `stripe_resolve_event_company()` is
   the single definition of who owns a webhook: connect events resolve by
   account id, platform events by customer id, and a *platform* event carrying
   an account id **raises** rather than being attributed (that is what crossed
   endpoint secrets look like, and attributing it would file a tenant's own
   sales as SILO revenue). A composite FK to
   `(company_entity_id, stripe_account_id)` makes an invoice that names one
   company and another's Stripe account unrepresentable.
3. **An older fetch never overwrites a newer one.** Stripe does not order
   webhooks. Each sync stamps `stripe_synced_at` with the time of the *fetch*
   and returns early on anything older; the `stripe_drop_stale_sync` BEFORE
   UPDATE trigger repeats the test for a writer going round the functions (the
   service role bypasses RLS, so a policy could not be that backstop).
4. **A retried create does not invoice a customer twice.**
   `stripe_invoice_requests` records a caller-minted `request_id` *before*
   Stripe is called; a repeat returns the first attempt's object. Stripe's own
   `Idempotency-Key` is sent too, but it only covers a retry that reuses the
   key — not the reload that mints a fresh uuid, which is the retry that
   actually happens. Same mechanism as `platform_invites.created_company_id`.
5. **`can_manage_client_invoices()` is deliberately narrower than
   `is_admin_user()`** — owner_admin, profile owner, or department
   finance/exec. 28 of 29 Baseballism profiles are membership `admin`; reusing
   the common gate would let nearly the whole company bill real customers.
   Committing the company to a SILO plan is narrower still: the billing edge
   function requires `is_owner_admin_of_active_company()`.

### Vocabularies

Stripe-owned status columns (`stripe_invoices.status`,
`billing_subscriptions.status`) carry **no CHECK constraint**. Stripe can add a
value at any time and a CHECK would then refuse the sync, freezing the mirror
on the previous state while Stripe moved on. SILO-owned vocabularies
(`billing_plans.billing_interval`, `stripe_webhook_events.status`,
`stripe_invoice_requests.action`) keep theirs.

Amounts are **integer minor units** with the currency beside them, as Stripe
sends them — `numeric(14,2)` would add a rounding step at every boundary and is
simply wrong for zero-decimal currencies (JPY `500` is ¥500, not ¥5.00). Both
pages format via `Intl`, which knows each currency's exponent.

### Deploying

The migration alone does nothing: four edge functions (`stripe-webhook`,
`stripe-billing`, `stripe-connect`, `stripe-invoice`) and four secrets are
required, and two Stripe webhook endpoints have to be registered. See
[docs/ops/stripe.md](../docs/ops/stripe.md).

Regressions: `scripts/tests/stripe-billing-database.test.mjs` (42 assertions,
eight mutations) and `scripts/tests/stripe-edge-logic.test.mjs`, both in
`sync-tests.yml`.

## Customer accounts — `20260919140000_customer_account_onboarding.sql`

SILO's first **native customer master**. The four customer-shaped things that
existed before it are all mirrors or the wrong party: `ar_customers` is derived
from a Google Sheet by name and has no address or tax fields, `quickbooks_customers`
and `stripe_invoice_customers` are read-only mirrors with no client write policy,
and `factories` is the supplier directory. The accounting foundation has a chart
of accounts and no parties at all.

So `customer_accounts` carries an `account_type` (`wholesale` today) rather than
being a wholesale table with a boolean, and it **links out** to all three mirrors
without ever writing into them.

Three separations are the design, and each has a mutation covering it:

- **Tax data is not directory data.** `customer_account_tax_profiles` (EIN,
  resale id, certificate path) is gated by `can_manage_client_invoices()`, while
  the directory is readable by any active member. The `customer-account-files`
  storage policy keys its `EXISTS` on the tax profile, so the certificate
  inherits the narrow gate rather than the directory's.
- **Requested terms are not approved terms.** `requested_payment_terms` is
  applicant-supplied; `approved_payment_terms` / `credit_limit` / `price_tier`
  are written only by `approve_customer_account()`.
- **"Same as" is a pointer, not a copy.** CHECK constraints bound the chain to
  `billing → shipping → business`, so no cycle is representable and
  `customer_account_addresses_resolved_v` is two joins rather than a recursive CTE.

Onboarding is public and token-gated (`customer_account_invites`, RLS deny-all,
RPC-only, like `org_invites`). The 14-day onboarding token is **consumed** at
submission, which issues a 2-hour `card_setup` continuation in the same
transaction — the link that lives in an inbox is not the link that can open a
payment-method capture.

### Deploying

The migration alone does nothing. Deploy `customer-onboarding`, **redeploy
`stripe-webhook`** (it gained `connect_setup` routing for setup-mode Checkout),
add `checkout.session.completed` and `checkout.session.expired` to the **connect**
webhook endpoint in Stripe, then uncomment the Customers row in `v2/nav-config.js`.
See [docs/ops/customer-onboarding.md](../docs/ops/customer-onboarding.md).

Regressions: `scripts/tests/customer-onboarding-database.test.mjs` (60
assertions, 13 mutations) and `scripts/tests/customer-onboarding.test.mjs` (31
scenarios, 10 mutations), both in `sync-tests.yml`.

## Workspace Settings administration — `20260920120000_workspace_settings_admin.sql`

Four SECURITY DEFINER functions behind the Workspace Settings area
(`/v2/settings-company.html`, `/v2/settings-team.html`) and Silo Admin
(`/v2/platform-admin.html`). No new tables, no new role vocabulary: the roles
are `entity_memberships`' own `owner_admin` / `admin` / `member` / `viewer`.

- **`set_workspace_member_role(user, role)`** — the reason this migration
  exists. Changing a role previously meant `admin_update_profile()`, which
  writes the **global** `profiles.role` as well as the membership. That column
  is not per-company and gates read it alone —
  `can_manage_journal_entries()` admits on `p.role` / `p.department` with no
  reference to the active company — so an admin of company B could change what
  somebody may do inside company A. This writes the membership always and the
  global profile **only when the target belongs to no other organization**, the
  same rule `accept_org_invite` and `redeem_platform_invite` already follow.
  Only an owner grants or removes `owner_admin`, and a workspace can never be
  left without one (nothing in the product could put one back). **That last
  check is check-then-act across two DIFFERENT rows** — the target membership
  is locked, the owner count is not — so this and `remove_workspace_member`
  take **one shared per-company `pg_advisory_xact_lock`** before counting, the
  same mechanism and reasoning as the per-company currency lock in
  `20260918120000`. One key across both, not one per function: self-demotion is
  allowed on purpose, so two owners can each step back with no overlapping row
  lock at all, and a per-function key would still leave "one owner demoted
  while another is removed" open. Measured rather than argued — without it, two
  real connections leave the workspace with **zero** owners.
- **`remove_workspace_member(user)`** — removing somebody from *one* workspace
  had no implementation. The nearest thing, `admin_update_profile(p_is_active
  => false)`, sets a global flag and locks the person out of every company they
  belong to. This deletes one membership, revokes their pending invite here (a
  live link in an inbox is a way straight back in), repoints their
  `active_company_id`, and deactivates only a profile left with no membership
  anywhere — which would otherwise be an "unclaimed" profile any admin of any
  company may adopt. Refuses self-removal and the last owner.
- **`set_workspace_company_name(title)`** — `entities` carries one policy,
  `entities_select_member`, and no UPDATE policy at all, so a company could not
  be renamed from the product. An UPDATE policy would be the wrong fix: RLS
  cannot scope to columns, so it would also hand the browser `entity_key` and
  `meta` (which holds `nav_profile`). A definer function writing one column is
  column-scoped by construction.
- **`platform_list_companies()`** — every tenant, for Silo Admin.
  `is_platform_admin()` only, deliberately not `is_admin_user()` (which passes
  for any membership `admin`) and not "any owner_admin". Returns operational
  facts — member and owner counts, declared settings, plan status, last
  successful sync — and no tenant business data.

Verify: the `Workspace membership administration` check in
`verify_v2_schema.sql`, which also fails if a client write grant is ever
restored on `entity_memberships` — these functions are the only write path.

Regressions: `scripts/tests/workspace-settings-database.test.mjs` (16
assertions, 7 mutations), `scripts/tests/workspace-settings.test.mjs` (7
navigation suites), and `scripts/tests/workspace-settings-concurrency.test.mjs`
(two real PostgreSQL connections; skips loudly without a server, and CI sets
`SILO_PG_REQUIRED=1` so an absent one fails rather than passing quietly). All
three in `sync-tests.yml`.

## entities: remove client UPDATE — `20260920130000_entities_update_lockdown.sql`

Found by the verify check that shipped with `20260920120000`, the first time it
ran against production. Not caused by it — the check is simply the first thing
that ever looked.

`entities` carried two permissive UPDATE policies, `entities_update_member` and
`entities_update_access`, both resolving to `is_entity_member(id)` — which has
no role filter. RLS cannot scope to columns, so **any member of a company, a
`viewer` included, could rewrite its own row entirely from the browser**:
`title`, `entity_key`, `meta`, `entity_type`.

**Bounded to the caller's own tenant.** `is_entity_member` is false for every
other company's row, and isolation everywhere else keys on
`company_entity_id`, not on anything writable here. So this is privilege
escalation *inside* a company — a viewer performing an owner's act — not a
cross-tenant read or write. It is not the `entity_memberships` hole
`20260917220000` closed, which handed out `owner_admin` of an arbitrary
company.

What it reached: `entity_key` and `meta.nav_profile` are what
`resolveNavProfile()` reads to decide **whose menu** a company is served, so a
member could serve themselves the grandfathered sidebar (no data follows —
RLS still scopes every query); `title` had just been made owner-only through
`set_workspace_company_name()`, which was the right path and not the only one;
and `entity_type` away from `'company'` breaks the caller's own company
resolution.

Nothing legitimate used the policies. Every write runs through a SECURITY
DEFINER function (`handle_new_user`, `redeem_platform_invite`,
`set_workspace_company_name`) or the service role, and neither is affected by
a policy or a grant on `authenticated`. The only client references are reads.
The grant is revoked as well as the policies dropped, so a future permissive
policy added in good faith cannot reopen it alone.

`entities_insert_active_user` is deliberately left alone — a row with no
membership can never become anyone's active company, so it is litter rather
than escalation, and narrowing INSERT is its own decision.

Regressions: `scripts/tests/entities-update-lockdown.test.mjs` (7 assertions,
2 mutations). It **builds the production policies first and asserts the hole
exists**, so closing it proves something; and because either layer alone
refuses the write, the two are pinned structurally against `pg_policy` and
`has_table_privilege` rather than through behaviour.

## Entity admin gate scoped to the entity — `20260920160000_entity_admin_gate_company_scope.sql`

Found by impersonating the newly invited BlockayOps admin against production
(2026-09-20), as the last step of the Workspace Settings acceptance walkthrough.
Operational isolation held — 0 Baseballism payment requests, POs or launches,
and `profiles` correctly returned only the two BlockayOps members — but
`entities` returned **all three tenants**.

```sql
is_owner_admin(): exists (select 1 from entity_memberships m
                          where m.user_id = auth.uid()
                            and m.role in ('owner','admin'));
```

No `entity_id` predicate. It asks "do I hold an owner/admin membership
**anywhere**" and then answers true for **every** company. `20260913054723`
diagnosed this exact root cause and fixed it for `profiles`; the function
stayed in place for everything else, and this is the rest of it.

**Two reachable consequences.** It gated `entities_select_access` through
`can_access_entity()`, so any admin could list every tenant with its
`entity_key` — disclosure of who else uses SILO, and 28 of 29 Baseballism
profiles are membership `admin`. And it was the **entire qual** of
`entities_delete_admin_only`, with DELETE still granted to `authenticated`
(`20260920130000` revoked UPDATE only).

**On the delete, precisely.** Deleting Baseballism would in fact fail: ~70
child FKs are `NO ACTION` and populated (`profiles`, `po_headers`,
`sales_by_day`), so the statement aborts atomically. That is accidental
protection, not design. A tenant founded last week has no rows in those tables
and ~70 *other* FKs are `CASCADE` — `company_settings`, `entity_memberships`,
`shopify_connections`, `billing_subscriptions`, `stripe_connect_accounts`,
every `customer_account*`. Not verified by deleting anything: entity triggers
reach `notify-slack` through `pg_net`, which is not transactional, so even a
rolled-back probe would fire.

**The same stale vocabulary fails the other way too.** Per-company roles are
`owner_admin | admin | member | viewer` since `20260714232106`, and `'owner'`
matches no production row (measured: 33 `admin`, 3 `owner_admin`, 2 `member`).
So `is_entity_admin` — correctly scoped, and the sibling policy on all four
affected tables — excluded **every owner_admin from their own company**. Both
gates are corrected to `('owner_admin','admin')`.

**What changed.** `can_access_entity()` loses the wide branch (its remaining
branches are all row-specific). The four policies built on the wide gate are
retired; each table already carried a correctly scoped `is_entity_admin(...)`
sibling, so they were pure widening duplicates — and policies are OR'd, so
fixing the function alone would not have closed it. The author/uploader clauses
on `entity_comments` and `files` are *not* duplicates and are preserved on
their own. `is_owner_admin()` is then dropped rather than corrected: a
zero-argument "am I an admin" helper cannot be scoped to a row, so the next
caller would reintroduce the hole. Scoped callers have `is_entity_admin(uuid)`;
"owner of the company I am active in" has `is_owner_admin_of_active_company()`.

**INSERT and DELETE are revoked** on `entities`. `20260920130000` revoked
UPDATE for the reason that a company is not a row a browser edits; DELETE is
the same argument with a worse outcome, and INSERT is the same argument
pointing the other way — `entities_insert_active_user` admitted any active
user, which would let a browser found a tenant outside the platform-invite flow
`20260918120000` exists to enforce. Safe because every legitimate writer is
SECURITY DEFINER and so is unaffected by a table grant (`redeem_platform_invite`,
`handle_new_user`, `set_workspace_company_name`), and no client code writes this
table at all.

Verified by `scripts/tests/entity-admin-gate-scope.test.mjs` — 12 assertions,
six mutations. The fixture builds the wide gate and all four policies before
applying the migration, and its delete assertions use a *young* tenant, because
asserting against Baseballism would pass whether or not the fix is present.
`verify_v2_schema.sql` gains **Entity admin gate is company-scoped**, confirmed
CRITICAL against production before the migration was applied.

### Canned report accuracy — 20260920075344

Updates 16 existing global report definitions in place; IDs, output aliases,
query index and private copies remain stable. Removes hidden PO-history stock
filters, separates on-hand from incoming cover, requires complete zero-sales
evidence, includes paid attribution on zero-spend days, and preserves missing
marketing measures as NULL. Sales totals use the canonical de-duplicated view;
orders use company-local date boundaries. Relative defaults are resolved by
the company-calendar parameter support in v3.

Deploy the frontend **before** applying the migration, then run the schema
verifier and `run_report_tieouts()` as the relevant tenant. Strict checks can
flag existing source/rollup staleness; they do not repair ingestion. No new
secrets, functions, policies or source-data writes. See
`docs/ops/canned-report-accuracy.md` and the isolated database test.

## Channel scope resolves from locations — `20260920190000` + `20260920180000`

Five deployed RPCs scoped themselves to the online store with a hardcoded
`location_tag = 'online'`, at seven sites (`wow_report` ×3, `wow_data_through`,
`wow_kpi_compare`, `wow_online_shop_domains`, `wow_paid_media_reality`).

**Why it is a multi-tenant bug and not a style problem.** Measured 2026-09-20
across the three live tenants: Baseballism has 27 locations (1 online, 26
retail, 1 wholesale); Test Company has 2, both retail, and **no online store at
all**; BlockayOps has no `locations` rows. So for tenants two and three the
literal matches *nothing*, every Marketing figure comes back empty, and the
page draws that as zero — indistinguishable from a bad week.

**Why there is no new table.** A first draft added a `location_channel_map`,
on the belief that nothing maintained `locations.store_type`. That is true of
the Shopify sync (it only *reads* `locations`, for id mapping) but **not of the
app**: `/v2/integrations.html`'s location mapper has always written
`store_type` from a constrained select — `online`, `retail`, `outlet`,
`pop_up`, `warehouse`, `wholesale`. A new table would have been a *second*
admin control for one fact, which is the drift being removed. `store_type`
stays the source of truth; what was missing was a named way to read it as a
channel.

Three functions do that: `silo_location_slug(text)` (the sync's `slugify()`,
previously inlined by hand in `v_marketing_mer_daily`, the ownership reports
and one tie-out), `silo_location_channel(text)` (store_type vocabulary →
channel; **NULL means unclassified**, never silently `other`) and
`silo_channel_location_tags(text)` → `text[]`.

The array return is deliberate: a set-returning function in a `WHERE` clause
carries the planner's default 1000-row estimate, the trap `wow_window()` needed
`ROWS 1` for. A STABLE scalar is evaluated once and `= any(...)` still uses the
`(company_entity_id, location_tag, day_date)` btree indexes. It is not filtered
on `is_active` — a closed store's history is still retail revenue.

**An empty channel is "not configured", never "sold nothing".**
`wow_channel_status(text)` reports `configured` plus the sold-from locations
that carry no store type at all; `/v2/wow-report.html` and the Integrations
location panel both render that instead of a zero.

**Both migrations refuse rather than guess.** `20260920190000` asserts, per
company, that the derived online set equals the set the literal matched
(verified: Baseballism `{online}` = `{online}`, the other two `{}` = `{}`), so
it cannot restate a published number. `20260920180000` rewrites the *deployed*
bodies by string replacement — the method from `20260901120000` /
`20260901140000`, because several of these have been edited in place and the
repo text is not what runs — asserting each function's site count (3,1,1,1,1)
and that every literal is a `location_tag` predicate before touching anything.

`verify_v2_schema.sql` gains a check that fails CRITICAL if the literal returns
anywhere in `public`, if any of the five stops resolving, if a `store_type` the
Integrations select offers maps to no channel, or if a resolver is
anon-reachable. Verified the check fires: the regex matches exactly those 5
functions before the fix.
## Per-tenant notification sender — `20260920190000_notification_reply_contacts.sql`

Agreed with Blake 2026-09-20. The target:

```
From:     Baseballism - SILO <notifications@get-silo.com>
Reply-To: the tenant's own contact for that kind of notification
```

**Why this could not be configuration.** All ten mail edge functions held one
global constant, `SILO_MAIL_FROM`, defaulting to
`SILO <noreply@silo-baseballism.com>` — and **nine of the ten set no `Reply-To`
at all** (only `payment-request-forward-melio` did). One env string cannot carry
one company's name on one email and another's on the next, so the sender
identity is resolved at send time from the company rather than configured.

**`resolve_notification_sender(company, purpose, actor_email)`** is the one
definition of both halves. The display name is the tenant's; the address stays
SILO's, because the From domain must be one SILO authenticates for SPF/DKIM.
`Reply-To` carries no such constraint — which is exactly why the split works.

**The fallback chain is the point**: purpose → `general_ops` → the person who
triggered the notification → an owner-admin → nothing. **Never a SILO address.**
Omitting `Reply-To` looks harmless and silently routes every reply about an
invoice to `notifications@get-silo.com`; `support@get-silo.com` is for platform
support only. `reply_to_source` records which rung answered, so the Notifications
tab can say *why* a blank row still reaches someone.

**A database function, not a `_shared/` TypeScript module.** `_shared` sits
outside each function directory and `deployment-drift-check.yml` diffs each
*deployed* function against the repo, so a cross-directory import risks showing
all ten as permanently drifted. It also puts the logic where the data already
is, and makes it testable without deploying anything.

**The resolver re-checks the caller.** It is SECURITY DEFINER, it takes a
company id, and it is granted to every authenticated user — which is an RLS
bypass unless it checks memberships itself. Without that, a member of company A
could pass company B's uuid and read B's configured reply address, and B's
owner-admin email out of the fallback. Found by the independent review on
PR #745 and reproduced against two synthetic tenants; it is the same shape as
the unscoped `is_owner_admin()` gate closed the same day in `20260920160000`.
`auth.uid()` is NULL for the service role, which is how all ten mail functions
call it, so the sending path is unaffected and only browser sessions are held to
their own memberships.

**`company_notification_contacts`** holds one address per purpose per company —
one, not a list, so a tenant-controlled group address keeps staff changes out of
SILO. Read: any active member. Write: `is_admin_user()`, matching Integrations
rather than the owner-only rename.

The From display name is **sanitised**: a company title carrying a quote, comma,
angle bracket or CRLF would otherwise split the header.

Verified by `scripts/tests/notification-sender.test.mjs` — 10 assertions, 4
mutations, all caught, including `fallback-to-silo`. `verify_v2_schema.sql`
gains **Notification sender resolves per tenant**, which fails if the resolver's
fallback can ever name a SILO domain.

## Open wholesale applications — `20260921120000_open_customer_applications.sql`

The second door into `customer_accounts`. Until now the only way in was an
emailed, email-bound, single-use invite that created the row up front; the
public page filled in a row that already existed. This adds one shareable URL
per company — `/v2/customer-onboarding.html?apply=<entity_key>` — where the
SUBMISSION creates the account.

Three things carry the safety:

- **`company_settings.open_customer_applications`, default FALSE.** A public
  endpoint that creates rows is not something every tenant should get because
  a migration ran. Invite links are unaffected by the switch.
- **A closed company and an unknown one answer identically** (no row), so the
  endpoint cannot be used to enumerate which tenants exist.
- **One live application per email per company**, exactly as the invite path
  enforces — raised as `open_duplicate` so the page can explain it rather than
  surfacing a constraint violation.

It also factors the two halves both doors share into
`apply_customer_account_payload()` (what a submitted application writes) and
`issue_customer_card_setup_token()` (the 2-hour card continuation).
`submit_customer_account` keeps its signature and behaviour and now calls
both. A second copy of those inserts would have drifted the moment either
door gained a column, and the drift would have been invisible — the same
reasoning as `card_coding_effective_lines`.

`customer_accounts.source` (`invite` | `open_link`) records which door an
application came through. `created_by` cannot stand in for it: it is null for
an open submission *and* for anything a service role wrote.

Note the migration **drops and recreates `customer_accounts_v`**. It selects
`ca.*`, which expands to a fixed column list at creation time, so a view made
before `source` existed never carries it — and `create or replace` cannot fix
that, since the new column lands mid-list and a replace may only append.

## Open-form toggle — `20260921140000_open_applications_toggle.sql`

`set_open_customer_applications(boolean)` — owner-admin only, so a tenant can
publish or retract its own application form without anybody running SQL.
Owner-admin rather than `can_manage_client_invoices()`: switching it on
publishes an unauthenticated endpoint that creates rows in the company's name,
which is a different decision from issuing one customer an invite.

**It creates the `company_settings` row when there is none**, which is the
whole reason the RPC exists rather than a bare UPDATE. Baseballism has no such
row — only companies created through `/v2/company-onboarding.html` get one —
so `update company_settings set open_customer_applications = true where …`
matched zero rows and reported success, and
`peek_open_customer_application` INNER JOINs that table, so the form could
never have opened for the tenant most likely to want it.

The created row needs two columns this feature has no opinion about:

- `business_timezone` — constrained to `supported_business_timezones`, which
  holds exactly one value, so there is nothing to ask.
- `default_currency` — a DECLARED fact, guarded on both sides against
  contradicting `accounting_settings.base_currency`, which is MEASURED from a
  connected QuickBooks realm. So the RPC reads the currency **from the books
  when they exist** and falls back to USD only when they do not — the one case
  where nothing can contradict it yet. The test fixture seeds CAD books
  precisely so a hardcoded USD fails.

The toggle lives in the header card on `/v2/customers.html`, rendered only for
an owner-admin (UX; the RPC re-checks) and showing the shareable link once on.

## Archiving a customer application — `20260921160000_archive_customer_accounts.sql`

`DELETE` is revoked outright on `customer_accounts` and there is no delete
policy. That was right while every row came from an invite somebody chose to
send; once anyone with a link can submit, the register accumulates rows nobody
wants and there was no way to clear them from the app.

`archived_at` / `archived_by` + `set_customer_account_archived(id, boolean)`,
gated by `can_manage_client_invoices()` — the same gate as approve and reject,
since triaging the register is the work of whoever reviews it.

**A timestamp, not a status.** `status` records what the application IS;
archiving is orthogonal. Archiving a `submitted` application must not erase
that it was submitted, and an approved customer who is later archived is still
approved. Reusing `inactive` would have needed no migration and would have
conflated "a former customer" with "junk from the public form".

Archiving revokes any live application link — a form somebody could still
complete for a record nobody is watching is a loose end. Restoring does **not**
bring the token back; a fresh invite is one click and a resurrected token is a
surprise.

**Three places treat "live" as a matter of status alone, and all three had to
learn about `archived_at`**, or an archived row would keep that email locked
forever: the `customer_accounts_live_email_uidx` partial unique index, the
duplicate check in `open_customer_application`, and the resume-or-create
lookup in `create_customer_account_invite` (which would otherwise quietly
un-hide an archived row when somebody re-invited that address).
`verify_v2_schema.sql` asserts the index carries the clause.

## Company document identity — `20260922130000_company_document_identity.sql`

`/v2/po-builder.html`'s vendor PDF printed `Baseballism Inc.`, a Beaverton
street address and a named buyer with a phone number as literals in the page,
so a PO generated by any tenant reached its factory under Baseballism's name
and ship-to. Nothing per-company held those facts. This migration adds them to
`company_settings` — `legal_name`, `address_line1/2`, `city`, `region`,
`postal_code`, `country`, `phone`, `purchasing_contact_name/phone/email` — all
nullable, no policy change (members read, owner_admin writes, as before). The
PDF resolves them through `v2/po-document-identity.js`: no legal name falls
back to the company title, no contact to whoever generates the PO, and no
address is **named as not configured** (in a confirm before the PDF opens and
in the document itself), never printed as another tenant's. Edited on
Workspace Settings → Company. Baseballism is seeded with exactly what its PDF
printed before, written only where null, so a settings edit is never undone by
a re-run. Ends with `refresh_chat_schema_catalog()`.

Regression: `scripts/tests/po-document-identity.test.mjs` (Unit job).

## Record the SILO report catalog cleanup — `20260922170000_record_report_catalog_cleanup.sql`

On 2026-09-22 the canned SILO report catalog was cleaned up in production by
hand: 21 → 17 `system` reports (Logistics Top Products, Ownership Net Sales by
Day, Sales Relative to Current Stock and Upcoming Launches removed), three
Logistics/Ownership widgets reconnected to retained reports, two obsolete ones
removed, and every remaining title shortened. `apply_all_post_merge.sql`
re-runs every migration, and five seed migrations UPSERT the catalog — so a
re-run would have re-created the four retired reports, restored the long
titles and re-pointed the reconnected widgets at deleted rows. This migration
re-asserts production's state by id (deletes, widget report/title/layout, report
titles and descriptions, the two boards' filter_state) and is a **no-op against
production**. It must stay the LAST include in `apply_all_post_merge.sql`.
A retired report is deleted only while NO widget references it: any user can
add one to their own board, and the FK is ON DELETE SET NULL, so deleting
under that widget would blank it. A still-used definition is kept until the
widget is moved (production had none on 2026-09-22). `verify_v2_schema.sql`
drops the retired ids from `canned_report_accuracy` and adds
`retired_silo_reports` (STALE, with its own message, if a widget still reads a
retired report, if a retired id returns, or if a seeded board widget loses its
report).

Regression: `scripts/tests/report-catalog-cleanup-database.test.mjs` (executes
the real seeds in PGlite, proves the risk, proves the fix twice).

## Launch "products not known yet" — `20260922150000_launch_products_unknown.sql`

A launch is measured only through a linked PO or products attached in its
Products tab, and 43 of 61 launches were unmeasurable because nobody attached
either — unrecoverable afterwards, since launches overlap and a date window
cannot separate them. `/v2/launch-calendar.html` now refuses to save a launch
with no link until the person picks one of: link a PO, "I'll attach products
right after saving", or "products not known yet". The last is stored here —
`launch_calendar.products_unknown_at` / `_note`, with `_by` stamped from
`auth.uid()` by `trg_launch_products_unknown` (never from the browser) — and
the launch carries a "Products not known yet" marker plus a MEASUREMENT filter
until it is linked. A CHECK keeps `_by`/`_note` null while the flag is unset.
**The flag cannot outlive a link, whoever writes it**: attaching a
`launch_product_readiness` row clears it in the same transaction
(`trg_launch_products_unknown_clear`, AFTER INSERT / UPDATE OF launch_id), and
the `launch_calendar` trigger drops it whenever a PO is linked or products
already exist. Removing the last product later does NOT restore it — the launch
then reads "No products or PO". The drawer's product-add paths once left a
stale flag that a later removal would resurrect (independent review, cycle 1);
enforcing it in the database covers every writer, not just the launch form.
Both trigger functions are SECURITY INVOKER — the two tables share one write
policy, so whoever may attach a product may clear the flag.
No policy change and no change to `launch_measurability_v`,
`launch_actuals_v` or `launch_product_actuals_v`. Ends with
`refresh_chat_schema_catalog()`. Before it is applied, the page still saves
every launch; only the "not known yet" choice fails, with a message naming this
migration.

Regression: `v2/tests/unit/launch-product-link.test.js`,
`v2/tests/browser/launch-form-link.test.js`.


## Prepared coding suggestions — `20260923120000_card_coding_suggestions.sql`

Claude's coding suggestions lived in a browser `Map`: a reload, a second tab or
a colleague's screen lost the prepared work, and it had to be paid for again.
This migration stores them server-side, **apart from accepted coding**:

- `card_coding_preparation_runs` — one row per preparation run (manual, retry,
  and — from the next change — background/nightly): counts, per-phase
  `timings` in milliseconds, the model's own token `usage`, model and prompt
  version. Measurements, never estimates.
- `card_coding_suggestions` — append-only history with one LIVE row per
  transaction (`open` or `dismissed`, partial unique index). `outcome` is
  `suggested` (an active chart account) / `needs_judgment` / `failed`.
  Superseded and accepted rows stay as history.
- `card_coding_input_hash(card_transactions)` is the ONE definition of "the
  facts a suggestion was made from". `card_coding_suggestions_v` exposes
  `stale_reason` (`facts_changed` / `connection_changed` /
  `account_unavailable`) and the page never shows a stale suggestion.
- `record_card_coding_suggestions` (service role only) refuses a row whose
  fingerprint differs from the one the preparer read BEFORE reading the facts,
  any row that may not be prepared (`card_coding_preparation_blocker`: coded,
  excluded, split, pending, locked batch…), keeps a dismissal until the facts
  change or someone asks again, never trades a prepared answer for a failure,
  and takes the account NAME from the chart, never from the model.
- `accept_card_coding_suggestions(ids)` re-checks company, finance access,
  the batch, the row, the facts, the connection and the account at the moment
  of acceptance, then writes through **`apply_card_coding`** as the person
  accepting. Each id succeeds or is refused on its own, with a reason.
  `dismiss_card_coding_suggestions(ids)` persists a dismissal.

Nothing reads suggestions as history: an accepted one becomes a
`coding_source = 'ai'` row, which history counts only once its batch is
approved or posted. No client write grant on either table. Ends with
`refresh_chat_schema_catalog()`.

Regression: `scripts/tests/card-coding-suggestions-database.test.mjs`
(finance-database job; five mutation hooks), and the Plaid fixture executes the
new `verify_v2_schema.sql` check.

## Coding evidence and saved rules — `20260923140000_card_coding_evidence_and_rules.sql`

- `card_coding_history_evidence(company, connection, pairs, per_key, exclude)`
  (service role only): per-merchant history matched BEFORE any cap, each merchant
  windowed to the 24 months up to its own date, this company and QuickBooks
  realm only, direction-aware in a bank feed, ledger matched on payee or memo and
  deduplicated across snapshots, with a per-merchant `total` so a cap is
  disclosed. See `docs/ops/card-categorize-history.md` for the backtest.
- `card_coding_rule_match(t, s)` is the page's saved-rule decision (`ruleMatches`
  in `v2/transactions.html`, `ruleScopeMatches` in `v2/plaid-bank-feed.js`) in
  SQL. `card_coding_rule_answered(company, ids)` (service role) lists rows a rule
  codes outright; `card_coding_needs_preparation` now returns `rule_applies` for
  them, so neither the scheduler nor the Prepare button pays the model for a
  question a saved rule already answers. A merchant/card CONFLICT is not an
  answer: those rows are still prepared.

Regression: `scripts/tests/card-coding-evidence-database.test.mjs` (12 checks,
seven mutation hooks, and the JavaScript stand-in the categorizer suites use
checked row for row against the real function).

## Background coding preparation — `20260923130000_card_coding_background_preparation.sql`

Makes coding preparation run without a browser: after every bank feed sync
(`plaid-sync.yml`'s `prepare-coding` job) and nightly (`card-coding-prepare.yml`),
through the `card-coding-prepare-scheduled` function.

- **Per account, off by default.** `card_sources.auto_prepare_coding` must be
  true for the scheduler to touch an account: background preparation spends
  model calls on a company's behalf. The Prepare button ignores it.
- **Work is derived, not enqueued.** `card_coding_needs_preparation(t, b, s)`
  returns NULL when a row should be prepared now, and otherwise why not:
  every `card_coding_preparation_blocker` reason, `no_connection`,
  `in_progress` (claimed), `prepared`, `dismissed`, `backoff` or
  `retry_limit`. A missed sync or an interrupted run leaves nothing to
  reconcile — the next pass finds the rows.
- **Failures back off** 15m, 30m, 1h, 2h (`card_coding_retry_after`) and stop
  after the fifth attempt, when the page's Retry is the way forward.
- **Claims** (`card_coding_preparation_claims`, service role only, no policy)
  are leased for 240s: `claim_card_coding_preparation` returns only the rows
  this caller now holds, a live claim cannot be taken over, an expired one
  can, and `release_card_coding_preparation` frees them. The bookkeeper's
  button claims too, so two clicks or a click and a background run never pay
  for the same rows.
- `next_card_coding_work(after, batch, limit)` hands out ONE import at a time,
  newest rows first, with the company read from the import, and first closes
  runs left `running` for over ten minutes (`close_interrupted_card_coding_runs`).
- `card_coding_suggestion_stale_reason()` is now the one definition of stale,
  shared by `card_coding_suggestions_v` and the scheduler.

Regression: `scripts/tests/card-coding-background-database.test.mjs` (four
mutation hooks); the Plaid fixture executes the new verify check.

## Meta ad preview links — `20260923150000_meta_creative_preview_link.sql`

Adds `meta_ad_creatives.preview_shareable_link`: Meta's shareable fb.me
preview of the ad itself, read from the Ad object by the Meta sync. It is not
the destination (`link_url`). A CHECK holds it to a web URL, because three pages
render it as a link. `wow_creatives` gains `'preview'` per ad. That function is
edited in place from its deployed definition, on two anchors that must each
match exactly once, rather than retyped from a file (the thruplays/leads drift
recorded in `20260915150000`). The Ask SILO catalog note is appended, never
replaced. Additive; no policy change; re-runnable.

The sync writes the column only when Meta returned a link, so null means never
returned. Coverage comes from the nightly (ads that spent in the last 30 days)
plus one run of `meta-creative-backfill.yml` (default `missing` mode), which
now selects ads missing a preview as well as a destination.

Regressions: `scripts/tests/meta-creative-links.test.mjs`,
`meta-creative-backfill.test.mjs`, `meta-creative-backfill-driver.test.mjs`,
`meta-creative-links-database.test.mjs`.

## Pipeline items from a PO — `20260923160000_product_tracker_po_expected_units.sql`

Data correction only; no schema, policy or grant change. `/v2/po-builder.html`
synced a new-product PO into `product_tracker` one LINE at a time, on line save
only, writing that one line's qty into `expected_units` — so whichever size was
saved last won (Incotexco-496's youth tee read 105, its YXL line, against the
550 its four size lines sum to). It never set `po_header_id` either. The page
now syncs the whole PO (`v2/po-pipeline-sync.js`); this fixes what the old sync
already wrote.

It links each still-unlinked auto-added item to the ONE PO its
`Auto-added from PO: <name>` note names (case-insensitive, same company, PO
must carry lines with the item's title), and replaces `expected_units` with the
PO's total only where the stored figure is null or exactly one of that
product's line quantities — the bug's fingerprint. A paired
`launch_product_readiness` row is updated only where it holds the same figure
the item held. Measured 2026-09-23: 159 linked, 49 corrected, 22 readiness
copies corrected, 2 linked items keep a figure that is not a line qty.
Everything it touches becomes linked, so a re-run finds nothing.

`20260923170000_product_tracker_moved_po_products.sql` reaches the two cases
the first could not. (1) The old sync matched by TITLE across every
new-product PO, so a product on two POs had its item overwritten by lines of
either: KCMTar-48's youth tee read 205, the YXL line of KCMTAR-49, and the
first migration linked it but kept the 205 because it only recognised the
item's own PO's lines. (2) A PO is recreated when its factory changes, so a
note can name a PO that no longer carries the product (Creytex-335's hoodies
are on ShaoxingTianyun-111); those were unresolvable, and the page's claim
rule refused them for naming another PO — `v2/po-pipeline-sync.js` now looks
the noted PO up. Measured and applied 2026-09-23: 1 item corrected
(205 → 2,000), 16 linked to the one new-product PO carrying them, 5 of those
corrected, 3 launch readiness copies corrected. Left alone: 7 items no
new-product PO carries, and one item at 600 that is a line on no PO. The
fingerprint here is a line of the product on ANY new-product PO (the old
sync's reach), never a restock PO's.

`20260923180000_product_tracker_po_product_unique.sql` adds a partial unique
index on `product_tracker (po_header_id, lower(btrim(product_title))) where
po_header_id is not null` — one Pipeline item per product per PO. The page
coalesces overlapping syncs inside one tab only; two tabs or two people could
each find no item and each insert one. The second insert now fails with
`23505` and `v2/po-pipeline-sync.js` re-reads the item that won and updates it.
Unlinked (hand-typed) items are unaffected. 0 existing violations when it was
created (2026-09-23).

`20260923190000_product_tracker_company_product_unique.sql` replaces it with
`product_tracker_company_product_uniq` on `(company_entity_id,
lower(btrim(product_title))) where po_header_id is not null` — one LINKED item
per product per company. The per-PO key still let two POs carrying the same
product (KCMTar-48 and KCMTAR-49) each add an item when they synced at once,
and the duplicate never healed, since each PO then preferred its own row. The
sync's 23505 re-read now looks for the linked item for the product on any PO:
its own is updated, another PO's is left alone. The per-PO index is dropped
(this one implies it). 0 violations, 0 null-company rows and 0 items linked to
another company's PO when it was created (2026-09-23). `verify_v2_schema.sql`'s
"Product tracker PO link" check reports it MISSING if absent.

## PO Report shipment audit — `20260923160000_incoming_shipment_audit.sql`

`incoming_shipments` and `incoming_shipment_lines` gain `created_by` and
`updated_by` (profiles.id), stamped by `stamp_shipment_audit()` so the PO
Report page needs no change.

- **From the session, never the client.** With a signed-in caller both
  columns are `auth.uid()` whatever the payload says; a value is kept only on a
  write with no session (service role).
- **`created_by` never changes** on update; `updated_by` is the caller, or
  NULL for a system write — never the previous editor.
- Rows from before 2026-09-23 stay NULL (no record to recover them from).
  Deletes are not recorded.
- **Keys to `profiles(id)`** (`20260923170000`), plain NO ACTION like
  `mail_items`: a service-role write naming a non-person is refused. Not
  `ON DELETE SET NULL` — that action is an UPDATE the trigger would undo by
  pinning `created_by`; SILO deactivates people rather than deleting profiles.
  The same migration refreshes the Ask SILO / report-builder catalog.
- Test: `scripts/tests/incoming-shipment-audit-database.test.mjs`.

## Klaviyo native integration — `20261109040000_klaviyo_native_integration.sql`

Klaviyo as a pillar of its own: `klaviyo_connections` (one row per company,
carrying either a pasted private API key or an OAuth grant),
`klaviyo_messages`, `klaviyo_message_performance`, `klaviyo_flow_daily` and
`klaviyo_oauth_states`, written by `scripts/klaviyo-sync.mjs`
(`klaviyo-sync.yml`, nightly + manual backfill) from Klaviyo's own API. Read
through `klaviyo_message_performance_v` / `klaviyo_flow_daily_v`
(`security_invoker`).

- **Campaign performance is not daily, and cannot be.** Klaviyo publishes no
  campaign series endpoint — only `POST /api/campaign-values-reports/`, which
  returns window totals per campaign message. So the window's bounds are part
  of the key, and rows from two overlapping windows must never be summed.
  Flows have a real daily series (`klaviyo_flow_daily`).
- **Counts only, no rates**, for Redo's reason: a Klaviyo rate is a count over
  a count (returned as a fraction 0.0–1.0) and is malformed per day. Pool over
  the window, then divide.
- **`conversion_metric_id` is stamped on every performance row.** It is
  required on every Klaviyo report and chosen per account; rows measured
  against different metrics are different measurements.
- **`conversion_value` is Klaviyo-attributed revenue**, never incremental: it
  overlaps net sales and ad-platform claims. `text_message_spend` is SMS
  sending cost, not ad spend, and does not belong in `marketing_kpis_daily`.
- **NULL means not reported, never zero** — SMS statistics are null before
  2025-10-01 and on contracted plans.
- Reading `klaviyo_connections` is `is_admin_user()`-gated, because the row
  carries a live credential. `klaviyo_oauth_states` holds the PKCE verifier and
  has no client policy at all. The three data tables are select-only within the
  active company, service-role writes.
- The migration appends `'klaviyo'` to **two live CHECK constraints**
  (`sync_jobs.job_type` and `integration_bootstrap_jobs.integration`), read
  from the database rather than from a file and raising instead of guessing.
- Applying it turns nothing on: no connection exists, and the sync reads only
  rows with `sync_enabled`.
- `klaviyo_performance_daily` (the Windsor copy) is untouched, and the two
  never run for the same company — `windsor-sync-core.mjs` records
  `superseded_by_native`.
- Runbook: `docs/ops/klaviyo-integration.md`. Tests:
  `scripts/tests/klaviyo-sync.test.mjs`.

## Klaviyo audiences and account currency — `20261110010000_klaviyo_audiences.sql`

What `lists:read`, `segments:read` and `accounts:read` are used for.

- **`klaviyo_audiences`**: one row per list or segment in the connected account
  (`kind` says which), with its name. Unique on
  `(company_entity_id, kind, klaviyo_id)`, because list and segment ids are
  separate id spaces. Select-only within the active company, service-role
  writes, like the other Klaviyo data tables. **No profile count**: Klaviyo's
  list and segment endpoints expose none, and a column that could only be NULL
  would read as "nobody is on this list".
- **`klaviyo_messages.audiences`** (jsonb, campaigns only):
  `{name, included:[id...], excluded:[id...]}` as Klaviyo returned it. Klaviyo
  calls these group ids without saying whether each is a list or a segment, so
  readers resolve them against `klaviyo_audiences` on id alone, and show an
  unresolved id as itself.
- **`klaviyo_connections.account_currency`**: the account's `preferred_currency`
  from `GET /api/accounts`, written by the connection test, stored as a fact
  about the account. **It is not the currency of `text_message_spend`**, which
  Klaviyo's Reporting API defines as USD whatever the account prefers, so SMS
  cost is never relabelled with it. **NULL means Klaviyo did not say, not
  USD**: a grant made before `accounts:read` was requested.
- The audience read is the one fail-soft fetch in the Klaviyo sync. A grant
  without `lists:read` / `segments:read` still syncs every number, and only the
  names are skipped (`audiences_skipped` in the run result).
- Tests: `scripts/tests/klaviyo-audiences-database.test.mjs` (real
  PostgreSQL), `scripts/tests/klaviyo-sync.test.mjs`.

## Redo marketing reporting — `20260924120000_redo_marketing_reporting.sql`

`redo_marketing_messages` (one row per Redo campaign or automation) and
`redo_marketing_daily` (counts per message × channel × day), written by
`scripts/redo-marketing-sync.mjs` (`redo-marketing-sync.yml`, nightly + manual
backfill) from Redo's GraphQL reporting API with the token already on
`redo_connections.api_secret`. Read through `redo_marketing_daily_v`
(`security_invoker`).

- **Counts only, no rates.** Every Redo rate is a count over `delivered`
  (measured), and a per-day rate is not well-formed (clicks and orders land
  after the send day; one day measured 303%). Pool counts over a window, then
  divide.
- **Revenue is Redo-attributed**, never incremental; `spend` is Redo's per-message
  sending cost in USD, not an ad budget.
- **Nothing filtered.** Campaigns are fetched with no send-date cutoff and
  automations with no `enabled` filter: both were measured dropping real
  attributed orders (campaigns sent six weeks before a window still attribute).
  With neither filter, window sums equal Redo's own totals to the cent.
- **Newest run wins**: a BEFORE UPDATE trigger drops an upsert older than the
  stored row, so an overlapping nightly and backfill cannot regress each other.
  The sync's sweep retires only rows inside its window older than itself, and
  runs only after both lists are fully fetched.
- Service-role writes only; company-scoped select; anon revoked. Appends
  `redo_marketing` to the live `sync_jobs.job_type` list.
- Tests: `scripts/tests/redo-marketing-sync.test.mjs`,
  `scripts/tests/redo-marketing-database.test.mjs`.

## Business-timezone sweep — `20260924130000` … `20260924130400`

Finishes what `20260918120000` started, so a company outside Pacific can be
onboarded. Five files, split by area so each database suite loads its part:

- `130000_business_timezone_core` — `silo_company_timezone(company)`, the ONE
  place the Pacific fallback is written; `silo_business_timezone()` delegates to it.
- `130100_business_timezone_seo` — `seo_task_publications.business_timezone`
  is stamped at insert and frozen, and the ordering triggers and
  `seo_follow_up_window` judge each publication's day in the timezone it was
  RECORDED in, so a later timezone change cannot reclassify it.
  `seo_baseline_conflicts` takes the timezone as an argument (still IMMUTABLE)
  and the Pacific-only two-argument form is dropped.
- `130200_business_timezone_forecast` — `forecast_candidate_ledger.business_timezone`,
  stamped at insert by trigger; the frozen-before-outcome CHECK and the
  `frozen_days_into_horizon` generated column read it (neither can look anything
  up). Existing rows backfilled Pacific, which is what they were computed in.
- `130300_business_timezone_reporting` — the store comp summary anchors on each
  company's own last completed day (same single sequential scan: 4.7s measured
  against 4.8s before); Org Calendar live-session slots use the company's clock.
- `130400_business_timezone_onboarding` — LAST on purpose, and it REFUSES to
  run if any site 130000-130300 fixed still names Pacific (130300 likewise fails
  if the calendar rewrite did not take). Adds Mountain,
  Arizona, Central and Eastern to `supported_business_timezones` and rewrites the
  refusal message.

Unchanged for every existing company (all Pacific). `verify_v2_schema.sql`'s
"Pacific is written in one place" check lists any public function or view that
names Pacific other than the helper. Tests: `company-onboarding-database`,
`seo-workflow-database`, `forecast-candidate-database`,
`business-timezone-reporting-database`, `business-timezone-westmost`.

## SILO dashboards — `20260925120000_silo_dashboards.sql`

One global dashboard (`source = 'system'`, `company_entity_id IS NULL`) every
company reads with its own data -- the **Overview** board, so a new tenant's
Dashboards tab is not empty. Adds `dashboards.source` with the
`dashboards_source_matches_scope` CHECK, widens `dashboards_select` to global
system boards (the saved-report policy's shape), and **tightens the three
dashboard_widgets write policies** to require the parent board be in the
caller's active company -- without that, an exec/owner could change SILO's
board for every tenant. `dashboards_v` gains `source` and names SILO as the
author. The board and its twelve tiles are upserted by fixed id and a re-run
prunes tiles dropped from the definition. Customising means "Save a copy" on
the page. Applied before the catalog cleanup, which stays last. Verify check:
"SILO dashboards are global and read-only". Test:
`scripts/tests/silo-dashboards-database.test.mjs`.

## Marketing and inventory reports — `20260925150000_marketing_inventory_reports.sql`

Report definitions only (no table, view, policy or grant). Every query reads a
`security_invoker` view or an RLS table, so each global definition scopes
itself to the caller's company.

- **Attribution vs Sales** (`c3..05`): q0 is now one row per ad platform --
  spend, revenue the platform credits itself, claimed ROAS, share of all
  claims, and each claim as a % of ALL online net sales (a comparison, never an
  allocation). q1 keeps the combined comparison; "real online ROAS" is now
  `online_sales_per_ad_dollar` (blended MER). Online sales use
  `silo_channel_location_tags('online')`.
- **Creative Performance** (`c3..0a`, new): by platform, campaign, ad/creative
  and day. Meta is ad-level with its thumbnail (withheld when the signed URL's
  `oe` expiry has passed) and Meta's preview link; Google is campaign-level
  only and says so in `grain`.
- **Inventory Summary** (`c1..01`): q0 keeps its columns (five boards' KPI
  tiles read them) and adds measured-only cover with the excluded stock; q1
  explains every unmeasured type; q2 is the product/SKU drilldown with image
  (inventory, else `products_master`).
- **Overstock** (`c1..07`): every type at or above `min_weeks` (default 52) of
  on-hand cover, with a trend column and `trend = declining` filter.

Replaces the four reports' tie-outs (the md5 guards change with the SQL). The
catalog cleanup `20260922170000` now re-asserts only the TITLE of the three
edited reports, since it replays after this file. Test:
`scripts/tests/marketing-inventory-reports-database.test.mjs`.

## SEO Performance — `20260925160000_seo_silo_report.sql`

A SILO report (`c3..0b`, Marketing) over the three Search Console tables:
site total against the previous equal-length period, daily trend, pages and
search queries. Default window ends `today-2d` (final data). Follows the
tables' rules: not-returned is blank never 0, position pooled by impressions,
a comparison is blank unless both periods are fully ingested, the
unattributed query share sits beside the totals, and page / query / site
figures are never added together. Grouped by property. Date bounds are
inline -- a joined window CTE is not index-pushable and timed out on 1.3M
page rows. Tie-outs reconcile page and query rows to the site table's
attributed clicks. Test: `scripts/tests/seo-silo-report-database.test.mjs`.
## Bill pay email forwarding — `20260925181944_company_bill_pay_forwarding.sql`

Workspace Settings → Company stores a provider (`melio` or `bill`) and its
company-specific bill intake email. An owner-admin sets both together. The
setter creates a missing `company_settings` row for legacy companies, using
the active company's timezone and accounting currency when available.

Request Manager sends the submitted document to that inbox and records a
`forwarded_to_bill_pay` activity with the actual provider and address. It does
not create a bill, schedule a payment, or mark a request paid. The old
`payment-request-forward-melio` function URL is kept for existing callers.
`MELIO_FORWARD_EMAIL` is a temporary fallback only for Baseballism while its
workspace address is being entered. Deploy this migration before redeploying
the function, because the new activity type is database-constrained.

## SEO competitor / SERP observations — `20260926120000_seo_competitor_serp_schema.sql`

Step 4 of the SEO project sequence (`docs/ops/seo-project.md`), built to
`docs/ops/seo-competitors.md`, provider-independent. Five tables:
`seo_keyword_set` (one row per keyword per company, identified by the
generated `keyword_norm`, which is also the join key to
`search_console_query_daily.query`), `seo_competitor_domains` (the curated
list, approver-only writes), `seo_serp_runs` (one fetch identity: provider ×
date × location × language × device × engine, `completed_at` stamped LAST),
`seo_serp_run_keywords` (which keywords a run ASKED about — `result_count 0`
is a measured "nothing within depth", an absent row is "never asked") and
`seo_serp_observations` (append-only: date, location, device and source are
NOT NULL columns; no client write policy at all). Writers: the provider sync
(service role, not yet built — needs the DataForSEO account) and
`seo_import_manual_serp_observations()` (DEFINER, any member, attributed, one
call per date × location × device, refuses a keyword already recorded on that
manual run). `trg_seo_serp_newest_run_wins` on all three run tables is the
Search Console trigger's rule again. Views (`security_invoker`):
`seo_serp_observations_v` (adds `is_own_domain` from `shopify_shop_domains`
and the registry relationship), `seo_keyword_landscape_v` (every keyword per
run identity — latest top results, our observed position, the previous run's,
movement, and BESIDE them our Search Console 28-day impression-weighted
average as a different measure; `results_in_latest_run` 0 vs NULL is the
asked-vs-never distinction) and `seo_competitor_share_v` (per-domain top-10 /
top-3 counts against `keywords_observed`, the only valid denominator; no
percentage stored). `seo_derive_keyword_candidates(p_days)` returns the
doc's four-source candidate list for review — never an auto-insert.
`sync_jobs.job_type` gains `seo_serp_weekly`. Ask SILO's prompt lost its three
"no SERP source" sentences and gained the never-observed / dated-snapshot /
different-measures rules; `evidence-scope.mjs` now treats `device`,
`provider` and `result_type` as scope dimensions. Verify:
`seo_competitor_serp`. Test: `scripts/tests/seo-serp-database.test.mjs`
(three mutations in CI).

## SEO SERP provider sync — `20260926140000_seo_serp_provider_sync.sql`

The DataForSEO writer's two tables, built to what
`.github/workflows/seo-serp-probe.yml` MEASURED on 2026-09-26: the live
endpoint takes one task per request, the standard queue takes a batch and
answered in 106–139 s at $0.0012 per task (depth 20), and depth counts
absolute SERP slots (depth 10 yielded 7–8 organic ranks, depth 20 16–19).
`seo_serp_schedules` is ONE row per company — `is_active` (default FALSE:
switching it on spends SILO's key on a tenant's behalf), `devices`
(non-empty distinct subset of desktop/mobile, a plain-expression CHECK since
a CHECK may not hold a subquery), location/language/depth (default 20),
`max_keywords_per_run` (300) and `max_cost_per_run_usd` (2.00) — approver-only
writes. `seo_serp_provider_tasks` is the LEDGER of what was posted: one row
per (run, keyword) with the provider's task id, written when the post is
accepted and before any collection, so a timed-out or crashed collection
resumes instead of re-posting (paying twice, and a second observation of one
identity). `failed` = asked, provider could not answer: no
`seo_serp_run_keywords` row is written, so the keyword reads as never observed
in that run. Select for members; no client write policy. Writer:
`scripts/lib/seo-serp-sync-core.mjs` from `seo-serp-sync.yml` (Mondays 09:15
UTC + 15:15 UTC catch-up, which resumes from the ledger). Verify:
`seo_serp_provider_sync`. Tests: `scripts/tests/seo-serp-sync.test.mjs` (fake
provider + fake Supabase) and two more cases in
`seo-serp-database.test.mjs` with a fourth mutation (`ledger-writable`).

## Keyword candidates inside the browser timeout — `20260926150000_seo_candidates_within_timeout.sql`

Found the moment `/v2/seo-keywords.html`'s "Suggest keywords" was pressed on
production: `seo_derive_keyword_candidates(90)` took 27.9 s against the
authenticated role's 8 s `statement_timeout`. Restructuring the aggregation
did not help (27.0 s): reading Baseballism's 405,057 Search Console query rows
for the window is 3.7 s of heap fetches by itself, under a 5 MB `work_mem`
that spills every step. So the rows are not read at click time:
`search_console_query_rollup_mv` holds per company × normalised keyword the
trailing 90 days ending on the newest ingested day (clicks, impressions, the
weighted-position numerator, distinct days), refreshed by
`refresh_search_console_query_rollup_mv()` (DEFINER, service role only, 300 s)
from `ad-platforms-sync.mjs` after any Search Console connection and from
`search-console-backfill.mjs`. Read through `search_console_query_rollup_v`
(`security_invoker = false` + `active_company_id()` filter — the wrapper is
the tenant boundary; no grant on the matview). The function now reads the
wrapper, so the Search Console groups are always the rollup's 90 days and
`p_days` bounds the collection candidates only. The migration populates the
rollup at the end. Verify: `search_console_query_rollup`.

## Collection candidates inside the browser timeout — `20260926160000_seo_collection_candidates_within_timeout.sql`

The second half of the same finding. With the rollup in place the candidate
list still measured 25.8 s, and the plan's one opaque node was
`seo_collection_candidates(90)`: 25.6 s on its own, 100 ms when its body is
run inline. With `p_days` a parameter the generic plan cannot fold
`today - days` into an index condition, scans the 186,802-row landing-page
table with a filter, and a filter evaluates `silo_business_today()` (STABLE,
reads `company_settings`) per row, twice. `win as materialized` makes the
window a value the scan joins to. Same signature and semantics; broke every
Ask SILO call of the function since 2026-09-09 too. Guarded by the
`search_console_query_rollup` verify check.

## SEO tactics: page types, SERP features, competitor captures — `20260926170000_seo_serp_tactics.sql`

Three readers of what the weekly SERP fetch already returns, built after the
first real run (151 keywords × two devices) showed the same collection page
on both sides of "baseball backpacks" — theirs titled for the term at #1,
ours not at #3 — and a competitor article beating our homepage on "baseball
gifts for boys". (1) `seo_serp_page_path(url)` strips the host and the
`srsltid` / click-id parameters (IMMUTABLE; the stored url is never altered)
and `seo_serp_page_type(url)` classifies the path as home / collection /
product / article / video / page / other; `seo_competitor_page_types_v` groups
the latest completed run's top-10 organic results by domain and page type
(keywords won, distinct pages, best position, an example). (2)
`seo_serp_features`: one row per NON-organic block per run and keyword —
`feature_type` is the provider's verbatim name with no CHECK (a block Google
adds later is recorded, not dropped), `position` is the block's ABSOLUTE
slot, `details` is a bounded extract (PAA questions, product titles and
sellers, video titles, AI-overview references; 20 entries, 300 chars). Its
own table because a block has no domain and no organic rank, so
`seo_serp_observations` stays "a domain at a rank" and the landscape's counts
stay organic. Composite FKs to the run, the keyword and the run-keyword row;
`trg_seo_serp_newest_run_wins` (the guard function is re-declared naming the
fourth table); select-only RLS. (3) `seo_competitor_page_inspections`: what a
competitor's ranking page said about itself when fetched — the same columns
as `page_inspections`, a SEPARATE table because `page_inspections` is cited
by `seo_task_publications` as evidence about OUR pages — keyed by
`observation_id` to the observation that returned the URL (a new
`unique (id, company_entity_id)` on observations backs the composite FK).
Written only by `page-inspect` (`{observation_id}` body, service-role
insert); no client write policy. Verify: `seo_serp_tactics`. Tests:
`scripts/tests/seo-serp-database.test.mjs` (mutations `features-writable`,
`captures-unkeyed`), `page-inspect.test.mjs` (`competitorAllowlist`),
`seo-serp-sync.test.mjs` (`mapSerpFeatures`).

## Ask SILO channel scope — `20260927160000_sales_by_day_card_channel_mapping.sql`

Data-only; no schema change. The `sales_by_day` card in
`silo_chat_schema_catalog`, which every tenant's Ask SILO reads, said
"online-store questions mean lower(btrim(location_tag))='online'; other
location_tags are retail". That is Baseballism's naming presented as a rule,
and it is wrong for any company without a location called "online". The
sentence was edited on production and exists in no earlier migration. This
migration replaces it where present and adds the new sentence where absent. It
is a no-op once the card mentions `silo_channel_location_tags`.

The new sentence points at the existing per-company mapping
(`silo_channel_location_tags()` from `20260920170000`), where empty means not
configured, never zero sales. It matches the Ask SILO core prompt's "WHICH
STORES AND CHANNELS A QUESTION MEANS" rule.

## SEO landscape reads a 28-day rollup — `20260927170000_seo_landscape_28d_rollup.sql`

`seo_recommendations_v` measured 6.29 s cold and 2.28 s warm against the
browser role's 8 s `statement_timeout` for Baseballism (118 rows, as a
signed-in user). The biggest single cost was `seo_keyword_landscape_v`'s
Search Console step, which normalised and summed 116,504 raw query rows on
every read. The recommendations view reads the landscape twice, so that ran
twice per load, and it grows with every day of history. Applied inside a
rolled-back transaction on production, the same read took 1.23 s warm and
returned the identical 118 rows (same md5 across every column).

The step now reads `search_console_query_rollup_28d_mv`, the same rows
computed nightly, through `search_console_query_rollup_28d_v`. That wrapper
is `security_invoker = false` with an explicit `active_company_id()` filter,
the same layering as the 90-day `search_console_query_rollup_mv`.

- **Separate from the 90-day rollup.** That one also requires the site row to
  be at least as new as the query row. Merging the two would change one of
  their numbers.
- **Same column types.** `create or replace view` refuses a type change, which
  is the guard that the swap is shape-identical.
- **Refresh.** `refresh_search_console_query_rollup_mv()` now refreshes both
  rollups. The Search Console sync and backfill already call it.
- **What changes for readers.** The landscape's Search Console columns are as
  of the last sync rather than live. A service-role reader gets NULLs there.
  Nothing reads the landscape as service role today.

`seo-recommendations-database.test.mjs` checks four things:

- The rollup equals the old calculation, row for row.
- The matview is unreadable from the browser.
- Each company sees only its own rows.
- The `rollup-unscoped` mutation fails the suite.

`seo-serp-database.test.mjs` runs the whole landscape suite through the
rollup. `verify_v2_schema.sql` has the `search_console_query_rollup_28d`
check.

## Ad Studio — `20260927190000_ad_studio.sql`

Backs `/v2/ad-studio.html`: past Meta ads as baselines, and an idea bank
measured against them.

- **Image archive.** `meta_ad_creatives.thumbnail_url` is Meta's 64x64
  default on a signed URL that expires about four days after it is fetched;
  on 2026-09-27, 686 of the 811 ads with $100+ spend carried an expired one.
  The sync now asks for a 1080px image and stores it in the PRIVATE
  `ad-creative-images` bucket (`image_path`, content-addressed as
  `<company>/<sha256>.<ext>`). The only client policy is a SELECT whose
  `EXISTS` names `meta_ad_creatives`, so an object is readable exactly when
  the caller can read a creative that names it. `image_creative_id` marks
  which creative the image belongs to; an edited ad's stale image is not
  returned. `image_sha256` exposes shared templates: every catalog ad the
  probe sampled returned the identical file.
- **`ad_studio_ads(p_days)`** returns per-ad SUMS over the newest `p_days` of
  ingested data, never a ratio. `v2/ad-studio.js` pools every rate from its
  parts. `conversion_value` is Meta-reported revenue.
- **`ad_ideas`.** An idea names its baseline ads and freezes the bar it must
  beat (`baseline_snapshot`) at creation; a trigger refuses any later change.
  A live idea must name the ads carrying it. Approval is stamped by the
  database. Company-scoped RLS; delete is creator-or-admin.
  `idea -> testing -> approved -> in_production -> live -> retired`; the
  `testing` stage was added by `20261029180000_ad_ideas_testing_status.sql`,
  which also makes a move back to it clear `approved_by` / `approved_at`,
  since it sits before approval.
- **`ad_ideas.testing_element`**
  (`20261029210000_ad_ideas_testing_element.sql`). What an idea in the
  `testing` stage is testing, in the team's own words ("Product fill out").
  Free text, not an enum: marketing names what it varies, and a fixed list
  would be wrong the first week — `/v2/ad-studio.html` offers the values the
  company has already used as a datalist instead, which is what keeps them
  consistent. The CHECK only bounds it (trimmed, 1–120 characters), so
  `' Hook '` can never become a second entry beside `'Hook'` in that list.
  Nothing clears it when the idea moves on: the element a live idea was
  testing is part of its record, and how the test went is read off the linked
  ads, never typed in. NULL means nobody said.

`scripts/tests/ad-studio-database.test.mjs` runs the migration twice against
PGlite and covers each of those, with four mutations.
`verify_v2_schema.sql` has the `ad_studio` check.

## Marketing tests — `20261013120000_marketing_tests.sql`

**No UI reads this table since 2026-10-29.** It backed the Tests and Learnings
tabs of `/v2/marketing-ops.html`, which were removed at Blake's direction: a
test is now a stage of an idea in the Ad Studio idea bank
(`ad_ideas.status = 'testing'` with `testing_element`), its result is read off
the summary card of the ads the idea is linked to, and that page is the
schedule alone. The table, its guards, its policies and its one existing row
are UNCHANGED and still covered by
`scripts/tests/marketing-tests-database.test.mjs` and the `marketing_tests`
check in `verify_v2_schema.sql`; so is
`launch_channel_items.marketing_test_id`, which no row uses. Nothing was
dropped, so a later surface can read it again. The rest of this section
describes what it enforces.

Marketing already had everything around a
test: `launch_channel_items` is the schedule, `launch_tasks` hangs work off
it, `ad_ideas` is the idea bank, and the v3 creative workspaces are where the
numbers are read. What nothing held was the test itself.

- **`marketing_tests`.** Channel, what varied (`element`), control vs variant,
  the `hypothesis`, the `metric` it is judged on, where that number is read
  (`metric_note`), the window, the status, and for a concluded test the
  `outcome` plus `result_summary`.
- **The design freezes the first time the test runs.** `started_at` is stamped
  when a row first reaches `running` / `reading` / `concluded` and is never
  cleared; while it is set, the trigger refuses an edit to `hypothesis`,
  `element`, `control`, `variant` or `metric`. `ad_ideas`'s frozen-baseline
  rule applied one step later, because a metric chosen after the numbers are in
  is a metric chosen *by* them. The freeze deliberately does NOT read the
  current status: that version was thawed by moving a test back to `planned`
  for one update and forward again, which is two clicks and leaves no trace.
  A plan abandoned without ever running is not stamped, so it stays editable —
  nothing was measured, so there is no result to fit a design to. The window
  stays editable: extending a read is ordinary, and both dates are on the row,
  so a stretched window shows.
- **A concluded test must say what happened.** `concluded` requires an
  `outcome` AND a non-empty `result_summary` (CHECK, not UI), and `outcome`
  cannot be set in any other status.
- **It stores no measurements.** `control_value` / `variant_value` are what the
  reader wrote down off the report named in `metric_note`; NULL is not
  measured, never zero. SILO's numbers stay in the reports that own them.
- **The schedule link is a column on the existing table**,
  `launch_channel_items.marketing_test_id`, with a COMPOSITE foreign key on
  `(marketing_test_id, company_entity_id)`, so an item can only name a test in
  its own company by construction. `on delete set null (marketing_test_id)`:
  deleting a test unlinks items and must never delete them. MATCH SIMPLE
  applies — that table's `company_entity_id` is nullable (trigger-stamped), and
  a row whose company is NULL skips the check, which is harmless because every
  policy on it tests equality against `active_company_id()`.
- Shared board, like the launch calendar: any company member reads, adds and
  moves tests; delete is creator-or-admin.

`scripts/tests/marketing-tests-database.test.mjs` runs the migration twice
against PGlite and covers each of those, with five mutations.
`verify_v2_schema.sql` has the `marketing_tests` check.

## Shopify client credentials — `20260928120000_shopify_client_credentials.sql`

Lets a store outside Baseballism's Shopify organization connect. SILO's
original Shopify app is custom-distributed to Baseballism's organization, and
Shopify stopped letting stores create "Develop apps" custom apps on
2026-01-01, so neither Connect nor a pasted `shpat_` token works for a new
client. What does: the store creates an app in its own Dev Dashboard, and
SILO mints a 24-hour token from that app's client id and secret
(client-credentials grant, `scripts/lib/shopify-auth-lib.mjs`).

- **`shopify_connections.auth_method`** (`oauth` / `manual_token` /
  `client_credentials`; NULL = older rows, a stored token) and
  **`token_expires_at`** (client credentials only). **`oauth_app`** says which
  of SILO's two Shopify apps issued an OAuth token.
- **`shopify_client_credentials`**: the client id + secret. Its own table
  because `shopify_connections` is readable by every company member. RLS on,
  no policy, no grant: service role only. Written only by the
  `shopify-connect-dev-app` function after Shopify accepted the pair.
- **`shopify_oauth_states.oauth_app`**: which app started a Connect flow, so
  the callback verifies and exchanges with that app's secret.
- **`shopify_compliance_requests`**: every privacy (GDPR) webhook and what
  SILO did about it. Service role only; it can hold customer emails.

`verify_v2_schema.sql` has the `shopify_client_credentials` check.

## Ask SILO deferred replies — `20260928140000_silo_chat_responses.sql`

Delivers long Ask SILO answers without holding a connection open. Live on
2026-09-28 the connection was closed at ~126 s while the function went on to
finish a complete 227 s answer that never reached the screen.

- **`silo_chat_responses`**: one row per request id holding the FINISHED
  response body and its HTTP status — exactly what the page would have been
  sent. Written by `silo-chat` with the asker's own token after it has answered
  `202 pending`; the page polls it by request id. Select and insert are the
  asker only (`created_by = auth.uid()`); no update, no delete, no anon.
- **Apply the migrations BEFORE deploying `silo-chat`.** Without the table
  the function's insert fails (logged) and the page falls back to the audit
  log, which recovers only a successful answer: a slow question that ends in
  an error waits out the page's five-minute poll before showing a generic
  timeout.

### `20260928150000_silo_chat_responses_company_scope.sql`

Both policies also require `company_entity_id = active_company_id()`, so a
reply asked in company A is not readable after switching to B, and cannot be
filed under a company other than the caller's active one. `silo-chat` sends the
company read at the start of the request explicitly, so a mid-request switch
has the insert refused rather than filed under the new company.

`verify_v2_schema.sql` has the `chat_deferred_responses` check.

## Ad-platform reconnect — `20260928160000_ad_platform_oauth_reconnect.sql`

`ad_platform_oauth_states.connection_id` (nullable, cascade): when set, the
Google OAuth callback writes the fresh tokens onto THAT connection instead of
inserting a new one. It is what Integrations' **Reconnect** button uses, and
what a switch of Google OAuth client requires (a refresh token only refreshes
with the client that issued it). Apply before deploying `google-oauth-start` /
`google-oauth-callback`; until then a Reconnect click reports the missing
column and a plain Connect is unaffected.

`verify_v2_schema.sql` has the `ad_platform_oauth_reconnect` check.

## Sidebar badge counts — `20260928170000_nav_badge_counts.sql`

`nav_badge_counts()` returns `(nav_id, badge_count)` rows, one per sidebar row
with something waiting on the caller, and only when above zero. The first is
`reports/seo`: SEO tasks sent for approval and not yet published, in the active
company, counted only for someone who can approve them. SECURITY INVOKER, anon
revoked. `silo-chrome.js` calls it once per page load and only draws the
numbers; a new badge is a new row in this function, not sidebar code.

`verify_v2_schema.sql` has the `nav_badge_counts` check.


## On Deck direct-link preview — `20260929074429_on_deck_preview.sql`

Adds `/v2/on-deck.html` without a menu entry. Company owner/admin members review
a maximum of six active proposals (three per workflow). Service-only preparation
reads company-bound facts and reserves paid attempts; authenticated RPCs record
versioned decisions and transactional receipts into existing draft workflows.
No external publishing, ad-budget writes, purchases or accounting posting.

Apply after the Product Workflow SKU spread, SEO project workflow and Ad Studio
migrations. `verify_v2_schema.sql` checks tables/RLS, client mutation revocations
and service-only facts/preparation helpers. All company settings default off.

Deployment is separate from this PR: review/apply the migration, verify it, set
`ANTHROPIC_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and opt into
`ON_DECK_ENABLED=true` as a GitHub repository variable. A company owner must then
enable the company and its workflows in Prep settings. Run once in an authorized
test company before the hourly schedule is used. See `docs/ops/on-deck.md` for
limits, monitoring, cost bounds and rollback. No edge-function deployment.

## Generate PO from a concept: duplicate-race guard — `20260930000000_generate_po_from_concept_uniq.sql`

Adds `po_headers.generated_from_concept_id` plus a partial unique index (only
where non-null). Closes a real race in `/v2/po-builder.html?fromConcept=<id>`
(the Generate PO entry point on `/v2/product-concepts.html`): two concurrent
attempts for the same concept — two tabs, or a double-click — used to each
independently create a full duplicate PO with duplicate lines before either
inserted its `po_concept_links` row (which only de-duplicated the LINK, not
the PO itself, since its own unique constraint is `(po_header_id, concept_id)`
and the two headers differ). Deliberately not a constraint on
`po_concept_links` — that table's many-to-many model (several concepts
combined into one PO via the existing picker modal) is unrelated and
unaffected; only the primary-generation path sets this column. No RLS change.

Also adds `generate_po_from_concept(concept_id)` (SECURITY DEFINER, anon
revoked), which the page now calls instead of writing rows itself. It makes
the header, the lines and the `po_concept_links` row in ONE transaction, so a
failure after the header can no longer leave an empty PO holding the claim
(which every later click then opened). It locks the concept, returns the
existing PO on a repeat (`repeated = true`), and refuses an archived concept,
a collection parent with live children, a concept with no factory, and a
factory outside the active company. Checks mirror
`handoff_product_workflow_brief()`. Verified by
`scripts/tests/generate-po-from-concept-database.test.mjs` (20 cases, real
Postgres) and the `generate_po_from_concept_fn` row in `verify_v2_schema.sql`.

## Product Studio Ready for PO — `20260930120000_product_studio_ready_for_po.sql`

Apply after `20260930000000`. Adds `product_workflow_briefs.po_ready_at/by/
po_ready_concept_fingerprint`; `product_concept_po_readiness_issues()` (the one
readiness rule, private), `product_concept_po_header()` (private) and
`product_concept_purchasing_fingerprint()`; replaces
`save_product_workflow_brief()` (a concept brief saved as reviewed = marked
ready, refused unless ready), `handoff_product_workflow_brief()` (a concept PO
requires readiness, an unchanged concept fingerprint and no existing PO; sets
`generated_from_concept_id`) and `generate_po_from_concept()` (now hands off the
concept's ready brief instead of building lines from AI suggestions); adds the
`trg_guard_concept_po_writes` triggers on `po_lines`, `po_headers` and
`po_concept_links` (browser writes that attach a concept are refused; service
role and DEFINER functions pass) and the `product_studio_concepts_v` stage view.
No existing row is modified. After applying: run `verify_v2_schema.sql`
(the "Product Studio Ready for PO" rows) and `select refresh_chat_schema_catalog();`
for the new view. See `docs/ops/product-workflow-preview.md`.

## Shopify order payment terms — `20260930150000_shopify_order_payment_terms.sql`

Adds `payment_terms_status`, `payment_terms_name`, `payment_terms_type`,
`payment_due_in_days`, `payment_due_at`, `payment_terms_completed_at` and
`total_outstanding` to `shopify_orders`, written by the Shopify sync from the
`payment_terms` / `total_outstanding` the REST order already carries
(`orderPaymentTerms()` in `scripts/lib/shopify-sync-core.mjs`).
`payment_terms_status` is `present` / `none` / NULL, and **NULL means not
returned** (no `read_payment_terms` scope, or not synced since), never "no
terms". `shopify_orders_v` gains the columns plus `payment_overdue` and
`payment_days_overdue`, derived at read time in the company's business days;
`payment_overdue` is NULL whenever terms were not returned. Existing rows fill
in on their next sync; older orders need `shopify-orders-backfill.yml`.
Verified by `scripts/tests/shopify-order-terms.test.mjs` (14) and
`shopify-order-terms-database.test.mjs` (10), and the
`shopify_order_payment_terms` verify row.

## Shopify order paid date — `20261005130000_shopify_order_paid_at.sql`

Adds `paid_at` and `paid_at_checked_at` to `shopify_orders` (and, appended at
the end, to `shopify_orders_v`). `paid_at` is when Shopify's payment
TRANSACTIONS settled the order: the successful sale/capture that brought
payments up to the order total (`settledPaidAt()` in
`scripts/lib/shopify-sync-core.mjs`). `payment_terms_completed_at` is not a
paid date: Shopify left it blank on every paid wholesale order measured.
Looked up only for draft orders and orders with payment terms, one
`/orders/{id}/transactions.json` call per settled order; checkout orders are
never looked up, so `paid_at_checked_at` NULL means "not looked up" and
`paid_at` NULL then means nothing. A failed lookup writes neither column.
Existing orders fill on their next sync; older ones via
`shopify-orders-backfill.yml`. Verified by
`scripts/tests/shopify-order-paid-at.test.mjs` and the `shopify_order_paid_at`
verify row.

## AI credit billing — `20261001120000_ai_credit_billing.sql`

Apply after `20260919120000` (Stripe billing) and `20260929074429` (On Deck,
optional: without it the summary simply omits the On Deck card). Adds the
customer AI-credit ledger: `ai_credit_ledger` (append-only),
`ai_credit_accounts` (running balances, `held <= included + purchased` as a
CHECK), `ai_credit_reservations` (one row per metered operation, keyed by its
request id), the private configuration `ai_billing_settings` /
`ai_provider_rates` (no rows committed, service role only) and the readable
`ai_credit_packs` catalogue, plus `billing_plans.included_ai_credit_micros`.
Service-role RPCs `ai_credit_open` / `_step` / `_settle` / `_sweep` meter
`silo-chat` and `on-deck-prepare`; `ai_credit_grant_included` /
`_grant_purchase` are called by `stripe-webhook` and `stripe-billing` sync;
`ai_credit_summary()` is the one client read (active company, customer dollars
only); `ai_credit_reconcile()` backs the `AI credit ledger` verify row.
**With no `ai_billing_settings` row the feature is off and nothing changes.**
Rollout, configuration and rollback: `docs/ops/ai-credits.md`. Verified by
`scripts/tests/ai-credit-database.test.mjs` (28, six mutations) and
`ai-credit-concurrency.test.mjs` (3 real-PostgreSQL races, two mutations).

## Card splits under pg_safeupdate — `20261001130000_card_splits_safeupdate.sql`

Re-creates `set_card_transaction_splits` with its scratch-table reset written
as `delete from tmp_split where true;`. Supabase preloads `pg_safeupdate` for
API sessions and it refuses a WHERE-less DELETE, so every split save failed
with "DELETE requires a WHERE clause". No other change; grants re-asserted.
`scripts/tests/no-unqualified-delete.test.mjs` refuses a bare DELETE in the
latest definition of any function, since PGlite does not load safeupdate.


## Shopify-initiated install — `20261007120000_shopify_app_install.sql`

ADDITIVE: nothing in the current Integrations flow reads or writes these
objects. Shopify's App Store review requires OAuth to start the moment Shopify
opens the app and forbids asking for the store domain, so when Shopify opens
SILO's public app, the `shopify-app-install` function knows the STORE but not
the person or the workspace. It keeps OAuth state in `shopify_install_states`
(store only) and parks the issued token in `shopify_pending_installs` under the
sha256 of a one-time claim token that only the installing browser holds. An
admin then picks the workspace on `/v2/shopify-install.html`, and
`shopify_claim_pending_install()` moves the token onto `shopify_connections` in
one transaction: a new connection (sync off), a refresh of a connection already
made through the public app (sync kept), or a refusal when the workspace
connects the store another way. Both tables and both functions are service-role
only. Verified by `scripts/tests/shopify-install-database.test.mjs` and the
`shopify_app_install` verify row.

## Shopify expiring offline tokens — `20261130200000_shopify_expiring_offline_tokens.sql`

Shopify stopped accepting non-expiring Admin API access tokens from new public
apps. Measured live 2026-11-30 on the public app's first install: the install
succeeded and the first Admin API call came back *"Non-expiring access tokens
are no longer accepted for the Admin API"*. The token exchange now sends
`expiring=1`, which returns a 1-hour access token plus a 90-day refresh token,
and `ensureShopifyAccessToken` trades the refresh token for a new access token
before each use — the same place that has always re-minted client-credentials
tokens, so every reader was already covered. Adds `refresh_token` and
`refresh_token_expires_at` to `shopify_connections` and `shopify_pending_installs`,
and `shopify_claim_pending_install()` carries them across.

ADDITIVE for every store already connected: `tokenNeedsRefresh` keys off the
presence of a refresh token rather than off `auth_method`, so a connection made
before this keeps using the token it holds, untouched. Those have their own
deadline — Shopify refuses non-expiring tokens from 2027-04-01 — and migrating
them is separate work.

## Meta Ads OAuth state — `20261007130000_meta_oauth_states.sql`

ADDITIVE. Adds `meta_ads` to `ad_platform_oauth_states_platform_check` so the
new `meta-oauth-start` / `meta-oauth-callback` functions (Facebook Login for
Business) can record their CSRF nonce. The pasted System User token path is
unchanged. Verified by `scripts/tests/meta-oauth.test.mjs` (PGlite step) and the
`meta_oauth_states` verify row.

## Card import approval: entity kind — `20261007180000_card_import_entity_kind_on_approve.sql`

Replaces `approve_card_import_batch()` with production's definition (verified
equal to `20260915100000` on 2026-10-07) plus ONE check: a line on an Accounts
Payable account must carry a Vendor and one on Accounts Receivable a Customer,
or approval refuses. QuickBooks rejects the wrong kind only at post time, so an
approved batch could not be posted. Grants are unchanged (`create or replace`
keeps them). Verified by the `card_import_entity_kind` verify row.


On Deck action loop: `20261008212803_on_deck_action_loop.sql` adds assigned context work and findings, freshness readout, saved-evidence enrichment, structured SEO handoff and launch-task reuse. Deploy `on-deck-prepare` after applying; merge alone does not deploy. See `docs/ops/on-deck-action-loop.md`.

## Backend admin RPCs are member-scoped — `20261009120000_workspace_admin_member_scope.sql`

`admin_list_profiles()`, `admin_counts()` and `admin_update_profile()` see and
touch only members of the caller's active company. They used to include every
profile with no membership anywhere, so each tenant's Backend hub listed every
stranded signup and any company's admin could claim one into their own company.
Adds `platform_list_accounts()` (`is_platform_admin()` only, anon revoked) for
Silo Admin's Accounts tab, which names WHY an account has no company (founder
invite never redeemed, team invite pending, unconfirmed). Grants on the three
replaced functions are unchanged (`create or replace` keeps them). Verified by
`scripts/tests/workspace-admin-scope-database.test.mjs` and the
"Backend admin RPCs see only the active company" verify row.

## Security audit hardening — `20261008120000_security_audit_db_hardening.sql`

`create_org_invite` lets only an owner invite an owner or into the finance / exec / admin department. Drops the retired `using (true)` PO / costing / Launch policies that older includes re-create, and revokes `generate_next_po_name` from anon. New table `sample_notification_claims` (service-only, primary key `(sample_id, event_type, claim_key)`): `sample-notify` inserts a claim before it sends, so each trigger delivery happens once. `notify_sample_events()` now signs its calls with Vault secret `sample_notify_trigger_secret` (header `x-silo-trigger-secret`) and a per-transition `event_id`. **Rollout order:** create the Vault secret, apply, deploy `sample-notify`, then set its `SAMPLE_NOTIFY_TRIGGER_SECRET` to the same value. Tests: `scripts/tests/org-invite-authority-database.test.mjs`, `scripts/tests/sample-notify-trigger-events.test.mjs`.


## Inventory workboard is materialized — `20261012210000_inventory_workboard_matview.sql`

`inventory_workboard_v` keeps its name, its 40 columns and their order, and now
reads a new `inventory_workboard_mv` instead of joining
`inventory_on_hand_current_v` to `sales_velocity_by_sku_location_v` on every
request. Speed only: `/v2/inventory.html` fetches the view in seven
10,000-row pages and each one rebuilt the whole 67,605-row join plus a
57,330-group aggregate before honouring its offset, so the cost climbed with the
offset (454ms at offset 0, 2,123ms at offset 60,000) for ~8.6s of database time
per page load. Rows were proved identical on production first: same count, same
totals, same per-row md5 of every velocity-derived column.

The matview is built across EVERY company, because it has no caller to scope it,
so `company_entity_id` is part of both velocity join keys — without it one
tenant's inventory matches another's velocity, and
`sales_velocity_mv_co_loc_sku_name` is UNIQUE on
`(company_entity_id, location_tag, variant_sku, product_name)`, so dropping
company from the key matches on three of four columns. The migration refuses to
record itself if that structure is missing, and separately checks row counts per
company; the structural check is the load-bearing one, because a cross-tenant
join only changes the row count where the borrowed key exists in more than one
company's velocity rows.

`inventory_workboard_v` is therefore `security_invoker = false` with its own
`company_entity_id = active_company_id()` filter — the eleventh such wrapper,
same pattern as `20260708060000` — and the matview is granted to `service_role`
only. `refresh_inventory_workboard_mv()` is service-role only and is called by
`scripts/sync-silo-inventory-sales.mjs` after both input matviews refresh; a
failure there throws rather than being logged and swallowed, because a stale
workboard disagrees with `inventory_on_hand_current_v` and would turn the
nightly dead-stock tie-out red with no sign of the cause. Tests:
`scripts/tests/inventory-workboard-matview-database.test.mjs` (14) and the
`inventory_workboard_mv` verify row.

**The refresh is chained, not called.** `refresh_inventory_workboard_mv()` is invoked from inside
`refresh_inventory_current_mv()` and `refresh_sales_velocity_mv()`, so every caller of either source
refresh gets it: `scripts/shopify-sync.mjs`, the "Refresh inventory mat view" retry step in
`.github/workflows/shopify-sync.yml`, and `handleInventorySnapshot` in `shopify-sync-run` (an edge
function, which would otherwise need a deploy to pick the call up). This was the first review finding on
PR #953, and it was a real defect: the original version called the refresh from
`scripts/sync-silo-inventory-sales.mjs`, whose workflow was retired on 2026-07-08, so on a scheduled run
nothing would have refreshed the workboard at all. It also preserves the property that made
materializing the view safe: as a live join it always agreed with its two sources, unconditionally, and
chaining keeps that true -- including on the hourly sales cron, which refreshes velocity and
deliberately skips the inventory refresh. A failure of the derived refresh is raised, with its own name
in the message so the caller's log does not blame the source refresh that succeeded.
`verify_v2_schema.sql` fails BROKEN if either source function is later replaced without the call.

Because the source refresh and the derived refresh are one statement, a derived-refresh failure aborts it
and the source refresh rolls back with it. That is deliberate -- the two can never disagree -- and it
means a caller must read the RPC's error. `scripts/shopify-sync.mjs` and the workflow retry step already
did; `handleInventorySnapshot` in `shopify-sync-run` did not, and marked its job `success` before the
call, so an on-demand snapshot could roll both matviews back and still answer `ok: true`. Fixed in the
same PR, which is why **`shopify-sync-run` needs deploying** -- merging does not deploy it.

## On Deck freshness cost — `20261016170000`

Replaces `on_deck_source_version` and `on_deck_review_state`, and adds
`sync_jobs_company_type_status_finished`. The fingerprint built itself by
counting whole fact tables, and `on_deck_review_state` called it once per
proposal row: measured on production as the signed-in owner, that call took
**4379 ms, 4409 ms and 8569 ms** against the `authenticated` 8 s statement
timeout, so On Deck had begun failing outright and every draft read "Status
unavailable". The seo branch alone was 1358 ms cold over
`search_console_page_daily` (1.5M rows, 1499 MB, no index on `synced_at`), and
the restock branch 5291 ms cold over 90 days of `sales_by_day` (1.3M rows,
2500 MB) — the same timeout the 2026-10-15 preparation run hit. Both branches
now take their freshness from the `sync_jobs` row the importer already writes
(`search_console_daily` for seo; the restock branch already carried
`inventory_snapshot`/`incremental_sales`/`history_import`), which is sound
rather than approximate because those job types are what every writer of those
tables records. The seo branch measures **24 ms**. The review payload resolves
the fingerprint once per distinct kind instead of once per draft. The ads and
launch branches, the local-date component, the 48-hour expiry gate, the
absent-evidence gate and every grant are unchanged, and
`on_deck_source_version` stays off `authenticated`. Changing the fingerprint's
inputs changes what counts as drift, which since `20261015013000` is a notice
and never blocks an approval. Function replacement plus one index: no table,
policy, grant or data change, and no Edge deploy. The index build takes a brief
lock on `sync_jobs` (37 MB). Re-run `refresh_chat_schema_catalog()` after
applying. Verified by the "On Deck freshness cost" check in
`verify_v2_schema.sql`.

## On Deck evidence drift warns — `20261015013000`

Replaces `on_deck_context` and `on_deck_decide` so that evidence DRIFT no longer
disables a draft. Those three gates (context create/link, revise/edit, approve)
required `source_version` to match `on_deck_source_version()` exactly, and that
fingerprint moves whenever any input table is synced or the company's date rolls
over, so a draft prepared mid-afternoon was unusable the same evening: on
2026-10-15 all five of Baseballism's open proposals read `source_current=false`.
They now block only on an absent evidence basis (`source_version=''`, which an
explicit Refresh sets) and on the 48-hour `valid_until`. Unanswered required
facts, version conflicts, content validity and every permission gate are
unchanged, `on_deck_review_state` still reports `source_current` so the page can
say the data has refreshed, and approval records `detail.evidence_drifted` on its
`action_confirmed` event. Function replacement only: no table, policy, grant or
data change, and no Edge deploy. Re-run `refresh_chat_schema_catalog()` after
applying. Verified by the "On Deck evidence drift" check in
`verify_v2_schema.sql`.

## On Deck review to action — `20261014120000`

Adds persisted preparation pause/failure metadata and structured saved review
answers. Required inputs cannot be removed or reclassified; optional research
may be carried into unpublished work. Full SEO completeness is checked for
ready status and approval. Context links can be detached with an admin reason
without reading or modifying unavailable tasks. Destination work uses reviewed
titles/copy and exact record URLs. Existing company, freshness, displayed-version,
destination permission and duplicate-approval gates remain enforced. Apply before
static/worker release; no Edge change or new secret. Live policy/schema checks
and authorized synthetic-company acceptance remain rollout gates. See
`docs/ops/on-deck-review-action.md` for verification and rollback.

**Additive attribution history (not applied):** `20261028205139_attribution_additive_history.sql` adds a service-only append RPC, atomic `sync_jobs` receipts, and protection for backfilled codes against concurrent normal publication. Apply separately after the attribution evidence migrations; like those migrations it is deliberately outside the repository-wide rebuild (which lacks the prerequisite tables). No new table or client grant. Run `verify_attribution_schema.sql` after approved apply. See `docs/ops/attribution-additive-history.md`.

**Chunked attribution publish:** `20261105060000_attribution_chunked_publish.sql` adds `shopify_attribution_orders_staged`, `stage_shopify_attribution_orders()` and `finalize_shopify_attribution_day()`, so a day too large to send in one request goes up in slices. It splits the REQUEST, not the transaction: chunks land in the staging table, which is RLS-on with no policy and readable by nobody, and finalize promotes them into `shopify_attribution_orders` and writes the day row together, under the same advisory lock, supersede rule and revenue reconciliation as before. `publish_shopify_attribution_day()` is unchanged and still handles every day small enough to send whole. The first version of this file (#1142) wrote evidence in place and was replaced by #1143 before it was applied anywhere; the migration drops that three-argument function if it exists. Like the other attribution migrations it sits outside the repository-wide rebuild, which lacks the prerequisite tables. Run `verify_attribution_schema.sql` after apply. See `/mnt/project-files/specs/attribution-chunked-publish-2026-11-05.md`.

## Freight bookings and one arrival date — `20261028220000`

Adds `shipment_bookings` (a forwarder booking / container) and
`incoming_shipments.booking_id`, so a consolidated container carrying several
POs is one object with one set of dates instead of a row per PO with the dates
re-typed. `container_ref` was set on 0 of 13 production shipments, so nothing
had to be migrated into it.

Adds `v_po_arrival`: per PO, `planned_arrival` (the PO's own typed date),
`current_eta` (the latest ETA across its shipments and their bookings, actual
arrival winning over estimate), `effective_arrival_date` (current ETA falling
back to the plan — the one to display and sort by), `arrival_variance_days`,
a dates-first `arrival_state` and `status_conflicts_with_shipments`. Those
columns are appended to `v_po_incoming_summary`, `v_po_header_summary`,
`v_po_open_planning_lines` and `v_launch_po_product_lookup`, and
`v_po_shipment_lines` gains the booking and the effective dates. No existing
view column is renamed, retyped or reordered, and `po_headers` is never
written: the plan stays the plan and the variance is the signal.

`v_po_open_planning_lines.planning_date` and `month_key` now prefer the
shipments' ETA, and the three logistics reports (`c1000000-…-0002/0003/0004`)
measure arrival against `effective_arrival_date` instead of the plan alone —
their two tie-outs are rebuilt accordingly and a third is added for the
booking join. Dashboard tiles that listed `expected_arrival_date` gain
`current_eta` and `arrival_state` beside it. Blake approved the re-baseline on
2026-10-28 ("we aren't utilizing dates properly so not worried about the
re baseline").

RLS on `shipment_bookings` matches `incoming_shipments` exactly (company-scoped
read and write, admin-only delete), plus a trigger that refuses to pair a
shipment with another company's booking even for a service-role write.
Deleting a booking sets its shipments' `booking_id` to NULL and never deletes
them. Re-run `refresh_chat_schema_catalog()` after applying (the migration does
it). Verified by the "Freight bookings above the shipment" check in
`verify_v2_schema.sql` and by
`scripts/tests/shipment-booking-arrival-database.test.mjs`.

- `20261103201000_windsor_sync_consent.sql`: new Windsor accounts start paused; one-time enablement of existing successful TikTok/Klaviyo accounts. Apply before scheduler rollout; does not alter schedules.

- `20261103210000_windsor_live_mcp.sql`: default-off live LLM publication, grant-company RLS resolver, no stored source rows. Deploy `mcp` and `windsor-broker` separately with approval.

- `20261103230000_windsor_live_mcp_activity.sql`: records authorized live MCP activity using the existing hourly-throttled grant touch. Apply after the live MCP migration; does not extend expiry or revive idle grants. No function deployment required for this SQL-only correction.

- `20261103233717_connected_sources_neutral_names.sql`: neutral view `connected_source_metrics_daily_v` (security_invoker) over the connected-source metrics table; vendor-named tables hidden from the chat catalog and MCP allowlist; catalog descriptions no longer name the vendor. No deploy.

- `20261104000500_meta_custom_conversions.sql`: `meta_custom_conversion_daily` (long format: one row per company × account × object × day × Meta `action_type`, `level` either `campaign` or `ad`), `meta_custom_conversions` (the id → name lookup, filled best effort from `GET /act_<id>/customconversions`) and `meta_custom_conversion_daily_v` (security_invoker, adds `conversion_name` with the id as fallback). These are the custom conversions and custom pixel events the ads sync used to read out of Meta's `actions` array and discard, which is why a column visible in Ads Manager — Baseballism's "Black Friday 2026 Sign ups" — existed nowhere in SILO. Additive: no existing marketing table is altered, and the sync writes these in its own try/catch so a database without the migration keeps syncing exactly as before. The two levels describe the same conversions over the same spend — filter to one, never sum both — and the counts are Meta's own credited numbers, never to be added to net sales. A row is written for every entry Meta returns, **including an explicit zero**: "not reported" is the action_type being absent from the response, while a zero is a restatement that must overwrite the count stored earlier under the same `row_hash`. Owes a deploy of `ad-platform-sync-run` (its vendored copy of the sync core changed). Verified by the "Meta custom conversions" check in `verify_v2_schema.sql` and `scripts/tests/meta-custom-conversions.test.mjs`.

- `20261104001000_meta_reach_frequency.sql`: nullable `reach` (bigint) and `frequency` (numeric(10,4)) on `marketing_kpis_daily` and `meta_ad_performance_daily`, with column comments and a catalog note. Additive — no existing column changes and no row is rewritten; the sync requests the two insights fields behind the same all-or-nothing guard as thruplays, so an account that refuses them loses only these columns. **Neither is additive**: `reach` is unique people (summing counts a person once per row) and `frequency` is impressions ÷ reach (averaging weights a 10-impression day like a 10,000-impression one). Roll-ups recompute frequency from impressions ÷ reach; a true de-duplicated reach for a period can only come from Meta for that period. Owes the same `ad-platform-sync-run` deploy as `20261104000500`.

- `20261104003000_meta_custom_conversions_revoke.sql`: revokes the default `insert`/`update`/`delete` grant that `authenticated` picked up on `meta_custom_conversion_daily` and `meta_custom_conversions` (measured on production after `20261104000500` was applied). Nothing was exposed — RLS is on and each table carries a single company-scoped SELECT policy, so those writes were already refused — but `verify_v2_schema.sql` asks for the stricter posture used by `integration_feed_health`, and reports CRITICAL until this runs. Tightening only and idempotent; the service-role sync is unaffected.

## Workspace menu visibility — `20261104014709_workspace_module_visibility.sql`

Adds `workspace_module_visibility`, one boolean per company/module. Missing rows
mean on. Active company members can read; only active company owner_admin/admin
members can insert/update. No delete privilege, billing or entitlement behavior.
The Silo Modules tab saves one switch at a time and verifies the returned row.
Apply separately before enabling edits; a missing table preserves existing menus
and shows an unavailable message in settings. No migration was applied by this task.

## Attribution reporting stores — `20261110024500_attribution_reporting_stores.sql`

Adds `company_settings.attribution_store_ids` (`uuid[]`, `not null default '{}'`):
the Shopify connections offered on `/v2/silo-attribution.html`, chosen on the
Company tab of Workspace Settings.

- **Empty means "not configured"**, never "no stores". The page then keeps its
  previous behaviour of offering every store with collected sales, so an
  unconfigured workspace does not get a blank report. That is also why the
  column is `not null`: a third, null state would be one more branch readers
  could get wrong.
- **Reporting only. It never gates collection.** The sync chooses what to
  collect from the `ATTRIBUTION_COVERAGE_COMPANIES` repo variable and
  `shopify_attribution_coverage`, and reads this column nowhere. Clearing a
  store here must not stop its history being gathered — past Shopify's 60-day
  order-access limit those days cannot be recovered. `verify_v2_schema.sql`
  fails CRITICAL if any database function starts reading this column.
- No new policies: `company_settings` already carries RLS, with SELECT scoped
  to the active company and UPDATE additionally requiring
  `is_owner_admin_of_active_company()`. A new column inherits both, so changing
  which stores feed Attribution is an owner/admin action.
- It replaces a heuristic, not a blank: the picker used to offer any store with
  money on any collected day (PR #1016), which keeps a store that sold once
  months ago and says nothing about which store matters.
- Apply separately. Until it is applied the settings card feature-detects the
  missing column (`42703`) and says it is unavailable, and the Attribution page
  falls back to its previous behaviour.

## Shopify order discount codes — `20261110083000_shopify_order_discount_codes.sql`

- **`shopify_orders.discount_codes`** (jsonb array, upper-cased, de-duplicated)
  and **`shopify_orders.refunded_subtotal`** (refunded merchandise, tax
  excluded). NULL means not captured yet. Written by the Shopify sync core and
  its pinned copy in `ad-platform-sync-run`; a database without the columns
  makes the sync retry without both (`discount_codes_skipped`).
- **`shopify_order_discount_codes_v`** (security_invoker): one row per order x
  code with the company's business day and `net_subtotal`.

## Affiliate Studio — `20261110084000_affiliate_studio.sql`, `20261110085000_affiliate_studio_ledger.sql`, `20261110086000_affiliate_portal.sql`

Apply in that order, after `20261110083000`. Runbook and architecture:
`docs/ops/affiliate-studio.md`.

- **084000**: `affiliate_program_managers` + `can_manage_affiliate_programs()`,
  `affiliate_programs` (terms version bumps when the text changes),
  `affiliate_prospect_sources`, `affiliate_discovery_runs` (service-role
  writes), `affiliate_prospects` + `affiliate_prospect_observations`
  (append-only provenance), `affiliate_suppressions` (normalized on insert) +
  `affiliate_outreach_can_contact()`, `affiliates`, `affiliate_access_tokens`
  (hashes only, no client privileges) + `affiliate_access_token_state_v`
  (definer, company-filtered, no hash), `affiliate_codes` (no overlapping
  windows across affiliates), `affiliate_links`, `affiliate_outreach_batches`,
  `affiliate_outreach_drafts` (suppression checked on approval; sent needs a
  marker and evidence). Appends `affiliate_discovery` to `sync_jobs.job_type`.
- **085000**: `can_approve_affiliate_commissions()`, `affiliate_attributions`
  (unique per order per company), `affiliate_commission_periods` (approval
  only through `affiliate_approve_period()`), `affiliate_commission_ledger`
  (append-only), `affiliate_payout_accounts`, `affiliate_payouts`,
  `affiliate_payout_items` (one claim per ledger line), the resolver, accrual,
  period and payout functions, and `affiliate_balances_v`,
  `affiliate_performance_v`, `affiliate_program_health_v`.
- **086000**: `affiliate_notifications` and the service-role-only portal
  functions (`affiliate_issue_access_token`, `affiliate_portal_*`).
- No affiliate table grants anything to `anon`. Verify:
  `verify_v2_schema.sql` checks "Shopify order discount codes" and
  "Affiliate Studio". Tests: `scripts/tests/affiliate-studio-database.test.mjs`.

## Affiliate loop — `20261110180000_affiliate_loop.sql`

Apply after `20261110170000`, then deploy `affiliate-invite` and `mcp`.
`affiliate_programs.default_discount_percent` (default 10; NULL = off): when an
affiliate becomes active with no live or waiting code, a trigger queues a
pending code (first name + percent, numbered when taken, via
`affiliate_suggest_code`) for the company's AI to create (`codes:create`); a
refusal never stops the join. A pending code going active is stamped
`live_notice_at`; `affiliate_claim_code_notices(code?, limit)` (service role
only) claims each stamp once, and `affiliate-invite` `deliver_code_notices`
emails the rep their code and link (kicked by `mcp` right after the mark,
swept nightly). `affiliate_resolve_attributions` / `affiliate_accrue_commissions`
accept the service role for the nightly `affiliate-commissions.yml` run; every
person keeps the company + manager gate. `sync_jobs.job_type` gains
`affiliate_commissions`.

## Affiliate portal brand switcher — `20261110190000_affiliate_portal_brands.sql`

Apply after `20261110180000` and **before** deploying `affiliate-portal` (it
adds a column). A rep who reps two brands has two affiliate records, one per
company, because a program and its ledger belong to a company; that does not
change. What changes is the way in: the portal shows a brand menu instead of
sending the rep back to their inbox.

Adds `affiliate_contact_key(email)` (one spelling of address identity:
SHA-256 of the lowercased, trimmed address) and
`affiliate_access_tokens.mailed_to_hash`, which holds that key for the
recipient a portal token's raw value was mailed to — and nothing else. It is
set only by `affiliate_portal_issue_mailed_token(...)`, which mints through
`affiliate_issue_access_token` (keeping its revoke and ownership checks),
refuses unless the recipient passed is still the affiliate's own address, and
then records it. The portal uses that path for sign-in
(`20261110170000`), renewal and a switch. It is **not** used by
`affiliate-invite`'s staff `portal_link`, whose raw URL goes to a manager
(mailing it is optional), nor by the one `affiliate-portal`'s `accept`
returns, which whoever finished a signup link holds.

`affiliate_portal_brands(token_hash)` and
`affiliate_portal_switch_token(token_hash, affiliate_id, new_hash, expires)`
(both service role only) then require a token that is bound **and** whose
affiliate still carries that address, and match other records on the bound
recipient rather than on today's `contact_email`. Both guards are load-bearing
and neither is sufficient alone:

- without the binding, a manager of company A could take a rep's A link and
  open their company B portal;
- without the re-check, a manager could take a genuinely mailed link for an
  affiliate whose address they control and then edit that affiliate's address
  to a victim's, walking the old token into the victim's other company —
  `contact_email` is writable by `affiliates_write`.

The switch mints a fresh portal token for the one record chosen, binds it to
the same recipient, and mails nothing; every later read still goes through
`affiliate_portal_resolve` / `_statement` / `_feed` on that token alone, so no
session ever sees two brands. Its refusals are worded identically, so the menu
stays the only way to learn what exists on an address.

## Affiliate rep photo and outreach message — `20261111020000_affiliate_rep_photo_outreach_message.sql`

Apply **before** deploying `affiliate-portal`. Additive; changes no data.

- `affiliates.photo_url` (https only) and `affiliates.photo_hidden`. A rep sets
  or removes their photo in the portal; `affiliate-portal` stores the image in
  `affiliate-feed-images/<company>/affiliate-photos/<affiliate>-<time>-<random>.jpg` (a new object per upload; only the photo a request replaced is deleted after its update lands) and writes
  these columns with the service role only after the portal token resolves to
  that affiliate. A card shows: nothing when hidden, else the rep's own photo,
  else the photo SILO found for them as a prospect.
- `affiliate_programs.outreach_subject` / `outreach_body`: the wording every
  NEW outreach draft starts from (Studio settings). NULL means SILO's built-in
  message. The body must keep `{signup_link}`.

## Affiliate portal sign-in — `20261110170000_affiliate_portal_signin.sql`

Apply after `20261110160000`, then deploy `affiliate-portal`. Adds
`affiliate_portal_signin_subjects(email)` (service role only): the active or
paused affiliates whose address on file is that email. It first reserves the
address for 10 minutes in `affiliate_portal_signin_throttle` (a hash, no
address; RLS on, no client access), so two requests at once mail once, and
returns nothing while reserved or after any portal email to it in the last 10
minutes. The portal's sign-in box calls it through `affiliate-portal`
(`signin`), which mails each one a fresh portal link at the address on file and
answers the same whether or not any was sent. `affiliate_portal_statement`
totals gain `sales_cents` (each credited order once, at its attribution's
current commissionable base; NULL when none is known) and `today`, the
company's own calendar day.

## Affiliate codes via the person's AI — `20261110160000_affiliate_codes_via_ai.sql`

Apply after `20261110150000`, then deploy `mcp`, `affiliate-portal` and
`affiliate-invite`. Adds `affiliate_codes.status = 'pending'` (asked for in
Affiliate Studio, waiting to be created in Shopify; earns nothing and is handed
out nowhere) with `discount_percent`, and the Shopify discount id, time and app
once created. New developer-platform scope `codes:create` (its own box on the
consent screen) with `silo_api_codes_to_create` and `silo_api_mark_code_created`:
the person's OWN AI, signed in to their own Shopify, creates each code there and
records it, which makes it active (one write against the cap). SILO writes
nothing to Shopify. `affiliate_program_store_url(company, program)` is the one
rule for where affiliate links open: the program's store address, else the
company's Shopify domain only when it has exactly one active store. A public
`affiliate-feed-images` bucket holds Ad Studio pictures a manager shared with
affiliates (same content-addressed path; written only into the active company's
folder by someone who manages affiliate programs).

## Affiliate portal feed — `20261110150000_affiliate_portal_feed.sql`

Apply after `20261110140000`, then deploy `affiliate-portal`. Adds
`affiliate_programs.store_url` and `affiliate_feed_items`: launches, products
and Ad Studio campaigns a brand shares with its affiliates (Affiliate Studio →
Share). Each row is a snapshot of only what an affiliate may see; written only
by someone who may manage affiliate programs. `affiliate_portal_feed(token
hash)` (service role only) returns a portal link's feed, the store address
and the affiliate's codes in effect today; the function builds each link as
`<store>/discount/<CODE>?redirect=<path with UTMs>`, so the code is applied
at checkout and commission still comes only from the code.

## Company logo — `20261110140000_company_logo.sql`

Apply after `20261110130000`, then deploy `affiliate-portal`. Adds
`company_settings.logo_url` and a public `company-logos` bucket (PNG, JPEG,
WebP; 1 MB). Owners upload in Settings → Company; writes are limited to an
owner of the active company, in that company's own folder, and a CHECK holds
the stored address to that folder. The outreach email (`affiliate_outreach_html`,
now with a 4th logo argument) and the affiliate join and portal pages show the
logo in place of the initial badge; without one, nothing changes.

## Affiliate outreach email button — `20261110130000_affiliate_outreach_email_button.sql`

Apply after `20261110110000`. No deploy. Re-states `affiliate_outreach_html()`:
table-based layout, the join button as an email-safe table cell, and the link
always shown as text under it (Gmail dropped the first button).

## Affiliate follow-up outreach — `20261110120000_affiliate_followup_outreach.sql`

Apply after `20261110093000`, then deploy `affiliate-invite`. A second approved
message to an email the program already has reuses that affiliate record
(fresh link) instead of failing on `affiliates_identity`; an ended invite is
reopened; an active, paused, or joined-then-ended affiliate is skipped with a
readable reason.

## Affiliate outreach HTML — `20261110110000_affiliate_outreach_html.sql`

Apply after `20261110093000`. No deploy. `silo_api_claim_outreach` now returns
`html` next to `body` for each message: the company's name, the approved text
(escaped), and the signup link as a "See the program and join" button.
`affiliate_outreach_html()` builds it and is callable by no client role.

## Affiliate outreach via the user's own AI — `20261110093000_affiliate_outreach_send_scope.sql`

Apply after the four Affiliate Studio migrations, then deploy `mcp`.

- Adds the opt-in `outreach:send` scope to `silo_api_consent()` and the two RPCs
  to `silo_api_path_allowed()`; `silo_api_writes.kind` gains `outreach_claim`.
- `silo_api_claim_outreach(program, limit, idempotency_key)`: one ACTIVE
  program, approved drafts only, suppressed recipients skipped with a reason,
  at most 25 and never past the 50/day write cap; a replay with the same key
  returns the same drafts (fresh signup links) and spends nothing. The caller
  must still be an Affiliate Studio manager of the grant's company.
- `silo_api_mark_outreach_sent(draft, evidence)`: only drafts THIS grant
  claimed; idempotent. Drafts and batches record the app ("Via <app>").
- SILO still sends nothing: the person's AI sends from their own mailbox.
  Verify: `verify_v2_schema.sql` check "outreach:send tools". Tests:
  `scripts/tests/affiliate-outreach-mcp-database.test.mjs`.

## Affiliate AI research and list import — `20261110100000_affiliate_ai_research.sql`

Apply after the Affiliate Studio migrations, then deploy `affiliate-research`.

- `ai_credit_reservations.feature` accepts `affiliate_research` (one credit hold
  per research run, charged only when at least one creator is kept).
- `affiliate_prospects.source` accepts `ai_research`. Imported lists keep using
  the existing `csv_import`.
- No new table, policy or function. Verify: `verify_v2_schema.sql` check
  "Affiliate AI research". Tests: `scripts/tests/affiliate-research-edge.test.mjs`.

## Demo workspaces — `20261111234000_company_settings_is_demo.sql`

Adds `company_settings.is_demo` (`boolean`, `not null default false`): true for a
workspace kept for a vendor app review or a sales demo rather than a customer.

- **It means one thing: "do not judge this workspace as client health."** The
  daily `reconcile-integrations` pass skips it, so its deliberately empty
  connections stop being reported as a client's sync problem. On 2026-11-11
  seven of that pass's eight findings were two such workspaces, and it had been
  red for six days on work nobody owed.
- **Not a permission, not a billing state, not a data boundary.** RLS is
  unchanged and a demo workspace's own members see exactly what they saw
  before. `verify_v2_schema.sql` fails CRITICAL if an RLS policy ever reads the
  column, because that would quietly make a reporting flag into a boundary.
- **Defaults to false**, so every existing workspace keeps today's behaviour
  and becoming a demo is always somebody's explicit act. `not null` for the
  same reason as `attribution_store_ids`: a third, null state is one more
  branch readers could get wrong.
- **Which workspaces are demos is data, never code.** Nothing in `scripts/`
  names a company; the pass reads the flag. Set it per deployment.
- No new policies: `company_settings` already carries RLS, and a new column
  inherits it. Verify: `verify_v2_schema.sql` check "Demo workspaces". Tests:
  `scripts/tests/integration-reconcile.test.mjs`,
  `scripts/tests/integration-reconcile-run.test.mjs`.

## `20261112040000_plaid_auto_refresh_requested.sql` — a scheduled sync can ask the bank to re-fetch

`plaid_connections.auto_refresh_requested_at` (nullable `timestamptz`). One
column, one purpose: the cooldown on an automatic `/transactions/refresh`.

- **The gap it closes.** A Plaid feed can stop delivering while nothing looks
  wrong: the cursor returns empty pages, the item stays `active`, balances keep
  refreshing, `plaid_sync_exceptions` is empty and every scheduled run reports
  success. The date-range top-up covers the case where *Plaid* holds days our
  cursor missed. It cannot cover the case where Plaid was never given them,
  because the institution went quiet toward Plaid — and only
  `/transactions/refresh` makes Plaid go and ask. That was reachable only from
  the "Ask bank to re-fetch" button, so the feed stayed stale until a person
  noticed. One production feed sat silent for eight days that way.
- **When it fires.** Only on the one signature nothing else can fix: the cursor
  delivered nothing, AND the date-range read found nothing we did not already
  hold, AND the account has been silent at least `SILENT_DAYS_BEFORE_TOP_UP`
  days, AND the connection is `active`. A delivering, current or brand-new feed
  is never kicked.
- **Stamped before the request, not after**, so a refused or lost call waits out
  the window instead of being retried every six hours. The add-on is billed per
  call and rate-limited, and a plan without it rejects with `INVALID_PRODUCT`.
- **The grain is the connection, not the account**, because
  `/transactions/refresh` takes an access token and refreshes the whole item.
  Per account would fire the same refresh once per mapped account.
- **The rows arrive later.** The institution answers asynchronously, so the
  request returns before any transaction does and the next ordinary sync
  collects them. Nothing waits.
- A person pressing the button does not stamp the column: that path still
  writes nothing at all, which its own test pins.
- No new policies: `plaid_connections` already carries RLS and a new column
  inherits it. Verify: `verify_v2_schema.sql` check
  "plaid_connections.auto_refresh_requested_at". Owes a `plaid-finance` **and**
  a `plaid-scheduled-sync` deploy, because the scheduled function bundles the
  same handler. Tests: `scripts/tests/plaid-finance-handler.test.mjs`,
  `scripts/tests/plaid-scheduled-sync.test.mjs`,
  `scripts/tests/plaid-sync.test.mjs`.

### 20261112220000_affiliate_order_match_index.sql — the affiliate order match

`shopify_orders_co_created_coded_idx`, a partial index on
`(company_entity_id, shopify_created_at) where discount_codes is not null and
jsonb_array_length(discount_codes) > 0`.

- **What it fixes.** `affiliate_resolve_attributions` (20261110180000) scans a
  company's orders for its window and keeps the ones that carry a discount
  code. `shopify_orders_co_created_idx` served the company and date columns, so
  the code test ran as a FILTER — which **detoasts `discount_codes` for every
  order in the window**, not only the ones that used a code. Measured on
  production 2026-11-12, 48 days of one company's orders: 8,744 rows kept,
  35,593 removed by the filter, **12.3s cold and 6.8s warm for the scan alone**
  against the **8s** statement timeout every caller shares (PostgREST connects
  as `authenticator`, which sets it; `set role service_role` does not lift it).
  Both the nightly job and Studio's "Update commissions" were cancelled every
  time, so on a high-volume store an affiliate order could never appear — while
  nothing went red elsewhere, because the orders themselves imported fine.
- **The predicate must stay identical to that function's WHERE clause**, both
  conditions. Change one and the planner stops using the index, silently.
- The existing gin index on `discount_codes` stays: it answers containment
  lookups (`@> '["CODE"]'`), not this range scan.
- Index only — nothing is rewritten and no existing index changes. It holds a
  brief ACCESS EXCLUSIVE lock on `shopify_orders` while it builds, so apply it
  when a Shopify sync is not mid-run. **No deploy owed.**
- Verify: `verify_v2_schema.sql` check "Affiliate Studio". Tests:
  `scripts/tests/affiliate-commissions.test.mjs`.
### `migrations/20261113010000_security_review_fixes.sql` — four findings from the 2026-11-12 security review

Read-only review; nothing here changes a row a person sees, a page, or a permission the app uses.
Each part was verified against production before it was written.

- **The read-only report engine refuses outbound HTTP.** `silo_sql_refused_function`
  (20261030100000) refused `set_config` and the SQL-executing functions, but not the ones that make
  the *database itself* issue a request. `select net.http_post('https://…', <rows>)` is a SELECT, so
  it passed every shape check, and the guard returned null for it (called with that exact string on
  production). `authenticated` and `anon` hold EXECUTE on `net.http_*` and every `extensions.http*`
  function **and** USAGE on both schemas. Reachable from Ask SILO, every saved report, every v3 tile
  and the developer API's `query`. Not cross-tenant read — the runners are SECURITY INVOKER and RLS
  still bounds the rows — but egress for rows the caller may read, out of a channel SILO does not
  log, plus SSRF from inside the database. **Not exercised:** proving it means a real outbound
  request from production. The grants are deliberately *not* revoked: that was tried on 2026-10-14
  and the correct `from PUBLIC` form kills `trg_sample_notify`, because `net.http_post` has
  `proacl = null` and `postgres` holds it only through PUBLIC. The patterns are shaped to avoid one
  specific false positive — a bare `\mhttp\M` also matches the `http` in `'http://shop/' || handle`,
  so any report with a link column would stop running.
- **`ar_sync_status_v` stops disclosing the retired sheet URLs.** `GET /rest/v1/ar_sync_status_v`
  with only the public anon key answered 200 / 1198 bytes including `payload.sources` — the Google
  Sheets publish-to-web CSV URLs that were Critical 1 of the 2026-10-14 audit. Latent rather than
  live: those URLs 401 since Blake unpublished both workbooks. `job_sync_state` has no
  `company_entity_id`, so there is no tenant filter to add — the column list is the boundary.
  `payload` is now an **allowlist** built with `jsonb_build_object` from the four keys
  `v2/backend.html` reads, so a key written into that row later is not disclosed by default; anon
  loses SELECT (the page is `requireAdmin()`-gated and is the view's only reader since #1241); and
  the stored `sources` key is cleared. `security_invoker = false` is restated — this view has been
  flipped by a blanket pass once before (20260805030000) and returns zero rows to everyone when it is.
- **Integration credentials stop being browser-readable.** `quickbooks_connections`,
  `klaviyo_connections` and `ad_platform_connections` granted SELECT on `access_token` /
  `refresh_token` / `api_key` to `authenticated`, behind a policy that admits any admin — and
  `is_admin_user()` passes for nearly every profile. Closed the way `shopify_connections` was in
  20260928120000: **revoke the TABLE grant, re-grant every column except the credentials**, computed
  at apply time. A column-level revoke on its own is a no-op while a table-level grant stands, which
  is how the first draft of this migration was written. INSERT and UPDATE stay — the admin pastes a
  Meta token and a Klaviyo key into `v2/integrations.html` — so a credential can be handed in and
  never handed back. Covers the MCP path too: `silo_api_exec`, which owns the SECURITY DEFINER
  `silo_api_query`, is a member of `authenticated` with inheritance and holds no grant of its own.
- **One SELECT policy stops applying to PUBLIC.** `ad_platform_connections_admin_select` had
  `polroles = null` while its two siblings name `authenticated`. Not a leak — an anon request got
  `42501` from `active_company_id()` rather than rows — but a role-less permissive policy should not
  sit next to two that name their role.

**Ships with `v2/integrations.html`**, which must name the QuickBooks card's columns before the
revoke lands or `loadQboConnection`'s `select('*')` fails with "permission denied for column
access_token". Both are in the same PR and the page is live on merge, so the order is safe either
way. **No function deploy.** Verify: `verify_v2_schema.sql` checks "readonly_query_egress_guard",
"ar_sync_status_v_no_credentials", "connection_credentials_not_browser_readable",
"ad_platform_select_policy_roles" — all four return CRITICAL/MISSING on production until it is
applied. Tests: `scripts/tests/security-review-fixes-database.test.mjs` (20 checks, 9 mutations),
`v2/tests/unit/connection-credentials-not-selected.test.js`.

## 20261113030000_payment_request_vendor_suggestions.sql + 20261113040000_nav_profile_in_entity_meta.sql

Two company-specific literals in shared code become company **data**, which the project rule
requires and which closes one real disclosure.

- **`payment_request_vendor_suggestions`** (company, vendor name): the hints the Payment Request
  form's datalist offers. These were **195 vendor and ambassador names written into
  `v2/purchase_request.html`**, merged into the datalist only when `_co.entity_key === 'baseballism'`.
  That gate decided what was *displayed*, never what was *delivered*: a static array ships to every
  tenant's browser whatever company the reader is in, and `financehub` is a public repository, so the
  names were readable in devtools and on GitHub by anyone. Blake, 2026-11-13: *"yes move to
  baseballism own so can't be found with f12 lol."* RLS (`select` scoped to `active_company_id()`,
  writes additionally `is_admin_user()`) is the boundary now; `anon` is revoked.

  **The table is created EMPTY on purpose.** Seeding it is a data load run against production and
  deliberately not committed — committing the names would move them from one public file to another.
  The form already learns suggestions from the company's own prior `payment_requests` (newest 1,000),
  so this table only adds names not used yet or aged out of that window. Nothing here gates a
  submission: an empty table, a missing table (before apply) or a failed read each just mean fewer
  suggestions, and the page logs and carries on.

- **`entities.meta.nav_profile`** (`'grandfathered' | 'standard'`, unset = `'standard'`): the sidebar
  profile. `v2/nav-config.js` decided it with `entity_key === 'baseballism'`, so no second workspace
  could get the fuller menu without a code change and the file named the tenant SILO grew up in. The
  `meta.nav_profile` seam already existed and was already checked **first**, which is why
  20261113040000 is safe to apply **before** the frontend ships: under the old code meta and the
  entity_key branch agree, so applying it changes nothing.

  **Apply 20261113040000 before the frontend ships.** Unapplied, the new `nav-config.js` resolves
  that workspace to `'standard'` and its sidebar loses Reviews, My Reviews, Compensation, the TikTok
  Live Schedule and the Marketing Report. Nothing is exposed — RLS is untouched and every URL still
  works — and applying it restores the menu on the next page load. Granting any workspace the fuller
  menu is now one `update` of this flag.

Also in the PR, needing nothing applied: **Silo Attribution opens to every workspace** (its pilot
gate was Baseballism's entity id; the page was always company-scoped, and its own guard still refuses
an unresolved or switched company, with the company id shape-checked before it reaches the coverage
probe), the **concept → PO picker is deleted** from `v2/po-builder.html` (Product Studio's Ready-for-PO
path and the `?fromConcept=` deep link are untouched), and the **dead per-company Melio fallback** is
removed from `payment-request-forward-melio` — dead because that company's `company_settings` already
carries `bill_pay_provider` and `bill_pay_forward_email`, so the first branch has been the answer for
every call.

**No deploy is owed.** The `payment-request-forward-melio` source changed, so a deploy of that one
function is optional and behaviour-neutral; until it happens the drift check will name it. Verify:
`verify_v2_schema.sql` check "Company-data nav profile and vendor suggestions" returns MISSING on
production until both are applied. Tests: `scripts/tests/nav-profile.test.mjs`,
`performance-suite.test.mjs`, `silo-attribution-access.test.mjs`, `bill-pay-forwarding.test.mjs`,
`customer-readiness-ui.test.mjs`, `workspace-modules.test.mjs`, `v2/tests/browser/home-cards.test.js`.

### `migrations/20261113050000_affiliate_paypal_payouts.sql` — affiliate payouts through the company's own PayPal

The first payout rail that actually sends money. **The money is the COMPANY's**,
from their own PayPal business account to their own affiliates; SILO's platform
PayPal is not in the path, holds nothing and funds nothing. Full reasoning in
`docs/ops/affiliate-studio.md`.

- **`affiliate_payout_connections`** — the company's own PayPal credentials, one
  row per company. **No grant to any client role**: `client_secret` can move the
  company's money. Written only by the `affiliate-payouts` edge function.
- **`affiliate_payout_connection_status_v`** — what a member may know: whether
  the rail is connected and working. `security_invoker = false` with an explicit
  `active_company_id()` filter (that filter IS the tenant boundary) and no
  credential columns (the column list IS the disclosure boundary). Same split as
  `stripe_connect_accounts` / `stripe_connect_status_v`.
- **`affiliate_payout_accounts`** — gains `'paypal'` as a provider and a
  `payout_email`, set by the AFFILIATE in their own portal. Deliberately not
  `affiliates.contact_email`.
- **`affiliate_payout_sends`** — one row per ATTEMPT, written BEFORE the call
  with a deterministic request id (unique index). A call that never answered is
  state `unknown` and blocks another attempt.
- **`affiliate_payout_send_claim()` / `affiliate_payout_send_record()`** —
  service role only. The claim takes the program money lock and refuses a payout
  that is not approved, an affiliate with no address, and anything already in
  flight. The record marks the payout paid ONLY on the provider's confirmation,
  with PayPal's own ids as the evidence, and refuses to rewrite a terminal
  answer. `affiliate_mark_payout_paid()` is unchanged and still refuses every
  non-manual method.
- `affiliate_programs.payout_method` and `affiliate_payouts.method` gain
  `'paypal_payouts'`. Both CHECKs are dropped BY DEFINITION, not by a guessed
  name, because production holds hand-applied objects whose names may differ.
- Ends with `attach_stamp_company_entity_id_triggers()` and
  `attach_affiliate_same_company_twins()` — the new table references
  `affiliate_payouts`, so it needs the composite twin, and the twins function
  last ran before this table existed.

Verify block: `Affiliate PayPal payouts`. Deploy `affiliate-payouts` (new) and
`affiliate-portal` after applying.

### `migrations/20261113080000_affiliate_auto_share_launches.sql` — a launch shares itself with the affiliates

Adds `affiliate_programs.auto_share_launches` (default on) and triggers on `launch_calendar` and
`launch_product_readiness` that put an upcoming launch, and the products attached to it, into the feed
of every active program of the same company that asks for it. The rows are the same snapshot rows the
Share tab writes, keyed by `affiliate_feed_items_once`, so nothing is duplicated. A launch is shared
once (on creation, or when it first gets a date): unsharing it by hand is final. Every share is
best-effort; a failure raises a warning and never fails the launch save. `affiliate_autoshare_launch()`
is executable by no client role.


### `migrations/20261113093000_affiliate_product_seeding.sql` — affiliates ask for a product at the seeding price

Adds the program's seeding offer to `affiliate_programs` (`seeding_enabled`, `seed_discount_percent`
default 50, `seed_multiple` default 3, `seed_refund_days` 14, `seed_goal_days` 90) and
`affiliate_seed_claims`. A rep asks from the portal for a shared product (or a launch's product, or
another one by name); a program manager approves each (`affiliate_seed_decide`), which makes a
one-use code for that one product and that rep's email. The code lives on the claim, never in
`affiliate_codes`, so the commission resolver can never credit it. The nightly commissions run calls
`affiliate_seed_sweep`: it finds the order that used the code and records what the rep paid for THAT
item; then counts the rep's own attributed sales of that product (never the seed order, only sales
at least `seed_refund_days` old, net of refunds); when they reach `seed_multiple` times what was
paid, it writes one `manual_adjustment` ledger line for that amount, which the normal payout path
pays. A unique index makes the payback once-only. Claims past `goal_by` plus the refund window
expire. The portal feed now carries each launch product's id. Clients read claims only; every write
is a function.

### `migrations/20261113094000_affiliate_seed_codes_via_ai.sql` — seed codes through the brand's own AI

`silo_api_codes_to_create` also lists approved seed codes (`seed_codes`, with one-product,
one-use, one-customer instructions), and `silo_api_mark_code_created` records one as created
against the daily write cap. The affiliate-code branch is unchanged.

### `migrations/20261113220000_affiliate_seed_sweep_refunds.sql` — seeding sweep: refunds per product

Replaces `affiliate_seed_sweep`. Progress counts each order's lines of the product LESS the order's
whole refund (refunds are stored per order), never a prorated share, so a returned product never
counts. Before the payback the seed order is read again: cancelled or its product wholly refunded
cancels the claim; a partial refund pays back only what is still paid. Where that cannot be known
(refund not measured, or a refund on a cart that also held other items) it pays and cancels nothing.
### `migrations/20261113070000_affiliate_launch_claims_and_orders.sql` — affiliates claim a launch, and see their own orders

From a session Blake and his boss spent in Affiliate Studio (2026-11-13). Two
things an affiliate program needs that SILO did not have.

- **`affiliate_feed_items.parent_source_id`** — a product shared UNDER a launch
  (the launch's own attached products, `launch_product_readiness`, snapshotted
  like every other feed row). The portal shows them on the launch, not as loose
  cards; a launch itself can never carry one. Unsharing the launch removes them.
- **`affiliate_launch_claims`** — an affiliate put their hand up for a launch
  their program shared with them. It is a SIGNAL, not a grant: nothing is
  exclusive and commission still comes only from the code on the order. It
  gives the affiliate that launch's product list in their portal, and the brand
  an Affiliates tab on the launch (`/v2/launch-calendar.html`). Read: any member
  of the company, because the launch drawer is for whoever runs the launch.
  Write from a browser: `can_manage_affiliate_programs()` only, to withdraw one;
  the claim itself is made through the portal under the service role.
- **`affiliate_portal_claim(text, uuid, boolean)`** — service role only. Active
  affiliates only (a paused one may look but not raise a hand), launches their
  own program shared, never one that has already run on the company's calendar.
- **`affiliate_portal_orders(text, integer, integer)`** — service role only, and
  the deliberate reversal of one line in `20261110086000`, which withheld the
  order list because "the merchant's per-order customer data is not theirs to
  read". Blake asked for the orders, so this opens the affiliate's own side of
  each one — day, the shop's order number, what the order was worth, what they
  earned, how much is paid, and the ledger entries behind it. It is built on
  `affiliate_commission_ledger` and never touches `shopify_orders`: no customer
  name, email, address or line items. The verify block fails CRITICAL if that
  ever changes.
- `affiliate_portal_feed()` is replaced: each item now carries its id, whether
  this affiliate claimed it, and for a launch the products shared under it.

Verify block: `Affiliate launch claims`. Deploy `affiliate-portal` after
applying.

### `migrations/20261113200000_accounting_journal_drilldown.sql` — journal → source drill-down

Blake, 2026-11-13: "accounting recon within MCP … its currently only pulling journal entries, but
silo has the breakdown because it posted the journal, that gap needs closed." Two gaps, both
measured on production that day.

**Half the journal lines were invisible.** `journal_adjustment_lines` is a table in Ask SILO's
catalog, so a bot could read a hand-written adjustment's lines. A card/bank batch's lines are not
rows anywhere — they live inside `card_import_batches.approval_snapshot -> 'payload' -> 'Line'`,
the frozen array `quickbooks-post-journal` sends to Intuit. 33 of this company's 41 postings are
`card_import`, so "show me the journal entries" showed the adjustments and none of the batches.

**No line reached its source.** Nothing joined a posted figure to the records behind it, even
though SILO built the entry from them. The link was convention — `accounting_source` plus a
`YYYY-MM` in `accounting_source_ref` / `source_context` — readable by the pages and by nothing else.

What this adds, all additive and read-only:

- **`accounting_journal_lines_v`** (`security_invoker`) — one row per journal line of every entry,
  both kinds. `lines_basis` is `stored` for an adjustment, `approval_snapshot` for a batch, and
  `posting_payload` for a batch posted before snapshots existed (four of the fourteen posted
  batches, all 2026-08-31, which would otherwise be posted in QuickBooks and invisible here).
  `signed_amount` is +debit/−credit, so a balanced entry sums to 0. A draft batch is not a journal
  yet and contributes nothing — "Accounting close status" is where unfinished coding is counted.
  **Nothing here recomputes a posted line**; the view reads the frozen array.
- **`accounting_journal_sources_v`** (`security_invoker`) — one row per source record, carrying
  `journal_id` so it joins the lines view. A batch gives its coded transaction lines (a split shows
  its lines, from `card_coding_effective_lines`); a monthly Shopify summary gives each location's
  sales day — the same `sales_by_day_verification_v` buckets `accounting_sales_buckets()` reads —
  and each payout's fee; prepaid and depreciation entries give the schedule items and assets for
  the period, **filtered exactly as the posting builders filter them** (`buildAmortLines` in
  `v2/schedules.html`, `buildDepreciationLines` in `v2/fixed-assets.html`): prepaid schedules only,
  never a closed one, and nothing the builder would have skipped as near-zero or unmapped — the
  amortization view generates a row for every schedule type and status, so without that a
  deferred-revenue schedule in the same month would be attributed to the prepaid journal.
  `recomputed` says the figures are today's, not that the population may differ; a reclass gives the transaction moved. **`source_basis` is the safety property:**
  `as_posted` rows are frozen with the entry, `recomputed` rows are today's data over
  `period_start..period_end`, which is what makes reconciliation useful (October 2026's recomputed
  gross is $204.00 above what was posted — that difference IS the finding) and exactly why it must
  never read as what was posted. An entry with no stored breakdown has no rows, which is an answer.
- **Period derivation** uses the first `YYYY-MM` in `accounting_source_ref`, then in
  `source_context`, then the entry's own month, and exposes it on every row. Both patterns are
  anchored and month-bounded: a loose `(\d{4}-\d{2})` matched `8235-80` inside a UUID-shaped ref and
  `to_date` raised, taking the whole view down. `quickbooks_journal_postings.period_start/_end` are
  deliberately NOT used — for every monthly posting on production both equal the entry date.
- **`accounting_source` is recovered** from `fixed-assets:depreciation%` and `schedules:prepaid%`
  for entries written before that column existed. `accounting-export:%` is deliberately NOT
  recovered: both a Shopify summary and a prepaid amortization have carried it, and attributing the
  wrong sources to an entry is worse than attributing none.
- **Report `c7000000-0000-4000-a000-000000000004`, "Journal entries and their sources"** — one row
  per entry with debits, credits, `out_of_balance`, and its `source_rows` / `source_kinds` /
  `source_basis` / `source_total`. `source_total` is a plain sum, so it compares to the entry only
  within one `source_kind` (a Shopify entry mixes sales days with payout fees and books both).
  Two tie-outs: every entry balances, and the entry count ties to the base tables counted a
  *different* way from how the view finds a batch's lines (an adjustment with lines; a batch once
  approved or posted), so a batch that is in QuickBooks and has stopped producing lines fails
  rather than quietly agreeing with the view.

- **`accounting_ledger_v`** (`security_invoker`) — one continuous general ledger across the move
  to SILO, because a balance sheet or GL recon for a full year spans the cut-over and had to be
  stitched by hand. `origin` is `qbo_history` for the ledger the company kept in QuickBooks before
  it migrated (imported line by line — real transactions with type, document number, counterparty,
  memo and split account, not one-line summaries; 97,517 lines here once each day is counted from
  its newest import -- see `20261125140000` -- back to 2023) and `silo` for
  every line posted since. `cutover_on` is on every row and is **derived, never a constant**: the
  company's `silo_takeover_on`, else `accounting_start_date`, else the earliest entry SILO posted
  (2026-08-01 here). Imported rows are taken only BEFORE it, so the two eras add up rather than
  overlap. **A general ledger holds what was BOOKED**, so the SILO half takes
  posted entries only (`status = 'posted'`, and not a posting QuickBooks later
  failed or voided) — a saved draft or an approved-but-unsent reclass would
  otherwise move a month's account totals with nothing booked, and the monthly
  report groups status away so the reader could not see it. The fallback
  cut-over is derived from posted entries for the same reason plus one more: a
  draft dated before the real cut-over would hide imported history behind an
  entry nobody booked. The all-state register stays `accounting_journal_lines_v`,
  where a draft that will not balance is exactly what a reconciler is after.
  **The sign conversion is the whole risk and it is proved, not assumed.**
  `qbo_history_lines.natural_amount` is in the ACCOUNT'S natural sign — income positive means a
  credit — so reading it as debit-signed silently flips every liability, equity and income line.
  The view converts with QuickBooks' complete account-type map, and on production that makes all
  28,559 multi-line imported transactions balance to zero (against 20,192 on the raw amount), with
  0 unmapped types and the whole imported ledger netting to exactly $0.00. An account type the map
  does not know leaves `posting_type`, `amount` and `signed_amount` **NULL** — never a guessed side
  — and `unmapped_lines` on the report surfaces it. Excluded: `row_kind = 'zero_amount'` (the
  export's running-balance artifacts) and `'opening'` (undated opening balances — a position is not
  activity); `ledger_entries` too, since it records the same card transactions the batches post.
  The imported half is visible only to a finance user (`qbo_history_lines`' RLS adds
  `can_manage_journal_entries()` / `is_exec_or_owner()`), so for anyone else the ledger starts at
  the cut-over — which the catalog description tells a bot to report as access, not as an absence
  of records.
- **Report `c7000000-0000-4000-a000-000000000005`, "General ledger by month"** — month by account
  by origin over a window defaulting to 365 days, so a year that spans the move is one answer.
  179 ms on production over 104,726 imported lines, well inside the 8s budget. Four tie-outs, each
  on the thing that would actually go wrong: imported transactions balance after conversion (break
  one account type's side and every transaction touching it fails); every imported account type has
  a side (unmapped lines understate the month, so red is the telling); the report's own grouping
  against the view read directly; and **no imported history is hidden by the cut-over** — taking
  history only before the cut-over is what stops double-counting, and this is what stops that rule
  quietly deleting rows from the answer.

Generic by construction: every branch keys on `accounting_source`, SILO's own vocabulary for what
produced an entry, the cut-over is derived from each company's own settings (a verify block fails
on a date literal or a company id in the view), and a company with no Shopify, schedules or fixed assets simply has no rows of
those kinds. RLS is still the boundary — both views are `security_invoker`, so a person who cannot
see an entry sees none of its sources.

**`20261113230000_accounting_drilldown_grants.sql`** is the follow-up that takes Supabase's default
grants back off the three views. 20261113200000 granted SELECT to `authenticated` but did not
REVOKE, and `alter default privileges` hands every new object in `public` the full privilege set to
BOTH `anon` and `authenticated` — so the views landed on production readable by `anon`, which this
file's own `journal_drilldown_view` check calls CRITICAL. Nothing was exposed: all three are
`security_invoker`, `anon` has no `active_company_id()` and every underlying policy requires a
membership, so an anonymous select returned zero rows. The end state matches
`accounting_journal_register`: `authenticated=r` and nothing else. The database suite missed it
because pglite has no default privileges — a fresh view there starts with no grants, so the grant
alone produced the intended state. **The fixture now applies the Supabase default to both roles
first and asserts the migration takes it back**, so it reproduces production rather than a
friendlier version of it.

Run `refresh_chat_schema_catalog()` — the migration calls it itself. Verify blocks:
`journal_drilldown_view` (all three views), `Journal drill-down report tie-outs`,
`General ledger by month tie-outs`, `Ledger cut-over is derived, not hardcoded`, and the
catalog-coverage list. That last block reads the view with `to_regclass`, never a `::regclass`
cast, which is resolved at PARSE time and would abort the whole verify script on a database where
the view is absent — the database the check exists for. Tests:
`scripts/tests/journal-drilldown-database.test.mjs` (41 checks; every tie-out shown to fail when
what it guards breaks, including a deliberately wrong account-type side and an import reaching
past the cut-over). **No edge-function deploy is required** — `describe_tables` and `list_reports`
read the catalog and the report table live — but deploying `mcp` adds the guidance in `guide.mjs`
and `handler.mjs` that points a bot at the drill-down. Rollback:
`drop view public.accounting_ledger_v; drop view public.accounting_journal_sources_v;
drop view public.accounting_journal_lines_v;` then
`delete from public.silo_report_tieouts where report_id in ('c7000000-0000-4000-a000-000000000004','c7000000-0000-4000-a000-000000000005');
delete from public.silo_chat_saved_reports where id in ('c7000000-0000-4000-a000-000000000004','c7000000-0000-4000-a000-000000000005');`

### Workspace profile activity containment — 2026-11-16

`20261116165355_workspace_profile_active_safety.sql` replaces only
`admin_update_profile`. Workspace edits reject a changed global `is_active`
(SQLSTATE 42501); omitted/null or unchanged values remain compatible. This applies
also to workspace owners and platform admins using this RPC. Role/name/department
editing retains its existing rules. Backend shows status read-only; use Workspace
settings → Team to remove access to one workspace. Existing removal may deactivate
a profile only when no memberships remain. No new suspension authority is added.

Apply this single migration with Blake's approval before relying on the UI change
for containment, then run `verify_v2_schema.sql` (including “Workspace profile
editing preserves global activity”). No edge function deploy or catalog refresh
is needed. Until apply, the backend vulnerability remains; merging UI is not a fix
for direct RPC callers. Old clients with an unchanged status continue to save;
a stale status returns an error and should be refreshed. Do not roll back to the
old RPC: that restores cross-company deactivation.

Release gate (Blake, deployment): use synthetic accounts in an isolated environment
to verify Backend name/role saves, failed direct status flips, and Team removal
preserving another membership. No production mutation tests. Run full schema
verification after authorized apply; production drift is expected until then.

Separate existing limitation: last-owner guards count memberships, including
inactive owners. This migration prevents creating more inactive owners through
profile editing; it does not repair existing inactive owners, redesign membership
policies, or change the add/remove/role RPCs. A platform suspension policy and an
active-owner invariant remain separate decisions.

### Affiliate onboarding invite — 2026-11-17

`20261117020000_affiliate_signup_invite_mail.sql` adds `signup_invite` to the
`affiliate_notifications.kind` CHECK, so the onboarding invite affiliate-invite
now emails (someone a manager added by hand, or who applied, once approved) is
recorded. No table, policy or grant changes. Apply before deploying
affiliate-invite.

### Affiliate program stores — 2026-11-17

`20261117030000_affiliate_program_stores.sql` adds `affiliate_programs.shop_domains`
(the company's Shopify stores a program covers; NULL = every store, the old
behaviour). `affiliate_resolve_attributions()` reads only orders from those
stores, and `affiliate_program_store_url()` opens links on the one picked store
when no address was typed. Unticking a store never claws back what was already
attributed. No new grants; no deploy needed (both functions are called by name).

`20261117040000_affiliate_store_refunds_paid_notice.sql` (review fix, apply after
030000): the resolver keeps re-reading an order the program already credited
after its store is unticked, so a later refund still reduces the commission;
and `affiliate_payouts.paid_notice_claimed_at` (reserved by one conditional
update before sending) lets affiliate-invite announce a paid payout once;
`affiliate_notifications.payout_id` records which payout a notice was for. Apply before deploying affiliate-invite.

### Receiving drafted by a connected AI — 2026-11-17

`20261117220000_receiving_write_scope.sql` adds the `receiving:write` scope and
`incoming_shipment_drafts` / `incoming_shipment_draft_lines`: a person's own AI
can read a purchase order's lines (`silo_api_pos_awaiting_receipt`,
`silo_api_po_lines_for_receiving`) and record a delivery against them
(`silo_api_record_shipment_receipt`) as a DRAFT. The draft is inert — nothing in
SILO reads it but the confirm card in PO Report — and
`silo_receiving_confirm_draft()` is SECURITY INVOKER, so the shipment is the
confirming person's write under their own RLS and audit trigger, and a PO status
their account may not change is reported as not applied rather than silently
skipped. The AI matches the document to lines itself; SILO stores the text it
read, flags a line whose text does not resemble the line chosen, and flags
over-receipts and packing-list (vs counted) quantities. Apply before deploying
`mcp`; the scope cannot be granted until it is applied.

### A purchase order's step, set by a connected AI — 2026-11-25

`20261125234500_po_status_write_scope.sql` adds the `po_status:write` scope,
`po_status_options` and `po_status_changes`. Two things come with it. First, the
steps are COMPANY DATA: the eleven-step list that lived in `v2/po-builder.html`
is seeded per company into `po_status_options` (`is_open`, `ai_settable`,
`needs_receipt`, `is_final`), the builder reads it with that list only as a fallback, and
`po_status_default_options()` is SILO's default rather than any company's, and `po_status_options_ensure()` seeds a workspace that had no POs when this was applied (the company-taking form is the definer tools'; the browser's takes none, so nobody seeds another tenant).
Second, `silo_api_set_po_status()` APPLIES the step — Blake, 2026-11-25: "if
they approve in their llm to mark as something, it shouldn't require them to
then go into silo to approve second time" — so the fence is the scope's own
consent box, `ai_settable` (approving, closing and cancelling are not),
`needs_receipt` (a step meaning units arrived is refused with a pointer to
`record_shipment_receipt`), `silo_api_may_set_po_status()` (the approving
person must be admin of the GRANT's company or the PO's creator, which is what
`po_headers`' UPDATE policy allows), one write against the connection's daily
cap, and a required idempotency key. Each change is recorded in
`po_status_changes` with the reason and the document, and the PO's own
`po_status_history` row is stamped with the approving person and "Via <app>" in
place of the trigger's defaults. `silo_po_status_changes_recent()` is the card
PO Report shows afterwards. The same migration corrects
`log_po_status_change()` itself, which exists in no migration and had stamped
`changed_by` with the PO's **creator** for every status change since it was
written (566 rows on production, 2026-11-25): it now records whoever made the
change, falling back to the creator only where there is no session at all (a
sync script), and takes `company_entity_id` from the PO rather than the
session's active company. Apply before deploying `mcp`; the scope cannot be
granted until it is applied.

`20261126000500_po_status_tables_revoke_defaults.sql` takes back what Supabase's default privileges handed out on those two tables: the migration above granted what each role needs and never revoked the rest, so `anon` held select/insert/update/delete on `po_status_options` and `po_status_changes`, and `authenticated` held insert/update/delete on `po_status_changes`. Nothing leaked — RLS is on and every policy on both tables names `authenticated` only, with no INSERT policy at all — but `verify_v2_schema.sql` reads CRITICAL until the grants match, and a grant nobody intended is one policy mistake away from being real. Revoke explicitly from BOTH `anon` and `authenticated` on any new public table.

### Taking a claimed PO email back — 2026-12-01

`20261201200000_po_vendor_email_take_back.sql`. A connection claims a queued
email and then does not send it; the row stays `claimed`, the browser's UPDATE
policy allows only `('queued', 'cancelled')` in USING, and
`po_vendor_emails_one_live_per_po` blocks queueing another — so the purchase
order is stranded. `po_vendor_email_take_back(id)` puts it back under the same
authority as queueing it, and **retires the document link that claim was
given**, which is why it is a SECURITY DEFINER function rather than a policy
change: the browser has no UPDATE grant on the token columns and must not get
one. A claim nobody takes back still sits there; a timeout is a separate
decision and was not made here.

### The browser's authority to queue a PO email — 2026-12-01

`20261201194000_po_vendor_email_queue_authority.sql` fixes the four
`po_vendor_emails` policies above. They called
`silo_api_may_set_po_status(user, company, po)`, which is the right rule but an
INTERNAL function: it takes the user as an argument, so `20261125234500`
revokes it from `anon`, `authenticated` and the connection roles, and an RLS
policy runs as the caller — so every queue, edit and cancel from a browser was
refused with `permission denied for function silo_api_may_set_po_status`
(caught on production by Blake, 2026-12-01). The policies now call
`may_queue_po_vendor_email(company, po)`: SECURITY DEFINER, no user argument,
granted to `authenticated` only, answering the same question about the caller.
Rule to carry forward: **an RLS policy may only call a function the policy's
role may execute** — and if the predicate you want is internal because it takes
a user, wrap it in one that uses `auth.uid()`.

### A purchase order emailed to its factory, by the person's own AI — 2026-11-28

`20261128050000_po_email_send_scope.sql` adds the `po_email:send` scope, the
`po_vendor_emails` queue, `po_vendor_email_draft()`, `po_vendor_send_step()`,
`po_status_options.is_vendor_send`, and the two connection tools
`silo_api_po_emails_to_send()` / `silo_api_mark_po_email_sent()`. Blake,
2026-11-28: "Factories need modernized upgraded and email mcp prompt for their
pos unsent etc ... it would attach said pos with drafted copy based on po
factors etc".

**SILO sends nothing**, exactly as with `outreach:send`. A person opens a PO on
`/v2/factories.html`, reads the drafted copy, and queues it; the connection
they approved takes it, sends it from THEIR OWN mailbox, and records what it
sent. So the authority to queue one, and the authority to take one, are both
`silo_api_may_set_po_status()` — the same rule that governs moving that PO's
step — and `po_vendor_emails`' policies name it directly. A partial unique
index (`po_vendor_emails_one_live_per_po`) means a PO can have only one queued
or claimed email at a time, so nothing is sent twice.

The copy comes from the database, not from either surface: the page and the MCP
tool both read `po_vendor_email_draft()`, which composes the subject and body
from the PO's own factors (dates, styles, units, the new-product flag, its
notes, its top lines, the other POs still open with that factory, the factory's
terms, the company's purchasing contact) and returns `missing[]` rather than
inventing anything. Wording a company wants to change lives in
`company_settings.po_email_greeting` / `po_email_signoff`; nothing is
hardcoded per company.

The attachment is the first SERVER-SIDE purchase order SILO has had — until now
the PO was only a browser print window. `silo_api_po_emails_to_send()` mints a
32-byte token, stores only its sha256, and returns a path to the `po-document`
edge function (`verify_jwt` off, because this caller has no Supabase JWT). That
link opens exactly one PO, dies after 24 hours, and is retired the moment the
email is marked sent. `po-document` also serves a person's own session, and
then reads the PO with THAT token so RLS decides.

Recording a send needs evidence (the sent message's id), accepts it only from
the connection that claimed it, replays on a second call, and moves the PO to
`po_vendor_send_step()` — the step flagged `is_vendor_send`, else the first
open, `ai_settable`, non-`needs_receipt` step by `sort_order`. No status NAME
appears in any of this. A claim costs one write against the connection's daily
cap (`kind = 'po_email_claim'`, which is why the migration re-states
`silo_api_writes_kind_check` in full). Apply before deploying `mcp` and
`po-document`; the scope cannot be granted until it is applied.

### Affiliate creator codes — 2026-11-17

`20261117200000_affiliate_creator_codes.sql` names a new affiliate's first code after
their handle (or whole name) plus the percent, e.g. `BLAKETESTINGS10`; a text already
used in the company gets a letter (`…10B`). It also allows the `seed_code` notice, the
email SILO sends when it makes a seed code in Shopify. Apply before deploying affiliate-invite.

`20261118010000_affiliate_add_to_program.sql` adds `affiliate_add_to_program()`: a person already active in one
program of the active company is added to another of its programs, active at once, with an optional rate of
their own. Terms are recorded as carried from their first acceptance; their PayPal email follows them. Managers
only (`can_manage_affiliate_programs()`), never anon.

`20261119010000_affiliate_terms_file.sql` lets a program carry its partnership agreement as a PDF
(`terms_file_path`, `terms_file_name`, `terms_file_sha256`) next to or instead of the written terms. Changing the
file is a new terms version (the terms guard trigger), so a signature always names the version it was made against,
and the portal records the file's hash with it. Private bucket `affiliate-terms`, path `<program id>/<sha256>.pdf`:
program managers of the active company upload into their own program; there is no update or delete policy, so a
signed version is never replaced or removed. The join page reads it through affiliate-portal (signed URL).
Apply before deploying affiliate-portal.

`20261119020000_affiliate_portal_links_stay_live.sql` limits `affiliate_issue_access_token()`'s "one live link" rule to
sign-up links. Portal links each stay live for their 90 days: signing up hands out several within seconds (the page,
the welcome email, the code email), and each new one used to revoke the last. No deploy needed.

`20261119030000_affiliate_payout_recheck_reductions.sql` re-runs approval's "refund since this was built" check
inside the money lock when a payout is sent with PayPal (`affiliate_payout_send_claim`, refused, nothing reserved) or
exported (`affiliate_claim_payout_export`, left out and returned in `skipped`). Void and build again. No deploy needed.

`20261119040000_affiliate_refunds_any_age.sql` adds `affiliate_refresh_credited_orders(program)`, which the nightly
commissions run calls after its 45-day window. It re-reads every earning attribution of the program against
`shopify_orders`, at any age and whatever its code's status, and appends a `refund_adjustment` at the rate the order was
accrued at. It only ever reduces. Service role only. No deploy needed (the nightly script calls it once applied).

`20261119050000_affiliate_codes_shopify_end.sql` adds `affiliate_codes.shopify_ended_at` and `shopify_end_error`.

`20261202230000_affiliate_codes_shopify_pause.sql` adds `affiliate_codes.shopify_paused_at` and `shopify_pause_error`: pausing an affiliate deactivates the Shopify discount SILO made for them, and resuming turns it back on with the window SILO holds.

`20261203030000_affiliate_rep_import.sql` makes room for importing reps a brand ALREADY runs, with the discount
codes those reps already use. Adds `affiliate_codes.adopted_at` (SILO took this code over rather than making it: it
is driven only by `shopify_discount_id`, so the brand's own title, dates and rate stand and nothing is recreated or
renamed), `affiliates.imported_at`, the `imported` prospect source with a one-per-email-per-program unique index
(`affiliate_prospects_imported_identity`), and `affiliate_code_order_history(text[])` — how many orders each code has
already taken, when, and for how much. That history is SHOWN and never earns: commission starts at
`affiliate_codes.starts_on`, which the import sets to the import day (Blake 2026-12-02: prior commission is settled
before the move). `starts_on` is only a DAY, so the file also adds `affiliate_codes.earns_from` — the exact instant
from which an imported code may earn, set on every code the import writes (adopted, tracked-only, or not in the store
yet) — and replaces `affiliate_resolve_attributions()` so its window carries that instant. Without it, importing a
rep at 3pm would pay that morning's already-settled orders a second time. A code SILO created itself has
`earns_from` null and keeps the day rule unchanged. `adopted_starts_at` / `adopted_ends_at` hold the window Shopify
reported at adoption and are what a resume restores, so pausing a brand's discount never re-dates it or erases an
expiry they set. Apply, then deploy affiliate-invite (`import_reps`, `list_shopify_codes`).

`20261204010000_affiliate_code_shops.sql` adds `affiliate_code_shops` — one row per (affiliate code, Shopify store):
the discount SILO made or adopted in THAT store, and whether it is paused, ended or still waiting, with the reason the
last attempt did not land. A discount belongs to one store, so a program that ticks several stores
(`affiliate_programs.shop_domains` — a brand's online store plus its retail stores, each with its own Shopify and POS)
needs one discount per store; before this, `affiliate_codes` carried ONE `shopify_discount_id` and SILO refused to make
a code at all with more than one store ticked (`no_store`), while pausing, resuming and ending each touched a single
discount. `affiliate_codes.shopify_discount_id` stays the FIRST store's id, so every existing reader is unchanged and a
one-store program behaves exactly as it did. A row takes its `company_entity_id` from the code (trigger), RLS is on, and
`anon` is revoked. The same file re-states the two `codes:create` functions: `silo_api_codes_to_create` now reports each
code's `stores` and `already_in`, and `silo_api_mark_code_created(uuid, text, text)` takes `shop_domain` and is called
ONCE PER STORE — it replaces the two-argument form (both would make every two-argument call ambiguous) and may be called
without a store only when the program has exactly one. Apply, then deploy affiliate-invite and mcp.

`20261204050000_affiliate_code_shops_same_company.sql` adds the same-company twin key the table above owed (`attach_affiliate_same_company_twins()`) and backfills a per-store record for every code made before it, taken from the program's one store -- a code whose store cannot be known is left alone rather than guessed at.

`20261204060000_affiliate_codes_stores_checked_at.sql` adds `affiliate_codes.stores_checked_at`: when the per-store coverage sweep last finished looking at a code. The sweep reads a bounded window of live codes, and newest-first meant a company with more live codes than the window never had its older ones looked at -- their missing stores never made, their dropped stores never switched off. Never-looked-at first, then longest ago, so the window walks the whole list; a code the run's Shopify budget could not finish is left unstamped and is first in line next run. Ordering only, nullable, read by nothing else.

`20261204190000_affiliate_key_notifications.sql` adds the few affiliate notifications that matter (Blake 2026-12-04: keep it quiet, point people back at the portal or Studio). **Manager bells**, through the existing bell (`silo_notify`), one row per person who manages that program (`affiliate_bell_users`: every `affiliate_program_managers` grant that covers the program, else the workspace's `owner_admin`s), never a department: `affiliate.joined` (a rep accepted the terms), `affiliate.own_order` (an order held as the rep's own -- keyed on the basis, so it covers any path that holds one), `affiliate.autopay` (the Friday run finished having approved, held or failed something; silent on an empty week) and `affiliate.payout` (PayPal refused a payment, returned it, or it is unclaimed). All four triggers are fail-soft and not client-callable. **Rep email**: `affiliates.status_notice_state` is what the rep was last told, and `affiliate_claim_status_notices` (service role only) hands affiliate-invite each rep whose status has moved on, marking them told in the same statement; `affiliate_notifications.kind` gains `code_status`. Reps already paused or ended when it applies are taken as told. Additive. Applies on merge, with affiliate-invite.

`20261204090000_affiliate_audit_fixes.sql` closes the database gaps the 2026-12-04 affiliate money audit found: a payout the Friday run approved can be recorded as paid (`affiliate_payouts_paid_has_evidence` accepts `approved_automatically` for the missing person); `affiliate_programs_autopay_guard_trg` holds `payout_mode`, `auto_pay_ceiling_cents` and a shorter `refund_hold_days` under auto-pay to the money gate; `affiliate_accrue_commissions` is re-stated and `affiliate_refresh_credited_orders` patched in place (from its live definition, so it composes with any other patch of that function) so an order keeps the rate and the rep it was credited at; and `affiliates.not_earning_since` / `not_earning_ranges` (kept by `affiliates_not_earning_trg`, not writable by hand) let accrual leave orders placed during a pause unpaid after the rep is resumed. It also adds `affiliate_payouts.paid_notice_tried_at`, the nightly paid-email sweep's place in line (ordering only). Additive; touches no existing ledger row. Applies on merge, with affiliate-invite.

`20261203000000_affiliates_pause_schedule.sql` adds `affiliates.pause_on` and `resume_on` (dates) plus `affiliates_pause_window_check`: the days a brand schedules a pause and a resume for. The `Affiliate code schedules` workflow runs every two hours and applies the ones whose day has come in the company's own timezone, clearing each date as it is applied, so nothing fires early or twice.
Retiring a code or ending an affiliate in Studio now calls affiliate-invite's `end_shopify_codes`, which deactivates
the Shopify discount SILO made (never deletes it) and records the outcome there. Apply, then deploy affiliate-invite.

`20261119060000_affiliate_portal_order_state.sql` adds `approved_cents` (in an approved or exported payout) and
`payable_from` (order day plus the program's refund hold) to each order `affiliate_portal_orders` returns, so the
portal can say why an order's earnings are pending, approved or paid. Apply only; no deploy.

`20261119070000_affiliate_finance_reads.sql` makes the commission ledger, payouts, payout lines, PayPal send attempts
and payout accounts readable only by `can_manage_affiliate_programs()` or `can_approve_affiliate_commissions()`
(they were readable by every member of the company). Studio shows a viewer the program without the money. Apply only.

### Affiliate past-customer badge — 2026-11-23

`20261123210000_affiliate_past_customer_badge.sql` badges a discovered creator who has already bought.

Two pieces, both generic:

* `company_customer_profiles` (+ `company_customer_profile_state`) — a precomputed customer lookup per company, one
  row per customer, with lowercased name and email, order count, first/last order and lifetime spend, built from
  `shopify_orders` by `refresh_company_customer_profiles(company, since, until, recent_months)`. Reads are scoped to
  the active company; no client role can write it, and neither function is callable from a browser. The refresh takes
  a WINDOW of order dates because every caller shares the 8s statement timeout, and recomputes each touched customer's
  totals from their whole history, so a narrow window still stores a correct lifetime figure. It needs
  `shopify_orders_co_customer_key_idx`, whose key expression must stay identical to the function's (verify checks
  both sides).
* `affiliate_match_prospect_customers(program, limit, recheck_after)` — matches that program's PROSPECTS against the
  lookup and writes `customer_match_status` (`unknown`/`none`/`possible`/`likely`/`confirmed`/`not_matchable`),
  score, basis, matched customer, order count, last order and lifetime spend onto `affiliate_prospects`. The customer
  base is never scanned looking for creators. Scores: email 0.95; exact name + the name in the handle 0.72-0.80; exact
  name alone 0.50, reduced when customers share the name; one-token (surname- or first-name-only) names do not flag; a
  brand or channel name is `not_matchable`. A last order over 24 months old is weakened; a company whose own order
  history is shorter than 24 months has every score capped at 0.60 with "history incomplete" in the basis. A human
  `confirmed` is never overwritten.

Callers: the nightly `scripts/affiliate-commissions.mjs` (tops up the lookup, walks a few older windows, then
matches) and `upsertCandidates` in `scripts/lib/affiliate-discovery-core.mjs` (after a search, AI research or an
import). Both fail soft and neither needs a deploy to be correct — but the discovery and research functions carry
copies of that lib, so **deploy affiliate-discovery-run and affiliate-research** for the badge to appear right after a
search rather than on the next nightly run.

`20261124010000_affiliate_handle_name_match.sql` (follow-up) also matches the name in the creator's HANDLE. A
discovered creator is usually named by their channel — Blake's own example is a prospect called
"Emily | Baseball Mama" whose matching customer name, "emily durrance", exists only in `@emily_durrance` — so the new
IMMUTABLE `silo_handle_name_key(handle)` strips a URL prefix, separators and digits out of a handle, the result has to
pass the same `silo_looks_like_person_name` test the profile name faces, and it is matched against
`company_customer_profiles.name_lc` through the index already there. 0.75 when the profile name carries one of those
words too, 0.65 for the handle alone, with the same namesake discount, recency weakening and short-history cap. It
runs only when the email and profile-name passes found nothing, so it can never weaken a stronger match, and it does
override a `not_matchable` profile name, because a person's name in the handle is evidence about a person whatever the
channel is called. Function-only: no table, column, policy or index change, and no deploy.

### Affiliate same-company keys — 2026-11-17

`20261117090000_affiliate_same_company_twins.sql` adds the two-column
(x_id, company_entity_id) twin foreign keys that `affiliate_content_submissions`
(program, affiliate, bonus ledger line) and `affiliate_notifications.payout_id`
shipped without, so none can point at another company's row. Additive.

### Affiliate content — 2026-11-17

`20261117050000_affiliate_content.sql` adds `affiliate_content_submissions`
(an affiliate's uploaded photo/video or post link), the PRIVATE storage bucket
`affiliate-content` (50 MB, photos and videos; paths `<submission id>/content.<ext>`,
readable only by a member of the row's company), and
`affiliate_programs.content_bonus_cents`. The portal writes only through three
service-role functions (`affiliate_portal_content_start`, `_finish`,
`affiliate_portal_content`); a file is uploaded by the browser straight to
storage with a signed URL affiliate-portal makes for the one path the database
chose, and the row is hidden until `_finish` sees the object.
`affiliate_content_decide(ids, 'approve'|'use'|'decline')` is the only review
path: `use` writes the program's content bonus once as a `manual_adjustment`
ledger line (unique `bonus_ledger_id`) and needs
`can_approve_affiliate_commissions()` when a bonus is set. Apply before
deploying affiliate-portal.

### Affiliate access: per-program staff, per-creator shares — 2026-11-21

`20261121210000_affiliate_program_scoped_access.sql` closes two access gaps, both
additive and both meaning "everything" when left null, so applying it changes
nobody's access until somebody deliberately narrows it.

`affiliate_program_managers.program_id` (nullable) names the one program a grant
covers; NULL is every program, which is what every grant made before this means.
The old `affiliate_program_managers_identity` unique index (one row per person
per company) is replaced by two partial ones, so a person can hold several
program grants. `affiliate_manager_scoped()` is true only when every grant a
person holds names a program and they are not exec or owner;
`affiliate_visible_program(program)` is true for everyone who is not scoped, and
`can_manage_affiliate_program(program)` is `can_manage_affiliate_programs()`
narrowed by it. Fourteen select policies and twelve write policies on the tables
that carry a `program_id` now go through those; the money reads keep their
`can_approve_affiliate_commissions()` gate as well. Tables with no program to
point at (`affiliate_payout_accounts`, `_items`, `_sends`,
`affiliate_prospect_observations`) are unchanged.

`affiliate_feed_audience` (feed item, affiliate) names who a share is for. NO
rows for a share means everyone in its program, which is what every share made
before this means, so an unapplied audience or a failed read shows the share
rather than hiding it. `affiliate_portal_feed` filters both the feed and the
products under a launch through `affiliate_feed_item_for()`.

Two things the policies alone could not do (found reviewing #1350). A policy is
not the boundary for a SECURITY DEFINER function -- thirteen of those are
callable by `authenticated` on `can_manage_affiliate_programs()` alone -- so
`affiliate_program_scope_guard()` is attached, by
`attach_affiliate_program_scope_triggers()`, to every affiliate table that
carries a `program_id`: a STATEMENT trigger over the transition table, so a
bulk write pays one check, and a caller with no `auth.uid()` (service role,
cron, a sync) is never scoped and never checked. Call that function from a new
affiliate migration, the way `attach_affiliate_same_company_twins()` is called.
And `affiliate_feed_set_audience(item, affiliates[], scope[])` replaces a
share's audience in ONE transaction with the share locked, because no audience
rows means everyone: a delete followed by an insert leaves the share open to the
whole program in between, and open for good if the insert never lands. `scope`
is the creators the caller offered; rows outside it are left as they are, so a
recipient the dialog could not show (one past a truncated page, one who has left
the program) is not dropped by a save of the boxes it did show. Null scope
replaces the whole audience.

Two more the trigger cannot see (review cycle 2 of #1350).
`affiliate_add_to_program()` is re-created here to require
`can_manage_affiliate_program()` for the program the person is being copied OUT
of as well as the one they go into: it reads their contact details, their
carried terms acceptance and their PayPal address from the source, while every
row it writes belongs to the destination, which the caller does hold -- so the
trigger passes and the scope leaks sideways. The same shape applies to anything
that reads one program and writes another: gate the read, not just the write.
And `supabase/functions/affiliate-invite` calls
`can_manage_affiliate_program()` through the caller's own client before it mints
a portal or sign-up link, creates Shopify codes or ends them, failing open only
when the function is absent (before this migration).

Apply, AND deploy `affiliate-invite` (`affiliate_portal_feed` is replaced in the
same migration, so nothing else needs one).

### Affiliate access: one person, one PayPal, one email — 2026-11-21

`20261121230000_affiliate_one_person_one_paypal.sql`, the third of the three
gaps, answered by Blake's own rule: a creator has ONE payout address for the
company, not one per program.

A program membership stays an `affiliates` row per program (Blake 2026-11-17,
`20261118010000`): the rate, the codes, the ledger, the payouts and the portal
are all program-scoped through `affiliates.program_id`, and that does not
change. What moved is what belongs to the PERSON rather than to the membership,
and both are held by TRIGGERS rather than by rewriting readers, because several
deployed functions write these tables and the money path reads the stored row
directly:

- `affiliate_payout_account_mirror()` on `affiliate_payout_accounts`: a PayPal
  address written for one membership follows the same person's other
  memberships in that company. PayPal only -- a Stripe Express account is per
  affiliate row by construction, so an email copied onto a sibling's stripe row
  would describe an account that does not exist, including into a program that had no row at all,
  so a person who gave an address once is payable everywhere. Recursion stops
  on the `is distinct from` guard: the mirrored rows fire the trigger again,
  find nothing to change and write nothing. The migration also converges what
  is already stored onto the newest address each person gave.
- `affiliate_person_email_follows()` on `affiliates`: a creator's address is
  their identity, so changing it on one membership moves their other
  memberships in the same company (or `affiliate_portal_brands()`, which finds
  them by `affiliate_contact_key(contact_email)`, splits one person into two who
  each see half their brands), and revokes the portal links mailed to the old
  address. Those links already stopped working the moment the address changed —
  the token check requires the mailed address to STILL be that affiliate's, and
  that check is the authorization, so it is untouched. This records the
  revocation instead of leaving a link that silently fails.
- `affiliate_person_programs(affiliate)` lists the programs one person is in,
  SECURITY INVOKER so RLS answers: a manager given one program sees only the
  membership they were given, which is the isolation and not an omission.
  Studio's **Add to program** dialog uses it to say "Also in …" and to stop
  offering a program they are already in.

Apply only; no deploy.
`20261123210000_plaid_multiple_feeds_per_qbo_account.sql` lets SEVERAL Plaid
feeds share one QuickBooks balancing account (two company cards, one account in
the chart of accounts). `plaid_guard_source_authority` no longer refuses a
second `ingest_mode='plaid'` source on the same (company, QuickBooks
connection, QuickBooks account); the authoritative cutover and the CSV-overlap
checks already read `min(authoritative_from)` across every Plaid source on that
account, so the earliest feed still governs what CSV may cover, and dedupe stays
per Plaid account. The same card arriving twice (a relink: same institution,
type and mask) is still refused, now by `configure_plaid_account` through the
service-only `plaid_duplicate_card_feed()` — the `card_sources` trigger fires
before `plaid_accounts.source_id` is set, so it cannot judge card identity. Only
one thing counts as proof of a second account -- both masks known and
different. An unknown mask on either side is refused as indistinguishable
(Plaid may send none, and `plaid_apply_sync` writes what it sends over a mask
already held), and the institution LABEL is not consulted at all, because
`plaid-finance` stores `Bank connection` when Link sends none, so one bank can
sit under two labels. No
backfill, no edge deploy; the browser calls the RPC directly.

### Shopify customers — marketing consent — 2026-11-24

`20261124020000_shopify_customer_marketing_consent.sql` is where "does SILO pull the accepts-marketing column?"
gets its answer. It did not, and `accepts_marketing` no longer exists in Shopify either: consent is now
`emailMarketingConsent` / `smsMarketingConsent`, each a STATE (`subscribed`, `not_subscribed`, `pending`,
`unsubscribed`, `redacted`, `invalid`) plus an opt-in level and the moment it last changed.

* `shopify_customers` — one row per customer per store per company (unique on all three from the start, the
  20261013220000 lesson), with email, phone, name, Shopify account state, order count and lifetime spend, the
  email and SMS consent triplets, and city/province/country. `email_lc`, `email_subscribed` and `sms_subscribed`
  are generated, so they cannot drift from their sources; a NULL state stays NULL, because not measured is not
  "not subscribed". Reads are scoped to the active company and no client role may write it.
* `shopify_customer_consent_v` — the cleaned read surface: one row per person per company, naming the store that
  recorded the consent shown. It picks one real consent EVENT: a MEASURED consent outranks a store that has none
  but was edited later, and the state, its level, its date and its store all come from that one record (ranking on
  `coalesce(consent_updated_at, shopify_updated_at)` let a NULL replace another store's explicit unsubscribe).
  `security_invoker`.
* Consent on the past-customer lookup — `company_customer_profiles` gains `email_consent_state`,
  `sms_consent_state`, `consent_updated_at` and `consent_checked_at`, filled by
  `refresh_company_customer_consent(company, since)`. A SEPARATE function from
  `refresh_company_customer_profiles()` on purpose: consent cannot be derived from orders, matching is by email
  only, and a store without `read_customers` must leave the orders side completely alone. Called with no
  `since` (a FULL refresh) it also clears consent whose email no longer has a customer record behind it —
  a person who changes or removes their email leaves an old-address profile row the join can never reach
  again, which would otherwise carry "subscribed" for ever. Order totals are never touched.
* `sync_jobs.job_type` gains `customers_sync`.
* `20261125010000_customer_consent_batched_rollup.sql` — the one-statement refresh above is cancelled by the
  statement timeout for a large company (~1.1M customers), so the sync now calls
  `refresh_company_customer_consent_step(company, limit)` in a loop under a time budget. Each step handles the next
  `limit` profile emails after `company_customer_profile_state.consent_cursor` (same consent and clearing rules) and
  moves the cursor; a pass that runs out of time resumes on the next sync. A covering index
  `shopify_customers_co_email_consent_cover_idx` keeps each step to index reads. service_role only.

Fed by the `customers_sync` stage of `scripts/shopify-sync.mjs`, which needs the `read_customers` scope and is
deliberately NOT in `REQUIRED_FOR_SYNC`: a store that has not granted it keeps syncing everything else and only
this stage records a skip. The scope lives in `CUSTOMERS_SCOPES` in the customers module rather than in
`JOB_SCOPES`, because `shopify-scopes.mjs` ships byte-identical inside two edge functions that never sync
customers and would each owe a redeploy for a map entry they do not read. The walk lives in `scripts/lib/shopify-customers-core.mjs`, deliberately NOT in `shopify-sync-core.mjs`, which
ships byte-identical inside `ad-platform-sync-run` and would have owed that function a redeploy. It is GraphQL
(consent is not on the legacy REST surface), sorted by `updated_at`, asks only for customers changed since the
last COMPLETED walk, and is budgeted per run — so a large first pull spreads over several nights instead of
dragging one out. Resuming is a CURSOR stored on the connection (`meta.customer_walk`), reusing the walk's own
filter, and the incremental window (`meta.last_customer_sync_at`) only moves once a walk finishes: a timestamp
watermark alone would re-walk the same pages for ever if more customers shared one `updated_at` than a run's
budget covers.
### `20261124235000_affiliate_customer_social_score.sql` — Find: a match score on every find

Blake, 2026-11-24, after the audit ("need scores"): every find over the 750 bar matched on the name alone, and the
biggest were famous namesakes. `affiliate_customer_social.match_score` (0-100, computed by `matchScore` in
`scripts/lib/affiliate-customer-scan-core.mjs`) says how sure SILO is; 70+ is "Likely" and only those count toward
the finds asked for, the rest show under "Check". `match_basis` may now be `niche` (a company niche word in the
profile's own text: `entities.meta.affiliate_customer_scan_terms`, else the active programs' niche text) and
`serp_task_kind` may be `count` (one search for a matched profile's own handle, to read the count it states).
Additive: one nullable column and three checks. NULL score = scored before this. Apply first, then deploy affiliate-research.

### `20261124230000_affiliate_customer_social_queue.sql` — Hunt: queued searches, "Find 25" means 25

Blake, 2026-11-24: the number entered is how many finds come back ("not a partial or trimmed list"), and "Yes" to
DataForSEO's cheaper standard queue. A press keeps checking customers best-first until it has that many people over
the bar, the slice runs out, or the company's cap on customers checked per press
(`entities.meta.affiliate_customer_scan_max_checks`, 10,000 when unset) -- the scan row's `filters.end` says which.
A queued search is collected a minute or two after it is posted, often by a later run of the same scan, so its task
id is stored on the customer's row (`serp_task_id`, `serp_task_kind` name/handle, `serp_posted_at`) before anything
is collected. Additive: three nullable columns, a check and a partial index. Apply first, then deploy affiliate-research.

### `20261124210000_affiliate_customer_social_company.sql` — the customer scan belongs to the company

Blake, 2026-11-24: "I feel like people come before program in n hierarchy of studio", then "Yes" to moving the
scan to company level. `affiliate_customer_social` is now keyed `(company_entity_id, customer_key)`: one answer per
customer per company, the same whichever program is open, and a customer scanned under any program is never searched
again. Where a company had the same customer under two programs, one row survives (a "Not them" first, then a find, then
the newest check). One running scan per company (`affiliate_customer_scans_one_running_company`; extra running rows are
closed as stopped first). `program_id` is no longer a key, is nullable and NULL on new rows, and its foreign key is
`ON DELETE SET NULL`, so deleting a program never deletes what SILO learned about the company's customers. Reads are
scoped to the active company only, like `company_customer_profiles`; "Not them" is gated on
`can_manage_affiliate_programs()`. The follower bar is company data, `entities.meta.affiliate_customer_scan_min_followers`
(750 when unset); `affiliate_programs.customer_scan_min_followers` stays and is no longer read. The affiliate-research
function searches every platform for this action and needs no program; the program is chosen only at Add to outreach.
Apply first, then deploy affiliate-research.

### `20261124190000_affiliate_customer_social_trust.sql` — social finds you can trust

Blake, on the first pilot (283 checked, 9 "found"): "How to trust finds I know a few are wrong like the Jenny one is an
employee". A first-and-last-name match is what a namesake has too. `affiliate_customer_social.match_basis` records why a
profile is believed to be the customer: `email_handle` (the handle is their email username, found by the name search or
by a second search for that username alone, never the full address), `city` (their city is in the result), or
`name_only`. The page shows **Likely** only for the first two and **Name match** otherwise. Status `rejected` and
`affiliate_customer_social_reject(id)` (definer, checks the active company and `can_manage_affiliate_program`) are the
**Not them** button; the row keeps the customer's place, so they are never searched again. The function also never scans
the company's own people (members' addresses and their non-free-mail domains), drops Instagram's `/popular/` directory and
post shortcodes, counts only the program's own platforms, strips name suffixes, and labels customers by number in the
model prompt. On the apply that adds the column, the pilot's chosen, ambiguous and failed rows are deleted (judged by the
old rules) so the next press re-checks them; `none` and `pending` rows and the scan rows are kept.

### `20261124170000_affiliate_customer_social_scan.sql` — finding your customers' social accounts

Blake, 2026-11-24: "how do we now scan their social pull and presence scan without doing too many", then "Build it,
pilot 500". The Your Customers tab gains **Find their social accounts**: one press checks up to 500 (max 1,000)
customers from the slice on screen, top-ranked first, with ONE web search each ("First Last" City, pinned to the
program's platforms) through the provider Discovery already uses. A profile counts only when its result carries the
customer's first AND last name; a follower count is kept only when the result's own text states it (NULL is not
zero). A model is asked only when two or more profiles carry the name, 20 customers per request, no web tools, and it
may only choose a profile that row was shown — the count is then re-read from that profile's text.

Two tables and one column. `affiliate_customer_scans` is one row per press: its live counts are the progress line,
and a partial unique index allows one running scan per program, so a second press joins rather than paying twice.
`cost_usd` is recorded for SILO and is not granted to browsers (no cost in the UI). `affiliate_customer_social` is one
row per customer per program: rows are written `pending` before any search, so a run that runs out of time leaves a
queue the next press finishes, and the unique key means nobody is searched twice. `affiliate_programs.
customer_scan_min_followers` (default 750) is the bar, per program. Both tables are written only by the
`affiliate-research` function; browsers read them under the same RLS as `affiliate_prospects`. A customer who
unsubscribed is never queued; one whose consent was never checked is. Results never enter Discovery or the prospect
list on their own: Add to outreach carries a find as `evidence.social` only, never as the prospect's `profile_url`.

### `20261124030000_affiliate_customer_outreach.sql` — recruiting your own customers

Blake, 2026-11-24, once the customer consent sync was in: "if the data is there, literally what are we waiting for
ha?" The repeat buyers to recruit from are now a **Your Customers** sub-tab under People in Affiliate Studio, not a
report of its own, and picking somebody there puts them into the outreach flow Discovery already uses — "no matter
where they lead from discovery or customer routes". So this migration adds no pipeline and no new table; it only
makes room for a customer in the one that exists.

Four changes. `affiliate_prospects.source` accepts `'customer'`, so where they came from is recorded rather than
disguised as a search hit (the queues, the counts and the badge all read `source` already).
`affiliate_prospects_identifiable` accepts a `contact_email` as a third way to be identifiable: it demanded a
profile URL or a handle, which is right for a creator found on the web and impossible for somebody who has only
ever bought something — they have no channel until the social scan finds one, and an email is a stronger
identifier than either. Without this the tab's **Add to outreach** would fail on every press. And
`affiliate_programs` gains `customer_outreach_subject` / `customer_outreach_body`: the creator template opens by
saying SILO found their channel in a search, which read by a four-year customer is worse than no message, so
customers get their own per-brand template with the same `{token}` filling and SILO's own default when a program
has not written one. `{orders_line}` is empty when the order count is unknown rather than guessing.

The fourth change is the duplicate guard, and it is a correction from review on #1362.
`affiliate_prospects_identity` cannot do this job: its key is
`coalesce(nullif(btrim(profile_url),''), platform || ':' || btrim(handle))`, and a customer has neither until the
social scan finds one, so the expression is NULL and a unique index permits NULLs without limit. Two adds of the
same customer therefore made two prospects and two drafts, which is two signup links to one person. The browser
cannot be the guard either: the page's duplicate check reads only the newest 500 prospects it loaded, so an older
customer or a second tab slips past it. `affiliate_prospects_customer_identity` is a unique index on
`(company_entity_id, program_id, lower(btrim(contact_email)))`, partial on `source = 'customer'` so a creator's
row is untouched and no existing row can collide — the source did not exist before this migration. The page now
treats its refusal (23505) as a row to ADOPT: the press finishes the message against the prospect that already
exists, so one person still ends up with one prospect and one draft. `verify_v2_schema.sql` block 8c asserts the
index structurally.

Do-not-contact is deliberately NOT re-implemented here. Blake asked for suppressed customers to be skipped, and
the database already makes that absolute (`affiliate_outreach_can_contact()` and the trigger that refuses to
approve a draft for a suppressed value). The tab filters them out before inserting so they never appear on a list
to be picked — convenience — and a suppressed domain covers its subdomains there exactly as
`affiliate_normalize_contact` reads it. The database stays the boundary; a second enforcement path would be two
rules to keep in step. The ranking on that tab (most orders, then lifetime spend, then recency, every one a named
ordering rather than a blended score) is UI only and needs no SQL.

### `20261124140000_affiliate_outreach_close_when_joined.sql` — outreach stops when somebody joins

A creator DM'd outside SILO, never marked sent, then invited and signed up, still had their recruiting draft open in
another program's **To approve** — one press from being sent to an existing affiliate (Blake, 2026-11-24). Signing up
closed only some of those rows: `affiliate_portal_accept_terms` (20261110086000) moved `exported`, `sent` and
`replied` to `signed_up` when the affiliate row carried `from_prospect_id`, which left `draft` and `approved`
untouched, closed nothing at invite time, and matched nobody who was added by email or from another program's
prospect row.

`affiliate_outreach_close_when_joined()` moves the rule off the signup path and onto the membership: while a person
holds a live membership (`invited`, `pending_terms`, `active`, `paused`) in this company, their open drafts
(`draft`, `approved`, `exported`) are closed as `signed_up` with an `outcome_note`, matched by the prospect the
membership came from, by the draft's own recipient address and by the prospect's address (all through
`affiliate_contact_key`, so case and spacing do not matter). It is an AFTER trigger on `affiliates` (insert, and
updates of `status`, `contact_email`, `from_prospect_id`), so every write path reaches it, including the deployed
functions with no source in this repository. Company-wide on purpose: a cold recruiting message to somebody who is
already an affiliate of this brand is wrong whichever program drafted it, while bringing an existing affiliate into a
second program is an invite, which this does not touch. The one exception is a program-scoped manager
(20261121210000): the scope guard is a statement trigger on the drafts table and still sees their `auth.uid()` through
this SECURITY DEFINER function, so an out-of-scope close would be refused with 42501 and roll back the invite they
were entitled to make — a scoped caller therefore closes the drafts in their own programs and leaves the rest exactly
as they were. Nobody is scoped until somebody is given a program-only grant, so for every ordinary admin, owner, exec,
sync and edge function this closes everything.

`affiliate_outreach_drafts_guard()` is re-created to drop `signed_up` from the suppression check, for the reason
20261124000000 dropped the outcomes: recording that somebody joined is not a decision to contact them — and the close
runs inside the transaction that creates the membership, so leaving it in would make inviting a suppressed person
fail at the invite. The migration ends by closing the drafts already open, which is idempotent (a second run matches
nothing, because those rows are no longer live). No table, column, policy or grant change, and no deploy.

**Product margin, and the cost of record behind it:** `migrations/20261206050000_product_cost_and_margin.sql`. Measured on production before it was written: in the last 90 days $9.29M of net sales across 7,680 SKUs, with a cost of any kind on 1,372 of them — 42.3% of the revenue — while `products_master.unit_cost` was filled on 2 rows of 29,785 and Shopify's own per-variant cost was not stored at all. The migration adds `shopify_product_skus.unit_cost` / `_currency` / `_seen_at` (filled by a new fail-soft pass in `runCatalogSync`; reading `InventoryItem.unitCost` needs `read_inventory`, which the app already holds, and a shop without it is SKIPPED with the scope named rather than failing its catalog), `product_cost_decisions` (append-only; a pick plus the amounts it was decided against), `product_cost_pushes` (the Shopify write-back queue, every row `blocked_scope` until the app is granted `write_inventory`), three `company_settings` columns (`product_cost_priority`, `product_cost_tolerance_pct`, `product_cost_tolerance_abs`), the views `v_product_cost_po` / `v_product_cost_shopify` / `v_product_cost`, and `product_margin_rows()` / `product_margin_summary()` / `product_margin_shops()` / `set_product_cost()`. **The rule the whole thing turns on: a SKU with no candidate cost has no cost.** It is listed, its revenue is counted in net sales, and it is left out of COGS and margin, with `costed_pct` reported as a first-class number — imputing from a sibling, an average or a product type would turn 42.3% coverage into a page claiming 100%. A pick beats the priority order and goes STALE when a candidate moves past the workspace tolerance; it keeps answering with the number a person chose rather than silently following the new one. `landed_unit` with no freight/duty/misc allocation reports `freight_included = false`, so the page cannot call a factory price "landed" without saying so. Both report functions filter `sales_by_day` on `active_company_id()` as well as relying on RLS. Writes are gated by `po_costing_can_write()`; `anon` holds nothing; all three views are `security_invoker`. This is NOT ledger COGS — there is still no cost layer per confirmed receipt — it is the current cost of record applied to units sold, and the page says so. 29 checks on PGlite (`scripts/tests/product-cost-margin-database.test.mjs`, six mutations each caught, including the production `verify_v2_schema.sql` predicates run verbatim), 8 sync checks and 34 browser checks. Applies on merge; no deploy.

**A cost at or above the selling price is refused:** `migrations/20261207183000_cost_above_price_guard.sql`. The first catalog sync after the migration above read Shopify's own `InventoryItem.unitCost` for 15,412 variants, and one workspace's Cost per item field turned out to hold a near-retail number — 96% of its Shopify-costed SKUs carried a "cost" at or above the price the SKU realised, and COGS read $6.24M on $8.39M of net sales, 94.4% of costed revenue. A raw Shopify Admin read settled where the fault was: Shopify itself returns `unitCost` 49.00 on a variant priced 49.00, and 44.00 on the same variant in another of that company's shops, so SILO read cost, stored cost, and the field is wrong at source. **The rule this adds: a candidate cost at or above that SKU's own TICKET price is implausible and never becomes the cost of record on its own.** Resolution falls through to the next plausible source in the workspace's order; with none left the SKU has NO cost, the same answer SILO already gives for a SKU it knows nothing about. The ticket price is `product_price_ref` — gross sales over units from `sales_by_day` across a trailing 365 days — and three things follow from that choice: GROSS, so a genuinely discounted sale keeps its real cost and its real negative margin; from SILO's own sales table, so it works for any source that feeds sales with no SKU convention or store name in it; and a SKU with no sales in the window has no ticket price, so nothing is judged. The threshold is `company_settings.product_cost_max_price_ratio` (NULL = 1.00, from `product_cost_default_max_price_ratio()`), judged for every source rather than Shopify alone. Nothing is silent: `v_product_cost` gains `price_ref`, `price_ref_source`, `price_ref_last_day`, `price_max_ratio`, `rejected_sources` and `cost_above_price` (true only where a person's pick KEPT a refused cost — automatic resolution can never produce it), `product_margin_rows` gains the `above_price` filter and `product_margin_summary` the `above_price_skus` counter, and the page carries both beside its coverage number with the refused value struck through and still choosable. `agreement` is now judged on plausible candidates only: an impossible number is noise, not a second opinion. Measured effect for the affected workspace, last 90 days: COGS $6,244,959 → $1,342,949 (33.0% of costed net), negative-margin SKUs 2,491 → 297, and costed revenue 79% → 48% because 2,283 SKUs had no other candidate. The new columns are APPENDED to `v_product_cost`, because `create or replace view` may only add at the end — a tidier order would have meant dropping the view and its grants. **It is a TABLE refreshed nightly, not a view, and that is measured rather than preferred:** computed live on production the aggregate reads 460,000 sales rows for one workspace and takes **7 seconds** as a grouped subquery (which cannot have the outer SKU pushed into it, so every read of `v_product_cost` pays all of it) or **13.8 seconds** as a per-SKU lateral over 6,044 SKUs — against an 8-second statement timeout for `authenticated`, twice per page load. `refresh_product_price_ref(company, days)` is SECURITY DEFINER, callable by neither `anon` nor `authenticated`, run once by the migration and nightly through `silo_cron_define('product_price_ref_refresh', …)` so a refresh that stops is the cron watchdog's alarm; the table is RLS-scoped to `active_company_id()`, readable and not writable. Staleness is bounded and honest by construction: a SKU whose first sale is newer than the last refresh has no row, so its cost is not judged — the same answer as a SKU that has never sold. **Review cycle 1 caught the one way this page could contradict itself:** "above price" and "not used" were the same count, so a cost a person deliberately KEPT — which is the cost of record and is in that row's COGS — was reported as unused in the KPI and the footnote, and its value was struck through beside the margin built from it. `product_margin_summary` now also returns `above_price_kept_skus`, the page names the two separately ("N kept by a pick", "not used on N of them, and in use on M a person chose"), and the excluded styling is dropped for whichever source is actually in use while the "above price" mark stays. 34 checks on PGlite (`scripts/tests/cost-above-price-database.test.mjs`, ten mutations each caught, including the production `verify_v2_schema.sql` predicates run against the deparsed view) and 36 browser checks (`v2/tests/browser/product-margin-guard.test.js`, seven mutations). Applies on merge; no deploy.

**Where an unallocated freight bill belongs — drafted, never applied:** `migrations/20261206083000_landed_cost_drafted_splits.sql`. Measured on production first: 31 bills worth $198,973.46, of which **22 ($158,015.23) had never been allocated to anything** — paid, visible, and absent from every landed cost. Four stable SECURITY INVOKER functions, **no new table**, because a draft nobody confirmed is not a record worth keeping. `landed_cost_bill_text(bill)` is the text the match is read from: the bill's own notes plus its payment request's `notes_comments`, `internal_notes`, `payment_detail`, `file_name`, `invoice_number` and `internal_po_number` — the bill's `notes` holds a TRUNCATED copy, so the payment request is what gets read. `landed_cost_regex_literal(text)` escapes a PO name before it goes into a regex. `landed_cost_draft_targets(bill)` returns candidates from three rungs, strongest first and the strongest ALONE: the text names a `po_headers.po_name` (whole-token, names of 4 characters or more, strength 3); the text carries a shipment's `tracking_number` or `container_ref`, which makes the target the container and reaches every PO in that container (strength 2); product names in the text match `po_lines.title_snapshot`, capped at 8 POs, within a date window, excluding POs that already carry an allocation (strength 1). A bill with ANY allocation on it is never drafted — that money is already placed. `landed_cost_draft_summary()` groups that by bill and reports the state a person sees: `drafted` (strength 2 or 3) or `needs_choice` (strength 1), plus the split `basis`, which is `value` normally and **`units` where any PO in the set has a line with no cost**, because a value split would weigh that whole PO at nothing. Nothing here writes: the draft is confirmed through `silo_allocate_landed_cost_bill()` and its `for update` guard, as the person, exactly as a hand allocation is. The surfaces are the two freight already lives on — the PO's own freight card in `v2/po-costing.html` and the bill bank on step 1 of the allocation dialog — and no new page or queue, which is the shape Blake set on #1424. Measured coverage when written: rungs 1 and 2 together draft 14 of the 22 bills, $130,688.84, about 83% of the unallocated money; the whole query runs in 248ms on production, inside the 8s `authenticated` timeout. A target that names a CONTAINER is weighed on `incoming_shipment_lines` — what actually travelled in it, with `qty` null meaning the whole PO line — and never on the whole purchase order, so the figure the freight card promises is the figure the allocation dialog pre-fills. 17 checks on PGlite (`scripts/tests/landed-cost-drafts-database.test.mjs`, eight mutations each caught) and 48 browser checks (`v2/tests/browser/po-costing-drafts.test.js`, six mutations). Applies on merge; no deploy.

**Freight is a bank of bills that get spent:** `migrations/20261128040000_landed_cost_bill_bank.sql` adds `landed_cost_bills` (one row per freight / duty invoice, mirrored from its `inventory_freight` payment request by the AFTER trigger `zz_landed_cost_bill_sync`, upserted on `payment_request_id`; `source` `payment_request` / `manual` / `legacy`, `kind` `freight` / `duty` / `tariff` / `brokerage` / `other`) and `landed_cost_allocations` (one row per (bill, PO) or (bill, PO, shipment) — a consolidated container carrying four POs is four rows off one invoice, and a PO shipped in two containers takes each container's bill on that container's units only; `shipment_id` null means the whole PO). `zz_landed_cost_allocation_guard` is a BEFORE trigger that takes `for update` on the bill and refuses any row putting the allocated total over it — the lock is what makes two simultaneous allocations safe — and refuses a bill and a PO from different companies, or a shipment that does not belong to its PO; two partial unique indexes stop the same bill landing on the same target twice. `silo_allocate_landed_cost_bill(bill, rows)` (SECURITY INVOKER, so RLS and `po_costing_can_write()` decide; revoked from `public` and `anon`) re-states a bill's whole split in one transaction, so a refusal leaves the previous split intact. Views `v_landed_cost_bill_balance` (allocated / remaining / `over`-`allocated`-`partial`-`unallocated`), `v_po_landed_cost_allocations` and `v_po_landed_cost_totals`, all `security_invoker`. Both trigger functions are revoked from `public` as well as from `anon` and `authenticated`: Postgres grants EXECUTE on every new function to PUBLIC, so revoking the two Supabase roles by name leaves them holding it anyway — `verify_v2_schema.sql` catches that. `landed_cost_bill_guard()` keeps AP's figures AP's: a `payment_request`-sourced bill's amount, vendor, reference, date and identity cannot be changed from costing, and no bill with allocations on it can be deleted — the mirror trigger signals itself with the transaction-local `silo.landed_cost_sync`, so it alone may write those fields. `landed_cost_sync_po_costing()` keeps `po_costing`'s stored freight / misc / duty / landed totals equal to the bills on each PO, for every PO an allocation touches rather than only the one somebody has open, because those columns are reportable. `shipment_detached` is set by the guard when a container is deleted out from under an allocation: `shipment_id` is ON DELETE SET NULL and a null shipment otherwise means "the whole PO", so without the flag one container's freight would silently respread over both containers' units. The backfill CORRECTS rather than preserves: each paid invoice is matched to the POs that typed it (by reference, or by N POs carrying the identical amount where that equals the invoice exactly — one PO alone is never matched by amount) and allocated once across them by factory value, evenly where any PO in the group has no costed lines. What matches nothing keeps its number on a `legacy` bill and says so. Every correction is recorded in `landed_cost_backfill_log` (PO, freight before, freight after, the bill, and whether it matched by `reference` or by `identical amount`), so what moved can be read and reversed. The per-LINE shares of every affected PO are restated too — the ONLY place that split is written outside `pages/po-costing-lib.js`, deliberately narrow (whole-PO, by factory value) and using the same largest-remainder tie-break as `allocateToCents`, so a later save from the page produces identical numbers; where a PO's `alloc_method` is not proportional the shares are set to NULL instead of a figure that would not match. It also restores `po_lines.unit_cost` on the lines the costing page's deleted "push landed cost to PO lines" default had overwritten, from `po_costing_lines.fob_unit`, only where the two still agree to within half a cent. Applies on merge.

## The pay gate gets a control surface — `20261130220000_paygate_admin_ui.sql`

`20261129213000` shipped the gate as data plus one platform-admin RPC
(`billing_set_company_gate`) and no UI, so the only way to exempt a workspace or
extend a trial was a hand-written call. Found live on 2026-11-30: the **Shopify
App Review** workspace, the one Shopify's reviewers sign into, had a trial
ending 2026-12-07 — mid-review — and nothing in SILO could show it, let alone
move it.

The migration changes no rule and no authority. It appends four columns to
`platform_list_companies()` — `gate_has_row`, `gate_required`,
`gate_trial_ends_at`, `gate_note` — so the Companies tab of
`/v2/platform-admin.html` can draw each workspace's gate state and write it
back through `billing_set_company_gate()`, which is still `is_platform_admin()`
only. A tenant admin never sees a control that lifts their own wall.

Two things to know:

- **DROP then CREATE, not `create or replace`.** A set-returning function's OUT
  columns are part of its return type, which replace cannot change. The columns
  are appended, so every existing column keeps its position, and the grants are
  re-stated in the file because a drop takes them with it.
- **`gate_has_row` false is not "exempt".** A workspace created before the gate
  existed has no row at all; there is nothing switched off. The UI says
  *ungated* for that and *exempt* only for `billing_required = false`, and
  `WS_MUTATION=platform-list-gate-ungated` in
  `scripts/tests/workspace-settings-database.test.mjs` exists to keep the two
  apart.

### Amazon Ads connection — 2026-11-20

`20261120050000_amazon_ads_connection.sql` makes Amazon Ads the fourth ad
platform. It adds **no table**: `marketing_kpis_daily.platform` has been a
name-shape CHECK since `20261103080000`, so `amazon_ads` rows need nothing
there, and Amazon's figures are the same campaign-per-day grain as Google,
Meta and TikTok. What it does add is `amazon_ads` to the platform CHECK on
both `ad_platform_connections` and `ad_platform_oauth_states`, the pair
`amazon_profile_id` / `amazon_region` on the connection, a CHECK restricting
the region to `NA` / `EU` / `FE`, `amazon_ads_kpis` to `sync_jobs.job_type`, and
`amazon_ads` to `integration_bootstrap_jobs.integration` (both extended by
reading the live constraint, never by re-typing the list).

Without that last one the account picker saves the profile and then cannot
queue the first import, leaving a connection that tests fine and syncs nothing
until the nightly.

**Why the region is a column.** Amazon Ads has three independent API hosts
(`advertising-api{,-eu,-fe}.amazon.com`) and a profile exists behind exactly
one of them, so a profile id alone cannot be turned into a request — the wrong
host 401s. `amazon-oauth-callback` asks all three which profiles the grant can
reach and stores each with the region that answered; the Integrations picker
writes the two together or neither.

Both columns are nullable because the OAuth callback inserts the row before the
profile is chosen, the same two-step every ad platform here follows: choosing
the profile is what switches `sync_enabled` on and queues the first import.

Apply before deploying `amazon-oauth-start` / `amazon-oauth-callback` and the
updated `test-ad-platform-connection`. Verified by the "amazon ads connection"
check in `verify_v2_schema.sql`. Run `refresh_chat_schema_catalog()` after
applying (the migration does). Rollback: drop `amazon_ads` from the two
platform CHECKs, `alter table public.ad_platform_connections drop column
amazon_profile_id, drop column amazon_region;`, and remove `amazon_ads_kpis`
from the `sync_jobs` job_type list, and remove it from
`integration_bootstrap_jobs.integration`.


### `migrations/20261203080000_affiliate_autopay_and_adjustment_guard.sql` — Friday auto-pay, and the last way to pay somebody twice

Two things that are one question: what may release money to an affiliate with
no person pressing anything at that moment.

- **`affiliate_programs.payout_mode`** (`approve_each` default / `auto_friday`)
  and **`auto_pay_ceiling_cents`** (default 100000 = $1,000). `v2/affiliates/studio.js`
  has read and written `payout_mode` since 2026-11-20 and **neither column had
  ever existed** — the read is behind `hasOwnProperty`, so the Home switch was
  simply invisible, and the write would have failed the moment anything showed it.
- **`affiliate_payouts.approved_automatically`**, and
  `affiliate_payouts_approval` relaxed from
  `(approved_at is null) = (approved_by is null)` to
  `approved_by is null or approved_at is not null`. An unattended approval has
  no approver, so the old constraint made the Friday run **impossible** — it
  would have thrown for every affiliate on the first run.
  `affiliate_payouts_states_in_order` still requires a time for any approved
  payout, and `affiliate_payouts_auto_has_no_approver` stops a row claiming
  both a person and the automation.
- **`affiliate_autopay_runs`** — one row per program per Friday, written whether
  or not anything was paid (a quiet week and a broken schedule must not look
  alike). UNIQUE on `(program_id, ran_for_date)` is the CLAIM: a retried or
  overlapping workflow collides and skips rather than building a second set of
  payouts. Read by whoever may already read a payout attempt.
- **`affiliate_build_payout_for()` / `affiliate_approve_payout_for()`** — the
  live production bodies with the session gate lifted out and the company and
  actor passed in. Service role only. `affiliate_build_payout(uuid, date)` and
  `affiliate_approve_payout(uuid)` keep their exact signatures and gates and
  become thin wrappers, so every existing caller is unaffected.
- **`affiliate_autopay_run(date)`** — for each `auto_friday` program, the most
  recent Friday on or before that company's **own** business date, and only
  while that Friday is at most three days old. That bound is what makes a
  missed Friday catch up over the weekend while switching the mode on
  mid-week does not immediately pay last Friday. Active AND paused affiliates
  (pausing stops earning; it does not cancel what was earned); terminated
  stays manual. At or under the ceiling it approves; above it the draft is
  left for a person. **It talks to no provider.**
- **Failure codes are deliberately not `55000`.** PostgreSQL reads a SQLSTATE
  ending `000` as its whole class, so a `when sqlstate '55000'` handler also
  catches `55001` and `55P03`: "below the minimum" and "could not take the
  lock" would both have been recorded as "nobody was owed anything". Nothing
  payable is `55002`, below the minimum is `55001`.
- **`affiliate_ledger_refuse_duplicate_adjustment()`** — BEFORE INSERT on
  `affiliate_commission_ledger`, refusing a `manual_adjustment` identical to
  one from the last 7 days (same affiliate, currency, amount and memo,
  compared case- and whitespace-insensitively). The 2026-11-30 audit found the
  automated path sound and this the one remaining way to pay somebody twice;
  29 of the 31 live ledger rows are manual. Accruals are untouched — they are
  delta-computed and a second order of the same value is real. Changing the
  memo is the deliberate-repeat escape, and leaves the reason on the record.

Verify block: `affiliate auto-pay`. Deploy `affiliate-payouts-scheduled` (new)
and `affiliate-payouts` (its send core moved into `createPayoutsCore`, which
the scheduled function imports) after applying. The run itself stays off until
`AFFILIATE_AUTOPAY_ENABLED=true` on the function and the
`AFFILIATE_AUTOPAY_ENABLED` repository variable are both set.

---

### Attribution channels are company data (`20261203081500_shopify_channel_map_attribution.sql`)

`shopify_channel_map` gains `commerce_channel boolean`, `credit_name text` and
`ad_platform text`, plus a shape CHECK on `ad_platform`
(`^[a-z][a-z0-9_]{1,40}$`, checked by shape so a new ad platform never needs a
migration here).

**Why.** `v2/silo-attribution-model.js` carried two hardcoded objects naming
every sales channel, including one company's own Shopify app ids. That is the
hardcoding the project rule forbids, and it was wrong for every other tenant:
another company's marketplace orders match none of those keys, fall through to
the advertising model, and can be credited to Meta, Google or TikTok. A
marketplace order arrives already attributed to its channel; inferring ad
credit for it inflates the ad channels.

- `commerce_channel` TRUE — the sale is credited to the channel itself and no ad
  credit is inferred (a marketplace, POS, wholesale, a draft order). FALSE —
  ordinary storefront traffic, run the attribution model. NULL — undecided, and
  the model falls back to Shopify's own universal source names (`pos`, `amazon`,
  `sell-on-amazon`, `tiktok`, `faire`, `shopify_draft_order`), which is all a
  company that has never opened this page can be judged by.
- `credit_name` — the name the channel is CREDITED under when it differs from
  `display_name`. `display_name` is already published (`shopify_orders_v.
  resolved_channel_name`, which Ask SILO answers from), and allocations are
  stored under the name they were credited with, so without this column a
  company could not rename a channel for attribution without moving a published
  number and splitting one channel's stored history into two report rows.
- `ad_platform` — the `ad_platform_connections.platform` whose spend belongs
  beside this channel's revenue. Amazon Ads buys placements on the Amazon
  channel, so its spend is honest next to Amazon-channel sales and dishonest
  divided into storefront-attributed revenue; naming it here gives that
  platform its own spend source on the attribution page instead.

**What IS seeded, and why that is not a company fact.** The list this replaces
lived in SHARED code, so it applied to every tenant, not only the one whose app
ids it named. Measured on production 2026-12-03, `2329312` (Shopify's Facebook /
Instagram channel) and `3890849` (the Shop App) carry orders for FOUR companies,
and both were credited to their own channel by that list. Removing it and
seeding nothing would push those orders into the advertising model on the day it
merged -- every one of those companies' ad channels gaining revenue it did not
earn. So the migration seeds the answer the old code gave, and only where a
company has not decided for itself (`commerce_channel is null`): every key it
writes is either one of Shopify's universal source names or one of Shopify's own
global app ids, the same value in every store. A company's own decision is never
overwritten, which makes it idempotent, and the one numeric-app-id row a company
lacks is INSERTED only where that company actually has orders on it. The single
deliberate correction is `sell-on-amazon`, which the old list had no entry for at
all: it is now credited to Amazon, and moves nothing measurable today (765 rows
across production, all 2018-2021).

Which channels a company adds, renames or decides differently afterwards remains
entirely its own data. Every column is nullable.

**The code fails soft while the migration queues.** The static site deploys
within seconds of a merge and this migration queues behind a GitHub runner for
minutes, and Postgres refuses a select that merely NAMES a column it does not
have -- the exact shape of the 2026-12-01 Integrations outage. `loadCatalog`
retries with `source_name, display_name` alone, and `loadSpend` treats a failed
channel read as "no links", so for those minutes attribution runs on its
universal defaults instead of erroring.

**No deploy.** Rollback: `alter table public.shopify_channel_map drop column
commerce_channel, drop column credit_name, drop column ad_platform;` (the CHECK
goes with them). Verified by the `shopify_order_level_analytics` check in
`verify_v2_schema.sql`.

## 20261204040000_affiliate_link_credit.sql — pay on links
20261204170000_affiliate_link_credit_speed.sql — pay on links, driven from a partial index over affiliate-touch journeys; fails soft
20261204190000_affiliate_key_notifications.sql — four manager bells and the rep's code paused / back on / ended email

Credits an affiliate for an order their **link** drove with no code on it. `affiliate_programs` gains
`credit_link_visits` (false everywhere until a company turns it on), `link_credit_window_days` (30) and
`link_credit_tie` (`last_touch` / `first_touch` / `refuse`). `affiliate_attributions` gains
`credit_source` (`code` / `link_visit`), `matched_utm_campaign`, `link_visit_id`, `link_visit_at` and
`affiliate_link_id`, two bases (`affiliate_link_visit`, `ambiguous_multiple_affiliate_links`), and its
`codes_on_order` check relaxes to `>= 0` — a link-credited order may carry no discount code at all.

`affiliate_resolve_attributions()` runs a second pass after the coded one, only when the program has the
setting on: an order with no affiliate code whose Shopify journey (`shopify_attribution_orders`, which
Attribution already collects) carries a visit whose `utm_campaign` matches, case-insensitively, one of
that program's active codes or link slugs inside the link window. The affiliate link SILO hands a rep
already carries `utm_campaign = CODE`, so the visit **names** the rep; a visit tagged `medium=affiliate`
that matches nothing is never credited, because there is nobody to pay. The pass never reads the channel
model, so Attribution keeps crediting the last non-direct click while the rep is still paid.

One commission per order is unchanged: the unique key is still `(company, shop_domain, order_id)`, the pass
skips orders a code or another program already claimed, and its upsert may only correct rows with
`credit_source = 'link_visit'`. Accrual needed no change — it pays any attribution carrying an affiliate
and a known base. Turning the setting off stops new credit; rows already credited keep their credit and
keep correcting for refunds, the same rule as unticking a store.

**No deploy.** Rollback: `update public.affiliate_programs set credit_link_visits = false;` then, if the
rows are to go too, `delete from public.affiliate_attributions where credit_source = 'link_visit';`
(their ledger entries reverse on the next accrual). Verified by the `Affiliate link credit` check in
`verify_v2_schema.sql` and by section P of `scripts/tests/affiliate-studio-database.test.mjs`.

## 20261204214500_silo_daily_sales_rollups.sql + 20261204215000_silo_reports_on_daily_rollups.sql — the SILO dashboard stops timing out on long ranges

`/v3/dashboards.html?tab=silo` errored or blanked tiles on wide windows. Measured as Blake on
production over a 2-year range: **every** sales report timed out against the 8s `authenticated`
limit — Daily Sales 5.2–11.2s, Sales by Channel cancelled, Top Products 9,881ms / 511,605 buffers.
An index could not fix it (forcing the `processed_at` index was ~60% SLOWER: 393,591 heap fetches
against a stale visibility map), so the ROW COUNT had to shrink. Two collapses do it: 85x on the
sales base and 52x on orders.

Three plain tables, one row per company per day (not matviews — a matview rebuild holds an
AccessExclusiveLock, the migration applier refuses the word `CONCURRENTLY`, and these must be the
RLS boundary rather than a 14th definer wrapper):

- `silo_sales_day` — `(company_entity_id, day_date, location_tag)` unique, `nulls not distinct`;
  gross/discount/refund/net/total sales, taxes, shipping, quantity, orders, sku_rows.
- `silo_orders_day` — `(company, shop_domain, source_name, day_date, is_cancelled)`; **`is_cancelled`
  is part of the KEY**, so a report filters it instead of losing it to the aggregate.
- `silo_product_day` — a NARROW day-ordered copy of `sales_by_product_title_daily_mv`
  (units, orders, net sales by title). A copy, not a reorder: rebuilding that matview in day order
  would mean dropping `product_type_forecastable_v` and `reorder_plan_v`.

All three: RLS on, exactly one `select` policy (`company_entity_id = (select active_company_id())`),
and `revoke all from public, anon, authenticated` first — Supabase's default privileges otherwise
hand `authenticated` INSERT. Reports read `silo_sales_day_v` / `silo_orders_day_v` /
`silo_product_day_v`; the first two **union the rolled-up days with a live aggregate of any day newer
than the rollup watermark** and flag it `is_live`, so nothing is ever stale and nothing is counted
twice. Orders' live tail is driven off the timestamp so the `(company, processed_at)` index serves it.

Two definer rebuild functions, `statement_timeout 600s`, `work_mem 256MB`, delete+insert in one
transaction, granted to `service_role` only. **Each is CHAINED inside the refresh of the thing it
derives from, not wired into a call site** — same rule as the inventory workboard, and
`verify_v2_schema.sql` fails BROKEN if either chain is lost:

- `refresh_silo_daily_rollups()` (sales + orders, read from the base tables) → chained inside
  `refresh_wow_sales_daily_mv()`.
- `refresh_silo_product_day()` (the matview copy) → chained inside
  `refresh_sales_by_product_title_mv()`. **Not** the first one: `scripts/shopify-sync.mjs` refreshes
  the sales rollup BEFORE `apply_canonical_product_titles()` and the title matview, so a copy taken
  there is a copy of the previous sync's matview and Top Products would sit one sync behind on every
  new sale or corrected title. Found in review of #1518; the test now runs the sync's real sequence
  against mutated source sales, and fails if the chain moves.

Both chaining blocks read `pg_get_functiondef` and raise rather than guessing (retyping either
function would put the refused word `CONCURRENTLY` in a migration).

Seven system reports were rewritten onto the views with identical grain, columns and types, and all
their tie-outs regenerated in the same migration with fresh md5 guards. Measured after, on real
production data: Daily Sales **5.7ms**, Sales by Channel **9.5ms**, Top Products **1,764ms /
9,552 buffers**. Two documented behaviours kept: AOV stays pooled from its parts, and a
sum-of-daily-counts IS the count at this grain. One latent fault fixed in passing — Attribution's
"Online net sales agree with the sales base table" compared a deduped report against raw
`sales_by_day`; it now reads `sales_by_day_verification_v`.

**Left alone on purpose: SEO Performance** (15.5s page / 11.8s query over 2 years, 5.2s on its 29-day
default). Different root cause — no cardinality collapse exists, because a 2-year answer there really
is millions of rows. Separate work.

**No deploy.** Rollback: `drop view silo_sales_day_v, silo_orders_day_v, silo_product_day_v;
drop table silo_sales_day, silo_orders_day, silo_product_day;` and revert the two report migrations
(the reports' old SQL is in git). Verified by the `silo daily rollups` check in
`verify_v2_schema.sql` and by `scripts/tests/silo-daily-rollups-database.test.mjs` (16 checks,
including old-SQL-vs-new-SQL row equality over three windows and a mutation test that a corrupted
rollup fails its tie-out).

### 20261204230000 — removing a launch: archive, and delete only an empty one

`launch_calendar` gains `archived_at` / `archived_by`. Archiving is a **timestamp, not another
`status` value**: `status` says where a launch is in its lifecycle (planned / assets_needed / ready
in use today) and archiving is orthogonal to it. `launch_calendar_live_idx` indexes
`(company_entity_id, launch_date) where archived_at is null`, which is the shape of every calendar
read. `stamp_launch_archived_by` (BEFORE UPDATE) sets `archived_by` from `auth.uid()`, so the
browser cannot name someone else.

`delete_launch_if_empty(uuid)` is the **only** delete path the app uses. SECURITY DEFINER with its
own `company_entity_id = active_company_id()` predicate, because the emptiness count has to see
every child row — including one whose own `company_entity_id` has drifted, which the caller's RLS
would hide; a count that reads zero because a row is invisible is how a cascade fires by surprise.
It counts **all nine tables referencing `launch_calendar`** and refuses with
`{ok:false, reason:'not_empty', attached:{…}}` if any has a row. Six of those children
(`launch_product_readiness`, `launch_channel_items`, `launch_tasks`, `launch_assets`,
`launch_system_links`, `launch_comments`) are ON DELETE CASCADE, `product_tracker` and
`marketing_tests` are SET NULL, and `product_samples` is NO ACTION — so a launch with samples could
not be deleted anyway, and 4 of 132 launches were in that state. Execute is revoked from `public`
and `anon`, granted to `authenticated`.

`calendar_events_v` drops an archived launch from all three of its launch branches (the launch, its
campaign sends and its open task due dates). It is rewritten from the view's **live** definition
with targeted replacements, the same technique as `20260924130300` and for the same reason — the
repo's `20260810120000` text is not the definition production runs — and the migration **fails
closed**, raising unless it finds exactly three `lc.archived_at IS NULL`. The measurement views
(`launch_actuals_v` and friends) are deliberately left alone: archiving a launch is not un-selling
it.

Verified by the `Launch archiving` check in `verify_v2_schema.sql` and by
`v2/tests/browser/launch-calendar-actions.test.js` (117 checks, five mutations).

## 20261205020000 + 20261205021000 — Supabase Cron becomes SILO's clock

GitHub's scheduler stopped keeping time. Measured over the seven days to
2026-12-04: a `*/15` workflow got **2%** of its slots, an hourly one **9%**, and
the daily ones ran a median **eight hours** off their hour —
`report-tieouts-nightly`, whose cron says 13:17 UTC, started at 21:29, 15:53,
11:48, 03:52, 21:17, 20:55 and 21:58 on successive days. GitHub documents it: a
scheduled workflow is lowest priority and may be delayed or dropped. The live
consequences were real — the first-connect sweep was effectively not running,
Friday auto-pay got one of its four daily attempts, and scheduled reports landed
hours off the hour a customer chose.

**What moved is only the clock.** `pg_cron` (1.6.4, already installed; there were
zero jobs on it) now starts nine workflows through the new `silo-cron-dispatch`
function at the minute each is due. No job's driver, identity or log changed, and
each of the nine lost its own `schedule:` block in the same commit, so there is
exactly one clock.

- `silo_cron_jobs` — the manifest: job key, purpose, schedule, `overdue_minutes`,
  `is_active`. **Rows come from migrations only.** Platform plumbing, so it has no
  `company_entity_id` and takes neither the stamp triggers nor a tenant policy;
  RLS is on and only `is_platform_admin()` may read.
- `silo_cron_runs` — one row per run: outcome (`ok` / `skipped` / `error`), steps,
  and the status and answer the function gave. Pruned at 30 days by the watchdog.
- `silo_cron_secret(name)` — reads Vault. Two secrets only:
  `silo_functions_base_url` and `silo_cron_key`. **Deliberately not in the
  database:** the service-role key and the GitHub token, because the only thing
  the database may ask for is "run job X" and X comes from an allowlist inside the
  function.
- `silo_cron_http(url, headers, body)` — the one seam that speaks HTTP, through the
  `http` extension (synchronous, 25s cap) so a job records what actually happened
  rather than only that it asked. A test replaces this one body with a stub;
  `verify_v2_schema.sql` asserts production's still goes through the extension.
- `silo_cron_call` / `silo_cron_call_once` / `silo_cron_run_start` /
  `silo_cron_run_finish` — the plumbing, all revoked from `anon` and
  `authenticated`.
- `silo_cron_watchdog()` — hourly. A job that has not finished `ok` or `skipped`
  inside its own `overdue_minutes` bells every platform admin in their own active
  workspace, once per job per day. `skipped` counts as alive: a job that correctly
  found nothing due is working.
- `silo_cron_define(...)` — writes the manifest row and the cron entry together,
  so the two can never disagree. Idempotent.

**Until Vault holds the two secrets, every job records `scheduler_not_configured`
and starts nothing** — which is what makes merging this safe on its own.

Checked by `verify_v2_schema.sql` ("Database-scheduled jobs") in both directions:
a manifest job with no cron entry, a cron job no migration defines, a schedule
that drifted, and a job switched off in cron. Tests:
`scripts/tests/silo-cron-database.test.mjs` (9 checks, 9 mutations) and
`scripts/tests/silo-cron-dispatch.test.mjs` (12 checks, 5 mutations), the latter
including the guard that none of the nine workflows has a `schedule:` of its own.

## 20261205031000_ask_silo_actions_and_mcp_connections.sql — Ask SILO can do things

A person approves an action in the chat and SILO **performs** it, through a system the workspace
connected itself, with the workspace's own credential. Nothing here knows a vendor: the tool names,
schemas and arguments are the connected server's own.

**A connection belongs to a person, not a workspace.** `owner_user_id` is the person who connected the
account; `is_shared` (generated: `owner_user_id is null`) marks the exception an admin configures on
purpose — a shared orders@ mailbox, a read-only data server. The select policy and the view both scope
to `owner_user_id is null or owner_user_id = auth.uid()`, and the runner re-checks ownership at the
service-role read, because that read is the one RLS cannot cover. So a workspace admin manages
connector policy without thereby being able to send from a colleague's mailbox, and two people in one
workspace may each connect a mailbox called "Gmail" (label uniqueness is per owner).

`silo_mcp_connections` holds one connected MCP server per row — label, `server_url` (an `https://`
CHECK), `auth_kind`, `auth_token`, `tool_allowlist`, and `write_allowlist` (constrained
`write_allowlist <@ tool_allowlist`: a tool marked as changing something must first be allowed at
all). The table grants nothing to `anon` or `authenticated`, because `auth_token` is the customer's
own credential; the browser reads `silo_mcp_connections_v` instead (`security_invoker`, exposes
`has_token`, never the token) and writes through `silo_mcp_connection_save()` /
`silo_mcp_connection_remove()`, where the token is write-only.

**A policy is not a privilege.** The view is `security_invoker`, so the caller needs a grant on the
base table or every read is a permission denied — which is what the first version shipped (found in
review 2026-12-05). The grant is per COLUMN and `auth_token` is not among them, so the credential is
unreadable by any browser role and `has_token` is a STORED generated column, which is why no read path
mentions the token at all. The other three tables carry explicit grants matching their policies rather
than relying on Supabase's default privileges.

`silo_action_requests` is one row per suggestion — capability, title, the draft in `detail`, the
record it belongs to, status, and `expires_at` (30 minutes). A partial unique index allows **one
open action per target**, so suggestions cannot pile up. `silo_action_runs` is one row per
**attempt**, unique per (action, `idempotency_key`): a retry reuses the key so the far side collapses
it, and an attempt that never confirms stays `running` rather than being assumed sent.
`silo_mcp_results` keeps what a connected system returned with its `source`, `tool_name` and `as_of`
— **`as_of` NULL means the server did not say, and must not be coalesced to now.**

Authority: `silo_action_approve()` is the caller's own call (it refuses a stale or already-answered
request, records the approver, and for a purchase-order email checks
`silo_api_may_set_po_status()`); everything that acts is `service_role` only —
`silo_action_po_email_claim()` / `silo_action_po_email_mark_sent()` (first-party twins of the
integration RPCs, same table, same single-use document token, distinguished by
`claimed_by_app = 'ask_silo'` with a NULL grant so neither path can steal the other's claim) and
`silo_action_run_start()` / `silo_action_run_settle()`. `silo_action_settle_local()` is the one
settlement a browser may make, and only for a filing that happened inside SILO.

**Deploys** `silo-action-run` (new) and `silo-chat`. Rollback:
`update public.silo_mcp_connections set enabled = false;` — Ask SILO then offers no connected tool
and proposes nothing. Verified by the `Ask SILO actions` check in `verify_v2_schema.sql` and by
`supabase/functions/silo-action-run/handler.test.mjs` and `scripts/tests/ask-silo-actions.test.mjs`.

## 20261205030000 + 20261205040000 — the watchdog stops reporting itself

The watchdog's cron entry calls `silo_cron_watchdog()` directly rather than
through `silo_cron_call_once`, so it wrote no run row — while sitting in
`silo_cron_jobs` with an `overdue_minutes` of 180 like every other job. Three
hours after 20261205020000 landed it was due to bell every platform admin that
`silo_cron_watchdog` had stopped running. It had run, on the minute, every hour.
A monitor that cries wolf about itself teaches people to ignore it.

**20261205030000** had it record its own run, and was applied to production by
hand on 2026-12-05 ahead of the 02:07 UTC run that would have sent the false
alarm — so the merge that carried the PR skipped that version.

**20261205040000** is the correction, and the one that reaches production
through the usual route. 030000 closed the self-run *before* the lateness loop,
which made the watchdog's own `last_good` always `now()`: it could never be
reported as stopped, not because anything proved it alive but because the row it
had just written said so. Now it closes that run at the END, with the result,
and **skips itself in the loop by name**. A watchdog cannot witness its own
silence; saying so is more honest than faking freshness.

What does witness it sits outside the database's clock: the
`Database-scheduled jobs` row in `verify_v2_schema.sql` fails `BROKEN` when the
newest `silo_cron_watchdog` run is older than its overdue window (and when the
function stops recording itself, or starts judging itself), and
`deployment-drift-check.yml` runs that against production daily and on every
push under `supabase/`. A watchdog that stopped turns a check red rather than
going quiet.


## 20261205130000 + 20261205140000 — Supabase Cron, phase 2: the nine nightly jobs

Nine `silo_cron_define` calls, each at the exact cadence its workflow asked
for, and each workflow's own `schedule:` block deleted in the same commit:
`silo_shopify_attribution` (12:25), `silo_shopify_attribution_coverage`
(12:26 — one minute behind the collector it replaces, never the same minute),
`silo_windsor_sync` (11:15), `silo_affiliate_nightly_find` (13:15),
`silo_report_tieouts` (13:17),
`silo_reconcile_integrations` (15:00), `silo_klaviyo_sync` (11:00 and 17:00),
`silo_redo_marketing_sync` (10:45 and 16:45), and
`silo_forecast_candidate_run` (13:00 on the 3rd of each month). Eighteen jobs
now run on the database's clock.

Nothing is made more frequent, because frequency was never the problem: over
the seven days to 2026-12-04 the daily workflows started a median EIGHT HOURS
from the hour they asked for. `report-tieouts-nightly`, whose cron says 13:17,
started at 21:29, 15:53, 11:48, 03:52, 21:17, 20:55 and 21:58 on successive
days. A nightly number that lands at 21:29 is not a nightly number.

**Three workflows deliberately stay on GitHub's clock.** `shopify-sync` and
`ad-platforms-sync` are the two that were measured arriving on time, their runs
are long, and a dropped run of either loses data nothing can recover — no
problem to fix and a real cost to touching them.

`deployment-drift-check` was in the plan and was taken out in review. It is the
one production run of `verify_v2_schema.sql`, which 20261205040000 named as the
thing that witnesses the watchdog's silence from OUTSIDE the database's clock: a
watchdog skips itself, so nothing inside pg_cron can report pg_cron having
stopped. Moving the witness inside would have made one outage stop every job,
the watchdog, and the only thing that would have said so, leaving a push under
`supabase/**` as the sole independent trigger. It also loses nothing by staying,
because a drift check makes no promise about when it runs.

`scripts/tests/silo-cron-dispatch.test.mjs` asserts all three are absent from
the dispatcher's allowlist and still carry their own `- cron:`, so a later move
has to be deliberate.

Two traps this move had to clear, both in `shopify-attribution.yml`:

* Its `connection_id` input was `required: true`, which makes a workflow
  **undispatchable** — GitHub refuses the dispatch outright, so the job would
  simply never have run. It is now optional.
* Its gate let a *dispatched* run bypass the repo variables that decide which
  half of the attribution pair is live, so the collector and the coverage walk
  would both have run every night, both publishing. It now takes a fixed
  `started_by: 'silo-cron'` input (`DISPATCH_INPUTS` in
  `supabase/functions/silo-cron-dispatch/handler.mjs`, a constant in the
  function and never anything a caller sends) and obeys
  `ATTRIBUTION_SYNC_ENABLED` / `ATTRIBUTION_COVERAGE_ENABLED` on the clock's
  run exactly as it did on a schedule. `github.event_name` reads
  `workflow_dispatch` whoever started a dispatch, which is why the input and
  not the event is what answers "who started this".

Two windows were wrong in the first version of this PR and both were caught in
review, before either ran:

* **`silo_klaviyo_sync` and `silo_redo_marketing_sync` had 16-hour windows.**
  Their two slots are six hours apart one way and **eighteen** the other, so
  every morning at 09:00 the watchdog would have belled every platform admin
  about a job that had run correctly at 17:00 the evening before. Now 20 hours.
* **The monthly job's 32-day window could not work at all**, because the
  watchdog pruned `silo_cron_runs` at a flat 30 days: the 3 January run row
  would have been deleted on 2 February, `last_good` would have fallen back to
  `silo_cron_jobs.created_at`, and on 3 February the forecast run would have
  been reported as stopped. **`20261205140000`** is the fix: the prune now keeps
  whatever the widest ACTIVE window needs plus seven days, never less than the
  30 days it kept before, derived from the manifest rather than set beside it.
  Define a job with a 90-day window and the log keeps 97 by itself. An overdue
  window the log cannot support is not a window.

`verify_v2_schema.sql` fails BROKEN if that prune ever goes back to a fixed
interval, and `silo-cron-database.test.mjs` has a `flatprune` mutation that
proves the monthly case.

Verified by `scripts/tests/silo-cron-database.test.mjs` (19 jobs, 19 `cron.job`
entries, the two-slot and monthly cadences, both overdue windows, the derived
retention and its fallback) and
`scripts/tests/silo-cron-dispatch.test.mjs`. Rollback is per job and needs no deploy:
`update public.silo_cron_jobs set is_active = false where job_key = '<key>';`
— the cron entry may stay, because `silo_cron_run_start` refuses a job the
manifest has switched off. Restore that workflow's `schedule:` block to put it
back on GitHub's clock.

## 20261205060000 — the address a connected mailbox sends from

One nullable column, `silo_mcp_connections.sender_address`, one view to read it
(`silo_mcp_connection_senders_v`) and one RPC to set it:
`silo_mcp_connection_set_sender(p_id, p_address)`.

It exists because of what the first real send cost. A mail provider will only
send from an address it has already verified for that account, and **nothing in
SILO's own data says which address that is** — so a person said it in the chat
and a model carried it into the send, which is an expensive way to learn a fact
that never changes. It is now an input of the capability in the sense
`supabase/functions/silo-action-run/action-registry.mjs` means: asked once,
kept on the record that owns it, and after that a send is built from the
server's published tool schema with no model in the path.

It is not a credential — every delivered message carries it — but it sits on a
table no browser role may read or write, so it is read through a view and
written through the RPC. **The view is its own, not a column on
`silo_mcp_connections_v`**, and that is deliberate: `create or replace view`
can only APPEND a column, so two migrations both appending to that one view
collide on whichever merges second, and a view another change has already
widened cannot be appended to from here at all. `silo_mcp_connection_senders_v`
carries the id and the address and nothing else, with the same boundary as the
big view — `security_invoker`, the active workspace, and only the connections
the caller may use, because a colleague's mailbox is not theirs to read. The
column still needs its own per-column `select` grant, without which every read
of that view is a permission denied. The RPC is `security definer` for the same reason the
save and remove functions beside it are, and it asks exactly what they ask: the
pilot gate first, then that the connection is **yours** — nobody, admin
included, changes which address a colleague's mailbox sends from — with a
shared connection reserved for an admin. It writes one column, reads nothing
back, and returns whether the stored address changed.

Verified by the `Ask SILO actions` check in `verify_v2_schema.sql` (the RPC's
grants, its gate, the column grant, and that the sender view exists, is
`security_invoker`, filters by workspace and does not read the token) and by
section M of `scripts/tests/ask-silo-actions-database.test.mjs`, whose
`nosendergrant` and `anysender` mutations must fail the suite.

## 20261205090000 — the directory, curated for a brand, and a vendor may be LISTED without being connectable

Two things the first live hour showed, one of which made half the directory
refuse SILO outright.

**The client document was never published, so every CIMD vendor refused.** A
client's HTTPS URL *is* its `client_id`, and the document sat at the repo root.
The static site's build copies `*.html`, `*.txt` and `config.json` from the
root by name, plus whole directories — so the file was never copied,
`https://get-silo.com/mcp-client.json` answered 404, and the 17 vendors on that
route fetched SILO's identity and found nothing while the 13 on dynamic
registration worked perfectly. That is exactly the split Blake saw. The
document now lives at `assets/mcp-client.json`, in a directory the build copies
whole, and `mcp-oauth.test.mjs` asserts that its published path's top directory
is one the build actually publishes. Reading the file was never the gap;
reading the BUILD was. **Nothing is registered anywhere, so changing the path
costs nothing** — that is the whole point of a client identity document.

**The redirect has to be on the same host as the client id.** Once the
document was finally served, each client-document vendor was asked for an
authorization URL from this container with a properly formed request. Eleven of
the fifteen reachable ones accepted a redirect on `supabase.co` and went
straight to their own login — Notion, Linear, Sentry, Twilio, Loops, Ramp,
ClickUp, Shortcut, Vercel, Amplitude, Klaviyo. **Four refused**, and said why:
Resend in as many words — *"Redirect URI host must match the client_id host
(get-silo.com)"* — and ShipStation, Canva and Mailchimp refuse the redirect
too. The spec has **no** same-origin rule on `redirect_uris`; these four
enforce one regardless, and Resend is SILO's own test sender.

So `CALLBACK_URL` is now `https://get-silo.com/oauth/mcp-callback.html`, on
the same host as the document, for **every** vendor — one redirect rather than
a branch per vendor, which is the standing rule. That page forwards the query
whole to `mcp-oauth-callback` and does nothing else: it loads no session, holds
no key, adds no parameter of its own (the page a person returns to is on the
state row, so a crafted link cannot choose it), and uses `location.replace()`
so the code does not stay in the tab's history. The code it forwards is useless
without the PKCE verifier, which never leaves the database. **That is the only redirect the
document lists**, and keeping a second one was its own defect: with the
function's own URL still in the list, Resend refused the sign-in and quoted
THAT url -- which the request did not contain -- back as the reason. It
validates every entry in the list, not just the one a request asks for, so a
second entry on another host does not sit there as a harmless fallback; it
invalidates the whole document at such a vendor. Found by reading the refusal
rather than assuming the first fix had worked. **One constant serves the
authorize URL, the dynamic registration and the token exchange**, because RFC
6749 4.1.3 requires the exchange to present the same redirect the
authorization request used; and a stored registration is reused only while
the redirect recorded beside it still matches.

That last part was a defect in the first version of this, caught in review of
#1543: signing in again REUSES the client id SILO registered for that
connection while the issuer is unchanged, and a dynamically registered client
is bound to the redirect it was registered with. A client registered before
the move would present a redirect its authorization server never accepted,
which it rejects before the person reaches a login -- so the connection could
not be signed in to again at all. `silo_mcp_connections.oauth_redirect_uri`
(`20261205100000`) records it, reuse is conditional on an exact match, and a
null -- a registration from before that column -- counts as NOT the current
redirect. The column is outside the browser's grant: it is an implementation
detail of the registration and the page has no use for it.

## 20261205110000 — a route a vendor advertises is not a route it honours, and eight vendors honour none

Two things the first live hour of the directory could not have shown, because
both need a vendor to be ASKED rather than read.

**A sign-in that completed, and a credential thrown away.** Blake pressed Sign
in on Resend, finished at Resend's end, and SILO answered "already connected":
the row it would have written collides with the hand-made one on
`silo_mcp_connections_owner_label_unique` (workspace, owner,
`lower(btrim(label))`), and PostgREST answered 409 a second after the
authorization code arrived. A sign-in is an UPGRADE of a pasted key, which is
the entire reason the directory exists, so the callback now ADOPTS the row it
collided with. The collision IS the match: there is no second matching rule to
get wrong and nothing to race, because whatever row the index objected to is
the row that person means. Adoption runs on exactly the terms of any other
sign-in again -- the credential is replaced, and the allowlist, the enabled
flag, the owner and the sharing stay the person's own choices.

Two guards on it. The existing row must point at the **same address, path
included**: a label is a person's own word, so the names matching is no
evidence at all. Review cycle 1 caught the host-only version of this guard
being too loose -- one vendor can host an endpoint per account, so a hand-added
`/account-a/mcp` and a catalog sign-in at `/account-b/mcp` share a host, and
adopting across them would have moved already-enabled calls to the other
account with nobody choosing it. The only difference forgiven is the host's
case, which a URL genuinely cannot carry meaning in. The PATH is compared
exactly: `/account` and `/account/` are distinct in HTTP and a gateway may
route them to different resources, which review cycle 1 on #1545 caught the
first version of this collapsing. No equivalence between paths is built in
either, because reading `/sse` and `/mcp` as one server is a guess about a
vendor's routing and guessing wrong here moves a credential. And `is_actions_only` may be SET by
adopting and never cleared, because a connection is actions-only precisely
because SILO holds that vendor's data natively, and a read tool must not arrive
on it this way. The candidate is read with the owner the unique index keys on
-- a shared connection has no owner -- so a colleague's connection is never
adopted; an unreadable read refuses rather than guesses; and a save that failed
for any other reason is still `save_failed`.

**An advertised rung is not an honoured rung.** Canva advertises
`client_id_metadata_document_supported`, refuses the redirect for it
(*"Invalid redirect URI."*), and accepts THE SAME redirect for a dynamic
registration. Taking the advertised rung on faith therefore sent the person to
a refusal SILO never saw, because it happens in their browser after the
redirect -- which is what a person reports as "it opened and then said no".
`resolveClient` now asks the authorization endpoint first
(`clientDocumentAccepted`), with a throwaway verifier and state so a leaked
probe exchanges for nothing, following no redirect, and steps down the ladder
on a 4xx that is a verdict. A 408, 425 or 429 is the vendor declining to answer
rather than judging what SILO sent -- review cycle 1 caught the first version
of this reading a 429 as a refusal, and `refreshWasRefused` already counts one
as a bad minute.

The asymmetry is the one `refreshWasRefused` already follows: only the vendor
saying no moves SILO off the advertised rung. A timeout, a reset, a 5xx or a
redirect the runtime reports opaquely all keep it, because downgrading on a bad
minute would register a client nobody needed and pin that connection to the
deprecated rung for its whole life, while staying costs one failed sign-in the
person can retry.

**And eight vendors honour no rung at all.** Every vendor in the catalog was
re-probed on 2026-12-05 with the redirect the client document now carries, by
attempting the real thing: the authorize request for the document rung, a
registration for the other. ShipStation, Shippo, Intercom, Square, Richpanel,
Omnisend, Brevo and Figma each answered that SILO's address is not on an
allowlist they keep -- Brevo demands a `localhost` redirect, so a hosted
application has no route there at all, and Figma answers a bare 403 with no
OAuth error. Each needs SILO approved as a partner at that vendor, which is the
developer-application path this project does not take.

They move to `not_available` rather than being removed: a tile that can only
open a refusal is worse than a row saying there is no sign-in yet, and the
demand is the evidence for ever asking. The two-way CHECK means such a row
holds no address, so the addresses live in the migration's own comment for the
day one of them allows `get-silo.com`. `verify_v2_schema.sql` checks this as
DATA as well as schema, because a later seed or a restored backup could hand
one of them back to a sign-in and the person would reach a refusal nothing in
SILO can see.

**A third sign-in route: `not_available`.** Blake: *"our directory doesn't seem
very dtc friendly yet. How do we curate a bit more and allow more tools"*, then
*"Or not allow but list"*. A vendor a DTC brand expects to see — Recharge,
Attentive, Smile, Yotpo, Rebuy, ShipBob, Loop Returns, Stripe — is now listed
with no sign-in: the tile is there, says `No sign-in yet`, carries no slug to
press, and is disabled. Listing one is not a promise and not a roadmap; it
answers "is my stack here?" truthfully, which an absent tile does not.

What makes that safe is a CHECK **both ways round**:
`(sign_in_route = 'not_available') = (server_url is null)`. The sign-in reads a
server's address from the catalog, so a marketing URL parked in that column
would be a host SILO would actually go and talk to; and a connectable row with
a null address would hand null to discovery. Neither half alone closes it. The
start function refuses such a slug as well, because a slug arrives in a request
body and a page is not a boundary.

**The groups, re-ordered.** Marketing and messaging, shipping and returns,
subscriptions and loyalty, customers and support, money and books, work and
files, site and data, then **developer tools last** — last rather than gone,
because a brand's developer may well want them and nobody looking for
Postscript should scroll past Vercel to find it.

**Seven vendors added**, each after reading its own metadata from the
container through the same `discover()` the sign-in uses: Postscript, Omnisend,
ShipStation (client document *and* DCR, the only new one on that route),
Shippo, AfterShip (Keycloak, no `none` auth method, so registration must return
a secret — SILO stores it), Skio and Richpanel. **Redo** signs in too, but SILO
syncs Redo natively, so it carries `native_provider = 'redo'`: actions only,
never a tile.

**Typeform was retired for having no server at all.** `mcp.typeform.com`
answers 302 to their marketing site for every path, metadata documents
included — wildcard DNS, and it reached the seed on a 200 that was a redirect.
`active = false` rather than deleted, so the row stays as the record that it
was checked. Shippo's documented host does not resolve either;
`mcp.shippo.com` is the live one.

**Deliberately not added: Triple Whale and Northbeam.** Blake: *"Don't
highlight triple whale as we have silo attribution"*. Both are attribution
tools, and a tile for either offers a second, unreconciled source of a number
SILO's own reconciled data already reports — the one thing the native-first
rule exists to prevent.

Verified by the `MCP directory` block in `verify_v2_schema.sql` (the CHECK
exists, the route value is allowed, and no listed-only row carries an address)
and by sections J and K of `scripts/tests/mcp-directory-database.test.mjs`,
whose `soonurl` mutation must fail the suite.

## 20261205073000_mcp_directory_click_to_connect.sql — pick a server, sign in, no key to paste

Blake: *"clients don't want to paste url keys. They want click resend in
directory and login."* Connecting a server previously meant knowing its
Streamable HTTP URL and holding an API key. This migration makes the directory
DATA and the sign-in an OAuth round trip in which SILO registers nowhere.

`silo_mcp_catalog` is the directory: `slug`, `name`, `category`, `server_url`,
`sign_in_route` (`discover` or `own_client`), `docs_url`, `sort`, `active`, and
the vendor's mark as `mark_path` (an SVG path, CHECK `!~ '[<>]'` so a row can
never carry markup) plus `mark_hex` (CHECK `^[0-9A-Fa-f]{6}$`). The page builds
the `<svg><path>` itself from those two values, so the logo is held by SILO and
never hot-linked. 31 rows are seeded, each one probed live first — the official
MCP registry **cannot** be the directory, because searching `resend` returns a
third-party re-publisher ahead of the vendor and `klaviyo`, `shopify`,
`microsoft` and `google` return no namespace-verified vendor entry at all. The
registry is the tool we use to check namespace ownership when ADDING a row, not
the list we show. Reads are open to every signed-in user (`using (true)`);
writes need `is_platform_admin()`.

**`native_provider` is how the directory stays out of reporting's way.** Where
SILO has a native integration — Shopify, Klaviyo, Meta, TikTok, QBO, Google
Ads/GA4 — that integration remains the one source of data and of every figure,
and the vendor is **withheld from the directory** (`silo_mcp_catalog_v` filters
`native_provider is null`). The row still exists, reached from an **Add
actions** button on that integration's own row, and a connection made that way
is `is_actions_only`: a CHECK (`not is_actions_only or tool_allowlist <@
write_allowlist`) forbids it holding a read tool, `silo_mcp_connection_save()`
raises if one is asked for, and `silo-action-run` refuses it on the read path.
So an MCP connection can add actions a person's own role at that vendor allows
and can never become a second source of a number. No vendor appears in code.

`silo_mcp_oauth_states` carries one sign-in in flight — nonce PK, the company,
the user, the catalog slug, the discovered issuer and token endpoint, the client
id and secret, the PKCE `code_verifier`, and `registration_route`. RLS is on
with **no policy for any browser role on purpose** and `revoke all from anon,
authenticated`: only the service role touches it. Rows expire in 10 minutes and
the callback consumes one in a SINGLE statement (`delete ... gt(expires_at) ...
select()`, requiring exactly one row), so a replayed redirect finds nothing.

`silo_mcp_connections` gains `catalog_slug`, `refresh_token`,
`token_expires_at`, `oauth_issuer`, `oauth_client_id`, `oauth_client_secret`,
`oauth_token_endpoint`, `oauth_scope`, `registration_route` (default `token`),
`needs_reauth` and `is_actions_only`. `refresh_token` and `oauth_client_secret`
join `auth_token` **outside** the per-column grant, so no browser role can read
any of the three. Because PR #1539 also recreates `silo_mcp_connections_v` and
resets that grant, both the grant and the view are rebuilt here DYNAMICALLY,
conditional on whether `sender_address` exists — either PR may land first.

`silo_mcp_catalog_entry(p_slug)` is SECURITY INVOKER: the start function reads
the server address from the catalog under the caller's own session, so the URL
a sign-in goes to never comes from the request body.

**The registration ladder, in the spec's own order** (MCP authorization,
revision 2026-07-28): pre-registered → **CIMD** → **DCR** → the customer's own
client id → paste a token. CIMD is the point of this work: a client's HTTPS URL
*is* its `client_id`, so `assets/mcp-client.json` — published at
`https://get-silo.com/assets/mcp-client.json`, a permanent file with the same standing
as the root `tiktok*.txt` — makes SILO a registered-nowhere client at every
modern server. There is **no same-origin rule on `redirect_uris`**, which is why
that document can name the Supabase callback. DCR (RFC 7591) is deprecated as of
the same revision but stays at least twelve months and covers the rest; it is
sent with `application_type: "web"`, or an OIDC server may reject the redirect.
**SILO registers no developer application with any vendor and asks for no
vendor-specific scope**, which is Blake's standing rule.

**Deploys** `mcp-oauth-start` and `mcp-oauth-callback` (both new;
`mcp-oauth-callback` is in `NO_JWT_FUNCTIONS`, because the vendor's redirect
arrives with no SILO session) and `silo-action-run`, whose three call paths now
pass through one refresh point: `ensureFreshToken` refreshes two minutes before
expiry, and a refusal clears the credential, sets `needs_reauth` and reports
that nothing was done rather than retrying. On the send path that happens BEFORE
the claim, so an expired sign-in stops while nothing is claimed.

**Three defects came out of running this file on real PostgreSQL**
(`scripts/tests/mcp-directory-database.test.mjs`, PGlite, applied on top of
20261205031000 and then applied twice), none of which any source-level test
could have seen. `create or replace view` may only ADD columns at the END, so
rebuilding `silo_mcp_connections_v` with `catalog_slug` before `tool_allowlist`
failed with *cannot change name of view column* — which would have failed the
auto-apply on merge; the view is dropped and recreated, and its grant restated
after. **A policy is not a privilege, again:** the catalog's write policy
admits a platform admin, but `authenticated` held only `select`, so the policy
was unreachable and nobody could curate the directory from a browser at all.
And `silo_mcp_catalog_entry` declared `returns public.silo_mcp_catalog`, which
answers ONE row of nulls when nothing matches — a truthy object with a null
server address rather than "no such vendor"; it is `returns setof` now. Six
mutations fail the suite.

**Review cycle 1 found two more, both fixed here.** A SHARED connection is the
credential the whole workspace acts through, and
`silo_mcp_connection_save()` has always required `is_admin_user()` both to make
one and to touch one (`v_owner is null and is_admin_user()`) — but the sign-in
path went around both: it accepted "share this" from any member, and because a
shared row has no owner, the "is this yours?" check let every member sign in
again to it, replacing everyone's credential with their own vendor account.
The start function now asks `is_admin_user()` under the caller's own session
for both, and the callback — which has no session at all — asks the new
**`silo_mcp_user_may_share(p_user, p_company)`**, `is_admin_user()`'s rule with
both implicit arguments made explicit, `service_role` only. It is asked again
there on purpose: minutes pass, and the write is the service role's.

And `ensureFreshToken` now **compare-and-swaps on the refresh token it read**.
Two requests can reach it at once — a read and a send, two sends, the probe and
either — and where the vendor ROTATES its refresh token the loser is holding
one already retired, so its refusal said nothing about the connection yet
cleared a credential the winner had just renewed. Every write there, and in
`markNeedsReauth`, carries the credential it set out to replace; a write that
matches nothing re-reads the row and uses what is stored. **Cycle 2 found the error path inside that correction**: the compare-and-swap
read `data` and ignored `error`, so a write that FAILED looked exactly like a
write that lost the race — and where the vendor had rotated, the replacement
refresh token existed nowhere but in a local variable, so the call returned
success while the stored refresh token had just been retired. The next call
would present the dead token and clear the connection. An error and a miss are now separated at
both of `ensureFreshToken`'s writes, and a further review of that correction
settled what each should do. Neither landing means the same question — does
the row hold a credential that works? — so BOTH re-read, including after an
error: gating the re-read on the error took the cycle-1 recovery away in
exactly the race it exists for. Where the vendor did not rotate, nothing was
lost and the access token is returned. Where it DID rotate, the token still in
the row was retired the moment the vendor answered, so leaving it would make
"try again" advice that cannot work: the pair is written once more — on the SAME
compare-and-swap, not by id. That distinction is the whole safety of it: a
write error says nothing about whether somebody else landed in between, and
`rereadToken` judges the stored ACCESS token and is silent about the stored
REFRESH token, which may be newer and perfectly good. Writing by id would
replace it, and on a vendor with reuse detection the replacement is already
retired, so the connection dies. Only when that CAS finds no row, and nothing
usable is stored, does it refuse with `token_not_saved` (503, "nothing was
done"). Both writes also clear `last_error`, because the page renders it
whenever it is set and a revived connection must stop showing the failure
before it. `markNeedsReauth` carries the same compare-and-swap and reports
whether its write landed; `silo-action-run` uses that answer to tell the
person to sign in again, because a mark that is lost leaves the page showing a
dead connection as healthy and nothing else will correct it.

A vendor having a bad minute is NOT a dead credential, which is the defect
Blake's own read of the PR caught last. The catch around the refresh treated
EVERY failure as "this sign-in has expired" and nulled the stored pair, so a
timeout, a reset, a 429, a 500 or a 503 at the vendor cost every person in the
workspace a reconnect and threw away a refresh token that was still perfectly
good. `requestToken` already knew the difference -- a 400 or 401 is the vendor
judging what we sent, anything else is its own trouble -- and the refresh
simply did not ask. It now carries the vendor's own OAuth `error` value and a
`transient` flag on the thrown error, and `refreshWasRefused()` is the single
place that decides. Only a confirmed refusal clears a sign-in. Everything else
keeps the credential exactly as it is, leaves `needs_reauth` alone, records
only the error on the same compare-and-swap, and refuses the call with
`refresh_unavailable` (503) and a sentence that says to try again and that the
connection is still in place -- never "sign in again". The bar is deliberately
asymmetric: a 400 carrying `server_error`, `temporarily_unavailable`,
`invalid_request` (SILO's own bug, not their credential) or `slow_down` counts
as transient, and anything unrecognisable does too, because a false "dead"
costs the person a reconnect they did not need while a false "transient" costs
one failed call -- a credential that really is dead is caught the next time the
server itself answers 401, where `markNeedsReauth` records it. `silo_mcp_oauth_states`
also gained **`return_page`** (a KEY, CHECKed to two values, never a path from a
request): the module lives on Ask SILO but Integrations borrows it for "Add
actions", and the callback used to send every sign-in to Integrations.

The whole surface is behind the existing pilot flag: the connections module
lives in an overlay on the Ask SILO page (`v2/silo-chat.html`, opened from
**Tools**) and `mount()` returns false unless `silo_actions_enabled()` is true
for the active company — Test Company today. Verified by the `MCP directory`
check in `verify_v2_schema.sql` and by
`supabase/functions/mcp-oauth-start/mcp-oauth.test.mjs` (25 checks, each
mutation-proved).


## 20261207043000 — monday.com was pointed at its web login

Blake connected monday.com, the sign-in worked, and a minute later every call
came back refused. The credential was never the problem.

`20261206071500` stored `https://mcp.monday.com/sse`. **That address is not an
MCP resource at all.** A GET redirects to `https://mcp.monday.com/users/sign_in`,
it carries no `WWW-Authenticate` header, and
`/.well-known/oauth-protected-resource/sse` answers an error document. The real
resource names itself, and names only itself:

```
WWW-Authenticate: Bearer
  resource_metadata="https://mcp.monday.com/.well-known/oauth-protected-resource/mcp"

{"resource":"https://mcp.monday.com/mcp",
 "authorization_servers":["https://auth.monday.com/mcp"],
 "bearer_methods_supported":["header"]}
```

So monday issued a good token for `/mcp`, and SILO presented it to a Rails app
that knows nothing about bearer tokens, which answered
`{"error":"You need to log in or sign up before continuing."}` with a 401 —
which SILO correctly read as *the credential was refused*. **The failure that
is reported is one step away from the failure that happened**, which is why a
wrong address can look exactly like an expired sign-in.

Every other address in the catalog was re-checked the same way on the same
day. Each one either names itself in a protected-resource document that matches
its row (Avalara, Vercel, Webflow), or answers a JSON-RPC error — an MCP server
that is merely unauthenticated (Atlassian, Stripe). monday was the only row
pointing at something that is not a server.

**An existing connection is not repointed.** Its stored `server_url` is part of
what the person signed in to, and moving a credential between addresses is the
one thing the adoption guard exists to refuse. Remove the connection and sign
in again.

A check in `verify_v2_schema.sql` now reads monday's address as a literal,
because this fault was invisible to every other one: the row was present,
active, pressable and carried a logo.

## 20261206071500 — twelve more apps, and Stripe comes back

Blake: *"Add capable connectors to library"*, then — once the sweep came back
— only the ones a Shopify brand actually runs on.

108 candidate endpoints were swept for a live MCP server, and every one that
answered went through SILO's own `discover()` and `resolveClient()` with the
authorize URL **followed** to the end. 23 vendors let SILO in. Twelve are in
this migration: **Mercury, Wise, Mollie, Avalara** (money), **Attio**
(customers), **Wix** (site), **Basecamp, monday.com, Airtable, Miro, Cal.com**
(work), and **Stripe**. The developer tools that also passed (MongoDB, Neon,
Supabase, Grafana, Honeycomb, LaunchDarkly, Retool, PostHog), the hiring ones
(Greenhouse, Workable, Culture Amp) and Mixpanel are deliberately left out:
they work, they are not what this directory is for.

**Stripe changed its mind.** `20261205090000` listed it as `not_available`
with *"a server but no open registration"*. Re-probed it registers
dynamically, and the authorize endpoint sends the person to the Stripe
dashboard login. Its row is UPDATED rather than re-inserted, so the slug and
the record of the earlier check survive — a listed-only row is not a verdict
for all time either.

Refusing, and so not here: **Xero** (advertises CIMD, the authorize endpoint
refuses it, `/register` 403 — it worked on 2026-12-05, so a vendor can close),
New Relic, Datadog, Braze, Make, Recurly (register-then-refuse, the Canva
shape), HubSpot, Slack, Box, DocuSign, Chargebee, Smartsheet, ShipHero,
Sendcloud, Render, Squarespace and GitHub Copilot (all want an app approved
first). Faire, Hex, Airbyte, Pipedream and Intuit blocked the probe rather
than SILO, so they are unjudged, not refused.

Rows only — no column, no route, no page change. Each row names a logo file
SILO ships in `v2/mcp-logos/`, and the suite fails if a file is named that is
not there, or shipped that no row asks for. Verified by the
`mcp directory: the 2026-12-06 apps` check in `verify_v2_schema.sql` and by
the three `Q:` assertions in
`scripts/tests/mcp-directory-database.test.mjs`, with two mutations
(`stripestilllisted`, `newrowlogoless`).

## 20261206010000 — Dropbox and Expensify answer for themselves

Blake, once the logos were live and he pressed around the directory: *"Logos
look better still some alla nkt letting us in"*.

So every pressable row went through the **real sign-in path** again — the same
`discover()` and `resolveClient()` a press runs — and then the authorize URL
each one produced was followed to see what the person would actually land on.
**23 of the 25 reach a login or a consent screen**, one of which greets SILO by
name. Two refuse:

- **Dropbox** — `POST /oauth2/register` → `403`, *"Dynamic client registration
  is not supported. Only pre-registered MCP trusted partners are allowed."* No
  CIMD either. Served by Dropbox's own host with a Dropbox trace id, and
  re-checked with `curl`: a verdict, not a blocked probe.
- **Expensify** — `POST /oauth/register` → `200`, **echoing SILO's redirect
  back**, then `GET /oauth/authorize` for that very client → `400`
  *"redirect_uri host is not permitted"*. The Canva shape exactly.

Both were among the five left **unclassified** on 2026-12-05, when the probe
itself was being blocked rather than SILO being refused. A blocked probe is
still not a verdict — the difference is that this time they answered.

Both need SILO approved as a partner, which is the developer-application path
this project does not take, so a tile for either can only ever open a refusal.
Out of the directory rather than dimmed in it (Blake, 2026-12-05: *"Remove
incompatibility ones"*). The rows stay on file as the record of what was
measured, each keeping its address in prose.

## 20261205235000 — the directory draws each vendor's own logo

Blake, looking at the live directory: *"Would like to use these servers logos
not just a letter for directory design."*

The letters were never a design. 20261205073000 gave the catalog `mark_path`
(one SVG path in a 24x24 box) and `mark_hex`, and the lettered square was the
fallback for a row with no path. Every row shipped with a colour and NONE with
a path, so the fallback was the whole directory.

One path in one box is also the wrong shape for the job: a real mark is often
several shapes in several colours. So a row may now name an image file **SILO
ships and serves itself**, under `v2/mcp-logos/`. Held, never hot-linked:
nothing on the page requests anything from a vendor, and a vendor redesigning
or moving an asset changes nothing here.

`icon_file` holds a **bare filename**, never a path or a URL — the page
prepends the one directory it serves them from, and both the column's CHECK
and the page's own test refuse anything with a slash, a colon or an extension
other than `.svg`/`.png`. So neither a bad row, a restored backup nor a
loosened constraint can aim a tile at another origin or outside what SILO
serves. The order is logo, then `mark_path`, then letters, and a logo that
fails to load falls back to the letters it would have had — one tile's look,
nothing else.

33 of the 34 listed vendors carry one, each taken from the vendor's own
published asset or from the CC0 simple-icons set, and each rendered and looked
at before it was committed. Recharge serves no icon that could be fetched, so
its tile stays lettered: that is the fallback working, and it is left visible
rather than papered over.

`silo_mcp_catalog_v` is DROPPED and recreated rather than replaced, because
`create or replace view` may only add columns at the END and a view another
migration has already widened cannot be appended to at all. The grant is
restated in the same migration, since dropping a view takes its grants with it.

## 20261205150000 — what an outside action may do becomes a row

PR 1 of Blake's locked plan: prove a SECOND kind of outside write through the
same approval and execution path, without app-specific workflow code. Before
this, four things in that path knew it was an email to a factory: an
`if capability = 'send_po_email'` branch chose the authority check in
`silo_action_approve`, a per-capability claim/mark pair settled the record in
SILO, the draft builder was PO-shaped, and the proof reader wanted send
wording. The contract replaces the first of those and the registry in
`supabase/functions/silo-action-run/action-registry.mjs` the rest.

**`silo_action_capabilities`** is the contract, one row per capability:
`authority` (which gate judges it), `target_table`, `proof_kind`
(`send` / `record` / `none`) and `needs_connection`. The `capability` CHECK on
`silo_action_requests` becomes a foreign key to it — which is what that CHECK's
own comment said it should become once a second capability existed — so a
capability nothing declares cannot be requested at all.

**The authority is a VALUE, not a function name.** A function name in a table
would mean dynamic SQL inside `silo_action_approve`, the single door every
outside action passes through. So the function reads the declared value through
a fixed `CASE` and **fails closed** (`authority_unknown`) on anything it does
not recognise: a new row can never grant itself to everybody, and
`verify_v2_schema.sql` fails `CRITICAL` if the table's allowed authorities
drift from the three the function checks.

**`unknown` is a settled outcome of its own**, on both the run and the action,
and that is the point of the whole PR. A provider that created the record and
then lost the reply has not failed: "definitely did not happen" and "nobody
knows" lead to opposite next steps, and a row that cannot tell them apart is
eventually used to do the thing twice. So the runner classifies
`certain = kind = 'refused' or phase = 'connect'` — a connect-phase failure
means the `tools/call` never left SILO — and anything after the call went out
settles `unknown`. Approving an unknown action again is refused BY NAME
(`outcome_unknown`), before any claim and before any call.

**The way out of unknown is a READ, never a retry.** SILO writes a marker of
its own (`SILO ref SILO-…`) into the write's own text, so the record it may
have created is findable: `silo_action_recover_unknown()` takes the marker and
the real link a read found, records it in **`silo_action_external_records`**
(`recovered = true`) and settles the action `done`. It refuses any action that
is not `unknown`, refuses a recovery with nothing to point at, and is
service_role only — a browser that could call it could mark anything done.

**`silo_mcp_connections.tool_defaults`** is the generic home for a required
argument SILO cannot derive and must not invent (a tracker's `teamId`): asked
once in the chat, quoting the server's own property name, kept per tool.
`silo_mcp_connection_set_tool_default()` refuses a property whose name reads
like a credential, a tool the connection was never allowed, somebody else's
connection, a shared connection for a non-admin and a workspace off the pilot
flag. It is readable by its owner through `silo_mcp_connection_defaults_v`,
and that is exactly why a sign-in may not go in it.

Rollout is unchanged: everything is behind `silo_actions_enabled()`, Test
Company only. Proved by `scripts/tests/ask-silo-actions-database.test.mjs`
(28 checks on real PostgreSQL, seventeen named mutations each failing the
suite) and the function suites beside the runner.

### Review round 1 (Blake, on PR #1548)

Three things the first draft got wrong, all about the same risk from different
sides.

**Asking again is a second door into a duplicate.** Replaying the APPROVAL was
refused by name, but a person — or Ask SILO's own matcher — simply asking for
the same task again while the first attempt sat `unknown` would have been handed
a fresh proposal, with a Create button for a record that may already exist. The
`one_open_per_target` index counted only `proposed`/`approved`/`running`, so the
database did not see it as a duplicate either. Both halves are fixed: the index
counts `unknown` as open, and both draft paths now answer such an ask with the
ORIGINAL attempt, its marker, whatever link a recovery already found, and the
offer to go and look — never a new card, and never a call to the provider.

**The marker has to be on the SAME record as the id.** `pickRecordProof` took
the id from one node of the answer and accepted the marker anywhere in the
payload, so a server that listed the record it matched alongside a mention of
SILO's reference would have handed the person a link to somebody else's record
and settled the action done. Each object is now scored on its own — an id or
link from its own keys, the marker inside its own subtree — the most specific
match wins, and a marker present in the answer but absent from the record the
answer identifies settles `unknown` rather than done. Prose-only answers are
unchanged: there is no structure to attribute, and the receipt is one record's.

**A confirmed create SILO could not record is not fully recorded.** The write to
`silo_action_external_records` ignored its own error. The run still settles `ok`
— the create happened, and pretending otherwise would invite a second one — but
the reply now carries `recorded: false` and tells the person to keep the link,
because nothing in SILO is holding it.

In the page, the card says what the action DOES: an issue is created, not
"filed" and not "sent". An unknown reads "Outcome unknown." and offers **Find
existing**, which is a read; what it finds becomes a clickable link to the
record, and only `http(s)` is ever rendered as one. That state survives a
reload, because the restored-card path reads the status and the external link
rather than calling every `done` action "Sent."
### Review cycle 1 (automation, on PR #1548)

**P1: a record's own words are not a verdict.** `pickRecordProof` searched the
whole serialised success payload for `error`, `failed`, `invalid` and the like
before looking for the id, the link or the marker. That is text a record
legitimately contains: a tracker that successfully creates an issue called "Fix
login error" and echoes its own title would have been read as a CERTAIN
failure, the action settled `failed` — and a `failed` action is not an open one,
so the next ask for that task could create a second issue. Exactly the duplicate
this PR exists to prevent, arrived at from the opposite direction.

A denial is now a FIELD: `isError`, an `error`/`errors`/`userErrors` value with
something in it, `success`/`ok`/`created` explicitly `false`, or a
`status`/`state`/`outcome` that reads as failed. A server has to say so where
saying so is what the field is for. Prose is still read, but only for a phrase
about the operation not happening ("could not create", "not created",
"validation failed", "dry run"), and only where no record carrying SILO's
marker was found — a confirmed record beats a turn of phrase anywhere in the
answer. Anything else unreadable stays `unknown`, which is the state that
cannot become a second create.
### Review cycle 2 (automation, on PR #1548)

**P1: the same mistake, one step further out.** The prose rule still ran
against the SERIALISED structured result on the missing-marker path, so a
record named without SILO's marker whose own title read "Validation failed in
auth flow" was still a certain failure — and `failed` is not an open state, so
the next ask could create a duplicate.

The rule now has two halves, and both must hold for a certain refusal: the
answer must NAME no record at all (no id or link in any returned object, and
none in the text), and the denial phrase must be in the TEXT — a server with
fields to say so says so in them, and a free-text `message` is not one of them.
An answer that names a record can never make non-creation certain, because the
words belong to the record and not to the operation. Everything else is
`unknown`, which is the one state that cannot become a second create.


## 20261205160000 — the browser's default write grant on the two new tables

Read off production after `20261205150000` applied, not from a review: a new
`public` table in Supabase arrives with `insert, update, delete` already
granted to `anon` and `authenticated` by a default-privileges rule. Both tables
the capability contract added assert something about the world OUTSIDE SILO —
`silo_action_external_records` says a record exists in somebody else's system
and carries its link, and `silo_action_capabilities` says what a capability is
allowed to do and who may approve it.

Nothing is exposed today: neither table has a write policy, so RLS refuses the
write. But the grant means a future policy, or a view written over either
table, would be the only thing in the way, and the money tables in this
database do not keep theirs (`affiliate_autopay_runs`,
`billing_usage_settings`). This takes the grant back, keeps `select` for
`authenticated` (the Ask SILO card reads the capability list and the recovered
link), and revokes everything from `anon`.

Two things this exposed in the tests rather than in the database:
`verify_v2_schema.sql` asserted the browser had no insert, which would have
turned the drift run red on a correctly applied migration, and the database
suite's "a browser may not claim SILO created something" check was passing for
the wrong reason — PGlite has no default-privileges machinery, so there was
never a grant for RLS to be the backstop to. The fixture now grants the two
tables the way Supabase does, before applying the revoke, and a
`keepbrowserwrites` mutation proves the revoke is what refuses.

## 20261206004500 — after an outside write, what changes in SILO

Blake, on the first live tracker issue: "Ask silo should have asked if something
to change on task in silo. Then if user said yes make the change." The create
had left the SILO task exactly as it was — the only record that the work had
moved outside was the action's external-record row, which nothing but the Ask
SILO card reads.

`silo_action_capabilities.follow_up` declares the question, the column and the
values a person may choose. It cannot name a table: the row changed is always
the one the action already acts on (`target_table` / `target_id`), so this adds
no reach the action did not have, and a new spot in SILO is a row rather than a
branch in the page. `create_tracker_issue` declares status / in_progress / done;
`send_po_email` and `file_invoice_as_payment_request` declare nothing, because
the send already moves the purchase order.

`silo_action_apply_follow_up(uuid, text)` is SECURITY INVOKER, so RLS decides
whether that row may be changed, and an RLS-refused UPDATE changes zero rows
without erroring — the row count is what the answer reports, never the attempt.
It refuses, by name: an action that is not `done`, a value the capability never
offered, a table or column the catalog does not have, a protected column
(identity, tenant, audit), and a target table carrying no `company_entity_id`.
The identifiers go through `format('%I')` after a catalog check and the value is
always bound as a parameter.

One oddity worth keeping: the note of what changed goes through
`silo_action_note_follow_up(uuid, text)`, a narrow SECURITY DEFINER
helper, because a settled action is deliberately NOT writable by the browser —
its arguments are the record of what a person approved. That helper can only
ever merge `follow_up_applied`, only on a `done` action, and only in the
caller's own active company. It is granted to every member, so it does not take
the note on trust (review, #1554): the column comes from the capability's own
declaration rather than from the caller, the value must be one that declaration
offers, the action's target row must ACTUALLY carry that value when the note is
written, and a note already there is never overwritten. A member who cannot
update the target row therefore cannot forge a record that it changed.


## 20261206043000 — Ask SILO's schema map carries the workspace, not the catalog

Blake, on a measured 90c question: "90 cents is insane." The cached workspace
block carried an index line, with every column name, for every non-hidden
relation in the catalog — 421 relations and 135,621 characters on production —
and it was written at the 1-hour cache rate the first time a workspace asked in
an hour.

Replayed over the 644 logged questions that ran SQL (6 workspaces, 7,606
relation uses): only **162 distinct relations have ever been queried**. The
eight ranked cards alone would have covered every relation a question used in
just **31%** of questions, so the index cannot simply be deleted. The cards
plus the 40 relations that same workspace had used **before** that question
covered **76%**, and 60 covered **82%** — counting prior questions only.

`silo_chat_relation_use` is that record: one row per (company, relation) with a
use count. It is read when the prompt is built and nowhere else, and it never
decides what may be QUERIED — that stays RLS's job. Three bounds matter:

- **No write policy at all, and the one write path PROVES the write** (review
  cycle 1, #1561). `silo_chat_note_relation_use(uuid, text[])` is SECURITY
  DEFINER and callable by every member, so trusting its arguments would let one
  member inflate a count and displace the relations their colleagues' questions
  are built from. Instead: the request id must name an Ask SILO row of **their
  own** in the company they are active in (`silo_chat_audit_log`, matched on
  `request_id` + `created_by`); a relation is recorded only if its name appears
  in the SQL **that request ran** (`queries_run`, stored verbatim); and each
  request counts once, claimed through `silo_chat_relation_use_requests`, so a
  real request id cannot be replayed. The company still comes from
  `active_company_id()` and never from an argument.
- **A name that is not a visible relation is dropped, not stored.** The insert
  joins `silo_chat_schema_catalog` on `is_hidden = false`, so the table cannot
  be used to park text and a hidden credential table can never be rendered into
  a prompt through it.
- **Too little history keeps the complete map** (`LEAN_INDEX_MIN_RELATIONS`, 12).
  A short index plus a model that cannot tell "absent from the list" from "does
  not exist" answers from the wrong table, and no saving is worth that. The
  partial index says so in its own header, and `find_relations` searches the
  whole catalog — by column name too — without touching the cached prefix.

The backfill in the migration reads the relation lists Ask SILO already logged
in `silo_chat_audit_log.diagnostics`, so no workspace that has been using it
starts from an empty map.

**Both tables carry an explicit `grant select ... to authenticated` and have
every write privilege revoked from `anon` and `authenticated`.** A policy is not
a privilege: silo-chat reads this with the CALLER's token through PostgREST, so
without the grant every read is permission denied, the record reads as empty,
and the complete index is sent forever while looking exactly like success.

`scripts/tests/ask-silo-schema-map-database.test.mjs` APPLIES this migration on
real PostgreSQL (PGlite), twice, the way `apply_all_post_merge.sql` re-runs a
file. It exists because review cycle 2 of #1561 found an edit that had deleted
the `silo_chat_relation_use` table while leaving the backfill that inserts into
it: every source-level test passed, and the first thing that would have noticed
was the merge. Six mutations are pinned in CI.

### `20261207041500_silo_chat_prompt_warm.sql` — keeping Ask SILO's prompt cache alive

Measured on production 2026-12-06, on two questions 42 seconds apart: the first
wrote 41,599 tokens of prompt cache at the one-hour rate and cost **~41c**; the
second read them back and cost **~7.5c**. The write is 33c of that 41c, and it
is paid again every time the hour-long entry has expired before the next
question — over the 60 days to 2026-12-06, that was **106 of Baseballism's 178
active hours**.

Anthropic's caching documentation is what makes it fixable: **a cache READ
refreshes the entry's timer at no extra cost.** So one cheap request that reads
the prefix, sent while the entry is still alive, carries it into the next hour
for ~1.7c instead of 33c. `silo-chat-prompt-warm` sends that request; this
migration decides WHEN and records WHAT HAPPENED.

- `silo_chat_prompt_warm_runs` — one row per keep-alive: the workspace, whether
  the prefix was READ (`warmed`, the cheap case) or WRITTEN (`warmed_cold`, the
  entry had already expired), `prefix_mismatch` (what we built is not what
  questions here are sending, so nothing was sent — free), `no_prefix` or
  `provider_error`. RLS with ONE select policy on `active_company_id()`, an
  explicit `grant select ... to authenticated`, and every write privilege
  revoked from `anon` and `authenticated`: nothing in the browser writes it.
- `silo_chat_prompt_warm_candidates()` — which workspaces are worth warming
  right now, and the fingerprints their own last five questions used. SECURITY
  DEFINER because it reads the audit log across companies, which no caller may
  do; granted to `service_role` alone, and it returns no question, no answer and
  no row data — only a company id, a time and hashes.
- The window is **45 to 58 minutes** after the last question or keep-alive, and
  only while that workspace asked something in the last **3 hours**. Narrow on
  purpose: fire one after the hour has passed and it pays the 33c write itself,
  on spec, for a question that may never come. A quiet workspace costs nothing;
  an active session costs about three keep-alives, ~5c.
- A workspace opts out in DATA, never in code: `entities.meta.ask_silo_prompt_warm = 'off'`.
- `silo_cron_define('silo_chat_prompt_warm', …, '*/5 * * * *', …)` is the clock,
  and **the whole invocation is budgeted at 20s against its 25s timeout**:
  candidates are warmed concurrently, each call capped at 12s, and one with less
  than 3s of budget left is recorded `deferred` for the next tick rather than
  billed for a call that would be aborted (review of #1569). **The tick is every
  five minutes for that reason**: a deferral is not a touch, so its retry has to
  land inside the same 13-minute window — at ten minutes a candidate first seen
  at 52 minutes came back at 62, past the window, and its cache expired
  (review cycle 2).

**The fingerprint is what makes this honest.** The keep-alive builds the prefix
from its own reads, so it could differ from what questions actually send — a
stale deploy of the shared tool definitions, a view that returns nothing without
a signed-in caller, a relation list that has just changed. Any of those would
write an entry no question ever reads: the keep-alive would report success, the
next question would still cost 41c, and nothing would say so. So every answered
question records `diagnostics.context.prompt_prefix_sha256`, and the keep-alive
sends nothing unless its own fingerprint is one of the last five a real question
used.

`scripts/tests/ask-silo-prompt-warm-database.test.mjs` APPLIES this migration on
real PostgreSQL (PGlite), twice, with seven mutations pinned in CI; the
byte-identity between the two paths' prefixes is asserted in
`supabase/functions/silo-chat/handler.test.mjs`, where the real answer path runs.


## 20261207060000 — a card for SILO's own records, and for any tool a workspace switched on

A card used to need a hand-written capability, which is why only two existed. A
card is now **connection + tool + arguments, with the SILO record OPTIONAL**:

- `silo_action_capabilities.record_write` declares what a card changes on
  SILO's own record — the question, the column, the words a person calls that
  record by (`names`), how they name one (`find_by`), and either a fixed list
  of values or a table of the company's own (`options_from`, filtered by the
  boolean columns the row names). `set_po_status`, `set_task_stage` and
  `set_payment_request_state` are three ROWS. Nothing in the chat or the runner
  knows what a purchase order is, and the next one is another row.
- `silo_action_record_write_options(capability)` answers what THIS workspace
  may set, from its own data. For a purchase order that is `po_status_options`
  with `ai_settable` and `is_active` true and `needs_receipt` false, so
  approve, close and cancel stay a person's. **Approving money is not a card**
  (Blake's decision, 2026-12-07); `ask-silo-actions-database.test.mjs` fails if
  any declared card ever offers an approval.
- `silo_action_apply_record_write(action_id, value)` carries out an APPROVED
  card. SECURITY INVOKER, so RLS decides. It refuses by name a value that is
  not the one the CARD was approved with, a value nobody offered, a table that
  is not the capability's, a column the catalog does not have, a protected
  identity/tenant/audit column, and a target table with no
  `company_entity_id`.
  **Both of those value checks are there because the function is callable by
  `authenticated`**: an argument is an assertion, not an instruction. Without
  the first, somebody who approved "move it to Sent to Factory" could call
  again with any other offered step and spend that approval on a different
  change (review cycle 1 on #1570).
- `silo_action_settle_record_write(action_id)` settles the card and **takes
  nothing but its id**: it reads the value off the CARD (`detail.becomes`, the
  same value the write is bound to) and the declared column of the declared
  table for that action's own row, and settles `done` only where the record
  really holds it. It is SECURITY DEFINER (a settled action is not writable
  from a browser) and granted to `authenticated`, because the apply path needs
  it — so a direct call must be able to claim nothing. Two earlier shapes each
  gave a caller a way to assert the outcome instead of reporting it: the first
  took `p_changed` (review cycle 1), and the second read the record but
  compared it with a value the CALLER chose, so `settle(id, 'Draft')` on a card
  approved to set "Sent to Factory" found the untouched Draft, matched it, and
  marked the card done with the approved change unmade (review cycle 2).
  `verify_v2_schema.sql` goes CRITICAL if either signature comes back, or if
  the one-argument version stops reading `becomes`.
- `call_connected_tool` is the capability for a card with NOTHING in SILO
  behind it. Its authority is `connection_write`, checked by
  `silo_action_may_call_connection_tool()`: the connection is this workspace's,
  enabled, and either shared or this person's own.
- `silo_action_requests_one_open_per_tool` is why that card cannot be raised
  twice. The existing one-open-per-target index is `where target_id is not
  null`, so a card with no SILO record has no uniqueness at all; this one keys
  on the company, capability, connection, tool and a digest of the arguments.

Applied with `apply_all_post_merge.sql`; checked by the
`ask silo actions: cards for records and tools` block in `verify_v2_schema.sql`,
which reads constraints and function definitions rather than rows, because a
plain table reference resolves at PLAN time and would abort the whole file on a
database between a merge and its apply.

## 20261207180000 — one list of what SILO has done, and one card for many records

Blake signed the plan off on 2026-12-07 ("follow your lead."), with the three
open questions answered as recommended: undo by anyone with the authority, the
whole history with a 30-day default filter, 25 records a card.

- **`silo_action_request_targets`** is where a card's records live: one row per
  record, with its own status, its own `was` (what the record held before SILO
  wrote) and its own `becomes`. A single-record card is a batch of one, so the
  apply loop, the settle and the one-open-per-record uniqueness are each ONE
  path. The browser may insert only `(company_entity_id, action_id,
  capability, target_table, target_id, label)` — by column grant, not only by
  policy — because `was` and `becomes` are what an undo restores and a value a
  caller could write is not a record of anything. A BEFORE INSERT guard copies
  the company and the capability off the parent, enforces the capability's own
  `target_table`, and caps a card at 25 rows.
- **`silo_action_request_targets_one_open`** is the uniqueness that stops the
  same record sitting on two open cards, now on the child rows, so a record on
  an open batch is refused from a single card and the other way round.
- **`partial`** is a settled status on both checks. `silo_action_apply_record_write`
  writes each row as the caller and keeps the ROW COUNT per row;
  `silo_action_settle_record_write` reads every record back and settles the
  card `done` when all of them hold the value, `failed` when none do, and
  `partial` in between. An RLS-refused UPDATE changes zero rows without
  erroring, which is exactly the case `partial` exists to report.
- **`silo_action_history(since, limit)`** is a FUNCTION, not a view, because
  whether a change can still be put back is a live read of the record. It runs
  INVOKER, so a record this person cannot see reports no current value and
  offers no undo. `undo_state` is one word the page can show without knowing
  what any capability is: `reversible`, `changed_since`, `outside` (it left
  SILO), `local` (nothing in SILO changed — `file_invoice_as_payment_request`
  writes a device-local draft), `nothing`.
- **`silo_action_undo(action_id)`** proposes; it writes nothing itself. It
  raises a reversing card carrying, per record, the value SILO recorded that
  record held, and that card is approved through the same per-record authority
  gate and the same RLS as any other. It skips a record somebody has moved
  since (theirs is the newer decision), refuses a card with nothing of SILO's
  to put back (`changed_since`), refuses a non-record card (`cannot_undo`) and
  refuses a second open undo of the same card (`already_undoing`). SECURITY
  DEFINER for the same reason the column grant above is narrow.
- **`silo_action_approve`** now gates EVERY record on the card: the authority
  is checked per row and a card holding one record this person may not move is
  refused, naming it. Approval is all of it or none of it.

### 20261207193000 — the two faults review cycle 1 found

**Review cycle 1 found two ways an undo could be dishonest**, both about the gap
between proposing one and running it:

- The proposal checked that the record still held what SILO wrote, and then the
  write updated **by id**. Anybody could move the record in between, and the
  undo would overwrite their newer decision — the opposite of the stated rule.
  The undo now has its own UPDATE, conditional on the column still holding the
  value SILO wrote (`... where id = $2 and %I::text = $3`, taken from the card
  being reversed, never from a caller). A record moved since matches nothing,
  changes zero rows and settles as not changed, so the per-record outcome
  reports it. `verify_v2_schema.sql` goes CRITICAL if that condition leaves the
  function; mutation `undorace` pins it.
- A card that ran **before** this migration has no target rows, so SILO never
  recorded what its record held — but history read `detail.now` as `was` and
  could report it `reversible`, and the proposal fell back to the same place.
  The write restores only from a row SILO itself wrote, so pressing that Undo
  could only answer `value_not_restorable`. Those cards are now listed with
  what their detail said and report `nothing`; the proposal refuses them.
  Mutations `legacyundo` and `legacypropose` pin both halves.

One harness fix rode with them: `undoanyvalue` stopped failing the suite the
moment the first fix reworked the guard it named, because its `replace` matched
nothing. **Every mutation of this migration is now asserted to have changed the
text**, so a stale pattern fails the suite instead of passing it.

**Review cycle 2 found the third form of the same mistake**, one layer further
down: the guarded write refuses a record that no longer holds what SILO wrote,
but `silo_action_settle_record_write` decided a row was done purely from the
record's CURRENT value. So if somebody moved the record back by hand before the
card was approved, the write matched nothing and the settle then found the right
value and marked the undo `done` — the runner said "Nothing was put back" while
the stored history said it had. **Reading the record cannot tell those apart**,
because both end in the same value. `was` can: `silo_action_record_write_begin`
writes it as the caller's write is about to happen, and the guarded write
matched only where the record then held the value the undo was reversing. An
undo row is now done only where `was` is that value — both sides server-written,
so a caller still asserts nothing. `verify_v2_schema.sql` goes CRITICAL if that
condition leaves the function; mutation `undoclaimsput` pins it.

All three fixes ship as `20261207193000_silo_action_undo_race.sql`, which REPLACES
`silo_action_apply_record_write`, `silo_action_history`, `silo_action_undo` and
`silo_action_settle_record_write` rather than editing 20261207180000, because that file was already applied. A
mutation of either file is now applied to BOTH and asserted to have moved the
text — the fifth occurrence of the later-migration-restores trap.

Applied with `apply_all_post_merge.sql`; checked by the
`ask silo actions: history and batch cards` block in `verify_v2_schema.sql`.

### 20261207203000 — the record of what a card did belongs to the server

The nightly drift check found what review did not. 20261207180000 granted the
browser exactly the six columns of `silo_action_request_targets` a proposal
fills in, and that grant was **additive and therefore did nothing**: Supabase's
default privileges on the `public` schema grant ALL on every new table to
`anon` and `authenticated`, so the table already carried table-wide INSERT,
UPDATE, DELETE and TRUNCATE for both — `was` and `becomes` among them, which
are SILO's record of what a record held and what it was moved to, and which an
undo is built from. **A grant cannot be narrowed by adding a narrower one.**

Nothing was exploitable, and the reason is worth keeping: RLS was the boundary
and it held. The only INSERT policy on the table requires
`was is null and becomes is null`, there is no UPDATE and no DELETE policy at
all, and `anon` has no policy, so it could neither read a row nor write one.
What this closes is the second line of defence — the day somebody adds an
UPDATE policy for an unrelated reason, a forged `was` becomes reachable and
nothing in the policy they write would look wrong.

`20261207203000_silo_action_targets_grants.sql` revokes everything from both
browser roles on `silo_action_request_targets` and `silo_action_requests`, then
re-grants exactly what each needs: `select` plus the six-column `insert` on the
target rows, and `select, insert, update` on the parent, which is what
20261205031000 intended (a requester may cancel their own proposed card). The
definer functions that write `was` and `becomes` run as the table owner and are
unaffected, as are the service role and the two triggers.

Two `verify_v2_schema.sql` faults found in the same run, both in the FILE and
not in the database:

- `to_regproc('public.silo_mcp_user_may_share(uuid, uuid)')` always answers
  NULL, because `to_regproc` takes a bare NAME — so that check had reported the
  function missing since the day it was written, with the function present.
  It is `to_regprocedure` now.
- `silo_action_request_targets_guard` and `silo_action_request_targets_release`
  were anon-reachable SECURITY DEFINER functions off the reviewed allowlist.
  Both are TRIGGER functions, which is the first case that allowlist's own note
  names safe: called directly they raise "can only be called as a trigger"
  before touching a row, and neither reads an argument. Both are on it now, and
  a test fails if either ever stops being a trigger function.

And one harness fault: `forgednote` was implemented in
`ask-silo-actions-database.test.mjs` and never added to its `MUTS` list, so CI
ran it, the suite threw `unknown mutation`, the loop read the non-zero exit as
"failed the suite, as it must", and **a mutation that tested nothing read as
one that worked** since #1554. It is registered and genuinely failing now, and
a new check asserts the workflow's loop and the suite's list are the same set
in both directions.

Applied with `apply_all_post_merge.sql`; checked by the same
`ask silo actions: history and batch cards` block, which is what went red.
