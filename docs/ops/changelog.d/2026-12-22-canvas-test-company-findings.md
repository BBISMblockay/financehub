## 2026-12-22 — Canvas fixes from Blake's Test Company run

- After an approved change, the rows under the answer are read again, so a PO moved to Shipped no longer shows Confirmed beneath its receipt.
- `notify_payment_request` is named for what it sends, the requester's paid confirmation (migration 20261222020000). It was labelled "Tell the approver or submitter", so it was offered for "ask Finance to approve" and always refused. A refused function call now shows the server's reason, not "Edge Function returned a non-2xx status code". Bank scenario F03 now scores that action as wrong.
- A follow-up asked from a board (e.g. "Overdue POs") keeps a back button to the board, drawn as it was.
- The header Workflows icon has a size, so it no longer draws blank.
- An outside result (e.g. a Linear issue) is linked once, as "Open in linear.app", not printed again beside its link. When a second card for the same tool is held back, SILO no longer promises the others will follow.
