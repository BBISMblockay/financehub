## 2026-12-10 — Demand plan: the first look on a phone

Fixes from Blake's first visit to the live tab.

- A title already out of stock read "runs out in -1 days". It now reads "is out of stock
  now", and a cover column never prints a negative day count. An arrival the next day says
  "tomorrow" rather than a date the buyer has to count against today.
- A buy row showing cover left ("642 on hand, 77 days of cover") read as a contradiction
  beside ORDER NOW. It now says what makes it a buy: "against a 90-day lead".
- START PO on a title no past PO names a factory for used to refuse and send the buyer to
  the PO Builder to start again. It now asks for the factory on the spot, from the
  workspace's own `factories`, and writes the draft against the one they pick.
- Pressing a section (Buy list, At risk, Settings…) scrolls it into view, so on a phone the
  press is not silent.
- The breadcrumb said WORKBENCH while the page is called Inventory Manager.
- Review cycle 1: a title with no factory was counted as a second factory, so one known
  factory plus one unknown title was refused as a conflict and never reached the picker.
  A missing factory is now a missing one, and the picker offers the factory the rest of
  the selection already uses.
