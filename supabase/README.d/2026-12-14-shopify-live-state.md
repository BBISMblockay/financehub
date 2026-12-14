## shopify_live_state (20261214140000)

One row per `shopify_connections` row, holding what the LIVE Shopify feed knows,
and nothing the connection itself owns:

| Column | Written by |
|---|---|
| `last_webhook_at` | `shopify_webhook_record`, on every delivery |
| `last_live_refresh_at` | `shopify_finish_live_refresh`, on a good rebuild |
| `webhooks_registered_at` / `webhooks_address` / `webhooks_topics` | `ensureOrderWebhooks`, weekly at most |
| `sku_meta` / `sku_meta_at` | `shopify-live-refresh`, once a day per store |

Service role only: `anon` and `authenticated` are revoked, and a browser reads
`shopify_live_freshness_v` instead. That view is a DEFINER wrapper
(`security_invoker = false`) carrying an explicit
`c.company_entity_id = public.active_company_id()`, because its `days_pending`
counts `shopify_live_refresh_days`, which no browser may read — so an invoker
view raised `permission denied` on any select naming that column. The explicit
filter IS the tenant boundary here; `supabase/verify_v2_schema.d/shopify_order_webhooks.sql`
reports CRITICAL if it ever disappears from the view definition.

All of this lived in `shopify_connections.meta` until this migration, which
moves it (and strips the four keys from `meta`) rather than copying it. The
nightly watermarks — `meta.last_order_sync_at` and `meta.last_sales_sync_at` —
stay where they are: the live path must write neither.
