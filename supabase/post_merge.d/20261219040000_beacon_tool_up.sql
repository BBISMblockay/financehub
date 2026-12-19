-- 20261219040000..043000: Beacon tool-up. Free-value record saves (dates,
-- text), a PO with its lines by PO Builder's rules, receipts on field edits,
-- and the page actions the operation catalog lacked (all off). Re-runnable.
\ir ../migrations/20261219040000_beacon_free_value_writes.sql
\ir ../migrations/20261219041000_beacon_po_draft_lines.sql
\ir ../migrations/20261219042000_beacon_field_receipts.sql
\ir ../migrations/20261219043000_beacon_catalog_gaps.sql
