# Beacon: native SILO capability map

Start from what the person is trying to do, then select an authorized SILO surface. An outside connection is an explicit destination, not a substitute for native work. This is an inventory of **known paths/limits**, not a promise that all the actions below can be performed through Beacon yet.

| Intent | Existing SILO source or surface | What Beacon should do |
| --- | --- | --- |
| What am I assigned? What is Brett working on? | Open work saved report; Task Manager `launch_tasks.assigned_to_user_id` and visible status/due dates; launch initiatives and payment requests also have ownership/assignment | Check native sources first. Resolve a unique, visible person; do not infer actual activity from assignments or a broad employee activity log from one connector. |
| What did they actually complete or change? | Visible task `completed_by` + timestamp; permitted payment-request activity `created_by` + timestamp; SILO action receipts | Name the event, actor, date and source; state unavailable sources and distinguish created, assigned, completed and paid. No hidden records or people-ranking. |
| Create a task | SILO Task Manager and existing task row permissions | First native card proposes a private task assigned to the caller, then creates once under existing permissions and shows a receipt. Team assignment, dates, and project links are separate explicit fields, not inferred in the first path. |
| Move an existing task | Existing `set_task_stage` action | Reuse existing approval and allowed stage values; show the exact task and change. |
| Put an issue in Linear | Existing connected tracker / tool approval flow | Only when Linear is explicitly requested, connected and permitted. Don't redirect a generic task request to Linear. |
| Draft from a received vendor invoice | Existing `file_invoice_as_payment_request` is a payment-request flow, not customer invoicing | Verify the Beacon upload/receipt path before offering it as live; do not confuse it with drafting or sending a customer invoice. |
| Draft a customer invoice | Separate AR workflow; not established by the vendor-invoice action | Check the native accounting surface and verified actions; don't imply Beacon can create or send it without a proven path. |
| Notes, ad hoc trackers, user-created files | Training notes are not a user-editable notepad | Add private, reopenable canvas objects separately; don't repurpose training or send them to an outside tracker. |

Release proof for the first native create action: Test Company only, create a plain-title card, verify no task before approval; approve and verify the exact private row plus receipt; repeat the same approval and verify one row; test wrong workspace, another user, stale card and blocked task insert without a receipt. Separately test a question about a synthetic person with native SILO activity and no Linear results, and an explicit Linear-only question.
