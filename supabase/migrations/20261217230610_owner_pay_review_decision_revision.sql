-- Preserve immutable decision history when an authorized operator clears a current test selection.
-- No rows are changed by this migration; team and MFA permissions are unchanged.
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

create or replace function public.owner_pay_review_save(
 p_cycle uuid,p_person uuid,p_choice text,p_custom numeric,p_note text,p_verified boolean,p_expected integer)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare r silo_pay_review.people%rowtype;
declare d silo_pay_review.decisions%rowtype;
declare amount numeric;
declare latest_version integer;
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
  select coalesce(max(v.version),0) into latest_version from silo_pay_review.decision_versions v
  where v.cycle_id=p_cycle and v.person_id=p_person;
  -- Negative revisions distinguish a cleared decision from both an old saved row
  -- and a never-saved row. Neither version of an old open tab can resave it.
  if p_expected is distinct from coalesce(d.version,-latest_version) then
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
  values(p_cycle,p_person,p_choice,amount,n,coalesce(p_verified,false),greatest(latest_version,coalesce(d.version,0))+1,auth.uid(),now())
  on conflict(cycle_id,person_id) do update set choice=excluded.choice,new_base=excluded.new_base,
    note=excluded.note,confirmed_active=excluded.confirmed_active,version=excluded.version,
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

