## What SILO finds by itself (`20261224010000`, `20261224010100`)

- `20261224010000_silo_findings.sql`: `silo_findings` holds one row per issue per person (`open`, `snoozed`, `waiting`,
  `resolved`), written only by the runner's calls and the person's own `silo_finding_*` functions. `silo_check_read()` and
  `silo_finding_read()` are SECURITY INVOKER: they take the grant holder's claims and role `authenticated`, so that
  person's RLS answers. A row is shown only while the grant is live and `silo_access_mark()` is what it was when read.
  Off until `entities.meta.silo_findings` is set, and a grant given before this migration does not cover it: the person
  turns it on again.
- `20261224010100_bills_due_names_bills.sql`: the shipped `money.bills_due` check names up to two bills as well as vendors.
  It rewrites the stored query and raises if that query is not the shape it expects.
