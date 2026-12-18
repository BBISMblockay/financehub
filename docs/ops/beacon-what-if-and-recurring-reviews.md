# Beacon what-if and recurring review proofs

One private canvas can be edited and reopened without recreating the chat. These are separate proofs on that foundation, not a claim that every type of build can run every connector or every action.

- **What-if:** Ask Beacon to build a calculator. It can use permitted SILO reads to find baseline inputs. Known inputs should say where they came from; unresolved inputs are left blank. Changing a number recalculates in the browser without another model request. “Show calculation” reveals the bounded math. Saving preserves inputs and formulas.
- **Recurring:** Open a saved private work item with follow-up rows and choose Schedule review. Pick daily or weekly, a local time and a time zone. SILO’s scheduler reads the latest saved version when due, records the open items in one private receipt, and advances to the next occurrence. Pause in Workflows → Recurring. It does not schedule recalculation of the calculator, query a saved report, send email, or call a connector.
- **Native versus connected:** SILO owns the workspace, sources, configuration, approvals and receipts. Connectors must be separately permissioned; a connector's existence is not authorization to run it. A reviewed one-time write should bind the exact approved inputs. Recurring read work should explicitly declare how it gets its latest authorized data.

## Acceptance before rollout

1. In Test Company ask for a calculator with two known inputs and one unverified input, then change a number. Verify exactly one model call before local recalculation. Confirm source labels and missing values, save, refresh, and reopen. No query should run just because a user edits an assumption.
2. Make a private work list, save it, and enable a time-zone-aware review. Edit the source before the next occurrence. The private receipt should use the new saved source. Replay the occurrence, expect one receipt. Pause, expect no new run. Revoke the owner's workspace membership in a synthetic fixture, expect no further preparation or access to receipts.
3. If a user asks to make a normal report, keep it refreshable; do not freeze its results as checkboxes. No production schedule or send should be used to show that these tests pass.
