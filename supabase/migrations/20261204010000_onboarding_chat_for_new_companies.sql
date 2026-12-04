-- 20261204010000: a NEW workspace is born with the guided setup conversation
-- switched on.
--
--   Blake 2026-12-04: "washingtonparkventures onboarding didn't get the walk
--   through chat"
--
-- `/v2/onboarding.html` has been gated on `entities.meta.onboarding_chat = true`
-- since 20261201233000, off by default, and NOTHING ever wrote that key -- not
-- redeem_platform_invite(), not the Setup page, nothing. So the guided setup
-- was reachable only by someone who already knew the flag existed, and the
-- first real signup after it shipped landed on the Setup checklist like every
-- signup before it. That is the bug this file fixes.
--
-- Two pieces, deliberately split the way the pay gate (20261129213000) is:
--   1. onboarding_chat_defaults -- ONE row, "do new companies get it". Data,
--      not code, so turning it off again needs no deploy and no migration.
--   2. A BEFORE INSERT trigger on `entities`. On the TABLE rather than inside
--      redeem_platform_invite(), so a second creation path (a platform admin
--      creating a workspace by hand, a future self-serve signup) cannot be
--      born without it by being written later.
--
-- What it deliberately does NOT do:
--   * It does not touch a company that already exists. The eighteen workspaces
--     that predate the pilot keep whatever their meta says, which is nothing,
--     which is off. Opting one of them in stays a one-row update by a person.
--   * It does not override an explicit choice: a meta that already NAMES
--     onboarding_chat (true or false) is left exactly as it is, so a workspace
--     created with the flag off stays off.
--   * It grants no new read. The flag lives in `entities.meta`, which the
--     workspace's own members could already read, and the defaults row is
--     service-role only.
--
-- Idempotent.

-- 1 ── The default, as data ──────────────────────────────────────────────
create table if not exists public.onboarding_chat_defaults (
  id                       boolean primary key default true check (id),
  enable_for_new_companies boolean not null default true,
  updated_by               uuid,
  updated_at               timestamptz not null default now()
);
comment on table public.onboarding_chat_defaults is
  'Singleton. enable_for_new_companies decides whether a NEWLY created company is stamped with meta.onboarding_chat = true, which is what opens /v2/onboarding.html for its owner. Read by onboarding_chat_for_new_company(); changing it never affects a company that already exists, since the flag is already stored on it. Service role / platform admin only. 20261204010000.';

insert into public.onboarding_chat_defaults (id) values (true) on conflict (id) do nothing;

alter table public.onboarding_chat_defaults enable row level security;
revoke all on public.onboarding_chat_defaults from anon, authenticated;

-- 2 ── The stamp ─────────────────────────────────────────────────────────
-- SECURITY DEFINER because the row above is not readable by `authenticated`,
-- and the insert that fires this runs as the founder. BEFORE INSERT so the
-- value is part of the row being written: an AFTER trigger would need an
-- UPDATE of the row it was just told about, and would fire set_updated_at on a
-- company one millisecond old.
create or replace function public.onboarding_chat_for_new_company()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if new.entity_type is distinct from 'company' then
    return new;
  end if;
  -- An explicit choice already on the row wins, either way.
  if coalesce(new.meta, '{}'::jsonb) ? 'onboarding_chat' then
    return new;
  end if;
  if exists (select 1 from public.onboarding_chat_defaults
              where id and enable_for_new_companies) then
    new.meta := coalesce(new.meta, '{}'::jsonb)
                || jsonb_build_object('onboarding_chat', true);
  end if;
  return new;
end;
$$;
comment on function public.onboarding_chat_for_new_company() is
  'BEFORE INSERT on entities: stamps meta.onboarding_chat = true on a new company when onboarding_chat_defaults says new companies get the guided setup conversation. Leaves an explicit onboarding_chat alone, and ignores every entity that is not a company. 20261204010000.';

revoke all on function public.onboarding_chat_for_new_company() from anon, authenticated;

drop trigger if exists trg_onboarding_chat_for_new_company on public.entities;
create trigger trg_onboarding_chat_for_new_company
  before insert on public.entities
  for each row execute function public.onboarding_chat_for_new_company();
