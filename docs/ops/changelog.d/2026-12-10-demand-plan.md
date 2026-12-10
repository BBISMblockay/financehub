## 2026-12-10 — The Inventory Manager plans what to buy

Blake, 2026-12-09: "can we create a demand planning assistant / agent to aid in
demand planning? ... nothing driving the user to utilize our demand planning as
its not surfaced well", then "will be a tab page on inventory manager. go by
product title, then variants skus" and "needs to feel simple and powerful not
full of chaos on page".

SILO has computed a reorder plan since 20261104193000 and **nothing read it**.
Measured on production as `authenticated` for the biggest tenant: 953 titles
flagged order-now, covering $1,918,346 of revenue over 30 days, of which the
112 titles worth $5,000 or more each carry $1,080,675 — 56% of the risk in 12%
of the rows, while the bottom 423 carry 2%. So the work was ranking and
honesty, not more modelling.

- **`demand_plan_v`**, one row per product title, ranked by `risk_30d` (daily
  velocity × 30 × the price actually realised in the velocity window, so
  discounts are in it). `status` is one of order_now / at_risk / order_soon /
  out_of_season / no_demand / no_lead_time / excluded / type_excluded / ok.
- **Lead time falls through six steps and names the one it used**: this
  title's receipts, its factory's receipts, its planned dates, its factory's
  planned dates, then the company median. 916 of the old view's 953
  suggestions went straight to that last step. And the planned dates are
  optimistic: of 41 POs with a real receipt, **37 arrived late**, median
  actual 92 days against a planned 73.5, so every row also says whether a
  receipt or a plan is behind its number.
- **A seasonal verdict only where there is a year of history.** A title that
  was selling a year ago and sold nothing in the window its units would land
  in is `out_of_season` and gets no quantity. A title too young for that gets
  silence and the label "first year, no window history" — 541 of the 953 are
  in that position. The product-type seasonal shape was measured as a fallback
  and rejected: for one type the arrival window holds 8.7% of annual units
  against 0.6% now.
- **`demand_plan_variants_v`** splits a title's quantity across variant SKUs by
  their share of demand, each with its own stock and cover. Grouped by SKU,
  never by variant title: one SKU carries several variant names across stores,
  and grouping by the name splits each size in two.
- **`demand_plan_settings`** (velocity window, review cycle, safety days, the
  money threshold below which a title is not a decision, the seasonal window)
  and **`demand_plan_exclusions`** (one title a person took out of the plan)
  are the workspace's own data; `reorder_plan_v` is untouched, because Ask SILO
  answers from it.

**The tab itself** is `v2/demand-plan.js` on `/v2/inventory.html` (Stock |
Demand plan, also reachable at `#demand-plan`, which does not pay for the
Stock tab's 68,000-row walk). Three KPIs, at most five decisions, one table of
eight columns grouped by factory, one primary action. A row opens into its
variant SKUs with each size's share of demand and cover. START PO writes a
Draft `po_headers` row and one `po_lines` row per SKU under the caller's own
RLS, then hands over to `po-builder.html?po_id=…`; a selection spanning two
factories is refused, because a purchase order belongs to one factory. Every
read is `chat_run_readonly_query`, so RLS is still the boundary.

**Review found six things, all fixed before merge.** A factory name reached the
selection footer unescaped (a name is somebody's own text). "Not now" had no way
back, so the Don't buy row now carries PUT BACK. A rejected PO line left an empty
Draft header behind, and the header is now taken back. The seasonal window was
one company-wide window, which judged a title that ships in two weeks on the
season the company median would have landed in and quietly dropped it from the
buy list; each title is judged on its own lead now. An out-of-season title still
carried a buy quantity, which is now null, with `would_have_ordered_qty` beside
it for the refusal to quote. And the size split was pinned to 90 days whatever
window the workspace had chosen.
