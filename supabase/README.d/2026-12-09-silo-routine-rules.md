## Routines are rules (20261209190000)

A clock routine carries a **finder**, never a record: `silo_routine_finders`
holds the short list of rules (sentence, the value written, one tunable number,
and the SELECT behind it), and `silo_routines.finder_key` points at one. The
CHECK `silo_routines_clock_is_a_rule` is what makes "a routine locked to one
item" unstorable rather than merely discouraged; a kept card is a pin
(`firing = 'manual'`).

- Nothing writes `silo_routine_finders`: no policy, no RPC, SELECT only. Rows
  arrive in a reviewed migration, and a CHECK holds each to one semicolon-free,
  self-scoping (`company_entity_id = $1`), read-only SELECT. It runs inside a
  definer function, so that predicate IS the tenant boundary.
- `silo_routine_record_runs` is the once-per-record log: a record a rule has
  raised a card about is never raised again, refusal included.
- A firing raises ONE card of up to 25 records (`silo_action_request_targets`),
  and `silo_routine_runs.detail` carries matched / new / records / left_over.
- `silo_action_authority_ok` is now THE authority CASE: `silo_action_approve`
  asks it instead of holding its own copies. A new authority goes in one place.
- `work_record_edit` is the authority for SILO's own work records
  (`silo_action_may_edit_work_record`): a working member of the workspace, and
  the row is that workspace's own. The write is still SECURITY INVOKER.
- Server-only (no client grant): `silo_routine_find`,
  `silo_routine_finder_count`, `silo_routine_offered_values`,
  `silo_routine_value_offered`, `silo_routine_owner_active`,
  `silo_action_may_edit_work_record`, `silo_action_authority_ok`,
  `silo_routines_raise_due`, `silo_routines_tick`.
- For a page: `silo_routine_rules_available()` (sentences and match counts),
  `silo_routine_save_rule()`, `silo_routine_set_param()`.
