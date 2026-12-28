## On Deck retired (`20261228190000_retire_on_deck.sql`)

**Removes** the `silo_on_deck_prepare` clock entry and its `silo_cron_jobs` row (run log with it), the triggers
`zz_notify_on_deck` and `on_deck_touch_launch_task`, the `on_deck` notification route, 27 functions, and the On Deck
rows and tie-out in the Open work report. Open `on_deck.*` bells are marked resolved, not deleted. Functions are dropped
without CASCADE, so an unknown dependent stops the migration.

**A draft in flight** when it runs is closed as `unknown` at its full $0.25 hold, as the hourly job closed an abandoned
one. `on_deck_attempts_none_open` then refuses any new reservation.

**Keeps** `on_deck_settings`, `_proposals`, `_attempts`, `_events` with every row; `on_deck_can_review()`, which their
read policies call; `card_import_batch_preview()` and `approve_reviewed_card_import_batch()`, which QuickBooks sync calls.

**Rebuild:** the migrations that created On Deck still run first and this one lands last (`post_merge.d/`), so a full
replay ends in the same place. It also creates `trg_launch_tasks_updated_at` where a rebuilt database lacks it, because
On Deck's trigger was the only one in the migrations keeping `launch_tasks.updated_at`.

**Verified by** the "On Deck is retired" check in `verify_v2_schema.d/on_deck_retired.sql` and
`scripts/tests/on-deck-retired-database.test.mjs`.

**Rollback:** revert the code, drop `on_deck_attempts_none_open`, then re-run the On Deck migrations listed in `apply_all_post_merge.sql`. No data is lost.
