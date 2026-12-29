## Connected AI — new dashboard tools notification (20261229173800)

This data-only migration adds one personal informational bell event per workspace member with an eligible older active MCP grant. It checks the latest live grant per app slot, not just historical rows; skips grants authorized since the release, reports:write grants, paused writes, revoked, expired and idle connections, inactive profiles, and nonmembers. It neither creates nor replaces a grant and makes no RLS or schema changes. The existing personal-notification policy and event-key unique index prevent leakage or repeated events. Replays are idempotent; no new notice is required if nobody qualifies.

The Connect AI page renders an optional upgrade banner only for the signed-in person's eligible grants in the active company. Claude uses its existing connector settings link; other apps use already-documented connection steps. OAuth permission selection remains in the existing consent screen and is always opt-in.

Read-only production audience preview on Dec 29: seven eligible member-workspace pairs, two companies, including one in Süti. This is not a notification delivery or deployment receipt. Tests: scripts/tests/api-connections.test.mjs and scripts/tests/notification-bell-database.test.mjs (section J). Verify: verify_v2_schema.d/mcp_dashboard_upgrade_notice.sql.

Rollback: revert the UI and, if needed with authorized maintenance, resolve these release-specific bell rows (kind mcp.new_tools and event_key mcp-dashboard-tools-2026-12-22) using the existing resolved_at field. Do not revoke or change anyone's connector. A merge applies the migration; production approval/review remains separate.
