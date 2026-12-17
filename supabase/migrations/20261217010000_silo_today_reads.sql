-- Today: SILO's read on a story (Blake 2026-12-16: "not great consultant?",
-- "needs to be more alive", then "yes go" on
-- https://claude.ai/artifact/2KpuETitWWsz6q8d8M4apE).
--
-- A read is ONE Ask SILO answer (the silo-chat engine, its metering, credit,
-- refusals and audit trail) about one story: the cause found in the data, the
-- one move, and -- when the engine drafted one -- that move as a card. This
-- table only REMEMBERS it:
--   * per person and per story VALUE (check_key + a digest of the story's
--     `watch`), so opening it again costs nothing until the data moves. It is
--     per person because the answer was read under that person's RLS: a
--     member must never be shown an answer an owner's bank rows wrote;
--   * the cap: at most N reads a workspace a business day (default 10,
--     entities.meta.today_reads_per_day), taken under a lock so two tabs
--     cannot both pass it;
--   * when the person took the move (acted_at), so the next day opens with
--     what happened.
-- The answer is COPIED from silo_chat_responses by request id, for the
-- caller only: the page never writes what the read said.

create table if not exists public.silo_today_reads (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  user_id uuid not null default auth.uid(),
  check_key text not null check (length(check_key) between 1 and 200),
  watch_digest text not null check (watch_digest ~ '^[0-9a-f]{16}$'),
  headline text check (headline is null or length(headline) <= 400),
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  request_id uuid,
  answer text,
  queries jsonb not null default '[]'::jsonb,
  actions jsonb not null default '[]'::jsonb,
  error text,
  read_on date not null,
  acted_at timestamptz,
  acted_label text check (acted_label is null or length(acted_label) <= 200),
  created_at timestamptz not null default now(),
  unique (company_entity_id, user_id, check_key, watch_digest)
);
create index if not exists silo_today_reads_co_day_idx on public.silo_today_reads (company_entity_id, read_on);
create index if not exists silo_today_reads_user_acted_idx on public.silo_today_reads (user_id, company_entity_id, acted_at desc) where acted_at is not null;

alter table public.silo_today_reads enable row level security;
drop policy if exists silo_today_reads_select on public.silo_today_reads;
create policy silo_today_reads_select on public.silo_today_reads
  for select to authenticated
  using (user_id = auth.uid() and company_entity_id = public.active_company_id());
revoke insert, update, delete on public.silo_today_reads from authenticated, anon;
revoke all on public.silo_today_reads from anon;
grant select on public.silo_today_reads to authenticated;

-- Claim a read: the saved one if this person already has it for this value,
-- 'capped' when the workspace has used its reads today, otherwise a pending
-- row to fill. A pending row older than 10 minutes, or a failed one, may be
-- claimed again (and counts again).
create or replace function public.silo_today_read_claim(p_check text, p_digest text, p_headline text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_co uuid := public.active_company_id();
  v_me uuid := auth.uid();
  v_row public.silo_today_reads;
  v_cap int;
  v_used int;
  v_day date;
begin
  if v_co is null or v_me is null then
    raise exception 'No active workspace' using errcode = '42501';
  end if;
  if p_check is null or length(p_check) not between 1 and 200 or p_digest is null or p_digest !~ '^[0-9a-f]{16}$' then
    raise exception 'Not a story' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('silo_today_reads:' || v_co::text));
  select * into v_row from public.silo_today_reads r
   where r.company_entity_id = v_co and r.user_id = v_me and r.check_key = p_check and r.watch_digest = p_digest;
  if found and (v_row.status = 'done' or (v_row.status = 'pending' and v_row.created_at > now() - interval '10 minutes')) then
    return jsonb_build_object('state', case when v_row.status = 'done' then 'saved' else 'reading' end, 'id', v_row.id);
  end if;
  v_day := public.silo_business_today();
  select coalesce(nullif(e.meta ->> 'today_reads_per_day', '')::int, 10) into v_cap
    from public.entities e where e.id = v_co;
  v_cap := greatest(0, least(coalesce(v_cap, 10), 200));
  -- This person's own earlier try at this same story value (a stale pending
  -- read, or a failed one) is not counted: re-reading it takes its slot back
  -- rather than a second one.
  select count(*) into v_used from public.silo_today_reads r
   where r.company_entity_id = v_co and r.read_on = v_day and r.status <> 'failed'
     and not (r.user_id = v_me and r.check_key = p_check and r.watch_digest = p_digest);
  if v_used >= v_cap then
    return jsonb_build_object('state', 'capped', 'cap', v_cap);
  end if;
  insert into public.silo_today_reads (company_entity_id, user_id, check_key, watch_digest, headline, status, read_on)
  values (v_co, v_me, p_check, p_digest, left(p_headline, 400), 'pending', v_day)
  on conflict (company_entity_id, user_id, check_key, watch_digest) do update
     set status = 'pending', headline = excluded.headline, read_on = excluded.read_on, created_at = now(),
         request_id = null, answer = null, queries = '[]'::jsonb, actions = '[]'::jsonb, error = null
  returning * into v_row;
  return jsonb_build_object('state', 'go', 'id', v_row.id, 'left', v_cap - v_used - 1);
end $$;

-- Finish a read from the engine's own stored answer for that request: the
-- caller's own response row in the active workspace, never text the page
-- sends. No stored answer, or an error answer, finishes it as failed.
create or replace function public.silo_today_read_finish(p_id uuid, p_request uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_co uuid := public.active_company_id();
  v_me uuid := auth.uid();
  v_resp jsonb;
  v_http int;
  v_n int;
begin
  if v_co is null or v_me is null then
    raise exception 'No active workspace' using errcode = '42501';
  end if;
  select c.response, c.http_status into v_resp, v_http from public.silo_chat_responses c
   where c.request_id = p_request and c.created_by = v_me and c.company_entity_id = v_co;
  if v_resp is not null and coalesce(v_http, 200) between 200 and 299 and v_resp ->> 'error' is null
     and coalesce(v_resp ->> 'answer', '') <> '' then
    update public.silo_today_reads r
       set status = 'done', request_id = p_request, answer = left(v_resp ->> 'answer', 8000),
           queries = case when jsonb_typeof(v_resp -> 'queries_run') = 'array' then v_resp -> 'queries_run' else '[]'::jsonb end,
           actions = case when jsonb_typeof(v_resp -> 'proposed_actions') = 'array' then v_resp -> 'proposed_actions' else '[]'::jsonb end,
           error = null
     where r.id = p_id and r.user_id = v_me and r.company_entity_id = v_co and r.status = 'pending';
  else
    update public.silo_today_reads r
       set status = 'failed', request_id = p_request,
           error = left(coalesce(v_resp ->> 'error', case when v_resp is null then 'no answer was stored' else 'empty answer' end), 300)
     where r.id = p_id and r.user_id = v_me and r.company_entity_id = v_co and r.status = 'pending';
  end if;
  get diagnostics v_n = row_count;
  if v_n <> 1 then
    raise exception 'That read is not yours to finish' using errcode = '42501';
  end if;
  return (select status from public.silo_today_reads where id = p_id);
end $$;

-- The person took the move: remembered once, for the next day's follow-up.
create or replace function public.silo_today_read_acted(p_id uuid, p_label text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.silo_today_reads r
     set acted_at = now(), acted_label = left(coalesce(nullif(btrim(p_label), ''), 'the move'), 200)
   where r.id = p_id and r.user_id = auth.uid() and r.company_entity_id = public.active_company_id()
     and r.status = 'done' and r.acted_at is null;
end $$;

revoke all on function public.silo_today_read_claim(text, text, text) from public, anon;
revoke all on function public.silo_today_read_finish(uuid, uuid) from public, anon;
revoke all on function public.silo_today_read_acted(uuid, text) from public, anon;
grant execute on function public.silo_today_read_claim(text, text, text) to authenticated;
grant execute on function public.silo_today_read_finish(uuid, uuid) to authenticated;
grant execute on function public.silo_today_read_acted(uuid, text) to authenticated;

select public.attach_stamp_company_entity_id_triggers();
