## Affiliate payout blocks: the two guards (20261213190000)

Every new affiliate table ends with `attach_affiliate_same_company_twins()`
and, if it carries `program_id`, `attach_affiliate_program_scope_triggers()`.
`20261213060000` called neither. `20261213190000` calls both, which gives
`affiliate_payout_blocks` its `(program_id, company_entity_id)` twin and its
three statement triggers, and `affiliate_attributions.blocked_rule_id` a twin
that inherits its sibling's `on delete set null`. It then raises unless all
four are present, because both functions are silent sweeps and a silent no-op
is how this went unnoticed after 20261213060000 and, before it,
20261203190000 / 20261203200000 for `affiliate_autopay_runs`.
