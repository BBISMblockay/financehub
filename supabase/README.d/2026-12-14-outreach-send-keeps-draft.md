## Outreach send keeps its own draft (20261214235000)

`affiliate_outreach_mint_signup()` sets the transaction-local setting
`silo.outreach_minting_prospect` while it creates the 'invited' membership, and
`affiliate_outreach_close_when_joined()` leaves that prospect's drafts open.
Every other close is unchanged. No data is repaired by the migration.
Test: `scripts/tests/outreach-send-keeps-draft-database.test.mjs`.
