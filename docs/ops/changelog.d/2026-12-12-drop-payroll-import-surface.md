## 2026-12-12 — The by-hand payroll import surface comes out

Blake: "Payroll tables in database probably need to be deleted we are not
importing payrolls by hand anymore or at all."

Checked first, then removed in one migration (`20261212110000`):

- **Three tables gone** — `payroll_import_batches`, `payroll_register_lines`,
  `payroll_time_lines`. They landed a manual upload (a register file and a time
  file per pay period) whose page was retired 2026-08-17 as a bad flow. Nothing
  wrote to them after that: the newest pay period ended 2026-05-22, and
  `payroll_time_lines` had never held a row in production. No sync, no edge
  function, no cron job, no script writes any of the three.
- **Seven read views gone** — `payroll_combined_cost_v`,
  `payroll_department_cost_v`, `payroll_employee_cost_v`,
  `payroll_pay_type_summary_v`, `payroll_register_bucket_v`,
  `payroll_register_monthly_v`, `payroll_time_daily_summary_v`. No page, saved
  report, system report or tie-out read one.
- **Ask SILO stops offering them** — their ten `silo_chat_schema_catalog` rows
  are deleted, so the model and the MCP `describe_tables` tool no longer
  describe a payroll surface that is gone. Catalog rows are generated from
  `pg_class`, so a dropped relation does not return on the next refresh.
- **The Org Calendar's dead payday link is fixed by removal.**
  `calendar_events_v` projected `payroll_import_batches.check_date` and
  deep-linked `/payroll.html`, a page that has not existed since the upload was
  retired — a known gap recorded in `docs/ops/org-calendar.md`. The view is
  nine branches now, and `v2/calendar.html` no longer carries the
  `payroll_payday` / `payroll_batch` labels.

**No reported number moved.** Payroll reaches the general ledger from
QuickBooks, not from these tables: `accounting_ledger_v` carries Payroll Expense
- Salary & Wage and Payroll Expense - Payroll Tax from 2023-01 through the
current month, and no journal, ledger entry or tie-out reads a `payroll_*`
relation. What stays, though it is spelled "payroll": the `payroll_payment` pay
route AP files for live-schedule hosts and moderators, and the
`payroll_settlement` accounting treatment on card and bank transactions.

**How the calendar branch was removed, and why that way.** `calendar_events_v`
has been recreated by four later migrations, so its live definition no longer
matches the one in `20260810120000` (the live-session branch reads
`silo_company_timezone()` now). Hand-writing the other nine branches would
silently revert whatever changed them last. So the migration does what
`20261204230000` does: reads the live definition, splits it on the deparser's
own `UNION ALL` separator, drops the one branch that names
`payroll_import_batches`, and puts the rest back byte for byte with
`security_invoker` restated. It **fails closed** — not exactly one payroll
branch among exactly ten and it raises rather than reporting success over a view
it did not understand — and it is idempotent, because a definition with no
payroll branch left is a no-op.

**Three things a first pass got wrong, found in review and fixed here.**

1. **The view drops have to go dependents first.** These are not seven flat
   views over the tables: `payroll_department_cost_v`,
   `payroll_employee_cost_v` and `payroll_pay_type_summary_v` read
   `payroll_combined_cost_v`, and `payroll_register_monthly_v` reads
   `payroll_register_bucket_v` (read off `pg_depend` on production). In
   alphabetical order Postgres would have refused `payroll_combined_cost_v`
   ("other objects depend on it") and the whole file would have rolled back at
   the merge. The suite's fixture now carries production's own dependency
   shape, so the `viewalpha` mutation catches it.
2. **The post-merge rebuild had to be corrected.** The payroll tables are
   created by no file the rebuild composes, but three statements in the frozen
   `supabase/apply_all_post_merge.sql` referenced them — the three RLS
   policies, the payday index and the `calendar_events_v` payday branch. After
   the drop, re-running the rebuild against a live database (the drift check's
   own remediation path) would have aborted ~134,000 lines before the drop.
   Those three are removed from the base as a deliberate correction, with the
   digest re-pinned by `check-shared-fragments --freeze`. The rebuild now
   builds the same nine-branch view production has, which is exactly what the
   migration's early return is for.
3. **The catalog seed had to stop naming them.** `20261103190000` seeded four
   payroll descriptions and then raised if any seeded name had no catalog row,
   so after the drop a re-apply would both fail and, before failing, put a
   payroll surface back in front of Ask SILO. Those four rows, the four names
   in its presence check and the four dead description updates in
   `20261103220000` are gone, with the two assertions in
   `integration-feed-health-database.test.mjs` that read them.

**Review cycle 2** found three smaller things, all fixed here. The Org
Calendar's own Ask SILO description still said the view projects **paydays**,
and `refresh_chat_schema_catalog()` preserves a curated description — so a
model would have been told paydays are there, read zero rows and answered "no
paydays scheduled" rather than "SILO does not track paydays"; the migration
now rewrites that one description, and only where it still says what it said.
The `keepcatalog` mutation failed on a SQL type error rather than on
behaviour, which proves nothing; it is a valid no-op now, and it removes both
the refresh and the delete. And the migration itself was missing from *Sync
logic tests*' path list, so a later change to the file the suite reads — the
ten-branch guard, say — would not have run the suite.

Said plainly, because it is the one thing in here with no mutation behind it:
the migration's final "payroll relations survived the drop" guard cannot be
reached by breaking anything else in the file. Every one of the seven views
reads a payroll table or another payroll view, so a view left behind is a
dependency and the table drop is refused first. It is a tripwire for a name
that stops matching, not a guard with a path to it.
