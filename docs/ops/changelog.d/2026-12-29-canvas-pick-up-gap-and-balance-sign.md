## 2026-12-29: Room above "Pick up where you left off", and a balance below zero reads right

The heading has the same space above it as "Needs your attention". The bank check says "The bank balance
is -$1,000" where it said "The bank holds $-1,000"; when it fires is unchanged
(`20261229184000_silo_today_bank_balance_sign.sql`, the offer and every watch already started from it).

`today-canvas.js` had a rewrite of that sentence keyed on the offer's own key. A started watch carries the
workspace in its key, so it never matched one, and it is gone.
