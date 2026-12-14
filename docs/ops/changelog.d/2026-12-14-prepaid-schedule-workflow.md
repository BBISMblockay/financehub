## 2026-12-14 — Schedules reworked around the work, not the query

- `/v2/schedules.html` rebuilt and its script moved out to a new `v2/schedules.js`. Static files
  only: no migration, no edge function, no change to `je-composer.js`, and the posting path,
  two-step approval and `can_manage_journal_entries` gate are untouched.
- **The page no longer asks a question before it shows anything.** It used to open behind "choose
  an account and period" + Fetch transactions, reading a stored `GeneralLedger` report run — so a
  workspace with no stored run for the account saw an empty page indefinitely. It now reads
  `silo_books_ledger_v` (QuickBooks' own ledger, kept current by the nightly read-back) and opens
  on the account the workspace already keeps schedules on. The stored report run stays as the
  fallback where the read-back is unavailable or the user cannot read it.
- **"Behind" is measured against QuickBooks, not against the calendar.** This is the fix the rest
  hangs off. `schedule_item_balances_v.recognized_to_date` and `.remaining_balance` are both pure
  date arithmetic — periods whose month has ended — and the page showed the first under a heading
  of "Due to date" beside a "Remaining" computed the same way. A schedule that had never posted a
  single month therefore read as 92% recognised. Measured on production the same day: one schedule
  showed $27,500 recognised against $7,500 actually in QuickBooks, and seven missing months had
  been invisible since it was created in August. Posted is now the credits the account actually
  holds, attributed to a schedule by the description the amortization builder writes.
- **Catching up is one press.** "Post 8 months" queues the owed months and reopens the composer on
  each with its position shown ("Jan 2026 (1 of 8)"), one entry per month dated to that month end —
  so a catch-up does not dump a year of expense into the current month. The approval per month is
  deliberately not collapsed. Walking away stops the queue and says how far it got. A month already
  posted is skipped rather than built again.
- Three sections in the order the work happens — payments with no schedule, schedules that are
  behind, then the schedules themselves — and a schedule with no expense account offers "Pick
  expense account" in place of a post button rather than failing at build time.
- Nine tie-out tiles become three KPIs that are all work rather than balances, plus one line under
  the header carrying the account, its balance and whether it ties. Removed: "How this entry
  works", the fetch step, the month-picker amortization card, and the standalone staged-entry list
  (voiding already lives on the Books register, which is its proper home).
- A payment can now be attached to a schedule that already exists, not only to a new one — a second
  instalment of one agreement no longer has to become a second schedule.
- New `v2/tests/browser/schedules-workflow.test.js`: 57 checks and 22 mutations
  (`SCHEDULES_MUTATION=…`), run by the Browser matrix and by a new gated "Prepaid schedule guards"
  job. The mutations re-introduce, one at a time, reading the date figure as posted, posting a
  month QuickBooks already holds, posting one entry for many months, offering a schedule with no
  expense account, offering months when the ledger cannot be read, listing amortization credits as
  payments to schedule, reporting an account as smaller than QuickBooks says it is, reading an empty
  read-back as proof nothing was posted, and staging a catch-up entry under a reference that names
  no period.
