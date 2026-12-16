-- A store whose discount with a code's text is the BRAND's own -- an imported
-- code another affiliate app made (UpPromote, say) -- is CONNECTED, not
-- missing (Blake 2026-12-16: "fine to create in all stores, but migrated if
-- already live should connect that and show 1").
--
-- Kept apart from shopify_discount_id on purpose: every pause, resume, end
-- and drop path switches the discount that column names, and SILO must never
-- switch a discount it does not own. The store sweep reads this column to
-- know the store already has the code, and makes SILO's own in the rest.
alter table public.affiliate_code_shops
  add column if not exists brand_discount_id text;

comment on column public.affiliate_code_shops.brand_discount_id is
  'The brand''s own Shopify discount with this code''s text in this store (an imported code another app made). Counts as the code being in the store; SILO never pauses, resumes or ends it.';
