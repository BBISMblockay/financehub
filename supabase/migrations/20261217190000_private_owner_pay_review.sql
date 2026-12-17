-- Empty, deny-by-default owner pay review. No employee, roster, or grant seeds.
-- Do not expose this schema in PostgREST or the reporting/AI catalogs.
create schema if not exists silo_pay_review;
revoke all on schema silo_pay_review from public, anon, authenticated;

create table if not exists silo_pay_review.cycles (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id),
  title text not null check (length(title) between 1 and 100),
  open boolean not null default false
);
create table if not exists silo_pay_review.reviewers (
  cycle_id uuid not null references silo_pay_review.cycles(id),
  user_id uuid not null references auth.users(id),
  decide boolean not null default false,
  export_csv boolean not null default false,
  primary key (cycle_id,user_id)
);
create table if not exists silo_pay_review.people (
  id uuid primary key default gen_random_uuid(),
  cycle_id uuid not null references silo_pay_review.cycles(id),
  rank integer not null check(rank > 0),
  employee_name text not null check(length(employee_name) between 1 and 150),
  position text not null check(length(position) <= 160),
  location text not null check(length(location) <= 160),
  basis text not null check(basis in ('salary','hourly')),
  base numeric(12,2) not null check(base > 0 and base <= 10000000),
  market_low numeric(12,2) check(market_low > 0),
  market_mid numeric(12,2) check(market_mid > 0),
  target numeric(12,2) check(target > 0),
  cpi_base numeric(12,2) check(cpi_base >= base),
  floor_base numeric(12,2) check(floor_base >= base),
  option_base numeric(12,2) check(option_base >= base),
  existing_base numeric(12,2) check(existing_base >= base),
  verify_active boolean not null default false,
  matched_profile_id uuid references public.profiles(id),
  support text not null default '' check(length(support) <= 5000),
  unique(cycle_id,rank),
  unique(cycle_id,id),
  check(basis != 'hourly' or base <= 10000)
);
create table if not exists silo_pay_review.decisions (
  cycle_id uuid not null,
  person_id uuid not null,
  choice text not null check(choice in ('hold','cpi','floor','option','existing','custom','defer')),
  new_base numeric(12,2),
  note text not null default '' check(length(note) <= 2000),
  confirmed_active boolean not null default false,
  version integer not null check(version > 0),
  decided_by uuid not null references auth.users(id),
  decided_at timestamptz not null default now(),
  primary key(cycle_id, person_id),
  foreign key(cycle_id,person_id) references silo_pay_review.people(cycle_id,id),
  check((choice = 'defer' and new_base is null) or (choice != 'defer' and new_base > 0))
);
-- Private append-only decision snapshots; no browser read/write surface.
create table if not exists silo_pay_review.decision_versions (
  cycle_id uuid not null,
  person_id uuid not null,
  version integer not null check(version > 0),
  choice text not null check(choice in ('hold','cpi','floor','option','existing','custom','defer')),
  new_base numeric(12,2),
  note text not null check(length(note) <= 2000),
  confirmed_active boolean not null,
  decided_by uuid not null references auth.users(id),
  decided_at timestamptz not null,
  primary key(cycle_id,person_id,version),
  foreign key(cycle_id,person_id) references silo_pay_review.people(cycle_id,id),
  check((choice = 'defer' and new_base is null) or (choice != 'defer' and new_base > 0))
);
create table if not exists silo_pay_review.events (
  id bigint generated always as identity primary key,
  cycle_id uuid not null references silo_pay_review.cycles(id),
  person_id uuid,
  actor_id uuid not null references auth.users(id),
  event text not null check(event in ('saved','exported')),
  at timestamptz not null default now(),
  foreign key(cycle_id,person_id) references silo_pay_review.people(cycle_id,id)
);
alter table silo_pay_review.cycles enable row level security;
alter table silo_pay_review.reviewers enable row level security;
alter table silo_pay_review.people enable row level security;
alter table silo_pay_review.decisions enable row level security;
alter table silo_pay_review.decision_versions enable row level security;
alter table silo_pay_review.events enable row level security;
revoke all on all tables in schema silo_pay_review from public, anon, authenticated;
revoke all on all sequences in schema silo_pay_review from public, anon, authenticated;

create or replace function silo_pay_review.can_use(p_cycle uuid, p_cap text)
returns boolean language sql stable set search_path = ''
as $$
  select coalesce(auth.jwt()->>'aal','') = 'aal2'
     and coalesce(auth.jwt()->>'is_anonymous','false') = 'false'
     and exists (
       select 1
       from silo_pay_review.cycles c
       join silo_pay_review.reviewers g on g.cycle_id = c.id and g.user_id = auth.uid()
       join public.entity_memberships m on m.entity_id = c.company_entity_id and m.user_id = g.user_id
       join public.profiles p on p.id = g.user_id and p.is_active is true
       where c.id = p_cycle and c.company_entity_id = public.active_company_id()
         and case p_cap when 'view' then true when 'decide' then c.open and g.decide
                        when 'export' then g.export_csv else false end
     );
$$;
revoke all on function silo_pay_review.can_use(uuid,text) from public, anon, authenticated;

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
    'people', coalesce((select jsonb_agg(jsonb_build_object(
      'id',p.id,'name',p.employee_name,'position',p.position,'location',p.location,
      'basis',p.basis,'base',p.base,'market_low',p.market_low,'market_mid',p.market_mid,'target',p.target,
      'cpi_base',p.cpi_base,'floor_base',p.floor_base,'option_base',p.option_base,'existing_base',p.existing_base,
      'verify_active',p.verify_active,'support',p.support,
      'avatar_url',(select pr.avatar_url from public.profiles pr
        join public.entity_memberships em on em.user_id=pr.id and em.entity_id=c.company_entity_id
        where pr.id=p.matched_profile_id and pr.is_active is true
          and position('/storage/v1/object/public/avatars/' || pr.id::text || '/avatar.' in pr.avatar_url) > 0),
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

create or replace function public.owner_pay_review_save(
 p_cycle uuid,p_person uuid,p_choice text,p_custom numeric,p_note text,p_verified boolean,p_expected integer)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare r silo_pay_review.people%rowtype;
declare d silo_pay_review.decisions%rowtype;
declare amount numeric;
declare n text := btrim(coalesce(p_note,''));
begin
  -- Accept direct POSTs to this dedicated review path, not the generic SQL/report RPC.
  if coalesce(current_setting('request.method',true),'') <> 'POST'
     or coalesce(current_setting('request.path',true),'') not in ('/rpc/owner_pay_review_save')
     or not silo_pay_review.can_use(p_cycle,'decide') then
    raise exception 'Review unavailable for this session' using errcode = '42501';
  end if;
  -- Per-row lock serializes first writes and verifies the browser version.
  select * into r from silo_pay_review.people where cycle_id=p_cycle and id=p_person for update;
  if not found or not silo_pay_review.can_use(p_cycle,'decide') then
    raise exception 'Review unavailable for this session' using errcode = '42501';
  end if;
  select * into d from silo_pay_review.decisions where cycle_id=p_cycle and person_id=p_person;
  if p_expected is distinct from coalesce(d.version,0) then
    raise exception 'This decision changed. Reload it before saving.' using errcode = '40001';
  end if;
  if p_choice is null or p_choice not in ('hold','cpi','floor','option','existing','custom','defer')
     or length(n)>2000 or (p_choice in ('custom','defer') and n='') then
    raise exception 'Choose a decision and include its required note' using errcode = '22023';
  end if;
  amount := case p_choice when 'hold' then r.base when 'cpi' then r.cpi_base
   when 'floor' then r.floor_base when 'option' then r.option_base when 'existing' then r.existing_base
   when 'custom' then p_custom else null end;
  if p_choice != 'defer' and (amount is null or amount::text in ('NaN','Infinity','-Infinity')
     or amount <> round(amount,2) or amount < r.base
     or amount > case when r.basis='hourly' then 10000 else 10000000 end) then
    raise exception 'That amount is not available for this person' using errcode = '22023';
  end if;
  if r.verify_active and amount > r.base and p_verified is not true then
    raise exception 'Confirm active employment before recording a raise' using errcode = '22023';
  end if;
  insert into silo_pay_review.decisions as old
    (cycle_id,person_id,choice,new_base,note,confirmed_active,version,decided_by,decided_at)
  values(p_cycle,p_person,p_choice,amount,n,coalesce(p_verified,false),1,auth.uid(),now())
  on conflict(cycle_id,person_id) do update set choice=excluded.choice,new_base=excluded.new_base,
    note=excluded.note,confirmed_active=excluded.confirmed_active,version=old.version+1,
    decided_by=excluded.decided_by,decided_at=excluded.decided_at
  returning * into d;
  insert into silo_pay_review.decision_versions
    (cycle_id,person_id,version,choice,new_base,note,confirmed_active,decided_by,decided_at)
  values(d.cycle_id,d.person_id,d.version,d.choice,d.new_base,d.note,d.confirmed_active,d.decided_by,d.decided_at);
  insert into silo_pay_review.events(cycle_id,person_id,actor_id,event) values(p_cycle,p_person,auth.uid(),'saved');
  return jsonb_build_object('choice',d.choice,'new_base',d.new_base,'note',d.note,'version',d.version,
     'confirmed_active',d.confirmed_active,'at',d.decided_at);
end;
$$;
revoke all on function public.owner_pay_review_save(uuid,uuid,text,numeric,text,boolean,integer) from public, anon, authenticated;
grant execute on function public.owner_pay_review_save(uuid,uuid,text,numeric,text,boolean,integer) to authenticated;

create or replace function public.owner_pay_review_export(p_cycle uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  -- Accept direct POSTs to this dedicated review path, not the generic SQL/report RPC.
  if coalesce(current_setting('request.method',true),'') <> 'POST'
     or coalesce(current_setting('request.path',true),'') not in ('/rpc/owner_pay_review_export')
     or not silo_pay_review.can_use(p_cycle,'export') then
    raise exception 'Review unavailable for this session' using errcode = '42501';
  end if;
  insert into silo_pay_review.events(cycle_id,actor_id,event) values(p_cycle,auth.uid(),'exported');
  return public.owner_pay_review_open(p_cycle);
end;
$$;
revoke all on function public.owner_pay_review_export(uuid) from public, anon, authenticated;
grant execute on function public.owner_pay_review_export(uuid) to authenticated;
