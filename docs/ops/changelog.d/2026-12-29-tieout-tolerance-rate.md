## 2026-12-29 — Operations — The ad spend tie-out allows for a gap in Meta's own totals

"Ad-level spend agrees with campaign-level paid spend" allowed a flat $1, and Meta's own ad-level totals run a
few parts per million below its campaign totals, so a large enough spender failed every night. The check now
allows $1 or 0.01% of spend, whichever is larger. Every other tie-out is unchanged. Migration
`20261229001000_tieout_tolerance_rate.sql`; no edge function.
