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
`v2/po-builder.html`, `v2/po-costing.html`, `v2/planning-scenarios.html` (one
`desktopOnly` call each), `v2/po-report.html` (four tables adopt the
transform), `v2/tasks.html` (one table adopts it),
`v2/tests/browser/mobile-phone-layer.test.js` (new).

**What was measured.** 25 assertions at 390x780 and 1280x900: the bar's slots,
order, current page, 44px touch targets and position at the window's bottom;
that Menu opens the one drawer; that no slot points anywhere the sidebar does
not, and that a standard member without Ask SILO access gets no Ask slot; that
the adopted table lays out as blocks with its header row hidden, each shown
cell rendering its column name before its value, and `scrollWidth` no longer
exceeding `clientWidth`; that a row added after load is labelled too; that the
gate hides the workspace by attribute while the page title stays, and that the
same DOM at 1280px draws the workspace, no gate card and no tab bar. Eight
mutations (`PHONE_MUTATION=notabbar|tabbarungated|nolabels|norowhead|nowatch|
gateremoves|tablestaystable|tabbarondesktop`) each fail at least one
assertion. Locally green beside it: tasks (3 suites), po- (6), nav (4),
beacon-row-squeeze, accounting-dialogs, planning-scenarios-ux.

**Review cycles.** [filled in at merge.]

**Applies on merge?** No migration, no edge function, no database change.
Static files only; the Render static site redeploys from `main`.

**Not in this PR.** The `@layer` cascade and the shared components (Beacon 2)
are their own PR — layering `beacon.css` flips precedence against 505 KB of
unlayered page CSS, which is the one part of this work that is not additive.
`transactions.html` and `platform-admin.html` mount no chrome, and
`/v3/report-builder.html` and `/v3/product-workflow.html` are on the v3 shell,
so their gates wait for that PR. The filter bottom sheet ships with the
page-by-page pass that uses it.
