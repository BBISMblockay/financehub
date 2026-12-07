-- Keeping Ask SILO's cached prompt alive while a workspace is being used.
--
-- WHY. Measured on production 2026-12-06, on two questions 42 seconds apart:
-- the first wrote 41,599 tokens of prompt cache at the one-hour rate and cost
-- ~41c; the second read them back and cost ~7.5c. The write is 33c of that
-- 41c, and it is paid again every time the hour-long entry has expired before
-- the next question -- which, over the 60 days to 2026-12-06, was 106 of
-- Baseballism's 178 active hours.
--
-- Anthropic's caching documentation is what makes this fixable: a cache READ
-- refreshes the entry's timer at no extra cost. So one cheap request that
-- reads the prefix, sent while the entry is still alive, carries it into the
-- next hour for ~1.7c instead of 33c. silo-chat-prompt-warm sends that
-- request; this file decides WHEN, records WHAT HAPPENED, and makes both
-- auditable.
--
-- WHAT IT COSTS, and why the window is narrow. A keep-alive is only cheap
-- while the entry is alive: fire one after the hour has passed and it pays the
-- 33c write itself, on spec, for a question that may never come. So a workspace
-- is a candidate only 45 to 58 minutes after its last question or keep-alive,
-- and only while it asked something within the last three hours. That bounds
-- a quiet workspace to zero cost and an active session to about three
-- keep-alives, ~5c -- against the ~33c the next cold question would have paid.
-- Measured on the same 60 days: ~89 keep-alives a month for Baseballism
-- (~$1.50) against ~$12 of cold writes avoided, and pennies for the others.

create table if not exists public.silo_chat_prompt_warm_runs (
  id uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  ran_at timestamptz not null default now(),
  -- 'warmed'          the provider read the entry back: the cheap case, ~1.7c
  -- 'warmed_cold'     it wrote instead of reading: the entry had expired, so
  --                   this one cost the full write. Recorded separately
  --                   because a run of these means the window is wrong.
  -- 'prefix_mismatch' what we built is not what questions here are using, so
  --                   nothing was sent. The honest failure, and it is free.
  -- 'deferred'        the run's 20s budget could not see a call through, so
  --                   none was started. The tick is every 5 minutes and this
  --                   is NOT a touch, so the next look is at +5 and still
  --                   inside the same 13-minute window. Free.
  -- 'no_prefix'       nothing to warm (no questions on record, unreadable map)
  -- 'provider_error'  the model API refused or could not be reached
  outcome text not null check (outcome in ('warmed', 'warmed_cold', 'prefix_mismatch', 'deferred', 'no_prefix', 'provider_error')),
  prefix_sha256 text,
  cache_read_tokens bigint,
  cache_write_tokens bigint,
  elapsed_ms integer,
  detail jsonb
);

comment on table public.silo_chat_prompt_warm_runs is
  'One row per Ask SILO prompt keep-alive: which workspace, whether the cached prefix was read (cheap) or written (not), and the fingerprint sent. Written only by silo-chat-prompt-warm with the service role; nothing in the browser writes it.';

create index if not exists silo_chat_prompt_warm_runs_company_ran_idx
  on public.silo_chat_prompt_warm_runs (company_entity_id, ran_at desc);

alter table public.silo_chat_prompt_warm_runs enable row level security;

drop policy if exists silo_chat_prompt_warm_runs_select on public.silo_chat_prompt_warm_runs;
create policy silo_chat_prompt_warm_runs_select on public.silo_chat_prompt_warm_runs
  for select to authenticated
  using (company_entity_id = public.active_company_id());

-- A POLICY IS NOT A PRIVILEGE (the defect class #1532 shipped, and the one the
-- schema-map suite caught on 2026-12-06): the read policy above does nothing
-- unless the role also holds select. Writes are taken away explicitly as well
-- -- RLS already refuses them for want of a policy, and this says so in
-- privileges too.
revoke all on table public.silo_chat_prompt_warm_runs from anon, authenticated;
grant select on table public.silo_chat_prompt_warm_runs to authenticated;

-- WHICH WORKSPACES ARE WORTH WARMING RIGHT NOW, and the fingerprints their own
-- questions are using. One call per tick: the keep-alive never scans the audit
-- log itself, and never reads another company's rows to decide.
--
-- The fingerprints are the safety rail. silo-chat-prompt-warm rebuilds the
-- prefix from its own reads, and if what it builds differs by one byte from
-- what the questions here are sending -- a stale deploy, a view that returns
-- nothing without a signed-in caller, a relation list that has just changed --
-- then the entry it would write is one no question will ever read, and nothing
-- about that failure is visible from the outside. So it compares first and
-- sends nothing on a mismatch. Five is enough to cover an ordinary question
-- and a product-concept one, which carry different tool lists.
--
-- SECURITY DEFINER to read the audit log across companies, which no caller may
-- do; it is granted to service_role alone, and it returns no question text,
-- no answer and no row data -- only a company id, a time and hashes.
create or replace function public.silo_chat_prompt_warm_candidates()
returns table (
  company_entity_id uuid,
  last_question_at timestamptz,
  last_touch_at timestamptz,
  recent_prefix_shas text[]
)
language sql
security definer
set search_path = public
as $$
  with q as (
    select l.company_entity_id, max(l.created_at) as last_question_at
    from public.silo_chat_audit_log l
    where l.created_at > now() - interval '6 hours'
      and l.company_entity_id is not null
    group by l.company_entity_id
  ), w as (
    select r.company_entity_id, max(r.ran_at) as last_warm_at
    from public.silo_chat_prompt_warm_runs r
    where r.ran_at > now() - interval '6 hours'
      and r.outcome in ('warmed', 'warmed_cold')
    group by r.company_entity_id
  ), a as (
    select q.company_entity_id,
           q.last_question_at,
           greatest(q.last_question_at, coalesce(w.last_warm_at, q.last_question_at)) as last_touch_at
    from q
    left join w on w.company_entity_id = q.company_entity_id
  )
  select a.company_entity_id,
         a.last_question_at,
         a.last_touch_at,
         (
           select array_agg(t.sha)
           from (
             select l.diagnostics->'context'->>'prompt_prefix_sha256' as sha
             from public.silo_chat_audit_log l
             where l.company_entity_id = a.company_entity_id
               and l.created_at > now() - interval '6 hours'
               and l.diagnostics->'context'->>'prompt_prefix_sha256' is not null
             order by l.created_at desc
             limit 5
           ) t
         ) as recent_prefix_shas
  from a
  join public.entities e on e.id = a.company_entity_id
  where now() - a.last_touch_at between interval '45 minutes' and interval '58 minutes'
    and now() - a.last_question_at < interval '3 hours'
    -- A workspace can be left out of this entirely, in DATA and never in code:
    -- entities.meta.ask_silo_prompt_warm = 'off'.
    and coalesce(e.meta->>'ask_silo_prompt_warm', 'on') <> 'off'
  order by a.last_touch_at;
$$;

revoke all on function public.silo_chat_prompt_warm_candidates() from public, anon, authenticated;
grant execute on function public.silo_chat_prompt_warm_candidates() to service_role;

-- Every FIVE minutes. A wider tick would let an entry expire before the
-- keep-alive reached it, which turns a 1.7c read into a 33c write, and the
-- 13-minute window has to hold more than one look: the function defers a
-- candidate it cannot see a call through (its 20s budget), and `deferred` is
-- deliberately NOT a touch above, so the retry has to land inside the SAME
-- window or that workspace loses its only cheap read. At ten minutes a
-- workspace first seen at 52 minutes came back at 62 -- past the window, cache
-- expired, next question pays the cold write (review cycle 2 of #1569). At
-- five, 52 comes back at 57. The tick itself costs nothing when no workspace
-- is in the window: the function returns no candidates and sends no request.
select public.silo_cron_define(
  'silo_chat_prompt_warm',
  'Keeps an active workspace''s Ask SILO prompt cache alive, so the next question reads the cached prefix instead of paying to write it',
  '*/5 * * * *',
  $$select public.silo_cron_call_once('silo_chat_prompt_warm', 'silo-chat-prompt-warm', '{}'::jsonb)$$,
  60
);

select public.attach_stamp_company_entity_id_triggers();
