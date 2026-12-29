-- 20261228233000: a NEW company starts on the canvas.
--
--   Blake 2026-12-28: "i'm talking the onboarding on new company signing up to
--   silo, not releasing beacon to all users"
--
-- entities.meta.canvas_home = 'on' is what makes the canvas a company's first
-- screen: signup, sign-in and the old setup address all go there, and an
-- unfinished setup opens in it for the owner. Like onboarding_chat it is the
-- company's own data, stamped as the company is created.
--
-- What it does NOT do:
--   * No company that already exists is changed. The stamp is BEFORE INSERT.
--   * An explicit canvas_home on the new row is left alone.
--   * A new company created without the guided setup is not given the canvas:
--     the two arrive together.
--   * It grants no access. It is a landing preference in a column members can
--     already read; RLS decides what the canvas shows.
--
-- Off again, with no deploy:
--   update public.onboarding_chat_defaults set canvas_for_new_companies = false;
--
-- Idempotent.

alter table public.onboarding_chat_defaults
  add column if not exists canvas_for_new_companies boolean not null default true;
comment on column public.onboarding_chat_defaults.canvas_for_new_companies is
  'Whether a NEWLY created company that gets the guided setup also starts on the canvas (entities.meta.canvas_home = ''on''). Changing it never affects a company that already exists. 20261228233000.';

create or replace function public.onboarding_chat_for_new_company()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_defaults public.onboarding_chat_defaults%rowtype;
begin
  if new.entity_type is distinct from 'company' then
    return new;
  end if;
  new.meta := coalesce(new.meta, '{}'::jsonb);
  select * into v_defaults from public.onboarding_chat_defaults where id;
  -- An explicit choice already on the row wins, either way.
  if not new.meta ? 'onboarding_chat' and v_defaults.enable_for_new_companies then
    new.meta := new.meta || jsonb_build_object('onboarding_chat', true);
  end if;
  if not new.meta ? 'canvas_home' and v_defaults.canvas_for_new_companies
     and new.meta -> 'onboarding_chat' = 'true'::jsonb then
    new.meta := new.meta || jsonb_build_object('canvas_home', 'on');
  end if;
  return new;
end;
$$;
comment on function public.onboarding_chat_for_new_company() is
  'BEFORE INSERT on entities: stamps meta.onboarding_chat = true and meta.canvas_home = ''on'' on a new company as onboarding_chat_defaults says. Leaves an explicit choice alone, and ignores every entity that is not a company. 20261228233000.';

revoke all on function public.onboarding_chat_for_new_company() from public, anon, authenticated;
