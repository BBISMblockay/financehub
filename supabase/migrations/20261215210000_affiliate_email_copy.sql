-- Affiliate emails in the company's own words (Blake 2026-12-15: "silos own
-- emails are the ones being poked and complained about"). One row per email
-- kind for the whole company (program_id null) or for one program; a program's
-- row wins field by field, and a field left empty keeps SILO's words.
--
-- Only words: the link, the code card, the numbers and the footer are SILO's,
-- in the edge functions (affiliate-mail.mjs COPY_DEFAULTS / applyMailCopy).
-- An email the affiliate needs to join or to know they were paid cannot be
-- turned off: the CHECK below holds that, whatever a browser sends.


create table if not exists public.affiliate_email_templates (
  id                uuid primary key default gen_random_uuid(),
  company_entity_id uuid not null references public.entities(id) on delete cascade,
  program_id        uuid references public.affiliate_programs(id) on delete cascade,
  kind              text not null,
  subject           text,
  heading           text,
  body              text,
  cta_label         text,
  enabled           boolean not null default true,
  updated_by        uuid references public.profiles(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint affiliate_email_templates_kind check (kind in (
    'signup_invite', 'signup_reminder', 'application_approved', 'signup_confirmation', 'codes_and_links',
    'payout_details_request', 'portal_link', 'earnings', 'payout_status',
    'code_paused', 'code_resumed', 'code_ended', 'seed_code')),
  constraint affiliate_email_templates_required_on check (enabled or kind not in (
    'signup_invite', 'signup_reminder', 'application_approved', 'signup_confirmation', 'portal_link', 'payout_status')),
  constraint affiliate_email_templates_subject_len check (subject is null or length(subject) <= 300),
  constraint affiliate_email_templates_heading_len check (heading is null or length(heading) <= 300),
  constraint affiliate_email_templates_body_len check (body is null or length(body) <= 5000),
  constraint affiliate_email_templates_cta_len check (cta_label is null or length(cta_label) <= 60),
  constraint affiliate_email_templates_one unique nulls not distinct (company_entity_id, program_id, kind)
);

alter table public.affiliate_email_templates enable row level security;

-- Read: anyone who manages affiliates here, for the company's rows and the
-- programs they can see. Write: the company-wide row only by a manager who is
-- NOT limited to one program (it changes every program's email); a program's
-- row by whoever may manage that program.
drop policy if exists affiliate_email_templates_select on public.affiliate_email_templates;
create policy affiliate_email_templates_select on public.affiliate_email_templates for select to authenticated
  using (company_entity_id = public.active_company_id()
         and public.can_manage_affiliate_programs()
         and (program_id is null or public.affiliate_visible_program(program_id)));

drop policy if exists affiliate_email_templates_write on public.affiliate_email_templates;
create policy affiliate_email_templates_write on public.affiliate_email_templates for all to authenticated
  using (company_entity_id = public.active_company_id()
         and case when program_id is null
                  then public.can_manage_affiliate_programs() and not public.affiliate_manager_scoped()
                  else public.can_manage_affiliate_program(program_id) end)
  with check (company_entity_id = public.active_company_id()
              and case when program_id is null
                       then public.can_manage_affiliate_programs() and not public.affiliate_manager_scoped()
                       else public.can_manage_affiliate_program(program_id) end);

revoke all on public.affiliate_email_templates from anon;
grant select, insert, update, delete on public.affiliate_email_templates to authenticated;


select public.attach_stamp_company_entity_id_triggers();
select public.attach_affiliate_same_company_twins();
select public.attach_affiliate_program_scope_triggers();

-- The two sweeps report nothing, so the migration refuses to finish unless
-- both guards are on the new table (20261213190000 is why).
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.affiliate_email_templates'::regclass
                    and contype = 'f' and array_length(conkey, 1) = 2) then
    raise exception 'affiliate_email_templates has no same-company twin on program_id';
  end if;
  if (select count(*) from pg_trigger
       where tgrelid = 'public.affiliate_email_templates'::regclass
         and tgname like '%\_program\_scope\_%' and tgenabled <> 'D') < 1 then
    raise exception 'affiliate_email_templates has no program scope trigger';
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'refresh_chat_schema_catalog') then
    perform public.refresh_chat_schema_catalog();
  end if;
end $$;
