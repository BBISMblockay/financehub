## Buy plan: locations, and stock that does not count as coverage (2026-12-10)

The Buy plan tab gained a **Locations** section: one row per location with its
own sales, the stock standing there, days of cover and how far the two are
apart, pressable into the categories stranded at that location. Settings gained
the locations whose **stock does not count as coverage** at all.

Location is a section, not a filter. Sales and on-hand both carry a location
tag; purchase orders carry no destination, so nothing on order can be divided
between locations — filtering the whole plan by location would drop 406,577
units in flight and make every location read short. The section says that once
and divides it between nobody.

Measured on production over 90 days: 21 location tags, one of them 92% of the
units sold and 55% of the stock, and three holding 125,388 units against 591
sales between them.

- `supabase/migrations/20261210100000_buy_plan_locations.sql` —
  `buy_plan_locations_v`, `buy_plan_location_categories_v`,
  `buy_plan_settings.excluded_location_tags`, and `buy_plan_v` recreated with
  excluded stock held out of coverage and reported as `on_hand_excluded`.
- `v2/buy-plan.js`, `v2/buy-plan.css` — the section, its drill-down and the
  setting. Narrow first, as the rest of the tab is.
- `scripts/tests/buy-plan-locations-database.test.mjs` (12 checks, 10
  mutations), plus 3 unit and 4 browser mutations on the page.
