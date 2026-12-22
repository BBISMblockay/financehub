## 2026-12-22: Ask SILO answers on Claude Sonnet 5.6

Blake's call after the same 31 hard asks ran on both models with the same code: Sonnet 5 finished or
handed over 22 (16.4 s, $3.01), Sonnet 5.6 finished or handed over 25 (14.2 s, $2.54), none wrong on
either.

`DEFAULT_CHAT_MODEL` in `silo-chat/model-request-lib.mjs` is now the one default for `silo-chat` and
`silo-chat-prompt-warm`; a cache entry belongs to one model, so the two may never differ. The
`CHAT_MODEL` secret still overrides both, which is the quick way back: set it to `claude-sonnet-5`.
`projection-draft` and the other AI functions keep their own models.
