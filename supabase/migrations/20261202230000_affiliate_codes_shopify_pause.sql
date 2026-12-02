-- Affiliate codes: record turning a code off and back on in Shopify when the
-- affiliate is paused and resumed (Blake 2026-12-02).
--
-- Pausing an affiliate used to stop new commission only; their discount code
-- kept working at checkout, so the brand was still giving the discount away
-- while crediting nobody. Pause now DEACTIVATES the Shopify discount SILO
-- made, and Resume turns it back on and restores the window SILO holds
-- (Shopify's deactivate moves endsAt to now, and activate clears it).
--
-- The code row itself stays 'active' through a pause -- it is the affiliate
-- who is paused, and the same code comes back -- so these two columns are
-- what distinguishes "off because paused" from "off because ended":
--   shopify_paused_at   when Shopify confirmed the discount is off for a pause
--   shopify_pause_error why the last pause or resume did not land, cleared on success
-- Additive and nullable; existing rows read as "never paused".

alter table public.affiliate_codes add column if not exists shopify_paused_at timestamptz;
alter table public.affiliate_codes add column if not exists shopify_pause_error text;

comment on column public.affiliate_codes.shopify_paused_at is
  'When SILO turned this code off in Shopify because its affiliate was paused (discountCodeDeactivate). Cleared when the affiliate is resumed. Null = not paused by SILO (20261202230000).';
comment on column public.affiliate_codes.shopify_pause_error is
  'Why the last attempt to pause or resume this code in Shopify failed; null after it succeeds (20261202230000).';
