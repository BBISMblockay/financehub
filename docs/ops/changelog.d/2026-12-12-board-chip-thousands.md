## 2026-12-12 — A follow-up chip on Today reads 21,596, not 21596

The strip that shipped with `20261211230000` built its counts with a bare
`count(*)`, so on Baseballism the last chip read "21596 products with no unit
cost" beside evidence rows whose numbers all go through
`to_char(..., 'FM999,999,999')`. One page, two ideas of what a number looks
like. `20261212000000` re-declares the block with every count grouped, and the
database suite now fails on any chip label carrying an ungrouped run of four
digits (mutation `barecount`).
