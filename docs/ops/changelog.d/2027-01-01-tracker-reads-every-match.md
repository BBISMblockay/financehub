## 2027-01-01: a tracker of recent mail reads every match

- A scheduled tracker of recent mail (Vendor invoices among them) read at most 200 emails of "the last two days" a run, and
  never came back for the rest. It now reads on from where it stopped: new mail first, then what is left, a few pages a run,
  with its place saved together with the rows. Saved trackers need no change.
- A full tracker (2,000 rows) dropped its oldest rows to make room for new ones, open and linked rows included. It now drops
  nothing, and says "Full: 12 not added"; the rest is added once there is room.
- A day with no matching mail was recorded as failed where the tracker named the list to read. It is a clean run.
- A run whose rows could not be saved is now recorded as failed.
- One email that comes without its subject, or that cannot be read, no longer holds up the others: it has a row, and the run
  says so.
- A connection signed in again to another account is noticed by its mail, and that account's recent days are read.
- What is left is read again from its beginning until one run reaches its end, so mail deleted or answered between two runs
  does not make it skip others. A row removed from the tracker comes back if its stretch is still being read.
- Not proven: a real mailbox. Gmail's exact-second search is tested with made-up mail only.
