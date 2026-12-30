## 2026-12-29: SILO counts the days a tracker's email gives

- A deadline given as a count ("within 3 days", "in 5 business days", "net 30") is now counted from the day the message was sent by SILO itself, weekends left out for business days. The model only points at the words. Before, a wrong sum left the cell blank. A range, a part of a day, or a count from some other day ("30 days after delivery") stays blank, and so does a count in a row that does not say when its message was sent.
