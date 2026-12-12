# Roadmap

Three buckets only. Check items off in PRs when done.

Last reconciled against the live database 2026-08-26. Where this file and
CLAUDE.md disagree, CLAUDE.md is the authority on how things work; this file
is the authority on what is still to do.

---

## Now (stability)

- [ ] **SEO project, phase two.** Measurement engine shipped 2026-09-14
      (`20260914120000`). **Keyword set and SERP observation schema shipped
      2026-09-26** (`20260926120000`, step 4 taken ahead of steps 2-3 because
      it is provider-free and gives Ask SILO real ground the moment a manual
      pilot lands). **DataForSEO account opened, verified and probed
      2026-09-26** (`seo-serp-probe.yml`; secrets set), and **the weekly
      writer shipped the same day** (`20260926140000`,
      `scripts/lib/seo-serp-sync-core.mjs`, `seo-serp-sync.yml` -- off until a
      company's `seo_serp_schedules` row is switched on by an approver). Next
      in order: Blake switches Baseballism on from `/v2/seo-keywords.html`
      (shipped 2026-09-26: keyword suggestions, competitor list, rankings
      table, the tracking switch with its cost), then the recommendation
      writer (Ask SILO tools); a manual-check entry form on the page is
      still open. The sequence is in `docs/ops/seo-project.md`'s
      second-phase review.
- [ ] **Period lock and bank reconciliation, in that order of decision.**
      The 2026-09-14 controls review (`docs/ops/accounting-controls-review.md`)
      executed the committed SQL and found the approval → posting → recovery
      chain holds, and that nothing anywhere relates an entry date to a closed
      period or ties a bank account to a statement. Both are bounded PRs whose
      shape is written in that file; both need Blake's policy call first (what
      the lock mirrors, what a late bank item does in a locked month).
- [x] **A materialized view behind `sales_by_product_title_daily_v`.** Done
      2026-09-07 (`20260907120000`), but the reason recorded here was stale and
      the item is closed against a corrected one. This said a 30-day product
      rollup measures ~3s; re-measured through the real view with RLS applied
      the day it was built, that read is **229ms** — `is_admin_user()` going
      SECURITY DEFINER (`20260904220000`, the day after this note was written)
      took 50x off every policy evaluation underneath it. What was actually
      slow is the UNBOUNDED read: `select max(day_date)` over the view was
      **6,890ms**, building all 700k groups and spilling 127MB to disk to
      return one date — and the `Top products by units` report runs precisely
      that as a correlated subquery on every execution. Now 1.5ms; the 30-day
      rollup 22ms. Built as the established layering (matview + `security_invoker
      = false` wrapper carrying `active_company_id()`, no grant on the matview,
      refreshed at the end of the Shopify sync), proven row-exact against the
      view it replaced and reconciled by all four tie-outs.

- [x] **`silo-chat` prompt drift: repo is ahead of prod.** Closed 2026-08-26 —
      deployed as version 56; the deployed source was diffed against `main`
      and matches. The `silo_chat_notes` stopgap row from 06:55 that day
      ("supersedes older guidance in the system prompt") is now redundant with
      the function itself and should be deleted, or it becomes the next drift.
      **Re-drifted and re-closed 2026-09-07:** prod sat on version 57
      (deployed 2026-08-26) while `1fb74a7` (2026-09-04) changed the system
      prompt's row cap from 500 to 1000 to match `chat_run_readonly_query`, so
      the model was being told a cap that was no longer true. Deployed as
      **version 58** via the `Deploy Edge Function` workflow — the deployed
      source is now byte-identical to `main`, verified by sha256
      (`b345a7ee…`, 118,463 bytes both sides), `verify_jwt` still true.
      Deploy it that way, not by transmitting the file through an API client:
      that is what truncated two deploys and took Ask SILO down on 2026-08-25,
      and the workflow exists specifically to remove the failure mode
- [x] **Launch capture discipline.** 43 of 61 launches cannot be measured
      because nobody attached products or linked a PO, and nothing in the UI
      asks. This is unrecoverable after the fact — launches overlap heavily,
      so you cannot reconstruct which one sold what. Done 2026-09-22
      (`20260922150000`): the launch form refuses to save an unlinked launch
      until the person commits to attaching products or marks them "not known
      yet", which is stored and stays visible (drawer/agenda marker and a
      MEASUREMENT filter) until the launch is linked. The existing 43 are not
      back-filled — they surface under "No products or PO" for a person to fix
      or leave
- [ ] Post-merge SQL checklist on every DB PR (`verify_v2_schema.sql`)
- [x] Sync architecture: one GitHub Action (`shopify-sync.yml`, daily 08:30 UTC)
      pulls sales + inventory + catalog + payouts straight from the Shopify
      API. The Google Sheets / Better Reports path it replaced lost its cron
      2026-07-08 and was deleted outright 2026-10-14; its history stays in
      `sales_by_day`
- [x] Align `profiles.role` with `po_builder_can_write` / `po_costing_can_write`
      (30 active profiles as of 2026-08-26, 23 of them `admin`; the enum is
      `owner/admin/executive/user`)

---

## Analysis loop (concept → PO → launch → measurement)

The spine works end to end and is proven, not theoretical: Back To School
measured at 9,819 units / $216,835 across 31 SKUs, cross-checked two ways.
What remains is coverage and one missing branch.

- [x] Concept drafted and refined in Ask SILO; refinements are revisions of one
      row (`product_concept_revisions`), never new concepts
- [x] Concept → PO plumbing in `/v2/po-builder.html` — picker, one-factory
      guard, size breakdown to lines, `po_lines.source_concept_id` stamped.
      **Built but hidden by decision** — see "Decided" below
- [x] PO → launch link persists (`launch_calendar.linked_po_id`). The picker
      previously held the PO's uuid and saved only its NAME as text, which is
      why the column was null on all 61 launches
- [x] Launch measured through attached products (`launch_product_actuals_v`,
      `launch_product_sales_v`) — 17 launches measurable today. `resolution_note`
      distinguishes "not measured" from "sold little", which caught a 43%
      understatement on its first real use
- [x] `launch_measurability_v` — per launch, can it be measured and why not
- [x] Ask SILO query timeout 10s → 30s. Phase-2 grounding queries were timing
      out and being recorded as unknowns, leaving `economics`/`forecast`/
      `provenance` empty on all 18 concepts
- [ ] **Campaign → launch mapping.** The last structural gap. Ad spend and
      launch results never meet, so "what did we spend on this drop and did it
      pull its own weight, or was it just a reason to run a sale" is
      unanswerable. A mapping table (same shape as `shopify_channel_map`) plus
      a picker
- [x] Verify phase 2 fills `economics` / `forecast` with the 30s budget —
      confirmed 2026-08-26 on the Back To School 2027 concept, which also ran
      clean on time (11 rounds, 9 queries, no forced final). Its `unknowns` no
      longer cite timeouts, which settles this item's own conditional: it is
      NOT the `shopify_orders` seq scan
- [ ] `provenance` is still empty on the one concept that reached phase 2 with
      the column available (n=1, so not yet a pattern). It is not a code
      problem — the field is in both tool schemas, and sibling arrays
      (`historical_evidence`, `risks`, `unknowns`) wrote fine in the same call.
      Watch the next phase-2 run; if it misses again, enforce it the way the
      phase-1 draft nudge is enforced (`forceNudgeTool`), not with more prompt
      text
- [ ] Concept → PO surfacing decision (currently hidden on purpose)

---

## Reporting and data grain

- [x] **Report size is visible at authoring time** (`20260907140000`). Done
      2026-09-07 after finding two dashboard tiles already over the 1000-row
      page cap — `Inventory exposure — stock and incoming by SKU` at 7,231
      rows showing 1,000, and `Logistics · Top products by units sold` at
      2,049 — neither discoverable without wrapping each query in a `count(*)`
      by hand. `row_estimate` / `row_estimate_at` on
      `silo_chat_saved_reports`, surfaced in the builder preview, the save
      dialog and the widget picker
- [ ] **Tie-outs only cover `system` reports — 21 of 96.** The other 75 have
      nothing independently checking their numbers, and that is now the
      biggest verification gap in reporting, not the caps. A `manual` report
      promoted to company visibility is read by the whole team with no second
      path to any figure it publishes. Deliberately left out of the size work:
      it is a policy change about who may write `silo_report_tieouts` (today,
      nobody client-side — the runner EXECUTEs what is stored there, so the
      table is code), not an authoring-UX change
- [ ] **Push the CLAUDE.md data traps into `silo_chat_schema_catalog`.** The
      traps that produce confidently wrong answers — summing
      `sales_by_day.total_orders` (one row per SKU, so it counted 9,995 orders
      on a day with 2,298), joining inventory to sales on product title,
      `current_date` being UTC while the business is Pacific,
      `products_master.is_active` being TRUE on all 24,056 rows — are written
      in CLAUDE.md, which only a coding agent reads. Ask SILO and any UI-driving
      agent read the CATALOG. Curating them there upgrades every future run
      instead of auditing output one report at a time

- [x] **The Marketing RPCs hardcoded `location_tag = 'online'`.** Done
      2026-09-20 (`20260920170000`, `20260920180000`), and the reason recorded
      here needed correcting twice. Seven sites across five DEPLOYED functions,
      not the handful this file implied. **The fix this file proposed would not
      have worked**: it said to swap the literal for a
      `locations.store_type = 'online'` lookup, but measured across the three
      live tenants that lookup is EMPTY for two of them -- Test Company has two
      locations, both retail and genuinely no online store, and BlockayOps has
      no `locations` rows at all. So the swap alone still returns zero rows; it
      just makes the zero principled. What was actually missing is that an
      empty scope must READ as "not configured" rather than as $0, which is now
      `wow_channel_status()` and a banner on `/v2/wow-report.html` and the
      Integrations location panel. Second correction: a first draft added a
      `location_channel_map` table on the belief that nothing maintained
      `store_type` -- true of the Shopify sync, false of the app, since the
      Integrations location mapper has always written it. That would have been
      a SECOND admin control for one fact. No new table; `store_type` stays the
      source of truth behind `silo_channel_location_tags()`. Verified with the
      before/after method this file asked for: `= any(...)` returns
      $51,226,349.47 exactly as the literal did, and both migrations assert
      their way rather than guessing.

- [ ] **Retail has no ad measurement anywhere.** Retail is $7.59M of $25.2M YTD
      (30%), a live `PMax Store Visits` campaign spent $24,069, and every
      Marketing page reads online-store revenue only. `wow_paid_media_reality()`
      computes `mer_blended` (2.20) against `mer_online` (1.23) and is the sole
      place the difference exists. Store-visit attribution is modelled, not
      measured, so the honest first step is establishing what CAN be tied to
      POS before any retail ROAS is published
- [x] Surface `wow_paid_media_reality()` — done 2026-09-07 as the **Reality
      check** card on `/v2/wow-report.html`, placed ABOVE the platform
      sections rather than below them, because a reader who meets the claimed
      numbers first has already formed the figure they carry into the next
      meeting. Shows nCAC, MER online and MER blended (the measures that
      cannot double-count) next to platform-claimed revenue and the claim
      ratio. What it surfaced immediately: **YTD 2026 the platforms claim
      $15,905,329 against $15,952,535 of actual online net sales — 99.7% of
      every online dollar.** The claim ratio is rendered as a diagnostic and
      deliberately not scored or colour-graded against a threshold; the
      "per-platform ROAS cannot be summed" caveat is unconditional because it
      is unconditionally true, and only the >= 100% case is called out, since
      that is a definable contradiction rather than a judgement
- [ ] Cost per thruplay and cost per lead exist per ad only from 2026-08-02 —
      the columns are new and Meta must be re-pulled for history. A
      `days_back=400` backfill needs the 240-minute timeout raised in #580;
      the first attempt was killed at exactly 60 and wrote nothing, because
      the ad-level fetch holds every row until one upsert at the end
- [x] Marketing Explorer (`/v2/marketing-explorer.html`) — any date range by
      day, prior-period comparison, Google + Meta drill from platform to ad,
      CSV export at every level
- [x] Marketing measure layer (`marketing_facts_daily_v`,
      `marketing_campaign_summary_v`, `marketing_daily_totals_v`,
      `meta_ad_performance_v`) — ratio metrics computed from summed components
      at the reported grain, so ROAS/CPA/CTR/CPM cannot be averaged wrong
- [x] **Product-title sales rollup.** `sales_by_product_title_daily_v`
      (20260826230000) — company × product title × type × location × day,
      `security_invoker`, in the Ask SILO schema catalog with a curated
      description. 99.09% of rows join by `(company_entity_id, sku)`; the rest
      fall back to `sales_by_day.product_name` flagged `title_source =
      'sales_fallback'` rather than being dropped. Note the behavioural half
      was already fixed separately by a `silo_chat_notes` row (2026-08-25)
      telling the model to use title grain — this removes the hand-built join,
      not a wrong answer
- [x] FB / Instagram organic. **Listed here as "tables exist, 0 rows,
      blocked on Meta" until 2026-09-07 — it had been working for weeks and
      nobody updated this file.** Measured: `facebook_page_insights_daily`
      407 rows spanning 2025-07-28 → 2026-09-07, `instagram_media_insights`
      211 posts through 2026-09-05, last synced the day this was checked. The
      token scopes and Page role that blocked it were granted at some point
      and the sync started working on its own. `/v2/wow-report.html`'s
      Instagram organic card already reads it
- [ ] TikTok Ads has never synced — in the platform list, zero rows
- [ ] Google Ads has no ad-group or ad-level detail; Meta is the only platform
      with sub-campaign depth, and only from 2026-07-08

---

## Multi-tenant (Phase 1 complete 2026-06-16; Phase 2 mostly closed)

Architecture: one Supabase project, multiple companies isolated at the DB level.
See CLAUDE.md for the full mechanism — this section tracks only what is left.

- [x] Entity registry, memberships, `active_company_id()`, `set_active_company()`,
      `*_active_*` RLS policies, `security_invoker` on all views, login company
      resolution, `withCompany()` insert helpers, per-company nav profiles
- [x] `inventory_on_hand` backfill — 3,471,109 rows, 0 unstamped (verified
      2026-08-26). Previously listed as deferred
- [x] `sales_by_day` backfill — 1,140,089 rows, 0 unstamped (verified
      2026-08-26). Previously listed as deferred, and described as blocked on a
      Google Sheets sync that no longer exists
- [ ] Materialized views (`sales_monthly_product_type_rollup_mv`,
      `sales_sku_location_rollup_mv`) cannot use `security_invoker`. The sales
      backfill that blocked this is done, so it is now actionable
- [ ] Company switcher in the sidebar (without a full logout/login)
- [ ] A new company still needs its own sync pipeline to POPULATE sales and
      inventory. That is data availability, not an isolation gap

---

## Next (v2 product)

- [x] Finish Beacon shell migration — **0 iframe wrappers left**: `baseballismwholesale` retired
      2026-11-11 (page only; the `ar_*` book stays in the database), checkwriter 2026-10-06,
      buyer/wholesale wrappers 2026-10-01
- [ ] One canonical URL per tool (`/v2/...` preferred)
- [ ] Same error/status pattern on all v2 pages
- [x] `v2/profile.html`'s `LANDING_OPTIONS` offered `/finance.html` and
      `/ops.html`; neither exists, so picking either 404'd on next login.
      Fixed 2026-09-10, and the same class of bug in `index.html`'s
      signed-in router (ops / planning / marketing / retail departments
      sent to root pages that do not exist) went with it

- [ ] **Meta one-click connect (Facebook Login for Business).** Submitted to
      Meta App Review 2026-10-08 ("Review in progress", up to ~20 days). The
      isolated test flow is live and every reporting permission verified ok
      on a real non-Baseballism business; status and next steps in
      `docs/ops/public-app-review.md` Part 2 (2.8). Waiting on Meta. Then: if
      `ads_read` is rejected, resubmit it with a clip from an ad account with
      delivery; publish the app; the activation PR (Connect Meta in
      Integrations, Part 3). Until then, pasted System User tokens stay the
      only live path. Keep the reviewer login, test connection and
      `/testing/meta-oauth.html` in place until Meta decides
- [ ] **Shopify public app** — code merged (#927), not yet configured,
      deployed or submitted (`docs/ops/public-app-review.md` Part 1)

### Built but not surfaced (audited 2026-09-10)

A ledger, not a to-do list. Each item has a documented reason for being
hidden; the point of listing them together is that the shelf is growing
faster than it is clearing, and a capability with no user is not finished.
For each: surface it, or record the decision to leave it and stop counting
it as shipped.

- [x] **Product Concepts / Concept → PO** — surfaced 2026-09-30 as Product
      Studio (Purchasing nav) with the Ready for PO gate; the old page forwards.
      The in-builder picker stays hidden and is refused server-side
- [ ] **Returns Overview** — `/v2/returns-overview.html`, out of nav until
      Redo coverage is complete; no date or criterion recorded for "complete"
- [ ] **Dashboards / Saved reports / Report builder** — in nav since
      2026-09-08 behind the `EXEC_ROLES` gate and absent from the standard
      profile; no adoption measure exists (Ask SILO has `silo_chat_health_v`,
      nothing equivalent counts dashboard views or report runs)
- [ ] **Ask SILO** — exec-only in the sidebar during soft launch, with no
      stated exit criterion for the soft launch
- [ ] **SEO project workflow** — `seo_projects` / `seo_tasks` /
      `seo_task_publications` / `seo_measurements` schema shipped
      2026-09-09; nothing writes to it and there is no page. Search Console,
      which `docs/ops/seo-project.md` calls the long pole, is still
      unconnected and needs a human OAuth consent, not more code
- [ ] **`wow_paid_media_reality()`** was in this state for eleven days
      (built 2026-08-27, surfaced 2026-09-07) — the pattern this list exists
      to catch earlier

---

## Later (platform)

- [x] **Deployment drift check** (`deployment-drift-check.yml`, 2026-09-10):
      `verify_v2_schema.sql` run against production daily and on every push
      to `main` under `supabase/`, plus every deployed edge function diffed
      against `main`. The push-triggered suites could not see either. First
      scheduled run pending — see the CLAUDE.md row for what it has to prove
- [ ] Smoke tests (auth + one read per critical page) — the remaining half of
      "is prod in the state the repo claims": the drift check covers schema
      and functions, nothing yet loads a page as a real user
- [ ] Sync health page — `sync_jobs` and `silo_chat_health_v` hold the data,
      nothing surfaces it
- [ ] Retire unused `legacy/` pages after v2 parity
- [ ] **Affiliate Studio: Stripe payouts from the customer's own Stripe**
      (parked by Blake 2026-11-10: "I wanna see this new module in action
      before payouts"). Payouts stay manual until then. Direction agreed: the
      customer's own connected Stripe pays its affiliates and reps, never
      SILO's platform balance. Candidate is Stripe Global Payouts (outbound
      payments from a connected account's Treasury financial account to a
      third party), which needs Treasury per customer and is partly preview
      API. Open: whether it works through the existing Standard connection,
      and who collects W-9s and files 1099-NEC. Schema already carries
      `affiliate_payout_accounts` and `payout_method`; every path refuses to
      record a non-manual payout as paid. Investigation:
      `docs/ops/affiliate-studio.md` ("Stripe Connect payouts").

---

## Decided — do not re-open without asking

These look like oversights and are not. Each was settled deliberately.

- **`FROM CONCEPT` stays hidden in PO Builder.** The plumbing is complete and
  one `hidden` attribute away from live. Finished plumbing is not evidence of
  intent to ship (reaffirmed 2026-08-26)
- **No period-lift estimation of launches.** Measuring a launch as window sales
  against a trailing baseline cannot work here: of 61 launches exactly ONE has
  a non-overlapping window. The metric does not merely go vague, it inverts —
  a launch following a big event scores badly because its baseline contains
  that event's surge. Overlapping launches can only be separated by which SKUs
  sold, never by time
- **Comp self-requests are allowed.** See CLAUDE.md's `comp_adjustment_requests`
  entry — the visibility is the control at this headcount
- **`/v2/returns-overview.html` stays out of the nav** until its coverage is
  complete (`/v2/product-concepts.html` became Product Studio, 2026-09-30)

---

## v2 migration snapshot (audited 2026-08-16)

33 pages on the full Beacon shell; 4 still iframe a legacy page via
`tool-shell.js`. Live per-page breakdown: [../../v2/SILO-BRAND.md](../../v2/SILO-BRAND.md).
`v2/backend.html` is the exception — it loads Tailwind and mounts no chrome.

Payroll BI retired 2026-08-17 (`payroll.html` + `v2/hidden/payroll.html`) — bad
flow. **The tables, views and the `calendar_events_v` payday branch that
deep-linked the dead `/payroll.html` came out 2026-12-12** (`20261212110000`):
payroll is not imported by hand any more, and it reaches the books from
QuickBooks.

Retired 2026-08-16: `allocation`, `aprio`, `cashflow`, `modelapps`, `recon`,
`travel`, `wpvaccounts`, plus standalone `accountspayable.html` / `ap-report.html`.

## Security — Deferred

### launch_task_templates RLS (P2)
Overly broad INSERT/UPDATE policy. Acceptable while users are admin-only, but
must be tightened before the launch module opens to non-admin users. Scope
writes to `company_entity_id = active_company_id()` and role-gate mutations.
