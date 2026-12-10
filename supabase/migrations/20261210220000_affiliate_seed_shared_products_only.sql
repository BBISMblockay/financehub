-- Seeding comes from the SHARED side of products only, never from a product
-- sitting inside a launch card.
--
-- Blake, 2026-12-10, looking at a rep's portal: "seeding 65% or whatever is
-- setup at, should only come from the 'shared side' of products, not products
-- in a launch container..?" -- after a rep claimed the Tech Travel launch and
-- every product it asks them to push offered "Get it 65% off".
--
-- Why it was wrong, and not only by taste:
--
-- A launch's products are written by affiliate_autoshare_launch_products
-- (20261113080000) from launch_product_readiness -- a PLAN. They carry a
-- title and nothing else: no product_path, because a product being prepared
-- for a launch need not exist in the store yet. A seed code is a discount
-- restricted to ONE product (shopify-codes.mjs, discountInput), so with no
-- path there is no product to restrict it to: createSeedCodes answers
-- 'no_product' and the claim sits at 'approved' forever, showing the rep
-- "Code on its way" for a code nobody can make. Sharing a product in the
-- Share tab is the opposite: the brand picked a product that is IN the store,
-- so the row carries /products/<handle>.
--
-- So the rule is the brand's own: a product is offered at the seeding price
-- when the brand SHARED that product (a standalone feed row with a store path
-- behind it). A launch tells reps what to push; it does not hand out stock.
--
-- Both halves of the gate are written, not one:
--   * parent_source_id is null -- Blake's rule, the shared side only;
--   * product_path is not null -- what a one-product discount cannot be made
--     without, so a shared row that somehow lost its path refuses too rather
--     than approving into the same dead end.
-- In production today the two agree exactly (34 launch rows, all pathless; 8
-- shared rows, all with a path), which is the point: the rule and the thing
-- it protects are the same boundary.
--
-- Claims already made are left exactly as they are. One is approved against a
-- launch product (Jose Ramirez, Tech Travel sweatpants): whether that is
-- honoured by publishing the product or cancelled in Studio is the brand's
-- call, not a migration's.
--
-- Patched in place rather than re-stated: the function is 150 lines of
-- money-shaped logic from 20261120030000 and re-typing it is how a detail
-- goes missing. If the lookup it patches has changed, this raises instead of
-- guessing.
do $$
declare
  d text;
  v_old text := '       and f.kind = ''product'';';
  v_new text := '       and f.kind = ''product'''
    || E'\n       and f.parent_source_id is null'
    || E'\n       and f.product_path is not null;';
  m_old text := 'raise exception ''affiliate_portal_seed_request: no such product'' using errcode = ''42501'';';
  m_new text := 'raise exception ''affiliate_portal_seed_request: that product is not offered at the seeding price'' using errcode = ''42501'';';
begin
  d := pg_get_functiondef('public.affiliate_portal_seed_request(text, uuid, text, text)'::regprocedure);
  -- Already gated? Asked of the replacement text itself, not of one line of
  -- it: the file is applied twice in the database suite, and a check that
  -- names a line a mutation removes would raise on the second pass and kill
  -- that mutation for the wrong reason.
  if position(v_new in d) > 0 then
    return;
  end if;
  if position(v_old in d) = 0 or position(m_old in d) = 0 then
    raise exception 'affiliate_portal_seed_request: the shared-product lookup has changed; gate it by hand';
  end if;
  d := replace(d, v_old, v_new);
  d := replace(d, m_old, m_new);
  execute d;
end;
$$;

comment on function public.affiliate_portal_seed_request(text, uuid, text, text) is
  'Portal (service role): an affiliate asks for a product at the seeding price. Only a product the brand SHARED is offered -- a standalone affiliate_feed_items row with a store path; a product inside a launch card is what the launch asks them to push, never stock to claim (20261210220000). A shared product is approved as it is asked for, with its one-use code and the address it is locked to (20261120030000); a product the affiliate names themselves, or one from an affiliate with no email on file, waits for a manager in affiliate_seed_decide.';
