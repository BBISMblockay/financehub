## 2026-12-22 — The scenario bank can ask on another model

- A request may name `bank_model` (`claude-sonnet-5` or `claude-sonnet-5-6`); silo-chat uses it only in a workspace whose `entities.meta.scenario_bank` is `allowed`. Everyone else stays on `CHAT_MODEL`. The bank's `--model` sends it with each ask, writes no setting, and each row records the model that answered.
