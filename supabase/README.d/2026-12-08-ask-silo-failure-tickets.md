## Ask SILO failure tickets (20261208070000)

Blake, 2026-12-08: "If ask silo fails or can't deliver a request that should be a ticket placed
back to us and Claude code as something to review fix or debug."

**`silo_chat_failure_tickets`** -- one row per distinct failure, platform-wide. It has NO
`company_entity_id` on purpose: the queue belongs to the people who maintain SILO, and a ticket
groups the same fault across workspaces. `fingerprint` is unique; a repeat raises `occurrences`
and adds to `samples` (at most 10, each a pointer: company, request or action id, time) rather
than adding a row. `kind` is `dead_end`, `card_failed` or `not_helpful`. `status` is `open` or
`resolved`; a resolved ticket that happens again reopens.

**Who can see it.** RLS on. Select and update are `is_platform_admin()` only, and the update
grant is four columns (`status`, `resolved_at`, `resolved_by`, `resolution_note`). No insert or
delete grant to any client role. A workspace owner cannot read it. The repository is public, so
nothing here is ever a GitHub issue.

**`silo_chat_file_failure(p_kind, p_request_id, p_action_id, p_note) returns boolean`** --
SECURITY DEFINER, granted to `authenticated`, the only way in. Because every signed-in member
can call it, it accepts POINTERS and reads the facts itself:

* `card_failed`: the card must be the caller's own (requested or approved by them), in their
  active company, with status `failed` or `unknown`. The tool and the error come from the card
  and its newest run.
* `dead_end`: the caller's own `silo_chat_audit_log` row for that request, whose
  `diagnostics->'context'->'outcome'->>'state'` is `dead_end`. The reason and tool come from that
  row. A caller cannot make an ordinary answer a dead end by saying so.
* `not_helpful`: the caller's own audit row; one ticket per request; `p_note` capped at 500.

It answers `false`, and writes nothing, when the pointer is not the caller's or does not show
what the kind claims. The same record filed twice is one occurrence.

**`silo_chat_failure_ticket_sources`** -- one row per card or answer a ticket has counted,
primary key `(ticket_id, source_id)`. `samples` is ten rows for a person to look at;
this is the record of what was counted, so a card reported again after its sample left the ten
is still one occurrence, and so are two reports arriving together. `occurrences` is the row
count. RLS on, no policy, no client grant: only the function touches it.

**Replay.** `create table if not exists`, `create or replace function`, policies dropped and
recreated. `supabase/post_merge.d/20261208070000_ask_silo_failure_tickets.sql` includes it.

**Verify.** `supabase/verify_v2_schema.d/ask_silo_failure_tickets.sql`: the table, RLS on, both
policies platform-admin, no client insert/delete, the function definer and not anon-executable.

**Tests.** `scripts/tests/ask-silo-failure-tickets-database.test.mjs` applies the migration on
PGlite and files as a signed-in member; ten mutations (`FAILURE_TICKETS_MUTATION`) each remove
one guard and must turn it red.

**Reading the queue.** `select kind, reason, tool_name, occurrences, last_seen_at, error_text
from silo_chat_failure_tickets where status = 'open' order by occurrences desc;` as a platform
admin. There is no page for it yet.

**Rollback.** `drop function silo_chat_file_failure(text, uuid, uuid, text); drop table
silo_chat_failure_tickets;` -- the chat and the runner both treat a failed filing as nothing
filed and carry on.
