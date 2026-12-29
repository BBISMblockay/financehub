## 2026-12-29: Employer benefits beside pay in the compensation review

- **Import benefits** on the review page reads an enrollment CSV in the browser. Only plan, tier, status, months and monthly cost are sent; the server refuses any other field. Names that differ are confirmed before saving. An import replaces the one before it.
- The roster, person page and CSV export show employer benefits and total compensation. The maximum 401(k) match is its own line and counts in both, never in base pay. Someone the file doesn't cover shows "Not on file", never $0. A benefit with no election or no cost in the file is "Not on file" too, and that person's total is marked partial.
- The import fills in the medical choice for each letter, matching the plan by price against the cycle's rate table. A choice a reviewer made by hand is kept.
- Who can open the review is unchanged.
