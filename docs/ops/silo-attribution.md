# Silo Attribution v1

## Overview tab: the journey as a picture (2026-12-07, additive)

**Table fitting (2026-12-07, Blake: "content tables need better fitting like the mockup had",
"centering the title copy and limiting words there"):** the handoff grid shows the busiest
`MATRIX_CAP` (10) channels and folds the rest into one row and one column called `Other
channels` -- `foldMatrix()` in the map module, which loses no order: both totals and every cell
still add up. The grid is `table-layout:fixed` with a declared `<colgroup>` (168px for the name,
66px a number) and a table minimum that fits them, because with auto layout the name column was
squeezed to 90px on a phone and every channel read "Or…". A row name truncates with an ellipsis
inside its cell; as a bare `display:flex` cell with `white-space:nowrap` it sized its own column
and printed over the first number. Column headers wrap rather than clip. Card titles are short,
centred, and carry no explainer sentence; the one line kept is the count of orders with a full
visit history, which is data about the workspace's own data.

**Folded down the same day, on Blake's reading of it:** *"keep top, fold it in tho"*, *"remove:
How long before the order each channel is seen"*, *"promote [which] channel hands off to higher
up"*. So the flow is a `<details>` that opens SHUT at the top of the tab, the handoff matrix is
the first thing you can read, and the time-to-order LANES CARD is gone. The lane arithmetic
stays in `journeyMap()` because the two callouts -- quickest and slowest channel to close -- are
computed from it, and those were the part Blake asked for in the first place.

Blake: *"now we need a visual representation of overall customer journey, give
ideas, different than our last visual"*, then *"this would be additive for visual
not replace anything on page yet"*. Four ideas were mocked up
(https://claude.ai/artifact/MXzQYaQYyVy9sJJ9AJDRho) and all four shipped as a new
**Overview** tab, first in the row, ahead of Channels / Journeys / Orders.

Nothing moved. The other three tabs are byte-for-byte what they were; Overview is
a fifth view of data the page had already decoded.

| Block | What it answers |
|-------|-----------------|
| Four callouts | First visit to order, last visit to order, quickest and slowest channel to close |
| **Journey flow** | Which channel starts an order and which one closes it, as ribbons. "All journeys" / "Handoffs only" — handoffs only drops the same-channel bands, which is where the handoffs become visible |
| **Time to order** | One lane per channel, quickest to slowest, each order placed in the bucket where that channel was LAST seen before the order, with its median |
| **Handoff matrix** | The same orders as a grid: started down the side, closed across the top, shaded down each column. A cell opens those orders |
| **Channels involved** | Orders grouped by how many distinct channels took part, with sales and average order |

`v2/silo-attribution-journey-map.js` is the arithmetic (pure, no DOM, no query) and
`v2/silo-attribution-journey-map-ui.js` draws it. Both read `analysis.journeys`
from `analyzeJourneys()` — the same observed journeys the Journeys tab ranks — so
**the Overview tab costs no extra query and cannot disagree with the tab below it.**
Ineligible journeys are left out of all five blocks, and the flow card says how many
of how many orders have a full visit history.

Three rules this tab is built on, each pinned by a mutation in
`.github/workflows/attribution-tests.yml`:

- **A lane is one entry per channel per order, timed from that channel LAST being
  seen.** Counting every visit lets one chatty channel set its own median; timing
  from the first visit makes every returning channel look slow.
- **A channel under 1% of the report's eligible journeys (floor 5) is never named
  the quickest or slowest.** It still has a lane; it does not get to be a headline.
- **A node is never drawn below 12px.** A channel beside one hundreds of times its
  size is otherwise a hairline whose label sits on its neighbour's.

A channel's colour is an FNV-1a hash of its NAME -- the hue from one hash, one of
three shades from another. Never its position in the report's channel list, which
is a different list for a different date range, so the same channel changed colour
between two reloads. Never a company or channel name written in the code either.

The flow is laid out in REAL PIXELS, not in a `viewBox` stretched to the card:
`flowLayout` is given the width the card measures, the SVG carries that `width` and
an explicit `height` capped at 560px, and gaps and node heights are tightened
proportionally when the channels will not otherwise fit. A redraw is debounced and
only fires when the window's width actually moves by more than 24px. Stretching a
fixed box to the card inflated every node, label and ribbon on a wide monitor.

Scaling it the OTHER way is the same fault: the layout has a 560px floor (two
label gutters and the ribbons do not fit in less), so on a phone the card is
narrower than the drawing and a `max-width` would shrink the 13px nodes and 12px
labels. `#flowbox` scrolls sideways instead and the drawing keeps its own size.

The flow's nodes are `.attr-mapnode`. `.attr-node` is the journey dialog's round
44px step marker, and a CSS `width`/`height` beats an SVG element's own `width`
attribute -- sharing the name drew every 13px node at 44px.

## Streamlined to three tabs (2026-12-07)

Blake: *"its so big and hard to read and follow along still. need to streamline
what that page is seeing and doing"*. The page had twelve top-level blocks, six
tables and four levels of nested disclosure, and the same channel numbers were on
screen in THREE tables while paths were drawn twice in two designs.

One purpose: **which channels are making money, and what path customers take to
buy.** Order: title with the tie-out pill; one filter bar (store, dates, credit
window); KPI band (net sales, marketing spend, return on spend, orders); three
tabs, one table each.

- **Channels** — the strongest finding as one line, a Last click / Shared toggle,
  and ONE channel table (channel, spend, sales, return, share of sales, started,
  helped, closed). A collapsed sales-by-day chart at the foot, closed by default.
  Clicking a channel opens Orders filtered to it.
- **Journeys** — the multi-channel share, the journey-evidence count, and one
  ranked list of observed paths. A row opens that path's orders.
- **Orders** — the order table, filterable by channel and role (anywhere /
  credited / started). A row opens that order's journey.

Removed, not hidden: the journey spotlight card, the "how your channels work
together" card and its three prose findings, the last-click-vs-shared bar card,
the "more journey patterns" card, the Platform details table, and the whole "How
this works" section including the half-life / Start-Middle-End model lab. Four
things inside it were facts about the user's own data, and those moved rather
than went:

| Was inside "How this works" | Now |
|---|---|
| Daily check against Shopify | Behind the tie-out pill beside the title (the two always-zero difference columns are gone) |
| Journey evidence / exclusions | One line on Journeys, naming the biggest gap |
| Where spend comes from | The `title` on each spend cell; a gap shows as a pill and under the Spend KPI |
| Credit window select | The filter bar, with store and dates |

Page copy is plain language: last click / shared, started / helped / closed.

- **Headline** divides by all orders with sales activity; orders with no
  identified channel (Unattributed / Pending) count as not multi-channel.
- **Roles are distinct per order** (Started / Helped / Closed in the UI): started =
  earliest identified non-direct touch in the window; closed = last click; helped
  = a channel seen between them. A one-channel journey is both started and closed.
  The Platform details table keeps the published "assisted", which includes the
  introducer.
- **Shared credit** is the existing equal-share comparison (eligible journeys
  only; excluded orders keep last-click credit), so it adds up to net sales.
- **Spend**: `marketing_kpis_daily` (meta_ads, google_ads, tiktok_ads) and
  `redo_marketing_daily` (EMAIL, SMS sending cost), read in the browser under
  their active-company SELECT policies and the page's company re-check. Spend is
  company-wide; sales are for the selected store. Ad spend has no stored currency
  and is shown only for a USD store; Redo rows in another currency are excluded.
- **Coverage** comes from successful `sync_jobs` windows (`result.window`; job
  types `meta_ads_kpis`, `google_ads_kpis`, `tiktok_ads_kpis`, `redo_marketing`).
  A day with no rows is $0 only inside a completed window. Complete = windows
  cover every day of the period. Partial = some days covered; a known subtotal is
  shown. Unknown = connected (a connection, any run, or rows) but no window
  covers the period. Unverified = more than one connection, since windows are
  company-level, OR the viewer cannot see the connection list: both connection
  tables are admin-only under RLS and an RLS-empty list proves nothing, so the
  list is read only after `is_admin_user()` confirms an admin, and otherwise
  (non-admin or a failed check) every tracked source is unverified and no return
  is shown. Not tracked = no connection, run or rows; it does not block the
  total. A later row never proves an earlier period was synced.
- **Return** = credited net sales / spend, for last-click and shared credit,
  shown only when the spend behind it is complete. An incomplete total reads
  "$X known" with no return. Observed, not incremental lift.
- A spend or journey load failure leaves the rest of the page working and says
  what is unavailable.
- The Draft review task path was removed with this change.

Not yet: campaign-level spend vs credited campaigns, period-over-period change.

## Overview, observed rollups and model sensitivity

The existing page opens on Overview; Journeys retains order search and evidence
drilldown. Revenue charts, controls and model comparisons are disclosures. The
overview uses unique orders from the reconciled day ledger, including older
orders with refunds. It never counts a refund day as another journey.

Timed rollups require ready, fully paginated captured visits, valid chronology,
matching evidence timestamps and reproducible published introduction/assist/close
labels. Missing, pending, unknown-source, stale and historically unmappable
evidence is disclosed, not inferred. Consecutive channel repeats collapse; later
returns remain separate. Timing uses the first touch of each channel run. Median
elapsed-to-purchase and each step median have their own sample count; medians
need not add. Role counts overlap and do not add revenue. These are orders with
sales activity, not a purchase-date acquisition cohort or proof of incrementality.

Comparisons never modify stored `silo-last-non-direct-v1.1` allocations:

- Equal-share gives each distinct eligible non-direct channel one equal weight.
- Time-decay uses each channel's latest eligible visit and
  `2^(-days before purchase / halfLifeDays)`, default seven-day half-life,
  configurable 1–60. The selected lookback is the horizon. Repeats do not increase
  a channel's weight simply by volume.
- Role weights default 40/20/40 for first touch, intermediate distinct channels,
  and last touch. Intermediate channels divide the assist weight; a channel can
  hold several roles. Absent assists are omitted and remaining weights normalize.
  Single-touch journeys get 100%. If all available roles have zero weight (e.g.
  assist-only settings on two touches), distinct channels share equally. Negative,
  nonfinite and all-zero settings are rejected.
- Excluded orders retain baseline credit in every model. Net and total cents
  allocate separately per unique order via largest remainder, lexical channel
  tie-breaks, with negative amounts mirroring positive allocations. Aggregation
  remains in the report's single currency and store timezone.

The review-task suggestions this section originally described were removed on
2026-10-12 (see above); findings now open their supporting orders.

No migration, edge deployment, secret or scheduler change is required for this
add-on. Existing attribution ingestion prerequisites remain. A draft PR does not
make the feature live. The approved concept image could not be downloaded (HTTP
403); exact image matching is unverified. Preview screenshots use synthetic data.

## Coverage scheduler (draft; disabled pending acceptance)

Apply `20261007031733_attribution_coverage.sql` after the original migrations;
verify the general schema. No edge deploy or OAuth changes. The new workflow
runs daily at12:25UTC only if `ATTRIBUTION_COVERAGE_ENABLED=true`; leave unset
during the original pilot. `ATTRIBUTION_COVERAGE_COMPANIES` requires company
UUIDs for a pilot, or explicit `*` after reviewed all-eligible acceptance.
New active/sync-enabled connections in that scope enroll automatically each run.
Existing sync_enabled/is_active opt-outs are respected; optional comma-separated
`ATTRIBUTION_EXCLUDED_CONNECTIONS` stops only attribution for those connections.
Missing read_orders/read_reports grants produce logged scope skips, not enrollment.

Initial history freezes the preceding `ATTRIBUTION_INITIAL_DAYS` complete
store-local days (default31, allowed1–31), NOT lifetime history. The manual
workflow remains available for separately approved older dates. Without
read_all_orders, attempts stay within59 completed local days; an enrollment
floor outside that retention reports permission_limited. Historical reversals
may still have unavailable journeys. No additional permissions are requested.

Each run attempts up to3 missing historical days plus7 recent refresh days per
store. Published atomic snapshots are success checkpoints. The frozen floor
retains outage gaps; a persistent history cursor rotates past failures so later
gaps can progress before a failed day is retried. Current-day successful refresh
snapshots skip repeat work. Stores run least-recently-attempted first, sequentially.
A270-minute admission deadline stops new work within the330-minute job timeout;
an in-flight day can exceed that deadline. Workflow concurrency serializes the
manual/pilot/coverage paths. Direct concurrent CLI calls are unsupported. Legacy
scheduled runs skip while coverage is enabled. API load is up to10 existing day
collections/store/run (paginated ShopifyQL plus per-order journeys,9999-row/day
cap unchanged); production capacity is not yet measured.

Deep history fills itself in. Once `history_day` exists on the checkpoint row
(migration `20261113060000_attribution_history_cursor.sql`), each run also walks
BACKWARDS from the day before the frozen start_day, `ATTRIBUTION_HISTORY_BUDGET`
days per store per run (default20, allowed1-60), down to a floor of
`ATTRIBUTION_HISTORY_DAYS` before today (default730, allowed0-1095; 0 switches the
walk off). The floor never passes the day the shop itself was created, which is read
best-effort from Shopify. Only stores granting read_all_orders walk at all; the rest
log `history_scope_missing` once a run, since their deep history is not readable.
Backwards keeps the covered history contiguous: a short night makes it shorter,
never holed. Already-published days are stepped over without spending budget, so an
earlier manual backfill is never republished. The cursor advances past every day it
attempts, success or failure, so one unreadable old day costs one attempt instead of
wedging the walk, and a deep-history failure is recorded (`history_failed`) without
failing the workflow that keeps every store current. The run takes TWO passes: every
store's gaps and trailing refresh first, then deep history across the stores that
have any, sharing out what time the first pass left. That ordering is what keeps
history from starving a current refresh -- `runDay` carries no deadline and one large
historical day can run for half an hour, so a per-store time slice alone could still
return past the admission deadline and leave a later store unvisited. Within the
second pass each store gets an equal share of the time remaining, so a store at the
end of the list still deepens. Days are collected
and reconciled through exactly the same penny-checked publish as every other day, and
are allocated against TODAY's catalog and launch windows, as any backfill is.

The service-only shopify_attribution_coverage row records frozen start_day,
next_day, last_attempt_at, last_status, last_failed_day/at and attempted/succeeded/
failed counts. Upstream error bodies are never stored. Snapshot rows identify
completed dates; workflow receipts include daily reconciliation counts. Failures
continue other stores but fail the workflow. Success describes bounded work,
not an empty backlog; paused identifies interrupted work. Scope skips stay in
workflow output. Before enabling, verify grants/RLS, restart recovery, calendar
boundaries, disconnect, failure isolation and measured pilot API load. Wider
customer rollout requires separate acceptance. Disabling the flag preserves
snapshots, mappings, catalogs and user edits.

Checkpoint-read errors skip the affected store and fail the workflow while other
stores continue. Eligibility, company, store domain and current order-history
permission are checked again immediately before publication. A disconnect during
collection therefore prevents that day from publishing. Preparation failures before
the first enrollment have only a redacted workflow receipt, not a durable attempt
timestamp; many slow failing new stores can consume the admission deadline before
healthy stores run. Pilot capacity and this enrollment fairness limit require
acceptance before widening scope. Existing snapshots older than the trailing-seven
refresh window are not continually re-extracted for later journey changes.

## Preflight and release contract

New path: manual/scheduled attribution workflow → dedicated Node worker →
ShopifyQL order/day sales and independent daily controls → order journeys →
atomic day publication. Existing sales/inventory syncs and their three edge
copies are not modified. Browser reads only published snapshots under tenant RLS.

Live verification: ShopifyQL order_id/day worked for all 30 September days;
all 16,835 Order nodes and paginated journeys were available. Existing order and
connection policies and unique constraints were inspected from pg_catalog.
No existing policies are changed. Historical availability remains store/scope
dependent; null journeys and pending journeys never imply Direct.

Capacity gate: the shared ShopifyQL client rejects results at its 1,000-row
ceiling. Attribution uses stable ORDER BY order_id / LIMIT 500 OFFSET pages,
then validates combined identities and independent daily totals. It supports
at most 9,999 order/day rows per day. Dry-run every requested day before rollout;
a capped, overlapping or incomplete page cannot publish and blocks acceptance.
Shopify's documented LIMIT/OFFSET syntax is used without changing the shared
parser. Verify the high-volume launch day in the production dry-run before
enablement: the September 1 pilot includes 2,549 order/day rows.
An inaccessible historical Order node is explicit unavailable evidence: its
reversal still reconciles and remains Unattributed unless a previously stored
complete journey exists. It does not prevent later days from being processed.

Tests defined before implementation: capped/null analytics fail closed;
duplicate/missing order IDs reject; cents and reversals conserve revenue;
moment pagination exhausts cursors; pending journeys retry; failed publication
does not replace an existing day; stale concurrent runs cannot overwrite newer
snapshots; authenticated users read only their active company and cannot write;
anon cannot read; client roles cannot execute publication. Window tests cover
7/14/30/60-day boundaries, Meta→Redo→Direct, first-touch/assists, unknown visits,
internal referrers and tenant-specific storefront domains.

## Rollout

Three stacked PRs: evidence/ledger, model, Beacon report and journey flow.
Apply migrations in that order after review. Run schema verification. Set
`ATTRIBUTION_CONNECTION_ID` to one connection, leave `ATTRIBUTION_SYNC_ENABLED`
unset until the pilot is accepted. Manual dispatch requires explicit dates and
connection; `commit=false` is read-only. Date range is inclusive, max 31 days
per run. Resume with the first unfinished day from the workflow log.

Start September 1–30 for the main store. Compare daily controls and the pilot,
review Meta→Redo examples, another month and a launch period before enabling
the scheduled trailing-day refresh. Rerunning a day replaces its complete
ledger atomically (including removed rows); prior snapshots survive failures.
Pending evidence is retained and retried on rerun. Historical refunds on older
orders are included because discovery starts from sales activity, not creation.

Do not execute a live backfill, apply migrations or enable the scheduler as
part of opening these PRs. The current local pilot is not a production import.

## Interpretation

Revenue is credited once to the latest identifiable non-direct touch within
the selected window. Introducing and assisting channels are context, not extra
revenue. A 60-day window is not a claim of 60-day tracking completeness. Commerce
channels are distinct from ad credit. Raw landing fields are first-touch
evidence; they cannot override a later observed visit. Missing evidence stays
Unattributed. This is observed attribution, not incrementality or causality.

## Discount codes (2026-10-26)

The journey fetch also records the discount codes applied to each order, taken
from the `order()` query it already issues, so no extra request and no extra
scope. They land in the evidence as `order.discountCodes` and surface on
`silo_attribution_ledger_v` as `discount_codes` (the whole array) and
`discount_code` (the first code, for grouping).

Three states, kept apart on purpose: an array of codes; an empty array, meaning
the order was collected and used no code; and NULL, meaning the evidence predates
this change and nobody looked. Do not coalesce NULL to empty. Codes are captured
going FORWARD only -- stored evidence is not backfilled, and day-grain code sales
for earlier periods live in `shopify_discount_codes_daily`, which is a ShopifyQL
gross-sales measure and will not tie to the ledger's net/total cents.

An order can carry several codes, so exploding `discount_codes` across rows
multiplies that order's revenue: group on `discount_code`, or aggregate money over
distinct `order_id`. And a code is what the customer typed, not where they came
from -- an affiliate code proxies for that partner, a sitewide code attaches to
every channel. No code-means-channel rule is encoded anywhere; it would have to be
an explicit, maintained list.

## Apply and verify

Apply the two `*_silo_attribution_evidence.sql` and
`*_silo_attribution_report.sql` migrations explicitly, in that order, then
`20261026180000_attribution_discount_codes.sql`. The large
repository-wide rebuild/verifier files are unchanged; this feature's schema
checks live in `supabase/verify_attribution_schema.sql`. Run both that verifier
and the existing general verifier after apply. Snapshot allocation objects are
persisted for all four windows with `model_version`; a rule change requires a
version bump and bounded reprocessing. Campaign matching reads only same-company
catalogs. Assists can overlap and must never be summed into credited revenue.
