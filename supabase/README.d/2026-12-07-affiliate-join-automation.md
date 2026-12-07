## 20261207200000_affiliate_join_automation.sql — joining without a person in the middle

Blake 2026-12-07, on applications sitting in the Applied list until somebody pressed Approve:
*"need more auto queued if signed up via invite"*, then *"yes go without adding a bunch of user
needed steps"*. So **one** switch, off by default, and one quiet email.

- `affiliate_programs.auto_approve_applications` (default false). Who joins a program is the brand's
  call, so no existing program changes behaviour on apply.
- `affiliate_portal_auto_approve(company, prospect)` — service role only, called by `affiliate-portal`
  straight after `affiliate_portal_apply` with the prospect id that call returns. It creates the
  invited affiliate, mints a 14-day signup token and **returns the raw token once** (only its SHA-256
  is stored) for the function to mail, because only the function knows which host the link points at.
  Its refusals are the point of it, each one a case a person reviewing would have caught:
  `not_an_application` (the row's source is not `applied` — a creator a SEARCH found is never
  auto-approved, and the on-conflict branch of `affiliate_portal_apply` means an applicant can reach
  such a row by submitting its profile URL), `already_decided`, `suppressed`,
  `already_an_affiliate` (any record for that email in that program, so an ended partner is not
  re-invited by a form), `not_automatic`, `no_email`.
- `affiliate_claim_payout_detail_asks(limit)` — service role only, claimed-then-sent like
  `affiliate_claim_status_notices`: the active reps who joined over three days ago on a
  `paypal_payouts` program with no payout email, stamping `affiliates.payout_ask_at` inside the same
  statement so a re-run asks nobody twice. `affiliate_notifications.kind` gains
  `payout_details_request`. A program that pays by hand has nothing to collect and is left alone.

Additive. Applies on merge, with `affiliate-portal` and `affiliate-invite`; checked by the
`Affiliate joining without a person in the middle` block in `verify_v2_schema.sql` and by
`scripts/tests/affiliate-join-automation-database.test.mjs` (real PostgreSQL, seven mutations).
