## 2026-12-19 — Operation catalog (Beacon actions release, PR A)

Every SILO operation is a row in `silo_action_capabilities` with its verb, gate, service, who presses it,
undo and where it is offered. Beacon names the page for an operation it cannot yet run; the MCP
connector gains `list_operations`.
