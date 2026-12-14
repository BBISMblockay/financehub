## 2026-12-14 — A send never goes through a mailbox's save-draft tool

`resolveWriteTool` took the first write-allowed tool whose schema fit the email
shape. A mailbox allowing both `create_draft` and `send_message` (in that order)
sent Affiliate Studio outreach through `create_draft`: Gmail saved a draft and
SILO correctly refused it as unconfirmed, so the send read as failed. A sending
shape now skips any tool whose own name or title says draft (and not send), and
among one system's fitting tools the one SILO can fill completely wins over one
that still needs a question (a forward that wants a message id). Generic: read
from what the server publishes, no vendor named.
