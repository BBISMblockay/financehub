## `silo_report_results` — the last result a dashboard tile got (20261214210000)

One row per (person, resolved SQL, page). Written by the three
`silo_report_result_*` functions (SECURITY DEFINER, each statement written
against `auth.uid()` itself, because the table grants no INSERT or UPDATE) and
by `silo_report_cache_tick()`, which pg_cron runs every minute as
`report_cache_refresh`.

Two properties to keep:

- **A result is private to its requester.** It was computed under that person's
  RLS, so every policy tests `requested_by`, and `verify_v2_schema.d/silo_report_results.sql`
  reports CRITICAL if one stops doing so.
- **A held result also belongs to the authority it was computed under.**
  `auth_fingerprint` hashes the reader's membership role for the active company
  and the global `role` / `department` / `is_active` the gates fall back to
  (`silo_report_auth_fingerprint()`). It is stamped whenever rows are written
  and checked whenever they are read — by the read policy as well as by
  `silo_report_result_get()` — so a reader demoted inside the same company is
  told there is nothing held, the rows are dropped, and the entry is recomputed
  under what they can see now.
- **The tick is SECURITY INVOKER.** PostgreSQL refuses `set role` inside a
  security-definer function, and the tick runs each report as its requester. If
  it ever becomes `security definer` it would read every report as its owner and
  serve rows RLS refused — the verify fragment reports CRITICAL for that too,
  and it is why the cron job is defined with `records_itself = true` rather than
  being wrapped in `silo_cron_run_sql` (which is security definer).
