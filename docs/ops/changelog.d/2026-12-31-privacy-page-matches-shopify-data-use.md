## 2026-12-31: the privacy page says what SILO does with Shopify customer data

- `legal/privacy.html` said SILO reads no customer phone numbers or addresses, changes nothing in the
  store, uses the data only for reporting, and sends data to the AI provider only when a user asks. None
  of that matched the code. It now covers customer records (phone, city, province, country), order visit
  history, affiliate matching, DataForSEO, the background AI features, connected AI apps and discount codes.
- The Shopify privacy-request text now says what the live handler does: it clears three fields on orders
  and draft orders and not every record. Nothing about that handling changed here.
- `docs/ops/public-app-review.md` no longer carries the false "nothing is shared or used for marketing", and
  its old support and listing drafts are marked not to be reused. `docs/ops/shopify-sync.md` lists every
  place to check when a person answers a customer data request.
