## 2026-12-16 -- Today: new-customers watch reads through its index

The new-customers offer bounded a timestamptz column with DATE values, which Postgres does not use as an
index range, so a member's first read scanned every customer row (12-25 s, past the 8 s timeout). The
bounds are now timestamptz: about 0.2-0.6 s as a member. Migration 20261216120000.
