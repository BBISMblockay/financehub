## 2026-12-29 — A tracker of emails says which bill or PO each one is about

Open a row and SILO shows the bill and the purchase order it is about, with the invoice panel and its own actions
where it stands. One links by itself only where its whole number is in the email, the vendor or the exact amount
agrees and no other is left. Anything else is shown as possible with none chosen, and a person's choice stays on the
row. Links are read again each time a row opens and never stored. No AI is used. Off unless
`entities.meta.email_links` is `'on'`. Code: `v2/record-links.mjs`.
