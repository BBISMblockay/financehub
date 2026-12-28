-- Billing counts SILO canvas questions and SILO's own investigations on lines
-- of their own (Blake, 2026-12-28).
--
-- Both were already held, priced and settled once each in
-- ai_credit_reservations, under 'ask_silo'. The feature check learns two values:
--   * silo_canvas     a question asked on the canvas (silo-chat)
--   * silo_proactive  an investigation SILO ran by itself (silo-today-background)
-- Price, mode, caps and invoice lines do not change: billing_usage_day_micros()
-- puts everything but Affiliate Studio on the 'ai' line, these included.
--
-- NO ROW IS REWRITTEN. An earlier investigation is still recognisable: only
-- silo-today-background ever passed a source_ref with 'ask_silo', so
-- ai_credit_usage_feature() reads those rows as silo_proactive. An earlier
-- canvas question carries nothing that says so and stays under Ask SILO.
--
-- silo_background_usage() also had two faults, both fixed by reading the ledger
-- line rather than joining to the finding: an investigation disappeared from the
-- count when its finding was deleted, and a failed one was shown with a cost
-- although failures are free.
--
-- The unread 'on_deck' cap block leaves ai_credit_summary(). On Deck's charges
-- are ledger rows and stay in usage_by_feature.
begin;

alter table public.ai_credit_reservations drop constraint if exists ai_credit_reservations_feature_check;
alter table public.ai_credit_reservations add constraint ai_credit_reservations_feature_check
  check (feature = any (array['ask_silo', 'on_deck', 'card_coding', 'payment_request_extract', 'affiliate_research',
                              'silo_canvas', 'silo_proactive']::text[]));

create or replace function public.ai_credit_usage_feature(p_feature text, p_source_ref text)
returns text language sql immutable set search_path to '' as $$
  select case when p_feature = 'ask_silo' and p_source_ref is not null then 'silo_proactive' else p_feature end
$$;
revoke all on function public.ai_credit_usage_feature(text, text) from public, anon, authenticated;
grant execute on function public.ai_credit_usage_feature(text, text) to service_role;

create or replace function public.ai_credit_summary()
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_co     uuid := public.active_company_id();
  v_uid    uuid := auth.uid();
  s        public.ai_billing_settings;
  sub      public.billing_subscriptions;
  acct     public.ai_credit_accounts;
  v_state  text;
  v_start  timestamptz;
  v_end    timestamptz;
  v_period_source text;
  v_plan_included bigint;
  v_admin  boolean;
  -- Usage is reported for the CURRENT mode only: preview (shadow) figures
  -- were never deducted and must not be added to real charges.
  v_enforced boolean;
  v_live   bigint := 0;
  v_ended  bigint := 0;
  v_live_until timestamptz;
  v_pending_expiry bigint := 0;
  result   jsonb;
begin
  if v_uid is null or v_co is null or not exists (
      select 1 from public.profiles p
        join public.entity_memberships m on m.user_id = p.id and m.entity_id = v_co
       where p.id = v_uid and p.is_active) then
    raise exception 'Active company membership required' using errcode = '42501';
  end if;
  v_admin := coalesce(public.is_admin_user(), false);

  select * into s from public.ai_billing_settings where id;
  v_state := case when not found or s.mode = 'off' then 'unconfigured'
                  when s.mode = 'shadow' then 'preview'
                  else 'active' end;
  v_enforced := (v_state = 'active');

  select * into sub from public.billing_subscriptions where company_entity_id = v_co;
  if sub.current_period_start is not null and sub.current_period_end is not null then
    v_start := sub.current_period_start; v_end := sub.current_period_end;
    v_period_source := 'subscription';
  else
    v_start := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
    v_end   := (date_trunc('month', now() at time zone 'UTC') + interval '1 month') at time zone 'UTC';
    v_period_source := 'calendar_month';
  end if;
  select included_ai_credit_micros into v_plan_included
    from public.billing_plans where plan_key = sub.plan_key;

  select * into acct from public.ai_credit_accounts where company_entity_id = v_co;
  -- The summary is read-only, so an allowance whose period has ended but has
  -- not been expired yet (no AI request since) is SHOWN as expired: it can no
  -- longer be spent, and the next request removes it from the ledger.
  -- Same arithmetic as ai_credit_expire_included, without writing.
  select coalesce(sum(remaining_micros) filter (where period_end >  now()), 0),
         coalesce(sum(remaining_micros) filter (where period_end <= now()), 0),
         min(period_end) filter (where period_end > now() and remaining_micros > 0)
    into v_live, v_ended, v_live_until
    from public.ai_credit_included_grants where company_entity_id = v_co;
  if acct.company_entity_id is not null then
    v_pending_expiry := greatest(0, v_ended - greatest(0, acct.held_micros - acct.purchased_micros - v_live));
  end if;

  result := jsonb_build_object(
    'state', v_state,
    'account_exists', acct.company_entity_id is not null,
    'available_micros', case when acct.company_entity_id is null then null
                             else acct.included_micros + acct.purchased_micros - acct.held_micros
                                  - v_pending_expiry end,
    'included_micros', acct.included_micros - v_pending_expiry,
    -- When the included allowance stops being spendable. Top-ups never expire.
    'included_expires_at', case when acct.included_micros - v_pending_expiry > 0 then v_live_until end,
    'purchased_micros', acct.purchased_micros,
    'pending_micros', acct.held_micros,
    'plan_included_micros', v_plan_included,
    'plan_key', sub.plan_key,
    'is_admin', v_admin,
    'can_top_up', coalesce(public.is_owner_admin_of_active_company(), false),
    'packs_configured', exists (select 1 from public.ai_credit_packs where is_active));

  if not v_admin then return result; end if;

  result := result || jsonb_build_object(
    'period', jsonb_build_object('start', v_start, 'end', v_end, 'source', v_period_source),
    'included_granted_this_period', (
      select sum(amount_micros) from public.ai_credit_ledger
       where company_entity_id = v_co and entry_type = 'included_grant'
         and period_start >= v_start and period_start < v_end),
    'used_this_period_micros', (
      select coalesce(sum(case when enforced then charged_micros
                               else coalesce(computed_charge_micros, 0) end), 0)
        from public.ai_credit_reservations
       where company_entity_id = v_co and status = 'settled' and outcome = 'succeeded'
         and enforced = v_enforced
         and settled_at >= v_start and settled_at < v_end),
    'usage_by_feature', coalesce((
      select jsonb_agg(jsonb_build_object(
               'feature', f.feature,
               'charged_micros', f.charged, 'succeeded', f.ok,
               'free_failures', f.failed, 'pending', f.pending, 'unpriced', f.unpriced)
             order by f.feature)
        from (select public.ai_credit_usage_feature(feature, source_ref) feature,
                     coalesce(sum(case when enforced then charged_micros
                                       else coalesce(computed_charge_micros,0) end)
                              filter (where status = 'settled' and outcome = 'succeeded'), 0) charged,
                     count(*) filter (where status = 'settled' and outcome = 'succeeded') ok,
                     count(*) filter (where status = 'settled' and outcome <> 'succeeded') failed,
                     count(*) filter (where status = 'held') pending,
                     count(*) filter (where rate_id is null) unpriced
                from public.ai_credit_reservations
               where company_entity_id = v_co and enforced = v_enforced
                 and (status = 'held' or (settled_at >= v_start and settled_at < v_end))
               group by 1) f), '[]'::jsonb),
    'purchases', coalesce((
      select jsonb_agg(jsonb_build_object('at', l.created_at, 'credit_micros', l.amount_micros,
                                          'pack', coalesce(p.title, l.pack_key))
                       order by l.created_at desc)
        from (select * from public.ai_credit_ledger
               where company_entity_id = v_co and entry_type = 'purchase_grant'
               order by created_at desc limit 12) l
        left join public.ai_credit_packs p on p.pack_key = l.pack_key), '[]'::jsonb));

  return result;
end $$;

revoke all on function public.ai_credit_summary() from public, anon;
grant execute on function public.ai_credit_summary() to authenticated, service_role;

create or replace function public.silo_background_usage()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_co uuid := public.active_company_id(); v_tz text; v_meta jsonb;
begin
  if not public.is_admin_user() or not exists (select 1 from public.entity_memberships m where m.user_id = auth.uid() and m.entity_id = v_co) then
    raise exception 'Only a workspace admin can see this.' using errcode = '42501';
  end if;
  select e.meta into v_meta from public.entities e where e.id = v_co;
  v_tz := public.silo_company_timezone(v_co);
  return jsonb_build_object('on', public.silo_findings_on(v_co, auth.uid()) or jsonb_typeof(v_meta -> 'silo_findings') = 'array' and jsonb_array_length(v_meta -> 'silo_findings') > 0,
    'per_company', greatest(0, least(coalesce(nullif(v_meta ->> 'today_background_per_day', '')::int, 20), 200)),
    'per_person', public.silo_bg_person_cap(v_co), 'left', public.silo_bg_budget_left(v_co), 'minimum', public.silo_minimum_usd(v_co),
    'today', (now() at time zone v_tz)::date,
    'rows', coalesce((select jsonb_agg(jsonb_build_object('day', u.day, 'who', u.who, 'looks', u.looks, 'charge_micros', u.charge, 'cost_micros', case when public.is_platform_admin() then u.cost end) order by u.day desc, u.looks desc, u.who)
      from (select (r.created_at at time zone v_tz)::date as day, coalesce(nullif(btrim(p.name), ''), p.email, 'Someone who left') as who,
                   count(*)::int as looks, sum(case when r.status = 'settled' and r.outcome = 'succeeded'
                                  then case when r.enforced then r.charged_micros else coalesce(r.computed_charge_micros, 0) end else 0 end)::bigint as charge, sum(coalesce(r.provider_cost_micros, 0))::bigint as cost
              from public.ai_credit_reservations r left join public.profiles p on p.id = r.user_id
             where r.company_entity_id = v_co and r.created_at >= now() - interval '30 days'
               and public.ai_credit_usage_feature(r.feature, r.source_ref) = 'silo_proactive'
             group by 1, r.user_id, 2) u), '[]'::jsonb));
end $$;

revoke all on function public.silo_background_usage() from public, anon;
grant execute on function public.silo_background_usage() to authenticated;

commit;
