## 2026-12-23 — SILO canvas — A board is worked on, not only read

A saved dashboard (or a build) open on SILO's canvas was the report and nothing more: to act on a bill in it, a
person left for another page and found it again.

- **Rows open in place.** A value in a table opens under its row when it is a record: the report says so
  (`columns_metadata[col].record`), or its column is one `silo_record_types` lists, and the type's own card answers for
  it as this person. The record is read again on opening; where the tile is out of date it says what changed. Each
  action is one review and one press, through the functions the pages already use. After it the whole board is read
  again and the row stays open.
- **SILO speaks first.** "Needs you" lists what needs a person among the records on this board (`needs_query`, data) and
  what Today already found about any of them, each with the button that opens its review.
- **Try a date first.** A table of dated records also draws as a timeline to drag on. Tiles over the same rows follow;
  a tile whose SQL did its own totals is marked "Not in this what-if". Saving reads every record again and sends what is
  on screen. A saved date can be undone.
- **Give it to someone**, and a bill's due date: `beacon_assign_bill()` and `beacon_set_bill_due_date()`, both as the
  caller, under the same gate as editing a bill, refusing a bill that changed since it was read.
- **Small asks change the board** without a model call: sort by, show only, hide or add a column, "what if X slips two
  weeks", "approve X" (opens the review). Anything it does not know exactly, or that names two records, goes to SILO.
- **Finance members' bill changes go through.** A finance member who is not an admin was refused when approving or editing
  a bill they had not entered: the change was allowed, its activity line was not, and both were rolled back.

Files: `supabase/migrations/20261223020000_work_on_board_rows.sql`, `v2/board-work.mjs` (new), `v2/silo-boards.mjs`,
`v2/silo-builds.mjs`, `v2/today-canvas.js`, `v2/today-canvas.css`, `v2/today.html`, `v3/js/chart-adapter.js`,
`v3/js/dashboard-renderer.js`, `v3/js/dashboard-page.js`. Outside the canvas nothing changes: the dashboard page passes
no row handler, so its tables are drawn as before. The migration applies on merge; until it has, rows stay plain text.
Tests: `v2/tests/browser/board-rows.test.js`, `scripts/tests/work-on-board-rows-database.test.mjs`, with mutations.
