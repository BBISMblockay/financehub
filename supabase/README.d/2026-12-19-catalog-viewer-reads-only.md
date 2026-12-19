## 2026-12-19 — The operation catalog offers a read-only member reads only

`silo_operation_catalog()` (20261219050000) marks every row that is not a read `allowed = false` for a caller whose membership in the active workspace is `viewer`, whatever the row's gate. RLS on each record is still the boundary; this is what SILO offers.
