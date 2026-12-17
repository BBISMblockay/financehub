## 2026-12-17 — Today, working while you're away (20261217040000)

* `silo_delegate_grants` — one live grant per person, workspace and purpose
  (`today_background`): the declared tools it covers, `expires_at` (1–30 days,
  default 14), `revoked_at`. Written only by `silo_delegate_grant_start()` /
  `silo_delegate_grant_stop()`; read by its owner in the active company.
* `silo_delegate_tools` — the reads a grant may use, as data: one SELECT per
  tool with `{{company}}` and `{{record}}`. Shipped rows have a null company; a
  workspace row with the same key overrides.
* `silo_bg_sources` / `silo_bg_events` — which tables are watched and the
  content-changed facts on them (digest of the watched columns; the same fact
  twice is one event, a changed fact supersedes the older one).
* `silo_bg_work` — what SILO prepared for one person from one event. Readable
  only by that person, in that company, while `silo_delegate_grant_live()`.
* Runner functions (`silo_bg_claim`, `silo_delegate_read`, `silo_bg_prepare`,
  `silo_bg_release`) are `service_role` only. `silo_delegate_read` is SECURITY
  INVOKER and drops to `authenticated` with the grant owner's claims before it
  runs the declared SELECT through `chat_run_readonly_query`, so the owner's RLS
  decides every row. `active_company_id()` honours the grant's company only for
  the same user and only while the grant is live.
* Cron `silo_today_background` every 2 minutes → edge function
  `silo-today-background` (no JWT, `x-silo-cron-key`). Daily cap per workspace:
  `entities.meta.today_background_per_day` (default 20).
