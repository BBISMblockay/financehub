## Beacon field save with its receipt (20261219044000)

`beacon_save_reviewed_field(operation, table, id, name_column, name, column, patch, expect)` (INVOKER) is
the Beacon field save: it locks and reads the record as the person, compares the reviewed values as
stored, updates under their RLS and writes a `beacon_field_receipts` row with the old and new values it
read, in one transaction. The receipts insert trigger refuses a receipt whose record this transaction did
not change (xmin). `beacon_record_field_receipt` is dropped.

The operation fixes the table, name column, field, the companion columns it may also set and (complete /
reopen) the value, from the same rule list Beacon ships; `changes` holds every changed column's before and
after as the database read them.
