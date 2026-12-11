## 2026-12-11 — Tests that catch what a diff cannot show (Attribution)

Files: `v2/tests/browser/silo-attribution-overview.test.js`, `.github/workflows/attribution-tests.yml`.
Tests only; no page, module, migration or function changed.

Three faults in #1646 passed both review cycles and every test in the repo, because none of them
changes what the page says. Each now has an assertion in the Attribution browser suite and a
mutation that restores the shipped fault:

1. **A control's own data never delays the first paint.** The Category probe shipped awaited before
   `draw()` and chunked over every order id in the period (~170 round trips in front of the first
   paint on a 30-day period). The suite logs when `#results` first becomes visible and asserts the
   probe starts after it, carries no order id list, and is one query per load.
   Mutations: `probebeforepaint`, `probecarriesorderids`, `probeperchunk`.
2. **A refusal outlives the load that produced it.** `refresh()` clears `#status` when it finishes,
   so a notice parked there is wiped by its own load. The suite drives a product filter past the
   engine's 1000-row page and asserts the refusal is still on screen after the load settles, beside
   the filter it refused, with the full report still drawn. Mutation: `refusalonstatus`.
3. **An optional column steals no other column's rule.** Both conditional columns ("vs prior",
   "Product") were inserted in front of `nth-child` rules. The suite turns both on and asserts the
   share cell keeps its own alignment, the inserted column does not inherit it, and a phone hides
   the same columns in the head and the body. Mutations: `scorecardnthchild`, `mobilenthchild`.

The fixture gains `shopify_order_lines` answers (`window.lineFixture`, `window.manyLines`), so the
product-scope path is exercised through the real page wiring for the first time.

### The three faults themselves, fixed (same day)

Measured on a live 2.6M-line store, which is what the guards above were written against:

- **Category list: 8.4s → 188ms, and off every load.** It was `select distinct product_type` over
  2.6M order lines for 90 values. It now reads the company's own `products_master` (21.6k rows) and
  only when somebody opens the control. Trade-off stated plainly: the list is the catalogue's
  categories, not the period's, and a deep-linked category the catalogue has not listed is still
  preserved by `fillCategoryOptions`.
- **Product search: 172 round trips → 1, and it no longer refuses ordinary searches.** It asked in
  chunks of 400 order ids and refused above 1,000 matches — and "hoodie" matches 24,731 of a
  30-day period's 69,898 orders, so in practice it refused. The period is now read inside the
  query from the same day ledger the report reads (one round trip, 3.9s), and the cap
  (`MAX_SCOPED_ORDERS`, 25,000) is about the size of the answer rather than about chunking: above
  it the query returns the count without the ids and the chip says so.
- `matchProducts` takes `{start, end}` instead of a list of order ids, so the prior-period scope
  uses the prior window's own dates.
