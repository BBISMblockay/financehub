-- 20261204190000 -- Affiliate Studio: the few notifications that matter.
--
-- The 2026-12-04 audit listed nineteen affiliate events that told nobody, and
-- the program manager heard nothing at all: no email, no bell. Blake's rule
-- for closing that (same day): "don't cause too much noise as we can always
-- direct rep or manager back to their portal or studio", and "personalized
-- bells for program managers". So this is the short list, not the nineteen.
--
--   MANAGER BELLS (the existing bell, 20261201230000 -- no email):
--     affiliate.joined       a rep accepted the terms
--     affiliate.own_order    an order was held as the rep's own order
--     affiliate.autopay      the Friday run approved, held or failed something
--                            (silent on a week with nothing to say)
--     affiliate.payout       PayPal refused a payment, sent it back, or it
--                            is sitting unclaimed
--
--   Each goes to the PEOPLE WHO MANAGE THAT PROGRAM, one row each
--   (target_user_id), so it is in "mine" and the unread count is theirs. A
--   program nobody was given falls back to the workspace's owners. Nothing is
--   routed to a department: these are not a queue for whoever is free.
--
--   REP EMAIL (affiliate-invite sends it; this is only what it needs):
--     code_status            your code is paused / back on / has ended
--
-- Who may see what is unchanged. A bell row is readable only by its target
-- (silo_notifications_select), and every title here says no more than that
-- person can already read in Studio: a program-scoped manager is only ever
-- told about their own program.
--
-- Fail-soft like every bell trigger: a notification must never fail or roll
-- back the write it describes. Idempotent. No own BEGIN/COMMIT.

-- ---------------------------------------------------------------------------
-- 1. Who hears about a program
-- ---------------------------------------------------------------------------
create or replace function public.affiliate_bell_users(p_company uuid, p_program uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with mgr as (
    select distinct g.user_id
      from public.affiliate_program_managers g
      join public.profiles p on p.id = g.user_id
     where g.company_entity_id = p_company
       and coalesce(p.is_active, true)
       -- A grant with no program covers every program; one that names a
       -- program covers that program only (20261121210000).
       and (g.program_id is null or g.program_id = p_program)
  )
  select m.user_id from mgr m
  union
  -- Nobody was given this program: the owners run it themselves.
  select em.user_id
    from public.entity_memberships em
    join public.profiles p on p.id = em.user_id
   where em.entity_id = p_company
     and em.role::text = 'owner_admin'
     and coalesce(p.is_active, true)
     and not exists (select 1 from mgr)
$$;

revoke execute on function public.affiliate_bell_users(uuid, uuid) from public, anon, authenticated;

comment on function public.affiliate_bell_users(uuid, uuid) is
  'The people a bell about one affiliate program goes to: everyone holding a manager grant that covers it, or, when nobody does, the workspace owners. Internal: called by affiliate_bell() only.';

-- One event, one bell row per person. silo_notify() drops the row for the
-- person who did the thing, and the unique event key makes a repeat a no-op.
create or replace function public.affiliate_bell(
  p_company      uuid,
  p_program      uuid,
  p_kind         text,
  p_title        text,
  p_source_table text,
  p_source_id    uuid,
  p_severity     text default 'info',
  p_event_key    text default null
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid;
  v_n    integer := 0;
begin
  if p_company is null or p_program is null then
    return 0;
  end if;
  for v_user in select u from public.affiliate_bell_users(p_company, p_program) as u loop
    if public.silo_notify(
         p_company, p_kind, p_title,
         '/v2/affiliates/index.html?program=' || p_program::text,
         p_source_table, p_source_id, v_user, p_severity, null, p_event_key) is not null then
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end;
$$;

revoke execute on function public.affiliate_bell(uuid, uuid, text, text, text, uuid, text, text)
  from public, anon, authenticated;

-- "$12.50", or "12.50 EUR": no currency is assumed.
create or replace function public.affiliate_bell_money(p_cents bigint, p_currency text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case when upper(coalesce(p_currency, 'USD')) = 'USD'
              then '$' || to_char(coalesce(p_cents, 0) / 100.0, 'FM999,999,990.00')
              else to_char(coalesce(p_cents, 0) / 100.0, 'FM999,999,990.00') || ' ' || upper(p_currency)
         end
$$;

revoke execute on function public.affiliate_bell_money(bigint, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. A rep joined
-- ---------------------------------------------------------------------------
-- "Joined" is the rep accepting the terms -- the one moment that is theirs.
-- A row a manager adds, or an import, is the manager's own act and not news.
create or replace function public.tg_bell_affiliate_joined()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_program text;
begin
  begin
    if new.terms_accepted_at is null or new.status <> 'active' then
      return null;
    end if;
    if tg_op = 'INSERT' then
      if new.imported_at is not null then
        return null;
      end if;
    elsif old.terms_accepted_at is not null and old.status not in ('invited', 'pending_terms') then
      return null;   -- already joined: a resume or a later edit is not a second joining
    end if;
    select p.name into v_program from public.affiliate_programs p where p.id = new.program_id;
    perform public.affiliate_bell(
      new.company_entity_id, new.program_id, 'affiliate.joined',
      coalesce(nullif(btrim(new.display_name), ''), 'A new affiliate') || ' joined '
        || coalesce(nullif(btrim(v_program), ''), 'your program'),
      'affiliates', new.id, 'info', 'joined');
  exception when others then
    null;   -- a bell must never block somebody joining
  end;
  return null;
end;
$$;

revoke execute on function public.tg_bell_affiliate_joined() from public, anon, authenticated;

drop trigger if exists zz_bell_affiliate_joined on public.affiliates;
create trigger zz_bell_affiliate_joined
  after insert or update of status, terms_accepted_at on public.affiliates
  for each row execute function public.tg_bell_affiliate_joined();

-- ---------------------------------------------------------------------------
-- 3. An order held as the rep's own
-- ---------------------------------------------------------------------------
-- Keyed on the BASIS, not on how the order was matched, so it covers a held
-- link order today and a held own-code order the day that rule ships.
create or replace function public.tg_bell_affiliate_own_order()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rep text;
begin
  begin
    if new.basis is distinct from 'affiliate_own_order' or new.affiliate_id is null then
      return null;
    end if;
    if tg_op = 'UPDATE' and old.basis is not distinct from new.basis then
      return null;
    end if;
    select a.display_name into v_rep from public.affiliates a where a.id = new.affiliate_id;
    perform public.affiliate_bell(
      new.company_entity_id, new.program_id, 'affiliate.own_order',
      'Held for you to review: order '
        || coalesce(nullif(btrim(new.order_number), ''), new.order_id)
        || ' is ' || coalesce(nullif(btrim(v_rep), ''), 'a rep') || '''s own order, so it earned nothing',
      'affiliate_attributions', new.id, 'warn', 'own_order');
  exception when others then
    null;   -- a bell must never block the nightly resolve
  end;
  return null;
end;
$$;

revoke execute on function public.tg_bell_affiliate_own_order() from public, anon, authenticated;

drop trigger if exists zz_bell_affiliate_own_order on public.affiliate_attributions;
create trigger zz_bell_affiliate_own_order
  after insert or update of basis on public.affiliate_attributions
  for each row execute function public.tg_bell_affiliate_own_order();

-- ---------------------------------------------------------------------------
-- 4. The Friday run
-- ---------------------------------------------------------------------------
-- One row per program per Friday, when the run finishes -- and only when it
-- has something to say. A week where nobody was owed anything is silent.
create or replace function public.tg_bell_affiliate_autopay()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_program text;
  v_parts   text[] := '{}';
begin
  begin
    if new.finished_at is null or old.finished_at is not null then
      return null;
    end if;
    if coalesce(new.approved, 0) + coalesce(new.over_ceiling, 0) + coalesce(new.errored, 0) = 0 then
      return null;
    end if;
    select p.name into v_program from public.affiliate_programs p where p.id = new.program_id;
    if coalesce(new.approved, 0) > 0 then
      v_parts := v_parts || (new.approved || case when new.approved = 1 then ' payout' else ' payouts' end
        || ' approved (' || public.affiliate_bell_money(new.approved_cents, new.currency) || ') and being sent');
    end if;
    if coalesce(new.over_ceiling, 0) > 0 then
      v_parts := v_parts || (new.over_ceiling || ' over the limit, waiting for you');
    end if;
    if coalesce(new.errored, 0) > 0 then
      v_parts := v_parts || (new.errored || ' could not be built');
    end if;
    perform public.affiliate_bell(
      new.company_entity_id, new.program_id, 'affiliate.autopay',
      'Friday auto-pay for ' || coalesce(nullif(btrim(v_program), ''), 'your program') || ': '
        || array_to_string(v_parts, ', '),
      'affiliate_autopay_runs', new.id,
      case when coalesce(new.over_ceiling, 0) + coalesce(new.errored, 0) > 0 then 'warn' else 'info' end,
      'finished');
  exception when others then
    null;   -- a bell must never fail the run that pays people
  end;
  return null;
end;
$$;

revoke execute on function public.tg_bell_affiliate_autopay() from public, anon, authenticated;

drop trigger if exists zz_bell_affiliate_autopay on public.affiliate_autopay_runs;
create trigger zz_bell_affiliate_autopay
  after update of finished_at on public.affiliate_autopay_runs
  for each row execute function public.tg_bell_affiliate_autopay();

-- ---------------------------------------------------------------------------
-- 5. A payment that did not arrive
-- ---------------------------------------------------------------------------
-- Only the three states a person has to act on. 'sent' and 'paid' are the
-- ordinary path (the rep gets the paid email); 'unknown' is the reconciler's.
-- The address is never in the title.
create or replace function public.tg_bell_affiliate_payout_send()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_program uuid;
  v_rep     text;
  v_what    text;
begin
  begin
    if new.state not in ('refused', 'returned', 'unclaimed') then
      return null;
    end if;
    if tg_op = 'UPDATE' and old.state is not distinct from new.state then
      return null;
    end if;
    select po.program_id, a.display_name into v_program, v_rep
      from public.affiliate_payouts po
      left join public.affiliates a on a.id = po.affiliate_id
     where po.id = new.payout_id;
    v_what := case new.state
      when 'refused'   then 'was refused by PayPal. Nothing was sent'
      when 'returned'  then 'came back from PayPal. It is not paid'
      else 'is unclaimed: there is no PayPal account at their address yet' end;
    perform public.affiliate_bell(
      new.company_entity_id, v_program, 'affiliate.payout',
      'Payout of ' || public.affiliate_bell_money(new.amount_cents, new.currency) || ' to '
        || coalesce(nullif(btrim(v_rep), ''), 'an affiliate') || ' ' || v_what,
      'affiliate_payout_sends', new.id,
      case when new.state = 'unclaimed' then 'warn' else 'alert' end,
      new.state);
  exception when others then
    null;   -- a bell must never fail recording what PayPal said
  end;
  return null;
end;
$$;

revoke execute on function public.tg_bell_affiliate_payout_send() from public, anon, authenticated;

drop trigger if exists zz_bell_affiliate_payout_send on public.affiliate_payout_sends;
create trigger zz_bell_affiliate_payout_send
  after insert or update of state on public.affiliate_payout_sends
  for each row execute function public.tg_bell_affiliate_payout_send();

-- ---------------------------------------------------------------------------
-- 6. The rep's "your code is paused / back on / has ended" email
-- ---------------------------------------------------------------------------
-- What the rep was last TOLD, next to what they are. affiliate-invite sends
-- one email when the two differ and writes this in the same conditional
-- update, so two paths asking at once send one email. NULL reads as 'active':
-- a rep nobody has paused has nothing to be told.
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'affiliates'
                    and column_name = 'status_notice_state') then
    alter table public.affiliates add column status_notice_state text;
    -- Everyone already paused or ended when this lands is taken as told: the
    -- email is for a change from here on, never a backlog on deploy day. Only
    -- on the run that adds the column, so a re-apply cannot swallow a notice
    -- that is still owed.
    update public.affiliates
       set status_notice_state = status
     where status in ('paused', 'terminated');
  end if;
end $$;

comment on column public.affiliates.status_notice_state is
  'The status the rep was last emailed about (paused, active, terminated), written by affiliate-invite when it sends the code_status email. NULL means never told, which reads as active. Not a status: affiliates.status is.';

-- Hands affiliate-invite the reps whose status has moved on from what they
-- were last told, and marks them told in the same statement -- so two runs at
-- once send one email. `was` is what they had been told (NULL = never, which
-- the caller reads as active); `has_code` is whether there is a code to talk
-- about at all. At most once, like affiliate_claim_code_notices: the portal
-- shows the rep where they stand if an email could not go.
create or replace function public.affiliate_claim_status_notices(p_limit integer default 50)
returns table (affiliate_id uuid, company_entity_id uuid, program_id uuid, was text, now_state text, has_code boolean)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  with due as (
    select a.id, a.status_notice_state as was
      from public.affiliates a
     where a.status in ('active', 'paused', 'terminated')
       and coalesce(a.status_notice_state, 'active') <> a.status
     order by a.id
     limit greatest(1, least(coalesce(p_limit, 50), 200))
     for update of a skip locked
  )
  update public.affiliates a
     set status_notice_state = a.status
    from due
   where a.id = due.id
  returning a.id, a.company_entity_id, a.program_id, due.was, a.status::text,
            exists (select 1 from public.affiliate_codes c
                     where c.affiliate_id = a.id and c.company_entity_id = a.company_entity_id
                       and c.status in ('active', 'retired'));
end;
$$;

revoke all on function public.affiliate_claim_status_notices(integer) from public, anon, authenticated;
grant execute on function public.affiliate_claim_status_notices(integer) to service_role;

alter table public.affiliate_notifications drop constraint if exists affiliate_notifications_kind_check;
alter table public.affiliate_notifications add constraint affiliate_notifications_kind_check
  check (kind in ('signup_confirmation', 'portal_link', 'codes_and_links', 'payout_status', 'link_renewal',
                  'signup_invite', 'seed_code', 'earnings', 'code_status'));

select public.refresh_chat_schema_catalog();
