## 2026-12-24 — SILO canvas — The home is each person's own desk

Everyone in a workspace got the same list in the same order, two checks could raise one problem twice, a $10 item could
sit above a $10,000 one, and one item could use up the day's looks.

- **One item leads, up to two follow**, the rest are counted. Each names a record, what is at stake and one step, is above
  the workspace's smallest amount, and is read again before it is shown.
- **What comes first is personal.** It starts from the person's department; "More" on an item or the ring changes it. The
  same choice on three days brings one suggestion, and nothing changes until they accept it. A preference orders, it
  never opens anything: a closed area says "Outside your access" and nothing else.
- **The ring is a compact dialog**, and My responsibilities lists every preference and where it came from.
- **Limits per person and per workspace**, with investigations and cost by person and day on the Billing tab.
- **A watch somebody paused stays paused in the background too.**

Only where `entities.meta.silo_findings` is on; elsewhere the home and the ring are as they were.

Files: `supabase/migrations/20261224060000_silo_personal_desk.sql`, `v2/today-findings.js`, `v2/today-findings.css`,
`v2/today-control.js`, `v2/today-ring.js`, `v2/today-canvas.js`, `v2/billing.html`. Tests:
`scripts/tests/silo-findings-database.test.mjs`, `scripts/tests/silo-today-background-database.test.mjs`,
`v2/tests/browser/today-findings.test.js`, `v2/tests/browser/ai-credit-billing.test.js`.
