## Follow-up reads named email columns (`20261223180000`)

- `20261223180000_follow_up_reads_vendor_emails.sql`: `silo_record_types.waiting_query` for a PO names the
  `po_vendor_emails` columns it uses. `authenticated` has column grants on that table, so `select *` is refused (42501).
  Try a stored query as `authenticated`, never only as the owner.
