## Buy plan drill-down (20261210170000)

`buy_plan_titles_v` opens a buy plan category into its titles; `buy_plan_sizes_v`
opens a title into its sizes, one row per SKU.

Neither view plans anything of its own. A category's plan (`buy_plan_v.plan_units`)
is divided over its titles by each title's share of the category's **net** sales
over the workspace's mix window — the same price-weighted share the category plan
itself was split from projected dollars with. A title's plan is divided over its
sizes by unit share, read from the stock series bucket nearest that window
(`window_days` says which of 7/30/90/120/365 was used, because the daily sales
series is per title and carries no per-SKU revenue).

Two columns matter and they are not the same thing:

- `gap_units` is **signed**: plan minus what is held. It is a mix signal.
- `buy_units` is the quantity to order: the category's own `open_to_buy`,
  divided by the same share. The titles of a category sum to exactly its open
  to buy, and the sizes of a title to exactly its `buy_units` — so a covered
  category hands out nothing however light one of its titles looks.

Whole units are allocated by **largest remainder**, not by rounding each child's
share on its own: each child takes the floor of its exact share and the leftover
whole units go to the largest fractional remainders, tie-broken by title (by SKU
at the size level). Independent rounding does not reconcile — a category with 2
units open to buy over three equal titles would round 0.667 up three times and
ask for 3.

That split exists because the shortfalls do not net off: measured on production
2026-12-10, plan minus position over 6,003 titles came to 119,269 units against a
category open to buy of 4,736. Asking for the shortfalls is what got the earlier
per-title page rejected.

Also true of both views: excluded locations (`buy_plan_settings.excluded_location_tags`)
are held out of stock at every level, so a drill-down can never hold more stock
than the row it was opened from; a title that sold nothing in the window takes no
share and says `no sales`; a title whose window is net negative takes no share at
all; and sizes are grouped by SKU with `variant_labels` saying how many names that
SKU goes by, because the same SKU reaches SILO as both "YS" and "Youth Small".

Checked by `supabase/verify_v2_schema.d/buy_plan_drilldown.sql` and
`scripts/tests/buy-plan-drilldown-database.test.mjs`.
