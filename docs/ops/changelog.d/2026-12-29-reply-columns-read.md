## 2026-12-29 — A vendor's reply is readable on its row

On a build that looks for replies, what they said shows in full instead of one cut line, the email it came in
opens from the row, and the sender's own name, address and phone number after the message are left out.
`withoutSignature` in `silo-reply-match.mjs` cuts only the sender's own name and address with nothing but contact
details after them; the arrival date is still read from the whole message.
