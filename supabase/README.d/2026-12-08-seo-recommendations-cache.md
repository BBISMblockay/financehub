## SEO recommendations cache (20261208043000)

`seo_recommendations_v` no longer derives anything: it reads
`seo_recommendations_cache`, one row per opportunity per company, with
`refreshed_at` and the `source_stamp` it was built from.

The derivation is unchanged and now lives at `seo_recommendations_live_v`
(service role only — it takes 4.6 to 6.1 s for the biggest tenant, against the
8 s a browser statement gets).

`refresh_seo_recommendations_cache()` rebuilds one company's rows when
`seo_recommendations_source_stamp()` has moved, and answers `-1` when the cache
is already current. It is SECURITY DEFINER **only to be allowed to write**: it
takes no company argument and writes only where `active_company_id()` says,
which is the caller's own company, because SECURITY DEFINER changes the role
and not the session's JWT. The SEO Studio and the SEO Keywords tab call it
before they read.

Why not a service-side rebuild for every company, the way the SILO daily
rollups work: the recommendations read `search_console_query_rollup_28d_v`,
a definer wrapper whose tenant boundary is `= active_company_id()`, over a
matview `authenticated` cannot read. A sync has no active company, so that
wrapper returns it nothing — reading the derivation as the owner gives 25 rows
where the tenant's own user sees 205.
