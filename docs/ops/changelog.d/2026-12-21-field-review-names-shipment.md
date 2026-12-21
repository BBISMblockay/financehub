## 2026-12-21 — Shipment field reviews say what names the shipment, and take a date sent as date

`silo-chat` (`beacon-skill-selection.mjs`): shipment and booking field reviews tell the model the record
is named by its tracking number / booking reference (bank run 7 reviewed the shipment ETA under the PO's
name, which finds no shipment), and a field review sent `date` instead of `value` now uses it instead of
dropping it and asking for the ETA again.
