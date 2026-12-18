## 2026-12-18 — the active_company_id() drift check asks for the shape, not the word

With the pre-request hook's two refusals restored (20261218235000), the developer-API section's CASE
reached a branch that had been unreachable behind them, and production went CRITICAL on
`active_company_id() coalesces, so a dead connection can inherit the browser company`.

It is a false positive. The check asked `like '%coalesce%'` over the whole function body, and
20261217040000 added a delegate arm whose `coalesce(claims ->> 'silo_delegate', '')` is a null-guard
on a claim STRING. The live function has no fallback at all: the integration arm answers
`(select g.company_entity_id from public.silo_api_grant() g)` and nothing else, so a revoked
connection resolves to NULL and matches no row, which is the behaviour the check exists to protect.

The branch now asks for the two shapes a real fallback takes — a `coalesce` that reaches a company
before it closes, and a `coalesce` opening an arm of the CASE. Checked against production three
ways: the live body is not flagged, the live body with
`coalesce((select g.company_entity_id …), (select p.active_company_id …))` substituted into the
integration arm IS flagged, and the old `like` flagged the healthy body.

The match is `~*`, not `~`, found in review cycle 1. `pg_get_functiondef` returns the body as it was
WRITTEN, so a fallback spelled `COALESCE(...)` in capitals walks straight past a case-sensitive
match — a false negative in the drift check, and the `like '%coalesce%'` this replaces had the same
hole. Both spellings are now checked against production: the uppercase fault IS flagged by `~*` and
is NOT flagged by `~`.

`supabase/verify_v2_schema.sql` is digest-pinned, so this is a deliberate base-file correction:
changed, re-frozen with `node scripts/check-shared-fragments.mjs --freeze`, digest committed beside
it.

**The lesson is the sequencing, not the regex.** A verify section is one CASE and stops at its first
match, so a finding can sit unreachable behind another for as long as that one is red — this is the
second time today. When a section goes green, read the next run rather than assuming it is finished.
