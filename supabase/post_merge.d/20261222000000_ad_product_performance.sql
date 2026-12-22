-- 20261222000000: ad spend at product grain for every platform -- ad_product_performance_daily (platform column), ad_product_performance_v, ad_product_spend(). Copies 20261221050000's Meta rows across, drops meta_product_performance_daily and keeps meta_product_performance_v as a view over the shared table. Re-runnable.
\ir ../migrations/20261222000000_ad_product_performance.sql
