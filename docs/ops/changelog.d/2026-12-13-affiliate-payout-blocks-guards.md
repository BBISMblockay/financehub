## 2026-12-13 — the two guards the payout blocks table was missing

`20261213060000` added `affiliate_payout_blocks` and
`affiliate_attributions.blocked_rule_id` without ending in
`attach_affiliate_same_company_twins()` and
`attach_affiliate_program_scope_triggers()`, so the production check reported
CRITICAL (an affiliate reference with no same-company twin, which lets a row
point at another company's program) and BROKEN (an affiliate table with a
program and no scope guard, which lets a definer RPC write across programs)
within the hour of the merge. `20261213190000` calls both and refuses to apply
unless all four guards are then present. No rule was ever on and no order was
ever blocked, so no payout or revenue number was affected.
