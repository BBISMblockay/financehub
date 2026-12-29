## 2026-12-29: SILO questions cost less

- **Everyone:** each step of an answer reads earlier query results back from the cache instead of paying for them again, and on the canvas the instructions that do not depend on the question are cached for the hour (`LIVE_SAVINGS` in `savings-lib.mjs`). The model reads the same words.
- **Where a workspace has it on** (`entities.meta.ask_silo_quick_model = 'on'`): plain questions start on a small model that can only read SILO's data. Changes, builds, connected apps and go-aheads start on the full model, and the small one hands over mid-request as soon as it reaches for anything else, comes up short or says it cannot help. What it looked up is kept. Off everywhere until switched on; `quick-model-lib.mjs`.
- A handed-over question holds and settles credit once per model, under two rows in `ai_credit_reservations`, listed on its audit row as `credit_requests`. Billing counts both.
- Bank: `--model quick` asks this way.
