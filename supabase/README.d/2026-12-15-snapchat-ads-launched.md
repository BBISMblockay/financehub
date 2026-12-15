## Snapchat Ads launched for every workspace (2026-12-15)

No migration. `UNLAUNCHED_PLATFORMS` in `v2/integrations.html` is empty, so
`entities.meta.beta_integrations` no longer gates any card. The column itself
stays in use: it is what lets ONE workspace try the next connector while it is
still hidden from the rest.

`/mnt/project-files/snapchat-ads/enable-snapchat-for-your-workspace.sql` is no
longer needed for Snapchat and does no harm if it was already run.
