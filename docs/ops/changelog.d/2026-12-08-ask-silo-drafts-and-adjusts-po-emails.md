## 2026-12-08 — Ask SILO drafts, adjusts and sends a purchase-order email itself

**Why.** "Draft email for latest po" was answered "needs to be queued again first ... not something I
can set up here". Blake: "ask silo should train up and know how to queue the po email itself, adjust
draft as needed and send accordingly."

**What.**
- The model's `propose_po_email_send` no longer demands an email a person queued and arguments the
  model built. It names the purchase order and hands the ask to the runner's draft (`mode: 'draft'`),
  which already composed from the PO and the factory's contact, queued under the person's own
  permission, built the arguments from the mailbox's published schema and checked the recipients.
  The chat writes no PO email card of its own any more.
- `changes` (`to`, `cc`, `subject`, `body`) on that draft: saved to the queued email as the person,
  under the queue's own update policy and judged by the row that came back; the card is then built
  from the saved row. The person's own waiting card for that PO is withdrawn first, because it
  carries the old wording. `silo-action-run/po-email-changes.mjs` decides what a usable change is.
- "the latest PO" names the newest purchase order the person can see, in the runner (`resolvePo`)
  and in the matcher (whole message only), so that request costs no model round.
- The PO email card shows the subject and the message that will be sent.

**Tests.** 7 new runner tests in `draft.test.mjs` (five guard removals fail it, run by hand),
`po-email-changes.test.mjs`, 5 executed handler tests, the matcher's own, 3 browser checks with a
markup mutation. `scripts/tests/ask-silo-actions.test.mjs` now pins that both recipient checks are the
runner's and that the chat builds no card for this.
