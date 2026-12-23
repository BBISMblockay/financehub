# `/v3/` — the dashboard runtime, and Product Studio

This README covers the **dashboard runtime**. `/v3/` also holds **Product Studio**
(`/v3/product-workflow.html`, started as a preview 2026-09-26, in the standard
menu since 2026-10-06; rules in `v3/CLAUDE.md`).
Its own `product-workflow-{model,ui}.js` and CSS use a separate version suffix;
they are not dashboard runtime assets. See
[`docs/ops/product-workflow-preview.md`](../docs/ops/product-workflow-preview.md)
for boundaries, review rules, migration and release checks.

This folder is not a rewrite of SILO and not a second app. The dashboard
runtime is one feature that needed its own directory: a **visualization runtime** that renders saved
configuration. Pages here load the v2 Beacon shell (`../v2/beacon.css`,
`nav-config.js`, `silo-chrome.js`) exactly like a v2 Pattern 1 page, and they
read `window.__SILO_CONFIG__` and talk to Supabase the same way.

## The idea in one line

A dashboard is **not stored as HTML**. It is stored as rows:

```
saved Ask SILO report  →  which of its queries  →  which visual  →  where on the grid
silo_chat_saved_reports    dashboard_widgets.query_index    .visual_type/.visual_config    .layout
```

Switching a tile from a table to a bar chart is a one-field update and a
re-render. It is not a new page, not an LLM call, and not a deploy.

## What the workbench offers, and why it is not everything

Two catalog columns curate `/v3/report-builder.html`, and **neither touches
Ask SILO** — it filters on `is_hidden`, which is a different question
("keep this out of the model's index"). Ask SILO still sees all 189 objects,
including payroll, AR and comp, because it is legitimately asked about them.

| Column | Meaning | Default |
|---|---|---|
| `reportable` | Offer it in the rail at all | **false** — an allowlist |
| `report_priority` | `1` = "Start here" | `0` — still listed, just below |

`reportable` defaults to **false** on purpose. A denylist means the next
finance table someone adds appears in the workbench on its own and nobody
notices until it is on a dashboard; an allowlist makes the failure mode "a
useful table is missing", which someone reports. 74 objects are offered:
sales, Shopify order/session/funnel detail, marketing paid and organic,
product, inventory, launches, purchasing and landed cost, returns.

`report_priority` is soft — it orders the shelf, it does not lock a cupboard.
The 20 starred sources are the ones whose own curated descriptions say to
prefer them ("the grain buying decisions are made at", "Use this rather than
raw sales_by_day"), because an analyst opening on eight interchangeable-
looking sales rollups cannot choose between them.

**Both are curation, not a boundary.** RLS is still the boundary. The SQL tab
can name any object, and someone who types `comp_adjustment_requests` gets
exactly the rows their policies allow — for most people, none.

Plumbing columns (`id`, `company_entity_id`, `row_hash`, `synced_at`, uuid
foreign keys) are hidden in the build pane behind a "show all" toggle, and
the business columns are pre-selected rather than emitting `select *` — the
point of hiding them is that the *preview* stops being full of ids.

## Three authoring surfaces, one engine

| Surface | Writes | Where |
|---|---|---|
| Ask SILO | `source = 'ask_silo'` | `/v2/silo-chat.html` — Save report |
| Report builder | `source = 'manual'` | `/v3/report-builder.html` |
| Migrations | `source = 'system'` | seeded, global |

The report builder has two tabs over one preview. **Build** picks a table or
view from `silo_chat_schema_catalog` (which already exists to feed Ask SILO
and works just as well as a picker), then columns, group-and-total, a date
window, filters, sort and limit. **SQL** is a plain editor with the same
schema browser. Both compose one `SELECT`, both run through
`chat_run_readonly_query`, and neither can save without previewing first — a
report nobody has run is how a broken tile gets shared.

**The one rule the database cannot enforce for us:** Postgres does not apply
RLS to materialized views. So the Build tab force-adds
`company_entity_id = active_company_id()` to any matview source and says so;
the SQL tab cannot force anything, so it warns instead when it sees a matview
referenced without a company predicate.

Column semantics come from the catalog's real pg types at save time, so a
hand-built report is grounded from birth rather than guessed at.

## Where a report comes from

The renderer does not know and must not care. A widget points at a row in
`silo_chat_saved_reports` — **the generic saved-report layer, despite the
name** — and that row's `source` says which authoring surface produced it:

| `source` | What it is | Scope |
|---|---|---|
| `ask_silo` | An answer pinned from chat | Company |
| `manual` | Hand-defined by a person | Company |
| `system` | A central SILO definition (Daily Sales, Open POs…) | **Global** — `company_entity_id IS NULL`, one row reused by every tenant |

A global definition is safe because its SQL runs through
`chat_run_readonly_query` under the *caller's* RLS: one definition scopes
itself per tenant. NULL company is therefore privileged, and clients are
locked out of it three independent ways — a table CHECK, an INSERT policy
requiring a non-null company and `source in ('ask_silo','manual')`, and an
UPDATE policy whose USING is false for global rows. System definitions are
writable only by service role / migrations.

The picker lists every source. Ask SILO's own saved-reports modal filters to
`source = 'ask_silo'`, because that modal means "answers you pinned", not
"every report that exists".

## Why there is no new `saved_reports` table

SILO already has one. `silo_chat_saved_reports` (migration `20260818050000`)
stores a question, the answer, and the exact SQL (`queries_run`) that produced
it, and Ask SILO's "Refresh data" button already re-runs that SQL client-side
through `chat_run_readonly_query`. A widget is just *that report + which query
+ how to draw it*. A parallel table would have forked the one artifact Ask SILO
produces and split refresh behaviour across two code paths.

`chat_run_readonly_query` is `SECURITY INVOKER`, so every widget query is
scoped by the viewer's own RLS. **A dashboard can never show someone data they
could not already query themselves.** It also caps results at 1000 rows per
page and statements at 30s — both surface in the UI rather than being
silently absorbed. A table widget past the cap offers **Load more**, which
re-runs the query with `p_offset` advanced and appends the next page; a
chart does not, since a bar/line/donut/KPI/matrix is a computed shape over
whatever page it drew, and reshaping it live under someone reading it would
move what they were looking at — see `dashboard-renderer.js`'s header.

## What a column means

The renderer has to know whether `19362` is dollars, units, or a percentage.
The first build guessed from the column name and got `total_units` wrong
(currency — "total" is a money word). Decoupling the dataset from the visual
is what makes that class of bug possible at all: once one report can be drawn
five ways, nothing in the drawing code knows what the values mean.

`field-semantics.js` resolves it from four sources, most authoritative first:

| Layer | Source | Notes |
|---|---|---|
| 1 | `visual_config.field_semantics` | Per-widget override |
| 2 | `silo_chat_saved_reports.columns_metadata` | **Belongs to the report**, so one correction fixes every widget on it |
| 3 | `silo_chat_schema_catalog` | Grounded, not guessed: Postgres already knows `units` is `integer` and `net_sales` is `numeric` |
| 4 | Value profiling + name heuristics | The old behaviour, now last |

Layer 3 does the real work today and fixes `total_units` at the root — an
integer column is a count, whatever its name says. Layer 2 is how it gets
reliable: v3 seeds it from 1+3+4 the first time a widget is built on a report,
a human corrects it in the inspector, and Ask SILO can write it at save time
later. Only *grounded* answers are seeded — writing a name guess into
`columns_metadata` would launder a guess into an authoritative record.

Semantics decide two things: how a value is printed, and which aggregation
makes sense. Sum is right for currency and counts and wrong for rates
(40%/50%/60% averages to 50%, sums to 150%), so `percent` defaults to `avg`.

**`percent` guesses its scale; `fraction` declares it** (2026-09-24). A
`percent` value of 1 or less is read as a 0–1 fraction and anything larger as
already ×100 — a guess that is wrong both ways: a 0–1 rate above 1 prints as
about 1% (Redo's automation open rate over a window measured 1.0818 and printed
"1.1%"), and a 0–100 value below 1 prints 100× too big. A report whose rates
are known to be 0–1 fractions declares `{"semantic": "fraction"}` in
`columns_metadata`; it always prints ×100 (two decimals under 1%), and every
rate rule — never summed, refused by donut and waterfall, change in percentage
points (×100) — applies to it exactly as to `percent`. It is never inferred
from a column name: only a source that knows the scale may declare it.
`v3/tests/unit/fraction-semantic.test.js` pins each rule.

## Seeded system reports

`20260828150000_seed_system_reports.sql` ships four `source = 'system'`
definitions — Daily Sales, Top Products (30d), Sales by Location (30d), Open
Purchase Orders — so a dashboard has something to build on before anyone has
saved an Ask SILO report, and so the four visuals each have a natural example.
They carry their own `columns_metadata`, so they format correctly on first
render without waiting on the schema catalog.

**The rule to keep when adding more:** every definition reads a
`security_invoker` view or an RLS-enabled base table, **never a materialized
view**. Postgres does not enforce RLS on matviews — `sales_velocity_by_sku_location_mv`,
`inventory_on_hand_current_mv` and `sales_monthly_product_type_rollup_mv` all
carry `company_entity_id` but none can filter on it by policy, so a *global*
definition querying one would return every tenant's rows to every tenant. If a
future one genuinely needs a matview for speed, it must carry an explicit
`where company_entity_id = active_company_id()`. `inventory_workboard_v` is
avoided too, for a duller reason: it already exceeds the 30s statement timeout.

Idempotent via fixed UUIDs and `on conflict (id) do nothing` — deliberately not
`do update`, since `apply_all_post_merge.sql` is re-run for rebuilds and a
do-update would discard anyone's correction. Changing a shipped definition is
its own migration.

## SILO dashboards

`20260925120000_silo_dashboards.sql` does for boards what `source = 'system'`
does for reports: **one** dashboard SILO defines, with `company_entity_id IS
NULL` and `source = 'system'`, that every company opens and reads with its
own data. It exists so a new tenant's Dashboards tab is not empty on day one.
The first is **Overview** (sales vs last year, net sales by day, channel mix,
top products, locations, stock, low stock, open POs) -- sales-first, and only
what a Shopify-only tenant has; marketing tiles are left off because without
an ad platform connected they all render empty.

One definition serves every tenant because a widget is CONFIGURATION: each
tile runs its report through `chat_run_readonly_query` under the viewer's RLS.
Every report on a SILO board must itself be a global system report
(`verify_v2_schema.sql` goes CRITICAL otherwise), or one tenant's report would
sit on every tenant's screen.

**Read-only to every client, exec/owner included.** The widget write policies
used to pass for "owns the parent board OR exec/owner", and a global board has
no owner -- so they now also require the parent board to belong to the
caller's active company. `dashboards_source_matches_scope` ties `source` to
`company_entity_id` so neither can be forged into the other. The library
lists SILO boards first with a **SILO** badge, and `dashboards_v` names SILO as
the author. The page hides Edit (even with `?edit=1`) and offers **Save a
copy** (`js/dashboard-copy.js`): a PRIVATE board the viewer owns, carrying the
widgets and filter position, opened straight into edit mode. Changing a SILO
board is a migration, like a system report. Tests:
`scripts/tests/silo-dashboards-database.test.mjs` (RLS, mutation-tested),
`tests/unit/dashboard-copy.test.js`, `tests/browser/silo-dashboard.test.js`.

## Opening a report to read

A SILO report card opens `/v3/dashboard.html?report=<id>`: the report on a
temporary, unsaved board (`js/report-preview.js`) -- the viewer's own data,
the report's own filters, a chart when `recommend()` finds a shape and the
full table under it. It has no dashboard id, so Edit, Save and saved views
stay off and nothing is written. "Add to a dashboard" hands off to the
existing `?add_report=` flow; **Advanced Builder** opens the report builder,
labelled "Advanced Builder (copy)" on a SILO report, which cannot be edited
in place. My Reports still open in the builder, since editing is their main
use.

The header is the same for every report, including one whose answer is
declared in parts: **Run**, **Export**, **Schedule**, Advanced Builder. The
multi-part branch used to skip that wiring entirely, which is why no
multi-part report could be scheduled and `?openSchedule=1` did nothing on
one; both branches now end in `finishPreview()`, which is the only place
those buttons are set up.

**A report whose queries are parts of one answer says so** in
`columns_metadata._queries` -- `[{index, title, chart}]` -- and then opens as
one titled table per query, each with its own chart unless `chart: false`
(Inventory Summary: Total, By product type, By product / SKU). Without the
declaration, `queries_run` is read as the transcript an Ask SILO answer is,
and only the last non-probe query is drawn. `declaredQueries()` drops any
entry naming no real query rather than guessing. Tables are sized to their
rows (`tableHeight()`), so a one-row total is a strip, not an empty box.
"Add to a dashboard" still adds one tile (the last query, as before); the
widget picker offers every query.

**Table cells read the report's metadata too**: a column's `label` names the
header (the flat semantic map `semanticsFor()` returns has no room for it,
so the renderer hands `labels` to `tableHtml` separately), and an image
column's `link_column` makes its thumbnail open that column's URL -- Creative
Performance's 64px Meta thumbnail opens Meta's own full-size ad preview. An
image cell with no usable URL renders a same-size "No image" placeholder, and
an image that fails to LOAD (Meta's signed thumbnail links expire days after
a sync) is swapped for the same placeholder by a capture-phase `error`
listener on the grid. A product-type total never carries a photo.

## Two ways in, one engine

`dashboards.html` is the front door for someone who has never written SQL:
a compact table per view (SILO templates, Company reports, My reports,
Archived, Dashboards, Schedules) listing the report's plain name, what it
answers, and whether it is scheduled. Opening one lands on its results.
Everything that is SQL, schema or query diagnostics lives behind the single
**Advanced Builder** entry, and Ask SILO stays beside it as a shortcut.

Nothing about this is a second kind of report. There is one
`silo_chat_saved_reports` row, one `chat_run_readonly_query`, one parameter
parser. `v3/tests/browser/reports-three-paths.test.js` is the guard: on one
report, a power user's SQL edit, a teammate scheduling it without seeing
SQL, and the query an authorized agent runs must resolve to the same text,
the same rows and the same total. If a change to the simple surface forks
the engine, that suite is what notices.

`js/report-schedule-plan.js` holds the WORDING of a schedule and nothing
else: the frequencies, the delivery times the runner can serve, the
sentence ("Every Monday at 7:00 AM Pacific Time (US & Canada), send last
week of Sales by day."), the first-send line, what the email contains, the
honest status labels and the plain-language failures. It is pure -- no
database, no DOM -- so what a person is told can be tested without a
browser. It never says "Delivered": SILO knows only that the mail provider
accepted the message. See `docs/ops/bugs.md` for the gaps that wording is
honest about (no per-recipient delivery status, two delivery times, one
supported timezone).

Delivery times are not a free choice. `report-email-sync.yml` runs the
claim loop at `5 13,14,15,18,23 * * *`, and 6:00 and 7:00 company time are
the only hours whose slot lands correctly under both PDT and PST, so those
are the only two the panel offers. Adding one means adding a cron slot
first, then a value to the `cadence_preset` CHECK
(`20261120040000_report_email_cadence_matrix.sql` is the pattern:
`<frequency>_<HHMM>`, parsed, never matched by name).

## Bump the asset version when you change these files

Every `v3` script and stylesheet is loaded with `?v=<version>`. The site is
served statically with no build step, so a browser that cached
`dashboard-builder.js` keeps running it after a deploy — and the symptom is a
half-updated page, not an error. It cost a real debugging round: an inspector
showing the previous release's single-measure dropdown while the rest of the
same page was current.

**Changing anything in `v3/js/` or `dashboard.css` means bumping the version
in all three `v3/*.html` files.** One find-and-replace. If you skip it, the
change ships and nobody sees it until they hard-refresh.

## Files

| File | Role |
|------|------|
| `dashboards.html` | List / create dashboards |
| `dashboard.html` | The canvas. `?id=<uuid>` to view, `&edit=1` to edit |
| `js/dashboard-page.js` | Everything `dashboard.html` does. `start()` runs the page; `start(host)` runs the same board inside SILO's canvas (`/v2/today.html?canvas=beacon&board=<id>`), where `v2/silo-boards.mjs` takes this page's markup and script list and starts it in place. Add a script, dialog or button to `dashboard.html` and the canvas has it too. `tileReading()` is a tile's own controls (sort, search, CSV), shared with a build's figures |
| `dashboard.css` | Tile chrome, tile editor, picker. Beacon tokens only — no new CSS variables |
| `js/metrics.js` | How a column is COMBINED and what a change in it means: ratios pooled from their parts (never averaged), rates compared in percentage points, inclusive period arithmetic. No DOM, no ECharts, pure and unit-tested |
| `js/filter-bar.js` | The dashboard's filter controls: built once and updated in place, typing held as a named pending state, date ranges paired and inclusive. Produces strings; `report-params.js` still turns them into SQL |
| `js/report-params.js` | Turns a report's declared parameters plus a dashboard's slicer values into runnable SQL. The **only** place a UI value becomes part of a query — every literal is produced by type, never concatenated. No DOM, no ECharts, pure and unit-tested |
| `js/field-semantics.js` | What a column *means* (currency / count / percent / date / category), resolved from four layers. No ECharts, no DOM |
| `js/chart-adapter.js` | The only file that talks to ECharts. Profiles rows, recommends a visual, groups/sorts/limits, builds options, renders table/KPI/**answer** HTML |
| `js/dashboard-renderer.js` | Owns the GridStack instance and draws widgets from config. Used unchanged in view **and** edit mode |
| `js/dashboard-builder.js` | Edit mode only: report picker, layouts, buffered save |
| `js/tile-editor.js` | One tile open full size: the tile itself (moved out of the board, not copied) over the rows it is drawn from, with Build / Format / Interactions, measures and Add data. Every setting a tile has is here |
| `js/added-data.js` | Columns a tile takes from another report (`visual_config.added`). **Never a join:** the other report is totalled to the shared columns in SQL and its rows are laid beside the tile's own, so each side sums alone and nothing is counted twice. Pure and unit-tested |
| `js/measure-steps.js` | A measure as a row of steps. A way to WRITE a formula and to read one back; the formula is what is saved. Pure and unit-tested |
| `js/dashboard-copy.js` | "Save a copy" of a SILO dashboard: a private board the viewer owns. Pure `buildCopy` is unit-tested |
| `js/report-library.js` | The Reports hub's rules: which tab a row belongs to, SILO boards first, card badges, search. Pure and unit-tested |
| `report-builder.html`, `js/report-builder.js`, `js/report-builder-ui.js` | The workbench: build a report from a table/view or write SQL, declare parameters, preview, save. Composition and every safety rule live in `report-builder.js`, which is pure and unit-tested; the `-ui` file only turns clicks into config |

Libraries are CDN-loaded and version-pinned: GridStack 10.3.1 (canvas
interactions) and ECharts 5.5.1 (charts).

## Tables

`dashboards` and `dashboard_widgets` (migration `20260828120000_v3_dashboards.sql`),
plus the `dashboards_v` / `dashboard_widgets_v` `security_invoker` views. RLS
follows the existing company-membership model; widget access is entirely
inherited from the parent dashboard via an `EXISTS`.

`silo_chat_saved_reports.parameters` and `dashboards.filter_state`
(`20260903100000_report_parameters.sql`) carry slicers — see below.

## Decisions worth knowing before changing this

- **`query_index` exists because `queries_run` is an array.** A saved answer
  often ran several queries; a widget draws exactly one. The picker asks which
  when there is a choice rather than silently taking the first.
- **Editing is buffered, not live.** Add / configure / remove change local
  state; one Save writes the set. Widget ids are minted client-side so that set
  goes back as a single idempotent upsert — re-saving after a failure does not
  duplicate tiles.
- **Grouping happens before sort and limit**, which is the only order that
  answers the question asked: taking the top 10 rows and then summing per
  product is a different (wrong) answer from summing per product and then
  taking the top 10. The tile's footer says when a roll-up happened, because
  grouping is otherwise invisible.
- **Geometry is read from each item's live `gridstackNode`, never from
  `grid.save()`.** `save()` omits a property matching the item's min or
  default, so a tile at `h=2` with `gs-min-h=2` came back with no `h` at all
  and reloaded at the default height — quietly breaking reload-identically
  for every KPI.
- **Below 700px the grid collapses to one column**, and `layout()` refuses to
  serialise a collapsed grid — saving from a phone would otherwise overwrite
  the real 12-column layout with the phone's, for everyone.
- **Sort / limit are applied to returned rows, not pushed into SQL.** The widget
  does not rewrite its report's query, and the UI says so. A chart tile whose
  query hit the 1000-row page cap says that too — a silently truncated chart
  is a quiet lie. A table tile offers **Load more** instead of a warning,
  since it can actually fetch the rest.
- **`recommend()` prefers bar over donut.** Few rows is not evidence of a
  composition: a top-4-products query has few rows and is a *ranking*. Donut is
  suggested only when the dimension's name says composition (channel, location,
  type, …). Bar is never actively misleading, only sometimes less expressive.
- **Currency inference checks count-words first.** `total_units` is a count, not
  dollars; `net_sales` is dollars. Formatting a unit count as currency is a
  wrong number on a dashboard, not a cosmetic slip.
- **Palette is explicit hex, not the beacon `oklch()` tokens.** ECharts/zrender
  parses colours to derive hover shades and its parser predates `oklch()`, so a
  token read off `:root` comes back null and hover states render transparent.
- **Watch the `[hidden]` trap.** Any class here that sets `display` needs an
  explicit `[hidden] { display: none }` rule — the UA rule loses to an
  author-stylesheet class of equal specificity. `beacon.css` documents the same
  trap for `.bcn-btn`; `.v3-blank` and `.v3-meta-bar` both hit it during build.

## Charts with more than one measure

`visual_config.measures` is an array of column names; `y_field` is the
single-measure form every widget built before it used, and still works
untouched — `points[].value` stays the first measure so KPI, donut and the
table path are unaffected.

Two rules make a multi-measure chart honest:

- **A measure gets its own right-hand axis** when it means something
  different from the first one, or when its typical magnitude is more than
  25× away. ROAS averages 3.3 next to $38,000 of sales; on one axis it is a
  flat line on the floor. A secondary-axis measure is drawn as a *line* even
  in a bar chart — a ratio rendered as a bar beside dollar bars invites
  reading them as comparable heights.
- **Each measure is aggregated by its own semantic**, not the widget's.
  Summing a ratio alongside summing dollars is how a ROAS column becomes 99
  instead of 3.3.

The acceptance case is one flat query — `day_date, online_net_sales,
ad_spend, roas`, one row per day — plotted as three series on two axes.

## Editing a saved report

The workbench was create-only until 2026-09-04, and that is the cause of
library rot rather than a missing convenience. A typo'd title, a column that
should be labelled, a hardcoded date that should be a parameter — none could
be corrected, so the only way to fix a report was to save a second one and
leave the first in the shared list.

`/v3/report-builder.html?id=<uuid>` opens an existing report. Entry points:
the **Edit report** link on an open tile — the tile is where you
notice a report is wrong — and the URL.

**No new policy.** `silo_chat_saved_reports_update` already said the right
thing: creator or exec/owner, same company, `WITH CHECK` pinning `source` to
`ask_silo`/`manual` (so an edit can never promote a report to a global
`system` definition) and `company_entity_id IS NOT NULL` (so a global one can
never be edited at all). The page rides that policy and does not widen it.

### Three things the page must be honest about before you type

| | |
|---|---|
| **Whether this saves or forks** | Yours, or you are exec/owner → a real edit. Someone else's, or a central `system` definition → read-only, and the primary button offers a copy. The role check in the page mirrors RLS but is UX only: `confirmSave()` also handles a refusal, because an update RLS rejects is a **success with zero rows**, not an error |
| **How many tiles it changes** | `saved_report_usage()` — see below |
| **Which of those tiles it breaks** | A column the tiles draw that this version no longer returns, named; a parameter a dashboard still supplies that this edit undeclares, named; a widget pointing past query 0 when the edit collapses a multi-query chat report to one |

None of those warnings block the save. Removing a column a tile draws is
sometimes exactly the intent — the tile is wrong, not the report — and a
builder that refuses just sends the person back to saving a duplicate.

### `saved_report_usage(report_id)`

SECURITY DEFINER, and that is the point: `dashboard_widgets` RLS scopes reads
to dashboards the *caller* can see, so counting from the browser misses
widgets on a colleague's private board — and an undercount in a blast-radius
warning reads as safety.

It is guarded to the caller's active company, written out by hand since RLS
is bypassed. A report the caller cannot see returns **no rows at all**, not a
zero row: zero would confirm the id is real. It returns counts and column
names only — never dashboard or widget titles, which are not the caller's to
see and which "3 tiles on dashboards you cannot see" already covers.

`supplied_parameters` is returned **raw**. A board's `filter_state` also
holds keys belonging to other reports on it, and only the editor knows which
keys it is about to remove, so the editor intersects.

### `builder_config`, and why it is not the truth

A guided report used to store only its generated SQL, which made the guided
builder a one-way door: the second edit of any report was a SQL edit.
`silo_chat_saved_reports.builder_config` holds `{relname, cfg}` so it reopens
guided.

Nullable, and every reader copes with null — an Ask SILO save and a
hand-written SQL report have none and never will. **Null means "edit this as
SQL", not "something is missing".**

`queries_run` remains the only thing that runs. The moment the SQL is
hand-edited away from what the guided config generates, `builder_config` is
stale scaffolding and is dropped on save — otherwise the next edit reopens
guided and regenerates a query this report does not run.

## Presentation defaults are module-wide

Everything in this section lives in `chart-adapter.js`, the one file every
tile on every dashboard renders through. **No report SQL is involved.** That
is the point: improving a default here improves every tile that already
exists, including reports nobody has opened since and anything anyone builds
tomorrow. A per-report fix would drift dashboard to dashboard.

| Default | What it does |
|---|---|
| **Column labels** | `qty_arriving_by_cutoff` → "Qty Arriving By Cutoff", `platform_roas` → "Platform ROAS", `product_type_snapshot` → "Product Type". The real column name stays on the header's `title` |
| **Date column headers** | A matrix whose date columns are all the first of a month reads `Jan 2025`, not `2025-01-01`. Any other set of dates keeps ISO, which is unambiguous |
| **Negative emphasis** | A negative `currency`, `number` or `percent` is coloured. Never a `count` — a negative count is not a loss — and never a date |
| **KPI delta** | Compares to a named column or to the previous row, with an arrow, a percentage, **and the direction in words**: colour alone is not readable for everyone, and an arrow alone does not survive being pasted into Slack |
| **Abbreviation** | `$36.4M` instead of `$36,393,571`, with the full value on hover |
| **Totals** | Off by default. On, they sum only what can be summed: a `currency`, `count` or `number` column. A **rate is left blank**, never summed and never averaged — see below |
| **Column selection** | A widget can hide columns and reorder them without touching the report's SQL. A column the query stopped returning simply drops out |
| **Value labels / stacking** | Off by default on bar and line charts. Labels suppress themselves past ~24 points, where they collide; stacking refuses across mixed semantics |

### Where an override lives, and why

| Override | Belongs to | Because |
|---|---|---|
| Column **label** | the **report** (`columns_metadata[col].label`) | `net_sales` should read the same wherever it appears. One correction fixes every widget built on it — exactly like semantics |
| **Display** choices (`abbreviate`, compare) | the **widget** (`visual_config`) | The same measure wants `$36.4M` in a narrow tile and full precision in a wide one. Two tiles can legitimately differ |

That split is the rule for anything added here: if two tiles could
reasonably disagree it is a widget setting; if they could not, it belongs to
the report and should only ever be stated once.

### The chart's visual language (2026-09-10)

Same argument as the section above, applied to how a tile *looks* rather
than to what it says: the ECharts defaults live in `chart-adapter.js` and
the tile chrome in `dashboard.css`, so one edit moves every board at once.
None of it touches report SQL, `visual_config`, or any stored widget.

What changed, and the reason in each case — these are the things that make a
chart read as a decade old, not matters of taste:

| Was | Is | Why |
|---|---|---|
| A dot on every point of a line, up to 40 | Symbols only on a series of **≤ 2 points** | A dot per point is a dotted smear at tile scale. The exception is real: one point with no symbol draws an *empty tile*, not a clean one |
| Flat 8% (light) / 14% (dark) fill under a line | A gradient fading to nothing at the axis | Written as a **plain gradient object**, never `echarts.graphic.LinearGradient` — the unit suites build every option in node, where no `echarts` global exists |
| Dashed gridlines, a drawn axis line, ticks | Solid hairline gridlines at `gridline`, no axis line, no ticks, `splitNumber: 4` | A drawn rule under every bar plus a tick per category is the single strongest "spreadsheet chart" tell. `grid` (structural) and `gridline` (the scale behind the data) are now separate colours |
| Every label in `IBM Plex Mono` | **Words in the sans, numbers in the mono** | Category names, legend entries and axis titles are words. Value axes, bar value labels and KPI figures stay mono, which is beacon's own rule and what keeps figures aligned |
| Bars 34px max, 3px corners | 30px max, 4px corners, `barCategoryGap: '34%'` | — |
| Donut with an empty hole | The **total** in the hole, abbreviated | The hole is free space where the eye already lands; empty, the reader has to add the slices up to learn what 100% is |
| KPI: number, then its caption underneath | Caption, number, change **pill**, sparkline | The old order meant reading the tile bottom-up to find out what the figure was *of*. The pill is a tint mixed from the same `--bcn-pos` / `--bcn-neg`, so each direction still has one definition |
| Tile: 4px corners, 1px hairline shadow | 10px corners, a soft two-layer shadow, hover lift | The **one** place v3 departs from beacon's density token. Put `var(--bcn-radius)` / `var(--bcn-shadow)` back to revert |
| A filled, ruled titlebar on every tile | Transparent head in view mode; the filled bar returns **in edit mode**, where it is the drag handle | It only needs to look grabbable when it is grabbable |
| A `BAR` / `TABLE` pill on every tile | Hidden in view mode | A reader can see that a bar chart is a bar chart. Hidden, not removed: `rerenderWidget()` writes the current type back into that element, and two browser suites read its text |

**Rejected, and worth not re-trying: a bottom legend on the donut.** It
centres the pie and looks better in a mock, but an ECharts scroll legend
laid out horizontally *paginates* instead of wrapping — a six-slice donut in
a normal tile came out showing three names and a `1/3` pager, which is
strictly less than the donut said before. The legend stays vertical on the
right; only the centre total was kept.

Two knock-on effects to know about if you touch this again: the icon buttons
in the head hover on `--bcn-sunken` rather than `--bcn-surface`, because a
surface-coloured hover over a now-transparent head is invisible; and every
sparkline mints its own gradient `id`, because two KPI tiles sharing one
`<linearGradient>` would let the second repaint the first.

## Totals, and the ones that are refused

`visual_config.totals` is `row` on a table, and `row` / `column` / `both` on
a matrix. It is **off by default**, because a total is a claim and most
tables are not lists of things that add up.

What it will not do matters more than what it does:

- **A rate is left blank.** Summing two conversion rates gives a number that
  does not exist, and averaging them is a different (usually wrong) number
  than the pooled rate. Neither is printed. The cell is empty and, on a
  matrix, the tile says why.
- **A truncated table says so.** When `limit` cut the rows, the footer reads
  "the total covers the rows shown" — a total under twenty of two hundred
  rows otherwise reads as the total.
- **Negatives are coloured like anywhere else**, through the same
  `signClass()` every cell uses.

A matrix grand total is the arithmetic sum of the cells. On a P&L that
double-counts by construction (Income + COGS + Gross Profit), which is
exactly why totals are opt-in rather than the default.

## Column selection

`visual_config.columns` is an ordered list of column names. It both **hides**
(anything not listed) and **reorders** (the list's own order wins). An empty
or absent list means "everything, in query order" — never "hide everything",
which would be a blank tile from a config that looks unset.

It lives on the widget, not the report, under the same rule as the rest of
the override table above: two tiles built on one report can legitimately want
different columns, and the report's job is to return the data.

A listed column the query no longer returns is dropped rather than rendered
as an empty column — a report edited to stop selecting something should not
leave a permanent blank stripe on every widget built from it.

## Pagination

`chat_run_readonly_query` caps every call at 1000 rows (raised from 500 in
`20260904320000`) and takes an optional `p_offset` (default 0). A caller that
never passes it — most of Ask SILO's tool loop, the report builder's
generated preview call before this shipped — behaves exactly as before:
page 1, up to 1000 rows, one call.

Two surfaces page past that cap, both append-only (never a fresh re-render,
which would lose scroll position mid-read):

- **Report builder preview** (`report-builder-ui.js`): a **Load next 1000
  rows** control appears under the preview table whenever the last page
  fetched came back exactly full. It re-runs the same *resolved* SQL (the
  one that already ran, not a fresh parameter substitution) at
  `p_offset = rows fetched so far`, and the newly saved report's
  `columns_metadata` is inferred from every row loaded, not just page 1.
- **Table widgets** (`dashboard-renderer.js`): the same **Load more** pattern,
  tracked per widget in a `pageState` map (`{sql, rows, hasMore, loading}`)
  kept separate from the per-page `dataCache`, because the widget's rendered
  rows are the union of every page loaded while a single cache entry is one
  page. A widget's pagination state resets to page 1 on every fresh
  `loadWidget` — a slicer change, a refresh, first load — so **Load more**
  never points at an offset left over from a different query.

**Charts do not page**, on purpose. A bar/line/donut/KPI/matrix is a computed
shape (grouped, sorted, top-N'd) over whatever rows it got; fetching more
mid-read would reshape the chart under someone looking at it, which is a
worse experience than the existing "hit the cap, aggregate in the report
itself" note those visuals keep showing instead. If a chart's source data is
genuinely larger than 1000 rows, the fix is to make the report itself
aggregate coarser (see `visual_config.measures` / group-and-total on the
Build tab), not to page the chart.

**Why 1000, and why a hard cap at all.** A page bigger than 1000 risks a
single call creeping toward the 30s statement timeout on an unfiltered
table; a cap this small existing at all is what keeps a runaway guided
report or a hand-written `select *` from ever returning a million rows to a
browser tab. Pagination does not remove the cap — it removes the
"everything past row 500/1000 is silently gone" failure mode, one bounded
page at a time.

## Section headings

A section is a `visual_type = 'section'` widget with **no report**. It takes
grid space, drags and resizes like any other tile, and needs no new table and
no special case in the save buffer — `report_id` was already nullable.

It exists because a fourteen-tile board is a wall. "Act on this" over the
first four tiles and "What already happened" over the rest is the difference
between a page that is read and a page that is scrolled past.

Two constraints in the migration are deliberate: the `visual_type` CHECK is
the only part of a visual that ever needs a migration, and
`dashboard_widgets_section_has_title` refuses an untitled section, which
would otherwise be an invisible tile that still occupies the grid.

## The Answer widget

`visual_type = 'answer'` is section's inverse: it **requires** `report_id`
(`dashboard_widgets_answer_has_report`, `20260904340000`) and renders that
report's saved `answer` text as sanitized markdown — no `query_index`, no
rows, nothing for `chart-adapter.js`'s profiling/recommendation code to do.

It exists because `queries_run` is a transcript (see "Which query of a saved
answer to draw" below), and a genuinely open-ended question — "tell me about
the business and suggest action items" — can take 20+ queries and never
reduce to one dataset. Found live 2026-09-04: a 25-query answer on the
Ownership dashboard got added as a table pointed at the transcript's last
query, which returned 0 rows — correctly, since the written answer's own
finding was "no PO in the pipeline for this SKU," but a bare 0-row table
carries none of that context. The actual deliverable was five paragraphs of
synthesis that no query, and therefore no table/chart/KPI/matrix, could show.

**Where it's offered, and where it isn't:**
- The **"+ Add widget" picker**, when a report has answer text: a
  `v3-answer-cta` button sits above the per-query list, pitched hardest
  ("analysis, not a dataset") once a report ran more than 3 queries. It
  skips query selection entirely — no Preview, no picking, just the text.
- The **open tile's visual picker**, but only when the widget's
  `report_answer` is non-empty — a manual/system report never has one
  (`answer` is chat-specific), and offering a choice that would render
  nothing is worse than not offering it.

**Switching is non-destructive.** An existing table/chart widget stuck on a
useless query can be switched to Answer from its own page — same
report, same `report_id`, just a different `visual_type` — no delete and
re-add. The reverse works too: `addAnswerWidgetFromReport()` still resolves
a real `query_index`/`query_sql` at creation time (via the same
`defaultQueryIndex()` heuristic the per-query picker uses), even though an
answer widget ignores both while it stays an answer widget — so switching
back to Table later lands on a sensible dataset instead of a blank tile.

**Rendering** is `chart-adapter.js`'s `answerHtml()`, deliberately living
next to `tableHtml`/`matrixHtml`/`kpiHtml` rather than in its own file —
this file is already "how is a widget body rendered," and markdown parsing
belongs there on that logic even though it never touches ECharts. It reuses
exactly the pipeline `v2/silo-chat.html` uses for chat bubbles and the
saved-reports detail view (`marked` + `DOMPurify`, both CDN-loaded on
`dashboard.html` only — no other v3 page needs them), including the same
`del` tokenizer patch: answers write `"~$24K"` for an approximation, and
marked's GFM strikethrough rule pairs single tildes across a sentence
without it.

## The matrix visual

Every other visual reduces a result to one dimension and one measure. A
financial statement is not that shape: a P&L is **lines down, months
across**, and rendered long it is 160 correct rows that read as nothing.
Same for sales by category by month, or units by size by location.

```
row_field   the dimension down the side
x_field     the dimension across the top
y_field     the measure in the cells
aggregate   how to combine when a (row, column) pair has several source rows
```

Two rules worth keeping:

**Row and column order come from the QUERY**, in order of first appearance,
not sorted. That is the whole reason a P&L comes out right — Income, COGS,
Gross Profit, Expenses, Net Income is a meaningful sequence that
alphabetical order destroys, and the report's own `ORDER BY` already put
them in it. Dates are the one exception; a month column reads
chronologically whatever order it arrived in.

**An absent cell is empty, never zero.** "No row for August" and "August was
zero" are different facts, and printing `0` for both is the same class of
lie as a coalesced velocity.

### One CSS trap, recorded because it cost four attempts

Beacon declares `table.bcn-table { table-layout: fixed }` — **element +
class**, which outranks a bare `.dw-matrix` rule. The matrix carries both
classes, so every one-class override silently lost and the table kept fixed
layout, which divides width equally across all columns and ignores content:
20 months got ~60px each and the row labels painted straight over January.
The fix is `table.dw-matrix`, matching the specificity. Anything overriding
a Beacon table needs the element selector too.

## Link and image cells

Two semantics that say how to DRAW a cell rather than how to measure it, so
neither is a measure and neither is offered as a dimension (grouping by URL
is meaningless):

| Semantic | Renders as |
|---|---|
| `link` | An anchor labelled `host/last-path-segment`, full URL on `title`, `target="_blank" rel="noopener noreferrer"` |
| `image` | A 44px-tall lazy-loaded thumbnail, itself linked to the full image |

**Detected from the VALUES, not the name.** A column whose every non-null
value is an `http(s)` URL is a link; a column *named* `link` might hold
anything. An image is a URL column that either looks like one (`.png`,
`.jpg`, …) or is named like one (`image`, `thumb`, `creative`, …).

**These are the only cells that put a database value into an HTML attribute**
rather than a text node, so both go through one guard: `^https?://` with no
whitespace. That rejects `javascript:`, `data:`, `vbscript:`, `file:` and
protocol-relative `//evil.com` (which silently inherits the page's scheme).
A value that fails renders as ordinary escaped text — visible, but inert.
`v3/tests/unit/link-image-cells.test.js` asserts each of those cases can
reach neither an `href` nor a `src`.

Image height is capped rather than width, because ad creatives arrive in
wildly different aspect ratios and a width cap makes a tall one enormous.

## Publishing a board publishes its reports

A **company** dashboard whose reports are **private** renders blank tiles for
everyone else — `dashboard_widgets_v` is `security_invoker`, so a report the
viewer cannot see yields a null `query_sql`. Sharing the arrangement is not
sharing the data, and a board was shared exactly once before this was true,
landing the recipient on nine empty tiles.

So saving a board as company-visible promotes its private reports too — and
says how many, because this widens who can read them. Only reports the saver
is allowed to update move (the RLS policy is creator-or-exec); someone else's
private report stays private and the message says those tiles will still be
blank for everyone but their owner.

## Calculated measures

A measure over two aggregates rather than one. ROAS is `sum(sales) /
sum(spend)` and no column anywhere holds it; without this, an analyst who
wants a rate has to leave for the SQL tab, which is the moment the guided
builder stops being self-serve.

| Calculation | SQL | Produces |
|---|---|---|
| A ÷ B | `round((sum(a) / nullif(sum(b), 0))::numeric, 4)` | `number` |
| A as % of B | `round((sum(a) / nullif(sum(b), 0) * 100)::numeric, 2)` | `percent` |
| A − B | `(sum(a) - sum(b))` | inherits A's meaning |

Two rules that are load-bearing:

**Every division goes through `nullif(x, 0)`.** A zero denominator is
ordinary in real data — a platform with clicks and no spend, a day with no
orders — and it has to produce an empty cell, not a failed query that takes
the whole tile down.

**The calculation declares its own semantic.** This is where the four-layer
typing would otherwise fall through: a calculated column exists in no
catalog, so the grounded layer that stops `total_units` printing as currency
has nothing to say about it, and name heuristics get
`net_sales_pct_of_total` wrong — "sales" reads as money, so 12.4% would
print as $12.40. `metadataForMeasures()` stamps it at save time and it
overlays `metadataFromCatalog()`.

Half a calculation is **dropped**, never emitted as its left half. A measure
showing `sum(sales)` where someone asked for `sales / spend` looks like it
works and is wrong, which is the worst of the three outcomes.

## Which query of a saved answer to draw

An Ask SILO answer's `queries_run` is a **transcript, not a dataset list**.
The first entry is very often `select column_name from information_schema…`
— the model orienting itself before it can write the real query. A widget
defaulting to index 0 then renders a list of column names, and it looks like
a working tile because it has rows and headers.

That is not hypothetical: "Open payment requests by vendor" shipped onto a
dashboard twice showing exactly that, with the real query at index 1.

So `defaultQueryIndex()` picks the **last non-probe** query — in a tool loop
the closing query is the answer and the earlier ones are the model working
up to it — and the picker badges probes as "schema lookup — not an answer".
Dimmed, not hidden: they stay previewable, and hiding one would make the
numbering lie about the transcript.

## Parameters and slicers

A report declares what it needs; the dashboard supplies it; the runner
substitutes before executing.

```
report.parameters      [{ key, type, label, default, options? }]
dashboard.filter_state { "grain": "week", "report_date": "today" }
report SQL             select * from wow_kpi_compare({{report_date}}, {{grain}})
```

Matching is **by key across reports**, which is the whole point: nine reports
that each declare `report_date` get one control in the header, not nine.
Changing it re-runs only the widgets whose SQL actually reads that key.

**Substitution is typed, never string interpolation.**
`chat_run_readonly_query` is SECURITY INVOKER, so nothing pushed through a
parameter can read another company's rows — RLS still decides that. But it
could rewrite the report into a question nobody asked, and "the blast radius
is small" is a bad reason to build an injection point. A value never reaches
the SQL as text; it is converted to a literal by type:

| Type | Becomes | Rejected if |
|---|---|---|
| `number` | digits, via `Number()` + `isFinite` | not a number — a string that isn't one cannot survive the conversion |
| `date` | `date 'YYYY-MM-DD'` | not a real calendar date, or a relative token outside the small set below |
| `enum` | a quoted string | not `===` one of the **declared** options. Compared, not sanitised |
| `text` | a quoted string, quotes doubled | it carries a control character or a semicolon |

A `{{token}}` the report does not declare is an **error**, never a
passthrough and never left in place: the declaration is the allowlist. The
report builder blocks saving on one; the tile says so rather than running.

Relative date values are deliberately few — `today`, `today-Nd`,
`month_start`, `month_end`, `year_start`, `year_end`, or a literal date.
(`month_end` is computed as day 0 of the next month, which handles February
and leap years without a table of month lengths.) A date slicer stores the
**token**, not the date it resolves to today: storing the resolved date would
freeze a "last 28 days" board on the day it was saved. The concrete date is
shown under the control so nobody has to work it out.

Why literals and not bind parameters, which would be stronger in general:
`chat_run_readonly_query` takes one `text` argument and `EXECUTE`s it,
because it exists to run SQL nobody wrote in advance. Given that shape, the
honest design is to make the set of things a parameter can become small and
typed, and an undeclared token fatal.

**Who a change belongs to.** Slicers are present in view mode — changing the
date range is the ordinary way to read a dashboard, not an edit. A viewer's
change applies to their session and nobody else's; only an editor's **Save**
writes `filter_state` back as the dashboard's saved position.

The Week over Week dashboard is the worked example: nine reports sharing
`{{grain}}` (day/week/month/ytd) and `{{report_date}}`. Its `report_date` is
wrapped in `least(..., complete_through)` so the slicer can only move the
window *backward* from the last complete day — the useful direction, and it
keeps the property the board was built with: never report a partial day.
Its column aliases were renamed off the grain at the same time (`this_week` →
`current_period`, `wow_pct` → `change_pct`), because at day grain a column
headed "this_week" showing one day is a wrong label, not a cosmetic slip.

## Getting a report onto a dashboard

Two doors, both landing in the same place:

1. **From Ask SILO** — the save dialog offers "Add to a dashboard" (existing
   ones you can edit, or a new one). Saving hands off to
   `/v3/dashboard.html?id=…&edit=1&add_report=…`, and the dashboard page adds
   the widget, recommends a visual and saves. The report is written *before*
   the hand-off, so a failure past that point degrades to "saved, not added"
   and never loses work.
2. **From the dashboard** — "+ Add widget" opens the picker over every saved
   report, whatever its source.

The hand-off is a redirect rather than v2 building the widget itself, on
purpose: the dashboard page owns profiling and recommendation, and it should
stay the only place that does. A v2 page importing `/v3/` code would invert
the dependency and leave two recommendation paths to keep in step.
`add_report` is stripped from the URL on arrival, so a refresh cannot add the
same report twice.

## How big is a report?

`chat_run_readonly_query` returns 1000 rows per page. Every surface that
renders a report already says so — a table tile offers `Load next 1000 rows`
and counts what is loaded, a chart tile that hits the cap says to aggregate in
the report instead. What none of them did was tell the **author**, while they
were still authoring, before the report became a tile on somebody's board.

The builder now measures it. `silo_chat_saved_reports.row_estimate` /
`row_estimate_at` store the count, the preview leads with the true total
("2,500 rows · showing 1,000"), and the picker shows a red pill over the cap.

Three rules worth keeping if this is touched:

- **The count runs only when the preview came back full.** A page shorter than
  the cap IS the whole result — counting it again is a second query to learn
  what was just counted.
- **A failed or absent count stays NULL, all the way to the column.** Writing
  the page size instead would record 1,000 for a 7,231-row report, which is
  the class of confident wrong number the column exists to catch. Null means
  *unmeasured*, never *small*, and every reader has to render it that way.
- **Nothing blocks a large save.** An export-shaped report is a legitimate
  thing to build, and a builder that refuses one sends the author straight to
  a duplicate — the behaviour the saved-report editor exists to stop. The size
  is stated; the decision stays with the person.

Not a bigger cap, on purpose: a tile wanting 7,231 SKU-grain rows is asking a
question a dashboard cannot answer, and raising the cap hides that instead of
acting on it.

## The metric layer

`js/metrics.js` answers the two questions that were previously answered
inline in four places each, and that both have a wrong answer which looks
right: **how is this column combined**, and **what does a change in it
mean**. `field-semantics.js` says what a column *is*; this is the layer
above it.

### A ratio is aggregated from its parts, never from itself

The single most common wrong number on a dashboard is a rolled-up rate.
Conversion of 2% over 100 sessions and 10% over 10,000 sessions is not 6%;
it is 9.9%. Averaging is wrong and summing is not even a quantity.

So a ratio is aggregated only when its **numerator and denominator are both
in the same result** — sum both, then divide — and otherwise the aggregate
is *refused*, with a note naming the two columns that would make it
possible. `RATIOS` maps the rate columns SILO actually produces onto their
parts. It is a lookup, not a heuristic: a `conversion_rate` in a result
carrying neither sessions nor orders cannot be pooled, and inventing a
denominator would be worse than an empty cell.

**Two things decide whether that protection applies, and getting either
wrong was a real bug (fixed 2026-09-08):**

*A ratio is a ratio however it is asked for.* The requested aggregate used
to be honoured before ratio-ness was even considered, so an explicit `avg`
skipped the whole branch. That is not a hypothetical setting:
`defaultAggregate('percent')` returns `avg`, so the inspector's Aggregation
dropdown SHOWS avg on every rate, and touching anything else in that panel
writes it to `visual_config` — from which point the tile silently stopped
pooling and a conversion rate read 6% where the pooled answer is 9.92%.
Ratio-ness is now decided first. `first`/`last`/`min`/`max`/`count` are
still honoured, because they *select* a row's value rather than combining
several into a new ratio; only `sum` and `avg` are overridden, and the
result says so in `overrode`.

*A ratio is a ratio whatever its unit.* Ratio-ness was read off the
`percent` semantic alone, so AOV (dollars) and ROAS/MER (plain numbers)
never reached it and took the summable path — AOV of $10 and $100 summed to
**$110** where the pooled answer is $200 ÷ 11 = $18.18, and ROAS of 2 and 8
summed to **10** where it is 5. `isRatio(field, semantic)` now asks the
`RATIOS` lookup *or* the semantic. A non-percentage ratio with no parts is
refused for the same reason a rate is: $110 of AOV is not a quantity.

### Where a chart differs, and why

`chart-adapter.js`'s `shape()` pools through the same function when it
groups rows — otherwise a bar chart of ROAS by platform would sum 2 and 8
into 10 while the KPI beside it pools them into 5, which is two numbers on
one board that cannot both be right.

It parts company in exactly one case. When the parts are **not** in the
result, a KPI refuses: one headline figure has nowhere to put a caveat, so
a blank and a reason is the honest output. A chart falls back to the
unweighted mean and **says so in its footer** (`shaped.ratioNote`), because
blanking forty bars destroys far more than the mis-weighting costs. Neither
ever sums.

Measured on real data while this shipped — Baseballism, 1–6 Sep 2026, all
stores, Total Sales, `sku ilike '%mlb%'`:

| | |
|---|---|
| MLB sales | $55,463.51 |
| All sales | $637,832.00 |
| **Pooled share** | **8.70%** |
| Average of the six daily shares | 11.74% |

Three percentage points, because 1 Sep is a third of the window's sales at
a below-average share and an average weights it the same as 6 Sep. That
case is `v3/tests/unit/metrics.test.js`'s fixture — kept as a *validation
example*, not as an MLB feature.

### A rate changes in percentage POINTS

4% to 5% is +1pp. Calling it +25% is a true statement about a different
quantity, and it is the one people quote when they want the bigger number.
`change()` returns both; the KPI prints points first and the relative change
in brackets. A zero prior prints the absolute move rather than an infinity.

### Total Sales is not Net Sales

They differ by discounts, returns and (per report) shipping and tax, and
they sit side by side in SILO's own rollups. On the window above the gap is
$75,714 — 11.9%. A tile labelled just "Sales" hides that at exactly the
moment two tiles are being compared, so both are named in full, from
`LABELS`, everywhere.

### Comparisons are refused rather than manufactured

`canCompare()` says no to a previous-row comparison over one row, and to a
previous-period comparison with no date range to be previous *to*.
`priorPeriod()` is the same length immediately before; `priorYear()` is the
same calendar dates, so 29 Feb snaps back to the 28th rather than becoming
1 March. Both return their window so the UI can print it — a comparison
whose dates the reader cannot see is one they cannot check.

## The filter bar

`js/filter-bar.js`. One control per parameter key, driving every tile that
declares it.

This was ~90 lines inside `dashboard.html` that rebuilt the whole bar's
`innerHTML` on every apply, and that is what made a **text** filter
unusable: a `<select>` commits the moment you pick, but a text input commits
on `change` — blur or Enter — so a value that had been typed and not
committed sat in the DOM looking applied, changed no results, and was then
wiped by the next re-render when some other control fired. Three symptoms,
one cause: the control's visible state and the applied state were different
things with nothing keeping them together.

The rules now:

1. **A field is built once and updated in place.** A repaint never replaces
   a control someone is typing into, and never discards a value that has not
   been applied.
2. **Typing is a pending state with a name.** The field is marked, a chip
   says "not applied yet", and it commits on Enter, on blur, or after a
   short pause. Save flushes anything pending before writing `filter_state`.
3. **Every applied value is a chip**, with relative dates resolved — a token
   in a control reads as an instruction, the chip says what it means today.
4. **A tile no filter reaches says so on its own face** (`not filtered`,
   naming the parameter it ignores). Saying it once in the header and never
   on the tile is how a reader concludes a stale number is a filtered one.

Guarded on **pending**, never on focus: an uncommitted value must survive a
repaint, and a committed one must always be shown. Guarding on focus is what
left Reset displaying the value it had just reset away from.

### Date ranges

Two date declarations that are two ends of one window — `start_date` +
`end_date`, `sales_from` + `sales_to` — become **one** control with presets.
A lone `end_date` stays its own control: half a window nobody can set is
worse than two controls.

Every preset is **inclusive of both ends** and says so. "Last 7 days"
meaning 6 days plus today is the single most common off-by-one in a
hand-built dashboard, and the unit suite asserts the day count of each
preset rather than trusting its name. A custom range with the ends the wrong
way round is swapped, not run — an empty result by construction is nobody's
intent.

Presets store **tokens**, never resolved dates, for the reason the slicers
section already gives: storing the date freezes a rolling window on its save
day.

## Saved filter views

`dashboard_filter_views` (`20260908130000`). A dashboard already stores
*one* filter position — `dashboards.filter_state`, the board's shared
starting point, written only by an editor's Save. That is right for "what
everyone sees when they open this" and wrong for how a board is actually
read: the same nine tiles, looked at as last week / this month / one store,
by six people who each keep going back to their own cut.

Before this the only way to keep a cut was to duplicate the *dashboard*,
which duplicates its widgets, which duplicates nothing useful. A view is the
values and nothing else.

**Creator-only by RLS, on purpose.** A saved cut is a working habit, not a
publication, and a shared list of everyone's cuts is noise on every board
within a month. Widening it later is an additive policy change; narrowing it
afterwards would not be.

The page **feature-detects the table** and hides the control on a `42P01`,
so the page and the migration can ship in either order.

## Clicking a value

Two things can happen, and the widget's own config decides which.

**Cross-filter** (`visual_config.cross_filter`) applies the clicked value as
a dashboard filter, which re-runs every other tile that reads the same
parameter. It goes through the **parameter system**, never by hiding
already-fetched rows: each tile has its own query and its own grain, and
filtering one client-side while another keeps its total would put two
numbers on one screen that cannot both be right. Only parameters some report
on the board declares are offered — filtering on anything else would change
nothing. Clicking the selected value again clears it, and the source tile
carries a visible selection chip.

**Drill-through** (`visual_config.drill_to`) navigates to another dashboard
carrying `f.<key>=<value>` for the clicked value **and for every filter
currently applied here** — the destination has to show the same window, or
the drill lands on a number that cannot be reconciled with the one just
clicked. Only dashboards the user can already open are listed; hiding an
unavailable destination is a courtesy, and the destination's own RLS is
still the authorization.

## The widget editor

Four tabs, in the order the questions are actually asked:

| Tab | |
|---|---|
| **Data** | which report, which query, which columns, how they roll up |
| **Visual** | which chart, and how it is drawn |
| **Format** | what the numbers look like and what stands out |
| **Interactions** | what a click does, and which filters reach this tile |

It was one scroll of nineteen controls where sort order sat below the column
checkboxes and above the semantic picker. Four *fixed* tabs rather than
per-visual sections that appear and vanish: splitting a panel only helps if
the split is predictable.

**The tile is the preview.** Every control writes config and re-renders the
widget immediately, so the live preview is the real tile at its real size on
the real data — not a thumbnail that can disagree with it. The tile is ringed
and scrolled into view when the panel opens.

**A visual that cannot draw this result is offered disabled, with the
reason.** `validateVisual()` gates the picker, not only the draw: listing
Heatmap for a one-dimension query produces a tile that says "needs two
dimensions", which is a worse answer than not offering it — by then the
person has committed the tile.

**A KPI never guesses its measure.** `kpiField()` falls back to the first
numeric column in exactly one case: when there *is* only one, where "first
numeric" and "the only measure" are the same statement. With a choice to
make it renders a prompt naming the candidates. The card's title is never
evidence — that is the one place a wrong guess is invisible, and it is how a
card headed "Total sales" came to print MLB sales.

## Canvas

- **Duplicate** copies a widget's config deeply. A shared config object would
  make editing one silently change the other.
- **Full screen** *moves* the tile's body into the overlay and moves it back,
  so a chart keeps its instance and a table keeps its scroll position and
  every page it has loaded.
- **Collapsible sections** detach the tiles a heading introduces, so the
  board actually gets shorter rather than leaving a hole, and expanding
  restores the geometry captured before the first collapse — GridStack
  compacts on removal, and re-adding alone would leave that compaction in
  place. View mode only: entering edit mode expands everything first, so no
  collapsed state can reach `layout()` and be saved.
- **Size constraints are per visual** (`SIZE` in `dashboard-renderer.js`) and
  follow the visual *type*, not the type a tile was created with. They are
  not aesthetics: a donut in a 2×2 box is a ring of unreadable labels and a
  matrix that narrow paints its row labels over the first data column.
- **Density** is compact/comfortable, a per-reader `localStorage`
  preference. It changes the row height and the gutter and **no geometry at
  all**, so a board saved in one density reloads identically in the other.

Two GridStack traps, both recorded because they cost real debugging:

- `grid.update(el, {minW, minH})` treats an omitted `w`/`h` as *unset*, not
  as "leave it alone". Applying constraints alone wiped every tile's size,
  and `layout()` then read null and fell through to the 6×4 default.
- The single-column collapse runs at **init, before any widget exists**, so
  `columnChanged()` returns early with no nodes and `columnOpts.layout` never
  applies. Each tile is then simply *added* at its 12-column `y`, and every
  collision pushes the tile already there downward — inverting each row. A
  section, two KPIs and a chart came out section, chart, KPI-2, KPI-1.
  `stackForNarrowScreen()` places them explicitly in reading order after they
  are added; that is safe precisely because `layout()` refuses to serialise
  a collapsed grid.

## Tables

Search, click-to-sort headers (`aria-sort`, and a real `<button>` so the
sort is keyboard-reachable), a sticky header, and a focusable
`role="region"` scroller so a wide table's rightmost columns can be reached
without a mouse.

**Search and sort are reader state**, held in the runtime rather than in
`visual_config`: looking at a table must not make a dashboard dirty or
become everyone's saved position. They reset when a fresh query loads, so a
search typed against last week's rows cannot hide rows the new filter
legitimately returned.

`tableRows()` is the single decision about *which rows*, and both the table
and the CSV are built from it — two code paths deciding that is how an
export quietly disagrees with the table above it. A capped or filtered
export names its scope **in the file**, on a leading `#` line, because that
is the copy that leaves the building. Values export raw, not formatted: a
spreadsheet needs `241033.55`, and the comment line carries the context the
formatted string was trying to.

Totals go through `SiloMetrics.aggregate`, so a rate is pooled where the
result carries its parts and left blank where it does not — never summed,
never averaged — and the footer names the columns it refused and why.

Conditional formatting (`visual_config.rules`) is a deliberately small
vocabulary of three tones: a table where six colours mean six things has no
highlights at all. A rule naming a column the query no longer returns is
skipped, not an error, under the same rule as `columns`.

## Three more visuals

`combo`, `heatmap` and `waterfall` (`20260908140000` widens the
`visual_type` CHECK — the only part of a visual that ever needs a
migration). Stacked bars and the KPI sparkline arrive in the same release
with no database change at all, because both live in `visual_config`.

- **Combo** is bars plus a named reference line. It is not "a bar chart with
  an option": `visual_config.line_measures` names which measure is the line,
  which is what an author needs when two measures sit on a *similar* scale
  (sales and target, spend and budget) and nothing about the numbers says
  which is the reference.
- **Heatmap** shares the matrix's `(row, column, cell)` shape and keeps both
  of its rules for the same reasons: order comes from the query (dates
  excepted), and an absent pair is drawn as a **gap**, never as the ramp's
  zero. Rows are inverted so it reads top-down like the matrix — ECharts puts
  category index 0 at the bottom, and without that the two visuals disagree
  about the same data. The ramp is single-hue for a one-sign measure and
  diverging around zero when the values cross it.
- **Waterfall** forces the query's own row order: a bridge sorted by size is
  not a bridge, the sequence is the explanation. A step whose label reads
  like a total is drawn from zero rather than stacked, because drawing it as
  another delta double-counts the whole chart. Rates are refused outright — a
  bridge adds its steps up.

## Bubble, treemap and range

`20261222193500` widens the CHECK again. All three go through
`SiloChart.shapeFor()`, which settles the config first (`drawConfig`: unnamed
fields are filled in, settings left by another visual are dropped) and then
shapes it, so pooling a ratio works exactly as it does for a bar.

- **Bubble**: `x_field` is one bubble each; `bubble_x`, `bubble_y`,
  `bubble_size` (`''` means all the same size). Area carries the size, not
  width. `area` (`label`, `x_min`, `x_max`, `y_min`, `y_max`) shades a region.
- **Treemap**: `x_field` boxes sized by `y_field`, inside `group_field` when
  there is one. The group is any other dimension the report returns. Zero and
  below have no area, so they are left out and the footer counts them; past the
  limit the rest become an Other box in their own group. Rates are refused.
- **Range**: `range_from` to `range_to`, and `range_mid` for the typical mark.
  `range_mode` is `gap` (default), `change` (adds the % change, or points for a
  rate) or `range`. Both ends must measure the same thing.

Options on existing visuals, all in `visual_config`: `target_field` and
`target_flag` on a single-measure bar; `bar_columns` and `bar_scale` on a
table; `split` on a line or bar (`measures`, each panel on its own scale, or a
dimension, all panels on one scale); table rules `lt_col` / `gt_col`.

## Measures

A measure is a formula saved beside a report's other column facts:
`columns_metadata[key] = { semantic, label, formula, source: 'measure' }`. Its
typed inputs are ordinary number `parameters` of the report, so they appear in
the filter bar. A person who cannot edit the report gets the measure on that
tile alone (`visual_config.local_measures`, `local_parameters`).

`js/formula.js` is the grammar: parsed and walked, never evaluated as code.
`SiloMetrics.withMeasures()` adds each measure to the rows as a column and
carries the definitions with them, so `SiloMetrics.aggregate()` works the
formula out over a group's rows. **Nothing may roll a measure up any other
way**: adding its row values is the bug this design exists to prevent.

| Write | Means |
|---|---|
| `net_sales / units` | each column rolled up, then divided |
| `sum(net_sales, channel = "Online")` | only the matching rows; also `average min max count` |
| `[Gross margin] / net_sales` | another measure, by key or name |
| `net_sales / total(net_sales)` | `total` reads every row, whatever the grouping |
| `typical_units * {{weeks}} / {{sell_through}}%` | typed inputs; `%` divides by 100 |
| `if(units > 0, a, b)` | also `round abs min max roundup rounddown` |

A missing value or a division by zero stays blank. A donut, treemap or
waterfall accepts a measure only when its parts add up, which is read from the
formula. Measures are worked out in the browser over the rows a tile has
loaded, so a report's emailed file and the connector do not carry them.

## Layouts

`dashboard-layouts.js` is pure geometry: Lead, Grid and Story re-place a
board's tiles on the same 12 columns, inside their own sections. The result is
stamped as `visual_config.arranged` on every tile (`lead`, `grid`, `story`, or
`custom` once a tile is dragged or resized).

That stamp also decides how a board is READ. An unstamped board is re-flowed by
the `#grid:not(.is-arranged)` rules in `dashboard.css` (halves and full rows);
a stamped one keeps GridStack's own positions.

## Reports discovery

The six existing sales pages are also searchable cards in **SILO Reports**
for grandfathered workspaces: Sales Performance Overview, Daily Sales Trend,
Top Sellers, Product Type Performance, Product Search and Sales Report.
Their URLs and reporting behavior are unchanged; their sidebar entries are
replaced by the shared Reports entry, which is available to everyone who
previously saw Sales. These are navigation links from
`SiloNav.SALES_REPORT_PAGES`, not saved-query definitions or widget sources.
They remain available if saved reports fail to load. Standard workspaces
retain their exec-only Dashboards navigation and dashboard-only library.

`/v3/dashboards.html` is the **Reports library** (2026-09-22): one sidebar row
labelled Reports (plus the exec-gated Report builder), and three tabs over
what RLS already lets the viewer read:

| Tab | Rows | Contextual action |
|---|---|---|
| SILO Reports (default) | `source = 'system' AND company_entity_id IS NULL` | open → builder, which offers a copy |
| My Reports | every other readable report — company-shared ones by colleagues included; **not** an ownership filter | New report |
| Dashboards | every readable dashboard | New dashboard |

Ask SILO is the secondary action on all three. The tab is in `?tab=`
(`replaceState`, so reload and Back from a report return to it without tab
clicks becoming history entries); `?tab=reports` from the old combined list
lands on My Reports. Search is scoped to the active tab and cleared on a tab
change. A card shows the title and the FIRST SENTENCE of the stored
description — a prefix, never a rewrite, so it cannot drop a caveat into a
different claim — and the full definition sits behind Details. SILO cards carry
no badges; custom reports and boards keep Only me / Company. The rules live in
`js/report-library.js` (unit-tested); a standard-profile workspace sees
Dashboards only.

`report-catalog.js` files a report by its TITLE first: the 2026-09-22 short
titles dropped the `Logistics ·` / `Ownership ·` context the text rules leaned
on, and six reports misfiled until it did.

The dashboard's **Add insight** picker does not dump the whole report library
into one grid. It opens on six deliberately selected Overview definitions,
then groups the full catalog under Sales, Marketing, Inventory, Purchasing and
Saved. Search crosses every tab. This is presentation-only curation:
`report-catalog.js` changes no report row, SQL, metric, visibility or RLS
policy, and an unrecognised future system definition falls into Saved rather
than disappearing. Inventory and purchasing definitions remain separate so a
later logistics reconciliation can change their underlying reports without
changing dashboard discovery again.

Specialised operational pages stay where they are. Accounting Export, PO
Builder and Planning Scenarios are workflows that contain numbers, not
reports, and folding them into a generic canvas would cost their specialised
behaviour for a tidier menu.

## Deliberately not built yet

Named here so nobody reads their absence as an oversight:

- **Per-widget parameter overrides.** Slicers are dashboard-level only: one
  value per key, applied to every widget declaring it. A tile quietly on a
  different date range than the header claims makes "what am I looking at"
  unanswerable, which defeats the point. Adding overrides later means a new
  column on `dashboard_widgets`, not reinterpreting `filter_state`.
- **Scheduled email / export** and **dashboard duplication**. (Cross-widget
  interaction, listed here until 2026-09-08, now exists -- see "Clicking a
  value" above.)
- **Per-report drill-through TARGETS.** `drill_to` names a dashboard; it
  cannot yet open a report on its own, or a filtered detail view that is not
  already a board.
- **AI-authored widget config.** The natural next step — Ask SILO already
  returns `queries_run`, and `visual_config` is a small JSON object, so
  "chart that by units instead" is a field edit, not generated code. The
  deterministic `recommend()` in `chart-adapter.js` is the placeholder for it.

## Testing

### Report reading mode (2026-09-11)

`Report view` reflows existing widget bodies into a document layout, with a
three-column KPI band and full-width detail. `view=report` preserves that
reading choice in a link. Edit mode takes precedence and restores the
canvas; neither mode changes saved geometry or SQL. `Print / PDF` uses the
same layout and keeps applied-filter, missing-data and pagination notes.
It prints loaded rows, not an implicit fetch of the rest of a report.

A table widget can opt into `visual_config.table_layout = 'summary'`, with
an optional `summary_heading` column. It reads the same live rows selected
by `tableRows`, displays full text and uses the same columns/CSV/pagination.
This differs from an Answer widget: saved answer wording is static and is
labelled as such in report mode. KPI `compare_label` is a wording override,
not a new comparison calculation.

See [preflight and authoring steps](../docs/ops/dashboard-report-presentation.md).

```bash
node v3/tests/run.js --unit      # needs nothing installed
node v3/tests/run.js             # everything
```

Twenty-five suites in `v3/tests/` — see its [README](tests/README.md).
`.github/workflows/v3-tests.yml` runs them on any push or PR touching `v3/`,
with no secrets, because nothing there talks to a real database.

Fourteen unit suites cover the pure modules. Eleven browser suites drive the real
pages in Chromium against a stubbed Supabase — **the pages are served
unmodified from the repo**, so the real `dashboard.html` runs the real
`dashboard-renderer.js` and only the outside world is faked. The browser
harness also vendors `marked`/`dompurify` locally (`v3/tests/node_modules`,
routed over the same CDN URLs the pages request) for the same reason
`echarts`/`gridstack` already were — a sandboxed CI runner has no real
internet egress, so a genuine CDN fetch just hangs or fails, and the answer
widget's markdown rendering needs both libraries to test anything beyond its
plain-text fallback.

Two things worth preserving if you change how any of this is tested:

**`report-params.js` stays under test whatever else moves.** It is the one
file that turns a value from a control into part of a query, and its suite
includes the injection attempt each type must refuse — `1 or 1=1` into a
number, a quote-break into text, an undeclared option into an enum, a
`{{token}}` nobody declared.

**Assert on what reached the RPC, not on pixels.** The fake Supabase records
every call in `window.__FAKE_DB__.rpcCalls`, and the strongest assertions read
that array: the resolved SQL carried the expected literal, an invalid value
produced *zero* calls. A tile can look right and be running the wrong query —
which is exactly how two widgets shipped rendering an `information_schema`
lookup.

### Company-calendar report dates

A date declaration can opt into `date_basis: "company"`. Relative defaults
(`today-Nd`, month/year boundaries) then become allowlisted SQL expressions
using `public.silo_business_today()`, evaluated when the report runs. Exact
YYYY-MM-DD overrides stay literal dates. Existing declarations retain their
browser-calendar behavior. Mixed calendars sharing a key surface a conflict.
The filter bar keeps company dates as separate From/Through controls so its
browser-local range presets cannot freeze or misstate them. Copying/editing a
report preserves this declaration. The UI labels these as “Company calendar”.

Shared sales/marketing templates default through yesterday and retain their
existing IDs and aliases. `weeks_of_cover` still includes incoming stock;
`weeks_on_hand` is the additional current-stock measure. Cover and attribution
ratios refuse additive totals. Missing ratio components prevent pooling.
Assets for this change use `20260920c`.
