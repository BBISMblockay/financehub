## 2026-12-17 — A send stopped before it started no longer blocks its retry

- Found live: an affiliate email refused while the Gmail sign-in renewed left its card `approved`, and every later Send failed on `silo_action_requests_one_open_per_target`, with the raw duplicate-key text on screen.
- The runner now releases a card it refused before any run started (migration 20261217013000); a stranded card clears itself after 5 minutes; a released card can never then start a run.
- A refused proposal never shows database text: a duplicate reads "one for the same thing is already waiting".
