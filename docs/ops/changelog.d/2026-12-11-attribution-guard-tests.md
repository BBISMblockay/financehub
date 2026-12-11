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
