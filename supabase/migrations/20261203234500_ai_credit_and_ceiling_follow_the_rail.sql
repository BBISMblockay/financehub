-- The AI credit gate and the usage ceiling follow the BILLING RAIL.
--
-- Found reviewing #1502, which hides the AI credit balance on the Shopify
-- rail. Hiding it is right -- there is no balance there -- but two functions
-- had not been told, and both only bite once AI billing is switched from
-- 'shadow' to 'enforce' (it is 'shadow' today, so neither is live yet).
--
-- 1. ai_credit_open() refuses with 'insufficient_credit' whenever
--    included + purchased - held is short. A shopify-rail workspace has no
--    Stripe subscription, so it is granted no included credit, and it cannot
--    top up (a card charge is the off-platform charge Shopify's requirement
--    1.2.1 refuses). Under 'enforce' every AI request from a paying Shopify
--    merchant would be refused, and #1502 hides the only explanation.
--
--    So: a shopify-rail company is PRICED BUT NOT ENFORCED -- exactly what
--    'shadow' already does. That is not a hole, it is where the money is:
--    billing_usage_day_micros() bills an unenforced reservation from
--    computed_charge_micros, which is what billing-usage-post sends to Shopify
--    App Pricing. Enforcing credit as well would be charging twice. What
--    bounds spend on this rail is the monthly ceiling and the per-feature
--    caps, which is what Billing now shows.
--
-- 2. billing_usage_day_plan() measures the ceiling across "this Stripe
--    period", from billing_subscriptions.current_period_start -- null on the
--    shopify rail, which made the sum cover every posting ever made. A
--    monthly ceiling silently became a lifetime one, and the day it was
--    reached, usage stopped reaching the bill. It now falls back to the
--    Shopify billing cycle, which is the window that bill covers.

create or replace function public.ai_credit_open(
  p_request uuid, p_company uuid, p_user uuid, p_feature text, p_model text,
  p_est_input bigint, p_max_output bigint, p_max_web integer default 0,
  p_calls_to_hold integer default 1, p_source_ref text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  s     public.ai_billing_settings;
  rate  public.ai_provider_rates;
  acct  public.ai_credit_accounts;
  need  bigint;
  avail bigint;
  existing public.ai_credit_reservations;
  v_enforce boolean;
begin
  if p_request is null then
    raise exception 'ai_credit_open: request id is required';
  end if;
  select * into s from public.ai_billing_settings where id;
  if not found or s.mode = 'off' then
    return jsonb_build_object('ok', true, 'mode', 'off');
  end if;
  if p_company is null then
    return jsonb_build_object('ok', false, 'mode', s.mode, 'reason', 'no_company');
  end if;
  -- The one new line: the rail decides whether credit is a gate at all.
  v_enforce := (s.mode = 'enforce'
                and public.billing_source_for_company(p_company) is distinct from 'shopify');
  perform public.ai_credit_sweep(p_company);
  if v_enforce then perform public.ai_credit_expire_included(p_company); end if;

  if p_user is not null and not exists (
      select 1 from public.profiles p
        join public.entity_memberships m on m.user_id = p.id and m.entity_id = p_company
       where p.id = p_user and p.is_active) then
    return jsonb_build_object('ok', false, 'mode', s.mode, 'reason', 'not_a_member');
  end if;

  select * into existing from public.ai_credit_reservations where id = p_request;
  if found then
    return jsonb_build_object('ok', false, 'mode', s.mode, 'reason', 'duplicate',
                              'status', existing.status);
  end if;

  select * into rate from public.ai_provider_rates
   where model = p_model and effective_from <= now()
   order by effective_from desc limit 1;
  if not found then
    if v_enforce then
      return jsonb_build_object('ok', false, 'mode', s.mode, 'reason', 'unpriced_model');
    end if;
    insert into public.ai_credit_reservations
      (id, company_entity_id, user_id, feature, source_ref, model, enforced)
    values (p_request, p_company, p_user, p_feature, p_source_ref, p_model, false);
    return jsonb_build_object('ok', true, 'mode', s.mode, 'priced', false);
  end if;

  if not v_enforce then
    insert into public.ai_credit_reservations
      (id, company_entity_id, user_id, feature, source_ref, model, enforced, rate_id, multiplier_bps)
    values (p_request, p_company, p_user, p_feature, p_source_ref, p_model, false,
            rate.id, s.customer_multiplier_bps);
    return jsonb_build_object('ok', true, 'mode', s.mode, 'priced', true);
  end if;

  insert into public.ai_credit_accounts (company_entity_id) values (p_company)
    on conflict (company_entity_id) do nothing;
  select * into acct from public.ai_credit_accounts
   where company_entity_id = p_company for update;

  need := greatest(coalesce(p_calls_to_hold, 1), 1)
          * public.ai_credit_call_worst(rate, s.customer_multiplier_bps,
                                        p_est_input, p_max_output, p_max_web);
  avail := acct.included_micros + acct.purchased_micros - acct.held_micros;
  if avail < need then
    return jsonb_build_object('ok', false, 'mode', s.mode, 'reason', 'insufficient_credit',
                              'available_micros', greatest(avail, 0), 'needed_micros', need);
  end if;

  update public.ai_credit_accounts set held_micros = held_micros + need, updated_at = now()
   where company_entity_id = p_company;
  insert into public.ai_credit_reservations
    (id, company_entity_id, user_id, feature, source_ref, model, enforced,
     rate_id, multiplier_bps, held_micros)
  values (p_request, p_company, p_user, p_feature, p_source_ref, p_model, true,
          rate.id, s.customer_multiplier_bps, need);
  return jsonb_build_object('ok', true, 'mode', s.mode, 'priced', true,
                            'held_micros', need, 'available_micros', avail - need);
end $function$;

create or replace function public.billing_usage_day_plan(
  p_company uuid, p_line text, p_as_of timestamp with time zone default now())
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_set     public.billing_usage_settings;
  v_sub     public.billing_subscriptions;
  v_last    public.billing_usage_postings;
  v_day     date;
  v_micros  bigint;
  v_carried bigint := 0;
  v_total   bigint;
  v_cents   bigint;
  v_billed  bigint;
  v_status  text;
  v_period_start timestamptz;
begin
  v_day := public.billing_usage_next_day(p_company, p_line, p_as_of);
  if v_day is null then return null; end if;

  select * into v_set from public.billing_usage_settings where company_entity_id = p_company;
  select * into v_sub from public.billing_subscriptions where company_entity_id = p_company;

  select * into v_last from public.billing_usage_postings
   where company_entity_id = p_company and line = p_line
   order by usage_date desc limit 1;
  if found then v_carried := v_last.remainder_micros; end if;

  v_micros := public.billing_usage_day_micros(p_company, v_day, p_line);
  v_total  := v_micros + v_carried;
  v_cents  := v_total / 10000;

  if v_cents <= 0 then
    v_status := 'nothing_to_post';
  elsif v_set.monthly_ceiling_micros is null then
    v_status := 'posted';
  else
    -- The ceiling is read against the period the BILL covers: the Stripe
    -- period, or the Shopify billing cycle for a shopify-rail workspace, which
    -- has no Stripe subscription at all. Without the second, the sum covered
    -- every posting ever made and a monthly ceiling became a lifetime one.
    v_period_start := v_sub.current_period_start;
    if v_period_start is null then
      select a.cycle_start_at into v_period_start
        from public.shopify_app_subscriptions a
       where a.company_entity_id = p_company;
    end if;
    select coalesce(sum(p.cents), 0) * 10000 into v_billed
      from public.billing_usage_postings p
     where p.company_entity_id = p_company and p.status = 'posted'
       and (v_period_start is null or p.posted_at >= v_period_start);
    if v_billed + v_cents * 10000 > v_set.monthly_ceiling_micros then
      v_status := 'held';
      v_cents  := 0;
    else
      v_status := 'posted';
    end if;
  end if;

  return jsonb_build_object(
    'line', p_line, 'usage_date', v_day, 'micros', v_micros, 'carried_micros', v_carried,
    'cents', v_cents, 'remainder_micros', v_total - v_cents * 10000, 'status', v_status);
end $function$;
