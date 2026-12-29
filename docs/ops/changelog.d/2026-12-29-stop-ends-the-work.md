## 2026-12-29: Stop ends the work

- Stop on a question used to hide it while SILO finished (and paid for) the answer. It now ends at the next step: no further model call, no further group of tools. A change that has started is never cut off.
- What was spent is still recorded; the customer is not charged. Needs `20261229040000_silo_chat_stop.sql`.
- The small model's hand-over (off everywhere) failed on its first live run: the provider refuses one model's thinking under another's instructions. It is now left out of what the full model is sent.

The "Today board guards" check had outgrown its 60 minutes (main's last full run was cut off too), so its
second half now runs as its own job, "Today canvas guards". Every check is kept.
