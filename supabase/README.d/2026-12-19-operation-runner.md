## Operation runner (20261219020000)

A catalog row whose service is a SILO database function (`rpc`) or edge function (`edge`) runs through
`silo-action-run` with no code of its own. Approval asks `silo_operation_may_run` (member of the active
workspace, row on, nothing owed, the row's gate passes for that person). The runner calls the row's
`service_ref` as the caller with only the argument names the row declares, claims the card first
(`silo_action_run_start`), and settles one receipt. `service_args` are fixed edge arguments that win over
the card. The `silo_operation_service_valid` trigger refuses switching a row on unless its service is
real, callable by `authenticated`, not an action/runner internal, and takes the declared arguments.
