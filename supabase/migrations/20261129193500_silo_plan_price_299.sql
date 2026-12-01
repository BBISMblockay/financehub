-- 20261129193500: the SILO subscription is $299 a month, not $500.
--
-- Stripe Prices are immutable, so a price change is a NEW Price object and
-- then a repoint of the catalogue row that names it. Blake created the $299
-- monthly Price on its own Stripe product ("Silo Subscription") on the
-- PLATFORM account; this file only repoints `billing_plans`.
--
-- Why an UPDATE of the existing row rather than a second plan row:
--   * `billing_plans.included_ai_credit_micros` is NULL for this plan, so
--     `billing_plans_allowance_frozen()` (20261001120000) does not freeze
--     `stripe_price_id`. Nothing was sold with an allowance attached to the
--     old Price, so no period's terms can be rewritten by this change.
--   * `plan_key` is what `billing_subscriptions` references and what
--     `/v2/billing.html` renders. A second row would show two plans, or need
--     the old one deactivated and the reference migrated -- more moving parts
--     for the same outcome.
--
-- `unit_amount_cents` is the DISPLAY copy (the table comment says so);
-- Stripe's Price stays authoritative for what is charged. They are moved
-- together so the Billing page does not quote a price Stripe will not use.
--
-- Subscriptions already running on an older Price are NOT touched by this
-- file: an existing subscription carries its own `stripe_price_id`, and
-- moving a live subscriber is a Stripe-side change, by hand, with its own
-- proration decision.
--
-- No usage / AI-credit logic is touched.

update public.billing_plans
   set stripe_price_id   = 'price_1UhDV3I18Aa1lqKFRcyM1VtR',
       unit_amount_cents = 29900,
       title             = 'Silo Subscription',
       updated_at        = now()
 where plan_key = 'growth'
   and (stripe_price_id is distinct from 'price_1UhDV3I18Aa1lqKFRcyM1VtR'
        or unit_amount_cents is distinct from 29900
        or title is distinct from 'Silo Subscription');

-- Idempotent, and loud if the row it is meant to repoint is not there: a
-- silent no-op would leave checkout pointing at the retired $500 Price.
do $$
begin
  if not exists (
    select 1 from public.billing_plans
     where plan_key = 'growth'
       and stripe_price_id = 'price_1UhDV3I18Aa1lqKFRcyM1VtR'
       and unit_amount_cents = 29900
  ) then
    raise exception 'billing_plans.growth was not repointed at the $299 price (row missing, or an allowance freeze blocked it)';
  end if;
end $$;
