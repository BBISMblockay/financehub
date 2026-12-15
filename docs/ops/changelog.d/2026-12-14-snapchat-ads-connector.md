## 2026-12-14 — Snapchat Ads connector

Snapchat Ads joins Google, Meta, TikTok and Amazon as an ad data source. Any
workspace signs in with its own Snapchat account; spend and performance land in
`marketing_kpis_daily` beside the other platforms and flow through Marketing
Overview, the Explorer and Attribution with no new report or page.

- `supabase/functions/snapchat-oauth-start` / `snapchat-oauth-callback` — the
  OAuth pair, shaped like Amazon's: CSRF state in `ad_platform_oauth_states`,
  the `mayConnect` admin check, the integration-token and two-step-login gates,
  and a `GET` availability probe so a deployment with no OAuth app shows no
  Connect button. Scope is `snapchat-marketing-api`, Snap's only Marketing API
  scope and read/write by its own design; nothing in this repo writes.
- `fetchSnapchatAdsRows` in `scripts/lib/ad-platforms-sync-core.mjs` — daily
  campaign rows from `/v1/adaccounts/{id}/stats`, **micro-currency divided**
  (1,000,000 = one unit, for `spend` and `conversion_purchases_value`), chunked
  into Snap's 31-day per-request cap, aligned to midnight in the ad account's
  own timezone, paged, campaign names joined from `/campaigns`. An account with
  no conversion source refuses the purchase fields: spend still imports and the
  partial import is reported rather than passed off as complete.
- `ad_platform_connections.snapchat_ad_account_id` and `snapchat_timezone`
  (migration `20261214240000`), both **granted to `authenticated` in the same
  migration** — see the 2026-12-01 Amazon incident.
- Sync now, the nightly, and the first-connect bootstrap all carry Snapchat; a
  connection is SKIPPED, never failed, while `SNAPCHAT_CLIENT_ID` /
  `SNAPCHAT_CLIENT_SECRET` are unset.
- Hidden behind the launch gate (`UNLAUNCHED_PLATFORMS`) until the OAuth app is
  created and proved; a workspace opts in through its own
  `entities.meta.beta_integrations`.
