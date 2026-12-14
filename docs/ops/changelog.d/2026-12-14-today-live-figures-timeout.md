## 2026-12-14 — Today: the live sales band now draws

- The shipped sales pulse took 8.5 s as a signed-in reader, past the API's 8 s cancel, so the band never
  appeared on production. Its day bounds now come from scalar subqueries the index can use, not a CTE
  joined into the scan: 21 ms, same figures (migration 20261214200000).
- A first read that fails now draws the band with "Could not be read just now." instead of nothing.
