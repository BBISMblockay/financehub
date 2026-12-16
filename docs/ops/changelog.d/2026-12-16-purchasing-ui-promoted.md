## 2026-12-16 — PO Builder's new shell and Shipments are promoted

Blake, after looking at the testing pages: "Promote those two pages".

`/v2/po-builder.html` is now the re-laid-out shell, and `/v2/shipments.html` is
a page of its own and a sixth tab of the Purchasing row. Both testing URLs
redirect to them, so a bookmark still works.

**PO Builder.** Four stacked bands — a KPI band, a filter bar repeating the
same four facts, a black card header of uppercase mono buttons, and a card foot
of four add-line buttons — are one sticky PO bar, with the header fields behind
an Edit details drawer. The per-row `Saved / Save / → TRK / Del` column is a
save dot and one `⋯`. The lines carry a sticky totals row.

**Sorting and line order are untouched** (Blake: "Don't change how sorting it
is working now"), and so is every element id and every `sb.` call — which is
what made the re-layout provable. The PO bar carries the ids the three bands
carried, so not one script function changed.

**Shipments** was panels 4 and 5 of PO Report, under a KPI band and a filter
bar about POs. It now has freight KPIs, one list grouped by booking with its
shipments nested, scope chips, and the shipment, booking and new-shipment
drawers. It carries every write and RPC those two tabs made —
`incoming_shipments`, `incoming_shipment_lines` and `shipment_bookings`
insert/update/delete, plus all four receiving and PO-status RPCs — the product
picker that assigns PO lines to a shipment, the drafted-delivery strip with its
five flags and a per-line ordered/receiving/variance review before Confirm, and
the record of steps a connected AI set. PO Report's own tabs stay as they are.

**Two review cycles and the PR reviewer found 29 faults, three of them parity
breaks a hand-written comparison had missed.** `BOOKING_MODES` was
`Sea/Air/Truck/Rail/Courier` against a CHECK that allows
`Ocean/Air/Truck/Rail/Parcel/Other`, so picking a mode would have failed with a
raw Postgres error and an existing `Ocean` booking rendered as "—". Booking
status was a free-text box over a NOT NULL column with a CHECK. And the
drafted-delivery strip read `line_count` and `total_units`, keys
`silo_receiving_pending_drafts` never returns, so the person approving an
INVENTORY WRITE saw no units, no line count and none of the over-receipt or
lines-to-check flags.

**The lesson, worth carrying: enumerating a page's controls is not enough when
the page was rewritten rather than copied.** Every vocabulary list has to be
checked against its column's CHECK and every RPC key against its migration.

**The measured layout trap.** `po-workbench.css` pinned
`.po-lines-table { min-width: 1280px }`, wider than the pane on a 1440px screen
with the sidebar open, so every hover that pulled a row's control into view
SCROLLED the Type column off the left. It looked like a layout bug and was a
scroll. The twelve columns are re-tuned to ~1,040px and the floor lowered to
match.

Static files only, no migration. Two pinned assertions moved with the UI: the
Purchasing tab order gains Shipments, and the Pipeline test opens the row's
`⋯` before pressing Add to Pipeline.
