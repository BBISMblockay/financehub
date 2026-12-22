## 2026-12-22 — One workspace can answer on another model

- `entities.meta.ask_silo_model` (`claude-sonnet-5` or `claude-sonnet-5-6`) sets Ask SILO's model for that workspace; unset or anything else is the platform's `CHAT_MODEL`. The scenario bank's `--model` sets it for one run and puts it back, and each row records the model that answered.
