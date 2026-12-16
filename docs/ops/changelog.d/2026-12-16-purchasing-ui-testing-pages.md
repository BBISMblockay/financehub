## 2026-12-16 — PO Builder and Shipments, as testing pages

Two new pages, neither in the nav and neither replacing anything. The live
`/v2/po-builder.html` and `/v2/po-report.html` are byte-for-byte unchanged.

**`/v2/po-builder-next.html`** — the same page, laid out again. The KPI band,
the filter bar and the black HEADER card become one PO bar carrying every id
they carried; the PO's own fields move into a side drawer behind "Edit
details"; the four add-line buttons move from the card foot into the lines
card header; each line's four controls (`Saved` / `Save` / `→ TRK` / `Del`)
become a save dot and one `⋯`; cell borders appear on focus instead of on
every cell; a sticky totals row follows a long PO down. Line order, sorting,
auto-save and every write are untouched. Copy that explained the page is gone;
the one message that is about the PO — that a new-product PO syncs to the
Pipeline by itself — stays.

**`/v2/shipments-next.html`** — PO Report's Shipments and Bookings tabs, out
from under the PO filters and drawn as one list: a booking is a parent row and
the shipments riding on it are its children, with loose shipments under "No
booking". Scope chips, freight KPIs, the slip as a signed pill, and the
drafted-delivery confirm as one strip instead of two stacked cards. It reads
`incoming_shipments`, `incoming_shipment_lines`, `v_shipment_booking_summary`,
`v_po_header_summary` and `po_lines` and writes `incoming_shipments`,
`shipment_bookings` and the two receiving RPCs — the same ones those tabs
already use.

Static files only. No migration, no schema change, no nav change.
