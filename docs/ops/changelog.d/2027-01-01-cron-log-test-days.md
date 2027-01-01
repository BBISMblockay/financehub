## 2027-01-01: the run log pruning test counts days, not months

- It measured a 31-day-old row with `age()`, which answers "1 month" and counts that as 30 days when the two dates are a
  calendar month apart, as on 1 January. It now subtracts the times. No product change.
