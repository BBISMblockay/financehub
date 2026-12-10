## 2026-12-09 — more rules, and only the ones that can tell the truth

Blake: the shipped list "doesn't tell us much of the flows. and seems light
compared to all available capabilities silo has", and it should cover what Ask
SILO does not have yet. Measured live first: **82 company-scoped tables carry a
status, stage or state column, and 7 of them have any action card.**

Added (migration `20261210030000`, data only — no table, no function, no new
authority): capabilities `set_ad_idea_status` and `set_launch_status`, and rules
`ad_ideas_stale_idea` (an idea nobody picked up in N days → retired),
`launches_planned_near_date` (still only planned with N days to go → assets
needed) and `bookings_booked_past_eta` (still only booked after the day it was due to
arrive → delayed, on the capability that already shipped).

Review cycle 1 caught that last one reading "with N days to go", which would
have offered **Delayed** for a container whose arrival is a week away and which
may be sailing tomorrow — a false delay, and exactly the honesty rule above. The
ETA must have GONE BY: a container still only booked after the day it was due
never left, which is unambiguous, and one already moving belongs to the shipped
`bookings_in_transit_past_eta` instead. Mutation `bookingfuture` restores the
forward-looking comparison and fails test AT.

**The list is deliberately shorter than the candidates, and the reasons are the
useful part.** Two honesty rules bound it: a card writes ONE declared column, and
a batch card writes ONE value to every record it covers, which must be true of
them once written. So:

| Rejected | Rows here | Why, and what it needs |
|---|---|---|
| `redo_returns`, `shopify_draft_orders` | 30,500 / 3,992 | Vendor-synced mirrors — `redo-sync-core.mjs` and `shopify-sync-core.mjs` upsert those rows, so a status SILO writes is overwritten at the next sync. A card that reverts overnight is worse than none. Needs a vendor write, or stays a flag |
| `card_transactions` uncoded | 6,054 | Not a column write: `apply_card_coding`, suggestions, splits, reclass staging and the ledger sync are the path. Needs the Run card kind |
| `incoming_shipment_drafts` pending | 78 | `state='rejected'` alone leaves `rejected_at`, `rejected_by`, `reject_reason` null and no trigger stamps them — a half-rejection. Needs a reject RPC |
| `affiliate_prospects` | 341 | Its RLS is `can_manage_affiliate_program(program_id)`, which judges the current session and cannot answer about a named person. A person-parameterised copy would be a second authority rule |
| `launch_channel_items`, `launch_tasks` | 123 | No next state that is true of a whole queue |
| `journal_adjustments` approved → posted | 13 | A posting, through `quickbooks_journal_postings`. Never a status write |

Two values the ad-idea card does **not** offer, both found by its own tests:
`live` (the table CHECKs that it needs named ads, so the card could only ever
fail) and `approved` (the "no card can approve money" test fails any declared
card offering an approval, and that guard is not widened for convenience).

Tests in `scripts/tests/ask-silo-actions-database.test.mjs` — 106 pass. **AS**
writes every value each new card offers and fails if the table refuses it;
**AT** runs all three rules against seeded rows and asserts each finds only what
its sentence says, and that every `becomes` is a step its capability offers;
**AU** reads the launch rule from two zones 26 hours apart. The fixture gained
`ad_ideas`, `launch_calendar` and `shipment_bookings` — the last one had been
declared since `20261209190000` without the fixture ever having the table, so its
shipped rule had never actually been run. Mutations `adidealive`,
`launchfinderday` and `bookingfinderstatus` each die on their own test.
