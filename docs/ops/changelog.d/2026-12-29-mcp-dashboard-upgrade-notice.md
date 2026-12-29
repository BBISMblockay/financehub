## 2026-12-29 — Connect AI — Tell existing connections when new tools are available

Older Claude and other MCP grants may run reports without knowing the Dec 22 dashboard-saving permission exists. Add a targeted personal bell notice and Connect AI banner with a genuine reconnect destination. Current access continues; the optional permission is never automatically granted, and users who already reconsented or paused writes are not prompted by this release.

Files: v2/api-connections.js, v2/settings-connect-ai.html, scripts/tests/api-connections.test.mjs, scripts/tests/notification-bell-database.test.mjs, migration 20261229173800 and its three Supabase fragments. Ten pure eligibility cases passed in a JS runtime and the inline script parsed; production SQL read-only preview identified seven target member-workspace pairs across two companies. Browser and full PostgreSQL fixture execution remain to be verified in CI / review. No production notification sent by this draft.
