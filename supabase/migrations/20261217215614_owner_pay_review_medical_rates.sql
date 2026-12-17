-- Private cycle-wide rate catalog. No production rates or employee data are seeded.
create table if not exists silo_pay_review.medical_rates (
  cycle_id uuid not null references silo_pay_review.cycles(id),
  plan_tier text not null check (length(plan_tier) between 1 and 120 and plan_tier !~ '[[:cntrl:]]'),
  full_monthly_premium numeric(10,2) not null check (full_monthly_premium>0 and full_monthly_premium<=100000),
  source text not null check (length(source) between 1 and 160),
  sort_order integer not null default 0,
  primary key (cycle_id,plan_tier)
);
alter table silo_pay_review.medical_rates enable row level security;
revoke all on silo_pay_review.medical_rates from public, anon, authenticated;

create or replace function public.owner_pay_review_letter_medical_rates(p_cycle uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  if coalesce(current_setting('request.method',true),'') <> 'POST'
     or coalesce(current_setting('request.path',true),'') <> '/rpc/owner_pay_review_letter_medical_rates'
     or not silo_pay_review.can_use(p_cycle,'decide') or not silo_pay_review.can_use(p_cycle,'export') then
    raise exception 'benefit editing unavailable' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('plan_tier',r.plan_tier,
    'full_monthly_premium',r.full_monthly_premium) order by r.sort_order,r.plan_tier),'[]'::jsonb)
    from silo_pay_review.medical_rates r where r.cycle_id=p_cycle);
end;
$$;
revoke all on function public.owner_pay_review_letter_medical_rates(uuid) from public, anon, authenticated;
grant execute on function public.owner_pay_review_letter_medical_rates(uuid) to authenticated;

create or replace function public.owner_pay_review_save_letter_benefits(
  p_cycle uuid, p_person uuid, p_expected integer, p_medical text,
  p_plan text, p_premium numeric, p_months integer, p_match numeric, p_source text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_support text;
  v_version integer;
  v_dates text[];
  v_versions text[];
  v_new text;
  v_catalog_premium numeric;
begin
  if coalesce(current_setting('request.method',true),'') <> 'POST'
     or coalesce(current_setting('request.path',true),'') <> '/rpc/owner_pay_review_save_letter_benefits'
     or not silo_pay_review.can_use(p_cycle,'decide') or not silo_pay_review.can_use(p_cycle,'export') then
    raise exception 'benefit editing unavailable' using errcode='42501';
  end if;

  select p.support into v_support
    from silo_pay_review.people p where p.cycle_id=p_cycle and p.id=p_person for update;
  if not found or not silo_pay_review.can_use(p_cycle,'decide') or not silo_pay_review.can_use(p_cycle,'export') then
    raise exception 'benefit editing unavailable' using errcode='42501';
  end if;
  select array_agg(m[1]) into v_versions from regexp_matches(v_support,'^Letter benefits version:[ \t]*([0-9]{1,9})[ \t\r]*$','gim') m;
  v_version := coalesce(v_versions[1]::integer,0);
  if coalesce(array_length(v_versions,1),0)>1 or p_expected is distinct from v_version or v_version>=999999998 then
    raise exception 'benefit inputs changed; reload the review' using errcode='40001';
  end if;
  select array_agg(m[1]) into v_dates from regexp_matches(v_support,'^Letter effective date:[ \t]*([0-9]{4}-[0-9]{2}-[0-9]{2})[ \t\r]*$','gim') m;
  if coalesce(array_length(v_dates,1),0)<>1 or left(v_dates[1],5)<>'2027-' then
    raise exception 'this benefit editor is for the configured 2027 cycle only' using errcode='22023';
  end if;

  p_plan := nullif(btrim(coalesce(p_plan,'')),'');
  p_source := nullif(btrim(coalesce(p_source,'')),'');
  if p_medical is null or p_medical not in ('unknown','no','yes') or p_source is null
      or length(p_source)>160 or p_source ~ '[[:cntrl:]]' then
    raise exception 'invalid participation status or source reference' using errcode='22023';
  end if;
  if p_medical='yes' then
    select r.full_monthly_premium into v_catalog_premium from silo_pay_review.medical_rates r
      where r.cycle_id=p_cycle and r.plan_tier=p_plan;
    if not found or p_premium is distinct from v_catalog_premium then
      raise exception 'select a current plan and tier from the cycle rate table' using errcode='22023';
    end if;
    p_premium:=v_catalog_premium;
    if p_plan is null or length(p_plan)>120 or p_plan ~ '[[:cntrl:]]'
        or p_premium is null or not (p_premium>0 and p_premium<=100000 and p_premium=round(p_premium,2))
        or p_months is null or p_months not between 1 and 12 then
      raise exception 'plan, exact monthly premium and covered months required' using errcode='22023';
    end if;
  elsif p_plan is not null or p_premium is not null or p_months is not null then
    raise exception 'no plan amounts without participating status' using errcode='22023';
  end if;
  if p_match is not null then
    raise exception '401(k) is a plan policy, not an employee dollar input' using errcode='22023';
  end if;

  select string_agg(line, E'\n' order by ord) into v_new
  from regexp_split_to_table(v_support,E'\\r?\\n') with ordinality as x(line,ord)
  where line !~* '^(Letter benefit year|Letter medical enrollment|Letter medical plan and tier|Letter full monthly medical premium|Letter covered months|Letter verified employer 401\(k\) match|Letter benefits source|Letter benefits version)[ \t]*:';
  v_new := concat_ws(E'\n',nullif(v_new,''),'Letter benefit year: 2027',
    'Letter medical enrollment: '||case p_medical when 'yes' then 'Confirmed' when 'no' then 'Not participating' else 'Unknown' end,
    case when p_medical='yes' then 'Letter medical plan and tier: '||p_plan end,
    case when p_medical='yes' then 'Letter full monthly medical premium: '||round(p_premium,2)::text end,
    case when p_medical='yes' then 'Letter covered months: '||p_months::text end,
    'Letter benefits source: '||p_source, 'Letter benefits version: '||(v_version+1)::text);
  if length(v_new)>5000 then raise exception 'supporting record is full; no data was changed' using errcode='22023'; end if;

  update silo_pay_review.people set support=v_new where cycle_id=p_cycle and id=p_person;
  insert into silo_pay_review.letter_benefit_edits(cycle_id,person_id,version,actor_id)
    values(p_cycle,p_person,v_version+1,auth.uid());
  return jsonb_build_object('support',v_new);
end;
$$;

revoke all on function public.owner_pay_review_save_letter_benefits(uuid,uuid,integer,text,text,numeric,integer,numeric,text) from public, anon, authenticated;
grant execute on function public.owner_pay_review_save_letter_benefits(uuid,uuid,integer,text,text,numeric,integer,numeric,text) to authenticated;
