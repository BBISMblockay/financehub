## 20261214220000_bootstrap_dispatch_any_ad_platform

`reserve_bootstrap_dispatch(uuid)` no longer names the ad platforms. The row's
own `ad_platform_connections.platform = integration_bootstrap_jobs.integration`
is the test, so a new ad platform can reserve its first dispatch with no change
here. Everything else is unchanged: Shopify, Redo and Klaviyo keep their own
clauses, the two-minute throttle stands, the Meta lease check stands, and the
grant is still service_role only.

Checked by `supabase/verify_v2_schema.d/bootstrap_dispatch_any_ad_platform.sql`,
which reports CRITICAL if a platform list reappears in the function body.
