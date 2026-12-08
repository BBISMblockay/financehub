## 2026-12-08 — Connected-app answers are readable only by the person who asked

- `silo_mcp_results` was readable by every member of a workspace, while connections are per person.
  Once connected reads started returning whole content (a mailbox search with subjects and senders),
  that meant a colleague could read it with a direct query. Migration `20261208110000` narrows the
  read policy to the person the answer was fetched for; a connection's tool list stays readable by
  whoever may use that connection. No page or function changed: both readers already read only tool
  lists, as the caller.
