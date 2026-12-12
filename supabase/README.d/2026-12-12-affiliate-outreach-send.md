## Affiliate outreach sent from the person's own mailbox (20261212010000)

`send_affiliate_outreach` is a capability beside `send_po_email`. A card targets one
`affiliate_outreach_drafts` row; approval checks `silo_action_may_send_affiliate_outreach`
(the approver's own session, a manager of that program, the message still waiting and
still without a link). `silo-action-run` then: run start, `silo_action_outreach_claim`
(mints the sign-up link once), the person's own connected sending tool,
`silo_action_outreach_mark_sent` with the mailbox's message id. A send that certainly
did not happen hands the link back with `silo_action_outreach_release`; an unknown one
keeps it. Schedules never send outreach.
