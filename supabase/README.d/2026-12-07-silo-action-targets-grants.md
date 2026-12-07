## 20261207203000 — the record of what a card did belongs to the server

The nightly drift check found what review did not. 20261207180000 granted the
browser exactly the six columns of `silo_action_request_targets` a proposal
fills in, and that grant was **additive and therefore did nothing**: Supabase's
default privileges on the `public` schema grant ALL on every new table to
`anon` and `authenticated`, so the table already carried table-wide INSERT,
UPDATE, DELETE and TRUNCATE for both — `was` and `becomes` among them, which
are SILO's record of what a record held and what it was moved to, and which an
undo is built from. **A grant cannot be narrowed by adding a narrower one.**

Nothing was exploitable, and the reason is worth keeping: RLS was the boundary
and it held. The only INSERT policy on the table requires
`was is null and becomes is null`, there is no UPDATE and no DELETE policy at
all, and `anon` has no policy, so it could neither read a row nor write one.
What this closes is the second line of defence — the day somebody adds an
UPDATE policy for an unrelated reason, a forged `was` becomes reachable and
nothing in the policy they write would look wrong.

`20261207203000_silo_action_targets_grants.sql` revokes everything from both
browser roles on `silo_action_request_targets` and `silo_action_requests`, then
re-grants exactly what each needs: `select` plus the six-column `insert` on the
target rows, and `select, insert, update` on the parent, which is what
20261205031000 intended (a requester may cancel their own proposed card). The
definer functions that write `was` and `becomes` run as the table owner and are
unaffected, as are the service role and the two triggers.

Two `verify_v2_schema.sql` faults found in the same run, both in the FILE and
not in the database:

- `to_regproc('public.silo_mcp_user_may_share(uuid, uuid)')` always answers
  NULL, because `to_regproc` takes a bare NAME — so that check had reported the
  function missing since the day it was written, with the function present.
  It is `to_regprocedure` now.
- `silo_action_request_targets_guard` and `silo_action_request_targets_release`
  were anon-reachable SECURITY DEFINER functions off the reviewed allowlist.
  Both are TRIGGER functions, which is the first case that allowlist's own note
  names safe: called directly they raise "can only be called as a trigger"
  before touching a row, and neither reads an argument. Both are on it now, and
  a test fails if either ever stops being a trigger function.

And one harness fault: `forgednote` was implemented in
`ask-silo-actions-database.test.mjs` and never added to its `MUTS` list, so CI
ran it, the suite threw `unknown mutation`, the loop read the non-zero exit as
"failed the suite, as it must", and **a mutation that tested nothing read as
one that worked** since #1554. It is registered and genuinely failing now, and
a new check asserts the workflow's loop and the suite's list are the same set
in both directions.

Applied with `apply_all_post_merge.sql`; checked by the same
`ask silo actions: history and batch cards` block, which is what went red.

---

_Moved out of `supabase/README.md` while merging #1578 into the shared-file freeze (2026-12-07). The text is #1578's own, unchanged but for the heading level._
