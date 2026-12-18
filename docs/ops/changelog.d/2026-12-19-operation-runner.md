## 2026-12-19 — One runner for catalog operations

- `silo-action-run` runs any switched-on catalog row whose service is an rpc or edge function, as the
  person, once (claimed before the call; a lost answer settles unknown and is never re-run).
- Approval for those rows is the row's own gate (`silo_operation_may_run`).
- A row cannot be switched on unless the service it names is real and takes the arguments it declares.
- No row is switched on by this change.
