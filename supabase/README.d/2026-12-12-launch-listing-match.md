## Launch listing match (20261212100000)

`launch_product_readiness.listing_title` is the product title a launch product sells under when it
differs from the launch's own name; stock for a launch is read under
`coalesce(listing_title, product_title)` in `launch_stock_readiness_v` (`stock_read_by` says which).
`silo_launch_listing_candidates(launch_id)` (INVOKER, one launch at a time: ~0.6 s, against ~5.8 s for every launch at once) offers likely listings for products the snapshot does not know by name;
`silo_confirm_launch_listings(jsonb)` sets or clears them (INVOKER, all-or-nothing). Board kind
`match` draws the offers on `/v2/today.html`.
