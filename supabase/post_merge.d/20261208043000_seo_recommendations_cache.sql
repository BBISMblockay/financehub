-- 20261208043000: the SEO Studio reads its recommendations from a cache
-- instead of deriving them per load (4.6-6.1s of an 8s budget, measured on
-- production 2026-12-08, which is why the page was failing to load). The
-- derivation keeps its exact text under seo_recommendations_live_v; the
-- refresh runs as the reader (definer only to write, no company argument) and
-- rebuilds one company's rows when seo_recommendations_source_stamp() -- its
-- SERP runs, its last ingested Search Console day, its keyword set -- has
-- moved. seo_recommendations_v keeps its name, columns and order.
\ir ../migrations/20261208043000_seo_recommendations_cache.sql
