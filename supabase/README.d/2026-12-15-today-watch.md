## Today: watch or not (20261215120000)

- `silo_today_watch_offers` -- a drafted watch per area: plain-word rule, the check it becomes, and a
  12-week backtest query. `company_entity_id` null = shipped; a workspace row with the same
  `offer_key` overrides it. Read-only to `authenticated`.
- `silo_today_watch_start(p_offer)` -- admin of the active company; inserts the offer's check into
  `silo_today_checks` with `origin = 'person'`, key `<offer_key>.w<company prefix>`.
- `silo_today_watch_stop(p_check)` -- admin; switches off only a `origin = 'person'` check of the
  active company. Shipped checks are never stopped workspace-wide, only paused per person.
- `silo_today_watch_mutes` -- a person's own pause (`until` timestamp, `infinity` = stopped for them).
  Only `until` is updatable.
