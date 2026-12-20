## 2026-12-19 — Turn a SILO action off by role or department

`silo_operation_switches` (20261219060000) is workspace data: each row turns actions OFF for the people it matches, and never on. Columns left blank match everyone: `capability` (one action), `suite` (an area), `membership_role` (role in this workspace), `department` (`profiles.department`, case ignored). Only an owner_admin of the active workspace may add or remove one.

It holds in three places. The catalog never offers the action. No card for it is raised or approved (trigger on `silo_action_requests`). No canvas field save for it is kept (trigger on `beacon_field_receipts`, which rolls the save back).

`20261219061000_catalog_honours_switches.sql` redefines `silo_operation_catalog` so an action switched off for the caller reads `allowed = false` (and so not runnable).
