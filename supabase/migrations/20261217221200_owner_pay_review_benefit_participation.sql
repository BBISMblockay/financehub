-- Review-only participation edits. No changes to employees, payroll or enrollment on deploy.
create or replace function public.owner_pay_review_save_benefit_participation(
  p_cycle uuid, p_person uuid, p_expected integer, p_medical text,
  p_plan text, p_premium numeric, p_months integer, p_retirement text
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
  v_current_year boolean;
begin
  if coalesce(current_setting('request.method',true),'') <> 'POST'
     or coalesce(current_setting('request.path',true),'') <> '/rpc/owner_pay_review_save_benefit_participation'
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
  if (p_medical is null and p_retirement is null)
     or (p_medical is not null and p_medical not in ('unknown','no','yes','ineligible'))
     or (p_retirement is not null and p_retirement not in ('unknown','no','yes','ineligible')) then
    raise exception 'invalid benefit participation status' using errcode='22023';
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
  select count(*)=1 and count(*) filter(where m[1]='2027')=1 into v_current_year
  from regexp_matches(v_support,'^Letter benefit year:[ \t]*([0-9]{4})[ \t\r]*$','gim') m;
  -- Preserve untouched benefit elections, other support, and historical source notes.
  select string_agg(line, E'\n' order by ord) into v_new
  from regexp_split_to_table(v_support,E'\\r?\\n') with ordinality as x(line,ord)
  where line !~* '^(Letter benefit year|Letter benefits version)[ \t]*:'
    and ((p_medical is null and v_current_year) or line !~* '^(Letter medical enrollment|Letter medical plan and tier|Letter full monthly medical premium|Letter covered months)[ \t]*:')
    and ((p_retirement is null and v_current_year) or line !~* '^Letter 401\(k\) participation[ \t]*:');
  v_new := concat_ws(E'\n',nullif(v_new,''),'Letter benefit year: 2027',
    case when p_medical is not null then 'Letter medical enrollment: '||
      case p_medical when 'yes' then 'Confirmed' when 'no' then 'Not participating' when 'ineligible' then 'Not eligible' else 'Unknown' end end,
    case when p_medical='yes' then 'Letter medical plan and tier: '||p_plan end,
    case when p_medical='yes' then 'Letter full monthly medical premium: '||round(p_premium,2)::text end,
    case when p_medical='yes' then 'Letter covered months: '||p_months::text end,
    case when p_retirement is not null then 'Letter 401(k) participation: '||
      case p_retirement when 'yes' then 'Participating' when 'no' then 'Not participating' when 'ineligible' then 'Not eligible' else 'Not verified' end end,
    'Letter benefits version: '||(v_version+1)::text);
  if length(v_new)>5000 then raise exception 'supporting record is full; no data was changed' using errcode='22023'; end if;

  update silo_pay_review.people set support=v_new where cycle_id=p_cycle and id=p_person;
  insert into silo_pay_review.letter_benefit_edits(cycle_id,person_id,version,actor_id)
    values(p_cycle,p_person,v_version+1,auth.uid());
  return jsonb_build_object('support',v_new);
end;
$$;

revoke all on function public.owner_pay_review_save_benefit_participation(uuid,uuid,integer,text,text,numeric,integer,text) from public, anon, authenticated;
grant execute on function public.owner_pay_review_save_benefit_participation(uuid,uuid,integer,text,text,numeric,integer,text) to authenticated;
