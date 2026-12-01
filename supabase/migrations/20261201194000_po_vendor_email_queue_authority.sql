-- 20261201194000 -- queueing a PO email was refused for everyone.
--
-- WHAT WENT WRONG. 20261128050000 wrote the four browser policies on
-- po_vendor_emails against public.silo_api_may_set_po_status(user, company,
-- po), which is the right QUESTION -- it is exactly po_headers' own UPDATE
-- rule, so a person can only queue an email for a purchase order they could
-- move themselves. But that function is internal by design: 20261125234500
-- ends with `revoke all ... from public, anon, authenticated, ...` because it
-- takes the user as an ARGUMENT, and a client-callable oracle that answers
-- "may THAT person change THIS purchase order" is a probe into other people's
-- authority. An RLS policy is evaluated as the caller, so every insert,
-- update and delete from the browser hit
--
--     permission denied for function silo_api_may_set_po_status
--
-- and the Queue email button could not work for anyone. It was caught by
-- Blake on production 2026-12-01, not by the tests: under PGlite the suite
-- runs as the database owner, and the fixture created the function without
-- that revoke, so the grant was never the thing being exercised. The test
-- added alongside this migration carries the revoke and does the insert as a
-- real non-owner role, which is what makes the gap visible.
--
-- THE FIX. A second, browser-facing predicate that asks the same question
-- about THE CALLER and takes no user argument, so granting it to
-- authenticated discloses nothing a person cannot already work out about
-- themselves. It is SECURITY DEFINER, so it may call the internal function;
-- the internal one keeps its locks exactly as they are.
--
-- Nothing else about the feature changes: same authority, same rows, same
-- policies by name.

-- -- 1. The browser-facing predicate ------------------------------------------
create or replace function public.may_queue_po_vendor_email(p_company uuid, p_po_header_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.silo_api_may_set_po_status(auth.uid(), p_company, p_po_header_id), false)
$$;

comment on function public.may_queue_po_vendor_email(uuid, uuid) is
  'True when the CALLER may queue, edit or cancel a factory email for that purchase order in that company -- the same authority as moving its step (admin of the company, or the PO''s creator). Takes no user argument on purpose: the internal silo_api_may_set_po_status does, which is why that one stays locked away from browser sessions. 20261201194000.';

revoke all on function public.may_queue_po_vendor_email(uuid, uuid)
  from public, anon, silo_integration, silo_revoked;
grant execute on function public.may_queue_po_vendor_email(uuid, uuid) to authenticated;

-- -- 2. The four policies, pointed at it ---------------------------------------
-- Re-stated in full rather than patched: a policy is replaced, not amended.
drop policy if exists po_vendor_emails_queue_insert on public.po_vendor_emails;
create policy po_vendor_emails_queue_insert on public.po_vendor_emails
  for insert to authenticated
  with check (
    company_entity_id = public.active_company_id()
    and status = 'queued'
    and public.may_queue_po_vendor_email(company_entity_id, po_header_id));

drop policy if exists po_vendor_emails_queue_update on public.po_vendor_emails;
create policy po_vendor_emails_queue_update on public.po_vendor_emails
  for update to authenticated
  using (
    company_entity_id = public.active_company_id()
    and status in ('queued', 'cancelled')
    and public.may_queue_po_vendor_email(company_entity_id, po_header_id))
  with check (
    company_entity_id = public.active_company_id()
    and status in ('queued', 'cancelled')
    and public.may_queue_po_vendor_email(company_entity_id, po_header_id));

drop policy if exists po_vendor_emails_queue_delete on public.po_vendor_emails;
create policy po_vendor_emails_queue_delete on public.po_vendor_emails
  for delete to authenticated
  using (
    company_entity_id = public.active_company_id()
    and status = 'queued'
    and public.may_queue_po_vendor_email(company_entity_id, po_header_id));

-- -- 3. Verify ------------------------------------------------------------------
do $$
declare
  v_missing text := '';
begin
  if not has_function_privilege('authenticated', 'public.may_queue_po_vendor_email(uuid, uuid)', 'execute') then
    v_missing := v_missing || ' authenticated cannot execute may_queue_po_vendor_email;';
  end if;
  if has_function_privilege('anon', 'public.may_queue_po_vendor_email(uuid, uuid)', 'execute') then
    v_missing := v_missing || ' anon can execute may_queue_po_vendor_email;';
  end if;
  if has_function_privilege('authenticated', 'public.silo_api_may_set_po_status(uuid, uuid, uuid)', 'execute') then
    v_missing := v_missing || ' silo_api_may_set_po_status is no longer internal;';
  end if;
  if exists (
    select 1 from pg_policy p
     where p.polrelid = 'public.po_vendor_emails'::regclass
       and p.polname in ('po_vendor_emails_queue_insert', 'po_vendor_emails_queue_update',
                         'po_vendor_emails_queue_delete')
       and pg_get_expr(coalesce(p.polqual, p.polwithcheck), p.polrelid) like '%silo_api_may_set_po_status%')
  then
    v_missing := v_missing || ' a queue policy still calls the internal function;';
  end if;
  if (select count(*) from pg_policy p
       where p.polrelid = 'public.po_vendor_emails'::regclass
         and p.polname in ('po_vendor_emails_queue_insert', 'po_vendor_emails_queue_update',
                           'po_vendor_emails_queue_delete')) <> 3 then
    v_missing := v_missing || ' a queue policy is missing;';
  end if;
  if v_missing <> '' then
    raise exception '20261201194000 did not take:%', v_missing;
  end if;
end $$;
