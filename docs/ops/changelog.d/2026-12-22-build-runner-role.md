## 2026-12-22 — Scheduled builds run

- Scheduled builds never ran: every runner call since launch was refused by its own permission check (20261222100000). They run now; a build whose slot was missed catches up on the next tick.
- A scheduled build whose run did not happen shows "Missed" on the build and in the builds list.
