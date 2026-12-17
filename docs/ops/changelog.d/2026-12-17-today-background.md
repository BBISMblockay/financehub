## 2026-12-17 — Today — SILO prepares work while Today is closed (checkpoint 1, draft)

A person can turn on "Work while I'm away" on Today. That writes a revocable
grant that ends on its own after 14 days. When a watched record changes (a PO's
status, ship or arrival date, or factory; a launch task's status, due date,
owner or title), the background runner claims the change once. It then asks
the model to choose among the declared read tools the grant covers. Each read
runs as the person, under their RLS, through `chat_run_readonly_query`. There
is no generic SQL, no stored session and no privileged fallback. The runner
stores a headline, a why, the evidence rows and, only when the owner could do
it, one supported move.

Today leads with the newest unseen prepared work: the change, each read and
its row count, the rows, the move draft, and Open in a new tab. A quiet Today
offers up to two of them as next steps. A replayed fact makes no second card,
a changed fact supersedes the stale one, and a stopped or expired grant hides
the work and refuses any further read.

This draft does not approve or execute anything; that is checkpoint 2.

Files:
- `supabase/migrations/20261217040000_silo_today_background.sql`
- `supabase/functions/silo-today-background/`
- `v2/today-canvas.js` and `v2/today-canvas.css`
- tests: `silo-today-background-database`, `today-background-runner`, and the
  `today-prep` browser suite

On merge, the migration applies and the function deploys. The draft is not to
merge until Blake approves the rollout.

Source review on the draft (Finn) found three gaps, all now fixed and tested:
- A → B → A left the B card showing.
- A capped workspace could fill the claim batch, and one slot could go to
  several people.
- A quiet day with nothing prepared offered nothing from real launch or PO
  context.
