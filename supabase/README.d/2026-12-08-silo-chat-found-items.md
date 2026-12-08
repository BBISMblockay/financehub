## 2026-12-08 — `silo_chat_found_items` (20261208100000)

What an Ask SILO conversation has already read from a connected app: one row per thing, holding a
label a person would recognise and the ids the app itself gave, keyed by person and conversation.
`silo-chat` writes rows after a connected read answers and reads them into the next request's
prompt, so "forward that Dec 7 invoice" carries the message id instead of asking for it.

Owner-only for every command (`user_id = auth.uid()` and the active company). Not readable by a
workspace admin or a platform admin: a row can hold an email subject. No update grant, no definer
function. Bounded by CHECKs (label 140 characters and one line, ids an object under 1,200
characters), and unique per person, conversation and thing (the app, the tool, its name and its ids) so a repeat read adds
nothing and two things sharing a bare id are both kept.
