## 2026-12-28 · On Deck retired

Blake: "yes kill un needed on deck costs and debt". In three months nobody approved a draft, while an hourly job kept
paying to write them.

- **Gone:** the page (its address now goes to Home), its menu row and Finance link, its Billing section and spending cap,
  the hourly drafting job, the `on-deck-prepare` edge function, 27 database functions, two triggers, its bells and its
  rows in the Open work report.
- **Kept:** every past draft and what it cost (`on_deck_*` tables, same readers), and the reviewed card approval that
  QuickBooks sync uses. Coding, approving and sending card activity is unchanged in Transactions and QuickBooks sync.
- **By hand after merge:** the pipeline deploys functions but never deletes one, so `on-deck-prepare` stays deployed,
  uncalled, until it is deleted in the Supabase dashboard; the drift check names it until then.

`20261228190000_retire_on_deck.sql`; `scripts/tests/on-deck-retired-database.test.mjs`,
`card-reviewed-approval-database.test.mjs` (was `on-deck-coding-database`).
