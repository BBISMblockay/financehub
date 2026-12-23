## What SILO is reading, live (20261223233000)

- `silo_chat_schema_catalog.label`: what a person calls a relation. Several may
  share one. A relation without one is shown as "Other SILO records", never by
  its name. Name a new relation here, as data, not in code.
- `silo_chat_progress`: one row per question still being answered, holding
  labels, states and times only. `silo-chat` writes it **as the asker**, and
  removes it when the answer is done; the same list then travels in the answer
  (`sources_checked`). Read, written and removed by the asker only, in the
  company they asked in. Hidden from Ask SILO's own index.
- A function deployed before this file runs still answers: labels fall back and
  the live list stays empty.
- Verify: `silo_chat_live_sources` in `verify_v2_schema.d/`.
- Rollback: `drop table public.silo_chat_progress;`. The label column can stay.
