-- The compensation letter is saved per review cycle: wording, benefit terms and what it shows.
-- Structure and rules only. Until a cycle has a saved letter the page uses its built-in one.
create table if not exists silo_pay_review.letter_versions (
  cycle_id uuid not null references silo_pay_review.cycles(id),
  version integer not null check (version > 0),
  title text not null check (length(title) between 1 and 200 and title !~ '[[:cntrl:]]'),
  opening text not null check (length(opening) between 1 and 4000),
  benefits text not null check (length(benefits) <= 4000),
  medical text not null check (length(medical) <= 4000),
  retirement text not null check (length(retirement) <= 4000),
  closing text not null check (length(closing) <= 4000),
  signoff text not null check (length(signoff) <= 4000),
  -- Blank means the company does not state that term, and the letter leaves it out.
  medical_share numeric(5,2) check (medical_share between 0 and 100),
  match_percent numeric(5,2) check (match_percent between 0 and 100),
  show_other boolean not null,
  show_total boolean not null,
  saved_by uuid not null references auth.users(id),
  saved_at timestamptz not null default now(),
  primary key (cycle_id,version),
  check (concat(opening,benefits,medical,retirement,closing,signoff) !~ '[\x01-\x09\x0b-\x1f\x7f]')
);
alter table silo_pay_review.letter_versions enable row level security;
revoke all on silo_pay_review.letter_versions from public, anon, authenticated;

create or replace function silo_pay_review.current_letter(p_cycle uuid)
returns jsonb language sql stable set search_path = ''
as $$
  select jsonb_build_object('version',l.version,'at',l.saved_at,'by',(select pr.name from public.profiles pr where pr.id=l.saved_by),
    'title',l.title,'opening',l.opening,'benefits',l.benefits,'medical',l.medical,'retirement',l.retirement,
    'closing',l.closing,'signoff',l.signoff,'medical_share',l.medical_share,'match_percent',l.match_percent,
    'show_other',l.show_other,'show_total',l.show_total)
  from silo_pay_review.letter_versions l where l.cycle_id=p_cycle order by l.version desc limit 1;
$$;
revoke all on function silo_pay_review.current_letter(uuid) from public, anon, authenticated;

-- Each save adds a version, so an earlier letter is never overwritten.
create or replace function public.owner_pay_review_save_letter(p_cycle uuid, p_expected integer, p_letter jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_last integer;
  v_text constant text[] := array['title','opening','benefits','medical','retirement','closing','signoff'];
  v_number constant text[] := array['medical_share','match_percent'];
  v_switch constant text[] := array['show_other','show_total'];
begin
  -- Accept direct POSTs to this dedicated review path, not the generic SQL/report RPC.
  if coalesce(current_setting('request.method',true),'') <> 'POST'
     or coalesce(current_setting('request.path',true),'') <> '/rpc/owner_pay_review_save_letter'
     or not silo_pay_review.can_use(p_cycle,'decide') or not silo_pay_review.can_use(p_cycle,'export') then
    raise exception 'letter unavailable' using errcode='42501';
  end if;
  -- One save at a time for a cycle; recheck access after the wait.
  perform 1 from silo_pay_review.cycles c where c.id=p_cycle for update;
  if not silo_pay_review.can_use(p_cycle,'decide') or not silo_pay_review.can_use(p_cycle,'export') then
    raise exception 'letter unavailable' using errcode='42501';
  end if;
  select coalesce(max(l.version),0) into v_last from silo_pay_review.letter_versions l where l.cycle_id=p_cycle;
  if p_expected is distinct from v_last then
    raise exception 'letter changed; reload the review' using errcode='40001';
  end if;
  if p_letter is null or jsonb_typeof(p_letter)<>'object' then
    raise exception 'invalid letter' using errcode='22023';
  end if;
  if exists (select 1 from jsonb_object_keys(p_letter) k where k<>all(v_text||v_number||v_switch))
     or exists (select 1 from unnest(v_text) k where jsonb_typeof(p_letter->k) is distinct from 'string')
     or exists (select 1 from unnest(v_number) k where coalesce(jsonb_typeof(p_letter->k),'missing') not in ('number','null'))
     or exists (select 1 from unnest(v_switch) k where jsonb_typeof(p_letter->k) is distinct from 'boolean')
     or btrim(p_letter->>'title')='' or btrim(p_letter->>'opening',E' \n')='' then
    raise exception 'invalid letter' using errcode='22023';
  end if;
  if exists (select 1 from unnest(v_number) k where (p_letter->>k)::numeric<>round((p_letter->>k)::numeric,2)) then
    raise exception 'percentages take two decimals' using errcode='22023';
  end if;
  begin
    insert into silo_pay_review.letter_versions(cycle_id,version,title,opening,benefits,medical,retirement,closing,signoff,
      medical_share,match_percent,show_other,show_total,saved_by)
    values(p_cycle,v_last+1,btrim(p_letter->>'title'),p_letter->>'opening',p_letter->>'benefits',p_letter->>'medical',
      p_letter->>'retirement',p_letter->>'closing',p_letter->>'signoff',(p_letter->>'medical_share')::numeric,
      (p_letter->>'match_percent')::numeric,(p_letter->>'show_other')::boolean,(p_letter->>'show_total')::boolean,auth.uid());
  exception when check_violation or not_null_violation or numeric_value_out_of_range then
    raise exception 'invalid letter' using errcode='22023';
  end;
  return silo_pay_review.current_letter(p_cycle);
end;
$$;
revoke all on function public.owner_pay_review_save_letter(uuid,integer,jsonb) from public, anon, authenticated;
grant execute on function public.owner_pay_review_save_letter(uuid,integer,jsonb) to authenticated;

-- The one reader of a review now carries its saved letter. Same gate, same reviewers.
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
    'letter', silo_pay_review.current_letter(c.id),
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
