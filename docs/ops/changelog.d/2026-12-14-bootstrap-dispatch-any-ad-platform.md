## 2026-12-14 — A first import can start now for any ad platform

`reserve_bootstrap_dispatch()` listed the ad platforms by name
(`j.integration in ('google_ads','ga4','meta_ads','tiktok_ads','amazon_ads','search_console')`),
so Snapchat Ads — queued by its own plan and accepted by the queue's CHECK —
could not reserve a dispatch. The connect answered "Snapchat Ads import is
already requested or running" while nothing ran, and the job waited for the
*/15 cron: the exact failure 20261204143000 was written to fix (2h14m, measured
on Amazon).

The list was never load-bearing. The clause's real test is the join that
follows it, `c.platform = j.integration`; a row in `ad_platform_connections`
whose own platform column equals the integration **is** an ad platform, and no
other integration can collide because `'shopify'`, `'redo'` and `'klaviyo'` are
not values that column accepts. Migration `20261214250000` drops the list and
keeps every other condition — same table, same `is_active` + `sync_enabled`
requirement, same two-minute throttle, same Meta-only lease. The next ad
platform needs nothing here.

`scripts/tests/bootstrap-dispatch-reservation.test.mjs` now derives the
integrations it seeds from `BOOTSTRAP_PLANS` instead of asserting a hardcoded
count of 9, which is what let the gap through.
