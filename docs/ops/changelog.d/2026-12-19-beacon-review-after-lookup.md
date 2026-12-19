## 2026-12-19 — SILO canvas: an edit review opens after SILO looks the record up

An edit review now opens after SILO reads its own data first (a query, a report, the schema). Before, only SILO's first step could open one, so "move BANK-PO-104's shipment ETA", which needs a look-up, answered "the review card didn't open". A connector, document, web or storefront read still spends the review for that turn. Found by the first scenario-bank run (about 12 of 42 "no path" dead ends).
