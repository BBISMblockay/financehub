## Today cash hand-off: unseen is not unconnected (20261215050000)

`silo_area_handoffs` cash → ap runs as the reader. Under RLS a role that cannot read `plaid_accounts` sees none, the same as a workspace with no bank, so the hand-off reads "cash not stated" in both cases and never "no bank connected".
