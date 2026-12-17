## 2026-12-16 — Affiliate Studio: statuses in place

- Discovery and Find creators ▸ customer finds keep a pressed row where it was, showing its new status, until the filter or tab changes. Nobody hops between lists to see where a person went.
- Not a fit on a customer find has an Undo on its row.
- Customer finds gain an All chip and a Stage column (Likely, Check, Under the bar, Reaching out, Archive).
- A kept row is re-read on every reload, never shown from a copy, so a customer erased since drops out.
- A kept label is dropped on reload when the stored find disagrees with it, so Do not contact never reads Not a fit.
- Hunt outreach checks each selected find’s current stage; archived finds are skipped without drafting or reopening them. Restore remains separate.
- Static files only. Mutations: discnotkept, custnotkept, custnoundo, custallnarrow, keptredacted, keptstalelabel, reacharchive. The v2 test harness now evaluates `col.not.in.(…)` inside `or()`.
