## 2026-12-22 — Profile, Affiliate Studio — Three reads that were refused on every load

The Profile page's "What needs attention" list filtered `payment_requests_v` and
`v_po_incoming_summary` on `company_entity_id`. Neither view has that column, so
all six reads were a 400 on every load and the payment and incoming-PO items
never appeared. Affiliate Studio, on a single program, filtered
`affiliate_code_shops` on `program_id`, which that table does not have either; it
then treated the refusal as "no rows", which reads as a code missing from every
store.

- `v2/profile.html`: the two views are read without a company filter. Both are
  `security_invoker` and RLS on `payment_requests` / `po_headers` scopes them to
  the active company (checked on production).
- `v2/affiliates/studio.js`: the store rows are read company-wide, in pages, and
  a read that fails now claims nothing about any store.
- `v2/tests/unit/views-without-company-column.test.js`: reads the page source,
  because the browser harness skips a filter on a column no fixture row carries
  and so cannot see this.

Page only: nothing applies or deploys on merge.
