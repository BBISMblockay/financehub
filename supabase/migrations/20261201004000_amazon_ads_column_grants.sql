-- Grant SELECT on the two Amazon Ads columns added by 20261120050000.
--
-- public.ad_platform_connections grants SELECT to `authenticated` COLUMN BY COLUMN,
-- deliberately withholding access_token and refresh_token. A column added by a later
-- migration therefore has no grant, and Postgres rejects any select that touches it
-- with "permission denied for table ad_platform_connections" -- which takes down the
-- whole Integrations page, not just the Amazon card.
--
-- amazon_profile_id and amazon_region are non-secret identifiers, the same class as
-- google_customer_id / meta_ad_account_id, which are already granted. RLS still scopes
-- which rows a user sees; this only re-opens the columns the page already selects.
--
-- Idempotent: GRANT is a no-op when the privilege is already held.
grant select (amazon_profile_id, amazon_region)
  on public.ad_platform_connections to authenticated;

select public.refresh_chat_schema_catalog();
