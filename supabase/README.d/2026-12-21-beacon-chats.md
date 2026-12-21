## Beacon canvas chats (20261221040000)

`beacon_chats` keeps a person's canvas conversations so they can be found again after a reload, in another tab or on another device: its title, and each turn's question with the request id of its answer. The answer itself is not copied here; the canvas reads it back from `silo_chat_responses`, which only its author can read in the active company. Read, insert and update are the author's own, in the active company; `id` is the conversation id the canvas sends to `silo-chat`; at most 60 turns.
