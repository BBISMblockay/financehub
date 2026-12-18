## 2026-12-18 — the drift check stops asking for a deploy nobody can perform, and two docs catch up with the code

`deployment-drift-check.yml` reported `supabase/functions/_shared exists on main but is not
deployed (a deploy is owed)` on every run from the day `_shared` was added (#1835), which held the
check red by itself — the same fault `supabase/functions/CLAUDE.md` once caused, and the reason
`slugOfPath` exists. `_shared` is code bundled into the functions that import it
(`mcp/guide.mjs`, `silo-chat/index.ts`); nothing deploys it on its own, and both deploy paths
already skip it. `scripts/lib/function-drift-slugs.mjs` now exports `deployableSlug()`, and
`check-function-drift.mjs` uses it for the owed-deploy list ONLY. A `_shared` path is still a slug,
so the copy inside each deployed bundle is still compared byte-for-byte against the repo — which is
what catches the real risk here: a change to `_shared` alone deploys nothing, because auto-apply
derives its deploy list from changed directories, and leaves every bundle that carries it stale.

Checked against production the same day: no function was stale. `_shared` was added in the same
commit as both of its importers, and both changed again afterwards, so each deploy carried the
current shared file.

Two documents that contradicted the code:
* `docs/agents/github-actions.md` said Integration Bootstrap has no `concurrency` group. #1818 gave
  it one — `integration-bootstrap-cron-main` for a plain cron run on main, a per-run group for
  anything hand-dispatched or scoped, `cancel-in-progress: false`.
* `CLAUDE.md` said auto-apply applies "the migrations that merge ADDED". #1811 changed it to
  everything added since the last SUCCESSFUL run, which is what makes a cancelled run recoverable.
