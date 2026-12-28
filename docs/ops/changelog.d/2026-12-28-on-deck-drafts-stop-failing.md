## 2026-12-28 · On Deck drafts stop failing as "invalid"

About a third of On Deck drafts, and most launch drafts, were thrown away as `invalid_draft`. The reply was asked for as
JSON in the prompt only, a summary a few characters over 500 failed the whole draft, and nothing stored which check
refused it.

- The draft is requested with a JSON schema, so the reply parses.
- A summary or reason over its limit is shortened. Copy, titles, tasks and the questions a reviewer answers are never cut
  and still fail.
- A refused draft stores the check that refused it (`invalid_draft:duplicate_task_titles`), visible in On Deck's history.

`supabase/functions/on-deck-prepare/{draft,provider}.mjs`. Deploys on merge; no migration.
