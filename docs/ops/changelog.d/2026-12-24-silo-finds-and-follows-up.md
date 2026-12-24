## 2026-12-24 — SILO canvas — It finds things before anyone opens it, and follows them up

Today's checks only ran in an open browser tab, and what they said was gone when the tab closed.

- **Declared checks run on the background clock**, as the person who turned it on and with only what that person can read.
  Seven to start: selling out before the next order lands, orders past their arrival date, entries approved but not posted,
  a monthly entry nobody drafted, bills with no invoice, ads costing more for less, ads on products that are out of stock.
  A check is a row in `silo_today_checks`, not code.
- **One item per issue**, kept in the database: raised again only for a material change, set aside, waiting on someone, or
  settled by a later read. A button press never settles one. A changed role or a stopped grant hides it at once.
- **The home** shows what needs the person, what SILO is following up, what they put off and what is done. A number is
  marked when it is an estimate, old or missing. The recommended step opens its own review in the row; the press asks
  first whether the finding is still the one they read.
- **The ring is the control center**: Business (what is watched, what could not be checked) and My responsibilities
  (working while away, everything of theirs that recurs, one suggestion at a time, what they turned down). Saved
  reports and boards are the Library.
- **A bill an older story names opens where it is named.** The page is the second press.

Off until `entities.meta.silo_findings` names a workspace (`'on'`) or its people; elsewhere the home and the ring are as they
were. The bill change is not behind that switch. Emailing a PO moves it to its send step, so that step is only offered on
an order that is already there. Background looks move from Sonnet 5 to Sonnet 5.6.

Files: `supabase/migrations/20261224010000_silo_findings.sql`, `20261224010100_bills_due_names_bills.sql`,
`supabase/functions/silo-today-background/`, `v2/today-findings.js`, `v2/today-control.js`, `v2/today-canvas.js`,
`v2/board-work.mjs`, `v2/je-composer.js`. Tests: `scripts/tests/silo-findings-database.test.mjs`,
`scripts/tests/today-background-runner.test.mjs`, `v2/tests/browser/today-findings.test.js`, each with mutations.
