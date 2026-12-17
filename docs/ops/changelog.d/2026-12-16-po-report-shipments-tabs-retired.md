## 2026-12-16 — PO Report's Shipments and Bookings tabs become one link to the Shipments page

Blake, on the recommendation: "take your recomendation on the tabs.." After `/v2/shipments.html`
was promoted (#1759), PO Report still carried the same freight list in two tabs of its own — two
copies of one surface, which drift apart. Those tabs are now a single link across
(`v2/po-report.html`, `v2/po-report.css`): the `data-panel="shipments"` and `data-panel="bookings"`
panels are gone with every function that only served them (the two tables and their filters,
summaries and CSVs, the drafted-deliveries card, the "steps a connected AI set" card and its
confirm/discard path, and the booking-row edit and delete handlers), and `?receipt=<draft id>` —
the link an AI connection hands a person — is forwarded to `/v2/shipments.html?receipt=…` before
the read, so links already sent out still land on the delivery, which the new page now opens.

**What deliberately stayed on PO Report**: the map of shipments by factory country, the PO card's
plan beside what the shipments say with the slip and the status-vs-shipments badge, and the per-PO
shipment drawer reached from each PO — still the only place on that page a shipment is put on a
booking. Removing those would have been a behaviour change, not a de-duplication.

Coverage moved with the behaviour rather than being deleted with the panels. New
`v2/tests/browser/shipments-page.test.js` (55 checks, 21 mutations) drives the real
`/v2/shipments.html` over the in-memory SDK and pins what the three retired `po-report-*` suites
pinned: booking grouping with a group for the loose shipments and one for a booking nothing rides
on, the booking's dates deciding what a shipment travels on, units (an assignment wins, a blank
qty is the whole PO line and is marked inferred, nothing assigned shows no figure), search over
carrier / tracking / container, the exact status filter, the export matching the filter and
prefixing formula-like text, the drawer's steps and product picker with its company stamp, the
drafted-delivery flags and per-line review before an inventory write, a refused PO status reported
rather than swallowed, the booking vocabulary matching the `mode` and `status` CHECKs, the
`?receipt=` deep link, and the export's full column set.

The shipments CSV carries what the two retired exports carried between them (the PO and its planned
arrival, the booking's forwarder / mode / ports / PO count, the dates the shipment actually travels
on with `dates_from`, the assigned products and the quantity basis), a shipment with nothing
assigned exports an empty units cell rather than a 0, each drafted delivery states whose connection
drafted it and from which document, and a drafted-deliveries read that FAILED is no longer reported
as "already answered" — all four found in review. A second pass added
the rest: the formula guard now matches the one PO Report's export used, so a formula behind a tab
or leading space is prefixed too; a booking nothing rides on keeps its dates in the effective
columns rather than writing a `received_date` for a delivery that never happened; a whole-PO-line
assignment whose PO line is out of reach exports `unknown` rather than a 0; the retired panels'
CSS went with them, and the "steps a connected AI set" card states the REASON for the change again,
which is the point of an audit card. `v2/tests/browser/po-report-arrival.test.js` (6 mutations, one of them the forward itself) keeps what stayed
on PO Report. `po-report-shipments`, `po-report-bookings` and `po-report-drafted-receipts` are
deleted; the workflow runs the two new suites in their place.

The freight page keeps a separate **Export bookings** action — one row per booking, with and
without shipments, the original column names, unaffected by the shipment filters — and its search
matches an assigned product's title, variant and SKU, scoped to the same PO, and a loose shipment's
own container reference. The freight header also has **Incoming shipments CSV**, which keeps the existing
`incoming-shipments.csv` filename and columns, one row per shipment, and the original PO scope,
factory, date bucket, inclusive arrival window, shipment status and search controls. It loads
the incoming PO views on demand rather than using the freight table's latest-PO lookup, and
does not change either of the other exports.

One pre-existing hole went with the step card: PO Report rendered a connected app's stored
`source_url` straight into an `href` with no scheme check. The new page's `safeUrl` admits only
`http(s)`, and the suite proves no `javascript:` URL can reach an `href`.

186 v2 suites pass. Static files and tests only — no migration, no function deploy.
