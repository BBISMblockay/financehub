## 2026-12-29 — Affiliate Studio — Every tab but Settings shows all programs together

Share and the Message queue read one program at a time, so they opened on one program and the
others' waiting posts and messages were out of sight until somebody changed the picker. Overview did
not list waiting posts or product requests at all.

- **Share** (`v2/affiliates/studio.js`): posts from every program, each with its program, its own
  price and its own currency. Something shared is one row with a chip per program; a chip shares it
  there or stops it there. A new share starts with every open program ticked, or the one the header
  names. A product is only offered to programs on a store that sells it. "Who sees it" lists each
  program's own people and saves only the program that was changed.
- **Message queue**: one queue, each row with its program, its own link and its own template. An
  export makes one batch and one file per program. One email can go to affiliates of several
  programs. Export also takes messages already queued to send; it used to skip them as "no longer
  drafts".
- **Overview**: "Needs you" lists waiting posts, product requests and product codes to make, with
  the count per program.
- **Settings** keeps its own picker, which no longer narrows the header, and gains "Affiliate links ·
  Open on" from Share.
- Bulk buttons act only on the programs the header shows. Feed, posts, seed requests, drafts,
  batches and messages are read in full for all programs instead of the newest 200 to 2,000.

Program access is the database's: `affiliate_program_scope_guard()` already refuses a write to a
program the person was not given. No migration, no function deploy. Tests:
`v2/tests/browser/affiliate-all-programs.test.js`, 28 mutations in `v2-inventory-tests.yml`.

Review cycle 1 found two: "Who sees it" saved to the row the dialog was opened from when only another
program had people to list, and Stop sharing in the source lists reached programs the header hid.
