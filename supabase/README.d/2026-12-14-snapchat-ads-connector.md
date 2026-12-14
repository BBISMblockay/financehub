## Snapchat Ads (20261214210000)

`ad_platform_connections` gains `snapchat_ad_account_id` (Snap's ad account
UUID) and `snapchat_timezone` (the account's IANA zone). The zone is a column
rather than a key in `meta` for the same reason `amazon_region` is: the nightly
reads it on every call, because Snap refuses a day-granularity stats request
that is not aligned to midnight in the ad account's own timezone, and a wrong
value imports the wrong days without failing. Both columns are granted to
`authenticated` in that migration — `ad_platform_connections` grants SELECT per
column, and one ungranted column empties every ad card on
`/v2/integrations.html`.

The platform CHECKs on `ad_platform_connections` and `ad_platform_oauth_states`,
`sync_jobs.job_type` (`snapchat_ads_kpis`) and
`integration_bootstrap_jobs.integration` each gain one member. No new table:
Snapchat lands in `marketing_kpis_daily` like every other ad platform.
