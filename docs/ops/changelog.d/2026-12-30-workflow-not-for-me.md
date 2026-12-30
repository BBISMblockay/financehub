## 2026-12-30 — Not for me on a suggested workflow is kept (canvas)

- Pressing Not for me on a suggested workflow was refused by the database: the key it is kept under had a hyphen in it. Found by the first live run in Test Company, the only company with the switch on.
- The live check waited for a scheduled run to start, not to finish, so it read the tracker too early. It now waits for how the run went.
