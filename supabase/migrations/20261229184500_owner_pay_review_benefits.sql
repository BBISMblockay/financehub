-- Employer benefit costs beside pay in the private compensation review.
-- Structure and rules only: no employee, enrollment or rate data is in this file.
-- The browser reads the enrollment file and sends plan, tier, status and cost.
-- Any other key is refused here, so an identifier cannot be stored by mistake.
create table if not exists silo_pay_review.benefit_imports (
  id bigint generated always as identity primary key,
  cycle_id uuid not null references silo_pay_review.cycles(id),
  plan_year integer not null check (plan_year between 2000 and 2100),
  people integer not null check (people > 0),
  -- Every benefit the file has an employer cost for. A person with no row for one is unknown, not $0.
  covered text[] not null check (cardinality(covered) between 1 and 60 and array_position(covered,null) is null),
  imported_by uuid not null references auth.users(id),
  imported_at timestamptz not null default now()
);
create index if not exists benefit_imports_cycle_idx on silo_pay_review.benefit_imports(cycle_id,id desc);
-- One current set per cycle: a new import replaces the one before it.
create table if not exists silo_pay_review.benefits (
  cycle_id uuid not null,
  person_id uuid not null,
  benefit text not null check (length(benefit) between 1 and 60 and benefit !~ '[[:cntrl:]]'),
  status text not null check (status in ('enrolled','declined')),
  plan text check (length(plan) between 1 and 120 and plan !~ '[[:cntrl:]]'),
  tier text check (length(tier) between 1 and 60 and tier !~ '[[:cntrl:]]'),
  months integer check (months between 1 and 12),
  employee_monthly numeric(10,2) check (employee_monthly >= 0 and employee_monthly <= 100000),
  employer_monthly numeric(10,2) check (employer_monthly >= 0 and employer_monthly <= 100000),
  sort_order integer not null default 0,
  import_id bigint not null references silo_pay_review.benefit_imports(id),
  primary key (cycle_id,person_id,benefit),
  foreign key (cycle_id,person_id) references silo_pay_review.people(cycle_id,id),
  check ((status='enrolled' and plan is not null and months is not null and employee_monthly is not null and employer_monthly is not null)
    or (status='declined' and plan is null and tier is null and months is null and employee_monthly is null and employer_monthly is null))
);
alter table silo_pay_review.benefit_imports enable row level security;
alter table silo_pay_review.benefits enable row level security;
revoke all on silo_pay_review.benefit_imports, silo_pay_review.benefits from public, anon, authenticated;
revoke all on all sequences in schema silo_pay_review from public, anon, authenticated;

-- What the last import wrote as a person's medical election. Kept apart from the
-- cost rows and from the letter's edit version: a later import may change the
-- election only while the letter still says exactly this.
create table if not exists silo_pay_review.letter_medical_imports (
  cycle_id uuid not null,
  person_id uuid not null,
  medical text not null,
  primary key (cycle_id,person_id),
  foreign key (cycle_id,person_id) references silo_pay_review.people(cycle_id,id)
);
alter table silo_pay_review.letter_medical_imports enable row level security;
revoke all on silo_pay_review.letter_medical_imports from public, anon, authenticated;

create or replace function silo_pay_review.letter_medical_lines(p_support text)
returns text language sql immutable set search_path = ''
as $$
  select string_agg(btrim(line,E' \t\r'),E'\n' order by btrim(line,E' \t\r') collate "C")
  from regexp_split_to_table(p_support,E'\n') line
  where line ~* '^(Letter benefit year|Letter medical enrollment|Letter medical plan and tier|Letter full monthly medical premium|Letter covered months)[ \t]*:';
$$;
revoke all on function silo_pay_review.letter_medical_lines(text) from public, anon, authenticated;

-- Writes one person's medical election into the letter lines. A choice a reviewer
-- made by hand is kept. Returns whether the letter now follows the file.
create or replace function silo_pay_review.fill_letter_medical(
  p_cycle uuid, p_person uuid, p_year integer, p_actor uuid, p_status text, p_total numeric, p_months integer
) returns boolean language plpgsql set search_path = ''
as $$
declare
  v_support text;
  v_versions text[];
  v_dates text[];
  v_years text[];
  v_status text[];
  v_version integer;
  v_current boolean;
  v_ours boolean;
  v_tiers text[];
  v_new text;
begin
  select p.support into v_support from silo_pay_review.people p
    where p.cycle_id=p_cycle and p.id=p_person for update;
  select array_agg(m[1]) into v_versions from regexp_matches(v_support,'^Letter benefits version:[ \t]*([0-9]{1,9})[ \t\r]*$','gim') m;
  select array_agg(m[1]) into v_dates from regexp_matches(v_support,'^Letter effective date:[ \t]*([0-9]{4})-[0-9]{2}-[0-9]{2}[ \t\r]*$','gim') m;
  select array_agg(m[1]) into v_years from regexp_matches(v_support,'^Letter benefit year:[ \t]*([0-9]{4})[ \t\r]*$','gim') m;
  select array_agg(lower(m[1])) into v_status from regexp_matches(v_support,'^Letter medical enrollment:[ \t]*([^\r\n]*?)[ \t\r]*$','gin') m;
  v_version := coalesce(v_versions[1]::integer,0);
  v_current := coalesce(cardinality(v_years)=1 and v_years[1]=p_year::text,false);
  v_ours := exists (select 1 from silo_pay_review.letter_medical_imports i where i.cycle_id=p_cycle and i.person_id=p_person
    and i.medical=silo_pay_review.letter_medical_lines(v_support));
  if coalesce(cardinality(v_versions),0)>1 or v_version>=999999998
     or v_dates is null or cardinality(v_dates)<>1 or v_dates[1]<>p_year::text then return false; end if;
  if v_current and v_status is not null and v_status[1]<>'unknown' and not v_ours then return false; end if;

  if p_status='enrolled' then
    select array_agg(r.plan_tier) into v_tiers from silo_pay_review.medical_rates r
      where r.cycle_id=p_cycle and r.full_monthly_premium=p_total;
    -- No rate, or two tiers at one price: do not guess a plan for a letter.
    if v_tiers is null or cardinality(v_tiers)<>1 then p_status:=null; end if;
  end if;
  -- Nothing certain to say, and nothing of ours to take back.
  if p_status is null and not (v_ours and v_current) then return false; end if;

  select string_agg(line, E'\n' order by ord) into v_new
  from regexp_split_to_table(v_support,E'\\r?\\n') with ordinality as x(line,ord)
  where line !~* '^(Letter benefit year|Letter benefits version|Letter medical enrollment|Letter medical plan and tier|Letter full monthly medical premium|Letter covered months|Letter benefits source)[ \t]*:'
    and (v_current or line !~* '^Letter 401\(k\) participation[ \t]*:');
  v_new := concat_ws(E'\n',nullif(v_new,''),'Letter benefit year: '||p_year,
    'Letter medical enrollment: '||case p_status when 'enrolled' then 'Confirmed' when 'declined' then 'Not participating' else 'Unknown' end,
    case when p_status='enrolled' then 'Letter medical plan and tier: '||v_tiers[1] end,
    case when p_status='enrolled' then 'Letter full monthly medical premium: '||round(p_total,2)::text end,
    case when p_status='enrolled' then 'Letter covered months: '||p_months::text end,
    'Letter benefits source: Enrollment file',
    'Letter benefits version: '||(v_version+1)::text);
  if silo_pay_review.letter_medical_lines(v_new)=silo_pay_review.letter_medical_lines(v_support) and v_ours then
    return true;
  end if;
  if length(v_new)>5000 then return false; end if;
  update silo_pay_review.people set support=v_new where cycle_id=p_cycle and id=p_person;
  insert into silo_pay_review.letter_benefit_edits(cycle_id,person_id,version,actor_id)
    values(p_cycle,p_person,v_version+1,p_actor);
  insert into silo_pay_review.letter_medical_imports(cycle_id,person_id,medical)
    values(p_cycle,p_person,silo_pay_review.letter_medical_lines(v_new))
    on conflict (cycle_id,person_id) do update set medical=excluded.medical;
  return true;
end;
$$;
revoke all on function silo_pay_review.fill_letter_medical(uuid,uuid,integer,uuid,text,numeric,integer) from public, anon, authenticated;

create or replace function public.owner_pay_review_import_benefits(
  p_cycle uuid, p_year integer, p_expected bigint, p_covered text[], p_people jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_last bigint;
  v_import bigint;
  v_count integer;
  v_letters integer := 0;
  v_kept integer := 0;
  v_written boolean;
  v_person record;
begin
  -- Accept direct POSTs to this dedicated review path, not the generic SQL/report RPC.
  if coalesce(current_setting('request.method',true),'') <> 'POST'
     or coalesce(current_setting('request.path',true),'') <> '/rpc/owner_pay_review_import_benefits'
     or not silo_pay_review.can_use(p_cycle,'decide') or not silo_pay_review.can_use(p_cycle,'export') then
    raise exception 'benefit import unavailable' using errcode='42501';
  end if;
  -- One import at a time for a cycle; recheck access after the wait.
  perform 1 from silo_pay_review.cycles c where c.id=p_cycle for update;
  if not silo_pay_review.can_use(p_cycle,'decide') or not silo_pay_review.can_use(p_cycle,'export') then
    raise exception 'benefit import unavailable' using errcode='42501';
  end if;
  select max(i.id) into v_last from silo_pay_review.benefit_imports i where i.cycle_id=p_cycle;
  if p_expected is distinct from coalesce(v_last,0) then
    raise exception 'benefits changed; reload the review' using errcode='40001';
  end if;
  if p_year is null or p_year not between 2000 and 2100 or p_people is null or jsonb_typeof(p_people)<>'array'
     or jsonb_array_length(p_people) not between 1 and 5000 then
    raise exception 'invalid benefit import' using errcode='22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_people) e(v)
      where jsonb_typeof(e.v)<>'object' or jsonb_typeof(e.v->'benefits') is distinct from 'array'
        or jsonb_typeof(e.v->'person') is distinct from 'string') then
    raise exception 'invalid benefit import' using errcode='22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_people) e(v), jsonb_object_keys(e.v) k where k not in ('person','benefits'))
     or exists (select 1 from jsonb_array_elements(p_people) e(v)
       where jsonb_array_length(e.v->'benefits') not between 1 and 30)
     or exists (select 1 from jsonb_array_elements(p_people) e(v), jsonb_array_elements(e.v->'benefits') b(v)
       where jsonb_typeof(b.v)<>'object') then
    raise exception 'invalid benefit import' using errcode='22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_people) e(v), jsonb_array_elements(e.v->'benefits') b(v), jsonb_object_keys(b.v) k
       where k not in ('benefit','status','plan','tier','months','employee_monthly','employer_monthly')) then
    raise exception 'only plan, tier, status and cost can be imported' using errcode='22023';
  end if;
  if p_covered is null or cardinality(p_covered) not between 1 and 60
     or exists (select 1 from unnest(p_covered) c where c is null or c<>btrim(c) or length(c) not between 1 and 60 or c ~ '[[:cntrl:]]')
     or (select count(distinct lower(c)) from unnest(p_covered) c)<>cardinality(p_covered)
     or exists (select 1 from jsonb_array_elements(p_people) e(v), jsonb_array_elements(e.v->'benefits') b(v)
       where not exists (select 1 from unnest(p_covered) c where lower(c)=lower(btrim(b.v->>'benefit')))) then
    raise exception 'each benefit must be one the file covers' using errcode='22023';
  end if;
  select count(*) into v_count from jsonb_array_elements(p_people);
  if v_count <> (select count(distinct p.id) from jsonb_array_elements(p_people) e(v)
      join silo_pay_review.people p on p.cycle_id=p_cycle and p.id::text=e.v->>'person') then
    raise exception 'each person must be in this review, once' using errcode='22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_people) e(v), jsonb_array_elements(e.v->'benefits') b(v),
      lateral (values (b.v->'employee_monthly'),(b.v->'employer_monthly'),(b.v->'months')) n(v)
      where n.v is not null and jsonb_typeof(n.v) not in ('number','null')) then
    raise exception 'costs must be numbers' using errcode='22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_people) e(v), jsonb_array_elements(e.v->'benefits') b(v),
      lateral (values ((b.v->>'employee_monthly')::numeric),((b.v->>'employer_monthly')::numeric)) n(v)
      where n.v<>round(n.v,2)) or exists (select 1 from jsonb_array_elements(p_people) e(v), jsonb_array_elements(e.v->'benefits') b(v)
      where (b.v->>'months')::numeric<>trunc((b.v->>'months')::numeric)) then
    raise exception 'costs must be in whole cents and months whole' using errcode='22023';
  end if;

  delete from silo_pay_review.benefits where cycle_id=p_cycle;
  insert into silo_pay_review.benefit_imports(cycle_id,plan_year,people,covered,imported_by)
    values(p_cycle,p_year,v_count,p_covered,auth.uid()) returning id into v_import;
  begin
    insert into silo_pay_review.benefits(cycle_id,person_id,benefit,status,plan,tier,months,employee_monthly,employer_monthly,sort_order,import_id)
    select p_cycle,(e.v->>'person')::uuid,btrim(b.v->>'benefit'),b.v->>'status',nullif(btrim(b.v->>'plan'),''),nullif(btrim(b.v->>'tier'),''),
      (b.v->>'months')::integer,(b.v->>'employee_monthly')::numeric,(b.v->>'employer_monthly')::numeric,b.ord,v_import
    from jsonb_array_elements(p_people) e(v), jsonb_array_elements(e.v->'benefits') with ordinality b(v,ord);
  exception when check_violation or not_null_violation or unique_violation or numeric_value_out_of_range then
    raise exception 'a benefit in the file is incomplete, repeated or out of range' using errcode='22023';
  end;

  for v_person in
    select p.id, b.status, b.employee_monthly+b.employer_monthly as total, b.months, b.person_id is not null as has_medical
    from silo_pay_review.people p
    left join silo_pay_review.benefits b on b.cycle_id=p.cycle_id and b.person_id=p.id and lower(b.benefit)='medical'
    where p.cycle_id=p_cycle and (b.person_id is not null or exists (select 1 from silo_pay_review.letter_medical_imports i
      where i.cycle_id=p.cycle_id and i.person_id=p.id))
    order by p.id
  loop
    v_written := silo_pay_review.fill_letter_medical(p_cycle,v_person.id,p_year,auth.uid(),
      v_person.status,v_person.total,v_person.months);
    if v_person.has_medical then
      if v_written then v_letters := v_letters+1; else v_kept := v_kept+1; end if;
    end if;
  end loop;
  return jsonb_build_object('import',v_import,'people',v_count,'letters',v_letters,'letters_kept',v_kept);
end;
$$;
revoke all on function public.owner_pay_review_import_benefits(uuid,integer,bigint,text[],jsonb) from public, anon, authenticated;
grant execute on function public.owner_pay_review_import_benefits(uuid,integer,bigint,text[],jsonb) to authenticated;

-- The two reviewer edits below are unchanged except that a medical choice ends the import's hold on it.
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
  -- A medical choice made here belongs to the reviewer, even one that matches the last file.
  if p_medical is not null then
    delete from silo_pay_review.letter_medical_imports i where i.cycle_id=p_cycle and i.person_id=p_person;
  end if;
  insert into silo_pay_review.letter_benefit_edits(cycle_id,person_id,version,actor_id)
    values(p_cycle,p_person,v_version+1,auth.uid());
  return jsonb_build_object('support',v_new);
end;
$$;

revoke all on function public.owner_pay_review_save_benefit_participation(uuid,uuid,integer,text,text,numeric,integer,text) from public, anon, authenticated;
grant execute on function public.owner_pay_review_save_benefit_participation(uuid,uuid,integer,text,text,numeric,integer,text) to authenticated;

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
  -- This call always sets medical, so the choice is now the reviewer's.
  delete from silo_pay_review.letter_medical_imports i where i.cycle_id=p_cycle and i.person_id=p_person;
  insert into silo_pay_review.letter_benefit_edits(cycle_id,person_id,version,actor_id)
    values(p_cycle,p_person,v_version+1,auth.uid());
  return jsonb_build_object('support',v_new);
end;
$$;

revoke all on function public.owner_pay_review_save_letter_benefits(uuid,uuid,integer,text,text,numeric,integer,numeric,text) from public, anon, authenticated;
grant execute on function public.owner_pay_review_save_letter_benefits(uuid,uuid,integer,text,text,numeric,integer,numeric,text) to authenticated;

-- The one reader of a review now carries each person's benefits. Same gate, same reviewers.
create or replace function public.owner_pay_review_open(p_cycle uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare out_value jsonb;
begin
  -- Accept direct POSTs to this dedicated review path, not the generic SQL/report RPC.
  if coalesce(current_setting('request.method',true),'') <> 'POST'
     or coalesce(current_setting('request.path',true),'') not in ('/rpc/owner_pay_review_open','/rpc/owner_pay_review_export')
     or not silo_pay_review.can_use(p_cycle,'view') then
    raise exception 'Review unavailable for this session' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'title', c.title, 'open', c.open,
    'can_decide', silo_pay_review.can_use(c.id,'decide'),
    'can_export', silo_pay_review.can_use(c.id,'export'),
    'benefits_import', (select jsonb_build_object('id',i.id,'plan_year',i.plan_year,'at',i.imported_at,'covered',i.covered)
      from silo_pay_review.benefit_imports i where i.cycle_id=c.id order by i.id desc limit 1),
    'people', coalesce((select jsonb_agg(jsonb_build_object(
      'id',p.id,'name',p.employee_name,'position',p.position,'location',p.location,
      'basis',p.basis,'base',p.base,'market_low',p.market_low,'market_mid',p.market_mid,'target',p.target,
      'cpi_base',p.cpi_base,'floor_base',p.floor_base,'option_base',p.option_base,'existing_base',p.existing_base,
      'verify_active',p.verify_active,'support',p.support,
      'avatar_url',(select pr.avatar_url from public.profiles pr
        join public.entity_memberships em on em.user_id=pr.id and em.entity_id=c.company_entity_id
        where pr.id=p.matched_profile_id and pr.is_active is true
          and position('/storage/v1/object/public/avatars/' || pr.id::text || '/avatar.' in pr.avatar_url) > 0),
      'benefits',(select jsonb_agg(jsonb_build_object('benefit',b.benefit,'status',b.status,'plan',b.plan,
        'tier',b.tier,'months',b.months,'employee_monthly',b.employee_monthly,'employer_monthly',b.employer_monthly)
        order by b.sort_order,b.benefit) from silo_pay_review.benefits b where b.cycle_id=p.cycle_id and b.person_id=p.id),
      'decision_revision',coalesce(d.version,-(select max(v.version) from silo_pay_review.decision_versions v
        where v.cycle_id=p.cycle_id and v.person_id=p.id),0),
      'decision',case when d.person_id is null then null else jsonb_build_object(
        'choice',d.choice,'new_base',d.new_base,'note',d.note,'version',d.version,
        'confirmed_active',d.confirmed_active,'at',d.decided_at) end
    ) order by p.rank) from silo_pay_review.people p
    left join silo_pay_review.decisions d on (d.cycle_id,d.person_id)=(p.cycle_id,p.id)
    where p.cycle_id = c.id),'[]'::jsonb))
  into out_value from silo_pay_review.cycles c where c.id=p_cycle;
  return out_value;
end;
$$;
revoke all on function public.owner_pay_review_open(uuid) from public, anon, authenticated;
grant execute on function public.owner_pay_review_open(uuid) to authenticated;
