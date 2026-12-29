## 2026-12-29: ask about what is open on SILO's canvas

On a board or a build, tick rows or press a chart, and the next question is about that. A chip over the question box says what is picked. With nothing picked the question is about the whole open board or build, never about Today. The answer opens beside the board or build, and over it on a phone.

- `v2/ask-about.mjs` holds what is picked. A tile's row has no key, so it is found again by the ids or words that name it; a row nothing tells apart cannot be ticked. A build's row goes by its own key.
- Just before the question is sent, the picked thing is read again as the person asking. A figure that moved is said. A row, tile or board that is gone is not asked about.
- The item travels as `canvas_about`, beside the question, never in it. `silo_chat_audit_log` is readable by owners and executives and a tracker row can hold an email, so the log keeps ids and counts only (`about-lib.mjs`).
- Off everywhere until `entities.meta.ask_about = 'on'` for a workspace. The page and `silo-chat` both check it.
- A whole board sends the rows already on screen, after checking the board is still there. Single-number tiles and heatmaps cannot be picked.
