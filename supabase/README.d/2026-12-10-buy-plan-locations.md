## Buy plan locations (20261210100000)

`buy_plan_locations_v` and `buy_plan_location_categories_v` — the **Locations**
section of the Inventory Manager's Buy plan tab, read through
`chat_run_readonly_query`.

Location is deliberately **not a filter over the plan**. Two of the plan's
three numbers can be split by location — sales and on-hand both carry a
`location_tag` — and the third cannot: `po_headers` and `po_lines` carry no
destination at all. Filtering the whole page by location would therefore drop
every unit in flight (406,577 of them, measured 2026-12-10) and make every
location read short. So the section answers the question location can answer —
is the stock standing where it sells — and says once that what is on order
belongs to no location.

- **`buy_plan_locations_v`** is one row per location tag: its own sales over
  the mix window, its share of company demand, the stock standing there, that
  run rate carried over the plan window, the gap between the two, and a
  `placement` reading (`stranded`, `heavy`, `balanced`, `light`, `no sales`,
  `out of stock`, `nothing here`, `excluded`). It carries no `on_order`,
  `open_to_buy` or `position_units` column, and the verify fragment fails if
  one ever appears.
- **`buy_plan_location_categories_v`** is the drill-down, location × category,
  with that category's company-wide stock and sales on the same row — so
  "95.7% of this category's stock stands here and 0% of its sales" is one row
  rather than two reads. A pair with neither stock nor sales is not a row.
- **A location's demand is its own sales**, not a share of the projections.
  `revenue_projections` carries a `locations.id` while stock and sales carry a
  `location_tag`, and the two do not line up: 33 location rows against 21 tags,
  3 matching exactly and 4 after normalising case and spaces, so 546 of 6,202
  projection rows could be placed at all. Measured rather than mapped, and the
  view says so.
- **`buy_plan_settings.excluded_location_tags`** is the stock a workspace says
  does not count as coverage. **Stock only**: those locations' sales still
  count as demand, because a store that sells is demand whether or not its
  count can be trusted. `buy_plan_v` holds those units out of `on_hand`,
  `position_units`, `cover_days` and `open_to_buy`, and reports them as
  `on_hand_excluded` so the page can say what it is not counting. `stock_rows`
  still counts every location, so a category whose only stock sits at an
  excluded location stays `is_stocked` and gets an open to buy instead of
  falling silently into "not stocked".

**One label for an untagged row.** `location_tag` is nullable on the sales
series, so every view here reads it through `coalesce(location_tag,
'(unassigned)')` — the exclusion test inside `buy_plan_v` included, because
`null = any(array)` is null rather than true. The Locations section offers that
label for exclusion, so without the shared coalesce a person would tick the
box, see it saved, and the units would go on covering the plan.

`20261210060000` now drops `buy_plan_v` before creating it, because this
migration adds a column and `create or replace view` refuses to hand back a
view with fewer columns than the one standing.
