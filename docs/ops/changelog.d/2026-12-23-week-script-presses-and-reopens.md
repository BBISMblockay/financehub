## 2026-12-23 — SILO canvas — The played week presses the real saves and proves a reopen

Test script only (`scripts/beacon-bank/week*.mjs`); no page, function or table changed.

- `press` never found a button: a review opens from "Review this update" and has its own save, and a task's button sits in the answer. It now opens the review, chooses the record when only one was found, presses that form's own save, and calls it a miss when no record changed. It never presses a delete or a payment approval.
- A save is judged by the builds kept: the first makes one, every later one changes that same id and makes no other. A reopen must read that id from Boards at its newest version, with the content saved and the change asked for.
- The bills board is reopened after its last change (7 days to 14). An ad idea's title and a promo's note are changed and put back.
- What each changed record holds afterwards goes into the encrypted transcript, never the log.
- A database write from the browser is refused before it is sent, unless it is the page's own state or a review's save whose every record is read back as the test's own. A failed read is a no.
