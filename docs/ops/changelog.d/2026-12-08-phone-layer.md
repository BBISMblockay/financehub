## 2026-12-08 — Beacon — A phone layer: bottom tab bar, tables as list rows, and a stated desktop-only gate

**What was wrong.** Beacon had no responsive layer at all: `v2/beacon.css`
(40.7 KB) contains zero media queries, and every phone behaviour lived in
`v2/v2-mobile.css` — 11.6 KB, two breakpoints (900 and 480) — plus whatever
each page invented, at 13+ distinct widths (760px used 28 times, 900px 21,
700px 19). 57 of 89 v2 pages carry no `@media` of their own. The result on a
phone: a nine-column table scrolled sideways with its numbers off screen,
reaching Ask SILO took three presses through the drawer, and the pages that
genuinely need a keyboard (PO Builder, Landed Cost, Planning Scenarios) drew a
full workspace nobody could use rather than saying so.

**What it now does.** Three shared pieces, all of them inert above 760px, so
nothing on a desktop changes:

1. **A bottom tab bar** on every Pattern-1 page — Home / Ask / Reports / Menu.
   It is built FROM the rendered sidebar: a slot appears only when the sidebar
   itself renders that link, so profile, role, department and `grantTable`
   gating applies once rather than in a second copy, and a workspace without
   Ask SILO gets three slots instead of a dead one. It repaints with every nav
   repaint (department, grants, company switch). Menu opens the existing
   drawer; there is no second navigation. Approve joins the bar when
   `/v2/approve.html` exists.
2. **`table[data-mobile="rows"]`** reads as list rows instead of a sideways
   scroll. Each cell carries its own column name, written onto it from the
   table's own `<thead>` by `silo-chrome.js` and re-written when the page
   repaints its rows (one document-level MutationObserver), so a page needs no
   markup rewrite — one attribute on the table. The row's heading is the first
   cell the page actually SHOWS, marked by the labeller, not `:first-child`:
   `tasks.html` hides its "Order" column, which would otherwise have taken the
   heading treatment and pushed a label onto the title. A spanning header
   names no single column, so its cells get no label rather than the wrong one.
3. **`SiloChrome.desktopOnly()`** — a page that needs a computer says so in one
   line and offers the one action that still works. The workspace is hidden by
   ATTRIBUTE (`data-silo-desktop-hidden`, acted on by CSS under 760px only), so
   widening the window or rotating a tablet brings the page straight back, and
   nothing leaves the DOM or the menu.

**Files touched.** `v2/v2-mobile.css` (new phone-layer section, additive),
`v2/silo-chrome.js` (tab bar, row labeller, `desktopOnly`, two new exports),
`v2/po-builder.html`, `v2/po-costing.html`, `v2/planning-scenarios.html`,
`v2/planning-scenarios-v2.html` (one `desktopOnly` call each),
`v2/nav-config.js` (`phoneTab` on three rows, and `PHONE_TABS`), `v2/po-report.html` (the products and lines tables adopt the
transform), `v2/tasks.html` (one table adopts it; the Order cell is always rendered),
`v2/tests/browser/mobile-phone-layer.test.js` (new).

**What was measured.** 33 assertions at 390x780 and 1280x900: the bar's slots,
order, current page, 44px touch targets and position at the window's bottom;
that Menu opens the one drawer; that no slot points anywhere the sidebar does
not, and that a standard member without Ask SILO access gets no Ask slot; that
the adopted table lays out as blocks with its header row hidden, each shown
cell rendering its column name before its value, and `scrollWidth` no longer
exceeding `clientWidth`; that a row added after load is labelled too; that the
gate hides the workspace by attribute while the page title stays, and that the
same DOM at 1280px draws the workspace, no gate card and no tab bar. Eleven mutations
(`PHONE_MUTATION=notabbar|tabbarungated|nolabels|norowhead|nowatch|gateremoves|
labelunaligned|gatehidesstatus|gatekeepsactions|tablestaystable|tabbarondesktop`)
each fail at least one assertion. Locally green beside it: tasks (3 suites), po- (6), nav (4),
beacon-row-squeeze, accounting-dialogs, planning-scenarios-ux.

**Review cycles.** Cycle 1 found nine things, six of them real, all fixed in
the same PR:

1. **Every phone label on `tasks.html` was the previous column's name.** Its
   default "All tasks" view omits the Order `<td>` its own `<thead>` still
   declares, so a row had 10 cells against 11 headers and positional labelling
   shifted every value one column — "Attached to" read as **Title**, the status
   control as **Notes**. The labeller now refuses to label a row whose column
   count does not match the head (the identity cell is still marked, so the row
   keeps its heading), and the suite asserts label-by-label in the "My tasks"
   view, where the two agree.
2. **The gate hid the page's only way to report what happened.** `.bcn-status`
   was swept, while `po-builder.html`'s `boot()` still follows `?fromConcept=`
   and creates a PO with its lines — so a phone could have created a PO and
   seen neither the success nor the error. `.bcn-status` is now exempt.
3. **The kept header still carried live write controls.** PO Builder's header
   holds "Apply prior FOB", which rewrites the unit cost of every matching line
   with no confirmation. `.bcn-header-actions` inside a kept header is now
   swept; the title stays.
4. **PO Report's shipments and bookings tables are no longer adopted.** Their
   cells hold date inputs, selects and multi-line blocks, which the row
   transform squeezes side by side at 390px. Products and lines keep it.
5. **A block the page appends later is swept too**, for as long as the card is
   up: `refreshSuiteStrips()` replaces the purchasing / projections tab strip
   on the company-role reconciliation, and the replacement carried no
   attribute, so the strip drew itself above the gate card on a deep link.
6. **The 760/761 band is covered** — `min-width: 760.02px`, so fractional
   widths from zoom cannot land between the two queries and draw the gate card
   and the full workspace together.
7. **The tab destinations moved into `v2/nav-config.js`** as `phoneTab` on the
   row, per CLAUDE.md's rule that nav lives in one file. A row's href changed
   there (as the projections rows' were on 2026-11-28) now moves its tab with
   it instead of silently dropping it.
8. **Planning Scenarios is gated on the page the menu actually opens** —
   `planning-scenarios-v2.html`; the predecessor keeps its gate, and both
   actions point at `projections-v2.html`, the page the nav serves.

Not changed: the new suite is discovered by `v2/tests/run.js --browser`, which
enumerates the directory, so it runs in all five CI browser shards; its
`PHONE_MUTATION` cases are run by hand, as every suite's but Affiliate
Studio's are.

Cycle 2 found seven more, two of them worse than what they replaced:

1. **The adopted PO Report tables kept their own width floor.** `po-report.css`
   sets `min-width: 850px` on products and `1400px` on lines, which a
   block-level table still obeys — so with `td` as a flex row, the label sat at
   x≈0 and the value at x≈1390, every number off screen behind a sideways
   scroll. Worse than the table before the PR. The phone layer now forces
   `min-width: 0 !important` (the floors come from a page stylesheet loaded
   before this file) and hides the scroller's horizontal overflow.
2. **Cycle 1's alignment guard left Tasks with nameless rows.** Refusing to
   label an unaligned row was right, but the default view is the unaligned one,
   so a phone row became an unlabelled stack. `tasks.html` now always renders
   the Order cell, hidden off My tasks exactly as its header cell already is,
   so both views agree with their own `<thead>` and the identity line is the
   task title in both.
3. **The title was still clipped.** `tasks.html` carries
   `max-width:240px;overflow:hidden;text-overflow:ellipsis` INLINE on the title
   cell, and an inline style beats any stylesheet — so the row's own heading was
   cut at 240px on a 390px screen. The phone layer overrides white-space,
   max-width, overflow and text-overflow with `!important`.
4. **Labelling now happens only on a phone.** It was running on every repaint
   at every width, and `po-report`'s search re-renders both tbodies on every
   keystroke over an unlimited line fetch — thousands of `setAttribute` plus a
   forced style recalc per row, on desktop, where no label is ever drawn. Gated
   on `matchMedia('(max-width: 760px)')`, with the identity column resolved once
   per table instead of once per row, and a `change` listener so crossing the
   breakpoint labels what is already on screen.
5. **No numeric band between the queries.** Both pieces are now `display: none`
   by default and switched on inside the phone query, with
   `@media not all and (max-width: 760px)` keeping the suppression explicit —
   so there is no width at which an unstyled bar, or the gate card over a live
   workspace, can render.
6. **The bar owns the bottom of the viewport.** It is `position: relative` (its
   `z-index` did nothing on a static box), and anything a page pins to the
   bottom on a phone is lifted above it — `inventory.html`'s filter popover sat
   on top of it.
7. **A tab href with a query or hash no longer drops its own tab:** both sides
   of the match are normalized through `pathOf()`, and a tab key with no icon
   draws nothing rather than the string `undefined`.

CI then caught one more that neither cycle did: the Menu slot carried
`data-silo-action="nav-toggle"`, the header button's own action name, so
`v3/tests/browser/product-workflow.test.js` — which clicks that attribute —
resolved two elements and failed on strict mode. The slot is now `nav-menu`,
and the suite asserts exactly one element carries `nav-toggle`.

Final: **33 assertions, 13 mutations** (`notabbar`, `tabbarungated`,
`nolabels`, `norowhead`, `nowatch`, `gateremoves`, `labelunaligned`,
`gatehidesstatus`, `gatekeepsactions`, `tablestaystable`, `tablekeepsfloor`,
`cellkeepsclip`, `ordercellomitted`), each failing at least one assertion. The
desktop suppression is double-guarded, so no single-pattern mutation can expose
it; both widths are asserted instead. Green beside it: `tasks` (3), `po-` (6),
`nav` (4), `inventory` (2), `planning-scenarios-ux`, `projections`, `--unit`
(51).

**Applies on merge?** No migration, no edge function, no database change.
Static files only; the Render static site redeploys from `main`.

**Not in this PR.** The `@layer` cascade and the shared components (Beacon 2)
are their own PR — layering `beacon.css` flips precedence against 505 KB of
unlayered page CSS, which is the one part of this work that is not additive.
`transactions.html` and `platform-admin.html` mount no chrome, and
`/v3/report-builder.html` and `/v3/product-workflow.html` are on the v3 shell,
so their gates wait for that PR. The filter bottom sheet ships with the
page-by-page pass that uses it.
