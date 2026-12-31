# Beacon: a real mailbox and a second person

One real vendor-style email, opened from one person's own Gmail, raised as a bill by them, approved by someone else, and
stopped before bill pay. For a workspace that allows the scenario bank (`entities.meta.scenario_bank = 'allowed'`).

**What tests already cover, with stand-ins:** `invoice-steps`, `email-links` and `workflows` in
`scripts/beacon-bank/live/` play these steps on the live page, with invented emails and a bank test user approving
through the database. They prove the steps, not that a real mailbox and two real people can do them.

`scripts/beacon-bank/proof.mjs` reads what SILO recorded and says whether it happened. It presses nothing, signs in as
nobody and sends nothing. Its workflow is **Beacon two-person proof**, by hand, once it is on `main`. It needs Blake's
go-ahead to run, like any workflow that reads production.

## Who

- **Person 1** has their own Gmail connected in this workspace.
- **Person 2** is somebody else, on their own login and device, with the right to approve bills. Never person 1 signed
  in as them, and never a `bank-` user.

## Steps

1. Run the workflow with the workspace id alone. Every line should say `pass`.
2. A small made-up invoice PDF reaches person 1's Gmail, sent by a person: "TEST" in the vendor's name, a number SILO
   does not have, the word "invoice" in the subject, from another address (the workflow leaves out mail from yourself).
3. Person 1 opens the canvas (`/v2/today.html?canvas=beacon`) in this workspace, and under What SILO watches turns on **Vendor invoices**. It reads the
   last two days when it next runs (daily at 07:00).
4. Person 1 opens the email's row, checks nothing in SILO matches, adds the bill from the PDF and presses **Submit to
   AP**. Submitting emails the usual confirmation. The row should then say "Chosen by you" and "Waiting for approval".
5. Person 2 signs in as themselves, switches to this workspace, asks SILO on the canvas to approve that invoice number,
   checks vendor, amount and due date, and presses **Approve**. Not in Request Manager: that is a different button.
6. Person 1 sees one "was approved" notice in the bell, and the row says "Approved" and "Not sent to bill pay".
7. **Stop.** Do not send it to bill pay or mark it paid.
8. Run the workflow again with the bill's id (in the notice's link, after `request=`). Do this before cleaning up:
   deleting the bill, the tracker or the notice removes the proof.
9. Both people say, in their own words, that they each did their part. No record can show that two logins are two people.
10. Person 1 turns the workflow off. Removing the test bill is a separate decision.

## Reading a FAIL

| Line | Usually |
|---|---|
| that email was opened in their own Gmail… | The row was typed in, or the bill was raised before the row had its text |
| it was approved once, and whoever raised it was told | One person did both: SILO writes no notice for your own approval. Or `bill_approved_notice` is off |
| they pressed Approve on the canvas… | It was approved in Request Manager, or approved twice |
| nothing went to bill pay | Somebody sent it. Tell Blake |

## What SILO does not do

Nothing stops the person who raised a bill from approving it, if they may approve bills:
`beacon_approve_payment_request` and the `payment_requests` update policy do not compare the two. This proof shows that
two people did it, not that SILO requires two.
