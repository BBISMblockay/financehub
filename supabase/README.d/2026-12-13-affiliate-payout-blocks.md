## Affiliate payout blocks (20261213060000)

`affiliate_payout_blocks` holds the sources whose orders never pay an
affiliate commission and never count toward a rep's generated revenue: a sales
channel, a referring host, a journey source, a utm source, or a marker in the
landing page. One row per rule, per workspace and optionally per program, so
no company's channels and no coupon site appear in code. Every rule ships
`active = false`.

`silo_coupon_source_catalog` is SILO's starter list, with no company id and no
automatic effect: Studio copies rows from it into a workspace's own rules,
switched off.

A matched order becomes `affiliate_attributions.basis = 'blocked_source'` with
`commissionable_cents = 0` -- zero, not NULL, because accrual skips an unknown
base and a NULL would leave commission already accrued payable for ever. The
previous basis is kept in `blocked_prior_basis`, so switching the rule off
restores exactly what the order had. Commission already claimed by a payout
that is not void is never clawed back: that order keeps its basis and its
money and only carries `blocked_rule_id`, which Studio shows as "Paid before
this rule".

`affiliate_apply_payout_blocks(program, from, to)` is the pass; the nightly
commissions run calls it between `affiliate_resolve_attributions` and
`affiliate_accrue_commissions`, and Studio calls it when a person presses
Apply. It is re-derived from the current rules on every call.
`affiliate_payout_block_candidates_v` lists the channels, hosts, journey
sources and utm sources actually seen on attributed orders, with what they are
worth and whether a rule already covers them.
