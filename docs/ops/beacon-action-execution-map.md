# Beacon native action map: work, not destinations

**An action is not unlocked just because its page exists.** Map each operation to its current renderer, its actual executor, the accepted identity and inputs, and an observable result. Use the same operation when a user asks directly, opens a suggestion, or reviews a connected-source batch. Never let the model claim a result that the executor didn't return.

| Operation | Current surface / execution | Identity and result |
|---|---|---|
| Vendor invoice intake | Beacon inline shared Payment Request form, user-verified on Test Company | Source attachment, payee, reference, amount, type, due date. Suggestions don't overwrite corrections. |
| Submit AP request | Beacon inline, existing Payment Request controller | Explicit reviewed request; existing duplicate checks; request ID after the native submit. Not approval or payment. |
| Create customer invoice draft | This branch: Beacon inline, existing `stripe-invoice → create_invoice` | Verified customer in selected company, full line items, currency, terms. Native Stripe request identity survives retries. Draft reference only; no finalization or send. |
| Finalize / send / void customer invoice | Separate native invoice actions, not exposed by the draft panel | Distinct life-cycle transitions with different effects. |
| Save a catalog PO draft | This branch: Beacon inline, atomic native header + one catalog line | Verified factory and SKU, explicit positive quantity and unit cost, existing role and RLS. Returns draft reference; no pipeline/new-product side effects or mail. |
| Change PO expected arrival | This branch: native PO table update from Beacon | Exact PO, old and new dates; compare-and-set refuses a stale review. Returns confirmed date. |
| Email an existing PO | Existing approval runner and PO email card | Resolved PO, chosen recipient/channel, attach existing PO document; separate action from Save. |
| Confirm receiving | Native Shipments only | Exact receiving record, lines and separate stock impact. No claim of an inline action. |
| Create a personal SILO task | Existing `create_silo_task` native approval card | Private task assigned to caller, exact reviewed title, receipt from runner. |
| Change task stage | Existing `set_task_stage` approval action | Exact task and allowed stage; no external tracker substitution. |
| Draft/save a reusable report | Existing Beacon save and date-parameter handling | Stable report ID; no email or recurring delivery at save. |
| Schedule a report | Existing self-schedule action and native scheduler | Separate report ID, cadence, timezone and recipient review. |
| Affiliate code changes / ads / payroll / payment | Unchanged by this branch | Separate operation IDs, verification and controls required; no inference from read access. |

## Connected work batches

Use connector and native access to suggest what would help this person, not a hard-coded Gmail workflow. A buyer might see revised factory dates; AP might see invoices and duplicate matches; the same process can recognize a future source such as a shared drive.

1. Gather evidence with source identity. Resolve against accessible SILO records by exact PO number or vendor plus invoice number, not amount alone.
2. If exact document bytes are already attached and the relevant record fields did not change, omit the item. If the record exists and has a concrete change, show that record with the evidence and the proposed change. If identity is ambiguous, present the matches. Only propose a new record when its identity is sufficient and there is no match.
3. Use `beacon-intake-triage.mjs` as the pure classification layer. This branch does **not** connect it to Gmail, fetch any attachment, or schedule scanning. Those are separate integration and workflow enrollment steps.
4. A batch row can open the same action as a chat request: for example, PO-104 expected Jan 8 → factory says Jan 12 → review the existing PO → update that field. Don't generate a second PO to reflect a changed arrival.

Verification: unit tests cover role/workspace checks at the client boundary, exact matching, no-op/deduplication, explicit action boundaries and stale arrival updates. Branch CI must verify the database migration and edge deployment before Test Company testing with synthetic purchases/invoices.

## Page operation inventory for the next wiring pass

These are source-identified building blocks, not released Beacon tools. The menu starts discovery; the control or query proves the operation. Each row can be verified or wired independently.

| Suite and page | Operation | Source anchor | Result to require |
|---|---|---|---|
| Tasks · `v2/tasks.html` | Read assigned native work | `launch_tasks` read and assignee filter | Task ID, owner, status, due date, source |
| Tasks · same | Edit existing task fields | `launch_tasks.update(payload)` | Exact reviewed change on selected task |
| Tasks · same | Reorder task | `launch_tasks.update({sort_order})` | Ordering changed, not stage or assignment |
| Launch Calendar · `v2/launch-calendar.html` | Change launch fields | `launch_calendar.update(patch)` | Saved launch and changed fields |
| Launch Calendar · same | Add product readiness row | `launch_product_readiness.insert` | Product attached to the exact launch |
| Launch Calendar · same | Edit product readiness | `launch_product_readiness.update` | Not a new row or launch |
| Launch Calendar · same | Add launch asset | `launch_assets.insert` | Asset associated with selected launch |
| Launch Calendar · same | Add launch comment | `launch_comments.insert` | Comment receipt, attribution; no external send |
| Marketing Ops · `v2/marketing-ops.html` | Create campaign calendar item | `launch_channel_items.insert` | Calendar record, not a live ad |
| Marketing Ops · same | Update campaign calendar item | `launch_channel_items.update` | Exact item updated, not published |
| Shipments · `v2/shipments.html` | Find receiving drafts | `silo_receiving_pending_drafts` | Existing draft ID and evidence |
| Shipments · same | Create shipment booking | `shipment_bookings.insert` | Booking ID; not warehouse receipt |
| Shipments · same | Edit shipment booking | `shipment_bookings.update` | Verified date/carrier fields on selected booking |
| Shipments · same | Update incoming shipment | `incoming_shipments.update` | Existing shipment state, not PO or inventory update |
| Shipments · same | Confirm receiving | `silo_receiving_confirm_draft` | Exact receipt and inventory effect, not a booking change |
| Shipments · same | Reject receiving draft | `silo_receiving_reject_draft` | Rejected draft confirmed, not reversal of posted receipt |
| PO Costing · `v2/po-costing.html` | Capture landed cost bill | `landed_cost_bills.insert` | Cost bill record; not AP approval or payment |
| PO Costing · same | Allocate landed costs | `silo_allocate_landed_cost_bill` | Verified bill, selected allocation and outcome |
| Accounting · `v2/accounting-month-end.html` | Open period close view | `accounting-workspace.js` period selector | Selected month and close evidence; no posting claimed |
| Returns · `v2/returns-overview.html` | Read returns evidence | Returns overview reads | Source, period and scope; no refund issued |
