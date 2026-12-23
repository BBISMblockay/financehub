## 2026-12-23: every SILO action on a board's row

- A row opened on a board shows one button, the next step for that record, and "More" for the rest: everything in SILO's action catalog that works on that record and that the
  person may do, opened as SILO's own review with the record already chosen. Nothing is wired per action, so a new catalog
  action shows up by itself.
- "SILO is following up" offers to send an approved bill to the workspace's bill-pay inbox (the existing forward), and
  says when it was sent.
- A workspace can open SILO's actions for the people it names in `entities.meta.working_boards`. Their own access, the
  action switches and row-level security still decide.
- The rows of a list SILO makes for someone (a build's grid) open the same way, and SILO asks for the column that says
  which record a row is. Before, only chart tables did.
- Opening a board's address no longer sometimes says "The board could not load" when the page is quick: it waits for the
  board's own scripts.
