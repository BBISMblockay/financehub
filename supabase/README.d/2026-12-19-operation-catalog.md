## The operation catalog (20261219010000)

- `silo_action_capabilities` is now the one list of SILO operations, not only cards. New columns:
  `suite`, `label`, `verb` (read/prepare/save/approve/send/post/reverse/schedule/monitor), `phrases`,
  `inputs` (JSON schema), `gate` (a zero-argument boolean function, checked by trigger), `service_kind`
  + `service_ref`, `press` (agent/person/person_only), `undo`, `exposure` ({canvas, mcp, background}),
  `catalog_state` (card/tool/page/new), `mcp_aliases`, `money`, `page_href`.
- `active` keeps its meaning (a live card). Only `catalog_state = 'card'` rows may be active, so the
  declared rows are invisible to every existing path until PR B's runner wires them.
- Rules as CHECKs: money and every approve/post/reverse is `person_only`; an agent runs only read,
  prepare and monitor; money names a gate; no gate is `is_admin_user`/`is_admin`/
  `is_authenticated_user`/`is_active_user`.
- `silo_operation_catalog(surface)`: INVOKER read for the canvas and background, with `allowed` = the
  caller passes the row's gate now.
- `silo_api_list_operations()`: the MCP connector's `list_operations` tool (needs a live grant, no
  scope), on `silo_api_path_allowed()`.
