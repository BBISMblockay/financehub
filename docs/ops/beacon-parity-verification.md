# Beacon execution parity: how to tell what is live

The original audit covered 71 operations. The reconciled [operation inventory](beacon-capability-inventory.json) records the native surface, API/MCP capability, approval conditions, and proof criteria separately. It is a worklist, not an authorization table. A grouped old row can have two independent proof obligations (for example find a report vs monitor it). A link, button label, backend tool definition, passing unit suite or successful deploy alone is not user-facing proof.

## Keep one contract per operation

1. Preserve the native operation's tenant, actor, permissible inputs, side effects and result. Reuse the native handler and role/scope rules; don't drive a page through an iframe or put a broad MCP token into the browser.
2. Resolve an authorized record from evidence. If a credible match exists, review that record and what changed, rather than drafting another copy.
3. When the operation changes state, review the exact intended arguments; carry the same request identity through retry; verify the native result. Draft/save/send/approve/pay are distinct actions.
4. A saved workflow is reusable intent. Background prepare is separate from execution. A read/prepare grant cannot approve any proposal; revoke/expiry must stop new work. Do not infer standing permission from a tool connection, saved workflow, one approval, or an audit row. Current standing behavior is documented as prepare-only unless an actual narrow grant and executor are shown.

## Test and record proof

Use Test Company, synthetic references and matched environment versions. Record the deployed SHA only when the eligible Pages, Edge and migration components are verified coherent. For one scenario, all needed checks share a scenarioId; identify proof by a verified link or checkout-approved evidence reference, never paste secrets or source invoice contents. The script checks attestations, not the correctness of a receipt supplied to it.

Example: inspect the proof obligations with `node scripts/beacon-parity-report.mjs <verified-deployed-sha> <test-evidence.json> [operation-id]`. An empty JSON array reports only unwired/absent/unverified. A proof object has `operationId`, `revision`, `surface: "beacon"`, `tenant: "test_company"`, `scenarioId`, `kind`, `status` and `reference`.

- AP: same reviewed synthetic source, same file and fields in the saved request, before/after state, one request on retry; not a payment.
- AR: disconnected or mismatched workspace fails before create; a single connected test-mode draft and exact receipt on retry; no finalize/send.
- PO: one header and line; invalid selection or permission must leave neither; retry cannot create a second record. Arrival updates require exact record and old date; stale updates must leave the new date untouched.
- Scoped writes: check zero side effect before approval, approve one reviewed action, re-read the field, and show an auditable result. Wrong workspace and non-authorized roles fail.
- Connected batch: fetch the actual authorized file, preserve provenance, match existing records, skip duplicate contents, separate proposed changes, and verify per-record results.
- Background: verify explicit opt-in, exact scope, one received output, no side effect from a saved draft, and expiry/revocation.
