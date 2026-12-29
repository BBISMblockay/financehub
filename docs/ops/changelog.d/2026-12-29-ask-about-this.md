## 2026-12-29: ask about what is open on SILO's canvas

On a board or a build, tick rows or press a chart, and the next question is about that. A chip over the question box says what is picked. With nothing picked the question is about the whole open board or build, never about Today. The answer opens beside the board or build, and over it on a phone.

- `v2/ask-about.mjs` holds what is picked. A tile's row has no key, so it is found again by the ids or words that name it; a row nothing tells apart cannot be ticked. A build's row goes by its own key.
- Just before the question is sent, the picked thing is read again as the person asking. A figure that moved is said. A row, tile or board that is gone is not asked about.
- The item travels as `canvas_about`, beside the question, never in it. `silo_chat_audit_log` is readable by owners and executives, and a build's rows can be a person's email, so a question about a build, and every later question that carries one as history, logs only what it was about and how it went: no answer, statements, history or error text. The answer stays in `silo_chat_responses`, which only its asker reads (`about-lib.mjs`).
- Off everywhere until `entities.meta.ask_about = 'on'` for a workspace. The page and `silo-chat` both check it.
- A whole board sends the rows already on screen, called that and not current, after checking each tile's report is still the same and readable. Single-number tiles and heatmaps cannot be picked.
- A fast answer about a build is stored in `silo_chat_responses` too, since the log no longer holds it.
- Rows a build saved from a connected app are called saved, not current. A report with no id and a column typed beside it cannot be ticked row by row, because a typed value follows the place in the list.
