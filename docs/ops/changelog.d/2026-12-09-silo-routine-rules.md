## 2026-12-09 — A routine is a rule, not a replay

Blake, 2026-12-08: "routines calling out very specific items, shouldn't it be
more generic? like if it was forwarding a PO or senidng PO or creating task, it
wouldn't routinely 'create pilot-tracker-001' that would be duplicative routine
and wierd setup." And 2026-12-09: "definitely don't want to lock to single
items", with "lets increase capability list with this work".

- A clock routine now carries a **finder** and no record, and a CHECK
  (`silo_routines_clock_is_a_rule`) refuses one that names a record at all.
  Keeping a single card survives only as a pin (`firing = 'manual'`), and
  asking `silo_routine_save_from_action` for a cadence is refused by name.
- **Finders are rows, not code**: `silo_routine_finders` holds a plain sentence,
  the value the card writes, one tunable number and the SELECT behind it.
  Nothing writes the table -- no policy, no RPC, no grant beyond SELECT -- and
  a CHECK holds every row to one self-scoping, read-only SELECT. A row with a
  company is that company's own sentence, which is how a company whose
  purchase-order steps are its own gets a rule with no company branch in
  shared code. Five ship: stale finished requests, stale draft concepts, tests
  past their end date, containers past their ETA, untouched payment requests.
- **Once per record, for good.** `silo_routine_record_runs` remembers every
  record a rule has raised a card about, so a rule asks once per record instead
  of every morning. It records the raise and not the answer: a refusal is still
  an answer.
- One firing raises **one card** covering every new match, capped at 25
  oldest-first, with what was left over written in the history rather than
  dropped. Eleven named skip reasons, including `nothing_matched` and
  `already_raised` kept deliberately distinct.
- **Two faults corrected in the capability list, both in the data**:
  `set_payment_request_state` declared column `status` on `payment_requests`,
  whose column is `workflow_status` (so every apply refused at the catalog
  check); `set_task_stage` offered not_started / in_progress / blocked /
  complete, where `v2/tasks.html` writes open / in-progress / done and
  `launch_tasks` has never held the other four. A new verify check
  (`silo_action_declarations_check`) fails if any live declaration names a
  column the table does not have.
- **Four more capabilities**, each a row on the machinery 20261207060000
  already had: `set_request_status`, `set_concept_status`,
  `set_marketing_test_status`, `set_booking_status`, on a new
  `work_record_edit` authority (a working member of the workspace; the write is
  still SECURITY INVOKER, so RLS decides). Values that are somebody's judgement
  are left off each list: a concept is never moved to approved, a test is never
  concluded, a booking is never marked arrived.
- **One authority CASE.** `silo_action_approve` held it twice and
  `silo_action_authority_ok` a third time, so adding an authority was a
  three-place edit. Approve now asks that function, and a test fails if the
  authorities it knows and the ones the table accepts ever differ.
- The Routines page offers **sentences**: no capability id, column name or SQL
  reaches the screen, each rule says how many records it matches now, and the
  "keep one of your cards" section -- which offered a single Linear ticket as a
  daily routine -- is gone.

Review cycle 1 found two more, both fixed here: the records a rule had already
asked about were subtracted AFTER its bounded read, so a rule that had worked
through its first 500 matches could never see the 501st (it now subtracts them
inside the limit, so the bound is on records still to ask about); and the two
date rules read the DATABASE day, so a workspace behind UTC would have had its
card a local day early (they now read `silo_company_timezone()`). The verify
fragment's row check was also rewritten through `query_to_xml`, the pattern the
base file uses for the ledger balance: a plain table reference resolves at plan
time and would have aborted the whole file between the merge and its apply --
the same fault class as #1627, caught this time before production.

Seven OLDER mutations were repointed, not retired: this migration recreates
`silo_action_approve` whole, and loading the routines migrations before the
first test (rather than halfway down the file) means the sweep's body in
20261208230000 is what runs. `anyauthority`, `unknownretry`,
`batchhalfapproved` and the four `expire*` mutations were all mutating code the
fixture then overwrote, so each is now applied to the file that defines the
behaviour as well. CI's mutation loop is what caught it, which is the only
thing in the repo that checks every mutation still fails.

Review cycle 2 found the same ordering one layer along, also fixed here: the
pending-card rule was applied after the bound too, so 500 records sitting on
cards somebody else raised could hide the record behind them. Both exclusions
now happen inside the finder's limit, so the bound is on records a firing could
actually use, and the three silences stay distinguishable (nothing matched /
all answered / all waiting on a person) by asking the rule again on the quiet
path only.

Tests: `scripts/tests/ask-silo-actions-database.test.mjs` 103 checks and 19 new
mutations; `v2/tests/browser/routines-page.test.js` 56 checks and 10 mutations.
Nine older `routine*` mutations were retired: they named lines this migration
replaces, so all nine had silently stopped proving anything.
