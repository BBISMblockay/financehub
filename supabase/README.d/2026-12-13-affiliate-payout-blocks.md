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
restores exactly what the order had. Commission already claimed by an
APPROVED, exported or paid payout is never clawed back: that order keeps its
basis and its money and only carries `blocked_rule_id`, which Studio shows as
"Approved before this rule". A DRAFT payout is a proposal nobody has signed,
so a draft-held order blocks like any other and the reversal is appended;
`affiliate_approve_payout` then refuses that stale draft ("void it and build
again"), exactly as it already does for a refund landing after a build.

Deleting a rule RELEASES what it blocked, in a `before delete` trigger
(`affiliate_payout_block_release_on_delete`), because the basis shape check
requires a `blocked_source` row to name its rule: without the release the
foreign key's `on delete set null` would break that shape and a rule that had
blocked anything could never be deleted. The trigger also calls
`affiliate_accrue_commissions` over the exact dates it released, per program:
a delete is not bounded by a date range the way switching a rule off is, so an
order blocked months ago would otherwise get its earning basis back while the
caller's 45-day accrual never reached it, counting as the rep's revenue with
its reversal still standing in the ledger.

`affiliate_apply_payout_blocks(program, from, to)` is the pass; the nightly
commissions run calls it between `affiliate_resolve_attributions` and
`affiliate_accrue_commissions`, and Studio calls it when a person presses
Apply. It is re-derived from the current rules on every call.
`affiliate_payout_block_candidates_v` lists the channels, hosts, journey
sources and utm sources actually seen on attributed orders, with what they are
worth and whether a rule already covers them.
