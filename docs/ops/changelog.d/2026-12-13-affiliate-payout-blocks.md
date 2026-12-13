## 2026-12-13 — Affiliate payout blocks: a leaked code stops paying

A workspace can now list the sources whose orders never pay an affiliate
commission and never count toward a rep's generated revenue — a sales channel,
a referring host, a journey source, a utm source, or an auto-applied discount
link. The rules are data (`affiliate_payout_blocks`), per workspace and
optionally per program, and every rule ships switched off;
`silo_coupon_source_catalog` is SILO's starter list of coupon, cashback and
browser-extension sources that a person copies in.

A matched order keeps its record and its reason — Studio and the rep's own
list show "Not paid: coupon site" with the matched source — and stops paying:
basis `blocked_source`, a base of zero, and the nightly accrual appends the
reversing delta. Commission already approved for payout is never clawed back; that order
is flagged "Approved before this rule" instead. Last click decides unless a rule
asks for any touch, so a rep whose shopper merely passed a coupon site
mid-journey keeps the credit. Switching a rule off restores the exact basis and
base of every order the nightly sweep still reads.

Setup → Payout blocks holds the rules, what each has held back, and the
sources seen on attributed orders that no rule covers yet.
