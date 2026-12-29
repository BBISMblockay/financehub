## 2026-12-29 — A build can look for replies about each of its rows

A grid whose rows were emailed about, such as late purchase orders, can now look in its owner's own
mailbox for each row's answer, on every Refresh and every scheduled run, and put it on that row: what
they wrote, the arrival date they gave and a link to the email. It only searches. It sends nothing and
changes no record, so a date found this way never moves a purchase order.

- `grid.replies` names the connection, three source columns (who was written to, the record's name, when)
  and the columns SILO writes in. `compose_silo_build` keeps it only where a mailbox search ran in that answer.
- What counts as an answer is the rule boards already use, moved to `silo-reply-match.mjs` so the page and the
  schedule share it: from an address the email went to, after it was sent, naming the record, and a date only
  when it is the one arrival date and no other order is named.
- What a person typed in a reply column stays. A mailbox that cannot be searched never holds the rows back:
  the run is stored as `partial` and says so, and Refresh says so.
- A shared build is only ever searched for by its owner.
