## Today: forward to bill pay only after a person approves (20261215080000)

`payment_request_claim_forward` now answers `unapproved` for any bill whose
`workflow_status` is not `approved`, against the locked live row, so a Today
forward (`once: true`) never sends a bill no person approved. The Money owed
drill offers `forward_to_bill_pay` only on approved bills, and a forward whose
delivery is unknown reads amber even on an approved bill. The drill edits are
replaces on the shipped text that skip when already done and raise on an
unexpected shape. Request Manager's own forward is unchanged.
