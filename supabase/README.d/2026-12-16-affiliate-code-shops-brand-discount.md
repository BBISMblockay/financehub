## affiliate_code_shops.brand_discount_id (20261216180000)

A store whose discount with a code's text belongs to the brand (an imported code made by another affiliate app) is recorded here, not in `shopify_discount_id`. The store sweep (`fillCodeStores` in `affiliate-invite`) counts it as the code being in that store and makes SILO's own code in the stores that have neither. Pause, resume, end and drop read only `shopify_discount_id`, so SILO never switches the brand's discount. A code with no percent of its own (an import) is made at the program's `default_discount_percent`.
