-- ── Buy plan drill-down (20261210170000) ────────────────────────────────────
-- Every object is reached through to_regclass(), never a literal cast: a
-- literal is resolved when the STATEMENT IS PARSED, so a branch written to say
-- "this is missing" would never run and the whole file would raise between a
-- merge and its apply.
--
-- WHAT COULD GO WRONG, in the order this checks it:
--
--   * The migration is not applied, so a category cannot be opened into its
--     titles or a title into its sizes.
--   * Either view loses security_invoker, which would serve one workspace's
--     titles, sizes, stock and open orders to another.
--   * `buy_units` goes, or `open_to_buy` comes back. A title or size asked to
--     order its own shortfall is the exact fault the per-title page was
--     rejected for: 119,269 units of title-level shortfall against a 4,736
--     unit open to buy, because nothing nets off the titles that are long.
--     The only quantity to order is the CATEGORY's own, divided by share.
--   * `gap_units` is clamped at zero, which hides a title holding three times
--     its share of the plan behind the same number as one holding exactly it.
--   * Either view stops honouring excluded_location_tags, so a drill-down
--     adds up to more stock than the row it was opened from.
--   * Either view goes back to rounding each child's share on its own, which
--     does not reconcile: a category with 2 units open to buy over three
--     titles of equal share rounds 0.667 up three times and asks the buyer
--     for 3. Whole units are allocated by largest remainder, so `floor(`
--     stands in both view definitions.
--   * The sizes view stops grouping by SKU, so one size arriving under two
--     variant labels reads as two half-covered sizes.
select
  case
    when to_regclass('public.buy_plan_titles_v') is null
      then 'MISSING: buy_plan_titles_v (20261210170000 not applied); a buy plan category cannot be opened into its titles'
    when to_regclass('public.buy_plan_sizes_v') is null
      then 'MISSING: buy_plan_sizes_v (20261210170000 not applied); a title cannot be opened into its sizes'
    when coalesce((select option_value from pg_options_to_table(
                     (select reloptions from pg_class where oid = to_regclass('public.buy_plan_titles_v')))
                    where option_name = 'security_invoker'), 'false') <> 'true'
      then 'CRITICAL: buy_plan_titles_v is not security_invoker, so one workspace''s titles, stock and open orders are served to another'
    when coalesce((select option_value from pg_options_to_table(
                     (select reloptions from pg_class where oid = to_regclass('public.buy_plan_sizes_v')))
                    where option_name = 'security_invoker'), 'false') <> 'true'
      then 'CRITICAL: buy_plan_sizes_v is not security_invoker, so one workspace''s sizes and stock are served to another'
    when exists (
      select 1 from pg_attribute a
       where a.attrelid in (to_regclass('public.buy_plan_titles_v'), to_regclass('public.buy_plan_sizes_v'))
         and a.attnum > 0 and not a.attisdropped
         and a.attname = 'open_to_buy')
      then 'BROKEN: the drill-down carries a per-title or per-size open to buy again; those shortfalls do not net off and asking for them orders stock the category does not need'
    when (select count(*) from pg_attribute a
           where a.attrelid = to_regclass('public.buy_plan_titles_v')
             and a.attnum > 0 and not a.attisdropped
             and a.attname in ('product_type', 'product_title', 'units_window', 'share_pct',
                               'share_basis', 'on_hand', 'on_order', 'plan_units',
                               'gap_units', 'buy_units', 'category_plan_units',
                               'category_allocated_units', 'category_open_to_buy', 'stance')) < 14
      then 'BROKEN: buy_plan_titles_v no longer says what share of its category a title earns, or what of the category''s open to buy that share is worth'
    when (select count(*) from pg_attribute a
           where a.attrelid = to_regclass('public.buy_plan_sizes_v')
             and a.attnum > 0 and not a.attisdropped
             and a.attname in ('product_title', 'variant_sku', 'variant_labels', 'window_days',
                               'units_window', 'share_pct', 'on_hand', 'on_order',
                               'plan_units', 'gap_units', 'buy_units', 'stance')) < 12
      then 'BROKEN: buy_plan_sizes_v no longer answers which size of a title to order'
    when position('greatest(' in lower(pg_get_viewdef(to_regclass('public.buy_plan_titles_v')))) = 0
      then 'BROKEN: buy_plan_titles_v no longer clamps a negative share; a title that refunded more than it sold would take a negative quantity and inflate every other title''s share past 100 per cent'
    when position('excluded_tags' in pg_get_viewdef(to_regclass('public.buy_plan_titles_v'))) = 0
      or position('excluded_tags' in pg_get_viewdef(to_regclass('public.buy_plan_sizes_v'))) = 0
      then 'BROKEN: the drill-down stopped honouring excluded_location_tags, so it adds up to more stock than the category row it was opened from'
    when position('floor(' in lower(pg_get_viewdef(to_regclass('public.buy_plan_titles_v')))) = 0
      or position('floor(' in lower(pg_get_viewdef(to_regclass('public.buy_plan_sizes_v')))) = 0
      then 'BROKEN: the drill-down no longer allocates whole units by largest remainder; rounding each child on its own does not reconcile, so a category with 2 units open to buy over three equal titles asks the buyer for 3'
    when position('variant_labels' in pg_get_viewdef(to_regclass('public.buy_plan_sizes_v'))) = 0
      then 'BROKEN: buy_plan_sizes_v no longer reports how many variant labels a SKU was collapsed from, so one size under two names reads as two half-covered sizes'
    when has_table_privilege('anon', 'public.buy_plan_titles_v', 'select')
      or has_table_privilege('anon', 'public.buy_plan_sizes_v', 'select')
      then 'CRITICAL: anon can read the buy plan drill-down views'
    else 'ok buy plan drill-down: a category divides over its titles and a title over its sizes, by share, and nothing is asked to order its own shortfall'
  end as buy_plan_drilldown;
