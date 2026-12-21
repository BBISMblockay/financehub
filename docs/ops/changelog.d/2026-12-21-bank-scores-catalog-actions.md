## 2026-12-21 — Scenario bank scores a catalog action's review as that action

`scripts/beacon-bank/score.mjs`: a review for a catalog action (`record_work` / `record_create` /
`record_edit`, carrying `values.capability`) now counts as that capability. Every such review had scored
as "other card", so correct reviews (create an ad idea, rewrite the outreach draft, tell the approver)
were counted as dead ends. F03 and M05 also accept `notify_payment_request` / `rewrite_outreach_draft`,
the catalog rows that do what they ask.
